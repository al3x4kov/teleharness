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

On {{ui:common.projects}} (`#/projects`), each repository card shows its stack badges, active Git branch, dirty/ahead/behind counters, OpenSpec summary, and quick links to start a chat, open **{{ui:chatMenu.git}}**, open **{{ui:worktree.view.title}}**, or jump to **OpenSpec**. Opening a project view also displays a per-project token & API-equivalent cost summary alongside its chats.

## Dev Services and Debugger Radar

For administrators, Teleharness automatically discovers running local dev servers, Docker containers, and language debuggers (Node inspector, Python `debugpy`, Go `dlv`, LLDB/GDB, Rust `codelldb`/`tokio-console`) associated with each repository, plus custom entries declared in `.teleharness/services.json`.

- View live ports and debugger endpoints inside the project view and the chat right panel (**{{ui:rightPanel.servicesTitle}}**).
- Copy one-click `ssh -L` port-forwarding commands and VS Code / JetBrains IDE attach configurations directly from the card.

![Dev Services and Debugger Radar showing live ports and IDE attach snippets](screenshot:desktop-light-dev-services)

### Optional `.teleharness/services.json` manifest

To advertise stopped services, custom descriptions, or debugger ports that aren't auto-detected, add `.teleharness/services.json` (max `64 KB`, up to `64` entries) at the repository root:

```json
{
  "services": [
    {
      "name": "API server",
      "port": 8080,
      "stack": "node",
      "url": "http://127.0.0.1:8080/health",
      "command": "npm run dev",
      "description": "Local backend with hot reload"
    },
    {
      "name": "Rust debugger",
      "port": 6669,
      "kind": "debugger",
      "stack": "rust",
      "tool": "tokio-console"
    }
  ]
}
```

Required fields are `name` and `port` (`1–65535`); `kind` (`"service"` or `"debugger"`), `stack`, `tool`, `label`, `url`, `command`, and `description` are optional. Secrets in `url`/`command`/`description` are redacted automatically.
