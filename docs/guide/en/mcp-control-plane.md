---
title: Manage MCP servers and token budgets across CLIs
nav: MCP Control Plane
summary: Inspect MCP configs across Claude Code, Codex, OpenCode, and ACP, resolve drift, apply profiles with snapshot rollback, and tune the token budget threshold.
who: Anyone sees allowed MCP status; syncing configs, applying profiles, and editing the token budget threshold are admin-only.
where: ["{{ui:common.settings > settings.section.mcp}} | #/settings/mcp", "{{ui:chatMenu.actions > chatMenu.mcp}} | #/chat/:id"]
keywords: [mcp, control plane, token budget, threshold, 15000, drift, sync, profiles, rollback, snapshots]
related: [skills-and-right-panel, security-and-firewall, conversations]
---

Each coding CLI stores its own MCP configuration file (`~/.claude.json`, `~/.codex/config.toml`, OpenCode JSON, and ACP registries). **{{ui:mcpCtrl.title}}** gives you one inventory, drift diff, token-budget meter, and safe sync pipeline across all four families.

## Inspect servers and resolve drift

1. Open {{ui:common.settings > settings.section.mcp}} (`#/settings/mcp`) and select the **{{ui:firewall.tabServers}}** tab.
2. See every configured MCP server, its transport (`stdio`, `http`, `sse`), which CLI families have it enabled, and any drift between configs.
3. Save reusable **Profiles** (for example *Minimal*, *Web + Browser*, *Full*) and preview a dry-run sync plan before applying changes.
4. Every sync writes an automatic snapshot so you can roll back in one click if a server misbehaves.

> [!IMPORTANT]
> Before any MCP config sync is written to disk, the [Skill & MCP Firewall](security-and-firewall.md) scans all definitions fail-closed and blocks unsafe transports, shell injection, or secret harvesting.

![Cross-CLI MCP Control Plane showing servers, drift, and token budget](screenshot:desktop-light-mcp)

## Configure the MCP token budget threshold

Every enabled MCP server injects its tool schemas into the model's context window on every turn. Teleharness estimates the total MCP schema footprint and flags when it grows too large:

- **Default warning threshold:** `15,000` tokens (critical threshold automatically calculated as `×2 = 30,000` tokens).
- **Customize the threshold (admin):** in the **{{ui:rightPanel.mcpBudget}}** block on `#/settings/mcp`, click the threshold button, enter any integer between `1,000` and `500,000` tokens, and click **{{ui:common.save}}**. The critical banner updates automatically to `×2` of your chosen value, persists in `data/mcp-control-settings.json` (`0600`), and can be reset to `15,000` in one click.
- **Per-chat toggle:** inside any chat, open {{ui:"⋯"}} → **{{ui:chatMenu.mcp}}** to enable or disable individual servers for that thread without changing global configs.
