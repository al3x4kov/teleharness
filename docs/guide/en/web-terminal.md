---
title: Open the Web Terminal (PTY)
nav: Web Terminal
summary: Run an interactive host shell from desktop or phone with WebSocket + SSE fallback and a touch-friendly modifier bar.
who: Admin-only. Non-admin users cannot access #/terminal or its API endpoints.
where: ["{{ui:chatMenu.terminal}} | #/terminal", "{{ui:chatMenu.actions > chatMenu.terminal}} | #/chat/:id"]
keywords: [terminal, pty, shell, bash, zsh, websocket, sse, mobile keys, ctrl, esc, tab]
related: [mobile-and-pwa, workspaces, users-and-systemd]
---

When you need to run a quick command, inspect logs, or authenticate a CLI binary (`claude login`, `codex login`, `gh auth login`) without opening a separate SSH client, use Teleharness's built-in **{{ui:chatMenu.terminal}}**.

## Launch a shell session

1. Open {{ui:chatMenu.terminal}} (`#/terminal`) from the navigation drawer, or open a chat's header {{ui:"⋯"}} menu → **{{ui:chatMenu.terminal}}** to start directly inside that chat's working folder.
2. Teleharness attaches a real PTY (`node-pty` / Python `pty`) over WebSocket with automatic SSE + POST fallback behind restrictive proxies.
3. Switch working directories or open multiple tabs for side-by-side tasks.

![Web Terminal (PTY) running inside Teleharness](screenshot:desktop-light-terminal)

## Mobile touch modifier bar

On phones and tablets, an accessory bar above the soft keyboard gives one-tap access to keys missing from mobile keyboards: <kbd>Esc</kbd>, <kbd>Tab</kbd>, <kbd>Ctrl</kbd> (sticky modifier for <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>D</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd>), arrow keys, and scrollback selection.

> [!WARNING]
> The Web Terminal executes commands as the Teleharness service OS user. Keep it restricted to administrators and always serve Teleharness over Tailscale or HTTPS.
