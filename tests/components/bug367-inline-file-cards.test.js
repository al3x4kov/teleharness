// BUG-367 (BUG-05.31): карточки представленных файлов ([имя](абсолютный путь)
// на отдельной строке) рендерятся на месте ссылки под своей подписью, а не
// уезжают общей стопкой в начало сообщения, оставляя висячие «Подпись:».
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    MessageBubble: "src/components/chat/MessageBubble.jsx",
    resetProbes: "src/lib/file-probe.js#resetProbes",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.resetProbes();
  ui.store.sessions.value = [];
  ui.store.active.value = null;
  ui.store.setActiveId(null);
  installFetch();
});

const SID = "ses_bug367";
const DIR = "/srv/proj/chat";
const F1 = "/srv/proj/qa-manage/runs/RUN-report.md";
const F2 = "/srv/proj/dogfood/dark-bug351.png";
const T0 = Date.UTC(2026, 11, 2, 18, 54, 0);
const user = { info: { id: "u1", role: "user", sessionID: SID, time: { created: T0 } }, parts: [{ id: "pu", type: "text", text: "покажи файлы" }] };
const setup = (answer) => {
  ui.store.sessions.value = [{ id: SID, title: "QA", directory: DIR }];
  ui.store.setActiveId(SID);
  ui.store.active.value = { id: SID, status: "idle", messages: [user, answer] };
};

test("BUG-367 [1]: «Подпись:\\n[имя](путь)» → карточка идёт сразу после своей подписи, в .md нет осиротевшей стопки", async () => {
  installFetch([
    { method: "GET", path: "/teleharness/api/file/exists", reply: (c) => ({ exists: c.params.getAll("path").map(() => true) }) },
  ]);
  const text = [
    "Отчёт прогона:",
    `[RUN-report.md](${F1})`,
    "",
    "Тёмная тема (BUG-351):",
    `[dark-bug351.png](${F2})`,
  ].join("\n");
  const answer = {
    info: { id: "a1", role: "assistant", sessionID: SID, time: { created: T0 + 1000, completed: T0 + 2000 } },
    parts: [{ id: "pt", type: "text", text }],
  };
  setup(answer);
  const { root } = t$.mount(ui.MessageBubble, { msg: answer });
  await t$.waitFor(() => $$(root, ".file-card").length === 2);

  const mds = $$(root, ".md");
  const cards = $$(root, ".file-card");
  assert.equal(mds.length, 2, "текст разбит на два блока с подписями");
  assert.match(mds[0].textContent, /Отчёт прогона:/);
  assert.match(mds[1].textContent, /Тёмная тема \(BUG-351\):/);

  // Порядок в DOM: Подпись 1 → Карточка 1 → Подпись 2 → Карточка 2
  assert.ok(mds[0].compareDocumentPosition(cards[0]) & 4, "карточка 1 идёт ПОСЛЕ «Отчёт прогона:»");
  assert.ok(cards[0].compareDocumentPosition(mds[1]) & 4, "«Тёмная тема (BUG-351):» идёт ПОСЛЕ карточки 1");
  assert.ok(mds[1].compareDocumentPosition(cards[1]) & 4, "карточка 2 идёт ПОСЛЕ «Тёмная тема (BUG-351):»");

  // Пути сервера и дубли названий не торчат в .md
  for (const el of mds) {
    assert.ok(!el.textContent.includes("/srv/proj"), "путь сервера скрыт");
    assert.ok(!el.textContent.includes("RUN-report.md"), "дубля имени файла нет");
    assert.ok(!el.textContent.includes("dark-bug351.png"), "дубля имени картинки нет");
  }
});

test("BUG-367 [2]: write-артефакты остаются в стопке перед текстом, а presented-ссылка стоит под своей подписью", async () => {
  installFetch([
    { method: "GET", path: "/teleharness/api/file/exists", reply: (c) => ({ exists: c.params.getAll("path").map(() => true) }) },
  ]);
  const answer = {
    info: { id: "a2", role: "assistant", sessionID: SID, time: { created: T0 + 1000, completed: T0 + 2000 } },
    parts: [
      { id: "w1", type: "tool", tool: "write", callID: "cw1", state: { status: "completed", input: { filePath: `${DIR}/notes.md`, content: "ok" }, output: "" } },
      { id: "pt", type: "text", text: `Готово.\n\nСкриншот:\n[dark-bug351.png](${F2})` },
    ],
  };
  setup(answer);
  const { root } = t$.mount(ui.MessageBubble, { msg: answer });
  await t$.waitFor(() => $$(root, ".file-card").length === 2);

  const cards = $$(root, ".file-card");
  const md = $(root, ".md");
  // Первая карточка (write: notes.md) — перед текстом, вторая (presented: dark-bug351.png) — после текста «Скриншот:»
  assert.match($(cards[0], ".fc-name").textContent, /notes/);
  assert.match($(cards[1], ".fc-name").textContent, /dark-bug351/);
  assert.ok(cards[0].compareDocumentPosition(md) & 4, "write-карточка идёт ДО текста (FEAT-05.17)");
  assert.ok(md.compareDocumentPosition(cards[1]) & 4, "presented-карточка идёт ПОСЛЕ подписи «Скриншот:»");
});

test("BUG-367 [3]: ссылка внутри fenced code block не разрывает блок кода", async () => {
  installFetch([
    { method: "GET", path: "/teleharness/api/file/exists", reply: (c) => ({ exists: c.params.getAll("path").map(() => true) }) },
  ]);
  const text = `Пример:\n\`\`\`md\n[RUN-report.md](${F1})\n\`\`\`\n\nРеальный файл:\n[RUN-report.md](${F1})`;
  const answer = {
    info: { id: "a3", role: "assistant", sessionID: SID, time: { created: T0 + 1000, completed: T0 + 2000 } },
    parts: [{ id: "pt", type: "text", text }],
  };
  setup(answer);
  const { root } = t$.mount(ui.MessageBubble, { msg: answer });
  await t$.waitFor(() => $$(root, ".file-card").length === 1);
  assert.equal($$(root, "pre code").length, 1, "code-блок не разорван");
  const md = $(root, ".md");
  const card = $(root, ".file-card");
  assert.ok(md.compareDocumentPosition(card) & 4, "карточка стоит после «Реальный файл:»");
});
