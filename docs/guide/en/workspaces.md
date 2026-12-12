---
title: Multi-Repo Coding Workspaces and Dev Services Radar
nav: Workspaces & Services
summary: Auto-discover Git and OpenSpec repositories across stacks, manage scan roots, and inspect running dev servers and debuggers with SSH tunnel snippets.
who: Anyone browses allowed repositories; managing scan roots and viewing Dev Services Radar require admin access.
where: ["{{ui:common.projects}} | #/projects", "{{ui:common.settings > settings.section.workspaces}} | #/settings/workspaces"]
keywords: [workspaces, projects, multi-repo, roots, dev services, radar, debugger, ports, ssh tunnel, docker, ide attach]
related: [git-and-worktrees, openspec-workbench, skills-and-right-panel, getting-started]
---

Teleharness's server-side Workspace Registry discovers repositories across your machine so you can launch chats, check branches, inspect OpenSpec progress, and monitor running local dev servers from one place.

## Configure workspace roots

1. Open {{ui:common.settings > settings.section.workspaces}} (`#/settings/workspaces`).
2. Add one or more root folders containing your repositories (or set `TELEHARNESS_FILE_ROOTS`).
3. Teleharness scans for `.git`, `openspec/`, `package.json`, `pyproject.toml`, `go.mod`, `pom.xml`, `Cargo.toml`, and Docker manifests, detects stacks automatically, and disambiguates duplicate folder names using parent segments.

![Multi-Repo Coding Workspaces view](screenshot:desktop-light-workspaces)

## Work across repositories

On {{ui:common.projects}} (`#/projects`), each repository card shows its stack badges, active Git branch, dirty/ahead/behind counters, OpenSpec summary, and quick links to start a chat, open **{{ui:chatMenu.git}}**, open **{{ui:worktree.view.title}}**, or jump to **OpenSpec**.

## Dev Services and Debugger Radar

For administrators, Teleharness automatically discovers running local dev servers, Docker containers, and language debuggers (Node inspector, Python `debugpy`, Go `dlv`, LLDB/GDB) associated with each repository, plus custom entries declared in `.teleharness/services.json`.

- View live ports and debugger endpoints inside the project view and the chat right panel (**{{ui:rightPanel.servicesTitle}}**).
- Copy one-click `ssh -L` port-forwarding commands and VS Code / JetBrains IDE attach configurations directly from the card.

![Dev Services and Debugger Radar showing live ports and IDE attach snippets](screenshot:desktop-light-dev-services)
