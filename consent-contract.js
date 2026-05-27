'use strict';

/**
 * consent-contract.js — Contrato de Gestión de Consentimiento
 *
 * Funcionalidades:
 *   1. initConsent()         — Registra consentimiento informado con base legal
 *   2. getConsent()          — Recupera un registro de consentimiento
 *   3. listConsentsForPatient() — Lista todos los consentimientos de un paciente
 *   4. registerSCC()         — Registra Standard Contractual Clauses (RGPD Art. 46)
 *   5. verifySCC()           — Verifica validez de SCC
 *   6. revokeSCC()           — Revoca una SCC
 *
 * Cumplimiento normativo:
 *   - RGPD Art. 6(1)(a), 7, 9(2)(h), 13/14, 17, 46 (España)
 *   - Ley 21.663 Art. 4, 6, 18 (Chile)
 *   - LOPD-GDD (España)
 *
 * Prefijos de estado en ledger:
 *   CONSENT_{consentId}
 *   SCC_{sccId}
 *   patientConsent_{patientIdHash}_{consentId}   (composite key para queries)
 *
 * Referencia: TFM Sección 5.1.2.A, 5.1.5
 */

const { Contract } = require('fabric-contract-api');
const { sha256, generateId } = require('./lib/crypto-utils');
const {
    determineApplicableLaw,
    requiresSCC,
    isLegitimatePurpose,
    LAWS
} = require('./lib/jurisdiction');

const KEY = {
    CONSENT: 'CONSENT_',
    SCC: 'SCC_',
    PATIENT_IDX: 'patientConsent'
};

class ConsentContract extends Contract {

    constructor() {
        super('ConsentContract');
    }

    // ═══════════════════════════════════════════════════════════════
    //  1. CONSENTIMIENTO
    // ═══════════════════════════════════════════════════════════════

    /**
     * Registra un consentimiento informado en el ledger.
     *
     * El ID del paciente se pseudonimiza con SHA-256 antes de almacenarse
     * (RGPD Art. 4(5) - pseudonimización; nunca datos PII on-chain).
     *
     * @param {Context} ctx
     * @param {string} patientId        - ID real del paciente (NO almacenado)
     * @param {string} recipientId      - ID del receptor autorizado
     * @param {string} purpose          - Propósito (LEGITIMATE_PURPOSES)
     * @param {string} jurisdiction     - 'ES' | 'CL'
     * @param {string} validityDays     - Días de validez (1-3650)
     * @returns {string} JSON { success, consentId, status, applicableLaw }
     */
    async initConsent(ctx, patientId, recipientId, purpose, jurisdiction, validityDays) {
        // ─── Validación de entradas ───────────────────────────────────────
        if (!['ES', 'CL'].includes(jurisdiction)) {
            throw new Error(`INVALID_JURISDICTION: "${jurisdiction}". Valores válidos: ES, CL`);
        }
        if (!isLegitimatePurpose(purpose)) {
            throw new Error(
                `INVALID_PURPOSE: "${purpose}". Propósitos válidos: MEDICAL_TREATMENT, ` +
                `PREVENTIVE_MEDICINE, MEDICAL_DIAGNOSIS, HEALTHCARE_DELIVERY, ` +
                `CLINICAL_RESEARCH, EMERGENCY, PUBLIC_HEALTH`
            );
        }
        const validityNum = parseInt(validityDays, 10);
        if (isNaN(validityNum) || validityNum < 1 || validityNum > 3650) {
            throw new Error(`INVALID_VALIDITY: validityDays debe ser entre 1 y 3650`);
        }
        if (!patientId || !recipientId) {
            throw new Error('MISSING_PARAMS: patientId y recipientId son obligatorios');
        }

        // ─── Pseudonimización (RGPD Art. 4(5)) ───────────────────────────
        const patientIdHash = sha256(patientId);
        const actorId       = ctx.clientIdentity.getID();
        const actorIdHash   = sha256(actorId);
        const mspId         = ctx.clientIdentity.getMSPID();

        // ─── Generación de ID de consentimiento ──────────────────────────
        const consentId = generateId('CST-');
        const now       = new Date().toISOString();
        const expiresAt = new Date(
            Date.now() + validityNum * 24 * 3600 * 1000
        ).toISOString();

        // ─── Determinación de ley aplicable ──────────────────────────────
        const applicableLaw = determineApplicableLaw(jurisdiction, jurisdiction);

        // ─── Construcción del registro ────────────────────────────────────
        const consentRecord = {
            docType:                'CONSENT',
            consentId,
            patientIdHash,           // Pseudonimizado — nunca el ID real
            recipientId,
            purpose,
            originJurisdiction:     jurisdiction,
            destinationJurisdiction: jurisdiction,
            applicableLaw,
            status:                 'ACTIVE',
            grantedAt:              now,
            expiresAt,
            revokedAt:              null,
            revokedBy:              null,
            revocationReason:       null,
            granterActorIdHash:     actorIdHash,
            granterMSPID:           mspId,
            // Bases legales explícitas (RGPD Art. 13/14)
            legalBasis: jurisdiction === 'ES'
                ? 'GDPR_Art9_2h_Healthcare'  // Atención sanitaria o tratamiento médico
                : 'LEY21663_Art6_Consent',    // Consentimiento informado
            // RGPD Art. 7(3): el titular puede retirar el consentimiento en cualquier momento
            revocable:      true,
            // RGPD Art. 5(1)(b): principio de limitación de finalidad
            purposeLimitation: [purpose],
            // RGPD Art. 5(1)(c): principio de minimización de datos
            dataMinimization:  true
        };

        // ─── Persistencia en ledger ───────────────────────────────────────
        await ctx.stub.putState(
            KEY.CONSENT + consentId,
            Buffer.from(JSON.stringify(consentRecord))
        );

        // ─── Índice paciente → consentimientos (para queries eficientes) ──
        const patientConsentKey = ctx.stub.createCompositeKey(
            KEY.PATIENT_IDX,
            [patientIdHash, consentId]
        );
        await ctx.stub.putState(patientConsentKey, Buffer.from(consentId));

        // ─── Evento de auditoría ──────────────────────────────────────────
        ctx.stub.setEvent('ConsentGranted', Buffer.from(JSON.stringify({
            consentId,
            patientIdHash,
            jurisdiction,
            applicableLaw,
            purpose,
            grantedAt:  now,
            expiresAt
        })));

        return JSON.stringify({
            success:      true,
            consentId,
            status:       'ACTIVE',
            applicableLaw,
            patientIdHash,
            expiresAt
        });
    }

    /**
     * Recupera un consentimiento por ID.
     * @param {Context} ctx
     * @param {string} consentId
     * @returns {string} JSON del registro de consentimiento
     */
    async getConsent(ctx, consentId) {
        const data = await ctx.stub.getState(KEY.CONSENT + consentId);
        if (!data || data.length === 0) {
            throw new Error(`CONSENT_NOT_FOUND: ${consentId}`);
        }
        return data.toString();
    }

    /**
     * Lista todos los consentimientos activos de un paciente (por hash).
     * @param {Context} ctx
     * @param {string} patientIdHash - SHA-256 del ID del paciente
     * @returns {string} JSON array de consentimientos
     */
    async listConsentsForPatient(ctx, patientIdHash) {
        const iterator = await ctx.stub.getStateByPartialCompositeKey(
            KEY.PATIENT_IDX, [patientIdHash]
        );

        const results = [];
        while (true) {
            const res = await iterator.next();
            if (res.done) break;
            const cid = res.value.value.toString();
            const consentData = await ctx.stub.getState(KEY.CONSENT + cid);
            if (consentData && consentData.length > 0) {
                results.push(JSON.parse(consentData.toString()));
            }
        }
        await iterator.close();
        return JSON.stringify(results);
    }

    // ═══════════════════════════════════════════════════════════════
    //  2. STANDARD CONTRACTUAL CLAUSES (RGPD Art. 46)
    // ═══════════════════════════════════════════════════════════════

    /**
     * Registra una SCC (Standard Contractual Clauses) en el ledger.
     * Las SCC son el mecanismo legal para transferencias ES→CL (RGPD Art. 46(2)(c)).
     *
     * @param {Context} ctx
     * @param {string} sccId                  - Identificador único de la SCC
     * @param {string} originJurisdiction     - 'ES' | 'CL'
     * @param {string} destinationJurisdiction - 'ES' | 'CL'
     * @param {string} validUntil             - ISO 8601 fecha de expiración
     * @param {string} issuingAuthority       - Autoridad emisora (e.g., "European Commission")
     * @returns {string} JSON { success, sccId, status }
     */
    async registerSCC(ctx, sccId, originJurisdiction, destinationJurisdiction, validUntil, issuingAuthority) {
        // Validación
        if (!['ES', 'CL'].includes(originJurisdiction) ||
            !['ES', 'CL'].includes(destinationJurisdiction)) {
            throw new Error(`INVALID_JURISDICTION`);
        }
        if (originJurisdiction === destinationJurisdiction) {
            throw new Error('SCC_NOT_NEEDED: SCC solo requerida para transferencias transnacionales');
        }
        if (!sccId || !validUntil || !issuingAuthority) {
            throw new Error('MISSING_PARAMS: sccId, validUntil e issuingAuthority son obligatorios');
        }
        // Verificar fecha de validez
        if (new Date(validUntil) <= new Date()) {
            throw new Error(`INVALID_VALIDITY: validUntil "${validUntil}" ya ha pasado`);
        }

        // Verificar duplicado
        const existing = await ctx.stub.getState(KEY.SCC + sccId);
        if (existing && existing.length > 0) {
            throw new Error(`SCC_ALREADY_EXISTS: ${sccId}`);
        }

        const actorId = ctx.clientIdentity.getID();
        const now     = new Date().toISOString();

        const sccRecord = {
            docType:                'SCC',
            sccId,
            originJurisdiction,
            destinationJurisdiction,
            validFrom:              now,
            validUntil,
            issuingAuthority,
            status:                 'ACTIVE',
            registeredBy:           sha256(actorId),
            registeredAt:           now,
            // Base RGPD Art. 46
            gdprBasis:              'GDPR_Art46_2c_StandardContractualClauses',
            // Indicador de restricción requerida
            restrictionRequired:    requiresSCC(originJurisdiction, destinationJurisdiction)
        };

        await ctx.stub.putState(
            KEY.SCC + sccId,
            Buffer.from(JSON.stringify(sccRecord))
        );

        ctx.stub.setEvent('SCCRegistered', Buffer.from(JSON.stringify({
            sccId,
            originJurisdiction,
            destinationJurisdiction,
            validUntil,
            registeredAt: now
        })));

        return JSON.stringify({
            success: true,
            sccId,
            status: 'REGISTERED',
            validUntil
        });
    }

    /**
     * Verifica si una SCC es válida (existe, activa, no expirada).
     *
     * @param {Context} ctx
     * @param {string} sccId
     * @returns {string} JSON { valid, reason?, scc? }
     */
    async verifySCC(ctx, sccId) {
        if (!sccId) {
            return JSON.stringify({ valid: false, reason: 'SCC_ID_MISSING' });
        }

        const data = await ctx.stub.getState(KEY.SCC + sccId);
        if (!data || data.length === 0) {
            return JSON.stringify({ valid: false, reason: 'SCC_NOT_FOUND', sccId });
        }

        const scc = JSON.parse(data.toString());
        const now = new Date().toISOString();

        if (scc.status !== 'ACTIVE') {
            return JSON.stringify({
                valid:  false,
                reason: 'SCC_INACTIVE',
                status: scc.status,
                sccId
            });
        }
        if (scc.validUntil < now) {
            return JSON.stringify({
                valid:      false,
                reason:     'SCC_EXPIRED',
                expiredAt:  scc.validUntil,
                sccId
            });
        }

        return JSON.stringify({ valid: true, scc });
    }

    /**
     * Revoca una SCC (cuando la autoridad emisora la retira o expira anticipadamente).
     * @param {Context} ctx
     * @param {string} sccId
     * @param {string} reason
     * @returns {string} JSON
     */
    async revokeSCC(ctx, sccId, reason) {
        const data = await ctx.stub.getState(KEY.SCC + sccId);
        if (!data || data.length === 0) {
            throw new Error(`SCC_NOT_FOUND: ${sccId}`);
        }

        const scc     = JSON.parse(data.toString());
        const actorId = ctx.clientIdentity.getID();

        scc.status    = 'REVOKED';
        scc.revokedAt = new Date().toISOString();
        scc.revokedBy = sha256(actorId);
        scc.revokedReason = reason || 'NOT_SPECIFIED';

        await ctx.stub.putState(KEY.SCC + sccId, Buffer.from(JSON.stringify(scc)));

        ctx.stub.setEvent('SCCRevoked', Buffer.from(JSON.stringify({
            sccId, reason, revokedAt: scc.revokedAt
        })));

        return JSON.stringify({ success: true, sccId, status: 'REVOKED' });
    }
}

module.exports = ConsentContract;
