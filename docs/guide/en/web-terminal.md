---
title: Open the Web Terminal (PTY)
nav: Web Terminal
summary: Run an interactive host shell from desktop or phone with WebSocket + SSE fallback and a touch-friendly modifier bar.
who: Admin-only. Non-admin users cannot access #/terminal or its API endpoints.
where: ["{{ui:chatMenu.terminal}} | #/terminal", "{{ui:chatMenu.actions > chatMenu.terminal}} | #/chat/:id"]
keywords: [terminal, pty, python3, shell, bash, zsh, websocket, sse, mobile keys, ctrl, esc, tab]
related: [mobile-and-pwa, workspaces, users-and-systemd]
---

When you need to run a quick command, inspect logs, or authenticate a CLI binary (`claude login`, `codex login`, `gh auth login`) without opening a separate SSH client, use Teleharness's built-in **{{ui:chatMenu.terminal}}**.

## Launch a shell session

1. Open {{ui:chatMenu.terminal}} (`#/terminal`) from the navigation drawer, or open a chat's header {{ui:"⋯"}} menu → **{{ui:chatMenu.terminal}}** to start directly inside that chat's working folder.
2. Teleharness spawns a real PTY via `python3` stdlib (`pty`, `termios`, `fcntl` in `lib/pty-helper.py`, supported on Linux and macOS) over WebSocket, with automatic fallback to SSE + POST after `1.8s` behind restrictive proxies.
3. Open up to **4 concurrent sessions** side by side and switch working directories on demand.

![Web Terminal (PTY) running inside Teleharness](screenshot:desktop-light-terminal)

## Security, limits, and configuration

- **Zero disk logging:** terminal stdin/stdout never touches disk; each session keeps a `256 KB` in-memory ring buffer that is zero-wiped on close.
- **Idle timeout:** sessions close automatically after **30 minutes** of inactivity by default (override via `TELEHARNESS_TERMINAL_IDLE_MIN`, max `240`).
- **Disable if unneeded:** set `TELEHARNESS_TERMINAL=0` in `.env` to disable the terminal endpoints completely.
- **Platform requirement:** requires `python3` with the standard `pty` module on Linux or macOS (not available on Windows).

## Mobile touch modifier bar

On phones and tablets, an accessory bar above the soft keyboard gives one-tap access to keys missing from mobile keyboards: <kbd>Esc</kbd>, <kbd>Tab</kbd>, <kbd>Ctrl</kbd> (sticky modifier for <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>D</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd>), arrow keys, and scrollback selection.

> [!WARNING]
> The Web Terminal executes commands as the Teleharness service OS user. Keep it restricted to administrators and always serve Teleharness over Tailscale or HTTPS.
