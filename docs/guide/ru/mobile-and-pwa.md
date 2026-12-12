---
title: Подключение телефона и установка PWA
nav: Мобильный веб и PWA
summary: Вход с iOS и Android по одноразовому QR-коду, установка Teleharness на домашний экран как PWA и push-уведомления.
where: ["{{ui:common.settings > settings.section.phone}} | #/settings/phone", "{{ui:common.settings > settings.section.notifications}} | #/settings/notifications"]
keywords: [телефон, iphone, айфон, мобильный, pwa, qr, подключение, tailscale, https, ios, safari, android, web push]
related: [getting-started, installation, telegram-and-notifications, voice-and-memory]
source: fa3403f290b5
---

Teleharness работает в мобильном Safari и Chrome как устанавливаемое веб-приложение (PWA): можно подтверждать запросы агентов, читать диффы, проверять Доску внимания и отправлять промпты вдали от компьютера.

## 1. Настройте доступ по HTTPS

По умолчанию Teleharness слушает только `127.0.0.1`. Для доступа с телефона используйте один из вариантов:

- **Tailscale Serve** (`tailscale serve --bg http://127.0.0.1:4170`, либо порт `4180`, если запускали через `npx teleharness`), или
- **Встроенный Caddy TLS** (`docker compose --profile selfhosted --profile tls up -d`).

Укажите HTTPS-адрес в переменной `TELEHARNESS_PUBLIC_URL` (например `https://agents.example.ts.net/teleharness/`) и перезапустите сервер. HTTPS обязателен для установки PWA, Web Push и захвата микрофона.

## 2. Подключите телефон по QR-коду

1. На компьютере откройте {{ui:common.settings > settings.section.phone}} (`#/settings/phone`).
2. Teleharness сгенерирует короткоживущий одноразовый QR-код и ссылку (`#/pair/:code`).
3. Отсканируйте QR-код камерой телефона — сессия авторизуется автоматически, вводить токен вручную не нужно.

![Экран подключения телефона с одноразовым QR-кодом](screenshot:desktop-light-pair)

## 3. Установите на домашний экран

- **iOS (Safari):** нажмите **Поделиться → На экран «Домой»** и откройте приложение с иконки.
- **Android (Chrome):** откройте меню браузера → **Установить приложение**.

![Мобильная PWA-версия Teleharness в тёмной теме](screenshot:phone-dark-home)

## 4. Включите push-уведомления

Откройте {{ui:common.settings > settings.section.notifications}} (`#/settings/notifications`) прямо на телефоне, чтобы получать Web Push, когда агент ждёт разрешения, завершил задачу или столкнулся с ошибкой. Можно задать тихие часы или подключить [Telegram-мост](telegram-and-notifications.md) для подтверждений одним нажатием.

> [!NOTE]
> Скачивание файлов в standalone-режиме iOS/Android PWA выполняется через авторизованный fetch с Web Share / Blob fallback, поэтому сессия не теряется.
