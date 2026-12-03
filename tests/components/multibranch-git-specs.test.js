// FEAT-23.2: Component tests for Multibranch Git panel in GitView,
// worktree quick-launch strip in ProjectView, and Cross-Repo OpenSpec overview in SpecsView.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    GitView: "src/components/views/GitView.jsx",
    ProjectView: "src/components/views/ProjectView.jsx",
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

const SAMPLE_BRANCHES = {
  repo: true,
  root: "/srv/work/alpha/api",
  current: "main",
  detached: false,
  canSwitch: true,
  canFetch: true,
  local: [
    { name: "main", current: true, upstream: "origin/main", ahead: 0, behind: 0, oid: "aaa1111", subject: "init", checkedOutElsewhere: false, worktreePath: "/srv/work/alpha/api" },
    { name: "release/1.0", current: false, upstream: null, ahead: 0, behind: 0, oid: "bbb2222", subject: "release prep", checkedOutElsewhere: false, worktreePath: null },
    { name: "feat/auth-v2", current: false, upstream: null, ahead: 1, behind: 0, oid: "ccc3333", subject: "auth work", checkedOutElsewhere: true, worktreePath: "/srv/work/alpha/api-auth" },
  ],
  remote: [
    { name: "origin/main", remote: "origin", shortName: "main", oid: "aaa1111", subject: "init", hasLocal: true },
    { name: "origin/hotfix/panic", remote: "origin", shortName: "hotfix/panic", oid: "ddd4444", subject: "fix rust panic", hasLocal: false },
  ],
  worktrees: [
    { path: "/srv/work/alpha/api", label: "api", head: "aaa1111", branch: "main", detached: false, isMain: true, isCurrent: true },
    { path: "/srv/work/alpha/api-auth", label: "api-auth", head: "ccc3333", branch: "feat/auth-v2", detached: false, isMain: false, isCurrent: false },
  ],
};

test("GitView renders branches & worktrees for admin, handles fetch, switch, and 409 dirty alert", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  let fetched = 0;
  const switched = [];
  const client = {
    getGitSettings: async () => ({ preselect: "modified" }),
    gitStatus: async () => ({ repo: true, root: "/srv/work/alpha/api", branch: "main", detached: false, upstream: "origin/main", ahead: 0, behind: 0, files: [], pushAllowed: true }),
    gitBranches: async () => SAMPLE_BRANCHES,
    gitFetch: async () => { fetched += 1; return { ok: true, ...SAMPLE_BRANCHES }; },
    gitSwitch: async (_, body) => {
      switched.push(body);
      if (body.branch === "release/1.0") {
        const err = new Error("Есть незакоммиченные изменения (1)");
        err.status = 409;
        err.body = { kind: "dirty", error: "Есть незакоммиченные изменения (1)" };
        throw err;
      }
      return { ok: true, branch: body.branch, created: Boolean(body.create) };
    },
  };

  const { root } = t$.mount(ui.GitView, { directory: "/srv/work/alpha/api", client });
  await t$.flush();
  await t$.flush();

  const card = $(root, ".git-branches");
  assert.ok(card);
  assert.ok(card.textContent.includes("Ветки и рабочие копии"));
  assert.ok(card.textContent.includes("origin/hotfix/panic"));
  assert.ok(card.textContent.includes("api-auth"));

  // Fetch click
  const fetchBtn = byText(card, "button", "Fetch");
  assert.ok(fetchBtn);
  t$.click(fetchBtn);
  await t$.flush();
  assert.equal(fetched, 1);

  // Dirty 409 alert on switch
  const switchBtns = $$(card, "button").filter((b) => b.textContent.trim() === "Переключить");
  assert.ok(switchBtns.length >= 2);
  t$.click(switchBtns[0]);
  await t$.flush();
  const alertEl = $(root, ".git-br-alert");
  assert.ok(alertEl);
  assert.equal(alertEl.getAttribute("data-kind"), "dirty");
  assert.ok(alertEl.textContent.includes("незакоммиченные"));
});

test("GitView auto-preselects newly modified files after Refresh on a previously clean branch", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  let files = [];
  const client = {
    getGitSettings: async () => ({ preselect: "modified" }),
    gitStatus: async () => ({ repo: true, root: "/srv/work/alpha/api", name: "api", branch: "main", detached: false, files, pushAllowed: false }),
    gitBranches: async () => SAMPLE_BRANCHES,
  };

  const { root } = t$.mount(ui.GitView, { directory: "/srv/work/alpha/api", client });
  await t$.waitFor(() => {
    const btn = $(root, 'button[aria-label="Обновить"]');
    return btn && !btn.disabled;
  });
  assert.equal($$(root, ".git-file button.chk-btn").length, 0);

  files = [{ path: "README.md", status: "modified", additions: 2, deletions: 0 }];
  t$.click($(root, 'button[aria-label="Обновить"]'));
  await t$.waitFor(() => {
    const chks = $$(root, ".git-file button.chk-btn");
    return chks.length === 1 && chks[0].getAttribute("aria-checked") === "true";
  });

  const chks = $$(root, ".git-file button.chk-btn");
  assert.equal(chks.length, 1);
  assert.equal(chks[0].getAttribute("aria-checked"), "true");
});

test("GitView hides fetch/switch/create controls and host paths for tenant", async () => {
  ui.store.me.value = { id: "t1", role: "user" };
  const tenantBranches = {
    ...SAMPLE_BRANCHES,
    root: null,
    canSwitch: false,
    canFetch: false,
    local: SAMPLE_BRANCHES.local.map((b) => ({ ...b, worktreePath: null })),
    worktrees: SAMPLE_BRANCHES.worktrees.map((w) => ({ ...w, path: null })),
  };
  const client = {
    getGitSettings: async () => ({ preselect: "modified" }),
    gitStatus: async () => ({ repo: true, root: null, name: "api", branch: "main", detached: false, files: [], pushAllowed: false }),
    gitBranches: async () => tenantBranches,
  };

  const { root } = t$.mount(ui.GitView, { directory: "/srv/work/alpha/api", client });
  await t$.flush();
  await t$.flush();

  const card = $(root, ".git-branches");
  assert.ok(card);
  const text = card.textContent;
  assert.ok(text.includes("release/1.0"));
  assert.ok(!text.includes("/srv/work/alpha"));
  assert.equal(byText(card, "button", "Fetch"), null);
  assert.equal(byText(card, "button", "Переключить"), null);
  assert.equal(byText(card, "button", "Новая ветка"), null);
});

test("ProjectView renders worktrees strip for multibranch repos", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  // BUG-474 (a19-05): схема {match, body} не поддерживается installFetch — моки
  // были мёртвые, а реальные запросы ProjectView/стора падали 404. Явные
  // маршруты {path, reply} на всё, что рендер стрипа реально запрашивает.
  installFetch([
    { method: "GET", path: "/teleharness/api/session", reply: () => [] },
    { method: "GET", path: "/teleharness/api/costs/project", reply: () => ({ turns: 0, totalCostUsd: 0 }) },
    { method: "GET", path: "/teleharness/api/claude/agents", reply: () => [] },
    { method: "GET", path: "/teleharness/api/me/pins", reply: () => ({ ids: [], max: 200 }) },
    { method: "GET", path: "/teleharness/api/about", reply: () => ({}) },
  ]);
  const client = {
    gitBranches: async () => SAMPLE_BRANCHES,
  };

  const { root } = t$.mount(ui.ProjectView, { id: "/srv/work/alpha/api", client });
  await t$.flush();
  await t$.flush();

  const strip = $(root, ".proj-wt-strip");
  assert.ok(strip);
  assert.ok(strip.textContent.includes("Ветки: 3"));
  assert.ok(strip.textContent.includes("копий: 2"));
  assert.ok(strip.textContent.includes("api-auth"));
  assert.ok(byText(strip, "button", "+ Чат в копии"));
});

test("SpecsView embedded overview filters by project displayLabel, kind tabs, and status chips", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  const apiClient = {
    specsOverview: async () => ({
      projects: [
        { directory: "/srv/alpha/api", projectName: "api", displayLabel: "alpha / api", duplicateName: true },
        { directory: "/srv/beta/api", projectName: "api", displayLabel: "beta / api", duplicateName: true },
      ],
      changes: [
        {
          id: "rust-fix",
          title: "Rust Fix",
          directory: "/srv/alpha/api",
          projectName: "api",
          displayLabel: "alpha / api",
          tasks: { done: 2, total: 2, percent: 100 },
          validation: { ok: true, errorsCount: 0, warningsCount: 0 },
          specCount: 1,
          archiveReady: true,
        },
        {
          id: "broken-spec",
          title: "Broken Spec",
          directory: "/srv/beta/api",
          projectName: "api",
          displayLabel: "beta / api",
          tasks: { done: 0, total: 3, percent: 0 },
          validation: { ok: false, errorsCount: 2, warningsCount: 0 },
          specCount: 1,
          archiveReady: false,
        },
      ],
      specs: [
        { id: "auth-rust", title: "Auth Rust Spec", directory: "/srv/alpha/api", projectName: "api", displayLabel: "alpha / api", requirementsCount: 4, scenariosCount: 6 },
      ],
      archived: [
        { id: "2026-11-20-old", slug: "old", date: "2026-11-20", title: "Old Change", directory: "/srv/beta/api", projectName: "api", displayLabel: "beta / api", tasks: { done: 3, total: 3 } },
      ],
      summary: { projectsWithSpecs: 2, active: 2, specs: 1, archived: 1, errorChanges: 1, readyToArchive: 1, doneTasks: 2, totalTasks: 5 },
    }),
  };

  const { root } = t$.mount(ui.SpecsView, { embedded: true, apiClient });
  await t$.flush();
  await t$.flush();

  assert.equal($$(root, ".sp-card").length, 2);

  // Disambiguated project labels rendered on cards and project filter select
  assert.ok($(root, ".sp-select").textContent.includes("alpha / api"));
  assert.ok($(root, ".sp-select").textContent.includes("beta / api"));

  // Filter by status chip "С ошибками"
  const errChip = byText(root, "button", "С ошибками");
  t$.click(errChip);
  await t$.flush();
  assert.equal($$(root, ".sp-card").length, 1);
  assert.ok($(root, ".sp-card").textContent.includes("Broken Spec"));

  // Switch to Canonical specs tab
  const specsTab = byText(root, "button", "Канонические");
  t$.click(specsTab);
  await t$.flush();
  assert.equal($$(root, ".sp-card").length, 1);
  assert.ok($(root, ".sp-card").textContent.includes("Auth Rust Spec"));

  // Switch to Archive tab
  const archTab = byText(root, "button", "Архив");
  t$.click(archTab);
  await t$.flush();
  assert.equal($$(root, ".sp-card").length, 1);
  assert.ok($(root, ".sp-card").textContent.includes("Old Change"));
});
