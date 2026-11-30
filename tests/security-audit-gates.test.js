import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_CMD_LENGTH, redactText } from "../lib/security/redact.js";
import { createAuditJournal, EXPORT_ROW_LIMIT } from "../lib/security/audit.js";
import { canEnableCodexForTenant } from "../lib/security/gates.js";
import { createCodexChecker } from "../lib/security/codex-check.js";

test("FEAT-20.5 (Task 4.1, 6.1): redactText masks all secret patterns, server env secrets, and truncates to 2000 chars", () => {
  const secretEnvVal = "SuperSecretProdValue999";
  const samples = [
    ["curl -H 'Authorization: Bearer sk-ant-abc123456789' https://x", "sk-ant-abc123456789"],
    ["git clone https://alice:mysecretpass@github.com/org/repo.git", "mysecretpass"],
    ["gh auth --token ghp_1234567890abcdef", "ghp_1234567890abcdef"],
    ["GITHUB_TOKEN=github_pat_11AABBCCDD_xyz12345 npm test", "github_pat_11AABBCCDD_xyz12345"],
    ["SLACK_KEY=xoxb-123456-789012-abcdef node app.js", "xoxb-123456-789012-abcdef"],
    ["AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE aws s3 ls", "AKIAIOSFODNN7EXAMPLE"],
    ["mysql --password=topsecret db", "topsecret"],
    ["MY_API_SECRET=verysecret123 ./run.sh", "verysecret123"],
    [`echo ${secretEnvVal}`, secretEnvVal],
  ];
  for (const [cmd, leak] of samples) {
    const out = redactText(cmd, { envSecrets: [secretEnvVal] });
    assert.equal(out.includes(leak), false, `secret leaked in: ${out}`);
    assert.ok(out.includes("•••"), `expected mask in: ${out}`);
  }
  const huge = "a".repeat(3000);
  const trunc = redactText(huge);
  assert.equal(trunc.length, MAX_CMD_LENGTH);
  assert.ok(trunc.endsWith("…"));
});

test("FEAT-20.5 (Task 4.1–4.3): audit journal rotates, degrades on disk-full, strips cmd for tenants, enforces user cap", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-aud-"));
  try {
    const journal = createAuditJournal({ dataDir: dir, maxFileBytes: 400, maxUserBytes: 900 });
    for (let i = 0; i < 6; i++) {
      journal.record({
        userId: "u1",
        userName: "julia",
        chatId: "c1",
        kind: "command",
        target: "npm test",
        result: "ok",
        cmd: `curl -H "Authorization: Bearer sk-ant-secret12345678" https://api.example.com/${i}`,
      });
    }
    // Tenant view has NO cmd field at all
    const tenantQ = journal.query({ userId: "u1", includeCmd: false });
    assert.equal(tenantQ.items.length, 6);
    assert.equal("cmd" in tenantQ.items[0], false);

    // Admin view has redacted cmd
    const adminQ = journal.query({ userId: "u1", includeCmd: true });
    assert.ok(adminQ.items[0].cmd.includes("Bearer •••"));
    assert.equal(adminQ.items[0].cmd.includes("sk-ant-secret"), false);

    // Search for leaked secret returns 0 rows
    const leakSearch = journal.query({ search: "sk-ant-secret", includeCmd: true });
    assert.equal(leakSearch.items.length, 0);

    // Sweep trims per-user cap and records warning
    const sw = journal.sweep();
    assert.ok(sw.removed >= 1);
    assert.equal(sw.warnings[0].userId, "u1");

    // Disk-full failure never throws, increments lost & sets degraded
    const broken = createAuditJournal({
      dataDir: dir,
      appendFn: () => { const e = new Error("ENOSPC"); e.code = "ENOSPC"; throw e; },
    });
    broken.record({ userId: "u1", kind: "command", result: "ok" });
    broken.record({ userId: "u1", kind: "command", result: "ok" });
    assert.equal(broken.health().status, "degraded");
    assert.equal(broken.health().lost, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-20.5 (Task 4.5, 6.1): Codex gates enforce platform, check status, version match, selftest <24h, and tripGate", async () => {
  const now = () => 1_700_000_000_000;
  const okCheck = { ok: true, version: "0.169.0", ranAt: now() - 1000 };
  const okSelf = { ok: true, ranAt: now() - 1000 };

  assert.equal(canEnableCodexForTenant({ platform: "win32", selftest: okSelf, codexCheck: okCheck, now }).allowed, false);
  assert.equal(canEnableCodexForTenant({ platform: "linux", selftest: okSelf, codexCheck: { ok: false, code: "codex_shell_not_disabled" }, now }).code, "codex_shell_not_disabled");
  assert.equal(canEnableCodexForTenant({ platform: "linux", selftest: okSelf, codexCheck: okCheck, currentCodexVersion: "0.170.0", now }).code, "codex_version_changed");
  assert.equal(canEnableCodexForTenant({ platform: "linux", selftest: { ok: true, ranAt: now() - 25 * 3600 * 1000 }, codexCheck: okCheck, now }).code, "selftest_stale");
  assert.equal(canEnableCodexForTenant({ platform: "linux", selftest: okSelf, codexCheck: okCheck, currentCodexVersion: "0.169.0", now }).allowed, true);

  // Checker trips gate on version change or built-in shell attempt
  const dir = mkdtempSync(path.join(tmpdir(), "th-cg-"));
  try {
    let ver = "0.169.0";
    const checker = createCodexChecker({
      dataDir: dir,
      getVersion: async () => ver,
      probe: async () => ({ ok: true, code: "ok", reason: "ok" }),
    });
    const r1 = await checker.runCheck();
    assert.equal(r1.result.ok, true);

    ver = "0.170.0";
    const f = await checker.checkVersionFresh();
    assert.equal(f.status.ok, false);
    assert.equal(f.status.code, "codex_version_changed");

    const tripped = checker.tripGate();
    assert.equal(tripped.ok, false);
    assert.equal(tripped.code, "codex_builtin_shell_attempted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
