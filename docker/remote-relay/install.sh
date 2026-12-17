#!/usr/bin/env sh
# LCode 自建远程控制网关免 GitHub 一键安装 / 升级脚本
set -eu

ORIGIN="${RELAY_UPDATE_ORIGIN:-https://code.lemon.vin}"
INSTALL_DIR="${RELAY_INSTALL_DIR:-./lcode-remote-relay}"

echo "[lcode-remote-relay] Fetching latest release manifest from ${ORIGIN} ..."
MANIFEST_JSON="$(curl -fsSL "${ORIGIN}/api/v1/releases/remote-relay/manifest")"

parse_json_field() {
  FIELD="$1"
  if command -v node >/dev/null 2>&1; then
    printf '%s' "${MANIFEST_JSON}" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(String(d['${FIELD}']??''))"
  elif command -v python3 >/dev/null 2>&1; then
    printf '%s' "${MANIFEST_JSON}" | python3 -c "import json,sys;d=json.load(sys.stdin);sys.stdout.write(str(d.get('${FIELD}','')))"
  else
    printf '%s' "${MANIFEST_JSON}" | sed -n "s/.*\"${FIELD}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1
  fi
}

VERSION="$(parse_json_field version)"
BUNDLE_NAME="$(parse_json_field bundleFileName)"
EXPECTED_SHA256="$(parse_json_field bundleSha256)"
BUNDLE_URL="$(parse_json_field bundleUrl)"

if [ -z "${VERSION}" ] || [ -z "${BUNDLE_NAME}" ] || [ -z "${EXPECTED_SHA256}" ]; then
  echo "[lcode-remote-relay] ERROR: invalid manifest response from ${ORIGIN}" >&2
  exit 1
fi

if [ -z "${BUNDLE_URL}" ]; then
  BUNDLE_URL="${ORIGIN}/api/v1/releases/download/v${VERSION}/${BUNDLE_NAME}"
fi

TMP_ARCHIVE="$(mktemp "${TMPDIR:-/tmp}/lcode-relay.XXXXXX.tar.gz")"
cleanup() {
  rm -f "${TMP_ARCHIVE}"
}
trap cleanup EXIT INT TERM

echo "[lcode-remote-relay] Downloading v${VERSION} bundle via Cloudflare streaming proxy ..."
curl -fL "${BUNDLE_URL}" -o "${TMP_ARCHIVE}"

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA256="$(sha256sum "${TMP_ARCHIVE}" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA256="$(shasum -a 256 "${TMP_ARCHIVE}" | awk '{print $1}')"
else
  echo "[lcode-remote-relay] ERROR: sha256sum or shasum is required to verify bundle integrity" >&2
  exit 1
fi

if [ "${ACTUAL_SHA256}" != "${EXPECTED_SHA256}" ]; then
  echo "[lcode-remote-relay] ERROR: SHA-256 mismatch (expected ${EXPECTED_SHA256}, got ${ACTUAL_SHA256})" >&2
  exit 1
fi

mkdir -p "${INSTALL_DIR}/data"
tar -xzf "${TMP_ARCHIVE}" -C "${INSTALL_DIR}"

ENV_FILE="${INSTALL_DIR}/.env"
if [ ! -f "${ENV_FILE}" ]; then
  if command -v openssl >/dev/null 2>&1; then
    GENERATED_KEY="$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=\r\n')"
  else
    GENERATED_KEY="$(head -c 36 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\r\n')"
  fi
  cat > "${ENV_FILE}" <<EOF
REMOTE_ACCESS_KEY=${GENERATED_KEY}
RELAY_BIND_PORT=8787
RELAY_UPDATE_ORIGIN=${ORIGIN}
RELAY_AUTO_UPDATE=true
EOF
  chmod 600 "${ENV_FILE}"
  echo ""
  echo "======================================================================"
  echo " Generated REMOTE_ACCESS_KEY (save this into LCode Desktop Settings):"
  echo " ${GENERATED_KEY}"
  echo "======================================================================"
  echo ""
fi

cd "${INSTALL_DIR}"
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "[lcode-remote-relay] Starting Docker container (v${VERSION}) ..."
  docker compose up -d --build
  echo "[lcode-remote-relay] Done! Configure your HTTPS reverse proxy to 127.0.0.1:8787."
else
  echo "[lcode-remote-relay] Bundle extracted to ${INSTALL_DIR}. Install Docker Compose and run 'docker compose up -d --build'."
fi
