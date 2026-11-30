import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dispatchRoute, validateTable } from "../routes/router.js";
import { telegramRoutes } from "../routes/telegram.js";
import { TelegramBridge } from "../lib/telegram-bridge.js";

const ADMIN = { id: "admin", role: "admin" };
const TENANT = { id: "qa", role: "user" };

function sendJson(res, status, body) {
  res.status = status;
  res.body = body;
}

test("FEAT-21.3 routes/telegram.js: tenant gets 403 on all 6 endpoints, admin gets 200/expected status", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "th-tg-rt-"));
  try {
    const bridge = new TelegramBridge({ dataDir: dir, env: { TELEHARNESS_ENV: "stand" }, log: () => {} });
    const table = validateTable(
      telegramRoutes({
        sendJson,
        readJsonBody: async () => ({ blockDangerousApprove: true }),
        errLog: () => {},
        bridge,
      }),
    );

    const go = async (user, method, p) => {
      const res = {};
      const handled = await dispatchRoute(
        table,
        { req: { method }, res, url: new URL(p, "http://x"), user, admin: user.role === "admin" },
        { sendJson, dirAllowed: () => true },
      );
      return { handled, status: res.status, body: res.body };
    };

    const endpoints = [
      ["GET", "/teleharness/api/telegram/status"],
      ["PUT", "/teleharness/api/telegram/config"],
      ["POST", "/teleharness/api/telegram/pair-code"],
      ["POST", "/teleharness/api/telegram/test"],
      ["DELETE", "/teleharness/api/telegram/chats/12345"],
      ["POST", "/teleharness/api/telegram/emergency-revoke"],
    ];

    for (const [m, p] of endpoints) {
      const r = await go(TENANT, m, p);
      assert.equal(r.handled, true, `${m} ${p}`);
      assert.equal(r.status, 403, `tenant must get 403 on ${m} ${p}`);
      assert.deepEqual(r.body, { error: "admin only" });
    }

    const st = await go(ADMIN, "GET", "/teleharness/api/telegram/status");
    assert.equal(st.status, 200);
    assert.equal(st.body.envDisabled, true);
    assert.equal(st.body.hasToken, false);

    const cfg = await go(ADMIN, "PUT", "/teleharness/api/telegram/config");
    assert.equal(cfg.status, 200);

    const rev = await go(ADMIN, "POST", "/teleharness/api/telegram/emergency-revoke");
    assert.equal(rev.status, 200);

    bridge.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
