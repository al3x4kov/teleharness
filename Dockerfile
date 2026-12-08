# syntax=docker/dockerfile:1.7
# Teleharness — multi-stage Docker image (linux/amd64 & linux/arm64).
#
# Targets:
#   lite (default)    Fast demo / Render Blueprint image (Node 22 Trixie + git + pre-built UI, no esbuild binary in runtime)
#   full              Full self-hosted portal: Claude Code, Codex, OpenCode 2.x CLI, Temporal CLI,
#                     Git/Worktrees, GitHub CLI (gh), ripgrep, jq, local Voice runtime (Piper + GigaAM),
#                     persistent HOME=/data/home, and optional LibreOffice+Chromium document renderer.
#   opencode          Dedicated OpenCode 2.x server (opencode serve on :4196 with Basic auth).
#   temporal-server   Lightweight Temporal dev/single-node server with SQLite persistence & Web UI (:8233).
#   temporal-worker   Python 3.12 Temporal pipeline worker sharing UID 1000 and /data Unix socket.

# -----------------------------------------------------------------------------
# 0. builder — frontend bundle only (keeps esbuild/node_modules out of runtime)
# -----------------------------------------------------------------------------
FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY build.mjs ./
COPY public ./public
COPY shared ./shared
COPY src ./src

RUN npm run build

# -----------------------------------------------------------------------------
# 1. lite — fast demo & PaaS (Render) image (no build toolchain / esbuild in runtime)
# -----------------------------------------------------------------------------
FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS lite

LABEL org.opencontainers.image.source="https://github.com/al3x4kov/teleharness" \
      org.opencontainers.image.url="https://al3x4kov.github.io/teleharness/" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.title="Teleharness (lite)" \
      org.opencontainers.image.description="Self-hosted web UI & mobile PWA for Claude Code, Codex, Gemini (ACP), and OpenCode — lightweight demo & runtime image on node:22-trixie-slim"

RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && git config --system safe.directory "*" \
  && npm install -g npm@latest \
  && npm cache clean --force

WORKDIR /app

COPY bin ./bin
COPY config ./config
COPY fixtures-demo ./fixtures-demo
COPY lib ./lib
COPY ops ./ops
COPY --from=builder /app/public ./public
COPY routes ./routes
COPY scripts/demo.mjs ./scripts/demo.mjs
COPY shared ./shared
COPY src ./src
# Pure-JS @preact/signals used by src/lib/i18n.js (imported via lib/review.js -> src/lib/diff.js);
# keeps esbuild Go binary and other build-only packages out of runtime images.
COPY --from=builder /app/node_modules/@preact ./node_modules/@preact
COPY --from=builder /app/node_modules/preact ./node_modules/preact
COPY package.json server.js .env.example LICENSE README.md SECURITY.md ./

RUN chmod +x /app/bin/teleharness.mjs /app/bin/teleharness-browser-mcp.mjs /app/ops/docker/*.sh \
  && mkdir -p /data /data/home /data/temporal-private /workspace \
  && chmod 700 /data/temporal-private \
  && chown -R node:node /app /data /workspace

USER node

ENV NODE_ENV=production \
    PORT=4180 \
    TELEHARNESS_LISTEN_HOST=0.0.0.0 \
    TELEHARNESS_DATA_DIR=/data \
    TELEHARNESS_HOME=/workspace \
    TELEHARNESS_TENANT_HOME=/data/tenants \
    TELEHARNESS_TENANT_VAULT=/data/tenants-vault \
    TELEHARNESS_FILE_ROOTS=/workspace \
    TELEHARNESS_VOICE_PYTHON=/data/voice/venv/bin/python3 \
    TELEHARNESS_VOICE_MODELS=/data/voice/models \
    TELEHARNESS_DEMO=1

EXPOSE 4180
VOLUME ["/data"]

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4180) + '/teleharness/api/healthz').then((r) => (r.status === 200 || r.status === 503 ? r.json() : Promise.reject(r.status))).then((j) => process.exit(j && typeof j.version === 'string' ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/app/ops/docker/entrypoint.sh"]
CMD []

# -----------------------------------------------------------------------------
# 2. full — self-hosted portal with all CLI engines, tools, voice & optional render
# -----------------------------------------------------------------------------
FROM lite AS full

LABEL org.opencontainers.image.title="Teleharness (full)" \
      org.opencontainers.image.description="Full self-hosted Teleharness portal with Claude Code, Codex, OpenCode CLI, Temporal CLI, Git/Worktrees, and offline Voice runtime on node:22-trixie-slim"

ARG TARGETARCH
ARG OPENCODE_VERSION=2.2.6
ARG TEMPORAL_CLI_VERSION=1.10.1
ARG INSTALL_VOICE=1
ARG INSTALL_RENDER=0

USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends \
    curl \
    jq \
    ripgrep \
    openssh-client \
    gh \
    python3 \
    python3-venv \
    python3-pip \
    bzip2 \
    xz-utils \
  && rm -rf /var/lib/apt/lists/*

# Install Claude Code CLI & OpenAI Codex CLI globally
RUN npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code @openai/codex \
  && npm cache clean --force

# Install OpenCode 2.x CLI and Temporal CLI for amd64 / arm64
RUN set -eux; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in \
      amd64) oc_arch="x64"; tc_arch="amd64" ;; \
      arm64) oc_arch="arm64"; tc_arch="arm64" ;; \
      *) echo "Unsupported TARGETARCH: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-${oc_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin opencode; \
    chmod +x /usr/local/bin/opencode; \
    curl -fsSL "https://github.com/temporalio/cli/releases/download/v${TEMPORAL_CLI_VERSION}/temporal_cli_${TEMPORAL_CLI_VERSION}_linux_${tc_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin temporal; \
    chmod +x /usr/local/bin/temporal

# Optional offline local voice runtime (Piper TTS + GigaAM v2 STT via sherpa-onnx)
RUN if [ "$INSTALL_VOICE" = "1" ]; then \
      mkdir -p /opt/teleharness \
      && python3 -m venv /opt/teleharness/voice-venv \
      && /opt/teleharness/voice-venv/bin/pip install --no-cache-dir --upgrade pip setuptools \
      && /opt/teleharness/voice-venv/bin/pip install --no-cache-dir piper-tts sherpa-onnx numpy; \
    fi

# Optional document preview renderer (LibreOffice + Chromium + teleharness-render wrapper)
RUN if [ "$INSTALL_RENDER" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends \
        libreoffice-core \
        libreoffice-writer \
        libreoffice-impress \
        libreoffice-calc \
        poppler-utils \
        fonts-dejavu-core \
        fonts-liberation \
        chromium \
      && rm -rf /var/lib/apt/lists/* \
      && printf '#!/usr/bin/env bash\nexec python3 -I /app/ops/render/teleharness_render.py --root /workspace "$@"\n' > /usr/local/bin/teleharness-render \
      && chmod +x /usr/local/bin/teleharness-render; \
    fi

RUN mkdir -p /data/home /data/voice/models /data/temporal-private /opt/teleharness \
  && chmod 700 /data/temporal-private \
  && chown -R node:node /data /workspace /opt/teleharness

USER node

ENV HOME=/data/home \
    PORT=4170 \
    TELEHARNESS_DEMO=0 \
    TELEHARNESS_OC_API=v2 \
    TELEHARNESS_VOICE=1 \
    TELEHARNESS_VOICE_PYTHON=/opt/teleharness/voice-venv/bin/python3 \
    TELEHARNESS_VOICE_MODELS=/data/voice/models \
    TELEHARNESS_TEMPORAL_CLI=/usr/local/bin/temporal \
    TELEHARNESS_TEMPORAL_MODEL_SOCKET=/data/temporal-private/worker.sock \
    TELEHARNESS_RENDER_CHROMIUM=/usr/bin/chromium

EXPOSE 4170

# -----------------------------------------------------------------------------
# 3. opencode — dedicated OpenCode 2.x server container
# -----------------------------------------------------------------------------
FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS opencode

LABEL org.opencontainers.image.source="https://github.com/al3x4kov/teleharness" \
      org.opencontainers.image.url="https://al3x4kov.github.io/teleharness/" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.title="Teleharness OpenCode Server" \
      org.opencontainers.image.description="Dedicated OpenCode 2.x server container bundled for the Teleharness self-hosted stack (node:22-trixie-slim)"

ARG TARGETARCH
ARG OPENCODE_VERSION=2.2.6

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends \
    git \
    ca-certificates \
    curl \
    jq \
    ripgrep \
    openssh-client \
    python3 \
  && rm -rf /var/lib/apt/lists/* \
  && git config --system safe.directory "*" \
  && npm install -g npm@latest \
  && npm cache clean --force

RUN set -eux; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in \
      amd64) oc_arch="x64" ;; \
      arm64) oc_arch="arm64" ;; \
      *) echo "Unsupported TARGETARCH: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-${oc_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin opencode; \
    chmod +x /usr/local/bin/opencode

WORKDIR /workspace

COPY ops/docker/opencode.json /app/ops/docker/opencode.json
COPY ops/docker/opencode-entrypoint.sh /app/ops/docker/opencode-entrypoint.sh
COPY ops/opencode/skills /app/ops/opencode/skills
COPY ops/opencode/prompts /app/ops/opencode/prompts

RUN chmod +x /app/ops/docker/opencode-entrypoint.sh \
  && mkdir -p /data /data/opencode /workspace \
  && chown -R node:node /app /data /workspace

USER node

ENV OPENCODE_PORT=4196 \
    OPENCODE_DATA_ROOT=/data/opencode

EXPOSE 4196

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=6 \
  CMD ["bash", "-c", "pw=\"${OPENCODE_SERVER_PASSWORD:-$(tr -d '\r\n' < /data/oc2-password 2>/dev/null || true)}\"; curl -fsS --max-time 3 -u \"opencode:$pw\" \"http://127.0.0.1:${OPENCODE_PORT:-4196}/api/info\" >/dev/null"]

ENTRYPOINT ["/app/ops/docker/opencode-entrypoint.sh"]

# -----------------------------------------------------------------------------
# 4. temporal-server — lightweight single-node Temporal with SQLite & Web UI
# -----------------------------------------------------------------------------
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS temporal-server

LABEL org.opencontainers.image.source="https://github.com/al3x4kov/teleharness" \
      org.opencontainers.image.url="https://al3x4kov.github.io/teleharness/" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.title="Teleharness Temporal Server" \
      org.opencontainers.image.description="Lightweight single-node Temporal server with SQLite persistence and Web UI for Teleharness pipelines (debian:trixie-slim)"

ARG TARGETARCH
ARG TEMPORAL_CLI_VERSION=1.10.1

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in \
      amd64) tc_arch="amd64" ;; \
      arm64) tc_arch="arm64" ;; \
      *) echo "Unsupported TARGETARCH: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/temporalio/cli/releases/download/v${TEMPORAL_CLI_VERSION}/temporal_cli_${TEMPORAL_CLI_VERSION}_linux_${tc_arch}.tar.gz" \
      | tar -xz -C /usr/local/bin temporal; \
    chmod +x /usr/local/bin/temporal \
    && useradd -u 1000 -m -s /bin/sh temporal \
    && mkdir -p /data/temporal \
    && chown -R 1000:1000 /data/temporal

USER 1000

ENV TEMPORAL_NAMESPACE=teleharness

EXPOSE 7233 8233
VOLUME ["/data/temporal"]

HEALTHCHECK --interval=5s --timeout=5s --start-period=5s --retries=12 \
  CMD ["sh", "-c", "temporal operator namespace describe --namespace \"${TEMPORAL_NAMESPACE:-teleharness}\" --address 127.0.0.1:7233 >/dev/null 2>&1"]

CMD ["sh", "-c", "exec temporal server start-dev --ip 0.0.0.0 --port 7233 --ui-port 8233 --namespace ${TEMPORAL_NAMESPACE:-teleharness} --db-filename /data/temporal/temporal.db"]

# -----------------------------------------------------------------------------
# 5. temporal-worker — Python 3.12 pipeline worker (UID 1000 matches node)
# -----------------------------------------------------------------------------
FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS temporal-worker

LABEL org.opencontainers.image.source="https://github.com/al3x4kov/teleharness" \
      org.opencontainers.image.url="https://al3x4kov.github.io/teleharness/" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.title="Teleharness Temporal Worker" \
      org.opencontainers.image.description="Python 3.12 Temporal pipeline worker for Teleharness durable multi-agent workflows (python:3.12-slim-trixie)"

RUN apt-get update \
  && apt-get upgrade -y \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -u 1000 -m -s /bin/bash node \
  && mkdir -p /app /data \
  && chown -R 1000:1000 /app /data

WORKDIR /app

COPY worker/temporal/requirements.txt /app/worker/temporal/requirements.txt
RUN pip install --no-cache-dir --upgrade pip setuptools \
  && pip install --no-cache-dir -r /app/worker/temporal/requirements.txt

COPY worker/temporal /app/worker/temporal
COPY ops/docker/temporal-worker-entrypoint.sh /app/ops/docker/temporal-worker-entrypoint.sh
RUN chmod +x /app/ops/docker/temporal-worker-entrypoint.sh \
  && chown -R 1000:1000 /app

USER 1000

ENTRYPOINT ["/app/ops/docker/temporal-worker-entrypoint.sh"]

# -----------------------------------------------------------------------------
# Default final stage = lite (keeps `docker build .` and Render Blueprint fast)
# -----------------------------------------------------------------------------
FROM lite AS runtime
