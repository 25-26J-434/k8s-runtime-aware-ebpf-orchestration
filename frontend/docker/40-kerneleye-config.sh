#!/bin/sh
# Writes the UI runtime config at container start (runs from /docker-entrypoint.d/).
# KERNELEYE_API_BASE:
#   ""  (default) -> same origin; nginx proxies /api, /ws, /metrics to the daemon
#   URL           -> the browser calls that URL directly, e.g. https://kerneleye-api.example.com
#   KERNELEYE_CLUSTER_NAME -> display name for the cluster in the UI
set -eu

CONFIG_FILE=/usr/share/nginx/html/config.js

json_escape() {
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

API_BASE="$(json_escape "${KERNELEYE_API_BASE:-}")"
CLUSTER_NAME="$(json_escape "${KERNELEYE_CLUSTER_NAME:-}")"

cat > "$CONFIG_FILE" <<EOF
window.__KERNELEYE_CONFIG__ = { apiBase: "${API_BASE}", clusterName: "${CLUSTER_NAME}" };
EOF

echo "kerneleye: wrote ${CONFIG_FILE} (apiBase='${KERNELEYE_API_BASE:-}' upstream='${KERNELEYE_API_UPSTREAM:-}')"
