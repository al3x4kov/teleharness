---
title: Решение проблем и FAQ
nav: Решение проблем и FAQ
summary: Быстрая диагностика частых проблем при self-hosting: токен администратора, /healthz, ошибка 401 в OpenCode, вход CLI, PTY-терминал, порты, HTTPS/PWA и песочница.
who: Большинство диагностических шагов требуют доступа к оболочке хоста или прав администратора в Teleharness.
where: ["{{ui:common.settings > settings.section.about}} | #/settings/about", "{{ui:common.settings > settings.section.security}} | #/settings/security"]
keywords: [проблемы, диагностика, faq, ошибки, healthz, токен, потерял, сброс токена, пароль, не работает, 401, 502, opencode, claude login, python3, pty, порт, cookie, https, микрофон, pwa, песочница, selftest, sqlite]
related: [installation, engines-and-models, web-terminal, security-and-firewall]
source: a0daafaa8118
---

Если что-то не запускается или работает не так, как ожидалось, начните с локального эндпоинта диагностики и проверьте нужный симптом ниже.

## 1. Быстрая проверка состояния (`/healthz`)

Выполните на самом сервере (эндпоинт доступен только с `127.0.0.1`, без авторизации):

```bash
curl -s http://127.0.0.1:4170/teleharness/api/healthz | jq .
```

Если запускали через `npx teleharness`, замените `4170` на `4180`. Проверьте поля `ok`, `version`, `degraded` и доступность движков.

## 2. Потеря или ротация токена администратора

- При первом запуске Teleharness создаёт учётную запись администратора и записывает исходный токен в `data/admin-token.txt` (или `~/.teleharness/data/admin-token.txt` для `npx`). В `data/users.json` хранится только SHA-256 хеш.
- **Смена токена при открытой сессии:** откройте {{ui:common.settings > settings.section.users}} (`#/settings/users`) и перевыпустите токен — все старые браузерные сессии в `data/sessions.json` будут автоматически отозваны.
- **Потерян доступ в браузере:** прочитайте `data/admin-token.txt` на сервере (если файл сохранён) или задайте `TELEHARNESS_ADMIN_TOKEN` перед первичной инициализацией.

## 3. Ошибка `401 Unauthorized` от OpenCode или нет моделей

- Teleharness передаёт `TELEHARNESS_OC_PASSWORD`, который должен совпадать с `OPENCODE_SERVER_PASSWORD` у процесса `opencode serve`.
- При запуске из исходников запускайте `./ops/opencode/serve-v2.sh` **раньше**, чем `./ops/web-v2.sh` — оба скрипта используют общий файл `~/.teleharness/oc2-password` и режим `TELEHARNESS_OC_API=v2`.
- После добавления провайдеров в OpenCode откройте {{ui:common.settings > settings.section.models}} (`#/settings/models`) и нажмите **{{ui:pickers.refresh}}**.

## 4. Claude Code или Codex не видны или не авторизованы

- **Claude Code:** выполните `claude setup-token` и добавьте `CLAUDE_CODE_OAUTH_TOKEN` в `.env`, либо один раз пройдите интерактивный `claude login`. Если бинарник вне `PATH`, укажите `TELEHARNESS_CLAUDE_BIN` (по умолчанию проверяются `~/.local/bin/claude` и `PATH`).
- **OpenAI Codex:** выполните `codex login` на хосте. При нестандартном пути задайте `TELEHARNESS_CODEX_BIN` (`TELEHARNESS_CODEX=off` скрывает Codex).
- Убедитесь, что сервис (например под `systemd`) работает от того же пользователя ОС и с тем же `$HOME`, где выполнялся `claude login` / `codex login`.

## 5. Не работает веб-терминал

- Встроенный PTY-терминал (`#/terminal`) использует стандартную библиотеку `python3` (`pty`, `termios`, `fcntl`) на Linux и macOS. Проверьте на хосте:

```bash
python3 -c "import pty, termios, fcntl; print('OK')"
```

- Убедитесь, что в `.env` не стоит `TELEHARNESS_TERMINAL=0`.
- На Windows PTY веб-терминал отключён (`platform_unsupported`).

## 6. Порт заблокирован браузером или два инстанса разлогинивают друг друга

- **Браузер не открывает порт:** современные браузеры блокируют «опасные» порты WHATWG (например `6000`, `6665–6669`, `10080`). Выберите другой порт через `--port 4180` или `PORT=4170`.
- **Два портала на `127.0.0.1` выбивают сессии друг друга:** cookie привязаны к домену, а не к порту. Задайте второму инстансу отдельное имя cookie в `.env`, например `TELEHARNESS_COOKIE_NAME=teleharness_dev_sid`.

## 7. Не работают микрофон (голос), Web Push или установка PWA

- Браузеры разрешают микрофон, Web Push и установку PWA только на защищённых адресах (`https://...` или `http://localhost`). По обычному HTTP в локальной сети (`http://192.168.x.x:...`) эти функции блокируются.
- Подключите HTTPS через **Tailscale Serve**, **Caddy** (`docker compose --profile tls up -d`) или `ops/portal-server.js` и укажите `TELEHARNESS_PUBLIC_URL=https://your-host/teleharness/` в `.env`.

## 8. Падает самопроверка песочницы тенантов

Откройте {{ui:common.settings > settings.section.security}} (`#/settings/security`) и запустите проверку 11/11. Основные коды из `lib/security/sandbox.js`:

| Код | Причина и решение |
| --- | --- |
| `docker_down` | Демон Docker остановлен или недоступен — запустите службу `docker`. |
| `runner_missing` / `sudo_denied` | На Linux отсутствует `/usr/local/libexec/teleharness-tenant-run` или правило `/etc/sudoers.d/teleharness-tenant-runner`. |
| `network_missing` / `egress_not_configured` | Не создана внутренняя сеть Docker `teleharness-sbx` или не задан `egress_proxy` в `/etc/teleharness/tenant-runner.json`. |
| `no_engine` | На хосте нет ни Docker, ни macOS Seatbelt (`/usr/bin/sandbox-exec`), ни Windows AppContainer — shell не-админов безопасно закрыт fail-closed. |

## 9. Не работает полнотекстовый поиск (`SQLite FTS5`)

- Для встроенного индекса `node:sqlite` FTS5 требуется **Node.js `>= 22.5`** (на `22.0–22.4` портал работает, но без встроенного SQLite-поиска). Проверьте `node -v` и убедитесь, что `TELEHARNESS_SEARCH_NO_BG` не выставлен в `1`.
