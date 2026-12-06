// BUG-503 (v2.25.2): L1 + L3 tests for context compaction summary content,
// ContextMeter/tokensOf/session reset after compaction, and post-compaction history bounds.
// Run: node --test tests/context-compaction-bug503.test.js
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as journalMod from "../lib/chat-journal.js";
import { ClaudeRunner } from "../lib/claude.js";
import { chatContext, chatTokens } from "../src/lib/context-cost.js";
import { compactFeed } from "../src/lib/exec-detail.js";
import { buildTurns } from "../src/lib/normalize.js";
import { spawnPortal } from "./helpers/spawn-server.mjs";
import { startFakeOpencodeV2 } from "./helpers/fake-opencode-v2.mjs";

const CLAUDE_FIXTURE = fileURLToPath(new URL("./fixtures/claude-fake.mjs", import.meta.url));
const cleanups = [];
after(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try { await fn(); } catch {}
  }
});

test("BUG-503 (L1): buildCompactSummary includes real turns, strips frontmatter & prior compaction markers, preserves Turn 1 goal when trimmed", () => {
  assert.equal(typeof journalMod.buildCompactSummary, "function", "buildCompactSummary must be exported from lib/chat-journal.js");
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const messages = [
    {
      info: { id: "u1", role: "user", time: { created: now - 60_000 } },
      parts: [{ id: "p1", type: "text", text: "Главная цель: починить кеширование токенов в server.js" }],
    },
    {
      info: { id: "a1", role: "assistant", modelID: "claude-sonnet-4-6", time: { created: now - 55_000, completed: now - 50_000 } },
      parts: [
        { id: "p2", type: "tool", tool: "edit", state: { status: "completed", input: { filePath: "/repo/server.js" } } },
        { id: "p3", type: "text", text: "Исправил portalRulesFor и добавил тест." },
      ],
    },
    {
      info: { id: "c1", role: "assistant", time: { created: now - 40_000, completed: now - 40_000 }, teleharness: { compacted: true, summaryChars: 287, estTokens: 72 } },
      parts: [{ id: "pc1", type: "text", text: "**Контекст сжат** — <details><summary>Резюме контекста</summary>OLD_MARKER_TEXT</details>" }],
    },
    {
      info: { id: "u2", role: "user", time: { created: now - 20_000 } },
      parts: [{ id: "p4", type: "text", text: "Теперь проверь сборку и стенд :4174" }],
    },
    {
      info: { id: "a2", role: "assistant", modelID: "claude-sonnet-4-6", time: { created: now - 10_000, completed: now - 5_000 } },
      parts: [{ id: "p5", type: "text", text: "Стенд :4174 зелёный, healthz OK." }],
    },
  ];

  const summary = journalMod.buildCompactSummary({
    id: "ses_demo",
    title: "Оптимизация токенов",
    dir: "/repo",
    messages,
    journalFile: "/vault/journal/2026-12-06-ses_demo.md",
  });

  assert.ok(summary.includes("Чат: Оптимизация токенов"));
  assert.ok(summary.includes("Полный журнал на диске: /vault/journal/2026-12-06-ses_demo.md"));
  assert.ok(summary.includes("Главная цель: починить кеширование токенов в server.js"), "must include user ask");
  assert.ok(summary.includes("Исправил portalRulesFor"), "must include assistant answer");
  assert.ok(summary.includes("/repo/server.js"), "must include changed file");
  assert.ok(summary.includes("Стенд :4174 зелёный"), "must include latest turn");
  assert.equal(summary.includes("OLD_MARKER_TEXT"), false, "prior compaction markers must be excluded");
  assert.equal(summary.includes("updated:"), false, "YAML frontmatter must be stripped");
  assert.equal(summary.includes("Полная история чата:"), false, "journal boilerplate must be stripped");

  // Long conversation trimming: still preserves Turn 1 goal and latest turn under 6200 chars
  const longMsgs = [
    messages[0],
    {
      info: { id: "a_mid", role: "assistant", time: { created: now - 30_000, completed: now - 25_000 } },
      parts: [{ id: "pm", type: "text", text: "Длинный промежуточный шаг.\n".repeat(400) }],
    },
    messages[3],
    messages[4],
  ];
  const longSummary = journalMod.buildCompactSummary({
    id: "ses_long",
    title: "Длинный чат",
    dir: "/repo",
    messages: longMsgs,
    journalFile: "/vault/journal/2026-12-06-ses_long.md",
  });
  assert.ok(longSummary.length <= 6200, `summary must fit 6200 chars, got ${longSummary.length}`);
  assert.ok(longSummary.includes("Главная цель: починить кеширование токенов"), "trimmed summary must preserve Turn 1 goal");
  assert.ok(longSummary.includes("Стенд :4174 зелёный"), "trimmed summary must preserve latest turn");
});

test("BUG-503 (L1): chatContext stops at teleharness.compacted marker and respects session.compacted without falling back to stale tokens", () => {
  const cfg = {
    models: [{ providerID: "acp-antigravity", id: "gemini-4-neon-medium", contextLimit: 1_048_576 }],
  };
  const preMsg = {
    info: {
      id: "a1",
      role: "assistant",
      providerID: "acp-antigravity",
      modelID: "gemini-4-neon-medium",
      contextWindow: 1_048_576,
      tokens: { input: 200_000, output: 10_000, cache: { read: 2_000_000, write: 0 }, context: 205_107 },
    },
    parts: [{ type: "text", text: "done" }],
  };
  const compactMsg = {
    info: {
      id: "c1",
      role: "assistant",
      providerID: "acp-antigravity",
      modelID: "gemini-4-neon-medium",
      contextWindow: 1_048_576,
      teleharness: { compacted: true, summaryChars: 4800, estTokens: 1200 },
    },
    parts: [{ type: "text", text: "**Контекст сжат**" }],
  };
  const session = {
    id: "s1",
    tokens: { input: 200_000, output: 10_000, cache: { read: 2_000_000, write: 0 } },
    contextUsed: 1200,
    contextWindow: 1_048_576,
    compacted: true,
    teleharness: { model: { providerID: "acp-antigravity", modelID: "gemini-4-neon-medium" } },
  };

  // Before compact: warns (>160K)
  const before = chatContext([preMsg], cfg, session);
  assert.equal(before.used, 205_107);
  assert.equal(before.longCtxWarn, true);

  // Immediately after compact: resets to estTokens, clears warn/longCtxWarn, keeps total tokens
  const afterCompact = chatContext([preMsg, compactMsg], cfg, session);
  assert.equal(afterCompact.used, 1200);
  assert.equal(afterCompact.window, 1_048_576);
  assert.equal(afterCompact.warn, false);
  assert.equal(Boolean(afterCompact.longCtxWarn), false);
  assert.equal(afterCompact.compacted, true);
  assert.equal(chatTokens([preMsg, compactMsg], session), 2_210_000);

  // Session-only fallback (before messages loaded): respects session.compacted instead of summing session.tokens
  const sessOnly = chatContext([], cfg, session);
  assert.equal(sessOnly.used, 1200);
  assert.equal(sessOnly.compacted, true);
  assert.equal(Boolean(sessOnly.longCtxWarn), false);
});

test("BUG-503 (L1/L3): ClaudeRunner.resetContext records estTokens/contextWindow, resets tokensOf().contextUsed, and trims post-compaction fallback", async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "th-bug503-runner-"));
  cleanups.push(() => fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const storePath = path.join(tmp, "claude.json");
  const now = Date.now();
  fs.writeFileSync(storePath, JSON.stringify({
    version: 1,
    sessions: {
      c_cmp1: {
        directory: tmp,
        claudeSid: "cli_old_123",
        updatedAt: now - 5000,
        messages: [
          { info: { id: "u1", sessionID: "c_cmp1", role: "user", time: { created: now - 9000 } }, parts: [{ id: "pu1", messageID: "u1", type: "text", text: "Старый ход до сжатия" }] },
          {
            info: {
              id: "a1", sessionID: "c_cmp1", role: "assistant", providerID: "anthropic", modelID: "claude-sonnet-4-6",
              time: { created: now - 8000, completed: now - 7000 },
              contextWindow: 1_000_000,
              tokens: { input: 50_000, output: 2_000, cache: { read: 180_000, write: 10_000 }, context: 240_000 },
            },
            parts: [{ id: "pa1", messageID: "a1", type: "text", text: "Старый ответ" }],
          },
        ],
      },
    },
  }));
  const events = [];
  const hub = { emit: (e) => events.push(e) };
  const runner = new ClaudeRunner({ hub, storePath, binPath: CLAUDE_FIXTURE, keepaliveMs: 1000 });

  const tokBefore = runner.tokensOf("c_cmp1");
  assert.equal(tokBefore.contextUsed, 240_000);
  assert.equal(tokBefore.compacted, undefined);

  // Compact!
  const summaryText = "Чат: тест\n\n## Ход 1\n**Запрос**\nСделать фикс\n**Ответ**\nГотово ".repeat(10);
  const r = runner.resetContext("c_cmp1", summaryText, { dir: tmp, modelID: "claude-sonnet-4-6", providerID: "anthropic" });
  assert.equal(r.ok, true);
  assert.ok(r.estTokens > 0, "resetContext must return estTokens");

  const tokAfter = runner.tokensOf("c_cmp1");
  assert.equal(tokAfter.compacted, true, "tokensOf must mark session as compacted");
  assert.equal(tokAfter.contextUsed, r.estTokens, "tokensOf must reset contextUsed to estTokens");
  assert.equal(tokAfter.contextWindow, 1_000_000, "tokensOf must preserve contextWindow");
  assert.equal(tokAfter.total, 242_000, "tokensOf must preserve cumulative total spent tokens");

  const cmpEvt = events.find((e) => e.type === "teleharness.compacted");
  assert.ok(cmpEvt, "teleharness.compacted emitted");
  assert.equal(cmpEvt.properties.estTokens, r.estTokens);
  assert.equal(cmpEvt.properties.contextWindow, 1_000_000);
});

test("BUG-503 (L3): POST /teleharness/api/session/:id/compact returns real conversation content in fork and in-place modes and resets /api/session contextUsed", async () => {
  const ADMIN = "a".repeat(20) + "-bug503-tok-" + "9".repeat(24);
  const OC_PWD = "oc2-secret";
  const now = Date.now();
  const up = await startFakeOpencodeV2({
    password: OC_PWD,
    sessions: [
      {
        id: "ses_oc_cmp",
        title: "OpenCode Compact Chat",
        location: { directory: "/tmp/proj-cmp" },
        time: { created: now - 10_000, updated: now },
      },
      {
        id: "ses_cl_cmp",
        title: "Claude Compact Chat",
        location: { directory: "/tmp/proj-cmp" },
        time: { created: now - 10_000, updated: now },
      },
    ],
    messages: {
      ses_oc_cmp: [
        {
          id: "m_u1",
          sessionID: "ses_oc_cmp",
          type: "user",
          time: { created: now - 8000 },
          text: "Проверь утечку токенов в oc-client.js",
        },
        {
          id: "m_a1",
          sessionID: "ses_oc_cmp",
          type: "assistant",
          time: { created: now - 7000, completed: now - 6000 },
          content: [{ id: "pa1", type: "text", text: "Найдена утечка в buildCompactSummary — исправлено." }],
        },
      ],
      ses_cl_cmp: [],
    },
  });
  cleanups.push(() => up.close());

  const srv = await spawnPortal({
    upstream: up.url,
    env: {
      TELEHARNESS_ADMIN_TOKEN: ADMIN,
      TELEHARNESS_OC_API: "v2",
      TELEHARNESS_OC_PASSWORD: OC_PWD,
      TELEHARNESS_CLAUDE_BIN: CLAUDE_FIXTURE,
    },
  });
  cleanups.push(() => srv.stop());

  const headers = { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" };

  // 1) OpenCode fork mode: handoffPrompt must contain actual turns, not just 3 header lines
  const rFork = await fetch(`${srv.base}/teleharness/api/session/ses_oc_cmp/compact`, {
    method: "POST",
    headers,
    body: JSON.stringify({ mode: "compact" }),
  });
  assert.equal(rFork.status, 200);
  const forkJson = await rFork.json();
  assert.equal(forkJson.mode, "fork");
  assert.ok(forkJson.handoffPrompt.includes("Проверь утечку токенов в oc-client.js"), `fork handoffPrompt missing user turn: ${forkJson.handoffPrompt}`);
  assert.ok(forkJson.handoffPrompt.includes("Найдена утечка в buildCompactSummary"), `fork handoffPrompt missing assistant turn: ${forkJson.handoffPrompt}`);
  assert.ok(forkJson.summaryChars > 150, `expected non-trivial summaryChars, got ${forkJson.summaryChars}`);

  // 2) Claude runner in-place compact mode: run 1 real turn, then compact, then check message & /api/session
  const rPrompt = await fetch(`${srv.base}/teleharness/api/session/ses_cl_cmp/prompt`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: { providerID: "anthropic", modelID: "claude-sonnet-4-6" },
      parts: [{ type: "text", text: "Собери статистику токенов по BUG-503" }],
    }),
  });
  assert.equal(rPrompt.status, 204);

  // Wait for turn to finish
  let msgsBefore = [];
  for (let i = 0; i < 60; i++) {
    const r = await fetch(`${srv.base}/teleharness/api/session/ses_cl_cmp/message`, { headers });
    msgsBefore = await r.json();
    if (msgsBefore.some((m) => m.info?.role === "assistant" && m.info?.time?.completed)) break;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  assert.ok(msgsBefore.length >= 2, "expected user + assistant messages before compact");

  const rCompact = await fetch(`${srv.base}/teleharness/api/session/ses_cl_cmp/compact`, {
    method: "POST",
    headers,
    body: JSON.stringify({ mode: "compact" }),
  });
  assert.equal(rCompact.status, 200);
  const cmpJson = await rCompact.json();
  assert.equal(cmpJson.ok, true);
  assert.equal(cmpJson.mode, "compact");
  assert.ok(cmpJson.estTokens > 0);

  const rMsgsAfter = await fetch(`${srv.base}/teleharness/api/session/ses_cl_cmp/message`, { headers });
  const msgsAfter = await rMsgsAfter.json();
  const marker = msgsAfter.at(-1);
  assert.equal(marker?.info?.teleharness?.compacted, true);
  assert.equal(marker?.info?.teleharness?.estTokens, cmpJson.estTokens);
  const markerText = marker.parts.map((p) => p.text).join("\n");
  assert.ok(markerText.includes("Собери статистику токенов по BUG-503"), `compact marker missing real turn text:\n${markerText}`);

  // GET /api/session must reflect compacted=true and reset contextUsed (not stale pre-compact usage)
  const rList = await fetch(`${srv.base}/teleharness/api/session`, { headers });
  const list = await rList.json();
  const clSess = list.find((s) => s.id === "ses_cl_cmp");
  assert.equal(clSess?.compacted, true);
  assert.equal(clSess?.contextUsed, cmpJson.estTokens);
});

test("BUG-503 (L1): compactFeed and buildTurns keep teleharness.compacted marker separate from preceding assistant turn", () => {
  const base = 1_796_560_000_000;
  const msgs = [
    { info: { id: "u1", role: "user", time: { created: base } }, parts: [{ id: "pu1", type: "text", text: "Проверь сброс" }] },
    {
      info: {
        id: "a1",
        role: "assistant",
        time: { created: base + 1000, completed: base + 20_000 },
        tokens: { input: 168_000, output: 1_400, total: 169_400 },
        contextWindow: 200_000,
      },
      parts: [{ id: "pa1", type: "text", text: "Сброс реализован и готов к проверке." }],
    },
    {
      info: {
        id: "msgc_c_1",
        role: "assistant",
        time: { created: base + 240_000, completed: base + 240_000 },
        contextWindow: 200_000,
        teleharness: { compacted: true, summaryChars: 885, estTokens: 222 },
      },
      parts: [{ id: "pc1", type: "text", text: "**Контекст сжат** — резюме (885 симв.)." }],
    },
  ];

  // compactFeed must preserve the preceding assistant reply AND render the compaction marker separately
  const { messages: feed } = compactFeed(msgs, { busy: false });
  assert.equal(feed.length, 3, "compactFeed must not merge compacted marker with previous assistant reply");
  assert.equal(feed[1].parts[0].text, "Сброс реализован и готов к проверке.");
  assert.equal(feed[2].info.teleharness?.compacted, true);

  // buildTurns must keep a1's tokens/duration on a1 and give the compacted marker its own zero-token turn
  const turns = buildTurns(msgs, { busy: false });
  const tA1 = turns.get("a1");
  const tMarker = turns.get("msgc_c_1");
  assert.notEqual(tA1, tMarker, "compacted marker must not share turn object with preceding assistant message");
  assert.equal(tA1.tokensIn, 168_000);
  assert.equal(tA1.durationMs, 20_000);
  assert.equal(tMarker.tokensIn, 0);
  assert.equal(tMarker.tokensOut, 0);
  assert.equal(tMarker.durationMs, null);
});

