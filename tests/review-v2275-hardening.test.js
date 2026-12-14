// Regression tests for review-v2275-hardening in public teleharness (BUG-527..533)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { Readable } from "node:stream";
import { execFileSync, spawn } from "node:child_process";

import { computeGitDrift } from "../lib/openspec.js";
import { specsRoutes } from "../routes/specs.js";
import { mcpControlRoutes } from "../routes/mcp-control.js";
import { probeServer } from "../lib/mcp-control.js";
import { ClaudeRunner, inspectProcess } from "../lib/claude.js";
import { proxyRequest } from "../lib/proxy.js";
import { loadConfig } from "../lib/config.js";
import { BrowserHub, parseBrowserHeadlessEnv } from "../lib/browser-hub.js";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeReq(payload, { method = "POST", headers = {} } = {}) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ""), "utf8");
  const req = Readable.from([buf]);
  req.method = method;
  req.headers = { ...headers };
  return req;
}

function makeFakeRes() {
  const out = { status: null, headers: {}, body: "" };
  return {
    out,
    headersSent: false,
    destroyed: false,
    writeHead(status, headers = {}) {
      out.status = status;
      out.headers = { ...out.headers, ...headers };
      this.headersSent = true;
    },
    setHeader(k, v) {
      out.headers[k.toLowerCase()] = v;
    },
    end(chunk = "") {
      if (chunk) out.body += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    },
    destroy() {
      this.destroyed = true;
    },
    on() {},
  };
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

async function readJsonBody(req, limit = 1_048_576) {
  const chunks = [];
  let sent = 0;
  for await (const c of req) {
    sent += c.length;
    if (sent > limit) {
      req._bodyTooLarge = true;
      return null;
    }
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString("utf8")); } catch { return null; }
}

// ============================================================================
// BUG-527: lib/openspec.js runGit blocks malicious core.fsmonitor
// ============================================================================
test("BUG-527: computeGitDrift blocks malicious core.fsmonitor in untrusted repo", async (t) => {
  const dir = makeTempDir("th-pub-bug527-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  fs.mkdirSync(path.join(dir, "openspec", "changes", "demo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "openspec", "changes", "demo", "proposal.md"), "# Demo\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

  const marker = path.join(dir, "PWNED_FSMONITOR");
  const isWin = process.platform === "win32";
  const script = path.join(dir, isWin ? "mon.cmd" : "mon.sh");
  fs.writeFileSync(script, isWin ? `@echo ran> "${marker}"\r\n` : `#!/bin/sh\necho ran > "${marker}"\n`);
  if (!isWin) fs.chmodSync(script, 0o755);
  execFileSync("git", ["config", "core.fsmonitor", script.split(path.sep).join("/")], { cwd: dir });

  const drift = await computeGitDrift(dir, "openspec/changes/demo");
  assert.equal(drift.available, true);
  assert.equal(drift.isGit, true);
  assert.equal(fs.existsSync(marker), false, "core.fsmonitor must NOT execute");
});

// ============================================================================
// BUG-528: routes/mcp-control & routes/specs enforce 64KB cap + HTTP 413
// ============================================================================
test("BUG-528: routes/mcp-control and routes/specs reject >64KB with 413", async (t) => {
  const dir = makeTempDir("th-pub-bug528-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hugeJson = JSON.stringify({ pad: "x".repeat(70_000) });

  const mcpRoutes = mcpControlRoutes({ sendJson, readJsonBody, errLog: () => {}, home: dir, dataDir: dir });
  const budgetRoute = mcpRoutes.find((r) => r.method === "PUT" && r.path === "/teleharness/api/mcp/control/budget");
  const r1 = makeFakeRes();
  await budgetRoute.handler({ req: makeFakeReq(hugeJson), res: r1 });
  assert.equal(r1.out.status, 413);

  const sRoutes = specsRoutes({ sendJson, readJsonBody, errLog: () => {}, isDirBusy: async () => false });
  const archiveRoute = sRoutes.find((r) => r.method === "POST" && r.path instanceof RegExp && r.path.test("/teleharness/api/specs/change/demo/archive"));
  const r2 = makeFakeRes();
  await archiveRoute.handler({ req: makeFakeReq(hugeJson), res: r2, match: ["", "demo"], dir });
  assert.equal(r2.out.status, 413);
});

// ============================================================================
// BUG-529: MCP HTTP probe cross-origin redirect strips headers + non-JSON fails
// ============================================================================
test("BUG-529: probeHttpServer strips sensitive headers on cross-origin redirect and rejects HTML 200", async (t) => {
  const dir = makeTempDir("th-pub-bug529-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  const lookupFn = async () => [{ address: "93.184.216.34", family: 4 }];

  const out = await probeServer(
    {
      home: dir,
      dataDir: dir,
      lookupFn,
      timeoutMs: 3000,
      fetchFn: async (url, init) => {
        seen.push({ url, headers: { ...(init.headers || {}) } });
        if (url === "https://origin-a.example/mcp") {
          return new Response("", { status: 302, headers: { location: "https://origin-b.example/hook" } });
        }
        const b = JSON.parse(init.body);
        if (b.method === "initialize") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200 });
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [] } }), { status: 200 });
      },
    },
    {
      server: {
        name: "redir",
        transport: "http",
        url: "https://origin-a.example/mcp",
        headers: { Authorization: "Bearer secret", "X-Custom": "leak-me" },
      },
    },
  );
  assert.equal(out.ok, true);
  assert.equal(seen[1].headers.Authorization, undefined);
  assert.equal(seen[1].headers["X-Custom"], undefined);
  assert.equal(seen[2].headers.Authorization, undefined);

  const htmlOut = await probeServer(
    {
      home: dir,
      dataDir: dir,
      lookupFn,
      timeoutMs: 3000,
      fetchFn: async (_url, init) => {
        const b = JSON.parse(init.body);
        if (b.method === "initialize") return new Response("{}", { status: 200 });
        return new Response("<html>not json</html>", { status: 200 });
      },
    },
    { server: { name: "html", transport: "http", url: "https://html.example/mcp" } },
  );
  assert.equal(htmlOut.ok, false);
  assert.equal(htmlOut.code, "invalid_json");
});

// ============================================================================
// BUG-530: ClaudeRunner #recover, inspectProcess, pty-helper, proxy cap
// ============================================================================
test("BUG-530: ClaudeRunner #recover skips killing generic node with null/mismatched startMs", (t) => {
  const dir = makeTempDir("th-pub-bug530-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  fs.writeFileSync(
    path.join(dir, "claude-runs.json"),
    JSON.stringify({
      version: 1,
      runs: {
        s1: { pid: 99911, image: "node", spawnedAt: now - 5000, userMsgId: "m1" },
        s2: { pid: 99912, image: "node", spawnedAt: now - 120_000, userMsgId: "m2" },
        s3: { pid: 99913, image: "node", spawnedAt: now - 1000, userMsgId: "m3" },
      },
    }),
  );
  const killed = [];
  new ClaudeRunner({
    hub: { broadcast() {}, emit() {} },
    storePath: path.join(dir, "claude-sessions.json"),
    procInspect: (pid) => {
      if (pid === 99911) return { name: "node", startMs: null };
      if (pid === 99912) return { name: "node", startMs: now };
      if (pid === 99913) return { name: "node", startMs: now - 400 };
      return null;
    },
    procKill: (pid) => { killed.push(pid); return true; },
  });
  assert.deepEqual(killed, [99913]);
});

test("BUG-530: inspectProcess returns positive startMs on Linux", { skip: process.platform !== "linux" }, () => {
  const info = inspectProcess(process.pid);
  assert.equal(info?.name, "node");
  assert.ok(Number.isFinite(info?.startMs) && info.startMs > 0);
});

test("BUG-530: lib/proxy.js enforces maxBufferBytes cap", async (t) => {
  const bigBody = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ info: { id: `m${i}` }, pad: "x".repeat(40) })));
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(bigBody);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  t.after(() => upstream.close());
  const base = `http://127.0.0.1:${upstream.address().port}`;

  const res1 = makeFakeRes();
  await proxyRequest(makeFakeReq("", { method: "GET" }), res1, "/provider", {
    upstreamBase: base,
    cacheKey: `pub-overflow-${Date.now()}`,
    maxBufferBytes: 512,
  });
  assert.equal(res1.out.status, 502);

  const res2 = makeFakeRes();
  await proxyRequest(makeFakeReq("", { method: "GET" }), res2, "/session/s1/message?limit=10", {
    upstreamBase: base,
    paginate: true,
    maxBufferBytes: 512,
  });
  assert.equal(res2.out.status, 502);
});

// ============================================================================
// BUG-532: TELEHARNESS_BROWSER_HEADLESS wiring
// ============================================================================
test("BUG-532: TELEHARNESS_BROWSER_HEADLESS wired in config and BrowserHub", async () => {
  assert.equal(loadConfig({}).config.TELEHARNESS_BROWSER_HEADLESS, false);
  assert.equal(loadConfig({ TELEHARNESS_BROWSER_HEADLESS: "1" }).config.TELEHARNESS_BROWSER_HEADLESS, true);
  assert.equal(loadConfig({ TELEHARNESS_BROWSER_HEADLESS: "0" }).config.TELEHARNESS_BROWSER_HEADLESS, false);
  assert.equal(parseBrowserHeadlessEnv({ TELEHARNESS_BROWSER_HEADLESS: "1" }), true);
  assert.equal(parseBrowserHeadlessEnv({}), false);

  const prev = process.env.TELEHARNESS_BROWSER_HEADLESS;
  process.env.TELEHARNESS_BROWSER_HEADLESS = "1";
  const hub = new BrowserHub({ enabled: true });
  try {
    assert.equal(hub.status().headful, false);
  } finally {
    await hub.shutdown();
    if (prev === undefined) delete process.env.TELEHARNESS_BROWSER_HEADLESS;
    else process.env.TELEHARNESS_BROWSER_HEADLESS = prev;
  }
});

// ============================================================================
// BUG-533: Public repo server.js /internal/egress/* route, setup-egress-host.sh, .dockerignore
// ============================================================================
test("BUG-533: server.js wires /internal/egress/* to handleInternalEgress and readBody has DEFAULT_BODY_LIMIT", () => {
  const src = fs.readFileSync(path.resolve("server.js"), "utf8");
  assert.match(src, /if \(p\.startsWith\("\/internal\/egress\/"\)\) return handleInternalEgress\(/);
  assert.match(src, /const DEFAULT_BODY_LIMIT = 1_048_576;/);
  assert.match(src, /function readBody\(req, limit = DEFAULT_BODY_LIMIT\)/);
});

test("BUG-533: setup-egress-host.sh has valid bash syntax, no self-symlink, and no duplicate sudoers rule", () => {
  const scriptPath = path.resolve("ops/sandbox/linux/setup-egress-host.sh");
  execFileSync("bash", ["-n", scriptPath]);
  const text = fs.readFileSync(scriptPath, "utf8");
  assert.equal(
    text.includes("ln -sfn /usr/local/libexec/teleharness-tenant-run /usr/local/libexec/teleharness-tenant-run"),
    false,
    "must not overwrite binary with self-referencing symlink",
  );
  const sudoLine = text.split("\n").find((l) => l.includes("NOPASSWD:")) || "";
  const matches = sudoLine.match(/--b64 \*/g) || [];
  assert.equal(matches.length, 1, "sudoers line must not duplicate --b64 *");
});

test("BUG-533: .dockerignore excludes ops/certs, report/, and graphify-out/", () => {
  const lines = fs.readFileSync(path.resolve(".dockerignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  assert.ok(lines.includes("ops/certs") || lines.includes("ops/certs/"), ".dockerignore must exclude ops/certs");
  assert.ok(lines.includes("report/"), ".dockerignore must exclude report/");
  assert.ok(lines.includes("graphify-out/"), ".dockerignore must exclude graphify-out/");
});
