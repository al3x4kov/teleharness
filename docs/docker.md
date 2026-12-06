# Docker Guide

Teleharness ships with a multi-stage [Dockerfile](../Dockerfile) and [docker-compose.yml](../docker-compose.yml) that give you two modes:

1. **Instant Demo (`lite` target)** — lightweight image (~280 MB), zero credentials, pre-populated chats.
2. **Full Self-Hosted Stack (`--profile selfhosted`)** — full feature parity with running outside Docker: Claude Code CLI, OpenAI Codex CLI, bundled OpenCode 2.x server, Git & Worktrees, GitHub CLI (`gh`), offline Voice runtime (Piper TTS + GigaAM v2 STT), Temporal durable pipelines with PostgreSQL ledger and Web UI, optional document preview renderer, and optional HTTPS via Caddy.

> **Language:** English | [Русский](docker.ru.md)

---

## 1. Instant Demo

Run the pre-built multi-arch image (`linux/amd64`, `linux/arm64`) in one command — no clone needed:

```bash
docker run --rm -p 4180:4180 al3x4kov/teleharness
# Mirror on GHCR:
# docker run --rm -p 4180:4180 ghcr.io/al3x4kov/teleharness
```

Or via Docker Compose:

```bash
git clone --depth 1 --branch v2.24.10 https://github.com/al3x4kov/teleharness.git
cd teleharness
docker compose up
```

Open `http://127.0.0.1:4180/teleharness/` and sign in with `demo-demo-demo-demo`.

---

## 2. Full Self-Hosted Stack

Pull pre-built multi-arch images from Docker Hub (add `--build` only if you want to build locally or enable `INSTALL_RENDER=1`):

```bash
git clone --depth 1 --branch v2.24.10 https://github.com/al3x4kov/teleharness.git
cd teleharness
docker compose --profile selfhosted up -d
docker compose --profile selfhosted logs teleharness | grep "Admin token"
```

Open `http://127.0.0.1:4170/teleharness/` and sign in with the generated admin token.

### What is included

| Service | Purpose | Local port | Persistent volume |
|---|---|---|---|
| `teleharness` | Portal + Claude Code CLI + Codex CLI + OpenCode CLI + Temporal CLI + `gh`, `rg`, `jq`, `git`, `ssh`, Python voice venv | `127.0.0.1:4170` | `teleharness-data` (`/data`, `HOME=/data/home`), `teleharness-workspace` (`/workspace`) |
| `opencode` | Dedicated OpenCode 2.x server (`opencode serve`), auto-paired with portal via 48-hex `/data/oc2-password` | internal `:4196` | `teleharness-opencode`, `teleharness-data`, `teleharness-workspace` |
| `postgres` | PostgreSQL 16 ledger for Temporal pipeline permits and idempotency (auto-initialized) | internal `:5432` | `teleharness-pg` |
| `temporal` | Single-node Temporal server with SQLite persistence and built-in Web UI | `127.0.0.1:8233` | `teleharness-temporal` |
| `temporal-worker` | Python 3.12 pipeline worker communicating with portal via Unix socket `/data/temporal-private/worker.sock` | internal | `teleharness-data` |

Both `--profile selfhosted` and `--profile full` start the exact same 5-service stack.

### Pre-built Images (Docker Hub & GHCR)

Every release publishes signed multi-arch images (`linux/amd64`, `linux/arm64`) built on official Debian Trixie slim base images to both **[Docker Hub](https://hub.docker.com/r/al3x4kov/teleharness)** and **GitHub Container Registry (GHCR)**:

| Image | Target | Base image | Tags |
|---|---|---|---|
| `al3x4kov/teleharness` | `lite` (default) | `node:22-trixie-slim` | `latest`, `2.24.10`, `2.24`, `lite`, `2.24.10-lite` |
| `al3x4kov/teleharness` | `full` | `node:22-trixie-slim` | `full`, `2.24.10-full`, `2.24-full` |
| `al3x4kov/teleharness-opencode` | `opencode` | `node:22-trixie-slim` | `latest`, `2.24.10`, `2.24` |
| `al3x4kov/teleharness-temporal` | `temporal-server` | `debian:trixie-slim` | `latest`, `2.24.10`, `2.24` |
| `al3x4kov/teleharness-temporal-worker` | `temporal-worker` | `python:3.12-slim-trixie` | `latest`, `2.24.10`, `2.24` |

To pull the entire Compose stack from GHCR instead of Docker Hub, set `TELEHARNESS_IMAGE_REGISTRY`:

```bash
TELEHARNESS_IMAGE_REGISTRY=ghcr.io/al3x4kov docker compose --profile selfhosted up -d
```

---

## 3. Connect Your Engines & Accounts

Container `HOME` is set to `/data/home` inside the `teleharness-data` volume, so interactive logins survive container restarts and rebuilds.

### Option A: Interactive CLI login inside the container

```bash
# Claude Code (Claude Pro/Max subscription)
docker compose --profile selfhosted exec -it teleharness claude login

# OpenAI Codex (ChatGPT subscription or API key)
docker compose --profile selfhosted exec -it teleharness codex login

# GitHub CLI (for PRs and pipeline triggers)
docker compose --profile selfhosted exec -it teleharness gh auth login
```

### Option B: API keys via `.env`

Create `.env` next to `docker-compose.yml` (git-ignored):

```dotenv
# Optional fixed portal admin token (otherwise auto-generated on first boot)
# TELEHARNESS_ADMIN_TOKEN=your-long-secret-token

# Engine API keys / tokens (set only the providers you use)
# CLAUDE_CODE_OAUTH_TOKEN=...
# ANTHROPIC_API_KEY=...
# OPENAI_API_KEY=...
# ZHIPU_API_KEY=...
# GOOGLE_API_KEY=...
# OPENROUTER_API_KEY=...
# GH_TOKEN=...

# Optional corporate/outbound proxy
# HTTP_PROXY=http://host.docker.internal:7890
# HTTPS_PROXY=http://host.docker.internal:7890
```

Apply changes with `docker compose --profile selfhosted up -d`.

### Option C: Reuse existing host logins

Mount your host credentials in `docker-compose.override.yml`:

```yaml
services:
  teleharness:
    volumes:
      - ~/.claude:/data/home/.claude
      - ~/.codex:/data/home/.codex
```

---

## 4. Work on Your Local Projects

By default, `/workspace` uses a named Docker volume (`teleharness-workspace`) so the stack starts cleanly on Linux, macOS, and Windows without host file permission issues.

To work on existing repositories on your machine, create `docker-compose.override.yml` next to `docker-compose.yml`:

```yaml
services:
  teleharness:
    volumes:
      - ~/projects:/workspace
  opencode:
    volumes:
      - ~/projects:/workspace
```

Both `teleharness` and `opencode` must see the same `/workspace` path so chats, git status/diff/commit, worktrees, and file previews operate on the same files. On Linux, make sure the host directory is writable by UID `1000` (the default `node` user).

---

## 5. Offline Voice (Piper TTS + GigaAM v2 STT)

The `full` image pre-installs `piper-tts`, `sherpa-onnx`, and `numpy` in `/opt/teleharness/voice-venv`, keeping the image lean by not baking gigabyte model weights into it.

Download the voice models once into the persistent `teleharness-data` volume:

```bash
docker compose --profile voice-init run --rm voice-init
```

Options:
- Russian Piper voice `ru_RU-irina-medium` + GigaAM v2 Russian STT are downloaded by default.
- Override Piper voices via `VOICE_PIPER_MODELS="ru_RU-irina-medium en_US-lessac-medium"`.
- Skip STT model download (`~230 MB`) with `VOICE_SKIP_STT=1`.

---

## 6. Temporal Durable Pipelines

Temporal runs out of the box in `--profile selfhosted`:
- Portal Pipelines UI is enabled immediately (`TELEHARNESS_TEMPORAL_PIPELINES=1`).
- PostgreSQL ledger tables and default concurrency limits (`claude=4`, `codex=4`, `acp=4`, `opencode=8`, tenant `*=4`) are initialized automatically by `ops/docker/postgres-init.sql`.
- Temporal Web UI is exposed on localhost at `http://127.0.0.1:8233` (override port with `TEMPORAL_UI_PORT`).

---

## 7. Optional: Document Preview Renderer (DOCX/PPTX/XLSX/HTML -> PDF/PNG)

LibreOffice and Chromium add ~700 MB to the image, so they are opt-in via build arg `INSTALL_RENDER=1`:

```bash
INSTALL_RENDER=1 docker compose --profile selfhosted up -d --build
```

This installs LibreOffice, Poppler, Chromium, and `/usr/local/bin/teleharness-render` bound to `/workspace`.

---

## 8. Optional: HTTPS Reverse Proxy (Caddy)

Safari microphone capture, Web Push notifications, and mobile PWA install require HTTPS when accessing Teleharness from another device. Enable the built-in Caddy profile:

```bash
TELEHARNESS_DOMAIN=teleharness.example.com \
  docker compose --profile selfhosted --profile tls up -d
```

For local LAN / Tailscale testing, omit `TELEHARNESS_DOMAIN` (defaults to `localhost` with Caddy's internal CA) or put Tailscale Serve in front of `127.0.0.1:4170`.

---

## 9. Upgrades, Backups & Reset

```bash
# Upgrade after pulling a new tag
git pull
docker compose --profile selfhosted up -d --build

# Stop without losing tokens, logins, chats, or Temporal history
docker compose --profile selfhosted down

# Full reset (deletes all named volumes!)
docker compose --profile selfhosted down -v
```

See also: [Installation](installation.md) · [Security](../SECURITY.md) · [macOS Guide](macos.md)
