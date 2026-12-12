---
title: Navigate the interface
nav: Interface tour
summary: Learn the layout of Teleharness — sidebar drawer, chat workspace, right panel, top-level views, themes, and 11 UI languages with Arabic RTL.
where: ["{{ui:common.chats}} | #/", "{{ui:common.settings > settings.section.appearance}} | #/settings/appearance", "{{ui:common.settings > settings.language}} | #/settings/language"]
keywords: [layout, drawer, navigation, sidebar, theme, dark mode, languages, i18n, rtl, arabic]
related: [getting-started, conversations, skills-and-right-panel, mobile-and-pwa]
---

Teleharness uses one responsive interface across desktop browsers and mobile phones. On wide screens (`>= 1024 px`), the navigation drawer and the chat right panel sit alongside the conversation; on narrower viewports, they fold into slide-over drawers and sheets.

## Main screens

Every screen is reachable from the left navigation drawer:

- **{{ui:common.chats}}** (`#/`): home list of conversations with full-text search, engine badges, and waiting indicators.
- **{{ui:nav.board}}** (`#/board`): Attention Board grouping all chats and runs into *Waiting*, *Working*, *Done*, and *Failed*, plus the review queue.
- **{{ui:common.projects}}** (`#/projects`): Multi-Repo Coding Workspaces with Git branches, OpenSpec counts, and Dev Services.
- **{{ui:worktree.view.title}}** (`#/worktrees`): isolated Git worktrees across repositories.
- **OpenSpec** (`#/specs`): spec changes, canonical specs, and task checklists.
- **{{ui:nav.temporal}}** (`#/temporal`): durable multi-step pipelines, runs, schedules, and GitHub triggers.
- **{{ui:chatMenu.terminal}}** (`#/terminal`): admin-only Web PTY shell.
- **{{ui:common.settings}}** (`#/settings`): models, system prompt, voice, appearance, language, phone pairing, MCP, subscriptions, costs, security, Telegram, and admin tools.

![Desktop workspace showing navigation drawer, recent chats, and quick access](screenshot:desktop-light-drawer-1440)

## Theme and appearance

Open {{ui:common.settings > settings.section.appearance}} (`#/settings/appearance`) to choose:

- **{{ui:settings.theme}}**: {{ui:settings.theme.system}}, {{ui:settings.theme.light}}, or {{ui:settings.theme.dark}}.
- **{{ui:settings.exec.title}}**: control how detailed tool-call steps appear inside chat turns.

## 11 UI languages and Arabic RTL

Open {{ui:common.settings > settings.language}} (`#/settings/language`) to switch the interface language. Teleharness ships with 11 complete locales (`en` default, `ru`, `zh-CN`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `hi`, and `ar` with automatic right-to-left layout). Your choice syncs to your account across devices.

![Language picker with 11 UI locales](screenshot:desktop-light-language)

![Arabic RTL interface layout](screenshot:desktop-light-rtl-ar)
