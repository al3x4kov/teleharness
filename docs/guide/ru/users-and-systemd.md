---
title: Пользователи, активные ходы и мониторинг Systemd
nav: Пользователи и Systemd
summary: Создавайте аккаунты с ограниченными папками и лимитами моделей, останавливайте зависшие ходы и просматривайте ресурсы Linux, systemd-службы, таймеры и journald.
who: Только для администратора. Все три раздела (#/settings/users, #/settings/active, #/settings/computer) требуют прав администратора.
where: ["{{ui:common.settings > settings.section.users}} | #/settings/users", "{{ui:common.settings > settings.section.active}} | #/settings/active", "{{ui:common.settings > settings.section.computer}} | #/settings/computer"]
keywords: [пользователи, тенанты, роли, квоты, активные ходы, стоп, systemd, таймеры, journald, cpu, ram, сервер, админ]
related: [security-and-firewall, installation, web-terminal]
source: a29fc1bec453
---

На общем или выделенном Linux-сервере разделы администратора позволяют управлять аккаунтами, контролировать идущие запросы и проверять состояние хоста прямо из браузера.

## Пользователи и тенанты

Откройте {{ui:common.settings > settings.section.users}} (`#/settings/users` или `#/access`), чтобы создавать и настраивать не-административные аккаунты:

- Выделяйте каждому пользователю изолированный рабочий каталог, доступ к конкретным движкам (OpenCode, Claude, Codex, ACP), список разрешённых моделей и дневные лимиты.
- Выпускайте и перевыпускайте индивидуальные токены входа, не затрагивая токен администратора.
- Не-администраторы не имеют доступа к админским маршрутам (`#/terminal`, `#/settings/users`, `#/settings/computer`, `#/settings/telegram`, `#/settings/workspaces`), а запуск команд выполняется fail-closed в [песочнице ОС](security-and-firewall.md).

## Монитор активных ходов

В разделе {{ui:common.settings > settings.section.active}} (`#/settings/active`) отображаются все чаты, которые прямо сейчас стримят ответ, повторяют запрос или ждут модель, с кнопкой **Остановить** для зависших задач.

## Компьютер и Systemd Lite UI

Откройте {{ui:common.settings > settings.section.computer}} (`#/settings/computer`), чтобы следить за состоянием хоста на трёх вкладках:

- **{{ui:systemd.tabResources}}:** загрузка CPU, использование RAM, аптайм и датчики температуры CPU/NVMe.
- **{{ui:systemd.tabServices}}:** статус, время работы и свежие логи `journald` для системных служб Linux.
- **{{ui:systemd.tabTimers}}:** запланированные systemd-таймеры и время следующего срабатывания.

![Интерфейс Systemd Lite со службами, таймерами и логами journald](screenshot:desktop-light-systemd)
