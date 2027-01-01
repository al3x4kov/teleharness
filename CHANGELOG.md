# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
versions follow [SemVer](https://semver.org/). The app version lives in [`src/lib/version.js`](src/lib/version.js)
and is shown in Settings → About.

## [Unreleased]

## [2.27.14] — 2027-01-01

Patch release preventing overlapping EventHub watchdog sweeps from emitting duplicate stall aborts or dialog expirations and eliminating a macOS CI timer flake in `chat-journal` tests.

### Fixed
- **Watchdog in-flight guards (`lib/hub.js`, `tests/hub.test.js`, `3f10b10`).** Added per-ID `#aborting` and `#expiring` in-flight sets to `EventHub.#abortStalled()` and `EventHub.#expireDialogs()` so overlapping `setInterval` watchdog ticks while an upstream abort/reject request is in flight cannot emit duplicate aborts, dialog rejections, or `turn.stalled` events.
- **Deterministic chat-journal retry tests (`tests/chat-journal.test.js`, `b33dbd5`).** Replaced fixed sleeps with `waitUntil` polling in `JournalWriter` tests to eliminate timer-driven macOS CI flakiness.

## [2.27.13] — 2026-12-31

Security patch release updating transitive `ws` to `8.23.4` to resolve four high-severity WebSocket DoS vulnerabilities (version `2.27.13` also realigns the public release line with the production stream).

### Security
- **WebSocket DoS hardening (`package-lock.json`, `a791b78`).** Updated transitive `ws` (`8.23.1 → 8.23.4`, via `happy-dom`) to resolve `GHSA-8862-65x6-997w` (`CVE-2026-162250`), `GHSA-25qv-j4h4-x525` (`CVE-2026-162251`), `GHSA-w7p6-25gg-jppr` (`CVE-2026-162252`), and `GHSA-rx28-c24h-x234` (`CVE-2026-162253`).

## [2.27.11] — 2026-12-28

Patch release fixing cross-worktree Codex approval `request_id` collisions and adding session-scoped approval routing across `ClaudeRunner`, HTTP permission replies, and the Telegram bridge.

### Fixed
- **Crypto-unique Codex approval `request_id` (`lib/codex-shim.mjs`, `f9a9b64`).** Replaced the per-process `codex_ask_${++askSeq}` counter with `codex_ask_<16hex>_<seq>` (`randomBytes(8).toString("hex")`) so parallel Codex threads in separate worktrees never emit colliding approval IDs.
- **Session-scoped approval routing (`lib/claude.js`, `server.js`, `lib/telegram-bridge.js`, `f9a9b64`).** Added optional `sessionID` scoping to `ClaudeRunner.dialogOf()`, `ClaudeRunner.replyDialog()`, `POST /permission/:id/reply` (`?sessionID=` / `body.sessionID`), the Telegram `replyPermission` hook, and `TelegramBridge.markHandledFromPortal()`, ensuring an approval or portal resolution for one session can never route to or clear another session's pending dialog even if IDs collide.

## [2.27.10] — 2026-12-27

Patch release applying Dependabot security & maintenance updates (including `dompurify 3.5.2` hardening, Docker base image digests, and Temporal worker dependencies) and fixing two cross-platform CI race bugs on macOS and Windows.

### Security
- **DOMPurify hardening (`package-lock.json`, PR #30).** Updated `dompurify` (`3.5.1 → 3.5.2`), incorporating upstream `SAFE_FOR_TEMPLATES` bypass and Trusted Types hardening fixes.

### Changed
- **Frontend & optional dependencies (`package-lock.json`, PR #30, `61161e0`).** Updated `marked` (`18.4.2 → 18.4.4`) and `patchright-core` (`1.66.0 → 1.66.1`), keeping `patchright-core` exclusively in `optionalDependencies`.
- **Docker base image digests (`Dockerfile`, PR #29).** Refreshed SHA-256 digests for `node:22-trixie-slim`, `debian:trixie-slim`, and `python:3.12-slim-trixie` while preserving the Node 22 LTS and Python 3.12 pins.
- **Temporal worker dependencies (`worker/temporal/requirements.txt`, PR #31).** Updated `psycopg` and `psycopg-binary` (`3.3.10 → 3.3.11`), `protobuf` (`7.37.0 → 7.37.1`), and `types-protobuf` (`7.35.1.20261215 → 7.37.0.20261223`) while preserving the `nexus-rpc==1.6.0` pin.

### Fixed
- **Review snapshot racy-git detection on macOS (`lib/review-snapshot.js`, `20eb0f0`).** Preserved `.git/index` mtime (floored to whole seconds) on the temporary snapshot index copy so git racy-git protection still re-hashes same-second, same-size edits on 1-second mtime filesystems and macOS git.
- **ACP `finishHungAcp` teardown race on Windows (`lib/claude.js`, `8988040`).** Ignored late `is_error` disconnect results emitted by the ACP shim during `acp-release` teardown (when Windows `taskkill /T /F` terminates the child ACP binary before the shim), preventing the already-streamed assistant answer from being wiped by `dropText()`.

## [2.27.9] — 2026-12-20

Patch release updating frontend, Temporal worker, and GitHub Actions dependencies from Dependabot and stabilizing a timing-sensitive Windows CI hub retry test.

### Changed
- **Frontend dependencies (`package-lock.json`, PR #27).** Updated `@preact/signals` (`2.11.4 → 2.12.0`, `@preact/signals-core` `1.14.5 → 1.15.0`), `highlight.js` (`11.12.0 → 11.13.0`), and `marked` (`18.4.1 → 18.4.2`).
- **Temporal worker type stubs (`worker/temporal/requirements.txt`, PR #26).** Updated `types-protobuf` (`7.35.1.20261122 → 7.35.1.20261215`) while preserving the `nexus-rpc==1.6.0` pin.
- **GitHub Actions workflows (`.github/workflows/pages.yml`, `.github/workflows/security.yml`, PR #28).** Updated SHA-pinned `actions/upload-pages-artifact` (`5.0.0 → 5.0.1`) and `github/codeql-action/{init,analyze,upload-sarif}` (`4.39.6 → 4.39.7`).

### Fixed
- **Windows CI timing stability (`tests/hub-dialog-retry.test.js`, `f2c47a9`).** Widened the silence window in the `BUG-213` failed-abort retry test (`stallAbortMs: 250`, `stallTickMs: 25`, `sleep(60)`) to prevent false failures under Windows timer granularity and `waitUntil` polling jitter.

## [2.27.8] — 2026-12-15

Patch release fixing the **"Without prompts" (`full`)** admin permission mode across all four CLI engines so local `ask` defaults in engine configs no longer stall unattended turns, while keeping explicit user `deny` rules in `opencode.json` intact.

### Fixed
- **OpenCode v2 `full` mode & subagent prompts (`server.js`, `lib/binding.js`, `9dea3cb`).** Kept `ocPermRules("full")` as `[]` (clearing prior session-level `ask` overrides without overriding explicit `deny` rules in `~/.config/opencode/opencode.json` such as `rm -rf *` or keychain/secret blocks) and added live auto-approval (`reply: "once"`) for admin `permission.asked` events in `full` mode, including child subagents resolved via `parentID` (with `OC.getSession` fallback for newly spawned subagents). Tenant chats and active `plan` turns are never auto-approved.
- **Claude CLI `full` mode (`lib/claude.js`).** Passed `--permission-mode bypassPermissions --dangerously-skip-permissions` for admin `full` turns and auto-approved unexpected `can_use_tool` control requests outside `plan` mode.
- **Codex CLI `full` mode (`lib/codex-shim.mjs`).** Added `codexAppServerArgs` / `turnPolicy` wiring (`sandbox=danger-full-access`, `approvalPolicy=never`) and auto-approved `requestApproval` prompts for admin `full` turns while keeping tenant isolation enforced.
- **ACP (Gemini / Antigravity / Qwen / Copilot) `full` mode (`lib/acp-shim.mjs`, `lib/acp-chat.js`).** Propagated `admin` / `permMode` into `runAcpChat`, switched matching sessions to full/yolo mode via `session/set_mode` when advertised, and preferred `allow_always` / `allow_once` on permission requests for admin `full` turns.

## [2.27.7] — 2026-12-15

Patch release publishing the cross-platform Windows CI fix for the untrusted `core.fsmonitor` git hardening regression test.

### Fixed
- **Cross-platform `core.fsmonitor` test fixture on Windows (`tests/review-v2275-hardening.test.js`, `65bb609`).** Replaced the Unix-only `touch` `.git/config` edit with a platform-specific `.cmd`/`.sh` script configured via `git config core.fsmonitor`, ensuring the BUG-527 hardening test passes reliably on `windows-latest` CI runners.

## [2.27.6] — 2026-12-14

Patch release delivering security, process/PTY/proxy reliability, Linux egress sandbox, and MCP/chat UI hardening across server, frontend, and Docker packaging.

### Security
- **Untrusted repository `git` hardening in OpenSpec (`lib/openspec.js`).** Stripped inherited `GIT_*` environment variables, set `GIT_TERMINAL_PROMPT=0` / `GIT_CONFIG_NOSYSTEM=1` / `GIT_ATTR_NOSYSTEM=1` / `GIT_OPTIONAL_LOCKS=0`, and added untrusted `-c` flags (`core.fsmonitor=false`, `core.hooksPath=/dev/null`, `protocol.allow=never`, `core.sshCommand=/bin/false`, `credential.helper=`) to block arbitrary command execution via repository `.git/config`.
- **Fail-safe HTTP body caps (`server.js`, `routes/mcp-control.js`, `routes/specs.js`).** Added a 1 MiB fail-safe `DEFAULT_BODY_LIMIT` to `readBody` (with `req._bodyTooLarge` → HTTP `413`) and explicit per-route limits (`64 KiB` on MCP control / OpenSpec endpoints, `4 KiB` on `PUT /api/mcp/control/budget`).
- **Cross-origin redirect header stripping & strict JSON check in MCP HTTP probe (`lib/mcp-control.js`).** Stripped `Authorization`, `Proxy-Authorization`, `Cookie`, `X-API-Key`, `Mcp-Session-Id`, and custom server headers on cross-origin redirects in `fetchWithSafeRedirects` / `probeHttpServer`, and returned `{ ok: false, code: "invalid_json" }` instead of false `ok: true` when an endpoint responds HTTP 200 with non-JSON/non-SSE content.
- **Docker build context exclusions (`.dockerignore`).** Excluded `ops/certs`, `ops/certs/`, `report/`, and `graphify-out/` so local TLS keys and reports are never copied into locally built Docker images.

### Fixed
- **Internal egress sandbox routing & Linux host setup (`server.js`, `ops/sandbox/linux/setup-egress-host.sh`).** Routed `/internal/egress/*` to `handleInternalEgress` before the `/teleharness` prefix check, and removed the self-referencing symlink (`ln -sfn src == dst`) and duplicate sudoers rule in `setup-egress-host.sh`.
- **Process lifecycle, PTY write queue & upstream proxy buffer cap (`lib/claude.js`, `lib/codex-shim.mjs`, `lib/pty-helper.py`, `lib/terminal.js`, `lib/proxy.js`).** Computed real process `startMs` on Linux/macOS in `inspectProcess` with fail-safe skip for generic `node` on reused PIDs; added non-blocking `select` write queueing, `binascii.Error` handling, and recursive descendant `kill_pgrp` in `pty-helper.py`; removed synchronous `SIGKILL` race in `terminal.js`; spawned `codex app-server` with `groupSpawnOpts` in `codex-shim.mjs`; capped upstream response buffering at 32 MiB in `lib/proxy.js`.
- **MCP modal focus, mobile input zoom, chat sheets & HTTP LAN UUIDs (`src/components/settings/McpControlPlane.jsx`, `src/components/settings/mcp-control.css`, `src/components/chat/ChatCost.jsx`, `src/components/chat/ChatControlSheets.jsx`, `src/components/temporal/{ui,StartRun,Schedules,RunDetail}.jsx`).** Fixed `McpModal` focus loss while typing, raised `.mcpc-input`/`.is-mono` to `16px` to prevent iOS Safari auto-zoom, added stale-response cancellation and error reset in `ChatCostSheet`, surfaced load error + retry in `ChatMcpSheet`, and added a `safeRandomUuid` fallback for insecure `http://LAN` contexts.
- **`TELEHARNESS_BROWSER_HEADLESS` wiring (`lib/config.js`, `lib/browser-hub.js`, `server.js`, `bin/teleharness-browser-mcp.mjs`).** Wired the documented `TELEHARNESS_BROWSER_HEADLESS=1` env var end-to-end into `loadConfig`, `BrowserHub`, `server.js`, and the browser MCP server.

## [2.27.5] — 2026-12-14

Patch release publishing the refreshed CLI client and orchestrator comparison tables across README and the bilingual landing page, and stabilizing the Windows CI test runner timeout for git-heavy serial test suites.

### Changed
- **Comparison tables refresh (`README.md`, `README.ru.md`, `site/index.html`, `site/ru/index.html`, `a9bd746`).** Updated the feature comparison matrices across English/Russian READMEs and the GitHub Pages landing page against current leading CLI coding clients and orchestrators.

### Fixed
- **Windows CI per-file timeout for serial suites (`tests/run-tests.mjs`, `tests/run-tests-runner.test.js`).** Raised the default `node --test --test-timeout` ceiling for serial process-spawning suites (180 s on Windows, 120 s on POSIX, overridable via `TELEHARNESS_TEST_FILE_TIMEOUT_MS`) while keeping 60 s for parallel unit suites, resolving intermittent 60 s timeout failures in `tests/worktrees.test.js` on `windows-latest`.

## [2.27.4] — 2026-12-13

Patch release publishing the bilingual User Guide and redesigned GitHub Pages landing page, hardening guide HTML sanitization for CodeQL alerts `#118`–`#121`, and refreshing npm, Python Temporal worker, Docker, and GitHub Actions dependencies.

### Added
- **Bilingual User Guide & `/docs/` site (`docs/guide/{en,ru}/*.md`, `scripts/build-guide.mjs`, `site/docs.*`, `tests/guide.test.js`, `ee7f7e1`, `00b52c5`, `241b33c`, `071db66`).** Added a 25-page English/Russian User Guide with static HTML (`/docs/`, `/ru/docs/`), clean agent Markdown (`/docs/<slug>.md`), `/llms.txt`, `/llms-full.txt`, `/ru/llms.txt`, full-body client-side search index (`index.json`), sitemap, Troubleshooting & FAQ, deep setup recipes, and strict CI freshness/screenshot/i18n-token validation (`npm run docs:check`).

### Changed
- **Redesigned bilingual homepage (`site/index.html`, `site/ru/index.html`, `site/site.css`, `site/site.js`, `954c138`).** Streamlined the GitHub Pages landing page into a focused Teleharness product one-pager with live demo, User Guide links, and interactive screenshot inspection.
- **Dependencies & CI toolchain (`package-lock.json`, `worker/temporal/requirements.txt`, `Dockerfile`, `.github/workflows/security.yml`).** Updated `marked` (`18.4.0 → 18.4.1`), `preact` (`11.2.0 → 11.3.0`), `patchright-core` (`1.64.3 → 1.66.0`), Temporal Python worker packages (`temporalio 1.37.0 → 1.38.0`, matching `nexus-rpc 1.5.0 → 1.6.0`, `psycopg`/`psycopg-binary 3.3.9 → 3.3.10`, `protobuf 7.36.2 → 7.37.0`), pinned `node:22-trixie-slim` Docker base image digest (`f0960f8 → 8aab0e1`), and `github/codeql-action` (`4.39.5 → 4.39.6`).

### Security
- **Guide HTML tag stripping & parser-level raw-HTML allowlist (`scripts/build-guide.mjs`, `tests/sast-security-hardening.test.js`).** Replaced single-pass tag regexes in `headingSlug` and `renderer.heading` with a linear-time depth-tracking `stripHtmlTags()` scanner and replaced the post-render `<script>` regex filter with a strict `marked` `renderer.html` allowlist (`<kbd>`, `</kbd>`, `<br>`; all other raw HTML is escaped), resolving CodeQL high alerts `#118`–`#121` (`js/bad-tag-filter`, `js/incomplete-multi-character-sanitization`).

### Fixed
- **Guide Markdown & mobile viewport polish (`scripts/build-guide.mjs`, `site/docs.css`, `0028acc`, `c2a52ed`).** Avoided nested bold markers when expanding `{{ui:...}}` into Markdown and wrapped long inline code spans cleanly on narrow mobile viewports.
- **Cross-platform POSIX mode assertion in `mcp-control` tests (`tests/mcp-control.test.js`, `941506d`).** Guarded the `0o600` file mode check on Windows so CI passes across Linux, macOS, and Windows.

## [2.27.0] — 2026-12-12

Minor feature release streamlining the chat composer on desktop and mobile, adding a configurable MCP token budget warning threshold, switching the Attention Board preview to a non-reflowing slide-over drawer, and fixing iOS Safari empty composer textarea height.

### Added
- **Configurable MCP token budget threshold (`lib/mcp-control.js`, `routes/mcp-control.js`, `src/components/settings/McpControlPlane.jsx`, `src/components/settings/mcp-control.css`, `src/lib/api.js`, `src/lib/i18n/`).** Made the MCP Control Plane token budget warning threshold (default `15 000` tokens, critical `×2 = 30 000`) editable in **Settings → MCP** (`1 000`–`500 000` tokens) with an inline editor, live `×2` critical preview, one-click reset to default, and admin-only `PUT /teleharness/api/mcp/control/budget` persistence in `data/mcp-control-settings.json` (`0600`). Sync planning (`planSync`) and danger banners dynamically reflect the configured threshold across all 11 languages.

### Changed
- **Clean chat composer and header «⋯» menu controls (`src/components/chat/ModelBar.jsx`, `src/components/chat/ChatControlSheets.jsx`, `src/components/ChatMenu.jsx`, `src/components/chat/ChatCost.jsx`, `src/components/views/ChatView.jsx`, `src/components/views.css`, `src/components/costs.css`, `src/lib/i18n/`).** Removed the bottom context/subscription/compact bar and the permission mode, thinking effort, and MCP pills from underneath the composer in both desktop and mobile views — keeping only `[Model]` and `[Agent]` pills below the input. Moved all four controls (*Context management*, *Permission mode*, *Thinking*, and *MCP*) into the chat header **«⋯»** menu with live status subtitles (including warning highlight when context is high) and dedicated sheets matching *Continue in another engine*, while keeping the sidebar chat row menu compact.
- **Attention Board slide-over preview (`src/components/views/BoardView.jsx`, `src/components/board.css`).** Converted the desktop (`≥ 768 px`) Board item and Review Queue preview panel into a fixed right-side slide-over drawer (`max-width: 420px`, RTL-aware) so opening a preview never reflows or squeezes the 4-column board layout; added outside-click, toggle-reclick, section-switch, and `Escape` dismissal.

### Fixed
- **iOS Safari empty composer textarea height (`src/components/chat/Composer.jsx`, `src/components/chat.css`, `src/claude-look.css`).** Added explicit CSS `min-height: 44px` (`40px` when the on-screen keyboard is open) and avoided setting inline `height` when the textarea is empty, preventing WebKit `scrollHeight=0/22` collapse from clipping the composer placeholder on iPhone.

## [2.26.4] — 2026-12-11

Patch maintenance release publishing the Windows CI sandbox unit test fix committed after `v2.26.3`.

### Fixed
- **Cross-platform root path checks in macOS Seatbelt sandbox (`lib/security/sandbox.js`, `tests/security-sandbox.test.js`, `0abb21b`).** Replaced hardcoded `"/"` root-prefix checks in `resolveMacRoPaths()` and `createSandboxEngine()` with a `path.sep`-aware `isUnderRoot()` helper and escaped Windows backslashes in the Seatbelt profile literal assertion so `tests/security-sandbox.test.js` passes reliably on Windows CI.

## [2.26.3] — 2026-12-10

Patch release improving ACP Agent Catalog clarity, updating GitHub Copilot CLI to `1.0.124`, and polishing README documentation.

### Fixed
- **ACP Agent Catalog unavailable guidance (`lib/acp-registry.js`, `src/components/views/AcpCatalog.jsx`, `src/components/acp.css`, `src/lib/i18n/`).** Added structured `unavailableReason` classification (`native_engine`, `version_mismatch`, `unsupported_platform`, `unsupported_distribution`, `deprecated`, `not_verified`) with contextual metadata (`pinnedVersion`, `requiredPlatform`, `expectedPackage`), bumped registry cache schema to `CACHE_VERSION = 5`, added a catalog security-policy note, and rendered always-visible localized reason + next-action hints under *"Install unavailable"* across all 11 languages.
- **GitHub Copilot CLI ACP version bump (`lib/acp-registry.js`).** Updated the verified pinned `@github/copilot` package from `1.0.114` to `1.0.124` (matching the live ACP registry, verified with `--acp` support and `npm-loader.js`).
- **Primary action button contrast (`src/claude-look.css`).** Fixed `.btn { background: transparent }` overriding `.btn-primary` fill on combined `class="btn btn-primary"` buttons (ACP install confirmation, ACP sign-in wizards, GitHub connect), restoring high-contrast `--ink-pill` background and text in both light and dark themes.

### Documentation
- **Public README polish (`README.md`, `README.ru.md`).** Removed the extra comma after `Gemini (ACP)` in the English H1 heading and added optional **Obsidian** (`TELEHARNESS_KB_ROOT` persistent agent memory / knowledge base) to the Requirements tables in both `README.md` and `README.ru.md`.

## [2.26.2] — 2026-12-10

macOS hotfix release hardening the Seatbelt command sandbox, fixing local Dev Services port discovery on macOS, and surfacing explicit unsupported-OS notices on Windows.

### Fixed
- **macOS Dev Services & Debugger Radar port discovery (`lib/dev-services.js`, `routes/dev-services.js`, `src/components/DevServicesCard.jsx`, `src/lib/i18n/`).** Added native macOS TCP listener discovery via `/usr/sbin/lsof` and batched process metadata inspection (`lsof -d cwd` + `ps -ww`) in at most 4 fail-soft subprocess calls per scan (3 s timeout), macOS symlink `realpath` matching (`/var` ↔ `/private/var`), and system daemon filtering (`com.docker.backend`, `ControlCenter`, `rapportd`, `sharingd`, `remoted`, `mDNSResponder`, `launchd`) to avoid duplicating Docker Desktop ports. On unsupported OSes (such as Windows), the API now returns `portsDiscovery: "unsupported"` and `DevServicesCard` renders an explicit localized notice across all 11 languages instead of a misleading *"nothing found"* state.
- **macOS Seatbelt sandbox hardening (`lib/security/sandbox.js`, `lib/security/index.js`, `lib/security/selftest.js`, `ops/sandbox/macos/tenant.sb`, `server.js`).** Stripped host `process.env` secrets via `/usr/bin/env -i`, replaced the no-op Seatbelt `probe()` with real `sandbox-exec` verification and honest `engine_broken` status reporting on selftest failure, fixed macOS 26 `SIGABRT` / `getcwd` noise in `tenant.sb` with tenant `cwd` + `realpath` normalization, added `roPaths` (Memory Guard) support to `macos-seatbelt` and `macos-docker`, and enabled the embedded local egress proxy on `darwin`.
- **Firewall routes test isolation (`tests/skill-mcp-firewall-routes.test.js`).** Fixed test fixture option naming (`home` instead of `homeDir`) so the test never reads the host user's `~/.config/opencode/opencode.json`.

## [2.26.1] — 2026-12-09

Patch maintenance release publishing the CI test fix committed after `v2.26.0`.

### Fixed
- **Allowlisted admin BrowserHub coordination env vars in `tests/claude-server.test.js` (`c1ca502`).** Updated the Claude server env isolation test to allow the non-secret coordination variables `TELEHARNESS_BROWSER_HUB_URL` and `TELEHARNESS_CHAT_SESSION_ID` while continuing to verify that all portal secrets and other `TELEHARNESS_*` environment variables are blocked from the spawned CLI process.

## [2.26.0] — 2026-12-09

Stealth Browser MCP (`patchright-core` headful + 20+ parallel isolated contexts) and interactive in-chat Browser Live Stream with fullscreen human takeover.

### Added
- **Stealth Browser Hub & Parallel MCP (`lib/browser-hub.js`, `bin/teleharness-browser-mcp.mjs`, `routes/browser.js`, `server.js`).** Replaced single-profile headless browser automation with a shared headful `patchright-core` BrowserHub (automatic Xvfb virtual display on Linux, system Chrome/Chromium auto-discovery on Linux/macOS/Windows) that spawns 20+ conflict-free isolated `BrowserContext` sessions in parallel without `user-data-dir` locks. Includes a compact 17-tool MCP stdio bridge (`teleharness-browser-mcp`) secured over loopback with a `0o600` per-host secret token, optional persistent cookie profiles (`save-cookies`), and automatic chat session binding across Claude Code, Codex, OpenCode, and ACP agents.
- **Interactive Browser Live Stream in Chat (`src/components/chat/{BrowserStream,BrowserFullscreenModal,CompactBrowserSteps}.jsx`, `browser-stream.css`, `ToolCard.jsx`, `MessageList.jsx`).** Browser steps stay collapsed by default (matching regular tool rows) with a live status pill; expanding a step streams real-time CDP `Page.startScreencast` frames inline (`max-height: 240px`, WebSocket with automatic SSE + POST fallback and 0 idle screencast cost while collapsed). One click opens a body-portaled fullscreen takeover overlay with mouse/touch/scroll/keyboard input, mobile quick-key & text input bar, cookie save button, prominent Exit Fullscreen control, and stream-ended notices when the AI turn finishes.
- **Compact-Mode Browser Step Surfacing (`CompactBrowserSteps.jsx`, `MessageList.jsx`, `ToolCard.jsx`).** Even with execution detail off (default compact feed), active browser sessions surface as a standard collapsed step right above the turn preloader so admins can jump into a Cloudflare challenge or login flow without toggling detailed mode, and expanded cards remain readable with an Ended badge after the turn completes.
- **11-Language Localization (`src/lib/i18n/`).** Added 27 localized browser stream strings across all 11 supported languages (`en`, `ru`, `zh-CN`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `hi`, `ar`).

### Stability & Security
- **Memory & Lifecycle Hardening (`lib/browser-hub.js`).** Added 90-second idle Chromium reaping (0 idle RAM when no browser sessions are active), per-browser context cap with automatic process pooling and crash respawn, per-session serialization queue, automatic CDP screencast pause on zero viewers, navigation/wait timeouts, and automatic session teardown on chat turn completion or interruption.
- **Fail-Closed Auth & SAST Hardening (`routes/browser.js`, `lib/browser-hub.js`, `bin/teleharness-browser-mcp.mjs`).** Browser routes and WebSocket upgrades are strictly admin-only with Origin validation and one-time WS tickets; eliminated `existsSync` TOCTOU races, used exclusive `wx` atomic file writes, and avoided `eval()` in `browser_evaluate`.

## [2.25.5] — 2026-12-08

Patch maintenance release publishing the CI test race fix committed after `v2.25.4`.

### Fixed
- **Stabilized SSE `ready` and end-bump assertions in `tests/bugfix-172-server.test.js`.** Attached the `.ready` promise to the returned promise in `sseUntil` (instead of the underlying HTTP request object) and observed both start and completion `session.updated` events on a single SSE stream in `BUG-13.16`, preventing missed completion frames during fast turns.

## [2.25.4] — 2026-12-07

Patch security release addressing CodeQL alert #117 in ACP model context limit detection.

### Security
- **Split mixed anchored regex alternations in `acpContextLimit` (`lib/acp-registry.js`, `tests/sast-security-hardening.test.js`, CodeQL #117).** Replaced mixed anchored/unanchored regex alternations (`/^gemini\b|gemini-|antigravity/` and `/^(gpt-5|o3|o4)|codex/`) with explicit anchored prefix checks plus `.includes(...)` substring checks and added regression unit coverage.

## [2.25.3] — 2026-12-06

Major token efficiency, cross-engine context control, per-model token analytics, and chat autoscroll stability release (`v2.25.0`–`v2.25.3`).

### Added
- **Cross-engine context compaction & handoff (`POST /api/session/:id/compact`, `lib/claude.js`, `lib/chat-journal.js`, `src/components/chat/{ContextMeter,ChatCost}.jsx`).** Compact long sessions in place or fork them into a fresh chat with a concise handoff summary across Claude Code, Codex, ACP (Gemini / Copilot), and opencode. Compaction writes a clean summary marker, immediately resets `ContextMeter` to the handoff token estimate while keeping cumulative chat totals intact, and isolates the marker from the preceding assistant turn.
- **Per-chat reasoning effort & MCP profile selector (`lib/binding.js`, `lib/mcp-control.js`, `lib/claude.js`, `lib/codex-shim.mjs`, `src/components/chat/ModelBar.jsx`).** Override reasoning effort (`off` / `low` / `medium` / `high` / `max`) per chat and switch admin MCP server profiles (`none` or curated subsets) per chat to cut context overhead on routine tasks.
- **Per-model & per-engine token analytics (`lib/cost/report.js`, `routes/costs.js`, `src/components/views/CostsSection.jsx`, `src/components/chat/ChatCost.jsx`, `src/components/chat/RightPanel.jsx`).** Added a `$ · API` ↔ `Tokens` mode toggle across all Costs slices (by model, engine, project, top chats, runs, and users), `Cache hit rate` and token breakdowns, per-turn drill-down (`GET /api/costs/turns?sid=`), engine/model filters, `MCP Budget` per-CLI breakdown in `RightPanel`, and 6-provider subscription presets. When a chat uses a model without an API price entry, `ChatCostSheet` leads with total tokens (plus a clear "no API price" pill) instead of *"no data"*.
- **Optional fast commit-message model (`TELEHARNESS_COMMIT_MODEL`, `routes/git.js`, `lib/config.js`).** Configure a fast lightweight model (`providerID/modelID`) for Git commit message suggestions without switching the chat's primary model.

### Performance & Token Efficiency
- **Prompt cache preservation & duplicate injection elimination (`lib/claude.js`, `lib/chat-journal.js`, `lib/acp-chat.js`, `ops/opencode/plugin-v2/{hooks.mjs,index.ts}`).** Stabilized journal filenames before Turn 1 (`JournalWriter.plannedFileOf`), restricted `--system-prompt-snapshot off` to actual prompt changes, deduplicated `<system-reminder>` user prompts in OpenCode v2 history, skipped re-injecting static ACP system prompts and already-sent images on resumed turns, dropped `HH:MM` timestamps from Knowledge Base snapshots, omitted redundant full plan bodies on unedited plan approvals, pruned oversized legacy tool outputs in older turns, and defaulted Temporal model steps to lightweight mode (`includeKb: false`, `includeUserPrompt: false`, `mcpProfile: "none"`).
- **Balanced default GLM reasoning effort (`lib/config.js`, `.env.example`).** Lowered default `TELEHARNESS_GLM_VARIANT` from `max` to `high` and added `glm-5.4` pricing to `shared/model-prices.json`.
- **Managed-engine tool-loop protection (`lib/hub.js`, `server.js`).** Extended repeated-tool-call loop detection (`TELEHARNESS_LOOP_ABORT_COUNT`) to abort runaway turns in managed Claude/Codex/ACP sessions as well as opencode.

### Fixed
- **Multi-engine context & token reporting (`lib/acp-chat.js`, `lib/acp-models.js`, `lib/acp-registry.js`, `lib/claude.js`, `server.js`, `src/lib/context-cost.js`, `src/components/views/HomeView.jsx`).** Populated `limit.context` for ACP models, captured ACP `usage_update` and `session/prompt` token metrics, enriched `GET /api/session` from usage ledger and session journals for all engines, guarded multistep ACP turns without `usage_update` against overcounting `context_tokens` while keeping cumulative totals exact, and set `t_context` for opencode answers plus service usage accounting for `lib/title.js`.
- **Chat autoscroll stability during fast tool/reasoning bursts (`src/components/chat/MessageList.jsx`, `src/components/views/ChatView.jsx`, `src/components/chat.css`).** Prevented browser scroll-anchoring (`overflow-anchor: none`) and synchronous layout growth (new tool steps, streaming deltas, composer height changes) from erroneously unpinning the bottom autoscroll, while preserving instant manual scroll-up unlock and the jump-to-latest pill.
- **Adversarial Review, Costs, Security & Telegram fixes (`routes/review.js`, `src/components/views/{ReviewView,SecuritySection}.jsx`, `src/components/temporal/RunCost.jsx`, `lib/telegram-bridge.js`).** Made adversarial verification non-blocking with cancellation (`POST /api/review/:id/verify/cancel`) and fixed Escape key handling; validated network allowlist domains in Security settings; stopped displaying `$0.00` on Temporal runs with no cost data; fixed Telegram Temporal run deep-links (`/temporal/run/`).

## [2.24.10] — 2026-12-06

Routine dependency and CI maintenance updates.

### Security
- **Update `dompurify` to `3.5.1` (`package-lock.json`, PR #19).** Applied DOMPurify 3.5.1 hardening fixes (including `IN_PLACE` + `<selectedcontent>` sanitization edge cases) alongside `marked` `18.3.0` → `18.4.0`.

### Changed
- **Update `actions/setup-node` to `v7.2.0` (`.github/workflows/{ci,pages,publish-npm,security}.yml`, PR #20).** Bumped SHA-pinned `actions/setup-node` across all GitHub Actions workflows.
- **Pin Python 3.12 minor series in Dependabot (`.github/dependabot.yml`, `tests/public-onboarding.test.js`).** Ignored `semver-minor` and `semver-major` bumps for Docker `python` images (analogous to Node 22 LTS) so `temporal-worker` stays on `python:3.12-slim-trixie` while continuing to receive security digest/patch updates.

## [2.24.9] — 2026-12-04

Security hardening and cross-platform CI/macOS/Windows compatibility fixes.

### Security
- **Eliminate CodeQL TOCTOU alerts (`lib/openspec.js`, `lib/temporal/verify-step.js`).** Replaced `stat`/`lstat` followed by `readFile`/`open` with descriptor-based `open(..., O_RDONLY | O_NOFOLLOW)` + `fh.stat()` / `fh.readFile()` in `.git` worktree detection and untracked diff formatting to eliminate symlink/file-system race conditions (#115, #116).

### Fixed
- **macOS symlinked tenant roots in Workspace & Specs authorization (`lib/workspace-registry.js`, `routes/specs.js`).** Canonicalized tenant root directories via `realpath` alongside lexical roots so macOS `/var -> /private/var` symlinked roots pass workspace and specs authorization checks consistently.
- **Windows CI & path handling compatibility (`routes/files.js`, `lib/host.js`, `tests/bug4xx-*.test.js`, `tests/github-dispatch.test.js`).** Walked parent path segments on `ENOENT` in file existence checks to detect non-directory ancestors reliably on Windows, accepted optional `v` prefix in `parseClaudeVersion`, and updated cross-platform test fixtures.

## [2.24.8] — 2026-12-03

Major portal performance overhaul (~89% smaller initial JS bundle, ~8.4× smaller heavy chat history payloads, fast SWR HomeView) plus 100 reliability, localization, accessibility, and RTL fixes across server, hub, Temporal, GitHub, Review, Workspaces, and UI (`v2.24.5`–`v2.24.8`).

### Performance
- **ESM code-splitting & lazy loading (`build.mjs`, `public/index.html`, `site/demo/index.html`, `scripts/build-pages.mjs`, `lib/static.js`, `src/main.jsx`, `src/components/AppShell.jsx`, `src/lib/hljs-loader.js`, `src/lib/i18n/ru-boot.js`).** Switched frontend bundling from monolithic IIFE (`~2.29 MB` raw / `~476 KB` Brotli) to ESM splitting (`app.js` `~196 KB` raw / `~52 KB` Brotli, **−89%**) with content-hashed `/chunks/*` served with `Cache-Control: public, max-age=31536000, immutable`. Lazy-loaded `highlight.js` grammars, 12 secondary views, desktop `RightPanel`, and non-English locale dictionaries (with pre-paint `<link rel="preload">` for the stored language) while keeping a single cascade-ordered `app.css`.
- **Fast heavy chat history (`lib/message-compact.js`, `server.js`, `src/lib/api.js`, `src/lib/store/session.js`, `src/components/chat/{MessageList,ToolCard}.jsx`).** Added server-side `?compact=1` truncation of large completed tool outputs (`> 4 KB`) and inputs (`> 2 KB`), lowered initial history page size to `30` messages (with full on-demand expansion via `GET /api/session/:id/message`), added an in-memory 8-chat LRU cache for instant switching, and deferred `ToolCard` body mounting until opened (**−96%** mounted tool bodies in long threads; heavy session payloads cut up to **8.4×**).
- **Fast HomeView & SWR session cache (`server.js`, `src/lib/store/catalog.js`, `src/components/views/HomeView.jsx`).** Stripped unused `permissions` arrays from `GET /api/session` (**−38%** payload) and added weak `ETag` + `304 Not Modified` revalidation, prioritized `/api/session` in `init()`, added per-user `sessionStorage` stale-while-revalidate caching, and windowed `HomeView` rendering (`HOME_PAGE = 40` with incremental *"Show more"*).

### Fixed
- **Server, Hub, HTTP compression & search (`server.js`, `lib/hub.js`, `lib/http-compress.js`, `lib/attach.js`, `lib/session-search.js`).** Fixed `abort` queue cleanup to prevent ghost follow-up turns; fixed Brotli/gzip streaming backpressure and zip drain deadlocks (`quality=4` for fast dynamic compression); switched `teleharnessInternal` SSE filtering to structural JSON inspection and cleaned `#sessionDir` on deletion/resync; excluded internal Temporal step chats (including Claude title overlays) and subagent sessions from `/api/session/search`; added strict JSON/title validation (`400`) and safe filename length caps.
- **Temporal, GitHub, Review, Workspaces & Costs (`lib/temporal/*`, `routes/temporal*.js`, `lib/github/*`, `lib/review.js`, `lib/workspace-registry.js`, `lib/cost/report.js`).** Hardened Temporal trigger spec validation, external workflow error formatting, and GitHub webhook/poller pagination & ETag handling; fixed diff snapshots on staged `git mv`; added symlink alias tracking and `~` home expansion in Workspace Registry & Cost reports; fixed iOS PWA `apple-touch-icon.png` (`180×180`) and `black-translucent` status bar.
- **11-language i18n, WCAG accessibility & Arabic RTL (`src/lib/i18n/locales/*.json`, `src/app.css`, `src/components/*`).** Eliminated remaining Russian leaks in non-RU locales (cached selftest probes, audit journal entries, GitHub `eventRef`, review statuses); improved WCAG contrast, `44px` touch targets, and `16px` mobile inputs; refined Arabic RTL drawer spacing with open `RightPanel` and LTR BiDi isolation for paths, diffs, and currency values.

## [2.24.4] — 2026-12-03

Security hardening resolving all 7 open CodeQL alerts across filesystem access, i18n/preloader caches, and landing-page inspector asset selection.

### Security
- **Eliminated TOCTOU filesystem races (`lib/security/skill-mcp-firewall.js`, `lib/workspace-registry.js`).** Replaced path-based `stat`-then-`readFile` sequences with single-descriptor reads (`fs.openSync` + `fs.fstatSync` + `fs.readFileSync(fd)` in skill discovery, and `fsp.open(..., O_RDONLY | O_NOFOLLOW)` + `fh.stat()` + `fh.readFile()` in Git worktree metadata inspection).
- **Eliminated remote property injection in i18n and preloader caches (`src/lib/i18n.js`, `src/components/chat/TurnPreloader.jsx`).** Migrated `DICTS`, `pluralRules`, and `variantCache` from plain objects to `Map` (with a read-only `Proxy` for `DICTIONARIES` and own-property dictionary lookup).
- **Hardened landing-page subsystem inspector against DOM XSS (`site/site.js`).** Restricted `inspImg.src` assignments to a static allowlist of verified screenshot asset paths via `resolveInspectorSrc`.

## [2.24.3] — 2026-12-02

English default UI language across all fresh sessions and demos, plus cleaner mobile PWA file sharing without duplicate filename text.

### Changed
- **English (`en`) as default UI language (`shared/i18n-langs.js`, `src/lib/i18n.js`, `src/lib/i18n/en.js`, `src/lib/i18n/locales/ru.json`, `public/index.html`, `site/demo/index.html`).** Set `DEFAULT_LANG = "en"` with English listed first in `LANGS` and `<html lang="en">`. Fresh browser sessions now open strictly in English until a user picks another language in the sign-in picker or Settings → Language (all 11 languages including Russian and Arabic RTL remain bundled/lazy-loaded with per-user server sync).

### Fixed
- **Mobile PWA file sharing without duplicate filename text (`src/lib/download.js`).** When sharing a downloaded file via `navigator.share({ files: [file] })` on iOS/Android PWA, omitted the redundant `title` field so messaging apps receive only the attached file instead of an extra text message repeating the filename.

## [2.24.2] — 2026-12-02

18 UI, accessibility, performance, and reliability polish fixes across 11-language localization, Attention Board, Temporal runs, Workspaces, Git, Terminal, and Chat.

### Fixed
- **11-locale translation parity (`src/lib/i18n/locales/*.json`, `src/components/settings/AboutSection.jsx`, `SecuritySection.jsx`, `FirewallPanel.jsx`, `WorkspacesSection.jsx`, `McpControlPlane.jsx`, `DevServicesCard.jsx`).** Added 129 previously untranslated strings across all 9 lazy-loaded locale bundles (`zh-CN`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `hi`, `ar`), eliminating fallback Russian/English strings in Settings, Firewall, Workspaces, and Security panels.
- **WCAG AA contrast in light and dark themes (`src/app.css`).** Raised primary button contrast in dark theme (`--accent-fg` / `#141210` on bright amber/accent pills) and darkened muted secondary captions (`--muted`, `--text-secondary`) in light theme to meet WCAG AA readability across desktop and mobile.
- **Fast cached Attention Board & Temporal runs (`lib/attention.js`, `lib/temporal/run-summary.js`, `lib/workspaces.js`, `routes/attention.js`).** Eliminated cold multi-second stalls on `/api/attention`, `/api/attention/digest`, and `/api/temporal/runs` via stale-while-revalidate caching, bounded concurrency, and non-blocking workspace/git status refresh.
- **Symlink workspace & cost deduplication (`lib/workspace-registry.js`, `lib/costs.js`).** Canonicalized workspace paths with `fs.realpathSync` so symlinked home/project folders never appear twice in the project switcher or double-count in cost breakdowns.
- **Claude CLI PATH detection in About & healthz (`lib/host.js`, `lib/claude.js`).** Resolved `claude` across `PATH` and common user bin locations (`~/.local/bin`, `/usr/local/bin`) instead of showing a misleading *Not installed* status when launched outside an interactive shell.
- **Chat, Git, Terminal, and Settings UI polish (`src/components/ChatView.jsx`, `GitView.jsx`, `TerminalView.jsx`, `ModelBar.jsx`, `FileCard.jsx`, `SpecsView.jsx`, `SettingsView.jsx`, `NotificationsSection.jsx`, `DefinitionEditor.jsx`).** Added friendly empty states for `#/git` without a selected project and 30-day accepted costs; improved Web Terminal reconnect banner on network errors; balanced mobile `ModelBar` chips and stopped agent label truncation; reconciled live background subagents in `ChatView` and rendered inline file cards cleanly under captions; fixed duplicate *"Specs · Specs"* header, *"About"* line wrapping, detached Supervisor checkbox alignment, global notification toggle visual state, and *"Save"* / *"Save & apply"* button labeling.

## [2.24.1] — 2026-12-02

Fixed false *"Temporal is not responding"* alerts for historical runs past Temporal's 14-day retention window.

### Fixed
- **Temporal 14-day retention `EXPIRED` handling (`lib/temporal/runtime.js`, `lib/temporal/run-summary.js`, `lib/attention.js`, `routes/temporal.js`, `src/components/temporal/RunsList.jsx`, `RunDetail.jsx`, `ui.jsx`).** Distinguished Temporal's `workflow not found` / `NOT_FOUND` (history purged after the 14-day retention window) from real Temporal outages (`503`). Runs past retention now map to status `EXPIRED` (`summary.kind = "expired"`), cache permanently in `runSummaryCache`, no longer trigger the red *"Temporal is not responding"* banner or inflate the *Errors* counter, show a calm *"Archived (>14d)"* badge and info notice in run details without dead resume buttons, return `409` on `POST /api/temporal/runs/:id/resume`, and are ignored by the Attention Board so `sources.temporal` stays healthy.

## [2.24.0] — 2026-12-02

Skill & MCP Security Firewall: supply-chain static scanning, SHA-256 lockfile rug-pull detection, MCP sync firewall gate, and external GitHub trigger taint-mode approval gates.

### Added
- **Skill & MCP Security Scanner (`lib/security/skill-mcp-scanner.js`).** Scans skills and MCP server definitions (including probed tool descriptions) across 16 security rules covering Unicode BiDi overrides, Tag characters, zero-width smuggling, hidden HTML directives, prompt-injection overrides, shell download-and-exec (`curl|sh`, base64 pipes), secret harvesting, and exfiltration sinks, with automatic secret redaction in snippets.
- **SHA-256 Lockfile & Rug-Pull Detection (`lib/security/skill-mcp-firewall.js`, `routes/security.js`, `routes/mcp-control.js`).** Persists atomic `0600` lockfile digests in `<data>/skill-mcp-lockfile.json`, detects post-pin drift (`drifted`), gates `POST /api/mcp/control/apply` on critical/drifted servers unless explicitly acknowledged, and exposes admin-only `/api/security/firewall{,/scan,/pin,/taint}` endpoints.
- **External Trigger Taint Mode (`lib/security/taint.js`, `lib/temporal/command-step.js`, `lib/temporal/pr-step.js`, `worker/temporal/pipeline.py`, `model_activity.py`).** Automatically marks runs started by external GitHub triggers as `tainted` (with payload scan findings and audit log records), requiring explicit human approval (`tainted_run`) before `command` or `pull_request` steps execute (replay-safe behind `workflow.patched("taint-command-approval-v1")`).
- **Firewall UI (`src/components/settings/FirewallPanel.jsx`, `McpControlPlane.jsx`, `SecuritySection.jsx`, `BoardView.jsx`, `RunDetail.jsx`).** Added the *Skills & MCP* tab in Settings → Security (scan, pin clean, acknowledge critical, unpin, global taint toggle), firewall risk/integrity badges in MCP Control Plane, and taint badges + approval banners in Attention Board and Temporal run details.

## [2.23.0] — 2026-12-02

Full 11-language UI localization with Arabic RTL layout and per-user server language synchronization.

### Added
- **11-language localization (`shared/i18n-langs.js`, `src/lib/i18n.js`, `src/lib/i18n/locales/*.json`, `build.mjs`).** Expanded UI localization to 11 languages: English (`en`), Russian (`ru`), Simplified Chinese (`zh-CN`), Japanese (`ja`), Korean (`ko`), German (`de`), French (`fr`), Spanish (`es`), Portuguese (`pt`), Hindi (`hi`), and Arabic (`ar`). English and Russian remain synchronously bundled while the other 9 locales are emitted as minified JSON bundles under `public/locales/` and lazy-loaded on demand.
- **Arabic RTL support (`src/app.css`).** Automatic `dir="rtl"` / `lang` synchronization on `<html>` with mirrored directional icons and drawer positioning while keeping code blocks, diffs, paths, and Web Terminal strictly LTR (`unicode-bidi: isolate`).
- **Settings → Language, LoginView picker & cross-device sync (`lib/auth.js`, `routes/admin.js`, `SettingsView.jsx`, `LoginView.jsx`).** Dedicated Settings → App → Language screen, compact language selector on the sign-in screen, and per-user persistence via `GET`/`PUT /api/me/lang` synced across desktop and mobile devices.

## [2.22.0] — 2026-12-02

Multi-Repo Developer Workspace + Rust support: server-side Workspace Registry, multi-branch Git & cross-repo OpenSpec overview, and Dev Services & Debugger Radar.

### Added
- **Server-side Workspace Registry & Project Picker (`lib/workspace-registry.js`, `routes/workspaces.js`, `src/components/ProjectPicker.jsx`, `DirBrowser.jsx`, `WorkspacesSection.jsx`).** Auto-discovers Git/OpenSpec repositories under configured Workspace Roots (including Rust/Cargo, Node, Python, Go, Docker stack hints), disambiguates duplicate folder names by minimal parent path (`alpha / api` vs `beta / api`), supports per-user pinned projects, server-side directory browsing, and unified searchable `ProjectPicker` across Projects, Temporal pipes/triggers, Git, Specs, and Terminal.
- **Multi-branch Git & Cross-repo OpenSpec (`lib/git.js`, `routes/git.js`, `routes/specs.js`, `GitView.jsx`, `SpecsView.jsx`).** Added safe local/remote branch listing, worktree awareness, `git fetch`, and branch switching/creation (`GET /api/git/branches`, `POST /api/git/fetch`, `POST /api/git/switch`, admin-only mutations) plus cross-repo OpenSpec search and filtering across active changes, canonical specs, and archives.
- **Dev Services & Debugger Radar (`lib/dev-services.js`, `routes/dev-services.js`, `src/components/DevServicesCard.jsx`, `RightPanel.jsx`, `ProjectView.jsx`, `SettingsView.jsx`).** Admin-only radar detecting listening dev servers, Docker containers, Rust `target/debug` binaries, `tokio-console`, LLDB/GDB, Node Inspector, and `.teleharness/services.json` manifests, with one-click copyable SSH tunnels, IDE attach snippets, and agent-injectable runtime context.

## [2.21.2] — 2026-12-01

Adversarial Cross-Model Verification Gate across Diff Review, Attention Board, and Temporal pipelines, plus rework PG-ledger idempotency and artifact cleanup fixes.

### Added
- **Adversarial Cross-Model Verification Gate (`shared/verify-common.js`, `lib/verify.js`, `lib/verify-runner.js`).** Independent cross-family diff and output verification (`claude` ≠ `codex` ≠ `acp` ≠ `opencode`) running in an ephemeral, read-only context with zero author chat history, prompt-injection tag escaping (`<diff>`, `<spec>`, `<test_output>`, `<extra_criteria>`), fail-closed JSON verdict normalization (`pass` / `fail` / `needs_human`, forcing `fail` whenever a blocker finding is present), and optional OpenSpec requirement criteria loading via `lib/openspec.js`.
- **Diff Review & Attention Board integration (`routes/review.js`, `lib/review.js`, `lib/attention.js`).** One-click **Verify** panel in Diff Review with automatic cross-family verifier recommendation, OpenSpec change picker, structured criteria/findings breakdown, inline comment import (`Add finding to comments`), stale-diff detection on commit/working-tree changes, and live verdict badges on the Attention Board and Review Queue.
- **Temporal `verify` pipeline step (`lib/temporal/verify-step.js`, `TeleharnessPortalVerifyV1`).** First-class `verify` step in `DefinitionEditor`, `RunDetail`, `prepare-bridge`, `resume-plan`, and Python worker `TeleharnessPipelineV1` behind `workflow.patched("adversarial-verify-v1")` (replay-safe and works with `TELEHARNESS_TEMPORAL_LEDGER=none`). Supports `onFail: "block" | "approve" | "report"`, cross-family enforcement (`allowSameFamily` toggle), automatic `rework-<target>.md` prefill from findings on rework, and provider quota parking (`quota_wait`).
- **Bilingual UI (EN/RU) & interactive browser demo.** Full English/Russian translations (`src/lib/i18n/en.js`, `src/lib/i18n/ru.js`) and interactive verification verdicts in both `--demo` and the 0-click GitHub Pages browser demo (`lib/mock-249.js`, `lib/mock-temporal.js`, `site/demo/shim.js`).
- **Test coverage.** Added unit, route, component, and Python Temporal worker tests (`tests/verify.test.js`, `tests/review-verify.test.js`, `tests/temporal-verify-step.test.js`, `tests/components/review-verify.test.js`, `tests/temporal-worker/pipeline_verify_unit.py`).

### Fixed
- **Verify model ID resolution & error copy.** Resolved short/display model aliases cleanly across Claude, Codex, ACP, and OpenCode verifiers and improved actionable error messages when a verifier engine is unavailable or unauthenticated.
- **Temporal rework PG-ledger idempotency & orphan artifact cleanup.** Scoped PostgreSQL ledger idempotency keys per rework attempt (`<step_id>#r<N>`) in `worker/temporal/pipeline.py` so re-executed author steps after a `verify` or `human` rework do not return cached attempt-0 results; added `rememberReplace` orphan cleanup in `lib/temporal/artifacts.js` when artifacts are overwritten across rework cycles.
- **Docker docs minor tag sync.** Updated `docs/docker.md` and `docs/docker.ru.md` release tags (`2.21.2`, `2.21`, `2.21-full`).

## [2.20.0] — 2026-12-01

Durable Temporal Pipeline Supervisor Agent (self-healing agent for failed pipeline steps) and macOS CI test stabilization.

### Added
- **Durable Temporal Pipeline Supervisor Agent (`TeleharnessPipelineSupervisorV1`).** Optional per-pipeline detached child workflow (`ParentClosePolicy.ABANDON`) that monitors a running pipeline with zero LLM quota usage on healthy runs. When a step fails or times out, it launches a scoped healing agent chat on the portal, diagnoses and fixes the root cause, and automatically resumes the pipeline from the failed step (up to 1–5 configurable attempts) with recursion guards, idempotent attempt keys, and a one-click Stop button.
- **Supervisor UI & bilingual i18n (EN/RU).** Added Section 4 (*Supervisor agent*) to `DefinitionEditor`, `SupervisorCard` with per-attempt chat/continuation links and Stop action in `RunDetail`, and live status badges in `RunsList`.
- **Escalation & completion alerts.** Dispatches supervisor completion and escalation summaries (with secret redaction) to the Attention Board, Telegram Attention Bridge (`notifyTemporalSupervisor`), and Web Push.
- **Test coverage.** Added unit, route, component, and Python Temporal worker test suites (`tests/temporal-supervisor.test.js`, `tests/components/temporal-supervisor.test.js`, `tests/temporal-worker/pipeline_supervisor_unit.py`).

### Fixed
- **macOS CI flakiness in `JournalTab` & `CodexTab` component tests.** Replaced fixed `flush()` waits with deterministic `waitFor()` assertions in `tests/components/security-section.test.js` for two-stage async `SecuritySection` tab renders.

## [2.19.2] — 2026-12-01

Security hardening across pending protected-file applies, MCP config file reads, Telegram pairing code generation, and the Linux tenant sandbox Dockerfile.

### Security
- **Race-free `O_NOFOLLOW` file operations (CodeQL `js/file-system-race`).** Eliminated TOCTOU `existsSync` / `lstatSync` pre-checks in `lib/security/pending-changes.js` and `lib/mcp-adapters/common.js` by opening targets once with `O_RDONLY | O_NOFOLLOW`, inspecting via `fstatSync(fd)`, and reading directly from the file descriptor.
- **Unbiased cryptographic pair codes (CodeQL `js/biased-cryptographic-random`).** Switched `generatePairCode()` in `lib/telegram-bridge.js` from `randomBytes()[i] % alphabet.length` to `crypto.randomInt(0, alphabet.length)`.
- **Sandbox Dockerfile hardening (Scorecard `PinnedDependenciesID`, Trivy `DS-0026`).** Pinned `ops/sandbox/linux/Dockerfile.sandbox` base image `debian:bookworm-slim` by `@sha256` digest and added a `HEALTHCHECK` instruction.
- **Secret Scanning hygiene.** Refactored the synthetic Telegram bot token sample in `tests/redact-secrets.test.js` to runtime string concatenation so static secret scanners do not raise false positives.
- **Regression tests.** Added SAST regression coverage for all four fixes in `tests/sast-security-hardening.test.js`.

## [2.19.1] — 2026-12-01

Cross-OS CI stabilization (Linux, macOS, Windows), refreshed bilingual showcase media with the Teleharness brand mark, and updated SEO metadata.

### Fixed
- **Cross-OS CI test portability (Linux / macOS / Windows).** Fixed `hasSystemdDir` DI option naming in `tests/systemd.test.js` and `tests/systemd-routes.test.js`, propagated `linuxRunner` / `exists` overrides in `ops/opencode/sandbox-core/index.mjs` and `lib/claude-jail-hook.mjs` so clean CI runners without a host `teleharness-tenant-run` binary run deterministically while keeping runtime fail-closed guarantees, and aligned `tests/codex-server.test.js` with the FEAT-20.5 Windows Codex gate (`409 codex_windows_unsupported`).
- **Social preview branding.** Regenerated `docs/screenshots/social-preview.png` and `docs/screenshots/ru/social-preview.png` with the official Teleharness icon (`public/icons/icon.svg`) and `v2.19.1` feature screenshots and badges.

### Changed
- **Refreshed bilingual showcase & Visual Tour.** Re-recorded `desktop-demo.gif` (EN/RU) to showcase OpenSpec Workbench, Cross-CLI MCP Control Plane, Web Terminal PTY, Telegram Bridge, Systemd Lite UI, and Shared Portal Security alongside Multi-CLI Chat, Attention Board, Diff Review, Worktrees, and Temporal Pipelines; added dedicated EN/RU desktop screenshots in `docs/tour.md`, `docs/tour.ru.md`, `site/index.html`, and `site/ru/index.html`; expanded `package.json` keywords and SEO metadata.

## [2.19.0] — 2026-11-30

Major feature release bringing bilingual (EN/RU) OpenSpec Workbench, Cross-CLI MCP Control Plane, Telegram Attention Bridge, Mobile Web Terminal PTY, Systemd Lite UI, Shared Portal Security, and an upgraded interactive browser Demo.

### Added
- **OpenSpec Workbench + Beads connector.** Inspect active OpenSpec changes, canonical specs, archives, drift status, toggle `tasks.md` checkboxes with SHA-256 optimistic locking, archive ready changes, and view Beads queues right from Board → Specs and Project → Specs.
- **Cross-CLI MCP Control Plane.** Unified matrix across Claude Code, Codex, OpenCode, and ACP with drift detection, dry-run sync plan, live token budget meter (including compact Right Panel badge), health probes, profiles, write-only secret masking, and snapshot backups/restore.
- **Telegram Attention Bridge.** Admin-only Telegram bot notifications for permission prompts, agent questions, Temporal gates, errors, and turn summaries with one-tap callbacks, dangerous command guard, secret redaction, quiet hours, pairing codes, and emergency revoke.
- **Mobile Web Terminal (PTY).** Admin-only interactive shell in the browser with dual WebSocket + automatic SSE/POST fallback, ANSI color renderer, sticky mobile modifier bar (Ctrl/Esc/Tab/arrows), multi-tab sessions, and zero disk I/O logging.
- **Systemd + Timers + Journald Lite UI.** Inspect Linux stack units, timers, and redacted journald logs in Settings → Computer with protected-unit shields and optional allowlisted restarts.
- **Shared Portal Security.** Tenant command sandboxing (Linux Docker jail + macOS Seatbelt, fail-closed), host egress proxy with domain request/approval workflow, protected-file Memory Guard (`.teleharness-pending/`), 11-probe sandbox selftest, Codex sandbox gate, and redacted security audit journal.
- **Upgraded Interactive Demo (`/demo/` & `--demo`).** Shared isomorphic mock layer (`lib/mock-v219.js`) supporting all 6 new screens interactively — including live OpenSpec checkbox toggles, MCP budget switches, safe browser-only virtual terminal shell, Systemd views, and clickable 11/11 Security selftest.

### Fixed
- **OpenCode v2.3.0 agent identifier mismatch (`Agent not found: "Build"`).** Normalized `GET /api/agent` records in the v2 adapter (`lib/oc-client.js`) so `name` carries the machine `id` (`"build"`) while preserving the display title in `label` (`"Build"`), updated `publicAgent` (`lib/policy.js`), made `SERVICE_AGENTS` filtering case-insensitive (`src/lib/normalize.js`), and updated `AgentPicker` (`src/components/Pickers.jsx`) to render `label ?? name` while submitting the machine id.

## [2.14.1] — 2026-11-30

Security hardening, dependency updates, live GitHub Pages demo, and multi-arch Docker publishing.

### Security
- **CodeQL & SAST remediation.** Fixed SSRF, prototype pollution, TOCTOU, temp-file, paste-drop scanner, and proxy error log format alerts (`lib/proxy.js`, `src/lib/paste-drop.js`, `src/lib/router.js`, `src/lib/voice-text.js`, `lib/github/secrets.js`, `lib/temporal/external-workflows.js`, `lib/review.js`) with regression tests in `tests/sast-security-hardening.test.js`.
- **Security (SAST & OSS) CI workflow.** Added CodeQL (JS/Python/Actions), Trivy, OSV-Scanner, Gitleaks, OpenSSF Scorecard, and PR Dependency Review with live badges in `README.md` / `README.ru.md`.

### Changed
- **Dependencies updated.** Bumped `preact` to `11.2.0`, `marked` to `18.3.0`, `dompurify` to `3.5.0`, `esbuild` to `0.28.2`, `temporalio` to `1.37.0`, `types-protobuf` to `7.35.1.20261122`, and pinned GitHub Actions to Node 24 runtime SHAs; configured Dependabot to stay on Node 22 LTS and respect `temporalio`'s `nexus-rpc` pin.

### Added
- **Multi-arch Docker Hub & GHCR publishing.** Added `publish-docker.yml` building `linux/amd64` and `linux/arm64` images with SBOM/provenance attestations.
- **Interactive GitHub Pages live demo.** Added in-browser `/demo/` and bilingual landing page with SEO metadata.

### Fixed
- **Docker build hardening.** Included pure-JS `@preact` runtime dependencies in `lite` stage and enabled `--allow-scripts=@anthropic-ai/claude-code` under `npm>=11` in `full` stage.

## [2.14.0] — 2026-11-28

Full-parity Docker self-hosted stack with real end-to-end verification in CI.

### Added
- **Multi-stage `Dockerfile` (linux/amd64 & linux/arm64).** Keeps the default `lite` target fast (~280 MB) for instant demos and Render Blueprint, while adding `full`, `opencode`, `temporal-server`, and `temporal-worker` targets for complete feature parity inside Docker.
- **Turnkey self-hosted stack in `docker-compose.yml` (`--profile selfhosted` / `--profile full`).** Starts `teleharness` (Claude Code CLI, OpenAI Codex CLI, OpenCode CLI, Temporal CLI, `gh`, `rg`, `jq`, `git`, `ssh`, Python voice venv, persistent `HOME=/data/home`), dedicated `opencode` 2.x server (zero-config 48-hex Basic auth shared via `/data/oc2-password`), `postgres` 16 (auto-initialized Temporal ledger & concurrency limits), `temporal` single-node server with SQLite persistence and Web UI (`:8233`), and `temporal-worker` sharing UID 1000 and `/data/temporal-private/worker.sock`.
- **Optional Compose profiles & build args.** Added one-shot `--profile voice-init` downloader (Piper TTS + GigaAM v2 STT), `--profile tls` Caddy HTTPS reverse proxy with SSE support, and `INSTALL_RENDER=1` build arg (LibreOffice + Chromium + `teleharness-render`).
- **Docker entrypoint & helper scripts (`ops/docker/`).** Added `entrypoint.sh`, `opencode-entrypoint.sh`, clean Linux `opencode.json`, `postgres-init.sql`, `temporal-worker-entrypoint.sh`, `voice-init.sh`, and `Caddyfile`.
- **Dedicated Docker guides.** Added [`docs/docker.md`](docs/docker.md) (EN) and [`docs/docker.ru.md`](docs/docker.ru.md) (RU) covering demo, full stack, interactive CLI logins, mounting local repos, offline voice, Temporal pipelines, document rendering, and HTTPS.

### Fixed
- **`bin/teleharness.mjs` v2 upstream detection.** When `TELEHARNESS_OC_API=v2`, the startup reachability check now prefers explicit `TELEHARNESS_UPSTREAM` (e.g. `http://opencode:4196`) before falling back to `TELEHARNESS_UPSTREAM_V2` or `127.0.0.1:4196`.

### Testing
- Upgraded GitHub Actions `docker` job to verify every subsystem end-to-end inside the real 5-container self-hosted stack: `healthz` HTTP `200` with `ok: true` against live OpenCode 2.x, all CLI binaries and Python voice venv, live OpenCode session create/delete, live Git status on a mounted host repo, live Voice worker API (`/api/voice` + `/api/voice/norm`), live Postgres-backed Temporal pipeline definition/publish/run to `COMPLETED` + Web UI `:8233`, and container restart persistence of both admin token and `/data/home`.

## [2.13.3] — 2026-11-28

End-to-end installation & Docker fixes so every documented setup path works cleanly from scratch.

### Fixed
- **Automatic `.env` loading in `node server.js`.** `lib/config.js` now loads `<repo>/.env` on startup without overriding explicit environment variables (and stays disabled in test/mock runs), so following `cp .env.example .env && node server.js` works on Linux, macOS, and Windows.
- **Docker container isolation & self-hosted `HEALTHCHECK`.** Separated persistent state (`/data`, `VOLUME ["/data"]`) from the project workspace (`/workspace`) in `Dockerfile`; updated `HEALTHCHECK` so self-hosted containers without an attached `opencode serve` upstream report `healthy` instead of staying `unhealthy`.
- **`docker-compose.yml` ports, cookies, and OpenCode 2.x defaults.** Moved the `selfhosted` service to port `4170` (eliminating the port collision with `demo` on `4180`), isolated demo cookies (`teleharness_t_demo`), updated the default upstream to OpenCode 2.x (`:4196`, `TELEHARNESS_OC_API=v2`), and forwarded `TELEHARNESS_OC_PASSWORD`, `TELEHARNESS_ADMIN_TOKEN`, and `TELEHARNESS_PUBLIC_URL`.
- **CLI shutdown & executable mode.** `bin/teleharness.mjs` now sets `TELEHARNESS_COOKIE_NAME=teleharness_t_demo` in demo mode, prints the actual `dataDir` in self-hosted mode, exits cleanly with code `0` on `SIGTERM`, and ships with executable mode `0755` in git.
- **Installation docs (EN/RU & macOS).** Added a dedicated Docker section in `docs/installation.md` and `docs/installation.ru.md`, fixed `/teleharness/healthz` → `/teleharness/api/healthz`, replaced hardcoded Windows `.cmd` instructions with portable PowerShell commands, and updated `docs/macos.md` from `v2.8.2` to `v2.13.3`.

### Testing
- Expanded the GitHub Actions `docker` job to verify all four flows from scratch: `docker compose config`, `docker compose up` (demo login & sessions), `docker compose --profile selfhosted` (fresh volume, log token extraction, login, `/workspace` check, restart persistence), and `docker run -e PORT=10000` (Render Blueprint contract).
- Added unit and live smoke tests for `.env` loading (`tests/config-posix.test.js`) and self-hosted Docker ENV startup (`tests/teleharness-bin.test.js`).

## [2.13.2] — 2026-11-28

Instant demo mode, npm package publishing, Docker/Render templates, and a shorter README.

### Added
- **`npx teleharness --demo` CLI mode.** `bin/teleharness.mjs` now supports `--demo` and `TELEHARNESS_DEMO=1`: creates a temporary sandbox with time-shifted demo fixtures, serves the UI without engines or API keys, and removes the temp directory on exit.
- **npm package distribution.** Removed `private: true` from `package.json`, added a compact `files` allowlist (~2.8 MB tarball, excluding screenshots, tests, and openspec), `prepublishOnly` build hook, and `.github/workflows/publish-npm.yml` for automated npm publishing with provenance on GitHub Releases.
- **Docker and Render templates.** Added `Dockerfile`, `.dockerignore`, `docker-compose.yml` (instant demo default plus `selfhosted` profile), `render.yaml` Blueprint, and a `docker (demo smoke)` job in `.github/workflows/ci.yml`.
- **Desktop demo GIFs and visual tour pages.** Added EN/RU desktop walkthrough GIFs (`docs/screenshots/desktop-demo.gif`, `docs/screenshots/ru/desktop-demo.gif`) and moved the full screenshot gallery into `docs/tour.md` and `docs/tour.ru.md`.
- **Onboarding contract tests.** Added `tests/public-onboarding.test.js`, extended `tests/teleharness-bin.test.js` with `--demo` unit and live smoke tests, and extended `tests/readme-links.test.js` to check `docs/tour*.md`.

### Changed
- **Focused README (EN/RU) and SECURITY.md.** Shortened `README.md` and `README.ru.md` to lead with the desktop demo GIF, 10-second demo options, and a comparison table; clarified in `SECURITY.md` that single-user `localhost` / Tailscale setups do not require tenant sandboxing.

### Removed
- Deleted empty 0-byte `projects.html` and `settings.html` stub files from the repository root.

## [2.13.1] — 2026-11-28

Codex OAuth token auto-refresh and clear refresh failure diagnostics.

### Fixed
- **Automatic Codex OAuth token refresh.** `lib/codex-shim.mjs` now retries `account/read` once with `{ refreshToken: true }` in both `--teleharness-catalog` and turn execution when `{ refreshToken: false }` returns `account: null` under `requiresOpenaiAuth !== false`, preventing unnecessary Codex engine disablement on expired access tokens.
- **Sanitized Codex refresh diagnostics.** `lib/codex-shim.mjs` captures `codex app-server` stderr, strips ANSI escapes, redacts tokens/JWTs, and forwards `authError` to `lib/codex-catalog.js`, which logs the exact refresh failure reason on both active-to-off transitions and cold starts.

## [2.13.0] — 2026-11-28

UI & Settings layout polish, PWA metadata fix, and legacy brand cleanup with automated regression guard.

### Added
- **Legacy brand regression guard.** Added `tests/no-legacy-brand.test.js` to verify no stray pre-rebrand identifiers leak into source, docs, or tests across releases (while preserving third-party LLM provider names such as `z.ai` / `zai-coding-plan`).

### Fixed
- **Temporal header breadcrumbs.** Centered `.page-header > .t-crumbs` in grid column 2 and excluded it from the right-action column 3 rule so breadcrumb headers never crowd the right edge.
- **Settings → Computer disk labels.** Widened `.host-label` to 76 px with single-line ellipsis and added a `title` tooltip so Linux mount paths (e.g. `/boot/efi`) never wrap or collide with usage bars.
- **Settings → Background agents layout.** Fixed number limit inputs to use `.t-input.t-num` and styled `[data-bg-admin] .card-row` as spaced flex rows.
- **Settings → System prompt footer.** Scoped `.card .sheet-footer` to static/transparent so embedded footers no longer paint a sticky background band over cards.
- **PWA capability meta tag.** Added standard `<meta name="mobile-web-app-capable" content="yes" />` alongside `apple-mobile-web-app-capable` in `public/index.html`.
- **Remaining legacy identifiers.** Cleaned up remaining pre-rebrand strings in worktrees default git author/commit message, GitHub token expiry push tag, Temporal command step env filter, and tests.

## [2.12.0] — 2026-11-27

Desktop-first README & refreshed v2.12.0 architecture diagrams, Temporal pipeline hardening and cancellation, UI accessibility & layout polish, and full demo/mock route parity.

### Added
- **Temporal schedule & trigger management.** Delete schedules directly from the Schedules tab (including schedules whose pipe was deleted), create new GitHub triggers from a non-empty Triggers list via the *+ New trigger* button, and rotate webhook secrets or delete triggers with confirmation sheets directly from the trigger card.
- **Worktrees branch deletion modal.** Replacing browser `confirm()` with an in-app confirmation modal in the Worktrees view.
- **English architecture layers diagram.** Added an up-to-date English `docs/architecture-layers.svg` / `.png` alongside `docs/architecture-layers.ru.svg` / `.png` covering all four engine families (OpenCode 2.x, Claude Code, Codex, ACP) and Temporal pipelines.

### Changed
- **Desktop-first README & positioning.** Shifted `README.md`, `README.ru.md`, repository description, and topics toward the desktop web control room with desktop screenshots up front, presenting the mobile web / PWA view as an optional companion.
- **Temporal pipeline ergonomics & safety.**
  - Propagated Temporal activity cancellation through the Unix-socket model bridge (`CancelSignal` + `AbortSignal`) so canceled Command steps stop immediately instead of running to timeout.
  - Added non-admin engine selector and rollback-on-failure in the trigger creation wizard, fixed `nightly-deps` schedule defaults (`overlap: "skip"`, `catchupSeconds: 3600`) and `step.repo` wiring for `pull_request` steps.
  - Enforced per-user command allowlists on schedule creation/listing/resume and run resume, blocked non-admin users from enabling or triggering Claude-step workflows via explicit versions, and redacted host filesystem paths on outside-root command outputs for non-admin users.
  - Fixed `workflowId` route regex to accept underscores (`_`), fixed `RUNNING` workflow describe after Temporal Reset not showing stale failures, added human-readable duration formatting on External Workflows, and serialized Definition Editor save-before-publish.
- **UI accessibility & layout fixes.**
  - Fixed desktop sidebar footer overlapping the *"Show all"* link at 1280×800 and ensured all navigation views expose exactly one `<h1>` (including Chat not-found, External Workflows, Triggers, and New Schedule).
  - Set `inert` and `aria-hidden` on the closed mobile drawer so off-screen focusable controls are excluded from Tab order.
  - Portaled Board confirmation dialogs to `document.body`, prevented `Sheet` Escape handlers from using stale closures, and updated `ExternalWorkflowsList` cards with explicit accessible labels.
- **API hardening & mock/demo parity.**
  - Added malformed URI validation (`400` instead of `500`) on review routes, body size limit (`413`) and invalid JSON handling (`400`) on `/api/auth/pair/claim`, prevented `PATCH /api/session/:id` from mutating local title cache on upstream `404`, and returned `404` for unknown chat IDs in non-admin cost queries.
  - Completed `TELEHARNESS_MOCK=1` / demo-mode coverage across SPA routes (`/api/attention`, `/api/claude/agents`, `/api/github/connection`, `/api/me/pins`, `/api/push/key`, `/api/voice`, `/api/acp/catalog`, `/api/admin/users`, `POST/PATCH/DELETE /api/session`) and updated mock `opencodeVersion` to `2.2.6`.

## [2.10.0] — 2026-11-26

### Added
- **Command pipeline step & admin allowlist catalog.** Added a `command` step type to Temporal pipelines
  supporting two modes: `exec` (direct `execFile` without a shell, clean environment allowlist, symlink-escape
  protection within `TELEHARNESS_TEMPORAL_COMMAND_ROOTS`, fail-closed Linux tenant jail, 1 MiB tail-truncated
  stdout artifacts, concurrency semaphore with `slot_wait`, and SQLite idempotency / `uncertain` post-restart
  protection) and `temporal-workflow` (triggering an external Temporal Schedule or starting a deterministic
  child workflow with status polling, failure extraction, and optional child cancellation on abort).
- **Commands catalog UI & Python worker support.** Added an admin-only **Commands** tab in Temporal
  (`/teleharness/api/admin/temporal-commands*`) with CRUD sheets, external Temporal schedule discovery,
  role-projected step previews in `DefinitionEditor`, `CommandStepBox` metadata in `RunDetail`, and the
  `TeleharnessPortalCommandV1` worker activity with 30 s heartbeats and `workflow.patched("command-step-v1")`
  replay compatibility.
- **Local Temporal mode without PostgreSQL & macOS `launchd` examples.** Added `TELEHARNESS_TEMPORAL_LEDGER=none`
  (lazy `psycopg` import so command, timer, condition, approval, and artifact pipelines run against a local
  Temporal dev server with no PostgreSQL), full `TELEHARNESS_TEMPORAL_CLI` / `ADDRESS` / `NAMESPACE` / `QUEUE` /
  `COMMAND_SLOTS` / `COMMAND_ROOTS` / `MODEL_SOCKET` configuration, Unix-socket length checks (103 B macOS /
  107 B Linux), and `ops/temporal/` `launchd` plist templates.
- **External Temporal workflows viewer & controller (admin-only).** Added an admin-only **External** tab in
  Temporal and `/teleharness/api/admin/temporal-workflows*` endpoints backed by injection-safe `--flag=value`
  CLI calls: Visibility list with status / type / task-queue filters (excluding portal pipelines by default),
  **Start workflow** sheet with JSON input validation, workflow detail view with decoded Input / Result / Failure
  payloads, pending activities, event history timeline with inline `Reset here` buttons, **Signal**, **Query**
  (with copyable JSON result), **Reset** (by event ID or reset type + reapply exclude), **Cancel**, **Terminate**
  (mandatory reason), `TELEHARNESS_TEMPORAL_UI_URL` deep links, and payload-free audit logging.

## [2.8.2] — 2026-11-25

### Fixed
- **Clipboard file paste outside focused textarea.** Added a window-level `paste` listener in `Composer` with
  `WeakSet` bubbling deduplication so pressing `Ctrl/⌘+V` in an open chat attaches files and focuses the input
  even when the textarea is not focused, while ignoring pastes inside other editable controls (`input`,
  `textarea`, `select`, `contenteditable`) or behind blocking overlays.
- **Finder, Explorer, Linux file managers & browser "Copy image" pastes.** Refined `pasteAction()` so copied
  image files carrying companion filenames, local paths, `file://` URIs, or single-`<img>` HTML fragments
  attach as files instead of pasting raw text, while preserving the narrow Word/Excel text+render exception.
- **Clipboard folder detection, rapid-paste races & SVG uploads.** Unified `extractEntries()` detects pasted
  folders via `webkitGetAsEntry()` (showing the folder error while still attaching sibling files) and recovers
  files from `dt.files` on partial `getAsFile() === null`; synchronous `filesRef` + batch reservation prevents
  duplicate filenames and quota drift across rapid pastes/drops; `image/svg+xml` uploads as a binary file to
  `.teleharness-uploads` instead of an inline data URL; `uploadOne` falls back to `sessionDir(sessionId)`;
  pasting while a chat is stopping shows a clear refusal notice.
- **Drag-and-drop reliability & overlay guards.** `dragInfo()` now recognizes `application/x-moz-file`,
  `items` with `kind === "file"`, and `dt.files` fallbacks; `DropZone` clears on all four window edges,
  `dragend`, and `blur`, and suppresses the drop overlay and attachment behind open modals, sheets,
  `FileViewer`, `SkillModal`, `VoiceMode`, and review scrims while still calling `preventDefault()`.

## [2.8.1] — 2026-11-24

### Added
- **Background Agents queue clearing & admin limit controls.** Added `POST /api/temporal/triggers/:id/queue/clear`
  with a **Clear queue** action on trigger cards (drains pending items without stopping active runs) and
  configurable admin defaults (`userPerDay`, `defaultPerHour`, `defaultQueue`) in Settings → Background Agents.
- **Skills detail TTL cache & request deduplication.** `GET /api/skills/:id` now caches skill payloads for 30 s
  with in-flight deduplication and automatic cache invalidation on 404, eliminating repeated full-catalog fetches
  when opening the Skill modal.

### Fixed
- **Right panel on mobile & narrow viewports.** `AppShell` now gates mounting `RightPanel` behind
  `matchMedia("(min-width: 1024px)")`, preventing idle `/api/mcp`, `/api/skills`, and `/api/session/:id/plan`
  requests on phones.
- **Plan loading retry & right-panel contrast.** `loadPlan` now distinguishes transient network/5xx errors
  (scheduling a retry instead of permanently caching an empty plan) from 4xx responses; muted right-panel labels
  (`.rp-empty`, `.rp-plan-hint`, `.rp-modal-path`) were raised to `--text-2` for WCAG AA contrast; aligned
  the v1 `fetchSkills` fallback query to `?directory=`.
- **Background Agents security & server wiring.** Wired `usesClaude`, `permissionCheck`, `dirAllowed`, and
  `claudeLeftToday` in `server.js` so the daily Claude background cap only counts Claude pipelines; enforced
  admin-only Claude background policy in readiness and `POST /triggers`; validated folder `git remote origin`
  against the selected repository; prevented tenants from pushing outside `teleharness/*` and blocked pushing
  to the base/default branch in `mode: "new"`; added `ls-remote` 409 guard for deleted `same-branch` targets;
  fixed poll-path fork filtering (`head_repository` / `pull_requests`), CI anti-loop detection
  (`last_agent_sha` / `Co-Authored-By`), `Refs #N` in PR bodies, `filtered_repo` matching in `passesFilters`,
  15-minute poll reconciliation for webhook triggers, and 5 hardening nits (post-signature rate limiting,
  constant-time `verifyKey`, untrusted title framing, webhook cleanup on trigger delete, and connection timeout).

## [2.8.0] — 2026-11-24

### Added
- **Built-in PowerPoint (`.pptx`) preview in FileViewer.** Client-side OOXML parser (`parsePptx` in
  `src/lib/office.js`) renders slides in presentation order with titles, bullet lists, tables, embedded images
  from `ppt/media/*`, and expandable speaker notes directly in the browser — zero server load, instant on mobile.
- **Standalone PWA & mobile file downloads.** FileViewer download buttons now fetch with credentials and deliver
  files via the Web Share API (`navigator.share` with `File`, when supported on mobile standalone PWA) or an
  object-URL `Blob` download fallback, eliminating silent no-ops on iOS standalone home-screen apps.
- **Explicit Copy button on user messages.** Both user and assistant bubbles provide a one-tap Copy action in the
  footer, alongside unrestricted native OS text selection.
- **Full-feature cross-platform installation guides.** Added comprehensive bilingual guides
  ([`docs/installation.md`](docs/installation.md) and [`docs/installation.ru.md`](docs/installation.ru.md))
  covering all 4 engine families, HTTPS/QR/PWA/Push, MCP/Skills right panel, Office/PPTX preview, Git/Worktrees,
  Obsidian, GitHub Background Agents, Temporal pipelines, local CPU voice, multi-user sandboxing, and autostart
  services on Linux, macOS, and Windows.

### Fixed
- **Mobile copy no longer jumps the chat to mid-screen.** Removed long-press `onTouchStart` / `onContextMenu`
  interception in `MessageBubble` (restoring native partial text selection and system Copy menu), guarded
  `AppShell` keyboard detection against `readonly` / off-screen clipboard `<textarea>` elements, and updated
  `clipboard.js` to mark its fallback element `data-clipboard-helper="1"` with `focus({ preventScroll: true })`.
- **Office, Markdown, CSV, and XML preview edge cases.** Hardened `src/lib/office.js` and `FileViewer.jsx`
  against ZIP/OOXML edge cases, UTF-8 BOM & quoted multiline CSV cells, SVG/data-URL safety, filename sanitization,
  POSIX path handling, and upload quota checks.
- **Right panel & UI accessibility polish.** Portaled `SkillModal` directly to `document.body` with focus
  management and Escape/backdrop close, refined `Drawer`, `Composer`, `HomeView`, `ProjectView`, and
  `Settings` state handling.
- **Edge routing & security hardening.** Hardened `ops/portal-server.js` Host validation against open redirects
  (with optional `TELEHARNESS_EDGE_ALLOWED_HOSTS` allowlist), case-normalized prefix redirects, and immediate
  upstream SSE teardown on client disconnect; hardened `worktrees`, `hub`, `oc-client`, and `acp` flows.
- **`.env.example` boolean values.** Updated example flags to `1`/`0` so copying `.env.example` to `.env`
  passes `lib/config.js` strict boolean validation cleanly out of the box.

### Changed
- **Refreshed architecture diagrams & docs.** Updated `docs/architecture-components*.{svg,png}`,
  `docs/architecture.md`, `docs/macos.md`, `ops/README-teleharness.md`, and `ops/voice/README.md` to match
  the current 4-engine architecture (`lib/oc-client.js`, ACP JSON-RPC, SQLite FTS5, desktop right panel,
  built-in PPTX/Office preview, GitHub triggers, Temporal resume-from-checkpoint).

## [2.7.1] — 2026-11-23

This release combines the 2.7.0 and 2.7.1 changes (everything since v2.6.0).

### Added
- **Desktop right panel for open chats (≥ 1024 px).** A fixed 300 px right-hand column displays the current chat's
  **MCP** servers (status dots, localized status labels, error tooltip), available **Skills** (monospaced name +
  ellipsized description, 5 visible rows with *Show all (N)* / *Collapse*), and a live **Plan** section whenever
  the active turn emits steps from ACP (`sessionUpdate: "plan"`), Claude Code (`TodoWrite`), or opencode
  (`todo.updated` / `todowrite`). Each section loads and retries independently; narrow viewports (< 1024 px)
  keep the chat clean with no panel or toggle button.
- **Live search filter & Skill viewer modal.** A search bar at the top of the right panel filters both MCP
  servers (by name or localized status) and Skills (by name, ID, or description), showing match counts (`N/M`)
  and lifting the 5-row cap while keeping the current-turn Plan untouched. Clicking any skill opens a centered
  modal (`GET /teleharness/api/skills/:id`) that strips YAML frontmatter and renders the full `SKILL.md`
  Markdown (admin sees the file path and can pass `?directory=`; tenants are restricted to `teleharness-*`
  skills without path disclosure and receive `403` for other IDs).
- **Turn plan API and hub tracking.** Added `GET /teleharness/api/session/:id/plan`, `teleharness.plan` SSE
  events across ACP, Claude Code, and opencode, automatic plan reset on the next user prompt, and an admin
  reload fallback from loaded message history. Demo mode (`npm run demo`) includes sample skills and multi-step
  plans in both English and Russian.

## [2.6.0] — 2026-11-23

### Added
- **Temporal: resume a run from a step.** A finished, failed or canceled run can continue from its last
  successful step — or any selected step — on the original or the latest published version of the pipe
  (`POST /teleharness/api/temporal/runs/:id/resume`). The planner (`lib/temporal/resume-plan.js`,
  `shared/temporal-resume.js`) builds a topologically closed seed under the worker's
  `resume-from-checkpoint-v1` gate: completed steps (with their results, step chats and condition outcomes) carry
  over unchanged, the run folder and its files are inherited, and only the remaining steps re-run. The run screen
  gets a *Resume from step* button with a sheet (version and start-step pickers, a preview of which steps carry
  over), a *resumed · N steps carried over* badge in the run facts and a continuation link back to the original run.
  Demo mode (`npm run demo`) shows the whole flow on finished and failed runs.

### Fixed
- **Desktop Drawer footer no longer overlaps Recent rows at 1280×720.** `.drawer-foot` is a regular
  flex item (`flex-shrink: 0`) inside the flex-column `.drawer` instead of `position: absolute`, so the footer
  never covers the bottom «Recent» chats on short desktop windows.

### Changed
- **README quality & selling hierarchy (v9).** The bulky search hero between «What it does» and «Board, mobile
  review, worktrees and costs» is gone: chat search stays concise in Features and the tour, the search-pipeline
  diagram moved to Architecture, drawer-height screenshots left the hero area, and the Temporal section explains
  resume-from-step. EN/RU kept symmetric; Configuration now points to every `TELEHARNESS_*` variable group.

## [2.5.4] — 2026-11-23

This release combines the 2.5.3 and 2.5.4 changes (everything since v2.5.2).

### Added
- **Full-text search across chat messages.** A local SQLite FTS5 trigram index (WAL, fully derived — it rebuilds
  itself if the file is deleted) indexes every chat question (cleaned of system injections) and the final text parts
  of answers, across OpenCode and Claude/Codex/ACP chats. `GET /teleharness/api/session/search` is tenant-isolated
  (admins see everything, users only their own directories), keeps itself fresh while you type (debounced live
  updates, indexing progress is reported honestly), and the chat list shows matching chats with a highlighted
  snippet («You:» / «Answer:» roles, `<mark>` highlights, safe regex splitting — no raw HTML). Tapping a hit deep-links
  to `#/chat/:id?mid=…`: the chat auto-loads older history pages until the message is reachable, widens its window,
  scrolls to it and highlights it for a few seconds (works across compact merged turns too).
- **Adaptive recent chats in the desktop sidebar.** On screens ≥ 900 px the «Recent» section fills the available
  panel height (via a `ResizeObserver`, capped at 100, minimum 8) instead of a fixed list; below 900 px it stays 8.

### Fixed
- **Antigravity ACP stale-session guard (post-answer hangs).** An ACP turn interrupted by a restart, crash, stop or
  timeout could leave a non-terminal step row (pending/running/generating/waiting/queued) in the agent's SQLite
  database, after which `session/prompt` never reached idle and the chat hung after its answer. The portal now clears
  the saved ACP session on any abnormal exit and on restart recovery, and — before resuming an Antigravity session —
  does a read-only SQLite check for non-terminal steps, starting a fresh session with the chat history when one is
  found (a damaged or hot-WAL database skips resume for the same reason).

## [2.5.2] — 2026-11-22

### Added
- **OpenCode (GLM) steps in Temporal pipelines.** A *Model* step can now run on OpenCode with `glm-5.3-flash` or
  `glm-5.3`: the model catalog is loaded from your connected OpenCode providers (60-second cache, a fallback list in
  demo mode), permission and question prompts are answered non-interactively so a background step never hangs on a
  dialog, the run detail shows the OpenCode engine label, and a subscription quota error parks the run in
  *Waiting for subscription quota* instead of failing it.
- **Auto-loaded model catalog in the chat picker.** The picker builds a group per connected OpenCode provider —
  subscription plans, free models and API keys — shows a *Refresh* button with loading and error states, keeps the
  saved models when a refresh fails (HTTP 502 does not wipe the cache), and hides pay-per-token OpenCode models from
  tenant users.

### Changed
- Per-tenant policy now covers OpenCode: tenants are served subscription and free (`cost = 0`) OpenCode models, while
  pay-per-token models are hidden and rejected server-side. Refreshed EN & RU demo, screenshots and GIFs with the GLM steps and the new picker states.

### Fixed
- Image support for chat models now follows the OpenCode 2.x `capabilities.input` array instead of assuming text-only.

## [2.5.1] — 2026-11-22

### Added
- **GitHub Background Agents & `pull_request` step.** Connect a fine-grained GitHub PAT in Settings → GitHub
  (stored encrypted on the server, never exposed to agents), then create webhook or 2-minute polling triggers in
  Temporal → Triggers from built-in templates (*Issue → PR*, *Fix CI*, *Nightly dependency update*) or custom pipes.
  The `pull_request` step commits in an isolated worktree and opens a draft PR (or pushes a fix to the same branch
  on red CI), requires explicit human approval when CI files (`.github/workflows`) are modified, tracks trusted
  authors, rate limits, and 14-day event journals with safe replay, and gives admins a global kill-switch and daily
  background Claude quota in Settings → Background agents.
- **Gemini (ACP) in Temporal pipelines & MCP server forwarding in ACP.** Pick Gemini (ACP) models with readable
  labels in Temporal pipe steps, and forward configured MCP servers into ACP `session/new` (respecting per-tenant
  allowlists).
- **Per-tenant Codex & Gemini (ACP) access.** Admins can grant or revoke Codex and Gemini (ACP) per user in
  Settings → Users; tenant runs stay scoped to the user's own folders without shell commands or bypass modes.
- **Approval rework loop & *Plan → approve → code → review* template.** Configure an approval step to send work back
  to an earlier model step with review notes (up to 3 rework cycles), and start from the built-in
  *Plan → approve → code → review* template.
- **Attention Board desktop/tablet preview pane.** On screens ≥ 768 px, clicking any card on *All* or *Needs review*
  opens a right-hand preview pane with full context and quick actions without auto-marking the item as seen.
- **Worktree *Continue in this copy*.** Reopen a merged worktree directly from the Worktree sheet to keep iterating on
  the same branch and working copy.

### Changed
- Full English and Russian localization across GitHub settings, Background agents admin controls, Temporal triggers,
  PR step outcomes, rework sheets, and the Attention Board preview pane.
- Updated `npm run demo` with synthetic GitHub connection, active triggers and event journal, a completed GitHub
  *Issue → PR* run, Gemini (ACP) in Temporal, and approval rework, plus refreshed EN & RU screenshots.

### Fixed
- Cross-OS git `askpass` helper in the `pull_request` step (`.cmd` on Windows, `0700` `.sh` on POSIX).

## [2.4.9] — 2026-11-22

### Added
- **ACP engines: Google Antigravity (Gemini) and GitHub Copilot CLI.** Install and sign in to ACP agents from
  Settings → ACP agents, pick Gemini models (`Gemini 4 Neon`, `Gemini 3.8 Flash`) or GitHub Copilot CLI per chat,
  use roles, permissions, vision attachments, background status & message queue, Plan-First (`plan-ro`) and
  bidirectional Auto-Relay with Gemini.
- **Attention Board (`#/board`).** A single control room across all chats and Temporal runs grouped into
  *Needs you*, *Working*, *Ready* and *Failed*, with a *While you were away* summary, quick actions (approve,
  stop, snooze, mark seen) and per-category Web Push notifications with quiet hours.
- **Mobile Review & Plan-First (`#/board/review`, `#/review/:id`).** A review queue for agent edits, a mobile-first
  diff viewer with line selection and persistent inline draft comments, return-to-agent with structured feedback,
  accept & commit, and a read-only *Plan first* toggle that pauses for approval before any file is touched.
- **Isolated Git Worktrees (`#/worktrees`).** Run each chat or pipeline in its own git worktree and branch, detect
  file overlaps and merge conflicts via dry-run, merge back (squash / merge / fast-forward) with a configurable test
  command, and clean up orphaned branches.
- **API-Equivalent Costs & Subscriptions (`#/settings/costs`).** SQLite ledger of turn usage priced against an
  editable model price table, subscription tracking (including Google Antigravity and GitHub Copilot CLI) with
  savings and payback multiplier, soft monthly budgets, per-chat / per-project / per-run breakdowns, and CSV export.
- **Linux AppArmor `bwrap` profile for Codex** (`ops/linux/`) so Codex sandboxing works out of the box on Ubuntu
  24.04+ kernels with unprivileged userns restrictions.

### Changed
- **New positioning: a self-hosted control room for AI coding agents.** README (English and Russian) opens with
  *Your AI coding agents, from your phone*, updated media (all screenshots, both GIFs and social preview in EN & RU),
  and full `2.4.9` demo coverage in `npm run demo`.
- Full English and Russian localization across all new views (Attention Board, Mobile Review & Plan-First, Git
  Worktrees, Costs & Subscriptions, and ACP Agents).
- A test checks that every local image, link and anchor in both READMEs resolves.

### Fixed
- **ACP Auto-Relay, Relay catch-up, Costs, Push and Plan-First:** ACP JSON-RPC errors (including rate limits with
  code `-32000`) properly trigger bidirectional Auto-Relay; `withRelayCatchUp` and Web Push recognize ACP turns;
  ACP turns are recorded in the cost ledger with Antigravity & Copilot subscriptions; Plan-First (`plan-ro`) works
  for admin ACP chats; engine indicator dots render reliably across viewports.
- **Persistent background-agent bar** stays visible across reconnects and chat switches while background subagents
  are still running.

## [2.0.5] — 2026-11-20

### Fixed
- **One agent turn could stop the whole portal on Linux.** Every agent turn runs as a child of the portal (the CLI,
  browsers or test runs an agent starts). Under systemd, with the default `OOMPolicy=stop`, the kernel killing any of
  them for memory stopped the entire service — every running chat broke and the portal restarted. The new sample unit
  [`ops/linux/teleharness.service`](ops/linux/teleharness.service) sets `OOMPolicy=continue` (only the process that ran
  out of memory dies) and a memory limit with room for concurrent turns; [`docs/macos.md`](docs/macos.md) explains it.
  If you already run Teleharness under systemd, add `OOMPolicy=continue` to your unit.
- The empty-composer mic button is dark in the English UI too (its style was tied to the Russian label).
- Attachment chips sit in one row that scrolls sideways, so the next chip peeks at the edge instead of hiding below
  the fold; long names are shortened in the middle and keep their end and extension (the full name is in the tooltip).
- *Continue automatically on a usage limit*: the switch stays next to the title and no longer jumps when turned on.
- Temporal run screen on a phone: the end of the page (the run files) scrolls clear of the bottom action bar.
- `npm run demo`: *New chat* opens a new chat instead of an empty `#/chat/undefined` screen.

### Changed
- README in English and Russian: the features table lost its decorative icon column, the platform table says yes
  instead of check marks, install commands point to `v2.0.5`, paste and drag-and-drop and the full subagent steps are
  described; every screenshot and GIF is re-captured from the current demo.
- The demo has a Claude chat whose subagent runs 14 commands, to show folded steps and *Show all steps (N)*.

## [2.0.4] — 2026-11-20

### Added
- **Paste files into a chat.** Ctrl/⌘+V in the message field attaches images and files from the clipboard — in a
  chat with any model and engine, through the same path, limits and chips as the paperclip. A screenshot without a
  name becomes *Screenshot YYYY-MM-DD HH-MM-SS.png* (unique within the message). Plain text pastes as text, also
  when an office app puts a rendered picture next to it; text longer than 5000 characters is attached as
  *Pasted text YYYY-MM-DD HH-MM-SS.txt* instead of flooding the field.
- **Drag and drop files into a chat.** Dragging files over the chat area (feed and composer) shows *Drop to attach*
  with the number of files; dropping attaches them. Folders are refused with a reason while the other files attach;
  while the chat is stopping the zone reads *Can't attach right now*; a file dropped anywhere in the window never
  opens in place of the app. Dragging text or links does not show the zone. Light and dark themes.

### Fixed
- **Subagent card hid most of its steps.** The header said, for example, *40 steps* while the expanded card showed
  two to five lines: runs of same-kind steps (mostly commands with Claude) were merged into one line, its *N more*
  was cut off by the ellipsis, and *Show all steps* only appeared above eight lines. A merged line now opens on tap,
  its counter is always visible, *Show all steps (N)* lists every step on its own line, and the header counts all
  steps. Claude subagents keep up to 200 steps (was 40); beyond that the card says *Showing 200 of N steps*.

## [2.0.3] — 2026-11-19

### Added
- **Delete a pipe.** *Delete pipe…* in the pipe editor, with a confirmation sheet that lists the consequences. The
  delete is refused with a reason while the pipe has a running run, a run waiting for your decision or an active
  schedule. Finished runs and their files stay readable on the *Runs* tab, marked *pipe deleted*; a schedule of a
  deleted pipe stays visible, paused.

### Changed
- **Compressed static assets.** Text assets are served brotli- or gzip-compressed according to `Accept-Encoding`
  (the app bundle shrinks from about 826 KB to about 200 KB); the compressed copy is built once per file version.
- **Contrast.** Secondary text and warnings in the light theme reach WCAG AA (at least 4.5:1).

### Fixed
- **Chats failing to open when the engine runs out of memory.** With opencode 2.x the dialogs poll woke every chat
  folder in the engine, and the extra processes ran it out of memory. The poll now only asks folders with busy chats
  or open questions. The chats list also survives a short engine restart: it falls back to the last good list (up to
  2 minutes, `TELEHARNESS_LIST_STALE_MS`) and then to the server's chat index (`TELEHARNESS_LIST_INDEX_STALE_MS`).
  Identical concurrent list and dialog reads share one engine call.
- **Security:** a `directory` (or `location`) in the body of a new-chat request no longer overrides the checked
  `?directory=` folder.
- A message no longer vanishes when a turn fails at once, for example on a provider quota error.
- **Temporal:** a run cancelled or timed out during a model step no longer holds its subscription slot forever.
  The worker frees slots of closed runs after a grace period (one hour by default,
  `TELEHARNESS_TEMPORAL_PERMIT_GRACE_S`; the sweep runs every `TELEHARNESS_TEMPORAL_PERMIT_SWEEP_S`, 300 s). A step
  that is still running keeps its slot.
- A message sent from another device shows its text at once instead of an empty bubble until the turn ends.
- After a chat is handed to another engine, older answers and errors keep the name and colour of the engine that
  wrote them.
- Error details no longer drop the letter “s”.
- The last Codex turn no longer offers *Undo turn* (Codex turns cannot be undone).
- Settings → Active turns shows a turn waiting for your answer to a question or permission as *waiting for your
  answer*, not *running*.
- The usage-limit strip fits a 320 px screen; its buttons wrap their label and stay at least 44 px tall.
- A chat binding is no longer saved under a key that is not a chat id (for example `undefined`).

## [2.0.0] — 2026-11-19

### Added
- **Temporal in the demo.** `npm run demo` shows synthetic pipes, runs in every state (waiting for a decision, running,
  waiting for a subscription quota, completed with files, a skipped branch, failed, cancelled) and schedules; *Approve*
  on the waiting run walks it to a result with `notes.md`. README: a Temporal section with a phone GIF and screenshots
  (English and Russian).

### Changed
- **Breaking: one name everywhere.** The codename is gone: the portal is served under `/teleharness/`, every setting is a
  `TELEHARNESS_*` environment variable, the data directory is `~/.teleharness`, tenant folders are
  `.teleharness-tenants`, uploads go to `.teleharness-uploads`, the sandbox helpers are `teleharness-jail`,
  `teleharness-render` and `teleharness-tenant-run`, document skills are `teleharness-docx` … `teleharness-xlsx`, the
  Temporal workflow is `TeleharnessPipelineV1`. Upgrading an existing install: rename the environment variables and
  folders accordingly, update reverse-proxy rules to the new path and sign in again (the cookie and browser storage
  keys were renamed too). Z.ai provider and model ids (`zai-coding-plan`, `zai/glm-*`) are the provider's own names
  and stay as they are.
- **New README demo GIF** (English and Russian): captioned scenes — three CLIs in one phone app, approving an agent from
  anywhere, handing a chat to another CLI on a usage limit or automatically, and a Temporal pipeline with Claude, your
  approval and Codex.
- **Architecture diagram refreshed** (English and Russian): three CLIs (opencode, Claude Code, Codex), Temporal
  pipelines (server, Python worker, PostgreSQL, model bridge), the sandbox per OS, and the ChatGPT subscription as a
  provider.

### Fixed
- Temporal: a data directory whose worker-socket path exceeds the OS limit (104 bytes on macOS) no longer crashes the
  portal with a bare `ENOENT` — it stops with a clear reason.
- A run waiting for a decision no longer repeats the previous step's answer as an *Interim result* — it is shown once,
  next to *Approve* / *Reject*.

## [1.24.2] — 2026-11-18

### Added
- **Temporal pipelines** *(optional, off by default — [docs/temporal.md](docs/temporal.md))*. A *Temporal* section next to
  Chats and Projects: **Runs** (status of every run without extra taps, a *Waiting for you* block and a menu badge,
  filters, search, self-refresh), **Pipes** (templates, version state, last run) and **Schedules** (hourly / daily /
  weekdays / cron, a preview of the next runs before saving, *Run now*, schedules that lost access are shown with the
  reason). A run screen with a step timeline, the decision next to the answer it is about, confirmation sheets for
  reject / cancel / terminate (a reason is required for terminate) and a *Result* block.
- **Steps:** *Model* — Claude Code or Codex runs the instruction as a turn of the owner's own chat inside the run
  folder (files and tools by the owner's rights; for regular users Codex answers with text only); *Human decision*;
  *Timer*; *Join*; *Condition* (equals / contains / does not contain / yes / no — the steps after a false condition are
  *skipped*); *Artifact* (save a step's answer as a file). Run inputs are asked in a start form and inserted as
  `{{input.name}}`; earlier answers as `{{steps.id}}`.
- **Folders:** every pipe gets `<project>/pipelines/<name>`, every run `runs/<date>-<id>`; the project of a new pipe is
  picked from the user's own projects (no typed paths). Step conversations open from the run and stay out of the chat
  list.
- **Durable execution:** immutable versions (a run keeps the version it started with, publishing an unchanged pipe is
  refused), exactly-once model calls with a ledger, per-engine and per-user concurrency slots, a usage limit makes a
  step wait and retry on the subscription — never a paid API.
- **Linux:** an optional per-user runner for regular users' shell commands (`ops/sandbox/linux`); without it they stay
  refused.

### Changed
- Git screen and changes (1.22.1): rename-only and binary files are shown as such, a detached HEAD is explained,
  suggest-message and push errors are worded by kind, the chat title is the Git subtitle.
- An agent-shown file that lies outside the configured roots opens for the admin (other users keep their own roots).

### API
- `GET /teleharness/api/temporal/capabilities`, `…/projects`, `…/attention`; `GET/POST /teleharness/api/temporal/definitions`,
  `GET/PUT …/definitions/:id`, `POST …/:id/publish`; `GET/POST /teleharness/api/temporal/runs`, `GET …/runs/:id`,
  `GET …/runs/:id/results/:step`, `POST …/runs/:id/actions`; `GET/POST /teleharness/api/temporal/schedules`,
  `POST …/schedules/:id/pause|resume`.

### Notes
- Server-side Temporal validation and error texts are in Russian for now; the editor translates validation messages.
- The Temporal worker is Python (`worker/temporal`, `temporalio`, `psycopg`); hosting hardening is up to your setup.

## [1.22.0] — 2026-11-16

### Added
- **Turn changes.** An answer that edited files shows a *Changes · N files* row with the totals. It opens a list of
  files (a sheet on a phone, two panes on a desktop) and a diff per file: *This turn* — the edit as the agent made it,
  or *Now vs commit* — the file in the working folder against the last commit, when the chat folder is a git
  repository. Copy the diff or download it as a patch; large diffs show the first 400 lines.
- **Git screen** (chat menu → *Git*, or *Project Git* under the changes): branch, ahead/behind, last commit and the
  changed files. Tick the files to commit, *Suggest message* asks the chat's own model (Claude, Codex or opencode)
  in a separate short request that never lands in the chat history, *Commit* commits exactly the ticked files, and
  *Push* sends the branch to its upstream with a readable error when it fails. Push is admin-only and can be turned
  off; other users commit in their own folders only, without push or branch switching. git runs without a shell,
  with timeouts and no prompts; repositories in other users' folders run with hooks and configured programs off.
- **Settings → Git:** commit author (name and e-mail), the language of a suggested message (the interface language or
  always English), which files are ticked by default, and the push switch for the admin.
- **Background subagents keep working after the answer.** Claude turns now talk to the CLI over stream-json, so
  subagents started in the background are no longer killed when the main answer ends. A band above the composer
  shows them; a new message waits in the queue and Claude answers again once they finish.

### API
- `GET /teleharness/api/git/status`, `GET /teleharness/api/git/diff`, `POST /teleharness/api/git/commit`, `POST /teleharness/api/git/push`,
  `POST /teleharness/api/git/suggest-message` (folder by `?sid=` or `?directory=`), `GET/PUT /teleharness/api/me/git` — see
  [docs/architecture.md](docs/architecture.md).

### Notes
- git must be on the server's `PATH`. Error texts from the server side of Git are in Russian for now; an English UI
  shows its own wording for push errors.

## [1.21.1] — 2026-11-16

### Added
- **Agent roles for Codex chats.** A Codex chat can run with a portal agent (for example *Workflow*) or with none;
  the role is chosen in the chat like a Claude agent and applies from the next answer. Settings → Model & agents has
  a separate default agent for new Codex chats.

## [1.21.0] — 2026-11-16

### Added
- **Codex CLI as a third engine.** Codex models (ChatGPT subscription) appear in the model picker as their own group
  once `codex` is installed and signed in on the server. Turns run through `codex app-server` behind a small shim
  (`lib/codex-shim.mjs`) that speaks the same protocol as the Claude runner, so Codex chats get history, the message
  queue, in-chat permission requests and push, context and usage, and Relay / auto-handoff to and from the other
  engines. The binary is found in the npm global folder or `PATH` on macOS, Linux and Windows (`TELEHARNESS_CODEX_BIN`
  overrides, `TELEHARNESS_CODEX=off` disables).
- Codex chats offer the permission modes *Ask* and *No questions*.

### Notes
- Codex is admin-only on every OS for now: an allowed command runs with the server's rights until Codex gets its own
  sandbox, so it is not offered to other users. Undo and edit of a turn are off for Codex turns.

## [1.20.0] — 2026-11-15

### Added
- **Permission mode per chat.** *Ask* (the agent asks before file edits and commands, you approve or deny right in
  the chat), *Edits without asking* and *No questions* (admin only). For Claude chats the approvals go through a
  permission bridge (`claude` stream-json control requests); the mode applies from the next turn.
- **Waiting for you.** A push notification when an agent needs your decision, and a chat list filter with the number
  of chats waiting for you.
- **Phone pairing by QR code.** Settings → Connect a phone shows a one-time sign-in link as a QR code (valid
  10 minutes); scanning it signs the phone in to the same account without typing a token. Set `TELEHARNESS_PUBLIC_URL` to
  the public https address of the portal root to enable it.
- **Context and cost.** A meter above the composer shows how full the model's context window is (a warning past
  80 %) and what the chat has cost, or that it runs on a subscription; each turn's footer shows its cost.
- **Auto-handoff on a usage limit (optional).** Settings → Model & agents → *Continue automatically on a usage
  limit* with up to three backup models: the server hands the chat over and asks the new engine to continue, even
  with the phone closed. Off by default.
- **One-command install:** `npx github:al3x4kov/teleharness` — data in `~/.teleharness`, the UI is built on the
  first run, engines are detected and the admin token is printed.
- Demo mode: a Codex chat, a chat waiting for a permission decision, context fields on answers, a demo QR code and
  the auto-handoff setting.

### Changed
- README: a screen-by-screen tour with new screenshots and a new demo GIF (English and Russian), a new banner.
- Demo mode has a chat that shows subagent cards and a handoff between engines.
- Quota reset times in Settings → Subscriptions are shown in the viewer’s own time zone (they were fixed to Moscow time).

## [1.19.4] — 2026-11-14

### Fixed
- A new user opening Settings right after the first sign-in saw "MCP servers: not configured" until a reload — the
  first answer of a cold opencode folder is empty while the MCP servers connect. An empty or still-pending answer is
  now retried in the background for about 45 seconds, and Settings ask again when opened.
- After signing out in another tab (or any 401 mid-session) the sign-in screen no longer claims the token is invalid;
  it suggests signing in again first.

## [1.19.2] — 2026-11-13

### Added
- **Relay.** Continue a chat on another engine or model — from the chat menu at any time, or from the usage-limit
  notice when a subscription runs out mid-task. The chat keeps its folder and one feed with a handoff mark; the new
  engine receives the turns it missed with its first prompt and can read the chat journal for the rest.
- **Chat journal.** With a knowledge-base folder configured, every chat is written to `journal/<date>-<chat>.md`
  (requests, agent steps, answers). Agents are told where it is and may read it without a permission prompt.
- **Subscriptions** in Settings for every user: usage and remaining quota per connected provider where an official
  API reports it (z.ai Coding Plan, OpenRouter, DeepSeek, Moonshot, SiliconFlow; OpenAI and Anthropic API spend with
  an organization admin key). Providers without such an API say so plainly.
- **Subagent cards.** Each subagent run is a card with its task, live "now" line, grouped steps, answer rendered as
  Markdown, and a link to the agent's own chat; background agents get a bar above the composer.
- **Files on request.** When you ask an agent for a file it appears in the chat as a card with preview and download;
  server paths are no longer shown to users who cannot open them.
- **opencode 2.x.** The portal talks to `opencode serve` 2.x through one adapter (`TELEHARNESS_OC_API=v2`, HTTP Basic auth),
  with the sandbox and knowledge-base plugins ported to the 2.x plugin API. opencode 1.x remains the default mode.
- Claude Fable 5.2 in the Claude model catalog; context windows follow the CLI.
- macOS / Linux launch scripts `ops/opencode/serve-v2.sh` and `ops/web-v2.sh`, and a step-by-step
  [macOS guide](docs/macos.md) with launchd services.

### Changed
- The app is called **Teleharness** everywhere in the UI, with a new icon.
- Path checks, process-tree termination and default locations are platform-aware in one place
  (`lib/paths.js`, `lib/proc.js`); macOS system folders are refused as chat folders.
- The engine label of opencode chats is "opencode" (it is not tied to one provider).

### Fixed
- A finished turn no longer flips the chat back to "busy" for 10–20 seconds when another device polls the status.
- Deleting a user's folders is refused on macOS / Linux when another user's folder lives inside (prefix comparison
  used a Windows separator).
- Empty chats left by an interrupted start are cleaned up through the engine adapter.
- Voice mode with browser speech recognition starts listening as soon as it opens.

### Known limits
- On macOS and Linux, shell commands for non-admin users are refused. Isolation is moving to one container per user;
  the Windows AppContainer sandbox is not ported.
- The macOS setup is covered by CI and by launch-script tests with stand-in binaries, not yet by a full run on hardware.

## [1.15.1] — 2026-11-10

First public release under the name **Teleharness**.

### Added
- English UI; the language follows the browser and can be switched in Settings (English / Russian).
- macOS and Linux support: portable default paths, POSIX process handling, host stats via `os` and `df`.
  The tenant sandbox stays Windows-only; elsewhere shell access for non-admin users is refused (fail-closed).
- `npm run demo` — the UI on synthetic chats, no engines or API keys required.
- CI on Linux, macOS and Windows; `config/install.sh` for macOS/Linux.

### Changed
- opencode chats run on oh-my-opencode-slim (`orchestrator` agent). A chat or a saved default on an agent that
  is no longer in the catalog continues on the default agent.
- Every new tenant chat works in its own subfolder, so parallel chats no longer overwrite each other's files.
- A Claude turn closes on the CLI result even if a background task keeps the process alive.

### Fixed
- Slash commands in admin opencode chats expand through opencode `/command`.
- A chat deleted mid-turn no longer stays busy.

[2.4.9]: https://github.com/al3x4kov/teleharness/releases/tag/v2.4.9
[2.0.5]: https://github.com/al3x4kov/teleharness/releases/tag/v2.0.5
[2.0.4]: https://github.com/al3x4kov/teleharness/releases/tag/v2.0.4
[2.0.3]: https://github.com/al3x4kov/teleharness/releases/tag/v2.0.3
[2.0.0]: https://github.com/al3x4kov/teleharness/releases/tag/v2.0.0
[1.24.2]: https://github.com/al3x4kov/teleharness/releases/tag/v1.24.2
[1.22.0]: https://github.com/al3x4kov/teleharness/releases/tag/v1.22.0
[1.21.0]: https://github.com/al3x4kov/teleharness/releases/tag/v1.21.0
[1.20.0]: https://github.com/al3x4kov/teleharness/compare/v1.19.4...v1.21.0
[1.19.4]: https://github.com/al3x4kov/teleharness/releases/tag/v1.19.4
[1.19.2]: https://github.com/al3x4kov/teleharness/releases/tag/v1.19.2
[1.15.1]: https://github.com/al3x4kov/teleharness/releases/tag/v1.15.1
