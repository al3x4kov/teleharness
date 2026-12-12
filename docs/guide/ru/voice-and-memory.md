---
title: Голосовой режим и долговременная память Obsidian
nav: Голос и память
summary: Общайтесь с агентами голосом локально на CPU (Piper TTS и GigaAM STT) и подключите Obsidian vault для общей памяти и журнала переноса.
where: ["{{ui:common.settings > settings.section.voice}} | #/settings/voice"]
keywords: [голос, tts, stt, piper, piper-tts, venv, gigaam, микрофон, obsidian, обсидиан, память, база знаний, журнал, kb]
related: [mobile-and-pwa, cross-cli-relay, installation]
source: 60a2b1e53b5a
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

### Ручная настройка Python venv (Linux / macOS)

По умолчанию Teleharness ищет воркер и модели в `~/.teleharness/voice/` (можно переопределить через `TELEHARNESS_VOICE_PYTHON` и `TELEHARNESS_VOICE_MODELS`; `TELEHARNESS_VOICE=0` полностью отключает модуль):

```bash
mkdir -p ~/.teleharness/voice/models/piper ~/.teleharness/voice/models/gigaam
python3 -m venv ~/.teleharness/voice/venv
~/.teleharness/voice/venv/bin/pip install --upgrade pip
~/.teleharness/voice/venv/bin/pip install piper-tts sherpa-onnx numpy
```

Положите файлы голосов Piper (`.onnx` + `.onnx.json`) в `models/piper/`, а модель GigaAM v2 (`model.int8.onnx` + `tokens.txt`) в `models/gigaam/sherpa-onnx-nemo-ctc-giga-am-v2-russian-2025-04-19/`. Команды для Windows PowerShell и опциональный словарь ударений описаны в [`ops/voice/README.md`](../../../ops/voice/README.md).

## Активный кэш памяти Obsidian

Задайте `TELEHARNESS_KB_ROOT=/path/to/your/Obsidian/agents` в `.env` (по умолчанию `off`), чтобы дать всем CLI-движкам общую долговременную память в обычных Markdown-файлах:

```text
<TELEHARNESS_KB_ROOT>/
├── _index.md                 # Опциональные общие правила (ссылка на 1-м ходе)
├── projects/<repo-slug>.md   # Проектная заметка, подмешиваемая на 1-м ходе
├── tasks/                    # Активные задачи (frontmatter: status: active)
├── decisions/                # Архитектурные решения
├── lessons/                  # Активные уроки и грабли (status: active)
├── sessions/                 # Короткие автоматические дайджесты по папкам
└── journal/                  # Полные журналы ходов (<YYYY-MM-DD>-<id>.md) для Cross-CLI Relay
```

- **Компактный снапшот на первом ходе:** Teleharness подмешивает до `3 500` символов релевантных заметок проекта, активных задач, уроков и ссылок на прошлые дайджесты (`sessions/`), отдельно от текста вашего запроса.
- **Журнал ходов для переноса между CLI:** завершённые ходы дописываются в `journal/<date>-<chatId>.md`, обеспечивая точный [Перенос между CLI](cross-cli-relay.md) между Claude Code, Codex, ACP и OpenCode.
- **Изоляция тенантов:** обычные пользователи работают только со своим `obsidianRoot` (по умолчанию `TELEHARNESS_TENANT_VAULT/<user>`) и никогда не видят vault администратора.

Дополнительные переменные окружения описаны в [Руководстве по установке](../../installation.ru.md#8-активный-кэш-obsidian-память-агентов-и-журнал-переключений).
