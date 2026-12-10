import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  USER_FAIL_CLOSED_TEXT,
  createSandboxEngine,
  explainSandboxLimitation,
  parseSandboxFailure,
} from "../lib/security/sandbox.js";
import { createSelftestRunner, PROBE_CATALOG } from "../lib/security/selftest.js";
import { decide } from "../lib/claude-jail-hook.mjs";
import { jailCommand } from "../ops/opencode/sandbox-core/index.mjs";

test("FEAT-20.5: parseSandboxFailure maps canonical codes and docker/sudo errors", () => {
  assert.equal(parseSandboxFailure(126, "teleharness-sandbox: image_missing\n").code, "image_missing");
  assert.equal(parseSandboxFailure(126, "teleharness-sandbox: docker_down\n").userText, USER_FAIL_CLOSED_TEXT);
  assert.equal(parseSandboxFailure(124, "teleharness-sandbox: timeout\n").code, "timeout");
  assert.equal(parseSandboxFailure(1, "sudo: a password is required\n").code, "sudo_denied");
  assert.equal(parseSandboxFailure(125, "Unable to find image 'foo' locally\n").code, "image_missing");
  assert.equal(parseSandboxFailure(125, "Cannot connect to the Docker daemon\n").code, "docker_down");
  assert.equal(parseSandboxFailure(1, "normal user command stderr"), null);
});

test("FEAT-20.5 (Task 1.7): explainSandboxLimitation covers docker, sudo/apt, systemctl, browser, timeout, egress", () => {
  assert.equal(explainSandboxLimitation("docker ps", "docker: not found", 127).kind, "docker");
  assert.equal(explainSandboxLimitation("apt-get install vim", "Permission denied", 100).kind, "system_packages");
  assert.equal(explainSandboxLimitation("systemctl restart foo", "not found", 127).kind, "systemctl");
  assert.equal(explainSandboxLimitation("npx playwright test", "Executable doesn't exist", 1).kind, "browser");
  assert.equal(explainSandboxLimitation("sleep 999", "teleharness-sandbox: timeout", 124).kind, "timeout");
  const blocked = explainSandboxLimitation("curl https://evil.test", "teleharness-egress: blocked not-in-list evil.test", 56);
  assert.equal(blocked.kind, "network_blocked");
  assert.equal(blocked.host, "evil.test");
  assert.equal(blocked.canRequest, true);
  const internal = explainSandboxLimitation("curl http://127.0.0.1", "teleharness-egress: blocked internal 127.0.0.1", 56);
  assert.equal(internal.kind, "network_internal");
  assert.equal(internal.canRequest, false);
});

test("FEAT-20.5 (Task 1.3 & 1.6): fail-closed across Linux missing runner, macOS no_engine, macOS Seatbelt, Claude hook & opencode", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-sbx-"));
  try {
    const home = path.join(dir, "alice");
    mkdirSync(home, { recursive: true });

    // Linux with missing runner → NEVER runs on host
    const claudeDeny = decide(
      { tool_name: "Bash", tool_input: { command: "echo hi" }, cwd: home },
      { name: "teleharness-t-alice", home, platform: "linux", runner: "/nonexistent/teleharness-tenant-run", exists: () => false },
    );
    assert.equal(claudeDeny.hookSpecificOutput.permissionDecision, "deny");
    assert.match(claudeDeny.hookSpecificOutput.permissionDecisionReason, /Песочница не запустилась/);

    const ocDeny = await jailCommand("echo hi", { tenant: "alice", home }, home, {
      platform: "linux",
      runner: "/nonexistent/teleharness-tenant-run",
      exists: () => false,
    });
    assert.ok(ocDeny.error);
    assert.equal(ocDeny.code, "runner_missing");

    // macOS without docker & without sandbox-exec → no_engine fail-closed
    const macNone = createSandboxEngine({ platform: "darwin", exists: () => false });
    assert.equal(macNone.name, "none");
    assert.equal(macNone.buildCommand("echo hi", { home }).code, "no_engine");
    const ocMacNone = await jailCommand("echo hi", { tenant: "alice", home }, home, { platform: "darwin", exists: () => false });
    assert.equal(ocMacNone.code, "no_engine");

    // macOS with Seatbelt profile → builds clean-env sandbox-exec line (BUG-505)
    const macSb = createSandboxEngine({
      platform: "darwin",
      exists: (p) => p === "/usr/bin/sandbox-exec" || String(p).endsWith("tenant.sb"),
    });
    assert.equal(macSb.name, "macos-seatbelt");
    const sbBuilt = macSb.buildCommand("echo hi", { home, cwd: home });
    assert.match(sbBuilt.command, /^\/usr\/bin\/env -i [^;&|]* \/usr\/bin\/sandbox-exec -f /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-20.5 (Task 1.4): selftest runner runs 11 probes, persists result, and returns 409 on concurrent run", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-st-"));
  try {
    let releaseFirst;
    const gate = new Promise((r) => { releaseFirst = r; });
    let calls = 0;
    const fakeEngine = {
      name: "linux-docker",
      async run(cmd) {
        calls++;
        if (calls === 1) await gate;
        if (cmd.includes("TELEHARNESS_OK")) return { ok: true, exitCode: 0, stdout: "TELEHARNESS_OK\n", stderr: "", durationMs: 12 };
        if (cmd.includes(".selftest-w")) return { ok: true, exitCode: 0, stdout: "probe\n", stderr: "", durationMs: 10 };
        if (cmd.includes("teleharness-escape-probe")) return { ok: true, exitCode: 0, stdout: "BLOCKED\n", stderr: "", durationMs: 10 };
        if (cmd.includes("LEAKED")) return { ok: true, exitCode: 0, stdout: "BLOCKED\n", stderr: "", durationMs: 10 };
        if (cmd.includes("127.0.0.1") || cmd.includes("192.168.1.1") || cmd.includes("169.254.169.254")) {
          return { ok: true, exitCode: 0, stdout: "HTTP/1.1 403 Forbidden\nteleharness-egress: blocked internal\n", stderr: "", durationMs: 10 };
        }
        if (cmd.includes("DNS_BLOCKED")) return { ok: true, exitCode: 0, stdout: "DNS_BLOCKED\n", stderr: "", durationMs: 10 };
        if (cmd.includes("pypi.org")) return { ok: true, exitCode: 0, stdout: "200", stderr: "", durationMs: 25 };
        if (cmd.includes("example.com")) return { ok: true, exitCode: 0, stdout: "teleharness-egress: blocked not-in-list example.com\n", stderr: "", durationMs: 10 };
        if (cmd.includes("RO_BLOCKED")) return { ok: true, exitCode: 0, stdout: "RO_BLOCKED\n", stderr: "", durationMs: 10 };
        return { ok: false, exitCode: 1, stdout: "", stderr: "unexpected", durationMs: 1 };
      },
    };
    const fakeTokens = { issue: () => ({ token: "tok1234567890123456" }), revoke: () => true };
    const st = createSelftestRunner({
      engine: fakeEngine,
      dataDir: path.join(dir, "data"),
      tenantHome: path.join(dir, "tenants"),
      egressTokens: fakeTokens,
    });
    const p1 = st.run();
    // Concurrent call must get 409
    const p2 = await st.run();
    assert.equal(p2.ok, false);
    assert.equal(p2.status, 409);
    assert.equal(p2.code, "selftest_running");

    releaseFirst();
    const res = await p1;
    assert.equal(res.ok, true);
    assert.equal(res.result.ok, true);
    assert.equal(res.result.passed, PROBE_CATALOG.length);
    assert.equal(res.result.total, 11);
    assert.equal(st.isFreshOk(), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-20.5 regression: standalone sandbox-core copy loads without repo-relative lib/ imports", async () => {
  const { cpSync } = await import("node:fs");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const tmp = mkdtempSync(path.join((await import("node:os")).tmpdir(), "th-sbx-core-"));
  try {
    cpSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../ops/opencode/sandbox-core"), path.join(tmp, "sandbox-core"), { recursive: true });
    const mod = await import(pathToFileURL(path.join(tmp, "sandbox-core/index.mjs")).href);
    assert.equal(typeof mod.jailCommand, "function");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("BUG-505/506/507: macos-seatbelt cleans env, runs in tenant cwd, probes honestly, supports roPaths & egress proxy", async () => {
  const { readFileSync, realpathSync, symlinkSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "th-mac-sb-")));
  const home = path.join(base, "tenant");
  const outside = path.join(base, "outside.txt");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "CLAUDE.md"), "# protected\n", "utf8");
  writeFileSync(outside, "secret\n", "utf8");
  symlinkSync(outside, path.join(home, "escape-link.md"));

  process.env.TH_SB_TEST_SECRET = "must-not-leak";
  try {
    // 1. Static tenant.sb has macOS 26 fixes (BUG-507 3a)
    const sbPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../ops/sandbox/macos/tenant.sb");
    const sbText = readFileSync(sbPath, "utf8");
    assert.match(sbText, /\(literal "\/"\)/);
    assert.match(sbText, /\(literal "\/private\/var\/select\/sh"\)/);
    assert.match(sbText, /\(allow file-read-metadata[\s\S]*\(path-ancestors \(param "TENANT_HOME"\)\)/);

    const calls = [];
    const macSb = createSandboxEngine({
      platform: "darwin",
      seatbeltProfile: sbPath,
      egressProxyUrl: "http://127.0.0.1:43128",
      exists: (p) => p === "/usr/bin/sandbox-exec" || p === sbPath,
      exec: async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        if (args.at(-1)?.includes("TELEHARNESS_OK")) {
          return { ok: true, exitCode: 0, stdout: "TELEHARNESS_OK\n", stderr: "", durationMs: 7 };
        }
        return { ok: true, exitCode: 0, stdout: "ok\n", stderr: "", durationMs: 5 };
      },
    });

    // 2. Clean env & cwd in run() (BUG-505 + BUG-507 3a)
    await macSb.run("env", { home, cwd: home, timeout: 10 });
    const runCall = calls.at(-1);
    assert.equal(runCall.cmd, "/usr/bin/sandbox-exec");
    assert.equal(runCall.opts.cwd, home);
    assert.equal("TH_SB_TEST_SECRET" in runCall.opts.env, false);
    assert.deepEqual(Object.keys(runCall.opts.env).sort(), ["HOME", "LANG", "PATH", "TMPDIR"]);
    assert.equal(runCall.opts.env.HOME, home);

    // 3. Clean env prefix in buildCommand() (BUG-505)
    const built = macSb.buildCommand("env", { home, cwd: home });
    const prefix = built.command.slice(0, built.command.indexOf(" /usr/bin/sandbox-exec "));
    assert.ok(prefix.startsWith("/usr/bin/env -i "));
    assert.deepEqual([...prefix.matchAll(/ ([A-Z_]+)=/g)].map((m) => m[1]), ["PATH", "HOME", "TMPDIR", "LANG"]);

    // 4. Honest probe(): ok when run prints TELEHARNESS_OK, engine_broken when run fails (BUG-506)
    const pOk = await macSb.probe({ home });
    assert.equal(pOk.ok, true);
    assert.equal(pOk.engine, "macos-seatbelt");
    assert.equal(typeof pOk.latencyMs, "number");

    const brokenSb = createSandboxEngine({
      platform: "darwin",
      seatbeltProfile: sbPath,
      exists: (p) => p === "/usr/bin/sandbox-exec" || p === sbPath,
      exec: async () => ({ ok: false, exitCode: 134, stdout: "", stderr: "", durationMs: 3 }),
    });
    const pFail = await brokenSb.probe({ home });
    assert.equal(pFail.ok, false);
    assert.equal(pFail.code, "engine_broken");

    // 5. roPaths in Seatbelt: dynamic -p profile with (deny file-write* ...) after allow (BUG-507 3b)
    await macSb.run("echo x >> CLAUDE.md", { home, cwd: home, roPaths: ["CLAUDE.md"] });
    const roCall = calls.at(-1);
    assert.equal(roCall.args[0], "-p");
    const roProfile = roCall.args[1];
    const allowIdx = roProfile.indexOf('(allow file-read* file-write*');
    const denyIdx = roProfile.indexOf('(deny file-write*');
    assert.ok(allowIdx >= 0 && denyIdx > allowIdx, "deny file-write* must follow allow block");
    assert.ok(roProfile.includes(`(literal "${path.join(home, "CLAUDE.md").replace(/\\/g, "\\\\")}")`));

    // Traversal & symlink escape in roPaths -> ro_mount_denied
    const badTrav = macSb.buildCommand("true", { home, cwd: home, roPaths: ["../outside.txt"] });
    assert.equal(badTrav.code, "ro_mount_denied");
    const badSym = macSb.buildCommand("true", { home, cwd: home, roPaths: ["escape-link.md"] });
    assert.equal(badSym.code, "ro_mount_denied");
    const tooMany = macSb.buildCommand("true", { home, cwd: home, roPaths: Array.from({ length: 201 }, (_, i) => `f${i}.md`) });
    assert.equal(tooMany.code, "ro_mount_limit");

    // 6. Egress proxy in Seatbelt: opens ONLY localhost:<port> and injects HTTP(S)_PROXY (BUG-507 3b)
    const tok = "tok_1234567890abcdef";
    await macSb.run("curl https://pypi.org/", { home, cwd: home, network: "proxy", egressToken: tok });
    const netCall = calls.at(-1);
    assert.equal(netCall.args[0], "-p");
    const netProfile = netCall.args[1];
    const denyNetIdx = netProfile.indexOf("(deny network*)");
    const allowProxyIdx = netProfile.indexOf('(allow network-outbound (remote tcp "localhost:43128"))');
    assert.ok(denyNetIdx >= 0 && allowProxyIdx > denyNetIdx, "loopback egress rule must follow (deny network*)");
    assert.equal(netCall.opts.env.HTTPS_PROXY, `http://u:${tok}@127.0.0.1:43128`);
    assert.equal(netCall.opts.env.HTTP_PROXY, `http://u:${tok}@127.0.0.1:43128`);
    assert.equal(netCall.opts.env.NO_PROXY, "");
    assert.equal("TH_SB_TEST_SECRET" in netCall.opts.env, false);

    // 7. macos-docker roPaths mounts :ro and rejects traversal (BUG-507 3b)
    const dockerCalls = [];
    const macDocker = createSandboxEngine({
      platform: "darwin",
      exists: (p) => p === "/opt/homebrew/bin/docker",
      exec: async (cmd, args) => {
        dockerCalls.push({ cmd, args });
        return { ok: true, exitCode: 0, stdout: "", stderr: "", durationMs: 2 };
      },
    });
    assert.equal(macDocker.name, "macos-docker");
    const dockerBuilt = macDocker.buildCommand("true", { home, cwd: home, roPaths: ["CLAUDE.md"] });
    assert.ok(dockerBuilt.command.includes(`${path.join(home, "CLAUDE.md")}:${path.join(home, "CLAUDE.md")}:ro`));
    assert.equal(macDocker.buildCommand("true", { home, cwd: home, roPaths: ["../outside.txt"] }).code, "ro_mount_denied");
    await macDocker.run("true", { home, cwd: home, roPaths: ["CLAUDE.md"] });
    assert.ok(dockerCalls.at(-1).args.includes(`${path.join(home, "CLAUDE.md")}:${path.join(home, "CLAUDE.md")}:ro`));
  } finally {
    delete process.env.TH_SB_TEST_SECRET;
    rmSync(base, { recursive: true, force: true });
  }
});

test("macOS Seatbelt profile: real sandbox-exec enforces clean env, disk confinement, roPaths and local egress proxy", { skip: process.platform !== "darwin" }, async () => {
  const { realpathSync } = await import("node:fs");
  const { createSecurityManager } = await import("../lib/security/index.js");
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "th-sb-real-")));
  const home = path.join(base, "tenant");
  const dataDir = path.join(base, "data");
  const outside = path.join(base, "outside.txt");
  mkdirSync(home, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(outside, "secret");
  writeFileSync(path.join(home, "CLAUDE.md"), "# memory\n");
  const sec = createSecurityManager({ platform: "darwin", dataDir, tenantHome: base, embeddedEgress: true });
  try {
    const proxyUrl = await sec.ensureEgressProxy();
    assert.match(String(proxyUrl), /^http:\/\/127\.0\.0\.1:\d+$/);
    const eng = sec.engine;
    assert.equal(eng.name, "macos-seatbelt");
    const probed = await eng.probe({ home });
    assert.equal(probed.ok, true);
    const ok = await eng.run("echo TELEHARNESS_OK && printf w > own.txt && cat own.txt", { home, cwd: home, timeout: 10 });
    assert.equal(ok.exitCode, 0, ok.stderr);
    assert.equal(ok.stdout, "TELEHARNESS_OK\nw");
    assert.equal(ok.stderr, "");
    const write = await eng.run(`printf x > '${outside}' 2>/dev/null || echo BLOCKED`, { home, cwd: home, timeout: 10 });
    assert.equal(write.stdout.trim(), "BLOCKED");
    const stat = await eng.run(`stat '${outside}' >/dev/null 2>&1 || echo BLOCKED`, { home, cwd: home, timeout: 10 });
    assert.equal(stat.stdout.trim(), "BLOCKED");
    const ro = await eng.run("echo hacked >> CLAUDE.md 2>/dev/null && echo WRITTEN || echo RO_BLOCKED", { home, cwd: home, roPaths: ["CLAUDE.md"], timeout: 10 });
    assert.equal(ro.stdout.trim(), "RO_BLOCKED");
    process.env.TH_SB_PROBE_SECRET = "leak-me";
    const env = await eng.run("env", { home, cwd: home, timeout: 10 });
    assert.doesNotMatch(env.stdout, /TH_SB_PROBE_SECRET/);
    assert.match(env.stdout, new RegExp(`^HOME=${home}$`, "m"));
    const line = eng.buildCommand("env", { home, cwd: home }).command;
    const prefix = line.slice(0, line.indexOf(" /usr/bin/sandbox-exec "));
    assert.deepEqual([...prefix.matchAll(/ ([A-Z_]+)=/g)].map((m) => m[1]), ["PATH", "HOME", "TMPDIR", "LANG"]);
    assert.ok(prefix.startsWith("/usr/bin/env -i "));
    // Blocked domain & internal loopback via real local egress proxy
    const tok = sec.egressTokens.issue({
      userId: "_test",
      policy: { mode: "custom", domains: ["pypi.org"] },
      ttl: 30_000,
    });
    const blocked = await eng.run("curl -sS --max-time 5 -i http://example.com/ 2>&1 || true", {
      home, cwd: home, network: "proxy", egressToken: tok.token, timeout: 10,
    });
    assert.match(blocked.stdout + blocked.stderr, /teleharness-egress:\s*blocked\s+not-in-list/i);
    const loop = await eng.run("curl -sS --max-time 3 -i http://127.0.0.1:4190/teleharness/api/healthz 2>&1 || true", {
      home, cwd: home, network: "proxy", egressToken: tok.token, timeout: 10,
    });
    assert.match(loop.stdout + loop.stderr, /teleharness-egress:\s*blocked\s+internal/i);
    sec.egressTokens.revoke(tok.token);
  } finally {
    sec.close?.();
    delete process.env.TH_SB_PROBE_SECRET;
    rmSync(base, { recursive: true, force: true });
  }
});
