---
title: Connect CLI engines and choose models
nav: Engines & models
summary: Configure Claude Code, OpenAI Codex, OpenCode 2.x, and ACP agents (Google Antigravity, GitHub Copilot, custom), and choose default models and agents.
who: Anyone sets their own default model and agent; registering ACP agents requires admin access.
where: ["{{ui:common.settings > settings.section.models}} | #/settings/models", "{{ui:common.settings > settings.section.acp}} | #/settings/acp", "{{ui:common.settings > settings.section.prompt}} | #/settings/prompt"]
keywords: [claude code, codex, opencode, antigravity, copilot, gemini, acp, oauth, catalog, models, agents, subscription, system prompt]
related: [getting-started, conversations, cross-cli-relay, costs-and-subscriptions]
---

Teleharness runs the official CLI binaries installed on your host, keeping their native login sessions, skills, MCP servers, hooks, and project files. You only need one engine to start, and you can mix all four families in the same workspace.

## Supported engine families

| Engine family | How Teleharness talks to it | Typical subscription |
| --- | --- | --- |
| **Claude Code** (`claude` 2.x) | Subprocess runner + stream-JSON + permission bridge | Claude Pro / Max (`claude setup-token` or `claude login`) |
| **OpenAI Codex** (`codex` 0.169+) | App-server JSON-RPC shim (`codex-shim.mjs`) | ChatGPT Plus / Pro (`codex login`) |
| **OpenCode** (`opencode` 2.x) | HTTP + SSE v2 adapter (`TELEHARNESS_OC_API=v2`) | Any configured OpenCode provider (e.g. z.ai, Anthropic, OpenAI, local) |
| **ACP agents** | Agent Client Protocol (Google Antigravity, GitHub Copilot CLI, catalog agents) | Google / GitHub Copilot / custom ACP providers |

![Chat running OpenAI Codex in light mode](screenshot:desktop-light-codex)

## Configure ACP agents and in-app OAuth login

1. Open {{ui:common.settings > settings.section.acp}} (`#/settings/acp`).
2. Click **{{ui:acp.catalog.toggle}}** to search and install verified ACP agents with pinned versions right from the web UI (set `TELEHARNESS_ACP=off` in `.env` if you want to disable ACP integration completely).
3. Installed agents with built-in login wizards — **Google Antigravity** and **GitHub Copilot CLI** — render interactive sign-in cards directly at the top of `#/settings/acp`, so you can complete OAuth/device authentication without leaving the browser.
4. Once signed in, the ACP agent's models appear automatically in the chat model picker alongside Claude, Codex, and OpenCode.

![ACP agents configuration screen](screenshot:phone-light-acp)

## Set default models, agents, and system prompt

- Open {{ui:common.settings > settings.section.models}} (`#/settings/models`) to set the default model and default agent for new chats, and click {{ui:pickers.refresh}} whenever you add new providers in OpenCode.
- Open {{ui:common.settings > settings.section.prompt}} (`#/settings/prompt`) to maintain a personal {{ui:sysprompt.title}} appended to new conversations.

> [!TIP]
> Inside any chat, use the two compact pills below the composer — **Model** and **Agent** — to pick or change the active engine before your first message, or use [Cross-CLI Relay](cross-cli-relay.md) to move an ongoing conversation to another CLI family.
