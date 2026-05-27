#!/usr/bin/env bash
# deployment/install-chaincode.sh
# =============================================================================
# Empaqueta, instala, aprueba y confirma el chaincode EHR en los 3 canales
# siguiendo el ciclo de vida de Fabric 2.x (peer lifecycle chaincode).
#
# Prerequisitos:
#   · instantiate-channel.sh ejecutado exitosamente
#   · Node.js 18+ instalado
#   · npm install ejecutado en chaincode-js/
#
# Uso:
#   cd tfm-blockchain-ehr-pilot
#   ./deployment/install-chaincode.sh
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONFIG_DIR="${ROOT_DIR}/fabric-config"
CRYPTO_DIR="${ROOT_DIR}/crypto-material"
ARTIFACTS_DIR="${ROOT_DIR}/channel-artifacts"
CHAINCODE_DIR="${ROOT_DIR}/chaincode-js"

export FABRIC_CFG_PATH="${CONFIG_DIR}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log_info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*"; }

ORDERER_CA="${CRYPTO_DIR}/ordererOrganizations/orderer.tfm-ehr.net/orderers/orderer1.orderer.tfm-ehr.net/msp/tlscacerts/tlsca.orderer.tfm-ehr.net-cert.pem"
ORDERER_ADDR="orderer1.orderer.tfm-ehr.net:7050"
CC_NAME="ehr-chaincode"
CC_VERSION="1.0"
CC_SEQUENCE="1"
CC_LANG="node"
CC_PACKAGE="${ARTIFACTS_DIR}/${CC_NAME}.tar.gz"
DELAY=3

# ─── Configuración de peers ────────────────────────────────────────────────────
set_peer_env_es() {
    export CORE_PEER_LOCALMSPID="OrgESMSP"
    export CORE_PEER_TLS_ENABLED="true"
    export CORE_PEER_ADDRESS="peer0.org-es.tfm-ehr.net:7051"
    export CORE_PEER_TLS_ROOTCERT_FILE="${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/peers/peer0.org-es.tfm-ehr.net/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/users/Admin@org-es.tfm-ehr.net/msp"
}

set_peer_env_cl() {
    export CORE_PEER_LOCALMSPID="OrgCLMSP"
    export CORE_PEER_TLS_ENABLED="true"
    export CORE_PEER_ADDRESS="peer0.org-cl.tfm-ehr.net:9051"
    export CORE_PEER_TLS_ROOTCERT_FILE="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/peers/peer0.org-cl.tfm-ehr.net/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/users/Admin@org-cl.tfm-ehr.net/msp"
}

# ─── 1. Instalar dependencias npm ─────────────────────────────────────────────
install_npm_deps() {
    log_info "Instalando dependencias npm del chaincode..."
    pushd "${CHAINCODE_DIR}" > /dev/null
    npm install --omit=dev
    popd > /dev/null
    log_info "  ✓ npm install completado"
}

# ─── 2. Empaquetar chaincode ──────────────────────────────────────────────────
package_chaincode() {
    log_info "Empaquetando chaincode: ${CC_NAME} v${CC_VERSION} (${CC_LANG})"
    set_peer_env_es  # requiere algún peer en contexto para 'peer lifecycle'

    peer lifecycle chaincode package "${CC_PACKAGE}" \
        --path "${CHAINCODE_DIR}" \
        --lang "${CC_LANG}" \
        --label "${CC_NAME}_${CC_VERSION}"

    log_info "  ✓ Paquete: ${CC_PACKAGE}"
}

# ─── 3. Instalar en peers ES ──────────────────────────────────────────────────
install_on_es() {
    log_info "Instalando chaincode en peer0.org-es..."
    set_peer_env_es
    peer lifecycle chaincode install "${CC_PACKAGE}"
    log_info "  ✓ Instalado en peer0.org-es"
    sleep "${DELAY}"
}

# ─── 4. Instalar en peers CL ──────────────────────────────────────────────────
install_on_cl() {
    log_info "Instalando chaincode en peer0.org-cl..."
    set_peer_env_cl
    peer lifecycle chaincode install "${CC_PACKAGE}"
    log_info "  ✓ Instalado en peer0.org-cl"
    sleep "${DELAY}"
}

# ─── 5. Obtener Package ID ────────────────────────────────────────────────────
get_package_id() {
    set_peer_env_es
    CC_PACKAGE_ID=$(peer lifecycle chaincode queryinstalled \
        --output json 2>/dev/null | \
        python3 -c "import sys,json; pkgs=json.load(sys.stdin).get('installed_chaincodes',[]);
label='${CC_NAME}_${CC_VERSION}';
pkg=[p for p in pkgs if p['label']==label];
print(pkg[0]['package_id'] if pkg else '')" 2>/dev/null || echo "")

    if [[ -z "${CC_PACKAGE_ID}" ]]; then
        log_error "No se pudo obtener el Package ID. Verifica que el chaincode está instalado."
        exit 1
    fi

    export CC_PACKAGE_ID
    log_info "  Package ID: ${CC_PACKAGE_ID}"
}

# ─── 6. Aprobar para OrgES ────────────────────────────────────────────────────
approve_for_es() {
    log_info "Aprobando definición del chaincode para OrgES..."
    set_peer_env_es
    peer lifecycle chaincode approveformyorg \
        -o "${ORDERER_ADDR}" \
        --channelID "canal-audit" \
        --name "${CC_NAME}" \
        --version "${CC_VERSION}" \
        --package-id "${CC_PACKAGE_ID}" \
        --sequence "${CC_SEQUENCE}" \
        --tls \
        --cafile "${ORDERER_CA}"
    log_info "  ✓ Aprobado por OrgES"
    sleep "${DELAY}"
}

# ─── 7. Aprobar para OrgCL ────────────────────────────────────────────────────
approve_for_cl() {
    log_info "Aprobando definición del chaincode para OrgCL..."
    set_peer_env_cl
    peer lifecycle chaincode approveformyorg \
        -o "${ORDERER_ADDR}" \
        --channelID "canal-audit" \
        --name "${CC_NAME}" \
        --version "${CC_VERSION}" \
        --package-id "${CC_PACKAGE_ID}" \
        --sequence "${CC_SEQUENCE}" \
        --tls \
        --cafile "${ORDERER_CA}"
    log_info "  ✓ Aprobado por OrgCL"
    sleep "${DELAY}"
}

# ─── 8. Verificar readiness ───────────────────────────────────────────────────
check_commit_readiness() {
    log_info "Verificando readiness para commit en canal-audit..."
    set_peer_env_es
    peer lifecycle chaincode checkcommitreadiness \
        --channelID "canal-audit" \
        --name "${CC_NAME}" \
        --version "${CC_VERSION}" \
        --sequence "${CC_SEQUENCE}" \
        --output json \
        --tls \
        --cafile "${ORDERER_CA}"
}

# ─── 9. Commit del chaincode ──────────────────────────────────────────────────
commit_chaincode() {
    local channel=$1
    log_info "Committing chaincode en canal: ${channel}..."

    set_peer_env_es

    # Construir lista de peer-addresses para endorsement de ambas orgs (en canal-audit)
    local extra_args=()
    if [[ "${channel}" == "canal-audit" ]]; then
        PEER_CL_TLS="${CRYPTO_DIR}/peerOrganizations/org-cl.tfm-ehr.net/peers/peer0.org-cl.tfm-ehr.net/tls/ca.crt"
        extra_args=(
            "--peerAddresses" "peer0.org-cl.tfm-ehr.net:9051"
            "--tlsRootCertFiles" "${PEER_CL_TLS}"
        )
    fi

    peer lifecycle chaincode commit \
        -o "${ORDERER_ADDR}" \
        --channelID "${channel}" \
        --name "${CC_NAME}" \
        --version "${CC_VERSION}" \
        --sequence "${CC_SEQUENCE}" \
        --tls \
        --cafile "${ORDERER_CA}" \
        --peerAddresses "peer0.org-es.tfm-ehr.net:7051" \
        --tlsRootCertFiles "${CRYPTO_DIR}/peerOrganizations/org-es.tfm-ehr.net/peers/peer0.org-es.tfm-ehr.net/tls/ca.crt" \
        "${extra_args[@]}"

    log_info "  ✓ Chaincode committed en ${channel}"
    sleep "${DELAY}"
}

# ─── 10. Verificar instalación ────────────────────────────────────────────────
verify_chaincode() {
    log_info "Verificando chaincode instalado y committed..."
    set_peer_env_es
    peer lifecycle chaincode querycommitted \
        --channelID "canal-audit" \
        --name "${CC_NAME}" \
        --output json \
        --tls \
        --cafile "${ORDERER_CA}"
}

# ─── Configurar variable de entorno ABE en peers ──────────────────────────────
set_abe_env_warning() {
    log_warn "IMPORTANTE: Configurar ABE_MASTER_SECRET en producción."
    log_warn "  Actualmente se utiliza el valor por defecto del código."
    log_warn "  En producción, inyectar via:"
    log_warn "  peer node start -e ABE_MASTER_SECRET=<secreto-seguro>"
    log_warn "  O via ConfigMap/Secret de Kubernetes."
}

# ─── Main ─────────────────────────────────────────────────────────────────────
main() {
    echo "============================================================"
    echo "  TFM Blockchain EHR — Instalación del Chaincode"
    echo "  ${CC_NAME} v${CC_VERSION} | Node.js | 4 contratos"
    echo "============================================================"

    install_npm_deps
    package_chaincode
    install_on_es
    install_on_cl
    get_package_id

    # Aprobar para cada canal con las orgs correspondientes
    approve_for_es
    approve_for_cl
    check_commit_readiness

    # Commit en los 3 canales
    commit_chaincode "canal-es"
    commit_chaincode "canal-cl"
    commit_chaincode "canal-audit"

    verify_chaincode
    set_abe_env_warning

    echo ""
    echo "============================================================"
    log_info "✓ CHAINCODE INSTALADO Y ACTIVO EN LOS 3 CANALES"
    echo ""
    echo "  Contratos disponibles:"
    echo "    · ConsentContract.initConsent"
    echo "    · ConsentContract.registerSCC"
    echo "    · AccessControlContract.accessData"
    echo "    · RevocationContract.revokeConsent"
    echo "    · AuditTrailContract.auditTrail"
    echo ""
    echo "  Para ejecutar tests unitarios (sin red Fabric):"
    echo "    npm test"
    echo "============================================================"
}

main "$@"
