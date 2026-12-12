---
title: Manage users, active turns, and host Systemd services
nav: Users & Systemd
summary: Create non-admin tenant accounts with scoped folders and model/engine limits, stop stuck turns, and inspect Linux host resources, systemd units, timers, and journald logs.
who: Admin-only. All three views (#/settings/users, #/settings/active, #/settings/computer) require administrator access.
where: ["{{ui:common.settings > settings.section.users}} | #/settings/users", "{{ui:common.settings > settings.section.active}} | #/settings/active", "{{ui:common.settings > settings.section.computer}} | #/settings/computer"]
keywords: [users, tenants, roles, quotas, active turns, stop, systemd, timers, journald, cpu, ram, host, admin]
related: [security-and-firewall, installation, web-terminal]
---

When running Teleharness on a shared server or headless Linux box, the admin sections let you manage accounts, monitor active runs, and inspect host health directly from the browser.

## Users and tenant accounts

Open {{ui:common.settings > settings.section.users}} (`#/settings/users` or `#/access`) to create and manage non-admin accounts:

- Assign each user an isolated workspace root, per-engine access (OpenCode, Claude, Codex, ACP), allowed model list, and daily quotas.
- Generate or rotate individual sign-in tokens without touching the admin token.
- Non-admin users never see admin-only routes (`#/terminal`, `#/settings/users`, `#/settings/computer`, `#/settings/telegram`, `#/settings/workspaces`) and execute shell tools fail-closed inside the configured [OS sandbox](security-and-firewall.md).

## Active turns monitor

Open {{ui:common.settings > settings.section.active}} (`#/settings/active`) to see every conversation currently streaming, retrying, or waiting for a model across all sessions, with a direct **Stop** button for runaway turns.

## Computer & Systemd Lite UI

Open {{ui:common.settings > settings.section.computer}} (`#/settings/computer`) to monitor the host machine across three tabs:

- **{{ui:systemd.tabResources}}:** live CPU load, RAM usage, uptime, and CPU/NVMe temperature sensors.
- **{{ui:systemd.tabServices}}:** inspect status, uptime, and recent `journald` logs for Linux systemd services.
- **{{ui:systemd.tabTimers}}:** view scheduled systemd timers and their next trigger timestamps.

![Systemd Lite UI showing Linux units, timers, and journald logs](screenshot:desktop-light-systemd)
