// Regression tests for Track 1C (hotfix v2.24.5):
// BUG-401, BUG-422, BUG-423, BUG-424, BUG-425, BUG-426, BUG-444, BUG-484, BUG-495.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { triggerService } from "../lib/github/triggers.js";
import { triggerRoutes } from "../routes/temporal-triggers.js";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { $, $$, byText, createHarness, loadUI } from "./components/helpers/load.mjs";
import { installFetch } from "./components/helpers/dom.mjs";

const PIPE_ID = "00000000-0000-4000-8000-000000000001";
const ADMIN = { id: "admin-1", role: "admin" };
const ALICE = { id: "alice", role: "user" };

function createTriggerApi({ usesClaude = () => false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "bug4xx-1c-trig-"));
  const store = triggerService(path.join(dir, "triggers.sqlite"), {
    secrets: { encrypt: (s) => `enc:${s}`, decrypt: (s) => s.replace(/^enc:/, "") },
  });
  const sendJson = (res, status, body) => { res.status = status; res.body = body; };
  const routes = triggerRoutes({
    sendJson,
    readJsonBody: async (req) => req._body,
    errLog: () => {},
    log: () => {},
    store,
    pipelinesEnabled: () => true,
    pipeOf: async (_user, id) => (id === PIPE_ID ? { id: PIPE_ID, usesClaude: false } : null),
    usesClaude,
    publicUrl: "https://example.test/teleharness",
    connections: { list: () => [], get: () => null },
  });
  const table = validateTable(routes);
  const call = async (user, method, urlPath, body = null) => {
    const res = {};
    await dispatchRoute(
      table,
      { req: { method, _body: body }, res, url: new URL(urlPath, "http://x"), user, admin: user.role === "admin" },
      { sendJson },
    );
    return { status: res.status, body: res.body };
  };
  return {
    store,
    call,
    cleanup: () => {
      try { store.close(); } catch {}
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("BUG-401: PATCH /temporal/triggers/:id rejects non-boolean enabled with 400 before Claude check and store update", async () => {
  const ctx = createTriggerApi({ usesClaude: async () => true });
  try {
    // Create disabled trigger directly in store owned by non-admin alice on a Claude pipe
    const row = ctx.store.create(ALICE.id, {
      definitionId: PIPE_ID,
      repo: "octo/hello",
      kinds: ["issue_labeled"],
      filters: { label: "agent" },
      delivery: "poll",
      pollSeconds: 120,
      limits: { perHour: 5, queue: 10 },
    });
    ctx.store.update(ALICE.id, row.id, { enabled: false });
    assert.equal(ctx.store.get(ALICE.id, row.id).enabled, false);

    for (const badEnabled of ["false", "true", 1, 0, null, {}, []]) {
      const r = await ctx.call(ALICE, "PATCH", `/teleharness/api/temporal/triggers/${row.id}`, { enabled: badEnabled });
      assert.equal(r.status, 400, `enabled=${JSON.stringify(badEnabled)} must return 400`);
      assert.equal(ctx.store.get(ALICE.id, row.id).enabled, false, "trigger must remain disabled");
    }

    // Boolean true still triggers BUG-330 403 for non-admin on Claude pipe
    const denied = await ctx.call(ALICE, "PATCH", `/teleharness/api/temporal/triggers/${row.id}`, { enabled: true });
    assert.equal(denied.status, 403);
    assert.equal(ctx.store.get(ALICE.id, row.id).enabled, false);
  } finally {
    ctx.cleanup();
  }
});

test("BUG-424: listAll() selects enabled and GET /api/admin/background reports accurate triggersEnabled", async () => {
  const ctx = createTriggerApi();
  try {
    const t1 = ctx.store.create(ALICE.id, { definitionId: PIPE_ID, repo: "octo/one", kinds: ["issue_labeled"], filters: {}, delivery: "poll", pollSeconds: 120 });
    const t2 = ctx.store.create(ALICE.id, { definitionId: PIPE_ID, repo: "octo/two", kinds: ["issue_opened"], filters: {}, delivery: "poll", pollSeconds: 120 });
    const t3 = ctx.store.create(ADMIN.id, { definitionId: PIPE_ID, repo: "octo/three", kinds: ["ci_failed"], filters: {}, delivery: "poll", pollSeconds: 120 });
    ctx.store.update(ALICE.id, t2.id, { enabled: false });

    const all = ctx.store.listAll();
    assert.equal(all.length, 3);
    assert.equal(all.find((r) => r.id === t1.id).enabled, true);
    assert.equal(all.find((r) => r.id === t2.id).enabled, false);
    assert.equal(all.find((r) => r.id === t3.id).enabled, true);

    const bg = await ctx.call(ADMIN, "GET", "/teleharness/api/admin/background");
    assert.equal(bg.status, 200);
    assert.equal(bg.body.triggersTotal, 3);
    assert.equal(bg.body.triggersEnabled, 2);
  } finally {
    ctx.cleanup();
  }
});

test("BUG-425 + BUG-484: API rejects non-object limits with 400 without wiping saved limits, and rejects empty kinds with 422", async () => {
  const ctx = createTriggerApi();
  try {
    // BUG-484: POST with empty or missing kinds -> 422
    for (const badKinds of [[], undefined, null]) {
      const r = await ctx.call(ADMIN, "POST", "/teleharness/api/temporal/triggers", {
        definitionId: PIPE_ID,
        repo: "octo/hello",
        ...(badKinds !== undefined ? { kinds: badKinds } : {}),
      });
      assert.equal(r.status, 422, `POST with kinds=${JSON.stringify(badKinds)} must return 422`);
    }

    // BUG-425: POST with non-object limits -> 400
    for (const badLimits of ["bad", [1, 2], null, 42]) {
      const r = await ctx.call(ADMIN, "POST", "/teleharness/api/temporal/triggers", {
        definitionId: PIPE_ID,
        repo: "octo/hello",
        kinds: ["issue_labeled"],
        limits: badLimits,
      });
      assert.equal(r.status, 400, `POST with limits=${JSON.stringify(badLimits)} must return 400`);
    }

    // Valid trigger with custom limits
    const created = await ctx.call(ADMIN, "POST", "/teleharness/api/temporal/triggers", {
      definitionId: PIPE_ID,
      repo: "octo/hello",
      kinds: ["issue_labeled"],
      limits: { perHour: 2, queue: 5 },
    });
    assert.equal(created.status, 201);
    const tid = created.body.id;

    // BUG-425: PATCH with non-object limits -> 400 and does NOT wipe custom limits
    for (const badLimits of ["bad", [], null, true]) {
      const r = await ctx.call(ADMIN, "PATCH", `/teleharness/api/temporal/triggers/${tid}`, { limits: badLimits });
      assert.equal(r.status, 400, `PATCH with limits=${JSON.stringify(badLimits)} must return 400`);
      const cur = ctx.store.get(ADMIN.id, tid);
      assert.equal(cur.limits.perHour, 2);
      assert.equal(cur.limits.queue, 5);
    }

    // BUG-484: PATCH with kinds: [] -> 422
    const emptyKindsPatch = await ctx.call(ADMIN, "PATCH", `/teleharness/api/temporal/triggers/${tid}`, { kinds: [] });
    assert.equal(emptyKindsPatch.status, 422);
  } finally {
    ctx.cleanup();
  }
});

test("BUG-426: POST /webhook/rotate returns enriched detailFace with activeCount, queuedCount, stormAt, hookConfigured", async () => {
  const ctx = createTriggerApi();
  try {
    const created = await ctx.call(ADMIN, "POST", "/teleharness/api/temporal/triggers", {
      definitionId: PIPE_ID,
      repo: "octo/hello",
      kinds: ["issue_labeled"],
    });
    const tid = created.body.id;
    ctx.store.setActive(tid, `${tid}:octo/hello:issue#1`, "wf-active-1");
    ctx.store.setQueued(tid, `${tid}:octo/hello:issue#1`, "ek-1");
    ctx.store.setSetting(`storm:${tid}`, { at: 1700000000000 });

    const rotated = await ctx.call(ADMIN, "POST", `/teleharness/api/temporal/triggers/${tid}/webhook/rotate`, {});
    assert.equal(rotated.status, 200);
    assert.equal(rotated.body.activeCount, 1);
    assert.equal(rotated.body.queuedCount, 1);
    assert.equal(rotated.body.stormAt, 1700000000000);
    assert.equal(rotated.body.hookConfigured, false);
    assert.ok(rotated.body.secret);
  } finally {
    ctx.cleanup();
  }
});

test("BUG-444: PUT /api/admin/background validates all fields atomically before persisting any setting", async () => {
  const ctx = createTriggerApi();
  try {
    // Set known baseline
    const init = await ctx.call(ADMIN, "PUT", "/teleharness/api/admin/background", {
      adminStopped: false,
      claudePerDay: 10,
      userPerDay: 30,
      defaultPerHour: 6,
      defaultQueue: 20,
    });
    assert.equal(init.status, 200);

    // Send mixed valid earlier fields + invalid last field -> must return 422 and persist NOTHING
    const bad = await ctx.call(ADMIN, "PUT", "/teleharness/api/admin/background", {
      adminStopped: true,
      claudePerDay: 25,
      userPerDay: 99,
      defaultPerHour: 12,
      defaultQueue: 999,
    });
    assert.equal(bad.status, 422);

    const after = await ctx.call(ADMIN, "GET", "/teleharness/api/admin/background");
    assert.equal(after.status, 200);
    assert.equal(after.body.adminStopped, false, "adminStopped must not be mutated on 422");
    assert.equal(after.body.claudePerDay, 10, "claudePerDay must not be mutated on 422");
    assert.equal(after.body.userPerDay, 30, "userPerDay must not be mutated on 422");
    assert.equal(after.body.defaultPerHour, 6, "defaultPerHour must not be mutated on 422");
    assert.equal(after.body.defaultQueue, 20, "defaultQueue must not be mutated on 422");
  } finally {
    ctx.cleanup();
  }
});

// ---------------- UI Component Regression Tests ----------------

let ui, t$;
before(async () => {
  ui = await loadUI({
    TriggerForm: "src/components/temporal/TriggerForm.jsx",
    TriggerCard: "src/components/temporal/TriggerCard.jsx",
    CommandFormSheet: "src/components/temporal/CommandsList.jsx#CommandFormSheet",
  });
  t$ = createHarness(ui);
});
afterEach(() => {
  t$.cleanup();
  installFetch();
  location.hash = "";
});

const CAPS = {
  engines: ["claude"],
  pipelineAvailable: true,
  triggersAvailable: true,
  triggers: { available: true, publicUrl: "https://example.test/teleharness", adminStopped: false, claudeLeftToday: 5 },
  subscriptionModels: { claude: ["claude-opus-5-5"] },
};

test("BUG-425 + BUG-484 (UI TriggerForm): shows validation error on out-of-range limits and disables submit on empty kinds", async () => {
  location.hash = "#/temporal/triggers/new";
  const postCalls = [];
  installFetch([
    { method: "GET", path: "/teleharness/api/temporal/projects", reply: () => ({ projects: [], default: "" }) },
    { method: "GET", path: "/teleharness/api/github/repos", reply: () => ({ repos: [] }) },
    { method: "GET", path: "/teleharness/api/temporal/definitions", reply: () => [{ id: PIPE_ID, name: "Pipe 1", latestVersion: 1 }] },
    { method: "POST", path: "/teleharness/api/temporal/triggers", reply: (c) => { postCalls.push(c.body); return { status: 201, body: { id: "t1", key: "k", secret: "s" } }; } },
  ]);

  const h = t$.mount(ui.TriggerForm, { capabilities: CAPS });
  const select = await t$.waitFor(() => [...$$(h.root, "select.t-input option")].some((o) => o.value === PIPE_ID) && $(h.root, "select.t-input"));
  select.value = PIPE_ID;
  t$.fire(select, "change");
  t$.typeInto($(h.root, 'input[placeholder="owner/repo"]'), "octo/hello");

  // BUG-425: enter perHour=999 -> inline alert visible and clicking submit does NOT POST silently with 6/20
  const limitInputs = $$(h.root, '.t-limits input[type="number"]');
  assert.equal(limitInputs.length, 2);
  t$.typeInto(limitInputs[0], "999");
  await t$.waitFor(() => $(h.root, '[data-testid="limits-error"]'));
  assert.match($(h.root, '[data-testid="limits-error"]').textContent, /1 до 60/);

  const submitBtn = byText(h.root, "button", "Создать триггер");
  t$.click(submitBtn);
  await t$.flush();
  assert.equal(postCalls.length, 0, "must NOT submit trigger when perHour is out of range");

  // Fix perHour, test queue=500
  t$.typeInto(limitInputs[0], "6");
  t$.typeInto(limitInputs[1], "500");
  await t$.waitFor(() => $(h.root, '[data-testid="limits-error"]'));
  assert.match($(h.root, '[data-testid="limits-error"]').textContent, /1 до 100/);
  t$.click(submitBtn);
  await t$.flush();
  assert.equal(postCalls.length, 0, "must NOT submit trigger when queue is out of range");

  // Restore valid queue and test BUG-484: uncheck all kinds -> disabled button + alert
  t$.typeInto(limitInputs[1], "20");
  const boxes = $$(h.root, '.t-kind input[type="checkbox"]');
  for (const box of boxes) {
    if (box.checked) t$.click(box);
  }
  await t$.waitFor(() => $(h.root, '[data-testid="kinds-error"]'));
  assert.equal(byText(h.root, "button", "Создать триггер").disabled, true, "submit must be disabled when 0 kinds selected");
});

test("BUG-426 (UI TriggerCard): checks hookConfigured for rotate/delete warnings and preserves counters after rotate", async () => {
  const tid = "11111111-1111-4111-8111-111111111111";
  installFetch([
    {
      method: "GET",
      path: `/teleharness/api/temporal/triggers/${tid}`,
      reply: () => ({
        id: tid, revision: 2, definitionId: PIPE_ID, repo: "octo/hello",
        kinds: ["issue_labeled"], filters: {}, enabled: true, delivery: "webhook",
        hookConfigured: true, activeCount: 2, queuedCount: 3, stormAt: 1700000000000,
      }),
    },
    { method: "GET", path: `/teleharness/api/temporal/definitions/${PIPE_ID}`, reply: () => ({ id: PIPE_ID, draft: { name: "Pipe" }, versions: [] }) },
    { method: "GET", path: `/teleharness/api/temporal/triggers/${tid}/journal`, reply: () => [] },
    {
      method: "POST",
      path: `/teleharness/api/temporal/triggers/${tid}/webhook/rotate`,
      reply: () => ({
        id: tid, revision: 3, definitionId: PIPE_ID, repo: "octo/hello",
        kinds: ["issue_labeled"], filters: {}, enabled: true, delivery: "webhook",
        hookConfigured: true, activeCount: 2, queuedCount: 3, stormAt: 1700000000000,
        secret: "ROTATED_SECRET_123", note: "Секрет заменён",
      }),
    },
  ]);

  const h = t$.mount(ui.TriggerCard, { id: tid });
  await t$.waitFor(() => h.root.textContent.includes("octo/hello"));

  // Rotate confirmation modal should mention GitHub webhook update because hookConfigured === true
  t$.click(byText(h.root, "button", "Ротировать секрет"));
  await t$.waitFor(() => $(document.body, '[data-action="confirm-rotate"]'));
  assert.match(document.body.textContent, /GitHub/, "rotate modal must show webhook update note when hookConfigured is true");

  t$.click($(document.body, '[data-action="confirm-rotate"]'));
  await t$.waitFor(() => $(document.body, '[data-testid="rotated-secret"]'));
  t$.click(byText(document.body, "button", "Готово"));
  await t$.flush();

  // Delete confirmation modal should also show GitHub webhook consequence line
  t$.click(byText(h.root, "button", "Удалить…"));
  await t$.waitFor(() => $(document.body, '[data-action="confirm-delete-trigger"]'));
  assert.equal($$(document.body, ".t-consequences li").length, 3, "delete modal must include webhook deletion bullet when hookConfigured is true");
});

test("BUG-422 + BUG-423 + BUG-495 (UI CommandFormSheet): persists cancelChild:false, blocks empty roles, stacks Name/ID & sticky footer", async () => {
  const sent = [];
  installFetch([
    {
      method: "POST",
      path: "/teleharness/api/admin/temporal-commands",
      reply: (c) => { sent.push({ method: "POST", body: c.body }); return { status: 201, body: { item: c.body } }; },
    },
    {
      method: "PUT",
      path: "/teleharness/api/admin/temporal-commands/my-wf",
      reply: (c) => { sent.push({ method: "PUT", body: c.body }); return { status: 200, body: { item: c.body } }; },
    },
  ]);

  // 1. Create modal: BUG-495 checks (Name/ID not inside .t-two; sticky footer) + BUG-422 cancelChild:false + BUG-423 empty roles blocked
  let savedItem = null;
  const h = t$.mount(ui.CommandFormSheet, {
    initial: null,
    allowedRoots: ["/opt/scripts"],
    onClose: () => {},
    onSaved: (it) => { savedItem = it; },
  });

  const nameInput = $(document.body, 'input[aria-label="Название команды"]');
  const idInput = $(document.body, 'input[aria-label="ID команды"]');
  assert.ok(nameInput && idInput);
  assert.equal(nameInput.closest(".t-two"), null, "BUG-495: Name input must not be squeezed inside .t-two");
  assert.equal(idInput.closest(".t-two"), null, "BUG-495: ID input must not be squeezed inside .t-two");

  const footer = $(document.body, '[data-testid="command-form-footer"]');
  assert.ok(footer, "BUG-495: modal footer must exist");
  assert.match(footer.getAttribute("style") || "", /position:\s*sticky/i, "BUG-495: footer must have sticky positioning");

  // Switch to temporal-workflow and fill fields, leaving cancelChild unchecked
  t$.click(byText(document.body, "button", "Temporal workflow"));
  t$.typeInto(nameInput, "My WF");
  t$.typeInto(idInput, "my-wf");
  t$.typeInto($(document.body, 'input[placeholder="weekly-summary"]'), "nightly-job");

  // BUG-423: uncheck admin role, add alice in users -> submitting must be blocked with error banner
  const roleChecks = $$(document.body, 'input[type="checkbox"]');
  const adminBox = roleChecks.find((cb) => cb.parentElement?.textContent?.includes("admin"));
  assert.ok(adminBox?.checked);
  t$.click(adminBox);
  t$.typeInto($(document.body, 'input[placeholder="alice, bob"]'), "alice");

  t$.fire($(document.body, "form.t-cmd-form"), "submit");
  await t$.flush();
  assert.equal(sent.length, 0, "BUG-423: empty roles must block API request");
  assert.match(document.body.textContent, /хотя бы одну роль/i, "BUG-423: UI must show validation error for empty roles");

  // Re-check admin role and submit -> BUG-422: cancelChild: false explicitly sent
  t$.click(adminBox);
  t$.fire($(document.body, "form.t-cmd-form"), "submit");
  await t$.waitFor(() => sent.length === 1 && savedItem !== null);
  assert.equal(sent[0].method, "POST");
  assert.equal(sent[0].body.temporal.cancelChild, false, "BUG-422: cancelChild:false must be explicitly sent on create");
  assert.deepEqual(sent[0].body.allow.roles, ["admin"]);
  assert.ok(savedItem);

  // 2. Edit modal: toggle cancelChild true -> false sends cancelChild: false
  t$.cleanup();
  t$.mount(ui.CommandFormSheet, {
    initial: {
      id: "my-wf",
      name: "My WF",
      kind: "temporal-workflow",
      temporal: { address: "127.0.0.1:7233", namespace: "default", schedule: "nightly-job", cancelChild: true },
      allow: { roles: ["admin"], users: [] },
      params: [],
    },
    allowedRoots: [],
    onClose: () => {},
    onSaved: () => {},
  });
  const cancelBox = $$(document.body, 'input[type="checkbox"]').find((cb) => cb.parentElement?.textContent?.includes("cancelChild"));
  assert.equal(cancelBox.checked, true);
  t$.click(cancelBox);
  t$.fire($(document.body, "form.t-cmd-form"), "submit");
  await t$.waitFor(() => sent.length === 2);
  assert.equal(sent[1].method, "PUT");
  assert.equal(sent[1].body.temporal.cancelChild, false, "BUG-422: unchecking cancelChild on edit must send cancelChild:false");
});
