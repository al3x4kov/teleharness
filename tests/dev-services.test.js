// FEAT-23.3: Unit & route tests for Dev Services & Debugger Radar (incl. Rust).
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  buildAttachSnippet,
  buildSshTunnel,
  classifyProcess,
  createDevServicesRadar,
  formatServicesContext,
  parseDockerPs,
  parseLsofCwdOutput,
  parseLsofOutput,
  parsePsOutput,
  parseSsOutput,
  readServicesManifest,
} from "../lib/dev-services.js";
import { devServicesRoutes } from "../routes/dev-services.js";
import { dispatchRoute, validateTable } from "../routes/router.js";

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

describe("FEAT-23.3: parsers & Rust/multi-stack debugger classifier", () => {
  it("parses ss -tlnpH output across IPv4, IPv6, wildcard, and multiple sockets", () => {
    const ss = [
      'LISTEN 0 4096 127.0.0.1:8081 0.0.0.0:* users:(("billing-api",pid=4100,fd=9))',
      'LISTEN 0 128 [::1]:6669 [::]:* users:(("billing-api",pid=4100,fd=12))',
      'LISTEN 0 511 *:9229 *:* users:(("node",pid=5200,fd=21))',
      'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=999,fd=3))',
    ].join("\n");
    const parsed = parseSsOutput(ss);
    assert.equal(parsed.length, 4);
    assert.deepEqual(parsed[0], { bind: "127.0.0.1", port: 8081, proto: "tcp", procName: "billing-api", pid: 4100 });
    assert.deepEqual(parsed[1], { bind: "::1", port: 6669, proto: "tcp", procName: "billing-api", pid: 4100 });
    assert.deepEqual(parsed[2], { bind: "*", port: 9229, proto: "tcp", procName: "node", pid: 5200 });
  });

  it("parses docker ps JSON lines with compose working_dir & published TCP ports", () => {
    const line = JSON.stringify({
      ID: "a1b2c3d4e5f6",
      Names: "alpha-postgres-1",
      Image: "postgres:16-alpine",
      Status: "Up 2 hours",
      Ports: "127.0.0.1:5432->5432/tcp, 5432/udp",
      Labels: "com.docker.compose.project=alpha,com.docker.compose.service=postgres,com.docker.compose.project.working_dir=/srv/work/alpha/api",
    });
    const parsed = parseDockerPs(line);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, "postgres");
    assert.equal(parsed[0].port, 5432);
    assert.equal(parsed[0].cwd, "/srv/work/alpha/api");
  });

  it("classifies Rust debuggers, Rust target/debug binaries, and other language debuggers", () => {
    assert.equal(classifyProcess({ procName: "codelldb", cmdline: "/ext/codelldb --port 45123", port: 45123 }).tool, "codelldb");
    assert.equal(classifyProcess({ procName: "lldb-dap", cmdline: "lldb-dap --connection listen://127.0.0.1:45124", port: 45124 }).tool, "lldb-dap");
    assert.equal(classifyProcess({ procName: "lldb-server", cmdline: "lldb-server gdbserver 127.0.0.1:1234", port: 1234 }).tool, "lldb-server");
    assert.equal(classifyProcess({ procName: "gdbserver", cmdline: "gdbserver :2345 target/debug/app", port: 2345 }).tool, "gdbserver");

    const tokio = classifyProcess({ procName: "billing-api", exe: "/srv/alpha/api/target/debug/billing-api", cmdline: "./target/debug/billing-api", port: 6669 });
    assert.equal(tokio.kind, "debugger");
    assert.equal(tokio.stack, "rust");
    assert.equal(tokio.tool, "tokio-console");

    const rustBin = classifyProcess({ procName: "billing-api", exe: "/srv/alpha/api/target/debug/billing-api", cmdline: "./target/debug/billing-api", port: 8081 });
    assert.equal(rustBin.kind, "service");
    assert.equal(rustBin.stack, "rust");
    assert.equal(rustBin.tool, "rust-debug-bin");
    assert.equal(rustBin.debuggable, true);

    assert.equal(classifyProcess({ procName: "node", cmdline: "node --inspect=127.0.0.1:9229 server.js", port: 9229 }).tool, "node-inspect");
    assert.equal(classifyProcess({ procName: "python3", cmdline: "python3 -m debugpy --listen 5678 app.py", port: 5678 }).tool, "debugpy");
    assert.equal(classifyProcess({ procName: "dlv", cmdline: "dlv dap --listen=:2345", port: 2345 }).tool, "delve");
    assert.equal(classifyProcess({ procName: "java", cmdline: "java -agentlib:jdwp=transport=dt_socket,server=y,address=5005 -jar app.jar", port: 5005 }).tool, "jdwp");
    assert.equal(classifyProcess({ procName: "netcoredbg", cmdline: "netcoredbg --interpreter=vscode", port: 4711 }).tool, "netcoredbg");
    assert.equal(classifyProcess({ procName: "chromium", cmdline: "chromium --remote-debugging-port=9222", port: 9222 }).tool, "cdp");

    assert.ok(buildSshTunnel({ port: 6669 }, "devbox").includes("ssh -N -L 6669:127.0.0.1:6669 devbox"));
    assert.ok(buildAttachSnippet({ tool: "tokio-console", port: 6669 }).includes("tokio-console http://127.0.0.1:6669"));
    assert.ok(buildAttachSnippet({ tool: "codelldb", name: "billing", port: 45123, pid: 101 }).includes('"type": "lldb"'));
  });
});

describe("FEAT-23.3: radar scanning, manifest safety, secret redaction & RBAC", () => {
  it("merges ss/proc, docker, and .teleharness/services.json, redacts secrets, and blocks symlink escape", async () => {
    const root = makeTmp("th-dsv-");
    const rustProj = path.join(root, "alpha", "api");
    const nodeProj = path.join(root, "beta", "api");
    const outsideFile = path.join(root, "outside-secret.json");
    await fsp.mkdir(path.join(rustProj, ".teleharness"), { recursive: true });
    await fsp.mkdir(path.join(nodeProj, ".teleharness"), { recursive: true });
    await fsp.writeFile(outsideFile, JSON.stringify({ services: [{ name: "leaked", port: 9999 }] }));
    await fsp.symlink(outsideFile, path.join(nodeProj, ".teleharness", "services.json"));

    await fsp.writeFile(
      path.join(rustProj, ".teleharness", "services.json"),
      JSON.stringify({
        services: [
          { name: "billing-http", port: 8081, kind: "service", stack: "rust", description: "Main Rust API" },
          { name: "rust-codelldb", port: 45123, kind: "debugger", stack: "rust", debugger: "codelldb", description: "On-demand CodeLLDB" },
        ],
      }),
    );

    // Symlink escape is safely ignored
    assert.deepEqual(await readServicesManifest(nodeProj), []);

    const ssOut = [
      'LISTEN 0 128 127.0.0.1:8081 0.0.0.0:* users:(("billing-api",pid=4100,fd=8))',
      'LISTEN 0 128 127.0.0.1:6669 0.0.0.0:* users:(("billing-api",pid=4100,fd=9))',
      'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=100,fd=3))',
    ].join("\n");

    const dockerOut = JSON.stringify({
      ID: "deadbeef1234",
      Names: "alpha-db-1",
      Image: "postgres:16",
      Status: "Up 10m",
      Ports: "127.0.0.1:5432->5432/tcp",
      Labels: `com.docker.compose.project=alpha,com.docker.compose.service=db,com.docker.compose.project.working_dir=${rustProj}`,
    });

    const radar = createDevServicesRadar({
      hostAlias: "stage-box",
      runSs: async () => ssOut,
      runDockerPs: async () => dockerOut,
      readProc: async (pid) => {
        if (pid === 4100) {
          return {
            cwd: rustProj,
            exe: path.join(rustProj, "target", "debug", "billing-api"),
            cmdline: "./target/debug/billing-api API_KEY=sk-ant-supersecretvalue1234567890 --port 8081",
          };
        }
        return { cwd: "/", exe: "/usr/sbin/sshd", cmdline: "sshd" };
      },
    });

    const snap = await radar.scan({
      projects: [{ directory: rustProj }, { directory: nodeProj }],
      directory: rustProj,
    });

    // sshd excluded; billing-http (running, enriched from manifest), tokio-console (running debugger),
    // db (docker running), rust-codelldb (stopped manifest debugger)
    assert.equal(snap.items.length, 4);
    assert.equal(snap.summary.running, 3);
    assert.equal(snap.summary.stopped, 1);
    assert.equal(snap.summary.debuggers, 2);

    const httpSvc = snap.items.find((i) => i.port === 8081);
    assert.equal(httpSvc.name, "billing-http");
    assert.equal(httpSvc.status, "running");
    assert.equal(httpSvc.stack, "rust");
    assert.equal(httpSvc.projectLabel, "alpha / api");
    assert.ok(!httpSvc.cmdline.includes("sk-ant-supersecretvalue1234567890"));
    assert.ok(httpSvc.cmdline.includes("[REDACTED]"));

    const tokioSvc = snap.items.find((i) => i.port === 6669);
    assert.equal(tokioSvc.kind, "debugger");
    assert.equal(tokioSvc.tool, "tokio-console");

    const stoppedDbg = snap.items.find((i) => i.port === 45123);
    assert.equal(stoppedDbg.status, "stopped");
    assert.equal(stoppedDbg.source, "manifest");
    assert.equal(stoppedDbg.kind, "debugger");
    assert.equal(stoppedDbg.tool, "codelldb");
    assert.equal(stoppedDbg.label, "Rust · CodeLLDB");
    assert.ok(!stoppedDbg.label.toLowerCase().includes("rust · rust"));

    const ctx = formatServicesContext(rustProj, snap.items);
    assert.ok(ctx.includes("billing-http :8081"));
    assert.ok(ctx.includes("tokio-console"));
    assert.ok(!ctx.includes("sk-ant-supersecretvalue1234567890"));
  });

  it("enforces admin-only RBAC on /api/dev-services and /api/dev-services/context", async () => {
    let scanCalls = 0;
    const routes = validateTable(
      devServicesRoutes({
        sendJson: (res, status, body) => { res.status = status; res.body = body; },
        radar: {
          scan: async ({ directory }) => {
            scanCalls += 1;
            return { directory, items: [], summary: { total: 0, running: 0, stopped: 0, debuggers: 0 }, scannedAt: new Date().toISOString() };
          },
        },
      }),
    );

    const call = async (user, p) => {
      const res = {};
      await dispatchRoute(routes, { req: { method: "GET" }, res, url: new URL(p, "http://127.0.0.1"), user, admin: user.role === "admin" }, { sendJson: (r, s, b) => { r.status = s; r.body = b; }, dirAllowed: () => true });
      return res;
    };

    const tenant = { id: "t1", role: "user" };
    const admin = { id: "a1", role: "admin" };

    // Tenant gets 403 before radar.scan() runs!
    const t1 = await call(tenant, "/teleharness/api/dev-services");
    const t2 = await call(tenant, "/teleharness/api/dev-services/context");
    assert.equal(t1.status, 403);
    assert.equal(t2.status, 403);
    assert.equal(scanCalls, 0);

    // Admin gets 400 on relative directory
    const bad = await call(admin, "/teleharness/api/dev-services?directory=relative/path");
    assert.equal(bad.status, 400);

    // Admin gets 200 on both endpoints
    const a1 = await call(admin, "/teleharness/api/dev-services");
    const a2 = await call(admin, "/teleharness/api/dev-services/context");
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    assert.equal(scanCalls, 2);
  });
});

describe("BUG-509: macOS lsof/ps port discovery, daemon filtering & unsupported OS", () => {
  it("parseLsofOutput parses macOS lsof -F pcn with IPv4, IPv6, wildcard, multi-socket, dedup & garbage", () => {
    const lsofOut = [
      "p1895",
      "ctemporal",
      "f7",
      "n127.0.0.1:7233",
      "f13",
      "n127.0.0.1:8233",
      "f14",
      "n127.0.0.1:8233",
      "p14271",
      "cprometheus-mcp-server",
      "f6",
      "n*:8080",
      "p20410",
      "cnode",
      "f22",
      "n[::1]:4196",
      "f23",
      "n127.0.0.1:5173->127.0.0.1:54321",
      "garbage-line",
      "nbad-address-no-port",
      "p20411",
      "cCode\\x20Helper",
      "f8",
      "n127.0.0.1:9229",
    ].join("\n");

    const parsed = parseLsofOutput(lsofOut);
    assert.deepEqual(parsed, [
      { bind: "127.0.0.1", port: 7233, proto: "tcp", procName: "temporal", pid: 1895 },
      { bind: "127.0.0.1", port: 8233, proto: "tcp", procName: "temporal", pid: 1895 },
      { bind: "*", port: 8080, proto: "tcp", procName: "prometheus-mcp-server", pid: 14271 },
      { bind: "::1", port: 4196, proto: "tcp", procName: "node", pid: 20410 },
      { bind: "127.0.0.1", port: 9229, proto: "tcp", procName: "Code Helper", pid: 20411 },
    ]);
    assert.deepEqual(parseLsofOutput(""), []);
    assert.deepEqual(parseLsofOutput(null), []);
  });

  it("parseLsofCwdOutput and parsePsOutput handle spaces in macOS paths and truncate long cmdline", () => {
    const cwdOut = [
      "p1895",
      "fcwd",
      "n/Users/u/My Projects/demo-app",
      "f4",
      "n/Users/u/should-be-ignored",
      "p20410",
      "fcwd",
      "n/Users/u/work/web",
    ].join("\n");
    const cwds = parseLsofCwdOutput(cwdOut);
    assert.equal(cwds.get(1895), "/Users/u/My Projects/demo-app");
    assert.equal(cwds.get(20410), "/Users/u/work/web");

    const commOut = [
      " 1895 /Users/u/Library/Application Support/Tool/bin/node  ",
      "20410 /opt/homebrew/bin/node",
      "not-a-pid-line",
    ].join("\n");
    const comms = parsePsOutput(commOut);
    assert.equal(comms.get(1895), "/Users/u/Library/Application Support/Tool/bin/node");
    assert.equal(comms.get(20410), "/opt/homebrew/bin/node");
    assert.equal(comms.size, 2);

    const longCmd = ` 1895 node ${"a".repeat(3000)}`;
    const cmds = parsePsOutput(longCmd, { maxChars: 2048 });
    assert.equal(cmds.get(1895).length, 2048);
  });

  it("macOS radar detects vite & node --inspect, filters macOS daemons (no Docker Desktop dupes), redacts secrets & collapses dual-stack", async () => {
    const root = makeTmp("th-dsv-mac-");
    const proj = path.join(root, "web-app");
    await fsp.mkdir(proj, { recursive: true });

    const lsofOut = [
      "p5100",
      "cnode",
      "f19",
      "n[::1]:5173",
      "f20",
      "n127.0.0.1:5173",
      "p5101",
      "cnode",
      "f21",
      "n127.0.0.1:9229",
      "p6001",
      "ccom.docker.backend",
      "f10",
      "n127.0.0.1:5432",
      "p6002",
      "cControlCenter",
      "f11",
      "n*:5000",
      "f12",
      "n*:7000",
      "p6003",
      "crapportd",
      "f13",
      "n*:49152",
      "p6004",
      "csharingd",
      "f14",
      "n*:49153",
      "p6005",
      "cremoted",
      "f15",
      "n*:49154",
      "p6006",
      "cmDNSResponder",
      "f16",
      "n*:5353",
      "p1",
      "claunchd",
      "f17",
      "n*:88",
    ].join("\n");

    const dockerOut = JSON.stringify({
      ID: "cafe12345678",
      Names: "web-postgres-1",
      Image: "postgres:16",
      Status: "Up 5m",
      Ports: "127.0.0.1:5432->5432/tcp",
      Labels: `com.docker.compose.project=web,com.docker.compose.service=postgres,com.docker.compose.project.working_dir=${proj}`,
    });

    let listenerCalls = 0;
    let procBatchCalls = 0;
    const radar = createDevServicesRadar({
      platform: "darwin",
      hostAlias: "macbook",
      runListeners: async () => {
        listenerCalls += 1;
        return lsofOut;
      },
      parseListeners: parseLsofOutput,
      readProcMany: async (pids) => {
        procBatchCalls += 1;
        const m = new Map();
        for (const pid of pids) {
          if (pid === 5100) {
            m.set(pid, {
              cwd: proj,
              exe: "/opt/homebrew/bin/node",
              cmdline: "/opt/homebrew/bin/node ./node_modules/.bin/vite --port 5173 TOKEN=sk-ant-macsecret1234567890",
            });
          } else if (pid === 5101) {
            m.set(pid, {
              cwd: proj,
              exe: "/opt/homebrew/bin/node",
              cmdline: "/opt/homebrew/bin/node --inspect=127.0.0.1:9229 server.js",
            });
          } else {
            m.set(pid, { cwd: "/", exe: `/usr/libexec/daemon-${pid}`, cmdline: `daemon-${pid}` });
          }
        }
        return m;
      },
      runDockerPs: async () => dockerOut,
    });

    const snap = await radar.scan({ projects: [{ directory: proj }], refresh: true });
    assert.equal(snap.portsDiscovery, "supported");
    assert.equal(listenerCalls, 1);
    assert.equal(procBatchCalls, 1, "readProcMany must run once per scan in batch");

    // Expect exactly 3 items: node --inspect (9229), vite (5173, collapsed dual-stack), docker postgres (5432, no com.docker.backend dupe)
    assert.equal(snap.items.length, 3);

    const dbg = snap.items.find((i) => i.port === 9229);
    assert.ok(dbg);
    assert.equal(dbg.kind, "debugger");
    assert.equal(dbg.tool, "node-inspect");
    assert.equal(dbg.projectDir, proj);

    const vite = snap.items.find((i) => i.port === 5173);
    assert.ok(vite);
    assert.equal(vite.kind, "service");
    assert.equal(vite.stack, "node");
    assert.equal(vite.bind, "127.0.0.1");
    assert.deepEqual(vite.binds.slice().sort(), ["127.0.0.1", "::1"]);
    assert.equal(vite.url, "http://127.0.0.1:5173");
    assert.ok(!vite.cmdline.includes("sk-ant-macsecret1234567890"));
    assert.ok(vite.cmdline.includes("[REDACTED]"));

    const pgItems = snap.items.filter((i) => i.port === 5432);
    assert.equal(pgItems.length, 1, "Docker Desktop com.docker.backend must not duplicate docker ps port");
    assert.equal(pgItems[0].source, "docker");
  });

  it("fails soft when listener or proc reader throws, keeping Docker and manifest entries", async () => {
    const root = makeTmp("th-dsv-failsoft-");
    const proj = path.join(root, "app");
    await fsp.mkdir(path.join(proj, ".teleharness"), { recursive: true });
    await fsp.writeFile(
      path.join(proj, ".teleharness", "services.json"),
      JSON.stringify({ services: [{ name: "api", port: 3000, stack: "node" }] }),
    );

    const radar = createDevServicesRadar({
      platform: "darwin",
      runListeners: async () => { throw new Error("lsof unavailable"); },
      readProcMany: async () => { throw new Error("ps unavailable"); },
      runDockerPs: async () => "",
    });

    const snap = await radar.scan({ projects: [{ directory: proj }], directory: proj, refresh: true });
    assert.equal(snap.portsDiscovery, "supported");
    assert.equal(snap.items.length, 1);
    assert.equal(snap.items[0].name, "api");
    assert.equal(snap.items[0].source, "manifest");
  });

  it("reports portsDiscovery: unsupported on Windows while keeping Docker & manifest discovery", async () => {
    const root = makeTmp("th-dsv-win-");
    const proj = path.join(root, "win-app");
    await fsp.mkdir(path.join(proj, ".teleharness"), { recursive: true });
    await fsp.writeFile(
      path.join(proj, ".teleharness", "services.json"),
      JSON.stringify({ services: [{ name: "docs", port: 4000, stack: "node" }] }),
    );

    const radar = createDevServicesRadar({
      platform: "win32",
      runDockerPs: async () => "",
    });

    const snap = await radar.scan({ projects: [{ directory: proj }], directory: proj, refresh: true });
    assert.equal(snap.portsDiscovery, "unsupported");
    assert.equal(snap.items.length, 1);
    assert.equal(snap.items[0].name, "docs");

    const ctx = formatServicesContext(proj, [], { portsDiscovery: "unsupported" });
    assert.ok(ctx.includes("не поддерживается"));
  });

  it("macOS live smoke: discovers own listening TCP socket via real lsof + ps", { skip: process.platform !== "darwin" }, async () => {
    const srv = net.createServer();
    await new Promise((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", resolve);
    });
    try {
      const addr = srv.address();
      const radar = createDevServicesRadar();
      const snap = await radar.scan({ projects: [{ directory: process.cwd() }], refresh: true });
      assert.equal(snap.portsDiscovery, "supported");
      const found = snap.items.find((i) => i.port === addr.port && i.pid === process.pid);
      assert.ok(found, `expected to find own listener on port ${addr.port} pid=${process.pid}`);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });
});

