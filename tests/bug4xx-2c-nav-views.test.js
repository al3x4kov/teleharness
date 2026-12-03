// Hotfix v2.24.5 Track 2C — focused regression tests for:
// BUG-402, BUG-439, BUG-464, BUG-465, BUG-483 (Git), BUG-488, BUG-492, BUG-495 (Git)
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { $, $$, byText, createHarness, loadUI } from "./components/helpers/load.mjs";
import { fetchCalls, installFetch } from "./components/helpers/dom.mjs";
import { TerminalManager } from "../lib/terminal.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug4xx-2c-"));
after(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {}
});

let ui, t$;
const origWS = globalThis.WebSocket;
const origES = globalThis.EventSource;

before(async () => {
  ui = await loadUI({
    AppShell: "src/components/AppShell.jsx",
    GitView: "src/components/views/GitView.jsx",
    WorktreesView: "src/components/views/WorktreesView.jsx",
    SpecsView: "src/components/views/SpecsView.jsx",
    TerminalView: "src/components/views/TerminalView.jsx",
    gitErrorText: "src/lib/git-client.js#gitErrorText",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.active.value = null;
  ui.store.connection.value = { state: "open", restoredAt: null };
  globalThis.WebSocket = origWS;
  globalThis.EventSource = origES;
  setHash("#/");
  installFetch();
});

const ADMIN = { id: "admin", name: "Admin", role: "admin" };

function setHash(h) {
  window.location.hash = h;
  window.dispatchEvent(new Event("hashchange"));
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function shellBaseRoutes(extra = []) {
  return [
    { method: "GET", path: "/teleharness/api/auth/me", reply: () => ADMIN },
    { method: "GET", path: "/teleharness/api/session", reply: () => [] },
    { method: "GET", path: "/teleharness/api/project", reply: () => [] },
    { method: "GET", path: "/teleharness/api/provider", reply: () => ({ all: [], default: {}, connected: [] }) },
    { method: "GET", path: "/teleharness/api/agent", reply: () => [] },
    { method: "GET", path: "/teleharness/api/status", reply: () => ({}) },
    { method: "GET", path: "/teleharness/api/dialogs", reply: () => [] },
    { method: "GET", path: "/teleharness/api/board", reply: () => ({ items: [] }) },
    { method: "GET", path: "/teleharness/api/workspaces", reply: () => ({ projects: [{ directory: "/srv/repo-a", name: "repo-a" }, { directory: "/srv/repo-b", name: "repo-b" }] }) },
    { method: "GET", path: "/teleharness/api/me/git", reply: () => ({ preselect: "modified" }) },
    { method: "GET", path: "/teleharness/api/me/worktrees", reply: () => ({ mergeMethod: "squash", testTimeoutMin: 10 }) },
    ...extra,
  ];
}

// =============================================================================
// BUG-402: #/git and #/worktrees react immediately to query-only ?directory= changes
// =============================================================================
describe("BUG-402: query-only ?directory= hash navigation in GitView & WorktreesView", () => {
  test("AppShell + GitView: #/git -> ?directory=A -> ?directory=B -> Back updates immediately without F5", async () => {
    installFetch(
      shellBaseRoutes([
        {
          method: "GET",
          path: "/teleharness/api/git/status",
          reply: (c) => ({
            repo: true,
            root: c.query.directory,
            name: path.basename(c.query.directory),
            branch: c.query.directory === "/srv/repo-a" ? "branch-alpha" : "branch-beta",
            detached: false,
            files: [],
            pushAllowed: true,
          }),
        },
        { method: "GET", path: "/teleharness/api/git/branches", reply: () => ({ repo: false }) },
      ]),
    );

    ui.store.me.value = ADMIN;
    setHash("#/git");
    const { root } = t$.mount(ui.AppShell, {});
    await t$.waitFor(() => /Выберите проект для работы с Git/.test(root.textContent));

    // Switch to repo A via query-only hash navigation
    t$.act(() => setHash("#/git?directory=%2Fsrv%2Frepo-a"));
    await t$.waitFor(() => /branch-alpha/.test(root.textContent));
    assert.match($(root, ".project-sub").textContent, /repo-a/);

    // Switch to repo B via query-only hash navigation (e.g. "Открыть этот worktree")
    t$.act(() => setHash("#/git?directory=%2Fsrv%2Frepo-b"));
    await t$.waitFor(() => /branch-beta/.test(root.textContent));
    assert.match($(root, ".project-sub").textContent, /repo-b/);

    // Simulate Back to repo A
    t$.act(() => setHash("#/git?directory=%2Fsrv%2Frepo-a"));
    await t$.waitFor(() => /branch-alpha/.test(root.textContent));

    // Simulate Back to empty #/git
    t$.act(() => setHash("#/git"));
    await t$.waitFor(() => /Выберите проект для работы с Git/.test(root.textContent));
  });

  test("AppShell + WorktreesView: #/worktrees -> ?directory=A -> ?directory=B -> Back updates immediately without F5", async () => {
    installFetch(
      shellBaseRoutes([
        {
          method: "GET",
          path: "/teleharness/api/worktrees",
          reply: (c) => ({
            repo: true,
            name: path.basename(c.query.directory),
            items: [
              {
                id: `wt_${path.basename(c.query.directory)}`,
                kind: "chat",
                title: c.query.directory === "/srv/repo-a" ? "Copy Alpha" : "Copy Beta",
                branch: c.query.directory === "/srv/repo-a" ? "feat/alpha" : "feat/beta",
                base: "main",
                state: "ready",
                ahead: 1,
                behind: 0,
                filesCount: 1,
                size: 1024,
                overlaps: [],
              },
            ],
            branches: [],
            limits: { max: 20 },
          }),
        },
      ]),
    );

    ui.store.me.value = ADMIN;
    setHash("#/worktrees");
    const { root } = t$.mount(ui.AppShell, {});
    await t$.waitFor(() => /Выберите проект, чтобы посмотреть его рабочие копии/.test(root.textContent));

    t$.act(() => setHash("#/worktrees?directory=%2Fsrv%2Frepo-a"));
    await t$.waitFor(() => /Copy Alpha/.test(root.textContent));

    t$.act(() => setHash("#/worktrees?directory=%2Fsrv%2Frepo-b"));
    await t$.waitFor(() => /Copy Beta/.test(root.textContent));
    assert.equal(root.textContent.includes("Copy Alpha"), false);

    t$.act(() => setHash("#/worktrees"));
    await t$.waitFor(() => /Выберите проект, чтобы посмотреть его рабочие копии/.test(root.textContent));
    assert.equal(root.textContent.includes("Copy Beta"), false);
  });
});

// =============================================================================
// BUG-439: SpecsView desktop .sp-detail sticky + internal scroll reset
// =============================================================================
describe("BUG-439: SpecsView desktop detail pane sticky positioning", () => {
  test("specs.css pins desktop .sp-layout.has-detail > .sp-detail with position: sticky, max-height and overflow-y: auto", () => {
    const css = fs.readFileSync(new URL("../src/components/specs.css", import.meta.url), "utf8");
    const mqMatch = css.match(/@media\s*\(min-width:\s*820px\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(mqMatch, "expected @media (min-width: 820px) block in specs.css");
    const block = mqMatch[1];
    assert.match(block, /\.sp-layout\.has-detail\s*>\s*\.sp-detail\s*\{[\s\S]*?position:\s*sticky/);
    assert.match(block, /\.sp-layout\.has-detail\s*>\s*\.sp-detail\s*\{[\s\S]*?top:\s*\d+px/);
    assert.match(block, /\.sp-layout\.has-detail\s*>\s*\.sp-detail\s*\{[\s\S]*?max-height:\s*calc\(/);
    assert.match(block, /\.sp-layout\.has-detail\s*>\s*\.sp-detail\s*\{[\s\S]*?overflow-y:\s*auto/);
  });

  test("SpecsView resets detail pane scrollTop to 0 when selecting a different card", async () => {
    ui.store.me.value = ADMIN;
    setHash("#/specs?directory=%2Fsrv%2Fdemo");
    const mkChange = (id, title) => ({
      id,
      title,
      relPath: `openspec/changes/${id}`,
      tasks: { done: 0, total: 1, percent: 0 },
      validation: { ok: true, errorsCount: 0, warningsCount: 0, errors: [], warnings: [] },
      specCount: 0,
      drift: null,
      archiveReady: false,
    });
    const mkDetail = (id, title) => ({
      ok: true,
      id,
      archived: false,
      directory: "/srv/demo",
      relPath: `openspec/changes/${id}`,
      title,
      tasks: { done: 0, total: 1, percent: 0, sections: [], items: [] },
      tasksSha256: "a".repeat(64),
      specDeltas: [],
      validation: { ok: true, errors: [], warnings: [] },
      archiveReady: false,
      archiveBlockers: [],
    });
    const mockApi = {
      specsList: async () => ({
        directory: "/srv/demo",
        projectName: "demo",
        hasOpenspec: true,
        hasBeads: false,
        isGit: true,
        changes: [mkChange("c1", "First Change"), mkChange("c2", "Second Change")],
        specs: [],
        archive: [],
        summary: { active: 2, specs: 0, archived: 0, doneTasks: 0, totalTasks: 2, errorChanges: 0, readyToArchive: 0 },
        warnings: [],
      }),
      specChange: async (id) => mkDetail(id, id === "c1" ? "First Change" : "Second Change"),
    };

    const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
    const pane = await t$.waitFor(() => $(root, "section.sp-detail"));
    pane.scrollTop = 420;
    const secondBtn = byText(root, "button.sp-card", "Second Change");
    assert.ok(secondBtn);
    t$.click(secondBtn);
    await t$.waitFor(() => /Second Change/.test($(root, ".sp-detail-title")?.textContent ?? ""));
    assert.equal($(root, "section.sp-detail").scrollTop, 0);
  });
});

// =============================================================================
// BUG-464: Race conditions in SpecsView, GitView, and WorktreesView
// =============================================================================
describe("BUG-464: stale API responses never overwrite active project", () => {
  test("SpecsView ignores slow /api/specs response from project A after switching to project B", async () => {
    ui.store.me.value = ADMIN;
    const reqA = deferred();
    const reqB = deferred();
    const mockApi = {
      specsList: (dir) => (dir === "/srv/proj-a" ? reqA.promise : reqB.promise),
      specChange: async (id, dir) => ({
        ok: true,
        id,
        archived: false,
        directory: dir,
        relPath: `openspec/changes/${id}`,
        title: `Detail ${id}`,
        tasks: { done: 0, total: 0, percent: 0, sections: [], items: [] },
        specDeltas: [],
        validation: { ok: true, errors: [], warnings: [] },
        archiveReady: false,
        archiveBlockers: [],
      }),
    };

    setHash("#/specs?directory=%2Fsrv%2Fproj-a");
    const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
    await t$.flush();

    // Switch to project B before A resolves
    t$.act(() => setHash("#/specs?directory=%2Fsrv%2Fproj-b"));
    await t$.flush();

    // Project B responds first (no openspec)
    reqB.resolve({
      directory: "/srv/proj-b",
      projectName: "proj-b",
      hasOpenspec: false,
      hasBeads: false,
      isGit: false,
      changes: [],
      specs: [],
      archive: [],
      summary: { active: 0, specs: 0, archived: 0, doneTasks: 0, totalTasks: 0, errorChanges: 0, readyToArchive: 0 },
      warnings: [],
    });
    await t$.waitFor(() => $(root, '[data-state="no-openspec"]') != null);
    assert.match($(root, "h1").textContent, /proj-b/);

    // Now stale Project A response arrives late — MUST be discarded
    reqA.resolve({
      directory: "/srv/proj-a",
      projectName: "proj-a",
      hasOpenspec: true,
      hasBeads: false,
      isGit: true,
      changes: [
        {
          id: "stale-a",
          title: "Stale Change From A",
          relPath: "openspec/changes/stale-a",
          tasks: { done: 0, total: 1, percent: 0 },
          validation: { ok: true, errorsCount: 0, warningsCount: 0, errors: [], warnings: [] },
          specCount: 0,
          drift: null,
          archiveReady: false,
        },
      ],
      specs: [],
      archive: [],
      summary: { active: 1, specs: 0, archived: 0, doneTasks: 0, totalTasks: 1, errorChanges: 0, readyToArchive: 0 },
      warnings: [],
    });
    await t$.flush();
    await new Promise((r) => setTimeout(r, 20));

    assert.match($(root, "h1").textContent, /proj-b/);
    assert.equal(root.textContent.includes("Stale Change From A"), false, "stale response A must not overwrite B");
    assert.ok($(root, '[data-state="no-openspec"]'));
  });

  test("GitView ignores slow /api/git/status response from repo A after switching to non-git directory B", async () => {
    ui.store.me.value = ADMIN;
    const reqA = deferred();
    const reqB = deferred();
    const client = {
      getGitSettings: async () => ({ preselect: "modified" }),
      gitStatus: (where) => (where.directory === "/srv/repo-a" ? reqA.promise : reqB.promise),
      gitBranches: async () => ({ repo: false }),
    };

    setHash("#/git?directory=%2Fsrv%2Frepo-a");
    const { root } = t$.mount(ui.GitView, { client });
    await t$.flush();

    // Switch to non-git directory B before repo A resolves
    t$.act(() => setHash("#/git?directory=%2Fsrv%2Fhome-b"));
    await t$.flush();

    reqB.resolve({ repo: false, name: "home-b" });
    await t$.waitFor(() => /Папка не под git/.test(root.textContent));

    // Late response from repo A with changed files must be ignored
    reqA.resolve({
      repo: true,
      root: "/srv/repo-a",
      name: "repo-a",
      branch: "master",
      detached: false,
      files: [{ path: "secret-from-a.js", status: "M", additions: 10, deletions: 2 }],
      pushAllowed: true,
    });
    await t$.flush();
    await new Promise((r) => setTimeout(r, 20));

    assert.match(root.textContent, /Папка не под git/);
    assert.equal(root.textContent.includes("secret-from-a.js"), false, "stale repo A files must not appear under B");
  });

  test("WorktreesView ignores slow /api/worktrees response from repo A after switching to repo B", async () => {
    ui.store.me.value = ADMIN;
    const reqA = deferred();
    const reqB = deferred();
    installFetch([
      {
        method: "GET",
        path: "/teleharness/api/worktrees",
        reply: (c) => (c.query.directory === "/srv/repo-a" ? reqA.promise : reqB.promise),
      },
      { method: "GET", path: "/teleharness/api/me/worktrees", reply: () => ({ mergeMethod: "squash", testTimeoutMin: 10 }) },
    ]);

    setHash("#/worktrees?directory=%2Fsrv%2Frepo-a");
    const { root } = t$.mount(ui.WorktreesView, {});
    await t$.flush();

    t$.act(() => setHash("#/worktrees?directory=%2Fsrv%2Frepo-b"));
    await t$.flush();

    reqB.resolve({ repo: false, name: "repo-b", items: [], branches: [] });
    await t$.waitFor(() => /Папка не под git/.test(root.textContent));

    reqA.resolve({
      repo: true,
      name: "repo-a",
      items: [{ id: "wt_stale", kind: "chat", title: "Stale WT A", branch: "feat/a", base: "main", state: "ready", ahead: 1, behind: 0, filesCount: 1, size: 100, overlaps: [] }],
      branches: [],
      limits: { max: 20 },
    });
    await t$.flush();
    await new Promise((r) => setTimeout(r, 20));

    assert.match(root.textContent, /Папка не под git/);
    assert.equal(root.textContent.includes("Stale WT A"), false);
  });
});

// =============================================================================
// BUG-465: WorktreesView Retry on error & non-contradictory non-git UI
// =============================================================================
describe("BUG-465: WorktreesView error Retry and non-git empty state", () => {
  test("WorktreesView shows localized error + working Retry button on HTTP 500 and recovers on retry", async () => {
    ui.store.me.value = ADMIN;
    let attempt = 0;
    installFetch([
      {
        method: "GET",
        path: "/teleharness/api/worktrees",
        reply: () => {
          attempt += 1;
          if (attempt === 1) return { status: 500, body: { error: "simulated worktrees 500" } };
          return { repo: true, name: "demo", items: [], branches: [], limits: { max: 20 } };
        },
      },
      { method: "GET", path: "/teleharness/api/me/worktrees", reply: () => ({ mergeMethod: "squash", testTimeoutMin: 10 }) },
    ]);

    setHash("#/worktrees?directory=%2Fsrv%2Fdemo");
    const { root } = t$.mount(ui.WorktreesView, {});
    const alert = await t$.waitFor(() => $(root, '[role="alert"]'));
    assert.equal(alert.textContent.includes("simulated worktrees 500"), false, "raw 500 error string must not leak");
    assert.match(alert.textContent, /Не удалось загрузить/);
    assert.equal(root.textContent.includes("0 из 20"), false);

    const retryBtn = byText(alert, "button", "Повторить");
    assert.ok(retryBtn, "Retry button must be present on error");
    t$.click(retryBtn);

    await t$.waitFor(() => /Рабочих копий пока нет/.test(root.textContent));
    assert.equal(attempt, 2);
    assert.equal($(root, '[role="alert"]'), null);
  });

  test("WorktreesView for non-git or nonexistent directory renders single non-git message without '0 из 20' or contradictory empty hint", async () => {
    ui.store.me.value = ADMIN;
    installFetch([
      {
        method: "GET",
        path: "/teleharness/api/worktrees",
        reply: () => ({ repo: false, items: [], branches: [] }),
      },
      { method: "GET", path: "/teleharness/api/me/worktrees", reply: () => ({ mergeMethod: "squash", testTimeoutMin: 10 }) },
    ]);

    setHash("#/worktrees?directory=%2Fnonexistent%2Fpath");
    const { root } = t$.mount(ui.WorktreesView, {});
    await t$.waitFor(() => /Папка не под git — рабочих копий нет/.test(root.textContent));

    assert.equal(root.textContent.includes("Включите «Отдельная копия»"), false, "must not show contradictory empty-worktrees hint");
    assert.equal(root.textContent.includes("0 из 20"), false, "must not show bogus 0 из 20 counter");
    assert.equal(root.textContent.includes("Настройки"), false, "must not show git repo settings for non-git dir");
  });
});

// =============================================================================
// BUG-483 (Git part): localized 404 / raw English API errors in git-client & GitView
// =============================================================================
describe("BUG-483 (Git): localized 404 and raw API error mapping", () => {
  test("gitErrorText maps 404, session not found, invalid directory, and raw 5xx errors into clean Russian copy", () => {
    const sess404 = ui.gitErrorText({ status: 404, body: { error: "session not found" } }, "Не удалось получить состояние git");
    assert.equal(sess404.includes("session not found"), false);
    assert.match(sess404, /Чат не найден/);

    const generic404 = ui.gitErrorText({ status: 404, body: { error: "not found" } }, "Не удалось получить состояние git");
    assert.equal(generic404.includes("not found"), false);
    assert.match(generic404, /не найдено на сервере/);

    const badDir = ui.gitErrorText({ status: 400, body: { error: "directory required" } }, "Не удалось получить состояние git");
    assert.equal(badDir.includes("directory required"), false);
    assert.match(badDir, /Папка не найдена/);

    const raw500 = ui.gitErrorText({ status: 500, body: { error: "Internal Server Error" } }, "Не удалось получить состояние git");
    assert.equal(raw500.includes("Internal Server Error"), false);
    assert.match(raw500, /500/);

    // Preserves localized Russian git errors (e.g. dirty worktree 409)
    const dirty409 = ui.gitErrorText({ status: 409, body: { error: "Есть незакоммиченные изменения (1)" } }, "Не удалось переключить ветку");
    assert.match(dirty409, /незакоммиченные изменения/);
  });

  test("GitView on #/git/ses_000000 (404 session not found) shows localized not-found card with back-to-chats button and no Retry", async () => {
    ui.store.me.value = ADMIN;
    const err404 = Object.assign(new Error("session not found"), { status: 404, body: { error: "session not found" } });
    const client = {
      getGitSettings: async () => ({ preselect: "modified" }),
      gitStatus: async () => { throw err404; },
    };

    const { root } = t$.mount(ui.GitView, { id: "ses_000000", client });
    const alert = await t$.waitFor(() => $(root, '[role="alert"]'));
    assert.equal(alert.textContent.includes("session not found"), false);
    assert.match(alert.textContent, /Чат не найден/);
    assert.equal(byText(alert, "button", "Повторить"), null, "permanent 404 must not show useless Retry button");
    assert.ok(byText(alert, "button", "К чатам"), "should provide navigation back to chats");
  });
});

// =============================================================================
// BUG-488: SpecsView resets search on project switch, distinguishes search-empty,
// and resets tab to active changes on #/specs?directory=<proj>&change=<activeId>
// =============================================================================
describe("BUG-488: SpecsView search reset, search-empty state, and change deep-link tab reset", () => {
  const mkProj = (directory, name, changes, archive = []) => ({
    directory,
    projectName: name,
    hasOpenspec: true,
    hasBeads: false,
    isGit: true,
    changes,
    specs: [],
    archive,
    summary: { active: changes.length, specs: 0, archived: archive.length, doneTasks: 0, totalTasks: 0, errorChanges: 0, readyToArchive: 0 },
    warnings: [],
  });
  const mkItem = (id, title) => ({
    id,
    title,
    relPath: `openspec/changes/${id}`,
    tasks: { done: 0, total: 1, percent: 0 },
    validation: { ok: true, errorsCount: 0, warningsCount: 0, errors: [], warnings: [] },
    specCount: 0,
    drift: null,
    archiveReady: false,
  });

  test("search resets when switching project, and active non-matching search shows 'Ничего не найдено' instead of 'Активных изменений нет'", async () => {
    ui.store.me.value = ADMIN;
    const projA = mkProj("/srv/proj-a", "proj-a", [mkItem("chat-model-binding", "Chat Model Binding")]);
    const projB = mkProj("/srv/proj-b", "proj-b", [mkItem("qa20-valid", "QA20 Valid Change"), mkItem("other-b", "Other B")]);
    const mockApi = {
      specsList: async (dir) => (dir === "/srv/proj-a" ? projA : projB),
      specChange: async (id, dir) => ({
        ok: true,
        id,
        archived: false,
        directory: dir,
        relPath: `openspec/changes/${id}`,
        title: id,
        tasks: { done: 0, total: 1, percent: 0, sections: [], items: [] },
        specDeltas: [],
        validation: { ok: true, errors: [], warnings: [] },
        archiveReady: false,
        archiveBlockers: [],
      }),
    };

    setHash("#/specs?directory=%2Fsrv%2Fproj-a");
    const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
    await t$.waitFor(() => /Chat Model Binding/.test(root.textContent));

    // Type non-matching search query -> must show search-not-found, NOT "Активных изменений нет"
    const searchInput = $(root, "input.sp-search");
    t$.typeInto(searchInput, "zzz-no-match");
    await t$.waitFor(() => $(root, '[data-empty-kind="search"]') != null);
    assert.match($(root, '[data-empty-kind="search"]').textContent, /Ничего не найдено по «zzz-no-match»/);
    assert.equal(root.textContent.includes("Активных изменений нет"), false);

    // Click "Сбросить поиск" -> restores list
    t$.click(byText(root, "button", "Сбросить поиск"));
    await t$.waitFor(() => /Chat Model Binding/.test(root.textContent));

    // Type search query "chat-model-binding" and switch to proj-b -> search MUST reset to ""
    t$.typeInto($(root, "input.sp-search"), "chat-model-binding");
    await t$.flush();
    t$.act(() => setHash("#/specs?directory=%2Fsrv%2Fproj-b"));
    await t$.waitFor(() => /QA20 Valid Change/.test(root.textContent));
    assert.equal($(root, "input.sp-search").value, "", "search input must reset on project switch");
    assert.equal($$(root, ".sp-card").length, 2);
  });

  test("navigating from tab=archive to #/specs?directory=<proj>&change=<activeId> without tab= resets tab to 'changes'", async () => {
    ui.store.me.value = ADMIN;
    const projA = mkProj("/srv/proj-a", "proj-a", [], [mkItem("2026-01-old", "Old Archived")]);
    const projB = mkProj("/srv/proj-b", "proj-b", [mkItem("qa20-valid", "QA20 Valid Change")], []);
    const mockApi = {
      specsList: async (dir) => (dir === "/srv/proj-a" ? projA : projB),
      specChange: async (id, dir, { archived } = {}) => ({
        ok: true,
        id,
        archived: Boolean(archived),
        directory: dir,
        relPath: `openspec/changes/${id}`,
        title: id === "qa20-valid" ? "QA20 Valid Change" : id,
        tasks: { done: 0, total: 1, percent: 0, sections: [], items: [] },
        specDeltas: [],
        validation: { ok: true, errors: [], warnings: [] },
        archiveReady: false,
        archiveBlockers: [],
      }),
    };

    setHash("#/specs?directory=%2Fsrv%2Fproj-a&tab=archive");
    const { root } = t$.mount(ui.SpecsView, { apiClient: mockApi });
    await t$.waitFor(() => /Old Archived/.test(root.textContent));
    const archiveTabBefore = byText(root, 'button[role="tab"]', "Архив");
    assert.equal(archiveTabBefore.getAttribute("aria-selected"), "true");

    // Navigate to proj-b active change without &tab=
    t$.act(() => setHash("#/specs?directory=%2Fsrv%2Fproj-b&change=qa20-valid"));
    await t$.waitFor(() => /QA20 Valid Change/.test($(root, ".sp-list")?.textContent ?? ""));

    const changesTab = byText(root, 'button[role="tab"]', "Изменения");
    const archiveTab = byText(root, 'button[role="tab"]', "Архив");
    assert.equal(changesTab.getAttribute("aria-selected"), "true", "active tab must switch to 'changes'");
    assert.equal(archiveTab.getAttribute("aria-selected"), "false");
    assert.match($(root, ".sp-detail-title")?.textContent ?? "", /QA20 Valid Change/);
  });
});

// =============================================================================
// BUG-492: Terminal cwd_not_directory fallbackDir + .term-quick-menu Escape
// =============================================================================
describe("BUG-492: Web Terminal cwd_not_directory fallbackDir and quick menu Escape", () => {
  test("lib/terminal.js returns status 400 code='cwd_not_directory' with fallbackDir for a file path", { skip: process.platform === "win32" }, () => {
    const filePath = path.join(TMP, "not-a-dir.txt");
    fs.writeFileSync(filePath, "hello");
    const homeDir = path.join(TMP, "home");
    fs.mkdirSync(homeDir, { recursive: true });
    const mgr = new TerminalManager({ env: { TELEHARNESS_TERMINAL: "1" }, homeDir });
    try {
      const res = mgr.create({ directory: filePath });
      assert.equal(res.ok, false);
      assert.equal(res.status, 400);
      assert.equal(res.code, "cwd_not_directory");
      assert.equal(res.fallbackDir, homeDir);
    } finally {
      mgr.shutdown();
    }
  });

  test("TerminalView offers fallbackDir ('Открыть в домашней папке') on code='cwd_not_directory' instead of Retry", async () => {
    ui.store.me.value = ADMIN;
    const createdDirs = [];
    installFetch([
      { method: "GET", path: "/teleharness/api/terminal/sessions", reply: () => ({ enabled: true, maxSessions: 4, defaultDir: "/home/admin", sessions: [] }) },
      {
        method: "POST",
        path: "/teleharness/api/terminal/sessions",
        reply: (c) => {
          createdDirs.push(c.body.directory);
          if (c.body.directory === "/etc/passwd") {
            return {
              status: 400,
              body: {
                code: "cwd_not_directory",
                error: "Путь не является папкой: /etc/passwd",
                fallbackDir: "/home/admin",
              },
            };
          }
          return { status: 201, body: { id: "term_home", cwd: c.body.directory, name: "admin", alive: true } };
        },
      },
      { method: "POST", path: "/teleharness/api/terminal/sessions/term_home/ticket", reply: () => ({ ticket: "tk1" }) },
    ]);

    globalThis.WebSocket = class MockWS {
      constructor() {
        this.readyState = 1;
        queueMicrotask(() => this.onopen?.());
      }
      send() {}
      close() { this.readyState = 3; }
    };

    setHash("#/terminal?directory=%2Fetc%2Fpasswd");
    const { root } = t$.mount(ui.TerminalView, {});
    const banner = await t$.waitFor(() => $(root, ".term-banner"));
    assert.match(banner.textContent, /Путь не является папкой/);
    assert.equal(byText(banner, "button", "Повторить"), null, "must not show useless Retry on cwd_not_directory");
    const openHomeBtn = byText(banner, "button", "Открыть в домашней папке");
    assert.ok(openHomeBtn, "must show 'Открыть в домашней папке' fallback button");

    t$.click(openHomeBtn);
    await t$.waitFor(() => createdDirs.includes("/home/admin"));
    assert.deepEqual(createdDirs, ["/etc/passwd", "/home/admin"]);
  });

  test("TerminalView closes .term-quick-menu on Escape and restores focus to trigger button", async () => {
    ui.store.me.value = ADMIN;
    installFetch([
      {
        method: "GET",
        path: "/teleharness/api/terminal/sessions",
        reply: () => ({
          enabled: true,
          maxSessions: 4,
          defaultDir: "/home/admin",
          sessions: [{ id: "term_1", cwd: "/home/admin", name: "admin", alive: true }],
        }),
      },
      { method: "POST", path: "/teleharness/api/terminal/sessions/term_1/ticket", reply: () => ({ ticket: "tk1" }) },
    ]);

    globalThis.WebSocket = class MockWS {
      constructor() {
        this.readyState = 1;
        queueMicrotask(() => this.onopen?.());
      }
      send() {}
      close() { this.readyState = 3; }
    };

    setHash("#/terminal");
    const { root } = t$.mount(ui.TerminalView, {});
    const trigger = await t$.waitFor(() => {
      const btn = $(root, '.term-quick-wrap > button[aria-haspopup="menu"]');
      return btn && !btn.disabled ? btn : null;
    });

    t$.click(trigger);
    await t$.waitFor(() => $(root, ".term-quick-menu") != null);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    // Focus a menuitem inside the dropdown, then press Escape
    const firstItem = $(root, ".term-quick-item");
    firstItem?.focus?.();
    t$.act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await t$.waitFor(() => $(root, ".term-quick-menu") == null);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, trigger, "Escape must restore focus to quick-commands trigger button");
  });
});

// =============================================================================
// BUG-495 (Git part): title tooltips on truncated .git-br-sub elements
// =============================================================================
describe("BUG-495 (Git): title tooltips on .git-br-sub elements", () => {
  test("GitView renders title attribute on local, remote, and worktree .git-br-sub elements", async () => {
    ui.store.me.value = ADMIN;
    const longLocal = "Implement a very long local branch commit subject that will definitely be truncated on desktop wide viewports";
    const longRemote = "Hotfix a very long remote branch commit subject that also gets truncated with ellipsis";
    const wtPath = "/srv/example/projects/app-worktree-feature";

    const client = {
      getGitSettings: async () => ({ preselect: "modified" }),
      gitStatus: async () => ({
        repo: true,
        root: "/srv/repo",
        name: "repo",
        branch: "main",
        detached: false,
        files: [],
        pushAllowed: true,
      }),
      gitBranches: async () => ({
        repo: true,
        root: "/srv/repo",
        current: "main",
        detached: false,
        canSwitch: true,
        canFetch: true,
        local: [{ name: "main", current: true, ahead: 0, behind: 0, subject: longLocal, checkedOutElsewhere: false }],
        remote: [{ name: "origin/hotfix", remote: "origin", shortName: "hotfix", subject: longRemote, hasLocal: false }],
        worktrees: [
          { path: "/srv/repo", label: "repo", branch: "main", detached: false, isMain: true, isCurrent: true },
          { path: wtPath, label: "wt-feat", branch: "feat/x", detached: false, isMain: false, isCurrent: false },
        ],
      }),
    };

    const { root } = t$.mount(ui.GitView, { directory: "/srv/repo", client });
    await t$.waitFor(() => $$(root, ".git-br-sub").length >= 3);

    const subs = $$(root, ".git-br-sub");
    const titles = subs.map((el) => el.getAttribute("title"));
    assert.ok(titles.includes(longLocal), "local .git-br-sub must have full subject title tooltip");
    assert.ok(titles.includes(longRemote), "remote .git-br-sub must have full subject title tooltip");
    assert.ok(titles.includes(wtPath), "worktree .git-br-sub must have full path title tooltip");
  });
});
