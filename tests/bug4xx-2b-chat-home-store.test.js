// Track 2B-chat-files-home-store — хотфикс v2.24.5.
// Покрывает: BUG-414 (кнопка скачивания FileViewer на 403/404), BUG-416
// (PRESENTED_RE со сбалансированными скобками), BUG-418 (highlightParts и
// фигурные скобки), BUG-440 (пустой лимит Claude в фоновых агентах),
// BUG-454 (регрессия BUG-366: сверка фоновых субагентов при холодном открытии),
// BUG-478 (иконка «Терминал» в меню чата), BUG-480 (пустой Office-файл и
// растягивание чипов .msg-files), BUG-481 (ложное «Ничего не найдено» при
// поиске и фиктивная кнопка ↓ на диплинке ?mid=), BUG-495 (title у
// .drawer-chat-title), BUG-497 (in-flight lock у createAndOpen).
// Run: node --test tests/bug4xx-2b-chat-home-store.test.js
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- чистые unit-тесты без DOM (BUG-416) ---
import { extractPresentedFiles, splitPresentedCardSegments } from "../src/lib/normalize.js";
// --- store-тесты без DOM (BUG-454, BUG-497) — паттерн tests/bug366-bg-reconcile.test.js ---
import * as store from "../src/lib/store.js";

const { active, busyMap, sessions, chatRuns, agentsBusy } = store;
const MAIN = "ses_2b_main";
const CHILD = "ses_2b_child";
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

function resetStore() {
  active.value = null;
  sessions.value = [];
  busyMap.value = {};
  store.resetChildFeeds();
}

// ============================================================================
// BUG-416 — PRESENTED_RE / STANDALONE_PRESENTED_RE со сбалансированными скобками
// ============================================================================

test("BUG-416: ссылка [имя](/srv/.../report_(1).md) распознаётся как показанный файл с полным путём", () => {
  const p = "/srv/example/home/user/.teleharness-uploads/report_(1).md";
  const out = extractPresentedFiles(`[Отчёт](${p})`);
  assert.deepEqual(out, [{ path: p, label: "Отчёт" }], "сбалансированные скобки не рвут путь");
});

test("BUG-416: форма <угол> и plain-форма со скобками и спецсимволами; обычные ссылки по-прежнему не карточки", () => {
  const out = extractPresentedFiles(
    [
      "[Спецфайл](</srv/x/тест #1 (copy) %.md>)",
      "[plain](/srv/x/report_(1).md)",
      "[сайт](https://example.com/a_(1).png)",
    ].join("\n"),
  ).map((e) => e.path);
  assert.deepEqual(out, ["/srv/x/тест #1 (copy) %.md", "/srv/x/report_(1).md"], "https-ссылка со скобками — не карточка");
});

test("BUG-416: старые отсечки сохранены — папка в скобках, маска и «..» не карточки", () => {
  assert.deepEqual(extractPresentedFiles("[папка](/srv/x/dir_(2))"), [], "путь без расширения — не файл");
  assert.deepEqual(extractPresentedFiles("[маска](/srv/x/(a)/*.png)"), [], "маска отсекается");
  assert.deepEqual(extractPresentedFiles("[выход](/srv/x/../y_(1).png)"), [], "«..» отсекается");
});

test("BUG-416: standalone-ссылка со скобками становится сегментом карточек (BUG-367 не сломан)", () => {
  const p = "/srv/x/report_(1).md";
  const { segments, inlinePaths } = splitPresentedCardSegments(`Готово.\n\n[Отчёт](${p})\n`, [p]);
  const cards = segments.filter((s) => s.kind === "cards");
  assert.deepEqual(cards, [{ kind: "cards", paths: [p] }], "standalone-ссылка → блок карточек с полным путём");
  assert.ok(inlinePaths.has(p.toLowerCase()));
  assert.equal(splitPresentedCardSegments("[Отчёт](/srv/x/report_(1).md)", ["/srv/x/other.md"]).segments.filter((s) => s.kind === "cards").length, 0, "чужой путь — не карточка");
});

// ============================================================================
// BUG-454 — регрессия BUG-366: холодное открытие завершённого чата с фоновым
// субагентом без финального текста; /api/status не содержит ни родителя, ни ребёнка
// ============================================================================

function setupColdOpenFixture() {
  const startedAt = Date.now() - 43_200_000; // «12 часов» как в a13-02
  sessions.value = [
    { id: MAIN, directory: "/srv/test" },
    { id: CHILD, parentID: MAIN, directory: "/srv/test" },
  ];
  active.value = {
    id: MAIN,
    title: "Завершённый чат",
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
              input: { agent: "as-test-engineer", description: "Проверка экранов", background: true },
              metadata: { sessionID: CHILD, status: "running" },
            },
          },
        ],
      },
    ],
  };
}

test("BUG-454: openSession завершённого чата сразу сверяет ребёнка без финального текста → полоса не залипает", async () => {
  resetStore();
  const f = stubFetch(async (c) => {
    if (c.path.endsWith("/session/status") || c.path.endsWith("/status")) return ok({});
    if (c.path.endsWith(`/session/${MAIN}/message`)) {
      return ok([
        {
          info: { id: "a1", role: "assistant", sessionID: MAIN, time: { created: Date.now() - 3600_000, completed: Date.now() - 3500_000 } },
          parts: [
            {
              id: "call_bg",
              callID: "call_bg",
              type: "tool",
              tool: "subagent",
              time: { created: Date.now() - 3600_000, completed: Date.now() - 3599_500 },
              state: { status: "completed", input: { agent: "as-test-engineer", description: "Проверка", background: true }, metadata: { sessionID: CHILD, status: "running" } },
            },
          ],
        },
      ]);
    }
    if (c.path.endsWith(`/session/${CHILD}/message`)) {
      // Дочерняя сессия завершена БЕЗ финального текста (только tool-шаг) —
      // точный сценарий a13-02: metadata.status:"running", lastHasText:false.
      return ok([
        { info: { id: "cm1", role: "assistant", sessionID: CHILD }, parts: [{ id: "t1", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "/srv/a.js" } } }] },
      ]);
    }
    return ok({});
  });
  try {
    setupColdOpenFixture();
    await tick(25);
    assert.equal(chatRuns.value[0]?.childId, CHILD, "фикстура: запуск с дочерней сессией");
    assert.equal(chatRuns.value[0].state, "running", "до сверки полоса «работает»");

    // Холодное открытие: ровно один вызов openSession — сверка внутри него.
    await store.openSession(MAIN);
    await tick(10);

    assert.equal(chatRuns.value[0].state, "done", "полоса перешла в «готово» сразу после сверки (без 12-часового таймера)");
    assert.equal(agentsBusy.value, false, "«Фоном работает агент…» исчезла");
  } finally {
    f.restore();
    resetStore();
  }
});

// ============================================================================
// BUG-497 — модульный in-flight lock у createAndOpen: один POST /api/session
// ============================================================================

test("BUG-497: два синхронных вызова createAndOpen() отправляют ровно один POST /api/session", async () => {
  resetStore();
  const f = stubFetch(async (c) => {
    if (c.method === "POST" && c.path.endsWith("/session")) return ok({ id: "ses_497", title: "", directory: "C:\\H" });
    if (c.path.endsWith("/session/status") || c.path.endsWith("/status")) return ok({});
    if (c.path.endsWith("/message")) return ok([]);
    return ok({});
  });
  try {
    sessions.value = [];
    const p1 = store.createAndOpen();
    const p2 = store.createAndOpen(); // тот же кадр (второй клик до коммита disabled)
    assert.equal(p2, p1, "повторный вызов возвращает тот же in-flight промис");
    const [s1, s2] = await Promise.all([p1, p2]);
    const posts = f.calls.filter((c) => c.method === "POST" && c.path.endsWith("/session"));
    assert.equal(posts.length, 1, "ровно один POST /api/session");
    assert.equal(s1.id, "ses_497");
    assert.equal(s2.id, s1.id, "оба вызова приводят к одной сессии");
    assert.equal(sessions.value.filter((s) => s.id === "ses_497").length, 1, "в списке одна сессия");

    // После завершения лок отпущен: следующий вызов создаёт новую сессию.
    f.calls.length = 0;
    const p3 = await store.createAndOpen();
    assert.equal(p3.id, "ses_497");
    assert.equal(f.calls.filter((c) => c.method === "POST" && c.path.endsWith("/session")).length, 1, "после завершения лок отпущен");
  } finally {
    f.restore();
    resetStore();
  }
});

// ============================================================================
// Компонентные тесты (happy-dom, dom.mjs пинит язык ru)
// ============================================================================

let ui, t$;
before(async () => {
  const { loadUI, createHarness } = await import("./components/helpers/load.mjs");
  ui = await loadUI({
    FileViewer: "src/components/chat/FileViewer.jsx",
    BackgroundAgentsSection: "src/components/views/BackgroundAgentsSection.jsx",
    ChatMenu: "src/components/ChatMenu.jsx",
    Drawer: "src/components/Drawer.jsx",
    HomeView: "src/components/views/HomeView.jsx",
    highlightParts: "src/components/views/HomeView.jsx#highlightParts",
    MessageList: "src/components/chat/MessageList.jsx",
  });
  t$ = createHarness(ui);
});

let customFetchRestore = null;
afterEach(async () => {
  t$.cleanup();
  if (customFetchRestore) {
    customFetchRestore();
    customFetchRestore = null;
  }
  const { installFetch } = await import("./components/helpers/dom.mjs");
  installFetch();
  const s = ui.store;
  s.sessions.value = [];
  s.busyMap.value = {};
  s.active.value = null;
  s.resetChildFeeds?.();
});

// Фейковый fetch для /teleharness/api/file — сырые тела и статусы
// (паттерн tests/components/fileviewer.test.js#serveFiles).
function serveFiles(files) {
  const real = globalThis.fetch;
  const base = real;
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String(input), "https://teleharness.test");
    if (u.pathname !== "/teleharness/api/file") return base(input, init);
    const p = u.searchParams.get("path") ?? "";
    const name = p.split(/[\\/]/).pop();
    const f = typeof files === "function" ? files(name) : files[name];
    if (!f) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    return new Response(f.body ?? null, { status: f.status ?? 200, headers: f.headers ?? {} });
  };
  customFetchRestore = () => (globalThis.fetch = real);
}

// ---- BUG-414 ----------------------------------------------------------------

test("BUG-414: на 404 кнопка скачивания в шапке FileViewer неактивна (aria-disabled, tabIndex=-1, без href)", async () => {
  serveFiles({ "gone.txt": { status: 404, body: JSON.stringify({ error: "not found" }) } });
  const h = t$.mount(ui.FileViewer, { file: { path: "D:\\Chats\\fv\\gone.txt", name: "gone.txt" }, onClose() {} });
  await t$.waitFor(() => document.querySelector(".file-panel .file-bin[role=alert]"));
  const btn = document.querySelector(".file-panel a.file-head-btn");
  assert.ok(btn, "кнопка в шапке на месте");
  assert.equal(btn.getAttribute("aria-disabled"), "true");
  assert.equal(btn.getAttribute("tabindex"), "-1");
  assert.equal(btn.getAttribute("href"), null, "рабочего href нет — Ctrl+клик / «Сохранить как» не скачают JSON ошибки");
  assert.ok(btn.className.includes("is-disabled"));
  h.unmount();
});

test("BUG-414: на 403 кнопка скачивания неактивна так же, как на 404", async () => {
  serveFiles({ "secret.txt": { status: 403, body: JSON.stringify({ error: "forbidden" }) } });
  const h = t$.mount(ui.FileViewer, { file: { path: "D:\\Chats\\fv\\secret.txt", name: "secret.txt" }, onClose() {} });
  await t$.waitFor(() => document.querySelector(".file-panel .file-bin[role=alert]"));
  const btn = document.querySelector(".file-panel a.file-head-btn");
  assert.equal(btn.getAttribute("aria-disabled"), "true");
  assert.equal(btn.getAttribute("href"), null);
  h.unmount();
});

// ---- BUG-480 ----------------------------------------------------------------

test("BUG-480: 0-байтный .docx показывает «Файл пустой · 0 Б», а не «повреждён»", async () => {
  // dataUrl с пустым base64 → decodeDataUrl даёт 0 байт ещё до parseOfficeBuffer.
  const h = t$.mount(ui.FileViewer, {
    file: { dataUrl: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,", name: "empty.docx" },
    onClose() {},
  });
  await t$.waitFor(() => document.querySelector(".file-panel .file-note"));
  const note = document.querySelector(".file-panel .file-note").textContent.replace(/\u00a0/g, " ");
  assert.ok(note.includes("Файл пустой"), `ожидается «Файл пустой», получено: ${note}`);
  assert.ok(note.includes("0 Б"), `размер 0 Б в подписи: ${note}`);
  assert.equal(note.includes("повреждён"), false, "не «файл повреждён»");
  h.unmount();
});

test("BUG-480: .msg-files не растягивает чипы документов (align-items: flex-start)", () => {
  const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "components", "chat.css");
  const css = readFileSync(cssPath, "utf8");
  const m = css.match(/\.msg-files\s*\{([^}]*)\}/);
  assert.ok(m, "блок .msg-files найден в chat.css");
  assert.match(m[1], /align-items:\s*(flex-start|center)/, "align-items: flex-start (или center) — чипы не тянутся до 64px рядом с миниатюрой");
});

// ---- BUG-418 ----------------------------------------------------------------

test("BUG-418: highlightParts('foo {2,1} bar', '{2,1}') без SyntaxError и с подсветкой", () => {
  const parts = ui.highlightParts("foo {2,1} bar", "{2,1}");
  assert.deepEqual(parts, [
    { text: "foo ", hit: false },
    { text: "{2,1}", hit: true },
    { text: " bar", hit: false },
  ]);
});

test("BUG-418: 'a{2,1}' подсвечивается; пустой запрос — без подсветки; прежний кейс со скобками не сломан", () => {
  const parts = ui.highlightParts("токен a{2,1} в чате", "a{2,1}");
  assert.equal(parts.filter((p) => p.hit).map((p) => p.text).join(""), "a{2,1}");
  assert.deepEqual(ui.highlightParts("Текст", ""), [{ text: "Текст", hit: false }]);
  const parens = ui.highlightParts("Ошибка в файле app.js (код 500)", "ошибка app.js (код");
  assert.ok(parens.some((p) => p.hit), "прежний кейс FEAT-01.60 работает");
});

// ---- BUG-440 ----------------------------------------------------------------

const BG_INITIAL = {
  adminStopped: false,
  claudePerDay: 10,
  claudeUsedToday: 3,
  claudeLeftToday: 7,
  triggersTotal: 4,
  triggersEnabled: 3,
  activeRuns: 1,
  connections: [],
};

test("BUG-440: очистка #bg-claude-limit — ошибка валидации и «Сохранить» задизейблено, PUT не уходит", async () => {
  let state = { ...BG_INITIAL };
  const puts = [];
  const { installFetch } = await import("./components/helpers/dom.mjs");
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/background", reply: () => state },
    { method: "PUT", path: "/teleharness/api/admin/background", reply: ({ body }) => { puts.push(body); state = { ...state, ...body }; return state; } },
  ]);
  const h = t$.mount(ui.BackgroundAgentsSection, {});
  const el = h.root;
  const inp = await t$.waitFor(() => el.querySelector("#bg-claude-limit"));
  assert.equal(inp.hasAttribute("required"), true, "поле обязательно (не молча превращается в 0)");

  t$.typeInto(inp, "");
  const save = [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === "Сохранить");
  assert.equal(save.disabled, true, "«Сохранить» задизейблено для пустого значения");
  assert.equal(inp.getAttribute("aria-invalid"), "true");
  const err = el.querySelector("#bg-claude-limit-err");
  assert.ok(err, "текст ошибки валидации показан");
  assert.equal(err.getAttribute("role"), "alert");
  assert.match(err.textContent, /Суточный лимит Claude/);

  // Клик по задизейбленной кнопке и Enter в форме PUT не отправляют.
  t$.click(save);
  t$.key(inp, "Enter");
  await t$.flush(3);
  assert.equal(puts.length, 0, "пустое значение не сохраняется молча как claudePerDay: 0");
  h.unmount();
});

test("BUG-440: пробельное значение тоже невалидно; корректное число сохраняется", async () => {
  let state = { ...BG_INITIAL };
  const puts = [];
  const { installFetch } = await import("./components/helpers/dom.mjs");
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/background", reply: () => state },
    { method: "PUT", path: "/teleharness/api/admin/background", reply: ({ body }) => { puts.push(body); state = { ...state, ...body }; return state; } },
  ]);
  const h = t$.mount(ui.BackgroundAgentsSection, {});
  const el = h.root;
  const inp = await t$.waitFor(() => el.querySelector("#bg-claude-limit"));
  const save = () => [...el.querySelectorAll("button")].find((b) => b.textContent.trim() === "Сохранить");

  t$.typeInto(inp, "   ");
  assert.equal(save().disabled, true, "пробел — не число, сохранение заблокировано");
  assert.ok(el.querySelector("#bg-claude-limit-err"));

  t$.typeInto(inp, "7");
  await t$.waitFor(() => save().disabled === false, { tries: 50 });
  assert.equal(el.querySelector("#bg-claude-limit-err"), null, "ошибка ушла для корректного значения");
  t$.click(save());
  await t$.waitFor(() => puts.length === 1);
  assert.deepEqual(puts[0], { claudePerDay: 7 }, "корректное значение уходит как число");
  h.unmount();
});

// ---- BUG-478 ----------------------------------------------------------------

test("BUG-478: пункт меню «Терминал» рендерит иконку терминала, а не глиф trash", async () => {
  const h = t$.mount(ui.ChatMenu, { sessionId: "ses_478", onTerminal: () => {} });
  t$.click(h.root.querySelector("button.chat-menu-btn"));
  const menu = await t$.waitFor(() => document.querySelector('.chat-menu[role="menu"]'));
  const term = menu.querySelector('[data-act="terminal"]');
  assert.ok(term, "пункт «Терминал» в меню");
  assert.ok(term.querySelector('svg[data-ico="terminal"]'), "иконка терминала (>_ в рамке)");
  assert.equal(term.querySelector("svg.glyph"), null, "не глиф trash");
  const del = menu.querySelector('[data-act="delete"]');
  assert.ok(del.querySelector("svg.glyph"), "санити: «Удалить» по-прежнему с глифом (trash)");
  h.unmount();
});

// ---- BUG-495 (Drawer-часть) ---------------------------------------------------

test("BUG-495: обрезанные заголовки чатов в Drawer имеют title-тултип", async () => {
  const NOW = Date.now();
  const ses = (id, title, updated) => ({ id, title, directory: "C:\\H", time: { created: NOW - updated, updated: NOW - updated } });
  t$.act(() => {
    ui.store.sessions.value = [ses("a", "Очень длинное название чата про ремонт спойлера Audi A7 2019 года", 1000), ses("b", "Короткое", 2000)];
  });
  const h = t$.mount(ui.Drawer, { view: "chat", chatId: "b" });
  const titles = await t$.waitFor(() => [...h.root.querySelectorAll(".drawer-recent .drawer-chat-title")]);
  assert.ok(titles.length >= 2);
  for (const el of titles) {
    assert.equal(el.getAttribute("title"), el.textContent, `title совпадает с текстом: «${el.textContent}»`);
    assert.ok(el.getAttribute("title").length > 0);
  }
  h.unmount();
});

// ---- BUG-481 ----------------------------------------------------------------

test("BUG-481: во время debounce/загрузки поиска — «Ищем…», а не ложное «Ничего не найдено»", async () => {
  const { installFetch } = await import("./components/helpers/dom.mjs");
  installFetch([
    { method: "GET", path: "/teleharness/api/session", reply: () => [{ id: "ses_h1", title: "Отчёт по цене", directory: "C:\\H", time: { created: Date.now(), updated: Date.now() } }] },
    { method: "GET", path: "/teleharness/api/session/search", reply: () => ({ hits: [], indexing: { ready: true } }) },
  ]);
  ui.store.sessions.value = [{ id: "ses_h1", title: "Отчёт по цене", directory: "C:\\H", time: { created: Date.now(), updated: Date.now() } }];
  const h = t$.mount(ui.HomeView);
  const { root } = h;
  await t$.waitFor(() => root.querySelectorAll(".swipe").length >= 1);

  t$.typeInto(root.querySelector(".home-search"), "qqz-нет-такого");
  // Сразу после ввода (debounce ещё идёт / запрос летит): статус загрузки.
  const loading = root.querySelector("p.hint[aria-busy='true']");
  assert.ok(loading, "состояние загрузки с aria-busy показано сразу");
  assert.equal(loading.textContent.includes("Ищем"), true, "текст загрузки («Ищем…»)");
  assert.equal(/Ничего не найдено/.test(root.textContent), false, "ложного «Ничего не найдено» во время загрузки нет");

  // Ответ поиска приходит после debounce 160 мс — ждём реальным таймером.
  await tick(300);
  t$.act(() => {});
  const empty = await t$.waitFor(() => [...root.querySelectorAll("p.hint")].find((p) => p.textContent.includes("Ничего не найдено по «qqz-нет-такого»")));
  assert.ok(empty, "после ответа — честный пустой статус");
  h.unmount();
});

test("BUG-481: диплинк ?mid= на последнее сообщение не показывает фиктивную кнопку ↓", async () => {
  const msg = (id, role, text) => ({ info: { id, role, sessionID: "ses_481" }, parts: [{ type: "text", text }] });
  const h = t$.mount(ui.MessageList, {
    sessionId: "ses_481",
    messages: [msg("u1", "user", "Вопрос"), msg("a1", "assistant", "Последний ответ")],
    targetMid: "a1", // #/chat/:id?mid=<последнее>
  });
  // Переезд к сообщению выполнен (подсветка), лента у конца — кнопки ↓ быть не должно.
  await t$.waitFor(() => h.root.querySelector('[data-mid="a1"].is-search-hit'));
  assert.equal(h.root.querySelector("button.jump-latest"), null, "jump-latest скрыт при distFromBottom === 0");
  h.unmount();
});
