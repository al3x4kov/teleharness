// FEAT-23.3: Unit & route tests for Dev Services & Debugger Radar (incl. Rust).
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildAttachSnippet,
  buildSshTunnel,
  classifyProcess,
  createDevServicesRadar,
  formatServicesContext,
  parseDockerPs,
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
