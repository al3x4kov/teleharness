// FEAT-19.43: unit & integration tests for Temporal pipeline supervisor agent («агент-доводчик»).
import test from "node:test";
import { setLang as __pinSetLang } from "../src/lib/i18n.js";
// BUG-412: пин языка до выполнения тестов — ожидания в этом файле рассчитаны на RU-строки.
await __pinSetLang("ru", { persist: false, sync: false });
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { validDraftShape, validateDefinition } from "../shared/temporal-definition.js";
import { projectPlan, prepareRun } from "../lib/temporal/prepare-bridge.js";
import { pipelineRuntime } from "../lib/temporal/runtime.js";
import { pipelineArtifacts } from "../lib/temporal/artifacts.js";
import { DefinitionStore } from "../lib/temporal/definitions.js";
import {
  supervisorService,
  parseSupervisorDirectives,
  detectFailedStepId,
  buildSupervisorPrompt,
} from "../lib/temporal/supervisor.js";
import { temporalRoutes } from "../routes/temporal.js";
import { unsupportedReasons } from "../src/components/temporal/readiness.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

function baseDef(extra = {}) {
  return {
    name: "Тест пайпа с доводчиком",
    directory: "/srv/project",
    inputs: [{ name: "target", type: "string", required: false }],
    steps: [
      {
        id: "s1",
        name: "Шаг 1",
        type: "model",
        engine: "acp",
        model: "gemini-4-neon-high",
        instruction: "Сделай работу",
        timeoutSeconds: 300,
        maxAttempts: 1,
        dependsOn: [],
      },
      {
        id: "s2",
        name: "Шаг 2",
        type: "model",
        engine: "acp",
        model: "gemini-4-neon-high",
        instruction: "Проверь {{steps.s1}}",
        timeoutSeconds: 300,
        maxAttempts: 1,
        dependsOn: ["s1"],
      },
    ],
    ...extra,
  };
}

test("schema: validDraftShape and validateDefinition accept valid supervisor and reject invalid", () => {
  const okDef = baseDef({
    supervisor: {
      enabled: true,
      engine: "acp",
      model: "gemini-4-neon-high",
      maxAttempts: 3,
      timeoutSeconds: 1800,
      instruction: "При утечке секрета сразу ESCALATE",
    },
  });
  assert.equal(validDraftShape(okDef), true);
  assert.deepEqual(validateDefinition(okDef), { valid: true, errors: [] });

  const offDef = baseDef({ supervisor: { enabled: false } });
  assert.equal(validDraftShape(offDef), true);
  assert.deepEqual(validateDefinition(offDef), { valid: true, errors: [] });

  const badLimits = baseDef({
    supervisor: {
      enabled: true,
      engine: "unknown",
      model: "",
      maxAttempts: 9,
      timeoutSeconds: 10,
      instruction: "x".repeat(4001),
    },
  });
  assert.equal(validDraftShape(badLimits), false);
  const res = validateDefinition(badLimits);
  assert.equal(res.valid, false);
  assert.ok(res.errors.filter((e) => e.field === "supervisor").length >= 4);
});

test("readiness: checks supervisor ledger and subscription model availability", () => {
  const def = baseDef({
    supervisor: { enabled: true, engine: "acp", model: "gemini-4-neon-high", maxAttempts: 3, timeoutSeconds: 1800 },
  });
  const ok = unsupportedReasons(def, { acp: ["gemini-4-neon-high"] }, { ledger: "postgres" });
  assert.deepEqual(ok, []);

  const noLedger = unsupportedReasons(def, { acp: ["gemini-4-neon-high"] }, { ledger: "none" });
  assert.ok(noLedger.some((r) => r.includes("Агент-доводчик") && r.includes("PostgreSQL")));

  const noModel = unsupportedReasons(def, { acp: ["other-model"] }, { ledger: "postgres" });
  assert.ok(noModel.some((r) => r.includes("Агент-доводчик") && r.includes("недоступна")));
});

test("prepareRun: projects supervisor for root run, strips it for supervisor child runs (recursion guard), enforces engine ACL", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sup-prep-"));
  let db = null;
  try {
    const store = new DefinitionStore({ file: path.join(dir, "defs.json") });
    db = new DatabaseSync(path.join(dir, "rt.sqlite"));
    db.exec(`
      CREATE TABLE starts(
        owner TEXT, request_id TEXT, definition_id TEXT, version INTEGER,
        workflow_id TEXT UNIQUE, accepted INTEGER, inputs TEXT, source TEXT,
        root_workflow_id TEXT, resume_seed TEXT
      );
    `);
    const def = baseDef({
      directory: dir,
      supervisor: { enabled: true, engine: "acp", model: "gemini-4-neon-high", maxAttempts: 4, timeoutSeconds: 900, instruction: "секретная инструкция" },
    });
    const created = store.create("u1", def);
    const pub = store.publish("u1", created.id, created.revision);
    const version = pub.versions.at(-1).version;
    const rootWf = "11111111-1111-4111-8111-111111111111";
    const childWf = "22222222-2222-4222-8222-222222222222";
    const runId = "33333333-3333-4333-8333-333333333333";

    db.prepare("INSERT INTO starts VALUES(?,?,?,?,?,1,'{}','manual',NULL,NULL)").run("u1", "req1", created.id, version, rootWf);
    db.prepare("INSERT INTO starts VALUES(?,?,?,?,?,1,'{}','supervisor',?,NULL)").run("u1", "req2", created.id, version, childWf, rootWf);

    const commonDeps = {
      db,
      store,
      getUser: async (id) => ({ id, role: "admin", disabled: false }),
      dirAllowed: () => true,
      engineAllowed: () => true,
    };

    const planRoot = await prepareRun(commonDeps, { launchRef: rootWf, workflowId: rootWf, runId });
    assert.deepEqual(planRoot.supervisor, { enabled: true, maxAttempts: 4, timeoutSeconds: 900 });
    assert.equal(planRoot.supervisor.instruction, undefined, "instruction must never leak to Temporal projection");

    const planChild = await prepareRun(commonDeps, { launchRef: childWf, workflowId: childWf, runId });
    assert.equal(planChild.supervisor, undefined, "supervisor child run must not spawn another supervisor");

    // Denied supervisor engine
    await assert.rejects(
      prepareRun(
        {
          ...commonDeps,
          getUser: async (id) => ({ id, role: "user", disabled: false }),
          engineAllowed: (_u, eng) => eng !== "acp",
        },
        { launchRef: rootWf, workflowId: rootWf, runId },
      ),
      (err) => err.status === 403,
    );
  } finally {
    try { db?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseSupervisorDirectives: parses RESUME, ESCALATE, DONE, step and redacts secrets", () => {
  const r1 = parseSupervisorDirectives("Починил тест.\nSUPERVISOR_ACTION: RESUME\nRESUME_FROM_STEP: s2\nSUPERVISOR_SUMMARY: Исправил flaky-тест");
  assert.deepEqual(r1, { action: "resume", resumeFromStep: "s2", summary: "Исправил flaky-тест" });

  const fakeGh = ["ghp", "123456789012345678901234567890123456"].join("_");
  const r2 = parseSupervisorDirectives(`**SUPERVISOR_ACTION:** ESCALATE\nSUPERVISOR_SUMMARY: Найдена утечка ${fakeGh}`);
  assert.equal(r2.action, "escalate");
  assert.ok(!r2.summary.includes(fakeGh.slice(0, 14)), "secret must be redacted from summary");

  const r3 = parseSupervisorDirectives("Всё готово.\nSUPERVISOR_ACTION: DONE\nSUPERVISOR_SUMMARY: Цель выполнена");
  assert.equal(r3.action, "done");

  const r4 = parseSupervisorDirectives("Исправил конфиг, можно продолжать.");
  assert.equal(r4.action, "resume");
  assert.equal(r4.resumeFromStep, "auto");
});

test("supervisorService: inspect → heal(RESUME) → idempotent retry → ESCALATE → notify → stop", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sup-svc-"));
  let runtime = null;
  try {
    const store = new DefinitionStore({ file: path.join(dir, "defs.json") });
    const startedCliCalls = [];
    runtime = pipelineRuntime(path.join(dir, "rt.sqlite"), {
      cli: "temporal",
      address: "127.0.0.1:7233",
      namespace: "test",
      taskQueue: "q",
      execute: async (_bin, args) => {
        startedCliCalls.push(args);
        if (args[1] === "describe") {
          return {
            stdout: JSON.stringify({
              workflowExecutionInfo: {
                status: "WORKFLOW_EXECUTION_STATUS_FAILED",
                execution: { runId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
                type: { name: "TeleharnessPipelineV1" },
                startTime: "2026-12-01T00:00:00Z",
                closeTime: "2026-12-01T00:01:00Z",
              },
            }),
          };
        }
        if (args[1] === "query") {
          return { stdout: JSON.stringify([{ steps: { s1: "completed", s2: "running" } }]) };
        }
        return { stdout: "{}" };
      },
    });
    const artifacts = pipelineArtifacts(runtime.db, path.join(dir, "art"));
    const def = baseDef({
      directory: dir,
      supervisor: { enabled: true, engine: "acp", model: "gemini-4-neon-high", maxAttempts: 3, timeoutSeconds: 600, instruction: "Проверь логи" },
    });
    const rec = store.create("u1", def);
    const pub = store.publish("u1", rec.id, rec.revision);
    const version = pub.versions.at(-1).version;
    const started = await runtime.startPipeline({
      owner: "u1",
      definitionId: rec.id,
      version,
      requestId: "44444444-4444-4444-8444-444444444444",
      inputs: { target: "prod" },
    });
    runtime.setStepError(started.workflowId, "s2", { message: "boom on s2", code: "failed" });

    const chatCalls = [];
    let nextReply = { text: "Исправил s2.\nSUPERVISOR_ACTION: RESUME\nRESUME_FROM_STEP: s2\nSUPERVISOR_SUMMARY: Починил шаг s2", sessionId: "ses_heal_1" };
    const notifications = [];

    const sup = supervisorService({
      db: runtime.db,
      store,
      getUser: async (id) => ({ id, role: "admin", disabled: false }),
      dirAllowed: () => true,
      engineAllowed: () => true,
      lookupStart: runtime.lookupStart,
      describeRun: runtime.describeRun,
      resumePipeline: (p) => runtime.resumePipeline({ ...p, inheritArtifacts: artifacts.inheritFrom }),
      signalWorkflow: runtime.signalWorkflow,
      cancelWorkflow: runtime.cancelWorkflow,
      results: artifacts,
      adapters: { acp: { models: ["gemini-4-neon-high"] } },
      chatSteps: {
        async run(opts) {
          chatCalls.push(opts);
          opts.onSession?.(nextReply.sessionId);
          return nextReply;
        },
      },
      notify: async (ev) => notifications.push(ev),
    });

    // 1. Inspect detects FAILED & failedStepId === "s2"
    const ins = await sup.inspectRun({ rootWorkflowId: started.workflowId, workflowId: started.workflowId, attempt: 0, maxAttempts: 3 });
    assert.equal(ins.status, "FAILED");
    assert.equal(ins.rejected, false);
    assert.equal(ins.failedStepId, "s2");

    // 2. Heal #1 returns resume + creates child run with source="supervisor" and rootWorkflowId
    const h1 = await sup.healRun({ rootWorkflowId: started.workflowId, workflowId: started.workflowId, attempt: 1, maxAttempts: 3 });
    assert.equal(h1.action, "resume");
    assert.equal(h1.fromStepId, "s2");
    assert.equal(h1.sessionId, "ses_heal_1");
    assert.ok(h1.nextWorkflowId && h1.nextWorkflowId !== started.workflowId);
    assert.equal(chatCalls.length, 1);
    assert.ok(chatCalls[0].instruction.includes("boom on s2"));

    const childRow = runtime.lookupStart(h1.nextWorkflowId);
    assert.equal(childRow.source, "supervisor");
    assert.equal(childRow.rootWorkflowId, started.workflowId);
    assert.equal(childRow.attempt, 1);

    // 3. Idempotent replay of attempt 1 does NOT open a second chat
    const h1Again = await sup.healRun({ rootWorkflowId: started.workflowId, workflowId: started.workflowId, attempt: 1, maxAttempts: 3 });
    assert.equal(h1Again.nextWorkflowId, h1.nextWorkflowId);
    assert.equal(chatCalls.length, 1);

    // 4. Lookup works from both root and child workflowId
    const viewRoot = sup.lookupSupervisor("u1", started.workflowId);
    const viewChild = sup.lookupSupervisor("u1", h1.nextWorkflowId);
    assert.equal(viewRoot.rootWorkflowId, started.workflowId);
    assert.equal(viewChild.rootWorkflowId, started.workflowId);
    assert.equal(viewChild.attempts.length, 1);
    assert.equal(viewChild.attempts[0].sessionId, "ses_heal_1");
    assert.equal(sup.lookupSupervisor("other-user", started.workflowId), null);

    // 5. Attempt #2 returns ESCALATE
    nextReply = { text: "SUPERVISOR_ACTION: ESCALATE\nSUPERVISOR_SUMMARY: Требуется ключ владельца", sessionId: "ses_heal_2" };
    const h2 = await sup.healRun({ rootWorkflowId: started.workflowId, workflowId: h1.nextWorkflowId, attempt: 2, maxAttempts: 3 });
    assert.equal(h2.action, "escalate");
    assert.equal(h2.sessionId, "ses_heal_2");

    // 6. Notify dispatches on escalation (and does NOT spam on attempt=0 completed)
    await sup.notifyOutcome({ rootWorkflowId: started.workflowId, workflowId: h1.nextWorkflowId, outcome: "escalated", attempt: 2, maxAttempts: 3, summary: h2.summary, sessionId: h2.sessionId });
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].outcome, "escalated");

    // 7. Stop supervisor signals Temporal and updates state
    // Set back to watching to test stop
    runtime.db.prepare("UPDATE supervisor_runs SET status='watching' WHERE root_workflow_id=?").run(started.workflowId);
    const stopRes = await sup.stopSupervisor("u1", h1.nextWorkflowId);
    assert.equal(stopRes.stopped, true);
    assert.equal(stopRes.status, "stopped");
    assert.ok(startedCliCalls.some((args) => args[1] === "signal" && args.includes("sup-" + started.workflowId) && args.includes("stop")));
  } finally {
    try { runtime?.db?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test("routes: GET /runs/:id includes supervisor, POST /runs/:id/supervisor/stop invokes stopSupervisor, engine ACL enforced", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sup-routes-"));
  try {
    const store = new DefinitionStore({ file: path.join(dir, "defs.json") });
    const def = baseDef({
      directory: dir,
      supervisor: { enabled: true, engine: "acp", model: "gemini-4-neon-high", maxAttempts: 3, timeoutSeconds: 1800 },
    });
    const rec = store.create("u1", def);
    const pub = store.publish("u1", rec.id, rec.revision);
    const version = pub.versions.at(-1).version;
    const wfId = "55555555-5555-4555-8555-555555555555";
    let stoppedId = null;

    const routes = temporalRoutes({
      store,
      dirAllowed: () => true,
      engineAllowed: (_u, eng) => eng === "acp",
      listRuns: async () => [{ owner: "u1", workflowId: wfId, definitionId: rec.id, version, accepted: 1 }],
      lookupRun: async (_u, id) => (id === wfId ? { owner: "u1", workflowId: wfId, definitionId: rec.id, version, accepted: 1 } : null),
      describeRun: async () => ({ workflowId: wfId, runId: "66666666-6666-4666-8666-666666666666", status: "RUNNING", state: { steps: { s1: "running", s2: "waiting" } } }),
      lookupSupervisor: () => ({ rootWorkflowId: wfId, status: "watching", attempt: 0, maxAttempts: 3, attempts: [] }),
      supervisorStatusMap: () => new Map([[wfId, { status: "watching", attempt: 0, maxAttempts: 3, rootWorkflowId: wfId }]]),
      stopSupervisor: async (_u, id) => { stoppedId = id; return { stopped: true, status: "stopped" }; },
      readJsonBody: async () => ({}),
      sendJson: (res, status, data) => { res.status = status; res.body = data; },
    });

    const findRoute = (method, urlPath) => {
      for (const r of routes) {
        if (r.method !== method) continue;
        if (typeof r.path === "string" && r.path === urlPath) return { r, match: null };
        if (r.path instanceof RegExp) {
          const m = urlPath.match(r.path);
          if (m) return { r, match: m };
        }
      }
      return null;
    };

    // GET /runs/:id returns supervisor
    const getRun = findRoute("GET", `/teleharness/api/temporal/runs/${wfId}`);
    const res1 = {};
    await getRun.r.handler({ user: { id: "u1", role: "admin" }, res: res1, match: getRun.match });
    assert.equal(res1.status, 200);
    assert.equal(res1.body.supervisor.status, "watching");

    // POST /runs/:id/supervisor/stop calls stopSupervisor
    const stopRoute = findRoute("POST", `/teleharness/api/temporal/runs/${wfId}/supervisor/stop`);
    const res2 = {};
    await stopRoute.r.handler({ user: { id: "u1", role: "admin" }, res: res2, match: stopRoute.match });
    assert.equal(res2.status, 200);
    assert.equal(stoppedId, wfId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
