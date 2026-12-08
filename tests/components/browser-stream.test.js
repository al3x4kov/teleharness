// L2 компонентные тесты ToolCard + BrowserStream + BrowserFullscreenModal:
// - свёрнут по умолчанию (0 сетевых соединений),
// - раскрытие подключает стрим (WS с fallback на SSE),
// - полноэкранный режим с интерактивным кликом/вводом, сохранением cookies и явным выходом (кнопка + Esc),
// - уведомление о завершении стрима с сохранением последнего кадра (inline + fullscreen),
// - тенант не видит ни бейджа, ни стрима.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
const origWS = globalThis.WebSocket;
const origES = globalThis.EventSource;

const ADMIN = { id: "admin", name: "admin", role: "admin" };
const TENANT = { id: "u_qa", name: "qa", role: "user" };

before(async () => {
  ui = await loadUI({
    ToolCard: "src/components/chat/ToolCard.jsx",
    CompactBrowserSteps: "src/components/chat/CompactBrowserSteps.jsx",
    resetTransportCache: "src/components/chat/BrowserStream.jsx#__resetBrowserStreamTransportCache",
    mapClientToNormalized: "src/components/chat/BrowserFullscreenModal.jsx#mapClientToNormalized",
    isBrowserTool: "src/lib/normalize.js#isBrowserTool",
    extractBrowserSessionId: "src/lib/normalize.js#extractBrowserSessionId",
    stripBrowserSessionMarker: "src/lib/normalize.js#stripBrowserSessionMarker",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.resetTransportCache();
  ui.store.me.value = null;
  ui.store.browserSessions.value = {};
  ui.store.notice.value = null;
  globalThis.WebSocket = origWS;
  globalThis.EventSource = origES;
  installFetch();
});

function makeBrowserPart(overrides = {}) {
  return {
    id: "prt_1",
    type: "tool",
    tool: "playwright_browser_navigate",
    sessionID: "chat-1",
    state: {
      status: "running",
      input: { url: "https://example.com" },
      output: "Navigated to https://example.com\n[browser-session:br_demo123]",
      time: { start: Date.now() - 1500 },
      ...(overrides.state || {}),
    },
    ...overrides,
  };
}

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.closed = false;
    FakeWebSocket.instances.push(this);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }
  emitOpen() {
    this.readyState = 1;
    this.onopen?.();
  }
  emitMsg(obj) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

test("normalize helpers: isBrowserTool, extractBrowserSessionId и stripBrowserSessionMarker", () => {
  assert.equal(ui.isBrowserTool("playwright_browser_navigate"), true);
  assert.equal(ui.isBrowserTool("browser_click"), true);
  assert.equal(ui.isBrowserTool("mcp__playwright__browser_snapshot"), true);
  assert.equal(ui.isBrowserTool("bash"), false);

  const part = makeBrowserPart();
  assert.equal(ui.extractBrowserSessionId(part), "br_demo123");
  assert.equal(ui.stripBrowserSessionMarker(part.state.output), "Navigated to https://example.com");
});

test("ToolCard: шаг браузера свёрнут по умолчанию и НЕ открывает сетевых соединений, пока не раскрыт", async () => {
  ui.store.me.value = ADMIN;
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  installFetch([]);

  const h = t$.mount(ui.ToolCard, { part: makeBrowserPart() });
  await t$.flush(5);

  const details = $(h.root, "details");
  assert.ok(details, "рендерится details");
  assert.equal(details.open, false, "шаг свёрнут по умолчанию");
  assert.ok($(h.root, "[data-browser-badge='live']"), "в шапке админа показан Live-бейдж");
  assert.equal($(h.root, "[data-browser-stream]"), null, "стрим НЕ смонтирован пока шаг свёрнут");
  assert.equal(fetchCalls.length, 0, "0 HTTP-запросов в свёрнутом виде");
  assert.equal(FakeWebSocket.instances.length, 0, "0 WebSocket-соединений в свёрнутом виде");
  h.unmount();
});

test("ToolCard: раскрытие подключает WS, показывает кадр, открывает fullscreen, отправляет клик/текст/cookies, реагирует на ended и выходит по кнопке", async () => {
  ui.store.me.value = ADMIN;
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  let savedCookies = false;
  installFetch([
    {
      method: "GET",
      path: /\/browser\/sessions\/br_demo123$/,
      reply: () => ({ id: "br_demo123", status: "active", url: "https://example.com", title: "Example", viewport: { width: 1280, height: 800 } }),
    },
    {
      method: "POST",
      path: /\/browser\/sessions\/br_demo123\/ticket$/,
      reply: () => ({ ticket: "tk_once_123", expiresInMs: 60000 }),
    },
    {
      method: "POST",
      path: /\/browser\/sessions\/br_demo123\/save-cookies$/,
      reply: () => {
        savedCookies = true;
        return { ok: true, profileName: "default", cookiesCount: 3 };
      },
    },
  ]);

  const h = t$.mount(ui.ToolCard, { part: makeBrowserPart() });
  await t$.flush(3);

  // Раскрываем шаг браузера
  const details = $(h.root, "details");
  t$.act(() => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  await t$.waitFor(() => FakeWebSocket.instances.length === 1);

  assert.equal(FakeWebSocket.instances.length, 1, "открылся 1 WebSocket при раскрытии");
  const ws = FakeWebSocket.instances[0];
  t$.act(() => {
    ws.emitOpen();
    ws.emitMsg({ type: "meta", url: "https://example.com", title: "Example", viewport: { width: 1280, height: 800 } });
    ws.emitMsg({ type: "frame", mime: "image/jpeg", data: "QUJD", width: 1280, height: 800 });
  });
  await t$.flush(4);

  const img = $(h.root, ".browser-stream-img");
  assert.ok(img, "inline кадр отрендерился");
  assert.equal(img.getAttribute("src"), "data:image/jpeg;base64,QUJD");

  // Открываем полноэкранный режим — должен рендериться через portal прямо в document.body,
  // а НЕ внутри .tool-card (иначе шапка и композер чата на iOS перекрывают кнопку выхода).
  t$.click($(h.root, "[data-browser-expand='1']"));
  await t$.flush(4);

  assert.equal($(h.root, ".browser-fs-overlay"), null, "fullscreen НЕ заперт внутри .tool-card");
  const fsOverlay = document.body.querySelector(".browser-fs-overlay");
  assert.ok(fsOverlay, "открылся полноэкранный режим в document.body portal");
  assert.ok(ws.sent.some((m) => m.type === "mode" && m.mode === "fullscreen"), "WS переведён в режим fullscreen");

  // Сохраняем cookies
  t$.click($(fsOverlay, ".browser-fs-cookies"));
  await t$.waitFor(() => savedCookies === true);
  assert.equal(savedCookies, true, "POST /save-cookies вызван");

  // Отправляем текст из нижней панели
  const textInput = $(fsOverlay, ".browser-fs-type-input");
  t$.typeInto(textInput, "hello");
  t$.fire($(fsOverlay, ".browser-fs-type-form"), "submit");
  await t$.flush(2);
  assert.ok(ws.sent.some((m) => m.type === "input" && m.kind === "text" && m.text === "hello"), "ввод текста отправлен по WS");

  // Симулируем завершение стрима ИИ — полноэкранный режим НЕ выкидывает, а показывает баннер и держит последний кадр
  t$.act(() => {
    ws.emitMsg({ type: "ended", reason: "turn_completed" });
  });
  await t$.flush(4);
  assert.ok(document.body.querySelector(".browser-fs-overlay"), "полноэкранный режим остался открыт с последним кадром");
  assert.ok(document.body.querySelector("[data-browser-ended-banner='1']"), "показан баннер завершения стрима в fullscreen");
  assert.ok(document.body.querySelector(".browser-fs-frame"), "последний кадр остался видимым");

  // Выходим из полноэкранного режима по явной кнопке выхода
  t$.click(document.body.querySelector("[data-browser-fs-exit='1']"));
  await t$.flush(4);
  assert.equal(document.body.querySelector(".browser-fs-overlay"), null, "выход из полного экрана сработал");
  assert.ok($(h.root, "[data-browser-ended-inline='1']"), "внутри шага также видно уведомление о завершении");

  // Сворачиваем шаг — WS закрывается
  t$.act(() => {
    details.open = false;
    details.dispatchEvent(new Event("toggle"));
  });
  await t$.flush(4);
  assert.equal(ws.closed, true, "WS закрыт при сворачивании шага");
  h.unmount();
});

test("ToolCard: тенант не видит ни Live-бейджа, ни компонента BrowserStream и делает 0 запросов", async () => {
  ui.store.me.value = TENANT;
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  installFetch([]);

  const h = t$.mount(ui.ToolCard, { part: makeBrowserPart() });
  await t$.flush(3);
  const details = $(h.root, "details");
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  await t$.flush(5);

  assert.equal($(h.root, "[data-browser-badge]"), null);
  assert.equal($(h.root, "[data-browser-stream]"), null);
  assert.equal(fetchCalls.length, 0);
  assert.equal(FakeWebSocket.instances.length, 0);
  h.unmount();
});

test("ToolCard: распознаёт OpenCode v2 execute code-mode вызов playwright.browser_navigate", async () => {
  ui.store.me.value = ADMIN;
  ui.store.browserSessions.value = {
    bs_oc2_exec: { id: "bs_oc2_exec", status: "active", url: "http://127.0.0.1:18923/cf-demo" },
  };
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  installFetch([
    {
      method: "GET",
      path: /\/browser\/sessions\/bs_oc2_exec$/,
      reply: () => ({ id: "bs_oc2_exec", status: "active", url: "http://127.0.0.1:18923/cf-demo", title: "Demo", viewport: { width: 1280, height: 800 } }),
    },
    {
      method: "POST",
      path: /\/browser\/sessions\/bs_oc2_exec\/ticket$/,
      reply: () => ({ ticket: "tk_oc2", expiresInMs: 60000 }),
    },
  ]);

  const oc2Part = {
    type: "tool",
    tool: "execute",
    sessionID: "chat_oc2",
    state: {
      status: "completed",
      input: { code: 'return await tools.playwright.browser_navigate({ url: "http://127.0.0.1:18923/cf-demo" });' },
      metadata: {
        toolCalls: [{ tool: "playwright.browser_navigate", status: "completed", input: { url: "http://127.0.0.1:18923/cf-demo" } }],
      },
      output: '{"url":"http://127.0.0.1:18923/cf-demo"}\n[browser-session:bs_oc2_exec]',
    },
  };

  const h = t$.mount(ui.ToolCard, { part: oc2Part });
  await t$.flush(2);

  const details = $(h.root, "details");
  assert.equal(details.open, false, "по умолчанию свёрнут");
  assert.ok($(h.root, "[data-browser-badge='live']"), "Live-бейдж виден для OpenCode v2 execute-обёртки");
  assert.ok($(h.root, ".tool-name").textContent.includes("http://127.0.0.1:18923/cf-demo"), "URL виден в заголовке шага");

  t$.act(() => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  await t$.waitFor(() => FakeWebSocket.instances.length === 1);
  assert.ok($(h.root, "[data-browser-stream]"), "BrowserStream открылся внутри раскрытого execute-шага");
  h.unmount();
});

test("ToolCard: распознаёт ACP/Gemini шаг tool='other' с title='playwright_browser_navigate'", async () => {
  ui.store.me.value = ADMIN;
  ui.store.browserSessions.value = {
    bs_acp_1: { id: "bs_acp_1", chatSessionId: "chat_acp", status: "active", url: "https://pathofexile2.com/login" },
  };
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  installFetch([]);

  const acpPart = {
    type: "tool",
    tool: "other",
    sessionID: "chat_acp",
    state: {
      status: "running",
      title: "playwright_browser_navigate",
      input: { url: "https://pathofexile2.com/login", description: "playwright_browser_navigate" },
    },
  };

  assert.equal(ui.isBrowserTool(acpPart), true, "ACP other+playwright_browser_navigate распознан как браузер");
  const h = t$.mount(ui.ToolCard, { part: acpPart });
  await t$.flush(2);

  assert.ok($(h.root, "[data-browser-badge='live']"), "Live-бейдж виден на ACP шаге браузера");
  assert.ok($(h.root, ".tool-name").textContent.includes("https://pathofexile2.com/login"), "URL показан в заголовке шага");
  h.unmount();
});

test("mapClientToNormalized: корректно проецирует тап с учётом letterbox object-fit: contain", () => {
  // Портретный экран: бокс 390x600 отображает кадр 1280x800 (fitted width=390, height=243.75, top offset=178.125)
  const fakeImg = {
    naturalWidth: 1280,
    naturalHeight: 800,
    getBoundingClientRect: () => ({ left: 0, top: 100, width: 390, height: 600 }),
  };
  // Клик в чёрное letterbox-поле над кадром (clientY = 120 < 278.125) должен вернуть null
  assert.equal(ui.mapClientToNormalized(fakeImg, 195, 120), null);
  // Клик точно в центр экрана (clientX = 195, clientY = 400) -> (0.5, 0.5)
  const center = ui.mapClientToNormalized(fakeImg, 195, 400);
  assert.ok(center);
  assert.ok(Math.abs(center.x - 0.5) < 0.002);
  assert.ok(Math.abs(center.y - 0.5) < 0.002);
});

class FakeEventSource {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.closed = false;
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emitMsg(obj) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

test("BrowserStream (regression): 404 при явном sessionId показывает unavailable без вечного «Подкл...» и без кнопки fullscreen", async () => {
  ui.store.me.value = ADMIN;
  FakeWebSocket.instances = [];
  FakeEventSource.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.EventSource = FakeEventSource;
  installFetch([
    {
      method: "GET",
      path: /\/browser\/sessions\/bs_expired_404$/,
      reply: () => ({ status: 404, body: { error: "Сессия браузера не найдена", code: "session_not_found" } }),
    },
  ]);

  const part = makeBrowserPart({
    state: {
      status: "completed",
      output: "Done\n[browser-session:bs_expired_404]",
    },
  });
  const h = t$.mount(ui.ToolCard, { part });
  const details = $(h.root, "details");
  t$.act(() => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  await t$.waitFor(() => Boolean($(h.root, "[data-browser-stream='unavailable']")));

  assert.ok($(h.root, "[data-browser-stream='unavailable']"), "показан компактный блок unavailable");
  assert.equal($(h.root, "[data-browser-expand='1']"), null, "кнопка fullscreen НЕ показывается для умершей сессии");
  assert.equal(FakeWebSocket.instances.length, 0);
  assert.equal(FakeEventSource.instances.length, 0);
  h.unmount();
});

test("BrowserStream (regression): отказ WS (onerror+onclose) открывает ровно 1 EventSource, а повторное открытие идёт сразу по SSE (кеш WS skip)", async () => {
  ui.store.me.value = ADMIN;
  FakeWebSocket.instances = [];
  FakeEventSource.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  globalThis.EventSource = FakeEventSource;
  let ticketCalls = 0;
  installFetch([
    {
      method: "GET",
      path: /\/browser\/sessions\/bs_sse_only$/,
      reply: () => ({ id: "bs_sse_only", status: "active", url: "https://poe2.example", title: "PoE2", viewport: { width: 1280, height: 800 } }),
    },
    {
      method: "POST",
      path: /\/browser\/sessions\/bs_sse_only\/ticket$/,
      reply: () => {
        ticketCalls += 1;
        return { ticket: `tk_${ticketCalls}`, expiresInMs: 30_000 };
      },
    },
  ]);

  const part = makeBrowserPart({
    state: { status: "running", output: "[browser-session:bs_sse_only]" },
  });
  const h1 = t$.mount(ui.ToolCard, { part });
  const d1 = $(h1.root, "details");
  t$.act(() => {
    d1.open = true;
    d1.dispatchEvent(new Event("toggle"));
  });
  await t$.waitFor(() => FakeWebSocket.instances.length === 1);

  // Симулируем отказ прокси (teleharness-edge 404): браузер шлёт onerror, а затем сразу onclose
  const ws = FakeWebSocket.instances[0];
  t$.act(() => {
    ws.onerror?.();
    ws.onclose?.();
  });
  await t$.flush(4);

  assert.equal(FakeEventSource.instances.length, 1, "открылся ровно 1 EventSource (нет дубля SSE!)");
  assert.equal(ticketCalls, 1);

  // Переход в fullscreen переоткрывает SSE через общий openSse с сохранением onerror
  t$.click($(h1.root, "[data-browser-expand='1']"));
  await t$.flush(3);
  assert.equal(FakeEventSource.instances.length, 2);
  assert.equal(FakeEventSource.instances[0].closed, true, "старый preview SSE закрыт");
  assert.equal(typeof FakeEventSource.instances[1].onerror, "function", "у fullscreen SSE есть onerror");
  assert.ok(FakeEventSource.instances[1].url.includes("mode=fullscreen"));
  h1.unmount();

  // Повторное монтирование должно СРАЗУ пойти по SSE без /ticket и без нового WebSocket
  const h2 = t$.mount(ui.ToolCard, { part });
  const d2 = $(h2.root, "details");
  t$.act(() => {
    d2.open = true;
    d2.dispatchEvent(new Event("toggle"));
  });
  await t$.waitFor(() => FakeEventSource.instances.length === 3);
  assert.equal(ticketCalls, 1, "кеш WS skip предотвратил повторный POST /ticket");
  assert.equal(FakeWebSocket.instances.length, 1, "кеш WS skip предотвратил повторный new WebSocket");
  h2.unmount();
});

test("ToolCard (regression): исторический шаг с status='error' раскрывает текст ошибки, но НЕ спамит GET /browser/sessions/:id (0 запросов)", async () => {
  ui.store.me.value = ADMIN;
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  installFetch([]);

  const histErrPart = makeBrowserPart({
    state: {
      status: "error",
      output: "Execution context was destroyed\n[browser-session:bs_old_dead]",
    },
  });
  const h = t$.mount(ui.ToolCard, { part: histErrPart });
  await t$.flush(5);

  const details = $(h.root, "details");
  assert.equal(details.open, true, "ошибка раскрыта, чтобы показать текст");
  assert.ok($(h.root, ".tool-output")?.textContent.includes("Execution context was destroyed"));
  assert.equal($(h.root, "[data-browser-stream]"), null, "BrowserStream НЕ монтируется автоматически для старой ошибки");
  assert.equal(fetchCalls.length, 0, "0 запросов /api/browser/sessions -> нет 404-шторма при открытии чата");
  h.unmount();
});

test("CompactBrowserSteps: в компактном режиме (execDetail OFF) показывает активный шаг браузера свёрнутым, раскрывает стрим и удерживает до сворачивания после завершения", async () => {
  ui.store.me.value = ADMIN;
  FakeWebSocket.instances = [];
  globalThis.WebSocket = FakeWebSocket;
  installFetch([
    {
      method: "GET",
      path: /\/browser\/sessions\/bs_cmp_1$/,
      reply: () => ({ id: "bs_cmp_1", status: "active", url: "https://poe2db.tw/ru/Stormweaver", title: "Stormweaver", viewport: { width: 1280, height: 800 } }),
    },
    {
      method: "POST",
      path: /\/browser\/sessions\/bs_cmp_1\/ticket$/,
      reply: () => ({ ticket: "tk_cmp", expiresInMs: 60000 }),
    },
  ]);

  // Когда активных сессий нет — 0 DOM-узлов (чистый компактный режим)
  const h = t$.mount(ui.CompactBrowserSteps, { sessionId: "chat_cmp", busy: true });
  await t$.flush(2);
  assert.equal($(h.root, "[data-compact-browser-steps]"), null);

  // Появляется активная сессия браузера для этого чата (и чужая — отфильтровывается)
  t$.act(() => {
    ui.store.browserSessions.value = {
      bs_cmp_1: { id: "bs_cmp_1", chatSessionId: "chat_cmp", status: "active", url: "https://poe2db.tw/ru/Stormweaver", createdAt: 1000 },
      bs_other: { id: "bs_other", chatSessionId: "chat_other", status: "active", url: "https://other.example", createdAt: 1001 },
    };
  });
  await t$.flush(2);

  const cards = h.root.querySelectorAll(".tool-card");
  assert.equal(cards.length, 1, "показана только сессия текущего чата");
  const details = $(h.root, "details");
  assert.equal(details.open, false, "по умолчанию свёрнут (0 сетевых соединений)");
  assert.equal(FakeWebSocket.instances.length, 0);
  assert.ok($(h.root, "[data-browser-badge='live']"), "есть бейдж Live");

  // Раскрываем шаг — монтируется BrowserStream
  t$.act(() => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  await t$.waitFor(() => FakeWebSocket.instances.length === 1);
  assert.ok($(h.root, "[data-browser-stream='bs_cmp_1']"));

  // Сессия завершается, пока шаг раскрыт -> карточка НЕ пропадает внезапно, показывает статус завершения
  t$.act(() => {
    ui.store.browserSessions.value = {
      bs_cmp_1: { id: "bs_cmp_1", chatSessionId: "chat_cmp", status: "ended", url: "https://poe2db.tw/ru/Stormweaver", endedReason: "agent_closed", createdAt: 1000, endedAt: 2000 },
    };
  });
  await t$.flush(3);
  assert.ok($(h.root, "[data-compact-browser-steps]"), "раскрытый шаг удерживается после завершения");
  assert.ok($(h.root, "[data-browser-badge='ended']"), "бейдж сменился на завершён");

  // Пользователь сворачивает завершённый шаг -> карточка чисто убирается
  t$.act(() => {
    details.open = false;
    details.dispatchEvent(new Event("toggle"));
  });
  await t$.flush(2);
  assert.equal($(h.root, "[data-compact-browser-steps]"), null, "после сворачивания завершённого шага компактная лента снова чиста");
  h.unmount();

  // Тенанту CompactBrowserSteps не показывается
  ui.store.me.value = TENANT;
  ui.store.browserSessions.value = {
    bs_cmp_2: { id: "bs_cmp_2", chatSessionId: "chat_cmp", status: "active", url: "https://example.com", createdAt: 3000 },
  };
  const ht = t$.mount(ui.CompactBrowserSteps, { sessionId: "chat_cmp", busy: true });
  await t$.flush(2);
  assert.equal($(ht.root, "[data-compact-browser-steps]"), null);
  ht.unmount();
});

test("ToolCard: ACP завершённый шаг без [browser-session] привязывается к активной сессии чата по chatSessionId", async () => {
  ui.store.me.value = ADMIN;
  ui.store.browserSessions.value = {
    bs_acp_live: { id: "bs_acp_live", chatSessionId: "chat_acp_2", status: "active", url: "https://poe2db.tw/ru/Sorceress" },
  };
  const acpCompletedPart = {
    type: "tool",
    tool: "other",
    sessionID: "chat_acp_2",
    state: {
      status: "completed",
      title: "playwright_browser_navigate",
      input: { url: "https://poe2db.tw/ru/Sorceress" },
      output: "Navigate to Sorceress page",
    },
  };
  const h = t$.mount(ui.ToolCard, { part: acpCompletedPart });
  await t$.flush(2);
  assert.ok($(h.root, "[data-browser-badge='live']"), "Live-бейдж виден на завершённом ACP шаге, пока браузерная сессия чата ещё активна");
  h.unmount();
});



