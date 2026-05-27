'use strict';

/**
 * test-data.js — Datos sintéticos para pruebas TFM Blockchain EHR
 *
 * Contiene los 10 pacientes ficticios, 4 médicos y fixtures predefinidos
 * usados en los 5 casos de prueba.
 *
 * Todos los datos son FICTICIOS y cumplen RGPD Art. 35 (datos sintéticos,
 * no datos reales de pacientes). Los IDs reales se pseudonimizan con SHA-256
 * en el chaincode.
 *
 * Referencia: TFM Sección 5.1.4 – Participantes y Escenarios
 *             TFM Sección 6.2  – Datos Analizados
 */

const crypto = require('crypto');

// ─── Pacientes ficticios ───────────────────────────────────────────────────

const PATIENTS = {
    // 5 pacientes españoles
    'ES': [
        { id: 'patient-es-1', name: 'García López, Carmen',    dob: '1975-03-15', jurisdiction: 'ES' },
        { id: 'patient-es-2', name: 'Martínez Ruiz, José',     dob: '1960-07-22', jurisdiction: 'ES' },
        { id: 'patient-es-3', name: 'Fernández Gómez, Ana',    dob: '1988-11-03', jurisdiction: 'ES' },
        { id: 'patient-es-4', name: 'López Sánchez, Miguel',   dob: '1945-09-10', jurisdiction: 'ES' },
        { id: 'patient-es-5', name: 'Rodríguez Torres, Elena', dob: '1993-02-28', jurisdiction: 'ES' }
    ],
    // 5 pacientes chilenos
    'CL': [
        { id: 'patient-cl-1', name: 'González Fuentes, Carlos',   dob: '1970-04-18', jurisdiction: 'CL' },
        { id: 'patient-cl-2', name: 'Muñoz Herrera, María',       dob: '1982-08-05', jurisdiction: 'CL' },
        { id: 'patient-cl-3', name: 'Pérez Contreras, Rodrigo',   dob: '1955-12-20', jurisdiction: 'CL' },
        { id: 'patient-cl-4', name: 'Vega Morales, Isabel',       dob: '1990-01-14', jurisdiction: 'CL' },
        { id: 'patient-cl-5', name: 'Castro Espinoza, Francisco', dob: '1968-06-30', jurisdiction: 'CL' }
    ]
};

// ─── Médicos ficticios ─────────────────────────────────────────────────────

const DOCTORS = {
    'ES': [
        {
            id:           'doctor-es-1',
            name:         'Dr. Vargas Blanco, Alejandro',
            hospital:     'Hospital Universitario La Paz, Madrid',
            speciality:   'cardiology',
            jurisdiction: 'ES',
            mspId:        'OrgESMSP'
        },
        {
            id:           'doctor-es-2',
            name:         'Dra. Moreno Castillo, Patricia',
            hospital:     'Hospital Clínic, Barcelona',
            speciality:   'neurology',
            jurisdiction: 'ES',
            mspId:        'OrgESMSP'
        }
    ],
    'CL': [
        {
            id:           'doctor-cl-1',
            name:         'Dr. Reyes Soto, Patricio',
            hospital:     'Hospital del Salvador, Santiago',
            speciality:   'cardiology',
            jurisdiction: 'CL',
            mspId:        'OrgCLMSP'
        },
        {
            id:           'doctor-cl-2',
            name:         'Dra. Valenzuela Ríos, Catalina',
            hospital:     'Hospital Carlos Van Buren, Valparaíso',
            speciality:   'oncology',
            jurisdiction: 'CL',
            mspId:        'OrgCLMSP'
        }
    ]
};

// ─── SCC predefinidas ──────────────────────────────────────────────────────

const SCC_FIXTURES = {
    // SCC válida ES→CL (usada en Caso 4)
    VALID_ES_CL: {
        sccId:                  'SCC-ES-CL-2026-001',
        originJurisdiction:     'ES',
        destinationJurisdiction: 'CL',
        validUntil:             '2027-12-31T23:59:59Z',
        issuingAuthority:       'European Commission (Implementing Decision 2021/914)'
    },
    // SCC expirada (para tests negativos)
    EXPIRED_ES_CL: {
        sccId:                  'SCC-ES-CL-2025-EXPIRED',
        originJurisdiction:     'ES',
        destinationJurisdiction: 'CL',
        validUntil:             '2024-12-31T23:59:59Z',
        issuingAuthority:       'European Commission (test - expired)'
    }
};

// ─── EHR sintéticos (datos médicos ficticios) ──────────────────────────────

const EHR_SYNTHETIC = {
    'patient-es-1': {
        diagnosis:      'Hipertensión arterial esencial - ICD-10: I10',
        medications:    ['Enalapril 10mg/día', 'AAS 100mg/día'],
        allergies:      ['penicilina'],
        bloodType:      'A+',
        lastVisit:      '2026-04-15',
        physicianNotes: 'Control tensional adecuado. EC en 3 meses.'
    },
    'patient-cl-1': {
        diagnosis:      'Diabetes mellitus tipo 2 - ICD-10: E11',
        medications:    ['Metformina 850mg/12h', 'Atorvastatina 20mg/noche'],
        allergies:      [],
        bloodType:      'O+',
        lastVisit:      '2026-03-20',
        physicianNotes: 'HbA1c 7.2%. Controlar dieta. Seguimiento en 2 meses.'
    }
};

// ─── Hash helper ───────────────────────────────────────────────────────────

function hashPatientId(patientId) {
    return crypto.createHash('sha256').update(patientId).digest('hex');
}

// ─── Data para EHR (simulado) ──────────────────────────────────────────────

function generateFakeDataHash(patientId) {
    return crypto.createHash('sha256')
        .update(`ehr_data_${patientId}_${Date.now()}`)
        .digest('hex');
}

// ─── Timestamps ────────────────────────────────────────────────────────────

const DATES = {
    NOW:       new Date().toISOString(),
    YESTERDAY: new Date(Date.now() - 86400000).toISOString(),
    IN_1_YEAR: new Date(Date.now() + 365 * 86400000).toISOString(),
    IN_2_YEARS: new Date(Date.now() + 730 * 86400000).toISOString(),
    PAST:      '2024-01-01T00:00:00Z',
    AUDIT_FROM: '2026-04-01T00:00:00Z',
    AUDIT_TO:   '2026-06-30T23:59:59Z'
};

module.exports = {
    PATIENTS,
    DOCTORS,
    SCC_FIXTURES,
    EHR_SYNTHETIC,
    DATES,
    hashPatientId,
    generateFakeDataHash
};
