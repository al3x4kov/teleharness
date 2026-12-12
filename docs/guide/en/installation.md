---
title: Install Teleharness
nav: Installation
summary: Run Teleharness via npx, build from source on Linux, macOS, or Windows, or deploy the full Docker Compose self-hosted stack.
where: ["{{ui:common.settings > settings.section.about}} | #/settings/about"]
keywords: [install, docker, compose, source, linux, macos, windows, systemd, launchd, env]
related: [getting-started, engines-and-models, mobile-and-pwa, troubleshooting]
---

Teleharness runs anywhere Node.js `>= 22` runs (`22.5+` recommended for built-in SQLite FTS5 search) — on your laptop, a home server, or a Docker host. Choose the path that matches how you work.

## Requirements

| Component | Version | Needed for |
| --- | --- | --- |
| Node.js | `>= 22` (`22.5+` recommended, 22 or 24 LTS) | Portal server (`22.5+` enables built-in `node:sqlite` FTS5 search, costs, and board) |
| Git | `>= 2.20` | Git screen, diff review, isolated worktrees |
| CLI engines | At least one | Claude Code 2.x, Codex 0.169+, OpenCode 2.x, or ACP (Antigravity / Copilot / custom) |
| Python | `3.x` (`3.11+` for Voice/Temporal, optional) | Web Terminal PTY (`python3` stdlib on Linux/macOS), local CPU voice worker, and Temporal worker |

## Option 1: Single-command CLI (`npx`)

Best for trying Teleharness locally or running a personal desktop instance:

```bash
npx teleharness
# Custom port or LAN bind:
npx teleharness --port 4180 --host 0.0.0.0
```

State is stored in `~/.teleharness`. Pass `--demo` for the isolated synthetic demo or `--rebuild` to rebuild UI assets on demand.

## Option 2: From source (macOS, Linux, Windows)

Clone the release tag, install dependencies, and build the Preact frontend:

```bash
git clone https://github.com/al3x4kov/teleharness.git
cd teleharness
npm ci && npm run build
cp .env.example .env
```

Start OpenCode 2.x (optional) and the portal:

```bash
./ops/opencode/serve-v2.sh &     # OpenCode 2.x on 127.0.0.1:4196
./ops/web-v2.sh                  # Portal on http://127.0.0.1:4170/teleharness/
```

For platform-specific autostart and Windows PowerShell setup, read the full [Installation Guide](../../installation.md) and [macOS launchd notes](../../macos.md).

## Option 3: Docker (quick demo or full self-hosted stack)

Run the pre-built multi-arch (`amd64` / `arm64`) demo image in one line:

```bash
docker run --rm -p 4180:4180 al3x4kov/teleharness
```

Or deploy the complete self-hosted stack with bundled Claude Code, Codex, OpenCode 2.x, Git/Worktrees, `gh`, offline CPU Voice, and Temporal with PostgreSQL:

```bash
docker compose --profile selfhosted up -d --build
docker compose --profile selfhosted logs teleharness | grep -i "admin token"
```

Engine logins (`claude login`, `codex login`, `gh auth login`) persist in `/data/home`. Optional Compose profiles add `--profile voice-init` (download voice models) and `--profile tls` (automatic Caddy HTTPS). Full details live in the [Docker Guide](../../docker.md).

## Key environment variables

All settings are validated in `lib/config.js` and documented in `.env.example`:

- `PORT` — HTTP port (`4170` from source, `4180` via `npx`).
- `TELEHARNESS_ADMIN_TOKEN` — admin login token (auto-generated on first boot if unset).
- `TELEHARNESS_UPSTREAM` / `TELEHARNESS_OC_API=v2` / `TELEHARNESS_OC_PASSWORD` — OpenCode 2.x connection.
- `CLAUDE_CODE_OAUTH_TOKEN` — Claude Code subscription token from `claude setup-token`.
- `TELEHARNESS_PUBLIC_URL` — HTTPS base URL used for phone QR pairing and Web Push.
- `TELEHARNESS_KB_ROOT` — optional Obsidian vault root for active context cache.

> [!NOTE]
> Teleharness serves under the `/teleharness/` base path and binds to `127.0.0.1` by default. Never expose plain HTTP directly to the public internet — put it behind Tailscale or Caddy TLS.
