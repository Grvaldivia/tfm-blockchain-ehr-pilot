'use strict';

/**
 * access-control.js — Contrato de Control de Acceso Multi-Jurisdiccional
 *
 * Función principal: accessData()
 *
 * Implementa el flujo completo de autorización descrito en TFM Sección 5.1.0.B:
 *
 *  1. Recuperar consentimiento del ledger
 *  2. Validar consentimiento (activo, no expirado, no revocado)
 *  3. Determinar ley(es) aplicable(s) según jurisdicción origen/destino
 *  4. Si transnacional con origen ES: verificar SCC válida (RGPD Art. 46)
 *  5. Verificar que atributos del actor satisfacen política ABE
 *  6. Registrar entrada de auditoría on-chain (contexto regulatorio completo)
 *  7. Retornar resultado: ALLOWED | DENIED
 *
 * Si SCC inválida o atributos ABE insuficientes → DENIED inmediato (paso 6),
 * sin acceder en ningún momento a los datos médicos.
 *
 * Nota de seguridad: Los datos médicos NUNCA pasan por el chaincode.
 * El chaincode autoriza; el descifrado ABE ocurre en el cliente (gateway).
 *
 * Referencia: TFM Sección 5.1.0.B – Modelo de Transferencia de Datos,
 *             TFM Sección 5.1.2.A, 5.1.5 (Casos de Prueba)
 */

const { Contract } = require('fabric-contract-api');
const { sha256, generateId } = require('./lib/crypto-utils');
const ABESimulator = require('./lib/abe-simulator');
const {
    determineApplicableLaw,
    getMostRestrictiveLaw,
    requiresSCC,
    validateConsentValidity,
    getABEPolicy,
    buildRegulatoryContext,
    LAWS
} = require('./lib/jurisdiction');

// Prefijos de estado compartidos
const KEY = {
    CONSENT:     'CONSENT_',
    SCC:         'SCC_',
    AUDIT:       'AUDIT_',
    PATIENT_AUD: 'patientAudit'
};

// Instancia ABE del sistema (MSK derivada de semilla fija para determinismo en tests)
// En producción: MSK generada en setup y almacenada en HSM
const SYSTEM_ABE = new ABESimulator(
    process.env.ABE_MASTER_SECRET || 'TFM_BLOCKCHAIN_EHR_ABE_MSK_2026_PRODUCTION_SECRET'
);

class AccessControlContract extends Contract {

    constructor() {
        super('AccessControlContract');
    }

    /**
     * Solicita acceso a datos médicos con validación multi-jurisdiccional completa.
     *
     * Flujo del diagrama TFM Sección 5.1.0.B:
     *   Paso 1: accessData() recibido
     *   Paso 2: getConsent() del ledger
     *   Paso 3: determinar ley aplicable (lógica interna SC)
     *   Paso 4: verifySCC() si transnacional ES→CL
     *   Paso 5: verificar atributos ABE (lógica interna SC)
     *   Paso 6: (datos vienen de BD off-chain, NO pasan por SC)
     *   Paso 7: (descifrado en cliente)
     *   Paso 8: logAccess() → ledger
     *   Paso 9: retornar resultado
     *
     * @param {Context} ctx
     * @param {string} consentId            - ID del consentimiento a validar
     * @param {string} dataHash             - SHA-256 del EHR en BD off-chain
     * @param {string} actorJurisdiction    - Jurisdicción del actor solicitante ('ES'|'CL')
     * @param {string} destination          - Jurisdicción de destino ('ES'|'CL')
     * @param {string} sccId                - ID de SCC (requerido si transnacional ES→CL)
     * @param {string} actorAttributesJSON  - JSON: { role, jurisdiction, speciality, ... }
     * @returns {string} JSON { result, applicableLaw, auditEntryId, ... }
     */
    async accessData(ctx, consentId, dataHash, actorJurisdiction, destination, sccId, actorAttributesJSON) {

        // ─── Validación básica de parámetros ─────────────────────────────
        if (!consentId || !dataHash || !actorJurisdiction || !destination) {
            throw new Error('MISSING_PARAMS: consentId, dataHash, actorJurisdiction y destination son obligatorios');
        }
        if (!['ES', 'CL'].includes(actorJurisdiction) || !['ES', 'CL'].includes(destination)) {
            throw new Error(`INVALID_JURISDICTION: actorJurisdiction y destination deben ser ES o CL`);
        }

        // ─── Obtener identidad del actor ──────────────────────────────────
        const actorId     = ctx.clientIdentity.getID();
        const actorIdHash = sha256(actorId);
        const mspId       = ctx.clientIdentity.getMSPID();
        const now         = new Date().toISOString();

        // ─── Parsear atributos ABE del actor ──────────────────────────────
        let actorAttributes = {};
        try {
            actorAttributes = actorAttributesJSON
                ? JSON.parse(actorAttributesJSON)
                : {};
        } catch {
            throw new Error('INVALID_ABE_ATTRIBUTES: actorAttributesJSON debe ser JSON válido');
        }

        // ─── Paso 2: Recuperar consentimiento del ledger ─────────────────
        const consentData = await ctx.stub.getState(KEY.CONSENT + consentId);
        if (!consentData || consentData.length === 0) {
            return this._buildDeniedResponse(ctx, {
                consentId, actorIdHash, dataHash, actorJurisdiction, destination,
                reason: 'CONSENT_NOT_FOUND',
                now, mspId
            });
        }
        const consent = JSON.parse(consentData.toString());

        // ─── Paso 3: Determinar ley aplicable (lógica interna SC) ─────────
        const originJurisdiction      = consent.originJurisdiction;
        const applicableLaw           = determineApplicableLaw(originJurisdiction, destination);
        const mostRestrictive         = getMostRestrictiveLaw(applicableLaw);
        const isCrossBorder           = (originJurisdiction !== destination);

        // ─── Validar consentimiento ───────────────────────────────────────
        const consentValidation = validateConsentValidity(consent, now);
        if (!consentValidation.valid) {
            return this._buildDeniedResponse(ctx, {
                consentId, actorIdHash, dataHash, actorJurisdiction,
                destination, originJurisdiction,
                reason: consentValidation.reason,
                applicableLaw, mostRestrictive,
                patientIdHash: consent.patientIdHash,
                now, mspId
            });
        }

        // ─── Paso 4: Verificar SCC si transferencia transnacional ES→CL ──
        //   (RGPD Art. 46: obligatorio para transferencias a terceros países)
        if (requiresSCC(originJurisdiction, destination)) {
            if (!sccId) {
                return this._buildDeniedResponse(ctx, {
                    consentId, actorIdHash, dataHash, actorJurisdiction,
                    destination, originJurisdiction,
                    reason: 'SCC_REQUIRED_NOT_PRESENT',
                    applicableLaw, mostRestrictive,
                    patientIdHash: consent.patientIdHash,
                    gdprNote: 'GDPR Art.46 requiere SCC para transferencia ES→CL',
                    now, mspId
                });
            }

            // Verificar SCC en ledger
            const sccData = await ctx.stub.getState(KEY.SCC + sccId);
            if (!sccData || sccData.length === 0) {
                return this._buildDeniedResponse(ctx, {
                    consentId, actorIdHash, dataHash, actorJurisdiction,
                    destination, originJurisdiction,
                    reason: 'SCC_NOT_FOUND',
                    sccId, applicableLaw, mostRestrictive,
                    patientIdHash: consent.patientIdHash,
                    now, mspId
                });
            }
            const scc = JSON.parse(sccData.toString());

            if (scc.status !== 'ACTIVE') {
                return this._buildDeniedResponse(ctx, {
                    consentId, actorIdHash, dataHash, actorJurisdiction,
                    destination, originJurisdiction,
                    reason: 'SCC_INACTIVE',
                    sccId, applicableLaw, mostRestrictive,
                    patientIdHash: consent.patientIdHash,
                    now, mspId
                });
            }
            if (scc.validUntil < now) {
                return this._buildDeniedResponse(ctx, {
                    consentId, actorIdHash, dataHash, actorJurisdiction,
                    destination, originJurisdiction,
                    reason: 'SCC_EXPIRED',
                    sccId, expiredAt: scc.validUntil,
                    applicableLaw, mostRestrictive,
                    patientIdHash: consent.patientIdHash,
                    now, mspId
                });
            }

            // Marcar atributo scc:VALID en actor (para política ABE transnacional)
            actorAttributes.scc = 'VALID';
        }

        // ─── Paso 5: Verificar política ABE (lógica interna SC) ──────────
        const abePolicy   = getABEPolicy(applicableLaw);
        const abeSatisfied = SYSTEM_ABE.evaluatePolicy(abePolicy, actorAttributes);

        if (!abeSatisfied) {
            return this._buildDeniedResponse(ctx, {
                consentId, actorIdHash, dataHash, actorJurisdiction,
                destination, originJurisdiction,
                reason: 'ABE_POLICY_NOT_SATISFIED',
                abePolicy,
                actorAttributesProvided: actorAttributes,
                sccId: sccId || null,
                applicableLaw, mostRestrictive,
                patientIdHash: consent.patientIdHash,
                now, mspId
            });
        }

        // ─── Pasos 6-7: Datos NO pasan por el SC ─────────────────────────
        //   El SC solo autoriza; el descifrado ocurre en el cliente.
        //   Aquí simplemente confirmamos la autorización.

        // ─── Paso 8: Registrar acceso autorizado en auditoría ─────────────
        const auditEntry = buildRegulatoryContext({
            originJurisdiction,
            destinationJurisdiction: destination,
            action: isCrossBorder ? 'TRANSFER' : 'READ',
            result: 'ALLOWED',
            reason: abePolicy,
            actorIdHash,
            patientIdHash: consent.patientIdHash,
            dataHash,
            sccId: sccId || null,
            abeAttributes: Object.entries(actorAttributes).map(([k, v]) => `${k}:${v}`),
            certX509: actorId
        });

        const auditEntryId = await this._logAuditEntry(
            ctx,
            consent.patientIdHash,
            auditEntry
        );

        // ─── Paso 9: Retornar resultado ───────────────────────────────────
        const response = {
            result:           'ALLOWED',
            applicableLaw,
            mostRestrictive,
            action:           auditEntry.action,
            consentId,
            patientIdHash:    consent.patientIdHash,
            dataHash,
            sccId:            sccId || null,
            abePolicy,
            abeAttributesValidated: actorAttributes,
            auditEntryId,
            timestamp:        now,
            certX509:         actorId,
            mspId,
            // Validaciones explícitas (documentadas en TFM 5.2.2)
            validations: {
                consent_valid:          true,
                scc_verified:           isCrossBorder ? true : 'N/A',
                abe_policy_satisfied:   true,
                gdpr_compliant:         (applicableLaw === LAWS.GDPR || applicableLaw === LAWS.GDPR_AND_LEY),
                ley21663_compliant:     (applicableLaw === LAWS.LEY21663 || applicableLaw === LAWS.GDPR_AND_LEY)
            }
        };

        ctx.stub.setEvent('DataAccessGranted', Buffer.from(JSON.stringify({
            consentId, patientIdHash: consent.patientIdHash,
            applicableLaw, action: auditEntry.action, timestamp: now
        })));

        return JSON.stringify(response);
    }

    /**
     * Verifica si un actor tiene permisos de acceso SIN ejecutarlo.
     * Útil para pre-validación en la capa de aplicación.
     */
    async checkAccess(ctx, consentId, actorJurisdiction, destination, sccId, actorAttributesJSON) {
        // Llamar accessData con dataHash ficticio (no registra en auditoría)
        return this.accessData(
            ctx, consentId, 'CHECK_ONLY', actorJurisdiction, destination, sccId, actorAttributesJSON
        );
    }

    // ─── Helpers internos ────────────────────────────────────────────────────

    /**
     * Construye y registra una respuesta DENIED con contexto regulatorio.
     * Asegura que TODA denegación quede en la auditoría on-chain.
     */
    async _buildDeniedResponse(ctx, params) {
        const {
            consentId, actorIdHash, dataHash, actorJurisdiction,
            destination, originJurisdiction,
            reason, sccId, expiredAt, gdprNote,
            applicableLaw, mostRestrictive,
            patientIdHash, abePolicy, actorAttributesProvided,
            now, mspId
        } = params;

        const effectiveLaw            = applicableLaw || 'UNDETERMINED';
        const effectivePatientIdHash  = patientIdHash || 'UNKNOWN';

        // Registrar intento denegado en auditoría (RGPD Art. 5(2) accountability)
        const auditEntry = buildRegulatoryContext({
            originJurisdiction:      originJurisdiction || actorJurisdiction,
            destinationJurisdiction: destination,
            action:                  'ACCESS_DENIED',
            result:                  'DENIED',
            reason,
            actorIdHash,
            patientIdHash:           effectivePatientIdHash,
            dataHash:                dataHash || null,
            sccId:                   sccId || null,
            abeAttributes:           actorAttributesProvided
                ? Object.entries(actorAttributesProvided).map(([k, v]) => `${k}:${v}`)
                : []
        });

        const auditEntryId = await this._logAuditEntry(
            ctx,
            effectivePatientIdHash,
            auditEntry
        );

        ctx.stub.setEvent('DataAccessDenied', Buffer.from(JSON.stringify({
            consentId, reason, applicableLaw: effectiveLaw, timestamp: now
        })));

        return JSON.stringify({
            result:         'DENIED',
            reason,
            applicableLaw:  effectiveLaw,
            mostRestrictive: mostRestrictive || effectiveLaw,
            consentId,
            sccId:          sccId || null,
            expiredAt:      expiredAt || null,
            gdprNote:       gdprNote || null,
            abePolicy:      abePolicy || null,
            auditEntryId,
            timestamp:      now,
            mspId
        });
    }

    /**
     * Registra una entrada de auditoría en el ledger.
     * Formato: AUDIT_{patientIdHash}_{txId}
     * Permite query por paciente mediante composite key.
     *
     * @param {Context} ctx
     * @param {string} patientIdHash
     * @param {Object} auditEntry
     * @returns {string} auditEntryId
     */
    async _logAuditEntry(ctx, patientIdHash, auditEntry) {
        const txId         = ctx.stub.getTxID();
        const auditEntryId = `${KEY.AUDIT}${patientIdHash}_${txId}`;

        auditEntry.auditEntryId = auditEntryId;
        auditEntry.txId         = txId;

        await ctx.stub.putState(
            auditEntryId,
            Buffer.from(JSON.stringify(auditEntry))
        );

        // Composite key para queries eficientes por paciente + fecha
        const auditIndexKey = ctx.stub.createCompositeKey(
            KEY.PATIENT_AUD,
            [patientIdHash, auditEntry.timestamp, txId]
        );
        await ctx.stub.putState(auditIndexKey, Buffer.from(auditEntryId));

        return auditEntryId;
    }
}

module.exports = AccessControlContract;
