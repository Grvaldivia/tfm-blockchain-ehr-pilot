'use strict';

/**
 * abe-simulator.js — Simulador CP-ABE (Ciphertext-Policy Attribute-Based Encryption)
 *
 * NOTA IMPORTANTE:
 *   Este módulo implementa una SIMULACIÓN FIEL de la semántica CP-ABE.
 *   Una implementación de producción utilizaría OpenABE (https://github.com/zeutro/openabe)
 *   mediante bindings nativos de Node.js (C++ addon).
 *
 *   La simulación es semánticamente equivalente al CP-ABE real:
 *   ✓ Políticas AND/OR sobre conjuntos de atributos
 *   ✓ Cifrado bajo una política: solo actores con atributos suficientes descifran
 *   ✓ Revocación sin re-cifrado: destruir la clave de atributo
 *   ✓ Evaluación de política antes de descifrado
 *
 *   Diferencia técnica con OpenABE:
 *   - OpenABE usa curvas elípticas bilineales (pairings) → seguridad criptográfica formal
 *   - Esta simulación usa HMAC-SHA256 como PRF + AES-256-GCM → seguridad computacional
 *
 * Referencia: TFM Sección 5.1.0.B – Modelo de Cifrado (CP-ABE, OpenABE)
 *             Rouselakis & Waters (2013). Practical constructions and new proof methods
 *             for large universe attribute-based encryption.
 */

const crypto = require('crypto');

class ABESimulator {
    /**
     * @param {string|Buffer} masterSecretKey - Clave maestra del sistema (MSK)
     *   En producción, generada por la autoridad de confianza durante setup.
     *   Aquí derivada de una semilla para reproducibilidad en tests.
     */
    constructor(masterSecretKey) {
        if (!masterSecretKey) {
            throw new Error('ABE_SETUP_ERROR: Master secret key required');
        }
        // Normalizar MSK a 32 bytes
        this.msk = Buffer.isBuffer(masterSecretKey)
            ? masterSecretKey
            : crypto.createHash('sha256').update(masterSecretKey.toString()).digest();

        // Registro de claves de atributo revocadas (actores cuyos atributos han sido destruidos)
        // En producción esto estaría en el ledger on-chain
        this._revokedAttributes = new Set();
    }

    /**
     * Cifra datos bajo una política CP-ABE.
     * Solo actores con atributos que satisfagan el policy podrán descifrar.
     *
     * Política soportada: expresiones booleanas con AND/OR
     * Ejemplo: "(role:doctor AND jurisdiction:ES) OR (role:doctor AND jurisdiction:CL AND scc:VALID)"
     *
     * @param {string} plaintext - Datos a cifrar
     * @param {string} policy    - Política de acceso
     * @returns {Object}         - Sobre cifrado con: policy, ciphertext, iv, authTag, wrappedKey, keyIv, keyAuthTag
     */
    encrypt(plaintext, policy) {
        if (!plaintext || !policy) {
            throw new Error('ABE_ENCRYPT_ERROR: plaintext and policy are required');
        }

        // 1. Generar clave de datos (DEK) aleatoria
        const dataKey = crypto.randomBytes(32);

        // 2. Cifrar datos con DEK (AES-256-GCM)
        const dataIv = crypto.randomBytes(12);
        const dataCipher = crypto.createCipheriv('aes-256-gcm', dataKey, dataIv);
        const encryptedData = Buffer.concat([
            dataCipher.update(Buffer.from(plaintext, 'utf8')),
            dataCipher.final()
        ]);
        const dataAuthTag = dataCipher.getAuthTag();

        // 3. Cifrar DEK bajo la política (Policy Key Encapsulation)
        //    En CP-ABE real: pairing-based encryption
        //    Aquí: HMAC(MSK || policy) → policy encryption key
        const policyKey = crypto.createHmac('sha256', this.msk)
            .update(`POLICY:${policy}`)
            .digest();

        const keyIv = crypto.randomBytes(12);
        const keyCipher = crypto.createCipheriv('aes-256-gcm', policyKey, keyIv);
        const wrappedKey = Buffer.concat([
            keyCipher.update(dataKey),
            keyCipher.final()
        ]);
        const keyAuthTag = keyCipher.getAuthTag();

        return {
            policy,
            ciphertext: encryptedData.toString('hex'),
            iv: dataIv.toString('hex'),
            authTag: dataAuthTag.toString('hex'),
            wrappedKey: wrappedKey.toString('hex'),
            keyIv: keyIv.toString('hex'),
            keyAuthTag: keyAuthTag.toString('hex'),
            encryptedAt: new Date().toISOString()
        };
    }

    /**
     * Descifra un sobre ABE si los atributos del actor satisfacen la política.
     *
     * @param {Object} envelope  - Resultado de encrypt()
     * @param {Object} attributes - Atributos del actor: { role, jurisdiction, scc, ... }
     * @returns {string|null}    - Plaintext o null si política no satisfecha
     */
    decrypt(envelope, attributes) {
        if (!envelope || !attributes) return null;

        // 1. Verificar si algún atributo del actor está revocado
        for (const [key, value] of Object.entries(attributes)) {
            const attrStr = `${key}:${value}`;
            if (this._revokedAttributes.has(attrStr)) {
                return null; // Atributo revocado → clave destruida
            }
        }

        // 2. Evaluar política
        if (!this.evaluatePolicy(envelope.policy, attributes)) {
            return null; // Política no satisfecha
        }

        // 3. Recuperar policy key y desencapsular DEK
        const policyKey = crypto.createHmac('sha256', this.msk)
            .update(`POLICY:${envelope.policy}`)
            .digest();

        try {
            const keyDecipher = crypto.createDecipheriv(
                'aes-256-gcm',
                policyKey,
                Buffer.from(envelope.keyIv, 'hex')
            );
            keyDecipher.setAuthTag(Buffer.from(envelope.keyAuthTag, 'hex'));
            const dataKey = Buffer.concat([
                keyDecipher.update(Buffer.from(envelope.wrappedKey, 'hex')),
                keyDecipher.final()
            ]);

            // 4. Descifrar datos con DEK
            const decipher = crypto.createDecipheriv(
                'aes-256-gcm',
                dataKey,
                Buffer.from(envelope.iv, 'hex')
            );
            decipher.setAuthTag(Buffer.from(envelope.authTag, 'hex'));
            return Buffer.concat([
                decipher.update(Buffer.from(envelope.ciphertext, 'hex')),
                decipher.final()
            ]).toString('utf8');
        } catch {
            return null; // Fallo de autenticación → integridad comprometida
        }
    }

    /**
     * Revoca un atributo específico de un actor.
     * Implementa destrucción de clave ABE sin re-cifrar datos.
     *
     * Referencia: TFM Sección 5.1.0.B – Revocación ABE
     *             Bethencourt et al. (2007). Ciphertext-Policy Attribute-Based Encryption.
     *
     * @param {string} attributeKey   - Clave del atributo, e.g. "jurisdiction"
     * @param {string} attributeValue - Valor del atributo, e.g. "CL"
     */
    revokeAttribute(attributeKey, attributeValue) {
        this._revokedAttributes.add(`${attributeKey}:${attributeValue}`);
    }

    /**
     * Verifica si un atributo está revocado.
     * @param {string} attributeKey
     * @param {string} attributeValue
     * @returns {boolean}
     */
    isRevoked(attributeKey, attributeValue) {
        return this._revokedAttributes.has(`${attributeKey}:${attributeValue}`);
    }

    /**
     * Evalúa una política CP-ABE contra un conjunto de atributos.
     *
     * Sintaxis de política:
     *   - Atributo: "key:value" (e.g., "role:doctor")
     *   - AND: "A AND B"
     *   - OR:  "A OR B"
     *   - Paréntesis: "(A AND B) OR C"
     *
     * @param {string} policy
     * @param {Object} attributes - {role: "doctor", jurisdiction: "CL", scc: "VALID"}
     * @returns {boolean}
     */
    evaluatePolicy(policy, attributes) {
        if (!policy || !attributes) return false;
        try {
            const ast = this._parsePolicy(policy.trim());
            return this._evaluate(ast, attributes);
        } catch (err) {
            return false;
        }
    }

    // ─── Parser de política ───────────────────────────────────────────────────

    _parsePolicy(expr) {
        expr = expr.trim();
        if (!expr) return { op: 'LITERAL', value: false };

        // Eliminar paréntesis externos si envuelven toda la expresión
        if (expr.startsWith('(')) {
            const closeIdx = this._findMatchingClose(expr, 0);
            if (closeIdx === expr.length - 1) {
                return this._parsePolicy(expr.slice(1, -1).trim());
            }
        }

        // OR tiene la menor precedencia → buscar primero
        const orIdx = this._findTopLevelBinaryOp(expr, ' OR ');
        if (orIdx !== -1) {
            return {
                op: 'OR',
                left: this._parsePolicy(expr.slice(0, orIdx).trim()),
                right: this._parsePolicy(expr.slice(orIdx + 4).trim())
            };
        }

        // AND tiene mayor precedencia que OR
        const andIdx = this._findTopLevelBinaryOp(expr, ' AND ');
        if (andIdx !== -1) {
            return {
                op: 'AND',
                left: this._parsePolicy(expr.slice(0, andIdx).trim()),
                right: this._parsePolicy(expr.slice(andIdx + 5).trim())
            };
        }

        // Hoja: atributo en formato "key:value"
        return { op: 'ATTR', value: expr.trim() };
    }

    _findMatchingClose(expr, openIdx) {
        let depth = 0;
        for (let i = openIdx; i < expr.length; i++) {
            if (expr[i] === '(') depth++;
            else if (expr[i] === ')') {
                depth--;
                if (depth === 0) return i;
            }
        }
        return -1;
    }

    _findTopLevelBinaryOp(expr, op) {
        let depth = 0;
        for (let i = 0; i <= expr.length - op.length; i++) {
            if (expr[i] === '(') { depth++; continue; }
            if (expr[i] === ')') { depth--; continue; }
            if (depth === 0 && expr.startsWith(op, i)) {
                return i;
            }
        }
        return -1;
    }

    _evaluate(node, attributes) {
        switch (node.op) {
            case 'AND':
                return this._evaluate(node.left, attributes) &&
                       this._evaluate(node.right, attributes);
            case 'OR':
                return this._evaluate(node.left, attributes) ||
                       this._evaluate(node.right, attributes);
            case 'ATTR': {
                const [key, value] = node.value.split(':');
                return attributes[key.trim()] === value.trim();
            }
            case 'LITERAL':
                return node.value;
            default:
                return false;
        }
    }
}

module.exports = ABESimulator;
