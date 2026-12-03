// Hotfix v2.24.5 — Track 1B (costs-usage):
// BUG-409, BUG-450, BUG-451, BUG-452, BUG-453, BUG-473 (ChatCostSheet),
// BUG-494, BUG-495 (CostsSection/costs.css), BUG-498 (usdFieldError).
// Run: node --test tests/bug4xx-1b-costs.test.js
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CostLedger } from "../lib/cost/ledger.js";
import { CostRecorder } from "../lib/cost/recorder.js";
import { CostReports, resolvePeriod } from "../lib/cost/report.js";
import { normalizeAnswer } from "../lib/cost/normalize.js";
import { csvRow, streamCsv } from "../lib/cost/csv.js";
import { isIsoDay } from "../lib/cost/prices.js";
import { costRoutes } from "../routes/costs.js";
import { $, $$, createHarness, loadUI } from "./components/helpers/load.mjs";
import { installFetch } from "./components/helpers/dom.mjs";

const T0 = Date.UTC(2026, 10, 20, 9, 0, 0); // 2026-11-20 12:00 MSK

function mkBackend() {
  const dir = mkdtempSync(path.join(tmpdir(), "th-bug4xx-1b-"));
  const ledger = new CostLedger({ file: ":memory:", now: () => T0, log: () => {} });
  const rec = new CostRecorder({ ledger, deps: { ownerOf: () => ({ id: "admin", name: "admin" }), titleOf: (sid) => `chat ${sid}` } });
  const rep = new CostReports({ ledger, now: () => T0 });
  return { dir, ledger, rec, rep, cleanup: () => { try { ledger.close(); } catch {} rmSync(dir, { recursive: true, force: true }); } };
}

const ocTurn = (id, { sid = "ses_1", model = "glm-5.3", completed = T0, inp = 1_000_000, out = 0 } = {}) => ({
  id, sessionID: sid, role: "assistant", providerID: "zai-coding-plan", modelID: model,
  time: { created: completed - 1000, completed },
  tokens: { input: inp, output: out, reasoning: 0, cache: { read: 0, write: 0 } },
  cost: 0,
});

function mkRouter(ledger, rep) {
  const routes = costRoutes({
    sendJson(res, status, body) { res.status = status; res.body = body; },
    readJsonBody: async (req) => req.body,
    readBody: async (req) => req.rawBody ?? "",
    ledger,
    reports: rep,
    backfill: { state: () => [], list: () => [], start: () => {} },
    dirAllowed: () => true,
    userName: (id) => id,
    errLog: () => {},
    now: () => T0,
  });
  return async (method, urlPath, { body, headers = {}, admin = true, user = { id: "admin" } } = {}) => {
    const url = new URL(urlPath, "http://localhost");
    const route = routes.find((r) => (Array.isArray(r.method) ? r.method.includes(method) : r.method === method) && r.path === url.pathname);
    assert.ok(route, `route not found: ${method} ${url.pathname}`);
    const res = { status: 200, body: null, headers: {}, writeHead(s, h) { this.status = s; this.headers = h; }, write() { return true; }, end() {}, on() {}, once() {}, off() {} };
    const req = { method, headers, body };
    await route.handler({ req, res, url, admin, user });
    return res;
  };
}

let ui, t$;
before(async () => {
  ui = await loadUI({
    CostsSection: "src/components/views/CostsSection.jsx",
    usdFieldError: "src/components/views/CostsSection.jsx#usdFieldError",
    ProjectCost: "src/components/views/ProjectCost.jsx#ProjectCost",
    ChatCostSheet: "src/components/chat/ChatCost.jsx#ChatCostSheet",
    fmtCost: "src/lib/costs.js#fmtCost",
    fmtTokens: "src/lib/costs.js#fmtTokens",
    fmtDecimal: "src/lib/costs.js#fmtDecimal",
    paybackText: "src/lib/costs.js#paybackText",
    setLang: "src/lib/i18n.js#setLang",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.setLang("ru");
  installFetch();
});

const text = (el) => el.textContent.replace(/\u00a0/g, " ");

// ---- BUG-409: symlink project filter ------------------------------------------------

test("BUG-409: project filter matches turns recorded under symlinked path across summary, project, turns, and iterate", () => {
  const { dir, ledger, rec, rep, cleanup } = mkBackend();
  try {
    const realProj = path.join(dir, "real-portal");
    const linkProj = path.join(dir, "symlink-teleharness-portal");
    const otherProj = path.join(dir, "other-project");
    mkdirSync(realProj, { recursive: true });
    mkdirSync(otherProj, { recursive: true });
    symlinkSync(realProj, linkProj);

    rec.answer(ocTurn("m_real", { sid: "ses_real" }), { dir: realProj });
    rec.answer(ocTurn("m_link", { sid: "ses_link" }), { dir: linkProj });
    rec.answer(ocTurn("m_other", { sid: "ses_other" }), { dir: otherProj });

    const period = resolvePeriod({}, ledger.tz(), T0);
    const full = rep.summary({ period });
    const canonProj = realpathSync(realProj);
    const projEntry = full.byProject.find((p) => p.project === canonProj);
    assert.ok(projEntry, "unfiltered byProject merges symlink into canonical dir");
    assert.equal(projEntry.turns, 2);

    // Filtering by canonical path MUST include both canonical and symlinked turns
    const sReal = rep.summary({ period, project: realProj });
    assert.equal(sReal.totals.turns, 2);
    assert.equal(sReal.totals.subscriptionMicro, projEntry.micro);

    // Filtering by symlink path MUST also include both
    const sLink = rep.summary({ period, project: linkProj });
    assert.equal(sLink.totals.turns, 2);
    assert.equal(sLink.totals.subscriptionMicro, projEntry.micro);

    // /costs/project
    const pReal = rep.project({ project: realProj });
    assert.equal(pReal.turns, 2);
    assert.equal(pReal.micro, projEntry.micro);

    // /costs/turns
    const tReal = rep.turns({ period, project: realProj });
    assert.equal(tReal.items.length, 2);
    assert.deepEqual(tReal.items.map((x) => x.answerId).sort(), ["m_link", "m_real"]);

    // /costs/export.csv iterate
    const csvRows = [...rep.iterate({ period, project: realProj })];
    assert.equal(csvRows.length, 2);
    assert.deepEqual(csvRows.map((x) => x.answer_id).sort(), ["m_link", "m_real"]);
  } finally {
    cleanup();
  }
});

// ---- BUG-450: 100% noData renders "нет данных" / "no data", never "$0" --------------

test("BUG-450: CostsSection, ProjectCost, and ChatCostSheet render noData label instead of $0 when 100% noData", async () => {
  const { ledger, rep, cleanup } = mkBackend();
  try {
    // Unknown model -> cost_micro IS NULL (no-price)
    const info = ocTurn("m_nd1", { sid: "ses_nd", model: "unpriced-model-x" });
    ledger.record({
      engine: "opencode", answerId: info.id, userId: "admin", userName: "admin",
      sid: info.sessionID, project: "/srv/p1", directory: "/srv/p1",
      runId: "wf-nd-1", stepId: "s1", attempt: 1, kind: "step",
      providerId: info.providerID, modelId: info.modelID,
      startedAt: info.time.created, completedAt: info.time.completed,
      norm: normalizeAnswer("opencode", info),
    });
    const period = resolvePeriod({}, ledger.tz(), T0);
    const s = rep.summary({ period });
    assert.equal(s.byProject[0].noData, 1, "byProject includes noData count");
    assert.equal(s.runs[0].noData, 1, "runs includes noData count");
  } finally {
    cleanup();
  }

  const PV = { version: 1, createdAt: T0, createdBy: "builtin" };
  const allNoDataSummary = {
    period: { kind: "month", from: "2026-11-01", to: "2026-11-30", month: "2026-11" }, tz: "Europe/Moscow", priceVersion: PV, admin: true,
    totals: { turns: 10, subscriptionMicro: 0, apiPaidMicro: 0, subscriptionTurns: 0, apiTurns: 0, freeTurns: 0, engineEstimateTurns: 0, pricedLateTurns: 0, longCtxTurns: 0, partialTurns: 0 },
    noData: { count: 10, byReason: { legacy: 10 } },
    subscriptions: { configured: false, costMicro: 0, prorated: false, savedMicro: 0, payback: null, items: [] },
    byEngine: [{ engine: "claude", title: "Claude", micro: 0, turns: 10, noData: 10 }],
    byModel: [{ model: "legacy-m", title: "Legacy M", billing: "subscription", micro: 0, turns: 10, noData: 10, noPrice: false }],
    byProject: [{ project: "/srv/proj-nd", micro: 0, turns: 10, runs: 1, noData: 10 }],
    topChats: [{ sid: "ses_nd", title: "Legacy chat", micro: 0, turns: 10, noData: 10, step: false, deleted: false }],
    runs: [{ runId: "wf-nd", micro: 0, turns: 10, maxAttempt: 1, noData: 10 }],
    byDay: [{ day: "2026-11-02", micro: 0, noData: 10, turns: 10 }],
    budget: null, ledger: { ok: true }, backfill: [], noPriceModels: 0,
  };
  installFetch([
    { method: "GET", path: "/teleharness/api/costs/summary", reply: () => allNoDataSummary },
    {
      method: "GET", path: "/teleharness/api/costs/users", reply: () => ({
        period: { from: "2026-11-01", to: "2026-11-30" },
        users: [
          { userId: "u_del", name: "old-user", deleted: true, micro: 0, turns: 6, noData: 6, share: 0 },
          { userId: "u_ok", name: "active-user", deleted: false, micro: 0, turns: 4, noData: 4, share: 0 },
        ],
      }),
    },
  ]);
  ui.store.me.value = { id: "admin", name: "admin", role: "admin" };
  const { root } = t$.mount(ui.CostsSection, {});
  await t$.waitFor(() => $(root, ".cost-tile.is-main"));

  // Main tile must say "нет данных", NOT "$0" or "≈ $0"
  const mainBig = text($(root, ".cost-tile.is-main .cost-big"));
  assert.equal(mainBig, "нет данных");
  assert.doesNotMatch(mainBig, /\$0/);

  // Every CostList row must show noData tag, never "$0"
  for (const num of $$(root, ".cost-row .cost-num")) {
    assert.doesNotMatch(text(num), /\$0/);
  }
  assert.ok($$(root, ".cost-row .cost-tag").length >= 4);

  // DayChart must NOT show "$0" average
  const chartText = text($(root, ".cost-chart") || root);
  assert.doesNotMatch(chartText, /в среднем.*\$0/);

  // People tab: 100% noData & deleted user with noData badge
  const peopleTab = $$(root, "[role='tab']").find((b) => text(b).includes("Люди"));
  await t$.click(peopleTab);
  await t$.waitFor(() => text(root).includes("old-user"));
  assert.doesNotMatch(text(root), /\$0/);
  assert.match(text(root), /без данных/);

  // ProjectCost
  t$.cleanup();
  installFetch([{ method: "GET", path: "/teleharness/api/costs/project", reply: () => ({ project: "/srv/proj-nd", month: "2026-11", tz: "Europe/Moscow", turns: 5, runs: 0, noData: 5, micro: 0 }) }]);
  const pc = t$.mount(ui.ProjectCost, { dir: "/srv/proj-nd" });
  await t$.waitFor(() => $(pc.root, ".cost-project"));
  const pcText = text($(pc.root, ".cost-project"));
  assert.match(pcText, /нет данных/);
  assert.doesNotMatch(pcText, /\$0/);

  // ChatCostSheet (portalled to document.body)
  t$.cleanup();
  installFetch([{
    method: "GET", path: "/teleharness/api/costs/chat/ses_nd", reply: () => ({
      turns: 4, totalMicro: 0,
      noData: { count: 4, byReason: { legacy: 4 } },
      byModel: [{ model: "m", title: "M", micro: 0, turns: 4, noData: 4, tokens: 0 }],
      subagents: { micro: 0, count: 2, noData: 2 },
      service: { micro: 0, count: 1, noData: 1 },
      tokens: { in: 0, out: 0, reason: 0, cacheRead: 0, w5m: 0, w1h: 0 },
    }),
  }]);
  const cs = t$.mount(ui.ChatCostSheet, { sid: "ses_nd", onClose: () => {} });
  await t$.waitFor(() => $(document.body, ".chat-cost-sheet .cost-big"));
  const sheet = $(document.body, ".chat-cost-sheet");
  assert.equal(text($(sheet, ".cost-big")), "нет данных");
  for (const el of $$(sheet, ".cost-num")) assert.doesNotMatch(text(el), /\$0/);
  cs.unmount();
});

// ---- BUG-451: CSV export hoists DateTimeFormat & keeps event loop responsive --------

test("BUG-451: streamCsv exports 10,000 rows fast without blocking the event loop", async () => {
  const row = {
    completed_at: T0, user_id: "u1", project: "/srv/app", title: "chat", sid: "s1",
    kind: "chat", engine: "claude", provider_id: "anthropic", model_id: "claude-sonnet-4-6",
    status: "ok", t_in: 100, t_out: 50, t_reason: 0, t_cache_read: 0, t_cache_w5m: 0, t_cache_w1h: 0,
    cost_micro: 123456, price_source: "table", price_version: 2, billing: "subscription",
  };
  // Verify exact formatting across valid & invalid timezones
  assert.match(csvRow(row, { delim: ";", tz: "Europe/Moscow" }), /^2026-11-20 12:00:00;/);
  assert.match(csvRow(row, { delim: ",", tz: "UTC" }), /^2026-11-20 09:00:00,/);
  assert.match(csvRow(row, { delim: ",", tz: "America/New_York" }), /^2026-11-20 04:00:00,/);
  assert.match(csvRow(row, { delim: ",", tz: "Invalid/Zone_XYZ" }), /^2026-11-20 09:00:00,/);

  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 5);
  let bytes = 0;
  const res = {
    writeHead() {},
    write(c) { bytes += c.length; return true; },
    end() {},
    on() {},
    once() {},
  };
  const rows = (function* () {
    for (let i = 0; i < 10_000; i++) yield { ...row, completed_at: T0 - i * 1000 };
  })();
  const t0 = performance.now();
  const out = await streamCsv(res, rows, { lang: "ru", tz: "Europe/Moscow", filename: "big.csv" });
  const ms = performance.now() - t0;
  clearInterval(timer);

  assert.equal(out.rows, 10_000);
  assert.equal(out.cancelled, false);
  assert.ok(bytes > 500_000);
  assert.ok(ms < 1000, `10k CSV rows took ${ms.toFixed(1)}ms (expected < 1000ms)`);
  assert.ok(ticks >= 1 || ms < 50, `event loop should tick during export (ticks=${ticks}, ms=${ms.toFixed(1)})`);
});

// ---- BUG-452: calendar date validation (400 vs 422) & resilient summary -------------

test("BUG-452: invalid calendar dates return 400 on summary, subscriptions, recalc; corrupt DB row does not 500", async () => {
  // Real calendar validation
  assert.equal(isIsoDay("2026-02-28"), true);
  assert.equal(isIsoDay("2024-02-29"), true);
  assert.equal(isIsoDay("2026-02-29"), false);
  assert.equal(isIsoDay("2026-02-31"), false);
  assert.equal(isIsoDay("2026-04-31"), false);
  assert.equal(isIsoDay("2026-99-99"), false);
  assert.equal(isIsoDay("2026-00-10"), false);
  assert.equal(isIsoDay("2026-13-01"), false);
  assert.equal(isIsoDay("2026-01-00"), false);

  assert.equal(resolvePeriod({ from: "2026-99-99", to: "2026-99-99" }, "UTC", T0), null);
  assert.equal(resolvePeriod({ period: "custom", from: "2026-02-31", to: "2026-03-05" }, "UTC", T0), null);

  const { ledger, rep, cleanup } = mkBackend();
  try {
    const call = mkRouter(ledger, rep);

    // Invalid calendar dates -> 400
    let r = await call("GET", "/teleharness/api/costs/summary?from=2026-99-99&to=2026-99-99");
    assert.equal(r.status, 400);
    r = await call("GET", "/teleharness/api/costs/summary?period=custom&from=2026-02-31&to=2026-03-05");
    assert.equal(r.status, 400);

    // Valid dates but from > to -> preserves 422
    r = await call("GET", "/teleharness/api/costs/summary?period=custom&from=2026-11-10&to=2026-11-01");
    assert.equal(r.status, 422);

    // PUT /subscriptions with invalid calendar dates -> 400
    const subVer = ledger.subscriptions().version;
    r = await call("PUT", "/teleharness/api/costs/subscriptions", {
      body: { version: subVer, items: [{ title: "Bad", providers: ["anthropic"], usdMonth: 100, activeFrom: "2026-99-99" }] },
    });
    assert.equal(r.status, 400);
    r = await call("PUT", "/teleharness/api/costs/subscriptions", {
      body: { version: subVer, items: [{ title: "Bad2", providers: ["anthropic"], usdMonth: "$100", activeFrom: "2026-02-01", activeTo: "2026-02-31" }] },
    });
    assert.equal(r.status, 400);

    // Valid "$100" subscription accepted
    r = await call("PUT", "/teleharness/api/costs/subscriptions", {
      body: { version: subVer, items: [{ title: "Claude Max", providers: ["anthropic"], usdMonth: "$100", activeFrom: "2026-11-01" }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.items[0].usdMonthMicro, 100_000_000);

    // POST /recalc with invalid calendar date -> 400; reversed valid dates -> 422
    r = await call("POST", "/teleharness/api/costs/recalc", { body: { from: "2026-02-31", to: "2026-03-05", dryRun: true } });
    assert.equal(r.status, 400);
    r = await call("POST", "/teleharness/api/costs/recalc", { body: { from: "2026-11-10", to: "2026-11-01", dryRun: true } });
    assert.equal(r.status, 422);

    // Bad project (>1000 chars) on /turns and /export.csv -> 400
    const longProj = "/" + "a".repeat(1005);
    r = await call("GET", `/teleharness/api/costs/turns?project=${encodeURIComponent(longProj)}`);
    assert.equal(r.status, 400);
    r = await call("GET", `/teleharness/api/costs/export.csv?project=${encodeURIComponent(longProj)}`);
    assert.equal(r.status, 400);

    // Resilient summary even if corrupt active_from already exists in SQLite
    ledger.db.prepare("UPDATE subscriptions SET active_from = '2026-99-99'").run();
    r = await call("GET", "/teleharness/api/costs/summary");
    assert.equal(r.status, 200, "summary must not 500 on pre-existing corrupt subscription date");
  } finally {
    cleanup();
  }
});

// ---- BUG-453: PriceEditor & savePrices preserve longContext cache rates & aliases ---

test("BUG-453: PriceEditor and ledger.savePrices preserve longContext cache rates and aliases", async () => {
  // 1) Backend mergePreservedFields + savePrices
  const { ledger, cleanup } = mkBackend();
  try {
    const prev = ledger.table();
    const withRich = prev.models.map((m, i) => i === 0 ? {
      ...m,
      aliases: ["alias-v1", "alias-v2"],
      longContext: {
        aboveInputTokens: 200_000,
        usdPerMTok: { input: 10, output: 37.5, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 },
      },
    } : m);
    const v1 = ledger.savePrices(withRich, { ifMatch: ledger.priceVersion().version, by: "admin" });
    const targetId = withRich[0].id;
    // Now save a payload that drops aliases and longContext cache fields
    const stripped = withRich.map((m) => m.id === targetId ? {
      id: m.id, title: m.title, provider: m.provider,
      usdPerMTok: { ...m.usdPerMTok, input: m.usdPerMTok.input + 1 },
      longContext: { aboveInputTokens: 200_000, usdPerMTok: { input: 11, output: 37.5 } },
    } : m);
    ledger.savePrices(stripped, { ifMatch: v1.version, by: "admin" });
    const saved = ledger.table().models.find((m) => m.id === targetId);
    assert.deepEqual(saved.aliases, ["alias-v1", "alias-v2"]);
    assert.equal(saved.longContext.usdPerMTok.input, 11);
    assert.equal(saved.longContext.usdPerMTok.output, 37.5);
    assert.equal(saved.longContext.usdPerMTok.cacheRead, 1);
    assert.equal(saved.longContext.usdPerMTok.cacheWrite5m, 12.5);
    assert.equal(saved.longContext.usdPerMTok.cacheWrite1h, 20);
  } finally {
    cleanup();
  }

  // 2) Frontend PriceEditor component
  const model = {
    id: "claude-opus-4-6",
    title: "Claude Opus 4.6",
    provider: "anthropic",
    aliases: ["claude-opus-4-6-20260101"],
    usdPerMTok: { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
    longContext: { aboveInputTokens: 200_000, usdPerMTok: { input: 10, output: 37.5, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 } },
    checkedAt: "2026-11-01",
    source: "https://docs.anthropic.com",
  };
  let savedPayload = null;
  installFetch([
    {
      method: "GET", path: "/teleharness/api/costs/summary", reply: () => ({
        period: { kind: "month", from: "2026-11-01", to: "2026-11-30", month: "2026-11" }, tz: "Europe/Moscow",
        priceVersion: { version: 2, createdAt: T0, createdBy: "admin" }, admin: true,
        totals: { turns: 0, subscriptionMicro: 0, apiPaidMicro: 0, subscriptionTurns: 0, apiTurns: 0, freeTurns: 0, engineEstimateTurns: 0, pricedLateTurns: 0, longCtxTurns: 0, partialTurns: 0 },
        noData: { count: 0, byReason: {} }, subscriptions: { configured: false, items: [] },
        byEngine: [], byModel: [], byProject: [], topChats: [], runs: [], byDay: [],
        budget: null, ledger: { ok: true }, backfill: [], noPriceModels: 0,
      }),
    },
    {
      method: "GET", path: "/teleharness/api/costs/prices", reply: () => ({
        version: 2, createdAt: T0, createdBy: "admin", models: [model], versions: [],
        warnings: { noPrice: [], stale: [], mismatch: [] }, staleDays: 90, mismatchPct: 10,
      }),
    },
    {
      method: "PUT", path: "/teleharness/api/costs/prices", reply: (req) => {
        savedPayload = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
        return { version: 3, prices: { version: 3, createdAt: T0, createdBy: "admin", models: savedPayload.models, versions: [], warnings: { noPrice: [], stale: [], mismatch: [] } } };
      },
    },
  ]);
  ui.store.me.value = { id: "admin", name: "admin", role: "admin" };
  const { root } = t$.mount(ui.CostsSection, {});
  await t$.waitFor(() => $(root, "[role='tab']"));
  const pricesTab = $$(root, "[role='tab']").find((b) => text(b).includes("Прайс"));
  await t$.click(pricesTab);
  await t$.waitFor(() => text(root).includes("Claude Opus 4.6"));
  const rowBtn = $$(root, "button.cost-row").find((b) => text(b).includes("Claude Opus 4.6"));
  await t$.click(rowBtn);
  await t$.waitFor(() => $(document.body, ".modal"));

  // Change base input price from 5 to 6 and save
  const modal = $(document.body, ".modal");
  const inp = $$(modal, ".cost-field").find((l) => /Вход, \$ за 1 млн/.test(l.textContent)).querySelector("input");
  inp.value = "6";
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  await t$.flush();
  const saveBtn = $$(modal, "button").find((b) => text(b).includes("Сохранить"));
  await t$.click(saveBtn);
  await t$.waitFor(() => savedPayload !== null);

  const outModel = savedPayload.models[0];
  assert.equal(outModel.usdPerMTok.input, 6);
  assert.deepEqual(outModel.aliases, ["claude-opus-4-6-20260101"]);
  assert.deepEqual(outModel.longContext, {
    aboveInputTokens: 200_000,
    usdPerMTok: { input: 10, output: 37.5, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  });
});

// ---- BUG-473: ChatCostSheet focus trap, inertShell, and Escape ----------------------

test("BUG-473: ChatCostSheet traps Tab focus, marks .shell inert, handles Escape, and restores focus on close", async () => {
  const shell = document.createElement("div");
  shell.className = "shell";
  const opener = document.createElement("button");
  opener.id = "opener";
  opener.textContent = "Open cost";
  shell.appendChild(opener);
  document.body.appendChild(shell);
  opener.focus();

  installFetch([{
    method: "GET", path: "/teleharness/api/costs/chat/ses_focus", reply: () => ({
      turns: 2, totalMicro: 1_500_000, noData: { count: 0, byReason: {} },
      byModel: [{ model: "glm-5.3", title: "GLM-5.3", micro: 1_500_000, turns: 2, noData: 0, tokens: 5000 }],
      subagents: { count: 0, micro: 0, noData: 0 },
      service: { count: 0, micro: 0, noData: 0 },
      tokens: { in: 3000, out: 2000, reason: 0, cacheRead: 0, w5m: 0, w1h: 0 },
    }),
  }]);

  let closed = 0;
  const { unmount } = t$.mount(ui.ChatCostSheet, {
    sid: "ses_focus",
    onClose: () => { closed += 1; },
  });
  await t$.waitFor(() => $(document.body, ".chat-cost-sheet .cost-big"));

  // .shell must be inert and aria-hidden while open
  assert.equal(shell.getAttribute("inert"), "");
  assert.equal(shell.getAttribute("aria-hidden"), "true");

  const sheet = $(document.body, ".chat-cost-sheet");
  assert.equal(sheet.getAttribute("tabindex"), "-1");
  const focusables = $$(sheet, "button");
  assert.ok(focusables.length >= 2, "sheet has close button and open-costs button");

  // Shift+Tab on first focusable wraps to last
  focusables[0].focus();
  const evShift = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
  document.dispatchEvent(evShift);
  assert.equal(document.activeElement, focusables[focusables.length - 1]);

  // Tab on last focusable wraps to first
  const evTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  document.dispatchEvent(evTab);
  assert.equal(document.activeElement, focusables[0]);

  // Escape invokes onClose
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(closed, 1);

  // Unmount removes inert and restores focus to opener
  unmount();
  assert.equal(shell.getAttribute("inert"), null);
  assert.equal(shell.getAttribute("aria-hidden"), null);
  assert.equal(document.activeElement, opener);
  shell.remove();
});

// ---- BUG-494: localized builtin author & locale-aware decimals across locales -------

test("BUG-494: fmtCost/fmtTokens/fmtDecimal use locale separators (de/fr/es/pt/en/ru) and Prices localizes 'builtin'", async () => {
  // German (comma decimal, dot grouping)
  assert.equal(text({ textContent: ui.fmtCost(820_000, { lang: "de" }) }), "$0,82");
  assert.equal(text({ textContent: ui.fmtCost(1_638_100_000, { lang: "de" }) }), "$1.638,10");
  assert.equal(text({ textContent: ui.fmtCost(400, { lang: "de" }) }), "< $0,01");
  assert.equal(ui.fmtDecimal(99.9, { lang: "de" }), "99,9");

  // Spanish & Portuguese (comma decimal, dot grouping)
  assert.equal(text({ textContent: ui.fmtCost(1_638_100_000, { lang: "es" }) }), "$1.638,10");
  assert.equal(text({ textContent: ui.fmtCost(820_000, { lang: "es" }) }), "$0,82");
  assert.equal(text({ textContent: ui.fmtCost(1_638_100_000, { lang: "pt" }) }), "$1.638,10");
  assert.equal(text({ textContent: ui.fmtCost(820_000, { lang: "pt" }) }), "$0,82");

  // French (comma decimal)
  assert.match(text({ textContent: ui.fmtCost(820_000, { lang: "fr" }) }), /^\$0,82$/);

  // English (dot decimal, comma grouping)
  assert.equal(text({ textContent: ui.fmtCost(1_638_100_000, { lang: "en" }) }), "$1,638.10");
  assert.equal(text({ textContent: ui.fmtCost(820_000, { lang: "en" }) }), "$0.82");
  assert.equal(text({ textContent: ui.fmtCost(400, { lang: "en" }) }), "< $0.01");

  // Russian (comma decimal, space grouping)
  assert.equal(text({ textContent: ui.fmtCost(1_638_100_000, { lang: "ru" }) }), "$1 638,10");
  assert.equal(text({ textContent: ui.fmtCost(820_000, { lang: "ru" }) }), "$0,82");

  // Prices tab localizes createdBy === 'builtin' and formats model rates with locale decimal
  const pricesPayload = {
    version: 1, createdAt: T0, createdBy: "builtin",
    models: [{ id: "m1", title: "Model One", providers: ["anthropic"], usdPerMTok: { input: 0.2, output: 0.25 } }],
    versions: [{ version: 1, createdAt: T0, createdBy: "builtin" }],
    warnings: { noPrice: [], stale: [], mismatch: [] }, staleDays: 90, mismatchPct: 10,
  };
  const summaryPayload = {
    period: { kind: "month", from: "2026-11-01", to: "2026-11-30", month: "2026-11" }, tz: "Europe/Moscow",
    priceVersion: { version: 1, createdAt: T0, createdBy: "builtin" }, admin: true,
    totals: { turns: 0, subscriptionMicro: 0, apiPaidMicro: 0, subscriptionTurns: 0, apiTurns: 0, freeTurns: 0, engineEstimateTurns: 0, pricedLateTurns: 0, longCtxTurns: 0, partialTurns: 0 },
    noData: { count: 0, byReason: {} }, subscriptions: { configured: false, items: [] },
    byEngine: [], byModel: [], byProject: [], topChats: [], runs: [], byDay: [],
    budget: null, ledger: { ok: true }, backfill: [], noPriceModels: 0,
  };
  installFetch([
    { method: "GET", path: "/teleharness/api/costs/summary", reply: () => summaryPayload },
    { method: "GET", path: "/teleharness/api/costs/prices", reply: () => pricesPayload },
  ]);
  ui.store.me.value = { id: "admin", name: "admin", role: "admin" };
  ui.setLang("ru");
  const { root } = t$.mount(ui.CostsSection, {});
  await t$.waitFor(() => $(root, "[role='tab']"));
  await t$.click($$(root, "[role='tab']").find((b) => text(b).includes("Прайс")));
  await t$.waitFor(() => text(root).includes("Model One"));
  const ruText = text(root);
  assert.match(ruText, /встроенный/);
  assert.doesNotMatch(ruText, /\bbuiltin\b/);
  assert.match(ruText, /вход \$0,2 · выход \$0,25/);

  // Switch to EN -> "built-in" and "$0.2" / "$0.25"
  ui.setLang("en");
  await t$.waitFor(() => text(root).includes("built-in"));
  const enText = text(root);
  assert.doesNotMatch(enText, /\bbuiltin\b/);
  assert.match(enText, /\$0\.2 .* \$0\.25/);
});

// ---- BUG-495: .cost-banner.is-warn compact desktop layout ---------------------------

test("BUG-495: warning banner with action link uses compact .has-action layout without 44px inline whitespace", async () => {
  installFetch([{
    method: "GET", path: "/teleharness/api/costs/summary", reply: () => ({
      period: { kind: "month", from: "2026-11-01", to: "2026-11-30", month: "2026-11" }, tz: "Europe/Moscow",
      priceVersion: { version: 1, createdAt: T0, createdBy: "builtin" }, admin: true,
      totals: { turns: 5, subscriptionMicro: 1_000_000, apiPaidMicro: 0, subscriptionTurns: 4, apiTurns: 0, freeTurns: 0, engineEstimateTurns: 0, pricedLateTurns: 0, longCtxTurns: 0, partialTurns: 0 },
      noData: { count: 1, byReason: { "no-price": 1 } },
      subscriptions: { configured: false, items: [] },
      byEngine: [], byModel: [], byProject: [], topChats: [], runs: [], byDay: [],
      budget: null, ledger: { ok: true }, backfill: [], noPriceModels: 1,
    }),
  }]);
  ui.store.me.value = { id: "admin", name: "admin", role: "admin" };
  const { root } = t$.mount(ui.CostsSection, {});
  await t$.waitFor(() => $(root, ".cost-banner.is-warn"));

  const banner = $(root, ".cost-banner.is-warn");
  assert.ok(banner.classList.contains("has-action"), "banner with action link has .has-action class");
  assert.ok($(banner, ".cost-banner-text"), "banner text wrapped in .cost-banner-text");
  assert.ok($(banner, ".cost-link"), "banner has action .cost-link");

  const css = readFileSync(path.resolve("src/components/costs.css"), "utf8");
  assert.match(css, /\.cost-banner\.has-action\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center/s);
  assert.match(css, /\.cost-banner\s+\.cost-link\s*\{[^}]*min-height:\s*auto/s);
  assert.match(css, /@media\s*\(pointer:\s*coarse\)\s*\{[^}]*\.cost-banner\s+\.cost-link\s*\{[^}]*min-height:\s*44px/s);
});

// ---- BUG-498: usdFieldError reaches n < 0 -> costs.val.nonNeg -----------------------

test("BUG-498: usdFieldError returns nonNeg for negative numbers (-3, -$3) and usdOnly for non-USD currency", async () => {
  assert.equal(ui.usdFieldError("-3"), "Нужно число не меньше 0");
  assert.equal(ui.usdFieldError("-$3"), "Нужно число не меньше 0");
  assert.equal(ui.usdFieldError("$-10,5"), "Нужно число не меньше 0");
  assert.equal(ui.usdFieldError("$"), "Заполните поле");
  assert.match(ui.usdFieldError("1990 ₽"), /долларах США/);
  assert.match(ui.usdFieldError("abc"), /долларах США/);
  assert.equal(ui.usdFieldError("0"), null);
  assert.equal(ui.usdFieldError("$100,50"), null);

  // UI flow: Subscriptions -> New -> input "-3" shows nonNeg error & disables Save
  installFetch([
    {
      method: "GET", path: "/teleharness/api/costs/summary", reply: () => ({
        period: { kind: "month", from: "2026-11-01", to: "2026-11-30", month: "2026-11" }, tz: "Europe/Moscow",
        priceVersion: { version: 1, createdAt: T0, createdBy: "builtin" }, admin: true,
        totals: { turns: 0, subscriptionMicro: 0, apiPaidMicro: 0, subscriptionTurns: 0, apiTurns: 0, freeTurns: 0, engineEstimateTurns: 0, pricedLateTurns: 0, longCtxTurns: 0, partialTurns: 0 },
        noData: { count: 0, byReason: {} }, subscriptions: { configured: false, items: [] },
        byEngine: [], byModel: [], byProject: [], topChats: [], runs: [], byDay: [],
        budget: null, ledger: { ok: true }, backfill: [], noPriceModels: 0,
      }),
    },
    { method: "GET", path: "/teleharness/api/costs/subscriptions", reply: () => ({ version: 1, items: [] }) },
  ]);
  ui.store.me.value = { id: "admin", name: "admin", role: "admin" };
  const { root } = t$.mount(ui.CostsSection, {});
  await t$.waitFor(() => $(root, "[role='tab']"));
  await t$.click($$(root, "[role='tab']").find((b) => text(b).includes("Подписки")));
  await t$.waitFor(() => $(root, "button.btn"));
  await t$.click($(root, "button.btn"));
  await t$.waitFor(() => $(document.body, ".modal"));

  const modal = $(document.body, ".modal");
  const usdInput = $(modal, "input[inputmode='decimal']");
  usdInput.value = "-3";
  usdInput.dispatchEvent(new Event("input", { bubbles: true }));
  await t$.waitFor(() => $(modal, ".cost-err"));
  assert.equal(text($(modal, ".cost-err")), "Нужно число не меньше 0");
  const saveBtn = $$(modal, "button").find((b) => text(b).includes("Сохранить"));
  assert.equal(saveBtn.disabled, true);
});
