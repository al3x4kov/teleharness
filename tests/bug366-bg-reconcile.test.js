// BUG-366 (BUG-01.96): сверка фоновых субагентов с /api/status и перечитка
// пустых/упавших лент детей при pollBusy(), visibilitychange и session.idle.
// Run: node --test tests/bug366-bg-reconcile.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import * as store from "../src/lib/store.js";

const { active, busyMap, sessions, handleEvent } = store;
const MAIN = "ses_main_366";
const CHILD = "ses_child_366";
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

function stubFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const c = { url: String(url), path: String(url).split("?")[0], method: opts.method ?? "GET", body: opts.body ? JSON.parse(opts.body) : null };
    calls.push(c);
    return handler(c);
  };
  return { calls, restore: () => (globalThis.fetch = real) };
}
const ok = (body, status = 200) => ({ ok: true, status, json: async () => body, headers: { get: () => null } });
const fail = (status) => ({ ok: false, status, json: async () => ({}) });

function reset() {
  active.value = null;
  sessions.value = [];
  busyMap.value = {};
  store.resetChildFeeds();
}

function setupBgRun({ startedAt = Date.now() - 60_000 } = {}) {
  sessions.value = [
    { id: MAIN, directory: "/srv/test" },
    { id: CHILD, parentID: MAIN, directory: "/srv/test" },
  ];
  active.value = {
    id: MAIN,
    title: "Проверка",
    status: "idle",
    lastEventAt: startedAt,
    loading: false,
    loadError: false,
    messages: [
      {
        info: { id: "a1", role: "assistant", sessionID: MAIN, time: { created: startedAt, completed: startedAt + 1000 } },
        parts: [
          {
            id: "call_bg",
            callID: "call_bg",
            type: "tool",
            tool: "subagent",
            time: { created: startedAt, completed: startedAt + 500 },
            state: {
              status: "completed",
              input: { agent: "observer", description: "Проверка экранов", background: true },
              metadata: { sessionID: CHILD, status: "running" },
            },
          },
        ],
      },
    ],
  };
}

test("BUG-366 [1]: упавшая при старте лента ребёнка перечитывается при pollBusy() когда ребёнок не busy → состояние done", async () => {
  reset();
  let failChild = true;
  const f = stubFetch(async (c) => {
    if (c.path.endsWith("/session/status") || c.path.endsWith("/status")) return ok({});
    if (c.path.endsWith(`/session/${CHILD}/message`)) {
      if (failChild) return fail(500);
      return ok([
        { info: { id: "cm2", role: "assistant", sessionID: CHILD, time: { created: Date.now() - 10_000, completed: Date.now() - 5_000 } }, parts: [{ type: "text", text: "Аудит готов" }] },
        { info: { id: "cm1", role: "user", sessionID: CHILD }, parts: [{ type: "text", text: "Проверь" }] },
      ]);
    }
    return ok({});
  });
  try {
    setupBgRun();
    await tick(25);
    assert.equal(store.childFeedOf(CHILD), null, "после первой 500 ленты нет");
    assert.equal(store.chatRuns.value[0].state, "running", "пока не было сверки — запуск running");
    assert.equal(store.agentsBusy.value, true);

    // Сервер уже завершил ребёнка (status = {}, в истории есть финальный текст)
    failChild = false;
    await store.pollBusy();
    await tick(30);

    assert.equal(store.chatRuns.value[0].state, "done", "после pollBusy() лента перечитана и запуск перешёл в done");
    assert.equal(store.agentsBusy.value, false, "полоса «Фоном работают…» исчезает");
    assert.equal(store.chatRuns.value[0].output, "Аудит готов");
  } finally {
    f.restore();
    reset();
  }
});

test("BUG-366 [2]: лента ребёнка null/без финального текста + busy=false + metadata.status:'running' → не running после сверки", async () => {
  reset();
  const f = stubFetch(async (c) => {
    if (c.path.endsWith("/session/status") || c.path.endsWith("/status")) return ok({});
    if (c.path.endsWith(`/session/${CHILD}/message`)) {
      // Ребёнок завершился без текстового сообщения (только tool-шаг)
      return ok([
        { info: { id: "cm2", role: "assistant", sessionID: CHILD }, parts: [{ id: "t1", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "/srv/a.js" } } }] },
      ]);
    }
    return ok({});
  });
  try {
    setupBgRun({ startedAt: Date.now() - 60_000 });
    await tick(25);
    assert.equal(store.chatRuns.value[0].state, "running", "до сверки запуск считается running");

    await store.pollBusy();
    await tick(30);

    assert.notEqual(store.chatRuns.value[0].state, "running", "после сверки с /api/status (busy=false) и перечитки ленты запуск больше не running");
    assert.equal(store.agentsBusy.value, false, "agentsBusy снят");
  } finally {
    f.restore();
    reset();
  }
});

test("BUG-366 [3]: visibilitychange → visible запускает сверку и снимает зависшую полосу", async () => {
  reset();
  let childHasText = false;
  const f = stubFetch(async (c) => {
    if (c.path.endsWith("/session/status") || c.path.endsWith("/status")) return ok({});
    if (c.path.endsWith(`/session/${CHILD}/message`)) {
      if (!childHasText) return ok([]);
      return ok([{ info: { id: "cm2", role: "assistant", sessionID: CHILD }, parts: [{ type: "text", text: "Готово после сна" }] }]);
    }
    return ok({});
  });
  const prevDoc = globalThis.document;
  try {
    setupBgRun({ startedAt: Date.now() - 5_000 });
    await tick(25);
    assert.equal(store.chatRuns.value[0].state, "running");

    // Вкладка вернулась из фона на телефоне
    childHasText = true;
    globalThis.document = { visibilityState: "visible" };
    assert.equal(typeof store.onVisibilityChange, "function", "onVisibilityChange экспортирован из store");
    await store.onVisibilityChange();
    await tick(30);

    assert.equal(store.chatRuns.value[0].state, "done", "после возврата во вкладку лента перечитана → done");
    assert.equal(store.agentsBusy.value, false);
  } finally {
    globalThis.document = prevDoc;
    f.restore();
    reset();
  }
});

test("BUG-366 [4]: session.idle дочерней сессии с пустой лентой перечитывает её и завершает запуск", async () => {
  reset();
  let ready = false;
  const f = stubFetch(async (c) => {
    if (c.path.endsWith(`/session/${CHILD}/message`)) {
      if (!ready) return ok([]);
      return ok([{ info: { id: "cm2", role: "assistant", sessionID: CHILD }, parts: [{ type: "text", text: "Финал по idle" }] }]);
    }
    return ok({});
  });
  try {
    setupBgRun({ startedAt: Date.now() - 3_000 });
    busyMap.value = { [CHILD]: Date.now() - 3_000 };
    await tick(25);
    assert.equal(store.chatRuns.value[0].state, "running");

    ready = true;
    handleEvent({ type: "session.idle", properties: { sessionID: CHILD } });
    await tick(30);

    assert.equal(store.chatRuns.value[0].state, "done", "session.idle ребёнка перечитал ленту → done");
    assert.equal(store.agentsBusy.value, false);
  } finally {
    f.restore();
    reset();
  }
});

test("BUG-366 [5]: неудачная загрузка ленты ретраится после задержки retryMs", async () => {
  reset();
  let calls = 0;
  const f = stubFetch(async (c) => {
    if (c.path.endsWith(`/session/${CHILD}/message`)) {
      calls += 1;
      if (calls === 1) return fail(500);
      return ok([{ info: { id: "m1", role: "assistant", sessionID: CHILD }, parts: [{ type: "text", text: "ok" }] }]);
    }
    return ok({});
  });
  try {
    active.value = { id: MAIN, status: "idle", messages: [] };
    await store.ensureChildFeed(CHILD, { retryMs: 25 });
    assert.equal(store.childFeedOf(CHILD), null);
    // Сразу без задержки — не ретраится
    await store.ensureChildFeed(CHILD, { retryMs: 25 });
    assert.equal(calls, 1, "до истечения backoff повторного запроса нет");
    await tick(35);
    // После задержки — ретрай срабатывает и загружает ленту
    await store.ensureChildFeed(CHILD, { retryMs: 25 });
    assert.equal(calls, 2, "после задержки лента ретраится");
    assert.equal(store.childFeedOf(CHILD)?.length, 1);
  } finally {
    f.restore();
    reset();
  }
});
