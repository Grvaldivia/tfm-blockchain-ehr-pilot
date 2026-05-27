'use strict';

/**
 * test-case-4-transnational-allowed.js — Caso 4: Transferencia Transnacional ES→CL ACEPTADA
 *
 * Precondiciones: SCC preregistrada en blockchain, ABE attributes validados
 * Ley aplicable: RGPD + Ley 21.663 (ley más restrictiva: RGPD)
 *
 * Steps:
 *   1. Doctor CL solicita acceso presentando SCC_ID válido
 *   2. Smart contract verifica SCC vigente en blockchain
 *   3. Valida atributos ABE: actor=doctor:CL, acceso permitido bajo SCC
 *   4. Datos desencriptados con clave ABE, transferencia registrada
 *   5. Auditoría: "GDPR+LEY21663 (ley más restrictiva), ALLOWED, ES→CL, SCC_ID, ABE_attrs"
 *
 * Salida esperada: Acceso PERMITIDO con auditoría completa
 * Resultado TFM:   ✓ ACEPTADO CON AUDITORÍA COMPLETA
 *
 * Referencia: TFM Sección 5.1.5 – Caso 4
 *             TFM Sección 5.2.2 – Transacción típica Caso 4 transnacional
 *             RGPD Art. 46(2)(c) – Standard Contractual Clauses
 */

const ConsentContract       = require('../chaincode-js/consent-contract');
const AccessControlContract = require('../chaincode-js/access-control');
const AuditTrailContract    = require('../chaincode-js/audit-trail');
const {
    createDoctorESContext,
    createDoctorCLContext,
    createRegulatorESContext,
    createRegulatorCLContext
} = require('./helpers/ChaincodeMockStub');
const {
    PATIENTS,
    DOCTORS,
    SCC_FIXTURES,
    DATES,
    generateFakeDataHash,
    hashPatientId
} = require('./helpers/test-data');

const consentContract = new ConsentContract();
const accessContract  = new AccessControlContract();
const auditContract   = new AuditTrailContract();

let doctorESCtx;
let doctorCLCtx;
let regulatorESCtx;

const PATIENT_ES = PATIENTS.ES[2];   // patient-es-3
const DOCTOR_ES  = DOCTORS.ES[0];
const DOCTOR_CL  = DOCTORS.CL[0];   // doctor-cl-1 (cardiology)
const DATA_HASH  = generateFakeDataHash(PATIENT_ES.id);
let   CONSENT_ID;

// ─────────────────────────────────────────────────────────────────────────────

describe('Caso 4: Transferencia Transnacional ES→CL ACEPTADA (Con SCC + ABE)', () => {

    beforeAll(async () => {
        doctorESCtx    = createDoctorESContext('cardiology');
        doctorCLCtx    = createDoctorCLContext('cardiology');
        regulatorESCtx = createRegulatorESContext();

        // Pre-condición 1: registrar consentimiento paciente ES
        const cnResult = await consentContract.initConsent(
            doctorESCtx,
            PATIENT_ES.id,
            DOCTOR_ES.id,
            'MEDICAL_TREATMENT',
            'ES',
            '365'
        );
        CONSENT_ID = JSON.parse(cnResult).consentId;

        // Pre-condición 2: registrar SCC válida ES→CL (RGPD Art. 46)
        const scc = SCC_FIXTURES.VALID_ES_CL;
        await consentContract.registerSCC(
            doctorESCtx,
            scc.sccId,
            scc.originJurisdiction,
            scc.destinationJurisdiction,
            scc.validUntil,
            scc.issuingAuthority
        );

        // Copiar estado al stub CL (simula red compartida / canal-audit)
        for (const [key, value] of doctorESCtx.stub._state.entries()) {
            await doctorCLCtx.stub.putState(key, value);
            await regulatorESCtx.stub.putState(key, value);
        }

        console.log(`  Setup: Consent ${CONSENT_ID}`);
        console.log(`  Setup: SCC ${scc.sccId} registrada (válida hasta ${scc.validUntil})`);
    });

    // ══════════════════════════════════════════════════════════════════
    //  4a. VERIFICACIÓN DE SCC
    // ══════════════════════════════════════════════════════════════════

    describe('4a. Verificación de SCC en blockchain (RGPD Art. 46)', () => {

        it('debe confirmar que la SCC está registrada y vigente', async () => {
            const sccResultJSON = await consentContract.verifySCC(
                doctorCLCtx,
                SCC_FIXTURES.VALID_ES_CL.sccId
            );

            const sccResult = JSON.parse(sccResultJSON);

            expect(sccResult.valid).toBe(true);
            expect(sccResult.scc.sccId).toBe(SCC_FIXTURES.VALID_ES_CL.sccId);
            expect(sccResult.scc.originJurisdiction).toBe('ES');
            expect(sccResult.scc.destinationJurisdiction).toBe('CL');
            expect(sccResult.scc.status).toBe('ACTIVE');
            expect(sccResult.scc.gdprBasis).toBe('GDPR_Art46_2c_StandardContractualClauses');

            console.log(`  ✓ SCC verificada: ${sccResult.scc.sccId}`);
            console.log(`  ✓ Base RGPD: ${sccResult.scc.gdprBasis}`);
            console.log(`  ✓ Válida hasta: ${sccResult.scc.validUntil}`);
        });

        it('debe confirmar que SCC cubre la dirección ES→CL', async () => {
            const sccResultJSON = await consentContract.verifySCC(
                doctorCLCtx, SCC_FIXTURES.VALID_ES_CL.sccId
            );
            const sccResult = JSON.parse(sccResultJSON);

            expect(sccResult.scc.originJurisdiction).toBe('ES');
            expect(sccResult.scc.destinationJurisdiction).toBe('CL');
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  4b. ACCESO TRANSNACIONAL AUTORIZADO CON SCC + ABE
    // ══════════════════════════════════════════════════════════════════

    describe('4b. Acceso transnacional autorizado (SCC + ABE)', () => {

        it('debe AUTORIZAR acceso doctor CL con SCC válida y atributos ABE correctos', async () => {
            doctorCLCtx.stub.newTransaction();

            const actorAttributes = JSON.stringify({
                role:         'doctor',
                jurisdiction: 'CL',
                speciality:   'cardiology'
                // 'scc:VALID' se añade automáticamente por el smart contract
                // cuando verifica que la SCC presentada es válida
            });

            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL',                            // actorJurisdiction
                'CL',                            // destination
                SCC_FIXTURES.VALID_ES_CL.sccId,  // SCC válida
                actorAttributes
            );

            const response = JSON.parse(result);

            // Caso 4 resultado esperado: ALLOWED
            expect(response.result).toBe('ALLOWED');
            expect(response.applicableLaw).toBe('GDPR_AND_LEY21663');
            expect(response.mostRestrictive).toBe('GDPR');  // RGPD más restrictivo
            expect(response.action).toBe('TRANSFER');       // Transnacional = TRANSFER
            expect(response.sccId).toBe(SCC_FIXTURES.VALID_ES_CL.sccId);
            expect(response.auditEntryId).toBeDefined();

            // ABE attributes validados
            expect(response.abeAttributesValidated).toBeDefined();
            expect(response.abeAttributesValidated.role).toBe('doctor');
            expect(response.abeAttributesValidated.jurisdiction).toBe('CL');
            expect(response.abeAttributesValidated.scc).toBe('VALID'); // Añadido por SC

            // Ambas regulaciones cumplidas
            expect(response.validations.gdpr_compliant).toBe(true);
            expect(response.validations.ley21663_compliant).toBe(true);
            expect(response.validations.scc_verified).toBe(true);
            expect(response.validations.abe_policy_satisfied).toBe(true);

            console.log(`  ✓ Resultado: ${response.result}`);
            console.log(`  ✓ Ley aplicada: ${response.applicableLaw}`);
            console.log(`  ✓ Ley más restrictiva: ${response.mostRestrictive}`);
            console.log(`  ✓ SCC ID: ${response.sccId}`);
            console.log(`  ✓ ABE attributes: ${JSON.stringify(response.abeAttributesValidated)}`);
        });

        it('debe registrar el acceso con contexto regulatorio completo (TFM Sección 5.2.2)', async () => {
            // Sincronizar estado del acceso previo al regulador
            for (const [key, value] of doctorCLCtx.stub._state.entries()) {
                await regulatorESCtx.stub.putState(key, value);
            }

            // Verificar que el audit entry tiene TODOS los campos de la transacción típica
            const patientHash = hashPatientId(PATIENT_ES.id);

            const auditResultJSON = await auditContract.auditTrail(
                regulatorESCtx,
                patientHash,
                DATES.AUDIT_FROM,
                DATES.AUDIT_TO
            );
            const auditResult = JSON.parse(auditResultJSON);

            const transferEntry = auditResult.entries.find(
                e => e.action === 'TRANSFER' &&
                     e.result === 'ALLOWED' &&
                     e.applicableLaw === 'GDPR_AND_LEY21663'
            );

            expect(transferEntry).toBeDefined();
            expect(transferEntry.sccId).toBe(SCC_FIXTURES.VALID_ES_CL.sccId);
            expect(transferEntry.abeAttributes).toContain('jurisdiction:CL');
            expect(transferEntry.abeAttributes).toContain('role:doctor');
            expect(transferEntry.abeAttributes).toContain('scc:VALID');
            expect(transferEntry.gdprBasis).toBe('GDPR_Art9_2h_Healthcare');
            expect(transferEntry.ley21663Basis).toBe('LEY21663_Art6_Consent');
            expect(transferEntry.mostRestrictive).toBe('GDPR');

            console.log('\n  Transacción típica (como TFM Sección 5.2.2):');
            console.log(JSON.stringify({
                type:           'ACCESS',
                timestamp:      transferEntry.timestamp,
                patientIdHash:  transferEntry.patientIdHash
                    ? transferEntry.patientIdHash.substring(0, 20) + '...' : 'N/A',
                applicableLaw:  transferEntry.applicableLaw,
                mostRestrictive: transferEntry.mostRestrictive,
                reason:         'GDPR stricter on international transfers (Art.44-46)',
                action:         transferEntry.action,
                result:         transferEntry.result,
                sccId:          transferEntry.sccId,
                abeAttributes:  transferEntry.abeAttributes,
                gdprBasis:      transferEntry.gdprBasis,
                ley21663Basis:  transferEntry.ley21663Basis
            }, null, 2));
        });

        it('debe DENEGAR si atributos ABE no satisfacen la política transnacional', async () => {
            doctorCLCtx.stub.newTransaction();

            // Atributos correctos pero SIN scc:VALID (solo si SC no la agrega)
            // Aquí probamos un actor SIN rol de doctor
            const invalidAttributes = JSON.stringify({
                role:         'nurse',    // No es doctor
                jurisdiction: 'CL'
            });

            const result = await accessContract.accessData(
                doctorCLCtx,
                CONSENT_ID,
                DATA_HASH,
                'CL', 'CL',
                SCC_FIXTURES.VALID_ES_CL.sccId,
                invalidAttributes
            );

            const response = JSON.parse(result);
            expect(response.result).toBe('DENIED');
            expect(response.reason).toBe('ABE_POLICY_NOT_SATISFIED');

            console.log(`  ✓ Enfermera CL rechazada correctamente (no satisface política ABE)`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  4c. AUDITORÍA COMPLETA DEL CASO 4
    // ══════════════════════════════════════════════════════════════════

    describe('4c. Auditoría completa: "GDPR+LEY21663, ALLOWED, SCC_ID, ABE_attrs"', () => {

        it('regulador ES debe ver auditoría sin acceder a datos médicos', async () => {
            // Sincronizar todo el estado acumulado al regulador
            for (const [key, value] of doctorCLCtx.stub._state.entries()) {
                await regulatorESCtx.stub.putState(key, value);
            }

            const patientHash = hashPatientId(PATIENT_ES.id);

            const auditResultJSON = await auditContract.auditTrail(
                regulatorESCtx,
                patientHash,
                DATES.AUDIT_FROM,
                DATES.AUDIT_TO
            );

            const auditResult = JSON.parse(auditResultJSON);

            expect(auditResult.entries.length).toBeGreaterThan(0);

            // El regulador ve QUÉ sucedió, BAJO QUÉ LEY, pero NO los datos médicos
            auditResult.entries.forEach(entry => {
                expect(entry.timestamp).toBeDefined();
                expect(entry.applicableLaw).toBeDefined();
                expect(entry.result).toBeDefined();

                // NUNCA datos médicos en auditoría
                const entryStr = JSON.stringify(entry);
                expect(entryStr).not.toContain('diagnosis');
                expect(entryStr).not.toContain('medications');
                expect(entryStr).not.toContain(PATIENT_ES.name);
            });

            console.log('\n  Tabla de auditoría para regulador ES (AEPD):');
            console.log(`  Total entradas: ${auditResult.entries.length}`);
            console.log('  ─────────────────────────────────────────────────────────');
            auditResult.entries.forEach(e => {
                console.log(`  ${e.timestamp ? e.timestamp.substring(0,19) : 'N/A'} | ${
                    (e.action || '').padEnd(14)} | ${
                    (e.applicableLaw || '').padEnd(20)} | ${
                    (e.result || '').padEnd(7)} | SCC: ${e.sccId || 'N/A'}`);
            });
        });

        it('estadísticas deben reflejar operación transnacional', async () => {
            const patientHash = hashPatientId(PATIENT_ES.id);
            const statsJSON   = await auditContract.getAuditStats(regulatorESCtx, patientHash);
            const stats       = JSON.parse(statsJSON);

            expect(stats.bothLawsOperations).toBeGreaterThan(0);
            expect(stats.transnationalAccesses).toBeGreaterThan(0);

            console.log(`\n  Estadísticas de cumplimiento:`);
            console.log(`  → Total operaciones:       ${stats.totalOperations}`);
            console.log(`  → Operaciones GDPR:        ${stats.gdprOperations}`);
            console.log(`  → Operaciones LEY21663:    ${stats.ley21663Operations}`);
            console.log(`  → Operaciones ambas leyes: ${stats.bothLawsOperations}`);
            console.log(`  → Accesos transnacionales: ${stats.transnationalAccesses}`);
            console.log(`  → Tasa de cumplimiento:    ${stats.complianceRate}`);
        });
    });

    // ══════════════════════════════════════════════════════════════════
    //  RESUMEN DEL CASO 4
    // ══════════════════════════════════════════════════════════════════

    afterAll(() => {
        console.log('\n══════════════════════════════════════════════');
        console.log('  CASO 4: Transferencia Transnacional ES→CL CON SCC');
        console.log('  Resultado TFM esperado: ✓ ACEPTADO CON AUDITORÍA COMPLETA');
        console.log('  Auditoría: "GDPR+LEY21663, ALLOWED, SCC_ID, ABE_attrs"');
        console.log('  Ley más restrictiva aplicada: GDPR');
        console.log('══════════════════════════════════════════════\n');
    });
});
