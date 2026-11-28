#!/usr/bin/env bash
set -euo pipefail

OC_ROOT="${OPENCODE_DATA_ROOT:-/data/opencode}"
export XDG_CONFIG_HOME="$OC_ROOT/config"
export XDG_DATA_HOME="$OC_ROOT/data"
export XDG_STATE_HOME="$OC_ROOT/state"
export XDG_CACHE_HOME="$OC_ROOT/cache"

mkdir -p "$XDG_CONFIG_HOME/opencode/skills" "$XDG_DATA_HOME/opencode" "$XDG_STATE_HOME/opencode" "$XDG_CACHE_HOME"

if [ ! -f "$XDG_CONFIG_HOME/opencode/opencode.json" ]; then
  cp /app/ops/docker/opencode.json "$XDG_CONFIG_HOME/opencode/opencode.json"
fi

# Copy bundled Teleharness document/helper skills if not present yet.
if [ -d "/app/ops/opencode/skills" ]; then
  for d in /app/ops/opencode/skills/*; do
    [ -d "$d" ] || continue
    name="$(basename "$d")"
    if [ ! -d "$XDG_CONFIG_HOME/opencode/skills/$name" ]; then
      cp -r "$d" "$XDG_CONFIG_HOME/opencode/skills/$name"
    fi
  done
fi

# Zero-config shared password with Teleharness via /data/oc2-password unless set explicitly.
if [ -z "${OPENCODE_SERVER_PASSWORD:-}" ]; then
  PW_FILE="${TELEHARNESS_OC_PASSWORD_FILE:-/data/oc2-password}"
  mkdir -p "$(dirname "$PW_FILE")"
  if [ ! -s "$PW_FILE" ]; then
    tmp_pw="$(mktemp "$(dirname "$PW_FILE")/.oc2-pw.XXXXXX")"
    chmod 600 "$tmp_pw"
    head -c 64 /dev/urandom | od -An -tx1 | tr -d " \n" | cut -c1-48 > "$tmp_pw"
    mv -n "$tmp_pw" "$PW_FILE" 2>/dev/null || rm -f "$tmp_pw"
  fi
  OPENCODE_SERVER_PASSWORD="$(tr -d "\r\n" < "$PW_FILE")"
  export OPENCODE_SERVER_PASSWORD
fi

export OPENCODE_DISABLE_PROJECT_CONFIG=1
export OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX="${OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX:-65536}"

PORT="${OPENCODE_PORT:-4196}"
echo "[teleharness/opencode] starting opencode serve on 0.0.0.0:$PORT" >&2
exec opencode serve --hostname 0.0.0.0 --port "$PORT"
