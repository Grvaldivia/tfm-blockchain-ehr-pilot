'use strict';

/**
 * test-case-2-intra-cl.js — Caso 2: Transferencia Intra-Jurisdiccional CL-CL
 *
 * Precondiciones: Paciente CL, Doctor CL
 * Ley aplicable: Ley 19.628 + Ley 21.663
 *
 * Steps: Idénticos a Caso 1 con ley aplicable: Ley 21.663
 * Salida esperada: Acceso exitoso, auditoría completa
 * Resultado TFM:   ✓ EXITOSO
 *
 * Referencia: TFM Sección 5.1.5 – Caso 2
 */

const ConsentContract       = require('../chaincode-js/consent-contract');
const AccessControlContract = require('../chaincode-js/access-control');
const AuditTrailContract    = require('../chaincode-js/audit-trail');
const {
    createDoctorCLContext,
    createRegulatorCLContext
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

let doctorCLCtx;
let regulatorCLCtx;

const PATIENT   = PATIENTS.CL[0];  // patient-cl-1
const DOCTOR    = DOCTORS.CL[0];   // doctor-cl-1
const DATA_HASH = generateFakeDataHash(PATIENT.id);
let   CONSENT_ID;

// ─────────────────────────────────────────────────────────────────────────────

describe('Caso 2: Transferencia Intra-Jurisdiccional CL-CL', () => {

    beforeAll(() => {
        doctorCLCtx    = createDoctorCLContext('cardiology');
        regulatorCLCtx = createRegulatorCLContext();
    });

    // ══════════════════════════════════════════════════════════════════
    //  2a. REGISTRO DE CONSENTIMIENTO (Ley 21.663 Art. 6)
    // ══════════════════════════════════════════════════════════════════

    describe('2a. Registro de consentimiento bajo Ley 21.663', () => {

        it('debe registrar consentimiento con base legal LEY21663_Art6_Consent', async () => {
            const result = await consentContract.initConsent(
                doctorCLCtx,
                PATIENT.id,
                DOCTOR.id,
                'MEDICAL_TREATMENT',
                'CL',    // Jurisdicción Chile
                '365'
            );

            const response = JSON.parse(result);

            expect(response.success).toBe(true);
            expect(response.status).toBe('ACTIVE');
            expect(response.applicableLaw).toBe('LEY21663');
            expect(response.consentId).toMatch(/^CST-/);

            CONSENT_ID = response.consentId;
            console.log(`  ✓ Consentimiento creado: ${CONSENT_ID}`);
            console.log(`  ✓ Ley aplicable: ${response.applicableLaw}`);
        });

        it('debe almacenar consentimiento con base legal correcta para Chile', async () => {
            const consentJSON = await consentContract.getConsent(doctorCLCtx, CONSENT_ID);
            const consent     = JSON.parse(consentJSON);

            expect(consent.status).toBe('ACTIVE');
            expect(consent.applicableLaw).toBe('LEY21663');
            expect(consent.legalBasis).toBe('LEY21663_Art6_Consent');
            expect(consent.revocable).toBe(true);    // Ley 21.663 Art. 6(4)
            expect(consent.originJurisdiction).toBe('CL');
            expect(consent.destinationJurisdiction).toBe('CL');

            // Nunca PII en claro
            expect(consentJSON).not.toContain(PATIENT.id);
        });

        it('debe emitir evento ConsentGranted con LEY21663', () => {
            const event = doctorCLCtx.stub.getLastEvent('ConsentGranted');
            expect(event).toBeDefined();
            expect(event.payloadJSON.applicableLaw).toBe('LEY21663');
            expect(event.payloadJSON.jurisdiction).toBe('CL');
        });

        it('debe indexar consentimiento bajo el hash del paciente', async () => {
            const patientHash   = hashPatientId(PATIENT.id);
            const consentListJSON = await consentContract.listConsentsForPatient(
                doctorCLCtx, patientHash
            );
            const consentList = JSON.parse(consentListJSON);

            expect(Array.isArray(consentList)).toBe(true);
            expect(consentList.length).toBeGreaterThan(0);

            const found = consentList.find(c => c.consentId === CONSENT_ID);
            expect(found).toBeDefined();
            expect(found.applicableLaw).toBe('LEY21663');
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  2b. CONTROL DE ACCESO (Ley 21.663)
    // ══════════════════════════════════════════════════════════════════

    describe('2b. Control de acceso con validación Ley 21.663', () => {

        it('debe autorizar acceso para doctor CL con atributos válidos', async () => {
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
                'CL',   // actorJurisdiction
                'CL',   // destination
                '',     // No SCC (intra-CL)
                actorAttributes
            );

            const response = JSON.parse(result);

            // Caso 2 resultado esperado: ALLOWED
            expect(response.result).toBe('ALLOWED');
            expect(response.applicableLaw).toBe('LEY21663');
            expect(response.action).toBe('READ');
            expect(response.sccId).toBeNull();
            expect(response.auditEntryId).toBeDefined();

            // Validaciones
            expect(response.validations.consent_valid).toBe(true);
            expect(response.validations.abe_policy_satisfied).toBe(true);
            expect(response.validations.ley21663_compliant).toBe(true);
            // GDPR no aplica para CL-CL
            expect(response.validations.gdpr_compliant).toBe(false);

            console.log(`  ✓ Resultado: ${response.result}`);
            console.log(`  ✓ Ley aplicada: ${response.applicableLaw}`);
        });

        it('debe denegar acceso a doctor ES intentando acceder datos CL sin SCC', async () => {
            doctorCLCtx.stub.newTransaction();

            // Doctor ES sin SCC intentando datos CL
            const actorAttributesES = JSON.stringify({
                role:         'doctor',
                jurisdiction: 'ES'
            });

            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'ES',  // actorJurisdiction = ES
                'ES',  // destination = ES (transnacional)
                '',    // No SCC
                actorAttributesES
            );

            const response = JSON.parse(result);

            // Denial: SCC requerida para CL→ES
            expect(response.result).toBe('DENIED');
            expect(response.reason).toMatch(/SCC_REQUIRED_NOT_PRESENT|ABE_POLICY_NOT_SATISFIED/);
        });

        it('debe denegar acceso si atributos ABE no satisfacen la política CL', async () => {
            doctorCLCtx.stub.newTransaction();

            // Enfermera (no doctor) = no satisface política ABE
            const actorAttributesNurse = JSON.stringify({
                role:         'nurse',
                jurisdiction: 'CL'
            });

            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL', 'CL', '',
                actorAttributesNurse
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('ABE_POLICY_NOT_SATISFIED');
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  2c. AUDITORÍA (LEY21663, ALLOWED, CL-CL)
    // ══════════════════════════════════════════════════════════════════

    describe('2c. Auditoría registra "LEY21663, ALLOWED, CL-CL, timestamp, actor"', () => {

        it('debe registrar entrada de auditoría con ley chilena', async () => {
            const patientHash = hashPatientId(PATIENT.id);

            const auditResultJSON = await auditContract.auditTrail(
                doctorCLCtx,
                patientHash,
                DATES.AUDIT_FROM,
                DATES.AUDIT_TO
            );

            const auditResult = JSON.parse(auditResultJSON);

            expect(auditResult.totalEntries).toBeGreaterThan(0);

            const allowedEntry = auditResult.entries.find(
                e => e.result === 'ALLOWED' && e.applicableLaw === 'LEY21663'
            );

            expect(allowedEntry).toBeDefined();
            expect(allowedEntry.originJurisdiction).toBe('CL');
            expect(allowedEntry.destinationJurisdiction).toBe('CL');
            expect(allowedEntry.ley21663Basis).toBe('LEY21663_Art6_Consent');
            expect(allowedEntry.gdprBasis).toBeNull();

            // Regulador CL puede auditar sin ver datos médicos
            expect(JSON.stringify(allowedEntry)).not.toContain('HbA1c');
            expect(JSON.stringify(allowedEntry)).not.toContain('diabetes');

            console.log('\n  Auditoría Caso 2 (regulador CL / SERNAC):');
            console.log(`  Entradas totales: ${auditResult.totalEntries}`);
            console.log(`  Accesos permitidos con LEY21663: ${
                auditResult.entries.filter(e => e.applicableLaw === 'LEY21663' && e.result === 'ALLOWED').length
            }`);
        });

        it('debe diferenciar entre auditoría ES-ES y CL-CL por ley aplicable', async () => {
            // El mismo stub tiene entradas de ambas jurisdicciones separadas
            // (en red real estarían en canales diferentes: canal-es vs canal-cl)
            const patientHashCL = hashPatientId(PATIENT.id);
            const statsJSON     = await auditContract.getAuditStats(doctorCLCtx, patientHashCL);
            const stats         = JSON.parse(statsJSON);

            expect(stats.ley21663Operations).toBeGreaterThan(0);
            expect(stats.gdprOperations).toBe(0);  // Datos CL, sin GDPR

            console.log(`  ✓ Operaciones LEY21663: ${stats.ley21663Operations}`);
            console.log(`  ✓ Operaciones GDPR: ${stats.gdprOperations}`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  RESUMEN DEL CASO 2
    // ══════════════════════════════════════════════════════════════════

    afterAll(() => {
        console.log('\n══════════════════════════════════════════════');
        console.log('  CASO 2: Transferencia Intra-Jurisdiccional CL-CL');
        console.log('  Resultado TFM esperado: ✓ EXITOSO');
        console.log('  Auditoría: "LEY21663, ALLOWED, CL-CL, timestamp, actor"');
        console.log('══════════════════════════════════════════════\n');
    });
});
