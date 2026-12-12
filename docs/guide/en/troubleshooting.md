---
title: Troubleshooting and FAQ
nav: Troubleshooting & FAQ
summary: Fix common self-hosting issues fast — admin token recovery, /healthz checks, OpenCode 401 mismatches, CLI sign-in, PTY terminal, blocked ports, HTTPS/PWA, and sandbox selftest errors.
who: Most diagnostics require host shell access or admin access in Teleharness.
where: ["{{ui:common.settings > settings.section.about}} | #/settings/about", "{{ui:common.settings > settings.section.security}} | #/settings/security"]
keywords: [troubleshooting, faq, errors, healthz, admin token, lost token, reset token, password, not working, 401, 502, opencode, claude login, python3, pty, port, cookie, https, microphone, pwa, sandbox, selftest, sqlite]
related: [installation, engines-and-models, web-terminal, security-and-firewall]
---

When something does not start or behave as expected, start with the local health endpoint and then check the symptom below.

## 1. Run a quick health check (`/healthz`)

From the host machine (loopback-only, no authentication required):

```bash
curl -s http://127.0.0.1:4170/teleharness/api/healthz | jq .
```

Replace `4170` with `4180` if you launched via `npx teleharness`. Check `ok`, `version`, `degraded`, and engine reachability.

## 2. Lost or rotating the admin token

- On first boot, Teleharness seeds the admin account and writes the plaintext bootstrap token to `data/admin-token.txt` (or `~/.teleharness/data/admin-token.txt` for `npx`). Only the SHA-256 hash is stored in `data/users.json`.
- **Rotate while signed in:** open {{ui:common.settings > settings.section.users}} (`#/settings/users`) and regenerate the token — existing browser sessions in `data/sessions.json` are revoked automatically.
- **Locked out on the host:** read `data/admin-token.txt` if still present, or set a fresh `TELEHARNESS_ADMIN_TOKEN` before initial seeding.

## 3. OpenCode `401 Unauthorized` or missing models

- Teleharness sends `TELEHARNESS_OC_PASSWORD`, which must match `OPENCODE_SERVER_PASSWORD` used by `opencode serve`.
- When running from source, start `./ops/opencode/serve-v2.sh` **before** `./ops/web-v2.sh` — both share `~/.teleharness/oc2-password` and `TELEHARNESS_OC_API=v2`.
- After adding or changing providers in OpenCode, open {{ui:common.settings > settings.section.models}} (`#/settings/models`) and click **{{ui:pickers.refresh}}**.

## 4. Claude Code or Codex not detected or not signed in

- **Claude Code:** run `claude setup-token` and export `CLAUDE_CODE_OAUTH_TOKEN` in `.env`, or sign in interactively once via `claude login`. If `claude` lives outside `PATH`, set `TELEHARNESS_CLAUDE_BIN` (by default Teleharness checks `~/.local/bin/claude` and `PATH`).
- **OpenAI Codex:** run `codex login` on the host. If installed in a custom location, set `TELEHARNESS_CODEX_BIN` (set `TELEHARNESS_CODEX=off` to hide Codex).
- Verify that the service OS user (for example under `systemd`) owns the same home directory where you ran `claude login` / `codex login`.

## 5. Web Terminal unavailable

- The built-in PTY terminal (`#/terminal`) uses `python3` stdlib (`pty`, `termios`, `fcntl`) on Linux and macOS. Verify on the host:

```bash
python3 -c "import pty, termios, fcntl; print('OK')"
```

- Check that `.env` does not set `TELEHARNESS_TERMINAL=0`.
- On Windows, the PTY Web Terminal is disabled (`platform_unsupported`).

## 6. Port blocked by browser or two instances logging each other out

- **Browser refuses to open the port:** modern browsers block WHATWG "bad ports" such as `6000`, `6665–6669`, or `10080`. Pick another port with `--port 4180` or `PORT=4170`.
- **Two portals on `127.0.0.1` log each other out:** browser cookies are scoped by hostname, not port. Give the second instance a distinct cookie name in `.env`, e.g. `TELEHARNESS_COOKIE_NAME=teleharness_dev_sid`.

## 7. Microphone (Voice mode), Web Push, or PWA install not working

- Browsers restrict microphone access, Web Push, and PWA installation to secure origins (`https://...` or `http://localhost`). Plain LAN HTTP (`http://192.168.x.x:...`) blocks all three.
- Put Teleharness behind **Tailscale Serve**, **Caddy** (`docker compose --profile tls up -d`), or `ops/portal-server.js`, and set `TELEHARNESS_PUBLIC_URL=https://your-host/teleharness/` in `.env`.

## 8. Tenant sandbox selftest fails

Open {{ui:common.settings > settings.section.security}} (`#/settings/security`) and run the 11/11 selftest. Common canonical codes from `lib/security/sandbox.js`:

| Code | Meaning & fix |
| --- | --- |
| `docker_down` | Docker daemon is stopped or unreachable — start `docker` service. |
| `runner_missing` / `sudo_denied` | `/usr/local/libexec/teleharness-tenant-run` or `/etc/sudoers.d/teleharness-tenant-runner` is missing on Linux. |
| `network_missing` / `egress_not_configured` | Internal `teleharness-sbx` Docker network or `egress_proxy` in `/etc/teleharness/tenant-runner.json` is not configured. |
| `no_engine` | Neither Docker, macOS Seatbelt (`/usr/bin/sandbox-exec`), nor Windows AppContainer is available — non-admin shell fails closed safely. |

## 9. Full-text search (`SQLite FTS5`) missing

- Teleharness requires **Node.js `>= 22.5`** for built-in `node:sqlite` FTS5 indexing (Node `22.0–22.4` runs the portal without built-in SQLite search). Check `node -v` and confirm `TELEHARNESS_SEARCH_NO_BG` is not set to `1`.
