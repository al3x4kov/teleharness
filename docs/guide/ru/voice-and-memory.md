---
title: Голосовой режим и долговременная память Obsidian
nav: Голос и память
summary: Общайтесь с агентами голосом локально на CPU (Piper TTS и GigaAM STT) и подключите Obsidian vault для общей памяти и журнала переноса.
where: ["{{ui:common.settings > settings.section.voice}} | #/settings/voice"]
keywords: [голос, tts, stt, piper, gigaam, микрофон, obsidian, память, база знаний, журнал, kb]
related: [mobile-and-pwa, cross-cli-relay, installation]
source: 5ff31b737faa
---

Teleharness поддерживает два опциональных локальных модуля без отправки данных в облако: офлайн CPU-голос и интеграцию с Obsidian vault.

## Локальный голосовой режим на CPU

Голосовой режим работает локально через Python-воркер на **Piper TTS** (синтез речи) и **GigaAM v2 / Sherpa-ONNX STT** (распознавание речи) — без платных облачных API и без GPU.

1. Откройте {{ui:common.settings > settings.section.voice}} (`#/settings/voice`).
2. Выберите **{{ui:settings.voice.voice}}**, **{{ui:settings.voice.rate}}** и паузу автоотправки (**{{ui:settings.voice.pause}}**).
3. Включите **{{ui:settings.voice.short}}**, чтобы модель отвечала коротко и разговорно, не зачитывая вслух таблицы и блоки кода.
4. Нажмите **{{ui:settings.voice.play}}** для проверки звучания.
5. В чате нажмите кнопку волны при пустом поле ввода для непрерывного режима **{{ui:voice.mode.title}}**, либо удерживайте кнопку отправки для диктовки.

> [!NOTE]
> Для доступа к микрофону браузер требует HTTPS (или `localhost`). В Docker Compose модели голоса скачиваются один раз командой `docker compose --profile voice-init up`.

## Активный кэш памяти Obsidian

Задайте путь к вашему Obsidian vault в переменной `TELEHARNESS_KB_ROOT`, чтобы дать всем CLI-движкам общую долговременную память:

- **Проекты, решения и уроки:** Teleharness кэширует заметки проектов, архитектурные решения (`decisions/`) и уроки (`lessons/`), чтобы агенты не наступали на решённые грабли.
- **Журнал ходов для переноса между CLI:** переписка записывается в Markdown-файлы `journal/` внутри vault, обеспечивая точный [Cross-CLI Relay](cross-cli-relay.md) между Claude Code, Codex, Gemini ACP и OpenCode.
- **Полный контроль:** всё хранится обычными Markdown-файлами в вашем vault.

Структура каталогов и переменные окружения описаны в [Руководстве по установке](../../installation.ru.md).
