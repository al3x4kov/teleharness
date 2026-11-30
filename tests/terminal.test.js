import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { TerminalManager, isTerminalEnabled, parseIdleTimeoutMs } from "../lib/terminal.js";

function waitFor(pred, timeoutMs = 4000, stepMs = 30) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + timeoutMs;
    const tick = () => {
      if (pred()) return resolve();
      if (Date.now() > end) return reject(new Error("waitFor timeout"));
      setTimeout(tick, stepMs);
    };
    tick();
  });
}

test("FEAT-21.4 helpers: TELEHARNESS_TERMINAL=0 disables terminal; parseIdleTimeoutMs clamps 1..240", () => {
  const off = isTerminalEnabled({ TELEHARNESS_TERMINAL: "0" });
  assert.equal(off.enabled, false);
  assert.equal(off.reason, "terminal_disabled");

  assert.equal(parseIdleTimeoutMs({}), 30 * 60_000);
  assert.equal(parseIdleTimeoutMs({ TELEHARNESS_TERMINAL_IDLE_MIN: "15" }), 15 * 60_000);
  assert.equal(parseIdleTimeoutMs({ TELEHARNESS_TERMINAL_IDLE_MIN: "999" }), 240 * 60_000);
});

test("FEAT-21.4 TerminalManager: PTY echo, resize, reconnect ring buffer, flood control, 4-session limit, cwd ENOENT, disabled 503", async () => {
  const disabledMgr = new TerminalManager({ env: { TELEHARNESS_TERMINAL: "0" }, homeDir: os.tmpdir() });
  const rOff = disabledMgr.create({ directory: os.tmpdir() });
  assert.equal(rOff.ok, false);
  assert.equal(rOff.status, 503);
  assert.equal(rOff.code, "terminal_disabled");
  disabledMgr.shutdown();

  if (process.platform === "win32") return; // POSIX PTY tests only on Linux/macOS

  const mgr = new TerminalManager({ env: {}, homeDir: os.tmpdir(), maxSessions: 4, ringBytes: 8 * 1024 });
  try {
    // ENOENT cwd -> 400 with fallbackDir
    const badDir = mgr.create({ directory: path.join(os.tmpdir(), "nonexistent-th-dir-xyz-999") });
    assert.equal(badDir.ok, false);
    assert.equal(badDir.status, 400);
    assert.equal(badDir.code, "cwd_not_found");
    assert.equal(badDir.fallbackDir, os.tmpdir());

    // Create 1st session, run echo, verify output and ring buffer reconnect
    const c1 = mgr.create({ directory: os.tmpdir(), cols: 80, rows: 24, shell: "/bin/sh" });
    assert.equal(c1.ok, true);
    const s1 = mgr.get(c1.session.id);
    let out1 = "";
    const unsub1 = s1.subscribe({
      send: (evt) => {
        if (evt.type === "snapshot" || evt.type === "data") out1 += evt.data;
      },
      onClose: () => {},
    });

    s1.resize(100, 30);
    s1.write("echo TELEHARNESS_PTY_OK_42\n");
    await waitFor(() => out1.includes("TELEHARNESS_PTY_OK_42"));
    unsub1();

    // Reconnect (simulates F5 / LTE drop): snapshot must contain previous output
    let reconnectedSnap = "";
    const unsub2 = s1.subscribe({
      send: (evt) => {
        if (evt.type === "snapshot") reconnectedSnap += evt.data;
      },
      onClose: () => {},
    });
    assert.ok(reconnectedSnap.includes("TELEHARNESS_PTY_OK_42"), "reconnected snapshot preserves output");
    unsub2();

    // Flood test (`yes`): ring buffer stays strictly <= ringBytes and kill cleans up cleanly
    s1.write("yes FLOOD_LINE_1234567890\n");
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(s1.ringSize <= 8 * 1024, `ring size ${s1.ringSize} must stay <= 8192`);
    mgr.close(s1.id, { force: true });
    assert.equal(s1.alive, false);
    assert.equal(s1.ringSize, 0, "ring buffer wiped to 0 on close");

    // 4-session limit -> 5th returns 429 max_sessions
    const ids = [];
    for (let i = 0; i < 4; i += 1) {
      const r = mgr.create({ directory: os.tmpdir(), shell: "/bin/sh" });
      assert.equal(r.ok, true, `session ${i + 1}`);
      ids.push(r.session.id);
    }
    const r5 = mgr.create({ directory: os.tmpdir(), shell: "/bin/sh" });
    assert.equal(r5.ok, false);
    assert.equal(r5.status, 429);
    assert.equal(r5.code, "max_sessions");
    assert.equal(r5.sessions.length, 4);

    // Tickets are single-use
    const t = mgr.issueTicket(ids[0], "admin");
    assert.ok(t?.ticket);
    assert.equal(mgr.consumeTicket(t.ticket, ids[0], "admin"), true);
    assert.equal(mgr.consumeTicket(t.ticket, ids[0], "admin"), false, "ticket must be single-use");
  } finally {
    mgr.shutdown();
  }
});
