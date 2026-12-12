---
title: Живой стрим и перехват Stealth Browser MCP
nav: Stealth Browser
summary: Подключайте пул stealth-браузера через teleharness-browser-mcp, наблюдайте за действиями агента в чате и перехватывайте управление для входа или Cloudflare.
who: Браузерные контексты изолированы по чатам; интерактивный перехват и профили cookies управляются текущим пользователем или администратором.
where: ["{{ui:common.chat}} | #/chat/:id", "{{ui:common.settings > settings.section.mcp}} | #/settings/mcp"]
keywords: [браузер, stealth, chromium, cdp, patchright, playwright, стрим, перехват, cloudflare, вход, cookies, mcp]
related: [mcp-control-plane, conversations, security-and-firewall]
source: 694137554174
---

В Teleharness встроен отдельный MCP-сервер `teleharness-browser-mcp` на базе `patchright-core` (антидетект-движок Chromium) с живым стримом экрана прямо в окне чата.

## Особенности пула Stealth Browser

- **Нулевой расход RAM в простое:** Chromium стартует лениво при первом вызове браузерного инструмента и освобождает память через `90 с` без активных сессий.
- **До 24 параллельных изолированных контекстов:** `BrowserHub` держит до `12` изолированных `BrowserContext` на один процесс Chromium (всего до `24`, таймаут простоя сессии `10 мин`), чтобы агенты работали параллельно со своими cookies и вкладками.
- **Профили cookies:** для доверенных сайтов можно сохранять авторизованные профили между сессиями.

## Установка и подключение MCP

`BrowserHub` автоматически находит системный Chrome/Chromium (или путь из `TELEHARNESS_BROWSER_EXECUTABLE`). Если Chrome на сервере не установлен, поставьте Chromium для Patchright один раз:

```bash
npx patchright install chromium
```

Добавьте `teleharness-browser-mcp` в конфиг MCP (например `~/.claude.json`, `~/.codex/config.toml` или через [MCP Control Plane](mcp-control-plane.md)):

```json
{
  "mcpServers": {
    "stealth-browser": {
      "command": "npx",
      "args": ["-y", "--package=teleharness", "teleharness-browser-mcp"],
      "env": {
        "TELEHARNESS_BROWSER_HUB_URL": "http://127.0.0.1:4170"
      }
    }
  }
}
```

Если портал запущен через `npx teleharness`, укажите порт `4180`. При запуске из исходников также можно указать `"command": "node"` и `"args": ["/path/to/teleharness/bin/teleharness-browser-mcp.mjs"]`. На одном хосте с порталом бинарник сам читает `data/browser-hub-token` (можно переопределить через `TELEHARNESS_BROWSER_HUB_TOKEN`), а если портал остановлен — поднимает локальный `BrowserHub` автономно. Переменная `TELEHARNESS_BROWSER_HEADLESS=1` включает headless-режим вместо headful stealth.

## Живой просмотр и интерактивный перехват

1. Включите сервер `teleharness-browser-mcp` в [MCP Control Plane](mcp-control-plane.md) (доступен автоматически при установленном `patchright-core`).
2. Попросите агента открыть URL, проверить интерфейс или снять диагностику со страницы.
3. Внутри хода чата появится карточка с живым стримом браузера.
4. Если сайт запросил 2FA, OAuth-вход или проверку Cloudflare, нажмите **Перехватить управление** (встроенно или на весь экран), кликайте и печатайте напрямую в браузере, а затем верните управление агенту.

> [!NOTE]
> `patchright-core` указан в `optionalDependencies` файла `package.json`, поэтому Teleharness устанавливается без него на лёгких серверах, где браузерная автоматизация не нужна.
