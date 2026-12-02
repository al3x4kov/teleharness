// i18n (src/lib/i18n.js): language detection (pin > saved > headless ru > strict en default),
// persistence in localStorage 'teleharness.lang' + <html lang>, a live switch in
// Settings → Language re-renders labels without reload, plurals, and the
// en/ru dictionaries have exactly the same keys.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    SettingsView: "src/components/views/SettingsView.jsx",
    i18n: "src/lib/i18n.js#t",
    lang: "src/lib/i18n.js#lang",
    setLang: "src/lib/i18n.js#setLang",
    detectLang: "src/lib/i18n.js#detectLang",
    LANG_KEY: "src/lib/i18n.js#LANG_KEY",
    DICTIONARIES: "src/lib/i18n.js#DICTIONARIES",
    groupSessionsByDate: "src/lib/normalize.js#groupSessionsByDate",
  });
  t$ = createHarness(ui);
});
afterEach(() => {
  t$.cleanup();
  ui.setLang("ru");
  localStorage.removeItem(ui.LANG_KEY);
  ui.store.me.value = null;
  installFetch();
});

test("detectLang: pin > saved preference > headless(ru) > strict en default", () => {
  const d = ui.detectLang;
  assert.equal(d({}), "en", "browser default is strictly English");
  assert.equal(d({ navLang: "ru-RU" }), "en", "navigator.language does not override strict en default");
  assert.equal(d({ navLang: "de-DE" }), "en");
  assert.equal(d({ navLang: "" }), "en");
  assert.equal(d({ navLang: undefined }), "en");
  assert.equal(d({ stored: "en", navLang: "ru-RU" }), "en", "saved choice is honored");
  assert.equal(d({ stored: "ru", navLang: "en-US" }), "ru");
  assert.equal(d({ stored: "ar" }), "ar");
  assert.equal(d({ stored: "xx-junk", navLang: "ru-RU" }), "en", "junk in storage falls back to en");
  assert.equal(d({ pinned: "ja", stored: "ru", navLang: "ru" }), "ja", "pinned beats stored");
  assert.equal(d({ pinned: "en", stored: "ru" }), "en");
  assert.equal(d({ headless: true }), "ru", "Node (unit tests) keeps the legacy ru default");
  assert.equal(d({ headless: true, stored: "en" }), "en");
  assert.equal(d({ headless: true, pinned: "de", stored: "en" }), "de");
});

test("setLang: persists to localStorage 'teleharness.lang', sets <html lang>, ignores unknown ids", async () => {
  await ui.setLang("en");
  assert.equal(localStorage.getItem("teleharness.lang"), "en");
  assert.equal(document.documentElement.lang, "en-US");
  assert.equal(ui.lang.value, "en");
  await ui.setLang("xx");
  assert.equal(ui.lang.value, "en");
  await ui.setLang("ru");
  assert.equal(localStorage.getItem("teleharness.lang"), "ru");
  assert.equal(document.documentElement.lang, "ru-RU");
});

test("t(): interpolation, plurals per language, fallback to the key", () => {
  ui.setLang("ru");
  assert.equal(ui.i18n("projects.chatCount", { count: 1 }), "1 чат");
  assert.equal(ui.i18n("projects.chatCount", { count: 3 }), "3 чата");
  assert.equal(ui.i18n("projects.chatCount", { count: 11 }), "11 чатов");
  assert.equal(ui.i18n("projects.chatCount", { count: 21 }), "21 чат");
  ui.setLang("en");
  assert.equal(ui.i18n("projects.chatCount", { count: 1 }), "1 chat");
  assert.equal(ui.i18n("projects.chatCount", { count: 3 }), "3 chats");
  assert.equal(ui.i18n("common.untitled"), "Untitled");
  assert.equal(ui.i18n("no.such.key"), "no.such.key");
});

test("date groups follow the language (Today / Сегодня)", () => {
  const now = Date.now();
  ui.setLang("en");
  assert.equal(ui.groupSessionsByDate([{ id: "a", time: { updated: now } }], now)[0].label, "Today");
  ui.setLang("ru");
  assert.equal(ui.groupSessionsByDate([{ id: "a", time: { updated: now } }], now)[0].label, "Сегодня");
});

test("Settings → Language: «English» switches the screen to English without reload, «Русский» back", async () => {
  installFetch([
    { method: "PUT", path: "/teleharness/api/me/lang", reply: ({ body }) => ({ lang: body?.lang ?? "ru" }) },
  ]);
  ui.store.me.value = { id: "u", name: "u", role: "user" };
  location.hash = "#/settings/language";
  const { root } = t$.mount(ui.SettingsView, { section: "language" });
  await t$.flush();
  const list = $(root, ".lang-list");
  assert.ok(list, "language list rendered in #/settings/language");
  assert.equal($$(list, '[role="radio"]').length, 11);

  t$.click($(list, '[role="radio"][lang="en"]'));
  await t$.flush();
  await new Promise((r) => setTimeout(r, 15));
  await t$.flush();
  assert.equal(ui.lang.value, "en");
  assert.equal(localStorage.getItem("teleharness.lang"), "en");
  assert.equal(document.documentElement.lang, "en-US");
  assert.equal($(list, '[role="radio"][aria-checked="true"]').getAttribute("lang"), "en");
  assert.equal(list.getAttribute("aria-label"), "Language");

  t$.click($(list, '[role="radio"][lang="ru"]'));
  await t$.flush();
  await new Promise((r) => setTimeout(r, 15));
  await t$.flush();
  assert.equal(ui.lang.value, "ru");
  assert.equal(list.getAttribute("aria-label"), "Язык");
});

test("dictionaries: every ru key exists in en and vice versa; plural shapes and placeholders match", () => {
  const { en, ru } = ui.DICTIONARIES;
  const enKeys = Object.keys(en);
  const ruKeys = Object.keys(ru);
  assert.deepEqual(ruKeys.filter((k) => !(k in en)), [], "ru keys missing in en");
  assert.deepEqual(enKeys.filter((k) => !(k in ru)), [], "en keys missing in ru");
  assert.ok(enKeys.length > 300);
  const holes = (v) => [...new Set(JSON.stringify(v).match(/\{\w+\}/g) ?? [])].sort();
  for (const k of enKeys) {
    // A plural entry may be a plain string in one language («Файлы: {count}»).
    if (typeof en[k] === "object") assert.ok(en[k].one != null && en[k].other != null, `${k}: en one/other`);
    if (typeof ru[k] === "object") assert.ok(ru[k].one != null && ru[k].few != null && ru[k].many != null, `${k}: ru one/few/many`);
    assert.deepEqual(holes(en[k]), holes(ru[k]), `${k}: same {placeholders}`);
    assert.equal(/[А-Яа-яЁё]/.test(JSON.stringify(en[k])), false, `${k}: en value has no Cyrillic`);
  }
});
