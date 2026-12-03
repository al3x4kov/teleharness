// Hotfix v2.24.5 — Track 2D (temporal-ui):
// BUG-419, BUG-421, BUG-473 (temporal/ui.jsx#Sheet), BUG-482, BUG-483 (StartRun & ExternalWorkflowDetail).
// Run: node --test tests/bug4xx-2d-temporal-ui.test.js
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { $, $$, createHarness, loadUI } from "./components/helpers/load.mjs";
import { installFetch } from "./components/helpers/dom.mjs";

const REPO = path.resolve(import.meta.dirname, "..");

let ui, h;
before(async () => {
  ui = await loadUI({
    TemporalView: "src/components/views/TemporalView.jsx",
    DefinitionEditor: "src/components/temporal/DefinitionEditor.jsx",
    RunDetail: "src/components/temporal/RunDetail.jsx",
    StartRun: "src/components/temporal/StartRun.jsx",
    ExternalWorkflowDetail: "src/components/temporal/ExternalWorkflowDetail.jsx",
    isExternalNotFoundError: "src/components/temporal/ExternalWorkflowDetail.jsx#isExternalNotFoundError",
    formatExternalError: "src/components/temporal/ExternalWorkflowDetail.jsx#formatExternalError",
    Sheet: "src/components/temporal/ui.jsx#Sheet",
    setLang: "src/lib/i18n.js#setLang",
  });
  h = createHarness(ui);
  ui.store.me.value = { id: "admin", role: "admin" };
});

afterEach(async () => {
  h.cleanup();
  installFetch();
  await ui.setLang("ru", { sync: false, persist: false });
  ui.store.me.value = { id: "admin", role: "admin" };
  if (typeof location !== "undefined") location.hash = "";
});

const change = (el, v) =>
  h.act(() => {
    el.value = v;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

const byText = (root, text, sel = "button,a") =>
  [...root.querySelectorAll(sel)].find((b) => b.textContent.includes(text));

// ---- BUG-419: Nonlinear DAG move step up keeps dependsOn visible & prevents cycles ----

test("BUG-419: moving a step up in a nonlinear DAG keeps dependsOn visible/editable and blocks cycle creation", async () => {
  installFetch([
    { path: "/teleharness/api/temporal/projects", reply: () => ({ projects: [{ directory: "/srv/proj", name: "proj" }], default: "/srv/proj" }) },
    { path: "/teleharness/api/temporal/commands", reply: () => ({ items: [] }) },
  ]);

  const fanoutRecord = {
    id: "pipe-dag",
    revision: 1,
    draft: {
      name: "DAG Pipe",
      directory: "/srv/proj",
      inputs: [],
      steps: [
        { id: "step1", type: "timer", name: "Шаг А", seconds: 60, dependsOn: [] },
        { id: "step2", type: "timer", name: "Шаг Б", seconds: 60, dependsOn: ["step1"] },
        { id: "step3", type: "timer", name: "Шаг В", seconds: 60, dependsOn: ["step1"] },
      ],
    },
    versions: [],
  };

  const { root } = h.mount(ui.DefinitionEditor, {
    record: fanoutRecord,
    engines: ["claude"],
    subscriptionModels: { claude: ["claude-opus-5-5"] },
    pipelineAvailable: true,
  });
  await h.waitFor(() => root.textContent.includes("Шаг Б"));

  // Move «Шаг Б» up to index 0 (above «Шаг А»)
  const moveUpB = $(root, 'button[aria-label*="Шаг Б"][aria-label*="Выше"], button[aria-label*="Шаг Б"]');
  assert.ok(moveUpB, "move up button for Шаг Б exists");
  h.click(moveUpB);
  await h.flush();

  const cards = $$(root, ".t-stepc");
  assert.equal(cards.length, 3);
  assert.ok(cards[0].textContent.includes("Шаг Б"), "Шаг Б moved to position 0");
  assert.ok(cards[1].textContent.includes("Шаг А"), "Шаг А is now at position 1");

  // Expand Шаг Б (index 0): its dependsOn=['step1'] MUST remain visible and removable in .t-chips
  h.click($(cards[0], ".t-stepc-head"));
  await h.flush();
  const chipsB = $$(cards[0], ".t-chips .t-chip");
  assert.equal(chipsB.length, 1, "Шаг Б at index 0 still renders its dependsOn chip");
  assert.ok(chipsB[0].textContent.includes("Шаг А"));
  assert.equal(chipsB[0].getAttribute("aria-pressed"), "true");
  assert.equal(chipsB[0].disabled, false, "existing dependency chip must be clickable to remove");

  // Expand Шаг А (index 1): chip for Шаг Б would create a cycle (Шаг Б -> Шаг А -> Шаг Б), so it MUST be disabled
  h.click($(cards[1], ".t-stepc-head"));
  await h.flush();
  const chipsA = $$(cards[1], ".t-chips .t-chip");
  const chipBonA = chipsA.find((c) => c.textContent.includes("Шаг Б"));
  assert.ok(chipBonA, "Шаг А shows Шаг Б candidate chip");
  assert.equal(chipBonA.disabled, true, "cycle-creating chip must be disabled");
  h.click(chipBonA);
  await h.flush();
  assert.equal(chipBonA.getAttribute("aria-pressed"), "false", "clicking disabled cycle chip does not add cycle");
  assert.ok(!root.textContent.includes("Циклическая зависимость шагов"), "no cycle error created");

  // Now expand Шаг Б again and uncheck Шаг А
  h.click($(cards[0], ".t-stepc-head"));
  await h.flush();
  const removeChip = $(cards[0], ".t-chips .t-chip");
  h.click(removeChip);
  await h.flush();
  assert.ok(!cards[0].textContent.includes("после «Шаг А»"), "dependency removed from Шаг Б summary");

  // Now Шаг А CAN depend on Шаг Б (no longer cyclic)
  h.click($(cards[1], ".t-stepc-head"));
  await h.flush();
  const chipBonAAfter = $$(cards[1], ".t-chips .t-chip").find((c) => c.textContent.includes("Шаг Б"));
  assert.equal(chipBonAAfter.disabled, false, "after removing reverse dep, Шаг Б chip on Шаг А is enabled");
});

// ---- BUG-421: Switching engine to one without models clears previous engine's model ----

test("BUG-421: switching model or verify step engine to Codex (empty models) clears previous Claude model", async () => {
  installFetch([
    { path: "/teleharness/api/temporal/projects", reply: () => ({ projects: [{ directory: "/srv/proj", name: "proj" }], default: "/srv/proj" }) },
    { path: "/teleharness/api/temporal/commands", reply: () => ({ items: [] }) },
    { path: "/teleharness/api/specs", reply: () => ({ changes: [] }) },
  ]);

  const rec = {
    id: "pipe-eng",
    revision: 1,
    draft: {
      name: "Model Switch",
      directory: "/srv/proj",
      inputs: [],
      steps: [
        { id: "m1", type: "model", name: "Модель", engine: "claude", model: "claude-opus-5-5", instruction: "Do work", timeoutSeconds: 600, maxAttempts: 2, dependsOn: [] },
        { id: "v1", type: "verify", name: "Проверка", engine: "claude", model: "claude-opus-5-5", targetStep: "m1", onFail: "approve", dependsOn: ["m1"] },
      ],
    },
    versions: [],
  };

  const { root } = h.mount(ui.DefinitionEditor, {
    record: rec,
    engines: ["claude", "codex", "opencode"],
    subscriptionModels: { claude: ["claude-opus-5-5"], codex: [], opencode: [] },
    verifyModels: { claude: ["claude-opus-5-5"], codex: [], opencode: [] },
    modelLabels: { "claude-opus-5-5": "Claude Opus 5.5" },
    pipelineAvailable: true,
    verifyAvailable: true,
  });
  await h.waitFor(() => root.textContent.includes("Claude Opus 5.5"));

  // 1) Model step: switch Claude -> Codex
  const cards = $$(root, ".t-stepc");
  h.click($(cards[0], ".t-stepc-head"));
  await h.flush();
  const engSelect = $(cards[0], 'select[aria-label="Движок"]');
  const modSelect = $(cards[0], 'select[aria-label="Модель подписки"]');
  assert.equal(modSelect.value, "claude-opus-5-5");

  change(engSelect, "codex");
  await h.flush();

  assert.equal(engSelect.value, "codex");
  assert.equal(modSelect.value, "", "model must be cleared when codex has no subscription models");
  assert.ok(!cards[0].textContent.includes("Claude Opus 5.5"), "stale Claude model must not remain in model step summary or select");
  assert.ok(!cards[0].textContent.includes("Codex · Claude"), "invalid Codex · Claude combo must not appear");

  // 2) Verify step: switch Claude -> Codex (clears model), then -> OpenCode (uses project-default)
  h.click($(cards[1], ".t-stepc-head"));
  await h.flush();
  const vEngSelect = $(cards[1], 'select[aria-label="Движок верификатора"]');
  const vModSelect = $(cards[1], 'select[aria-label="Модель верификатора"]');
  assert.equal(vModSelect.value, "claude-opus-5-5");

  change(vEngSelect, "codex");
  await h.flush();
  assert.equal(vModSelect.value, "", "verify model must be cleared when codex has no verify models");
  assert.ok(!cards[1].textContent.includes("Claude Opus 5.5"), "stale Claude model must not remain in verify step");

  change(vEngSelect, "opencode");
  await h.flush();
  assert.equal(vModSelect.value, "project-default", "opencode verify step falls back to project-default");
});

// ---- BUG-473: temporal/ui.jsx#Sheet traps Tab focus and sets .shell inert ----

test("BUG-473: temporal Sheet uses useModalFocus with inertShell, traps Tab/Shift+Tab, handles Escape, and restores focus", async () => {
  const shell = document.createElement("div");
  shell.className = "shell";
  const opener = document.createElement("button");
  opener.id = "temporal-opener";
  opener.textContent = "Новая команда";
  shell.appendChild(opener);
  document.body.appendChild(shell);
  opener.focus();

  let closed = 0;
  const { unmount } = h.mount(ui.Sheet, {
    title: "Новая команда",
    onClose: () => { closed += 1; },
    children: [
      ui.h("input", { type: "text", "aria-label": "Имя" }),
      ui.h("button", { type: "button", id: "btn-cancel" }, "Отмена"),
      ui.h("button", { type: "button", id: "btn-save" }, "Сохранить"),
    ],
  });
  await h.flush();

  // .shell must become inert and aria-hidden
  assert.equal(shell.getAttribute("inert"), "");
  assert.equal(shell.getAttribute("aria-hidden"), "true");

  const sheet = $(document.body, ".t-sheet");
  assert.ok(sheet, "Sheet is portalled to document.body");
  assert.equal(sheet.getAttribute("tabindex"), "-1");

  const input = $(sheet, "input");
  const saveBtn = $(sheet, "#btn-save");
  assert.equal(document.activeElement, input, "initial focus moves to first control inside sheet");

  // Shift+Tab on first focusable wraps to last
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, saveBtn, "Shift+Tab wraps focus to last control inside sheet");

  // Tab on last focusable wraps to first
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, input, "Tab wraps focus back to first control inside sheet");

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

// ---- BUG-482: Worktree checkbox alignment, Terminate danger color, Cancel copy, Header title ----

test("BUG-482 (1 & 2): worktree checkbox is inline (t-check wt-check) and Terminate button uses red danger style over .t-ghost", async () => {
  const css = readFileSync(path.join(REPO, "src/temporal.css"), "utf8");

  // 1) CSS: .t-ghost appears before .t-danger-text and .t-ghost.t-danger-text enforces --error
  const ghostIdx = css.indexOf(".t-ghost {");
  const dangerTextIdx = css.indexOf(".t-danger-text");
  assert.ok(ghostIdx >= 0 && dangerTextIdx > ghostIdx, ".t-danger-text must come after .t-ghost in temporal.css");
  assert.match(css, /\.t-ghost\.t-danger-text\s*\{[^}]*color:\s*var\(--error\)\s*!important/);

  // 2) CSS: .t-check.wt-check enforces flex + nowrap inline layout
  assert.match(css, /\.t-check\.wt-check[^}]*display:\s*flex/);
  assert.match(css, /\.t-check\.wt-check[^}]*flex-wrap:\s*nowrap/);

  // DOM check: worktree checkbox uses t-check wt-check (not t-field)
  installFetch([
    { path: "/teleharness/api/temporal/projects", reply: () => ({ projects: [{ directory: "/srv/proj", name: "proj" }], default: "/srv/proj" }) },
    { path: "/teleharness/api/temporal/commands", reply: () => ({ items: [] }) },
  ]);
  const rec = {
    id: "p1",
    revision: 1,
    draft: {
      name: "WtPipe",
      directory: "/srv/proj",
      inputs: [],
      steps: [{ id: "m1", type: "model", name: "Модель", engine: "claude", model: "claude-opus-5-5", instruction: "Hi", timeoutSeconds: 600, maxAttempts: 2, dependsOn: [] }],
    },
    versions: [],
  };
  const ed = h.mount(ui.DefinitionEditor, {
    record: rec,
    engines: ["claude"],
    subscriptionModels: { claude: ["claude-opus-5-5"] },
    pipelineAvailable: true,
  });
  await h.waitFor(() => $(ed.root, ".t-stepc-head"));
  h.click($(ed.root, ".t-stepc-head"));
  await h.flush();
  const wtLabel = $(ed.root, 'label[data-req="FEAT-20.7"]');
  assert.ok(wtLabel, "worktree checkbox label rendered");
  assert.ok(wtLabel.classList.contains("t-check"), "worktree label has t-check class");
  assert.ok(!wtLabel.classList.contains("t-field"), "worktree label must not have grid t-field class");
});

test("BUG-482 (2 & 3): RunDetail Terminate button has danger class and Cancel dialog copy aligns with Resume from step", async () => {
  const runningRun = {
    workflowId: "wf-running-1",
    runId: "r-1",
    status: "RUNNING",
    name: "Test Pipe",
    version: 1,
    definitionId: "pipe-1",
    source: "manual",
    startTime: new Date().toISOString(),
    steps: [{ id: "s1", name: "Шаг 1", type: "timer" }],
    resultSteps: [],
    state: { generation: "g1", steps: { s1: "running" }, pending: [], paused: false },
    summary: { kind: "run" },
  };
  installFetch([{ path: "/teleharness/api/temporal/runs/wf-running-1", reply: () => runningRun }]);

  const { root } = h.mount(ui.RunDetail, { workflowId: "wf-running-1" });
  await h.waitFor(() => $(root, '[data-action="terminate"]'));

  const termBtn = $(root, '.t-side [data-action="terminate"]');
  assert.ok(termBtn.classList.contains("t-danger-text"), "Terminate button has danger text class");

  // Open Cancel sheet in RU
  h.click($(root, '.t-side [data-action="cancel"]'));
  await h.flush();
  const sheetRu = $(document.body, ".t-sheet");
  assert.ok(sheetRu, "cancel sheet opened");
  assert.ok(!sheetRu.textContent.includes("только запустить заново"), "cancel sheet must not say 'только запустить заново'");
  assert.ok(sheetRu.textContent.includes("Продолжить с шага"), "cancel sheet mentions 'Продолжить с шага…'");

  // Switch to EN and verify English copy too
  await ui.setLang("en", { sync: false, persist: false });
  await h.flush();
  assert.ok(!sheetRu.textContent.includes("only started again"), "EN cancel sheet must not say 'only started again'");
  assert.ok(sheetRu.textContent.includes("Resume from step"), "EN cancel sheet mentions 'Resume from step…'");
});

test("BUG-482 (4): TemporalView header updates from 'Новый пайп' to actual pipe name after autosaving a new pipe", async () => {
  const caps = {
    definitions: true,
    execution: { available: true, reason: "OK" },
    engines: ["claude"],
    subscriptionModels: { claude: ["claude-opus-5-5"] },
    pipelineAvailable: true,
    runListAvailable: true,
    schedulesAvailable: true,
  };
  let rev = 1;
  installFetch([
    { path: "/teleharness/api/temporal/capabilities", reply: () => caps },
    { path: "/teleharness/api/temporal/projects", reply: () => ({ projects: [{ directory: "/srv/proj", name: "proj" }], default: "/srv/proj" }) },
    { path: "/teleharness/api/temporal/commands", reply: () => ({ items: [] }) },
    {
      method: "POST",
      path: "/teleharness/api/temporal/definitions",
      reply: (req) => ({ status: 201, body: { id: "new-pipe-42", revision: rev, draft: req.body.draft ?? req.body, versions: [] } }),
    },
    {
      method: "PUT",
      path: "/teleharness/api/temporal/definitions/new-pipe-42",
      reply: (req) => ({ status: 200, body: { id: "new-pipe-42", revision: ++rev, draft: req.body.draft ?? req.body, versions: [] } }),
    },
  ]);

  const { root } = h.mount(ui.TemporalView, { section: "new" });
  await h.waitFor(() => $(root, 'input[aria-label="Название пайпа"]'));

  const crumbs = () => $(root, ".t-crumbs").textContent;
  assert.ok(crumbs().includes("Новый пайп"), "initially shows 'Новый пайп'");

  // Type pipe name and wait for autosave (1.2s timer)
  h.typeInto($(root, 'input[aria-label="Название пайпа"]'), "QA20-a04-pipe");
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !crumbs().includes("QA20-a04-pipe")) {
    await new Promise((r) => setTimeout(r, 50));
    h.act(() => {});
  }
  assert.ok(crumbs().includes("QA20-a04-pipe"), `expected header to include 'QA20-a04-pipe', got: ${crumbs()}`);
  assert.ok(!crumbs().includes("Новый пайп"), "header no longer stuck on 'Новый пайп'");
  assert.equal(location.hash, "#/temporal/pipe/new-pipe-42", "URL updated via replaceState");
});

// ---- BUG-483: StartRun 404 & ExternalWorkflowDetail raw Go/gRPC error mapping ----

test("BUG-483: StartRun with nonexistent pipe shows 'Пайп не найден' and allows selecting another available pipe", async () => {
  const pipes = [
    { id: "pipe-good", name: "Хороший пайп", latestVersion: 1 },
    { id: "pipe-other", name: "Другой пайп", latestVersion: 2 },
  ];
  installFetch([
    { path: "/teleharness/api/temporal/definitions", reply: () => pipes },
    { path: "/teleharness/api/temporal/commands", reply: () => ({ items: [] }) },
    { path: "/teleharness/api/temporal/definitions/qa20-nope", reply: () => ({ status: 404, body: { error: "Пайп не найден" } }) },
    {
      path: "/teleharness/api/temporal/definitions/pipe-good",
      reply: () => ({
        id: "pipe-good",
        revision: 1,
        draft: { name: "Хороший пайп", directory: "/srv/proj", inputs: [], steps: [{ id: "s1", type: "timer", name: "Пауза", seconds: 10, dependsOn: [] }] },
        versions: [{ version: 1, definition: { name: "Хороший пайп", directory: "/srv/proj", inputs: [], steps: [{ id: "s1", type: "timer", name: "Пауза", seconds: 10, dependsOn: [] }] } }],
      }),
    },
  ]);

  const caps = { pipelineAvailable: true, subscriptionModels: {} };
  const { root } = h.mount(ui.StartRun, { definitionId: "qa20-nope", capabilities: caps });

  await h.waitFor(() => root.textContent.includes("Пайп не найден"));
  assert.ok(!root.textContent.includes("Не удалось загрузить пайпы"), "must NOT show plural list load error when pipe list succeeded");

  // Selector for other pipes must be present and usable
  const sel = $(root, 'select[aria-label="Пайп"]');
  assert.ok(sel, "pipe selector stays visible on nonexistent pipe deep link");
  assert.equal(sel.value, "", "nonexistent id is not selected");
  assert.ok(sel.textContent.includes("Хороший пайп"), "available pipes are listed");

  // Selecting an available pipe clears the not-found banner and enables start
  change(sel, "pipe-good");
  await h.waitFor(() => $(root, 'select[aria-label="Версия"]'));
  assert.ok(!root.textContent.includes("Пайп не найден"), "banner clears after choosing a valid pipe");
  assert.equal($(root, '[data-action="start"]').disabled, false, "start button enabled for selected pipe");
});

test("BUG-483: ExternalWorkflowDetail maps raw Go/gRPC 404 and transient errors into localized UI without Retry on 404", async () => {
  // Unit check of exported helpers
  const raw404 = { status: 404, body: { error: "Error: failed describing workflow: workflow not found for ID: nonexistent-wf" } };
  assert.equal(ui.isExternalNotFoundError(raw404), true);

  installFetch([
    { path: "/teleharness/api/admin/temporal-workflows/nonexistent-wf", reply: () => raw404 },
  ]);

  const { root } = h.mount(ui.ExternalWorkflowDetail, { workflowId: "nonexistent-wf" });
  await h.waitFor(() => root.textContent.includes("Workflow не найден"));

  // Must not leak raw English Go/gRPC error
  assert.ok(!root.textContent.includes("failed describing workflow"), "raw Go/gRPC prefix must not leak");
  assert.ok(!root.textContent.includes("workflow not found for ID"), "raw English gRPC text must not leak");
  assert.ok(root.textContent.includes("nonexistent-wf"), "mentions requested workflow id");
  assert.equal(byText(root, "Повторить"), undefined, "permanent 404 must not show Retry button");
  const backBtn = $(root, 'a[href="#/temporal/external"]');
  assert.ok(backBtn && backBtn.classList.contains("t-primary"), "primary action navigates back to list");

  // Check EN localization
  await ui.setLang("en", { sync: false, persist: false });
  await h.flush();
  assert.ok(root.textContent.includes("Workflow not found"));
  assert.ok(!root.textContent.includes("failed describing workflow"));
  assert.equal(byText(root, "Retry"), undefined);

  // Check transient 503 Go/gRPC error: localized AND keeps Retry button
  h.cleanup();
  await ui.setLang("ru", { sync: false, persist: false });
  installFetch([
    {
      path: "/teleharness/api/admin/temporal-workflows/wf-down",
      reply: () => ({ status: 503, body: { error: "rpc error: code = Unavailable desc = connection refused" } }),
    },
  ]);
  const down = h.mount(ui.ExternalWorkflowDetail, { workflowId: "wf-down" });
  await h.waitFor(() => down.root.textContent.includes("временно недоступен"));
  assert.ok(!down.root.textContent.includes("rpc error:"), "raw gRPC error text mapped");
  assert.ok(byText(down.root, "Повторить"), "transient 503 keeps Retry button");
});
