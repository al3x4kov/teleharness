---
title: Stream and take over the Stealth Browser MCP
nav: Stealth Browser
summary: Give agents a stealth Chromium pool via teleharness-browser-mcp, watch live screenshots inside the chat, and take over interactively for logins or Cloudflare checks.
who: Browser sessions are scoped per chat; interactive takeover and cookie profiles are controlled by the signed-in user or admin.
where: ["{{ui:common.chat}} | #/chat/:id", "{{ui:common.settings > settings.section.mcp}} | #/settings/mcp"]
keywords: [browser, stealth, patchright, playwright, live stream, takeover, cloudflare, login, cookies, mcp]
related: [mcp-control-plane, conversations, security-and-firewall]
---

Teleharness ships a dedicated MCP binary — `teleharness-browser-mcp` — powered by `patchright-core` (an anti-detection Chromium driver) with live streaming directly inside your chat window.

## Why a built-in Stealth Browser pool

- **Zero idle RAM:** Chromium launches lazily on the first browser tool call and shuts down cleanly when idle.
- **20+ isolated parallel contexts:** multiple agents can browse simultaneously with separate cookies, viewports, and tabs without interfering with each other.
- **Persistent cookie profiles:** reuse authenticated browser profiles across sessions when you choose to keep cookies for trusted sites.

## Watch live and take over interactively

1. Enable the `teleharness-browser-mcp` server in [MCP Control Plane](mcp-control-plane.md) (included automatically when `patchright-core` is installed).
2. Ask an agent to open a URL, inspect a UI, or verify a deployed page.
3. A live browser viewport card streams directly inside the chat turn.
4. If the site hits a 2FA prompt, OAuth sign-in, or Cloudflare challenge, click **Take over** (inline or fullscreen) to click, scroll, and type directly into the remote browser, then hand control right back to the agent.

> [!NOTE]
> `patchright-core` is listed under `optionalDependencies` in `package.json`, so Teleharness installs cleanly on minimal servers even when browser automation is not needed.
