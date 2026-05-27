#!/usr/bin/env bash
# deployment/create-identities.sh
# =============================================================================
# Genera el material criptográfico (certificados TLS + MSP) usando cryptogen
# para todas las organizaciones del piloto TFM Blockchain EHR.
#
# Prerequisitos:
#   · Hyperledger Fabric binaries en PATH (peer, orderer, cryptogen, configtxgen)
#     Descarga: https://github.com/hyperledger/fabric/releases/tag/v2.5.4
#   · Docker 24+ en ejecución
#
# Uso:
#   cd tfm-blockchain-ehr-pilot
#   chmod +x deployment/create-identities.sh
#   ./deployment/create-identities.sh
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONFIG_DIR="${ROOT_DIR}/fabric-config"
CRYPTO_DIR="${ROOT_DIR}/crypto-material"
ARTIFACTS_DIR="${ROOT_DIR}/channel-artifacts"

# Colores para log
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log_info()    { echo -e "${GREEN}[INFO]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC} $*"; }

# ─── Verificar prerrequisitos ─────────────────────────────────────────────────
check_prerequisites() {
    log_info "Verificando prerequisites..."
    for cmd in cryptogen configtxgen docker; do
        if ! command -v "${cmd}" &>/dev/null; then
            log_error "Herramienta '${cmd}' no encontrada en PATH."
            log_error "Instala Hyperledger Fabric binaries v2.5.4:"
            log_error "  curl -sSL https://bit.ly/2ysbOFE | bash -s -- 2.5.4 1.5.7"
            exit 1
        fi
    done
    log_info "  ✓ cryptogen, configtxgen, docker disponibles"
}

# ─── Limpiar material previo ──────────────────────────────────────────────────
clean_previous() {
    log_info "Limpiando material criptográfico anterior..."
    rm -rf "${CRYPTO_DIR}" "${ARTIFACTS_DIR}"
    mkdir -p "${ARTIFACTS_DIR}"
    log_info "  ✓ Directorios limpios"
}

# ─── Generar material criptográfico ──────────────────────────────────────────
generate_crypto() {
    log_info "Generando certificados con cryptogen..."
    cryptogen generate \
        --config="${CONFIG_DIR}/crypto-config.yaml" \
        --output="${CRYPTO_DIR}"
    log_info "  ✓ Material criptográfico generado en ${CRYPTO_DIR}"
}

# ─── Generar genesis block ────────────────────────────────────────────────────
generate_genesis() {
    log_info "Generando genesis block (Raft orderer)..."
    configtxgen \
        -configPath "${CONFIG_DIR}" \
        -profile SistemaEHRGenesis \
        -channelID system-channel \
        -outputBlock "${ARTIFACTS_DIR}/genesis.block"
    log_info "  ✓ Genesis block: ${ARTIFACTS_DIR}/genesis.block"
}

# ─── Generar channel transactions ─────────────────────────────────────────────
generate_channel_txs() {
    log_info "Generando channel configuration transactions..."

    for channel in canal-es canal-cl canal-audit; do
        # Mapear canal a profile de configtx.yaml
        case "${channel}" in
            canal-es)    profile="CanalESChannel" ;;
            canal-cl)    profile="CanalCLChannel" ;;
            canal-audit) profile="CanalAuditChannel" ;;
        esac

        configtxgen \
            -configPath "${CONFIG_DIR}" \
            -profile "${profile}" \
            -channelID "${channel}" \
            -outputCreateChannelTx "${ARTIFACTS_DIR}/${channel}.tx"
        log_info "  ✓ ${channel}.tx generado (profile: ${profile})"
    done
}

# ─── Generar anchor peer updates ─────────────────────────────────────────────
generate_anchor_peers() {
    log_info "Generando anchor peer updates..."

    configtxgen \
        -configPath "${CONFIG_DIR}" \
        -profile CanalAuditChannel \
        -channelID canal-audit \
        -asOrg OrgESMSP \
        -outputAnchorPeersUpdate "${ARTIFACTS_DIR}/OrgESMSPanchors.tx"

    configtxgen \
        -configPath "${CONFIG_DIR}" \
        -profile CanalAuditChannel \
        -channelID canal-audit \
        -asOrg OrgCLMSP \
        -outputAnchorPeersUpdate "${ARTIFACTS_DIR}/OrgCLMSPanchors.tx"

    log_info "  ✓ Anchor peer updates generados"
}

# ─── Main ─────────────────────────────────────────────────────────────────────
main() {
    echo "============================================================"
    echo "  TFM Blockchain EHR — Generación de Identidades"
    echo "  Hyperledger Fabric 2.5 | 2 Orgs | 1 Orderer Raft"
    echo "============================================================"

    check_prerequisites
    clean_previous
    generate_crypto
    generate_genesis
    generate_channel_txs
    generate_anchor_peers

    echo ""
    echo "============================================================"
    log_info "✓ IDENTIDADES GENERADAS EXITOSAMENTE"
    echo "  Directorio: ${CRYPTO_DIR}"
    echo "  Artifacts:  ${ARTIFACTS_DIR}"
    echo ""
    echo "  Next step:"
    echo "  ./deployment/instantiate-channel.sh"
    echo "============================================================"
}

main "$@"
