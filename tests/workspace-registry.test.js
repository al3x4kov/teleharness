// FEAT-23.1: Unit + route tests for lib/workspace-registry.js and routes/workspaces.js.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import {
  WorkspaceRegistry,
  browseDirectory,
  disambiguateProjects,
  inspectProjectDir,
  scanWorkspaceRoots,
} from "../lib/workspace-registry.js";
import { workspaceRoutes } from "../routes/workspaces.js";
import { temporalRoutes } from "../routes/temporal.js";
import { DefinitionStore } from "../lib/temporal/definitions.js";
import { dirProblem, isUnderAny } from "../lib/paths.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "th-ws-reg-"));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function mkDir(...parts) {
  const full = path.join(...parts);
  fs.mkdirSync(full, { recursive: true });
  return full;
}

function mkGitRepo(dir, branch = "main") {
  mkDir(dir, ".git");
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  return dir;
}

function mkOpenspec(dir, changeIds = []) {
  mkDir(dir, "openspec", "changes");
  for (const id of changeIds) mkDir(dir, "openspec", "changes", id);
  mkDir(dir, "openspec", "changes", "archive", "old-one");
  return dir;
}

describe("FEAT-23.1 disambiguateProjects", () => {
  it("keeps unique basenames clean and disambiguates duplicate basenames with minimal parent suffix", () => {
    const out = disambiguateProjects([
      { directory: "/srv/work/alpha/api" },
      { directory: "/srv/work/beta/api" },
      { directory: "/srv/work/solo-app" },
    ]);
    assert.equal(out[0].displayLabel, "alpha / api");
    assert.equal(out[0].duplicateName, true);
    assert.equal(out[1].displayLabel, "beta / api");
    assert.equal(out[1].duplicateName, true);
    assert.equal(out[2].displayLabel, "solo-app");
    assert.equal(out[2].duplicateName, false);
  });

  it("expands deeper parent segments when immediate parent also collides", () => {
    const out = disambiguateProjects([
      { directory: "/srv/team-a/svc/api" },
      { directory: "/srv/team-b/svc/api" },
    ]);
    assert.equal(out[0].displayLabel, "team-a/svc / api");
    assert.equal(out[1].displayLabel, "team-b/svc / api");
  });
});

describe("FEAT-23.1 inspectProjectDir & scanWorkspaceRoots", () => {
  const root = mkDir(tmpRoot, "scan-root");
  const rustRepo = mkGitRepo(mkDir(root, "alpha", "api"), "feat/tokio");
  fs.writeFileSync(path.join(rustRepo, "Cargo.toml"), '[package]\nname = "api"\n');
  fs.writeFileSync(path.join(rustRepo, "compose.yaml"), "services: {}\n");

  const nodeSpecRepo = mkGitRepo(mkDir(root, "beta", "api"), "main");
  fs.writeFileSync(path.join(nodeSpecRepo, "package.json"), "{}");
  mkOpenspec(nodeSpecRepo, ["add-billing", "fix-auth"]);

  // Worktree repo with .git file pointing to gitdir
  const mainRepo = mkGitRepo(mkDir(root, "multi", "core"), "main");
  const wtGitDir = mkDir(mainRepo, ".git", "worktrees", "wt-rust");
  fs.writeFileSync(path.join(wtGitDir, "HEAD"), "ref: refs/heads/feat/wt-rust\n");
  const wtDir = mkDir(root, "multi", "core-wt");
  fs.writeFileSync(path.join(wtDir, ".git"), `gitdir: ${wtGitDir}\n`);

  // Ignored nested dir inside node_modules / target
  mkGitRepo(mkDir(nodeSpecRepo, "node_modules", "ignored-pkg"), "main");
  mkGitRepo(mkDir(rustRepo, "target", "ignored-rust"), "main");

  it("inspects git branch, worktree .git file, openspec count, and stack hints including rust", async () => {
    const mRust = await inspectProjectDir(rustRepo);
    assert.equal(mRust.isGit, true);
    assert.equal(mRust.isWorktree, false);
    assert.equal(mRust.branch, "feat/tokio");
    assert.deepEqual(mRust.stacks, ["rust", "docker"]);

    const mNode = await inspectProjectDir(nodeSpecRepo);
    assert.equal(mNode.hasOpenspec, true);
    assert.equal(mNode.openspecChanges, 2);
    assert.deepEqual(mNode.stacks, ["node"]);

    const mWt = await inspectProjectDir(wtDir);
    assert.equal(mWt.isGit, true);
    assert.equal(mWt.isWorktree, true);
    assert.equal(mWt.branch, "feat/wt-rust");
  });

  it("scans roots via BFS, skips node_modules/target, and discovers repos without chats", async () => {
    const scan = await scanWorkspaceRoots([{ path: root, maxDepth: 3 }]);
    const dirs = scan.projects.map((p) => p.directory);
    assert.ok(dirs.includes(rustRepo));
    assert.ok(dirs.includes(nodeSpecRepo));
    assert.ok(dirs.includes(mainRepo));
    assert.ok(dirs.includes(wtDir));
    assert.ok(!dirs.some((d) => d.includes("ignored-pkg") || d.includes("ignored-rust")));
  });

  it("browseDirectory lists subdirectories with git/openspec/rust hints and rejects ..", async () => {
    const bad = await browseDirectory(`${root}/../escape`);
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 400);

    const res = await browseDirectory(path.join(root, "alpha"));
    assert.equal(res.ok, true);
    assert.equal(res.parent, root);
    const apiEnt = res.entries.find((e) => e.name === "api");
    assert.ok(apiEnt);
    assert.equal(apiEnt.isGit, true);
    assert.ok(apiEnt.stacks.includes("rust"));
  });
});

describe("FEAT-23.1 WorkspaceRegistry + routes RBAC & Temporal integration", () => {
  const root = mkDir(tmpRoot, "reg-root");
  const aApi = mkGitRepo(mkDir(root, "alpha", "api"), "main");
  const bApi = mkGitRepo(mkDir(root, "beta", "api"), "develop");
  mkOpenspec(bApi, ["spec-1"]);
  const tenantDir = mkGitRepo(mkDir(tmpRoot, "tenant-home", "my-app"), "main");

  const regFile = path.join(tmpRoot, "workspace-registry.json");
  const registry = new WorkspaceRegistry({ file: regFile, dirProblem });

  const adminUser = { id: "admin", role: "admin", directories: [] };
  const tenantUser = { id: "u1", role: "user", directories: [path.join(tmpRoot, "tenant-home")] };
  const dirAllowed = (u, d) => u.role === "admin" || isUnderAny(d, u.directories ?? []);

  const routes = workspaceRoutes({
    sendJson: (res, status, data) => { res.status = status; res.data = data; },
    readJsonBody: async (req) => JSON.parse(req.rawBody),
    registry,
    dirAllowed,
    dirProblem,
    extraDirsFor: async () => ({ dirs: [], counts: new Map(), recentDir: null }),
    defaultBrowseDir: root,
  });

  async function callRoute(method, urlStr, { user, admin, body } = {}) {
    const url = new URL(urlStr, "http://127.0.0.1");
    const r = routes.find((x) => x.method === method && x.path === url.pathname);
    assert.ok(r, `route ${method} ${url.pathname} must exist`);
    if (r.scope === "admin" && !admin) return { status: 403, data: { error: "forbidden" } };
    const res = {};
    const req = Readable.from([]);
    req.rawBody = body !== undefined ? JSON.stringify(body) : "";
    await r.handler({ req, res, url, user, admin });
    return res;
  }

  it("enforces admin-only scope on config and browse (403 for tenant)", async () => {
    const r1 = await callRoute("GET", "/teleharness/api/workspaces/config", { user: tenantUser, admin: false });
    assert.equal(r1.status, 403);
    const r2 = await callRoute("PUT", "/teleharness/api/workspaces/config", { user: tenantUser, admin: false, body: { roots: [] } });
    assert.equal(r2.status, 403);
    const r3 = await callRoute("GET", `/teleharness/api/workspaces/browse?path=${encodeURIComponent(root)}`, { user: tenantUser, admin: false });
    assert.equal(r3.status, 403);
  });

  it("saves Workspace Roots, discovers repos with disambiguation, and persists pins", async () => {
    const put = await callRoute("PUT", "/teleharness/api/workspaces/config", {
      user: adminUser,
      admin: true,
      body: { roots: [{ path: root, maxDepth: 3, label: "Dev" }] },
    });
    assert.equal(put.status, 200);
    assert.equal(put.data.discoveredCount, 2);

    const pin = await callRoute("POST", "/teleharness/api/workspaces/pins", {
      user: adminUser,
      admin: true,
      body: { directory: bApi },
    });
    assert.equal(pin.status, 200);

    const list = await callRoute("GET", "/teleharness/api/workspaces", { user: adminUser, admin: true });
    assert.equal(list.status, 200);
    assert.equal(list.data.projects.length, 2);
    // Pinned beta/api comes first, and both duplicate names are disambiguated
    assert.equal(list.data.projects[0].directory, bApi);
    assert.equal(list.data.projects[0].pinned, true);
    assert.equal(list.data.projects[0].displayLabel, "beta / api");
    assert.equal(list.data.projects[0].openspecChanges, 1);
    assert.equal(list.data.projects[1].directory, aApi);
    assert.equal(list.data.projects[1].displayLabel, "alpha / api");

    // Tenant sees only own scope, never admin roots
    const tList = await callRoute("GET", "/teleharness/api/workspaces", { user: tenantUser, admin: false });
    assert.equal(tList.status, 200);
    assert.ok(tList.data.projects.every((p) => isUnderAny(p.directory, tenantUser.directories)));
    assert.ok(!tList.data.projects.some((p) => p.directory === aApi));

    // Tenant cannot pin outside its scope
    const badPin = await callRoute("POST", "/teleharness/api/workspaces/pins", {
      user: tenantUser,
      admin: false,
      body: { directory: aApi },
    });
    assert.equal(badPin.status, 403);

    // Reload from disk preserves roots and pins
    const reloaded = new WorkspaceRegistry({ file: regFile, dirProblem });
    assert.equal(reloaded.getConfig().roots.length, 1);
    assert.deepEqual(reloaded.getPins("admin"), [bApi]);
  });

  it("integrates with GET /teleharness/api/temporal/projects with disambiguated labels", async () => {
    const store = new DefinitionStore({ file: path.join(tmpRoot, "defs.json") });
    const tRoutes = temporalRoutes({
      sendJson: (res, status, data) => { res.status = status; res.data = data; },
      readJsonBody: async () => ({}),
      dirAllowed,
      engineAllowed: () => true,
      store,
      workspaceProjects: (user, opts) => registry.listForUser(user, { ...opts, dirAllowed }),
    });
    const projRoute = tRoutes.find((r) => r.method === "GET" && r.path === "/teleharness/api/temporal/projects");
    const res = {};
    await projRoute.handler({ res, url: new URL("http://x/teleharness/api/temporal/projects"), user: adminUser, admin: true });
    assert.equal(res.status, 200);
    assert.equal(res.data.projects.length, 2);
    assert.equal(res.data.projects[0].displayLabel, "beta / api");
    assert.equal(res.data.projects[1].displayLabel, "alpha / api");
    assert.equal(res.data.default, bApi);
  });

  it("tenant pathHint hides system root prefix outside allowed scope", async () => {
    const tList = await registry.listForUser(tenantUser, {
      admin: false,
      dirAllowed,
      extraDirs: [tenantDir],
    });
    const app = tList.projects.find((p) => p.directory === tenantDir);
    assert.ok(app);
    assert.equal(app.pathHint, "my-app");
  });
});
