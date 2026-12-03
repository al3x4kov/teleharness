// Regression tests for BUG-352 (event loop blocking in DefinitionStore/temporal routes),
// BUG-353 (symlink deduplication in WorkspaceRegistry & CostReports),
// BUG-356 (claude binary fallback to PATH in harnessVersions).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DefinitionStore } from "../lib/temporal/definitions.js";
import { WorkspaceRegistry } from "../lib/workspace-registry.js";
import { CostLedger } from "../lib/cost/ledger.js";
import { CostReports } from "../lib/cost/report.js";
import { harnessVersions } from "../lib/host.js";

test("BUG-352: DefinitionStore caches parsed definitions across repeated reads and exposes O(1) getMap()", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug352-"));
  const file = path.join(dir, "defs.json");
  const store = new DefinitionStore({ file });
  const ids = [];
  for (let i = 0; i < 20; i++) {
    const rec = store.create("admin", {
      name: `Pipe ${i}`,
      directory: dir,
      inputs: [],
      steps: [{ id: "s1", type: "timer", name: "Wait", dependsOn: [], seconds: 10 }],
    });
    store.publish("admin", rec.id, rec.revision);
    ids.push(rec.id);
  }
  assert.equal(typeof store.getMap, "function", "DefinitionStore must expose getMap() for O(1) run listing");
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    const map = store.getMap("admin", { deleted: true });
    assert.equal(map.size, 20);
  }
  const dt = performance.now() - t0;
  assert.ok(dt < 50, `100x getMap() took ${dt.toFixed(1)}ms, expected < 50ms`);

  // Verify cache invalidation when a new definition is created
  const added = store.create("admin", {
    name: "Pipe new",
    directory: dir,
    inputs: [],
    steps: [{ id: "s1", type: "timer", name: "Wait", dependsOn: [], seconds: 5 }],
  });
  assert.equal(store.getMap("admin", { deleted: true }).size, 21);
  assert.ok(store.getMap("admin", { deleted: true }).has(added.id));

  fs.rmSync(dir, { recursive: true, force: true });
});

test("BUG-353: WorkspaceRegistry collapses symlinked directory with its realpath and sums sessionCounts", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug353-"));
  const realRoot = path.join(tmp, "real", "Users", "USER");
  const linkParent = path.join(tmp, "link", "Users");
  const linkRoot = path.join(linkParent, "USER");
  fs.mkdirSync(realRoot, { recursive: true });
  fs.mkdirSync(linkParent, { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(realRoot, linkRoot, linkType);

  const reg = new WorkspaceRegistry({ file: path.join(tmp, "ws.json"), dirProblem: () => null });
  reg.addPin("admin", linkRoot);
  const counts = new Map([
    [realRoot, 5],
    [linkRoot, 3],
  ]);
  const res = await reg.listForUser(
    { id: "admin", role: "admin" },
    { admin: true, extraDirs: [realRoot, linkRoot], sessionCounts: counts },
  );
  assert.equal(res.projects.length, 1, `expected 1 canonical project, got ${res.projects.length}: ${JSON.stringify(res.projects.map((p) => p.directory))}`);
  assert.equal(res.projects[0].directory, fs.realpathSync(realRoot));
  assert.equal(res.projects[0].sessionCount, 8);
  assert.equal(res.projects[0].pinned, true);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("CostReports.summary merges byProject rows sharing a symlink realpath", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug353-cost-"));
  const realDir = path.join(tmp, "real-home");
  const linkDir = path.join(tmp, "link-home");
  fs.mkdirSync(realDir, { recursive: true });
  fs.symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");

  const ledger = new CostLedger({ file: path.join(tmp, "cost.db") });
  const now = Date.parse("2026-12-02T12:00:00Z");
  ledger.db.prepare(
    `INSERT INTO usage_turns(engine, answer_id, user_id, billing, status, project, completed_at, day, month, cost_micro)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("opencode", "a1", "admin", "subscription", "ok", realDir, now, "2026-12-02", "2026-12", 100_000);
  ledger.db.prepare(
    `INSERT INTO usage_turns(engine, answer_id, user_id, billing, status, project, completed_at, day, month, cost_micro)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("opencode", "a2", "admin", "subscription", "ok", linkDir, now + 1000, "2026-12-02", "2026-12", 250_000);

  const reports = new CostReports({ ledger, now: () => now });
  const sum = reports.summary({ period: { from: "2026-12-01", to: "2026-12-31" } });
  assert.equal(sum.byProject.length, 1, `expected 1 canonical project in byProject, got ${JSON.stringify(sum.byProject)}`);
  assert.equal(sum.byProject[0].project, fs.realpathSync(realDir));
  assert.equal(sum.byProject[0].micro, 350_000);
  assert.equal(sum.byProject[0].turns, 2);

  ledger.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("BUG-356: harnessVersions resolves claude version from TELEHARNESS_CLAUDE_BIN fake — no host claude in PATH needed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-bug356-"));
  const isWin = process.platform === "win32";
  const fake = path.join(dir, isWin ? "claude-fake.js" : "claude-fake.sh");
  const body = isWin
    ? 'process.stdout.write("2.1.3 (Claude Code)\\n");\n'
    : "#!/bin/sh\nprintf '2.1.3 (Claude Code)\\n'\n";
  fs.writeFileSync(fake, body, { mode: isWin ? undefined : 0o755 });
  const bin = isWin ? process.execPath : fake;
  const prevTh = process.env.TELEHARNESS_CLAUDE_BIN;
  process.env.TELEHARNESS_CLAUDE_BIN = bin;
  try {
    const v = await harnessVersions(Date.now() + 10_000_000);
    const expected = isWin ? /^\d+\.\d+\.\d+/ : /^2\.1\.3/;
    assert.match(String(v.claudeVersion ?? ""), expected, `expected claudeVersion from fake TELEHARNESS_CLAUDE_BIN, got ${JSON.stringify(v)}`);
  } finally {
    if (prevTh !== undefined) process.env.TELEHARNESS_CLAUDE_BIN = prevTh;
    else delete process.env.TELEHARNESS_CLAUDE_BIN;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
