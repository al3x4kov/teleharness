---
title: Permission modes and Plan-First workflow
nav: Permissions & Plan-First
summary: Control whether agents ask before editing files or running commands, and review read-only plans before any code changes happen.
who: Anyone can choose Ask or Edits without asking; No questions is admin-only.
where: ["{{ui:chatMenu.actions > chatMenu.mode}} | #/chat/:id"]
keywords: [permissions, ask, edits, no questions, bypass, yolo, auto-approve, plan first, approval, read-only, questions]
related: [conversations, attention-board, telegram-and-notifications, security-and-firewall]
---

Teleharness gives you explicit control over how autonomously an agent acts in each chat, consistently enforced across Claude Code, Codex, OpenCode, and ACP.

## Three permission modes

Open the chat header {{ui:"⋯"}} menu → {{ui:chatMenu.mode}} to pick the mode applied from the next turn:

| Mode | Behavior |
| --- | --- |
| **{{ui:perm.ask.label}}** | {{ui:perm.ask.desc}} |
| **{{ui:perm.edits.label}}** | {{ui:perm.edits.desc}} |
| **{{ui:perm.full.label}}** | {{ui:perm.full.desc}} (admin-only). Overrides local engine prompts consistently across all four CLI families. |

When an agent needs approval or asks a clarifying question, an inline card appears in the chat, the conversation jumps to {{ui:board.sec.needs.title}} on the [Attention Board](attention-board.md), and optional Web Push or [Telegram Bridge](telegram-and-notifications.md) alerts notify you.

![Inline permission prompt waiting for approval](screenshot:phone-light-ask)

## Plan-First (read-only planning before edits)

Enable **{{ui:modelBar.planShort}}** when you want the agent to inspect the repository and propose a concrete plan before modifying a single file:

1. Toggle Plan-First on the chat before sending your task.
2. The agent runs in read-only exploration mode and produces a structured plan card marked **{{ui:plan.state.waiting}}**.
3. Choose one of four actions:
   - **{{ui:plan.approveRun}}** — approve the plan as written and start execution immediately.
   - **{{ui:plan.edit}}** — edit the plan text directly, then click **{{ui:plan.approveEdited}}**.
   - **{{ui:plan.revise}}** — give feedback and ask for a revised plan.
   - **{{ui:plan.reject}}** — cancel without touching the repository.

![Read-only Plan-First approval card in a chat](screenshot:phone-light-plan)
