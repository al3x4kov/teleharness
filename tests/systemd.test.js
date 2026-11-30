// FEAT-21.5: L1 unit-тесты lib/systemd.js (валидация, self-protection, read-only default,
// allowlist, редакция секретов, permission-denied диагностика, SSE батчинг и SIGTERM cleanup).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  createSystemdManager,
  isValidUnitName,
  isSelfProtected,
  isJournalPermissionDenied,
  detectLineLevel,
} from "../lib/systemd.js";

function fakeChild() {
  const ch = new EventEmitter();
  ch.stdout = new EventEmitter();
  ch.stderr = new EventEmitter();
  ch.killed = false;
  ch.exitCode = null;
  ch.signals = [];
  ch.kill = (sig) => {
    ch.signals.push(sig);
    ch.killed = true;
    return true;
  };
  return ch;
}

function fakeRes() {
  const r = new EventEmitter();
  r.status = 0;
  r.headers = {};
  r.chunks = [];
  r.writableEnded = false;
  r.writeHead = (s, h) => { r.status = s; r.headers = h || {}; };
  r.write = (c) => { r.chunks.push(String(c)); };
  r.end = (c) => { if (c) r.chunks.push(String(c)); r.writableEnded = true; };
  return r;
}

test("isValidUnitName отклоняет shell-инъекции, флаги и traversal", () => {
  assert.equal(isValidUnitName("teleharness-web.service"), true);
  assert.equal(isValidUnitName("user@1000.service"), true);
  assert.equal(isValidUnitName("teleharness_backup.timer"), true);
  assert.equal(isValidUnitName("foo;rm -rf /"), false);
  assert.equal(isValidUnitName("teleharness-web.service && id"), false);
  assert.equal(isValidUnitName("$(whoami)"), false);
  assert.equal(isValidUnitName("-p"), false);
  assert.equal(isValidUnitName("--all"), false);
  assert.equal(isValidUnitName("../etc/passwd"), false);
  assert.equal(isValidUnitName(""), false);
  assert.equal(isValidUnitName("a".repeat(129)), false);
});

test("isSelfProtected защищает teleharness-web, teleharness-edge, teleharness-web, sshd, systemd-*", () => {
  for (const u of [
    "teleharness-web.service",
    "teleharness-web",
    "teleharness-edge.service",
    "teleharness-web.service",
    "teleharness-edge.service",
    "sshd.service",
    "ssh.service",
    "systemd-journald.service",
    "systemd-logind.service",
  ]) {
    assert.equal(isSelfProtected(u), true, u);
  }
  for (const u of ["teleharness-opencode.service", "teleharness-backup.service", "nginx.service"]) {
    assert.equal(isSelfProtected(u), false, u);
  }
});

test("graceful degradation на non-Linux и при отсутствии systemd", async () => {
  const nonLinux = createSystemdManager({ platform: "win32", hasSystemdDir: () => false });
  assert.deepEqual(nonLinux.checkAvailability(), { available: false, reason: "non_linux", platform: "win32" });
  const st = nonLinux.getStatus();
  assert.equal(st.available, false);
  assert.equal(st.reason, "non_linux");
  assert.equal(st.readOnly, true);

  const act = await nonLinux.runUnitAction("teleharness-opencode.service", "restart");
  assert.equal(act.status, 503);
  assert.equal(act.code, "non_linux");

  const noSd = createSystemdManager({ platform: "linux", hasSystemdDir: () => false });
  assert.deepEqual(noSd.checkAvailability(), { available: false, reason: "no_systemd", platform: "linux" });
  const units = await noSd.listUnits();
  assert.equal(units.available, false);
  assert.deepEqual(units.stack, []);
});

test("runUnitAction: self_protected срабатывает ДО allowlist, read-only по умолчанию даёт 403 not_allowed", async () => {
  const calls = [];
  const execFile = async (cmd, args) => {
    calls.push([cmd, args]);
    return { ok: true, code: 0, stdout: "Id=teleharness-opencode.service\nActiveState=active\nSubState=running\nLoadState=loaded\n", stderr: "" };
  };

  // Даже если админ ошибочно внёс teleharness-web.service и sshd.service в allowlist — всегда 403 self_protected!
  const mgr = createSystemdManager({
    platform: "linux",
    hasSystemdDir: () => true,
    env: { TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST: "teleharness-web.service,teleharness-edge.service,sshd.service,systemd-journald.service,teleharness-opencode.service" },
    execFile,
  });

  // getStatus отфильтровывает self-protected из allowlist
  const st = mgr.getStatus();
  assert.equal(st.readOnly, false);
  assert.deepEqual(st.allowlist, ["teleharness-opencode.service"]);

  for (const prot of ["teleharness-web.service", "teleharness-edge.service", "sshd.service", "systemd-journald.service"]) {
    const r = await mgr.runUnitAction(prot, "restart");
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.code, "self_protected", prot);
  }
  assert.equal(calls.length, 0, "systemctl не вызывается для защищённых юнитов");

  // Некорректное имя и действие → 400
  assert.equal((await mgr.runUnitAction("foo;id", "restart")).status, 400);
  assert.equal((await mgr.runUnitAction("teleharness-opencode.service", "kill")).status, 400);

  // Юнит из allowlist успешно перезапускается через execFile без shell
  const okRes = await mgr.runUnitAction("teleharness-opencode.service", "restart");
  assert.equal(okRes.ok, true);
  assert.deepEqual(calls[0], ["systemctl", ["restart", "teleharness-opencode.service"]]);

  // Дефолтный read-only режим (пустой allowlist) запрещает любые действия с 403 not_allowed
  const roMgr = createSystemdManager({ platform: "linux", hasSystemdDir: () => true, env: {}, execFile });
  assert.equal(roMgr.getStatus().readOnly, true);
  const roRes = await roMgr.runUnitAction("teleharness-opencode.service", "restart");
  assert.equal(roRes.ok, false);
  assert.equal(roRes.status, 403);
  assert.equal(roRes.code, "not_allowed");
});

test("runUnitAction при ошибке возвращает 500 action_failed и отредактированный tail", async () => {
  const execFile = async (cmd, args) => {
    if (cmd === "systemctl" && args[0] === "restart") {
      return { ok: false, code: 1, stdout: "", stderr: "Failed with token Bearer sk-secret12345678901234567890" };
    }
    if (cmd === "journalctl") {
      return {
        ok: true,
        code: 0,
        stdout: "2026-11-30T12:00:00+03:00 srv teleharness[1]: ERROR token=ghp_1234567890abcdefghij1234567890abcdef\n",
        stderr: "",
      };
    }
    return { ok: true, code: 0, stdout: "", stderr: "" };
  };
  const mgr = createSystemdManager({
    platform: "linux",
    hasSystemdDir: () => true,
    env: { TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST: "teleharness-opencode.service" },
    execFile,
  });
  const res = await mgr.runUnitAction("teleharness-opencode.service", "restart");
  assert.equal(res.ok, false);
  assert.equal(res.status, 500);
  assert.equal(res.code, "action_failed");
  assert.equal(res.error.includes("sk-secret12345678901234567890"), false);
  assert.ok(res.error.includes("[REDACTED]"));
  assert.equal(res.tail.length, 1);
  assert.equal(res.tail[0].redacted, true);
  assert.equal(res.tail[0].text.includes("ghp_"), false);
});

test("readJournal редактирует секреты и распознаёт permission-denied для systemd-journal", async () => {
  const execFileOk = async () => ({
    ok: true,
    code: 0,
    stdout: [
      "2026-11-30T12:00:01+03:00 h app[1]: normal startup ok",
      "2026-11-30T12:00:02+03:00 h app[1]: WARN Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb",
      "2026-11-30T12:00:03+03:00 h app[1]: ERROR bot_token=123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi",
    ].join("\n"),
    stderr: "",
  });
  const mgrOk = createSystemdManager({ platform: "linux", hasSystemdDir: () => true, execFile: execFileOk });
  const j = await mgrOk.readJournal({ unit: "teleharness-web.service", since: "1h", priority: "all" });
  assert.equal(j.ok, true);
  assert.equal(j.journalAccess, "ok");
  assert.equal(j.lines.length, 3);
  assert.equal(j.redactedCount, 2);
  assert.equal(j.lines[1].level, "warn");
  assert.equal(j.lines[2].level, "err");
  for (const l of j.lines) {
    assert.equal(l.text.includes("eyJhbGciOi"), false);
    assert.equal(l.text.includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ"), false);
  }

  // Permission denied detection
  assert.equal(isJournalPermissionDenied("No journal files were opened due to insufficient permissions."), true);
  const mgrDenied = createSystemdManager({
    platform: "linux",
    hasSystemdDir: () => true,
    serviceUser: "teleharness",
    execFile: async () => ({
      ok: false,
      code: 1,
      stdout: "",
      stderr: "Hint: You are currently not seeing messages from other users and the system.\nNo journal files were opened due to insufficient permissions.",
    }),
  });
  const jd = await mgrDenied.readJournal({ unit: "teleharness-web.service" });
  assert.equal(jd.ok, true);
  assert.equal(jd.journalAccess, "denied");
  assert.equal(jd.hintCmd, "sudo usermod -aG systemd-journal teleharness && sudo systemctl restart teleharness-web");
  assert.deepEqual(jd.lines, []);
});

test("streamJournal: батчинг, редакция, лимит 2 потоков (429) и гарантированный SIGTERM при req.close", async () => {
  const children = [];
  const mgr = createSystemdManager({
    platform: "linux",
    hasSystemdDir: () => true,
    batchMs: 30,
    maxLinesPerBatch: 2,
    maxStreams: 2,
    spawn: () => {
      const ch = fakeChild();
      children.push(ch);
      return ch;
    },
  });

  const req1 = new EventEmitter();
  const res1 = fakeRes();
  mgr.streamJournal({ unit: "teleharness-web.service" }, req1, res1);
  assert.equal(res1.status, 200);
  assert.equal(children.length, 1);

  // Отправляем 3 строки в один батч (maxLinesPerBatch=2 → 1 dropped + редакция токена)
  children[0].stdout.emit(
    "data",
    Buffer.from(
      "line1 ok\n" +
      "line2 ERROR Authorization: Bearer secretToken123456789012345\n" +
      "line3 overflow\n",
    ),
  );
  await new Promise((r) => setTimeout(r, 60));
  const joined = res1.chunks.join("");
  assert.ok(joined.includes("event: ready"));
  assert.ok(joined.includes("event: lines"));
  assert.ok(joined.includes('"dropped":1'));
  assert.equal(joined.includes("secretToken123456789012345"), false);
  assert.ok(joined.includes("[REDACTED]"));

  // Второй поток разрешён, третий → 429 stream_limit
  const req2 = new EventEmitter();
  const res2 = fakeRes();
  mgr.streamJournal({ unit: "teleharness-opencode.service" }, req2, res2);
  assert.equal(res2.status, 200);

  const req3 = new EventEmitter();
  const res3 = fakeRes();
  mgr.streamJournal({ unit: "teleharness-edge.service" }, req3, res3);
  assert.equal(res3.status, 429);
  assert.ok(res3.chunks.join("").includes("stream_limit"));

  // Закрытие req1/req2 → SIGTERM дочерним процессам
  req1.emit("close");
  req2.emit("close");
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
  assert.deepEqual(children[1].signals, ["SIGTERM"]);

  // Проверка detectLineLevel
  assert.equal(detectLineLevel("INFO started"), "info");
  assert.equal(detectLineLevel("WARNING slow"), "warn");
  assert.equal(detectLineLevel("FATAL crash"), "err");
});

test("listUnits и listTimers корректно парсят JSON-вывод systemctl и флаги selfProtected/manageable", async () => {
  const nowMs = Date.UTC(2026, 10, 30, 15, 0, 0);
  const execFile = async (cmd, args) => {
    if (cmd === "systemctl" && args[0] === "list-units" && args.includes("--failed")) {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify([{ unit: "teleharness-migrate.service", load: "loaded", active: "failed", sub: "failed", description: "Migration" }]),
        stderr: "",
      };
    }
    if (cmd === "systemctl" && args[0] === "list-units") {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify([
          { unit: "teleharness-web.service", load: "loaded", active: "active", sub: "running", description: "Portal" },
          { unit: "teleharness-opencode.service", load: "loaded", active: "active", sub: "running", description: "OpenCode" },
        ]),
        stderr: "",
      };
    }
    if (cmd === "systemctl" && args[0] === "list-timers") {
      return {
        ok: true,
        code: 0,
        stdout: JSON.stringify([
          { next: (nowMs + 3600_000) * 1000, last: (nowMs - 3600_000) * 1000, unit: "teleharness-backup.timer", activates: "teleharness-backup.service" },
        ]),
        stderr: "",
      };
    }
    if (cmd === "systemctl" && args[0] === "show") {
      return {
        ok: true,
        code: 0,
        stdout: [
          `Id=teleharness-web.service\nActiveState=active\nSubState=running\nLoadState=loaded\nMemoryCurrent=104857600\nNRestarts=0\nActiveEnterTimestampMonotonic=0\nActiveEnterTimestamp=${(nowMs - 600_000) * 1000}\nResult=success`,
          `Id=teleharness-opencode.service\nActiveState=active\nSubState=running\nLoadState=loaded\nMemoryCurrent=209715200\nNRestarts=2\nResult=success`,
          `Id=teleharness-backup.service\nActiveState=inactive\nSubState=dead\nLoadState=loaded\nResult=success\nDescription=Daily Backup`,
        ].join("\n\n"),
        stderr: "",
      };
    }
    return { ok: true, code: 0, stdout: "", stderr: "" };
  };

  const mgr = createSystemdManager({
    platform: "linux",
    hasSystemdDir: () => true,
    env: { TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST: "teleharness-web.service,teleharness-opencode.service" },
    execFile,
    now: () => nowMs,
  });

  const u = await mgr.listUnits();
  assert.equal(u.failedCount, 1);
  assert.equal(u.failed[0].unit, "teleharness-migrate.service");
  const web = u.stack.find((x) => x.unit === "teleharness-web.service");
  const oc = u.stack.find((x) => x.unit === "teleharness-opencode.service");
  assert.equal(web.selfProtected, true);
  assert.equal(web.canManage, false, "selfProtected никогда не canManage");
  assert.equal(oc.selfProtected, false);
  assert.equal(oc.canManage, true);
  assert.equal(oc.restarts, 2);

  const t = await mgr.listTimers();
  assert.equal(t.timers.length, 1);
  assert.equal(t.timers[0].unit, "teleharness-backup.timer");
  assert.equal(t.timers[0].activates, "teleharness-backup.service");
  assert.equal(t.timers[0].isStack, true);
  assert.equal(t.timers[0].lastFailed, false);
});
