// v2.25.1: L1/L3 tests for FEAT-20.41 (per-model & per-slice token counts in Costs)
// and BUG-501 (chat context & spent tokens across all 4 engines: opencode, claude, codex, acp).
// Run: node --test tests/tokens-all-engines.test.js
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { CostLedger } from "../lib/cost/ledger.js";
import { CostReports, resolvePeriod } from "../lib/cost/report.js";
import { acpContextLimit, acpProviderCatalog } from "../lib/acp-registry.js";
import { runAcpChat } from "../lib/acp-chat.js";
import { claudeTurnUsage, translateEvent, ClaudeRunner } from "../lib/claude.js";
import { chatContext, chatTokens } from "../src/lib/context-cost.js";

const TMP = mkdtempSync(path.join(tmpdir(), "teleharness-v2251-tokens-"));
after(() => {
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
});

test("FEAT-20.41: CostReports exposes tokens & tokensTotal across all summary slices, users, run, chat, and sessionTokensMap", () => {
  const now = Date.UTC(2026, 11, 6, 10, 0, 0);
  const ledger = new CostLedger({ file: ":memory:", now: () => now, log: () => {} });
  const reports = new CostReports({ ledger, now: () => now, userName: (id) => id === "u1" ? "Admin" : "User", titleOf: (sid) => `Chat ${sid}` });
  const period = resolvePeriod({ period: "month" }, ledger.tz(), now);

  const mkNorm = (model, { in: ti = 0, out: to = 0, reason = 0, cacheRead = 0, w5m = 0, w1h = 0, context = 0 }) => ({
    status: "ok",
    byModel: [{ model, in: ti, out: to, reason, cacheRead, w5m, w1h }],
    tokens: { in: ti, out: to, reason, cacheRead, w5m, w1h, context },
    engineCostMicro: null,
    engineCostBasis: null,
    partial: false,
  });

  // 1) Priced Claude turn (with cache)
  ledger.record({
    engine: "claude", answerId: "a1", sid: "s-claude", parentSid: null,
    userId: "u1", project: "/work/p1", providerId: "anthropic", modelId: "claude-sonnet-4-6",
    completedAt: now - 3000,
    norm: mkNorm("claude-sonnet-4-6", { in: 1_000, out: 500, reason: 0, cacheRead: 90_000, w5m: 8_500, w1h: 0, context: 99_500 }),
  });
  // 2) Unpriced OpenCode model (glm-5.4) — micro=0, noDataReason="no-price", large token count
  ledger.record({
    engine: "opencode", answerId: "a2", sid: "s-oc", parentSid: null,
    userId: "u1", project: "/work/p1", providerId: "zai-coding-plan", modelId: "glm-5.4",
    completedAt: now - 2000,
    norm: mkNorm("glm-5.4", { in: 500_000, out: 100_000, reason: 50_000, cacheRead: 10_000_000, w5m: 0, w1h: 0, context: 120_000 }),
  });
  // 3) ACP turn (antigravity gemini-4-neon-medium, no-price)
  ledger.record({
    engine: "acp", answerId: "a3", sid: "s-acp", parentSid: null,
    userId: "u1", project: "/work/p2", providerId: "acp-antigravity", modelId: "gemini-4-neon-medium",
    completedAt: now - 1000,
    norm: mkNorm("gemini-4-neon-medium", { in: 200_000, out: 10_000, reason: 5_000, cacheRead: 50_000, w5m: 0, w1h: 0, context: 250_000 }),
  });
  // 4) Codex turn inside a Temporal run
  ledger.registerStep({ sid: "s-codex", runId: "wf-1", stepId: "step-1", userId: "u2" });
  ledger.record({
    engine: "codex", answerId: "a4", sid: "s-codex", parentSid: null,
    userId: "u2", project: "/work/p2", providerId: "openai-codex", modelId: "gpt-5-codex",
    completedAt: now - 500,
    norm: mkNorm("gpt-5-codex", { in: 40_000, out: 8_000, reason: 2_000, cacheRead: 30_000, w5m: 0, w1h: 0, context: 70_000 }),
  });

  const sum = reports.summary({ period, withSubs: true });
  // Root tokens.total
  const expectedTotal = (1_000 + 500 + 90_000 + 8_500) + (500_000 + 100_000 + 50_000 + 10_000_000) + (200_000 + 10_000 + 5_000 + 50_000) + (40_000 + 8_000 + 2_000 + 30_000);
  assert.equal(sum.tokens.total, expectedTotal);

  // byModel includes tokensTotal & tokens breakdown for both priced and no-price models
  const glm = sum.byModel.find((m) => m.model === "glm-5.4");
  assert.ok(glm, "glm-5.4 present in byModel");
  assert.ok(glm.micro > 0, "glm-5.4 has price in builtin table");
  assert.equal(glm.tokensTotal, 10_650_000);
  assert.equal(glm.tokens.cacheRead, 10_000_000);
  assert.equal(glm.tokens.reason, 50_000);

  const acpM = sum.byModel.find((m) => m.model === "gemini-4-neon-medium");
  assert.ok(acpM, "gemini-4-neon-medium present in byModel");
  assert.equal(acpM.micro, 0, "unpriced model has micro === 0");
  assert.equal(acpM.noPrice, true, "unpriced model flagged noPrice");
  assert.equal(acpM.tokensTotal, 265_000);

  // byEngine, byProject, topChats, runs, byDay all expose tokensTotal
  assert.equal(sum.byEngine.find((e) => e.engine === "acp").tokensTotal, 265_000);
  assert.equal(sum.byEngine.find((e) => e.engine === "claude").tokensTotal, 100_000);
  assert.equal(sum.byProject.find((p) => p.project === "/work/p1").tokensTotal, 10_750_000);
  assert.equal(sum.topChats.find((c) => c.sid === "s-claude").tokensTotal, 100_000);
  assert.equal(sum.runs.find((r) => r.runId === "wf-1").tokensTotal, 80_000);
  assert.ok(sum.byDay.some((d) => d.tokensTotal === expectedTotal));

  // users() & run() & chat()
  const users = reports.users(period);
  assert.equal(users.find((u) => u.userId === "u1").tokensTotal, 10_750_000 + 265_000);
  assert.equal(users.find((u) => u.userId === "u2").tokensTotal, 80_000);

  const run = reports.run("wf-1");
  assert.equal(run.totalTokens, 80_000);
  assert.equal(run.steps[0].tokensTotal, 80_000);

  const chat = reports.chat("s-acp", { admin: true });
  assert.equal(chat.tokens.reason, 5_000);
  assert.equal(chat.byModel[0].tokens, 265_000);

  // sessionTokensMap() returns tokens + contextUsed for all 4 engines and caches by epoch
  const smap = reports.sessionTokensMap();
  assert.equal(smap.get("s-claude").total, 100_000);
  assert.equal(smap.get("s-claude").contextUsed, 99_500);
  assert.equal(smap.get("s-acp").total, 265_000);
  assert.equal(smap.get("s-acp").contextUsed, 250_000);
  assert.equal(smap.get("s-codex").total, 80_000);
  assert.equal(smap.get("s-codex").contextUsed, 70_000);
  assert.equal(reports.sessionTokensMap(), smap, "cached by ledger epoch");

  ledger.close();
});

test("BUG-501: acpContextLimit & acpProviderCatalog populate limit.context for ACP models", () => {
  assert.equal(acpContextLimit("antigravity", { modelId: "gemini-4-neon-medium" }), 1_000_000);
  assert.equal(acpContextLimit("github-copilot-cli", { modelId: "gpt-5-codex" }), 258_000);
  assert.equal(acpContextLimit("github-copilot-cli", { modelId: "claude-sonnet-4-6" }), 200_000);
  assert.equal(acpContextLimit("antigravity", { modelId: "custom", contextWindow: 512_000 }), 512_000);

  const cat = acpProviderCatalog({ all: [], connected: [], default: {} }, ["antigravity"], {
    antigravity: {
      availableModels: [{ modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon" }],
      currentModelId: "gemini-4-neon-medium",
      promptCapabilities: { image: true },
    },
  });
  const prov = cat.all.find((p) => p.id === "acp-antigravity");
  assert.equal(prov.models["gemini-4-neon-medium"].limit.context, 1_000_000);
});

test("BUG-501: runAcpChat captures usage_update (used/size) and session/prompt usage", async () => {
  const fakeScript = path.join(TMP, "fake-acp-usage.mjs");
  writeFileSync(fakeScript, `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} } } });
  if (m.method === "session/new") return send({ id: m.id, result: { sessionId: "acp-s1" } });
  if (m.method === "session/set_model") return send({ id: m.id, result: {} });
  if (m.method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: "acp-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi!" } } } });
    send({ method: "session/update", params: { sessionId: "acp-s1", update: { sessionUpdate: "usage_update", used: 147000, size: 1000000 } } });
    return send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 147000, outputTokens: 2100, cachedReadTokens: 80000, thoughtTokens: 1200 } } });
  }
});
`);
  const child = spawn(process.execPath, [fakeScript], { stdio: ["pipe", "pipe", "pipe"] });
  let text = "";
  try {
    const res = await runAcpChat(child, {
      cwd: TMP,
      agent: "antigravity",
      admin: true,
      prompt: "hello",
      modelId: "gemini-4-neon-medium",
      onText: (c) => { text += c; },
    });
    assert.equal(text, "Hi!");
    assert.equal(res.contextUsed, 147_000);
    assert.equal(res.contextWindow, 1_000_000);
    assert.equal(res.usage.inputTokens, 147_000);
    assert.equal(res.usage.cachedReadTokens, 80_000);
    assert.equal(res.usage.thoughtTokens, 1_200);
  } finally {
    child.kill();
  }
});

test("BUG-501: claudeTurnUsage supports ACP context_tokens and reasoning_tokens without changing Claude behavior", () => {
  const sig = translateEvent({
    type: "result",
    subtype: "success",
    result: "done",
    usage: { input_tokens: 147_000, output_tokens: 2_100, reasoning_tokens: 1_200, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 0 },
    context_tokens: 147_000,
    modelUsage: { "gemini-4-neon-medium": { contextWindow: 1_000_000 } },
  });
  const out = claudeTurnUsage(sig, null, "gemini-4-neon-medium");
  assert.equal(out.tokens.context, 147_000);
  assert.equal(out.tokens.reasoning, 1_200);
  assert.equal(out.tokens.total, 147_000 + 2_100 + 1_200 + 80_000);
  assert.equal(out.contextWindow, 1_000_000);
});

test("BUG-501: ClaudeRunner.tokensOf(sid) aggregates multi-turn tokens, contextUsed, and contextWindow", () => {
  const dir = path.join(TMP, "runner-tok");
  mkdirSync(dir, { recursive: true });
  const storePath = path.join(dir, "claude-sessions.json");
  writeFileSync(storePath, JSON.stringify({
    version: 1,
    sessions: {
      "s-cl": {
        directory: dir,
        messages: [
          { info: { role: "user" }, parts: [] },
          { info: { role: "assistant", contextWindow: 200_000, tokens: { input: 100, output: 500, reasoning: 0, cache: { read: 50_000, write: 10_000 }, context: 60_100 } }, parts: [] },
          { info: { role: "assistant", contextWindow: 200_000, tokens: { input: 200, output: 700, reasoning: 0, cache: { read: 80_000, write: 5_000 }, context: 85_200 } }, parts: [] },
        ],
      },
    },
  }));
  const runner = new ClaudeRunner({ hub: { emit() {}, markManaged() {}, managed: new Set() }, storePath, log: () => {} });
  const tok = runner.tokensOf("s-cl");
  assert.equal(tok.total, 146_500);
  assert.equal(tok.tokens.cache.read, 130_000);
  assert.equal(tok.contextUsed, 85_200);
  assert.equal(tok.contextWindow, 200_000);
  assert.equal(runner.tokensOf("missing"), null);
});

test("BUG-501: chatContext & chatTokens work for all 4 engines and fall back to session.tokens/contextUsed", () => {
  const cfg = {
    models: [
      { providerID: "zai-coding-plan", id: "glm-5.4", contextLimit: 200_000 },
      { providerID: "anthropic", id: "claude-sonnet-4-6", contextLimit: 200_000 },
      { providerID: "openai-codex", id: "gpt-5-codex", contextLimit: 258_000 },
      { providerID: "acp-antigravity", id: "gemini-4-neon-medium", contextLimit: 1_000_000 },
    ],
  };

  // ACP with messages having tokens
  const acpMsgs = [
    { info: { role: "assistant", providerID: "acp-antigravity", modelID: "gemini-4-neon-medium", tokens: { input: 200_000, output: 5_000, cache: { read: 50_000, write: 0 }, context: 250_000 } } },
  ];
  const acpCtx = chatContext(acpMsgs, cfg);
  assert.equal(acpCtx.used, 250_000);
  assert.equal(acpCtx.window, 1_000_000);
  assert.equal(acpCtx.pct, 25);
  assert.equal(chatTokens(acpMsgs), 255_000);

  // Fallback when messages is empty/paged, using session.tokens & session.contextUsed
  const sess = {
    id: "s-acp-old",
    teleharness: { engine: "acp", model: { providerID: "acp-antigravity", modelID: "gemini-4-neon-medium" } },
    tokens: { input: 300_000, output: 20_000, reasoning: 0, cache: { read: 900_000, write: 0 } },
    contextUsed: 250_000,
  };
  const fallbackCtx = chatContext([], cfg, sess);
  assert.equal(fallbackCtx.used, 250_000);
  assert.equal(fallbackCtx.window, 1_000_000);
  assert.equal(fallbackCtx.pct, 25);
  assert.equal(chatTokens([], sess), 1_220_000);

  // When paged messages have fewer tokens than full session, chatTokens takes the higher full session total
  assert.equal(chatTokens(acpMsgs, sess), 1_220_000);
});

test("BUG-502: multistep ACP turn without usage_update does not overcount context_tokens while preserving total tokens", async () => {
  const acpMod = await import("../lib/acp-chat.js");
  assert.equal(typeof acpMod.resolveAcpContextUsed, "function", "resolveAcpContextUsed exported from lib/acp-chat.js");

  // 1) Explicit usage_update wins even with 201 tool calls
  assert.equal(
    acpMod.resolveAcpContextUsed({
      contextUsed: 179_629,
      usage: { input_tokens: 536_703, cache_read_input_tokens: 16_289_195, cache_creation_input_tokens: 0 },
      toolCount: 201,
      contextWindow: 1_048_576,
    }),
    179_629,
  );

  // 2) Multistep turn (toolCount > 0) without usage_update must NOT use cumulative input+cache sum
  assert.equal(
    acpMod.resolveAcpContextUsed({
      contextUsed: 0,
      usage: { input_tokens: 171_995, cache_read_input_tokens: 1_737_113, cache_creation_input_tokens: 0 },
      toolCount: 14,
      contextWindow: 1_048_576,
    }),
    0,
  );
  assert.equal(
    acpMod.resolveAcpContextUsed({
      contextUsed: 0,
      usage: { input_tokens: 150_000, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 0 },
      toolCount: 3,
      contextWindow: 1_048_576,
    }),
    0,
  );

  // 3) Single-step turn (toolCount === 0) without usage_update still uses input+cache when <= contextWindow
  assert.equal(
    acpMod.resolveAcpContextUsed({
      contextUsed: 0,
      usage: { input_tokens: 40_000, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 0 },
      toolCount: 0,
      contextWindow: 1_048_576,
    }),
    120_000,
  );
  // Single-step turn exceeding contextWindow is rejected
  assert.equal(
    acpMod.resolveAcpContextUsed({
      contextUsed: 0,
      usage: { input_tokens: 500_000, cache_read_input_tokens: 800_000, cache_creation_input_tokens: 0 },
      toolCount: 0,
      contextWindow: 1_048_576,
    }),
    0,
  );

  // 4) Per-step lastUpdateUsage (when distinct and <= contextWindow) can provide contextUsed
  assert.equal(
    acpMod.resolveAcpContextUsed({
      contextUsed: 0,
      lastUpdateUsage: { inputTokens: 60_000, cachedReadTokens: 120_000 },
      usage: { input_tokens: 500_000, cache_read_input_tokens: 1_400_000, cache_creation_input_tokens: 0 },
      toolCount: 10,
      contextWindow: 1_048_576,
    }),
    180_000,
  );

  // 5) normalizeAnswer("acp") must NOT back-fill cumulative input+cache into t_context, while opencode still does
  const { normalizeAnswer } = await import("../lib/cost/normalize.js");
  const acpNorm = normalizeAnswer("acp", {
    modelID: "gemini-4-neon-medium",
    contextWindow: 1_048_576,
    tokens: { input: 171_995, output: 4_850, reasoning: 0, cache: { read: 1_737_113, write: 0 } },
  });
  assert.equal(acpNorm.tokens.context, 0, "ACP without explicit tokens.context keeps t_context = 0");
  assert.equal(acpNorm.tokens.in, 171_995);
  assert.equal(acpNorm.tokens.cacheRead, 1_737_113);

  const ocNorm = normalizeAnswer("opencode", {
    modelID: "glm-5.4",
    tokens: { input: 12_000, output: 800, reasoning: 0, cache: { read: 40_000, write: 2_000 } },
  });
  assert.equal(ocNorm.tokens.context, 54_000, "opencode still computes single-step context");

  // 6) CostReports.sessionTokensMap() & chat() with ACP t_context = 0: total preserved, contextUsed = 0, chat.tokens.total set
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const ledger = new CostLedger({ file: ":memory:", now: () => now, log: () => {} });
  const reports = new CostReports({ ledger, now: () => now });
  ledger.record({
    engine: "acp", answerId: "a-multi", sid: "s-acp-multi", parentSid: null,
    userId: "u1", project: "/work/p1", providerId: "acp-antigravity", modelId: "gemini-4-neon-medium",
    completedAt: now,
    norm: acpNorm,
  });
  const smap = reports.sessionTokensMap();
  assert.equal(smap.get("s-acp-multi").total, 1_913_958);
  assert.equal(smap.get("s-acp-multi").contextUsed, 0, "ACP t_context=0 does not fall back to cumulative input+cache");
  const chatRep = reports.chat("s-acp-multi");
  assert.equal(chatRep.tokens.total, 1_913_958, "FEAT-20.42: chat() exposes tokens.total");
  ledger.close();

  // 7) ClaudeRunner.tokensOf & chatContext ignore multistep ACP cumulative fallback while preserving total
  const dir = path.join(TMP, "runner-bug502");
  mkdirSync(dir, { recursive: true });
  const storePath = path.join(dir, "claude-sessions.json");
  const multiMsg = {
    info: {
      role: "assistant",
      providerID: "acp-antigravity",
      modelID: "gemini-4-neon-medium",
      contextWindow: 1_048_576,
      tokens: { input: 171_995, output: 4_850, reasoning: 0, cache: { read: 1_737_113, write: 0 } },
    },
    parts: [{ type: "tool", tool: "read", callID: "t1" }, { type: "text", text: "done" }],
  };
  writeFileSync(storePath, JSON.stringify({
    version: 1,
    sessions: {
      "s-bug502": { directory: dir, messages: [{ info: { role: "user" }, parts: [] }, multiMsg] },
    },
  }));
  const runner = new ClaudeRunner({ hub: { emit() {}, markManaged() {}, managed: new Set() }, storePath, log: () => {} });
  const tok = runner.tokensOf("s-bug502");
  assert.equal(tok.total, 1_913_958, "total spent tokens fully preserved");
  assert.equal(tok.contextUsed ?? 0, 0, "tokensOf does not return 1.9M contextUsed for multistep ACP without t.context");

  const cfg = { models: [{ providerID: "acp-antigravity", id: "gemini-4-neon-medium", contextLimit: 1_048_576 }] };
  const ctx = chatContext([multiMsg], cfg, {
    id: "s-bug502",
    teleharness: { engine: "acp", model: { providerID: "acp-antigravity", modelID: "gemini-4-neon-medium" } },
    tokens: tok.tokens,
    contextWindow: 1_048_576,
  });
  assert.equal(ctx, null, "chatContext does not return bogus 100% / 1.9M for multistep ACP without t.context");
  assert.equal(chatTokens([multiMsg]), 1_913_958);

  // Earlier turn WITH real t.context is preserved when followed by multistep turn without t.context
  const goodMsg = {
    info: {
      role: "assistant",
      providerID: "acp-antigravity",
      modelID: "gemini-4-neon-medium",
      contextWindow: 1_048_576,
      tokens: { input: 50_000, output: 2_000, reasoning: 0, cache: { read: 130_000, write: 0 }, context: 180_000 },
    },
    parts: [{ type: "tool", tool: "bash", callID: "t0" }, { type: "text", text: "ok" }],
  };
  const ctxFallbackPrev = chatContext([goodMsg, multiMsg], cfg);
  assert.equal(ctxFallbackPrev.used, 180_000);
  assert.equal(ctxFallbackPrev.pct, 17);
  assert.equal(ctxFallbackPrev.warn, false);
  assert.equal(chatTokens([goodMsg, multiMsg]), 1_913_958 + 182_000);
});

