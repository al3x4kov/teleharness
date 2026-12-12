---
title: Перенос диалога между CLI (Relay и Auto-Relay)
nav: Перенос между CLI
summary: Переводите незавершённый чат на другой CLI-движок вручную или автоматически при исчерпании лимита подписки Claude, Codex или OpenCode.
where: ["{{ui:chatMenu.actions > relay.title}} | #/chat/:id", "{{ui:common.settings > settings.section.models}} | #/settings/models"]
keywords: [relay, auto-relay, перенос, квота, лимит, 429, резервная модель, cooldown, смена движка]
related: [engines-and-models, conversations, voice-and-memory, costs-and-subscriptions]
source: e4f58471a411
---

Если подписка Claude Code или Codex упёрлась в лимит посреди задачи — или вы хотите передать диалог другому семейству моделей — Cross-CLI Relay продолжает тот же разговор в той же папке проекта без потери контекста.

## Ручной перенос чата

1. Откройте меню шапки {{ui:"⋯"}} и выберите **{{ui:relay.title}}** (или нажмите кнопку на баннере, если ход только что остановился из-за лимита).
2. Выберите целевой движок и модель (например с Claude Code на Codex, Antigravity/Copilot ACP или OpenCode).
3. Teleharness сформирует сжатую сводку хода работы со ссылкой на полный журнал переписки и продолжит диалог в том же каталоге (или активном worktree).

![Перенос активного диалога на другой CLI-движок через Cross-CLI Relay](screenshot:desktop-light-relay)

## Автоматический Relay при исчерпании квоты

Откройте {{ui:common.settings > settings.section.models}} (`#/settings/models`) и настройте **{{ui:autoRelay.title}}**:

1. Включите Auto-Relay и задайте упорядоченный список до 3 резервных моделей ({{ui:autoRelay.pickTitle}}).
2. Когда ход останавливается из-за лимита подписки или `429`, Teleharness переводит исчерпанный провайдер в cooldown и автоматически переносит ход на следующую доступную модель.
3. Встроенная защита от циклов разрешает не более одного автоматического переноса за цикл хода (чистая остановка, если резервный провайдер тоже исчерпан; пауза перед переносом задаётся через `TELEHARNESS_AUTO_RELAY_DELAY_MS`).

> [!TIP]
> Если включён [активный кэш Obsidian](voice-and-memory.md) (`TELEHARNESS_KB_ROOT`), каждый чат ведёт полный журнал ходов в `journal/`. Новый движок при переносе может прочитать любую деталь прошлых шагов. Технические детали — в [Cross-CLI Handoff](../../cross-cli-handoff.md).
