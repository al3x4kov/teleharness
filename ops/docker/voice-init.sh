#!/usr/bin/env bash
set -euo pipefail

MODELS_DIR="${TELEHARNESS_VOICE_MODELS:-/data/voice/models}"
PIPER_DIR="$MODELS_DIR/piper"
GIGAAM_PARENT="$MODELS_DIR/gigaam"
GIGAAM_DIR="$GIGAAM_PARENT/sherpa-onnx-nemo-ctc-giga-am-v2-russian-2025-04-19"

mkdir -p "$PIPER_DIR" "$GIGAAM_PARENT"

# Default Russian Piper voice (irina). Override with VOICE_PIPER_MODELS="ru_RU-irina-medium ru_RU-denis-medium".
VOICE_PIPER_MODELS="${VOICE_PIPER_MODELS:-ru_RU-irina-medium}"
HF_BASE="https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0"

download_piper() {
  local name="$1"
  local lang="${name%%_*}"
  local rest="${name#*-}"
  local locale="${name%%-*}"
  local speaker="${rest%-*}"
  local quality="${rest##*-}"
  local rel="$lang/$locale/$speaker/$quality/$name"
  for ext in ".onnx" ".onnx.json"; do
    local dst="$PIPER_DIR/$name$ext"
    if [ -s "$dst" ]; then
      echo "[voice-init] already present: $dst"
    else
      echo "[voice-init] downloading $name$ext..."
      curl -fSL --retry 3 "$HF_BASE/$rel$ext" -o "$dst.tmp"
      mv "$dst.tmp" "$dst"
    fi
  done
}

for v in $VOICE_PIPER_MODELS; do
  download_piper "$v"
done

if [ "${VOICE_SKIP_STT:-0}" != "1" ]; then
  if [ -s "$GIGAAM_DIR/model.int8.onnx" ] && [ -s "$GIGAAM_DIR/tokens.txt" ]; then
    echo "[voice-init] GigaAM v2 STT already present: $GIGAAM_DIR"
  else
    echo "[voice-init] downloading GigaAM v2 Russian STT (sherpa-onnx)..."
    TAR_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-ctc-giga-am-v2-russian-2025-04-19.tar.bz2"
    curl -fSL --retry 3 "$TAR_URL" | tar -xjf - -C "$GIGAAM_PARENT"
  fi
fi

echo "[voice-init] done. Models stored in $MODELS_DIR"
ls -la "$PIPER_DIR"
