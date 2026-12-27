import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TelegramBridge,
  isDangerousCommand,
  isTelegramDisabledByEnv,
  parseMuteDuration,
  validateProxyUrl,
} from "../lib/telegram-bridge.js";

function createMockTgServer() {
  const calls = [];
  let nextResponse = {};
  let msgId = 100;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {}
      const m = /^\/bot([^/]+)\/([A-Za-z0-9_]+)$/.exec(req.url || "");
      const token = m ? decodeURIComponent(m[1]) : "";
      const method = m ? m[2] : "unknown";
      calls.push({ token, method, body });

      const custom = typeof nextResponse[method] === "function" ? nextResponse[method]({ token, body }) : nextResponse[method];
      if (custom) {
        res.writeHead(custom.status ?? 200, { "content-type": "application/json" });
        return res.end(JSON.stringify(custom.payload));
      }

      if (method === "getMe") {
        if (token === "bad-token") {
          res.writeHead(401, { "content-type": "application/json" });
          return res.end(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }));
        }
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, result: { id: 12345, is_bot: true, username: "teleharness_test_bot" } }));
      }
      if (method === "sendMessage") {
        msgId += 1;
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, result: { message_id: msgId, chat: { id: body.chat_id } } }));
      }
      if (method === "editMessageText" || method === "editMessageReplyMarkup" || method === "answerCallbackQuery") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, result: true }));
      }
      if (method === "getUpdates") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, result: [] }));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error_code: 404, description: "Not Found" }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        calls,
        setHandler(method, fn) {
          nextResponse[method] = fn;
        },
        reset() {
          calls.length = 0;
          nextResponse = {};
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("helpers: isDangerousCommand, isTelegramDisabledByEnv, validateProxyUrl, parseMuteDuration", () => {
  assert.equal(isDangerousCommand("rm -rf /tmp/foo"), true);
  assert.equal(isDangerousCommand("sudo apt update"), true);
  assert.equal(isDangerousCommand("git push origin main --force"), true);
  assert.equal(isDangerousCommand("npm run test:unit"), false);

  assert.equal(isTelegramDisabledByEnv({ TELEHARNESS_ENV: "stand" }).disabled, true);
  assert.equal(isTelegramDisabledByEnv({ TELEHARNESS_ENV: "stand" }).reason, "disabled_on_stand");
  assert.equal(isTelegramDisabledByEnv({ TELEHARNESS_TELEGRAM_DISABLE: "1" }).disabled, true);
  assert.equal(isTelegramDisabledByEnv({ TELEHARNESS_ENV: "stand", TELEHARNESS_TELEGRAM_ALLOW_STAND: "1" }).disabled, false);
  assert.equal(isTelegramDisabledByEnv({}).disabled, false);

  assert.equal(validateProxyUrl("").ok, true);
  assert.equal(validateProxyUrl("http://127.0.0.1:8080").ok, true);
  assert.equal(validateProxyUrl("ftp://bad").ok, false);

  assert.equal(parseMuteDuration("30m"), 30 * 60_000);
  assert.equal(parseMuteDuration("2h"), 2 * 3600_000);
  assert.equal(parseMuteDuration("bad"), null);
});

test("FEAT-21.3: config, write-only token mask, 0600 file, pairing, brute-force 5-attempt lockout, unauth ignore", async () => {
  const tg = await createMockTgServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), "th-tg-"));
  let fakeNow = 1_700_000_000_000;
  try {
    const bridge = new TelegramBridge({
      dataDir: dir,
      apiBase: tg.url,
      env: {},
      now: () => fakeNow,
      log: () => {},
      hooks: {
        getBoardSummary: async () => ({ counts: { needs: 2, working: 1, failed: 0, done: 3 }, topItems: [{ id: "ses_1", title: "Fix" }] }),
      },
    });

    // Invalid token -> 401, not saved
    const bad = await bridge.updateConfig({ botToken: "bad-token" });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 401);
    assert.equal(bridge.getStatus().hasToken, false);

    // Valid token -> verified, never exposed in getStatus()
    const good = await bridge.updateConfig({
      botToken: "123456:SECRET_TOKEN_XYZ9876",
      enabled: false, // don't start polling yet
      portalUrl: "https://portal.example/teleharness",
    });
    assert.equal(good.ok, true);
    const st = bridge.getStatus();
    assert.equal(st.hasToken, true);
    assert.equal(st.tokenMask, "••••9876");
    assert.equal(st.botUsername, "@teleharness_test_bot");
    assert.equal(JSON.stringify(st).includes("SECRET_TOKEN_XYZ9876"), false);

    if (process.platform !== "win32") {
      const mode = statSync(path.join(dir, "telegram.json")).mode & 0o777;
      assert.equal(mode, 0o600, "telegram.json must have 0600 permissions");
    }

    // Generate pair code
    const pc = bridge.generatePairCode();
    assert.equal(pc.ok, true);
    assert.equal(pc.code.length, 6);

    // Unauth /board ignored completely (0 sendMessage calls)
    tg.reset();
    await bridge.handleUpdate({ message: { chat: { id: 999 }, text: "/board" } });
    assert.equal(tg.calls.filter((c) => c.method === "sendMessage").length, 0);

    // 5 failed /pair attempts -> burns code & triggers 15-min cooldown + security alert
    for (let i = 0; i < 5; i += 1) {
      await bridge.handleUpdate({ message: { chat: { id: 999 }, from: { username: "intruder" }, text: "/pair WRONG1" } });
    }
    assert.equal(bridge.getStatus().pairCode, null);
    assert.ok(bridge.getStatus().pairCooldownUntil > fakeNow);
    assert.ok(bridge.getStatus().securityAlerts.some((a) => a.kind === "pair_bruteforce"));
    // Can't generate new pair code during cooldown
    const blocked = bridge.generatePairCode();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 429);

    // Advance past 15m cooldown, generate fresh code, pair legitimate owner
    fakeNow += 16 * 60_000;
    const pc2 = bridge.generatePairCode();
    assert.equal(pc2.ok, true);
    await bridge.handleUpdate({
      message: { chat: { id: 777 }, from: { username: "owner", first_name: "Alex" }, text: `/pair ${pc2.code}` },
    });
    assert.equal(bridge.getStatus().allowedChats.length, 1);
    assert.equal(bridge.getStatus().allowedChats[0].chatId, "777");
    assert.equal(bridge.getStatus().pairCode, null, "pair code burned on success");

    // Authorized /board now works
    tg.reset();
    await bridge.handleUpdate({ message: { chat: { id: 777 }, text: "/board" } });
    const sent = tg.calls.filter((c) => c.method === "sendMessage");
    assert.equal(sent.length, 1);
    assert.ok(sent[0].body.text.includes("Доска внимания"));
    assert.ok(sent[0].body.text.includes("Ждут ответа: <b>2</b>"));

    // Persistence across restart
    bridge.stop();
    const bridge2 = new TelegramBridge({ dataDir: dir, apiBase: tg.url, env: {}, now: () => fakeNow, log: () => {} });
    assert.equal(bridge2.getStatus().allowedChats.length, 1);
    assert.equal(bridge2.getStatus().allowedChats[0].chatId, "777");
    bridge2.stop();
  } finally {
    await tg.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-21.3: permission approve, web-vs-Telegram race, dangerous command guard & secret redaction, emergency revoke", async () => {
  const tg = await createMockTgServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), "th-tg-act-"));
  const replied = [];
  try {
    const bridge = new TelegramBridge({
      dataDir: dir,
      apiBase: tg.url,
      env: {},
      log: () => {},
      digestWindowMs: 20,
      hooks: {
        replyPermission: async (arg) => {
          replied.push(arg);
          return { ok: true };
        },
        createTask: async ({ project, prompt }) => ({ ok: true, sessionId: "ses_new1", projectName: project, prompt }),
        checkTurnActive: async (id) => ({ active: id === "ses_live" }),
        stopTurn: async ({ sessionID }) => ({ ok: true, label: `Остановлен ${sessionID}` }),
      },
    });
    await bridge.updateConfig({ botToken: "111:TOKEN_VALID_1234567890", enabled: true, portalUrl: "https://portal.example/teleharness" });
    bridge.stop(); // keep poller stopped for deterministic direct calls
    const pc = bridge.generatePairCode();
    await bridge.handleUpdate({ message: { chat: { id: 42 }, from: { username: "owner" }, text: `/pair ${pc.code}` } });
    tg.reset();

    // 1. Dangerous command with secret -> redacted, NO "Разрешить" button, server-side blocks forged approve
    const dangerRes = await bridge.notifyPermission({
      requestId: "perm_danger",
      sessionID: "ses_1",
      projectName: "demo-app",
      tool: "bash",
      command: "TOKEN=ghp_1234567890abcdef123456 rm -rf /tmp/foo",
    });
    assert.equal(dangerRes.dangerous, true);
    const sendCall = tg.calls.find((c) => c.method === "sendMessage");
    assert.ok(sendCall.body.text.includes("[REDACTED]"));
    assert.equal(sendCall.body.text.includes("ghp_1234567890abcdef123456"), false);
    const btnTexts = sendCall.body.reply_markup.inline_keyboard.flat().map((b) => b.text);
    assert.equal(btnTexts.some((t) => t.includes("Разрешить")), false, "no approve button for dangerous command");
    assert.equal(btnTexts.some((t) => t.includes("Отклонить")), true);
    assert.equal(btnTexts.some((t) => t.includes("Открыть в портале")), true);

    // Forged callback trying to approve dangerous action is refused server-side
    await bridge.handleUpdate({
      callback_query: { id: "cb_forged", from: { id: 42 }, message: { chat: { id: 42 }, message_id: 101 }, data: `cb:${dangerRes.actionId}:once` },
    });
    assert.equal(replied.length, 0);

    // 2. Normal permission -> approve works once, second click is anti-replay idempotent
    tg.reset();
    const okRes = await bridge.notifyPermission({
      requestId: "perm_safe",
      sessionID: "ses_1",
      projectName: "demo-app",
      tool: "bash",
      command: "npm run test:unit",
    });
    assert.equal(okRes.dangerous, false);
    await bridge.handleUpdate({
      callback_query: { id: "cb_1", from: { id: 42 }, message: { chat: { id: 42 }, message_id: 102 }, data: `cb:${okRes.actionId}:once` },
    });
    assert.equal(replied.length, 1);
    assert.equal(replied[0].reply, "once");

    // Second tap does NOT call replyPermission again
    await bridge.handleUpdate({
      callback_query: { id: "cb_2", from: { id: 42 }, message: { chat: { id: 42 }, message_id: 102 }, data: `cb:${okRes.actionId}:once` },
    });
    assert.equal(replied.length, 1);

    // 3. Web-vs-Telegram race: handled in portal -> buttons removed & later TG click says "Уже обработано"
    tg.reset();
    const raceRes = await bridge.notifyPermission({ requestId: "perm_race", sessionID: "ses_2", command: "git status" });
    const marked = await bridge.markHandledFromPortal("perm_race");
    assert.equal(marked, 1);
    tg.reset();
    await bridge.handleUpdate({
      callback_query: { id: "cb_race", from: { id: 42 }, message: { chat: { id: 42 }, message_id: 103 }, data: `cb:${raceRes.actionId}:once` },
    });
    assert.equal(replied.length, 1, "already handled in web — must not replay");
    const ans = tg.calls.find((c) => c.method === "answerCallbackQuery");
    assert.ok(ans.body.text.includes("Уже обработано"));

    // 4. Digest collapsing (>3 outcomes in burst -> 1 digest message)
    tg.reset();
    for (let i = 0; i < 5; i += 1) {
      bridge.notifyTurnOutcome({ sessionID: `s${i}`, projectName: "demo-app", kind: "done", title: `Task ${i}`, snippet: "ok" });
    }
    const flushed = await bridge.flushDigest();
    assert.equal(flushed, 1);
    const digestMsgs = tg.calls.filter((c) => c.method === "sendMessage");
    assert.equal(digestMsgs.length, 1);
    assert.ok(digestMsgs[0].body.text.includes("Сводка (5 событий)"));

    // 5. /new and /stop commands
    tg.reset();
    await bridge.handleUpdate({ message: { chat: { id: 42 }, text: "/new demo-app Проверь поиск" } });
    assert.ok(tg.calls.some((c) => c.method === "sendMessage" && c.body.text.includes("ses_new1")));
    tg.reset();
    await bridge.handleUpdate({ message: { chat: { id: 42 }, text: "/stop ses_done" } });
    assert.ok(tg.calls.some((c) => c.method === "sendMessage" && c.body.text.includes("уже завершён")));

    // 6. Emergency revoke clears chats, stops bridge, burns pending actions
    const rev = bridge.emergencyRevoke();
    assert.equal(rev.ok, true);
    assert.equal(bridge.getStatus().allowedChats.length, 0);
    assert.equal(bridge.getStatus().enabled, false);
    bridge.stop();
  } finally {
    await tg.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-21.3: poller 409 Conflict pauses cleanly; stand env prevents auto-start", async () => {
  const tg = await createMockTgServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), "th-tg-poll-"));
  try {
    // Stand mode guard
    const standBridge = new TelegramBridge({
      dataDir: dir,
      apiBase: tg.url,
      env: { TELEHARNESS_ENV: "stand" },
      log: () => {},
    });
    await standBridge.updateConfig({ botToken: "111:TOKEN_VALID_1234567890", enabled: true });
    assert.equal(standBridge.getStatus().state, "disabled_env");
    assert.equal(standBridge.getStatus().envDisabledReason, "disabled_on_stand");
    standBridge.stop();

    // 409 Conflict handling
    tg.setHandler("getUpdates", () => ({
      status: 409,
      payload: { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" },
    }));
    const prodBridge = new TelegramBridge({
      dataDir: dir,
      apiBase: tg.url,
      env: {},
      pollTimeoutSec: 1,
      backoffSteps: [50],
      log: () => {},
    });
    prodBridge.start();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(prodBridge.getStatus().state, "conflict_409");
    assert.ok(prodBridge.getStatus().lastError.includes("409"));
    prodBridge.stop();
  } finally {
    await tg.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FEAT-21.3: rejects unsafe botToken characters locally (400) and maps Telegram 404 to 401", async () => {
  const tg = await createMockTgServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), "th-tg-val-"));
  try {
    let calls = 0;
    tg.setHandler("getMe", () => {
      calls += 1;
      return { status: 404, payload: { ok: false, error_code: 404, description: "Not Found" } };
    });
    const bridge = new TelegramBridge({ dataDir: dir, apiBase: tg.url, env: {}, log: () => {} });

    const inject = await bridge.updateConfig({ botToken: "../evil/path?x=1" });
    assert.equal(inject.ok, false);
    assert.equal(inject.status, 400);
    assert.equal(inject.code, "invalid_token_format");
    assert.equal(calls, 0, "unsafe token must not trigger outbound HTTP call");

    const spaces = await bridge.updateConfig({ botToken: "bad token with spaces" });
    assert.equal(spaces.ok, false);
    assert.equal(spaces.status, 400);
    assert.equal(calls, 0);

    const notFound = await bridge.updateConfig({ botToken: "not-a-real-token" });
    assert.equal(notFound.ok, false);
    assert.equal(notFound.status, 401);
    assert.equal(notFound.code, "invalid_token");
  } finally {
    await tg.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BUG-534: markHandledFromPortal respects sessionID filter and does not resolve another session's pending action", async () => {
  const tg = await createMockTgServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), "th-tg-sid-"));
  const replied = [];
  try {
    const bridge = new TelegramBridge({
      dataDir: dir,
      apiBase: tg.url,
      env: {},
      log: () => {},
      hooks: {
        replyPermission: async (arg) => {
          replied.push(arg);
          return { ok: true };
        },
      },
    });
    await bridge.updateConfig({ botToken: "111:TOKEN_VALID_1234567890", enabled: true });
    bridge.stop();
    const pc = bridge.generatePairCode();
    await bridge.handleUpdate({ message: { chat: { id: 42 }, from: { username: "owner" }, text: `/pair ${pc.code}` } });
    tg.reset();

    const a = await bridge.notifyPermission({ requestId: "codex_ask_1", sessionID: "ses_A", projectName: "wt-a", tool: "Bash", command: "echo A" });
    const b = await bridge.notifyPermission({ requestId: "codex_ask_1", sessionID: "ses_B", projectName: "wt-b", tool: "Bash", command: "echo B" });
    assert.notEqual(a.actionId, b.actionId);

    // Resolving ses_B in web portal must leave ses_A pending in Telegram
    const count = await bridge.markHandledFromPortal("codex_ask_1", { sessionID: "ses_B" });
    assert.equal(count, 1, "only ses_B action must be resolved");

    // Clicking ses_A's Telegram button must still succeed and pass sessionID: "ses_A"
    await bridge.handleUpdate({
      callback_query: { id: "cb_a", from: { id: 42 }, message: { chat: { id: 42 }, message_id: 201 }, data: `cb:${a.actionId}:once` },
    });
    assert.equal(replied.length, 1);
    assert.equal(replied[0].sessionID, "ses_A");
    assert.equal(replied[0].requestId, "codex_ask_1");
  } finally {
    await tg.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
