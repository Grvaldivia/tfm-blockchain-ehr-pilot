#!/usr/bin/env bash
# tests/generate-synthetic-data.sh
# =============================================================================
# Genera datos sintéticos de pacientes y registros EHR para pruebas.
#
# Cumplimiento RGPD Art. 89 (procesamiento para investigación):
#   · Todos los datos son completamente ficticios
#   · Ningún dato corresponde a personas reales
#   · Los IDs de paciente reales nunca se almacenan en blockchain
#   · Solo sus hashes SHA-256 pseudonymizados se registran on-chain
#
# Salida: tests/fixtures/synthetic-patients.json
#         tests/fixtures/synthetic-ehr-data.json
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIXTURES_DIR="${SCRIPT_DIR}/fixtures"
mkdir -p "${FIXTURES_DIR}"

GREEN='\033[0;32m'; NC='\033[0m'
log_info() { echo -e "${GREEN}[INFO]${NC} $*"; }

cat > "${FIXTURES_DIR}/synthetic-patients.json" << 'EOF'
{
  "_metadata": {
    "description": "Datos sintéticos para pruebas TFM Blockchain EHR",
    "gdprBasis": "RGPD Art. 89 — datos completamente ficticios para investigación",
    "generated": "2026-01-01T00:00:00Z",
    "realPersonsIncluded": false
  },
  "patientsES": [
    { "id": "PAT-ES-001", "pseudonym": "Paciente-Alpha-ES", "jurisdiction": "ES", "ageGroup": "30-40" },
    { "id": "PAT-ES-002", "pseudonym": "Paciente-Beta-ES",  "jurisdiction": "ES", "ageGroup": "50-60" },
    { "id": "PAT-ES-003", "pseudonym": "Paciente-Gamma-ES", "jurisdiction": "ES", "ageGroup": "20-30" },
    { "id": "PAT-ES-004", "pseudonym": "Paciente-Delta-ES", "jurisdiction": "ES", "ageGroup": "60-70" },
    { "id": "PAT-ES-005", "pseudonym": "Paciente-Epsilon-ES","jurisdiction": "ES", "ageGroup": "40-50" }
  ],
  "patientsCL": [
    { "id": "PAT-CL-001", "pseudonym": "Paciente-Alpha-CL", "jurisdiction": "CL", "ageGroup": "25-35" },
    { "id": "PAT-CL-002", "pseudonym": "Paciente-Beta-CL",  "jurisdiction": "CL", "ageGroup": "45-55" },
    { "id": "PAT-CL-003", "pseudonym": "Paciente-Gamma-CL", "jurisdiction": "CL", "ageGroup": "35-45" },
    { "id": "PAT-CL-004", "pseudonym": "Paciente-Delta-CL", "jurisdiction": "CL", "ageGroup": "55-65" },
    { "id": "PAT-CL-005", "pseudonym": "Paciente-Epsilon-CL","jurisdiction": "CL", "ageGroup": "18-25" }
  ],
  "doctorsES": [
    { "id": "DOC-ES-001", "specialty": "cardiología",  "org": "OrgES", "mspId": "OrgESMSP" },
    { "id": "DOC-ES-002", "specialty": "neurología",   "org": "OrgES", "mspId": "OrgESMSP" }
  ],
  "doctorsCL": [
    { "id": "DOC-CL-001", "specialty": "cardiología",  "org": "OrgCL", "mspId": "OrgCLMSP" },
    { "id": "DOC-CL-002", "specialty": "oncología",    "org": "OrgCL", "mspId": "OrgCLMSP" }
  ]
}
EOF

cat > "${FIXTURES_DIR}/synthetic-ehr-data.json" << 'EOF'
{
  "_metadata": {
    "description": "Registros EHR sintéticos para pruebas — datos completamente ficticios",
    "dataLocation": "OFF-CHAIN (PostgreSQL simulado)",
    "blockchainStores": "SOLO hashes SHA-256 de referencia",
    "realMedicalDataIncluded": false
  },
  "records": [
    {
      "refId": "EHR-ES-001-2026",
      "patientPseudonym": "Paciente-Alpha-ES",
      "diagnosis": "Diagnóstico sintético A (datos ficticios)",
      "dataHashSHA256": "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
      "createdAt": "2026-01-10T10:00:00Z",
      "encryptionAlgo": "AES-256-GCM",
      "abePolicy": "(role:doctor AND jurisdiction:ES)"
    },
    {
      "refId": "EHR-CL-001-2026",
      "patientPseudonym": "Paciente-Alpha-CL",
      "diagnosis": "Diagnóstico sintético B (datos ficticios)",
      "dataHashSHA256": "b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3",
      "createdAt": "2026-01-11T10:00:00Z",
      "encryptionAlgo": "AES-256-GCM",
      "abePolicy": "(role:doctor AND jurisdiction:CL)"
    },
    {
      "refId": "EHR-TRANS-001-2026",
      "patientPseudonym": "Paciente-Beta-ES",
      "diagnosis": "Diagnóstico transnacional sintético (datos ficticios)",
      "dataHashSHA256": "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4",
      "createdAt": "2026-01-12T10:00:00Z",
      "encryptionAlgo": "AES-256-GCM",
      "abePolicy": "(role:doctor AND jurisdiction:ES) OR (role:doctor AND jurisdiction:CL AND scc:VALID)"
    }
  ]
}
EOF

log_info "Datos sintéticos generados:"
log_info "  → ${FIXTURES_DIR}/synthetic-patients.json"
log_info "  → ${FIXTURES_DIR}/synthetic-ehr-data.json"

# Calcular hashes SHA-256 de los IDs de paciente (lo que iría on-chain)
log_info ""
log_info "Hashes SHA-256 de IDs de paciente (para blockchain):"
echo "─────────────────────────────────────────────────────"
for pid in "PAT-ES-001" "PAT-ES-002" "PAT-CL-001" "PAT-CL-002"; do
    hash=$(echo -n "${pid}" | sha256sum | awk '{print $1}')
    echo "  ${pid} → ${hash:0:20}..."
done
echo "─────────────────────────────────────────────────────"
log_info "✓ Generación completada"
