# TFM Blockchain EHR Pilot

**Interoperabilidad Transnacional de Historiales Clínicos mediante Blockchain**  
*Master en Transformación Digital — Trabajo de Fin de Máster*

---

## Resumen del sistema

Este piloto implementa un sistema blockchain para el intercambio seguro de historiales clínicos electrónicos (EHR) entre España y Chile, garantizando:

- **Privacidad**: CP-ABE (Ciphertext-Policy Attribute-Based Encryption) + AES-256-GCM
- **Cumplimiento regulatorio multi-jurisdiccional**: RGPD (España) + Ley 21.663 (Chile)
- **Transferencias transnacionales**: RGPD Art. 46 (Cláusulas Contractuales Tipo / SCC)
- **Derecho al olvido**: RGPD Art. 17 — datos off-chain revocables, auditoría on-chain inmutable
- **Inmutabilidad de auditoría**: Hash SHA-256 permanente, datos médicos nunca en blockchain

### Arquitectura

```
Hyperledger Fabric 2.5
├── OrgES (Hospital España) — peers: [peer0, peer1].org-es.tfm-ehr.net
├── OrgCL (Hospital Chile)  — peers: [peer0, peer1].org-cl.tfm-ehr.net
├── Orderer (Raft)          — orderer1.orderer.tfm-ehr.net
│
├── canal-es    → OrgES only     → GDPR + LOPD-GDD
├── canal-cl    → OrgCL only     → Ley 21.663 + Ley 19.628
└── canal-audit → OrgES + OrgCL → Auditoría reguladores (AEPD / SERNAC)

Smart Contracts (Node.js, fabric-contract-api 2.5.0):
  ├── ConsentContract       — RGPD Art. 7/9: gestión de consentimiento + SCC
  ├── AccessControlContract — CP-ABE policy enforcement multi-jurisdiccional
  ├── RevocationContract    — RGPD Art. 17: revocación + derecho al olvido
  └── AuditTrailContract    — Auditoría regulatoria sin exposición de datos médicos

Off-chain (fuera del alcance de este piloto):
  └── PostgreSQL — datos médicos cifrados AES-256-GCM (referenciados por hash)
```

---

## Requisitos del sistema

### Para ejecutar los tests (sin red Fabric)

- **Node.js 18+** (`node --version`)
- **npm 9+** (`npm --version`)

### Para despliegue completo en red Fabric

- **Docker 24+** con Docker Compose v2
- **Hyperledger Fabric 2.5.4** binaries (`peer`, `orderer`, `cryptogen`, `configtxgen`)

```bash
# Instalar binarios Fabric (Linux/macOS):
curl -sSL https://bit.ly/2ysbOFE | bash -s -- 2.5.4 1.5.7
export PATH=$PATH:$(pwd)/bin
```

---

## Instalación y ejecución rápida

### 1. Clonar e instalar dependencias

```bash
git clone <repositorio>
cd tfm-blockchain-ehr-pilot

# Dependencias de testing (raíz)
npm install

# Dependencias del chaincode
cd chaincode-js && npm install && cd ..
```

### 2. Ejecutar los 5 casos de prueba

```bash
# Todos los casos a la vez
npm test

# Con cobertura de código
npm run test:coverage

# Caso específico
npm run test:case1   # ES-ES intra-jurisdiccional
npm run test:case2   # CL-CL intra-jurisdiccional
npm run test:case3   # ES→CL transnacional DENEGADO (sin SCC)
npm run test:case4   # ES→CL transnacional AUTORIZADO (con SCC)
npm run test:case5   # Revocación + Derecho al olvido
```

### 3. Generar datos sintéticos

```bash
chmod +x tests/generate-synthetic-data.sh
./tests/generate-synthetic-data.sh
```

---

## Casos de prueba (TFM Sección 5.1)

| # | Caso | Jurisdicción | SCC | Resultado esperado |
|---|------|-------------|-----|-------------------|
| 1 | Transferencia intra-ES | ES → ES | No req. | ✓ PERMITIDO, GDPR Art. 9(2)(h) |
| 2 | Transferencia intra-CL | CL → CL | No req. | ✓ PERMITIDO, Ley 21.663 Art. 6 |
| 3 | Transferencia transnacional denegada | ES → CL | Ausente/inválida | ✗ DENEGADO, SCC_REQUIRED |
| 4 | Transferencia transnacional autorizada | ES → CL | SCC válida | ✓ PERMITIDO, GDPR+LEY21663, MÁS_RESTRICTIVO=GDPR |
| 5 | Revocación y derecho al olvido | ES (revocado) | — | ✓ REVOCACIÓN EXITOSA, POST-ACCESO DENEGADO |

### Salida esperada de `npm test`

```
PASS tests/test-case-1-intra-es.js
PASS tests/test-case-2-intra-cl.js
PASS tests/test-case-3-transnational-denied.js
PASS tests/test-case-4-transnational-allowed.js
PASS tests/test-case-5-revocation.js

Test Suites: 5 passed, 5 total
Tests:       ~40 passed
```

---

## Despliegue en red Fabric (opcional)

```bash
# Paso 1: Generar material criptográfico
chmod +x deployment/*.sh
./deployment/create-identities.sh

# Paso 2: Levantar red y crear canales
./deployment/instantiate-channel.sh

# Paso 3: Instalar y activar chaincode
./deployment/install-chaincode.sh
```

> **IMPORTANTE**: La variable de entorno `ABE_MASTER_SECRET` debe configurarse con un valor seguro antes del despliegue en producción. Ver `deployment/install-chaincode.sh` para instrucciones.

---

## Estructura del proyecto

```
tfm-blockchain-ehr-pilot/
├── chaincode-js/                    # Chaincode Node.js (Hyperledger Fabric 2.5)
│   ├── lib/
│   │   ├── crypto-utils.js          # SHA-256, AES-256-GCM, generadores
│   │   ├── abe-simulator.js         # Simulación CP-ABE (AND/OR policies)
│   │   └── jurisdiction.js          # Lógica regulatoria ES/CL/transnacional
│   ├── consent-contract.js          # RGPD Art. 7/9: consentimiento + SCC
│   ├── access-control.js            # CP-ABE enforcement multi-jurisdiccional
│   ├── revocation-contract.js       # RGPD Art. 17: revocación + olvido
│   ├── audit-trail.js               # Auditoría regulatoria on-chain
│   ├── index.js                     # Entry point (exports 4 contracts)
│   └── package.json
│
├── tests/
│   ├── helpers/
│   │   ├── ChaincodeMockStub.js     # Mock Fabric ChaincodeStub (sin red real)
│   │   └── test-data.js             # Pacientes/médicos sintéticos (RGPD Art. 89)
│   ├── test-case-1-intra-es.js      # Caso 1: ES-ES
│   ├── test-case-2-intra-cl.js      # Caso 2: CL-CL
│   ├── test-case-3-transnational-denied.js   # Caso 3: Denegado
│   ├── test-case-4-transnational-allowed.js  # Caso 4: Autorizado SCC
│   ├── test-case-5-revocation.js    # Caso 5: Revocación
│   └── generate-synthetic-data.sh   # Genera fixtures JSON
│
├── fabric-config/
│   ├── configtx.yaml                # Perfiles de canal + organizaciones
│   ├── crypto-config.yaml           # Cryptogen: orgs, peers, usuarios
│   ├── docker-compose.yml           # Red Fabric completa (1 orderer, 4 peers, 2 CAs)
│   └── channel-config.json          # Descripción lógica de canales
│
├── deployment/
│   ├── create-identities.sh         # cryptogen + configtxgen
│   ├── instantiate-channel.sh       # docker-compose + peer channel create/join
│   └── install-chaincode.sh         # peer lifecycle chaincode (package/install/approve/commit)
│
├── package.json                     # Jest runner (tests sin red Fabric)
├── .gitignore
└── README.md                        # Este archivo
```

---

## Decisiones de diseño clave (TFM Sección 4)

### CP-ABE: Simulación vs. Implementación real

La implementación utiliza una **simulación de CP-ABE** basada en HMAC-SHA256 + AES-256-GCM dado que:
- Las librerías CP-ABE nativas (OpenABE, Charm-Crypto) son C++/Python, no compatibles directamente con Node.js chaincode
- El comportamiento lógico (evaluación de políticas AND/OR, control de acceso basado en atributos) es funcionalmente correcto
- En producción se reemplazaría por llamadas a un servicio ABE externo (ej. Go-ABE via sidecar)

**Lo que sí es correcto**: la arquitectura, las políticas, el flujo regulatorio y la lógica de control de acceso.

### Contradicción 1: Inmutabilidad vs. Derecho al Olvido (RGPD Art. 17)

**Solución implementada**:
- **On-chain (inmutable)**: hashes SHA-256 pseudonymizados, registros de auditoría, estado de consentimiento (REVOKED)
- **Off-chain (revocable)**: datos médicos reales en PostgreSQL, cifrados AES-256-GCM, eliminables sin rastro

> La blockchain no almacena datos médicos, solo sus hashes. La revocación destruye las claves ABE y marca el consentimiento como REVOKED en la cadena.

### Contradicción 2: Privacidad vs. Auditoría Regulatoria

**Solución implementada**:
- `AuditTrailContract` expone entradas de auditoría **sin** incluir los datos médicos (solo acción, ley aplicable, timestamp, resultado)
- Los reguladores (AEPD/SERNAC) pueden auditar el canal `canal-audit` sin acceder al contenido clínico

---

## Cumplimiento normativo

| Requisito | Norma | Implementación |
|-----------|-------|---------------|
| Consentimiento explícito | RGPD Art. 7/9 | `ConsentContract.initConsent()` |
| Transferencia internacional | RGPD Art. 46 | SCC en `ConsentContract.registerSCC()` |
| Derecho al olvido | RGPD Art. 17 | `RevocationContract.revokeConsent()` |
| Minimización de datos | RGPD Art. 5(1)(c) | Solo hashes on-chain, datos off-chain |
| Pseudonymización | RGPD Art. 4(5) | SHA-256 de IDs de paciente |
| Consentimiento libre | Ley 21.663 Art. 6 | `ConsentContract.initConsent()` |
| Derecho supresión | Ley 21.663 Art. 18 | `RevocationContract.revokeConsent()` |
| SCC bilateral | RGPD Art. 46 + Ley 21.663 | `ConsentContract.registerSCC()` |

---

## Limitaciones conocidas (TFM Sección 5.3)

1. **ABE simulado**: política evaluada correctamente, pero sin seguridad criptográfica formal (solo para prueba de concepto)
2. **Borrado off-chain**: el smart contract no puede verificar criptográficamente que los datos fueron eliminados; confía en el operador de la BD
3. **Escala**: piloto con 2 organizaciones; entornos reales requieren gestión de membresía dinámica
4. **Latencia**: Hyperledger Fabric ~0.5-2s por transacción (no apto para sistemas de tiempo real)

---

## Licencia

MIT — Ver LICENSE para detalles.

*TFM — Master en Transformación Digital*
