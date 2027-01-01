<div align="center">

<img src="docs/screenshots/ru/social-preview.png" alt="Teleharness: self-hosted веб-интерфейс для Claude Code, Codex, Gemini (ACP) и opencode, с опциональной мобильной PWA" width="100%">

# Teleharness — self-hosted веб-интерфейс для Claude Code, Codex, Gemini (ACP) и opencode

**Запускайте локальные CLI-агенты в одной вкладке браузера на уже оплаченных подписках. Мульти-репо рабочие пространства для кода, 11 языков с Arabic RTL (по умолчанию английский), Skill & MCP Firewall + Taint Mode, перекрёстная верификация моделей, OpenSpec и MCP Control Plane, Web-терминал (PTY), Telegram-одобрения, OS-песочница, Relay между CLI и самоисцеляющиеся пайпы Temporal.**

**Чат с 4 CLI** · **Мульти-репо проекты** · **11 языков + RTL** · **Skill & MCP Firewall** · **Кросс-верификация** · **OpenSpec и MCP** · **PTY и Telegram** · **Пайпы Temporal**

[![npm](https://img.shields.io/npm/v/teleharness?style=flat-square&color=cb3837)](https://www.npmjs.com/package/teleharness)
[![Docker](https://img.shields.io/badge/docker-al3x4kov%2Fteleharness-2496ed?style=flat-square&logo=docker&logoColor=white)](https://hub.docker.com/r/al3x4kov/teleharness)
[![Релиз](https://img.shields.io/github/v/release/al3x4kov/teleharness?style=flat-square&color=6366f1)](https://github.com/al3x4kov/teleharness/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/al3x4kov/teleharness/ci.yml?branch=main&style=flat-square&label=tests)](https://github.com/al3x4kov/teleharness/actions/workflows/ci.yml?query=branch%3Amain)
[![SAST & OSS](https://img.shields.io/github/actions/workflow/status/al3x4kov/teleharness/security.yml?branch=main&style=flat-square&label=SAST%20%26%20OSS)](https://github.com/al3x4kov/teleharness/actions/workflows/security.yml?query=branch%3Amain)
[![OpenSSF Scorecard](https://img.shields.io/endpoint?url=https%3A%2F%2Fal3x4kov.github.io%2Fteleharness%2Fbadges%2Fscorecard.json&style=flat-square)](https://scorecard.dev/viewer/?uri=github.com/al3x4kov/teleharness)
[![Лицензия: MIT](https://img.shields.io/badge/license-MIT-yellow?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Платформы](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-0ea5e9?style=flat-square)](#поддержка-платформ)

[Сайт](https://al3x4kov.github.io/teleharness/ru/) •
[Руководство](https://al3x4kov.github.io/teleharness/ru/docs/) •
[Живое демо](https://al3x4kov.github.io/teleharness/demo/?lang=ru) •
[Попробовать за 10 с](#попробовать-за-10-секунд) •
[Сравнение](#сравнение-с-альтернативами) •
[Что умеет](#что-умеет) •
[Визуальный тур](docs/tour.ru.md) •
[Быстрый старт](#быстрый-старт) •
[Безопасность](#модель-безопасности) •
[Архитектура](#архитектура) •
[Конфигурация](#конфигурация) •
[English](README.md)

<img src="docs/screenshots/ru/desktop-demo.gif" alt="Демо Teleharness на десктопе: чат с 4 CLI, мульти-репо рабочие пространства, радар Dev-сервисов, Skill & MCP Firewall, 11 языков + Arabic RTL, Доска внимания, OpenSpec Workbench, Cross-CLI MCP Control Plane, Web-терминал PTY, Telegram-мост и пайпы Temporal" width="880">

</div>

---

## Попробовать за 10 секунд

Работает на синтетических чатах во временной папке. Движки и API-ключи не нужны, домашний каталог не трогается.

**1. Живое демо прямо в браузере (0 секунд, без установки):**

👉 **[Открыть живое демо Teleharness](https://al3x4kov.github.io/teleharness/demo/?lang=ru)** — интерактивная песочница настоящего интерфейса прямо в браузере (чаты, мульти-репо рабочие пространства и радар Dev-сервисов, Skill & MCP Security Firewall, 11 языков + Arabic RTL, Доска внимания, перекрёстная верификация, OpenSpec Workbench, MCP Control Plane, Telegram-мост, виртуальный Web-терминал PTY, Systemd UI, Security Sandbox 11/11, ревью диффов, Worktrees, расходы, пайпы Temporal).

**2. Node.js ≥ 22:**
```bash
npx teleharness --demo
# → http://127.0.0.1:4180/teleharness/  (токен: demo-demo-demo-demo)
```

**3. Docker (готовый multi-arch образ — `amd64` / `arm64`):**
```bash
docker run --rm -p 4180:4180 al3x4kov/teleharness
# → http://127.0.0.1:4180/teleharness/  (токен: demo-demo-demo-demo)
# Зеркало: ghcr.io/al3x4kov/teleharness · Полный стек: docs/docker.ru.md
```

**4. Облачная песочница в 1 клик (бесплатный тариф, read-only демо из [`render.yaml`](render.yaml)):**

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/al3x4kov/teleharness)

---

## Сравнение с альтернативами

Teleharness запускает **настоящие локальные CLI** (со всеми их скиллами, MCP-серверами, хуками и файлами проекта), а не ходит в платный API за токены. Ниже — сравнение с ведущими CLI-клиентами и оркестраторами агентов:

| Возможность | Teleharness | [T3 Code](https://github.com/pingdotgg/t3code) | [Claw Orchestrator](https://github.com/Enderfga/claw-orchestrator) | [Happier](https://github.com/happier-dev/happier) | [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | [CloudCLI](https://github.com/siteboon/claudecodeui) |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Локальные CLI-подписки | **4 семейства** (Claude, Codex, ACP, OpenCode) | 10+ CLI + ACP | Multi-CLI + ACP/A2A | 12+ CLI | 10+ CLI | 5 CLI |
| Передача между CLI и фейловер | **Ручной + Авто-Relay** (429/лимит) | Смена в треде | Handoff + councils | Смена в сессии | Агент на задачу | Отдельные чаты |
| Устойчивые пайпы и верификация | **Temporal + Verify Gate + Доводчик** | Базовые workflows | Checkpoints + контракты | Делегирование | Канбан-задачи | Вебхуки / плагины |
| Проекты, Доска, Дифф и Worktrees | **Мульти-репо + Радар + Доска + Дифф + Worktrees** | Треды + Дифф + Worktrees | Worktrees + Dashboard | Inbox + Инлайн-дифф | Канбан + Дифф + Worktrees | Git + Редактор |
| Firewall, OS-песочница и приватность | **MIT · 0 телеметрии · Firewall (16) + OS-песочница (11/11)** | MIT · телеметрия вкл. · без песочницы | MIT · лимиты бюджета | MIT · E2E-relay | Apache-2.0 · локально | AGPL-3.0 · эксп. microVM |
| Клиенты, MCP и быстрый старт | **Web/PWA (11 яз. + RTL) · PTY · Telegram · 0-click Демо · Docker** | Web · Desktop · iOS/Android | CLI · Web · MCP/ACP/SDK | Web · Desktop · iOS/Android · Голос | Web · MCP-сервер · `npx` | Web/Mobile · PTY · Claude MCP |

**Честные компромиссы:** у `T3 Code` и `Happier` есть нативные iOS/Android-приложения (у `Happier` также E2E-шифрованный облачный или self-hosted relay); `Claw Orchestrator` силён как headless-рантайм для автоматизации (MCP/ACP/A2A/SDK и рантайм-контракты приёмки); `Vibe Kanban` удобен как лёгкая канбан-доска с предпросмотром приложения (сейчас поддерживается локально сообществом); у `CloudCLI` встроен живой редактор кода в браузере. **Сильная сторона Teleharness** — единый self-hosted пульт, объединяющий **Авто-Relay между подписками при лимитах**, **долгоживущие пайпы на Temporal с кросс-модельным Verify Gate и самоисцеляющимся агентом-доводчиком**, **16-правильный Skill & MCP Firewall + Taint Mode + multi-tenant OS-песочницу (11/11 selftest)**, **Мульти-репо воркспейсы + радар Dev-сервисов + OpenSpec Workbench**, **Telegram-мост и Web-терминал (PTY)**, **11 языков с Arabic RTL** и **живое демо в браузере в 0 кликов + multi-arch Docker**.

---

## Что умеет

- **Четыре семейства CLI в одном окне (11 языков + Arabic RTL, по умолчанию английский):** Claude Code, Codex, Gemini/Copilot (ACP) и opencode работают рядом с живыми шагами, карточками субагентов, правой панелью MCP / Скиллов / Плана / Dev-сервисов, поиском SQLite FTS5, просмотром Office/PPTX, кэшем Obsidian, опциональным локальным CPU-голосом и 11 языками интерфейса (`en` по умолчанию, `ru`, `zh-CN`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `hi`, `ar` с RTL) с синхронизацией на сервере между устройствами.
- **Мульти-репо рабочие пространства и радар Dev-сервисов:** серверный Workspace Registry сам находит Git/OpenSpec-репозитории на множестве языков программирования и стеков (TypeScript/Node, Python, Go, Java, Docker и др.) и различает одноимённые папки; мульти-ветки Git (`fetch`/переключение/создание) + кросс-репозиторный обзор OpenSpec; admin-радар локальных сервисов и отладчиков (dev-серверы, контейнеры Docker, отладчики Node/Python/Go/LLDB/GDB, `.teleharness/services.json`) с SSH-туннелями и сниппетами подключения в 1 клик.
- **Доска внимания, ревью диффов, перекрёстная верификация и Plan-First:** все чаты и запуски разложены по колонкам *Ждут вас*, *В работе*, *Готово* и *Ошибки* с боковым превью, инлайн-комментариями по строкам диффа, подтверждением плана до правки файлов и **Adversarial Cross-Model Verification** в 1 клик (независимое семейство CLI проверяет дифф в чистом read-only контексте по опциональным критериям OpenSpec, выдавая fail-closed вердикт `pass`/`fail`/`needs_human` и находки, которые можно перенести в инлайн-комментарии).
- **Git worktrees и учёт расходов:** параллельные чаты работают в отдельных ветках с предупреждением о пересечении файлов и dry-run проверкой конфликтов. Учёт расходов сравнивает API-эквивалент токенов с ценой подписок.
- **Передача чата между CLI (Relay и Авто-Relay):** когда у Claude или Codex заканчивается квота посреди задачи, чат продолжается в той же папке на другом CLI или резервной модели. ([Подробнее](docs/cross-cli-handoff.md))
- **OpenSpec Workbench + Beads и Cross-CLI MCP Control Plane:** ведение изменений OpenSpec, канонических спек, контроль дрейфа и кликабельные чеклисты `tasks.md` по всем репозиториям прямо в UI; единое управление MCP-серверами между Claude Code, Codex, OpenCode и ACP с подсчётом бюджета токенов, профилями и откатом снимков.
- **Мобильный Web-терминал (PTY), стриминг браузера в чате, Telegram-мост и Systemd Lite UI:** интерактивный shell в браузере (WebSocket + SSE-фоллбэк, мобильная панель Ctrl/Esc/Tab), **Stealth Browser MCP и живой стрим браузера в чате** (headful-пул `patchright-core` на 20+ параллельных изолированных сессий без блокировок профиля, инлайн и полноэкранное управление для прохождения Cloudflare/логина, профили cookies, 0 МБ в простое), уведомления и подтверждения в Telegram с маскировкой секретов и защитой от опасных команд, а также просмотр юнитов, таймеров и journald на Linux.
- **Shared Portal Security и Skill/MCP Firewall:** fail-closed песочница команд (Linux Docker / macOS Seatbelt), egress-прокси с заявками на домены, Memory Guard для защищённых файлов, самопроверка песочницы 11/11, гейт Codex, аудит-журнал, а также **Skill & MCP Security Firewall** (сканер по 16 правилам на BiDi/zero-width/prompt-injection/curl-pipe/кражу секретов/опасный MCP, SHA-256 lockfile против rug-pull дрейфа, fail-closed гейт MCP sync и **Taint-режим** с обязательным подтверждением для внешних GitHub-триггеров).
- **Пайпы на Temporal, гейт верификации, агент-доводчик и фоновые агенты GitHub (опционально):** цепочки из Claude, Codex, Gemini (ACP), opencode, allowlist-команд, кросс-семейственных шагов **Верификация** (`block` / `approve` с циклом доработки / `report`) и ручных подтверждений, которые переживают рестарт, продолжаются с любого шага и запускаются по GitHub Issues или упавшему CI. Опциональный durable **агент-доводчик** (`TeleharnessPipelineSupervisorV1`) сопровождает запуск без расхода квоты моделей, пока всё идёт штатно; при `FAILED`/`TIMED_OUT` он сам открывает живую чат-сессию диагностики и починки и перезапускает пайп с упавшего шага (1–5 попыток, защита от рекурсии, кнопка остановки в 1 клик) либо эскалирует сводку в Доску внимания, Telegram и Web Push. ([Подробнее](docs/temporal.md))

Пошаговый справочник по всем функциям: **[Руководство пользователя](https://al3x4kov.github.io/teleharness/ru/docs/)** ([в репо `docs/guide/ru/`](docs/guide/ru/getting-started.md), [`llms.txt`](https://al3x4kov.github.io/teleharness/ru/llms.txt)) · Все экраны и таблица возможностей: **[Визуальный тур (`docs/tour.ru.md`)](docs/tour.ru.md)**.

---

## Быстрый старт

> [!TIP]
> Пошаговая установка на Linux, macOS и Windows (все 4 движка, Worktrees, Obsidian, Temporal, триггеры GitHub, HTTPS + QR PWA, автозапуск): **[`docs/installation.ru.md`](docs/installation.ru.md)** ([English](docs/installation.md)).

### Требования

| | Версия | Зачем |
|---|---|---|
| [Node.js](https://nodejs.org) | ≥ 22 (`22.5+` рекомендуется, 22 LTS / 24 LTS) | сервер портала (`22.5+` включает встроенный SQLite FTS5) |
| [Git](https://git-scm.com) | ≥ 2.20 | экран Git, ревью диффов, Worktrees |
| [opencode](https://opencode.ai) | 2.x (проверено на 2.2.6+ / 2.3.0) | движок opencode |
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code) | 2.x | движок Claude |
| [Codex CLI](https://github.com/openai/codex) | 0.169+ | опционально, движок Codex |
| ACP CLI (`gemini` / `copilot` / свой) | актуальная | опционально, настраивается в Настройки → ACP-агенты |
| [Obsidian](https://obsidian.md) | любая (папка vault в `TELEHARNESS_KB_ROOT`) | опционально, нативный контекст агентов — активный кэш памяти, уроки/решения и журнал передачи между CLI ([настройка](docs/installation.ru.md#8-активный-кэш-obsidian-память-агентов-и-журнал-переключений)) |
| Python | 3.11+ | опционально, локальный CPU-голос и воркер Temporal |

Достаточно **хотя бы одного** движка (или ни одного для `--demo`).

### Одной командой

```bash
npx teleharness                                # → http://127.0.0.1:4180/teleharness/
```

Проверяет Node, хранит данные в `~/.teleharness`, использует предсобранный фронт (или собирает при необходимости), находит установленные CLI и печатает токен администратора. Флаги: `--demo`, `--port N`, `--host 0.0.0.0`, `--rebuild`.

### Установка из исходников

<details open>
<summary><b>macOS / Linux</b></summary>

```bash
git clone --branch v2.27.14 https://github.com/al3x4kov/teleharness.git
cd teleharness
npm ci && npm run build

cp .env.example .env               # все параметры опциональны

opencode auth login                # opencode
claude setup-token                 # прописать токен в .env как CLAUDE_CODE_OAUTH_TOKEN

./ops/opencode/serve-v2.sh &       # opencode 2.x на 127.0.0.1:4196
./ops/web-v2.sh                    # → http://127.0.0.1:4170/teleharness/
```
</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
git clone --branch v2.27.14 https://github.com/al3x4kov/teleharness.git
cd teleharness
npm ci; npm run build

Copy-Item .env.example .env        # все параметры опциональны

opencode auth login
claude setup-token

$env:OPENCODE_SERVER_PASSWORD = [guid]::NewGuid().ToString('N')
Start-Process opencode -ArgumentList 'serve','--hostname','127.0.0.1','--port','4196'

$env:TELEHARNESS_OC_API = 'v2'; $env:TELEHARNESS_UPSTREAM = 'http://127.0.0.1:4196'; $env:TELEHARNESS_OC_PASSWORD = $env:OPENCODE_SERVER_PASSWORD
node server.js                     # → http://127.0.0.1:4170/teleharness/
```
</details>

<details>
<summary><b>Docker (полный self-hosted стек)</b></summary>

```bash
git clone --branch v2.27.14 https://github.com/al3x4kov/teleharness.git && cd teleharness
docker compose --profile selfhosted up -d --build
docker compose --profile selfhosted logs teleharness | grep -i "admin token"
# → http://127.0.0.1:4170/teleharness/  (Temporal UI: http://127.0.0.1:8233)
```

Включает Claude Code CLI, Codex CLI, встроенный сервер OpenCode 2.x, Git/Worktrees, `gh`, локальный голос (Piper TTS + GigaAM v2 STT) и пайплайны Temporal с PostgreSQL. Логины движков (`claude login`, `codex login`, `gh auth login`) сохраняются в `/data/home`. Опционально: `--profile voice-init` (скачать голосовые модели), `--profile tls` (HTTPS через Caddy), `INSTALL_RENDER=1` (LibreOffice + Chromium). Подробное руководство: [`docs/docker.ru.md`](docs/docker.ru.md).
</details>

> [!NOTE]
> Портал раздаётся по пути `/teleharness/`; все параметры задаются переменными `TELEHARNESS_*` ([`.env.example`](.env.example)). macOS launchd: [`docs/macos.md`](docs/macos.md). Linux systemd: [`ops/linux/teleharness.service`](ops/linux/teleharness.service).

### Поддержка платформ

| | macOS | Linux | Windows |
|---|:---:|:---:|:---:|
| Портал, opencode, Claude, Codex, ACP, ревью диффов, worktrees, push | да | да | да |
| Пайпы Temporal и фоновые агенты GitHub (опционально) | да | да | — |
| Активный кэш Obsidian, локальный CPU-голос | да | да | да |
| Многопользовательская песочница для не-админов | выкл (fail-closed) | опц. раннер | AppContainer |

---

## Модель безопасности

- **Один пользователь на `localhost` / Tailscale:** Teleharness работает под вашим пользователем ОС поверх локальных CLI. Песочница тенантов не нужна, все движки работают одинаково на macOS, Linux и Windows.
- **Несколько пользователей / общий сервер:** не-админы получают изолированные папки, квоты и наборы MCP; выполнение shell закрыто по умолчанию (fail-closed), пока не настроен Linux-раннер (`ops/sandbox/linux`) или Windows AppContainer. Подробнее: [SECURITY.md](SECURITY.md).
- **Skill & MCP Security Firewall и Taint Mode:** встроенный 16-правильный статический сканер для навыков, MCP-конфигов и payload'ов внешних триггеров (Unicode BiDi/Tags/zero-width smuggling, prompt-injection, `curl|sh` / base64 remote exec, кража секретов, небезопасные MCP-транспорты), атомарный `0600` SHA-256 lockfile против rug-pull дрейфа, fail-closed гейт MCP sync и обязательное подтверждение человека перед выполнением шагов `command` / `pull_request` для tainted-триггеров GitHub.
- **Постоянный контур SAST и OSS:** каждый пуш и PR проверяются [CodeQL (JS/TS, Python, Actions), Trivy, OSV-Scanner, `npm audit`, Gitleaks и OpenSSF Scorecard](https://github.com/al3x4kov/teleharness/actions/workflows/security.yml?query=branch%3Amain) ([отчёт Scorecard](https://scorecard.dev/viewer/?uri=github.com/al3x4kov/teleharness)), с еженедельным Dependabot и SHA-пинингом workflows и базовых Docker-образов.

---

## Архитектура

<p align="center"><img src="docs/architecture-components.ru.png" alt="Компоненты Teleharness: десктопный веб-интерфейс и мобильная PWA, портал на Node с SQLite FTS5/расходами/доской, мульти-репо рабочие пространства и радар Dev-сервисов, Skill & MCP Firewall, четыре семейства CLI, Obsidian, голос, песочница, GitHub и пайпы Temporal" width="880"></p>

- **Бэкенд (`server.js`, `lib/`, `routes/`):** стандартная библиотека Node.js без сторонних веб-фреймворков (`node:http`, SSE с догонкой, встроенный `node:sqlite` FTS5, доска внимания, расходы, Multi-Repo Workspace Registry, радар Dev-сервисов, Skill & MCP Firewall, Git/Worktrees) и адаптер на каждое семейство движков (`lib/oc-client.js`, раннер `claude`, `codex-shim.mjs`, `lib/acp-chat.js`).
- **Фронтенд (`src/` → `public/`):** Preact + Signals со сборкой esbuild, светлая и тёмная темы, 11 языков интерфейса с Arabic RTL (по умолчанию английский, ленивая загрузка `public/locales/*.json`), опциональная мобильная PWA.
- **Опциональные модули:** активный кэш Obsidian, локальный Python CPU-голос (Piper TTS / GigaAM STT), воркер пайпов Temporal ([`docs/temporal.md`](docs/temporal.md)).

Схема слоёв и конвейер поиска: [`docs/tour.ru.md#схемы-архитектуры`](docs/tour.ru.md#схемы-архитектуры). Подробнее: [`docs/architecture.md`](docs/architecture.md), спеки: [`openspec/specs/`](openspec/specs/).

---

## Конфигурация

Настройки проверяются схемой в [`lib/config.js`](lib/config.js); шаблон в [`.env.example`](.env.example).

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `PORT` | `4170` (`4180` в CLI) | порт портала |
| `TELEHARNESS_DEMO` | `0` | `1` — запуск мгновенного демо-режима |
| `TELEHARNESS_UPSTREAM` | `http://127.0.0.1:4196` | адрес `opencode serve` 2.x |
| `TELEHARNESS_OC_API` | `v1` | `v2` для opencode 2.x |
| `TELEHARNESS_OC_PASSWORD` | — | пароль HTTP Basic для opencode 2.x |
| `CLAUDE_CODE_OAUTH_TOKEN` | — | токен подписки Claude (`claude setup-token`) |
| `TELEHARNESS_ADMIN_TOKEN` | генерируется | токен входа администратора |
| `TELEHARNESS_PUBLIC_URL` | — | HTTPS-адрес для QR-подключения телефона |
| `TELEHARNESS_KB_ROOT` | `off` | путь к Obsidian vault для активного кэша |

Примеры конфигов агентов (Claude Code + opencode): [`config/`](config/) (`./config/install.sh` / `./config/install.ps1`).

---

## Разработка

```bash
npm test                 # unit, компоненты UI (happy-dom), server и edge тесты
npm run build            # esbuild → public/app.js, public/app.css
npm run demo             # синтетическое демо на fixtures-demo/
```

См. [CONTRIBUTING.md](CONTRIBUTING.md) и [CHANGELOG.md](CHANGELOG.md).

## На чём построено

[opencode](https://opencode.ai) · [Claude Code](https://docs.anthropic.com/en/docs/claude-code) · [Codex CLI](https://github.com/openai/codex) · [Temporal](https://temporal.io) ·
[Preact](https://preactjs.com) · [esbuild](https://esbuild.github.io) · [marked](https://marked.js.org) · [DOMPurify](https://github.com/cure53/DOMPurify) · [highlight.js](https://highlightjs.org)

## Лицензия

[MIT](LICENSE). Включённые сторонние файлы сохраняют свои лицензии: `openspec-*` / `opsx-*` — MIT ([OpenSpec](https://github.com/Fission-AI/OpenSpec)), `dogfood` — Apache-2.0.
