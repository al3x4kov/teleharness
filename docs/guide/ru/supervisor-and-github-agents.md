---
title: Самовосстановление Supervisor и фоновые агенты GitHub
nav: Supervisor и GitHub-агенты
summary: Автоматическая диагностика и перезапуск упавших пайплайнов через Supervisor Agent, а также запуск фоновых пайплайнов по задачам и CI из GitHub.
who: Подключение GitHub выполняется на пользователя; глобальные лимиты и политика использования Claude в фоне — только для администратора.
where: ["{{ui:common.settings > settings.section.github}} | #/settings/github", "{{ui:common.settings > settings.section.background}} | #/settings/background", "{{ui:nav.temporal}} | #/temporal/triggers"]
keywords: [supervisor, супервизор, самовосстановление, github, фоновые агенты, webhooks, issues, ci, триггеры, taint mode, pull request]
related: [temporal-pipelines, security-and-firewall, telegram-and-notifications]
source: 44940547551d
---

Teleharness умеет поддерживать автономную работу без ручного присмотра: выделенный **Supervisor Agent** лечит сбои пайплайнов, а **фоновые агенты GitHub** реагируют на issues, метки и упавший CI.

## Самовосстанавливающийся Pipeline Supervisor

Включите опциональный **Supervisor** (`TeleharnessPipelineSupervisorV1`) при запуске пайплайна Temporal:

- **Нулевой расход токенов в норме:** пока шаги проходят успешно, Supervisor не тратит квоту моделей.
- **Автоматическая диагностика и возобновление:** при `FAILED` или `TIMED_OUT` Supervisor открывает изолированный лечебный чат, находит и исправляет причину и продолжает пайплайн с упавшего шага.
- **Контролируемые рамки:** от `1` до `5` попыток с защитой от рекурсии и кнопкой мгновенной остановки; при исчерпании попыток следует эскалация на [Доску внимания](attention-board.md), в Web Push и [Telegram-мост](telegram-and-notifications.md).

## Фоновые агенты GitHub

1. Подключите аккаунт GitHub (PAT) в {{ui:common.settings > settings.section.github}} (`#/settings/github`). Для GitHub Enterprise Server переопределите адрес API в `.env` переменной `TELEHARNESS_GITHUB_API=https://ghe.example.com/api/v3` (по умолчанию `https://api.github.com`).
2. Задайте часовые/дневные лимиты, размер очереди и политику фонового Claude в {{ui:common.settings > settings.section.background}} (`#/settings/background`).
3. Создайте триггеры в **{{ui:nav.temporal}} → {{ui:temporal.tab.triggers}}** (`#/temporal/triggers`), чтобы запускать пайплайн по метке issue, комментарию в PR или падению CI.

![Экран настройки GitHub-триггеров в Temporal](screenshot:desktop-light-temporal-triggers)

> [!WARNING]
> **Режим Taint Mode:** внешние данные из GitHub (текст issues, комментариев и PR) автоматически помечаются как **tainted** и проверяются [Firewall навыков и MCP](security-and-firewall.md). Перед выполнением шагов `command` и `pull_request` в таких запусках обязательно требуется подтверждение человека.
