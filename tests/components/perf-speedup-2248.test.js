// FEAT-09.32 (v2.24.8): компонентные тесты на все 3 столпа ускорения:
//   1) ToolCard — ленивый рендер .tool-body только при открытии или статусе error;
//   2) Markdown — ленивый импорт highlight.js только при наличии code fence;
//   3) HomeView — оконный рендер HOME_PAGE=40, «Показать ещё», обход окна при поиске и waitingOnly;
//   4) store — HISTORY_PAGE=30, in-memory LRU-кэш 8 чатов и sessionStorage SWR-кэш /api/session.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch, fetchCalls } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    ToolCard: "src/components/chat/ToolCard.jsx",
    Markdown: "src/components/chat/Markdown.jsx",
    isHljsLoaded: "src/components/chat/Markdown.jsx#isHljsLoaded",
    HomeView: "src/components/views/HomeView.jsx",
    HOME_PAGE: "src/components/views/HomeView.jsx#HOME_PAGE",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.clearChatCache();
  ui.store.clearSessionsCache();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.pins.value = [];
  ui.store.busyMap.value = {};
  ui.store.pendingMap.value = {};
  ui.store.dialogs.value = [];
  ui.store.active.value = null;
  ui.store.setActiveId(null);
  sessionStorage.clear();
  installFetch();
});

// ---------------------------------------------------------------------------
// 1. ToolCard: ленивый рендер тела
// ---------------------------------------------------------------------------
test("FEAT-09.32: ToolCard не монтирует .tool-body пока completed карточка свёрнута, и монтирует при открытии", () => {
  const part = {
    id: "p_bash",
    type: "tool",
    tool: "bash",
    state: {
      status: "completed",
      input: { command: "echo hello-world", description: "Печать приветствия" },
      output: "hello-world\n",
    },
  };
  const { root } = t$.mount(ui.ToolCard, { part });
  const det = $(root, "details");
  assert.ok(det);
  assert.equal(det.open, false);
  assert.equal($(root, ".tool-body"), null, "свёрнутая карточка не должна монтировать .tool-body");

  t$.click($(det, "summary"));
  assert.ok($(root, ".tool-body"), "после раскрытия .tool-body смонтирован");
  assert.match($(root, ".tool-cmdline").textContent, /echo hello-world/);
  assert.match($(root, ".tool-output").textContent, /hello-world/);
});

test("FEAT-09.32: ToolCard со статусом error монтирует .tool-body сразу", () => {
  const part = {
    id: "p_err",
    type: "tool",
    tool: "bash",
    state: {
      status: "error",
      input: { command: "false" },
      output: "exit 1",
    },
  };
  const { root } = t$.mount(ui.ToolCard, { part });
  assert.equal($(root, "details").open, true);
  assert.ok($(root, ".tool-body"), "ошибочная карточка должна сразу рендерить .tool-body");
  assert.match($(root, ".tool-output").textContent, /exit 1/);
});

// ---------------------------------------------------------------------------
// 2. Markdown: ленивая загрузка highlight.js
// ---------------------------------------------------------------------------
test("FEAT-09.32: Markdown не грузит highlight.js для обычного текста и подгружает при code fence", async () => {
  assert.equal(ui.isHljsLoaded(), false, "до первого блока кода hljs не загружен");
  const { root, rerender } = t$.mount(ui.Markdown, { text: "Обычный абзац **без** кода." });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ui.isHljsLoaded(), false, "обычный Markdown не должен триггерить hljs-loader");
  assert.equal($(root, ".md-code"), null);

  rerender({ text: "```js\nconst answer = 42;\n```" });
  await new Promise((r) => setTimeout(r, 30));
  t$.flush();
  assert.equal(ui.isHljsLoaded(), true, "блок кода должен подгрузить hljs-loader");
  const code = $(root, "code.hljs");
  assert.ok(code, "блок кода смонтирован");
  assert.ok(code.innerHTML.includes("hljs-keyword") || code.textContent.includes("const answer = 42"));
});

// ---------------------------------------------------------------------------
// 3. HomeView: оконный рендер HOME_PAGE=40 + кнопка «Показать ещё» + обход при поиске
// ---------------------------------------------------------------------------
function makeSessions(n) {
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => ({
    id: `ses_w_${String(i).padStart(3, "0")}`,
    title: i === n - 1 ? "Уникальный хвост поиска" : `Чат #${i + 1}`,
    directory: "/srv/proj",
    time: { created: now - (i + 1) * 60_000, updated: now - i * 60_000 },
  }));
}

test("FEAT-09.32: HomeView рендерит HOME_PAGE=40 строк, догружает по кнопке и обходит окно при поиске/waitingOnly", () => {
  assert.equal(ui.HOME_PAGE, 40);
  ui.store.me.value = { id: "u_home", name: "Админ", role: "admin" };
  ui.store.sessions.value = makeSessions(120);
  // Последний чат ждёт ответа пользователя (открытый диалог разрешения)
  ui.store.dialogs.value = [{ id: "d_wait", sessionID: "ses_w_119", kind: "permission" }];

  const { root } = t$.mount(ui.HomeView, { navigate: () => {} });
  assert.equal($$(root, ".session-row").length, 40, "первый кадр должен монтировать ровно 40 строк");
  const moreBtn = $(root, ".home-more-btn");
  assert.ok(moreBtn, "должна быть кнопка «Показать ещё»");
  assert.match(moreBtn.textContent, /80/, "кнопка показывает остаток (80)");

  // Клик «Показать ещё» расширяет окно до 80
  t$.fire(moreBtn, "click");
  assert.equal($$(root, ".session-row").length, 80, "после клика смонтировано 80 строк");
  assert.match($(root, ".home-more-btn").textContent, /40/);

  // Поиск обходит окно и находит 120-й чат
  const input = $(root, "input.home-search");
  assert.ok(input);
  input.value = "Уникальный хвост";
  t$.fire(input, "input");
  const searchRows = $$(root, ".session-row");
  assert.equal(searchRows.length, 1);
  assert.match(searchRows[0].textContent, /Уникальный хвост поиска/);
  assert.equal($(root, ".home-more-btn"), null, "при поиске кнопка «Показать ещё» скрыта");

  // Очистка поиска + waitingOnly находит 120-й чат за пределами окна 40
  input.value = "";
  t$.fire(input, "input");
  const waitBtn = $(root, ".filter-chip");
  assert.ok(waitBtn);
  t$.fire(waitBtn, "click");
  assert.equal($$(root, ".session-row").length, 1);
  assert.match($(root, ".session-row").textContent, /Уникальный хвост поиска/);
});

// ---------------------------------------------------------------------------
// 4. store: HISTORY_PAGE=30, LRU-кэш чатов и sessionStorage SWR-кэш
// ---------------------------------------------------------------------------
test("FEAT-09.32: HISTORY_PAGE=30, ?compact=1 в запросе и мгновенный LRU-кэш при возврате в чат", async () => {
  assert.equal(ui.store.HISTORY_PAGE, 30);
  ui.store.me.value = { id: "u_lru", name: "Админ", role: "admin" };
  ui.store.sessions.value = [
    { id: "ses_a", title: "A", directory: "/p" },
    { id: "ses_b", title: "B", directory: "/p" },
  ];

  const msgOf = (sid) => [{ info: { id: `m_${sid}`, sessionID: sid, role: "assistant" }, parts: [{ id: `p_${sid}`, type: "text", text: `Hello ${sid}` }] }];
  let releaseSecondA;
  let aCalls = 0;

  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/session/ses_a/message",
      reply: async () => {
        aCalls++;
        if (aCalls === 2) {
          await new Promise((r) => { releaseSecondA = r; });
        }
        return msgOf("ses_a");
      },
    },
    { method: "GET", path: "/teleharness/api/session/ses_b/message", reply: () => msgOf("ses_b") },
    { method: "DELETE", path: "/teleharness/api/session/ses_a", reply: () => ({ ok: true }) },
    { method: "GET", path: "/teleharness/api/session", reply: () => [{ id: "ses_b", title: "B", directory: "/p" }] },
    { method: "GET", path: "/teleharness/api/session/active", reply: () => ({}) },
    { method: "GET", path: "/teleharness/api/session/ses_a/plan", reply: () => ({ plan: null }) },
    { method: "GET", path: "/teleharness/api/session/ses_b/plan", reply: () => ({ plan: null }) },
    { method: "GET", path: "/teleharness/api/session/ses_a/children", reply: () => [] },
    { method: "GET", path: "/teleharness/api/session/ses_b/children", reply: () => [] },
  ]);

  // Первое открытие ses_a — уходит limit=30&compact=1
  await ui.store.openSession("ses_a");
  const firstCall = fetchCalls.find((c) => c.path === "/teleharness/api/session/ses_a/message");
  assert.ok(firstCall, "запрос истории должен уйти");
  assert.equal(firstCall.query.limit, "30");
  assert.equal(firstCall.query.compact, "1");
  assert.equal(ui.store.active.value?.messages?.length, 1);

  // Переход в ses_b — ses_a снимком ложится в LRU-кэш
  await ui.store.openSession("ses_b");
  assert.equal(ui.store.active.value?.id, "ses_b");

  // Возврат в ses_a — кэш рендерится мгновенно (loading === false), пока фоновый refresh ждёт
  const pReopen = ui.store.openSession("ses_a");
  assert.equal(ui.store.active.value?.id, "ses_a");
  assert.equal(ui.store.active.value?.loading, false, "повторное открытие из LRU не должно показывать скелетон");
  assert.equal(ui.store.active.value?.messages?.[0]?.info?.id, "m_ses_a");
  releaseSecondA?.();
  await pReopen;

  // Удаление чата инвалидирует его запись в LRU (нет показа устаревших сообщений)
  await ui.store.deleteSessionById("ses_a");
  ui.store.closeSession();
  const pGone = ui.store.openSession("ses_a");
  assert.equal(ui.store.active.value?.loading, true, "после deleteSessionById кэш должен быть инвалидирован");
  assert.equal(ui.store.active.value?.messages?.length, 0);
  await pGone;

  // Явная инвалидация известного чата ses_b заставляет показать loading и заново запросить /message
  ui.store.closeSession();
  ui.store.invalidateChatCache("ses_b");
  let bRefetched = false;
  let releaseB;
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/session/ses_b/message",
      reply: () => {
        bRefetched = true;
        return new Promise((r) => { releaseB = r; });
      },
    },
    { method: "GET", path: "/teleharness/api/session/ses_b/plan", reply: () => ({ plan: null }) },
    { method: "GET", path: "/teleharness/api/session/ses_b/children", reply: () => [] },
  ]);
  const pB = ui.store.openSession("ses_b");
  assert.equal(ui.store.active.value?.loading, true, "после invalidateChatCache кэш сброшен");
  assert.equal(bRefetched, true);
  releaseB?.(msgOf("ses_b"));
  await pB;
});

test("FEAT-09.32: sessionStorage SWR-кэш пишется в refreshSessions(), гидрирует sessions на boot() и очищается на logout()", async () => {
  const user = { id: "u_swr", name: "Админ", role: "admin" };
  const serverList = [{ id: "ses_cached", title: "Из кэша", directory: "/p", time: { updated: Date.now() } }];

  installFetch([
    { method: "GET", path: "/teleharness/api/session", reply: () => serverList },
    { method: "GET", path: "/teleharness/api/auth/me", reply: () => ({ user }) },
    { method: "POST", path: "/teleharness/api/auth/logout", reply: () => ({ ok: true }) },
  ]);

  ui.store.me.value = user;
  await ui.store.refreshSessions();
  assert.ok(sessionStorage.getItem("teleharness.sessions.swr.v1:u_swr"), "refreshSessions должен записать SWR-кэш");

  // Симулируем перезагрузку страницы: in-memory сигналы пусты, sessionStorage остался
  ui.store.me.value = null;
  ui.store.sessions.value = [];

  await ui.store.boot();
  assert.equal(ui.store.me.value?.id, "u_swr");
  assert.equal(ui.store.sessions.value.length, 1);
  assert.equal(ui.store.sessions.value[0].id, "ses_cached");
  assert.equal(ui.store.needsSessionsRefresh(), true, "гидрированный кэш должен требовать фонового refresh");

  await ui.store.logout();
  assert.equal(sessionStorage.getItem("teleharness.sessions.swr.v1:u_swr"), null, "logout обязан чистить SWR-кэш");
  assert.equal(ui.store.sessions.value.length, 0);
});
