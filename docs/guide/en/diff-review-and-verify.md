---
title: Review diffs and run Adversarial Cross-Model Verification
nav: Diff Review & Verify
summary: Leave line-range inline comments on agent changes, send batched feedback back to the chat, and verify diffs with an independent CLI family.
where: ["{{ui:review.title}} | #/review/:id", "{{ui:nav.board}} | #/board/review"]
keywords: [diff, review, comments, inline, verify, adversarial, cross-model, verdict, accept, dismiss]
related: [attention-board, git-and-worktrees, openspec-workbench, temporal-pipelines]
---

Teleharness combines GitHub-style inline diff review with one-click **Adversarial Cross-Model Verification**, letting a second, independent CLI family audit the first agent's patch before you accept it.

## Inline diff review

1. Open an item from `#/board/review` or from a chat's changes card (`#/review/:id`).
2. Browse changed files with syntax-highlighted unified diffs and filter by file or status.
3. Click any line (or drag across a line range) to attach an inline comment.
4. Send all drafted comments back to the active chat in one structured prompt so the agent fixes every point in a single turn.
5. Once satisfied, click **Accept** to mark the review complete (or **Dismiss** if no review is needed).

![Inline diff review screen with file list and line-range comments](screenshot:desktop-light-review)

## Adversarial Cross-Model Verification

Click **Verify** inside a review to audit the diff with a **different** CLI family (for example, Codex or an ACP agent such as Antigravity or Copilot verifying a Claude Code patch, or Claude verifying an OpenCode patch):

1. Teleharness launches an ephemeral, read-only verifier session with no access to modify files.
2. You can optionally attach an OpenSpec change so the verifier checks acceptance criteria alongside code correctness and security.
3. The verifier returns a fail-closed structured verdict:
   - `pass` — no blocking issues found.
   - `fail` — concrete defects reported with file/line references.
   - `needs_human` — ambiguous requirement or insufficient evidence.
4. Convert any finding into an inline review comment with one click and send it back to the coding agent.

> [!TIP]
> You can also enforce Adversarial Cross-Model Verification automatically inside [Temporal pipelines](temporal-pipelines.md) using a `verify` step (`block`, `approve` with rework loop, or `report`).
