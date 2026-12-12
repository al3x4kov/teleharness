---
title: Build and resume durable Temporal pipelines
nav: Temporal pipelines
summary: Chain Claude, Codex, Gemini ACP, OpenCode, allowlisted shell commands, Verify gates, and human approvals into workflows that survive restarts and resume from any step.
who: Creating and running pipelines is controlled by user permissions; managing allowlisted shell commands and external Temporal workflows is admin-only.
where: ["{{ui:nav.temporal}} | #/temporal", "{{ui:nav.temporal > temporal.runs.title}} | #/temporal/runs", "{{ui:nav.temporal > temporal.sch.title}} | #/temporal/schedules"]
keywords: [temporal, pipelines, workflows, schedules, cron, resume, checkpoint, verify gate, approval, rework, command step]
related: [supervisor-and-github-agents, diff-review-and-verify, attention-board, telegram-and-notifications]
---

Optional **{{ui:nav.temporal}}** pipelines turn multi-step agent tasks (for example *Plan → Approve → Code → Adversarial Verify → Pull Request*) into durable Temporal workflows that survive server restarts, quota pauses, and overnight schedules.

## Step types

Inside **{{ui:temporal.pipes.title}}** (`#/temporal`), each pipeline step can be:

- **Model step:** runs a prompt on any configured engine (Claude Code, Codex, Gemini ACP, or OpenCode) with an optional agent profile, waiting cleanly for spawned subagents and queuing automatically if a subscription hits a quota window.
- **Verify gate:** runs an independent CLI family in read-only mode against the diff (`block`, `approve` with up to 3 rework loops, or `report`).
- **Approval gate:** pauses the workflow until a human clicks Approve, Rework, or Reject on the [Attention Board](attention-board.md) or via [Telegram Bridge](telegram-and-notifications.md).
- **Command step:** executes an admin-allowlisted shell command or triggers another workflow.
- **Pull Request step:** commits changes and opens a GitHub pull request with anti-loop guards.

![Temporal pipeline runs list and live step status](screenshot:desktop-light-temporal-runs)

## Schedules and `latest` version tracking

Open **{{ui:temporal.sch.title}}** (`#/temporal/schedules`) to run pipelines on a standard 5-field cron expression with explicit overlap and catch-up policies. Existing schedules can be edited in place and pinned either to a specific published version or to `latest` so they automatically pick up newly published pipeline revisions.

## Resume a failed run from any step

When a multi-step run fails on step 6, you do not need to pay for steps 1–5 again:

1. Open the run detail view and click **{{ui:temporal.rd.rs.title}}**.
2. Choose the step to resume from (defaults to the first failed step) and inspect the carried-over artifact preview.
3. Teleharness starts a resumed run carrying over all prior verified step outputs with a clear badge linking back to the source run.

![Resume run sheet showing carried-over steps and checkpoint selection](screenshot:desktop-light-temporal-resume-sheet)

> [!TIP]
> For worker setup, PostgreSQL ledger configuration, and macOS/Linux deployment, read the full [Temporal Architecture Guide](../../temporal.md).
