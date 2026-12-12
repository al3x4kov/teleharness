---
title: Начало работы с Teleharness
nav: Первые шаги
summary: От нуля до первого чата с локальным агентным CLI за пару минут — или мгновенное браузерное демо без установки.
where: ["{{ui:common.chats}} | #/", "{{ui:common.projects}} | #/projects", "{{ui:common.settings}} | #/settings"]
keywords: [быстрый старт, первый запуск, демо, npx, токен входа, первый чат]
related: [installation, interface-tour, engines-and-models, mobile-and-pwa]
source: 01a6fb134114
---

Teleharness запускает реальные локальные CLI-агенты на вашей машине — Claude Code, OpenAI Codex, ACP-агенты (Google Antigravity, GitHub Copilot CLI и др.) и OpenCode — и объединяет их в одном self-hosted веб-интерфейсе на тех подписках, которые у вас уже оплачены.

## 1. Попробуйте браузерное демо (0 секунд)

Откройте [Живое демо в браузере](https://al3x4kov.github.io/teleharness/demo/?lang=ru), чтобы покликать синтетические чаты, мульти-репозиторные проекты, Доску внимания, Diff Review, Worktrees, MCP Control Plane, Skill Firewall и пайплайны Temporal без установки.

Чтобы запустить то же демо локально на порту `4180`:

```bash
npx teleharness --demo
```

Откройте `http://127.0.0.1:4180/teleharness/` и войдите с токеном `demo-demo-demo-demo`.

## 2. Запустите на своей машине

Установите Node.js `>= 22` (для встроенного поиска SQLite FTS5 рекомендуется `22.5+`) и хотя бы один движок CLI (`claude`, `codex`, `opencode` или ACP-агента из `#/settings/acp`), затем выполните:

```bash
npx teleharness
```

Teleharness проверит окружение, создаст каталог состояния `~/.teleharness`, найдёт установленные CLI и при первом запуске выведет в консоль сгенерированный токен администратора (он также сохраняется в `~/.teleharness/data/admin-token.txt`). Откройте `http://127.0.0.1:4180/teleharness/` и введите токен на экране {{ui:login.title}}.

> [!TIP]
> Для постоянного self-hosted развёртывания с systemd, macOS launchd, Docker Compose, пайплайнами Temporal и локальным CPU-голосом перейдите к [Установке Teleharness](installation.md).

## 3. Выберите проект и отправьте первый запрос

1. Откройте {{ui:common.projects}} (`#/projects`) или создайте новый чат с экрана {{ui:common.chats}} (`#/`).
2. Выберите репозиторий или рабочий каталог. Teleharness автоматически находит Git- и OpenSpec-репозитории в заданных корнях.
3. Под полем ввода выберите модель (она определяет CLI-движок) и при необходимости профиль агента.
4. Введите запрос и нажмите <kbd>Enter</kbd> (или кнопку {{ui:composer.send}}). Шаги инструментов, правки файлов и карточки субагентов стримятся в реальном времени.

![Рабочая область чата Teleharness с Claude Code в тёмной теме](screenshot:desktop-dark-claude)

## 4. Что настроить дальше

- **Подключите остальные CLI:** настройте Codex, OpenCode 2.x и ACP-агентов в разделе [Движки и модели](engines-and-models.md).
- **Управляйте правами и контекстом:** откройте меню {{ui:"⋯"}} в шапке чата для переключения {{ui:chatMenu.mode}}, {{ui:chatMenu.effort}}, {{ui:chatMenu.context}} и {{ui:chatMenu.mcp}} — подробнее в [Чатах и управлении диалогом](conversations.md).
- **Подключите телефон:** отсканируйте QR-код для входа с iOS или Android — см. [Мобильный веб и PWA](mobile-and-pwa.md).
