---
title: Обзор интерфейса
nav: Обзор интерфейса
summary: Как устроен экран Teleharness: боковое меню, чат, правая панель, основные разделы, темы и 11 языков с поддержкой RTL.
where: ["{{ui:common.chats}} | #/", "{{ui:common.settings > settings.section.appearance}} | #/settings/appearance", "{{ui:common.settings > settings.language}} | #/settings/language"]
keywords: [интерфейс, навигация, сайдбар, тема, тёмная тема, языки, локализация, rtl, арабский]
related: [getting-started, conversations, skills-and-right-panel, mobile-and-pwa]
source: e5dc5170fec8
---

Teleharness использует единый адаптивный интерфейс для десктопа и смартфона. На широких экранах (`>= 1024 px`) боковое меню и правая панель чата отображаются рядом с перепиской; на узких экранах они сворачиваются в шторки и выезжающие панели.

## Основные экраны

Все разделы открываются из левого бокового меню:

- **{{ui:common.chats}}** (`#/`): список диалогов с полнотекстовым поиском, бейджами движков и индикаторами ожидания ответа.
- **{{ui:nav.board}}** (`#/board`): Доска внимания с группами *Ждёт вас*, *В работе*, *Готово* и *Ошибки*, а также очередью ревью.
- **{{ui:common.projects}}** (`#/projects`): мульти-репозиторные рабочие пространства с ветками Git, счётчиками OpenSpec и Dev Services.
- **{{ui:worktree.view.title}}** (`#/worktrees`): изолированные Git worktrees по проектам.
- **OpenSpec** (`#/specs`): изменения спецификаций, канонические спеки и чек-листы задач.
- **{{ui:nav.temporal}}** (`#/temporal`): долгоживущие пайплайны, запуски, расписания и триггеры GitHub.
- **{{ui:chatMenu.terminal}}** (`#/terminal`): веб-терминал PTY (только для администратора).
- **{{ui:common.settings}}** (`#/settings`): модели, системный промпт, голос, оформление, язык, телефон, MCP, подписки, расходы, безопасность, Telegram и администрирование.

![Десктопный интерфейс с боковым меню и списком недавних чатов](screenshot:desktop-light-drawer-1440)

## Тема и оформление

Откройте {{ui:common.settings > settings.section.appearance}} (`#/settings/appearance`), чтобы настроить:

- **{{ui:settings.theme}}**: {{ui:settings.theme.system}}, {{ui:settings.theme.light}} или {{ui:settings.theme.dark}}.
- **{{ui:settings.exec.title}}**: уровень детализации шагов инструментов внутри ходов агента.

## 11 языков интерфейса и арабский RTL

Откройте {{ui:common.settings > settings.language}} (`#/settings/language`), чтобы сменить язык интерфейса. Доступно 11 полных локалей (`en` по умолчанию, `ru`, `zh-CN`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `hi` и `ar` с автоматической раскладкой справа налево). Выбор синхронизируется в профиле пользователя между устройствами.

![Выбор языка среди 11 локалей интерфейса](screenshot:desktop-light-language)

![Интерфейс Teleharness в режиме RTL на арабском языке](screenshot:desktop-light-rtl-ar)
