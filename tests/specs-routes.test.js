// FEAT-21.1: L3 route tests for routes/specs.js (RBAC, dirAllowed, 409/422, admin-only Beads)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { specsRoutes } from "../routes/specs.js";

function makeHarness({ adminDir, tenantDir, busyDirs = new Set() }) {
  const ADMIN = { id: "admin", name: "Admin", role: "admin" };
  const ALICE = { id: "alice", name: "Alice", role: "user", directories: [tenantDir] };

  const dirAllowed = (user, dir) => {
    if (user.role === "admin") return true;
    const normD = path.resolve(dir);
    return (user.directories ?? []).some((root) => {
      const r = path.resolve(root);
      return normD === r || normD.startsWith(r + path.sep);
    });
  };

  let sent = null;
  const sendJson = (_res, status, body) => {
    sent = { status, body };
  };

  const table = validateTable(
    specsRoutes({
      sendJson,
      readJsonBody: async (req) => req._body ?? {},
      dirAllowed,
      projectDirs: async (user, admin) => (admin ? [adminDir] : user.directories ?? []),
      isDirBusy: (d) => busyDirs.has(path.resolve(d)),
      beadsOptions: () => ({ bdBin: "nonexistent-bd-binary-for-test" }),
    }),
  );

  const call = async (user, method, urlPath, body = null, headers = {}) => {
    sent = null;
    const url = new URL(urlPath, "http://127.0.0.1:4174");
    const req = { method, url: urlPath, headers, _body: body };
    const handled = await dispatchRoute(
      table,
      { req, res: {}, url, user, admin: user.role === "admin" },
      { sendJson, dirAllowed },
    );
    return { handled, ...(sent ?? { status: 0, body: null }) };
  };

  return { ADMIN, ALICE, call };
}

async function seedChange(root, id, { allDone = false } = {}) {
  const cdir = path.join(root, "openspec", "changes", id);
  await fs.mkdir(path.join(cdir, "specs", "feat"), { recursive: true });
  await fs.writeFile(path.join(cdir, "proposal.md"), `# ${id}\n\n## Out of Scope\n- None\n`, "utf8");
  await fs.writeFile(path.join(cdir, "tasks.md"), `# Tasks\n- [${allDone ? "x" : " "}] Task 1\n`, "utf8");
  await fs.writeFile(
    path.join(cdir, "specs", "feat", "spec.md"),
    `# Spec\n\n## ADDED Requirements\n\n### Requirement: R1\nSystem SHALL work.\n\n#### Scenario: S1\n- **GIVEN** a\n- **WHEN** b\n- **THEN** c\n`,
    "utf8",
  );
}

test("routes/specs.js: tenant isolation, malformed URI, optimistic 409, archive 422/200, admin-only beads", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "teleharness-specs-routes-"));
  const adminDir = path.join(root, "admin-repo");
  const tenantDir = path.join(root, "tenant-alice");
  await fs.mkdir(adminDir, { recursive: true });
  await fs.mkdir(tenantDir, { recursive: true });

  try {
    await seedChange(adminDir, "admin-feat");
    await seedChange(tenantDir, "alice-feat");
    await fs.mkdir(path.join(adminDir, ".beads"), { recursive: true });
    await fs.mkdir(path.join(tenantDir, ".beads"), { recursive: true });

    const busyDirs = new Set();
    const { ADMIN, ALICE, call } = makeHarness({ adminDir, tenantDir, busyDirs });
    const q = (d) => encodeURIComponent(d);

    // 1. GET /specs — dirAllowed & relative path check
    const rAdmin = await call(ADMIN, "GET", `/teleharness/api/specs?directory=${q(adminDir)}`);
    assert.equal(rAdmin.status, 200);
    assert.equal(rAdmin.body.changes[0].id, "admin-feat");

    const rTenantOwn = await call(ALICE, "GET", `/teleharness/api/specs?directory=${q(tenantDir)}`);
    assert.equal(rTenantOwn.status, 200);
    assert.equal(rTenantOwn.body.changes[0].id, "alice-feat");

    const rTenantForeign = await call(ALICE, "GET", `/teleharness/api/specs?directory=${q(adminDir)}`);
    assert.equal(rTenantForeign.status, 403);

    const rRel = await call(ADMIN, "GET", `/teleharness/api/specs?directory=relative/path`);
    assert.equal(rRel.status, 400);

    // 2. GET /specs/overview — tenant only sees own projects
    const ovAlice = await call(ALICE, "GET", "/teleharness/api/specs/overview");
    assert.equal(ovAlice.status, 200);
    assert.equal(ovAlice.body.changes.length, 1);
    assert.equal(ovAlice.body.changes[0].id, "alice-feat");

    // 3. GET /specs/change/:id — malformed URI must return 400 (never 500)
    const rBadPct = await call(ADMIN, "GET", `/teleharness/api/specs/change/%E0%A4%A?directory=${q(adminDir)}`);
    assert.equal(rBadPct.status, 400);

    const rDetail = await call(ADMIN, "GET", `/teleharness/api/specs/change/admin-feat?directory=${q(adminDir)}`);
    assert.equal(rDetail.status, 200);
    const sha = rDetail.body.tasksSha256;

    // 4. PATCH /specs/change/:id/tasks — toggle + 409 conflict
    const rPatch = await call(
      ADMIN,
      "PATCH",
      `/teleharness/api/specs/change/admin-feat/tasks?directory=${q(adminDir)}`,
      { line: 2, checked: true, sha256: sha },
    );
    assert.equal(rPatch.status, 200);
    assert.equal(rPatch.body.tasks.done, 1);

    const rConflict = await call(
      ADMIN,
      "PATCH",
      `/teleharness/api/specs/change/admin-feat/tasks?directory=${q(adminDir)}`,
      { line: 2, checked: false, sha256: sha }, // stale sha
    );
    assert.equal(rConflict.status, 409);
    assert.equal(rConflict.body.conflict, true);

    // 5. POST /specs/change/:id/archive — blocked when busy (422), succeeds when idle (200)
    busyDirs.add(path.resolve(adminDir));
    const rBusy = await call(ADMIN, "POST", `/teleharness/api/specs/change/admin-feat/archive?directory=${q(adminDir)}`, {});
    assert.equal(rBusy.status, 422);
    busyDirs.clear();

    const rArch = await call(ADMIN, "POST", `/teleharness/api/specs/change/admin-feat/archive?directory=${q(adminDir)}`, {});
    assert.equal(rArch.status, 200);
    assert.ok(rArch.body.archivedName.endsWith("-admin-feat"));

    // 6. POST /specs/init — empty dir succeeds for owner, 403 for tenant on foreign dir
    const emptyDir = path.join(root, "fresh-proj");
    await fs.mkdir(emptyDir, { recursive: true });
    const rInitTenant = await call(ALICE, "POST", `/teleharness/api/specs/init?directory=${q(emptyDir)}`, {});
    assert.equal(rInitTenant.status, 403);
    const rInitAdmin = await call(ADMIN, "POST", `/teleharness/api/specs/init?directory=${q(emptyDir)}`, {});
    assert.equal(rInitAdmin.status, 200);

    // 7. GET /beads — admin 200 (graceful cliAvailable: false), tenant ALWAYS 403
    const rBeadsAdmin = await call(ADMIN, "GET", `/teleharness/api/beads?directory=${q(adminDir)}`);
    assert.equal(rBeadsAdmin.status, 200);
    assert.equal(rBeadsAdmin.body.hasBeadsDir, true);
    assert.equal(rBeadsAdmin.body.cliAvailable, false);

    const rBeadsTenant = await call(ALICE, "GET", `/teleharness/api/beads?directory=${q(tenantDir)}`);
    assert.equal(rBeadsTenant.status, 403);
    assert.equal(rBeadsTenant.body.error, "admin only");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
