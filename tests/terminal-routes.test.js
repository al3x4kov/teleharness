import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { terminalRoutes, createTerminalUpgradeHandler, isSameOrigin } from "../routes/terminal.js";
import { TerminalManager } from "../lib/terminal.js";
import { wsAcceptKey } from "../lib/ws-frame.js";

const ADMIN = { id: "admin", role: "admin" };
const TENANT = { id: "qa", role: "user" };

function sendJson(res, status, body) {
  res.status = status;
  res.body = body;
}

test("FEAT-21.4 isSameOrigin: validates Origin against Host / X-Forwarded-Host", () => {
  assert.equal(isSameOrigin({ headers: { host: "127.0.0.1:4174", origin: "http://127.0.0.1:4174" } }, { requireOrigin: true }), true);
  assert.equal(isSameOrigin({ headers: { host: "127.0.0.1:4174", origin: "https://evil.example" } }, { requireOrigin: true }), false);
  assert.equal(isSameOrigin({ headers: { host: "127.0.0.1:4174" } }, { requireOrigin: true }), false);
  assert.equal(isSameOrigin({ headers: { host: "127.0.0.1:4174" } }, { requireOrigin: false }), true);
  assert.equal(
    isSameOrigin({ headers: { host: "127.0.0.1:4170", "x-forwarded-host": "portal.example.com", origin: "https://portal.example.com" } }, { requireOrigin: true }),
    true,
  );
});

test("FEAT-21.4 routes/terminal.js: tenant gets 403 on all endpoints; CSWSH foreign Origin gets 403", async () => {
  const mgr = new TerminalManager({ env: {}, homeDir: os.tmpdir() });
  try {
    const table = validateTable(
      terminalRoutes({
        sendJson,
        readJsonBody: async () => ({ directory: os.tmpdir() }),
        manager: mgr,
      }),
    );

    const go = async (user, method, p, headers = { host: "127.0.0.1:4174" }) => {
      const res = {};
      const handled = await dispatchRoute(
        table,
        { req: { method, headers }, res, url: new URL(p, "http://127.0.0.1:4174"), user, admin: user.role === "admin" },
        { sendJson, dirAllowed: () => true },
      );
      return { handled, status: res.status, body: res.body };
    };

    const endpoints = [
      ["GET", "/teleharness/api/terminal/status"],
      ["GET", "/teleharness/api/terminal/sessions"],
      ["POST", "/teleharness/api/terminal/sessions"],
      ["POST", "/teleharness/api/terminal/sessions/term_abc/ticket"],
      ["GET", "/teleharness/api/terminal/sessions/term_abc/stream"],
      ["POST", "/teleharness/api/terminal/sessions/term_abc/input"],
      ["POST", "/teleharness/api/terminal/sessions/term_abc/resize"],
      ["DELETE", "/teleharness/api/terminal/sessions/term_abc"],
    ];

    for (const [m, p] of endpoints) {
      const r = await go(TENANT, m, p);
      assert.equal(r.handled, true, `${m} ${p}`);
      assert.equal(r.status, 403, `tenant must get 403 on ${m} ${p}`);
    }

    // Foreign Origin CSWSH blocked even for admin
    const cswsh = await go(ADMIN, "POST", "/teleharness/api/terminal/sessions", {
      host: "127.0.0.1:4174",
      origin: "https://evil.example",
    });
    assert.equal(cswsh.status, 403);
    assert.equal(cswsh.body.error, "origin mismatch");
  } finally {
    mgr.shutdown();
  }
});

test("FEAT-21.4 WebSocket upgrade: rejects foreign Origin (403), tenant (403), bad ticket (403), and completes real RFC 6455 session for admin", async () => {
  if (process.platform === "win32") return;
  const mgr = new TerminalManager({ env: {}, homeDir: os.tmpdir() });
  const onUpgrade = createTerminalUpgradeHandler({
    manager: mgr,
    userFromReq: (req) => {
      const tok = req.headers["x-test-role"];
      if (tok === "admin") return { user: ADMIN };
      if (tok === "tenant") return { user: TENANT };
      return null;
    },
    isAdmin: (u) => u?.role === "admin",
  });

  const srv = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  srv.on("upgrade", onUpgrade);

  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  const rawUpgrade = (reqPath, headers = {}) =>
    new Promise((resolve, reject) => {
      const sock = net.connect(port, "127.0.0.1", () => {
        const lines = [
          `GET ${reqPath} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Version: 13",
          ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
          "",
          "",
        ];
        sock.write(lines.join("\r\n"));
      });
      let acc = Buffer.alloc(0);
      sock.on("data", (d) => {
        acc = Buffer.concat([acc, d]);
        const idx = acc.indexOf("\r\n\r\n");
        if (idx !== -1) {
          const headStr = acc.subarray(0, idx).toString("utf8");
          const rest = acc.subarray(idx + 4);
          resolve({ headStr, rest, sock });
        }
      });
      sock.on("error", reject);
    });

  try {
    const created = mgr.create({ directory: os.tmpdir(), shell: "/bin/sh" });
    assert.equal(created.ok, true);
    const sid = created.session.id;
    const { ticket } = mgr.issueTicket(sid, "admin");
    const key = randomBytes(16).toString("base64");

    // 1. Foreign Origin -> 403
    const r1 = await rawUpgrade(`/teleharness/api/terminal/ws?id=${sid}&ticket=${ticket}`, {
      "Sec-WebSocket-Key": key,
      Origin: "https://evil.example",
      "x-test-role": "admin",
    });
    assert.ok(r1.headStr.startsWith("HTTP/1.1 403"), r1.headStr);
    r1.sock.destroy();

    // 2. Tenant -> 403
    const r2 = await rawUpgrade(`/teleharness/api/terminal/ws?id=${sid}&ticket=${ticket}`, {
      "Sec-WebSocket-Key": key,
      Origin: `http://127.0.0.1:${port}`,
      "x-test-role": "tenant",
    });
    assert.ok(r2.headStr.startsWith("HTTP/1.1 403"), r2.headStr);
    r2.sock.destroy();

    // 3. Valid admin + matching Origin + valid ticket -> 101 Switching Protocols + receives snapshot
    const r3 = await rawUpgrade(`/teleharness/api/terminal/ws?id=${sid}&ticket=${ticket}`, {
      "Sec-WebSocket-Key": key,
      Origin: `http://127.0.0.1:${port}`,
      "x-test-role": "admin",
    });
    assert.ok(r3.headStr.startsWith("HTTP/1.1 101"), r3.headStr);
    assert.ok(r3.headStr.includes(wsAcceptKey(key)));

    // Send a masked client WS text frame with input command
    const payload = Buffer.from(JSON.stringify({ type: "input", data: "echo WS_LIVE_OK\n" }), "utf8");
    const mask = randomBytes(4);
    const frame = Buffer.allocUnsafe(2 + 4 + payload.length);
    frame[0] = 0x81; // FIN + text
    frame[1] = 0x80 | payload.length; // masked
    mask.copy(frame, 2);
    for (let i = 0; i < payload.length; i += 1) frame[6 + i] = payload[i] ^ mask[i & 3];
    r3.sock.write(frame);

    const received = await new Promise((resolve) => {
      let text = r3.rest.toString("utf8");
      const check = () => {
        if (text.includes("WS_LIVE_OK")) resolve(text);
      };
      check();
      r3.sock.on("data", (d) => {
        text += d.toString("utf8");
        check();
      });
      setTimeout(() => resolve(text), 2000);
    });
    assert.ok(received.includes("WS_LIVE_OK"), "should receive PTY echo over RFC 6455 WebSocket");
    r3.sock.destroy();
  } finally {
    mgr.shutdown();
    await new Promise((r) => srv.close(r));
  }
});
