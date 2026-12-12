---
title: Firewall навыков и MCP, песочница ОС и сетевой прокси
nav: Безопасность и Firewall
summary: Защита машины 16-правильным Skill & MCP Firewall, SHA-256 lockfile от rug-pull, песочницей ОС для тенантов, egress-прокси, Memory Guard и самопроверкой 11/11.
who: Пользователи видят свою сводку безопасности; управление Firewall, lockfile, правилами сети, Memory Guard и самопроверкой доступно только администратору.
where: ["{{ui:common.settings > settings.section.mcp > firewall.tabFirewall}} | #/settings/mcp", "{{ui:common.settings > settings.section.security}} | #/settings/security"]
keywords: [безопасность, firewall, фаервол, 16 правил, bidi, prompt injection, rug-pull, lockfile, sha-256, taint mode, песочница, macos, seatbelt, docker, appcontainer, egress, memory guard, selftest, аудит]
related: [mcp-control-plane, supervisor-and-github-agents, users-and-systemd]
source: 3035aa0d061d
---

Teleharness запускает реальные CLI-агенты с доступом к оболочке. Машину защищают два контура: **{{ui:firewall.title}}** против вредоносных навыков, MCP-конфигов и триггеров, а также **песочница тенантов** для многопользовательских инстансов.

## 16-правильный Skill & MCP Security Firewall

Откройте {{ui:common.settings > settings.section.mcp}} (`#/settings/mcp`) → **{{ui:firewall.tabFirewall}}** и нажмите **{{ui:firewall.scanBtn}}**:

- **16 статических правил:** выявляют скрытые символы Unicode BiDi / Tags / zero-width, инъекции промптов, `curl | sh` и base64-выполнение, сбор секретов и `.env`, небезопасные транспорты MCP и опасные команды.
- **SHA-256 lockfile от rug-pull:** одобренные навыки и MCP-конфиги фиксируются в атомарном `0600` lockfile; любая скрытая подмена файла мгновенно помечается как нарушение целостности.
- **Fail-closed гейт синхронизации MCP:** [MCP Control Plane](mcp-control-plane.md) не запишет помеченные конфиги на диск без явной проверки.
- **Taint Mode для внешних триггеров:** внешние данные из GitHub требуют ручного одобрения перед выполнением шагов `command` и `pull_request`.

![Firewall навыков и MCP с результатами сканирования по 16 правилам](screenshot:desktop-light-firewall)

## Песочница ОС, egress-прокси, Memory Guard и самопроверка 11/11

Откройте {{ui:common.settings > settings.section.security}} (`#/settings/security`) для управления защитой общего портала:

- **Песочница тенантов:** fail-closed изоляция с четырьмя движками — `linux-docker` (per-user runner), `macos-docker` (при наличии Docker на macOS), `macos-seatbelt` (`/usr/bin/sandbox-exec -f ops/sandbox/macos/tenant.sb`) и `win32-appcontainer`. Если на хосте недоступен ни один из движков, выполнение команд не-админов блокируется fail-closed (`no_engine`).
- **Egress-прокси:** контроль исходящих доменов из песочницы с интерактивным одобрением или блокировкой.
- **Memory Guard:** защита ключевых файлов инструкций агента (`AGENTS.md`, `CLAUDE.md`) от несанкционированных правок.
- **Самопроверка 11/11 и журнал аудита:** запуск встроенного набора из 11 тестов изоляции и просмотр журнала аудита со скрытием секретов.

![Экран безопасности с песочницей ОС, egress-прокси и самопроверкой 11/11](screenshot:desktop-light-security)

Полная модель угроз и контакты по безопасности описаны в [`SECURITY.md`](../../../SECURITY.md).
