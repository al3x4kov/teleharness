// Regression tests for BUG-354..BUG-365 (UI batch)
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { $, $$, byText, createHarness, loadUI, ROOT } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    GitView: "src/components/views/GitView.jsx",
    TerminalView: "src/components/views/TerminalView.jsx",
    WorktreesView: "src/components/views/WorktreesView.jsx",
    SpecsView: "src/components/views/SpecsView.jsx",
    SettingsView: "src/components/views/SettingsView.jsx",
    NotificationsRow: "src/components/views/NotificationsRow.jsx",
    PushKindsRow: "src/components/views/NotificationsRow.jsx#PushKindsRow",
    BackgroundAgentsSection: "src/components/views/BackgroundAgentsSection.jsx",
    ReviewQueue: "src/components/views/ReviewQueue.jsx",
    ModelBar: "src/components/chat/ModelBar.jsx",
    // BUG-474 (a19-06): для реального рендера вместо grep-а исходников
    DefinitionEditor: "src/components/temporal/DefinitionEditor.jsx",
    PipesList: "src/components/temporal/PipesList.jsx",
    RunDetail: "src/components/temporal/RunDetail.jsx",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  location.hash = "";
  installFetch();
});

test("BUG-354: #/git without sid or directory shows project picker instead of HTTP 400 error", async () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  let gitStatusCalled = false;
  installFetch([
    { method: "GET", path: "/teleharness/api/workspaces", reply: () => ({ projects: [{ directory: "/repo/a", name: "a", displayLabel: "a" }] }) },
  ]);
  const client = {
    gitStatus: async () => { gitStatusCalled = true; throw new Error("should not call gitStatus"); },
    getGitSettings: async () => ({ preselect: "modified" }),
  };
  const { root } = t$.mount(ui.GitView, { client });
  await t$.waitFor(() => root.textContent.includes("Выберите проект для работы с Git"));
  assert.equal(gitStatusCalled, false, "gitStatus must not be called without sid or directory");
  assert.equal($(root, '[role="alert"]'), null, "no red error banner when opening #/git");
});

test("BUG-355: TerminalView translates raw network error (Failed to fetch) into friendly message with Retry", async () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/terminal/sessions",
      reply: () => ({ enabled: true, maxSessions: 4, defaultDir: "/srv", sessions: [] }),
    },
    {
      method: "POST",
      path: "/teleharness/api/terminal/sessions",
      reply: () => { throw new TypeError("Failed to fetch"); },
    },
  ]);
  const { root } = t$.mount(ui.TerminalView, { wsTimeoutMs: 50 });
  await t$.waitFor(() => $(root, ".term-banner"));
  const text = $(root, ".term-banner").textContent;
  assert.doesNotMatch(text, /Failed to fetch/i, "raw English network error must not leak");
  assert.match(text, /Нет связи с сервером/i);
  assert.ok(byText(root, ".term-banner button", "Повторить"), "retry action button shown");
});

test("BUG-357/BUG-461: ModelBar tags model and agent pills; views.css lets pills wrap with readable min-widths at 390/320 and 1024+right-panel", () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  ui.store.providerCfg.value = { all: [{ id: "codex", models: { "gpt-5.4": { id: "gpt-5.4", name: "GPT-5.4 (Medium)" } } }] };
  ui.store.claudeAgents.value = [{ name: "Workflow", label: "Workflow" }];
  ui.store.sessions.value = [{ id: "s1", zai: { engine: "codex", model: { providerID: "codex", modelID: "gpt-5.4" }, agent: "Workflow" } }];
  const { root } = t$.mount(ui.ModelBar, { sessionId: "s1" });
  assert.ok($(root, ".model-pill.is-model"), "model pill has .is-model class");
  assert.ok($(root, ".model-pill.is-agent"), "agent pill has .is-agent class");
  // BUG-461: регресс-тест реальной геометрии/переноса, а не только CSS-regex min-width.
  const css = fs.readFileSync(path.join(ROOT, "src/components/views.css"), "utf8");
  // Тело правила (balanced braces) и тело media-блока.
  const rule = (src, sel) => {
    const at = src.indexOf(sel + " {");
    assert.ok(at >= 0, `нет правила ${sel}`);
    const open = src.indexOf("{", at);
    let depth = 0, end = open;
    for (; end < src.length; end++) {
      if (src[end] === "{") depth++;
      else if (src[end] === "}") { depth--; if (depth === 0) break; }
    }
    return src.slice(open + 1, end);
  };
  const media = (src, header) => {
    const at = src.indexOf(header);
    assert.ok(at >= 0, `нет media ${header}`);
    const open = src.indexOf("{", at + header.length);
    let depth = 0, end = open;
    for (; end < src.length; end++) {
      if (src[end] === "{") depth++;
      else if (src[end] === "}") { depth--; if (depth === 0) break; }
    }
    return src.slice(open + 1, end);
  };
  // 1) База — одна строка без переноса на широком экране.
  assert.match(rule(css, ".model-pills"), /flex-wrap:\s*nowrap/, "desktop .model-pills stays on one line");
  // 2) Узкие экраны 320–480 px (390×844, 320×568): пилюли переносятся, имя модели
  //    и агента не сжимается ниже читаемого min-width.
  const narrow = media(css, "@media (max-width: 480px)");
  assert.match(narrow, /\.model-pills\s*\{[^}]*flex-wrap:\s*wrap/, "mobile: pills wrap instead of truncating to «● G…»");
  const modelMin = narrow.match(/\.model-pill\.is-model\s*\{[^}]*min-width:\s*(\d+)px/);
  const agentMin = narrow.match(/\.model-pill\.is-agent\s*\{[^}]*min-width:\s*(\d+)px/);
  assert.ok(modelMin && Number(modelMin[1]) >= 112, `mobile model pill min-width >= 112px, got ${modelMin?.[1]}`);
  assert.ok(agentMin && Number(agentMin[1]) >= 112, `mobile agent pill min-width >= 112px, got ${agentMin?.[1]}`);
  // 3) 1024–1279 px с открытой правой панелью (1024×768 tablet): тот же перенос.
  const tablet = media(css, "@media (min-width: 1024px) and (max-width: 1279px)");
  assert.match(tablet, /\.shell\.has-right-panel \.model-pills\s*\{[^}]*flex-wrap:\s*wrap/, "tablet+right-panel: pills wrap");
  const tModelMin = tablet.match(/\.shell\.has-right-panel \.model-pill\.is-model\s*\{[^}]*min-width:\s*(\d+)px/);
  assert.ok(tModelMin && Number(tModelMin[1]) >= 112, `tablet+right-panel model pill min-width >= 112px, got ${tModelMin?.[1]}`);
});

test("BUG-358: ReviewQueue — блок «Принятые за 30 дней» это <details><summary> и он реально догружает список по раскрытию", async () => {
  // Стрелка-chevron остаётся CSS (::before), в happy-dom псевдоэлементы не
  // вычисляются — поведенческая часть: disclosure-структура и догрузка по тапу.
  let acceptedCalled = 0;
  installFetch([
    { method: "GET", path: "/teleharness/api/review", reply: () => { acceptedCalled += 1; return { accepted: [] }; } },
  ]);
  const { root } = t$.mount(ui.ReviewQueue, { reviews: [] });
  const det = $(root, "details.rq-accepted");
  assert.ok(det, "<details class='rq-accepted'> рендерится");
  assert.ok($(det, "summary"), "плашка раскрытия — настоящий <summary>");
  assert.equal(det.open, false, "по умолчанию свёрнут");
  assert.equal(acceptedCalled, 0, "список принятых не грузится до раскрытия");
  t$.act(() => {
    det.open = true;
    det.dispatchEvent(new Event("toggle", { bubbles: false }));
  });
  await t$.waitFor(() => acceptedCalled > 0);
  await t$.waitFor(() => det.textContent.includes("Пока нет принятых"));
});

test("BUG-359: SettingsView About row uses compact version and sign-out row does not duplicate 'Выйти' as title", async () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/about", reply: () => ({ version: "2.24.2", opencodeVersion: "1.19.5", claudeVersion: "2.1.322" }) },
  ]);
  const { root } = t$.mount(ui.SettingsView, {});
  const aboutVal = $(root, 'a[href="#/settings/about"] .set-row-value');
  assert.ok(aboutVal, "about row value exists");
  // BUG-474 (a19-06): /api/about отвечает асинхронно — ждём реальную версию,
  // а не читаем плейсхолдер синхронно сразу после mount.
  await t$.waitFor(() => aboutVal.textContent.includes("2.24.2"));
  assert.doesNotMatch(aboutVal.textContent, /^Teleharness\s/, "about root row should show compact version without repeating Teleharness");
  const signOutRow = byText(root, ".set-row", "Выйти");
  assert.ok(signOutRow);
  assert.notEqual($(signOutRow, ".row-title").textContent.trim(), "Выйти", "sign-out row title must not duplicate button text");
});

test("BUG-360: DefinitionEditor — чекбокс доводчика это .t-check с aria-label (реальный рендер)", async () => {
  const rec = {
    id: "def-360",
    revision: 1,
    draft: {
      name: "Пайп 360",
      directory: "/repo/a",
      inputs: [],
      steps: [{ id: "s1", type: "model", name: "Шаг", engine: "acp", model: "gemini-4-neon-high", dependsOn: [] }],
      supervisor: { enabled: false },
    },
    versions: [],
  };
  installFetch([
    { path: "/teleharness/api/temporal/commands", reply: () => ({ commands: [] }) },
    { path: "/teleharness/api/fs/roots", reply: () => ({ roots: ["/srv"] }) },
  ]);
  const { root } = t$.mount(ui.DefinitionEditor, {
    record: rec,
    engines: ["acp"],
    subscriptionModels: { acp: ["gemini-4-neon-high"] },
    ledger: "postgres",
    pipelineAvailable: true,
    schedulesAvailable: true,
  });
  await t$.waitFor(() => $(root, '[data-testid="supervisor-section"]') !== null);
  const checkbox = $(root, '.t-check input[type="checkbox"][aria-label="Включить агента-доводчика"]');
  assert.ok(checkbox, "чекбокс доводчика — .t-check с aria-label (было: grep по .jsx)");
  assert.equal(checkbox.checked, false, "по draft.supervisor.enabled=false выключен");
});

test("BUG-360: PipesList — у pipe с версией .t-pipe-head с пилюлей версии (реальный рендер)", async () => {
  installFetch([
    { method: "GET", path: "/teleharness/api/temporal/definitions", reply: () => [{ id: "pipe-1", name: "Ночной аудит", directory: "/repo/a", latestVersion: 4 }] },
    { method: "GET", path: "/teleharness/api/temporal/runs", reply: () => [] },
  ]);
  const { root } = t$.mount(ui.PipesList, {});
  const head = await t$.waitFor(() => $(root, ".t-pipe-head"));
  assert.ok(head, ".t-pipe-head рендерится (было: grep по .jsx)");
  const pill = $(head, ".t-pill");
  assert.ok(pill, "пилюля версии в шапке карточки");
  assert.match(pill.textContent, /Версия 4/);
  assert.ok($(root, '.t-pipe-head h3 a[href="#/temporal/pipe/pipe-1"]'), "карточка ведёт на пайп");
});

test("BUG-360: RunDetail — длинный ответ шага раскрывается «Развернуть целиком» → .t-out.is-expanded (реальный рендер)", async () => {
  const longText = Array.from({ length: 40 }, (_, i) => `строка вывода ${i + 1} — достаточно длинный ответ шага пайплайна`).join("\n");
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/temporal/runs/wf-out-1",
      reply: () => ({
        workflowId: "wf-out-1",
        definitionId: "pipe-1",
        name: "С выводом",
        version: 1,
        accepted: true,
        source: "manual",
        inputs: {},
        steps: [{ id: "s1", name: "Шаг", type: "model", engine: "opencode", model: "glm-5.3" }],
        resultSteps: ["s1"],
        status: "SUCCESS",
        summary: { kind: "ok", status: "SUCCESS", stepsTotal: 1 },
        state: { steps: { s1: "done" } },
        artifacts: [],
      }),
    },
    { method: "GET", path: "/teleharness/api/temporal/runs/wf-out-1/results/s1", reply: () => ({ text: longText }) },
  ]);
  const { root } = t$.mount(ui.RunDetail, { workflowId: "wf-out-1" });
  const expandBtn = await t$.waitFor(() => [...$$(root, "button")].find((b) => b.textContent.includes("Развернуть целиком")));
  const out = $(root, ".t-out");
  assert.ok(out, "блок ответа шага отрендерен");
  assert.equal(out.classList.contains("is-expanded"), false, "до клика ответ зажат");
  t$.click(expandBtn);
  await t$.waitFor(() => $(root, ".t-out.is-expanded") !== null);
  assert.ok($(root, ".t-out.is-expanded"), "«Развернуть целиком» снимает зажим (было: grep .t-out.is-expanded в css)");
});

test("BUG-361: #/specs without directory does not render duplicated 'Спеки · Спеки'", async () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/workspaces", reply: () => ({ projects: [] }) },
  ]);
  const { root } = t$.mount(ui.SpecsView, { directory: "" });
  await t$.waitFor(() => $(root, "h1"));
  const h1 = $(root, "h1").textContent.trim();
  assert.equal(h1, "Спеки", `expected 'Спеки', got '${h1}'`);
});

test("BUG-363: PushKindsRow disables child switches and shows hint when masterOn is false", async () => {
  const prefs = { needs: true, failed: true, done: false, quiet: { on: false, from: "23:00", to: "08:00" } };
  const { root } = t$.mount(ui.PushKindsRow, { load: async () => prefs, save: async (p) => p, masterOn: false });
  await t$.waitFor(() => $$(root, 'button[role="switch"]').length === 4);
  assert.ok($(root, ".is-push-dimmed"), "card is visually dimmed when master push is off");
  assert.match(root.textContent, /Уведомления на этом устройстве выключены/);
  for (const sw of $$(root, 'button[role="switch"]')) {
    assert.equal(sw.disabled, true, "child switches disabled when master push is off");
  }
});

test("BUG-364: BackgroundAgentsSection disables save buttons until inputs are changed", async () => {
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/admin/background",
      reply: () => ({
        adminStopped: false,
        claudePerDay: 10,
        claudeUsedToday: 0,
        claudeLeftToday: 10,
        userPerDay: 30,
        defaultPerHour: 6,
        defaultQueue: 20,
        triggersTotal: 0,
        triggersEnabled: 0,
        activeRuns: 0,
        connections: [],
      }),
    },
  ]);
  const { root } = t$.mount(ui.BackgroundAgentsSection, {});
  await t$.waitFor(() => $(root, "#bg-claude-limit"));
  const saveLimitBtn = byText(root, "button", "Сохранить");
  const saveGeneralBtn = byText(root, "button", "Сохранить лимиты");
  assert.equal(saveLimitBtn.disabled, true, "Claude limit Save disabled when untouched");
  assert.equal(saveGeneralBtn.disabled, true, "General limits Save disabled when untouched");
  t$.typeInto($(root, "#bg-claude-limit"), "15");
  await t$.waitFor(() => saveLimitBtn.disabled === false);
  assert.equal(saveGeneralBtn.disabled, true, "General limits Save stays disabled");
  t$.typeInto($(root, "#bg-user-per-day"), "40");
  await t$.waitFor(() => saveGeneralBtn.disabled === false);
});

test("BUG-365: #/worktrees without directory renders project picker and navigation CTA", async () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  location.hash = "#/worktrees";
  installFetch([
    // BUG-474 (a19-05): WorktreesView запрашивает GET /me/worktrees (wtApi.settings),
    // а не мёртвый /worktrees/settings; 404 раньше проглатывался .catch(() => {}).
    { method: "GET", path: "/teleharness/api/me/worktrees", reply: () => ({ mergeMethod: "squash", testTimeoutMin: 10 }) },
    { method: "GET", path: "/teleharness/api/workspaces", reply: () => ({ projects: [{ directory: "/repo/a", name: "a", displayLabel: "a" }] }) },
  ]);
  const { root } = t$.mount(ui.WorktreesView, {});
  await t$.waitFor(() => byText(root, "button", "К чатам"));
  assert.ok($(root, ".wt-empty-card"), "empty state card rendered");
  assert.ok(byText(root, "button", "К чатам"), "back to chats CTA present");
  // BUG-474 (a19-05): смоканный проект реально долетел до пикера (не проглочен).
  const trigger = $(root, "[data-project-picker] .pp-trigger");
  assert.ok(trigger, "project picker rendered in empty state");
  t$.click(trigger);
  // ждём строку проекта, а не мгновенный .pp-empty («Проектов пока нет») до ответа /workspaces
  await t$.waitFor(() => $(root, ".pp-popover .pp-list li:not(.pp-empty)"));
  const opts = $$(root, ".pp-list li:not(.pp-empty)").map((li) => li.textContent);
  assert.ok(opts.some((tx) => tx.includes("/repo/a")), `смоканный проект /repo/a в списке пикера, got: ${opts.join(" | ")}`);
});
