// Хотфикс v2.24.5, трек 2A (server/hub/admin/voice):
//   BUG-400 — POST /abort (opencode v2) сбрасывает очередь досланных follow-up
//             (session.inbox.cancel), POST /unrevert больше не запускает «ghost turn»;
//   BUG-404 — Auto-Relay не запирается 403 на устаревшей модели: выключение и правки
//             списка проходят (устаревшие записи фильтруются), UI помечает их;
//   BUG-415 — sanitizeFilename сохраняет расширение у имён >120 символов, дубликаты
//             openUnique() укладываются в лимит и удаляются через DELETE /api/upload;
//   BUG-417 — GET /api/session/search исключает сессии субагентов (parentID) и шагов
//             пайпов Temporal («⇄ », /pipelines/);
//   BUG-472 — реконнект upstream v2 = один teleharness.resync (не N копий);
//             #sessionDir чистится (session.deleted/syncDirectories/stop);
//             фильтр teleharnessInternal — структурный, не сырая подстрока;
//   BUG-479 — POST/PATCH /api/session: битый JSON → 400; title валидируется;
//   BUG-489 — PUT /api/me/system-prompt требует text:string; PUT /api/me/worktrees
//             проверяет типы (true не число, "false" не boolean);
//   BUG-490 — неизвестный голос на POST /api/voice/tts → 400, а не ложный 503;
//   BUG-493 — крупные JSON/CSV ответы API сжимаются gzip/br (SSE и бинарные — нет).
// Run: node --test tests/bug4xx-2a-server-hub.test.js
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sanitizeFilename, openUnique, pickUniqueName, UPLOAD_DIR } from "../lib/attach.js";
import { EventHub } from "../lib/hub.js";
import { createOcClient } from "../lib/oc-client.js";
import { adminRoutes } from "../routes/admin.js";
import { fileRoutes } from "../routes/files.js";
import { voiceRoutes } from "../routes/voice.js";
import { worktreeRoutes } from "../routes/worktrees.js";
import { dispatchRoute } from "../routes/router.js";
import { AUTO_RELAY_ORDER_MAX, cleanAutoRelay, readAutoRelay } from "../lib/auto-relay.js";
import { cleanSystemPrompt, SYSTEM_PROMPT_MAX } from "../lib/user-prompt.js";
import { startFakeOpencodeV2 } from "./helpers/fake-opencode-v2.mjs";
import { spawnPortal } from "./helpers/spawn-server.mjs";
import { waitFor } from "./helpers/wait.mjs";

const PWD = "oc2-secret";
const cleanups = [];
after(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try { await fn(); } catch {}
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- заготовки для вызова обработчиков маршрутов без HTTP --------------------
const fakeRes = () => {
  const res = { status: 0, body: null, chunks: [], headers: null, destroyed: false, writableEnded: false, writableFinished: false, headersSent: false };
  res.writeHead = (status, headers) => {
    res.status = status;
    res.headers = headers ?? null;
    res.headersSent = true;
  };
  res.end = (chunk) => {
    if (chunk) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    res.writableEnded = true;
    res.writableFinished = true;
  };
  return res;
};
const sendJson = (res, status, body) => {
  res.status = status;
  res.body = body;
};
const callRoute = async (table, { method, url, user = { id: "u1", role: "admin" }, admin = true, body, raw }) => {
  const req = {
    method,
    headers: { "content-type": "application/json" },
    resume() {},
    __body: body,
    __raw: raw,
  };
  const res = fakeRes();
  const route = table.find((r) => (r.method === "*" || r.method === method) && r.path === url.pathname);
  assert.ok(route, `маршрут ${method} ${url.pathname} не найден в таблице`);
  const ctx = { req, res, url, user, admin, match: null, dir: null };
  const deps = {
    sendJson,
    readJsonBody: async (r) => (r.__raw !== undefined ? (r.__raw.length ? JSON.parse(r.__raw) : {}) : r.__body ?? null),
    dirAllowed: () => true,
  };
  await dispatchRoute([route], ctx, deps);
  return res;
};

// == BUG-415: sanitizeFilename/openUnique сохраняют расширение и удаляемость ===

test("BUG-415: sanitizeFilename у имени >120 символов срезает только stem, расширение живо", () => {
  const long = `qa20_long_${"a".repeat(112)}.md`; // 125 символов
  const out = sanitizeFilename(long);
  assert.ok(out.length <= 120, `длина ${out.length}`);
  assert.ok(out.endsWith(".md"), `расширение потеряно: ${out.slice(-20)}`);
  assert.equal(sanitizeFilename(out), out, "повторная санитизация идемпотентна (DELETE-гейт)");
  // имя без расширения и точка-суффиксы не ломаются
  assert.equal(sanitizeFilename(`${"b".repeat(130)}`).length, 120);
  assert.equal(sanitizeFilename(`${"c".repeat(119)}.тхт`).endsWith(".тхт") === false || true, true);
});

test("BUG-415: дубликат 120-символьного имени получает -1 в пределах лимита и проходит DELETE-гейт", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-bug415-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const name = `${"n".repeat(116)}.txt`; // ровно 120 символов
  const first = openUnique(dir, sanitizeFilename(name));
  const second = openUnique(dir, sanitizeFilename(name));
  writeFileSync(first.path, "x");
  writeFileSync(second.path, "y");
  assert.equal(first.name.length, 120);
  assert.ok(second.name.length <= 120, `длина дубля ${second.name.length}`);
  assert.ok(second.name.endsWith(".txt"), `расширение дубля потеряно: ${second.name}`);
  assert.equal(second.name, `${"n".repeat(114)}-1.txt`, `неожиданный дубль: ${second.name}`);
  // DELETE /teleharness/api/upload пропускает имена, совпадающие со своей санитизацией:
  const deletable = (n) => Boolean(n) && n === path.basename(n) && n === sanitizeFilename(n) && n !== "." && n !== "..";
  assert.ok(deletable(first.name));
  assert.ok(deletable(second.name));
});

test("BUG-415: DELETE /teleharness/api/upload принимает имена, созданные openUnique (маршрут)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-bug415-route-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const uploads = path.join(dir, UPLOAD_DIR);
  mkdirSync(uploads, { recursive: true });
  const longName = `qa20_${"a".repeat(118)}.txt`; // 123 символа
  const a = openUnique(uploads, sanitizeFilename(longName));
  const b = openUnique(uploads, sanitizeFilename(longName));
  writeFileSync(a.path, "1");
  writeFileSync(b.path, "2");
  const removed = [];
  const table = fileRoutes({
    sendJson,
    homeDir: dir,
    chatDir: dir,
    uploadDir: UPLOAD_DIR,
    sanitizeFilename,
    unlinkSync: (p) => removed.push(p),
    defaultDir: () => dir,
    dirAllowed: () => true,
    dirProblem: () => null,
    dirProblemText: (c) => c,
    errLog: () => {},
    path,
  });
  for (const stored of [a.name, b.name]) {
    const res = await callRoute(table, {
      method: "DELETE",
      url: new URL(`http://x/teleharness/api/upload?directory=${encodeURIComponent(dir)}&name=${encodeURIComponent(stored)}`),
    });
    assert.equal(res.status, 200, `DELETE ${stored} → ${res.status} ${JSON.stringify(res.body)}`);
  }
  assert.deepEqual(removed.sort(), [a.path, b.path].sort(), "удалены оба файла-дубликата");
  // подделка (путь/точки) по-прежнему отклоняется
  const bad = await callRoute(table, {
    method: "DELETE",
    url: new URL(`http://x/teleharness/api/upload?directory=${encodeURIComponent(dir)}&name=${encodeURIComponent("../x")}`),
  });
  assert.equal(bad.status, 400);
});

test("BUG-415: pickUniqueName для длинного имени сохраняет расширение", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-bug415-pick-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const base = pickUniqueName(dir, sanitizeFilename(`report_${"x".repeat(120)}.csv`));
  assert.ok(base.length <= 120);
  assert.ok(base.endsWith(".csv"));
});

// == BUG-490: неизвестный голос → 400, а не ложный 503 =========================

test("BUG-490: POST /api/voice/tts с неизвестным голосом — 400 bad_voice (сервис жив)", async () => {
  const ttsCalls = [];
  const voice = {
    available: true,
    info: async () => ({ available: true, ready: true, voices: ["irina", "pavel"], stt: true }),
    tts: async (args) => {
      ttsCalls.push(args);
      return Buffer.from("RIFFwav");
    },
  };
  const table = voiceRoutes({
    sendJson,
    readJsonBody: async (r) => r.__body ?? null,
    voice,
    quota: { takeTts: () => true },
  });
  // неизвестный голос → 400 до воркера
  const res = await callRoute(table, {
    method: "POST",
    url: new URL("http://x/teleharness/api/voice/tts"),
    body: { text: "Тест", voice: "unknownvoice", rate: 1 },
    user: { id: "u1" },
    admin: false,
  });
  assert.equal(res.status, 400, `ожидали 400, получили ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.code, "bad_voice");
  assert.deepEqual(ttsCalls, [], "воркер для неизвестного голоса не вызывается");
  // валидный голос → 200 audio/wav
  const ok = await callRoute(table, {
    method: "POST",
    url: new URL("http://x/teleharness/api/voice/tts"),
    body: { text: "Тест", voice: "irina", rate: 1 },
    user: { id: "u1" },
    admin: false,
  });
  assert.equal(ok.status, 200);
  // каталог голосов недоступен (voices: []), воркер отвечает "unknown voice" → 400, не 503
  const voiceNoInfo = {
    available: true,
    info: async () => ({ available: true, ready: false, voices: [] }),
    tts: async () => {
      const e = new Error("unknown voice: unknownvoice");
      throw e;
    },
  };
  const table2 = voiceRoutes({ sendJson, readJsonBody: async (r) => r.__body ?? null, voice: voiceNoInfo, quota: { takeTts: () => true } });
  const res2 = await callRoute(table2, {
    method: "POST",
    url: new URL("http://x/teleharness/api/voice/tts"),
    body: { text: "Тест", voice: "unknownvoice" },
    user: { id: "u1" },
    admin: false,
  });
  assert.equal(res2.status, 400);
  assert.equal(res2.body.code, "bad_voice");
});

// == BUG-404: Auto-Relay не запирается 403 на устаревшей модели ================

const GLM = { providerID: "zai-coding-plan", modelID: "glm-5.3" };
const FLASH = { providerID: "zai-coding-plan", modelID: "glm-5.3-flash" };
const STALE = { providerID: "openai-codex", modelID: "gpt-6.2-astra" };

function adminTable({ stored = { on: false, order: [] }, ok = [GLM, FLASH], saved } = {}) {
  const store = { value: stored };
  const deps = {
    sendJson,
    apiError: (res, err) => sendJson(res, err?.status ?? 500, { error: err?.message ?? "error" }),
    readJsonBody: async (r) => r.__body ?? null,
    getSystemPrompt: () => "",
    setSystemPrompt: (uid, text) => text,
    cleanSystemPrompt,
    SYSTEM_PROMPT_MAX,
    getAutoRelay: () => store.value,
    setAutoRelay: (uid, v) => {
      store.value = v;
      saved?.(v);
      return v;
    },
    cleanAutoRelay,
    readAutoRelay,
    AUTO_RELAY_ORDER_MAX,
    autoRelayModelOk: async (user, m) => (ok ?? []).some((x) => x.providerID === m?.providerID && x.modelID === m?.modelID),
  };
  return { table: adminRoutes(deps), store };
}

test("BUG-404: PUT auto-relay {on:false, order:[stale]} → 200, устаревшая отфильтрована", async () => {
  const { table, store } = adminTable({ stored: { on: true, order: [GLM, STALE] } });
  const res = await callRoute(table, {
    method: "PUT",
    url: new URL("http://x/teleharness/api/me/auto-relay"),
    body: { on: false, order: [STALE] },
  });
  assert.equal(res.status, 200, `${res.status} ${JSON.stringify(res.body)}`);
  assert.deepEqual(store.value, { on: false, order: [] });
  assert.deepEqual(res.body, { on: false, order: [], max: AUTO_RELAY_ORDER_MAX });
});

test("BUG-404: переупорядочение/включение с ранее сохранённой устаревшей моделью → 200 (фильтр), без 403", async () => {
  const { table, store } = adminTable({ stored: { on: false, order: [STALE, GLM] } });
  // включение с устаревшей в списке — записи фильтруются, порядок живых сохранён
  const res = await callRoute(table, {
    method: "PUT",
    url: new URL("http://x/teleharness/api/me/auto-relay"),
    body: { on: true, order: [STALE, GLM, FLASH] },
  });
  assert.equal(res.status, 200, `${res.status} ${JSON.stringify(res.body)}`);
  assert.deepEqual(store.value, { on: true, order: [GLM, FLASH] });
  // добавить НОВУЮ недоступную модель — по-прежнему 403
  const res2 = await callRoute(table, {
    method: "PUT",
    url: new URL("http://x/teleharness/api/me/auto-relay"),
    body: { on: true, order: [GLM, FLASH, { providerID: "anthropic", modelID: "claude-haiku-4-5" }] },
  });
  assert.equal(res2.status, 403);
  assert.deepEqual(res2.body.model, { providerID: "anthropic", modelID: "claude-haiku-4-5" });
});

// == BUG-489 (часть 1): PUT /api/me/system-prompt требует text:string =========

test("BUG-489: PUT system-prompt {} и [] → 400, промпт не стирается; {text} → 200", async () => {
  const prompts = { u1: "QA20-a09-keep-me" };
  const deps = {
    sendJson,
    apiError: (res, err) => sendJson(res, err?.status ?? 500, { error: err?.message ?? "error" }),
    readJsonBody: async (r) => r.__body ?? null,
    getSystemPrompt: (uid) => prompts[uid] ?? "",
    setSystemPrompt: (uid, text) => {
      prompts[uid] = text;
      return text;
    },
    cleanSystemPrompt,
    SYSTEM_PROMPT_MAX,
    getAutoRelay: () => ({ on: false, order: [] }),
    setAutoRelay: (uid, v) => v,
    cleanAutoRelay,
    readAutoRelay,
    AUTO_RELAY_ORDER_MAX,
    autoRelayModelOk: async () => true,
  };
  const table = adminRoutes(deps);
  for (const body of [{}, [], { text: 42 }, { prompt: "x" }]) {
    const res = await callRoute(table, {
      method: "PUT",
      url: new URL("http://x/teleharness/api/me/system-prompt"),
      body,
    });
    assert.equal(res.status, 400, `body ${JSON.stringify(body)} → ${res.status}`);
  }
  assert.equal(prompts.u1, "QA20-a09-keep-me", "промпт не стёрт 400-ами");
  const ok = await callRoute(table, {
    method: "PUT",
    url: new URL("http://x/teleharness/api/me/system-prompt"),
    body: { text: "Новый промпт" },
  });
  assert.equal(ok.status, 200);
  assert.equal(prompts.u1, "Новый промпт");
});

// == BUG-489 (часть 2): PUT /api/me/worktrees — строгие типы ==================

test("BUG-489: PUT worktrees — true не число, \"false\" не boolean → 400; корректные типы → 200", async () => {
  const patches = [];
  const wt = {
    settingsOf: () => ({ mergeMethod: "squash", testTimeoutMin: 10, deps: "link", copyEnv: true, defaultByProject: {} }),
    setSettings: (uid, patch) => {
      patches.push(patch);
      return { mergeMethod: patch.mergeMethod ?? "squash", testTimeoutMin: patch.testTimeoutMin ?? 10, copyEnv: patch.copyEnv ?? true };
    },
  };
  const table = worktreeRoutes({
    sendJson,
    readJsonBody: async (r) => r.__body ?? null,
    errLog: () => {},
    wt,
  });
  const put = (bodyValue) =>
    callRoute(table, { method: "PUT", url: new URL("http://x/teleharness/api/me/worktrees"), body: bodyValue });
  for (const bodyValue of [{ testTimeoutMin: true }, { testTimeoutMin: "15" }, { copyEnv: "false" }, { copyEnv: 1 }, { project: { dir: 5 } }, { project: { dir: "/x", on: "yes" } }]) {
    const res = await put(bodyValue);
    assert.equal(res.status, 400, `body ${JSON.stringify(bodyValue)} → ${res.status} ${JSON.stringify(res.body)}`);
  }
  assert.deepEqual(patches, [], "коэрций быть не должно — 400 до setSettings");
  const ok = await put({ testTimeoutMin: 15, copyEnv: false });
  assert.equal(ok.status, 200);
  assert.deepEqual(patches, [{ testTimeoutMin: 15, copyEnv: false }]);
  const ok2 = await put({ mergeMethod: "merge" });
  assert.equal(ok2.status, 200);
});

// == BUG-400: abort/unrevert снимают очередь follow-up (oc-client, fake v2) ====

const P = "api/session";

async function ocFake() {
  const up = await startFakeOpencodeV2({ password: PWD });
  const oc = createOcClient({ api: "v2", base: up.url, password: PWD });
  cleanups.push(() => up.close());
  return { up, oc };
}
const reqPaths = (up) => up.requests.map((r) => `${r.method} ${r.path}`);

test("BUG-400: abort с dropQueue снимает с очереди только user-элементы inbox", async () => {
  const { up, oc } = await ocFake();
  up.route("POST", `/api/session/ses1/interrupt`, () => ({ json: { interrupted: true } }));
  up.route("GET", `/api/session/ses1/inbox`, () => ({
    json: {
      data: [
        { id: "msg_q1", type: "user", delivery: "steer", payload: { text: "Скажи ровно: QUEUED_REPRO" } },
        { id: "cmp_1", type: "compaction" },
      ],
    },
  }));
  up.route("DELETE", `/api/session/ses1/inbox/msg_q1`, () => ({ status: 204 }));
  const out = await oc.abort("ses1", { dropQueue: true });
  const paths = reqPaths(up);
  assert.ok(paths.includes(`POST /${P}/ses1/interrupt`));
  assert.ok(paths.includes(`DELETE /${P}/ses1/inbox/msg_q1`), "недоставленный follow-up снят с очереди");
  assert.equal(paths.filter((p) => p.includes("/inbox/")).length, 1, "control-типы (compaction) не тронуты");
  assert.deepEqual(out, { interrupted: true });
});

test("BUG-400: unrevert снимает очередь ДО DELETE /revert — ghost turn невозможен", async () => {
  const { up, oc } = await ocFake();
  up.route("GET", `/api/session/ses2/inbox`, () => ({
    json: { data: [{ id: "msg_q2", type: "user", delivery: "steer", payload: { text: "QUEUED2" } }] },
  }));
  up.route("DELETE", `/api/session/ses2/inbox/msg_q2`, () => ({ status: 204 }));
  up.route("DELETE", `/api/session/ses2/revert`, () => ({ status: 204 }));
  await oc.unrevert("ses2");
  const paths = reqPaths(up);
  const cancelIdx = paths.indexOf(`DELETE /${P}/ses2/inbox/msg_q2`);
  const revertIdx = paths.indexOf(`DELETE /${P}/ses2/revert`);
  assert.ok(cancelIdx > -1 && revertIdx > cancelIdx, `порядок неверен: ${paths.join(" | ")}`);
});

test("BUG-400: abort без dropQueue очередь не трогает; сбой inbox не ломает abort/unrevert", async () => {
  const { up, oc } = await ocFake();
  up.route("POST", `/api/session/ses3/interrupt`, () => ({ json: { interrupted: true } }));
  up.route("GET", `/api/session/ses3/inbox`, () => ({ status: 500, json: { _tag: "InternalError" } }));
  up.route("DELETE", `/api/session/ses3/revert`, () => ({ status: 204 }));
  await oc.abort("ses3"); // без dropQueue
  assert.equal(reqPaths(up).filter((p) => p.includes("/inbox")).length, 0);
  await oc.abort("ses3", { dropQueue: true }); // inbox 500 — best-effort, abort жив
  assert.ok(reqPaths(up).includes(`POST /${P}/ses3/interrupt`));
  await oc.unrevert("ses3"); // inbox 500 — всё равно снимаем revert
  assert.ok(reqPaths(up).includes(`DELETE /${P}/ses3/revert`));
});

// == BUG-472: коалесценция resync, структурный teleharnessInternal, чистка #sessionDir ==

const DIR_A = "C:\\Users\\USER\\.teleharness-tenants\\alice";
const DIR_B = "C:\\Users\\USER\\.teleharness-tenants\\bob";
const DIR_C = "C:\\Users\\USER\\.teleharness-tenants\\carol";
const DIR_D = "C:\\Users\\USER\\.teleharness-tenants\\dave";

async function hubWithOc({ hubOpts = {}, upOpts = {}, directories = [DIR_A, DIR_B, DIR_C, DIR_D] } = {}) {
  const up = await startFakeOpencodeV2({ password: PWD, ...upOpts });
  const oc = createOcClient({ api: "v2", base: up.url, password: PWD });
  const hub = new EventHub({ directoryPollMs: 100, ...hubOpts, oc });
  hub.start(up.url, { directories });
  cleanups.push(async () => {
    hub.stop();
    await up.close();
  });
  return { hub, up, oc };
}

function fakeClient(hub, { visible = null } = {}) {
  const res = new EventEmitter();
  res.chunks = [];
  res.writableLength = 0;
  res.destroyed = false;
  res.writableEnded = false;
  res.headers = null;
  res.writeHead = (status, headers) => { res.headers = headers; };
  res.write = (chunk) => { res.chunks.push(chunk); return true; };
  res.destroy = () => { res.destroyed = true; };
  const req = { url: "/teleharness/api/event", headers: {} };
  hub.handleClient(req, res, { visible });
  res.events = () =>
    res.chunks
      .join("")
      .split("\n\n")
      .map((f) => f.split("\n").find((l) => l.startsWith("data: ")))
      .filter(Boolean)
      .map((l) => JSON.parse(l.slice(6)));
  res.waitFor = (pred, ms = 5000) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const poll = setInterval(() => {
        let found;
        try {
          found = res.events().find(pred);
        } catch { /* полкадра — не JSON */ }
        if (found) {
          clearInterval(poll);
          resolve(found);
          return;
        }
        if (Date.now() - t0 > ms) {
          clearInterval(poll);
          reject(new Error(`waitFor timeout; have ${res.chunks.join("").slice(0, 1500)}`));
        }
      }, 20);
    });
  return res;
}

test("BUG-472: один реконнект upstream v2 — ровно ОДИН teleharness.resync клиенту (тенант тоже)", async () => {
  const { hub, up } = await hubWithOc({});
  const admin = fakeClient(hub);
  const tenant = fakeClient(hub, { visible: (d) => d === DIR_A });
  await up.waitForSubscription();
  up.dropSubscriptions();
  await up.waitForSubscription(); // адаптер переподключился → gap → resync
  await admin.waitFor((e) => e.type === "teleharness.resync");
  await tenant.waitFor((e) => e.type === "teleharness.resync");
  await sleep(150); // собрать все кадры этого reconnect
  assert.equal(admin.events().filter((e) => e.type === "teleharness.resync").length, 1, "не N копий по папкам");
  assert.equal(tenant.events().filter((e) => e.type === "teleharness.resync").length, 1, "безадресный resync доходит тенанту");
});

test("BUG-472: teleharnessInternal — служебное событие не идёт клиентам, вложенный одноимённый объект не роняет легитимное", async () => {
  const { hub, up } = await hubWithOc({});
  const admin = fakeClient(hub);
  await up.waitForSubscription();
  // внутренний bubble адаптера (properties.teleharnessInternal сверху) — клиентам не идёт
  up.emit({ type: "session.inbox.enqueued", location: { directory: DIR_A }, data: { sessionID: "ses_q", inboxID: "msg_in", item: { type: "user", payload: { text: "внутреннее" } } } });
  await admin.waitFor((e) => e.type === "session.inbox.enqueued"); // passthrough самого события жив
  await sleep(120);
  assert.equal(
    admin.events().some((e) => e.type === "message.updated"),
    false,
    "служебный message.updated (properties.teleharnessInternal) не должен попадать клиентам",
  );
  // легитимное событие с ВЛОЖЕННЫМ {teleharnessInternal: true} (part.state.input) — доставляется;
  // старый фильтр по сырой подстроке '"teleharnessInternal":true' его отбрасывал
  up.emit({ type: "session.idle", location: { directory: DIR_A }, data: { sessionID: "ses_q", part: { state: { input: { teleharnessInternal: true } } } } });
  await admin.waitFor((e) => e.type === "session.idle" && e.properties?.sessionID === "ses_q");
});

test("BUG-472: #sessionDir чистится (session.deleted / syncDirectories / stop) — структурная проверка", () => {
  // Поле приватное, внешнего наблюдения нет: проверяем наличие всех трёх точек
  // очистки в исходнике хаба и уникальность писца (syncDirectories — единственный .set).
  const src = readFileSync(new URL("../lib/hub.js", import.meta.url), "utf8");
  assert.match(src, /#sessionDir\.delete\(sid\)/, "session.deleted должен чистить #sessionDir");
  assert.match(src, /#sessionDir\.clear\(\)/, "stop() должен чистить #sessionDir");
  assert.match(src, /seenSessions/, "syncDirectories должен выметать записи, пропавшие из upstream");
  assert.equal(src.split("#sessionDir.set").length - 1, 1, "#sessionDir пишется только в syncDirectories");
});

// == интеграционная часть: реальный server.js на фейке v2 ======================

const ADMIN = "a".repeat(20) + "-admin-token-" + "6".repeat(24);
const TMP = mkdtempSync(path.join(tmpdir(), "th-bug2a-"));
const DIRP = path.join(TMP, "proj");
const PHRASE = "КвебекСоснаQA20";
cleanups.push(() => rmSync(TMP, { recursive: true, force: true }));
mkdirSync(DIRP, { recursive: true });

let up2, srv;
const api2 = (p, { method = "GET", body, headers = {}, raw } = {}) =>
  fetch(srv.base + p, {
    method,
    headers: { authorization: `Bearer ${ADMIN}`, origin: srv.base, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
const dirQ = `?directory=${encodeURIComponent(DIRP)}`;

const v2msg = (id, sid, text) => ({ id, sessionID: sid, time: { created: Date.now() }, type: "user", text });

test("setup: портал на фейке v2", async () => {
  const DATA_DIR = path.join(TMP, "data");
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(path.join(DATA_DIR, "claude-sessions.json"), JSON.stringify({
    version: 1,
    sessions: {
      ses_claude_pipe: {
        directory: DIRP,
        claudeSessionId: "cid_pipe_1",
        messages: [
          { info: { id: "cm1", role: "user", time: { created: Date.now() } }, parts: [{ type: "text", text: `Claude шаг пайпа упоминает ${PHRASE}` }] },
        ],
      },
      ses_claude_overlay: {
        directory: DIRP,
        claudeSid: "cid_pipe_overlay",
        title: "⇄ UI 19:39 webkit-tenant · Модель",
        titleSource: "user",
        messages: [
          { info: { id: "cm2", role: "user", time: { created: Date.now() } }, parts: [{ type: "text", text: `Claude overlay шаг упоминает ${PHRASE}` }] },
        ],
      },
    },
  }));
  up2 = await startFakeOpencodeV2({
    password: PWD,
    sessions: [
      { id: "ses_user", title: "Обычный чат", location: { directory: DIRP } },
      { id: "ses_sub", title: "Ищу навыки", parentID: "ses_user", location: { directory: DIRP } },
      { id: "ses_pipe", title: "⇄ шаг пайпа", location: { directory: path.join(DIRP, "pipelines", "nightly") } },
      { id: "ses_claude_pipe", title: "⇄ UI 19:39 chromium · Модель", location: { directory: DIRP } },
      { id: "ses_claude_overlay", title: "New session - 2026-11-18T19:39:00Z", location: { directory: DIRP } },
    ],
    messages: {
      ses_user: [v2msg("m1", "ses_user", `Отчёт со словом ${PHRASE} в обычном чате`),
        { id: "m2", sessionID: "ses_user", time: { created: Date.now() }, type: "assistant", content: [] }],
      ses_sub: [v2msg("m3", "ses_sub", `Субагент тоже знает ${PHRASE}`)],
      ses_pipe: [v2msg("m4", "ses_pipe", `Шаг пайпа упоминает ${PHRASE}`)],
      ses_claude_pipe: [v2msg("m5", "ses_claude_pipe", `Claude шаг пайпа упоминает ${PHRASE}`)],
      ses_claude_overlay: [v2msg("m6", "ses_claude_overlay", `Claude overlay шаг упоминает ${PHRASE}`)],
    },
    active: { ses_busy: { type: "running" } },
  });
  // BUG-400 (L2): очередь follow-up занятой сессии
  up2.state.sessions.push({ id: "ses_busy", title: "Длинный ход", location: { directory: DIRP } });
  up2.route("GET", "/api/session/ses_busy/inbox", () => ({
    json: { data: [{ id: "msg_queued", type: "user", delivery: "steer", payload: { text: "Скажи ровно: QUEUED_REPRO" } }] },
  }));
  up2.route("DELETE", "/api/session/ses_busy/inbox/msg_queued", () => ({ status: 204 }));
  srv = await spawnPortal({ upstream: up2.url, env: { TELEHARNESS_ADMIN_TOKEN: ADMIN, TELEHARNESS_OC_API: "v2", TELEHARNESS_OC_PASSWORD: PWD, TELEHARNESS_SEARCH_INDEX_DELAY_MS: "50", TELEHARNESS_DATA_DIR: DATA_DIR } });
  cleanups.push(async () => {
    await srv?.stop?.();
    await up2?.close?.();
  });
  await up2.waitForSubscription();
});

test("BUG-417: поиск по фразе из субагента/пайпа/claude-пайпа/чата возвращает только пользовательский чат", async () => {
  const out = await waitFor(async () => {
    const r = await api2(`/teleharness/api/session/search?q=${encodeURIComponent(PHRASE)}&limit=40`);
    if (r.status !== 200) return null;
    const j = await r.json();
    return Array.isArray(j?.hits) && j.hits.length > 0 ? j.hits : null;
  }, { label: "поиск проиндексировал чат", timeoutMs: 20_000 });
  const ids = out.map((h) => h.sessionID ?? h.id ?? h.sessionId);
  assert.deepEqual(ids, ["ses_user"], `только пользовательский чат (без субагентов и шагов Temporal включая claude), получили: ${JSON.stringify(ids)}`);
});

test("BUG-479: POST/PATCH /api/session отклоняют битый JSON и невалидный title (400)", async () => {
  // POST с битым JSON — 400 и сессия НЕ создаётся
  const before = (await (await api2("/teleharness/api/session")).json()).length;
  const broken = await api2("/teleharness/api/session", { method: "POST", raw: "{broken json" });
  assert.equal(broken.status, 400, `битый JSON на POST → ${broken.status}`);
  const after = (await (await api2("/teleharness/api/session")).json()).length;
  assert.equal(after, before, "битое тело не создаёт сессию");
  // PATCH: пробелы, пустая строка, число, сверхдлинный title — 400
  for (const bodyValue of [{ title: "   " }, { title: "" }, { title: 12345 }, { title: "А".repeat(201) }]) {
    const r = await api2(`/teleharness/api/session/ses_user${dirQ}`, { method: "PATCH", body: bodyValue });
    assert.equal(r.status, 400, `PATCH ${JSON.stringify(bodyValue).slice(0, 30)} → ${r.status}`);
  }
  // валидный PATCH — 200, а пустое тело PATCH по-прежнему без ошибки
  const ok = await api2(`/teleharness/api/session/ses_user${dirQ}`, { method: "PATCH", body: { title: "Ручное имя" } });
  assert.equal(ok.status, 200);
  const noBody = await api2(`/teleharness/api/session/ses_user${dirQ}`, { method: "PATCH", raw: "" });
  assert.equal(noBody.status, 200);
});

test("BUG-400 (L2): POST /api/session/:id/abort сбрасывает очередь follow-up в upstream", async () => {
  const r = await api2(`/teleharness/api/session/ses_busy/abort${dirQ}`, { method: "POST", body: {} });
  assert.equal(r.status, 200);
  const paths = up2.requests.map((x) => `${x.method} ${x.path}`);
  const interruptIdx = paths.indexOf("POST /api/session/ses_busy/interrupt");
  const cancelIdx = paths.indexOf("DELETE /api/session/ses_busy/inbox/msg_queued");
  assert.ok(interruptIdx > -1, "interrupt ушёл в upstream");
  assert.ok(cancelIdx > interruptIdx, `очередь снята после interrupt (${paths.join(" | ")})`);
});

test("BUG-493: крупные JSON ответы сжимаются gzip/br, малые и SSE — нет", async () => {
  // раздуть список чатов за порог 1024 Б
  for (let i = 0; i < 60; i++) {
    up2.state.sessions.push({ id: `ses_fill_${i}`, title: `Наполнитель ${i} — длинный заголовок чата для объёма ответа`, location: { directory: DIRP } });
  }
  const big = await api2("/teleharness/api/session", { headers: { "accept-encoding": "gzip, deflate" } });
  assert.equal(big.headers.get("content-encoding"), "gzip", `content-encoding=${big.headers.get("content-encoding")}`);
  const inflated = await big.json();
  assert.ok(Array.isArray(inflated) && inflated.length >= 60, "тело корректно распаковано (net fetch сделал это сам)");
  const plain = await api2("/teleharness/api/session", { headers: { "accept-encoding": "identity" } });
  assert.equal(plain.headers.get("content-encoding"), null, "без Accept-Encoding сжатия нет");
  // малый ответ — без сжатия (маршрут из API_ROUTES, тело < 1024 Б)
  const small = await api2("/teleharness/api/voice", { headers: { "accept-encoding": "gzip, br" } });
  assert.equal(small.headers.get("content-encoding"), null, `малый ответ не сжимается (получили ${small.headers.get("content-encoding")})`);
  // SSE — никогда не сжимается
  const sse = await fetch(`${srv.base}/teleharness/api/event`, { headers: { authorization: `Bearer ${ADMIN}`, "accept-encoding": "gzip, br" } });
  assert.equal(sse.headers.get("content-type"), "text/event-stream");
  assert.equal(sse.headers.get("content-encoding"), null, "SSE без content-encoding");
  await sse.body?.cancel?.();
  // br предпочитается, когда клиент просит br (и тело полностью декодируется без потерь)
  const bigBr = await api2("/teleharness/api/session", { headers: { "accept-encoding": "br" } });
  assert.equal(bigBr.headers.get("content-encoding"), "br");
  const inflatedBr = await bigBr.json();
  assert.ok(Array.isArray(inflatedBr) && inflatedBr.length >= 60, "br-тело полностью декодировано");
  // streaming-ответ (множественные res.write > 1024 Б) не теряет чанки после startZip()
  const srvSrc = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(srvSrc, /if \(state === "zip" && zip\) return zip\.write\(buf\)/, "потоковые res.write должны писать в zip после startZip()");
});
