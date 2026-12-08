// Тесты маршрутов routes/browser.js (admin-only RBAC, CSWSH Origin,
// one-time WS ticket, WebSocket upgrade, SSE+POST fallback, loopback bridge + токен).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserHub } from "../lib/browser-hub.js";
import { browserRoutes, createBrowserBridgeHandler, createBrowserUpgradeHandler } from "../routes/browser.js";
import { dispatchRoute, validateTable } from "../routes/router.js";

function fakeDriver() {
  return {
    async launch() {
      let connected = true;
      return {
        isConnected: () => connected,
        async newContext() {
          let url = "about:blank";
          return {
            async newPage() {
              return {
                url: () => url,
                title: async () => "Test Page",
                isClosed: () => false,
                on: () => {},
                async goto(u) { url = u; },
                async goBack() {},
                async reload() {},
                async setViewportSize() {},
                async screenshot() { return Buffer.from("PNG"); },
                async evaluate() { return { url, title: "Test Page", elements: [], textExcerpt: "ok" }; },
                mouse: { move: async () => {}, down: async () => {}, up: async () => {}, click: async () => {}, wheel: async () => {} },
                keyboard: { insertText: async () => {}, press: async () => {}, down: async () => {}, up: async () => {} },
                async close() {},
              };
            },
            async newCDPSession() {
              const listeners = new Map();
              return {
                on: (e, fn) => {
                  if (!listeners.has(e)) listeners.set(e, []);
                  listeners.get(e).push(fn);
                },
                async send(m) {
                  if (m === "Page.startScreencast") {
                    setImmediate(() => {
                      for (const fn of listeners.get("Page.screencastFrame") || []) {
                        fn({ data: Buffer.from("JPEGDATA").toString("base64"), sessionId: 1, metadata: { deviceWidth: 1280, deviceHeight: 800 } });
                      }
                    });
                  }
                  return {};
                },
                async detach() {},
              };
            },
            async storageState() { return { cookies: [], origins: [] }; },
            async close() {},
          };
        },
        async close() { connected = false; },
      };
    },
  };
}

function startTestServer(hub) {
  const sendJson = (res, status, data) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };
  const readJsonBody = (req) => new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve(null); }
    });
  });

  const table = validateTable(browserRoutes({ sendJson, readJsonBody, hub: () => hub }));
  const bridge = createBrowserBridgeHandler({ hub: () => hub, sendJson, readJsonBody });
  const authFromReq = (req) => {
    const role = req.headers["x-test-role"];
    if (!role) return null;
    return { user: { id: role === "admin" ? "admin" : "u_tenant", role } };
  };
  const isAdmin = (u) => u?.role === "admin";

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/teleharness/api/browser/bridge/")) {
      return bridge(req, res, url);
    }
    const auth = authFromReq(req);
    if (!auth) return sendJson(res, 401, { error: "unauthorized" });
    const handled = await dispatchRoute(
      table,
      { req, res, url, user: auth.user, admin: isAdmin(auth.user) },
      { sendJson, dirAllowed: () => true },
    );
    if (!handled) sendJson(res, 404, { error: "not found" });
  });

  server.on("upgrade", createBrowserUpgradeHandler({ hub: () => hub, userFromReq: authFromReq, isAdmin }));

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, port, base: `http://127.0.0.1:${port}` });
    });
  });
}

test("routes/browser: admin-only RBAC, CSWSH Origin, bridge token + XFF guard, SSE + POST input и WS ticket", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-broutes-"));
  const hub = new BrowserHub({ dataDir: tmp, driver: fakeDriver() });
  const { server, port, base } = await startTestServer(hub);
  try {
    // 1. Тенант получает 403 на все REST-маршруты
    const tStatus = await fetch(`${base}/teleharness/api/browser/status`, { headers: { "x-test-role": "user" } });
    assert.equal(tStatus.status, 403);
    const tCreate = await fetch(`${base}/teleharness/api/browser/sessions`, {
      method: "POST",
      headers: { "x-test-role": "user", "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(tCreate.status, 403);

    // 2. Админ с чужим Origin получает 403 (CSWSH)
    const badOrigin = await fetch(`${base}/teleharness/api/browser/sessions`, {
      method: "POST",
      headers: {
        "x-test-role": "admin",
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({}),
    });
    assert.equal(badOrigin.status, 403);

    // 3. Bridge без токена и с x-forwarded-for → 403
    const bNoTok = await fetch(`${base}/teleharness/api/browser/bridge/session`, { method: "POST" });
    assert.equal(bNoTok.status, 403);
    const bXff = await fetch(`${base}/teleharness/api/browser/bridge/session`, {
      method: "POST",
      headers: {
        "x-teleharness-browser-token": hub.getBridgeToken(),
        "x-forwarded-for": "1.2.3.4",
      },
    });
    assert.equal(bXff.status, 403);

    // 4. Bridge с валидным токеном создаёт сессию и исполняет инструмент
    const bCreate = await fetch(`${base}/teleharness/api/browser/bridge/session`, {
      method: "POST",
      headers: {
        "x-teleharness-browser-token": hub.getBridgeToken(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ chatSessionId: "chat-1", label: "mcp" }),
    });
    assert.equal(bCreate.status, 201);
    const sess = await bCreate.json();
    assert.ok(sess.id);

    const bExec = await fetch(`${base}/teleharness/api/browser/bridge/session/${sess.id}/exec`, {
      method: "POST",
      headers: {
        "x-teleharness-browser-token": hub.getBridgeToken(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ tool: "browser_navigate", args: { url: "https://example.org" } }),
    });
    assert.equal(bExec.status, 200);

    // 5. SSE fallback отдаёт meta + frame, а POST /input принимает клик
    const sseCtrl = new AbortController();
    const sseRes = await fetch(`${base}/teleharness/api/browser/sessions/${sess.id}/stream?mode=preview`, {
      headers: { "x-test-role": "admin" },
      signal: sseCtrl.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    let buf = "";
    for (let i = 0; i < 6 && !buf.includes('"type":"frame"'); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += Buffer.from(value).toString("utf8");
    }
    sseCtrl.abort();
    assert.ok(buf.includes('"type":"meta"'), "SSE отдал meta");
    assert.ok(buf.includes('"type":"frame"'), "SSE отдал frame");

    const inpRes = await fetch(`${base}/teleharness/api/browser/sessions/${sess.id}/input`, {
      method: "POST",
      headers: { "x-test-role": "admin", "content-type": "application/json" },
      body: JSON.stringify({ kind: "click", x: 100, y: 120 }),
    });
    assert.equal(inpRes.status, 200);

    // 6. One-time WS ticket: валидный открывает 101, повторный и чужой Origin → 403
    const tkRes = await fetch(`${base}/teleharness/api/browser/sessions/${sess.id}/ticket`, {
      method: "POST",
      headers: { "x-test-role": "admin", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(tkRes.status, 200);
    const { ticket } = await tkRes.json();

    const wsStatus = (headers, qs) => new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: `/teleharness/api/browser/ws?${qs}`,
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": crypto.randomBytes(16).toString("base64"),
          ...headers,
        },
      });
      req.on("upgrade", (res, socket) => {
        socket.destroy();
        resolve(101);
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });

    // Плохой Origin → 403
    assert.equal(
      await wsStatus({ "x-test-role": "admin", origin: "https://evil.example" }, `id=${sess.id}&ticket=${ticket}`),
      403,
    );
    // Тенант → 403
    assert.equal(
      await wsStatus({ "x-test-role": "user", origin: base }, `id=${sess.id}&ticket=${ticket}`),
      403,
    );
    // Админ с валидным Origin и тикетом → 101 Switching Protocols
    assert.equal(
      await wsStatus({ "x-test-role": "admin", origin: base }, `id=${sess.id}&ticket=${ticket}`),
      101,
    );
    // Повторное использование того же одноразового тикета → 403
    assert.equal(
      await wsStatus({ "x-test-role": "admin", origin: base }, `id=${sess.id}&ticket=${ticket}`),
      403,
    );
  } finally {
    await hub.shutdown();
    const closed = new Promise((r) => server.close(r));
    server.closeAllConnections?.();
    await closed;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("routes/browser (regression): SSE backpressure дропает кадры при writableNeedDrain и закрывает зависший сокет; bridge exec возвращает 422 при ошибке инструмента", async () => {
  const { EventEmitter } = await import("node:events");
  let capturedSub = null;
  const fakeHub = {
    get: (id) => (id === "bs_bp1" ? { id } : null),
    verifyBridgeToken: () => true,
    subscribe: (_id, opts) => {
      let unsubbed = false;
      capturedSub = { ...opts, isUnsubbed: () => unsubbed };
      return { unsubscribe: () => { unsubbed = true; }, setMode: () => {} };
    },
    execTool: async () => ({ ok: false, status: 422, code: "tool_error", error: "locator failed" }),
  };

  const routes = browserRoutes({
    sendJson: (res, status, data) => { res.statusCode = status; res.body = data; },
    readJsonBody: async () => ({}),
    hub: fakeHub,
  });
  const streamRoute = routes.find((r) => r.method === "GET" && String(r.path).includes("/stream"));
  assert.ok(streamRoute);

  const req = new EventEmitter();
  req.headers = { host: "127.0.0.1:4170" };
  const writes = [];
  const res = new EventEmitter();
  res.writableEnded = false;
  res.destroyed = false;
  res.writableNeedDrain = false;
  res.writableLength = 0;
  res.writeHead = () => {};
  res.write = (chunk) => { writes.push(chunk); return true; };
  res.end = () => { res.writableEnded = true; };

  streamRoute.handler({
    req,
    res,
    url: new URL("http://127.0.0.1:4170/teleharness/api/browser/sessions/bs_bp1/stream?mode=preview"),
    match: ["", "bs_bp1"],
  });
  assert.ok(capturedSub);

  // При нормальном буфере кадр пишется
  capturedSub.send({ type: "frame", data: "AAA" });
  assert.equal(writes.filter((w) => w.includes('"AAA"')).length, 1);

  // При переполненном буфере (writableNeedDrain=true) кадры дропаются, но meta всё равно проходит
  res.writableNeedDrain = true;
  capturedSub.send({ type: "meta", session: { url: "https://example.com" } });
  assert.equal(writes.filter((w) => w.includes('"meta"')).length, 1);

  for (let i = 0; i < 40; i++) {
    capturedSub.send({ type: "frame", data: `DROP_${i}` });
  }
  assert.equal(writes.filter((w) => w.includes("DROP_")).length, 0, "кадры при backpressure не пишутся в буфер");
  assert.equal(capturedSub.isUnsubbed(), true, "зависший SSE клиент отписан после 40 дропов");
  assert.equal(res.writableEnded, true, "зависший SSE response закрыт");

  // Bridge /exec при ошибке инструмента возвращает 422 (а не 500)
  const bridge = createBrowserBridgeHandler({
    hub: fakeHub,
    sendJson: (r, status, data) => { r.statusCode = status; r.body = data; },
    readJsonBody: async () => ({ tool: "browser_click", args: { selector: "#x" } }),
  });
  const bReq = {
    method: "POST",
    socket: { remoteAddress: "127.0.0.1" },
    headers: { "x-teleharness-browser-token": "tok" },
  };
  const bRes = {};
  await bridge(bReq, bRes, new URL("http://127.0.0.1:4170/teleharness/api/browser/bridge/session/bs_bp1/exec"));
  assert.equal(bRes.statusCode, 422);
  assert.equal(bRes.body?.code, "tool_error");
});

