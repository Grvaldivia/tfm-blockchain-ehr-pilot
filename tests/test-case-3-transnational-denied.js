'use strict';

/**
 * test-case-3-transnational-denied.js — Caso 3: Transferencia Transnacional ES→CL RECHAZADA
 *
 * Precondiciones: Paciente ES, Doctor CL, SIN Standard Contractual Clauses
 * Ley aplicable: RGPD + Ley 21.663 (ambas; RGPD más restrictiva)
 *
 * Steps:
 *   1. Doctor CL solicita acceso a datos ES sin SCC
 *   2. Smart contract detecta: origen=ES, destino=CL, sin SCC_ID
 *   3. Validación: RGPD Art. 46 requiere SCC para transferencias ES→CL. RECHAZA.
 *   4. Auditoría registra: "GDPR, DENIED, ES→CL SIN SCC, timestamp, razón"
 *
 * Salida esperada: Acceso DENEGADO correctamente
 * Resultado TFM:   ✓ RECHAZADO CORRECTAMENTE
 *
 * Referencia: TFM Sección 5.1.5 – Caso 3
 *             RGPD Art. 46 – Transferencias mediante garantías adecuadas
 */

const ConsentContract       = require('../chaincode-js/consent-contract');
const AccessControlContract = require('../chaincode-js/access-control');
const AuditTrailContract    = require('../chaincode-js/audit-trail');
const {
    createDoctorESContext,
    createDoctorCLContext,
    createRegulatorESContext,
    MockContext
} = require('./helpers/ChaincodeMockStub');
const {
    PATIENTS,
    DOCTORS,
    DATES,
    generateFakeDataHash,
    hashPatientId
} = require('./helpers/test-data');

const consentContract = new ConsentContract();
const accessContract  = new AccessControlContract();
const auditContract   = new AuditTrailContract();

let doctorESCtx;    // Para registrar consentimiento
let doctorCLCtx;   // Para intentar acceso sin SCC

const PATIENT_ES   = PATIENTS.ES[1];  // patient-es-2
const DOCTOR_ES    = DOCTORS.ES[0];
const DOCTOR_CL    = DOCTORS.CL[0];   // doctor-cl-1: el que intenta acceder
const DATA_HASH    = generateFakeDataHash(PATIENT_ES.id);
let   CONSENT_ID;

// ─────────────────────────────────────────────────────────────────────────────

describe('Caso 3: Transferencia Transnacional ES→CL RECHAZADA (Sin SCC)', () => {

    beforeAll(async () => {
        doctorESCtx = createDoctorESContext('neurology');
        doctorCLCtx = createDoctorCLContext('cardiology');

        // Pre-condición: registrar consentimiento del paciente ES
        // (médico ES registra consentimiento inicial para tratamiento local)
        const result = await consentContract.initConsent(
            doctorESCtx,
            PATIENT_ES.id,
            DOCTOR_ES.id,
            'MEDICAL_TREATMENT',
            'ES',
            '365'
        );
        CONSENT_ID = JSON.parse(result).consentId;

        // Copiar estado del stub ES al stub CL para simular red compartida
        // (en red real estarían en el canal-audit compartido)
        for (const [key, value] of doctorESCtx.stub._state.entries()) {
            await doctorCLCtx.stub.putState(key, value);
        }

        console.log(`  Setup completado. Consent ID: ${CONSENT_ID}`);
        console.log(`  Paciente ES: ${PATIENT_ES.id} → Hash: ${hashPatientId(PATIENT_ES.id).substring(0, 16)}...`);
        console.log(`  Doctor CL intentará acceder sin SCC`);
    });

    // ══════════════════════════════════════════════════════════════════
    //  3a. INTENTO DE ACCESO SIN SCC (debe rechazarse)
    // ══════════════════════════════════════════════════════════════════

    describe('3a. Intento de acceso transnacional sin SCC (RGPD Art. 46)', () => {

        it('debe DENEGAR acceso cuando no se proporciona SCC_ID', async () => {
            doctorCLCtx.stub.newTransaction();

            const actorAttributes = JSON.stringify({
                role:         'doctor',
                jurisdiction: 'CL',
                speciality:   'cardiology'
            });

            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL',    // actorJurisdiction = CL
                'CL',    // destination = CL (datos ES → actor CL)
                '',      // SCC_ID vacío → DEBE RECHAZAR
                actorAttributes
            );

            const response = JSON.parse(result);

            // Caso 3 resultado esperado: DENIED
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('SCC_REQUIRED_NOT_PRESENT');
            expect(response.applicableLaw).toBe('GDPR_AND_LEY21663');
            expect(response.auditEntryId).toBeDefined();

            console.log(`  ✓ Resultado: ${response.result}`);
            console.log(`  ✓ Razón: ${response.reason}`);
            console.log(`  ✓ Ley aplicable: ${response.applicableLaw}`);
            console.log(`  ✓ Nota RGPD: ${response.gdprNote || 'GDPR Art.46 requiere SCC'}`);
        });

        it('debe DENEGAR acceso cuando SCC_ID apunta a SCC inexistente', async () => {
            doctorCLCtx.stub.newTransaction();

            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL', 'CL',
                'SCC-INEXISTENTE-999',  // SCC que no existe en ledger
                JSON.stringify({ role: 'doctor', jurisdiction: 'CL' })
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('SCC_NOT_FOUND');
            expect(response.sccId).toBe('SCC-INEXISTENTE-999');

            console.log(`  ✓ SCC inexistente rechazada correctamente`);
        });

        it('debe DENEGAR acceso cuando SCC está expirada', async () => {
            // Registrar SCC expirada en el ledger
            const expiredSCCCtx = createDoctorESContext();
            expiredSCCCtx.stub._state = doctorCLCtx.stub._state; // Compartir estado

            await consentContract.registerSCC(
                expiredSCCCtx,
                'SCC-TEST-EXPIRED',
                'ES', 'CL',
                '2027-12-31T23:59:59Z',  // Válida
                'European Commission (test)'
            );

            // Manipular directamente la SCC para hacer que esté expirada
            // (simula una SCC que venció)
            const sccData = await doctorCLCtx.stub.getState('SCC_SCC-TEST-EXPIRED');
            const scc     = JSON.parse(sccData.toString());
            scc.validUntil = '2024-01-01T00:00:00Z'; // Fecha pasada
            await doctorCLCtx.stub.putState('SCC_SCC-TEST-EXPIRED', Buffer.from(JSON.stringify(scc)));

            doctorCLCtx.stub.newTransaction();
            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL', 'CL',
                'SCC-TEST-EXPIRED',
                JSON.stringify({ role: 'doctor', jurisdiction: 'CL' })
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('SCC_EXPIRED');

            console.log(`  ✓ SCC expirada rechazada correctamente`);
        });

        it('debe DENEGAR acceso si consentimiento fue revocado previamente', async () => {
            // Caso límite: consentimiento existe pero fue revocado
            const RevocationContract = require('../chaincode-js/revocation-contract');
            const revoc = new RevocationContract();

            // Crear nuevo consentimiento ES para revocar
            const ctxES2 = createDoctorESContext();
            const r2 = await consentContract.initConsent(
                ctxES2, 'patient-es-revoked', DOCTOR_ES.id, 'MEDICAL_TREATMENT', 'ES', '365'
            );
            const revokedConsentId = JSON.parse(r2).consentId;

            // Copiar  al stub CL
            for (const [key, value] of ctxES2.stub._state.entries()) {
                await doctorCLCtx.stub.putState(key, value);
            }

            // Revocar el consentimiento
            await revoc.revokeConsent(
                { ...doctorCLCtx, stub: doctorCLCtx.stub },
                revokedConsentId,
                'Paciente retira consentimiento - RGPD Art. 7(3)',
                'PATIENT'
            );

            // Intentar acceso post-revocación
            doctorCLCtx.stub.newTransaction();
            const result = await accessContract.accessData(
                doctorCLCtx,
                revokedConsentId,
                DATA_HASH,
                'ES', 'ES', '',
                JSON.stringify({ role: 'doctor', jurisdiction: 'ES' })
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('CONSENT_REVOKED');

            console.log(`  ✓ Acceso post-revocación denegado correctamente`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  3b. AUDITORÍA DEL RECHAZO
    // ══════════════════════════════════════════════════════════════════

    describe('3b. Auditoría registra "GDPR, DENIED, ES→CL SIN SCC, timestamp, razón"', () => {

        it('debe registrar la denegación en auditoría on-chain', async () => {
            const patientHash = hashPatientId(PATIENT_ES.id);

            const auditResultJSON = await auditContract.auditTrail(
                doctorCLCtx,
                patientHash,
                DATES.AUDIT_FROM,
                DATES.AUDIT_TO
            );

            const auditResult = JSON.parse(auditResultJSON);

            expect(auditResult.totalEntries).toBeGreaterThan(0);

            // Buscar la entrada DENIED correspondiente al Caso 3
            const deniedEntry = auditResult.entries.find(
                e => e.result === 'DENIED' &&
                     e.reason === 'SCC_REQUIRED_NOT_PRESENT'
            );

            expect(deniedEntry).toBeDefined();
            expect(deniedEntry.applicableLaw).toBe('GDPR_AND_LEY21663');
            expect(deniedEntry.action).toBe('ACCESS_DENIED');
            expect(deniedEntry.timestamp).toBeDefined();
            expect(deniedEntry.actorIdHash).toBeDefined();

            // CLAVE: datos médicos nunca en auditoría
            expect(JSON.stringify(deniedEntry)).not.toContain('medications');

            console.log('\n  Registro de auditoría para la denegación del Caso 3:');
            console.log(`  → Ley: ${deniedEntry.applicableLaw}`);
            console.log(`  → Resultado: ${deniedEntry.result}`);
            console.log(`  → Razón: ${deniedEntry.reason}`);
            console.log(`  → Timestamp: ${deniedEntry.timestamp}`);
            console.log(`  → Actor (hash): ${deniedEntry.actorIdHash.substring(0, 20)}...`);
        });

        it('todos los intentos denegados deben quedar registrados (accountability RGPD Art. 5(2))', async () => {
            const patientHash = hashPatientId(PATIENT_ES.id);
            const statsJSON   = await auditContract.getAuditStats(doctorCLCtx, patientHash);
            const stats       = JSON.parse(statsJSON);

            // Deben haber más denegaciones registradas
            expect(stats.deniedOperations).toBeGreaterThan(0);
            expect(stats.totalOperations).toBeGreaterThan(0);

            console.log(`  ✓ Total operaciones registradas: ${stats.totalOperations}`);
            console.log(`  ✓ Denegaciones registradas: ${stats.deniedOperations}`);
            console.log(`  ✓ Accountability RGPD Art. 5(2): VERIFICADO`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  RESUMEN DEL CASO 3
    // ══════════════════════════════════════════════════════════════════

    afterAll(() => {
        console.log('\n══════════════════════════════════════════════');
        console.log('  CASO 3: Transferencia Transnacional ES→CL SIN SCC');
        console.log('  Resultado TFM esperado: ✓ RECHAZADO CORRECTAMENTE');
        console.log('  Auditoría: "GDPR, DENIED, ES→CL SIN SCC, timestamp, razón"');
        console.log('  Principio RGPD Art. 46 aplicado correctamente');
        console.log('══════════════════════════════════════════════\n');
    });
});
