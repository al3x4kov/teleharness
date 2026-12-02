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

test("BUG-357: ModelBar tags model and agent pills and views.css enforces mobile min-width for agent pill", () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  ui.store.providerCfg.value = { all: [{ id: "codex", models: { "gpt-5.4": { id: "gpt-5.4", name: "GPT-5.4 (Medium)" } } }] };
  ui.store.claudeAgents.value = [{ name: "Workflow", label: "Workflow" }];
  ui.store.sessions.value = [{ id: "s1", zai: { engine: "codex", model: { providerID: "codex", modelID: "gpt-5.4" }, agent: "Workflow" } }];
  const { root } = t$.mount(ui.ModelBar, { sessionId: "s1" });
  assert.ok($(root, ".model-pill.is-model"), "model pill has .is-model class");
  assert.ok($(root, ".model-pill.is-agent"), "agent pill has .is-agent class");
  const css = fs.readFileSync(path.join(ROOT, "src/components/views.css"), "utf8");
  assert.match(css, /\.model-pill\.is-agent\s*\{[^}]*min-width:\s*\d+px/, "mobile agent pill must have min-width");
});

test("BUG-358: ReviewQueue accepted <details> summary has explicit chevron indicator", () => {
  const css = fs.readFileSync(path.join(ROOT, "src/components/review.css"), "utf8");
  assert.match(css, /\.rq-accepted\s+summary::before/, "accepted summary must render visible disclosure chevron");
});

test("BUG-359: SettingsView About row uses compact version and sign-out row does not duplicate 'Выйти' as title", async () => {
  ui.store.me.value = { id: "u1", name: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/about", reply: () => ({ version: "2.24.2", opencodeVersion: "1.19.5", claudeVersion: "2.1.322" }) },
  ]);
  const { root } = t$.mount(ui.SettingsView, {});
  const aboutVal = $(root, 'a[href="#/settings/about"] .set-row-value');
  assert.ok(aboutVal, "about row value exists");
  assert.doesNotMatch(aboutVal.textContent, /^Teleharness\s/, "about root row should show compact version without repeating Teleharness");
  const signOutRow = byText(root, ".set-row", "Выйти");
  assert.ok(signOutRow);
  assert.notEqual($(signOutRow, ".row-title").textContent.trim(), "Выйти", "sign-out row title must not duplicate button text");
});

test("BUG-360: Temporal editor supervisor checkbox uses .t-check, PipesList keeps version pill nowrap, RunDetail supports output expand", () => {
  const edSrc = fs.readFileSync(path.join(ROOT, "src/components/temporal/DefinitionEditor.jsx"), "utf8");
  assert.match(edSrc, /class="t-check"[^>]*>\s*<input type="checkbox" aria-label=\{t\("temporal\.sup\.enable"\)\}/);
  const pipesSrc = fs.readFileSync(path.join(ROOT, "src/components/temporal/PipesList.jsx"), "utf8");
  assert.match(pipesSrc, /t-pipe-head/);
  const rdSrc = fs.readFileSync(path.join(ROOT, "src/components/temporal/RunDetail.jsx"), "utf8");
  assert.match(rdSrc, /temporal\.rd\.expand/);
  const css = fs.readFileSync(path.join(ROOT, "src/temporal.css"), "utf8");
  assert.match(css, /\.t-pipe-head\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.t-out\.is-expanded\s*\{[^}]*max-height:\s*none/);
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
    { method: "GET", path: "/teleharness/api/worktrees/settings", reply: () => ({}) },
    { method: "GET", path: "/teleharness/api/workspaces", reply: () => ({ projects: [{ directory: "/repo/a", name: "a", displayLabel: "a" }] }) },
  ]);
  const { root } = t$.mount(ui.WorktreesView, {});
  await t$.waitFor(() => byText(root, "button", "К чатам"));
  assert.ok($(root, ".wt-empty-card"), "empty state card rendered");
  assert.ok(byText(root, "button", "К чатам"), "back to chats CTA present");
});
