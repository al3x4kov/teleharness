---
title: Inspect MCP, Skills, live turn plan, and Services in the Right Panel
nav: Skills & Right Panel
summary: Use the desktop chat right panel to filter connected MCP servers, inspect SKILL.md files, track live agent plans, and view project dev services.
who: Non-admin tenants only see allowed teleharness-* skills without host paths; admins see all project skills and Dev Services.
where: ["{{ui:common.chat}} | #/chat/:id"]
keywords: [right panel, skills, skill.md, plan, todo, mcp budget, dev services, sidebar]
related: [mcp-control-plane, workspaces, conversations, security-and-firewall]
---

On desktop viewports (`>= 1024 px`), every open chat displays a 300 px right panel (**{{ui:rightPanel.ariaWithPlan}}**) that updates live as the agent works. On mobile, the panel does not mount or issue idle requests.

## What appears in the Right Panel

- **Live search filter:** type into **{{ui:rightPanel.searchPlaceholder}}** to filter both MCP servers and Skills at once with `N/M` match counters.
- **{{ui:rightPanel.mcpTitle}} & {{ui:rightPanel.mcpBudget}}:** shows active MCP servers and the current token budget badge (`ok` / `warn` / `danger` using your configured threshold from [MCP Control Plane](mcp-control-plane.md)).
- **{{ui:rightPanel.skillsTitle}}:** lists discovered skills (collapsed to 5 rows with expand toggle). Click any skill to read its rendered `SKILL.md` in a modal (YAML frontmatter stripped).
- **{{ui:rightPanel.planTitle}}:** streams the agent's current checklist in real time across Claude Code (`TodoWrite`), OpenCode (`todo.updated`), and ACP (`plan` updates), showing {{ui:rightPanel.stepCompleted}}, {{ui:rightPanel.stepInProgress}}, and {{ui:rightPanel.stepPending}} steps.
- **{{ui:rightPanel.servicesTitle}}:** for administrators, shows live ports and debuggers detected for the chat's repository.

![Desktop chat right panel showing MCP servers, Skills, and live turn plan](screenshot:desktop-light-right-panel)

![Skill viewer modal displaying rendered SKILL.md instructions](screenshot:desktop-light-skill-modal)
