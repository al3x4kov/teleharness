---
title: Подключение CLI-движков и выбор моделей
nav: Движки и модели
summary: Настройка Claude Code, OpenAI Codex, OpenCode 2.x и ACP-агентов (Google Antigravity, GitHub Copilot, кастомные) и выбор моделей по умолчанию.
who: Модель и агента по умолчанию выбирает каждый пользователь; добавление ACP-агентов доступно только администратору.
where: ["{{ui:common.settings > settings.section.models}} | #/settings/models", "{{ui:common.settings > settings.section.acp}} | #/settings/acp", "{{ui:common.settings > settings.section.prompt}} | #/settings/prompt"]
keywords: [claude code, codex, opencode, antigravity, copilot, gemini, acp, oauth, каталог, модели, агенты, подписка, системный промпт]
related: [getting-started, conversations, cross-cli-relay, costs-and-subscriptions]
source: 2f8f752d8f0a
---

Teleharness запускает официальные локальные CLI-бинарники на вашем хосте, сохраняя их авторизацию, навыки, MCP-серверы, хуки и файлы проектов. Для старта достаточно одного движка, но в одном рабочем пространстве можно свободно сочетать все четыре семейства.

## Поддерживаемые семейства движков

| Семейство | Как подключается Teleharness | Типовая подписка |
| --- | --- | --- |
| **Claude Code** (`claude` 2.x) | Дочерний процесс + stream-JSON + мост разрешений | Claude Pro / Max (`claude setup-token` или `claude login`) |
| **OpenAI Codex** (`codex` 0.169+) | JSON-RPC адаптер (`codex-shim.mjs`) | ChatGPT Plus / Pro (`codex login`) |
| **OpenCode** (`opencode` 2.x) | HTTP + SSE v2 адаптер (`TELEHARNESS_OC_API=v2`) | Любой провайдер OpenCode (z.ai, Anthropic, OpenAI, локальные) |
| **Агенты ACP** | Agent Client Protocol (Google Antigravity, GitHub Copilot CLI, каталог ACP) | Google / GitHub Copilot / кастомные провайдеры |

![Чат с OpenAI Codex в светлой теме](screenshot:desktop-light-codex)

## Настройка ACP-агентов и встроенный OAuth-вход

1. Откройте {{ui:common.settings > settings.section.acp}} (`#/settings/acp`).
2. Нажмите **{{ui:acp.catalog.toggle}}**, чтобы искать и устанавливать проверенных ACP-агентов с фиксированными версиями прямо из веб-интерфейса (переменная `TELEHARNESS_ACP=off` полностью отключает интеграцию ACP).
3. Для установленных агентов со встроенным мастером входа — **Google Antigravity** и **GitHub Copilot CLI** — вверху `#/settings/acp` появляются интерактивные карточки OAuth/device-авторизации прямо в браузере.
4. После входа модели ACP-агента автоматически появятся в пикере моделей рядом с Claude, Codex и OpenCode.

![Экран настройки ACP-агентов](screenshot:phone-light-acp)

## Модель по умолчанию и системный промпт

- В {{ui:common.settings > settings.section.models}} (`#/settings/models`) задаётся модель и агент для новых чатов; кнопка {{ui:pickers.refresh}} подтягивает обновлённый каталог провайдеров OpenCode.
- В {{ui:common.settings > settings.section.prompt}} (`#/settings/prompt`) можно сохранить личный {{ui:sysprompt.title}}, добавляемый в новые диалоги.

> [!TIP]
> Внутри чата под полем ввода расположены две компактные пилюли — выбор **Модели** и **Агента**. Чтобы перенести уже идущий диалог на другой CLI-движок, используйте [Перенос между CLI](cross-cli-relay.md).
