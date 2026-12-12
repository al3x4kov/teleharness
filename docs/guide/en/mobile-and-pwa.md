---
title: Connect a phone and install the PWA
nav: Mobile & PWA
summary: Pair an iOS or Android phone with a one-time QR code, install Teleharness as a home-screen PWA, and receive approval alerts.
where: ["{{ui:common.settings > settings.section.phone}} | #/settings/phone", "{{ui:common.settings > settings.section.notifications}} | #/settings/notifications"]
keywords: [phone, iphone, mobile, pwa, qr, pair, tailscale, https, ios, safari, android, web push]
related: [getting-started, installation, telegram-and-notifications, voice-and-memory]
---

Teleharness works in mobile Safari and Chrome as an installable Progressive Web App (PWA) so you can approve tool calls, read diffs, check the Attention Board, or send a follow-up prompt away from your desk.

## 1. Expose Teleharness over HTTPS

By default Teleharness listens only on `127.0.0.1`. For phone access, use either:

- **Tailscale Serve** (`tailscale serve --bg http://127.0.0.1:4170`, or port `4180` if launched via `npx teleharness`), or
- **Bundled Caddy TLS** (`docker compose --profile selfhosted --profile tls up -d`).

Set `TELEHARNESS_PUBLIC_URL` to your HTTPS address (for example `https://agents.example.ts.net/teleharness/`) and restart the server. HTTPS is required by browsers for PWA install, Web Push notifications, and microphone capture.

## 2. Pair your phone with a QR code

1. On desktop, open {{ui:common.settings > settings.section.phone}} (`#/settings/phone`).
2. Teleharness generates a short-lived single-use pairing QR code and link (`#/pair/:code`).
3. Scan the QR code with your phone camera. Your phone signs in automatically without typing a token.

![Phone pairing screen with one-time QR code](screenshot:desktop-light-pair)

## 3. Add to your home screen

- **iOS (Safari):** tap **Share → Add to Home Screen** and open the installed icon.
- **Android (Chrome):** tap the browser menu → **Install app** (or **Add to Home screen**).

![Teleharness mobile PWA home screen in dark mode](screenshot:phone-dark-home)

## 4. Enable push notifications

Open {{ui:common.settings > settings.section.notifications}} (`#/settings/notifications`) on your phone to subscribe to Web Push alerts when an agent asks for permission, finishes a long run, or hits an error. You can also configure quiet hours or pair [Telegram Bridge](telegram-and-notifications.md) for one-tap approvals outside the browser.

> [!NOTE]
> Downloaded files in standalone iOS/Android PWA mode use authenticated fetch with Web Share / Blob fallback so you stay signed in without losing your session.
