// v2.25.1: L2 component tests for FEAT-20.41 (per-model tokens + $ / Tokens toggle in Costs)
// and BUG-501 (ContextMeter & HomeView token/context display for all 4 engines).
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    CostsSection: "src/components/views/CostsSection.jsx",
    ContextMeter: "src/components/chat/ContextMeter.jsx",
    SessionBody: "src/components/views/HomeView.jsx#SessionBody",
    tokensTotal: "src/components/views/HomeView.jsx#tokensTotal",
    invalidateChatCostCache: "src/lib/costs.js#invalidateChatCostCache",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  ui.invalidateChatCostCache();
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.providerCfg.value = null;
  ui.store.busyMap.value = {};
  try { sessionStorage.clear(); localStorage.clear(); } catch {}
  installFetch();
});

const flush = () => new Promise((r) => setTimeout(r, 25));

test("FEAT-20.41: CostsSection shows per-model tokens in $ mode, switches to Tokens mode (re-sorting noPrice models to top), and shows Tokens column in DayChart table", async () => {
  ui.store.me.value = { id: "u1", name: "Owner", role: "admin" };
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/costs/summary",
      reply: () => ({
        period: { kind: "month", month: "2026-12", from: "2026-12-01", to: "2026-12-06" },
        tz: "Europe/Moscow",
        totals: { turns: 120, subscriptionMicro: 25_000_000, apiPaidMicro: 0, subscriptionTurns: 120, apiTurns: 0, freeTurns: 0 },
        tokens: { in: 1_200_000, out: 800_000, reason: 100_000, cacheRead: 190_000_000, w5m: 500_000, w1h: 0, total: 192_600_000 },
        cacheHitPct: 98,
        noData: { count: 40, byReason: { "no-price": 40 } },
        noPriceModels: 1,
        byDay: [
          { day: "2026-12-05", micro: 15_000_000, turns: 70, noData: 20, tokensTotal: 120_000_000, tokens: { in: 700_000, out: 500_000, reason: 0, cacheRead: 118_800_000, w5m: 0, w1h: 0, total: 120_000_000 } },
          { day: "2026-12-06", micro: 10_000_000, turns: 50, noData: 20, tokensTotal: 72_600_000, tokens: { in: 500_000, out: 300_000, reason: 100_000, cacheRead: 71_200_000, w5m: 500_000, w1h: 0, total: 72_600_000 } },
        ],
        byModel: [
          { model: "claude-opus-4-6", title: "Claude Opus 4.6", billing: "subscription", micro: 25_000_000, turns: 80, noData: 0, noPrice: false, tokensTotal: 17_600_000, tokens: { in: 200_000, out: 300_000, reason: 0, cacheRead: 16_600_000, w5m: 500_000, w1h: 0, total: 17_600_000 } },
          { model: "glm-5.4", title: "glm-5.4", billing: "subscription", micro: 0, turns: 40, noData: 40, noPrice: true, tokensTotal: 175_000_000, tokens: { in: 1_000_000, out: 500_000, reason: 100_000, cacheRead: 173_400_000, w5m: 0, w1h: 0, total: 175_000_000 } },
        ],
        byEngine: [
          { engine: "claude", title: "Claude", micro: 25_000_000, turns: 80, noData: 0, tokensTotal: 17_600_000 },
          { engine: "opencode", title: "opencode", micro: 0, turns: 40, noData: 40, tokensTotal: 175_000_000 },
        ],
        byProject: [],
        topChats: [],
        runs: [],
        subscriptions: { configured: false, items: [] },
        backfill: [],
        ledger: { ok: true },
        admin: true,
      }),
    },
  ]);

  const { root } = t$.mount(ui.CostsSection, {});
  await flush();

  // KPI tile for total tokens is shown
  const tokTile = $(root, '[data-req="FEAT-20.41"].cost-tile');
  assert.ok(tokTile, "Total tokens KPI tile rendered");
  assert.match(tokTile.textContent, /192[.,]6/);

  // In default USD mode: Opus is first, glm-5.4 is second with 'нет данных' AND secondary token count '175'
  const modelsCard = $$(root, ".cost-card").find((c) => $(c, "h3")?.textContent === "Модели");
  assert.ok(modelsCard, "Models card present");
  const rowsUsd = $$(modelsCard, ".cost-row");
  assert.equal(rowsUsd.length, 2);
  assert.match(rowsUsd[0].textContent, /Claude Opus 4\.6/);
  assert.match(rowsUsd[0].textContent, /17[.,]6/);
  assert.match(rowsUsd[1].textContent, /glm-5\.4/);
  assert.match(rowsUsd[1].textContent, /нет данных/);
  assert.match(rowsUsd[1].textContent, /175/);

  // Switch to Tokens mode
  const toggle = $(root, ".cost-metric-toggle");
  const tokBtn = byText(toggle, "button", "Токены");
  assert.ok(tokBtn, "Tokens metric toggle button present");
  tokBtn.click();
  await flush();
  assert.equal(tokBtn.getAttribute("aria-checked"), "true");

  // Now glm-5.4 (175M) must be sorted FIRST with non-zero progress bar!
  const rowsTok = $$(modelsCard, ".cost-row");
  assert.match(rowsTok[0].textContent, /glm-5\.4/);
  assert.match($(rowsTok[0], ".cost-num-main").textContent, /175/);
  assert.equal($(rowsTok[0], ".cost-bar > span").style.width, "100%");
  assert.match(rowsTok[1].textContent, /Claude Opus 4\.6/);

  // Switch DayChart to table view and verify Tokens column
  const tableBtn = byText(root, "button", "Таблицей");
  assert.ok(tableBtn, "Table view button present");
  tableBtn.click();
  await flush();
  const headers = $$(root, ".cost-table th").map((th) => th.textContent.trim());
  assert.ok(headers.includes("Токены"), `Expected Токены column in ${JSON.stringify(headers)}`);
  const bodyText = $(root, ".cost-table tbody").textContent;
  assert.match(bodyText, /120/);
  assert.match(bodyText, /72[.,]6/);
});

test("BUG-501: ContextMeter renders visible context used/window and total spent tokens for all 4 engines and session fallback", async () => {
  ui.store.providerCfg.value = {
    models: [
      { providerID: "zai-coding-plan", id: "glm-5.4", contextLimit: 200_000 },
      { providerID: "anthropic", id: "claude-sonnet-4-6", contextLimit: 200_000 },
      { providerID: "openai-codex", id: "gpt-5-codex", contextLimit: 258_000 },
      { providerID: "acp-antigravity", id: "gemini-4-neon-medium", contextLimit: 1_000_000 },
    ],
  };

  // 1) Claude with context + huge cache total
  const claudeMsgs = [
    { info: { role: "assistant", providerID: "anthropic", modelID: "claude-sonnet-4-6", contextWindow: 200_000, tokens: { input: 100, output: 2_000, cache: { read: 80_000, write: 4_000 }, context: 84_100 } } },
    { info: { role: "assistant", providerID: "anthropic", modelID: "claude-sonnet-4-6", contextWindow: 200_000, tokens: { input: 200, output: 3_000, cache: { read: 90_000, write: 1_000 }, context: 91_200 } } },
  ];
  let m = t$.mount(ui.ContextMeter, { messages: claudeMsgs, sid: "s-cl" });
  assert.match($(m.root, ".ctx-text").textContent, /Контекст 46\s%/);
  assert.match($(m.root, ".ctx-tokens").textContent, /91[.,]2k \/ 200k/);
  assert.match($(m.root, ".ctx-tokens").textContent, /всего 180k ток\./);
  t$.cleanup();

  // 2) ACP (Antigravity) using session fallback when messages have no tokens yet
  const acpSession = {
    id: "s-acp",
    teleharness: { engine: "acp", model: { providerID: "acp-antigravity", modelID: "gemini-4-neon-medium" } },
    tokens: { input: 250_000, output: 15_000, reasoning: 0, cache: { read: 1_200_000, write: 0 } },
    contextUsed: 250_000,
  };
  m = t$.mount(ui.ContextMeter, { messages: [], sid: "s-acp", session: acpSession });
  assert.ok($(m.root, ".ctx-meter"), "ContextMeter rendered from ACP session fallback");
  assert.match($(m.root, ".ctx-text").textContent, /Контекст 25\s%/);
  assert.match($(m.root, ".ctx-tokens").textContent, /250k \/ 1M/);
  assert.match($(m.root, ".ctx-tokens").textContent, /всего 1[.,]5M ток\./);
});

test("BUG-501: HomeView tokensTotal & SessionBody display token counts for Claude (with cache), Codex, ACP, and OpenCode", () => {
  const engines = [
    { id: "s-cl", title: "Claude chat", time: { updated: Date.now() }, tokens: { input: 146, output: 8_200, reasoning: 0, cache: { read: 6_100_000, write: 50_000 } } },
    { id: "s-cx", title: "Codex chat", time: { updated: Date.now() }, tokens: { input: 40_000, output: 6_000, reasoning: 2_000, cache: { read: 120_000, write: 0 } } },
    { id: "s-acp", title: "ACP chat", time: { updated: Date.now() }, tokens: { input: 217_000, output: 4_000, reasoning: 0, cache: { read: 0, write: 0 } } },
    { id: "s-oc", title: "OpenCode chat", time: { updated: Date.now() }, tokens: { input: 12_000, output: 3_000, reasoning: 0, cache: { read: 500_000, write: 0 } } },
  ];
  for (const s of engines) {
    assert.ok(ui.tokensTotal(s) > 100_000, `${s.id} tokensTotal > 100k`);
    const m = t$.mount(ui.SessionBody, { session: s });
    const meta = $(m.root, ".session-meta").textContent;
    assert.match(meta, /\d+(?:[.,]\d+)?[kM]/, `${s.id} renders formatted token count in HomeView`);
    t$.cleanup();
  }
});
