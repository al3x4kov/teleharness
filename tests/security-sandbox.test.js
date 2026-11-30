import { fileURLToPath } from "node:url";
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

    // macOS with Seatbelt profile → builds sandbox-exec line
    const macSb = createSandboxEngine({
      platform: "darwin",
      exists: (p) => p === "/usr/bin/sandbox-exec" || String(p).endsWith("tenant.sb"),
    });
    assert.equal(macSb.name, "macos-seatbelt");
    const sbBuilt = macSb.buildCommand("echo hi", { home, cwd: home });
    assert.match(sbBuilt.command, /^\/usr\/bin\/sandbox-exec -f /);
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
  const { pathToFileURL } = await import("node:url");
  const tmp = mkdtempSync(path.join((await import("node:os")).tmpdir(), "th-sbx-core-"));
  try {
    cpSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../ops/opencode/sandbox-core"), path.join(tmp, "sandbox-core"), { recursive: true });
    const mod = await import(pathToFileURL(path.join(tmp, "sandbox-core/index.mjs")).href);
    assert.equal(typeof mod.jailCommand, "function");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
