// FEAT-21.5: L3 тесты маршрутов routes/systemd.js (RBAC 403 для тенанта, admin 200,
// инъекции → 400, self-protected → 403, read-only → 403, streamJournal dispatch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { systemdRoutes } from "../routes/systemd.js";
import { createSystemdManager } from "../lib/systemd.js";

const ADMIN = { id: "admin", role: "admin" };
const TENANT = { id: "qa", role: "user" };

function sendJson(res, status, body) {
  res.status = status;
  res.body = body;
}

test("FEAT-21.5 routes/systemd.js: тенант получает 403 на всех 6 эндпоинтах; admin получает корректные статусы и защиту", async () => {
  const execFile = async (cmd, args) => {
    if (cmd === "systemctl" && args[0] === "list-units" && args.includes("--failed")) {
      return { ok: true, code: 0, stdout: "[]", stderr: "" };
    }
    if (cmd === "systemctl" && args[0] === "list-units") {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify([{ unit: "teleharness-web.service", load: "loaded", active: "active", sub: "running", description: "Portal" }]),
        stderr: "",
      };
    }
    if (cmd === "systemctl" && args[0] === "list-timers") {
      return { ok: true, code: 0, stdout: "[]", stderr: "" };
    }
    if (cmd === "journalctl") {
      return { ok: true, code: 0, stdout: "2026-11-30T12:00:00+03:00 host teleharness[1]: ready\n", stderr: "" };
    }
    return { ok: true, code: 0, stdout: "", stderr: "" };
  };

  const manager = createSystemdManager({
    platform: "linux",
    hasSystemdDir: () => true,
    env: {},
    execFile,
  });

  const table = validateTable(
    systemdRoutes({
      sendJson,
      errLog: () => {},
      manager,
    }),
  );

  const go = async (user, method, p) => {
    const req = new EventEmitter();
    req.method = method;
    const res = new EventEmitter();
    res.writeHead = (s) => { res.status = s; };
    res.write = () => {};
    res.end = (c) => {
      if (c && !res.body) {
        try { res.body = JSON.parse(c); } catch { res.body = c; }
      }
      res.writableEnded = true;
    };
    const handled = await dispatchRoute(
      table,
      { req, res, url: new URL(p, "http://x"), user, admin: user.role === "admin" },
      { sendJson, dirAllowed: () => true },
    );
    return { handled, status: res.status, body: res.body };
  };

  const allEndpoints = [
    ["GET", "/teleharness/api/host/systemd/status"],
    ["GET", "/teleharness/api/host/systemd/units"],
    ["GET", "/teleharness/api/host/systemd/timers"],
    ["GET", "/teleharness/api/host/systemd/journal?unit=teleharness-web.service"],
    ["GET", "/teleharness/api/host/systemd/journal/stream?unit=teleharness-web.service"],
    ["POST", "/teleharness/api/host/systemd/units/teleharness-opencode.service/restart"],
  ];

  for (const [m, p] of allEndpoints) {
    const r = await go(TENANT, m, p);
    assert.equal(r.handled, true, `${m} ${p}`);
    assert.equal(r.status, 403, `tenant must get 403 on ${m} ${p}`);
    assert.deepEqual(r.body, { error: "admin only" });
  }

  // Admin happy paths
  const st = await go(ADMIN, "GET", "/teleharness/api/host/systemd/status");
  assert.equal(st.status, 200);
  assert.equal(st.body.available, true);
  assert.equal(st.body.readOnly, true);

  const units = await go(ADMIN, "GET", "/teleharness/api/host/systemd/units");
  assert.equal(units.status, 200);
  assert.equal(units.body.stack.length, 1);

  const timers = await go(ADMIN, "GET", "/teleharness/api/host/systemd/timers");
  assert.equal(timers.status, 200);
  assert.deepEqual(timers.body.timers, []);

  const journal = await go(ADMIN, "GET", "/teleharness/api/host/systemd/journal?unit=teleharness-web.service&since=1h");
  assert.equal(journal.status, 200);
  assert.equal(journal.body.journalAccess, "ok");
  assert.equal(journal.body.lines.length, 1);

  // Инъекция в query и path → 400 invalid_unit
  const injQ = await go(ADMIN, "GET", "/teleharness/api/host/systemd/journal?unit=teleharness-web.service;id");
  assert.equal(injQ.status, 400);
  assert.equal(injQ.body.code, "invalid_unit");

  const injStream = await go(ADMIN, "GET", "/teleharness/api/host/systemd/journal/stream?unit=-flag");
  assert.equal(injStream.status, 400);
  assert.equal(injStream.body.code, "invalid_unit");

  // Self-protected → 403 self_protected
  const selfProt = await go(ADMIN, "POST", "/teleharness/api/host/systemd/units/teleharness-web.service/restart");
  assert.equal(selfProt.status, 403);
  assert.equal(selfProt.body.code, "self_protected");

  // Не в allowlist (read-only) → 403 not_allowed
  const notAllowed = await go(ADMIN, "POST", "/teleharness/api/host/systemd/units/teleharness-opencode.service/restart");
  assert.equal(notAllowed.status, 403);
  assert.equal(notAllowed.body.code, "not_allowed");
});
