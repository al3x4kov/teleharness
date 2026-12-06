// v2.25.3: L2 component tests for FEAT-20.42 (ChatCostSheet tokens headline when API price is missing)
// and BUG-502 (ContextMeter does not show false 100% / 1.9M / 1M for multistep ACP without t.context).
// Run: node --test --test-timeout=60000 tests/components/v2253-chat-cost-tokens.test.js
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    ChatCostBody: "src/components/chat/ChatCost.jsx#ChatCostBody",
    ContextMeter: "src/components/chat/ContextMeter.jsx",
    setLang: "src/lib/i18n.js#setLang",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.setLang("ru");
  ui.store.sessions.value = [];
  ui.store.providerCfg.value = null;
  installFetch();
});

const text = (el) => el.textContent.replace(/\u00a0/g, " ");
const PV = { version: 1, createdAt: Date.UTC(2026, 11, 6), createdBy: "builtin" };

test("FEAT-20.42: ChatCostBody shows total tokens headline (26,7 млн ток.) instead of 'нет данных' when allNoData && tokens > 0", () => {
  const data = {
    sid: "ses_acp_noprice",
    turns: 11,
    totalMicro: 0,
    priced: 0,
    billing: "subscription",
    byModel: [
      { model: "gemini-4-neon-medium", title: "gemini-4-neon-medium", engine: "acp", micro: 0, turns: 11, noData: 11, tokens: 26_700_000 },
    ],
    subagents: { count: 0, micro: 0, noData: 0 },
    service: { count: 0, micro: 0, noData: 0 },
    tokens: { in: 3_700_000, out: 678_000, reason: 44_000, cacheRead: 22_278_000, w5m: 0, w1h: 0, total: 26_700_000 },
    noData: { count: 11, byReason: { "engine-silent": 3, interrupted: 1, "no-price": 7 }, last: { reason: "no-price", model: "gemini-4-neon-medium", engine: "acp" } },
    partialTurns: 0,
    longCtxTurns: 0,
    pricedLateTurns: 0,
    engineEstimateTurns: 0,
    cacheSavingPct: null,
    priceVersion: PV,
  };
  const { root } = t$.mount(ui.ChatCostBody, { data, sid: "ses_acp_noprice" });
  const big = $(root, ".cost-big");
  assert.ok(big, ".cost-big rendered");
  assert.equal(text(big), "26,7 млн ток.");
  assert.doesNotMatch(text(big), /нет данных|\$0/i);
  assert.ok(big.getAttribute("title"), "exact token count exposed in title");

  const full = text(root);
  assert.match(full, /нет цены API · 11 ходов · подписка: деньги за них не списывались/);
  assert.equal($(root, ".cost-warn-text"), null, "no redundant 'Сумма неполная' when all turns lack API price");
  // Model row shows "? нет цены" tag instead of "? нет данных"
  const rowTag = $(root, ".cost-rows .cost-tag.is-nodata");
  assert.ok(rowTag);
  assert.match(text(rowTag), /нет цены/);
  // Bottom noData reason banner and token breakdown stay intact
  assert.match(full, /Нет данных: 11 ходов — /);
  assert.match(full, /Вход.*3,7 млн/s);
  assert.match(full, /Кэш: чтение.*22,3 млн/s);
});

test("FEAT-20.42: ChatCostBody keeps 'нет данных' (never $0) when allNoData && totalTokens === 0", () => {
  const data = {
    sid: "ses_zero",
    turns: 3,
    totalMicro: 0,
    priced: 0,
    billing: "subscription",
    byModel: [
      { model: "gemini-4-neon-medium", title: "gemini-4-neon-medium", engine: "acp", micro: 0, turns: 3, noData: 3, tokens: 0 },
    ],
    subagents: { count: 0, micro: 0, noData: 0 },
    service: { count: 0, micro: 0, noData: 0 },
    tokens: { in: 0, out: 0, reason: 0, cacheRead: 0, w5m: 0, w1h: 0, total: 0 },
    noData: { count: 3, byReason: { "engine-silent": 3 }, last: { reason: "engine-silent", engine: "acp" } },
    partialTurns: 0,
    longCtxTurns: 0,
    pricedLateTurns: 0,
    engineEstimateTurns: 0,
    cacheSavingPct: null,
    priceVersion: PV,
  };
  const { root } = t$.mount(ui.ChatCostBody, { data, sid: "ses_zero" });
  const big = $(root, ".cost-big");
  assert.equal(text(big), "нет данных");
  assert.doesNotMatch(text(big), /\$0/);
  const rowTag = $(root, ".cost-rows .cost-tag.is-nodata");
  assert.match(text(rowTag), /нет данных/);
});

test("FEAT-20.42: ChatCostBody keeps '≈ $...' and 'Сумма неполная' unchanged for priced/partial chats", () => {
  const data = {
    sid: "ses_priced",
    turns: 5,
    totalMicro: 1_230_000,
    priced: 4,
    billing: "subscription",
    byModel: [
      { model: "claude-sonnet-4-6", title: "Claude Sonnet 4.6", engine: "claude", micro: 1_230_000, turns: 5, noData: 1, tokens: 500_000 },
    ],
    subagents: { count: 0, micro: 0, noData: 0 },
    service: { count: 0, micro: 0, noData: 0 },
    tokens: { in: 50_000, out: 10_000, reason: 0, cacheRead: 440_000, w5m: 0, w1h: 0, total: 500_000 },
    noData: { count: 1, byReason: { interrupted: 1 }, last: { reason: "interrupted", engine: "claude" } },
    partialTurns: 0,
    longCtxTurns: 0,
    pricedLateTurns: 0,
    engineEstimateTurns: 0,
    cacheSavingPct: 80,
    priceVersion: PV,
  };
  const { root } = t$.mount(ui.ChatCostBody, { data, sid: "ses_priced" });
  assert.equal(text($(root, ".cost-big")), "≈ $1,23");
  assert.match(text(root), /по ценам API · 5 ходов/);
  assert.ok($(root, ".cost-warn-text"), "partial warning kept when some turns are priced");
});

test("BUG-502: ContextMeter shows spent total without false 100%/almost-full warning on multistep ACP without t.context", () => {
  ui.store.providerCfg.value = {
    models: [{ providerID: "acp-antigravity", id: "gemini-4-neon-medium", label: "Gemini 4 Neon", contextLimit: 1_048_576 }],
  };
  const messages = [
    {
      info: {
        id: "a1",
        role: "assistant",
        providerID: "acp-antigravity",
        modelID: "gemini-4-neon-medium",
        contextWindow: 1_048_576,
        tokens: { input: 171_995, output: 4_850, reasoning: 0, cache: { read: 1_737_113, write: 0 } },
      },
      parts: [{ type: "tool", tool: "read", callID: "c1" }, { type: "text", text: "ok" }],
    },
  ];
  const { root } = t$.mount(ui.ContextMeter, { messages, sid: "ses_bug502" });
  const meter = $(root, ".ctx-meter");
  assert.ok(meter, "ContextMeter still renders for total spent tokens");
  assert.equal(meter.classList.contains("is-warn"), false, "no false warn state");
  assert.equal($(root, ".ctx-warn-ico"), null, "no false ⚠ icon");
  assert.doesNotMatch(text(meter), /100\s*%|почти заполнен|1,9M \/ 1M/i);
  assert.match(text(meter), /1,9M|1\.9M/);
  assert.match(text(meter), /подписка/);
});

test("FEAT-20.42: all 11 i18n locale files (plus ru.js/en.js) define costs.chat.tokensHeadline and costs.chat.noPriceMeta", () => {
  const localesDir = path.resolve("src/lib/i18n/locales");
  const jsonFiles = readdirSync(localesDir).filter((f) => f.endsWith(".json"));
  assert.equal(jsonFiles.length, 11, "expected 11 locale JSON files");
  for (const f of jsonFiles) {
    const obj = JSON.parse(readFileSync(path.join(localesDir, f), "utf8"));
    assert.match(String(obj["costs.chat.tokensHeadline"] ?? ""), /\{n\}/, `${f} missing costs.chat.tokensHeadline`);
    assert.match(String(obj["costs.chat.noPriceMeta"] ?? ""), /\{turns\}/, `${f} missing costs.chat.noPriceMeta`);
  }
  for (const f of ["ru.js", "en.js"]) {
    const src = readFileSync(path.resolve("src/lib/i18n", f), "utf8");
    assert.match(src, /"costs\.chat\.tokensHeadline":\s*"[^"]*\{n\}[^"]*"/, `${f} missing costs.chat.tokensHeadline`);
    assert.match(src, /"costs\.chat\.noPriceMeta":\s*"[^"]*\{turns\}[^"]*"/, `${f} missing costs.chat.noPriceMeta`);
  }
});
