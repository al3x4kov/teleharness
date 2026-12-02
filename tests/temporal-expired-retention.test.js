// BUG-342 (BUG-19.44): Temporal 14-day retention expiration must be classified as
// EXPIRED (kind="expired", cached as final=true), never UNAVAILABLE (503 / false down banner).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipelineRuntime } from "../lib/temporal/runtime.js";
import { summarizeRun, runSummaryCache } from "../lib/temporal/run-summary.js";
import { buildBoard } from "../lib/attention.js";
import { temporalRoutes } from "../routes/temporal.js";
import { DefinitionStore } from "../lib/temporal/definitions.js";

function tmpDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug342-"));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return path.join(dir, "starts.sqlite");
}

test("BUG-342: describeRun returns EXPIRED on Temporal 'workflow not found' and 503 on connection failure", async (t) => {
  const dbPath = tmpDb(t);
  let mode = "not_found";
  const rt = pipelineRuntime(dbPath, {
    address: "127.0.0.1:17235",
    namespace: "teleharness-production",
    taskQueue: "teleharness-pipeline-v1",
    cli: "/opt/temporal/temporal",
    execute: async () => {
      if (mode === "not_found") {
        const err = new Error("Command failed");
        err.stderr = "Error: failed describing workflow: workflow not found for ID: 6007ee1b-87a0-4ef9-996b-22158f4e3ada\n";
        throw err;
      }
      const err = new Error("Command failed");
      err.stderr = "Error: failed describing workflow: connection error: desc = \"transport: Error while dialing: dial tcp 127.0.0.1:17235: connect: connection refused\"\n";
      throw err;
    },
  });
  t.after(() => { try { rt.db.close(); } catch {} });

  const expired = await rt.describeRun("6007ee1b-87a0-4ef9-996b-22158f4e3ada");
  assert.equal(expired.status, "EXPIRED");
  assert.equal(expired.workflowId, "6007ee1b-87a0-4ef9-996b-22158f4e3ada");
  assert.equal(expired.runId, null);
  assert.equal(expired.state, null);

  mode = "conn_refused";
  await assert.rejects(
    () => rt.describeRun("6007ee1b-87a0-4ef9-996b-22158f4e3ada"),
    (e) => e.status === 503,
  );
});

test("BUG-342: summarizeRun maps EXPIRED to kind='expired' and runSummaryCache caches EXPIRED as final=true", async () => {
  const steps = [{ id: "s1", name: "Шаг", type: "timer" }];
  const s = summarizeRun({ workflowId: "w-old", runId: null, status: "EXPIRED", state: null, startTime: null, closeTime: null }, steps);
  assert.equal(s.kind, "expired");
  assert.equal(s.status, "EXPIRED");
  assert.equal(s.waiting, false);

  let calls = 0;
  let nowVal = 0;
  const cache = runSummaryCache(async (id) => {
    calls++;
    return { workflowId: id, runId: null, status: "EXPIRED", state: null, startTime: null, closeTime: null };
  }, { ttlMs: 3000, now: () => nowVal });

  const first = await cache.describe("w-old");
  assert.equal(first.status, "EXPIRED");
  nowVal = 60_000; // far past ttlMs
  const second = await cache.describe("w-old");
  assert.equal(second.status, "EXPIRED");
  assert.equal(calls, 1, "EXPIRED workflow must be cached as final and not re-queried");
});

test("BUG-342: attention board ignores expired runs (no unknown/source-down, sources.temporal stays ok)", () => {
  const now = Date.parse("2026-12-02T17:00:00Z");
  const expiredRun = { workflowId: "w-old", name: "Старый QA", summary: { kind: "expired", status: "EXPIRED" } };
  const okRun = { workflowId: "w-ok", name: "Ночной пайп", summary: { kind: "ok", status: "COMPLETED", closeTime: "2026-12-02T05:00:00Z" } };
  const board = buildBoard({
    now,
    sessions: [],
    status: {},
    runs: [expiredRun, okRun],
    sources: { opencode: "ok", claude: "ok", temporal: "ok", reviews: "ok" },
    user: { seen: {}, snooze: {} },
    pins: new Set(),
  });
  assert.equal(board.items.some((it) => it.key === "run:w-old"), false, "expired run must not show up as unknown/source-down or failed on board");
  assert.equal(board.sources.temporal, "ok");
});

test("BUG-342: GET /runs/:id returns 200 EXPIRED without resumeOptions and POST /resume returns 409", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug342-routes-"));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const store = new DefinitionStore({ file: path.join(dir, "defs.json") });
  const user = { id: "admin", role: "admin" };
  const draft = { name: "Pipe", directory: dir, inputs: [], steps: [{ id: "t1", name: "Wait", type: "timer", seconds: 5, dependsOn: [] }] };
  const rec = store.create(user.id, draft);
  store.publish(user.id, rec.id, rec.revision);

  const routes = temporalRoutes({
    store,
    dirAllowed: () => true,
    engineAllowed: () => true,
    validatePipeline: () => {},
    readJsonBody: async (req) => req.body,
    sendJson: (res, status, body) => { res.status = status; res.body = body; },
    listRuns: async () => [{ workflowId: "wf-expired-1", definitionId: rec.id, version: 1, accepted: 1 }],
    lookupRun: async () => ({ workflowId: "wf-expired-1", definitionId: rec.id, version: 1, accepted: 1, inputs: "{}" }),
    describeRun: async (id) => ({ workflowId: id, runId: null, status: "EXPIRED", state: null, startTime: null, closeTime: null }),
    resumePipeline: async () => { throw new Error("should not be called"); },
    results: { steps: () => ["t1"], chats: () => ({}), runFolder: () => null },
  });

  const call = async (method, urlPath, body) => {
    const r = routes.find((x) => x.method === method && (typeof x.path === "string" ? x.path === urlPath : x.path.test(urlPath)));
    assert.ok(r, `route not found: ${method} ${urlPath}`);
    const match = r.path instanceof RegExp ? urlPath.match(r.path) : null;
    const res = {};
    await r.handler({ req: { body }, res, user, match, url: new URL("http://localhost" + urlPath) });
    return res;
  };

  const listRes = await call("GET", "/teleharness/api/temporal/runs");
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body[0].summary.kind, "expired");

  const detailRes = await call("GET", "/teleharness/api/temporal/runs/wf-expired-1");
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.body.status, "EXPIRED");
  assert.equal(detailRes.body.summary.kind, "expired");
  assert.equal(detailRes.body.resumeOptions, undefined);
  assert.deepEqual(detailRes.body.resultSteps, ["t1"]);

  const resumeRes = await call("POST", "/teleharness/api/temporal/runs/wf-expired-1/resume", {
    requestId: "11111111-1111-4111-8111-111111111111",
    version: 1,
  });
  assert.equal(resumeRes.status, 409);
  assert.match(resumeRes.body.error, /истекла|14/i);
});
