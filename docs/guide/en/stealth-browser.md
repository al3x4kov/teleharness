---
title: Stream and take over the Stealth Browser MCP
nav: Stealth Browser
summary: Give agents a stealth Chromium pool via teleharness-browser-mcp, watch live screenshots inside the chat, and take over interactively for logins or Cloudflare checks.
who: Browser sessions are scoped per chat; interactive takeover and cookie profiles are controlled by the signed-in user or admin.
where: ["{{ui:common.chat}} | #/chat/:id", "{{ui:common.settings > settings.section.mcp}} | #/settings/mcp"]
keywords: [browser, stealth, chromium, cdp, patchright, playwright, live stream, takeover, cloudflare, login, cookies, mcp]
related: [mcp-control-plane, conversations, security-and-firewall]
---

Teleharness ships a dedicated MCP binary — `teleharness-browser-mcp` — powered by `patchright-core` (an anti-detection Chromium driver) with live streaming directly inside your chat window.

## Why a built-in Stealth Browser pool

- **Zero idle RAM:** Chromium launches lazily on the first browser tool call and shuts down cleanly after `90s` without active sessions.
- **Up to 24 parallel isolated contexts:** `BrowserHub` pools up to `12` isolated `BrowserContext` sessions per Chromium instance (`24` total, `10 min` idle timeout) so multiple agents browse concurrently with separate cookies, viewports, and tabs.
- **Persistent cookie profiles:** reuse authenticated browser profiles across sessions when you choose to keep cookies for trusted sites.

## Setup and MCP configuration

`BrowserHub` automatically detects a system Chrome/Chromium binary (or `TELEHARNESS_BROWSER_EXECUTABLE`). If you don't have Chrome installed, install Patchright's Chromium once:

```bash
npx patchright install chromium
```

Add `teleharness-browser-mcp` to your MCP client config (for example `~/.claude.json`, `~/.codex/config.toml`, or via [MCP Control Plane](mcp-control-plane.md)):

```json
{
  "mcpServers": {
    "stealth-browser": {
      "command": "npx",
      "args": ["-y", "--package=teleharness", "teleharness-browser-mcp"],
      "env": {
        "TELEHARNESS_BROWSER_HUB_URL": "http://127.0.0.1:4170"
      }
    }
  }
}
```

If Teleharness runs via `npx teleharness`, change the port to `4180`. If installed locally from source, you can also replace `"command"`/`"args"` with `"node"` and `["/path/to/teleharness/bin/teleharness-browser-mcp.mjs"]`. When running on the same host, the MCP binary reads `data/browser-hub-token` automatically (override with `TELEHARNESS_BROWSER_HUB_TOKEN`), or falls back to a standalone local `BrowserHub` if the portal is stopped. Set `TELEHARNESS_BROWSER_HEADLESS=1` only if you want headless mode instead of headful stealth.

## Watch live and take over interactively

1. Enable the `teleharness-browser-mcp` server in [MCP Control Plane](mcp-control-plane.md) (included automatically when `patchright-core` is installed).
2. Ask an agent to open a URL, inspect a UI, or verify a deployed page.
3. A live browser viewport card streams directly inside the chat turn.
4. If the site hits a 2FA prompt, OAuth sign-in, or Cloudflare challenge, click **Take over** (inline or fullscreen) to click, scroll, and type directly into the remote browser, then hand control right back to the agent.

> [!NOTE]
> `patchright-core` is listed under `optionalDependencies` in `package.json`, so Teleharness installs cleanly on minimal servers even when browser automation is not needed.
