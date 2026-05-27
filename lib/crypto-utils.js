'use strict';

/**
 * crypto-utils.js — Utilidades criptográficas para el sistema TFM Blockchain EHR
 *
 * Funciones:
 *   - sha256(input)               : hash SHA-256 para pseudonimización (RGPD Art. 4(5))
 *   - generateId(prefix)          : ID único para consentimientos y transacciones
 *   - encryptAES256GCM(plaintext, key) : cifrado AES-256-GCM (datos en reposo)
 *   - decryptAES256GCM(envelope, key)  : descifrado AES-256-GCM
 *
 * Referencia: TFM Sección 5.1.0.B – Modelo de Cifrado
 */

const crypto = require('crypto');

/**
 * Calcula SHA-256 de un string o Buffer.
 * Usado para pseudonimización de IDs de pacientes (RGPD Art. 4(5)).
 * @param {string|Buffer} input
 * @returns {string} hex digest
 */
function sha256(input) {
    return crypto
        .createHash('sha256')
        .update(typeof input === 'string' ? input : input.toString())
        .digest('hex');
}

/**
 * Genera un ID único alfanumérico con prefijo opcional.
 * @param {string} prefix - Prefijo, e.g. 'CST-', 'SCC-', 'AUD-'
 * @returns {string}
 */
function generateId(prefix = '') {
    const timestamp = Date.now().toString(36).toUpperCase();
    const randomPart = crypto.randomBytes(6).toString('hex').toUpperCase();
    return `${prefix}${timestamp}-${randomPart}`;
}

/**
 * Cifra datos con AES-256-GCM.
 * La clave debe ser de 32 bytes (256 bits). Si se proporciona como hex string,
 * se convierte. Si tiene menos de 32 bytes, se rellena con PBKDF2.
 *
 * Retorna un objeto con: { iv, encrypted, authTag } (todos en hex).
 *
 * Referencia: TFM Sección 5.1.0.B – Flujo de cifrado, paso 3.
 *
 * @param {string|Buffer} plaintext
 * @param {string|Buffer} key - 32 bytes o hex string de 64 chars
 * @returns {{ iv: string, encrypted: string, authTag: string }}
 */
function encryptAES256GCM(plaintext, key) {
    const keyBuffer = _normalizeKey(key);
    const iv = crypto.randomBytes(12); // GCM standard: 96-bit IV

    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv);
    const encryptedParts = [
        cipher.update(Buffer.from(plaintext.toString(), 'utf8')),
        cipher.final()
    ];
    const encrypted = Buffer.concat(encryptedParts);
    const authTag = cipher.getAuthTag(); // 128-bit authentication tag

    return {
        iv: iv.toString('hex'),
        encrypted: encrypted.toString('hex'),
        authTag: authTag.toString('hex')
    };
}

/**
 * Descifra datos cifrados con AES-256-GCM.
 * Lanza error si el tag de autenticación no es válido (integridad comprometida).
 *
 * @param {{ iv: string, encrypted: string, authTag: string }} envelope
 * @param {string|Buffer} key
 * @returns {string} plaintext
 */
function decryptAES256GCM(envelope, key) {
    const keyBuffer = _normalizeKey(key);
    const iv = Buffer.from(envelope.iv, 'hex');
    const authTag = Buffer.from(envelope.authTag, 'hex');
    const encryptedData = Buffer.from(envelope.encrypted, 'hex');

    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer, iv);
    decipher.setAuthTag(authTag);

    const decryptedParts = [
        decipher.update(encryptedData),
        decipher.final()
    ];
    return Buffer.concat(decryptedParts).toString('utf8');
}

/**
 * Genera una clave AES-256 aleatoria (32 bytes).
 * @returns {Buffer}
 */
function generateAESKey() {
    return crypto.randomBytes(32);
}

/**
 * Normaliza una clave a Buffer de 32 bytes.
 * @private
 */
function _normalizeKey(key) {
    if (Buffer.isBuffer(key)) {
        if (key.length === 32) return key;
        // Derive 32-byte key via SHA-256 if wrong size
        return crypto.createHash('sha256').update(key).digest();
    }
    if (typeof key === 'string') {
        if (key.length === 64) {
            // Assume 64-char hex string = 32 bytes
            return Buffer.from(key, 'hex');
        }
        // Derive 32-byte key from arbitrary string
        return crypto.createHash('sha256').update(key).digest();
    }
    throw new Error('INVALID_KEY: Key must be a Buffer or string');
}

module.exports = {
    sha256,
    generateId,
    encryptAES256GCM,
    decryptAES256GCM,
    generateAESKey
};
