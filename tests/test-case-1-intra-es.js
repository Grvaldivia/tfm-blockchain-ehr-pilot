'use strict';

/**
 * test-case-1-intra-es.js — Caso 1: Transferencia Intra-Jurisdiccional ES-ES
 *
 * Precondiciones: Paciente ES, Doctor ES, propósito médico legítimo
 * Ley aplicable: RGPD + LOPD-GDD
 *
 * Steps:
 *   1. Doctor ES solicita consentimiento (base legal: RGPD Art. 9(2)(h))
 *   2. Smart contract valida principios RGPD (Art. 5)
 *   3. Acceso aprobado, auditoría registra: "GDPR, ALLOWED, ES-ES"
 *
 * Salida esperada: Acceso exitoso, auditoría completa
 * Resultado TFM:   ✓ EXITOSO
 *
 * Referencia: TFM Sección 5.1.5 – Caso 1
 */

const ConsentContract       = require('../chaincode-js/consent-contract');
const AccessControlContract = require('../chaincode-js/access-control');
const AuditTrailContract    = require('../chaincode-js/audit-trail');
const {
    createDoctorESContext,
    createRegulatorESContext
} = require('./helpers/ChaincodeMockStub');
const {
    PATIENTS,
    DOCTORS,
    DATES,
    generateFakeDataHash,
    hashPatientId
} = require('./helpers/test-data');

// ─── Instancias de contratos ────────────────────────────────────────────────
const consentContract = new ConsentContract();
const accessContract  = new AccessControlContract();
const auditContract   = new AuditTrailContract();

// ─── Contextos de test ──────────────────────────────────────────────────────
let doctorESCtx;
let regulatorESCtx;

// ─── Datos de test ─────────────────────────────────────────────────────────
const PATIENT        = PATIENTS.ES[0];  // patient-es-1
const DOCTOR         = DOCTORS.ES[0];   // doctor-es-1
const DATA_HASH      = generateFakeDataHash(PATIENT.id);
let   CONSENT_ID;

// ─────────────────────────────────────────────────────────────────────────────

describe('Caso 1: Transferencia Intra-Jurisdiccional ES-ES (Línea Base)', () => {

    beforeAll(() => {
        doctorESCtx    = createDoctorESContext('cardiology');
        regulatorESCtx = createRegulatorESContext();
    });

    // ══════════════════════════════════════════════════════════════════
    //  1a. REGISTRO DE CONSENTIMIENTO
    // ══════════════════════════════════════════════════════════════════

    describe('1a. Registro de consentimiento informado (RGPD Art. 7)', () => {

        it('debe registrar consentimiento con base legal GDPR_Art9_2h', async () => {
            const result = await consentContract.initConsent(
                doctorESCtx,
                PATIENT.id,            // patientId (pseudonimizado internamente)
                DOCTOR.id,             // recipientId
                'MEDICAL_TREATMENT',   // purpose
                'ES',                  // jurisdiction
                '365'                  // validity days
            );

            const response = JSON.parse(result);

            expect(response.success).toBe(true);
            expect(response.status).toBe('ACTIVE');
            expect(response.applicableLaw).toBe('GDPR');
            expect(response.consentId).toMatch(/^CST-/);
            expect(response.patientIdHash).toBe(hashPatientId(PATIENT.id));

            CONSENT_ID = response.consentId;
            console.log(`  ✓ Consentimiento creado: ${CONSENT_ID}`);
            console.log(`  ✓ Ley aplicable: ${response.applicableLaw}`);
            console.log(`  ✓ Hash paciente: ${response.patientIdHash.substring(0, 16)}...`);
        });

        it('debe almacenar consentimiento en ledger con todos los campos RGPD', async () => {
            const consentJSON = await consentContract.getConsent(doctorESCtx, CONSENT_ID);
            const consent     = JSON.parse(consentJSON);

            // Campos de compliance RGPD
            expect(consent.status).toBe('ACTIVE');
            expect(consent.applicableLaw).toBe('GDPR');
            expect(consent.legalBasis).toBe('GDPR_Art9_2h_Healthcare');
            expect(consent.revocable).toBe(true);       // RGPD Art. 7(3)
            expect(consent.dataMinimization).toBe(true); // RGPD Art. 5(1)(c)
            expect(consent.purposeLimitation).toContain('MEDICAL_TREATMENT'); // RGPD Art. 5(1)(b)
            expect(consent.originJurisdiction).toBe('ES');
            expect(consent.destinationJurisdiction).toBe('ES');

            // Pseudonimización verificada: nunca ID real
            expect(consentJSON).not.toContain(PATIENT.id);
            expect(consentJSON).not.toContain(PATIENT.name);
        });

        it('debe lanzar error para jurisdicción inválida', async () => {
            await expect(
                consentContract.initConsent(
                    doctorESCtx, 'patient-x', 'doctor-x', 'MEDICAL_TREATMENT', 'US', '365'
                )
            ).rejects.toThrow('INVALID_JURISDICTION');
        });

        it('debe lanzar error para propósito inválido', async () => {
            await expect(
                consentContract.initConsent(
                    doctorESCtx, 'patient-x', 'doctor-x', 'MARKETING', 'ES', '365'
                )
            ).rejects.toThrow('INVALID_PURPOSE');
        });

        it('debe emitir evento ConsentGranted con datos correctos', () => {
            const event = doctorESCtx.stub.getLastEvent('ConsentGranted');
            expect(event).toBeDefined();
            expect(event.payloadJSON.consentId).toBe(CONSENT_ID);
            expect(event.payloadJSON.jurisdiction).toBe('ES');
            expect(event.payloadJSON.applicableLaw).toBe('GDPR');
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  1b. CONTROL DE ACCESO
    // ══════════════════════════════════════════════════════════════════

    describe('1b. Control de acceso con validación RGPD (Step 2)', () => {

        it('debe autorizar acceso para doctor ES con atributos válidos', async () => {
            doctorESCtx.stub.newTransaction(); // Nueva transacción

            const actorAttributes = JSON.stringify({
                role:         'doctor',
                jurisdiction: 'ES',
                speciality:   'cardiology'
            });

            const result = await accessContract.accessData(
                doctorESCtx,
                CONSENT_ID,          // consentId
                DATA_HASH,           // dataHash
                'ES',                // actorJurisdiction
                'ES',                // destination
                '',                  // sccId (no requerida intra-ES)
                actorAttributes
            );

            const response = JSON.parse(result);

            // Caso 1 resultado esperado: ALLOWED
            expect(response.result).toBe('ALLOWED');
            expect(response.applicableLaw).toBe('GDPR');
            expect(response.action).toBe('READ');     // intra-ES
            expect(response.sccId).toBeNull();
            expect(response.auditEntryId).toBeDefined();

            // Validaciones explícitas (TFM Sección 5.2.2)
            expect(response.validations.consent_valid).toBe(true);
            expect(response.validations.scc_verified).toBe('N/A');   // No aplica intra
            expect(response.validations.abe_policy_satisfied).toBe(true);
            expect(response.validations.gdpr_compliant).toBe(true);

            console.log(`  ✓ Resultado: ${response.result}`);
            console.log(`  ✓ Ley aplicada: ${response.applicableLaw}`);
            console.log(`  ✓ Audit entry: ${response.auditEntryId.substring(0, 32)}...`);
        });

        it('debe denegar acceso para actor con jurisdicción CL sin SCC', async () => {
            doctorESCtx.stub.newTransaction();

            // Actor CL intentando acceder datos ES SIN SCC
            const actorAttributesCL = JSON.stringify({
                role:         'doctor',
                jurisdiction: 'CL'
            });

            const result = await accessContract.accessData(
                doctorESCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL',    // actorJurisdiction = CL
                'CL',    // destination = CL (transnacional desde perspectiva datos ES)
                '',      // No SCC
                actorAttributesCL
            );

            // Un doctor CL no puede acceder datos ES sin SCC (RGPD Art. 46)
            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(['SCC_REQUIRED_NOT_PRESENT', 'SCC_ID_MISSING']).toContain(response.reason);
        });

        it('debe denegar acceso si consentimiento no existe', async () => {
            doctorESCtx.stub.newTransaction();

            const result = await accessContract.accessData(
                doctorESCtx,
                'CST-INEXISTENTE',
                DATA_HASH, 'ES', 'ES', '',
                JSON.stringify({ role: 'doctor', jurisdiction: 'ES' })
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('CONSENT_NOT_FOUND');
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  1c. AUDITORÍA (Step 3: "GDPR, ALLOWED, ES-ES")
    // ══════════════════════════════════════════════════════════════════

    describe('1c. Auditoría registra contexto regulatorio completo (Step 3)', () => {

        it('debe registrar auditTrail con "GDPR, ALLOWED, ES-ES, timestamp, actor X.509"', async () => {
            const patientHash = hashPatientId(PATIENT.id);

            const auditResultJSON = await auditContract.auditTrail(
                doctorESCtx,
                patientHash,
                DATES.AUDIT_FROM,
                DATES.AUDIT_TO
            );

            const auditResult = JSON.parse(auditResultJSON);

            expect(auditResult.totalEntries).toBeGreaterThan(0);
            expect(auditResult.patientIdHash).toBe(patientHash);

            // Verificar que existe una entrada ALLOWED con GDPR
            const allowedEntry = auditResult.entries.find(
                e => e.result === 'ALLOWED' && e.applicableLaw === 'GDPR'
            );

            expect(allowedEntry).toBeDefined();
            expect(allowedEntry.originJurisdiction).toBe('ES');
            expect(allowedEntry.destinationJurisdiction).toBe('ES');
            expect(allowedEntry.actorIdHash).toBeDefined();
            expect(allowedEntry.timestamp).toBeDefined();

            // CLAVE: regulador ve contexto, NO datos médicos
            expect(JSON.stringify(allowedEntry)).not.toContain('diagnosis');
            expect(JSON.stringify(allowedEntry)).not.toContain('medications');

            console.log('\n  Tabla de auditoría (simulada según TFM Sección 5.2.3):');
            console.log('  ┌─────────────────────┬────────────┬───────────┬─────────┬──────────────┐');
            console.log('  │ Fecha               │ Acción     │ Ley       │ Result  │ Actor        │');
            console.log('  ├─────────────────────┼────────────┼───────────┼─────────┼──────────────┤');
            auditResult.entries.forEach(e => {
                const ts    = e.timestamp ? e.timestamp.substring(0, 19) : 'N/A';
                const act   = (e.action || 'N/A').padEnd(10);
                const law   = (e.applicableLaw || 'N/A').padEnd(9);
                const res   = (e.result || 'N/A').padEnd(7);
                const actor = e.actorIdHash ? e.actorIdHash.substring(0, 12) + '...' : 'N/A';
                console.log(`  │ ${ts} │ ${act} │ ${law} │ ${res} │ ${actor} │`);
            });
            console.log('  └─────────────────────┴────────────┴───────────┴─────────┴──────────────┘');
        });

        it('debe contar estadísticas de cumplimiento correctamente', async () => {
            const patientHash = hashPatientId(PATIENT.id);

            const statsJSON = await auditContract.getAuditStats(doctorESCtx, patientHash);
            const stats     = JSON.parse(statsJSON);

            expect(stats.totalOperations).toBeGreaterThan(0);
            expect(stats.gdprOperations).toBeGreaterThan(0);
            expect(stats.allowedOperations).toBeGreaterThanOrEqual(1);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  RESUMEN DEL CASO 1
    // ══════════════════════════════════════════════════════════════════

    afterAll(() => {
        console.log('\n══════════════════════════════════════════════');
        console.log('  CASO 1: Transferencia Intra-Jurisdiccional ES-ES');
        console.log('  Resultado TFM esperado: ✓ EXITOSO');
        console.log('  Auditoría registrada: "GDPR, ALLOWED, ES-ES, timestamp, actor X.509"');
        console.log('══════════════════════════════════════════════\n');
    });
});
