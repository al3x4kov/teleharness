---
title: Approve actions with Telegram Bridge and Web Push
nav: Telegram & Notifications
summary: Receive one-tap permission, question, and pipeline approval cards in Telegram with automatic secret redaction and danger guard, or use browser Web Push.
who: Web Push preferences are per user; configuring the Telegram bot token and allowlisted chat IDs is admin-only.
where: ["{{ui:common.settings > settings.section.telegram}} | #/settings/telegram", "{{ui:common.settings > settings.section.notifications}} | #/settings/notifications"]
keywords: [telegram, bridge, bot, botfather, notifications, web push, quiet hours, approve, redaction, danger guard]
related: [mobile-and-pwa, plan-first-and-permissions, attention-board, temporal-pipelines]
---

You do not have to keep a browser tab open to unblock a running agent. Teleharness delivers approval cards to both **Web Push** and an optional **{{ui:settings.section.telegram}}**.

## Set up Telegram Bridge (admin)

1. Create a bot with `@BotFather` in Telegram and copy the bot token.
2. Open {{ui:common.settings > settings.section.telegram}} (`#/settings/telegram`).
3. Paste the token, add the allowlisted Telegram chat ID(s), and enable the bridge (long-polling — no public webhook port required).
4. Send a test message to confirm connectivity.

![Telegram Bridge settings showing bot status, allowlist, and approval options](screenshot:desktop-light-telegram)

## Built-in safety controls

- **Automatic secret redaction:** API keys, tokens, and `.env` secrets are stripped before any tool summary is sent to Telegram.
- **Danger guard:** destructive shell commands (such as `rm -rf`, `git push --force`, or credential writes) are clearly flagged and require explicit confirmation rather than accidental one-tap approval.
- **One-tap resolution:** approve or deny pending permission requests, answer agent questions, and unblock Temporal approval gates directly from Telegram buttons.

## Browser Web Push and quiet hours

Open {{ui:common.settings > settings.section.notifications}} (`#/settings/notifications`) on any desktop or mobile browser to pick **{{ui:notify.kinds.title}}** (permissions, completed turns, errors, pipeline gates) and define **{{ui:notify.quiet.title}}** when alerts should stay silent.
