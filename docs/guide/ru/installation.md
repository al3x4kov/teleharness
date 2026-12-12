---
title: Установка Teleharness
nav: Установка
summary: Запуск через npx, сборка из исходников на Linux, macOS и Windows или полный self-hosted стек через Docker Compose.
where: ["{{ui:common.settings > settings.section.about}} | #/settings/about"]
keywords: [установка, docker, compose, исходники, linux, macos, windows, systemd, launchd, env]
related: [getting-started, engines-and-models, mobile-and-pwa, troubleshooting]
source: cdb8789a166d
---

Teleharness работает везде, где есть Node.js `>= 22` (рекомендуется `22.5+` для встроенного поиска SQLite FTS5) — на ноутбуке, домашнем сервере или в Docker. Выберите подходящий способ развёртывания.

## Требования

| Компонент | Версия | Зачем нужен |
| --- | --- | --- |
| Node.js | `>= 22` (рекомендуется `22.5+`, 22 или 24 LTS) | Сервер портала (`22.5+` включает встроенный `node:sqlite` FTS5 для поиска, расходов и доски) |
| Git | `>= 2.20` | Экран Git, ревью диффов, изолированные worktrees |
| Движки CLI | Хотя бы один | Claude Code 2.x, Codex 0.169+, OpenCode 2.x или ACP (Antigravity / Copilot / свой) |
| Python | `3.x` (`3.11+` для голоса и Temporal, опционально) | PTY веб-терминала (stdlib `python3` на Linux/macOS), локальный CPU-голос и воркер Temporal |

## Вариант 1: запуск одной командой (`npx`)

Подходит для быстрого старта или локальной работы на одном компьютере:

```bash
npx teleharness
# Свой порт или прослушивание в локальной сети:
npx teleharness --port 4180 --host 0.0.0.0
```

Состояние хранится в `~/.teleharness`. Флаг `--demo` запускает изолированное демо, `--rebuild` пересобирает фронтенд при необходимости.

## Вариант 2: из исходников (macOS, Linux, Windows)

Клонируйте репозиторий, установите зависимости и соберите фронтенд Preact:

```bash
git clone https://github.com/al3x4kov/teleharness.git
cd teleharness
npm ci && npm run build
cp .env.example .env
```

Запустите OpenCode 2.x (опционально) и портал:

```bash
./ops/opencode/serve-v2.sh &     # OpenCode 2.x на 127.0.0.1:4196
./ops/web-v2.sh                  # Портал на http://127.0.0.1:4170/teleharness/
```

Подробные шаги для автозапуска через systemd, macOS launchd и Windows PowerShell приведены в [Руководстве по установке](../../installation.ru.md) и [заметках по macOS](../../macos.md).

## Вариант 3: Docker (быстрое демо или полный стек)

Готовый multi-arch образ (`amd64` / `arm64`) с демо в одну строку:

```bash
docker run --rm -p 4180:4180 al3x4kov/teleharness
```

Полный self-hosted стек с Claude Code, Codex, OpenCode 2.x, Git/Worktrees, `gh`, офлайн-голосом и Temporal + PostgreSQL:

```bash
docker compose --profile selfhosted up -d --build
docker compose --profile selfhosted logs teleharness | grep -i "admin token"
```

Авторизации движков (`claude login`, `codex login`, `gh auth login`) сохраняются в `/data/home`. Дополнительные профили: `--profile voice-init` (скачивание голосовых моделей) и `--profile tls` (автоматический HTTPS через Caddy). Подробности — в [Руководстве по Docker](../../docker.ru.md).

## Основные переменные окружения

Все параметры валидируются в `lib/config.js` и перечислены в `.env.example`:

- `PORT` — порт HTTP (`4170` из исходников, `4180` через `npx`).
- `TELEHARNESS_ADMIN_TOKEN` — токен администратора (генерируется при первом запуске, если не задан).
- `TELEHARNESS_UPSTREAM` / `TELEHARNESS_OC_API=v2` / `TELEHARNESS_OC_PASSWORD` — подключение к OpenCode 2.x.
- `CLAUDE_CODE_OAUTH_TOKEN` — OAuth-токен подписки Claude (`claude setup-token`).
- `TELEHARNESS_PUBLIC_URL` — публичный HTTPS-адрес для QR-подключения телефона и Web Push.
- `TELEHARNESS_KB_ROOT` — опциональный путь к Obsidian vault для активного кэша контекста.

> [!NOTE]
> Портал работает по базовому пути `/teleharness/` и по умолчанию слушает только `127.0.0.1`. Не публикуйте голый HTTP в интернет — используйте Tailscale или Caddy TLS.
