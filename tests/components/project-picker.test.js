// FEAT-23.1: UI component tests for ProjectPicker, DirBrowser, WorkspacesSection,
// ProjectsView search/filters, DefinitionEditor ProjectPicker + verify openspecChange,
// and SpecsView project switcher.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    ProjectPicker: "src/components/ProjectPicker.jsx",
    normalizePickerProjects: "src/components/ProjectPicker.jsx#normalizePickerProjects",
    filterPickerProjects: "src/components/ProjectPicker.jsx#filterPickerProjects",
    DirBrowser: "src/components/DirBrowser.jsx",
    WorkspacesSection: "src/components/views/WorkspacesSection.jsx",
    ProjectsView: "src/components/views/ProjectsView.jsx",
    DefinitionEditor: "src/components/temporal/DefinitionEditor.jsx",
    SpecsView: "src/components/views/SpecsView.jsx",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.agents.value = [];
  ui.store.userProjects.value = [];
  location.hash = "";
  installFetch();
});

const DUP_PROJECTS = [
  {
    directory: "/srv/clients/alpha/api",
    name: "api",
    isGit: true,
    branch: "main",
    hasOpenspec: true,
    openspecChanges: 2,
    stacks: ["rust"],
    pinned: true,
  },
  {
    directory: "/srv/clients/beta/api",
    name: "api",
    isGit: true,
    branch: "feat/v2",
    hasOpenspec: false,
    openspecChanges: 0,
    stacks: ["node"],
    pinned: false,
  },
  {
    directory: "/srv/work/portal",
    name: "portal",
    isGit: true,
    branch: "master",
    hasOpenspec: true,
    openspecChanges: 1,
    stacks: ["node", "docker"],
    pinned: false,
  },
];

test("ProjectPicker: авто-дизамбигуация одинаковых имён, мульти-токен поиск и выбор стрелками + Enter", async () => {
  let picked = null;
  const { root } = t$.mount(ui.ProjectPicker, {
    projects: DUP_PROJECTS,
    value: "",
    onChange: (d) => { picked = d; },
  });

  const trig = $(root, '[role="combobox"]');
  t$.click(trig);
  await t$.flush();

  const opts = $$(root, '[role="option"]');
  assert.equal(opts.length, 3);
  const labels = opts.map((o) => $(o, ".pp-opt-label").textContent);
  assert.ok(labels.includes("alpha / api"), `labels: ${labels.join(", ")}`);
  assert.ok(labels.includes("beta / api"), `labels: ${labels.join(", ")}`);
  assert.ok(labels.includes("portal"));
  assert.ok(opts[0].textContent.includes("Rust"));
  assert.ok(opts[0].textContent.includes("OpenSpec 2"));

  // Multi-token search: "api" matches 2 items, ArrowDown + Enter picks the 2nd (beta/api)
  const search = $(root, 'input[type="search"]');
  t$.typeInto(search, "api");
  await t$.flush();
  assert.equal($$(root, '[role="option"]').length, 2);

  t$.key(search, "ArrowDown");
  await t$.flush();
  t$.key(search, "Enter");
  await t$.flush();
  assert.equal(picked, "/srv/clients/beta/api");
});

test("ProjectPicker: поиск по стеку rust и скрытие пути при showPath=false (тенант)", async () => {
  const { root } = t$.mount(ui.ProjectPicker, {
    projects: DUP_PROJECTS,
    value: "/srv/clients/alpha/api",
    showPath: false,
    onChange: () => {},
  });

  const trig = $(root, '[role="combobox"]');
  assert.ok(trig.textContent.includes("alpha / api"));
  assert.equal(trig.textContent.includes("/srv/clients"), false);

  t$.click(trig);
  await t$.flush();
  const search = $(root, 'input[type="search"]');
  t$.typeInto(search, "rust");
  await t$.flush();

  const opts = $$(root, '[role="option"]');
  assert.equal(opts.length, 1);
  assert.ok(opts[0].textContent.includes("alpha / api"));
  assert.equal(opts[0].textContent.includes("/srv/clients"), false);
});

test("DirBrowser: навигация по каталогам сервера и выбор текущей папки", async () => {
  const apiClient = {
    workspaceBrowse: async (p) => {
      if (!p || p === "/srv") {
        return {
          path: "/srv",
          parent: "/",
          entries: [
            { name: "rust-core", path: "/srv/rust-core", isGit: true, hasOpenspec: true, stacks: ["rust"] },
            { name: "web", path: "/srv/web", isGit: false, hasOpenspec: false },
          ],
          current: { isGit: false, hasOpenspec: false, stacks: [] },
        };
      }
      return {
        path: "/srv/rust-core",
        parent: "/srv",
        entries: [{ name: "crates", path: "/srv/rust-core/crates", isGit: false, hasOpenspec: false }],
        current: { isGit: true, branch: "main", hasOpenspec: true, stacks: ["rust"] },
      };
    },
  };

  let picked = null;
  const { root } = t$.mount(ui.DirBrowser, {
    initialPath: "/srv",
    apiClient,
    onSelect: (p) => { picked = p; },
  });

  await t$.waitFor(() => byText(root, ".db-row", "rust-core"));
  t$.click(byText(root, ".db-row", "rust-core"));
  await t$.waitFor(() => $(root, ".db-path")?.textContent === "/srv/rust-core");

  t$.click(byText(root, "button", "Выбрать эту папку"));
  await t$.flush();
  assert.equal(picked, "/srv/rust-core");
});

test("WorkspacesSection: загрузка корней, добавление нового корня и сохранение", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  let savedRoots = [{ path: "/srv/work", maxDepth: 2 }];
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/workspaces/config",
      reply: () => ({ roots: savedRoots, discoveredCount: 3, scannedAt: new Date().toISOString() }),
    },
    {
      method: "PUT",
      path: "/teleharness/api/workspaces/config",
      reply: (req) => {
        savedRoots = req.body.roots;
        return { roots: savedRoots, discoveredCount: 5, scannedAt: new Date().toISOString() };
      },
    },
  ]);

  const { root } = t$.mount(ui.WorkspacesSection);
  await t$.waitFor(() => root.textContent.includes("/srv/work"));

  const input = $(root, 'input[aria-label="Корневая папка проектов"]');
  t$.typeInto(input, "/srv/rust-projects");
  await t$.flush();
  t$.click(byText(root, "button", "Добавить корень"));

  await t$.waitFor(() => root.textContent.includes("/srv/rust-projects"));
  assert.equal(savedRoots.length, 2);
  assert.equal(savedRoots[1].path, "/srv/rust-projects");
});

test("ProjectsView: объединяет Workspace Registry, фильтрует по OpenSpec и стеку rust", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/session", reply: () => [] },
    { method: "GET", path: "/teleharness/api/workspaces", reply: () => ({ projects: DUP_PROJECTS, roots: [] }) },
  ]);

  const { root } = t$.mount(ui.ProjectsView);
  await t$.waitFor(() => $$(root, ".project-card").length === 3);

  const names = $$(root, ".project-name").map((el) => el.textContent);
  assert.ok(names.some((n) => n.includes("alpha / api")));
  assert.ok(names.some((n) => n.includes("beta / api")));

  // Filter by OpenSpec chip -> 2 projects (alpha/api + portal)
  t$.click(byText(root, ".proj-chip", "OpenSpec"));
  await t$.flush();
  assert.equal($$(root, ".project-card").length, 2);

  // Narrow by search "rust" -> 1 project (alpha/api)
  const search = $(root, ".proj-search-input");
  t$.typeInto(search, "rust");
  await t$.flush();
  assert.equal($$(root, ".project-card").length, 1);
  assert.ok($(root, ".project-card").textContent.includes("alpha / api"));
});

test("DefinitionEditor: ProjectPicker с дизамбигуацией и подсказки OpenSpec-изменений в шаге verify", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/temporal/projects",
      reply: () => ({ projects: DUP_PROJECTS, default: "/srv/clients/alpha/api" }),
    },
    { method: "GET", path: "/teleharness/api/temporal/commands", reply: () => ({ items: [] }) },
    {
      method: "GET",
      path: "/teleharness/api/specs",
      reply: () => ({
        hasOpenspec: true,
        changes: [
          { id: "rust-debugger-radar", title: "Rust Debugger Radar" },
          { id: "workspace-registry", title: "Workspace Registry" },
        ],
      }),
    },
  ]);

  const { root } = t$.mount(ui.DefinitionEditor, {
    engines: ["claude", "codex"],
    subscriptionModels: { claude: ["claude-sonnet-4-6"], codex: ["gpt-5.4"] },
    verifyAvailable: true,
    verifyModels: { claude: ["claude-sonnet-4-6"], codex: ["gpt-5.4"] },
  });

  await t$.waitFor(() => $(root, '[role="combobox"][aria-label="Проект"]')?.textContent?.includes("alpha / api"));

  // Add a verify step and check that active OpenSpec changes load as quick-pick chips
  t$.click(byText(root, "button", "Добавить шаг"));
  await t$.flush();
  t$.click($(root, '[data-type="verify"]'));
  await t$.waitFor(() => byText(root, "button.t-token", "rust-debugger-radar"));

  t$.click(byText(root, "button.t-token", "rust-debugger-radar"));
  await t$.flush();
  const inp = $(root, 'input[aria-label="OpenSpec изменение"]');
  assert.equal(inp.value, "rust-debugger-radar");

  t$.click(byText(root, "button.t-token", "Автоопределение"));
  await t$.flush();
  assert.equal(inp.value, "");
});

test("SpecsView: standalone показывает компактный ProjectPicker для переключения проекта", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  location.hash = "#/specs?directory=" + encodeURIComponent("/srv/clients/alpha/api");
  const apiClient = {
    workspaces: async () => ({ projects: DUP_PROJECTS }),
    specsList: async () => ({
      projectName: "api",
      hasOpenspec: true,
      hasBeads: false,
      isGit: true,
      summary: { active: 0, specs: 0, archived: 0 },
      changes: [],
      specs: [],
      archive: [],
      warnings: [],
    }),
  };

  const { root } = t$.mount(ui.SpecsView, { embedded: false, apiClient });
  await t$.waitFor(() => $(root, '[role="combobox"][aria-label="Переключить проект спецификаций"]'));
  const combo = $(root, '[role="combobox"][aria-label="Переключить проект спецификаций"]');
  assert.ok(combo.textContent.includes("alpha / api"));
});
