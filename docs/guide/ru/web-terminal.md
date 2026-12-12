---
title: Работа с веб-терминалом (PTY)
nav: Веб-терминал
summary: Интерактивная оболочка хоста с компьютера и телефона через WebSocket с fallback на SSE и панелью мобильных модификаторов.
who: Только для администратора. Обычные пользователи не имеют доступа к #/terminal и его API.
where: ["{{ui:chatMenu.terminal}} | #/terminal", "{{ui:chatMenu.actions > chatMenu.terminal}} | #/chat/:id"]
keywords: [терминал, pty, shell, bash, zsh, websocket, sse, мобильные клавиши, ctrl, esc, tab]
related: [mobile-and-pwa, workspaces, users-and-systemd]
source: 536d8623e699
---

Когда нужно быстро выполнить команду, посмотреть логи или авторизовать CLI (`claude login`, `codex login`, `gh auth login`) без отдельного SSH-клиента, используйте встроенный **{{ui:chatMenu.terminal}}**.

## Запуск сессии оболочки

1. Откройте {{ui:chatMenu.terminal}} (`#/terminal`) из бокового меню или выберите {{ui:"⋯"}} → **{{ui:chatMenu.terminal}}** в шапке чата, чтобы сразу оказаться в его рабочей папке.
2. Teleharness подключает настоящий PTY через WebSocket с автоматическим fallback на SSE + POST, если прокси режет WebSocket.
3. Открывайте несколько вкладок для параллельных задач.

![Встроенный веб-терминал (PTY) в Teleharness](screenshot:desktop-light-terminal)

## Мобильная панель клавиш-модификаторов

На смартфонах и планшетах над экранной клавиатурой выводится панель с клавишами, которых нет на мобильной клавиатуре: <kbd>Esc</kbd>, <kbd>Tab</kbd>, залипающий <kbd>Ctrl</kbd> (для <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>D</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd>) и стрелки навигации.

> [!WARNING]
> Веб-терминал выполняет команды от имени системного пользователя сервиса Teleharness. Доступ разрешён только администратору; для удалённой работы используйте Tailscale или HTTPS.
