---
title: Work with Git branches and isolated Worktrees
nav: Git & Worktrees
summary: Inspect diffs, switch or create branches, commit and push from the browser, and isolate parallel agent chats in separate Git worktrees.
where: ["{{ui:chatMenu.git}} | #/git", "{{ui:worktree.view.title}} | #/worktrees", "{{ui:common.settings > settings.section.git}} | #/settings/git"]
keywords: [git, branches, commit, push, fetch, worktrees, parallel, conflict, dry-run, merge]
related: [workspaces, diff-review-and-verify, conversations]
---

Teleharness provides a dedicated Git view for every project and chat, plus first-class **Git Worktrees** so multiple agents can edit the same repository simultaneously without overwriting each other's files.

## Multi-branch Git view

Open {{ui:chatMenu.git}} from a chat header {{ui:"⋯"}} menu (`#/git/:id`) or from {{ui:common.projects}} (`#/git?directory=...`):

- View working-tree status, staged and unstaged diffs, and recent commit log.
- Run `fetch`, switch branches, or create a new branch without leaving the browser.
- Stage files, generate an AI commit message suggestion (or write your own), commit, and push (with clear warnings if `origin` has new commits).

## Git settings and AI commit messages

Open {{ui:common.settings > settings.section.git}} (`#/settings/git`) to configure per-user commit defaults:

- **{{ui:git.set.author}}:** personal name and e-mail used for every commit created from the portal.
- **{{ui:git.commitMessage}} language:** choose **{{ui:git.set.langUi}}** or **{{ui:git.set.langEn}}**. Suggestions run in a short separate request without polluting chat history; optionally pin a fast model in `.env` via `TELEHARNESS_COMMIT_MODEL=provider/model`.
- **{{ui:git.set.defaultFiles}}:** pre-tick modified tracked files while leaving untracked files unchecked.
- **{{ui:git.set.pushAdmin}}:** administrators can toggle **{{ui:git.set.pushAllow}}** to enable or lock down server-side `git push`.

## Isolate parallel chats with Git Worktrees

When you want two or more agents to work on separate features in the same repository at the same time:

1. When starting a new chat (or from {{ui:worktree.view.title}} at `#/worktrees`), enable **{{ui:worktree.chip.label}}**.
2. Teleharness creates a dedicated branch and sibling folder for that chat.
3. On {{ui:worktree.view.title}} (`#/worktrees`), monitor every active worktree, spot **file-overlap warnings** when two branches touch the same file, run a **dry-run conflict check** before merging, merge or delete finished worktrees, or click **Continue in this worktree** to open a new chat inside an existing checkout.

![Git Worktrees screen showing parallel isolated branches and overlap checks](screenshot:desktop-light-worktrees)
