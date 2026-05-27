'use strict';

/**
 * revocation-contract.js — Contrato de Revocación y Derecho al Olvido
 *
 * Implementa el protocolo de revocación en 7 pasos descrito en TFM (Caso 5):
 *
 *  Paso 1: Paciente ejecuta revokeConsent()
 *  Paso 2: SC marca consentimiento como REVOKED, registra timestamp
 *  Paso 3: SC emite evento para trigger de destrucción de claves ABE
 *  Paso 4: Hash SHA-256 permanece en blockchain (auditoría histórica inmutable)
 *  Paso 5: Nuevo acceso → DENIED (clave ABE destruida)
 *  Paso 6: Auditoría registra: "REVOKE, timestamp, razón"
 *  Paso 7: Acceso post-revocación → DENIED verificable
 *
 * Tensión arquitectónica resuelta (TFM Sección 5.3.2, Contradicción 1):
 *   "Inmutabilidad vs. Derecho al Olvido"
 *   Solución: datos off-chain (revocables) + auditoría on-chain (inmutable)
 *
 * LIMITACIÓN documentada (TFM Sección 5.3.4, Limitación 1):
 *   Auditoría criptográfica de borrado físico off-chain NO es verificable
 *   por el SC. El SC registra la revocación; la eliminación de datos en
 *   PostgreSQL debe verificarse con hash pre/post-borrado (requiere confianza
 *   en el operador de BD).
 *
 * Referencia: TFM Sección 5.1.5 (Caso 5), 5.3.2, 5.3.4
 *             RGPD Art. 17 (Derecho al olvido)
 *             Ley 21.663 Art. 18 (Derecho de supresión)
 */

const { Contract } = require('fabric-contract-api');
const { sha256, generateId } = require('./lib/crypto-utils');
const {
    validateConsentValidity,
    buildRegulatoryContext,
    determineApplicableLaw
} = require('./lib/jurisdiction');

const KEY = {
    CONSENT:     'CONSENT_',
    REVOKE:      'REVOKE_',
    AUDIT:       'AUDIT_',
    PATIENT_AUD: 'patientAudit',
    EHR_DELETED: 'EHR_DELETED_'
};

class RevocationContract extends Contract {

    constructor() {
        super('RevocationContract');
    }

    // ═══════════════════════════════════════════════════════════════
    //  1. REVOCACIÓN DE CONSENTIMIENTO
    // ═══════════════════════════════════════════════════════════════

    /**
     * Revoca un consentimiento activo.
     *
     * Puede ser ejecutado por:
     *   - El paciente (ejercicio del derecho RGPD Art. 7(3) / Ley 21.663 Art. 6)
     *   - El médico responsable
     *   - Un regulador (en casos de orden legal)
     *
     * La revocación es INMEDIATA e IRREVERSIBLE.
     * Los hashes permanecen en blockchain (auditoría inmutable).
     * Los datos médicos deben eliminarse del almacenamiento off-chain (PostgreSQL).
     *
     * @param {Context} ctx
     * @param {string} consentId  - ID del consentimiento a revocar
     * @param {string} reason     - Razón de revocación (libre texto)
     * @param {string} requesterType - 'PATIENT' | 'DOCTOR' | 'REGULATOR'
     * @returns {string} JSON { success, consentId, revokedAt, auditEntryId }
     */
    async revokeConsent(ctx, consentId, reason, requesterType) {
        // ─── Validación de parámetros ─────────────────────────────────
        if (!consentId) {
            throw new Error('MISSING_PARAMS: consentId es obligatorio');
        }
        const validRequesterTypes = ['PATIENT', 'DOCTOR', 'REGULATOR'];
        const requester = (requesterType || 'PATIENT').toUpperCase();
        if (!validRequesterTypes.includes(requester)) {
            throw new Error(`INVALID_REQUESTER_TYPE: debe ser PATIENT, DOCTOR o REGULATOR`);
        }

        // ─── Recuperar consentimiento ─────────────────────────────────
        const consentData = await ctx.stub.getState(KEY.CONSENT + consentId);
        if (!consentData || consentData.length === 0) {
            throw new Error(`CONSENT_NOT_FOUND: ${consentId}`);
        }
        const consent = JSON.parse(consentData.toString());

        // ─── Verificar que no está ya revocado ────────────────────────
        if (consent.status === 'REVOKED') {
            throw new Error(
                `ALREADY_REVOKED: El consentimiento ${consentId} ya fue revocado en ${consent.revokedAt}`
            );
        }

        // ─── Identidad del solicitante ────────────────────────────────
        const actorId     = ctx.clientIdentity.getID();
        const actorIdHash = sha256(actorId);
        const now         = new Date().toISOString();

        // ─── Paso 2: Marcar consentimiento como REVOCADO ──────────────
        consent.status          = 'REVOKED';
        consent.revokedAt       = now;
        consent.revokedBy       = actorIdHash;
        consent.revokedByType   = requester;
        consent.revocationReason = reason || 'RIGHT_TO_ERASURE_GDPR_ART17';

        // Referencia legal aplicada
        consent.revocationBasis = consent.originJurisdiction === 'ES'
            ? 'GDPR_Art17_RightToErasure'
            : 'LEY21663_Art18_RightToSuppression';

        await ctx.stub.putState(
            KEY.CONSENT + consentId,
            Buffer.from(JSON.stringify(consent))
        );

        // ─── Registro de revocación separado (inmutable) ──────────────
        const revokeRecord = {
            docType:        'REVOCATION',
            revokeId:       generateId('REV-'),
            consentId,
            patientIdHash:  consent.patientIdHash,
            revokedAt:      now,
            revokedBy:      actorIdHash,
            revokedByType:  requester,
            reason:         consent.revocationReason,
            revocationBasis: consent.revocationBasis,
            // Mandato de eliminación off-chain
            offChainDeletionRequired: true,
            offChainDeletionConfirmed: false,  // Se actualiza cuando BD confirma borrado
            // LIMITACIÓN: SC no puede verificar borrado físico (TFM Sección 5.3.4 Limitación 1)
            offChainDeletionNote: 'SC verifica revocacion; eliminacion de datos en PostgreSQL ' +
                                  'debe confirmarse por operador de BD off-chain'
        };

        await ctx.stub.putState(
            KEY.REVOKE + consentId,
            Buffer.from(JSON.stringify(revokeRecord))
        );

        // ─── Paso 6: Registrar en auditoría on-chain ──────────────────
        const auditEntry = buildRegulatoryContext({
            originJurisdiction:      consent.originJurisdiction,
            destinationJurisdiction: consent.originJurisdiction,
            action:                  'REVOKE',
            result:                  'ALLOWED',
            reason:                  consent.revocationBasis,
            actorIdHash,
            patientIdHash:           consent.patientIdHash,
            dataHash:                null,
            sccId:                   null,
            abeAttributes:           [`requesterType:${requester}`]
        });

        const auditEntryId = await this._logAuditEntry(
            ctx,
            consent.patientIdHash,
            auditEntry
        );

        // ─── Paso 3: Emitir evento para destrucción de claves ABE ─────
        //   El gateway/aplicación escucha este evento y:
        //   1. Destruye la clave ABE del actor en el servicio ABE
        //   2. Ejecuta DELETE lógico en PostgreSQL (deleted_at = NOW())
        //   3. Confirma con markEHRDeleted() en este contrato
        ctx.stub.setEvent('ConsentRevoked', Buffer.from(JSON.stringify({
            consentId,
            patientIdHash:  consent.patientIdHash,
            revokedAt:      now,
            requesterType:  requester,
            reason:         consent.revocationReason,
            // Instrucción al gateway para destrucción de clave ABE
            abeKeyDestructionRequired: true,
            abeKeyAttributes: {
                jurisdiction: consent.originJurisdiction,
                patientIdHash: consent.patientIdHash
            },
            // Instrucción al gateway para borrado lógico en PostgreSQL
            offChainDeletionRequired: true
        })));

        return JSON.stringify({
            success:      true,
            consentId,
            revokedAt:    now,
            revokedBy:    actorIdHash,
            revocationBasis: consent.revocationBasis,
            auditEntryId,
            offChainDeletionRequired: true,
            message: [
                'Consentimiento revocado exitosamente.',
                'Acceso futuro será DENEGADO (REVOKE registrado en ledger).',
                'Se requiere eliminación de datos en PostgreSQL off-chain.',
                'Ejecute markEHRDeleted() después de confirmar borrado en BD.'
            ]
        });
    }

    /**
     * Verifica si un consentimiento está revocado.
     * Llamado por access-control.js antes de autorizar acceso.
     *
     * @param {Context} ctx
     * @param {string} consentId
     * @returns {string} JSON { revoked, revokedAt?, reason? }
     */
    async checkRevocation(ctx, consentId) {
        const consentData = await ctx.stub.getState(KEY.CONSENT + consentId);
        if (!consentData || consentData.length === 0) {
            return JSON.stringify({ revoked: false, reason: 'CONSENT_NOT_FOUND' });
        }
        const consent = JSON.parse(consentData.toString());

        if (consent.status === 'REVOKED') {
            return JSON.stringify({
                revoked:    true,
                revokedAt:  consent.revokedAt,
                reason:     consent.revocationReason,
                basis:      consent.revocationBasis
            });
        }
        return JSON.stringify({ revoked: false, status: consent.status });
    }

    /**
     * Obtiene el registro completo de revocación.
     * @param {Context} ctx
     * @param {string} consentId
     * @returns {string} JSON registro de revocación
     */
    async getRevocationRecord(ctx, consentId) {
        const data = await ctx.stub.getState(KEY.REVOKE + consentId);
        if (!data || data.length === 0) {
            throw new Error(`REVOCATION_NOT_FOUND: ${consentId}`);
        }
        return data.toString();
    }

    // ═══════════════════════════════════════════════════════════════
    //  2. CONFIRMACIÓN DE BORRADO OFF-CHAIN
    // ═══════════════════════════════════════════════════════════════

    /**
     * Registra la confirmación de que los datos médicos han sido eliminados
     * del almacenamiento off-chain (PostgreSQL).
     *
     * LIMITACIÓN (TFM 5.3.4 Limitación 1):
     *   Este registro NO garantiza criptográficamente que el borrado fue real.
     *   Solo certifica que el operador de BD confirmó el borrado y firmó con X.509.
     *   La verificación completa requeriría hash pre/post-borrado firmado.
     *
     * @param {Context} ctx
     * @param {string} consentId      - Consentimiento revocado
     * @param {string} patientIdHash  - Hash SHA-256 del paciente
     * @param {string} deletionProof  - Hash del estado post-borrado (para auditoría)
     * @returns {string} JSON
     */
    async markEHRDeleted(ctx, consentId, patientIdHash, deletionProof) {
        // Verificar que la revocación existe
        const revokeData = await ctx.stub.getState(KEY.REVOKE + consentId);
        if (!revokeData || revokeData.length === 0) {
            throw new Error(`REVOCATION_NOT_FOUND: Primero ejecute revokeConsent(${consentId})`);
        }

        const revokeRecord = JSON.parse(revokeData.toString());

        // Actualizar registro de revocación con confirmación de borrado
        const actorId = ctx.clientIdentity.getID();
        const now     = new Date().toISOString();

        revokeRecord.offChainDeletionConfirmed   = true;
        revokeRecord.offChainDeletionConfirmedAt = now;
        revokeRecord.offChainDeletionConfirmedBy = sha256(actorId);
        revokeRecord.offChainDeletionProof       = deletionProof || 'NOT_PROVIDED';

        await ctx.stub.putState(
            KEY.REVOKE + consentId,
            Buffer.from(JSON.stringify(revokeRecord))
        );

        // Registro independiente de confirmación
        const deletionRecord = {
            docType:        'EHR_DELETION',
            consentId,
            patientIdHash,
            deletedAt:      now,
            confirmedBy:    sha256(actorId),
            deletionProof:  deletionProof || 'NOT_PROVIDED',
            // RGPD Art. 17 y Ley 21.663 Art. 18 compliance
            gdprCompliance: 'GDPR_Art17_ErasureExecuted',
            ley21663Compliance: 'LEY21663_Art18_SuppressionExecuted'
        };

        await ctx.stub.putState(
            KEY.EHR_DELETED + consentId,
            Buffer.from(JSON.stringify(deletionRecord))
        );

        ctx.stub.setEvent('EHRDeleted', Buffer.from(JSON.stringify({
            consentId, patientIdHash, deletedAt: now
        })));

        return JSON.stringify({
            success:        true,
            consentId,
            patientIdHash,
            deletedAt:      now,
            deletionProof:  deletionProof || 'NOT_PROVIDED',
            message: 'Borrado off-chain confirmado y registrado en ledger (inmutable)'
        });
    }

    // ─── Helpers internos ────────────────────────────────────────────────────

    async _logAuditEntry(ctx, patientIdHash, auditEntry) {
        const txId         = ctx.stub.getTxID();
        const auditEntryId = `${KEY.AUDIT}${patientIdHash}_${txId}`;

        auditEntry.auditEntryId = auditEntryId;
        auditEntry.txId         = txId;

        await ctx.stub.putState(
            auditEntryId,
            Buffer.from(JSON.stringify(auditEntry))
        );

        const auditIndexKey = ctx.stub.createCompositeKey(
            'patientAudit',
            [patientIdHash, auditEntry.timestamp, txId]
        );
        await ctx.stub.putState(auditIndexKey, Buffer.from(auditEntryId));

        return auditEntryId;
    }
}

module.exports = RevocationContract;
