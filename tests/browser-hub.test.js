// Unit и live integration тесты BrowserHub (Patchright stealth headful,
// 20+ параллельных изолированных BrowserContext, on-demand CDP screencast, интерактивный ввод,
// сохранение cookies 0600, завершение сессии и уведомления).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserHub } from "../lib/browser-hub.js";

function createFakeDriver() {
  const browsers = [];
  const cdpCalls = [];
  const inputLog = [];

  const driver = {
    async launch(opts) {
      let connected = true;
      const contexts = [];
      const browser = {
        opts,
        contexts,
        isConnected: () => connected,
        async newContext(ctxOpts) {
          let closed = false;
          const cookies = ctxOpts?.storageState?.cookies ? [...ctxOpts.storageState.cookies] : [];
          const pages = [];
          const ctx = {
            ctxOpts,
            pages: () => pages,
            async newPage() {
              let curUrl = "about:blank";
              let curTitle = "";
              const handlers = new Map();
              const page = {
                url: () => curUrl,
                title: async () => curTitle,
                isClosed: () => closed,
                on: (evt, fn) => {
                  if (!handlers.has(evt)) handlers.set(evt, []);
                  handlers.get(evt).push(fn);
                },
                async goto(u) {
                  curUrl = u;
                  curTitle = `Title of ${u}`;
                  for (const fn of handlers.get("framenavigated") || []) fn({ parentFrame: () => null });
                  return { status: () => 200 };
                },
                async goBack() {
                  curUrl = "https://prev.example/";
                  curTitle = "Prev";
                  inputLog.push({ kind: "back" });
                },
                async reload() {
                  inputLog.push({ kind: "reload" });
                },
                async setViewportSize(vp) {
                  inputLog.push({ kind: "resize", ...vp });
                },
                async screenshot() {
                  return Buffer.from("FAKEPNG");
                },
                async evaluate(fn) {
                  if (typeof fn === "function") {
                    return { url: curUrl, title: curTitle, elements: [{ ref: "e1", role: "button", tag: "button", label: "Submit" }], textExcerpt: "Hello world" };
                  }
                  return "eval-ok";
                },
                locator(sel) {
                  return {
                    first() {
                      return {
                        async click(o) { inputLog.push({ kind: "locator.click", sel, o }); },
                        async hover() { inputLog.push({ kind: "locator.hover", sel }); },
                        async fill(v) { inputLog.push({ kind: "locator.fill", sel, v }); },
                        async selectOption(v) { inputLog.push({ kind: "locator.select", sel, v }); },
                      };
                    },
                  };
                },
                getByText(txt) {
                  return this.locator(`text=${txt}`);
                },
                mouse: {
                  async move(x, y) { inputLog.push({ kind: "mouseMove", x, y }); },
                  async down(o) { inputLog.push({ kind: "mouseDown", ...o }); },
                  async up(o) { inputLog.push({ kind: "mouseUp", ...o }); },
                  async click(x, y, o) { inputLog.push({ kind: "click", x, y, ...o }); },
                  async wheel(dx, dy) { inputLog.push({ kind: "wheel", dx, dy }); },
                },
                keyboard: {
                  async insertText(t) { inputLog.push({ kind: "type", text: t }); },
                  async press(k) { inputLog.push({ kind: "key", key: k }); },
                  async down(k) { inputLog.push({ kind: "keyDown", key: k }); },
                  async up(k) { inputLog.push({ kind: "keyUp", key: k }); },
                },
                async close() { closed = true; },
              };
              pages.push(page);
              return page;
            },
            async newCDPSession() {
              const cdpListeners = new Map();
              let seq = 0;
              return {
                on(evt, fn) {
                  if (!cdpListeners.has(evt)) cdpListeners.set(evt, []);
                  cdpListeners.get(evt).push(fn);
                },
                async send(method, params = {}) {
                  cdpCalls.push({ method, params });
                  if (method === "Page.startScreencast") {
                    seq += 1;
                    // Эмитим фрейм сразу после старта screencast
                    setImmediate(() => {
                      for (const fn of cdpListeners.get("Page.screencastFrame") || []) {
                        fn({
                          data: Buffer.from(`FRAME-${seq}-${params.quality || 0}`).toString("base64"),
                          sessionId: seq,
                          metadata: { deviceWidth: 1280, deviceHeight: 800 },
                        });
                      }
                    });
                  }
                  return {};
                },
                async detach() {},
              };
            },
            async storageState() {
              return { cookies: [...cookies, { name: "sid", value: "demo", domain: "example.com" }], origins: [] };
            },
            async close() {
              closed = true;
            },
          };
          contexts.push(ctx);
          return ctx;
        },
        async close() {
          connected = false;
        },
      };
      browsers.push(browser);
      return browser;
    },
  };

  return { driver, browsers, cdpCalls, inputLog };
}

test("BrowserHub: 20+ параллельных изолированных сессий распределяются по пулу браузеров без конфликтов", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-bhub-"));
  const fake = createFakeDriver();
  const events = [];
  const hub = new BrowserHub({
    dataDir: tmp,
    maxSessions: 24,
    maxContextsPerBrowser: 10,
    driver: fake.driver,
    onEvent: (e) => events.push(e),
  });
  try {
    // Проверяем права bridge token (0600 на POSIX)
    const tokenPath = path.join(tmp, "browser-hub-token");
    if (process.platform !== "win32") assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
    assert.equal(hub.verifyBridgeToken(hub.getBridgeToken()), true);
    assert.equal(hub.verifyBridgeToken("wrong-token"), false);

    // Запускаем 20 параллельных сессий одновременно
    const created = await Promise.all(
      Array.from({ length: 20 }, (_, i) => hub.createSession({ chatSessionId: `chat-${i}`, label: `s-${i}` })),
    );
    assert.equal(created.every((r) => r.ok), true, "все 20 сессий созданы успешно");
    assert.equal(new Set(created.map((r) => r.session.id)).size, 20, "все id уникальны");
    assert.equal(hub.status().activeSessions, 20);
    assert.equal(fake.browsers.length, 2, "20 контекстов по 10 на браузер → 2 процесса Chromium");

    // 25-я сессия при лимите 24 получает 429
    const extra = await Promise.all(Array.from({ length: 5 }, (_, i) => hub.createSession({ chatSessionId: `extra-${i}` })));
    const rejected = extra.find((r) => !r.ok);
    assert.equal(rejected?.status, 429);
    assert.equal(rejected?.code, "max_sessions");
  } finally {
    await hub.shutdown();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("BrowserHub: on-demand CDP screencast (старт при подписке, апгрейд preview→fullscreen, стоп при отписке), ввод, saveCookies 0600 и уведомление ended", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-bhub-"));
  const fake = createFakeDriver();
  const events = [];
  const hub = new BrowserHub({
    dataDir: tmp,
    driver: fake.driver,
    onEvent: (e) => events.push(e),
  });
  try {
    const r = await hub.createSession({ chatSessionId: "chat-42", label: "cf-test" });
    assert.equal(r.ok, true);
    const id = r.session.id;

    // Пока нет подписчиков — screencast НЕ запускался
    assert.equal(fake.cdpCalls.filter((c) => c.method === "Page.startScreencast").length, 0);

    // Навигация через execTool
    const nav = await hub.execTool(id, "browser_navigate", { url: "https://example.com" });
    assert.equal(nav.ok, true);
    assert.equal(nav.result?.url, "https://example.com");

    // Подписываемся в preview-режиме
    const received = [];
    const sub = hub.subscribe(id, { mode: "preview", send: (m) => received.push(m) });
    assert.ok(sub);
    await new Promise((res) => setTimeout(res, 25));

    assert.ok(received.some((m) => m.type === "meta" && (m.session?.url || m.url) === "https://example.com"));
    assert.ok(received.some((m) => m.type === "frame" && typeof m.data === "string" && m.data.length > 0));
    const startCalls1 = fake.cdpCalls.filter((c) => c.method === "Page.startScreencast");
    assert.equal(startCalls1.length, 1);
    assert.equal(startCalls1[0].params.quality, 60, "preview использует quality=60");

    // Переключаем в fullscreen → screencast перезапускается с quality=75
    sub.setMode("fullscreen");
    await new Promise((res) => setTimeout(res, 25));
    const startCalls2 = fake.cdpCalls.filter((c) => c.method === "Page.startScreencast");
    assert.equal(startCalls2.length, 2);
    assert.equal(startCalls2[1].params.quality, 75, "fullscreen использует quality=75");

    // Интерактивный ввод пользователя (клик, ввод текста, клавиша, скролл, назад)
    assert.equal((await hub.dispatchInput(id, { kind: "click", x: 320, y: 200 })).ok, true);
    assert.equal((await hub.dispatchInput(id, { kind: "text", text: "hello" })).ok, true);
    assert.equal((await hub.dispatchInput(id, { kind: "key", key: "Enter" })).ok, true);
    assert.equal((await hub.dispatchInput(id, { kind: "wheel", x: 100, y: 100, deltaX: 0, deltaY: 120 })).ok, true);
    assert.equal((await hub.dispatchInput(id, { kind: "back" })).ok, true);
    assert.ok(fake.cdpCalls.some((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed" && c.params.x === 320 && c.params.y === 200));
    assert.ok(fake.cdpCalls.some((c) => c.method === "Input.insertText" && c.params.text === "hello"));
    assert.ok(fake.cdpCalls.some((c) => c.method === "Input.dispatchKeyEvent" && c.params.key === "Enter"));

    // Сохранение cookies с правами 0600 и безопасным именем профиля
    const saved = await hub.saveCookies(id, "../evil/my_profile");
    assert.equal(saved.ok, true);
    assert.equal(saved.profile, "evil_my_profile");
    const profileFile = path.join(tmp, "browser-profiles", "evil_my_profile.json");
    if (process.platform !== "win32") assert.equal(statSync(profileFile).mode & 0o777, 0o600);
    const parsedState = JSON.parse(readFileSync(profileFile, "utf8"));
    assert.equal(parsedState.cookies[0].name, "sid");

    // Завершение сессии по концу хода чата уведомляет подписчиков и сохраняет последний кадр
    const endedCount = await hub.endChatSessions("chat-42", "turn_completed");
    assert.equal(endedCount, 1);
    assert.ok(received.some((m) => m.type === "ended" && m.reason === "turn_completed"));
    assert.ok(events.some((e) => e.type === "teleharness.browser.session" && e.properties?.session?.status === "ended"));
    const summary = hub.getSummary(id);
    assert.equal(summary.status, "ended");
    assert.ok(summary.lastFrame?.data, "последний кадр сохранён после завершения стрима");

    // Отписка останавливает screencast
    sub.unsubscribe();
    assert.ok(fake.cdpCalls.some((c) => c.method === "Page.stopScreencast"));
  } finally {
    await hub.shutdown();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("BrowserHub (live patchright-core): headful stealth webdriver=false и 20 параллельных изолированных BrowserContext", { timeout: 60_000 }, async (t) => {
  if (process.env.CI) {
    t.skip("live headful Chromium test skipped in CI");
    return;
  }
  try {
    await import("patchright-core");
  } catch {
    t.skip("patchright-core optional dependency not installed");
    return;
  }
  const { default: http } = await import("node:http");
  const srv = http.createServer((req, res) => {
    const id = req.url === "/s1" ? "Session1" : "Session0";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>${id}</title></head><body><h1>${id}</h1><button id="btn">Click ${id}</button></body></html>`);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-bhub-live-"));
  const hub = new BrowserHub({
    dataDir: tmp,
    maxSessions: 24,
    maxContextsPerBrowser: 10,
    headless: false,
  });
  try {
    if (!hub.status().executableFound) {
      t.skip("Chromium/Chrome binary not found on this host");
      return;
    }
    // Создаём 20 реальных изолированных контекстов параллельно (2 процесса Chromium по 10 контекстов)
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => hub.createSession({ chatSessionId: `live-${i}` })),
    );
    assert.equal(results.every((r) => r.ok), true, "все 20 реальных сессий Patchright поднялись без конфликтов");
    assert.equal(hub.status().activeSessions, 20);
    assert.equal(hub.status().browsersRunning, 2);

    // Проверяем stealth-сигнатуру (navigator.webdriver === false) и изоляцию cookies/DOM между сессиями
    const s0 = results[0].session.id;
    const s1 = results[1].session.id;
    assert.equal((await hub.execTool(s0, "browser_navigate", { url: `http://127.0.0.1:${port}/s0` })).ok, true);
    assert.equal((await hub.execTool(s1, "browser_navigate", { url: `http://127.0.0.1:${port}/s1` })).ok, true);

    await hub.execTool(s0, "browser_evaluate", { expression: "(() => { document.cookie = 'who=s0'; return document.cookie; })()" });
    const wd = await hub.execTool(s0, "browser_evaluate", { expression: "({ webdriver: navigator.webdriver, ua: navigator.userAgent, title: document.title, cookie: document.cookie })" });
    assert.equal(wd.ok, true);
    assert.equal(wd.result.value.webdriver, false, "Patchright stealth: navigator.webdriver === false");
    assert.equal(wd.result.value.ua.includes("HeadlessChrome"), false, "headful UA без HeadlessChrome");
    assert.equal(wd.result.value.title, "Session0");
    assert.match(wd.result.value.cookie, /who=s0/);

    const wd1 = await hub.execTool(s1, "browser_evaluate", { expression: "({ title: document.title, cookie: document.cookie })" });
    assert.equal(wd1.result.value.title, "Session1", "DOM контекстов полностью изолирован");
    assert.equal(wd1.result.value.cookie, "", "cookies контекстов полностью изолированы");

    // Проверяем реальный CDP screencast-кадр от живого Chromium
    let gotFrame = null;
    const sub = hub.subscribe(s0, {
      mode: "preview",
      send: (evt) => {
        if (evt.type === "frame" && evt.data) gotFrame = evt;
      },
    });
    for (let i = 0; i < 40 && !gotFrame; i++) await new Promise((r) => setTimeout(r, 100));
    sub.unsubscribe();
    assert.ok(gotFrame && gotFrame.data.length > 500, "живой CDP screencast отдал реальный JPEG-кадр");
  } finally {
    await hub.shutdown();
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("BrowserHub: dispatchInput сериализует mousedown->mouseup и делает плавный mouseMoved подвод курсора", async () => {
  const { driver, cdpCalls } = createFakeDriver();
  const hub = new BrowserHub({ driver, headless: true });
  try {
    const created = await hub.createSession({ label: "mouse-approach" });
    assert.equal(created.ok, true);
    const sid = created.session.id;

    // Отправляем mousedown и сразу mouseup без await — очередь должна гарантировать строгий порядок
    const p1 = hub.dispatchInput(sid, { kind: "mousedown", x: 0.2, y: 0.4, button: "left" });
    const p2 = hub.dispatchInput(sid, { kind: "mouseup", x: 0.2, y: 0.4, button: "left" });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);

    const mouseEvts = cdpCalls
      .filter((e) => e.method === "Input.dispatchMouseEvent")
      .map((e) => e.params.type);
    const firstPressed = mouseEvts.indexOf("mousePressed");
    const firstReleased = mouseEvts.indexOf("mouseReleased");
    assert.ok(firstPressed >= 2, `перед mousePressed должны быть шаги mouseMoved (получено: ${mouseEvts.join(",")})`);
    assert.ok(firstReleased > firstPressed, "mouseReleased должен прийти строго после mousePressed");
  } finally {
    await hub.shutdown();
  }
});

test("BrowserHub (regression): endSession закрывает и очищает всех viewers, а sweep закрывает idle Chromium", async () => {
  const { driver, browsers } = createFakeDriver();
  const hub = new BrowserHub({ driver, headless: true, idleBrowserMs: 60 });
  try {
    const r = await hub.createSession({ chatSessionId: "chat-oom" });
    assert.equal(r.ok, true);
    const id = r.session.id;

    let closedCount = 0;
    const evts = [];
    hub.subscribe(id, { send: (e) => evts.push(e), onClose: () => { closedCount += 1; } });
    hub.subscribe(id, { send: () => {}, onClose: () => { closedCount += 1; } });
    assert.equal(hub.getSummary(id).viewerCount, 2);

    const ended = await hub.endSession(id, "turn_completed");
    assert.equal(ended.ok, true);
    assert.equal(closedCount, 2, "endSession вызывает onClose для всех подписчиков");
    assert.equal(hub.getSummary(id).viewerCount, 0, "viewerCount === 0 после endSession (нет зомби SSE)");
    assert.ok(evts.some((e) => e.type === "ended"), "подписчик получил событие ended до закрытия");

    // Сразу после endSession единственный браузер ещё жив, а через idleBrowserMs sweep() закрывает его
    assert.equal(hub.status().browsersRunning, 1);
    await new Promise((res) => setTimeout(res, 80));
    hub.sweep();
    assert.equal(hub.status().browsersRunning, 0, "простаивающий Chromium (SwiftShader GPU) закрыт по idleBrowserMs");
    assert.equal(browsers[0].isConnected(), false);
  } finally {
    await hub.shutdown();
  }
});

test("BrowserHub (regression): авто-загрузка сохранённых cookies default.json, detach старого CDP при browser_tabs и retry browser_evaluate + 422", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-bhub-reg-"));
  let detachedCount = 0;
  let evalAttempts = 0;
  const seenStorageStates = [];

  const driver = {
    async launch() {
      let connected = true;
      return {
        isConnected: () => connected,
        async newContext(ctxOpts) {
          seenStorageStates.push(ctxOpts?.storageState || null);
          const pages = [];
          const makePage = () => {
            const p = {
              url: () => "https://example.com/login",
              title: async () => "Login",
              isClosed: () => false,
              on: () => {},
              bringToFront: async () => {},
              waitForLoadState: async () => {},
              async evaluate() {
                evalAttempts += 1;
                if (evalAttempts === 1) throw new Error("Execution context was destroyed, most likely because of a navigation");
                return { ok: true, attempt: evalAttempts };
              },
              locator(sel) {
                return {
                  first() {
                    return {
                      async click() {
                        if (sel.includes("data-th-ref")) throw new Error("Timeout waiting for locator");
                        if (sel === "#boom") throw new Error("Node is not clickable");
                      },
                    };
                  },
                };
              },
              getByText(txt) { return this.locator(`text=${txt}`); },
              async close() {},
            };
            pages.push(p);
            return p;
          };
          return {
            pages: () => pages,
            newPage: async () => makePage(),
            newCDPSession: async () => ({
              on: () => {},
              send: async () => ({}),
              detach: async () => { detachedCount += 1; },
            }),
            storageState: async () => ({ cookies: [{ name: "poesessid", value: "abc", domain: "pathofexile2.com" }], origins: [] }),
            close: async () => {},
          };
        },
        async close() { connected = false; },
      };
    },
  };

  const hub = new BrowserHub({ dataDir: tmp, driver, headless: true });
  try {
    // 1. Создаём сессию, сохраняем cookies default.json
    const s1 = await hub.createSession({ label: "save-cookies" });
    assert.equal(s1.ok, true);
    assert.equal(s1.session.profileName, null);
    const saved = await hub.saveCookies(s1.session.id, "default");
    assert.equal(saved.ok, true);

    // 2. Следующая сессия без useSavedCookies АВТОМАТИЧЕСКИ подгружает default.json
    const s2 = await hub.createSession({ label: "auto-load" });
    assert.equal(s2.ok, true);
    assert.equal(s2.session.profileName, "default");
    assert.ok(seenStorageStates[1] && Array.isArray(seenStorageStates[1].cookies));

    // 3. Явный opt-out useSavedCookies: false НЕ грузит cookies
    const s3 = await hub.createSession({ label: "opt-out", useSavedCookies: false });
    assert.equal(s3.ok, true);
    assert.equal(s3.session.profileName, null);
    assert.equal(seenStorageStates[2], null);

    // 4. browser_tabs new/select отцепляет старый CDP
    const beforeDetach = detachedCount;
    await hub.execTool(s2.session.id, "browser_tabs", { action: "new" });
    await hub.execTool(s2.session.id, "browser_tabs", { action: "select", index: 0 });
    assert.equal(detachedCount, beforeDetach + 2, "старые CDP-сессии отцеплены при переключении вкладок");

    // 5. browser_evaluate автоматически повторяет 1 раз при Execution context was destroyed
    const ev = await hub.execTool(s2.session.id, "browser_evaluate", { function: "() => 1" });
    assert.equal(ev.ok, true);
    assert.equal(ev.result.value.attempt, 2);

    // 6. browser_click на устаревшем ref даёт 400 stale_ref, а с fallback selector срабатывает; обычная ошибка → 422
    const stale = await hub.execTool(s2.session.id, "browser_click", { ref: "e3" });
    assert.equal(stale.ok, false);
    assert.equal(stale.status, 400);
    assert.equal(stale.code, "stale_ref");

    const fb = await hub.execTool(s2.session.id, "browser_click", { ref: "e3", selector: ".ok-btn" });
    assert.equal(fb.ok, true);

    const err422 = await hub.execTool(s2.session.id, "browser_click", { selector: "#boom" });
    assert.equal(err422.ok, false);
    assert.equal(err422.status, 422);
    assert.equal(err422.code, "tool_error");
  } finally {
    await hub.shutdown();
    rmSync(tmp, { recursive: true, force: true });
  }
});

