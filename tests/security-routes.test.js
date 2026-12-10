import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { createSecurityManager } from "../lib/security/index.js";
import { securityRoutes, handleInternalEgress } from "../routes/security.js";

function makeRes() {
  let status = 200;
  let headers = {};
  let body = "";
  return {
    writeHead(s, h = {}) { status = s; headers = h; },
    end(chunk = "") { body += chunk; },
    get result() {
      let json = null;
      try { json = JSON.parse(body); } catch {}
      return { status, headers, body, json };
    },
  };
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

test("FEAT-20.5 (Task 6.2): security routes enforce 403 admin isolation, 409 conflicts, tenant no-cmd journal, and internal egress secret", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-rt-"));
  try {
    const userSec = new Map([
      ["u-julia", { network: { mode: "registries", domains: [] }, adminSandbox: false }],
      ["u-admin", { network: { mode: "internet", domains: [] }, adminSandbox: false }],
    ]);
    const users = [
      { id: "u-admin", name: "admin", role: "admin", engines: ["opencode", "claude", "codex"] },
      { id: "u-julia", name: "julia", role: "user", engines: ["opencode", "claude"] },
    ];
    const sseUser = [];
    const sseAdmin = [];

    const sec = createSecurityManager({
      dataDir: path.join(dir, "data"),
      tenantHome: path.join(dir, "tenants"),
      egressSecret: "test-egress-secret-1234",
      getUser: (id) => users.find((u) => u.id === id) || null,
      listUsers: () => users,
      getUserSecurity: (id) => userSec.get(id) || { network: { mode: "registries", domains: [] }, adminSandbox: false },
      setUserSecurity: (id, patch) => {
        const cur = userSec.get(id) || { network: { mode: "registries", domains: [] }, adminSandbox: false };
        userSec.set(id, { ...cur, ...patch });
      },
      broadcastToUser: (uid, evt) => sseUser.push({ uid, evt: JSON.parse(evt) }),
      broadcastToAdmins: (evt) => sseAdmin.push(JSON.parse(evt)),
    });

    const table = validateTable(securityRoutes({
      sendJson,
      readJsonBody: async (req) => req._body ?? null,
      security: sec,
      getUser: (id) => users.find((u) => u.id === id) || null,
      setUserSecurity: (id, patch) => {
        const cur = userSec.get(id) || { network: { mode: "registries", domains: [] }, adminSandbox: false };
        userSec.set(id, { ...cur, ...patch });
      },
    }));

    async function call(method, urlStr, { user, admin = user.role === "admin", body = null } = {}) {
      const res = makeRes();
      const url = new URL(`http://127.0.0.1${urlStr}`);
      const req = { method, _body: body, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
      const handled = await dispatchRoute(table, { req, res, url, user, admin }, { sendJson, dirAllowed: () => true });
      assert.equal(handled, true, `unhandled route ${method} ${urlStr}`);
      return res.result;
    }

    const julia = users[1];
    const admin = users[0];

    // 1. ALL admin security routes return 403 to tenant!
    const adminEndpoints = [
      ["GET", "/teleharness/api/admin/security/overview"],
      ["GET", "/teleharness/api/admin/security/selftest"],
      ["POST", "/teleharness/api/admin/security/selftest"],
      ["GET", "/teleharness/api/admin/security/requests"],
      ["POST", "/teleharness/api/admin/security/requests/req_1/decide"],
      ["GET", "/teleharness/api/admin/security/users/u-julia/network"],
      ["PUT", "/teleharness/api/admin/security/users/u-julia/network"],
      ["GET", "/teleharness/api/admin/security/protected"],
      ["PUT", "/teleharness/api/admin/security/protected"],
      ["GET", "/teleharness/api/admin/security/journal"],
      ["GET", "/teleharness/api/admin/security/journal/export"],
      ["GET", "/teleharness/api/admin/security/codex-check"],
      ["POST", "/teleharness/api/admin/security/codex-check"],
      ["PUT", "/teleharness/api/admin/security/admin-sandbox"],
    ];
    for (const [m, p] of adminEndpoints) {
      const r = await call(m, p, { user: julia });
      assert.equal(r.status, 403, `expected 403 for tenant on ${m} ${p}, got ${r.status}`);
    }

    // 2. Tenant journal rejects ?user=other with 403 and strips cmd from own records
    sec.audit.record({ userId: "u-julia", kind: "command", target: "npm test", result: "ok", cmd: "echo secret_cmd" });
    const otherJ = await call("GET", "/teleharness/api/security/journal?user=natalia", { user: julia });
    assert.equal(otherJ.status, 403);
    const ownJ = await call("GET", "/teleharness/api/security/journal", { user: julia });
    assert.equal(ownJ.status, 200);
    assert.equal(ownJ.json.items.length, 1);
    assert.equal("cmd" in ownJ.json.items[0], false);

    // Admin sees cmd
    const admJ = await call("GET", "/teleharness/api/admin/security/journal?user=u-julia", { user: admin });
    assert.equal(admJ.status, 200);
    assert.equal(admJ.json.items[0].cmd, "echo secret_cmd");

    // 3. Tenant creates request -> admin decides allow_always -> updates user network + 409 on replay
    const cr = await call("POST", "/teleharness/api/security/requests", { user: julia, body: { domain: "huggingface.co", chatId: "c1", reason: "download weights" } });
    assert.equal(cr.status, 201);
    const reqId = cr.json.request.id;
    const decBadVer = await call("POST", `/teleharness/api/admin/security/requests/${reqId}/decide`, { user: admin, body: { action: "allow_always", version: 9 } });
    assert.equal(decBadVer.status, 409);
    const decOk = await call("POST", `/teleharness/api/admin/security/requests/${reqId}/decide`, { user: admin, body: { action: "allow_always", version: 1 } });
    assert.equal(decOk.status, 200);
    assert.ok(userSec.get("u-julia").network.domains.includes("huggingface.co"));

    // 4. Admin network validation rejects invalid domains with per-field errors
    const badNet = await call("PUT", "/teleharness/api/admin/security/users/u-julia/network", {
      user: admin,
      body: { mode: "custom", domains: ["https://github.com/x", "192.168.1.36", "*.com"] },
    });
    assert.equal(badNet.status, 400);
    assert.equal(badNet.json.fieldErrors.length, 3);

    // 5. Internal egress token & event endpoint (secret + SSE teleharness.security.blocked)
    const issued = sec.issueCommandEgress({ userId: "u-julia", userName: "julia", chatId: "c1", engineName: "claude" });
    assert.equal(issued.network, "proxy");

    // Wrong secret -> 401
    const resUnauth = makeRes();
    await handleInternalEgress(
      { method: "GET", headers: { "x-teleharness-egress-secret": "wrong" }, socket: { remoteAddress: "127.0.0.1" } },
      resUnauth,
      new URL(`http://127.0.0.1/internal/egress/${issued.egressToken}`),
      { security: sec, sendJson, readJsonBody: async () => null },
    );
    assert.equal(resUnauth.result.status, 401);

    // Valid secret -> returns policy
    const resPol = makeRes();
    await handleInternalEgress(
      { method: "GET", headers: { "x-teleharness-egress-secret": "test-egress-secret-1234" }, socket: { remoteAddress: "172.30.0.1" } },
      resPol,
      new URL(`http://127.0.0.1/internal/egress/${issued.egressToken}`),
      { security: sec, sendJson, readJsonBody: async () => null },
    );
    assert.equal(resPol.result.status, 200);
    assert.equal(resPol.result.json.userId, "u-julia");
    assert.ok(resPol.result.json.allowlist.includes("huggingface.co"));

    // Blocked egress event triggers SSE teleharness.security.blocked
    const resEv = makeRes();
    await handleInternalEgress(
      { method: "POST", headers: { "x-teleharness-egress-secret": "test-egress-secret-1234" }, socket: { remoteAddress: "172.30.0.1" } },
      resEv,
      new URL("http://127.0.0.1/internal/egress/event"),
      { security: sec, sendJson, readJsonBody: async () => ({ userId: "u-julia", chatId: "c1", host: "evil.example.com", result: "blocked", reason: "not-in-list" }) },
    );
    assert.equal(resEv.result.status, 200);
    assert.ok(sseUser.some((e) => e.uid === "u-julia" && e.evt.type === "teleharness.security.blocked" && e.evt.properties.host === "evil.example.com"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BUG-506 & BUG-507: failed selftest/probe marks sandbox unavailable; embedded egress proxy authorizes tokens end-to-end", async () => {
  const http = await import("node:http");
  const dir = mkdtempSync(path.join(tmpdir(), "th-sec-bug506-"));
  const dataDir = path.join(dir, "data");
  const tenantHome = path.join(dir, "tenants");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(tenantHome, { recursive: true });

  let failRun = true;
  const fakeEngine = {
    name: "macos-seatbelt",
    async run(cmd) {
      if (failRun) {
        return { ok: false, exitCode: 134, stdout: "", stderr: "", durationMs: 4, failure: null };
      }
      if (cmd.includes("TELEHARNESS_OK")) {
        return { ok: true, exitCode: 0, stdout: "TELEHARNESS_OK\n", stderr: "", durationMs: 5, failure: null };
      }
      return { ok: true, exitCode: 0, stdout: "OK\n", stderr: "", durationMs: 3, failure: null };
    },
    async probe() {
      const r = await this.run("echo TELEHARNESS_OK");
      if (!r.ok) return { ok: false, engine: "macos-seatbelt", code: "engine_broken", latencyMs: r.durationMs };
      return { ok: true, engine: "macos-seatbelt", latencyMs: r.durationMs };
    },
  };

  const sec = createSecurityManager({
    dataDir,
    tenantHome,
    platform: "darwin",
    embeddedEgress: true,
    sandboxEngine: fakeEngine,
  });

  try {
    // 1. Failing selftest (0/11) must flip healthSummary and overviewFor to unavailable (BUG-506)
    const stFail = await sec.selftest.run();
    assert.equal(stFail.ok, true);
    assert.equal(stFail.result.passed, 0);
    assert.equal(sec.healthSummary().sandbox.ok, false);
    assert.equal(sec.healthSummary().sandbox.error, "engine_broken");
    const ovFail = sec.overviewFor({ id: "u-admin", role: "admin" }, { admin: true });
    assert.equal(ovFail.sandbox.ok, false);
    assert.equal(ovFail.sandbox.status, "unavailable");

    // 2. Restarting SecurityManager with failed selftest.json on disk still reports unavailable
    const secReloaded = createSecurityManager({
      dataDir,
      tenantHome,
      platform: "darwin",
      embeddedEgress: false,
      sandboxEngine: fakeEngine,
    });
    assert.equal(secReloaded.healthSummary().sandbox.ok, false);
    assert.equal(secReloaded.healthSummary().sandbox.error, "engine_broken");

    // 3. Once engine is healthy, probeSandbox() recovers status to ok
    failRun = false;
    const p = await sec.probeSandbox();
    assert.equal(p.ok, true);
    assert.equal(sec.healthSummary().sandbox.ok, true);
    assert.equal(sec.healthSummary().sandbox.error, null);

    // 4. Embedded egress proxy starts on 127.0.0.1 and enforces token policy (BUG-507)
    const proxyUrl = await sec.ensureEgressProxy();
    assert.match(String(proxyUrl), /^http:\/\/127\.0\.0\.1:\d+$/);
    const u = new URL(proxyUrl);
    const tok = sec.egressTokens.issue({
      userId: "u-julia",
      policy: { mode: "custom", domains: ["pypi.org"] },
      ttl: 30_000,
    });
    const authHeader = "Basic " + Buffer.from(`u:${tok.token}`).toString("base64");
    const blockedRes = await new Promise((resolve, reject) => {
      const req = http.request({
        host: u.hostname,
        port: Number(u.port),
        method: "GET",
        path: "http://example.com/",
        headers: { Host: "example.com", "Proxy-Authorization": authHeader },
      }, (res) => {
        let body = "";
        res.on("data", (c) => { body += c.toString("utf8"); });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(blockedRes.status, 403);
    assert.match(blockedRes.body, /teleharness-egress:\s*blocked\s+not-in-list\s+example\.com/i);

    const internalRes = await new Promise((resolve, reject) => {
      const req = http.request({
        host: u.hostname,
        port: Number(u.port),
        method: "GET",
        path: "http://127.0.0.1:4190/teleharness/api/healthz",
        headers: { Host: "127.0.0.1:4190", "Proxy-Authorization": authHeader },
      }, (res) => {
        let body = "";
        res.on("data", (c) => { body += c.toString("utf8"); });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(internalRes.status, 403);
    assert.match(internalRes.body, /teleharness-egress:\s*blocked\s+internal/i);
  } finally {
    sec.close?.();
    rmSync(dir, { recursive: true, force: true });
  }
});
