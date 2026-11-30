// FEAT-21.1: L2 component tests for SpecsView.jsx (OpenSpec Workbench + Beads)
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    SpecsView: "src/components/views/SpecsView.jsx",
    driftBadge: "src/components/views/SpecsView.jsx#driftBadge",
    buildWorkPrompt: "src/components/views/SpecsView.jsx#buildWorkPrompt",
    me: "src/lib/store.js#me",
    connection: "src/lib/store.js#connection",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  location.hash = "#/";
  ui.me.value = { id: "admin", name: "Admin", role: "admin" };
  ui.connection.value = { state: "open", restoredAt: null };
});

const SAMPLE_PROJECT = {
  directory: "/srv/demo",
  projectName: "demo",
  hasOpenspec: true,
  hasBeads: true,
  isGit: true,
  config: { relPath: "openspec/config.yaml", text: "schema: spec-driven\n", size: 20 },
  changes: [
    {
      id: "feat-a",
      title: "Feature A",
      relPath: "openspec/changes/feat-a",
      tasks: { done: 1, total: 2, percent: 50 },
      validation: { ok: true, errorsCount: 0, warningsCount: 0, errors: [], warnings: [] },
      specCount: 1,
      drift: { available: true, isGit: true, status: "drifted", commitsBehind: 3 },
      archiveReady: false,
    },
  ],
  specs: [{ id: "core", title: "Core Spec", relPath: "openspec/specs/core/spec.md", requirementsCount: 2, scenariosCount: 3 }],
  archive: [],
  summary: { active: 1, specs: 1, archived: 0, doneTasks: 1, totalTasks: 2, errorChanges: 0, readyToArchive: 0 },
  warnings: [],
};

const SAMPLE_DETAIL = {
  ok: true,
  id: "feat-a",
  archived: false,
  directory: "/srv/demo",
  relPath: "openspec/changes/feat-a",
  title: "Feature A",
  proposal: { relPath: "openspec/changes/feat-a/proposal.md", text: "# Feature A\n\n## Out of Scope\n- X" },
  design: { relPath: "openspec/changes/feat-a/design.md", text: "# Design\nDetails" },
  tasks: {
    done: 1,
    total: 2,
    percent: 50,
    sections: [
      {
        title: "1. Core",
        done: 1,
        total: 2,
        items: [
          { line: 3, index: 0, checked: true, text: "Done task", section: "1. Core" },
          { line: 4, index: 1, checked: false, text: "Open task", section: "1. Core" },
        ],
      },
    ],
    items: [
      { line: 3, index: 0, checked: true, text: "Done task", section: "1. Core" },
      { line: 4, index: 1, checked: false, text: "Open task", section: "1. Core" },
    ],
  },
  tasksSha256: "a".repeat(64),
  specDeltas: [],
  validation: { ok: true, errors: [], warnings: [] },
  drift: { available: true, isGit: true, status: "drifted", commitsBehind: 3 },
  busy: false,
  archiveReady: false,
  archiveBlockers: [{ code: "open_tasks", message: "Осталось незавершённых пунктов в tasks.md: 1 из 2." }],
};

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 15));
}

test("SpecsView: renders project changes, drift badge, strictly 1 h1, and handles 409 conflict on checkbox toggle", async () => {
  ui.me.value = { id: "admin", name: "Admin", role: "admin" };
  location.hash = "#/specs?directory=%2Fsrv%2Fdemo";

  let toggleCalled = 0;
  const mockApi = {
    specsList: async () => SAMPLE_PROJECT,
    specChange: async () => SAMPLE_DETAIL,
    specToggleTask: async () => {
      toggleCalled += 1;
      const err = new Error("Conflict");
      err.status = 409;
      err.body = {
        conflict: true,
        error: "Файл tasks.md изменён на диске агентом.",
        sha256: "b".repeat(64),
        tasks: {
          ...SAMPLE_DETAIL.tasks,
          done: 2,
          percent: 100,
          sections: [
            {
              title: "1. Core",
              done: 2,
              total: 2,
              items: [
                { line: 3, index: 0, checked: true, text: "Done task", section: "1. Core" },
                { line: 4, index: 1, checked: true, text: "Open task", section: "1. Core" },
              ],
            },
          ],
          items: [
            { line: 3, index: 0, checked: true, text: "Done task", section: "1. Core" },
            { line: 4, index: 1, checked: true, text: "Open task", section: "1. Core" },
          ],
        },
      };
      throw err;
    },
  };

  const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
  await flush();

  assert.equal($$(root, "h1").length, 1, "строго один h1 на странице");
  assert.match(root.textContent, /Feature A/);
  assert.match(root.textContent, /Дрейф кода \(\+3\)/);

  // Archive button must be disabled while open tasks remain
  const archBtn = $$(root, "button").find((b) => b.textContent.trim() === "Архивировать");
  assert.ok(archBtn);
  assert.equal(archBtn.disabled, true);

  // Toggle open checkbox → triggers 409 banner
  const checkboxes = $$(root, '.sp-task-row input[type="checkbox"]');
  assert.equal(checkboxes.length, 2);
  checkboxes[1].dispatchEvent(new Event("change", { bubbles: true }));
  await flush();

  assert.equal(toggleCalled, 1);
  const banner = $(root, '[data-conflict="409"]');
  assert.ok(banner, "показан баннер 409 Conflict");
  assert.match(banner.textContent, /Обновить с диска/);

  // Click «Обновить с диска» applies fresh disk state and dismisses banner
  const reloadBtn = $(banner, "button");
  reloadBtn.click();
  await flush();
  assert.equal($(root, '[data-conflict="409"]'), null);
  assert.match(root.textContent, /2\/2/);
});

test("SpecsView: empty project without openspec/ shows init state (N-1)", async () => {
  ui.me.value = { id: "admin", name: "Admin", role: "admin" };
  location.hash = "#/specs?directory=%2Fsrv%2Fempty";

  let initCalled = false;
  const mockApi = {
    specsList: async () => ({
      ...SAMPLE_PROJECT,
      directory: "/srv/empty",
      hasOpenspec: false,
      hasBeads: false,
      changes: [],
      specs: [],
      summary: { active: 0, specs: 0, archived: 0, doneTasks: 0, totalTasks: 0, errorChanges: 0, readyToArchive: 0 },
    }),
    specInit: async () => {
      initCalled = true;
      return { ok: true, created: ["openspec/config.yaml"], existed: [] };
    },
  };

  const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
  await flush();

  const empty = $(root, '[data-state="no-openspec"]');
  assert.ok(empty, "показано пустое состояние с инициализацией");
  assert.match(empty.textContent, /Инициализировать OpenSpec/);
  assert.equal(initCalled, false);
});

test("SpecsView: Beads tab shows graceful missing-CLI card for admin (N-4) and blocks tenant", async () => {
  ui.me.value = { id: "admin", name: "Admin", role: "admin" };
  location.hash = "#/specs?directory=%2Fsrv%2Fdemo&tab=beads";

  const mockApi = {
    specsList: async () => SAMPLE_PROJECT,
    beadsList: async () => ({
      directory: "/srv/demo",
      hasBeadsDir: true,
      cliAvailable: false,
      installHint: "brew install beads",
      ready: [],
      blocked: [],
      inProgress: [],
      closed: [],
      summary: { ready: 0, blocked: 0, inProgress: 0, closed: 0, total: 0 },
      error: null,
    }),
  };

  const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
  await flush();

  const missingCard = $(root, '[data-beads-missing-cli="true"]');
  assert.ok(missingCard, "показана диагностика отсутствующего CLI bd");
  assert.match(missingCard.textContent, /brew install beads/);
  assert.match(missingCard.textContent, /Проверить снова/);

  // Tenant gets clear admin-only notice
  t$.cleanup();
  ui.me.value = { id: "alice", name: "Alice", role: "user" };
  const { root: rootTenant } = t$.mount(ui.SpecsView, { apiClient: mockApi });
  await flush();
  assert.match(rootTenant.textContent, /только администратору/);
});

test("SpecsView: embedded Board overview renders without adding a second h1 and specs.css obeys 44px/16px rules", async () => {
  const mockApi = {
    specsOverview: async () => ({
      projects: [{ directory: "/srv/demo", projectName: "demo", hasOpenspec: true, hasBeads: false }],
      changes: [{ ...SAMPLE_PROJECT.changes[0], directory: "/srv/demo", projectName: "demo" }],
      summary: { projectsWithSpecs: 1, active: 1, specs: 1, archived: 0, errorChanges: 0, readyToArchive: 0, doneTasks: 1, totalTasks: 2 },
    }),
  };

  const { root } = t$.mount(ui.SpecsView, { embedded: true, apiClient: mockApi });
  await flush();

  assert.equal($$(root, "h1").length, 0, "встроенный режим на Доске не дублирует h1");
  assert.match(root.textContent, /Feature A/);
  assert.match(root.textContent, /Активных изменений/);

  // CSS contract checks
  const css = readFileSync(new URL("../../src/components/specs.css", import.meta.url), "utf8");
  assert.match(css, /\.sp-tab\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.sp-btn\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.sp-task-row\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /\.sp-search\s*\{[^}]*font-size:\s*16px/);
  assert.match(css, /overflow-wrap:\s*anywhere/);

  // Pure helper checks
  assert.equal(ui.driftBadge({ available: false, status: "not_git" }).text, "Не git-репозиторий");
  const prompt = ui.buildWorkPrompt(SAMPLE_DETAIL);
  assert.match(prompt, /feat-a/);
  assert.match(prompt, /Open task/);
});

test("SpecsView: dirMissing shows 'Каталог не найден на диске' (no init button) and 403 shows link to Projects", async () => {
  location.hash = "#/specs?directory=/tmp/no-such-dir-xyz";
  const missingApi = {
    specsList: async () => ({
      directory: "/tmp/no-such-dir-xyz",
      projectName: "no-such-dir-xyz",
      dirMissing: true,
      hasOpenspec: false,
      hasBeads: false,
      isGit: false,
      changes: [],
      specs: [],
      archive: [],
      summary: { active: 0, specs: 0, archived: 0, doneTasks: 0, totalTasks: 0, errorChanges: 0, readyToArchive: 0 },
      warnings: [],
    }),
  };
  const m1 = t$.mount(ui.SpecsView, { apiClient: missingApi });
  await flush();
  assert.match(m1.root.textContent, /Каталог не найден на диске/);
  assert.equal(m1.root.textContent.includes("Инициализировать OpenSpec"), false);
  m1.unmount();

  const err403 = Object.assign(new Error("Forbidden"), { status: 403 });
  const denyApi = { specsList: async () => { throw err403; } };
  const m2 = t$.mount(ui.SpecsView, { apiClient: denyApi });
  await flush();
  assert.match(m2.root.textContent, /Нет доступа к каталогу/);
  assert.match(m2.root.textContent, /К проектам/);
  assert.equal(m2.root.textContent.includes("Повторить"), false);
  m2.unmount();
});
