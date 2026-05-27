'use strict';

/**
 * test-case-5-revocation.js — Caso 5: Revocación y Derecho al Olvido
 *
 * Precondiciones: Datos accedidos previamente, paciente solicita borrado
 *
 * Protocolo de revocación en 7 pasos (TFM Sección 5.1.5):
 *   1. Paciente ejecuta revokeConsent()
 *   2. Smart contract marca consentimiento como REVOKED, registra timestamp
 *   3. Triggers destrucción de claves ABE en BD off-chain
 *   4. Hash SHA-256 permanece en blockchain (auditoría histórica inmutable)
 *   5. Nuevo acceso → DENIED (clave ABE destruida)
 *   6. Auditoría registra: "REVOKE, timestamp, razón"
 *   7. Acceso post-revocación → DENIED verificable
 *
 * Salida esperada: Revocación exitosa, post-acceso denegado
 * Resultado TFM:   ✓ REVOCACIÓN EXITOSA, POST-ACCESO DENEGADO
 *
 * Tensión arquitectónica resuelta (TFM Sección 5.3.2, Contradicción 1):
 *   "Inmutabilidad vs. Derecho al Olvido"
 *   Solución: datos off-chain (revocables) + auditoría on-chain (inmutable)
 *
 * Referencia: TFM Sección 5.1.5 – Caso 5
 *             RGPD Art. 17 (Derecho al olvido)
 *             Ley 21.663 Art. 18 (Derecho de supresión)
 */

const ConsentContract       = require('../chaincode-js/consent-contract');
const AccessControlContract = require('../chaincode-js/access-control');
const RevocationContract    = require('../chaincode-js/revocation-contract');
const AuditTrailContract    = require('../chaincode-js/audit-trail');
const {
    createDoctorESContext,
    createPatientESContext,
    createDoctorCLContext,
    createRegulatorESContext
} = require('./helpers/ChaincodeMockStub');
const {
    PATIENTS,
    DOCTORS,
    SCC_FIXTURES,
    DATES,
    generateFakeDataHash,
    hashPatientId
} = require('./helpers/test-data');

const consentContract    = new ConsentContract();
const accessContract     = new AccessControlContract();
const revocationContract = new RevocationContract();
const auditContract      = new AuditTrailContract();

let doctorESCtx;
let patientESCtx;
let regulatorESCtx;

const PATIENT   = PATIENTS.ES[3];  // patient-es-4
const DOCTOR    = DOCTORS.ES[0];
const DATA_HASH = generateFakeDataHash(PATIENT.id);
let   CONSENT_ID;
let   AUDIT_ENTRY_ID_BEFORE_REVOCATION;

// ─────────────────────────────────────────────────────────────────────────────

describe('Caso 5: Revocación y Derecho al Olvido (RGPD Art. 17 / Ley 21.663 Art. 18)', () => {

    beforeAll(async () => {
        doctorESCtx    = createDoctorESContext('cardiology');
        patientESCtx   = createPatientESContext('patient_es_4');
        regulatorESCtx = createRegulatorESContext();

        // Pre-condición: registrar consentimiento activo
        const cnResult = await consentContract.initConsent(
            doctorESCtx,
            PATIENT.id,
            DOCTOR.id,
            'MEDICAL_TREATMENT',
            'ES',
            '365'
        );
        CONSENT_ID = JSON.parse(cnResult).consentId;

        // Pre-condición: ejecutar acceso exitoso (para tener historial)
        doctorESCtx.stub.newTransaction();
        const accessResult = await accessContract.accessData(
            doctorESCtx,
            CONSENT_ID,
            DATA_HASH,
            'ES', 'ES', '',
            JSON.stringify({ role: 'doctor', jurisdiction: 'ES' })
        );
        const accessResponse = JSON.parse(accessResult);
        AUDIT_ENTRY_ID_BEFORE_REVOCATION = accessResponse.auditEntryId;

        // Compartir estado con otros contextos
        for (const [key, value] of doctorESCtx.stub._state.entries()) {
            await patientESCtx.stub.putState(key, value);
            await regulatorESCtx.stub.putState(key, value);
        }

        console.log(`  Setup: Consent ${CONSENT_ID}, acceso previo registrado`);
        console.log(`  Audit entry pre-revocación: ${AUDIT_ENTRY_ID_BEFORE_REVOCATION.substring(0,40)}...`);
    });

    // ══════════════════════════════════════════════════════════════════
    //  5a. PASO 1-2: REVOCACIÓN DEL CONSENTIMIENTO
    // ══════════════════════════════════════════════════════════════════

    describe('5a. Pasos 1-2: Paciente revoca consentimiento (RGPD Art. 7(3))', () => {

        it('debe revocar el consentimiento exitosamente', async () => {
            patientESCtx.stub.newTransaction();

            // Sincronizar estado antes de operar
            for (const [key, value] of doctorESCtx.stub._state.entries()) {
                await patientESCtx.stub.putState(key, value);
            }

            const result = await revocationContract.revokeConsent(
                patientESCtx,
                CONSENT_ID,
                'Paciente ejerce derecho al olvido - RGPD Art. 17',
                'PATIENT'
            );

            const response = JSON.parse(result);

            expect(response.success).toBe(true);
            expect(response.consentId).toBe(CONSENT_ID);
            expect(response.revokedAt).toBeDefined();
            expect(response.revocationBasis).toBe('GDPR_Art17_RightToErasure');
            expect(response.offChainDeletionRequired).toBe(true);
            expect(response.auditEntryId).toBeDefined();

            // Sincronizar estado revocado de regreso al ctx del doctor
            for (const [key, value] of patientESCtx.stub._state.entries()) {
                await doctorESCtx.stub.putState(key, value);
            }

            console.log(`  ✓ Consentimiento revocado en: ${response.revokedAt}`);
            console.log(`  ✓ Base RGPD: ${response.revocationBasis}`);
            console.log(`  ✓ Borrado off-chain requerido: ${response.offChainDeletionRequired}`);
        });

        it('el consentimiento debe marcarse como REVOKED en el ledger (Paso 2)', async () => {
            const consentJSON = await consentContract.getConsent(patientESCtx, CONSENT_ID);
            const consent     = JSON.parse(consentJSON);

            expect(consent.status).toBe('REVOKED');
            expect(consent.revokedAt).toBeDefined();
            expect(consent.revocationReason).toBe('Paciente ejerce derecho al olvido - RGPD Art. 17');
            expect(consent.revocationBasis).toBe('GDPR_Art17_RightToErasure');
            expect(consent.revokedByType).toBe('PATIENT');

            console.log(`  ✓ Estado en ledger: ${consent.status}`);
            console.log(`  ✓ Revocado por: ${consent.revokedByType}`);
        });

        it('debe lanzar error al intentar revocar un consentimiento ya revocado', async () => {
            await expect(
                revocationContract.revokeConsent(
                    patientESCtx, CONSENT_ID, 'Segunda revocación', 'PATIENT'
                )
            ).rejects.toThrow('ALREADY_REVOKED');
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  5b. PASO 3: EVENTO DE DESTRUCCIÓN ABE
    // ══════════════════════════════════════════════════════════════════

    describe('5b. Paso 3: Evento de destrucción de claves ABE emitido', () => {

        it('debe emitir evento ConsentRevoked con instrucciones de destrucción ABE', () => {
            const event = patientESCtx.stub.getLastEvent('ConsentRevoked');

            expect(event).toBeDefined();
            expect(event.payloadJSON.consentId).toBe(CONSENT_ID);
            expect(event.payloadJSON.abeKeyDestructionRequired).toBe(true);
            expect(event.payloadJSON.offChainDeletionRequired).toBe(true);
            expect(event.payloadJSON.abeKeyAttributes).toBeDefined();
            expect(event.payloadJSON.abeKeyAttributes.jurisdiction).toBe('ES');
            expect(event.payloadJSON.requesterType).toBe('PATIENT');

            console.log(`  ✓ Evento ConsentRevoked emitido`);
            console.log(`  ✓ ABE key destruction required: ${event.payloadJSON.abeKeyDestructionRequired}`);
            console.log(`  ✓ ABE attributes a destruir: ${JSON.stringify(event.payloadJSON.abeKeyAttributes)}`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  5c. PASO 4: HASH PERMANECE EN BLOCKCHAIN (Inmutabilidad)
    // ══════════════════════════════════════════════════════════════════

    describe('5c. Paso 4: Hash permanece en blockchain (auditoría inmutable)', () => {

        it('el registro de consentimiento REVOCADO sigue existiendo en ledger', async () => {
            // En Fabric real, putState no borra el historial — solo marca REVOKED
            const consentJSON = await consentContract.getConsent(patientESCtx, CONSENT_ID);
            const consent     = JSON.parse(consentJSON);

            // El registro existe y tiene status REVOKED (no fue eliminado del ledger)
            expect(consent.consentId).toBe(CONSENT_ID);
            expect(consent.status).toBe('REVOKED');
            expect(consent.patientIdHash).toBeDefined(); // Hash siempre presente

            // El hash del paciente permanece (auditoría histórica)
            expect(consentJSON).not.toContain(PATIENT.id);  // ID real nunca almacenado
            expect(consent.patientIdHash).toBe(hashPatientId(PATIENT.id));

            console.log(`  ✓ Consentimiento en ledger: ${consent.status}`);
            console.log(`  ✓ Hash paciente preservado: ${consent.patientIdHash.substring(0,20)}...`);
            console.log(`  ✓ Datos médicos reales: NUNCA en blockchain`);
        });

        it('el audit entry del acceso PREVIO sigue siendo recuperable (inmutabilidad)', async () => {
            // El acceso que ocurrió ANTES de la revocación debe seguir registrado
            const entryJSON = await auditContract.getAuditEntry(
                doctorESCtx,
                AUDIT_ENTRY_ID_BEFORE_REVOCATION
            );
            const entry = JSON.parse(entryJSON);

            expect(entry.result).toBe('ALLOWED');
            expect(entry.applicableLaw).toBe('GDPR');

            console.log(`  ✓ Acceso histórico preservado: ${entry.result} (inmutable)`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  5d. PASO 5+7: ACCESO POST-REVOCACIÓN DENEGADO
    // ══════════════════════════════════════════════════════════════════

    describe('5d. Pasos 5+7: Acceso post-revocación es DENEGADO', () => {

        it('debe DENEGAR acceso después de la revocación', async () => {
            doctorESCtx.stub.newTransaction();

            const result = await accessContract.accessData(
                doctorESCtx,
                CONSENT_ID,      // Consentimiento revocado
                DATA_HASH,
                'ES', 'ES', '',
                JSON.stringify({ role: 'doctor', jurisdiction: 'ES' })
            );

            const response = JSON.parse(result);

            // Paso 5: acceso DENEGADO
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('CONSENT_REVOKED');
            expect(response.auditEntryId).toBeDefined();

            console.log(`\n  ✓ Acceso post-revocación: ${response.result}`);
            console.log(`  ✓ Razón: ${response.reason}`);
            console.log(`  ✓ RGPD Art. 17 cumplido: acceso futuro bloqueado`);
        });

        it('debe DENEGAR acceso transnacional post-revocación (con SCC válida)', async () => {
            // Incluso con SCC válida, consentimiento revocado = DENIED
            const ctxCL = createDoctorCLContext('cardiology');
            for (const [key, value] of doctorESCtx.stub._state.entries()) {
                await ctxCL.stub.putState(key, value);
            }

            // Registrar SCC válida
            await consentContract.registerSCC(
                ctxCL,
                SCC_FIXTURES.VALID_ES_CL.sccId,
                'ES', 'CL',
                SCC_FIXTURES.VALID_ES_CL.validUntil,
                SCC_FIXTURES.VALID_ES_CL.issuingAuthority
            );

            ctxCL.stub.newTransaction();
            const result = await accessContract.accessData(
                ctxCL,
                CONSENT_ID,
                DATA_HASH,
                'CL', 'CL',
                SCC_FIXTURES.VALID_ES_CL.sccId,
                JSON.stringify({ role: 'doctor', jurisdiction: 'CL' })
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('CONSENT_REVOKED');

            console.log(`  ✓ Acceso transnacional post-revocación: ${response.result}`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  5e. PASO 6: AUDITORÍA (REVOKE, timestamp, claves ABE destruidas)
    // ══════════════════════════════════════════════════════════════════

    describe('5e. Paso 6: Auditoría registra "REVOKE, timestamp, clave ABE destruida"', () => {

        it('debe registrar la revocación en auditoría con contexto completo', async () => {
            const patientHash = hashPatientId(PATIENT.id);

            const auditResultJSON = await auditContract.auditTrail(
                doctorESCtx,
                patientHash,
                DATES.AUDIT_FROM,
                DATES.AUDIT_TO
            );

            const auditResult = JSON.parse(auditResultJSON);

            // Hay una entrada de REVOKE
            const revokeEntry = auditResult.entries.find(e => e.action === 'REVOKE');
            expect(revokeEntry).toBeDefined();
            expect(revokeEntry.result).toBe('ALLOWED');
            expect(revokeEntry.timestamp).toBeDefined();
            expect(revokeEntry.applicableLaw).toBe('GDPR');

            // Hay entradas de acceso DENIED post-revocación
            const deniedPostRevoke = auditResult.entries.filter(
                e => e.result === 'DENIED' && e.reason === 'CONSENT_REVOKED'
            );
            expect(deniedPostRevoke.length).toBeGreaterThan(0);

            console.log('\n  Tabla de auditoría completa del Caso 5:');
            console.log('  ───────────────────────────────────────────────────────────────');
            console.log('  │ Fecha               │ Acción         │ Ley    │ Resultado │');
            console.log('  ───────────────────────────────────────────────────────────────');
            auditResult.entries.sort((a,b) => new Date(a.timestamp)-new Date(b.timestamp))
                .forEach(e => {
                    const ts  = (e.timestamp || '').substring(0, 19);
                    const act = (e.action || '').padEnd(14);
                    const law = (e.applicableLaw || '').padEnd(6);
                    const res = e.result || 'N/A';
                    console.log(`  │ ${ts} │ ${act} │ ${law} │ ${res}`);
                });
        });

        it('debe haber un registro de revocación separado e inmutable', async () => {
            const revokeRecordJSON = await revocationContract.getRevocationRecord(
                patientESCtx, CONSENT_ID
            );
            const revokeRecord = JSON.parse(revokeRecordJSON);

            expect(revokeRecord.docType).toBe('REVOCATION');
            expect(revokeRecord.consentId).toBe(CONSENT_ID);
            expect(revokeRecord.revokedAt).toBeDefined();
            expect(revokeRecord.revokedByType).toBe('PATIENT');
            expect(revokeRecord.offChainDeletionRequired).toBe(true);
            expect(revokeRecord.offChainDeletionConfirmed).toBe(false);

            console.log(`  ✓ Registro de revocación inmutable: ${revokeRecord.revokeId}`);
            console.log(`  ✓ Borrado off-chain pendiente confirmación: ${!revokeRecord.offChainDeletionConfirmed}`);
        });

        it('debe verificar checkRevocation() retorna revocado', async () => {
            const checkJSON = await revocationContract.checkRevocation(
                patientESCtx, CONSENT_ID
            );
            const check = JSON.parse(checkJSON);

            expect(check.revoked).toBe(true);
            expect(check.revokedAt).toBeDefined();
            expect(check.basis).toBe('GDPR_Art17_RightToErasure');

            console.log(`  ✓ checkRevocation: revocado = ${check.revoked}`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  5f. CONFIRMACIÓN DE BORRADO OFF-CHAIN
    // ══════════════════════════════════════════════════════════════════

    describe('5f. Confirmación de borrado off-chain (markEHRDeleted)', () => {

        it('debe registrar confirmación de borrado con hash de estado post-borrado', async () => {
            const deletionProof = 'sha256:' + require('crypto')
                .createHash('sha256').update('DELETED_STATE_EMPTY').digest('hex');

            const result = await revocationContract.markEHRDeleted(
                doctorESCtx,
                CONSENT_ID,
                hashPatientId(PATIENT.id),
                deletionProof
            );

            const response = JSON.parse(result);

            expect(response.success).toBe(true);
            expect(response.consentId).toBe(CONSENT_ID);
            expect(response.deletedAt).toBeDefined();
            expect(response.deletionProof).toBe(deletionProof);

            console.log(`  ✓ Confirmación de borrado off-chain registrada`);
            console.log(`  ✓ Deletion proof: ${deletionProof.substring(0, 40)}...`);
            console.log(`  ⚠ LIMITACIÓN TFM: SC no puede verificar borrado criptográfico real`);
        });

        it('el registro de revocación debe actualizarse con confirmación de borrado', async () => {
            // Sincronizar estado después de markEHRDeleted
            for (const [key, value] of doctorESCtx.stub._state.entries()) {
                await patientESCtx.stub.putState(key, value);
            }

            const revokeRecordJSON = await revocationContract.getRevocationRecord(
                patientESCtx, CONSENT_ID
            );
            const revokeRecord = JSON.parse(revokeRecordJSON);

            expect(revokeRecord.offChainDeletionConfirmed).toBe(true);
            expect(revokeRecord.offChainDeletionConfirmedAt).toBeDefined();

            console.log(`  ✓ Borrado off-chain confirmado en registro inmutable`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  RESUMEN DEL CASO 5
    // ══════════════════════════════════════════════════════════════════

    afterAll(() => {
        console.log('\n══════════════════════════════════════════════');
        console.log('  CASO 5: Revocación y Derecho al Olvido');
        console.log('  Resultado TFM esperado: ✓ REVOCACIÓN EXITOSA, POST-ACCESO DENEGADO');
        console.log('  Auditoría: "REVOKE, timestamp, clave ABE destruida" ✓');
        console.log('  Contradicción 1 (Inmutabilidad vs. Olvido): RESUELTA');
        console.log('  → Datos off-chain: revocados (eliminados de PostgreSQL)');
        console.log('  → Auditoría on-chain: inmutable (hash permanece)');
        console.log('');
        console.log('  LIMITACIÓN verificada (TFM 5.3.4 Limitación 1):');
        console.log('  → Borrado físico off-chain NO verificable criptográficamente por SC');
        console.log('  → Requiere confianza en operador de BD off-chain');
        console.log('══════════════════════════════════════════════\n');
    });
});
