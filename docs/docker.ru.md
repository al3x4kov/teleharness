# Запуск в Docker

В репозитории лежат многоступенчатый [Dockerfile](../Dockerfile) и [docker-compose.yml](../docker-compose.yml) для двух сценариев:

1. **Мгновенное демо (`target: lite`)** — лёгкий образ (~280 МБ), без ключей, с готовыми чатами.
2. **Полный self-hosted стек (`--profile selfhosted`)** — полный функциональный паритет с запуском вне Docker: Claude Code CLI, OpenAI Codex CLI, встроенный сервер OpenCode 2.x, Git и Worktrees, GitHub CLI (`gh`), локальный голосовой движок (Piper TTS + GigaAM v2 STT), пайплайны Temporal с PostgreSQL и Web UI, опциональный рендер документов и опциональный HTTPS через Caddy.

> **Язык:** [English](docker.md) | Русский

---

## 1. Мгновенное демо

Запустите готовый multi-arch образ (`linux/amd64`, `linux/arm64`) одной командой — клонировать репозиторий не нужно:

```bash
docker run --rm -p 4180:4180 al3x4kov/teleharness
# Зеркало в GHCR:
# docker run --rm -p 4180:4180 ghcr.io/al3x4kov/teleharness
```

Или через Docker Compose:

```bash
git clone --depth 1 --branch v2.24.10 https://github.com/al3x4kov/teleharness.git
cd teleharness
docker compose up
```

Откройте `http://127.0.0.1:4180/teleharness/` и войдите с токеном `demo-demo-demo-demo`.

---

## 2. Полный self-hosted стек

Запуск на готовых multi-arch образах из Docker Hub (флаг `--build` нужен только для локальной сборки или с `INSTALL_RENDER=1`):

```bash
git clone --depth 1 --branch v2.24.10 https://github.com/al3x4kov/teleharness.git
cd teleharness
docker compose --profile selfhosted up -d
docker compose --profile selfhosted logs teleharness | grep "Admin token"
```

Откройте `http://127.0.0.1:4170/teleharness/` и войдите со сгенерированным токеном администратора.

### Что входит в стек

| Сервис | Назначение | Локальный порт | Постоянный том |
|---|---|---|---|
| `teleharness` | Портал + Claude Code CLI + Codex CLI + OpenCode CLI + Temporal CLI + `gh`, `rg`, `jq`, `git`, `ssh`, Python voice venv | `127.0.0.1:4170` | `teleharness-data` (`/data`, `HOME=/data/home`), `teleharness-workspace` (`/workspace`) |
| `opencode` | Выделенный сервер OpenCode 2.x (`opencode serve`), авто-спаривание с порталом через 48-hex `/data/oc2-password` | внутренний `:4196` | `teleharness-opencode`, `teleharness-data`, `teleharness-workspace` |
| `postgres` | PostgreSQL 16 для журнала лимитов и идемпотентности пайплайнов Temporal (авто-инициализация) | внутренний `:5432` | `teleharness-pg` |
| `temporal` | Одноузловой сервер Temporal с SQLite и встроенным Web UI | `127.0.0.1:8233` | `teleharness-temporal` |
| `temporal-worker` | Python 3.12 воркер пайплайнов, связанный с порталом через Unix-сокет `/data/temporal-private/worker.sock` | внутренний | `teleharness-data` |

Профили `--profile selfhosted` и `--profile full` запускают один и тот же стек из 5 сервисов.

### Готовые образы (Docker Hub и GHCR)

Каждый релиз публикует multi-arch образы (`linux/amd64`, `linux/arm64`) на официальных базовых образах Debian Trixie slim одновременно в **[Docker Hub](https://hub.docker.com/r/al3x4kov/teleharness)** и **GitHub Container Registry (GHCR)**:

| Образ | Таргет | Базовый образ | Теги |
|---|---|---|---|
| `al3x4kov/teleharness` | `lite` (по умолчанию) | `node:22-trixie-slim` | `latest`, `2.24.10`, `2.24`, `lite`, `2.24.10-lite` |
| `al3x4kov/teleharness` | `full` | `node:22-trixie-slim` | `full`, `2.24.10-full`, `2.24-full` |
| `al3x4kov/teleharness-opencode` | `opencode` | `node:22-trixie-slim` | `latest`, `2.24.10`, `2.24` |
| `al3x4kov/teleharness-temporal` | `temporal-server` | `debian:trixie-slim` | `latest`, `2.24.10`, `2.24` |
| `al3x4kov/teleharness-temporal-worker` | `temporal-worker` | `python:3.12-slim-trixie` | `latest`, `2.24.10`, `2.24` |

Чтобы тянуть весь стек Compose из GHCR вместо Docker Hub, задайте `TELEHARNESS_IMAGE_REGISTRY`:

```bash
TELEHARNESS_IMAGE_REGISTRY=ghcr.io/al3x4kov docker compose --profile selfhosted up -d
```

---

## 3. Подключение движков и аккаунтов

В контейнере `HOME=/data/home` находится внутри постоянного тома `teleharness-data`, поэтому интерактивные логины переживают перезапуски и пересборку образа.

### Вариант А: интерактивный вход внутри контейнера

```bash
# Claude Code (подписка Claude Pro/Max)
docker compose --profile selfhosted exec -it teleharness claude login

# OpenAI Codex (подписка ChatGPT или API-ключ)
docker compose --profile selfhosted exec -it teleharness codex login

# GitHub CLI (для PR и триггеров пайплайнов)
docker compose --profile selfhosted exec -it teleharness gh auth login
```

### Вариант Б: ключи API через `.env`

Создайте файл `.env` рядом с `docker-compose.yml` (он в `.gitignore`):

```dotenv
# Постоянный токен администратора (иначе генерируется при первом запуске)
# TELEHARNESS_ADMIN_TOKEN=your-long-secret-token

# Ключи нужных провайдеров
# CLAUDE_CODE_OAUTH_TOKEN=...
# ANTHROPIC_API_KEY=...
# OPENAI_API_KEY=...
# ZHIPU_API_KEY=...
# GOOGLE_API_KEY=...
# OPENROUTER_API_KEY=...
# GH_TOKEN=...

# Опциональный исходящий прокси
# HTTP_PROXY=http://host.docker.internal:7890
# HTTPS_PROXY=http://host.docker.internal:7890
```

Примените настройки: `docker compose --profile selfhosted up -d`.

### Вариант В: переиспользовать логины с хоста

Подмонтируйте существующие каталоги учётных записей через `docker-compose.override.yml`:

```yaml
services:
  teleharness:
    volumes:
      - ~/.claude:/data/home/.claude
      - ~/.codex:/data/home/.codex
```

---

## 4. Работа со своими локальными проектами

По умолчанию `/workspace` использует именованный том `teleharness-workspace` — так стек запускается без ошибок прав доступа на Linux, macOS и Windows.

Чтобы работать с реальными репозиториями на вашей машине, создайте `docker-compose.override.yml` рядом с `docker-compose.yml`:

```yaml
services:
  teleharness:
    volumes:
      - ~/projects:/workspace
  opencode:
    volumes:
      - ~/projects:/workspace
```

Оба контейнера (`teleharness` и `opencode`) должны видеть один и тот же `/workspace`, чтобы чаты, git status/diff/commit, worktree и предпросмотр файлов работали с одними файлами. На Linux убедитесь, что каталог доступен на запись для UID `1000` (пользователь `node` внутри контейнера).

---

## 5. Локальный голос (Piper TTS + GigaAM v2 STT)

Образ `full` уже содержит `piper-tts`, `sherpa-onnx` и `numpy` в `/opt/teleharness/voice-venv`, но сами веса моделей не запечены в образ, чтобы он оставался компактным.

Скачайте модели один раз в постоянный том `teleharness-data`:

```bash
docker compose --profile voice-init run --rm voice-init
```

Параметры:
- По умолчанию скачиваются русский голос Piper `ru_RU-irina-medium` и модель распознавания речи GigaAM v2.
- Список голосов Piper можно задать через `VOICE_PIPER_MODELS="ru_RU-irina-medium en_US-lessac-medium"`.
- Пропустить загрузку STT (`~230 МБ`): `VOICE_SKIP_STT=1`.

---

## 6. Пайплайны Temporal

В `--profile selfhosted` пайплайны готовы сразу после запуска:
- Вкладка «Пайплайны» включена по умолчанию (`TELEHARNESS_TEMPORAL_PIPELINES=1`).
- Таблицы журнала PostgreSQL и дефолтные лимиты параллельности (`claude=4`, `codex=4`, `acp=4`, `opencode=8`, tenant `*=4`) создаются автоматически из `ops/docker/postgres-init.sql`.
- Веб-интерфейс Temporal доступен локально на `http://127.0.0.1:8233` (порт можно поменять через `TEMPORAL_UI_PORT`).

---

## 7. Опционально: рендер документов (DOCX/PPTX/XLSX/HTML -> PDF/PNG)

LibreOffice и Chromium добавляют ~700 МБ к образу, поэтому включаются аргументом сборки `INSTALL_RENDER=1`:

```bash
INSTALL_RENDER=1 docker compose --profile selfhosted up -d --build
```

Это устанавливает LibreOffice, Poppler, Chromium и обёртку `/usr/local/bin/teleharness-render` с корнем `/workspace`.

---

## 8. Опционально: HTTPS через Caddy

Запись с микрофона в Safari, Web Push и установка PWA на телефон требуют HTTPS при доступе с другого устройства. Включите встроенный профиль `tls`:

```bash
TELEHARNESS_DOMAIN=teleharness.example.com \
  docker compose --profile selfhosted --profile tls up -d
```

Для домашней сети или Tailscale можно не задавать `TELEHARNESS_DOMAIN` (Caddy поднимет локальный сертификат для `localhost`) либо поставить `tailscale serve` перед `127.0.0.1:4170`.

---

## 9. Обновление, резервная копия и сброс

```bash
# Обновление после получения нового тега
git pull
docker compose --profile selfhosted up -d --build

# Остановка без потери токенов, логинов, чатов и истории Temporal
docker compose --profile selfhosted down

# Полный сброс (удаляет все именованные тома!)
docker compose --profile selfhosted down -v
```

См. также: [Установка](installation.ru.md) · [Безопасность](../SECURITY.md) · [Руководство по macOS](macos.md)
