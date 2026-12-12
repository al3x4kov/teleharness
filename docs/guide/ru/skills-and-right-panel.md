---
title: Правая панель чата: MCP, навыки, план хода и сервисы
nav: Навыки и правая панель
summary: Используйте правую панель чата на десктопе для поиска по MCP и Skills, просмотра SKILL.md, отслеживания живого плана хода и локальных сервисов.
who: Не-администраторы видят только разрешённые навыки teleharness-* без раскрытия путей хоста; администратор видит все навыки проекта и Dev Services.
where: ["{{ui:common.chat}} | #/chat/:id"]
keywords: [правая панель, навыки, skills, skill.md, план, todo, бюджет mcp, сервисы]
related: [mcp-control-plane, workspaces, conversations, security-and-firewall]
source: d10cd6c68191
---

На десктопе (`>= 1024 px`) справа от открытого чата отображается панель шириной 300 px (**{{ui:rightPanel.ariaWithPlan}}**), которая обновляется в реальном времени по ходу работы агента. На телефонах панель не монтируется и не создаёт лишних запросов.

## Что отображается в правой панели

- **Живой поиск:** введите запрос в **{{ui:rightPanel.searchPlaceholder}}**, чтобы одновременно отфильтровать MCP-серверы и навыки со счётчиками `N/M`.
- **{{ui:rightPanel.mcpTitle}} и {{ui:rightPanel.mcpBudget}}:** подключённые серверы и индикатор бюджета токенов (`ok` / `warn` / `danger` по порогу из [MCP Control Plane](mcp-control-plane.md)).
- **{{ui:rightPanel.skillsTitle}}:** список доступных навыков (первые 5 строк + разворачивание). Клик по навыку открывает отрендеренный `SKILL.md` в модальном окне без YAML frontmatter.
- **{{ui:rightPanel.planTitle}}:** живой чек-лист текущего хода агента для Claude Code (`TodoWrite`), OpenCode (`todo.updated`) и ACP (`plan`) со статусами {{ui:rightPanel.stepCompleted}}, {{ui:rightPanel.stepInProgress}} и {{ui:rightPanel.stepPending}}.
- **{{ui:rightPanel.servicesTitle}}:** для администраторов — живые порты и дебаггеры, найденные в репозитории чата.

![Правая панель чата на десктопе с MCP, навыками и живым планом хода](screenshot:desktop-light-right-panel)

![Модальное окно просмотра содержимого SKILL.md](screenshot:desktop-light-skill-modal)
