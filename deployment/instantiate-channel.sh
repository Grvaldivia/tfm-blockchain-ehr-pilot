#!/usr/bin/env bash
# deployment/instantiate-channel.sh
# =============================================================================
# Levanta la red Fabric (docker-compose), crea los 3 canales y une los peers.
#
# Prerequisitos:
#   · create-identities.sh ejecutado exitosamente
#   · Docker y docker-compose en PATH
#   · Variables de entorno FABRIC_CFG_PATH apuntando a fabric-config/
#
# Uso:
#   cd tfm-blockchain-ehr-pilot
#   ./deployment/instantiate-channel.sh
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONFIG_DIR="${ROOT_DIR}/fabric-config"
CRYPTO_DIR="${ROOT_DIR}/crypto-material"
ARTIFACTS_DIR="${ROOT_DIR}/channel-artifacts"

export FABRIC_CFG_PATH="${CONFIG_DIR}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log_info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*"; }

ORDERER_CA="${CRYPTO_DIR}/ordererOrganizations/orderer.tfm-ehr.net/orderers/orderer1.orderer.tfm-ehr.net/msp/tlscacerts/tlsca.orderer.tfm-ehr.net-cert.pem"
ORDERER_ADDR="orderer1.orderer.tfm-ehr.net:7050"
DELAY=3

# ─── Funciones helper ─────────────────────────────────────────────────────────

set_peer_env_es() {  # peer0.org-es
    export CORE_PEER_LOCALMSPID="OrgESMSP"
    export CORE_PEER_TLS_ENABLED="true"
    export CORE_PEER_ADDRESS="peer0.org-es.tfm-ehr.net:7051"
    export CORE_PEER_TLS_ROOTCERT_FILE="${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/peers/peer0.org-es.tfm-ehr.net/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/users/Admin@org-es.tfm-ehr.net/msp"
}

set_peer_env_es1() {  # peer1.org-es
    export CORE_PEER_LOCALMSPID="OrgESMSP"
    export CORE_PEER_TLS_ENABLED="true"
    export CORE_PEER_ADDRESS="peer1.org-es.tfm-ehr.net:8051"
    export CORE_PEER_TLS_ROOTCERT_FILE="${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/peers/peer1.org-es.tfm-ehr.net/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/users/Admin@org-es.tfm-ehr.net/msp"
}

set_peer_env_cl() {  # peer0.org-cl
    export CORE_PEER_LOCALMSPID="OrgCLMSP"
    export CORE_PEER_TLS_ENABLED="true"
    export CORE_PEER_ADDRESS="peer0.org-cl.tfm-ehr.net:9051"
    export CORE_PEER_TLS_ROOTCERT_FILE="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/peers/peer0.org-cl.tfm-ehr.net/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/users/Admin@org-cl.tfm-ehr.net/msp"
}

set_peer_env_cl1() {  # peer1.org-cl
    export CORE_PEER_LOCALMSPID="OrgCLMSP"
    export CORE_PEER_TLS_ENABLED="true"
    export CORE_PEER_ADDRESS="peer1.org-cl.tfm-ehr.net:10051"
    export CORE_PEER_TLS_ROOTCERT_FILE="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/peers/peer1.org-cl.tfm-ehr.net/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/users/Admin@org-cl.tfm-ehr.net/msp"
}

# ─── 1. Levantar red Docker ────────────────────────────────────────────────────
start_network() {
    log_info "Levantando red Hyperledger Fabric con docker-compose..."
    docker compose -f "${CONFIG_DIR}/docker-compose.yml" up -d

    log_info "Esperando que los peers y orderer estén listos (${DELAY}0s)..."
    sleep $((DELAY * 10))
    log_info "  ✓ Red iniciada"
}

# ─── 2. Crear canales ─────────────────────────────────────────────────────────
create_channel() {
    local channel=$1
    local tx_file="${ARTIFACTS_DIR}/${channel}.tx"
    local block_file="${ARTIFACTS_DIR}/${channel}.block"

    log_info "Creando canal: ${channel}"
    peer channel create \
        -o "${ORDERER_ADDR}" \
        -c "${channel}" \
        -f "${tx_file}" \
        --outputBlock "${block_file}" \
        --tls \
        --cafile "${ORDERER_CA}"
    log_info "  ✓ Canal ${channel} creado → ${block_file}"
    sleep "${DELAY}"
}

# ─── 3. Unir peers a canales ──────────────────────────────────────────────────
join_peer_to_channel() {
    local channel=$1
    local block_file="${ARTIFACTS_DIR}/${channel}.block"

    peer channel join \
        -b "${block_file}" \
        --tls \
        --cafile "${ORDERER_CA}"
    log_info "  ✓ Peer unido al canal ${channel}"
    sleep "${DELAY}"
}

# ─── 4. Actualizar anchor peers ──────────────────────────────────────────────
update_anchor_peers() {
    local channel=$1
    local org=$2
    local update_file="${ARTIFACTS_DIR}/${org}anchors.tx"

    peer channel update \
        -o "${ORDERER_ADDR}" \
        -c "${channel}" \
        -f "${update_file}" \
        --tls \
        --cafile "${ORDERER_CA}"
    log_info "  ✓ Anchor peer actualizado: ${org} en ${channel}"
    sleep "${DELAY}"
}

# ─── Main ─────────────────────────────────────────────────────────────────────
main() {
    echo "============================================================"
    echo "  TFM Blockchain EHR — Instanciación de Canales"
    echo "  Canales: canal-es | canal-cl | canal-audit"
    echo "============================================================"

    # Verificar que el material criptográfico existe
    if [[ ! -f "${ARTIFACTS_DIR}/genesis.block" ]]; then
        log_error "genesis.block no encontrado. Ejecuta create-identities.sh primero."
        exit 1
    fi

    start_network

    # ─── canal-es: solo OrgES ──────────────────────────────────────────────
    log_info "=== Configurando canal-es (OrgES) ==="
    set_peer_env_es
    create_channel "canal-es"
    join_peer_to_channel "canal-es"
    set_peer_env_es1
    join_peer_to_channel "canal-es"

    # ─── canal-cl: solo OrgCL ──────────────────────────────────────────────
    log_info "=== Configurando canal-cl (OrgCL) ==="
    set_peer_env_cl
    create_channel "canal-cl"
    join_peer_to_channel "canal-cl"
    set_peer_env_cl1
    join_peer_to_channel "canal-cl"

    # ─── canal-audit: OrgES + OrgCL ───────────────────────────────────────
    log_info "=== Configurando canal-audit (OrgES + OrgCL) ==="
    set_peer_env_es
    create_channel "canal-audit"
    join_peer_to_channel "canal-audit"
    update_anchor_peers "canal-audit" "OrgESMSP"

    set_peer_env_es1
    join_peer_to_channel "canal-audit"

    set_peer_env_cl
    join_peer_to_channel "canal-audit"
    update_anchor_peers "canal-audit" "OrgCLMSP"

    set_peer_env_cl1
    join_peer_to_channel "canal-audit"

    echo ""
    echo "============================================================"
    log_info "✓ CANALES INSTANCIADOS EXITOSAMENTE"
    echo "  canal-es    → peer0/peer1.org-es (GDPR)"
    echo "  canal-cl    → peer0/peer1.org-cl (Ley 21.663)"
    echo "  canal-audit → todos los peers (GDPR + Ley 21.663, SCC)"
    echo ""
    echo "  Next step:"
    echo "  ./deployment/install-chaincode.sh"
    echo "============================================================"
}

main "$@"
