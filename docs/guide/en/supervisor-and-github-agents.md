---
title: Self-Healing Pipeline Supervisor and GitHub Background Agents
nav: Supervisor & GitHub Agents
summary: Automatically diagnose and resume failed Temporal runs with the detached Supervisor Agent, and trigger background pipelines from GitHub issues or failed CI.
who: Connecting a personal GitHub account is per user; global background-agent quotas and Claude background policy are admin-only.
where: ["{{ui:common.settings > settings.section.github}} | #/settings/github", "{{ui:common.settings > settings.section.background}} | #/settings/background", "{{ui:nav.temporal}} | #/temporal/triggers"]
keywords: [supervisor, self-healing, github, background agents, webhooks, issues, ci, triggers, taint mode, pull request]
related: [temporal-pipelines, security-and-firewall, telegram-and-notifications]
---

Teleharness can keep pipelines moving unattended: a detached **Supervisor Agent** heals transient pipeline failures automatically, while **GitHub Background Agents** react to issues, labels, or failed CI runs.

## Self-Healing Pipeline Supervisor

Enable the optional **Supervisor** (`TeleharnessPipelineSupervisorV1`) on a Temporal pipeline run:

- **Zero quota while healthy:** the Supervisor consumes zero LLM tokens as long as steps succeed.
- **Automatic diagnosis and resume:** if a run hits `FAILED` or `TIMED_OUT`, the Supervisor opens a scoped healing chat, diagnoses and fixes the root cause, and resumes the pipeline from the failed step.
- **Bounded and controllable:** configurable from `1` to `5` healing attempts with recursion guards and a one-click **Stop** button; if healing still fails, it escalates to the [Attention Board](attention-board.md), Web Push, and [Telegram Bridge](telegram-and-notifications.md).

## GitHub Background Agents

1. Connect your GitHub account (PAT) in {{ui:common.settings > settings.section.github}} (`#/settings/github`). For GitHub Enterprise Server, override the API base URL in `.env` with `TELEHARNESS_GITHUB_API=https://ghe.example.com/api/v3` (defaults to `https://api.github.com`).
2. Configure hourly/daily rate limits, queue size, and Claude background policy in {{ui:common.settings > settings.section.background}} (`#/settings/background`).
3. Create triggers in **{{ui:nav.temporal}} → {{ui:temporal.tab.triggers}}** (`#/temporal/triggers`) to fire a pipeline when an issue gets a specific label, a PR comment arrives, or a CI check fails.

![GitHub triggers configuration screen in Temporal](screenshot:desktop-light-temporal-triggers)

> [!WARNING]
> **Taint Mode:** external GitHub payloads (issues, comments, PR bodies from outside collaborators) are automatically marked **tainted** and scanned by the [Skill & MCP Firewall](security-and-firewall.md). Tainted runs require mandatory human approval before executing `command` or `pull_request` steps.
