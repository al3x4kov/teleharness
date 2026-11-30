// FEAT-21.1: L1 unit tests for lib/openspec.js and lib/beads.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  archiveChange,
  computeGitDrift,
  extractTitle,
  getCanonicalSpec,
  getChangeDetail,
  initOpenspec,
  parseTasks,
  safeReadText,
  scanProjectSpecs,
  toggleTaskCheckbox,
  validateChange,
} from "../lib/openspec.js";
import { inspectBeads, listBeads } from "../lib/beads.js";

const execFileAsync = promisify(execFile);

async function mkTmp(prefix = "teleharness-openspec-") {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function seedValidChange(root, id = "demo-change", { allDone = false } = {}) {
  const dir = path.join(root, "openspec", "changes", id);
  await fs.mkdir(path.join(dir, "specs", "demo-cap"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "proposal.md"),
    `# Demo Change\n\n## Цель\nОписание.\n\n## Out of Scope\n- Не делаем X.\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "design.md"),
    `# Дизайн\nПодход.\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "tasks.md"),
    `# Задачи\n\n## 1. Бэкенд\n- [x] Сделать парсер\n- [${allDone ? "x" : " "}] Добавить роуты\n\n## 2. Тесты\n- [${allDone ? "x" : " "}] Написать тесты\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "specs", "demo-cap", "spec.md"),
    `# Demo Cap\n\n## ADDED Requirements\n\n### Requirement: Demo behavior\nСистема SHALL обрабатывать запрос.\n\n#### Scenario: Happy path\n- **GIVEN** валидный вход\n- **WHEN** клиент вызывает API\n- **THEN** сервер отвечает 200.\n`,
    "utf8",
  );
  return dir;
}

test("parseTasks: counts done/total, preserves line numbers, ignores fenced code blocks", () => {
  const md = [
    "# Задачи",
    "",
    "## 1. Основное",
    "- [x] Первая задача",
    "- [ ] Вторая задача",
    "```markdown",
    "- [ ] Не настоящая задача в примере",
    "- [x] Тоже пример",
    "```",
    "## 2. Финал",
    "- [X] Третья задача",
  ].join("\n");

  const parsed = parseTasks(md);
  assert.equal(parsed.total, 3);
  assert.equal(parsed.done, 2);
  assert.equal(parsed.percent, 67);
  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.items[0].line, 4);
  assert.equal(parsed.items[0].checked, true);
  assert.equal(parsed.items[1].line, 5);
  assert.equal(parsed.items[1].checked, false);
  assert.equal(parsed.items[2].line, 11);
  assert.equal(parsed.items[2].checked, true);
});

test("validateChange & scanProjectSpecs: valid change passes with 0 errors; invalid flags exact issues", async () => {
  const root = await mkTmp();
  try {
    await seedValidChange(root, "valid-one");

    // Seed an invalid change (N-3)
    const badDir = path.join(root, "openspec", "changes", "broken-one");
    await fs.mkdir(path.join(badDir, "specs", "bad-cap"), { recursive: true });
    await fs.writeFile(path.join(badDir, "proposal.md"), "# Broken\nНет секции вне скоупа.\n", "utf8");
    await fs.writeFile(path.join(badDir, "tasks.md"), "# Задачи\nПустой список.\n", "utf8");
    await fs.writeFile(path.join(badDir, "specs", "bad-cap", "spec.md"), "# Bad\nПросто текст.\n", "utf8");

    // Seed a canonical spec
    await fs.mkdir(path.join(root, "openspec", "specs", "core-ui"), { recursive: true });
    await fs.writeFile(
      path.join(root, "openspec", "specs", "core-ui", "spec.md"),
      "# Core UI\n\n### Requirement: Render\nUI SHALL render.\n\n#### Scenario: Open\n- **GIVEN** A\n- **WHEN** B\n- **THEN** C\n",
      "utf8",
    );

    const scan = await scanProjectSpecs(root);
    assert.equal(scan.hasOpenspec, true);
    assert.equal(scan.summary.active, 2);
    assert.equal(scan.summary.specs, 1);
    assert.equal(scan.summary.errorChanges, 1);

    // Errors sorted first
    assert.equal(scan.changes[0].id, "broken-one");
    assert.equal(scan.changes[0].validation.ok, false);
    const badCodes = new Set(scan.changes[0].validation.errors.map((e) => e.code));
    assert.ok(badCodes.has("missing_out_of_scope"));
    assert.ok(badCodes.has("empty_tasks"));
    assert.ok(badCodes.has("missing_delta_heading"));
    assert.ok(badCodes.has("missing_shall"));
    assert.ok(badCodes.has("missing_scenario"));

    assert.equal(scan.changes[1].id, "valid-one");
    assert.equal(scan.changes[1].validation.ok, true);
    assert.equal(scan.changes[1].tasks.done, 1);
    assert.equal(scan.changes[1].tasks.total, 3);

    const spec = await getCanonicalSpec(root, "core-ui");
    assert.equal(spec.ok, true);
    assert.equal(spec.requirementsCount, 1);
    assert.equal(spec.scenariosCount, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("security & negative guards: symlink escape (N-6), >1MB file (N-7), invalid UTF-8, empty dir (N-1)", async () => {
  const root = await mkTmp();
  const outside = await mkTmp("teleharness-outside-");
  try {
    // N-1: project without openspec/
    const emptyScan = await scanProjectSpecs(root);
    assert.equal(emptyScan.hasOpenspec, false);
    assert.deepEqual(emptyScan.changes, []);

    // N-6: symlink pointing outside root
    const secretFile = path.join(outside, "secret.txt");
    await fs.writeFile(secretFile, "TOP_SECRET_VALUE", "utf8");
    const evilDir = path.join(root, "openspec", "changes", "evil-link");
    await fs.mkdir(evilDir, { recursive: true });
    await fs.symlink(secretFile, path.join(evilDir, "proposal.md"));

    const symRead = await safeReadText(root, "openspec/changes/evil-link/proposal.md");
    assert.equal(symRead.ok, false);
    assert.equal(symRead.unsafe, true);
    assert.equal(symRead.error, "symlink_escape");

    const valEvil = await validateChange(root, "evil-link");
    assert.equal(valEvil.ok, false);
    assert.ok(valEvil.errors.some((e) => e.code === "symlink_escape"));

    // N-7: oversized file (>1MB)
    const bigDir = path.join(root, "openspec", "changes", "big-file");
    await fs.mkdir(bigDir, { recursive: true });
    await fs.writeFile(path.join(bigDir, "proposal.md"), "A".repeat(1024 * 1024 + 512), "utf8");
    const bigRead = await safeReadText(root, "openspec/changes/big-file/proposal.md");
    assert.equal(bigRead.ok, false);
    assert.equal(bigRead.tooLarge, true);

    // Invalid UTF-8 bytes
    const badUtfDir = path.join(root, "openspec", "changes", "bad-utf");
    await fs.mkdir(badUtfDir, { recursive: true });
    await fs.writeFile(path.join(badUtfDir, "proposal.md"), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
    const utfRead = await safeReadText(root, "openspec/changes/bad-utf/proposal.md");
    assert.equal(utfRead.ok, true);
    assert.equal(utfRead.invalidUtf8, true);

    // Full scan must succeed without crashing on any of these
    const scan = await scanProjectSpecs(root);
    assert.equal(scan.hasOpenspec, true);
    assert.equal(scan.changes.length, 3);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("toggleTaskCheckbox: optimistic sha256 lock prevents overwriting concurrent edits (N-2)", async () => {
  const root = await mkTmp();
  try {
    await seedValidChange(root, "race-test");
    const detail1 = await getChangeDetail(root, "race-test");
    assert.equal(detail1.ok, true);
    const sha1 = detail1.tasksSha256;
    assert.match(sha1, /^[a-f0-9]{64}$/);
    const openItem = detail1.tasks.items.find((it) => !it.checked);
    assert.ok(openItem);

    // Happy path toggle
    const toggled = await toggleTaskCheckbox(root, "race-test", {
      line: openItem.line,
      checked: true,
      sha256: sha1,
    });
    assert.equal(toggled.ok, true);
    assert.equal(toggled.tasks.done, 2);
    assert.notEqual(toggled.sha256, sha1);

    // Concurrent external edit on disk (agent writes a note)
    const tasksPath = path.join(root, "openspec", "changes", "race-test", "tasks.md");
    await fs.appendFile(tasksPath, "\n- [ ] Новая задача от агента\n", "utf8");

    // Stale sha256 must return 409 Conflict without overwriting the agent's line
    const conflict = await toggleTaskCheckbox(root, "race-test", {
      line: openItem.line,
      checked: false,
      sha256: toggled.sha256,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.tasks.total, 4);

    const diskContent = await fs.readFile(tasksPath, "utf8");
    assert.ok(diskContent.includes("Новая задача от агента"), "concurrent agent edit preserved");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("archiveChange: blocks open tasks/errors/busy (422), moves atomically, detects collision (409) with -2 suffix (N-8)", async () => {
  const root = await mkTmp();
  try {
    await seedValidChange(root, "my-feat", { allDone: false });

    // Open tasks → 422
    const blockedOpen = await archiveChange(root, "my-feat", { today: "2026-11-30" });
    assert.equal(blockedOpen.ok, false);
    assert.equal(blockedOpen.status, 422);
    assert.ok(blockedOpen.blockers.some((b) => b.code === "open_tasks"));

    // Mark all done
    await seedValidChange(root, "my-feat", { allDone: true });

    // Busy turn → 422
    const blockedBusy = await archiveChange(root, "my-feat", { busy: true, today: "2026-11-30" });
    assert.equal(blockedBusy.ok, false);
    assert.equal(blockedBusy.status, 422);
    assert.ok(blockedBusy.blockers.some((b) => b.code === "active_turn"));

    // Happy archive
    const ok1 = await archiveChange(root, "my-feat", { today: "2026-11-30" });
    assert.equal(ok1.ok, true);
    assert.equal(ok1.archivedName, "2026-11-30-my-feat");

    // Re-seed same id → collision 409 suggesting -2
    await seedValidChange(root, "my-feat", { allDone: true });
    const col = await archiveChange(root, "my-feat", { today: "2026-11-30" });
    assert.equal(col.ok, false);
    assert.equal(col.status, 409);
    assert.equal(col.code, "archive_exists");
    assert.equal(col.suggestedSuffix, "-2");

    // Retry with -2 succeeds
    const ok2 = await archiveChange(root, "my-feat", { suffix: "-2", today: "2026-11-30" });
    assert.equal(ok2.ok, true);
    assert.equal(ok2.archivedName, "2026-11-30-my-feat-2");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("initOpenspec: creates structure cleanly and never overwrites existing config.yaml", async () => {
  const root = await mkTmp();
  try {
    const res1 = await initOpenspec(root);
    assert.equal(res1.ok, true);
    assert.ok(res1.created.includes("openspec/config.yaml"));

    const cfgPath = path.join(root, "openspec", "config.yaml");
    await fs.writeFile(cfgPath, "custom: keep-me\n", "utf8");

    const res2 = await initOpenspec(root);
    assert.equal(res2.ok, true);
    assert.ok(res2.existed.includes("openspec/config.yaml"));
    assert.equal(await fs.readFile(cfgPath, "utf8"), "custom: keep-me\n");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("computeGitDrift: returns not_git on plain folder and detects drift after code commit in git repo", async () => {
  const root = await mkTmp();
  try {
    await seedValidChange(root, "drift-test");
    const nonGit = await computeGitDrift(root, "openspec/changes/drift-test");
    assert.equal(nonGit.available, false);
    assert.equal(nonGit.status, "not_git");

    // Initialize git repo
    await execFileAsync("git", ["init"], { cwd: root });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: root });
    await execFileAsync("git", ["config", "user.name", "Tester"], { cwd: root });
    await execFileAsync("git", ["add", "."], { cwd: root });
    await execFileAsync("git", ["commit", "-m", "add spec", "--date", "2026-11-29T10:00:00Z"], {
      cwd: root,
      env: { ...process.env, GIT_COMMITTER_DATE: "2026-11-29T10:00:00Z" },
    });

    const synced = await computeGitDrift(root, "openspec/changes/drift-test");
    assert.equal(synced.available, true);
    assert.equal(synced.status, "synced");

    await fs.writeFile(path.join(root, "index.js"), "console.log(1);\n", "utf8");
    await execFileAsync("git", ["add", "index.js"], { cwd: root });
    await execFileAsync("git", ["commit", "-m", "code change", "--date", "2026-11-30T10:00:00Z"], {
      cwd: root,
      env: { ...process.env, GIT_COMMITTER_DATE: "2026-11-30T10:00:00Z" },
    });

    const drifted = await computeGitDrift(root, "openspec/changes/drift-test");
    assert.equal(drifted.available, true);
    assert.equal(drifted.status, "drifted");
    assert.ok(drifted.commitsBehind >= 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("lib/beads.js: graceful missing CLI (N-4), valid JSON parsing (P-5), invalid JSON & timeout (N-5)", async () => {
  const root = await mkTmp();
  try {
    // No .beads/
    const none = await listBeads(root, { bdBin: "nonexistent-bd-xyz-999" });
    assert.equal(none.hasBeadsDir, false);

    // With .beads/ but missing CLI
    await fs.mkdir(path.join(root, ".beads"), { recursive: true });
    const noCli = await listBeads(root, { bdBin: "nonexistent-bd-xyz-999" });
    assert.equal(noCli.hasBeadsDir, true);
    assert.equal(noCli.cliAvailable, false);
    assert.equal(noCli.error, null);

    const inspected = await inspectBeads(root, { bdBin: "nonexistent-bd-xyz-999" });
    assert.equal(inspected.hasBeadsDir, true);
    assert.equal(inspected.cliAvailable, false);

    if (process.platform !== "win32") {
      // Valid mock bd script
      const goodBin = path.join(root, "mock-bd-good.sh");
      await fs.writeFile(
        goodBin,
        `#!/bin/sh
if [ "$1" = "list" ]; then
  printf '[{"id":"bd-1","title":"Ready task","status":"open","priority":1},{"id":"bd-2","title":"Blocked task","status":"open","blocked_by":["bd-1"]},{"id":"bd-3","title":"Working task","status":"in_progress"},{"id":"bd-4","title":"Done task","status":"closed"}]'
elif [ "$1" = "ready" ]; then
  printf '[{"id":"bd-1","title":"Ready task","status":"open"}]'
else
  echo "bd 0.42.0"
fi
`,
        { mode: 0o755 },
      );
      const parsed = await listBeads(root, { bdBin: goodBin });
      assert.equal(parsed.cliAvailable, true);
      assert.equal(parsed.error, null);
      assert.equal(parsed.summary.ready, 1);
      assert.equal(parsed.summary.blocked, 1);
      assert.equal(parsed.summary.inProgress, 1);
      assert.equal(parsed.summary.closed, 1);
      assert.deepEqual(parsed.blocked[0].activeBlockers, ["bd-1"]);

      // Invalid JSON mock
      const badJsonBin = path.join(root, "mock-bd-badjson.sh");
      await fs.writeFile(badJsonBin, `#!/bin/sh\necho "{not-json"\n`, { mode: 0o755 });
      const badRes = await listBeads(root, { bdBin: badJsonBin });
      assert.equal(badRes.cliAvailable, true);
      assert.equal(badRes.error?.code, "invalid_json");

      // Timeout mock
      const slowBin = path.join(root, "mock-bd-slow.sh");
      await fs.writeFile(slowBin, `#!/bin/sh\nsleep 2\n`, { mode: 0o755 });
      const slowRes = await listBeads(root, { bdBin: slowBin, timeoutMs: 120 });
      assert.equal(slowRes.cliAvailable, true);
      assert.equal(slowRes.error?.code, "timeout");
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("FEAT-21.1: extractTitle cleans markdown backticks/prefixes/generic headings and scanProjectSpecs flags dirMissing", async () => {
  assert.equal(
    extractTitle("# Proposal: Исправление (`teleharness-backup.service`)", "fix-backup"),
    "Исправление (teleharness-backup.service)",
  );
  assert.equal(extractTitle("# Why\n\nSome text", "shared-portal-security"), "shared-portal-security");
  assert.equal(extractTitle("# Overview\n\nBody", "my-change"), "my-change");

  const missing = await scanProjectSpecs(path.join(os.tmpdir(), `teleharness-no-such-dir-${Date.now()}`));
  assert.equal(missing.dirMissing, true);
  assert.equal(missing.hasOpenspec, false);
});
