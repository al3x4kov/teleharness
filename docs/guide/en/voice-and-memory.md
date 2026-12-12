---
title: Voice mode and Obsidian persistent memory
nav: Voice & memory
summary: Talk to agents offline with local CPU Piper TTS and GigaAM STT, and connect an Obsidian vault for cross-session memory and handoff journals.
where: ["{{ui:common.settings > settings.section.voice}} | #/settings/voice"]
keywords: [voice, tts, stt, piper, piper-tts, venv, gigaam, microphone, obsidian, memory, knowledge base, journal, kb]
related: [mobile-and-pwa, cross-cli-relay, installation]
---

Teleharness includes two optional local add-ons that keep your data on your own machine: offline CPU voice conversation and an Obsidian vault memory cache.

## Local CPU Voice mode

Voice mode runs locally via a Python worker using **Piper TTS** (speech synthesis) and **GigaAM v2 / Sherpa-ONNX STT** (speech recognition) — no cloud audio APIs and no GPU required.

1. Open {{ui:common.settings > settings.section.voice}} (`#/settings/voice`).
2. Choose **{{ui:settings.voice.voice}}**, **{{ui:settings.voice.rate}}**, and silence auto-send pause (**{{ui:settings.voice.pause}}**).
3. Enable **{{ui:settings.voice.short}}** so models reply concisely without reading code blocks or Markdown tables aloud.
4. Click **{{ui:settings.voice.play}}** to preview the voice.
5. In any chat, tap the wave icon when the input field is empty to enter hands-free **{{ui:voice.mode.title}}**, or hold the send button for push-to-talk dictation.

> [!NOTE]
> Browsers require HTTPS (or `localhost`) for microphone access. In Docker Compose, download the offline voice models once with `docker compose --profile voice-init up`.

### Manual Python venv setup (Linux / macOS)

Teleharness looks for the voice worker under `~/.teleharness/voice/` by default (override via `TELEHARNESS_VOICE_PYTHON` and `TELEHARNESS_VOICE_MODELS`; set `TELEHARNESS_VOICE=0` to disable):

```bash
mkdir -p ~/.teleharness/voice/models/piper ~/.teleharness/voice/models/gigaam
python3 -m venv ~/.teleharness/voice/venv
~/.teleharness/voice/venv/bin/pip install --upgrade pip
~/.teleharness/voice/venv/bin/pip install piper-tts sherpa-onnx numpy
```

Place Piper `.onnx` + `.onnx.json` voice files in `models/piper/` and GigaAM v2 (`model.int8.onnx` + `tokens.txt`) in `models/gigaam/sherpa-onnx-nemo-ctc-giga-am-v2-russian-2025-04-19/`. See [`ops/voice/README.md`](../../../ops/voice/README.md) for Windows PowerShell commands and optional Russian stress dictionaries.

## Obsidian active context cache

Set `TELEHARNESS_KB_ROOT=/path/to/your/Obsidian/agents` in `.env` (defaults to `off`) to give every CLI engine shared long-term memory without cloud lock-in:

```text
<TELEHARNESS_KB_ROOT>/
├── _index.md                 # Optional global rules referenced on turn 1
├── projects/<repo-slug>.md   # Per-repository notes injected on turn 1
├── tasks/                    # Active tasks (frontmatter: status: active)
├── decisions/                # Architectural decisions
├── lessons/                  # Active lessons learned (status: active)
├── sessions/                 # Short automatic session digests per directory
└── journal/                  # Full per-chat turn logs (<YYYY-MM-DD>-<id>.md) for Cross-CLI Relay
```

- **Compact turn-1 snapshot:** on a chat's first turn, Teleharness injects up to `3,500` characters of matching project notes, active tasks, relevant lessons, and pointers to recent digests (`sessions/`), stored separately from your prompt text.
- **Cross-CLI session journal:** completed turns append to `journal/<date>-<chatId>.md`, powering high-fidelity [Cross-CLI Relay](cross-cli-relay.md) between Claude Code, Codex, ACP agents, and OpenCode.
- **Tenant isolation:** non-admin users only see their own `obsidianRoot` (defaults to `TELEHARNESS_TENANT_VAULT/<user>`), never the admin vault.

See the [Installation Guide](../../installation.md#8-obsidian-active-cache-agent-memory--cross-engine-handoff) for additional environment variables.
