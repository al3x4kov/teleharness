// FEAT-22.1: компонентные тесты кросс-модельной верификации в Diff Review,
// очереди ревью, Доске внимания, редакторе Temporal и деталях запуска.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    ReviewView: "src/components/views/ReviewView.jsx",
    ReviewQueue: "src/components/views/ReviewQueue.jsx",
    BoardView: "src/components/views/BoardView.jsx",
    verifyBadgeOf: "src/lib/review-client.js#verifyBadgeOf",
    DefinitionEditor: "src/components/temporal/DefinitionEditor.jsx",
    RunDetail: "src/components/temporal/RunDetail.jsx",
    unsupportedReasons: "src/components/temporal/readiness.js#unsupportedReasons",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  try { sessionStorage.clear(); localStorage.clear(); } catch {}
  installFetch();
});

const ID = "rv_VRF123456789";
const PATCH = "diff --git a/src/auth.js b/src/auth.js\n--- a/src/auth.js\n+++ a/src/auth.js\n@@ -10,4 +10,5 @@\n ctx10\n-old11\n+new11\n+new12\n ctx13\n";

const makeVerification = (over = {}) => ({
  id: "vrf_1",
  revision: 2,
  verdict: "fail",
  summary: "Обнаружен блокер в проверке токена.",
  authorEngine: "claude",
  verifierEngine: "codex",
  verifierModel: "gpt-5-codex",
  crossFamily: true,
  openspecChange: "adversarial-verification-gate",
  counts: { blockers: 1, warnings: 1, info: 0, proven: 1, unproven: 0, disputed: 1 },
  criteria: [
    { id: "C1", text: "Токен подписывается", status: "proven", evidence: "src/auth.js:11" },
    { id: "C2", text: "Обработка истёкшего токена", status: "disputed", evidence: "нет ветки 401" },
  ],
  findings: [
    {
      id: "F1",
      severity: "blocker",
      title: "Нет проверки срока действия",
      file: "src/auth.js",
      line: 11,
      detail: "Просроченный токен принимается без ошибки.",
      suggestion: "Проверить exp перед возвратом сессии.",
    },
    {
      id: "F2",
      severity: "warning",
      title: "Неявный лог ошибки",
      file: "src/auth.js",
      line: 12,
      detail: "Стоит логировать причину отказа.",
      suggestion: "",
    },
  ],
  createdAt: Date.now(),
  durationMs: 1200,
  truncated: false,
  ...over,
});

const reviewDetail = (over = {}) => ({
  id: ID,
  key: `review:${ID}`,
  sid: "ses_1",
  title: "Авторизация и токен",
  status: "waiting",
  needsYou: true,
  state: "pending",
  revision: 2,
  turns: 2,
  files: 1,
  additions: 2,
  deletions: 1,
  drafts: 0,
  mode: "snapshot",
  modeReason: null,
  busy: false,
  stale: null,
  model: "claude-sonnet-4-6",
  engine: "claude",
  fileList: [{ path: "src/auth.js", status: "M", additions: 2, deletions: 1, reviewed: false }],
  comments: [],
  sends: [],
  sinceRevision: null,
  sinceFiles: null,
  accept: null,
  revisions: [],
  latestVerification: null,
  verifications: [],
  ...over,
});

const verifyOptionsPayload = {
  authorEngine: "claude",
  engines: [
    { id: "codex", label: "Codex", family: "openai", models: ["gpt-5-codex"], defaultModel: "gpt-5-codex", sameFamily: false, crossFamily: true },
    { id: "claude", label: "Claude", family: "anthropic", models: ["claude-sonnet-4-6", "claude-opus-4-6"], defaultModel: "claude-sonnet-4-6", sameFamily: true, crossFamily: false },
  ],
  recommended: { engine: "codex", model: "gpt-5-codex", crossFamily: true },
  openspecChanges: [{ id: "adversarial-verification-gate", title: "Adversarial Verification Gate" }],
  busy: false,
};

const changeVal = (el, v) =>
  t$.act(() => {
    el.value = v;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

// ---- 1. ReviewView: запуск верификации и отображение VerificationCard ----

test("FEAT-22.1 ReviewView: кнопка «Проверить» открывает шит с кросс-семейной рекомендацией и отображает вердикт", async () => {
  let cur = reviewDetail();
  const v = makeVerification();
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => cur },
    { method: "GET", path: `/teleharness/api/review/${ID}/verify/options`, reply: () => verifyOptionsPayload },
    {
      method: "POST",
      path: `/teleharness/api/review/${ID}/verify`,
      reply: () => {
        cur = reviewDetail({ latestVerification: v, verifications: [v] });
        return { verification: v, summary: v };
      },
    },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => $(root, '[data-action="open-verify"]'));

  t$.click($(root, '[data-action="open-verify"]'));
  await t$.waitFor(() => $(document.body, 'select[aria-label="Движок верификатора"]'));
  const sheet = $(document.body, ".rv-sheet");
  assert.match(sheet.textContent, /кросс-семейство/);
  assert.equal($(sheet, 'select[aria-label="Движок верификатора"]').value, "codex");

  t$.click($(sheet, '[data-action="run-verify"]'));
  await t$.waitFor(() => $(root, ".rv-vcard"));
  const postCall = fetchCalls.find((c) => c.method === "POST" && c.path.endsWith("/verify"));
  assert.ok(postCall, "должен уйти POST /verify");
  assert.equal(postCall.body.engine, "codex");
  assert.equal(postCall.body.model, "gpt-5-codex");

  const card = $(root, ".rv-vcard");
  assert.match(card.textContent, /1 блокер/);
  assert.match(card.textContent, /Claude → Codex/);
  assert.match(card.textContent, /Кросс-семейство/);
  assert.match(card.textContent, /Нет проверки срока действия/);
});

// ---- 2. ReviewView: перенос замечаний в черновики, клик по файлу и устаревший вердикт ----

test("FEAT-22.1 ReviewView: «+ В черновик», «Блокеры в черновики», переход к файлу и баннер устаревшего вердикта", async () => {
  const v = makeVerification({ revision: 1 });
  let cur = reviewDetail({ revision: 2, latestVerification: v, verifications: [v] });
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => cur },
    { method: "GET", path: `/teleharness/api/review/${ID}/diff`, reply: () => ({ file: "src/auth.js", patch: PATCH, additions: 2, deletions: 1, mode: "snapshot" }) },
    { method: "POST", path: `/teleharness/api/review/${ID}/viewed`, reply: () => ({ ok: true }) },
    {
      method: "POST",
      path: `/teleharness/api/review/${ID}/verify/drafts`,
      reply: (c) => {
        const added = c.body.findingIds ? c.body.findingIds.length : 1;
        cur = { ...cur, drafts: cur.drafts + added };
        return { added, skipped: 0, drafts: [], comments: [] };
      },
    },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => $(root, ".rv-vcard"));

  // Баннер устаревшего вердикта (ревизия 1 != ревизия 2)
  assert.match($(root, ".rv-vcard").textContent, /Вердикт устарел/);

  // Массовый перенос блокеров
  t$.click($(root, '[data-action="import-all-findings"]'));
  await t$.waitFor(() => fetchCalls.some((c) => c.path.endsWith("/verify/drafts") && Array.isArray(c.body.severities)));
  const bulk = fetchCalls.find((c) => c.path.endsWith("/verify/drafts") && Array.isArray(c.body.severities));
  assert.deepEqual(bulk.body.severities, ["blocker"]);

  // Ждём завершения busyAct после массового переноса, затем переносим F2
  await t$.waitFor(() => {
    const b = $(root, '[data-finding-id="F2"] [data-action="import-finding"]');
    return b && !b.disabled;
  });
  t$.click($(root, '[data-finding-id="F2"] [data-action="import-finding"]'));
  await t$.waitFor(() => fetchCalls.some((c) => c.path.endsWith("/verify/drafts") && Array.isArray(c.body.findingIds)));
  const one = fetchCalls.find((c) => c.path.endsWith("/verify/drafts") && Array.isArray(c.body.findingIds));
  assert.deepEqual(one.body.findingIds, ["F2"]);

  // Клик по файлу в замечании открывает дифф
  t$.click($(root, ".rv-vfile"));
  await t$.waitFor(() => $(root, ".rv-diff"));
  assert.ok($(root, ".rv-diff"));
});

// ---- 3. ReviewQueue & BoardView: не-только-цветные бейджи вердикта ----

test("FEAT-22.1 ReviewQueue & BoardView: не-только-цветные бейджи вердикта (pass, fail, needs_human, stale)", async () => {
  assert.deepEqual(ui.verifyBadgeOf({ verdict: "pass", revision: 2 }, 2), { cls: "is-pass", icon: "✓", word: "Проверено", stale: false, detail: "" });
  assert.deepEqual(ui.verifyBadgeOf({ verdict: "fail", revision: 2, counts: { blockers: 2 } }, 2), { cls: "is-fail", icon: "✕", word: "2 блокера", stale: false, detail: "" });
  assert.deepEqual(ui.verifyBadgeOf({ verdict: "needs_human", revision: 2 }, 2), { cls: "is-warn", icon: "⚠", word: "Нужен человек", stale: false, detail: "" });
  assert.deepEqual(ui.verifyBadgeOf({ verdict: "pass", revision: 1 }, 2), { cls: "is-stale", icon: "↻", word: "Вердикт устарел", stale: true, detail: "проверена ревизия 1" });

  // ReviewQueue (получает список reviews пропом от BoardView)
  const q = t$.mount(ui.ReviewQueue, {
    reviews: [
      {
        id: ID,
        key: `review:${ID}`,
        source: "chat",
        title: "Фикс токена",
        status: "waiting",
        revision: 2,
        turns: 1,
        files: 2,
        additions: 10,
        deletions: 2,
        drafts: 0,
        since: Date.now() - 120_000,
        verification: { verdict: "fail", revision: 2, counts: { blockers: 1 }, verifierEngine: "codex", crossFamily: true },
      },
    ],
  });
  const qItem = $(q.root, ".rq-item");
  assert.ok(qItem, "элемент очереди должен отрендериться");
  const qBadge = $(q.root, ".rv-vbadge");
  assert.ok(qBadge, "в очереди должен быть бейдж верификации");
  assert.match(qBadge.textContent, /✕.*1 блокер/);
  q.unmount();

  // BoardView
  const nowTs = Date.now();
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/attention",
      reply: () => ({
        now: nowTs,
        epoch: "e1",
        counts: { needs: 0, review: 1, working: 0, done: 1, failed: 0, unknown: 0, snoozed: 0, older: 0 },
        items: [
          {
            key: `chat:ses_1`,
            kind: "chat",
            state: "done",
            reason: "turn",
            title: "Фикс токена",
            project: { name: "teleharness-app", dir: "/p/th" },
            engine: "claude",
            since: nowTs - 60_000,
            at: nowTs - 60_000,
            href: "#/chat/ses_1",
            revision: 2,
            verification: { verdict: "pass", revision: 2, summary: "Все критерии подтверждены", counts: { blockers: 0 } },
          },
        ],
        sources: { opencode: "ok", claude: "ok", temporal: "ok", reviews: "ok" },
        projects: [{ dir: "/p/th", name: "teleharness-app" }],
        reviews: [],
      }),
    },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const b = t$.mount(ui.BoardView, {});
  await t$.waitFor(() => $(b.root, ".rv-vbadge"));
  assert.match($(b.root, ".rv-vbadge").textContent, /✓.*Проверено/);
});

// ---- 4. Temporal DefinitionEditor & readiness.js: шаг «Верификация» ----

test("FEAT-22.1 Temporal DefinitionEditor & readiness: авто-выбор кросс-семейного движка, same-family warning и LEDGER=none", async () => {
  // readiness: verify не блокируется при ledger=none (в отличие от model)
  const onlyVerify = { steps: [{ id: "ver", name: "Верификация", type: "verify", engine: "codex", model: "gpt-5-codex" }] };
  assert.deepEqual(
    ui.unsupportedReasons(onlyVerify, null, { ledger: "none", verifyAvailable: true, verifyModels: { codex: ["gpt-5-codex"] } }),
    [],
  );
  const noVerify = ui.unsupportedReasons(onlyVerify, null, { ledger: "none", verifyAvailable: false, verifyModels: {} });
  assert.ok(noVerify.some((r) => r.includes("не настроен")), "при verifyAvailable=false должна быть причина");

  // DefinitionEditor: добавление шага «Верификация» после model (claude) -> выбирается codex и targetStep=impl
  const record = {
    id: "pipe-verify",
    revision: 1,
    versions: [],
    draft: {
      name: "Пайплайн с верификацией",
      directory: "/tmp/proj",
      inputs: [],
      steps: [{ id: "impl", name: "Реализация", type: "model", engine: "claude", model: "claude-sonnet-4-6", instruction: "Сделай задачу", dependsOn: [] }],
    },
  };
  installFetch([
    { method: "GET", path: "/teleharness/api/temporal/commands", reply: () => ({ status: "ok", items: [] }) },
  ]);
  const { root } = t$.mount(ui.DefinitionEditor, {
    record,
    projects: [{ path: "/tmp/proj", name: "proj" }],
    engines: ["claude", "codex"],
    subscriptionModels: { claude: ["claude-sonnet-4-6"], codex: ["gpt-5-codex"] },
    verifyAvailable: true,
    verifyModels: { claude: ["claude-sonnet-4-6"], codex: ["gpt-5-codex"] },
    ledger: "postgres",
    commandsAvailable: true,
  });

  // Открываем меню добавления шага и выбираем «Верификация»
  const addBtn = $$(root, "button").find((b) => b.textContent.includes("Добавить шаг"));
  t$.click(addBtn);
  const verifyTile = $$(root, ".t-tile").find((b) => b.textContent.includes("Верификация"));
  assert.ok(verifyTile, "в меню должен быть тайл «Верификация»");
  t$.click(verifyTile);

  await t$.waitFor(() => $(root, 'select[aria-label="Движок верификатора"]'));
  const engSelect = $(root, 'select[aria-label="Движок верификатора"]');
  assert.equal(engSelect.value, "codex", "по умолчанию рекомендуется кросс-семейный codex");
  assert.equal($(root, 'select[aria-label="Проверяемый модельный шаг"]').value, "impl", "targetStep указывает на ближайший model-шаг");
  assert.match(root.textContent, /Кросс-семейство/);

  // Переключаем верификатор на claude (та же семья, что автор) -> предупреждение + чекбокс allowSameFamily
  changeVal(engSelect, "claude");
  await t$.waitFor(() => $(root, ".t-verify-same"));
  assert.match($(root, ".t-verify-same").textContent, /Выбрана та же линейка моделей/);
  assert.ok($(root, 'input[aria-label="Разрешить то же семейство моделей"]'));
});

// ---- 5. Temporal RunDetail: VerifyStepBox и доработка без обязательного текста ----

test("FEAT-22.1 Temporal RunDetail: VerifyStepBox и возврат verify-шага на доработку без обязательного комментария", async () => {
  const wfId = "wf-verify-1";
  const runData = {
    workflowId: wfId,
    runId: "run-1",
    definitionId: "pipe-verify",
    name: "Пайплайн с верификацией",
    version: 1,
    status: "RUNNING",
    summary: { kind: "wait", label: "Ждёт решения" },
    source: "manual",
    startTime: new Date().toISOString(),
    workspace: "/tmp/proj",
    runFolder: `runs/${wfId}`,
    inputs: {},
    steps: [
      { id: "impl", name: "Реализация", type: "model", engine: "claude", model: "claude-sonnet-4-6" },
      { id: "ver", name: "Верификация", type: "verify", engine: "codex", model: "gpt-5-codex", targetStep: "impl", onFail: "approve", maxReworks: 3 },
    ],
    state: {
      steps: { impl: "completed", ver: "waiting_approval" },
      pending: ["ver"],
      reworks: { ver: 0 },
      generation: 1,
      errors: {},
      decisions: {},
    },
    resultSteps: ["impl", "ver"],
    verifyDetails: {
      ver: {
        verdict: "fail",
        summary: "Найдено 1 замечание-блокер.",
        authorEngine: "claude",
        verifierEngine: "codex",
        verifierModel: "gpt-5-codex",
        crossFamily: true,
        counts: { blockers: 1, warnings: 0, info: 0, proven: 1, unproven: 0, disputed: 1 },
        criteria: [{ id: "C1", text: "Контракт API соблюдён", status: "disputed", evidence: "routes/x.js:14" }],
        findings: [{ id: "F1", severity: "blocker", title: "Отсутствует проверка прав", file: "routes/x.js", line: 14, detail: "Нет проверки admin." }],
        durationMs: 950,
      },
    },
    files: [],
  };

  installFetch([
    { method: "GET", path: `/teleharness/api/temporal/runs/${wfId}`, reply: () => runData },
    { method: "GET", path: `/teleharness/api/temporal/runs/${wfId}/results/ver`, reply: () => ({ step: "ver", text: "Отчёт верификации" }) },
    { method: "POST", path: `/teleharness/api/temporal/runs/${wfId}/actions`, reply: () => ({ ok: true }) },
  ]);

  ui.store.me.value = { id: "admin", role: "admin" };
  const { root } = t$.mount(ui.RunDetail, { workflowId: wfId });
  await t$.waitFor(() => $(root, ".t-verifybox"));

  const box = $(root, ".t-verifybox");
  assert.match(box.textContent, /блокеров: 1/);
  assert.match(box.textContent, /Отсутствует проверка прав/);
  assert.match(box.textContent, /Кросс-семейство/);

  // Нажимаем «↩ На доработку…»
  const reworkBtn = $$(root, "button").find((b) => b.textContent.includes("На доработку"));
  assert.ok(reworkBtn, "должна быть кнопка «На доработку»");
  t$.click(reworkBtn);
  await t$.waitFor(() => $(document.body, '[data-action="confirm-rework"]'));

  // Кнопка подтверждения активна даже с пустым комментарием человека
  const confirm = $(document.body, '[data-action="confirm-rework"]');
  assert.equal(confirm.disabled, false, "для verify-шага комментарий человека необязателен");
  t$.click(confirm);
  await t$.waitFor(() => fetchCalls.some((c) => c.method === "POST" && c.path.endsWith("/actions")));
  const call = fetchCalls.find((c) => c.method === "POST" && c.path.endsWith("/actions"));
  assert.equal(call.body.action, "rework");
  assert.equal(call.body.stepId, "ver");
  assert.equal(call.body.note, "");
});

test("BUG-428: verifyBadgeOf поддерживает плоский формат compactVerification (blockers/warnings/stale)", () => {
  assert.deepEqual(
    ui.verifyBadgeOf({ verdict: "fail", revision: 2, blockers: 3, warnings: 1, stale: false }, 2),
    { cls: "is-fail", icon: "✕", word: "3 блокера", stale: false, detail: "1 предупр." },
  );
  assert.deepEqual(
    ui.verifyBadgeOf({ verdict: "pass", revision: 2, blockers: 0, warnings: 0, stale: true }, 2),
    { cls: "is-stale", icon: "↻", word: "Вердикт устарел", stale: true, detail: "проверена ревизия 2" },
  );
});

test("BUG-429: importVerifyDrafts читает серверное поле created и показывает тост с числом добавленных черновиков", async () => {
  const v = makeVerification();
  let cur = reviewDetail({ latestVerification: v, verifications: [v] });
  let callNum = 0;
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => cur },
    {
      method: "POST",
      path: `/teleharness/api/review/${ID}/verify/drafts`,
      reply: () => {
        callNum += 1;
        return callNum === 1 ? { created: 2, skipped: 0, comments: [] } : { created: 0, skipped: 2, comments: [] };
      },
    },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => $(root, '[data-action="import-all-findings"]'));

  t$.click($(root, '[data-action="import-all-findings"]'));
  await t$.waitFor(() => $(root, ".rv-toast"));
  assert.match($(root, ".rv-toast").textContent, /В черновики добавлено: 2/);

  await t$.waitFor(() => !$(root, '[data-action="import-all-findings"]').disabled);
  t$.click($(root, '[data-action="import-all-findings"]'));
  await t$.waitFor(() => $(root, ".rv-toast")?.textContent.includes("уже в черновиках"));
  assert.match($(root, ".rv-toast").textContent, /уже в черновиках/);
});

test("BUG-432: закрытое (accepted/dismissed) ревью не показывает «Ждёт ревью» и блокирует выделение строк и создание/правку комментариев", async () => {
  const closedDetail = reviewDetail({
    state: "accepted",
    status: "accepted",
    needsYou: false,
    accept: { at: Date.now(), files: ["src/auth.js"] },
    comments: [{ id: "c_old", side: "new", file: "src/auth.js", from: 11, to: 11, quote: ["new11"], text: "Старый черновик", state: "draft", revision: 2, version: 1 }],
  });
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => closedDetail },
    { method: "GET", path: `/teleharness/api/review/${ID}/diff`, reply: () => ({ file: "src/auth.js", patch: PATCH, additions: 2, deletions: 1, mode: "snapshot" }) },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => $(root, ".rv-summary .rv-chip"));

  const chip = $(root, ".rv-summary .rv-chip");
  assert.doesNotMatch(chip.textContent, /Ждёт ревью/);
  assert.match(chip.textContent, /Принято/);

  // Открываем файл — строки отключены, кнопки «Комментарий к файлу» и действий у комментария нет
  t$.click($(root, ".rv-file"));
  await t$.waitFor(() => $(root, ".rv-diff"));
  const lines = $$(root, ".rv-line");
  assert.ok(lines.length > 0);
  assert.ok(lines.every((b) => b.disabled), "строки диффа в закрытом ревью должны быть disabled");
  assert.equal($$(root, "button").some((b) => b.textContent.includes("Комментарий к файлу")), false);
  assert.equal($(root, ".rv-comment-actions"), null, "у черновика в закрытом ревью нет кнопок Изменить/Удалить");
  assert.equal($(root, ".rv-pill"), null);
});

test("BUG-433: turns-режим с абсолютными путями — ссылка на файл в VerificationCard кликабельна и открывает файл", async () => {
  const absPath = "/srv/no-git-proj/app.js";
  const v = makeVerification({
    findings: [{ id: "F1", severity: "blocker", title: "Абсолютный путь", file: absPath, line: 4, detail: "Проверить" }],
  });
  const d = reviewDetail({
    mode: "turns",
    modeReason: "no-git",
    fileList: [{ path: absPath, status: "M", additions: 1, deletions: 0, reviewed: false }],
    latestVerification: v,
    verifications: [v],
  });
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => d },
    { method: "GET", path: `/teleharness/api/review/${ID}/diff`, reply: () => ({ file: absPath, mode: "turns", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [{ t: " ", o: 1, n: 1, text: "a" }, { t: "+", o: null, n: 2, text: "b" }] }], additions: 1, deletions: 0 }) },
    { method: "POST", path: `/teleharness/api/review/${ID}/viewed`, reply: () => ({ ok: true }) },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => $(root, ".rv-vfile"));

  const btn = $(root, ".rv-vfile");
  assert.match(btn.textContent, /\/srv\/no-git-proj\/app\.js:4/);
  t$.click(btn);
  await t$.waitFor(() => $(root, ".rv-diff"));
  const diffReq = fetchCalls.find((c) => c.path.endsWith("/diff"));
  assert.equal(diffReq.query.file, absPath);
});

test("BUG-485: .rv-gap не содержит вводящий в заблуждение текст «разверните, чтобы выделить»", async () => {
  const multiHunkPatch = [
    "diff --git a/src/auth.js b/src/auth.js",
    "--- a/src/auth.js",
    "+++ a/src/auth.js",
    "@@ -1,2 +1,2 @@",
    "-a",
    "+b",
    " c",
    "@@ -20,2 +20,2 @@",
    "-x",
    "+y",
    " z",
  ].join("\n") + "\n";
  installFetch([
    { method: "GET", path: `/teleharness/api/review/${ID}`, reply: () => reviewDetail() },
    { method: "GET", path: `/teleharness/api/review/${ID}/diff`, reply: () => ({ file: "src/auth.js", patch: multiHunkPatch, additions: 2, deletions: 2, mode: "snapshot" }) },
    { method: "POST", path: `/teleharness/api/review/${ID}/viewed`, reply: () => ({ ok: true }) },
  ]);
  ui.store.me.value = { id: "u1", role: "admin" };
  const { root } = t$.mount(ui.ReviewView, { id: ID });
  await t$.waitFor(() => $(root, ".rv-file"));
  t$.click($(root, ".rv-file"));
  await t$.waitFor(() => $(root, ".rv-gap"));
  const gap = $(root, ".rv-gap");
  assert.doesNotMatch(gap.textContent, /разверните/i);
  assert.match(gap.textContent, /без изменений/);
});

