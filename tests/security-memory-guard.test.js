import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MANDATORY_PATTERNS,
  classifyPath,
  loadProtectedConfig,
  reconcileProtected,
  saveProtectedConfig,
  sha256Buffer,
  snapshotProtected,
} from "../lib/security/memory-guard.js";
import { createPendingStore } from "../lib/security/pending-changes.js";
import { decideMemoryGuard } from "../lib/memory-guard-hook.mjs";
import { withMemoryGuardHook } from "../lib/claude-tenant.js";

test("FEAT-20.5 (Task 3.1, 3.5): classifyPath catches lexical, .., case, symlink, hardlink, and mandatory .git/hooks", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-mg-"));
  try {
    const root = path.join(dir, "work");
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
    mkdirSync(path.join(root, "sub"), { recursive: true });
    writeFileSync(path.join(root, "CLAUDE.md"), "# rules\n");
    writeFileSync(path.join(root, ".git", "config"), "[core]\n");
    writeFileSync(path.join(root, "normal.txt"), "ok\n");
    symlinkSync(path.join(root, "CLAUDE.md"), path.join(root, "alias-sym.txt"));
    linkSync(path.join(root, "CLAUDE.md"), path.join(root, "alias-hard.txt"));

    assert.equal(classifyPath(path.join(root, "CLAUDE.md"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, "claude.md"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, "sub", "..", "CLAUDE.md"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, ".git", "hooks", "pre-commit"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, ".git", "config"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, "alias-sym.txt"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, "alias-sym.txt"), { root }).via, "symlink");
    assert.equal(classifyPath(path.join(root, "alias-hard.txt"), { root }).protected, true);
    assert.equal(classifyPath(path.join(root, "alias-hard.txt"), { root }).via, "hardlink");
    assert.equal(classifyPath(path.join(root, "normal.txt"), { root }).protected, false);

    // Mandatory patterns cannot be removed via saveProtectedConfig
    const dataDir = path.join(dir, "data");
    const saved = saveProtectedConfig(dataDir, ["AGENTS.md"]);
    for (const m of MANDATORY_PATTERNS) {
      assert.ok(saved.patterns.includes(m), `mandatory pattern ${m} must remain`);
    }
    const loaded = loadProtectedConfig(dataDir);
    assert.ok(loaded.patterns.includes(".git/hooks/**"));
    assert.ok(loaded.patterns.includes(".git/config"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-20.5 (Task 3.2): memory-guard-hook asks in ask mode and stages+denies in defer mode", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-mgh-"));
  try {
    const root = path.join(dir, "work");
    const dataDir = path.join(dir, "data");
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, "CLAUDE.md"), "v1\n");

    const askRes = decideMemoryGuard(
      { tool_name: "Write", tool_input: { file_path: path.join(root, "CLAUDE.md"), content: "v2\n" } },
      { root, dataDir, userId: "u1", mode: "ask" },
    );
    assert.equal(askRes.hookSpecificOutput.permissionDecision, "ask");

    const deferRes = decideMemoryGuard(
      { tool_name: "Write", tool_input: { file_path: path.join(root, "CLAUDE.md"), content: "v2\n" } },
      { root, dataDir, userId: "u1", chatId: "c1", mode: "defer" },
    );
    assert.equal(deferRes.hookSpecificOutput.permissionDecision, "deny");
    const pending = createPendingStore({ dataDir }).list({ userId: "u1", status: "pending" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].relPath, "CLAUDE.md");

    // Non-protected file allowed
    const okRes = decideMemoryGuard(
      { tool_name: "Write", tool_input: { file_path: path.join(root, "app.js"), content: "1\n" } },
      { root, dataDir, userId: "u1", mode: "ask" },
    );
    assert.equal(okRes.hookSpecificOutput.permissionDecision, "allow");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-20.5 (Task 3.3, 3.4): pending atomic apply with sha256 409 conflict & post-shell .git/hooks reconciliation", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-pend-"));
  try {
    const root = path.join(dir, "work");
    const dataDir = path.join(dir, "data");
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(path.join(root, "CLAUDE.md"), "original\n");
    const store = createPendingStore({ dataDir });

    // 1. Atomic apply succeeds when sha256 matches, invoking turn-undo backup
    let backedUp = null;
    const origSha = sha256Buffer(Buffer.from("original\n"));
    const c1 = store.stage({ userId: "u1", chatId: "c1", root, relPath: "CLAUDE.md", origSha256: origSha, proposedContent: "updated\n" });
    const app1 = store.apply(c1.id, { userId: "u1", onBackup: (b) => { backedUp = b; } });
    assert.equal(app1.ok, true);
    assert.equal(readFileSync(path.join(root, "CLAUDE.md"), "utf8"), "updated\n");
    assert.equal(backedUp?.relPath, "CLAUDE.md");

    // 2. Apply returns 409 when file changed concurrently
    const sha2 = sha256Buffer(Buffer.from("updated\n"));
    const c2 = store.stage({ userId: "u1", chatId: "c1", root, relPath: "CLAUDE.md", origSha256: sha2, proposedContent: "agent-edit\n" });
    writeFileSync(path.join(root, "CLAUDE.md"), "user-manual-edit\n");
    const conflict = store.apply(c2.id, { userId: "u1" });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.code, "file_changed_conflict");
    assert.equal(readFileSync(path.join(root, "CLAUDE.md"), "utf8"), "user-manual-edit\n");

    // 3. Post-shell reconciliation intercepts .git/hooks/pre-commit, unlinks it, and stages pending
    const snap = snapshotProtected(root);
    writeFileSync(path.join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho pwn\n");
    const staged = reconcileProtected(root, snap, { pendingStore: store, userId: "admin", chatId: "c-admin" });
    assert.equal(staged.length, 1);
    assert.equal(staged[0].relPath, ".git/hooks/pre-commit");
    assert.throws(() => readFileSync(path.join(root, ".git", "hooks", "pre-commit")), "new unapproved hook must be removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-20.5 (Task 3.2): withMemoryGuardHook wires ask/defer mode, dataDir, userId, and chatId", () => {
  const deferHooks = withMemoryGuardHook(null, { root: "/tmp/proj", dataDir: "/tmp/data", userId: "admin", chatId: "chat-1", mode: "defer" });
  assert.equal(deferHooks.PreToolUse.length, 1);
  const cmd = deferHooks.PreToolUse[0].hooks[0].command;
  assert.match(cmd, /--mode defer/);
  assert.match(cmd, /--data-dir .*\/tmp\/data/);
  assert.match(cmd, /--user .*admin/);
  assert.match(cmd, /--chat .*chat-1/);

  const askHooks = withMemoryGuardHook(null, { root: "/tmp/proj", mode: "ask" });
  assert.match(askHooks.PreToolUse[0].hooks[0].command, /--mode ask/);
});
