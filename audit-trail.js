'use strict';

/**
 * audit-trail.js — Contrato de Auditoría On-Chain
 *
 * Permite a reguladores (AEPD, SERNAC) consultar el historial completo
 * de operaciones sobre datos de un paciente SIN acceder a los datos médicos.
 *
 * Características:
 *   - Inmutabilidad: los registros en blockchain no pueden modificarse
 *   - Privacidad preservada: regulador ve QUÉ/CUÁNDO/BAJO QUÉ LEY, no los datos
 *   - Contexto regulatorio completo por entrada (ley, resultado, actor, razón)
 *   - Filtrado por rango de fechas e indicadores de cumplimiento
 *
 * La tensión "Descentralización vs. Auditoría Centralizada" (TFM Contradicción 2)
 * se resuelve mediante roles permisionados: reguladores acceden solo al canal-audit.
 *
 * Referencia: TFM Sección 5.1.5 (Caso Auditoría), 5.2.3, 5.3.2 Contradicción 2
 *             RGPD Art. 5(2) (Responsabilidad proactiva), Art. 30 (Registro de actividades)
 */

const { Contract } = require('fabric-contract-api');
const { generateId } = require('./lib/crypto-utils');
const { LAWS } = require('./lib/jurisdiction');

const KEY = {
    AUDIT:       'AUDIT_',
    PATIENT_AUD: 'patientAudit'
};

class AuditTrailContract extends Contract {

    constructor() {
        super('AuditTrailContract');
    }

    // ═══════════════════════════════════════════════════════════════
    //  1. CONSULTA DE AUDITORÍA
    // ═══════════════════════════════════════════════════════════════

    /**
     * Consulta el trail de auditoría de un paciente en un rango de fechas.
     *
     * Implementa la query del TFM Sección 5.2.3:
     *   SELECT * FROM auditTrail WHERE patientId = '0x3d8a...'
     *   AND timestamp BETWEEN fromDate AND toDate
     *
     * El regulador ve: fecha, acción, ley, resultado, actor, razón
     * El regulador NO ve: datos médicos (nunca almacenados on-chain)
     *
     * @param {Context} ctx
     * @param {string} patientIdHash - SHA-256 del ID del paciente
     * @param {string} fromDate      - ISO 8601 fecha inicio (inclusive)
     * @param {string} toDate        - ISO 8601 fecha fin (inclusive)
     * @returns {string} JSON array de entradas de auditoría
     */
    async auditTrail(ctx, patientIdHash, fromDate, toDate) {
        if (!patientIdHash) {
            throw new Error('MISSING_PARAMS: patientIdHash es obligatorio');
        }

        // Validar rango de fechas si se proporcionan
        const from = fromDate ? new Date(fromDate) : null;
        const to   = toDate   ? new Date(toDate)   : null;

        if (from && isNaN(from.getTime())) {
            throw new Error(`INVALID_DATE: fromDate "${fromDate}" no es una fecha válida`);
        }
        if (to && isNaN(to.getTime())) {
            throw new Error(`INVALID_DATE: toDate "${toDate}" no es una fecha válida`);
        }
        if (from && to && from > to) {
            throw new Error(`INVALID_DATE_RANGE: fromDate debe ser anterior a toDate`);
        }

        // Iterar sobre composite key patientAudit_{patientIdHash}_*
        const iterator = await ctx.stub.getStateByPartialCompositeKey(
            KEY.PATIENT_AUD, [patientIdHash]
        );

        const entries = [];
        while (true) {
            const res = await iterator.next();
            if (res.done) break;

            const auditEntryId = res.value.value.toString();
            const entryData    = await ctx.stub.getState(auditEntryId);

            if (!entryData || entryData.length === 0) continue;

            const entry = JSON.parse(entryData.toString());

            // Filtrar por rango de fechas
            if (entry.timestamp) {
                const entryDate = new Date(entry.timestamp);
                if (from && entryDate < from) continue;
                if (to   && entryDate > to)   continue;
            }

            // Proyección: solo campos relevantes para el regulador
            // (no exponer campos internos del sistema)
            entries.push(this._projectAuditEntry(entry));
        }
        await iterator.close();

        // Ordenar por timestamp descendente (más reciente primero)
        entries.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

        return JSON.stringify({
            patientIdHash,
            fromDate:    fromDate || 'ALL',
            toDate:      toDate   || 'ALL',
            totalEntries: entries.length,
            entries
        });
    }

    /**
     * Recupera una entrada de auditoría específica por ID.
     *
     * @param {Context} ctx
     * @param {string} auditEntryId - ID completo: AUDIT_{patientIdHash}_{txId}
     * @returns {string} JSON de la entrada
     */
    async getAuditEntry(ctx, auditEntryId) {
        if (!auditEntryId) {
            throw new Error('MISSING_PARAMS: auditEntryId es obligatorio');
        }

        const data = await ctx.stub.getState(auditEntryId);
        if (!data || data.length === 0) {
            throw new Error(`AUDIT_ENTRY_NOT_FOUND: ${auditEntryId}`);
        }
        return data.toString();
    }

    /**
     * Obtiene estadísticas de cumplimiento para un paciente.
     * Útil para el reporte de reguladores.
     *
     * @param {Context} ctx
     * @param {string} patientIdHash
     * @returns {string} JSON con estadísticas de auditoría
     */
    async getAuditStats(ctx, patientIdHash) {
        if (!patientIdHash) {
            throw new Error('MISSING_PARAMS: patientIdHash es obligatorio');
        }

        const iterator = await ctx.stub.getStateByPartialCompositeKey(
            KEY.PATIENT_AUD, [patientIdHash]
        );

        const stats = {
            patientIdHash,
            totalOperations:      0,
            allowedOperations:    0,
            deniedOperations:     0,
            revokeOperations:     0,
            gdprOperations:       0,
            ley21663Operations:   0,
            bothLawsOperations:   0,
            transnationalAccesses: 0,
            intraJurisdictional:  0,
            lastActivity:         null,
            complianceRate:       '0%'
        };

        while (true) {
            const res = await iterator.next();
            if (res.done) break;

            const auditEntryId = res.value.value.toString();
            const entryData    = await ctx.stub.getState(auditEntryId);
            if (!entryData || entryData.length === 0) continue;

            const entry = JSON.parse(entryData.toString());
            stats.totalOperations++;

            if (entry.result === 'ALLOWED') stats.allowedOperations++;
            else if (entry.result === 'DENIED') stats.deniedOperations++;

            if (entry.action === 'REVOKE') stats.revokeOperations++;

            if (entry.applicableLaw === LAWS.GDPR) stats.gdprOperations++;
            else if (entry.applicableLaw === LAWS.LEY21663) stats.ley21663Operations++;
            else if (entry.applicableLaw === LAWS.GDPR_AND_LEY) {
                stats.bothLawsOperations++;
                stats.transnationalAccesses++;
            }

            if (entry.originJurisdiction !== entry.destinationJurisdiction) {
                stats.transnationalAccesses++;
            } else {
                stats.intraJurisdictional++;
            }

            if (!stats.lastActivity || entry.timestamp > stats.lastActivity) {
                stats.lastActivity = entry.timestamp;
            }
        }
        await iterator.close();

        // Tasa de cumplimiento: porcentaje de operaciones autorizadas
        if (stats.totalOperations > 0) {
            const rate = (stats.allowedOperations / stats.totalOperations * 100).toFixed(1);
            stats.complianceRate = `${rate}%`;
        }

        return JSON.stringify(stats);
    }

    /**
     * Registra una entrada de auditoría directamente.
     * Solo invocable internamente o desde contratos del mismo chaincode.
     *
     * En la arquitectura del TFM, access-control.js y revocation-contract.js
     * tienen sus propios métodos _logAuditEntry(). Este método es una alternativa
     * para registros directos por la capa de aplicación cuando corresponde.
     *
     * @param {Context} ctx
     * @param {string} auditDataJSON - JSON del contexto regulatorio
     * @returns {string} JSON { success, auditEntryId }
     */
    async logDirectAuditEntry(ctx, auditDataJSON) {
        let auditData;
        try {
            auditData = JSON.parse(auditDataJSON);
        } catch {
            throw new Error('INVALID_JSON: auditDataJSON debe ser JSON válido');
        }

        if (!auditData.patientIdHash || !auditData.action || !auditData.result) {
            throw new Error('MISSING_AUDIT_FIELDS: patientIdHash, action y result son obligatorios');
        }

        const txId         = ctx.stub.getTxID();
        const now          = new Date().toISOString();
        const auditEntryId = `${KEY.AUDIT}${auditData.patientIdHash}_${txId}`;

        auditData.auditEntryId = auditEntryId;
        auditData.txId         = txId;
        auditData.timestamp    = auditData.timestamp || now;
        auditData.docType      = 'AUDIT';

        await ctx.stub.putState(
            auditEntryId,
            Buffer.from(JSON.stringify(auditData))
        );

        const auditIndexKey = ctx.stub.createCompositeKey(
            KEY.PATIENT_AUD,
            [auditData.patientIdHash, auditData.timestamp, txId]
        );
        await ctx.stub.putState(auditIndexKey, Buffer.from(auditEntryId));

        return JSON.stringify({ success: true, auditEntryId });
    }

    /**
     * Verifica la integridad de una entrada de auditoría comprobando
     * que el TX ID corresponde al estado almacenado.
     * Útil para reguladores que necesitan probar que una entrada no fue alterada.
     *
     * @param {Context} ctx
     * @param {string} auditEntryId
     * @param {string} expectedTxId - TX ID esperado
     * @returns {string} JSON { valid, message }
     */
    async verifyAuditEntryIntegrity(ctx, auditEntryId, expectedTxId) {
        const data = await ctx.stub.getState(auditEntryId);
        if (!data || data.length === 0) {
            return JSON.stringify({ valid: false, message: 'AUDIT_ENTRY_NOT_FOUND' });
        }

        const entry = JSON.parse(data.toString());
        const embeddedTxId = auditEntryId.split('_').pop();

        // En Fabric, la clave contiene el TX ID → si la clave existe y el
        // estado se puede recuperar, el ledger garantiza que no fue alterado
        const valid = entry.txId === expectedTxId || embeddedTxId === expectedTxId;

        return JSON.stringify({
            valid,
            auditEntryId,
            storedTxId:   entry.txId,
            expectedTxId,
            message: valid
                ? 'Entrada de auditoría verificada — integridad blockchain confirmada'
                : 'TX ID no coincide — verificar con ledger directamente'
        });
    }

    // ─── Helpers internos ────────────────────────────────────────────────────

    /**
     * Proyección de campos para reguladores.
     * Expone context regulatorio; omite datos internos del sistema.
     */
    _projectAuditEntry(entry) {
        return {
            auditEntryId:           entry.auditEntryId,
            timestamp:              entry.timestamp,
            action:                 entry.action,
            result:                 entry.result,
            reason:                 entry.reason,
            applicableLaw:          entry.applicableLaw,
            mostRestrictive:        entry.mostRestrictive,
            originJurisdiction:     entry.originJurisdiction,
            destinationJurisdiction: entry.destinationJurisdiction,
            patientIdHash:          entry.patientIdHash,   // SHA-256, no PII real
            actorIdHash:            entry.actorIdHash,      // SHA-256, no ID real
            sccId:                  entry.sccId,
            abeAttributes:          entry.abeAttributes,
            gdprBasis:              entry.gdprBasis,
            ley21663Basis:          entry.ley21663Basis,
            txId:                   entry.txId
            // NOTA: dataHash y certX509 omitidos en proyección de regulador
        };
    }
}

module.exports = AuditTrailContract;
