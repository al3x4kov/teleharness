---
title: Build and resume durable Temporal pipelines
nav: Temporal pipelines
summary: Chain Claude, Codex, ACP agents, OpenCode, allowlisted shell commands, Verify gates, and human approvals into workflows that survive restarts and resume from any step.
who: Creating and running pipelines is controlled by user permissions; managing allowlisted shell commands and external Temporal workflows is admin-only.
where: ["{{ui:nav.temporal}} | #/temporal", "{{ui:nav.temporal > temporal.tab.schedules}} | #/temporal/schedules", "{{ui:nav.temporal > temporal.tab.commands}} | #/temporal/commands", "{{ui:nav.temporal > temporal.tab.external}} | #/temporal/external"]
keywords: [temporal, pipelines, workflows, schedules, cron, resume, checkpoint, verify gate, approval, rework, command step, allowlist, external workflows, signal, query, reset]
related: [supervisor-and-github-agents, diff-review-and-verify, attention-board, telegram-and-notifications]
---

Optional **{{ui:nav.temporal}}** pipelines turn multi-step agent tasks (for example *Plan → Approve → Code → Adversarial Verify → Pull Request*) into durable Temporal workflows that survive server restarts, quota pauses, and overnight schedules.

## Step types

Inside **{{ui:temporal.pipes.title}}** (`#/temporal/pipes`), each pipeline step can be:

- **Model step:** runs a prompt on any configured engine (Claude Code, Codex, ACP agents, or OpenCode) with an optional agent profile, waiting cleanly for spawned subagents and queuing automatically if a subscription hits a quota window.
- **Verify gate:** runs an independent CLI family in read-only mode against the diff (`block`, `approve` with up to 3 rework loops, or `report`).
- **Approval gate:** pauses the workflow until a human clicks Approve, Rework, or Reject on the [Attention Board](attention-board.md) or via [Telegram Bridge](telegram-and-notifications.md).
- **Command step:** executes an admin-allowlisted shell command or triggers a child Temporal workflow.
- **Pull Request step:** commits changes and opens a GitHub pull request with anti-loop guards.

![Temporal pipeline runs list and live step status](screenshot:desktop-light-temporal-runs)

## Schedules and `latest` version tracking

Open **{{ui:temporal.tab.schedules}}** (`#/temporal/schedules`) to run pipelines on a standard 5-field cron expression with explicit overlap and catch-up policies. Existing schedules can be edited in place and pinned either to a specific published version or to `latest` so they automatically pick up newly published pipeline revisions.

## Resume a failed run from any step

When a multi-step run fails on step 6, you do not need to pay for steps 1–5 again:

1. Open the run detail view and click **{{ui:temporal.rd.rs.title}}**.
2. Choose the step to resume from (defaults to the first failed step) and inspect the carried-over artifact preview.
3. Teleharness starts a resumed run carrying over all prior verified step outputs with a clear badge linking back to the source run.

![Resume run sheet showing carried-over steps and checkpoint selection](screenshot:desktop-light-temporal-resume-sheet)

## Command allowlist and External Temporal workflows (admin-only)

- **{{ui:temporal.tab.commands}}** (`#/temporal/commands`): manage the server's allowlisted command catalog (`data/temporal-commands.json`). Each entry is either an explicit `exec` binary + argv + working directory + role/user ACL + validated parameters, or a `temporal` child schedule/workflow trigger. Arbitrary shell strings are never allowed.
- **{{ui:temporal.tab.external}}** (`#/temporal/external`): inspect external Temporal workflows running on the configured server (status, input/result/failure, pending activities, event history) and send **Signal**, **Query**, **Reset** (to an event or `LastWorkflowTask`), **Cancel**, or **Terminate** directly from the portal.

## Minimal `.env` quickstart

```bash
TELEHARNESS_TEMPORAL_PIPELINES=1
TELEHARNESS_TEMPORAL_ADDRESS=127.0.0.1:7233          # or 127.0.0.1:17235 in Docker stack
TELEHARNESS_TEMPORAL_NAMESPACE=teleharness-production
TELEHARNESS_TEMPORAL_QUEUE=teleharness-prod-pipeline-v1
TELEHARNESS_TEMPORAL_MODELS=claude,codex,acp,opencode
# Use "none" for local mode without PostgreSQL (command/timer/approval/condition/artifact steps):
TELEHARNESS_TEMPORAL_LEDGER=postgres
# Semicolon-separated roots allowed for exec Command steps:
TELEHARNESS_TEMPORAL_COMMAND_ROOTS=/srv/projects
```

> [!TIP]
> For worker setup, PostgreSQL ledger configuration, and macOS/Linux deployment, read the full [Temporal Architecture Guide](../../temporal.md).
