---
title: Get started with Teleharness
nav: First steps
summary: Go from zero to your first chat with a local coding CLI in minutes, or explore the browser demo with no installation.
where: ["{{ui:common.chats}} | #/", "{{ui:common.projects}} | #/projects", "{{ui:common.settings}} | #/settings"]
keywords: [quickstart, onboarding, demo, npx, first chat, setup, login token]
related: [installation, interface-tour, engines-and-models, mobile-and-pwa]
---

Teleharness runs the real coding CLIs installed on your machine — Claude Code, OpenAI Codex, ACP agents (Google Antigravity, GitHub Copilot CLI, or custom), and OpenCode — and puts them in one self-hosted browser workspace on the subscriptions you already pay for.

## 1. Try the browser demo (0 seconds)

Open the [Live Browser Demo](https://al3x4kov.github.io/teleharness/demo/?lang=en) to click through synthetic chats, Multi-Repo Workspaces, the Attention Board, Diff Review, Worktrees, MCP Control Plane, Skill Firewall, and Temporal pipelines without installing anything.

To run the same synthetic demo locally on port `4180`:

```bash
npx teleharness --demo
```

Open `http://127.0.0.1:4180/teleharness/` and sign in with `demo-demo-demo-demo`.

## 2. Launch on your own machine

Install Node.js `>= 22` (`22.5+` recommended for built-in SQLite FTS5 search) and at least one CLI engine (`claude`, `codex`, `opencode`, or an ACP agent installed from `#/settings/acp`), then start Teleharness:

```bash
npx teleharness
```

Teleharness checks your environment, initializes `~/.teleharness`, detects installed CLIs, and prints the generated admin token on first boot (also saved in `~/.teleharness/data/admin-token.txt`). Open `http://127.0.0.1:4180/teleharness/` and paste that token on the {{ui:login.title}} screen.

> [!TIP]
> For production self-hosting with systemd, macOS launchd, Docker Compose, Temporal pipelines, or offline CPU voice, follow [Install Teleharness](installation.md).

## 3. Pick a project folder and send your first prompt

1. Open {{ui:common.projects}} (`#/projects`) or tap **New chat** from {{ui:common.chats}} (`#/`).
2. Choose a repository or workspace folder. Teleharness automatically discovers Git and OpenSpec repositories under your configured roots.
3. Below the message box, pick your model (which also selects the CLI engine) and optionally an agent profile.
4. Type a prompt and press <kbd>Enter</kbd> (or click {{ui:composer.send}}). Tool calls, file edits, and subagent cards stream live.

![Teleharness chat workspace running Claude Code in dark theme](screenshot:desktop-dark-claude)

## 4. What to configure next

- **Connect more CLIs:** add Codex, OpenCode 2.x, or ACP agents in [Engines and models](engines-and-models.md).
- **Control permissions and context:** open the header {{ui:"⋯"}} menu to switch {{ui:chatMenu.mode}}, {{ui:chatMenu.effort}}, {{ui:chatMenu.context}}, or {{ui:chatMenu.mcp}} — see [Conversations and chat controls](conversations.md).
- **Use from your phone:** pair an iOS or Android device with a QR code in [Mobile web and PWA](mobile-and-pwa.md).
