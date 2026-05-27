'use strict';

/**
 * index.js — Punto de entrada del chaincode TFM Blockchain EHR
 *
 * Exporta los cuatro contratos que componen el chaincode:
 *   1. ConsentContract      — Gestión de consentimientos y SCC
 *   2. AccessControlContract — Control de acceso multi-jurisdiccional
 *   3. RevocationContract   — Revocación y derecho al olvido
 *   4. AuditTrailContract   — Auditoría on-chain para reguladores
 *
 * Patrón: Multi-contract chaincode (Hyperledger Fabric 2.5)
 * Todos los contratos comparten el mismo world state (canal).
 *
 * Referencia: TFM Sección 5.1.2.A, Hyperledger Fabric docs
 * https://hyperledger-fabric.readthedocs.io/en/release-2.5/
 */

const ConsentContract       = require('./consent-contract');
const AccessControlContract = require('./access-control');
const RevocationContract    = require('./revocation-contract');
const AuditTrailContract    = require('./audit-trail');

module.exports.contracts = [
    ConsentContract,
    AccessControlContract,
    RevocationContract,
    AuditTrailContract
];
