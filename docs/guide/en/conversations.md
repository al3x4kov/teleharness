---
title: Conversations, chat controls, files, and search
nav: Conversations
summary: Use the streamlined composer, header menu controls (context, permissions, thinking, MCP), file attachments with Office/PPTX preview, and SQLite FTS5 search.
where: ["{{ui:common.chats}} | #/", "{{ui:common.chat}} | #/chat/:id"]
keywords: [chat, composer, menu, context, compaction, thinking, effort, attachments, pptx, office, search, fts5, undo, edit]
related: [plan-first-and-permissions, cross-cli-relay, skills-and-right-panel, git-and-worktrees]
---

The chat screen keeps the message area clean while putting per-chat controls one tap away in the header menu.

## Composer and header `⋯` menu

Below the message box sit only the **Model** and **Agent** pills (plus **Plan** when Plan-First is toggled). Per-chat controls live inside the header {{ui:"⋯"}} ({{ui:chatMenu.actions}}) menu so the composer stays uncluttered on both desktop and mobile:

- **{{ui:chatMenu.context}}** — opens the context sheet showing exact token usage, fill percentage, subscription quota bar, and one-click context compaction.
- **{{ui:chatMenu.mode}}** — switches between {{ui:perm.ask.label}}, {{ui:perm.edits.label}}, and {{ui:perm.full.label}} for the next turn.
- **{{ui:chatMenu.effort}}** — adjusts reasoning / thinking effort on models that support it.
- **{{ui:chatMenu.mcp}}** — toggles which MCP servers are active for this conversation.
- **{{ui:relay.title}}**, **{{ui:chatMenu.git}}**, **{{ui:chatMenu.terminal}}**, **{{ui:chatMenu.pin}}**, and **{{ui:common.rename}}** — quick actions tied to the chat's working directory.

## Edit, undo, and tool steps

- Every user message has quick actions to **Copy**, **Edit** (resend from that turn), or **Undo** the turn.
- Tool calls, shell output, diffs, and spawned subagents stream as expandable cards so you can follow progress or inspect raw arguments without flooding the transcript.

## Attach files and preview Office documents

- Drag and drop files onto the chat window, paste screenshots directly from your clipboard (<kbd>Ctrl</kbd>+<kbd>V</kbd> / <kbd>Cmd</kbd>+<kbd>V</kbd>), or tap the attachment button.
- Images, code, Markdown, PDF, Word (`.docx`), Excel (`.xlsx`), and PowerPoint (`.pptx` slides, tables, embedded images, and speaker notes) open right inside Teleharness's built-in file viewer.

![In-app PowerPoint (.pptx) slide preview inside a chat](screenshot:phone-light-pptx)

## Full-text search across all chats

On {{ui:common.chats}} (`#/`), type in the search bar to search across all conversation titles and messages using Teleharness's built-in SQLite FTS5 trigram index. Clicking a match jumps straight to and highlights that exact message.

![Full-text SQLite FTS5 search with highlighted matches](screenshot:desktop-light-home-search)
