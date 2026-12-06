// L2 (BUG-504 / BUG-01.114): устойчивая автопрокрутка чата в многошаговых ходах
// ACP/Gemini — отложенное scroll-событие после роста scrollHeight / error ToolCard /
// сужения clientHeight не открепляет ленту; ручной скролл вверх мгновенно открепляет
// и не борется со стримом; отправка нового сообщения (tmp_) возвращает закрепление.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { $, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    MessageList: "src/components/chat/MessageList.jsx",
    resolveScrollPin: "src/components/chat/MessageList.jsx#resolveScrollPin",
  });
  t$ = createHarness(ui);
});
afterEach(() => {
  t$.cleanup();
  ui.store.setPrefs({ execDetail: false });
  ui.store.sessions.value = [];
  ui.store.active.value = null;
  ui.store.setActiveId(null);
  installFetch();
});

const SID = "ses_gemini_autoscroll";
const NOW = Date.now();

const userMsg = (id, text, extra = {}) => ({
  info: { id, role: "user", sessionID: SID, time: { created: NOW }, ...extra },
  parts: [{ id: `${id}_p`, type: "text", text }],
});

const geminiStepParts = (count, { withErrorAt = null } = {}) => {
  const parts = [];
  for (let i = 1; i <= count; i++) {
    parts.push({ id: `st_${i}`, type: "step-start" });
    const isErr = withErrorAt === i;
    parts.push({
      id: `tl_${i}`,
      type: "tool",
      tool: isErr ? "bash" : "read",
      callID: `call_${i}`,
      state: {
        status: isErr ? "error" : "completed",
        input: isErr ? { command: "test-cmd" } : { filePath: `/tmp/f${i}.js` },
        output: isErr ? "Error line\n".repeat(25) : "ok",
        title: `step ${i}`,
      },
    });
  }
  return parts;
};

const asstMsg = (id, parts, { done = false } = {}) => ({
  info: {
    id,
    role: "assistant",
    sessionID: SID,
    providerID: "acp-antigravity",
    modelID: "gemini-4-neon-medium",
    time: { created: NOW + 100, ...(done ? { completed: NOW + 5000 } : {}) },
  },
  parts,
});

// Управляемая геометрия скроллера: happy-dom не считает layout, поэтому
// эмулируем реальное поведение браузера (clamping scrollTop в [0, maxScroll]).
function attachGeometry(el, state) {
  let rawTop = 0;
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => state.h });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => state.ch });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => rawTop,
    set: (v) => {
      const max = Math.max(0, state.h - state.ch);
      rawTop = Math.max(0, Math.min(max, Number(v) || 0));
    },
  });
}

test("BUG-504: resolveScrollPin различает рост контента / автоскролл и ручной скролл вверх", () => {
  assert.equal(typeof ui.resolveScrollPin, "function", "resolveScrollPin должен экспортироваться");

  // 1) У дна (dist < 80) → всегда pinned
  assert.deepEqual(
    ui.resolveScrollPin({
      prev: { top: 600, h: 1400, ch: 700, fromAuto: false },
      cur: { top: 650, h: 1400, ch: 700 },
      wasPinned: false,
      anchored: false,
    }),
    { pinned: true, catchUp: false },
  );

  // 2) Был pinned, scrollTop НЕ уменьшался, но scrollHeight вырос на +300px (быстрые шаги / error ToolCard)
  assert.deepEqual(
    ui.resolveScrollPin({
      prev: { top: 700, h: 1400, ch: 700, fromAuto: true },
      cur: { top: 700, h: 1700, ch: 700 },
      wasPinned: true,
      anchored: false,
    }),
    { pinned: true, catchUp: true },
  );

  // 3) Был pinned, scrollTop НЕ уменьшался, clientHeight сжался на -240px (клавиатура / баннер)
  assert.deepEqual(
    ui.resolveScrollPin({
      prev: { top: 700, h: 1400, ch: 700, fromAuto: false },
      cur: { top: 700, h: 1400, ch: 460 },
      wasPinned: true,
      anchored: false,
    }),
    { pinned: true, catchUp: true },
  );

  // 4) Пользователь прокрутил вверх (cur.top < prev.top - 1), даже если одновременно вырос scrollHeight → мгновенно unpin!
  assert.deepEqual(
    ui.resolveScrollPin({
      prev: { top: 700, h: 1400, ch: 700, fromAuto: true },
      cur: { top: 620, h: 1550, ch: 700 },
      wasPinned: true,
      anchored: false,
    }),
    { pinned: false, catchUp: false },
  );

  // 5) Догрузка старой истории (BUG-08.8, anchored = true) → никогда не прикрепляет к дну
  assert.deepEqual(
    ui.resolveScrollPin({
      prev: { top: 10, h: 1400, ch: 700, fromAuto: false },
      cur: { top: 10, h: 2400, ch: 700 },
      wasPinned: true,
      anchored: true,
    }),
    { pinned: false, catchUp: false },
  );

  // 6) happy-dom без layout до fakeLayout (prev.h === 0, даже с fromAuto === true) → не держит pinned
  assert.deepEqual(
    ui.resolveScrollPin({
      prev: { top: 0, h: 0, ch: 0, fromAuto: true },
      cur: { top: 0, h: 3000, ch: 800 },
      wasPinned: true,
      anchored: false,
    }),
    { pinned: false, catchUp: false },
  );
});

test("BUG-504: быстрые шаги Gemini + раскрытие error ToolCard + отложенный scroll не открепляют автопрокрутку", async () => {
  ui.store.setPrefs({ execDetail: true });
  const initMsgs = [userMsg("u1", "Проверь проект"), asstMsg("a1", geminiStepParts(10))];
  ui.store.sessions.value = [{ id: SID, title: "Gemini", directory: "/tmp" }];
  ui.store.setActiveId(SID);
  ui.store.active.value = { id: SID, messages: initMsgs, status: "busy" };

  const h = t$.mount(ui.MessageList, {
    sessionId: SID,
    messages: initMsgs,
    streamingId: "a1",
    busy: true,
  });
  const el = $(h.root, ".chat-messages");
  const geo = { h: 1400, ch: 700 };
  attachGeometry(el, geo);

  // Шаги 1..15 — лента идёт к дну
  const msgs15 = [userMsg("u1", "Проверь проект"), asstMsg("a1", geminiStepParts(15))];
  geo.h = 1800;
  ui.store.active.value = { id: SID, messages: msgs15, status: "busy" };
  h.rerender({ messages: msgs15, streamingId: "a1", busy: true });
  await t$.flush();
  assert.equal(el.scrollTop, 1100, "на шаге 15 прокручено до дна (1800 - 700)");
  assert.equal(!!$(h.root, ".jump-latest"), false, "кнопки ↓ нет");

  // Симулируем точную гонку браузера:
  // scrollHeight вырастает на +400px (новые шаги + раскрытый error ToolCard),
  // ДО следующего follow() срабатывает отложенный scroll от предыдущего el.scrollTop = 1100!
  geo.h = 2200;
  t$.fire(el, "scroll");
  await t$.flush();
  assert.equal(!!$(h.root, ".jump-latest"), false, "отложенный scroll при росте scrollHeight НЕ должен откреплять ленту");
  assert.equal(el.scrollTop, 1500, "лента догнала новое дно (2200 - 700)");

  // Следующие шаги 16..20 продолжают автопрокручиваться
  const msgs20 = [userMsg("u1", "Проверь проект"), asstMsg("a1", geminiStepParts(20, { withErrorAt: 16 }))];
  geo.h = 2700;
  ui.store.active.value = { id: SID, messages: msgs20, status: "busy" };
  h.rerender({ messages: msgs20, streamingId: "a1", busy: true });
  await t$.flush();
  assert.equal(el.scrollTop, 2000, "шаг 20 автоматически в фокусе на дне (2700 - 700)");
  assert.equal(!!$(h.root, ".jump-latest"), false, "кнопка ↓ не появлялась");
});

test("BUG-504: сужение clientHeight (клавиатура / --chat-bottom-h) не открепляет ленту", async () => {
  ui.store.setPrefs({ execDetail: true });
  const msgs = [userMsg("u1", "Вопрос"), asstMsg("a1", geminiStepParts(12))];
  ui.store.sessions.value = [{ id: SID, title: "Gemini", directory: "/tmp" }];
  ui.store.setActiveId(SID);
  ui.store.active.value = { id: SID, messages: msgs, status: "busy" };

  const h = t$.mount(ui.MessageList, { sessionId: SID, messages: msgs, streamingId: "a1", busy: true });
  const el = $(h.root, ".chat-messages");
  const geo = { h: 1600, ch: 700 };
  attachGeometry(el, geo);

  const msgs2 = [userMsg("u1", "Вопрос"), asstMsg("a1", geminiStepParts(13))];
  ui.store.active.value = { id: SID, messages: msgs2, status: "busy" };
  h.rerender({ messages: msgs2, streamingId: "a1", busy: true });
  await t$.flush();
  assert.equal(el.scrollTop, 900);

  // Вьюпорт сжался (открылась клавиатура / выросла нижняя панель), браузер выстрелил scroll
  geo.ch = 450;
  t$.fire(el, "scroll");
  await t$.flush();
  assert.equal(!!$(h.root, ".jump-latest"), false, "сужение вьюпорта не открепляет ленту");
  assert.equal(el.scrollTop, 1150, "прокрутка компенсировала сужение вьюпорта (1600 - 450)");
});

test("BUG-504: ручной скролл вверх открепляет ленту и не борется со стримом; ↓ и отправка нового сообщения возвращают автопрокрутку", async () => {
  ui.store.setPrefs({ execDetail: true });
  const msgs1 = [userMsg("u1", "Вопрос 1"), asstMsg("a1", geminiStepParts(12))];
  ui.store.sessions.value = [{ id: SID, title: "Gemini", directory: "/tmp" }];
  ui.store.setActiveId(SID);
  ui.store.active.value = { id: SID, messages: msgs1, status: "busy" };

  const h = t$.mount(ui.MessageList, { sessionId: SID, messages: msgs1, streamingId: "a1", busy: true });
  const el = $(h.root, ".chat-messages");
  const geo = { h: 2000, ch: 700 };
  attachGeometry(el, geo);

  const msgs2 = [userMsg("u1", "Вопрос 1"), asstMsg("a1", geminiStepParts(14))];
  ui.store.active.value = { id: SID, messages: msgs2, status: "busy" };
  h.rerender({ messages: msgs2, streamingId: "a1", busy: true });
  await t$.flush();
  assert.equal(el.scrollTop, 1300);

  // Пользователь прокрутил вверх (scrollTop 1300 → 800)
  el.scrollTop = 800;
  t$.fire(el, "scroll");
  await t$.flush();
  const btn = $(h.root, ".jump-latest");
  assert.ok(btn, "появилась кнопка ↓ после ручного скролла вверх");

  // Приходят новые шаги — автопрокрутка НЕ перетягивает пользователя вниз
  const msgs3 = [userMsg("u1", "Вопрос 1"), asstMsg("a1", geminiStepParts(18))];
  geo.h = 2600;
  ui.store.active.value = { id: SID, messages: msgs3, status: "busy" };
  h.rerender({ messages: msgs3, streamingId: "a1", busy: true });
  await t$.flush();
  assert.equal(el.scrollTop, 800, "при ручном скролле вверх стрим не дёргает scrollTop");

  // Отправка нового оптимистичного сообщения пользователем (tmp-) снова прикрепляет ленту к низу!
  const msgs4 = [
    userMsg("u1", "Вопрос 1"),
    asstMsg("a1", geminiStepParts(18), { done: true }),
    userMsg("tmp-u-2", "Новый вопрос", { delivery: "sending" }),
  ];
  geo.h = 2900;
  ui.store.active.value = { id: SID, messages: msgs4, status: "busy" };
  h.rerender({ messages: msgs4, streamingId: null, busy: true });
  await t$.flush();
  assert.equal(!!$(h.root, ".jump-latest"), false, "после отправки нового сообщения лента снова закреплена");
  assert.equal(el.scrollTop, 2200, "лента прокрутилась к новому сообщению (2900 - 700)");

  // Теперь снова прокрутим вверх и нажмём кнопку ↓ — тоже должно закрепить
  el.scrollTop = 500;
  t$.fire(el, "scroll");
  await t$.flush();
  const btn2 = $(h.root, ".jump-latest");
  assert.ok(btn2, "кнопка ↓ снова появилась");
  t$.click(btn2);
  await t$.flush();
  assert.equal(!!$(h.root, ".jump-latest"), false, "клик по ↓ закрепил ленту");
  assert.equal(el.scrollTop, 2200, "клик по ↓ прокрутил до дна");
});

test("BUG-504: смена busy / live прокручивает закреплённую ленту даже без смены ссылки messages", async () => {
  ui.store.setPrefs({ execDetail: true });
  const msgs = [userMsg("u1", "Привет")];
  ui.store.sessions.value = [{ id: SID, title: "Gemini", directory: "/tmp" }];
  ui.store.setActiveId(SID);
  ui.store.active.value = { id: SID, messages: msgs, status: "idle" };

  const h = t$.mount(ui.MessageList, { sessionId: SID, messages: msgs, streamingId: null, busy: false, live: null });
  const el = $(h.root, ".chat-messages");
  const geo = { h: 1200, ch: 700 };
  attachGeometry(el, geo);

  // Появились точки набора + turn-live (та же ссылка msgs!)
  geo.h = 1350;
  ui.store.active.value = { id: SID, messages: msgs, status: "busy" };
  h.rerender({ messages: msgs, streamingId: null, busy: true, live: { since: NOW, lastAction: { label: "команда", at: NOW } } });
  await t$.flush();
  assert.equal(el.scrollTop, 650, "появление typing/live докручивает ленту до дна (1350 - 700)");
});

test("BUG-504: в chat.css у .chat-messages отключён браузерный overflow-anchor", () => {
  const css = readFileSync(new URL("../../src/components/chat.css", import.meta.url), "utf8");
  const block = /\.chat-messages\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(block, /overflow-anchor\s*:\s*none/i, ".chat-messages должен иметь overflow-anchor: none");
});
