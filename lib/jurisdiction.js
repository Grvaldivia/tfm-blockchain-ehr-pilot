'use strict';

/**
 * jurisdiction.js — Lógica regulatoria multi-jurisdiccional
 *
 * Determina qué ley(es) aplican en función de la jurisdicción de origen y destino,
 * si se requieren Standard Contractual Clauses (RGPD Art. 46), y las políticas ABE
 * correspondientes a cada contexto regulatorio.
 *
 * Jurisdicciones soportadas:
 *   ES → España (RGPD + LOPD-GDD)
 *   CL → Chile (Ley 19.628 + Ley 21.663)
 *
 * Referencia: TFM Sección 4 (Marco Regulatorio), 5.3.1, 5.3.3
 */

/** Conjunto de leyes posibles */
const LAWS = {
    GDPR:          'GDPR',
    LEY21663:      'LEY21663',
    GDPR_AND_LEY:  'GDPR_AND_LEY21663'
};

/** Propósitos médicos legítimos (RGPD Art. 9(2)(h), Ley 21.663 Art. 6) */
const LEGITIMATE_PURPOSES = new Set([
    'MEDICAL_TREATMENT',
    'PREVENTIVE_MEDICINE',
    'MEDICAL_DIAGNOSIS',
    'HEALTHCARE_DELIVERY',
    'CLINICAL_RESEARCH',
    'EMERGENCY',
    'PUBLIC_HEALTH'
]);

/**
 * Determina la(s) ley(es) aplicable(s) a una transferencia.
 *
 * Principio rector: lex loci protectionis unido al principio de ley más restrictiva
 * para transferencias transnacionales.
 *
 * Ref: RGPD Art. 44-46; Ley 21.663 Art. 5
 *
 * @param {string} originJurisdiction      - 'ES' | 'CL'
 * @param {string} destinationJurisdiction - 'ES' | 'CL'
 * @returns {string} Nombre de ley aplicable (LAWS.*)
 */
function determineApplicableLaw(originJurisdiction, destinationJurisdiction) {
    if (originJurisdiction === 'ES' && destinationJurisdiction === 'ES') {
        return LAWS.GDPR;        // RGPD + LOPD-GDD
    }
    if (originJurisdiction === 'CL' && destinationJurisdiction === 'CL') {
        return LAWS.LEY21663;    // Ley 19.628 + Ley 21.663
    }
    // Transferencia transnacional: AMBAS leyes aplican simultáneamente
    return LAWS.GDPR_AND_LEY;
}

/**
 * Determina la ley más restrictiva cuando aplican dos jurisdicciones.
 *
 * Análisis jurídico documentado (TFM Sección 5.3.3):
 * En conflicto RGPD Art. 44 vs Ley 21.663 Art. 5 sobre transferencias:
 * RGPD es más restrictivo (requiere SCC explícitas, plazo revocación
 * sin excepción por "obligaciones legales",  Art. 17 más estricto).
 *
 * LIMITACIÓN (Sección 5.3.4 Limitación 3): este análisis es precompilado.
 * En conflictos no previstos, se requiere análisis jurídico manual.
 *
 * @param {string} applicableLaw
 * @returns {string}
 */
function getMostRestrictiveLaw(applicableLaw) {
    if (applicableLaw === LAWS.GDPR_AND_LEY) {
        return LAWS.GDPR; // GDPR es más restrictivo en transferencias internacionales
    }
    return applicableLaw;
}

/**
 * Determina si una transferencia requiere SCC (RGPD Art. 46(2)(c)).
 *
 * Chile no está en la lista de países adecuados de la CE.
 * → Transferencia ES→CL requiere SCC obligatoriamente (RGPD Art. 46).
 * → Transferencia CL→ES: Ley 21.663 no exige SCC saliente, pero en la
 *   práctica se registra SCC para garantizar equivalencia de protección.
 *
 * @param {string} originJurisdiction
 * @param {string} destinationJurisdiction
 * @returns {boolean}
 */
function requiresSCC(originJurisdiction, destinationJurisdiction) {
    // Transferencia desde espacio RGPD (EU) hacia afuera: SCC obligatoria
    if (originJurisdiction === 'ES' && destinationJurisdiction === 'CL') {
        return true;
    }
    // CL→ES: GDPR aplica sobre el receptor, idealmente SCC también
    if (originJurisdiction === 'CL' && destinationJurisdiction === 'ES') {
        return true; // Aplicamos principio de equivalencia de protección
    }
    return false; // Intra-jurisdiccional: no requiere SCC
}

/**
 * Valida que el propósito de la transferencia sea legítimo bajo ambos marcos.
 * @param {string} purpose
 * @returns {boolean}
 */
function isLegitimatePurpose(purpose) {
    return LEGITIMATE_PURPOSES.has(purpose);
}

/**
 * Valida el estado de un consentimiento.
 * Comprueba: existencia, estado ACTIVE, no expirado.
 *
 * @param {Object|null} consent - Registro de consentimiento
 * @param {string} now          - ISO 8601 timestamp actual
 * @returns {{ valid: boolean, reason?: string }}
 */
function validateConsentValidity(consent, now) {
    if (!consent) {
        return { valid: false, reason: 'CONSENT_NOT_FOUND' };
    }
    if (consent.status === 'REVOKED') {
        return { valid: false, reason: 'CONSENT_REVOKED', revokedAt: consent.revokedAt };
    }
    if (consent.status === 'EXPIRED') {
        return { valid: false, reason: 'CONSENT_EXPIRED' };
    }
    if (consent.expiresAt && consent.expiresAt < now) {
        return { valid: false, reason: 'CONSENT_EXPIRED', expiredAt: consent.expiresAt };
    }
    return { valid: true };
}

/**
 * Genera la política ABE correspondiente a un contexto de transferencia.
 *
 * Política intra-ES:  "(role:doctor AND jurisdiction:ES)"
 * Política intra-CL:  "(role:doctor AND jurisdiction:CL)"
 * Política trans:     "(role:doctor AND jurisdiction:ES) OR
 *                      (role:doctor AND jurisdiction:CL AND scc:VALID)"
 *
 * Referencia: TFM Sección 5.1.0.B – Modelo de Cifrado
 *
 * @param {string} applicableLaw - LAWS.*
 * @returns {string} política ABE
 */
function getABEPolicy(applicableLaw) {
    switch (applicableLaw) {
        case LAWS.GDPR:
            return '(role:doctor AND jurisdiction:ES)';
        case LAWS.LEY21663:
            return '(role:doctor AND jurisdiction:CL)';
        case LAWS.GDPR_AND_LEY:
            return '(role:doctor AND jurisdiction:ES) OR (role:doctor AND jurisdiction:CL AND scc:VALID)';
        default:
            throw new Error(`UNKNOWN_LAW: ${applicableLaw}`);
    }
}

/**
 * Construye el contexto regulatorio completo para registrar on-chain.
 * Formato estándar del TFM (Sección 5.2.2).
 *
 * @param {Object} params
 * @returns {Object}
 */
function buildRegulatoryContext(params) {
    const {
        originJurisdiction,
        destinationJurisdiction,
        action,
        result,
        reason,
        actorIdHash,
        patientIdHash,
        dataHash,
        sccId,
        abeAttributes,
        certX509
    } = params;

    const applicableLaw = determineApplicableLaw(originJurisdiction, destinationJurisdiction);
    const mostRestrictive = getMostRestrictiveLaw(applicableLaw);

    return {
        docType: 'AUDIT',
        timestamp: new Date().toISOString(),
        originJurisdiction,
        destinationJurisdiction,
        applicableLaw,
        mostRestrictive,
        action,           // READ | WRITE | TRANSFER | REVOKE
        result,           // ALLOWED | DENIED
        reason: reason || null,
        patientIdHash,    // SHA-256 (nunca PII en claro)
        actorIdHash,      // SHA-256 del certificado X.509
        dataHash: dataHash || null,
        sccId: sccId || null,
        abeAttributes: abeAttributes || [],
        certX509: certX509 || null,
        // Campos de compliance explícitos
        gdprBasis: (applicableLaw === LAWS.GDPR || applicableLaw === LAWS.GDPR_AND_LEY)
            ? 'GDPR_Art9_2h_Healthcare' : null,
        ley21663Basis: (applicableLaw === LAWS.LEY21663 || applicableLaw === LAWS.GDPR_AND_LEY)
            ? 'LEY21663_Art6_Consent' : null
    };
}

module.exports = {
    LAWS,
    LEGITIMATE_PURPOSES,
    determineApplicableLaw,
    getMostRestrictiveLaw,
    requiresSCC,
    isLegitimatePurpose,
    validateConsentValidity,
    getABEPolicy,
    buildRegulatoryContext
};
