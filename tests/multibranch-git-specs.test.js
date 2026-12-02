// FEAT-23.2: Unit & route tests for Multibranch Git (gitBranches, gitFetch, gitSwitch,
// dirty 409, checked_out_elsewhere 409, invalid branch 400, tenant RBAC 403 & path hiding)
// and Cross-Repo OpenSpec overview (20+ items, duplicate folder disambiguation, specs/archived, query filters).
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { openRepo, gitBranches, gitFetch, gitSwitch, GitError } from "../lib/git.js";
import { gitRoutes } from "../routes/git.js";
import { specsRoutes } from "../routes/specs.js";

const tmpRoots = [];
function makeTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

after(() => {
  for (const d of tmpRoots) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function gitExec(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "QA",
      GIT_AUTHOR_EMAIL: "qa@example.test",
      GIT_COMMITTER_NAME: "QA",
      GIT_COMMITTER_EMAIL: "qa@example.test",
      GIT_TERMINAL_PROMPT: "0",
    },
    encoding: "utf8",
  }).trim();
}

function createMultibranchFixture() {
  const base = makeTmp("th-mb-");
  const bareDir = path.join(base, "origin.git");
  const mainRepo = path.join(base, "repo-main");
  const wtDir = path.join(base, "repo-wt-auth");

  fs.mkdirSync(bareDir, { recursive: true });
  gitExec(bareDir, ["init", "--bare", "--initial-branch=main"]);

  fs.mkdirSync(mainRepo, { recursive: true });
  gitExec(mainRepo, ["init", "--initial-branch=main"]);
  gitExec(mainRepo, ["remote", "add", "origin", bareDir]);
  fs.writeFileSync(path.join(mainRepo, "Cargo.toml"), '[package]\nname = "demo"\nversion = "0.1.0"\n');
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# Demo\n");
  gitExec(mainRepo, ["add", "."]);
  gitExec(mainRepo, ["commit", "-m", "init: cargo crate"]);
  gitExec(mainRepo, ["push", "-u", "origin", "main"]);

  // Feature branch + manual git worktree
  gitExec(mainRepo, ["branch", "feat/auth-v2"]);
  gitExec(mainRepo, ["branch", "release/1.0"]);
  gitExec(mainRepo, ["worktree", "add", wtDir, "feat/auth-v2"]);

  // Second clone pushes a new remote-only branch to bare origin
  const peer = path.join(base, "peer");
  gitExec(base, ["clone", bareDir, peer]);
  gitExec(peer, ["checkout", "-b", "hotfix/panic"]);
  fs.writeFileSync(path.join(peer, "hotfix.txt"), "fix panic\n");
  gitExec(peer, ["add", "."]);
  gitExec(peer, ["commit", "-m", "fix: rust panic"]);
  gitExec(peer, ["push", "-u", "origin", "hotfix/panic"]);

  return { base, bareDir, mainRepo, wtDir };
}

function makeMockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    end(payload) { this.body = payload; },
  };
}

function makeReq(method, bodyObj = null) {
  const raw = bodyObj != null ? JSON.stringify(bodyObj) : "";
  const stream = Readable.from(raw ? [raw] : []);
  stream.method = method;
  stream.headers = { "content-type": "application/json" };
  return stream;
}

async function callRoute(routes, method, urlPath, { body = null, admin = true, user = { id: "u1", directories: [] } } = {}) {
  const url = new URL(`http://127.0.0.1${urlPath}`);
  const route = routes.find((r) => (r.method === method || r.method === "*") && (typeof r.path === "string" ? r.path === url.pathname : r.path.test(url.pathname)));
  assert.ok(route, `Route not found: ${method} ${url.pathname}`);
  const res = makeMockRes();
  const req = makeReq(method, body);
  await route.handler({ req, res, url, user, admin });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}

describe("FEAT-23.2: lib/git multibranch & routes/git RBAC", () => {
  it("lists local branches, remote tracking branches, and manual git worktrees", async () => {
    const { mainRepo, wtDir } = createMultibranchFixture();
    const repo = await openRepo(mainRepo);
    const info = await gitBranches(repo);
    assert.equal(info.repo, true);
    assert.equal(info.current, "main");
    assert.equal(info.detached, false);

    const names = info.local.map((b) => b.name);
    assert.ok(names.includes("main"));
    assert.ok(names.includes("feat/auth-v2"));
    assert.ok(names.includes("release/1.0"));

    const authBr = info.local.find((b) => b.name === "feat/auth-v2");
    assert.equal(authBr.checkedOutElsewhere, true);
    assert.equal(fs.realpathSync(authBr.worktreePath), fs.realpathSync(wtDir));

    assert.equal(info.worktrees.length, 2);
    assert.ok(info.worktrees.some((w) => w.isCurrent && w.branch === "main"));
    assert.ok(info.worktrees.some((w) => !w.isCurrent && w.branch === "feat/auth-v2"));
  });

  it("fetches new remote branch, switches safely, creates branch, and refuses dirty/worktree/invalid", async () => {
    const { mainRepo, wtDir } = createMultibranchFixture();
    const repo = await openRepo(mainRepo);

    // Fetch picks up origin/hotfix/panic
    const fetched = await gitFetch(repo);
    assert.equal(fetched.ok, true);
    assert.ok(fetched.remote.some((r) => r.name === "origin/hotfix/panic" && !r.hasLocal));

    // Negative: invalid branch name -> 400
    await assert.rejects(
      () => gitSwitch(repo, { branch: "--bad..name", create: true }),
      (err) => err instanceof GitError && err.status === 400 && err.extra?.kind === "invalid_branch",
    );

    // Negative: branch checked out in manual worktree -> 409 checked_out_elsewhere
    await assert.rejects(
      () => gitSwitch(repo, { branch: "feat/auth-v2" }),
      (err) => err instanceof GitError && err.status === 409 && err.extra?.kind === "checked_out_elsewhere" && fs.realpathSync(err.extra.worktreePath) === fs.realpathSync(wtDir),
    );

    // Positive: create branch from main
    const created = await gitSwitch(repo, { branch: "feat/live-qa", create: true, from: "main" });
    assert.equal(created.ok, true);
    assert.equal(created.branch, "feat/live-qa");
    assert.equal(created.created, true);

    // Positive: switch to remote-only branch origin/hotfix/panic
    const swRemote = await gitSwitch(repo, { branch: "origin/hotfix/panic" });
    assert.equal(swRemote.ok, true);
    assert.equal(swRemote.branch, "hotfix/panic");
    assert.ok(fs.existsSync(path.join(mainRepo, "hotfix.txt")));

    // Negative: dirty tracked file refuses switch with 409 dirty and preserves content
    const readmePath = path.join(mainRepo, "README.md");
    fs.writeFileSync(readmePath, "# Dirty edit\n");
    await assert.rejects(
      () => gitSwitch(repo, { branch: "main" }),
      (err) => err instanceof GitError && err.status === 409 && err.extra?.kind === "dirty",
    );
    assert.equal(fs.readFileSync(readmePath, "utf8"), "# Dirty edit\n");

    // Clean up and switch back to main
    gitExec(mainRepo, ["checkout", "--", "README.md"]);
    const swMain = await gitSwitch(repo, { branch: "main" });
    assert.equal(swMain.ok, true);
    assert.equal(swMain.branch, "main");
  });

  it("enforces RBAC on /api/git/branches, /fetch, /switch and strips host paths for tenants", async () => {
    const { mainRepo } = createMultibranchFixture();
    const routes = gitRoutes({
      sendJson: (res, status, data) => { res.statusCode = status; res.body = JSON.stringify(data); },
      readJsonBody: async (req) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const s = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
        return s ? JSON.parse(s) : {};
      },
      apiError: (res, err) => { res.statusCode = 500; res.body = JSON.stringify({ error: String(err) }); },
      errLog: () => {},
      dirAllowed: () => true,
      chatDirOf: async () => null,
      tenantDir: () => false,
      existingChatFolder: () => null,
      isUnderAny: () => true,
      bindingOf: async () => null,
      engineAllowed: () => true,
      tenantAgent: async () => null,
      getGitSettings: () => ({ pushAllowed: true, authorName: "QA", authorEmail: "qa@test", preselect: "modified", messageLang: "ru" }),
      setGitSettings: (_, p) => p,
      cleanGitSettings: (b) => b,
      suggest: {},
    });

    const q = `?directory=${encodeURIComponent(mainRepo)}`;

    // Tenant GET /branches: allowed, but no host paths and canSwitch/canFetch = false
    const tBr = await callRoute(routes, "GET", `/teleharness/api/git/branches${q}`, {
      admin: false,
      user: { id: "t1", directories: [mainRepo] },
    });
    assert.equal(tBr.status, 200);
    assert.equal(tBr.json.canSwitch, false);
    assert.equal(tBr.json.canFetch, false);
    assert.equal(tBr.json.root, null);
    for (const w of tBr.json.worktrees) {
      assert.equal(w.path, null);
      assert.ok(typeof w.label === "string" && w.label.length > 0);
    }
    for (const b of tBr.json.local) {
      assert.equal(b.worktreePath, null);
    }

    // Tenant POST /fetch and /switch -> 403
    const tFetch = await callRoute(routes, "POST", `/teleharness/api/git/fetch${q}`, { admin: false, user: { id: "t1", directories: [mainRepo] } });
    assert.equal(tFetch.status, 403);

    const tSwitch = await callRoute(routes, "POST", `/teleharness/api/git/switch${q}`, {
      admin: false,
      user: { id: "t1", directories: [mainRepo] },
      body: { branch: "release/1.0" },
    });
    assert.equal(tSwitch.status, 403);

    // Admin POST /switch -> 200
    const aSwitch = await callRoute(routes, "POST", `/teleharness/api/git/switch${q}`, {
      admin: true,
      user: { id: "admin", directories: [] },
      body: { branch: "release/1.0" },
    });
    assert.equal(aSwitch.status, 200);
    assert.equal(aSwitch.json.branch, "release/1.0");
  });
});

describe("FEAT-23.2: Cross-repo OpenSpec overview with 20+ items & disambiguation", () => {
  async function writeChange(dir, id, { title, done = 1, total = 2, broken = false } = {}) {
    const cDir = path.join(dir, "openspec", "changes", id);
    await fsp.mkdir(path.join(cDir, "specs", "core"), { recursive: true });
    await fsp.writeFile(
      path.join(cDir, "proposal.md"),
      broken
        ? "# Broken\n"
        : `# ${title}\n\n## Why\nBecause.\n\n## What Changes\n- Add feature.\n\n## Out of Scope\n- Nothing else.\n`,
    );
    const tasks = [];
    for (let i = 0; i < total; i++) {
      tasks.push(`- [${i < done ? "x" : " "}] Task ${i + 1}`);
    }
    await fsp.writeFile(path.join(cDir, "tasks.md"), `# Tasks\n\n## 1. Work\n${tasks.join("\n")}\n`);
    await fsp.writeFile(
      path.join(cDir, "specs", "core", "spec.md"),
      broken
        ? "Not valid delta spec\n"
        : `## ADDED Requirements\n\n### Requirement: ${title}\nThe system SHALL work.\n\n#### Scenario: Works\n- **WHEN** called\n- **THEN** ok\n`,
    );
  }

  async function writeCanonical(dir, specId, title) {
    const sDir = path.join(dir, "openspec", "specs", specId);
    await fsp.mkdir(sDir, { recursive: true });
    await fsp.writeFile(
      path.join(sDir, "spec.md"),
      `# ${title}\n\n### Requirement: ${title}\nThe system SHALL behave.\n\n#### Scenario: Basic\n- **WHEN** tested\n- **THEN** passes\n`,
    );
  }

  async function writeArchived(dir, archId, title) {
    const aDir = path.join(dir, "openspec", "changes", "archive", archId);
    await fsp.mkdir(aDir, { recursive: true });
    await fsp.writeFile(path.join(aDir, "proposal.md"), `# ${title}\n\n## Why\nDone.\n\n## What Changes\n- Shipped.\n`);
    await fsp.writeFile(path.join(aDir, "tasks.md"), `# Tasks\n\n- [x] Done\n`);
  }

  it("aggregates 20+ changes/specs/archives across duplicate-named repos and applies filters", async () => {
    const root = makeTmp("th-specs-ov-");
    const alphaApi = path.join(root, "alpha", "api");
    const betaApi = path.join(root, "beta", "api");
    await fsp.mkdir(alphaApi, { recursive: true });
    await fsp.mkdir(betaApi, { recursive: true });

    // Create 12 active changes in alpha/api (2 broken, 3 ready, 7 in-progress), 6 in beta/api
    for (let i = 1; i <= 12; i++) {
      await writeChange(alphaApi, `alpha-chg-${String(i).padStart(2, "0")}`, {
        title: `Alpha Feature ${i}`,
        done: i <= 3 ? 2 : 1,
        total: 2,
        broken: i >= 11,
      });
    }
    for (let i = 1; i <= 6; i++) {
      await writeChange(betaApi, `beta-chg-${String(i).padStart(2, "0")}`, {
        title: `Beta Feature ${i}`,
        done: i === 1 ? 2 : 0,
        total: 2,
        broken: false,
      });
    }
    await writeCanonical(alphaApi, "auth-rust", "Rust Auth");
    await writeCanonical(alphaApi, "billing", "Billing Engine");
    await writeCanonical(betaApi, "webhooks", "Webhooks API");
    await writeArchived(alphaApi, "2026-11-20-legacy-sync", "Legacy Sync");
    await writeArchived(betaApi, "2026-11-25-stripe-v1", "Stripe V1");

    const routes = specsRoutes({
      sendJson: (res, status, data) => { res.statusCode = status; res.body = JSON.stringify(data); },
      readJsonBody: async () => ({}),
      dirAllowed: () => true,
      projectDirs: async () => [alphaApi, betaApi],
    });

    const full = await callRoute(routes, "GET", "/teleharness/api/specs/overview", { admin: true });
    assert.equal(full.status, 200);
    assert.equal(full.json.projects.length, 2);
    assert.equal(full.json.changes.length, 18);
    assert.equal(full.json.specs.length, 3);
    assert.equal(full.json.archived.length, 2);

    const labels = full.json.projects.map((p) => p.displayLabel).sort();
    assert.deepEqual(labels, ["alpha / api", "beta / api"]);
    assert.ok(full.json.changes.some((c) => c.displayLabel === "alpha / api"));
    assert.ok(full.json.changes.some((c) => c.displayLabel === "beta / api"));
    assert.ok(full.json.specs.some((s) => s.id === "auth-rust" && s.displayLabel === "alpha / api"));
    assert.ok(full.json.archived.some((a) => a.slug === "legacy-sync" && a.displayLabel === "alpha / api"));

    // Filter by status=errors
    const errs = await callRoute(routes, "GET", "/teleharness/api/specs/overview?status=errors", { admin: true });
    assert.equal(errs.json.changes.length, 2);
    assert.ok(errs.json.changes.every((c) => c.validation.errorsCount > 0));

    // Filter by status=ready
    const ready = await callRoute(routes, "GET", "/teleharness/api/specs/overview?status=ready", { admin: true });
    assert.equal(ready.json.changes.length, 4); // 3 in alpha + 1 in beta
    assert.ok(ready.json.changes.every((c) => c.archiveReady));

    // Filter by project + kind=specs + q=rust
    const filtered = await callRoute(
      routes,
      "GET",
      `/teleharness/api/specs/overview?project=${encodeURIComponent(alphaApi)}&kind=specs&q=rust`,
      { admin: true },
    );
    assert.equal(filtered.json.changes.length, 0);
    assert.equal(filtered.json.archived.length, 0);
    assert.equal(filtered.json.specs.length, 1);
    assert.equal(filtered.json.specs[0].id, "auth-rust");
  });
});
