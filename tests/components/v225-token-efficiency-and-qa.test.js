// v2.25.0: L2 component tests for Token Efficiency & Live-QA fixes
// Covers BUG-383, BUG-390, BUG-398, BUG-399, FEAT-01.59, FEAT-01.89, FEAT-20.40
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    RunCost: "src/components/temporal/RunCost.jsx#RunCost",
    SecuritySection: "src/components/views/SecuritySection.jsx",
    ReviewView: "src/components/views/ReviewView.jsx",
    Sheet: "src/components/views/ReviewView.jsx#Sheet",
    resetVerifyJobsForTest: "src/lib/review-client.js#resetVerifyJobsForTest",
    ContextMeter: "src/components/chat/ContextMeter.jsx",
    ChatCostSheet: "src/components/chat/ChatCost.jsx#ChatCostSheet",
    chatControlSummary: "src/components/chat/ChatControlSheets.jsx#chatControlSummary",
    ChatEffortSheet: "src/components/chat/ChatControlSheets.jsx#ChatEffortSheet",
    ChatMcpSheet: "src/components/chat/ChatControlSheets.jsx#ChatMcpSheet",
    ModelBar: "src/components/chat/ModelBar.jsx",
    CostsSection: "src/components/views/CostsSection.jsx",
    invalidateChatCostCache: "src/lib/costs.js#invalidateChatCostCache",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  ui.resetVerifyJobsForTest();
  ui.invalidateChatCostCache();
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.providerCfg.value = null;
  ui.store.busyMap.value = {};
  try { sessionStorage.clear(); localStorage.clear(); } catch {}
  document.querySelector(".shell")?.remove();
  installFetch();
});

test("BUG-383: RunCost shows 'нет данных' instead of '$0' when all turns have no price, and notes partial noData", async () => {
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/costs/run/wf-nodata",
      reply: () => ({
        totalMicro: 0,
        turns: 1,
        noData: 1,
        retries: 0,
        steps: [{ stepId: "step1", attempt: 1, title: "gemini-4-neon-high", micro: 0, turns: 1, noData: 1, status: "ok", retried: false }],
      }),
    },
    {
      method: "GET",
      path: "/teleharness/api/costs/run/wf-partial",
      reply: () => ({
        totalMicro: 500_000,
        turns: 2,
        noData: 1,
        retries: 0,
        steps: [
          { stepId: "step1", attempt: 1, title: "claude-sonnet", micro: 500_000, turns: 1, noData: 0, status: "ok", retried: false },
          { stepId: "step2", attempt: 1, title: "gemini-4", micro: 0, turns: 1, noData: 1, status: "ok", retried: false },
        ],
      }),
    },
  ]);

  const { root } = t$.mount(ui.RunCost, { workflowId: "wf-nodata", steps: [{ id: "step1", name: "Аудит" }] });
  await t$.waitFor(() => Boolean($(root, ".cost-big")));
  const bigText = $(root, ".cost-big").textContent;
  assert.match(bigText, /нет данных/i, "all noData shows honest 'нет данных'");
  assert.doesNotMatch(bigText, /\$0/, "must NOT display false $0");
  t$.cleanup();

  const m2 = t$.mount(ui.RunCost, { workflowId: "wf-partial", steps: [{ id: "step1", name: "Шаг 1" }, { id: "step2", name: "Шаг 2" }] });
  await t$.waitFor(() => Boolean($(m2.root, ".cost-big")));
  assert.match($(m2.root, ".cost-big").textContent, /\$0,50/);
  assert.match(m2.root.textContent, /1 без данных/);
});

test("BUG-390: SecuritySection NetworkTab validates domains live on input/blur, marks aria-invalid, and disables save", async () => {
  const overview = {
    role: "admin",
    sandbox: { ok: true, status: "ok", label: "Песочница: работает" },
    network: { mode: "allowlist", domains: ["api.github.com"], grants: [] },
    protectedFiles: { mandatory: [".git/config"], patterns: [".git/config"], custom: [] },
    pendingChanges: [],
    requests: [],
    capabilities: [],
    users: [{ id: "u_bob", name: "Bob", role: "user" }],
  };
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/security/overview", reply: () => overview },
    { method: "GET", path: "/teleharness/api/admin/security/users/u_bob/network", reply: () => ({ network: { mode: "allowlist", domains: ["api.github.com"] }, grants: [] }) },
    { method: "GET", path: "/teleharness/api/security/overview", reply: () => overview },
  ]);
  ui.store.me.value = { id: "admin", role: "admin" };
  const { root } = t$.mount(ui.SecuritySection, { sub: "network" });
  await t$.waitFor(() => $(root, "#sec-net-domains")?.value === "api.github.com" && !$(root, "#sec-net-domains")?.disabled);

  const ta = $(root, "#sec-net-domains");
  const saveBtn = byText(root, "button", "Сохранить политику сети");
  assert.ok(saveBtn && !saveBtn.disabled, "save enabled for valid domains");

  t$.typeInto(ta, "https://github.com/x\n192.168.1.36\n*.com");
  t$.fire(ta, "blur");
  assert.equal(ta.getAttribute("aria-invalid"), "true", "textarea marked aria-invalid=true");
  assert.equal(saveBtn.disabled, true, "save button disabled while invalid lines exist");
  assert.ok($$(root, ".sec-field-err > div").length >= 3, "displays per-line validation errors");

  // Fixing domains re-enables save and clears aria-invalid
  t$.typeInto(ta, "api.github.com\n*.docs.example.com");
  assert.equal(ta.getAttribute("aria-invalid"), null);
  assert.equal(saveBtn.disabled, false);
});

test("BUG-398: ReviewView pending verify closes sheet immediately, keeps .shell interactive, allows cancel & retry", async () => {
  const shell = document.createElement("div");
  shell.className = "shell";
  document.body.appendChild(shell);

  const ID = "rv_NB1234567890";
  let rejectPending;
  const detail = {
    id: ID,
    key: `review:${ID}`,
    sid: "ses_nb1",
    title: "Non-blocking verify",
    status: "waiting",
    needsYou: true,
    state: "pending",
    revision: 1,
    turns: 1,
    files: 1,
    additions: 2,
    deletions: 0,
    drafts: 0,
    mode: "snapshot",
    busy: false,
    stale: null,
    model: "claude-sonnet-4-6",
    engine: "claude",
    fileList: [{ path: "src/app.js", status: "M", additions: 2, deletions: 0, reviewed: false }],
    comments: [],
    sends: [],
    latestVerification: null,
    verifications: [],
    verifying: null,
  };
  const opts = {
    authorEngine: "claude",
    engines: [{ id: "codex", label: "Codex", family: "openai", models: ["gpt-5-codex"], defaultModel: "gpt-5-codex", sameFamily: false, crossFamily: true }],
    recommended: { engine: "codex", model: "gpt-5-codex", crossFamily: true },
    openspecChanges: [],
    busy: false,
  };

  let verifyAttempt = 0;
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => detail },
    { method: "GET", path: `/teleharness/api/review/${ID}/verify/options`, reply: () => opts },
    {
      method: "POST",
      path: `/teleharness/api/review/${ID}/verify`,
      reply: () => {
        verifyAttempt += 1;
        if (verifyAttempt === 1) {
          return new Promise((_res, rej) => { rejectPending = rej; });
        }
        return { status: 502, body: { error: "Verifier failed" } };
      },
    },
    { method: "POST", path: `/teleharness/api/review/${ID}/verify/cancel`, reply: () => ({ ok: true, cancelled: true }) },
  ]);

  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => Boolean($(root, '[data-action="open-verify"]')));

  t$.click($(root, '[data-action="open-verify"]'));
  await t$.waitFor(() => Boolean($(document.body, '[data-action="run-verify"]:not([disabled])')));

  // Launch verify → sheet closes IMMEDIATELY, .shell is NOT inert, no .rv-scrim
  t$.click($(document.body, '[data-action="run-verify"]'));
  await t$.waitFor(() => Boolean($(root, '[data-testid="review-verify-status"]')));
  assert.equal($(document.body, ".rv-scrim"), null, "no blocking modal scrim");
  assert.equal(shell.hasAttribute("inert"), false, ".shell is NOT inert");
  assert.equal(shell.inert, false, ".shell.inert is false");

  const cancelBtn = $(root, '[data-action="cancel-verify"]');
  assert.ok(cancelBtn && !cancelBtn.disabled, "active cancel button present in non-blocking status banner");

  // Click cancel → calls POST /verify/cancel and removes banner
  t$.click(cancelBtn);
  await t$.waitFor(() => $(root, '[data-testid="review-verify-status"]') === null);
  assert.ok(fetchCalls.some((c) => c.method === "POST" && c.path === `/teleharness/api/review/${ID}/verify/cancel`), "cancel endpoint called");
  rejectPending?.(Object.assign(new Error("aborted"), { name: "AbortError" }));

  // Second attempt returns HTTP 502 → shows non-blocking error banner with active Retry button
  t$.click($(root, '[data-action="open-verify"]'));
  await t$.waitFor(() => Boolean($(document.body, '[data-action="run-verify"]:not([disabled])')));
  t$.click($(document.body, '[data-action="run-verify"]'));
  await t$.waitFor(() => Boolean($(root, '[data-testid="review-verify-error"]')));
  assert.equal($(document.body, ".rv-scrim"), null, "error state has no modal scrim");
  assert.ok($(root, '[data-action="retry-verify"]'), "retry button available in non-blocking error banner");
});

test("BUG-399: Sheet Escape key always invokes latest onClose callback (no stale closure)", async () => {
  let firstCalls = 0;
  let secondCalls = 0;
  const m = t$.mount(ui.Sheet, {
    title: "Test Sheet",
    onClose: () => { firstCalls++; },
  });
  m.rerender({ onClose: () => { secondCalls++; } });
  t$.key(document, "Escape");
  assert.equal(firstCalls, 0, "stale initial onClose NOT called");
  assert.equal(secondCalls, 1, "latest onClose invoked on Escape");
});

test("FEAT-01.59, FEAT-01.89 & FEAT-01.118: ContextMeter longCtxWarn + compact button; effort & admin-only MCP moved from ModelBar to ChatMenu sheets", async () => {
  ui.store.providerCfg.value = {
    models: [{ providerID: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", contextLimit: 1_000_000 }],
  };
  const messages = [
    { info: { role: "assistant", providerID: "anthropic", modelID: "claude-sonnet-4-6", tokens: { input: 170_000, output: 1000, cache: { read: 0, write: 0 } } } },
  ];
  const cm = t$.mount(ui.ContextMeter, { messages, sid: "ses_long_1" });
  assert.match(cm.root.textContent, /длинный контекст/i, "shows long-context warning at >=160K");
  assert.ok($(cm.root, ".ctx-compact-btn"), "shows inline Compact button");
  t$.cleanup();

  // ModelBar no longer renders effort or MCP pills; ChatControlSheets handle them with admin-only MCP
  const sess = {
    id: "ses_mb1",
    teleharness: { engine: "claude", model: { providerID: "anthropic", modelID: "claude-sonnet-4-6" }, effort: "medium", mcpProfile: "none" },
  };
  ui.store.sessions.value = [sess];
  ui.store.me.value = { id: "u_admin", role: "admin" };
  const mbAdmin = t$.mount(ui.ModelBar, { sessionId: "ses_mb1", hasMessages: false });
  assert.equal($(mbAdmin.root, ".tune-pill"), null, "FEAT-01.118: no effort/MCP pills under composer");
  t$.cleanup();

  const adminSum = ui.chatControlSummary(sess, { messages, cfg: ui.store.providerCfg.value, admin: true });
  assert.equal(adminSum.effortNote, "Средняя", "effort summary reflects 'medium'");
  assert.equal(adminSum.showMcpProfile, true, "admin sees MCP profile item in chat menu");
  assert.equal(adminSum.mcpNote, "Без MCP", "MCP summary reflects 'none'");
  assert.equal(adminSum.contextWarn, true, "longCtxWarn surfaces on chat menu context summary");

  t$.mount(ui.ChatEffortSheet, { sessionId: "ses_mb1", onClose: () => {} });
  assert.match(document.querySelector(".sheet").textContent, /Средняя/);
  t$.cleanup();

  ui.store.me.value = { id: "u_bob", role: "user" };
  const tenantSum = ui.chatControlSummary(sess, { messages, cfg: ui.store.providerCfg.value, admin: false });
  assert.equal(tenantSum.effortNote, "Средняя", "tenant sees effort item in chat menu");
  assert.equal(tenantSum.showMcpProfile, false, "tenant does NOT see admin-only MCP item");
  const mcpTenant = t$.mount(ui.ChatMcpSheet, { sessionId: "ses_mb1", onClose: () => {} });
  assert.equal(document.querySelector(".sheet"), null, "ChatMcpSheet refuses to render for tenant");
  assert.equal(mcpTenant.root.textContent, "");
});

test("FEAT-20.40: CostsSection renders Cache Hit Rate KPI tile and engine filter chips", async () => {
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/costs/summary",
      reply: () => ({
        admin: true,
        tz: "Europe/Moscow",
        priceVersion: { version: 1, createdAt: Date.now(), createdBy: "admin" },
        period: { from: "2026-12-01", to: "2026-12-06", kind: "month", month: "2026-12" },
        totals: { turns: 10, subscriptionMicro: 1_200_000, apiPaidMicro: 0, subscriptionTurns: 10, apiTurns: 0, freeTurns: 0, engineEstimateTurns: 0, pricedLateTurns: 0, longCtxTurns: 0, partialTurns: 0 },
        tokens: { in: 10_000, out: 5_000, reason: 0, cacheRead: 90_000, w5m: 0, w1h: 0 },
        cacheHitPct: 90,
        noData: { count: 0, byReason: {} },
        subscriptions: { configured: true, costMicro: 20_000_000, prorated: false, savedMicro: 0, payback: 0.06, items: [] },
        byEngine: [{ engine: "claude", title: "Claude", turns: 10, micro: 1_200_000, noData: 0 }],
        byModel: [],
        byProject: [],
        byDay: [],
        topChats: [],
        runs: [],
        budget: null,
        ledger: { ok: true },
        backfill: [],
        noPriceModels: 0,
      }),
    },
    { method: "GET", path: "/teleharness/api/costs/subscriptions", reply: () => ({ items: [] }) },
    { method: "GET", path: "/teleharness/api/costs/budgets", reply: () => ({ items: [] }) },
    { method: "GET", path: "/teleharness/api/costs/prices", reply: () => ({ version: "2026-12", models: [] }) },
  ]);
  ui.store.me.value = { id: "u_admin", role: "admin" };
  const { root } = t$.mount(ui.CostsSection, {});
  await t$.waitFor(() => /Попадание в кэш/i.test(root.textContent));
  assert.match(root.textContent, /90\s*%/, "displays 90% cache hit KPI");
  assert.ok(byText(root, "button", "Все движки"), "renders engine filter chips");
  assert.ok(byText(root, "button", "Claude"), "renders Claude engine filter chip");
});
