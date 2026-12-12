---
title: Track specifications in OpenSpec Workbench
nav: OpenSpec Workbench
summary: Browse active OpenSpec changes, canonical specs, and archives across repositories, toggle tasks.md checkboxes, detect drift, and inspect Beads.
where: ["{{ui:\"OpenSpec\"}} | #/specs"]
keywords: [openspec, specs, changes, tasks, archive, drift, beads, spec-driven]
related: [workspaces, diff-review-and-verify, temporal-pipelines]
---

If your repositories use spec-driven development with `openspec/` (and optionally `.beads/`), **OpenSpec Workbench** (`#/specs`) turns those Markdown files into an interactive board without leaving Teleharness.

## Browse changes, canonical specs, and archive

1. Open `#/specs` from the navigation drawer or from a project card in {{ui:common.projects}}.
2. Use the project picker to switch between any discovered repository that contains an `openspec/` folder.
3. Switch between three tabs:
   - **{{ui:specs.tabs.changes}}** — active proposals (`proposal.md`, `design.md`, `tasks.md`, and delta specs) with progress bars and drift indicators.
   - **{{ui:specs.tabs.canonical}}** — merged capability specs under `openspec/specs/` describing current system behavior.
   - **{{ui:specs.tabs.archive}}** — completed and archived changes for historical lookup.

![OpenSpec Workbench showing active changes, progress, and task checklists](screenshot:desktop-light-specs)

## Check off tasks and archive changes

- Toggle individual checkboxes in `tasks.md` directly from the UI; Teleharness writes the updated Markdown atomically back to disk.
- Launch a chat or run [Adversarial Cross-Model Verification](diff-review-and-verify.md) directly against an active change's acceptance criteria.
- When all tasks are complete, move the change into the archive (**{{ui:specs.archive.title}}**) from the workbench.
