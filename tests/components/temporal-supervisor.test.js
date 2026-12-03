// FEAT-19.43: component tests for Temporal supervisor UI («агент-доводчик»).
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch, fetchCalls } from "./helpers/dom.mjs";

let ui, h;
before(async () => {
  ui = await loadUI({
    TemporalView: "src/components/views/TemporalView.jsx",
    DefinitionEditor: "src/components/temporal/DefinitionEditor.jsx",
    RunDetail: "src/components/temporal/RunDetail.jsx",
  });
  h = createHarness(ui);
  ui.store.me.value = { id: "admin", role: "admin" };
});

afterEach(() => {
  h.cleanup();
  installFetch();
  if (typeof location !== "undefined") location.hash = "";
});

const caps = {
  definitions: true,
  execution: { available: true, reason: "Исполнение подключено" },
  engines: ["acp", "opencode"],
  subscriptionModels: { acp: ["gemini-4-neon-high"], opencode: ["gpt-5"] },
  ledger: "postgres",
  pipelineAvailable: true,
  runListAvailable: true,
  schedulesAvailable: true,
};

test("DefinitionEditor: секция «4. Агент-доводчик» включает доводчик и сохраняет supervisor при публикации", async () => {
  const savedBodies = [];
  const rec = {
    id: "def-sup-1",
    revision: 1,
    draft: {
      name: "Ночной пайп",
      directory: "/srv/project",
      inputs: [],
      steps: [{ id: "s1", type: "approval", name: "Проверка", dependsOn: [] }],
    },
    versions: [],
  };
  installFetch([
    { path: "/teleharness/api/temporal/commands", reply: () => ({ commands: [] }) },
    { path: "/teleharness/api/fs/roots", reply: () => ({ roots: ["/srv"] }) },
    {
      path: "/teleharness/api/temporal/definitions/def-sup-1",
      method: "PUT",
      reply: (req) => {
        const body = req.body;
        savedBodies.push(body);
        return { ...rec, revision: 2, draft: body.draft };
      },
    },
    {
      path: "/teleharness/api/temporal/definitions/def-sup-1/publish",
      method: "POST",
      reply: () => ({ ...rec, revision: 3, draft: savedBodies.at(-1)?.draft ?? rec.draft, versions: [{ version: 1, definition: savedBodies.at(-1)?.draft ?? rec.draft }] }),
    },
  ]);

  const { root } = h.mount(ui.DefinitionEditor, {
    record: rec,
    engines: caps.engines,
    subscriptionModels: caps.subscriptionModels,
    ledger: "postgres",
    pipelineAvailable: true,
    schedulesAvailable: true,
  });
  await h.waitFor(() => $(root, '[data-testid="supervisor-section"]') !== null);

  const toggle = $(root, 'input[aria-label="Включить агента-доводчика"]');
  assert.ok(toggle);
  assert.equal(toggle.checked, false);

  h.act(() => {
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await h.flush();

  const instr = $(root, 'textarea[aria-label="Указания доводчику"]');
  assert.ok(instr, "instruction textarea appears when supervisor is enabled");
  h.act(() => {
    instr.value = "Не трогать прод-секреты";
    instr.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await h.flush();

  const publishBtn = $(root, '[data-action="publish"]');
  assert.ok(publishBtn);
  h.click(publishBtn);
  await h.waitFor(() => savedBodies.length >= 1);
  // BUG-474 (a19-05): публикация — это POST /publish после PUT; раньше тест
  // завершался на PUT и POST уходил уже в afterEach (404), не проверяясь.
  await h.waitFor(() => fetchCalls.some((c) => c.method === "POST" && c.path === "/teleharness/api/temporal/definitions/def-sup-1/publish"));

  const sup = savedBodies.at(-1).draft.supervisor;
  assert.equal(sup.enabled, true);
  assert.equal(sup.engine, "acp");
  assert.equal(sup.model, "gemini-4-neon-high");
  assert.equal(sup.maxAttempts, 3);
  assert.equal(sup.timeoutSeconds, 1800);
  assert.equal(sup.instruction, "Не трогать прод-секреты");
});

test("RunDetail: показывает карточку доводчика с попытками, чатом и кнопкой остановки", async () => {
  let stopped = false;
  const runDetail = {
    workflowId: "wf-root-1",
    definitionId: "def-sup-1",
    name: "Ночной аудит",
    version: 6,
    accepted: true,
    source: "manual",
    inputs: {},
    steps: [{ id: "s1", name: "Проверка", type: "model", engine: "acp", model: "gemini-4-neon-high" }],
    status: "FAILED",
    summary: { kind: "err", status: "FAILED", stepsTotal: 1 },
    state: { steps: { s1: "failed" } },
    artifacts: [],
    supervisor: {
      rootWorkflowId: "wf-root-1",
      activeWorkflowId: "wf-child-2",
      supervisorWorkflowId: "sup-wf-root-1",
      status: "healing",
      attempt: 1,
      maxAttempts: 3,
      lastSummary: "Чиним упавший тест и продолжаем с s1",
      attempts: [
        {
          attempt: 1,
          targetWorkflowId: "wf-root-1",
          failedStepId: "s1",
          sessionId: "ses_sup_123",
          status: "resumed",
          nextWorkflowId: "wf-child-2",
          summary: "Исправил конфиг",
        },
      ],
    },
  };
  installFetch([
    {
      path: "/teleharness/api/temporal/runs/wf-root-1",
      method: "GET",
      reply: () => ({
        ...runDetail,
        supervisor: stopped ? { ...runDetail.supervisor, status: "stopped" } : runDetail.supervisor,
      }),
    },
    {
      path: "/teleharness/api/temporal/runs/wf-root-1/supervisor/stop",
      method: "POST",
      reply: () => {
        stopped = true;
        return { stopped: true, status: "stopped" };
      },
    },
  ]);

  const { root } = h.mount(ui.RunDetail, { workflowId: "wf-root-1" });
  await h.waitFor(() => $(root, '[data-testid="supervisor-card"]') !== null);

  const card = $(root, '[data-testid="supervisor-card"]');
  assert.ok(card.textContent.includes("Агент-доводчик"));
  assert.ok(card.textContent.includes("Лечит сбой"));
  assert.ok(card.textContent.includes("Попытка 1 из 3"));
  assert.ok($(card, 'a[href="#/chat/ses_sup_123"]'), "link to supervisor chat session rendered");
  assert.ok($(card, 'a[href="#/temporal/run/wf-child-2"]'), "link to resumed run rendered");

  const stopBtn = $(card, '[data-action="stop-supervisor"]');
  assert.ok(stopBtn);
  h.click(stopBtn);
  await h.waitFor(() => stopped === true);
  assert.ok(fetchCalls.some((c) => c.method === "POST" && c.path.includes("/supervisor/stop")));
});

test("RunDetail: эскалированный доводчик скрывает кнопку остановки и показывает статус эскалации", async () => {
  installFetch([
    {
      path: "/teleharness/api/temporal/runs/wf-esc-1",
      method: "GET",
      reply: () => ({
        workflowId: "wf-esc-1",
        definitionId: "def-sup-1",
        name: "Пайп",
        version: 1,
        accepted: true,
        source: "manual",
        inputs: {},
        steps: [{ id: "s1", name: "Шаг", type: "approval" }],
        status: "FAILED",
        summary: { kind: "err", status: "FAILED", stepsTotal: 1 },
        state: { steps: { s1: "failed" } },
        artifacts: [],
        supervisor: {
          rootWorkflowId: "wf-esc-1",
          status: "escalated",
          attempt: 2,
          maxAttempts: 3,
          lastSummary: "Требуется секрет владельца",
          attempts: [],
        },
      }),
    },
  ]);

  const { root } = h.mount(ui.RunDetail, { workflowId: "wf-esc-1" });
  await h.waitFor(() => $(root, '[data-testid="supervisor-card"]') !== null);

  const card = $(root, '[data-testid="supervisor-card"]');
  assert.ok(card.textContent.includes("Эскалирован"));
  assert.ok(card.textContent.includes("Требуется секрет владельца"));
  assert.equal($(card, '[data-action="stop-supervisor"]'), null);
});

test("RunsList: показывает бейдж доводчика и источник «доводчик» для дочернего запуска", async () => {
  const runs = [
    {
      workflowId: "wf-1",
      definitionId: "a",
      name: "Ночной аудит",
      version: 6,
      accepted: true,
      source: "schedule",
      steps: [{ id: "s1", name: "Шаг 1", type: "model" }],
      summary: { kind: "run", status: "RUNNING", startTime: new Date().toISOString(), stepsTotal: 1, current: { id: "s1", name: "Шаг 1", index: 1 }, waiting: false },
      supervisor: { status: "healing", attempt: 1, maxAttempts: 3, rootWorkflowId: "wf-1" },
    },
    {
      workflowId: "wf-2",
      definitionId: "a",
      name: "Ночной аудит",
      version: 6,
      accepted: true,
      source: "supervisor",
      attempt: 1,
      steps: [{ id: "s1", name: "Шаг 1", type: "model" }],
      summary: { kind: "ok", status: "COMPLETED", startTime: new Date().toISOString(), stepsTotal: 1, current: null, waiting: false },
      supervisor: { status: "completed", attempt: 1, maxAttempts: 3, rootWorkflowId: "wf-1" },
    },
  ];
  installFetch([
    { path: "/teleharness/api/temporal/capabilities", reply: () => caps },
    { path: "/teleharness/api/temporal/runs", reply: () => runs },
  ]);

  const { root } = h.mount(ui.TemporalView);
  await h.waitFor(() => $(root, '[data-testid="run-supervisor-badge"]') !== null);
  assert.ok(root.textContent.includes("доводчик · попытка 1"));
  assert.ok(root.textContent.includes("Лечит сбой"));
  assert.ok(root.textContent.includes("Довёл до успеха"));
});
