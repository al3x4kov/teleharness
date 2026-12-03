import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createEgressProxy } from "../ops/sandbox/egress/egress.mjs";
import { createEgressTokenStore } from "../lib/security/egress-tokens.js";

function httpViaProxy(proxyPort, targetUrl, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: proxyPort,
      method: "GET",
      path: targetUrl,
      headers,
    }, (res) => {
      let body = "";
      res.on("data", (c) => body += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function connectViaProxy(proxyPort, target, headers = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxyPort, "127.0.0.1", () => {
      const hdrLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n");
      sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${hdrLines ? hdrLines + "\r\n" : ""}\r\n`);
    });
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      if (buf.includes("\r\n\r\n")) {
        sock.destroy();
        resolve(buf);
      }
    });
    sock.on("end", () => resolve(buf));
    sock.on("error", reject);
  });
}

test("FEAT-20.5 (Task 6.3): egress proxy enforces token, allowlist, internal, DNS rebinding, IP literal", async () => {
  const store = createEgressTokenStore();
  const events = [];

  // Mock DNS resolver:
  // - allowed.example.test → public IP 93.184.216.34 (not actually connected unless upstream test)
  // - rebind.example.test → private 10.0.0.5 (DNS rebinding attack!)
  // - rebind6.example.test → ::ffff:192.168.1.10
  const mockLookup = async (host) => {
    if (host === "rebind.example.test") return [{ address: "10.0.0.5", family: 4 }];
    if (host === "rebind6.example.test") return [{ address: "::ffff:192.168.1.10", family: 6 }];
    if (host === "mixed.example.test") return [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }];
    return [{ address: "93.184.216.34", family: 4 }];
  };

  const { server } = createEgressProxy({
    fetchPolicy: async (tok) => store.resolve(tok),
    reportEvent: (ev) => events.push(ev),
    lookup: mockLookup,
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  try {
    const tok = store.issue({
      userId: "u1",
      userName: "ivan",
      chatId: "c1",
      engine: "claude",
      policy: { mode: "custom", domains: ["allowed.example.test", "rebind.example.test", "rebind6.example.test", "mixed.example.test"] },
    });
    const authHeader = { "Proxy-Authorization": "Basic " + Buffer.from(`u:${tok.token}`).toString("base64") };

    // 1. Missing token → 407
    const rNoTok = await httpViaProxy(port, "http://allowed.example.test/");
    assert.equal(rNoTok.status, 407);
    assert.match(rNoTok.body, /teleharness-egress: blocked missing-token/);

    // 2. Invalid token → 407
    const rBadTok = await httpViaProxy(port, "http://allowed.example.test/", { "X-Teleharness-Egress-Token": "bogus-token" });
    assert.equal(rBadTok.status, 407);
    assert.match(rBadTok.body, /teleharness-egress: blocked invalid-token/);

    // 3. Domain not in list → 403 not-in-list
    const rNotList = await httpViaProxy(port, "http://other.example.test/", authHeader);
    assert.equal(rNotList.status, 403);
    assert.match(rNotList.body, /teleharness-egress: blocked not-in-list other\.example\.test/);

    // 4. Internal IP / loopback / metadata → 403 internal
    const rLoop = await httpViaProxy(port, "http://127.0.0.1:4170/healthz", authHeader);
    assert.equal(rLoop.status, 403);
    assert.match(rLoop.body, /teleharness-egress: blocked internal 127\.0\.0\.1/);

    const rMeta = await connectViaProxy(port, "169.254.169.254:80", authHeader);
    assert.match(rMeta, /HTTP\/1\.1 403 Forbidden/);
    assert.match(rMeta, /teleharness-egress: blocked internal 169\.254\.169\.254/);

    // 5. Public IP literal → 403 ip-literal
    const rPubIp = await connectViaProxy(port, "8.8.8.8:443", authHeader);
    assert.match(rPubIp, /HTTP\/1\.1 403 Forbidden/);
    assert.match(rPubIp, /teleharness-egress: blocked ip-literal 8\.8\.8\.8/);

    // 6. DNS rebinding (allowlisted domain resolving to 10.x / mapped v6 / mixed loopback) → 403 internal!
    const rRebind = await connectViaProxy(port, "rebind.example.test:443", authHeader);
    assert.match(rRebind, /HTTP\/1\.1 403 Forbidden/);
    assert.match(rRebind, /teleharness-egress: blocked internal rebind\.example\.test/);

    const rRebind6 = await connectViaProxy(port, "rebind6.example.test:443", authHeader);
    assert.match(rRebind6, /teleharness-egress: blocked internal rebind6\.example\.test/);

    const rMixed = await httpViaProxy(port, "http://mixed.example.test/", authHeader);
    assert.equal(rMixed.status, 403);
    assert.match(rMixed.body, /teleharness-egress: blocked internal mixed\.example\.test/);

    // 7. Mode none → 403 network-off
    const tokOff = store.issue({ userId: "u2", policy: { mode: "none", domains: [] } });
    const rOff = await httpViaProxy(port, "http://pypi.org/", { "X-Teleharness-Egress-Token": tokOff.token });
    assert.equal(rOff.status, 403);
    assert.match(rOff.body, /teleharness-egress: blocked network-off pypi\.org/);

    // Verify events were emitted with userId & reason
    assert.ok(events.some((e) => e.result === "blocked" && e.reason === "not-in-list" && e.host === "other.example.test" && e.userId === "u1"));
    assert.ok(events.some((e) => e.result === "blocked" && e.reason === "internal" && e.host === "rebind.example.test"));
  } finally {
    server.close();
  }
});

// BUG-468: регресс-тест передаёт РЕАЛЬНЫЕ опции createEgressProxy —
// fetchPolicy/reportEvent (см. ops/sandbox/egress/egress.mjs:86-97). Прежние
// resolvePolicy/emitEvent не существуют: createEgressProxy молча привязывал
// defaultPolicyFetcher/defaultEventReporter к прод-порту :4190, а тест
// оставался зелёным только на раннем 407 без токена и никогда не покрывал
// ветку 403 (отказ политики).
async function connectAndReset(proxyPort, target, headers = {}) {
  return new Promise((resolve) => {
    const sock = net.connect(proxyPort, "127.0.0.1", () => {
      const hdrLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n");
      sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${hdrLines ? hdrLines + "\r\n" : ""}\r\n`);
    });
    let buf = "";
    sock.once("data", (d) => {
      buf += d.toString("utf8");
      // Abrupt reset right after the early 407/403 answer
      sock.resetAndDestroy ? sock.resetAndDestroy() : sock.destroy();
      resolve(buf);
    });
    sock.on("error", () => {});
  });
}

test("FEAT-20.5 regression: CONNECT early 407/403 survives abrupt client socket ECONNRESET without crashing proxy", async () => {
  const store = createEgressTokenStore();
  const events = [];
  const { server } = createEgressProxy({
    fetchPolicy: async (tok) => store.resolve(tok),
    reportEvent: (ev) => events.push(ev),
    lookup: async () => [{ address: "93.184.216.34", family: 4 }], // до upstream не дойдёт: обе ветки блокируются рано
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    // 1. Ранний 407 (без токена) при обрыве сокета
    const r407 = await connectAndReset(port, "example.com:443");
    assert.match(r407, /HTTP\/1\.1 407 Proxy Authentication Required/);
    assert.match(r407, /teleharness-egress: blocked missing-token/);

    // 2. Ранний 403 (политика отказала) при обрыве сокета — проверяет и то,
    //    что переданный fetchPolicy реально используется (иначе был бы 407 invalid-token).
    const tok = store.issue({
      userId: "u-reset",
      userName: "reset",
      chatId: "c-reset",
      engine: "claude",
      policy: { mode: "custom", domains: ["allowed.example.test"] },
    });
    const r403 = await connectAndReset(port, "example.com:443", { "X-Teleharness-Egress-Token": tok.token });
    assert.match(r403, /HTTP\/1\.1 403 Forbidden/);
    assert.match(r403, /teleharness-egress: blocked not-in-list example\.com/);
    assert.ok(
      events.some((e) => e.result === "blocked" && e.reason === "not-in-list" && e.host === "example.com" && e.userId === "u-reset"),
      "reportEvent получил блокировку из переданного fetchPolicy/reportEvent (не дефолтных :4190)",
    );

    await new Promise((r) => setTimeout(r, 40));
    // Proxy must still be alive and respond to /healthz
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(res.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
