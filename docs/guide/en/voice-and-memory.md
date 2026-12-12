---
title: Voice mode and Obsidian persistent memory
nav: Voice & memory
summary: Talk to agents offline with local CPU Piper TTS and GigaAM STT, and connect an Obsidian vault for cross-session memory and handoff journals.
where: ["{{ui:common.settings > settings.section.voice}} | #/settings/voice"]
keywords: [voice, tts, stt, piper, gigaam, microphone, obsidian, memory, knowledge base, journal, kb]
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

## Obsidian active context cache

Set `TELEHARNESS_KB_ROOT` to your local Obsidian vault directory to give every CLI engine shared long-term memory:

- **Project & lessons lookup:** Teleharness maintains a compact cache of project notes, architecture decisions (`decisions/`), and lessons learned (`lessons/`) so agents avoid repeating solved mistakes.
- **Cross-CLI session journal:** turns are recorded as Markdown files in `journal/` inside your vault, enabling full-fidelity [Cross-CLI Relay](cross-cli-relay.md) between Claude Code, Codex, Gemini ACP, and OpenCode.
- **Zero cloud lock-in:** everything stays plain Markdown files in your own Obsidian vault.

See the [Installation Guide](../../installation.md#8-obsidian-active-cache-agent-memory--cross-engine-handoff) for the vault folder layout and environment variables.
