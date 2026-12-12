---
title: Triage work on the Attention Board
nav: Attention Board
summary: See every agent session and pipeline run grouped by what needs your attention right now, with a slide-over preview pane and review queue.
where: ["{{ui:nav.board}} | #/board", "{{ui:nav.board}} | #/board/review"]
keywords: [board, attention, triage, waiting, working, done, failed, snooze, preview pane, review queue]
related: [diff-review-and-verify, plan-first-and-permissions, temporal-pipelines, telegram-and-notifications]
---

When several coding agents run in parallel across repositories, the **{{ui:board.title}}** replaces hunting through tabs with a single triage screen sorted by urgency.

## Attention groups

Open {{ui:nav.board}} (`#/board`). Sessions and Temporal pipeline runs are grouped automatically:

- **{{ui:board.sec.needs.title}}** — agents waiting for a permission approval, an answer to a clarifying question, or a Plan-First decision.
- **{{ui:board.sec.working.title}}** — active turns streaming right now, with a one-tap **Stop** control.
- **{{ui:board.sec.done.title}}** — finished turns you have not opened yet (plus a **{{ui:board.away.label}}** summary when you return).
- **{{ui:board.sec.failed.title}}** — turns or pipeline runs that errored, hit a limit, or were stopped.
- **{{ui:board.sec.snoozed.title}}** — items you deferred for later so they stay out of your way.

![Attention Board with grouped sessions and side preview pane](screenshot:desktop-light-board)

## Slide-over preview pane

On viewports `>= 768 px`, clicking a card opens a slide-over preview pane alongside the board so you can read the latest message, inspect the pending approval, or jump straight into the full chat without losing your place in the list.

## Needs review tab

Switch to `#/board/review` to see every chat whose repository or worktree has unreviewed file changes, then open any item in [Diff Review and Verification](diff-review-and-verify.md).
