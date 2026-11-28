#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${TELEHARNESS_DATA_DIR:-/data}"
HOME_DIR="${HOME:-/data/home}"

mkdir -p "$DATA_DIR" "$HOME_DIR" "$DATA_DIR/tenants" "$DATA_DIR/tenants-vault" "$DATA_DIR/voice/models"
mkdir -p "$DATA_DIR/temporal-private"
chmod 700 "$DATA_DIR/temporal-private"

# Remove stale model-bridge socket left by an abrupt container stop.
if [ -n "${TELEHARNESS_TEMPORAL_MODEL_SOCKET:-}" ] && [ -S "$TELEHARNESS_TEMPORAL_MODEL_SOCKET" ]; then
  rm -f "$TELEHARNESS_TEMPORAL_MODEL_SOCKET"
fi

# Zero-config shared OpenCode 2.x Basic-auth secret when running with the compose opencode service.
if [ "${TELEHARNESS_DEMO:-0}" != "1" ] && [ -z "${TELEHARNESS_OC_PASSWORD:-}" ]; then
  PW_FILE="${TELEHARNESS_OC_PASSWORD_FILE:-$DATA_DIR/oc2-password}"
  if [ ! -s "$PW_FILE" ]; then
    tmp_pw="$(mktemp "$DATA_DIR/.oc2-pw.XXXXXX")"
    chmod 600 "$tmp_pw"
    head -c 64 /dev/urandom | od -An -tx1 | tr -d " \n" | cut -c1-48 > "$tmp_pw"
    mv -n "$tmp_pw" "$PW_FILE" 2>/dev/null || rm -f "$tmp_pw"
  fi
  if [ -s "$PW_FILE" ]; then
    TELEHARNESS_OC_PASSWORD="$(tr -d "\r\n" < "$PW_FILE")"
    export TELEHARNESS_OC_PASSWORD
  fi
fi

# Auto-enable local voice venv if built into the image and not explicitly overridden.
if [ -z "${TELEHARNESS_VOICE_PYTHON:-}" ] && [ -x "/opt/teleharness/voice-venv/bin/python3" ]; then
  export TELEHARNESS_VOICE_PYTHON="/opt/teleharness/voice-venv/bin/python3"
fi

exec node /app/bin/teleharness.mjs "$@"
