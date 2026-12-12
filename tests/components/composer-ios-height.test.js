// BUG-514 / BUG-01.116: защита высоты поля ввода (.composer-ta) в iOS Safari / WebKit
// от схлопывания и обрезки placeholder снизу при пустом тексте или заниженном scrollHeight.
// Run: node --test tests/components/composer-ios-height.test.js
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { $, createHarness, loadUI } from "./helpers/load.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    Composer: "src/components/chat/Composer.jsx",
  });
  t$ = createHarness(ui);
});
afterEach(() => {
  t$.cleanup();
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

test("BUG-514: CSS .composer-ta has min-height: 44px and .kb .composer-ta has min-height: 40px", () => {
  const chatCss = readFileSync("src/components/chat.css", "utf8");
  const claudeCss = readFileSync("src/claude-look.css", "utf8");
  const taBlock = /\.composer-ta\s*\{([^}]*)\}/.exec(chatCss)?.[1] ?? "";
  assert.match(taBlock, /min-height:\s*44px/, ".composer-ta must enforce min-height: 44px");
  assert.match(taBlock, /padding:\s*11px 4px/, ".composer-ta keeps 11px vertical padding");
  const kbBlock = /\.kb\s+\.composer-ta\s*\{([^}]*)\}/.exec(claudeCss)?.[1] ?? "";
  assert.match(kbBlock, /min-height:\s*40px/, ".kb .composer-ta must enforce min-height: 40px");
});

test("BUG-514: empty composer clears inline height instead of pinning 0px/22px; non-empty clamps by minHeight and resets on clear", async () => {
  const { root } = t$.mount(ui.Composer, { status: "idle", sessionId: "bug514_s1", onSend: async () => true });
  await flush();
  const ta = $(root, "textarea.composer-ta");
  assert.ok(ta, "composer textarea rendered");
  assert.equal(ta.style.height, "", "empty textarea must not pin inline height (guards iOS WebKit scrollHeight=0/22)");

  // Симулируем баг WebKit: scrollHeight вернул 22 при minHeight 44px
  ta.style.minHeight = "44px";
  let fakeScrollH = 22;
  Object.defineProperty(ta, "scrollHeight", { configurable: true, get: () => fakeScrollH });

  t$.typeInto(ta, "П");
  await flush();
  assert.equal(ta.style.height, "44px", "non-empty textarea clamps WebKit scrollHeight=22 up to minHeight 44px");

  // Многострочный текст растёт до scrollHeight (≤ MAX_H)
  fakeScrollH = 110;
  t$.typeInto(ta, "строка 1\nстрока 2\nстрока 3\nстрока 4");
  await flush();
  assert.equal(ta.style.height, "110px", "multiline text grows to scrollHeight");

  // Очистка снова снимает inline height
  fakeScrollH = 22;
  t$.typeInto(ta, "");
  await flush();
  assert.equal(ta.style.height, "", "clearing text resets inline height to empty string");
});
