#!/usr/bin/env bash
set -euo pipefail

SOCK="${TELEHARNESS_TEMPORAL_MODEL_SOCKET:-/data/temporal-private/worker.sock}"
echo "[teleharness/temporal-worker] waiting for portal model socket: $SOCK" >&2
for i in $(seq 1 60); do
  if [ -S "$SOCK" ]; then
    break
  fi
  sleep 1
done

if [ ! -S "$SOCK" ]; then
  echo "[teleharness/temporal-worker] socket $SOCK did not appear within 60s — exiting for compose restart" >&2
  exit 1
fi

echo "[teleharness/temporal-worker] connecting to ${TELEHARNESS_TEMPORAL_ADDRESS:-temporal:7233} (ns=${TELEHARNESS_TEMPORAL_NAMESPACE:-teleharness}, queue=${TELEHARNESS_TEMPORAL_QUEUE:-teleharness-pipeline-v1})" >&2
exec python3 -u /app/worker/temporal/pipeline_worker.py
