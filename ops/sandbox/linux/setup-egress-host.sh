#!/usr/bin/env bash
# FEAT-20.5 (Task 2.6): Idempotent Linux host setup & rollback for Teleharness sandbox & egress proxy.
# Sets up:
#   1. Internal Docker network `teleharness-sbx` (--internal, no direct internet routing)
#   2. Privileged runner `/usr/local/libexec/teleharness-tenant-run` (root:root 0755)
#   3. Sudoers rule `/etc/sudoers.d/teleharness-tenant-runner` (validated via visudo -cf)
#   4. Config `/etc/teleharness/tenant-runner.json` (root:root 0600) with sandbox image & egress_proxy
#   5. Shared secret `/etc/teleharness/egress.env` (root:teleharness 0640)
#   6. Systemd unit `/etc/systemd/system/teleharness-egress.service` (listens on teleharness-sbx gateway:3128)
#
# Usage:
#   sudo bash ops/sandbox/linux/setup-egress-host.sh [--image teleharness-sandbox:v1] [--portal-url http://127.0.0.1:4190]
#   sudo bash ops/sandbox/linux/setup-egress-host.sh --rollback
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
NETWORK_NAME="${TELEHARNESS_SBX_NETWORK:-teleharness-sbx}"
SUBNET="${TELEHARNESS_SBX_SUBNET:-172.30.0.0/24}"
GATEWAY="${TELEHARNESS_SBX_GATEWAY:-172.30.0.1}"
EGRESS_PORT="${TELEHARNESS_EGRESS_PORT:-3128}"
PORTAL_URL="${TELEHARNESS_PORTAL_INTERNAL_URL:-http://127.0.0.1:4190}"
SANDBOX_IMAGE="${TELEHARNESS_SANDBOX_IMAGE:-teleharness-sandbox:v1}"
SERVICE_USER="${TELEHARNESS_SERVICE_USER:-teleharness}"
TENANT_ROOT="${TELEHARNESS_TENANT_ROOT:-/srv/teleharness/restore/C/Users/USER/.teleharness-tenants}"
NODE_BIN="${TELEHARNESS_NODE_BIN:-/opt/teleharness/node/bin/node}"
ROLLBACK=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rollback) ROLLBACK=1; shift ;;
    --image) SANDBOX_IMAGE="$2"; shift 2 ;;
    --portal-url) PORTAL_URL="$2"; shift 2 ;;
    --subnet) SUBNET="$2"; shift 2 ;;
    --gateway) GATEWAY="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ $EUID -ne 0 ]]; then
  echo "ERROR: run as root (sudo)" >&2
  exit 1
fi

if [[ $ROLLBACK -eq 1 ]]; then
  echo "[rollback] Stopping and disabling teleharness-egress.service..."
  systemctl disable --now teleharness-egress.service 2>/dev/null || true
  rm -f /etc/systemd/system/teleharness-egress.service
  systemctl daemon-reload
  echo "[rollback] Removing Docker network $NETWORK_NAME (if unused)..."
  docker network rm "$NETWORK_NAME" 2>/dev/null || true
  if [[ -f /etc/teleharness/tenant-runner.json.bak-pre-egress ]]; then
    cp -a /etc/teleharness/tenant-runner.json.bak-pre-egress /etc/teleharness/tenant-runner.json
    chmod 0600 /etc/teleharness/tenant-runner.json
  fi
  echo "VERDICT: ROLLBACK OK"
  exit 0
fi

echo "[1/6] Checking Docker image $SANDBOX_IMAGE..."
if ! docker image inspect "$SANDBOX_IMAGE" >/dev/null 2>&1; then
  echo "ERROR: Docker image '$SANDBOX_IMAGE' not found. Build it first:" >&2
  echo "  docker build -t $SANDBOX_IMAGE -f $REPO_DIR/ops/sandbox/linux/Dockerfile.sandbox $REPO_DIR/ops/sandbox/linux" >&2
  exit 1
fi
IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$SANDBOX_IMAGE")"
echo "  image ok: $SANDBOX_IMAGE ($IMAGE_ID)"

echo "[2/6] Ensuring internal Docker network $NETWORK_NAME ($SUBNET, gw $GATEWAY)..."
if ! docker network inspect "$NETWORK_NAME" >/dev/null 2>&1; then
  docker network create --driver bridge --internal --subnet "$SUBNET" --gateway "$GATEWAY" "$NETWORK_NAME" >/dev/null
fi
ACTUAL_GW="$(docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' "$NETWORK_NAME")"
echo "  network ok: $NETWORK_NAME (internal=true, gateway=$ACTUAL_GW)"

echo "[3/6] Installing /usr/local/libexec/teleharness-tenant-run..."
install -o root -g root -m 0755 "$REPO_DIR/ops/sandbox/linux/teleharness-tenant-run" /usr/local/libexec/teleharness-tenant-run
ln -sfn /usr/local/libexec/teleharness-tenant-run /usr/local/libexec/teleharness-tenant-run

echo "[4/6] Writing /etc/teleharness/tenant-runner.json..."
mkdir -p /etc/teleharness
if [[ -f /etc/teleharness/tenant-runner.json && ! -f /etc/teleharness/tenant-runner.json.bak-pre-egress ]]; then
  cp -a /etc/teleharness/tenant-runner.json /etc/teleharness/tenant-runner.json.bak-pre-egress
fi
SVC_UID="$(id -u "$SERVICE_USER")"
SVC_GID="$(id -g "$SERVICE_USER")"
cat > /etc/teleharness/tenant-runner.json << JSON
{
  "tenant_root": "$TENANT_ROOT",
  "uid": $SVC_UID,
  "gid": $SVC_GID,
  "image": "$IMAGE_ID",
  "egress_network": "$NETWORK_NAME",
  "egress_proxy": "http://${ACTUAL_GW}:${EGRESS_PORT}"
}
JSON
chown root:root /etc/teleharness/tenant-runner.json
chmod 0600 /etc/teleharness/tenant-runner.json

echo "[5/6] Ensuring /etc/sudoers.d/teleharness-tenant-runner..."
TMP_SUDO="$(mktemp)"
cat > "$TMP_SUDO" << SUDO
$SERVICE_USER ALL=(root) NOPASSWD: /usr/local/libexec/teleharness-tenant-run --b64 *, /usr/local/libexec/teleharness-tenant-run --cleanup-orphans, /usr/local/libexec/teleharness-tenant-run --b64 *
SUDO
visudo -cf "$TMP_SUDO" >/dev/null
install -o root -g root -m 0440 "$TMP_SUDO" /etc/sudoers.d/teleharness-tenant-runner
rm -f "$TMP_SUDO"

echo "[6/6] Ensuring /etc/teleharness/egress.env and teleharness-egress.service..."
if [[ ! -f /etc/teleharness/egress.env ]]; then
  SECRET="$(openssl rand -hex 24 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(24))')"
  cat > /etc/teleharness/egress.env << ENVFILE
TELEHARNESS_EGRESS_HOST=$ACTUAL_GW
TELEHARNESS_EGRESS_PORT=$EGRESS_PORT
TELEHARNESS_PORTAL_INTERNAL_URL=$PORTAL_URL
TELEHARNESS_EGRESS_SECRET=$SECRET
ENVFILE
  chown root:"$SERVICE_USER" /etc/teleharness/egress.env
  chmod 0640 /etc/teleharness/egress.env
fi

cat > /etc/systemd/system/teleharness-egress.service << UNIT
[Unit]
Description=Teleharness Tenant Sandbox Egress Proxy
After=network-online.target docker.service
Wants=docker.service

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
EnvironmentFile=/etc/teleharness/egress.env
ExecStart=$NODE_BIN $REPO_DIR/ops/sandbox/egress/egress.mjs
Restart=on-failure
RestartSec=2
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
MemoryMax=256M

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now teleharness-egress.service
sleep 1
systemctl is-active --quiet teleharness-egress.service
curl -fsS "http://${ACTUAL_GW}:${EGRESS_PORT}/healthz" >/dev/null
echo "VERDICT: OK (network=$NETWORK_NAME gw=$ACTUAL_GW:$EGRESS_PORT image=$SANDBOX_IMAGE)"
