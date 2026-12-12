---
title: Подтверждения через Telegram-мост и Web Push
nav: Telegram и уведомления
summary: Получайте карточки разрешений, вопросов и гейтов пайплайнов в Telegram с автоматическим скрытием секретов и защитой от опасных команд, либо через Web Push.
who: Web Push настраивается каждым пользователем; токен Telegram-бота и allowlist chat ID настраивает только администратор.
where: ["{{ui:common.settings > settings.section.telegram}} | #/settings/telegram", "{{ui:common.settings > settings.section.notifications}} | #/settings/notifications"]
keywords: [telegram, телеграм, бот, botfather, мост, уведомления, web push, тихие часы, одобрение, секреты, danger guard]
related: [mobile-and-pwa, plan-first-and-permissions, attention-board, temporal-pipelines]
source: ddded7c07b0d
---

Не обязательно держать вкладку браузера открытой, чтобы вовремя разблокировать агента. Teleharness доставляет запросы через **Web Push** и опциональный **{{ui:settings.section.telegram}}**.

## Настройка Telegram-моста (администратор)

1. Создайте бота через `@BotFather` в Telegram и скопируйте токен.
2. Откройте {{ui:common.settings > settings.section.telegram}} (`#/settings/telegram`).
3. Вставьте токен, укажите разрешённые Telegram chat ID и включите мост (работает через long-polling, открывать внешний webhook-порт не требуется).
4. Отправьте тестовое сообщение для проверки связи.

![Настройки Telegram-моста со статусом бота и параметрами подтверждений](screenshot:desktop-light-telegram)

## Встроенная защита

- **Редакция секретов:** токены, API-ключи и значения из `.env` автоматически вырезаются до отправки текста в Telegram.
- **Защита от опасных команд (Danger Guard):** деструктивные команды (`rm -rf`, `git push --force`, запись учётных данных) помечаются предупреждением и защищены от случайного подтверждения в один тап.
- **Ответ в одно касание:** разрешайте и отклоняйте запросы прав, отвечайте на вопросы агента и подтверждайте гейты Temporal прямо кнопками в Telegram.

## Браузерный Web Push и тихие часы

В {{ui:common.settings > settings.section.notifications}} (`#/settings/notifications`) на компьютере или телефоне выберите **{{ui:notify.kinds.title}}** (разрешения, завершение хода, ошибки, гейты пайплайнов) и задайте **{{ui:notify.quiet.title}}**, когда уведомления не должны беспокоить.
