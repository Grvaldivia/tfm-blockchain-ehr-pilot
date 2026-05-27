'use strict';

/**
 * ChaincodeMockStub.js — Stub de prueba para contratos Hyperledger Fabric
 *
 * Simula el comportamiento del ChaincodeStub de fabric-shim sin necesitar
 * una red Fabric real. Permite ejecutar tests unitarios de los contratos
 * en entorno local con Jest.
 *
 * Implementa:
 *   - getState / putState
 *   - createCompositeKey / getStateByPartialCompositeKey
 *   - getTxID / getTxTimestamp
 *   - setEvent
 *   - clientIdentity (ID, MSPID, atributos X.509)
 *
 * Referencia: Hyperledger Fabric fabric-shim MockStub API
 * https://hyperledger.github.io/fabric-chaincode-node/
 */

const crypto = require('crypto');

// ─── MockStub ──────────────────────────────────────────────────────────────

class MockStub {
    /**
     * @param {string} name     - Nombre del stub (identificador del test)
     * @param {string} mspId    - MSPID del actor (e.g., 'OrgESMSP', 'OrgCLMSP')
     * @param {string} actorId  - DN del actor en formato X.509
     * @param {Object} actorAttributes - Atributos del actor { role, jurisdiction, ... }
     */
    constructor(name = 'MockStub', mspId = 'OrgESMSP', actorId = null, actorAttributes = {}) {
        this.name             = name;
        this.mspId            = mspId;
        this.actorId          = actorId || `x509::/CN=${name}_user,O=Org,C=ES//CN=CA,O=Org,C=ES`;
        this.actorAttributes  = actorAttributes;

        // Estado en memoria (world state simulado)
        this._state           = new Map();
        this._events          = [];
        this._txId            = this._generateTxId();
        this._txTimestamp     = { seconds: { low: Math.floor(Date.now() / 1000) } };
    }

    // ─── State operations ────────────────────────────────────────────────────

    async putState(key, value) {
        if (!key) throw new Error('MockStub.putState: key is required');
        this._state.set(key, Buffer.isBuffer(value) ? value : Buffer.from(value));
    }

    async getState(key) {
        const val = this._state.get(key);
        return val !== undefined ? val : Buffer.alloc(0);
    }

    async deleteState(key) {
        this._state.delete(key);
    }

    // ─── Composite keys ─────────────────────────────────────────────────────

    /**
     * Crea una composite key al estilo Fabric.
     * Formato: \0{objectType}\0{attr1}\0{attr2}\0...\0
     */
    createCompositeKey(objectType, attributes) {
        const parts = ['\0', objectType, '\0', ...attributes.join('\0'), '\0'].join('');
        return parts;
    }

    /**
     * Itera sobre todas las claves que empiecen con el composite key parcial.
     * Retorna un iterador async compatible con for...of y .next()
     */
    async getStateByPartialCompositeKey(objectType, attributes) {
        const prefix = this.createCompositeKey(objectType, attributes);
        const results = [];

        for (const [key, value] of this._state.entries()) {
            if (key.startsWith(`\0${objectType}\0`)) {
                // Verificar que los atributos del prefijo coinciden
                const keyParts = key.slice(1).split('\0').filter(p => p.length > 0);
                const prefixParts = [objectType, ...attributes];
                const matches = prefixParts.every((p, i) => keyParts[i] === p);
                if (matches) {
                    results.push({ key, value });
                }
            }
        }

        return this._createIterator(results);
    }

    async getStateByRange(startKey, endKey) {
        const results = [];
        for (const [key, value] of this._state.entries()) {
            if (key >= startKey && (endKey === '' || key < endKey)) {
                results.push({ key, value });
            }
        }
        return this._createIterator(results);
    }

    // ─── Transaction context ─────────────────────────────────────────────────

    getTxID() {
        return this._txId;
    }

    getTxTimestamp() {
        return this._txTimestamp;
    }

    /**
     * Simula registrar un evento. Accessible en tests con getEvents().
     */
    setEvent(name, payload) {
        this._events.push({
            name,
            payload: Buffer.isBuffer(payload) ? payload : Buffer.from(payload),
            payloadJSON: (() => {
                try { return JSON.parse(payload.toString()); }
                catch { return null; }
            })()
        });
    }

    // ─── Test utilities ──────────────────────────────────────────────────────

    /** Retorna todos los eventos emitidos durante la transacción */
    getEvents() {
        return this._events;
    }

    /** Retorna el evento más reciente con el nombre dado */
    getLastEvent(name) {
        return [...this._events].reverse().find(e => e.name === name);
    }

    /** Limpia eventos (para reusar stub entre transacciones) */
    clearEvents() {
        this._events = [];
    }

    /** Inicia nueva transacción (nuevo TX ID) */
    newTransaction() {
        this._txId = this._generateTxId();
        this._txTimestamp = { seconds: { low: Math.floor(Date.now() / 1000) } };
        this.clearEvents();
    }

    /** Vuelca todo el estado (para debugging en tests) */
    dumpState() {
        const dump = {};
        for (const [key, value] of this._state.entries()) {
            try {
                dump[key] = JSON.parse(value.toString());
            } catch {
                dump[key] = value.toString();
            }
        }
        return dump;
    }

    // ─── Helpers privados ────────────────────────────────────────────────────

    _generateTxId() {
        return `tx_${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
    }

    _createIterator(items) {
        let index = 0;
        return {
            next: async () => {
                if (index < items.length) {
                    const item = items[index++];
                    return {
                        done:  false,
                        value: {
                            key:   item.key,
                            value: item.value
                        }
                    };
                }
                return { done: true, value: null };
            },
            close: async () => {}
        };
    }
}

// ─── MockContext ───────────────────────────────────────────────────────────

/**
 * Simula el Context de fabric-contract-api.
 * Expone stub y clientIdentity.
 */
class MockContext {
    /**
     * @param {string} mspId         - MSPID de la organización ('OrgESMSP' | 'OrgCLMSP')
     * @param {Object} actorAttribs  - Atributos del actor { role, jurisdiction, speciality }
     * @param {string} actorXName    - Nombre común del actor para el DN X.509
     */
    constructor(mspId = 'OrgESMSP', actorAttribs = {}, actorXName = null) {
        // Generar DN X.509 realista
        const cn     = actorXName || `actor_${mspId.toLowerCase()}`;
        const org    = mspId.replace('MSP', '').replace('Org', 'Hospital');
        const country = mspId.includes('CL') ? 'CL' : 'ES';
        const actorId = `x509::/CN=${cn},O=${org},C=${country}//CN=CA-${country},O=${org},C=${country}`;

        this.stub = new MockStub(`ctx_${mspId}`, mspId, actorId, actorAttribs);

        // Simula ClientIdentity de Fabric
        this.clientIdentity = {
            getID:       () => actorId,
            getMSPID:    () => mspId,
            getIDBytes:  () => Buffer.from(actorId),
            getAttributeValue: (attr) => {
                // Leer de atributos explícitos o inferir del ID
                if (actorAttribs[attr] !== undefined) {
                    return actorAttribs[attr];
                }
                return null;
            },
            assertAttributeValue: (attr, value) => {
                return actorAttribs[attr] === value;
            }
        };
    }

    /** Shortcut para getState del stub */
    async getState(key) {
        return this.stub.getState(key);
    }
}

// ─── Factory helpers ────────────────────────────────────────────────────────

/**
 * Crea un contexto para actor médico español (Org-ES).
 * @param {string} speciality
 */
function createDoctorESContext(speciality = 'general') {
    return new MockContext('OrgESMSP', {
        role:        'doctor',
        jurisdiction: 'ES',
        speciality
    }, `doctor_es_${speciality}`);
}

/**
 * Crea un contexto para actor médico chileno (Org-CL).
 * @param {string} speciality
 */
function createDoctorCLContext(speciality = 'general') {
    return new MockContext('OrgCLMSP', {
        role:         'doctor',
        jurisdiction: 'CL',
        speciality
    }, `doctor_cl_${speciality}`);
}

/**
 * Crea un contexto para paciente español (puede revocar su propio consentimiento).
 */
function createPatientESContext(patientName = 'patient_es') {
    return new MockContext('OrgESMSP', {
        role:         'patient',
        jurisdiction: 'ES'
    }, patientName);
}

/**
 * Crea un contexto para paciente chileno.
 */
function createPatientCLContext(patientName = 'patient_cl') {
    return new MockContext('OrgCLMSP', {
        role:         'patient',
        jurisdiction: 'CL'
    }, patientName);
}

/**
 * Crea un contexto de regulador (AEPD o SERNAC) para consultas de auditoría.
 */
function createRegulatorESContext() {
    return new MockContext('OrgESMSP', {
        role:         'regulator',
        jurisdiction: 'ES',
        organization: 'AEPD'
    }, 'AEPD_inspector');
}

function createRegulatorCLContext() {
    return new MockContext('OrgCLMSP', {
        role:         'regulator',
        jurisdiction: 'CL',
        organization: 'SERNAC'
    }, 'SERNAC_inspector');
}

module.exports = {
    MockStub,
    MockContext,
    createDoctorESContext,
    createDoctorCLContext,
    createPatientESContext,
    createPatientCLContext,
    createRegulatorESContext,
    createRegulatorCLContext
};
