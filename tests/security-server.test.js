import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnPortal } from "./helpers/spawn-server.mjs";

const HOME = mkdtempSync(path.join(tmpdir(), "th-sec-srv-home-"));
const DATA = mkdtempSync(path.join(tmpdir(), "th-sec-srv-data-"));
const ADMIN_TOKEN = "x".repeat(20) + "-sec-srv-test-" + "9".repeat(24);

const upstreamSrv = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  req.resume();
  req.on("end", () => {
    if (url.pathname === "/session") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("[]");
    }
    if (url.pathname === "/event") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const t = setInterval(() => res.write(": ping\n\n"), 1000);
      req.on("close", () => clearInterval(t));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
});
await new Promise((r) => upstreamSrv.listen(0, "127.0.0.1", r));

const srv = await spawnPortal({
  upstream: `http://127.0.0.1:${upstreamSrv.address().port}`,
  env: {
    TELEHARNESS_HOME: HOME,
    TELEHARNESS_CHAT_DIR: HOME,
    TELEHARNESS_DATA_DIR: DATA,
    TELEHARNESS_ADMIN_TOKEN: ADMIN_TOKEN,
    TELEHARNESS_SKIP_ORPHAN_CLEANUP: "1",
  },
});

after(async () => {
  await srv.stop();
  upstreamSrv.close();
  rmSync(HOME, { recursive: true, force: true });
  rmSync(DATA, { recursive: true, force: true });
});

async function api(p, { method = "GET", token = ADMIN_TOKEN, body = undefined } = {}) {
  return fetch(`${srv.base}${p}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

test("FEAT-20.5 server e2e: healthz sandbox/audit, Codex 409 gate, 403 admin isolation, requests & network policy", async () => {
  // 1. healthz contains sandbox and audit fields
  const hz = await (await fetch(`${srv.base}/teleharness/api/healthz`)).json();
  assert.ok(hz.sandbox && typeof hz.sandbox.engine === "string");
  assert.ok(hz.audit && hz.audit.status === "ok");

  // 2. Create tenant
  const cr = await (await api("/teleharness/api/admin/users", { method: "POST", body: { name: "sectenant" } })).json();
  const uid = cr.user?.id ?? cr.id;
  const tok = cr.token;
  assert.ok(uid && tok);

  // 3. Codex gate closed -> PATCH engines with codex returns 409
  const gate409 = await api(`/teleharness/api/admin/users/${uid}`, { method: "PATCH", body: { engines: ["opencode", "codex"] } });
  assert.equal(gate409.status, 409);
  const gBody = await gate409.json();
  assert.ok(gBody.code && gBody.error);

  // 4. Tenant overview omits host details & includes journal notice
  const tOv = await (await api("/teleharness/api/security/overview", { token: tok })).json();
  assert.equal(tOv.role, "tenant");
  assert.equal(tOv.network.mode, "registries");
  assert.equal(tOv.journalNotice, "Администратор видит журнал действий агентов");
  assert.equal("engine" in tOv.sandbox, false);

  // 5. Tenant gets 403 on admin endpoints & other user's journal
  assert.equal((await api("/teleharness/api/admin/security/overview", { token: tok })).status, 403);
  assert.equal((await api("/teleharness/api/admin/security/journal", { token: tok })).status, 403);
  assert.equal((await api("/teleharness/api/security/journal?user=other", { token: tok })).status, 403);

  // 6. Tenant requests domain -> admin approves -> 409 on replay
  const reqRes = await api("/teleharness/api/security/requests", {
    method: "POST",
    token: tok,
    body: { domain: "api.example.com", reason: "need data" },
  });
  assert.equal(reqRes.status, 201);
  const reqId = (await reqRes.json()).request.id;

  const decOk = await api(`/teleharness/api/admin/security/requests/${reqId}/decide`, {
    method: "POST",
    body: { action: "allow_always", version: 1 },
  });
  assert.equal(decOk.status, 200);

  const decReplay = await api(`/teleharness/api/admin/security/requests/${reqId}/decide`, {
    method: "POST",
    body: { action: "deny", version: 1 },
  });
  assert.equal(decReplay.status, 409);

  // 7. Admin network validation rejects bad domains
  const badNet = await api(`/teleharness/api/admin/security/users/${uid}/network`, {
    method: "PUT",
    body: { mode: "custom", domains: ["https://github.com/x", "192.168.1.36", "*.com"] },
  });
  assert.equal(badNet.status, 400);

  // 8. Admin sandbox toggle persists
  const tog = await api("/teleharness/api/admin/security/admin-sandbox", { method: "PUT", body: { enabled: true } });
  assert.equal(tog.status, 200);
  const aOv = await (await api("/teleharness/api/admin/security/overview")).json();
  assert.equal(aOv.adminSandbox, true);
});
