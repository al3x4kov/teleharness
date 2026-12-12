---
title: Switch CLI engines mid-conversation (Relay & Auto-Relay)
nav: Cross-CLI Relay
summary: Hand off a conversation to another CLI family manually or automatically when a Claude, Codex, or OpenCode subscription hits a usage limit.
where: ["{{ui:chatMenu.actions > relay.title}} | #/chat/:id", "{{ui:common.settings > settings.section.models}} | #/settings/models"]
keywords: [relay, auto-relay, handoff, quota, rate limit, 429, fallback, cooldown, switch engine]
related: [engines-and-models, conversations, voice-and-memory, costs-and-subscriptions]
---

When a Claude Code or Codex subscription hits a usage cap halfway through a task — or when you want a different model family to take over — Cross-CLI Relay continues the same conversation in the same project directory without losing context.

## Manual handoff

1. Open the chat header {{ui:"⋯"}} menu and choose **{{ui:relay.title}}** (or tap the prompt banner if a turn just stopped on a limit error).
2. Pick the target engine and model (for example from Claude Code to Codex, Antigravity/Copilot ACP, or OpenCode).
3. Teleharness builds a concise handoff summary plus a pointer to the full transcript journal and opens the continuing session in the same folder (or active worktree).

![Cross-CLI Relay switching an ongoing chat from one engine to another](screenshot:desktop-light-relay)

## Automatic Relay on quota limits

Open {{ui:common.settings > settings.section.models}} (`#/settings/models`) and configure **{{ui:autoRelay.title}}**:

1. Enable Auto-Relay and choose an ordered list of up to 3 backup models ({{ui:autoRelay.pickTitle}}).
2. When a turn stops with a quota or `429` rate-limit error, Teleharness places the exhausted provider on cooldown and automatically relays the turn to the next available backup engine.
3. Built-in cycle guards allow at most one automatic handoff per turn cycle (stopping cleanly if the backup provider is also exhausted, and delaying briefly via `TELEHARNESS_AUTO_RELAY_DELAY_MS`).

> [!TIP]
> When [Obsidian active cache](voice-and-memory.md) is enabled (`TELEHARNESS_KB_ROOT`), every chat writes a complete turn journal under `journal/`. The receiving CLI engine can read any earlier turn from that journal even across engine switches. For technical internals, see [Cross-CLI Handoff](../../cross-cli-handoff.md).
