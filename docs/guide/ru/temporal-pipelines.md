---
title: Долгоживущие пайплайны Temporal и возобновление с шага
nav: Пайплайны Temporal
summary: Собирайте цепочки из Claude, Codex, ACP-агентов, OpenCode, allowlist-команд, Verify-гейтов и человеческих одобрений, переживающие перезапуски.
who: Создание и запуск пайплайнов регулируется правами пользователя; реестр allowlist-команд и внешние workflow доступны только администратору.
where: ["{{ui:nav.temporal}} | #/temporal", "{{ui:nav.temporal > temporal.tab.schedules}} | #/temporal/schedules", "{{ui:nav.temporal > temporal.tab.commands}} | #/temporal/commands", "{{ui:nav.temporal > temporal.tab.external}} | #/temporal/external"]
keywords: [temporal, пайплайны, workflow, расписание, расписания, cron, возобновление, чекпоинт, verify, одобрение, rework, команды, allowlist, внешние, signal, query, reset]
related: [supervisor-and-github-agents, diff-review-and-verify, attention-board, telegram-and-notifications]
source: 974a5cf9d774
---

Опциональные пайплайны **{{ui:nav.temporal}}** превращают многошаговую работу агентов (например *План → Одобрение → Код → Кросс-модельная верификация → Pull Request*) в надёжные workflow, которые переживают перезапуски сервера, паузы по квотам и ночные расписания.

## Типы шагов

В разделе **{{ui:temporal.pipes.title}}** (`#/temporal/pipes`) доступны шаги:

- **Шаг модели:** выполняет промпт на любом движке (Claude Code, Codex, ACP-агенты или OpenCode) с опциональным выбором агента, корректно дожидается субагентов и ставится в очередь при исчерпании окна квоты.
- **Verify-гейт:** запускает независимое семейство CLI в read-only режиме для проверки диффа (`block`, `approve` с циклом доработок до 3 кругов или `report`).
- **Гейт одобрения:** ставит пайплайн на паузу до решения человека (Одобрить / На доработку / Отклонить) на [Доске внимания](attention-board.md) или в [Telegram-мосте](telegram-and-notifications.md).
- **Шаг команды:** запускает команду из админского allowlist или вложенный workflow Temporal.
- **Шаг Pull Request:** коммитит изменения и открывает PR на GitHub с защитой от петель.

![Список запусков пайплайнов Temporal и статусы шагов](screenshot:desktop-light-temporal-runs)

## Расписания и отслеживание `latest`

Откройте **{{ui:temporal.tab.schedules}}** (`#/temporal/schedules`), чтобы запускать пайплайны по cron-расписанию с политиками перекрытия и пропусков. Существующие расписания можно редактировать и привязывать как к фиксированной версии, так и к `latest`, чтобы автоматически подхватывать новые публикации пайплайна.

## Возобновление запуска с любого шага

Если длинный пайплайн упал на 6-м шаге, шаги 1–5 не нужно гонять заново:

1. Откройте карточку запуска и нажмите **{{ui:temporal.rd.rs.title}}**.
2. Выберите шаг для продолжения (по умолчанию первый упавший) и проверьте предпросмотр переносимых артефактов.
3. Teleharness запустит продолженный прогон с переносом результатов предыдущих шагов и ссылкой на исходный запуск.

![Шторка возобновления запуска Temporal с выбором шага и переносом результатов](screenshot:desktop-light-temporal-resume-sheet)

## Каталог команд и внешние Temporal workflow (только администратор)

- **{{ui:temporal.tab.commands}}** (`#/temporal/commands`): управление серверным allowlist-реестром команд (`data/temporal-commands.json`). Каждая запись — это либо явный бинарник `exec` с фиксированным `argv`, рабочей папкой, ACL по ролям/пользователям и проверкой параметров, либо запуск дочернего расписания/workflow Temporal. Произвольные shell-строки не допускаются.
- **{{ui:temporal.tab.external}}** (`#/temporal/external`): просмотр внешних Temporal workflow (статус, вход/результат/ошибка, pending activities, история событий) и отправка действий **Signal**, **Query**, **Reset** (к событию или `LastWorkflowTask`), **Cancel** и **Terminate** прямо из портала.

## Минимальный `.env` для запуска

```bash
TELEHARNESS_TEMPORAL_PIPELINES=1
TELEHARNESS_TEMPORAL_ADDRESS=127.0.0.1:7233          # или 127.0.0.1:17235 в Docker-стеке
TELEHARNESS_TEMPORAL_NAMESPACE=teleharness-production
TELEHARNESS_TEMPORAL_QUEUE=teleharness-prod-pipeline-v1
TELEHARNESS_TEMPORAL_MODELS=claude,codex,acp,opencode
# Укажите "none" для локального режима без PostgreSQL (шаги command/timer/approval/condition/artifact):
TELEHARNESS_TEMPORAL_LEDGER=postgres
# Разрешённые корневые папки для exec-команд (через точку с запятой):
TELEHARNESS_TEMPORAL_COMMAND_ROOTS=/srv/projects
```

> [!TIP]
> Инструкция по настройке воркера, PostgreSQL ledger и запуску на Linux/macOS — в [документации Temporal](../../temporal.md).
