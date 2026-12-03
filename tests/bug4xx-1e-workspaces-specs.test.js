// Hotfix v2.24.5 Track 1E — focused regression tests for:
// BUG-403, BUG-410, BUG-413, BUG-435, BUG-436, BUG-437, BUG-438, BUG-441, BUG-467, BUG-486, BUG-487
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { Worktrees, WorktreeStore } from "../lib/worktrees.js";
import { worktreeRoutes } from "../routes/worktrees.js";
import { specsRoutes } from "../routes/specs.js";
import { workspaceRoutes } from "../routes/workspaces.js";
import { fileRoutes } from "../routes/files.js";
import {
  WorkspaceRegistry,
  browseDirectory,
  canonicalDir,
  checkDirProblem,
  expandHomeDir,
} from "../lib/workspace-registry.js";
import { createDevServicesRadar } from "../lib/dev-services.js";
import { dirAllowed } from "../lib/auth.js";
import { dirProblem, dirProblemText, driveProblem, isUnderAny } from "../lib/paths.js";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { $, $$, byText, createHarness, loadUI } from "./components/helpers/load.mjs";
import { fetchCalls, installFetch } from "./components/helpers/dom.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug4xx-1e-"));
after(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {}
});

function mkDir(...parts) {
  const p = path.join(...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function initGitRepo(dir, files = { "README.md": "hello\n" }) {
  mkDir(dir);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q", "-b", "main");
  for (const [k, v] of Object.entries(files)) {
    const full = path.join(dir, k);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, v);
  }
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return dir;
}

function makeCallRoute(routes) {
  const table = validateTable(routes);
  return async (method, urlStr, { user, admin, body } = {}) => {
    const url = new URL(urlStr, "http://127.0.0.1");
    const res = {};
    const req = Readable.from([]);
    req.method = method;
    req.rawBody = body !== undefined ? JSON.stringify(body) : "";
    const matched = await dispatchRoute(
      table,
      { req, res, url, user, admin: Boolean(admin) },
      {
        sendJson: (r, status, data) => {
          r.status = status;
          r.data = data;
        },
        dirAllowed,
      },
    );
    assert.equal(matched, true, `Route not matched: ${method} ${url.pathname}`);
    return res;
  };
}

describe("BUG-403: worktree merge test log written via appendFileSync and returned by ?log=1", () => {
  it("writes test stdout/stderr to ops/<opId>.log and returns non-empty log via GET /worktrees/ops/:opId?log=1", async () => {
    const repo = initGitRepo(path.join(TMP, "bug403-repo"));
    const dataDir = mkDir(TMP, "bug403-data");
    const wt = new Worktrees({
      store: new WorktreeStore({ dir: dataDir, log: () => {} }),
      dataDir,
      log: () => {},
      emit: () => {},
      busy: () => false,
      author: () => ({ name: "Test", email: "test@example.com" }),
      statfs: () => ({ bavail: 1e9, bsize: 4096 }),
    });

    const item = await wt.create({
      owner: "admin",
      tenant: false,
      untrusted: false,
      sid: "ses_bug403",
      dir: repo,
      text: "add feature file",
      base: "main",
      carryDirty: false,
      deps: false,
      copyEnv: false,
    });

    fs.writeFileSync(path.join(item.path, "feat.txt"), "bug403\n");
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "add", "."], { cwd: item.path });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "feat"], { cwd: item.path });

    const mergeRes = await wt.merge(item, {
      method: "squash",
      testCmd: "echo bug403-stdout-line && echo bug403-stderr-line >&2",
    });
    assert.ok(mergeRes.opId, "merge should return opId");

    // Wait for async merge op to reach done
    const deadline = Date.now() + 10_000;
    let op = wt.op(mergeRes.opId);
    while (op && op.phase !== "done" && op.phase !== "failed" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
      op = wt.op(mergeRes.opId);
    }
    assert.equal(op.phase, "done", `merge failed: ${JSON.stringify(op)}`);
    assert.equal(op.test.exit, 0);

    const logFile = wt.logPath(op);
    assert.ok(logFile && fs.existsSync(logFile), "ops log file must be created on disk");
    const diskLog = fs.readFileSync(logFile, "utf8");
    assert.match(diskLog, /bug403-stdout-line/);
    assert.match(diskLog, /bug403-stderr-line/);

    // Verify route handler GET /teleharness/api/worktrees/ops/:opId?log=1
    const routes = worktreeRoutes({
      sendJson: (r, status, data) => { r.status = status; r.data = data; },
      readJsonBody: async (req) => JSON.parse(req.rawBody || "{}"),
      errLog: () => {},
      wt,
      dirAllowed,
      isUnderAny,
      chatDirOf: async () => repo,
      tenantDir: () => false,
      titleOf: () => "chat",
      tenantTestsOk: () => false,
      sessionPrompted: () => true,
      gitAuthor: () => ({ name: "Test", email: "test@example.com" }),
      review: () => null,
    });
    const call = makeCallRoute(routes);
    const adminUser = { id: "admin", role: "admin", directories: [] };
    const logRes = await call("GET", `/teleharness/api/worktrees/ops/${op.opId}?log=1`, { user: adminUser, admin: true });
    assert.equal(logRes.status, 200);
    assert.match(logRes.data.log, /bug403-stdout-line/);
    assert.match(logRes.data.log, /bug403-stderr-line/);
  });
});

describe("BUG-410: /api/specs/overview symlink deduplication & fork-free async scanning", () => {
  it("deduplicates symlinked repos via realpath and avoids blocking the Event Loop", async () => {
    const realRepo = initGitRepo(path.join(TMP, "bug410-real-repo"));
    const specFile = path.join(realRepo, "openspec", "specs", "dev-services", "spec.md");
    fs.mkdirSync(path.dirname(specFile), { recursive: true });
    fs.writeFileSync(specFile, "# Dev Services\n\n## Requirement: Radar\nThe system SHALL list services.\n\n### Scenario: Basic\nWorks.\n");
    const archProp = path.join(realRepo, "openspec", "changes", "archive", "2026-11-01-old-change", "proposal.md");
    fs.mkdirSync(path.dirname(archProp), { recursive: true });
    fs.writeFileSync(archProp, "# Old Change\n");

    const symRepo = path.join(TMP, "bug410-sym-repo");
    fs.symlinkSync(realRepo, symRepo);

    // Extra non-openspec dirs to exercise concurrency & fork-free git detection
    const extraDirs = [];
    for (let i = 0; i < 20; i += 1) {
      extraDirs.push(mkDir(TMP, `bug410-plain-${i}`));
    }

    const routes = specsRoutes({
      sendJson: (r, status, data) => { r.status = status; r.data = data; },
      readJsonBody: async () => ({}),
      dirAllowed,
      projectDirs: async () => [symRepo, realRepo, ...extraDirs],
    });
    const call = makeCallRoute(routes);
    const adminUser = { id: "admin", role: "admin", directories: [] };

    // Measure event loop lag while overview runs
    let maxLagMs = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick - 10;
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
    }, 10);

    const res = await call("GET", "/teleharness/api/specs/overview?refresh=1", { user: adminUser, admin: true });
    clearInterval(timer);

    assert.equal(res.status, 200);
    assert.equal(res.data.projects.length, 1, "symlink and real repo must deduplicate to 1 project");
    assert.equal(res.data.summary.projectsWithSpecs, 1);
    assert.equal(res.data.summary.specs, 1);
    assert.equal(res.data.summary.archived, 1);
    assert.equal(res.data.projects[0].directory, fs.realpathSync(realRepo));
    assert.equal(res.data.projects[0].isGit, true, "fork-free .git check must detect git repo");
    assert.ok(maxLagMs < 100, `Event loop lag too high: ${maxLagMs.toFixed(1)}ms`);

    // Filter by symlink path should still match canonical project
    const filtered = await call(
      "GET",
      `/teleharness/api/specs/overview?project=${encodeURIComponent(symRepo)}&kind=specs`,
      { user: adminUser, admin: true },
    );
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data.specs.length, 1);
  });
});

describe("BUG-436, BUG-437, BUG-438, BUG-467, BUG-486: WorkspaceRegistry, routes/workspaces, and /dircheck", () => {
  const adminUser = { id: "admin", role: "admin", directories: [] };
  const tenantRoot = mkDir(TMP, "tenant-467");
  const tenantSub = initGitRepo(path.join(tenantRoot, "my-app"));
  const outsideDir = mkDir(TMP, "outside-467");
  const tenantEscapeLink = path.join(tenantRoot, "escape-link");
  fs.symlinkSync(outsideDir, tenantEscapeLink);
  const tenantUser = { id: "tenant-1", role: "user", directories: [tenantRoot] };

  const regDir = mkDir(TMP, "ws-436-root");
  const realRepo = initGitRepo(path.join(regDir, "repo-a"));
  const symRepo = path.join(TMP, "ws-436-repo-link");
  fs.symlinkSync(realRepo, symRepo);
  const symRoot = path.join(TMP, "ws-436-root-link");
  fs.symlinkSync(regDir, symRoot);

  const etcLink = path.join(TMP, "etc-link-437");
  const sysTarget = process.platform === "win32" ? (process.env.SystemRoot || "C:\\Windows") : "/etc";
  fs.symlinkSync(sysTarget, etcLink, process.platform === "win32" ? "junction" : "dir");

  const plainFile = path.join(TMP, "plain-file-438.txt");
  fs.writeFileSync(plainFile, "not a directory");

  const regFile = path.join(TMP, "ws-reg-4xx.json");
  const registry = new WorkspaceRegistry({ file: regFile, dirProblem });

  const wsCall = makeCallRoute(
    workspaceRoutes({
      sendJson: (r, status, data) => { r.status = status; r.data = data; },
      readJsonBody: async (req) => JSON.parse(req.rawBody || "{}"),
      registry,
      dirAllowed,
      dirProblem,
      extraDirsFor: async () => ({ dirs: [], counts: new Map(), recentDir: null }),
      defaultBrowseDir: TMP,
    }),
  );

  const fileCall = makeCallRoute(
    fileRoutes({
      sendJson: (r, status, data) => { r.status = status; r.data = data; },
      dirProblem,
      driveProblem,
      dirProblemText,
      dirAllowed,
      homeDir: TMP,
      chatDir: TMP,
      defaultDir: () => TMP,
      fileRoots: () => [TMP],
      serveWorkspaceFile: () => {},
      workspaceFileExists: () => false,
      turnFiles: () => [],
      parseWindows: () => [],
      errLog: () => {},
    }),
  );

  it("BUG-436: symlink pin is canonicalized and deleted cleanly by canonical path (no zombie pin)", async () => {
    const add = await wsCall("POST", "/teleharness/api/workspaces/pins", {
      user: adminUser,
      admin: true,
      body: { directory: symRepo },
    });
    assert.equal(add.status, 200);
    const canonRepo = fs.realpathSync(realRepo);
    assert.deepEqual(add.data.pins, [canonRepo]);

    const list = await wsCall("GET", "/teleharness/api/workspaces", { user: adminUser, admin: true });
    assert.equal(list.status, 200);
    const found = list.data.projects.find((p) => p.directory === canonRepo);
    assert.ok(found && found.pinned === true);

    const del = await wsCall(
      "DELETE",
      `/teleharness/api/workspaces/pins?directory=${encodeURIComponent(canonRepo)}`,
      { user: adminUser, admin: true },
    );
    assert.equal(del.status, 200);
    assert.deepEqual(del.data.pins, []);

    // Legacy zombie pin saved as symlink path directly on disk is also deleted by canonical path
    registry.data.pinsByUser.admin = [symRepo];
    const delLegacy = registry.removePin("admin", canonRepo);
    assert.deepEqual(delLegacy.pins, []);

    // PUT /workspaces/config deduplicates real root + symlink root
    const cfg = await wsCall("PUT", "/teleharness/api/workspaces/config", {
      user: adminUser,
      admin: true,
      body: { roots: [{ path: regDir, maxDepth: 2 }, { path: symRoot, maxDepth: 2 }] },
    });
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.roots.length, 1);
    assert.equal(cfg.data.discoveredCount, 1);
  });

  it("BUG-437: symlink pointing to /etc is rejected in browse, config, pins, and dircheck", async () => {
    assert.equal(checkDirProblem(etcLink, dirProblem), "system");
    assert.equal(checkDirProblem(path.join(etcLink, "new-sub"), dirProblem), "system");

    const br = await wsCall(
      "GET",
      `/teleharness/api/workspaces/browse?path=${encodeURIComponent(etcLink)}`,
      { user: adminUser, admin: true },
    );
    assert.equal(br.status, 403);

    // Listing parent directory should hide etc-link
    const parentBr = await browseDirectory(TMP, { dirProblem });
    assert.equal(parentBr.ok, true);
    assert.equal(parentBr.entries.some((e) => e.name === "etc-link-437"), false);

    const cfg = await wsCall("PUT", "/teleharness/api/workspaces/config", {
      user: adminUser,
      admin: true,
      body: { roots: [{ path: etcLink, maxDepth: 2 }] },
    });
    assert.equal(cfg.status, 400);

    const pin = await wsCall("POST", "/teleharness/api/workspaces/pins", {
      user: adminUser,
      admin: true,
      body: { directory: etcLink },
    });
    assert.equal(pin.status, 400);

    const dc = await fileCall("GET", `/teleharness/api/dircheck?directory=${encodeURIComponent(etcLink)}`, {
      user: adminUser,
      admin: true,
    });
    assert.equal(dc.status, 400);
  });

  it("BUG-438: regular file is rejected as project directory in /dircheck and /workspaces/pins", async () => {
    const dc = await fileCall("GET", `/teleharness/api/dircheck?directory=${encodeURIComponent(plainFile)}`, {
      user: adminUser,
      admin: true,
    });
    assert.equal(dc.status, 400);
    assert.equal(dc.data.ok, false);
    assert.equal(dc.data.isDir, false);

    const pin = await wsCall("POST", "/teleharness/api/workspaces/pins", {
      user: adminUser,
      admin: true,
      body: { directory: plainFile },
    });
    assert.equal(pin.status, 400);

    // Non-existent path under a regular file (ENOTDIR) is also rejected
    const subOfFile = path.join(plainFile, "sub");
    const dcSub = await fileCall("GET", `/teleharness/api/dircheck?directory=${encodeURIComponent(subOfFile)}`, {
      user: adminUser,
      admin: true,
    });
    assert.equal(dcSub.status, 400);

    // Valid symlink directory returns canonical path
    const dcSym = await fileCall("GET", `/teleharness/api/dircheck?directory=${encodeURIComponent(symRepo)}`, {
      user: adminUser,
      admin: true,
    });
    assert.equal(dcSym.status, 200);
    assert.equal(dcSym.data.ok, true);
    assert.equal(dcSym.data.isDir, true);
    assert.equal(dcSym.data.canonical, fs.realpathSync(realRepo));
  });

  it("BUG-467: tenant can pin and list subfolders under user.directories with real dirAllowed, while symlink escape is 403", async () => {
    // Confirm real lib/auth.js dirAllowed uses exact match on tenantRoot
    assert.equal(dirAllowed(tenantUser, tenantRoot), true);
    assert.equal(dirAllowed(tenantUser, tenantSub), false);

    // Tenant CAN pin subfolder inside tenantRoot
    const okPin = await wsCall("POST", "/teleharness/api/workspaces/pins", {
      user: tenantUser,
      admin: false,
      body: { directory: tenantSub },
    });
    assert.equal(okPin.status, 200);

    const tList = await wsCall("GET", "/teleharness/api/workspaces", {
      user: tenantUser,
      admin: false,
    });
    assert.equal(tList.status, 200);
    const app = tList.data.projects.find((p) => p.directory === fs.realpathSync(tenantSub));
    assert.ok(app, "pinned tenant subfolder must appear in GET /workspaces");
    assert.equal(app.pinned, true);
    assert.equal(app.pathHint, "my-app");

    // Tenant CANNOT pin symlink inside tenantRoot escaping outside
    const escPin = await wsCall("POST", "/teleharness/api/workspaces/pins", {
      user: tenantUser,
      admin: false,
      body: { directory: tenantEscapeLink },
    });
    assert.equal(escPin.status, 403);

    // Tenant CANNOT pin directory outside tenantRoot
    const outPin = await wsCall("POST", "/teleharness/api/workspaces/pins", {
      user: tenantUser,
      admin: false,
      body: { directory: outsideDir },
    });
    assert.equal(outPin.status, 403);
  });

  it("BUG-486: leading ~/ expands to os.homedir() in workspace config & browse, while ~/../ is still rejected", async () => {
    assert.equal(expandHomeDir("~"), os.homedir());
    assert.equal(expandHomeDir("~/projects"), path.join(os.homedir(), "projects"));

    // ~/nonexistent-xyz expands to absolute homedir path -> 404 (not found), NOT 400 "Нужен абсолютный путь"
    const cfg = await wsCall("PUT", "/teleharness/api/workspaces/config", {
      user: adminUser,
      admin: true,
      body: { roots: [{ path: "~/nonexistent-bug486-dir-xyz", maxDepth: 2 }] },
    });
    assert.notEqual(cfg.status, 400, `tilde path must not fail with 400 not-absolute: ${JSON.stringify(cfg.data)}`);
    assert.equal(cfg.status, 404);

    // Parent hop after tilde is rejected with 400
    const badHop = await wsCall("PUT", "/teleharness/api/workspaces/config", {
      user: adminUser,
      admin: true,
      body: { roots: [{ path: "~/../etc", maxDepth: 2 }] },
    });
    assert.equal(badHop.status, 400);
  });

  it("BUG-413 (server): canonicalDir tracks symlink aliases and exposes them in WorkspaceRegistry.listForUser", async () => {
    const homeReal = mkDir(TMP, "restore", "C", "Users", "USER");
    const homeSym = path.join(TMP, "th-home-alias");
    fs.symlinkSync(homeReal, homeSym);

    // Simulate server.js workspaceSessionExtras canonicalizing raw symlink path before listForUser
    const resolved = canonicalDir(homeSym);
    assert.equal(resolved, fs.realpathSync(homeReal));

    const snap = await registry.listForUser(adminUser, {
      admin: true,
      dirAllowed,
      extraDirs: [resolved],
      sessionCounts: new Map([[resolved, 157]]),
    });
    const entry = snap.projects.find((p) => p.directory === resolved);
    assert.ok(entry);
    assert.equal(entry.isHome, true);
    assert.equal(entry.sessionCount, 157);
    assert.ok(Array.isArray(entry.aliases) && entry.aliases.includes(homeSym), `expected alias ${homeSym} in ${JSON.stringify(entry.aliases)}`);
  });
});

describe("BUG-441 & BUG-487: Dev Services Radar manifest ownership & dual-stack deduplication", () => {
  it("BUG-441: manifest port in project B does not hijack project A's live process or vanish from project B filter", async () => {
    const projA = mkDir(TMP, "dsv-441-proj-a");
    const projB = mkDir(TMP, "dsv-441-proj-b");
    await fsp.mkdir(path.join(projB, ".teleharness"), { recursive: true });
    await fsp.writeFile(
      path.join(projB, ".teleharness", "services.json"),
      JSON.stringify({
        services: [
          { name: "Hijack-Port-4170", port: 4170, kind: "service", stack: "node", description: "Should not hijack A" },
          { name: "Closed-Rust-Dbg", port: 59998, kind: "debugger", stack: "rust", debugger: "codelldb" },
        ],
      }),
    );

    const ssOut = 'LISTEN 0 128 127.0.0.1:4170 0.0.0.0:* users:(("node",pid=7777,fd=12))';
    const radar = createDevServicesRadar({
      hostAlias: "box",
      runSs: async () => ssOut,
      runDockerPs: async () => "",
      readProc: async () => ({ cwd: projA, exe: "/usr/bin/node", cmdline: "node server.js --port 4170" }),
    });

    const snapB = await radar.scan({
      projects: [{ directory: projA }, { directory: projB }],
      directory: projB,
      refresh: true,
    });
    assert.equal(snapB.items.length, 2, "Project B must see both of its manifest services");
    const b4170 = snapB.items.find((i) => i.port === 4170);
    assert.ok(b4170);
    assert.equal(b4170.name, "Hijack-Port-4170");
    assert.equal(b4170.status, "stopped");
    assert.equal(b4170.projectDir, projB);

    const snapA = await radar.scan({
      projects: [{ directory: projA }, { directory: projB }],
      directory: projA,
      refresh: false,
    });
    assert.equal(snapA.items.length, 1);
    assert.equal(snapA.items[0].name, "node", "Project A's live service metadata must NOT be overwritten by Project B's manifest");
    assert.equal(snapA.items[0].status, "running");
    assert.equal(snapA.items[0].projectDir, projA);
  });

  it("BUG-487: dual-stack IPv4 + IPv6 listener on same (pid, port) merges into one entry with unique id", async () => {
    const proj = mkDir(TMP, "dsv-487-proj");
    const ssOut = [
      'LISTEN 0 128 [::1]:42989 [::]:* users:(("node",pid=1016926,fd=19))',
      'LISTEN 0 128 127.0.0.1:42989 0.0.0.0:* users:(("node",pid=1016926,fd=20))',
    ].join("\n");

    const radar = createDevServicesRadar({
      hostAlias: "box",
      runSs: async () => ssOut,
      runDockerPs: async () => "",
      readProc: async () => ({ cwd: proj, exe: "/usr/bin/node", cmdline: "node dualstack.js" }),
    });

    const snap = await radar.scan({ projects: [{ directory: proj }], refresh: true });
    assert.equal(snap.items.length, 1, "dual-stack sockets for same pid+port must merge into 1 entry");
    assert.equal(snap.summary.total, 1);
    assert.equal(snap.summary.running, 1);
    assert.equal(snap.items[0].id, "proc:1016926:42989");
    assert.equal(snap.items[0].bind, "127.0.0.1");
    assert.deepEqual(snap.items[0].binds.slice().sort(), ["127.0.0.1", "::1"]);
  });
});

describe("UI L2 tests: BUG-413, BUG-435, BUG-436, BUG-438, BUG-487", () => {
  let ui, t$;
  before(async () => {
    ui = await loadUI({
      ProjectsView: "src/components/views/ProjectsView.jsx",
      AddProjectModal: "src/components/views/ProjectsView.jsx#AddProjectModal",
      ProjectView: "src/components/views/ProjectView.jsx",
      DevServicesCard: "src/components/DevServicesCard.jsx",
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

  const NOW = Date.now();
  const mkSes = (id, directory, title = id) => ({
    id,
    title,
    directory,
    time: { created: NOW, updated: NOW },
  });

  it("BUG-413 (UI): ProjectsView merges symlink & canonical sessions into one card and ProjectView resolves old symlink deeplink", async () => {
    const canonHome = "/srv/example/home/user";
    const symHome = "/srv/legacy-alias/home/user";
    const canonApp = "/srv/example/projects/app";
    const symApp = "/srv/legacy-alias/projects/app";

    ui.store.me.value = { id: "admin", role: "admin" };
    ui.store.sessions.value = [
      mkSes("s1", symHome, "Symlink Chat 1"),
      mkSes("s2", symHome, "Symlink Chat 2"),
      mkSes("s3", canonHome, "Canon Chat 3"),
      mkSes("s4", symApp, "App Chat via Symlink"),
    ];

    const wsPayload = {
      projects: [
        {
          directory: canonHome,
          aliases: [symHome],
          name: "Домашняя папка",
          isHome: true,
          displayLabel: "Домашняя папка",
          pathHint: canonHome,
          sessionCount: 3,
          pinned: false,
        },
        {
          directory: canonApp,
          aliases: [symApp],
          name: "teleharness-app",
          displayLabel: "teleharness-app",
          pathHint: canonApp,
          isGit: true,
          branch: "master",
          hasOpenspec: true,
          stacks: ["node"],
          sessionCount: 1,
          pinned: false,
        },
      ],
      roots: [],
    };

    installFetch([
      { method: "GET", path: "/teleharness/api/session", reply: () => ui.store.sessions.value },
      { method: "GET", path: "/teleharness/api/workspaces", reply: () => wsPayload },
    ]);

    const { root } = t$.mount(ui.ProjectsView);
    await t$.waitFor(() => $$(root, ".project-card").length === 2);

    const cards = $$(root, ".project-card");
    assert.equal(cards.length, 2, "must render exactly 2 merged cards (no symlink duplicates)");
    const homeCard = cards.find((c) => c.textContent.includes(canonHome));
    assert.ok(homeCard, "canonical home card must be present");
    assert.ok(homeCard.textContent.includes("Домашняя папка"));
    assert.match($(homeCard, ".set-value").textContent, /3 чата/);

    const appCard = cards.find((c) => c.textContent.includes(canonApp));
    assert.ok(appCard, "canonical app card must be present");
    assert.match($(appCard, ".set-value").textContent, /1 чат/);
    assert.ok(appCard.textContent.includes("master"));

    t$.cleanup();

    // Opening old deeplink #/project/<encoded-symHome> merges all 3 chats in ProjectView
    const pv = t$.mount(ui.ProjectView, {
      id: symHome,
      client: {
        workspaces: async () => wsPayload,
        gitBranches: async () => ({ repo: false }),
        devServices: async () => ({ items: [], summary: { total: 0, running: 0, stopped: 0, debuggers: 0 } }),
      },
    });
    await t$.waitFor(() => pv.root.textContent.includes("Canon Chat 3"));
    assert.ok(pv.root.textContent.includes("Symlink Chat 1"));
    assert.ok(pv.root.textContent.includes("Symlink Chat 2"));
    assert.ok(pv.root.textContent.includes("Canon Chat 3"));
    assert.ok(pv.root.textContent.includes(canonHome));
  });

  it("BUG-435 (UI): ProjectView shows remove/unpin button for server-pinned project even when localStorage is empty", async () => {
    const dir = "/tmp/server-pinned-only";
    ui.store.me.value = { id: "admin", role: "admin" };
    ui.store.userProjects.value = []; // empty localStorage
    const unpinned = [];

    const client = {
      workspaces: async () => ({
        projects: [{ directory: dir, name: "server-pinned-only", pinned: true, sessionCount: 0 }],
      }),
      workspaceRemovePin: async (d) => {
        unpinned.push(d);
        return { ok: true, pins: [] };
      },
      gitBranches: async () => ({ repo: false }),
      devServices: async () => ({ items: [], summary: { total: 0, running: 0, stopped: 0, debuggers: 0 } }),
    };

    const { root } = t$.mount(ui.ProjectView, { id: dir, client });
    const trashBtn = await t$.waitFor(() => $(root, 'button[aria-label="Убрать проект из списка"]'));
    assert.ok(trashBtn, "trash/unpin button must appear for server-pinned project with empty localStorage");

    t$.click(trashBtn);
    const confirmBtn = await t$.waitFor(() => $(document.body, ".modal-actions .btn-danger"));
    t$.click(confirmBtn);
    await t$.waitFor(() => unpinned.length === 1);
    assert.deepEqual(unpinned, [dir]);
  });

  it("BUG-436 & BUG-438 (UI): AddProjectModal rejects symlink duplicates via /dircheck canonical and rejects regular files", async () => {
    installFetch([
      {
        method: "GET",
        path: "/teleharness/api/dircheck",
        reply: (req) => {
          if (req.query.directory === "/tmp/repo-link") {
            return { ok: true, exists: true, isDir: true, canonical: "/tmp/repo-real" };
          }
          return {
            status: 400,
            body: { ok: false, exists: true, isDir: false, code: "not-directory", error: "указанный путь является файлом, а не папкой" },
          };
        },
      },
    ]);

    const created = [];
    t$.mount(ui.AddProjectModal, {
      projects: [{ directory: "/tmp/repo-real" }],
      onCreate: (d) => created.push(d),
      onClose: () => {},
    });

    const input = $(document.body, "input.modal-input");
    const createBtn = byText(document.body, ".modal-actions button", "Создать");

    // Symlink duplicate detected via canonical path returned by /dircheck
    t$.typeInto(input, "/tmp/repo-link");
    t$.click(createBtn);
    const dupErr = await t$.waitFor(() => $(document.body, ".modal-error"));
    assert.match(dupErr.textContent, /Эта папка уже есть в списке проектов/);
    assert.deepEqual(created, []);

    // Regular file rejected by /dircheck 400
    t$.typeInto(input, "/tmp/plain-file.txt");
    t$.click(createBtn);
    const fileErr = await t$.waitFor(() => $(document.body, ".modal-error"));
    assert.match(fileErr.textContent, /является файлом/);
    assert.deepEqual(created, []);
  });

  it("BUG-487 (UI): DevServicesCard renders deduplicated dual-stack service cleanly with binds tooltip", async () => {
    ui.store.me.value = { id: "admin", role: "admin" };
    const client = {
      devServices: async () => ({
        items: [
          {
            id: "proc:1016926:42989",
            status: "running",
            name: "dual-app",
            port: 42989,
            bind: "127.0.0.1",
            binds: ["127.0.0.1", "::1"],
            kind: "service",
            stack: "node",
            label: "Node.js",
          },
        ],
        summary: { total: 1, running: 1, stopped: 0, debuggers: 0 },
      }),
    };
    const { root } = t$.mount(ui.DevServicesCard, { directory: "/tmp/proj", client });
    const rows = await t$.waitFor(() => {
      const els = $$(root, ".dsv-row");
      return els.length === 1 ? els : null;
    });
    assert.equal(rows.length, 1);
    const portEl = $(rows[0], ".dsv-port");
    assert.equal(portEl.getAttribute("title"), "127.0.0.1, ::1");
  });
});
