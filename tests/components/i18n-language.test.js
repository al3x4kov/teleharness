// FEAT-03.30: Component tests for Settings -> Language (#/settings/language),
// LoginView compact language picker, reactive switching across 11 languages,
// RTL document dir for Arabic (ar), localStorage persistence, and PUT /api/me/lang sync.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;

before(async () => {
  ui = await loadUI({
    SettingsView: "src/components/views/SettingsView.jsx",
    LoginView: "src/components/views/LoginView.jsx",
    sectionsFor: "src/components/views/SettingsView.jsx#sectionsFor",
    resolveSettings: "src/components/views/SettingsView.jsx#resolveSettings",
    lang: "src/lib/i18n.js#lang",
    setLang: "src/lib/i18n.js#setLang",
    LANGS: "src/lib/i18n.js#LANGS",
    LANG_KEY: "src/lib/i18n.js#LANG_KEY",
    t: "src/lib/i18n.js#t",
  });
  t$ = createHarness(ui);
});

afterEach(async () => {
  t$.cleanup();
  await ui.setLang("ru", { sync: false });
  globalThis.localStorage?.removeItem?.(ui.LANG_KEY);
  ui.store.me.value = null;
  installFetch();
});

const ADMIN = { id: "admin", name: "admin", role: "admin" };
const TENANT = { id: "u_t", name: "Alex", role: "user" };

test("language section exists in app group for both admin and tenant", () => {
  const adminIds = ui.sectionsFor({ admin: true }).map((s) => s.id);
  const tenantIds = ui.sectionsFor({ admin: false }).map((s) => s.id);
  assert.ok(adminIds.includes("language"), "admin has language section");
  assert.ok(tenantIds.includes("language"), "tenant has language section");
  assert.deepEqual(ui.resolveSettings("language", null, { admin: false }), { section: "language", sub: null });
});

test("SettingsView #/settings/language renders all 11 languages, switches reactively, sets RTL for ar, and syncs server", async () => {
  installFetch([
    { method: "PUT", path: "/teleharness/api/me/lang", reply: ({ body }) => ({ lang: body?.lang ?? "ru" }) },
  ]);
  ui.store.me.value = TENANT;
  const { root: host } = t$.mount(ui.SettingsView, { section: "language" });
  await t$.flush();

  const radios = $$(host, '[role="radio"]');
  assert.equal(radios.length, 11, "all 11 languages rendered");
  const activeRu = radios.find((b) => b.getAttribute("lang") === "ru");
  assert.ok(activeRu);
  assert.equal(activeRu.getAttribute("aria-checked"), "true");
  assert.match(activeRu.textContent, /Русский/);

  // Click English
  const enBtn = radios.find((b) => b.getAttribute("lang") === "en");
  assert.ok(enBtn);
  enBtn.click();
  await t$.flush();
  await new Promise((r) => setTimeout(r, 15));
  await t$.flush();

  assert.equal(ui.lang.value, "en");
  assert.equal(document.documentElement.lang, "en-US");
  assert.equal(document.documentElement.dir, "ltr");
  assert.equal(localStorage.getItem(ui.LANG_KEY), "en");
  assert.equal(enBtn.getAttribute("aria-checked"), "true");
  assert.ok(
    fetchCalls.some((c) => c.method === "PUT" && String(c.path ?? c.url ?? "").includes("/api/me/lang")),
    "PUT /api/me/lang called on switch",
  );

  // Click Arabic -> RTL
  const arBtn = radios.find((b) => b.getAttribute("lang") === "ar");
  assert.ok(arBtn);
  arBtn.click();
  await t$.flush();
  await new Promise((r) => setTimeout(r, 15));
  await t$.flush();

  assert.equal(ui.lang.value, "ar");
  assert.equal(document.documentElement.dir, "rtl");
  assert.equal(document.documentElement.lang, "ar-AE");
  assert.equal(arBtn.getAttribute("aria-checked"), "true");
});

test("LoginView renders compact language select with 11 languages and live-switches copy", async () => {
  ui.store.me.value = false;
  const { root: host } = t$.mount(ui.LoginView, {});
  await t$.flush();

  const sel = $(host, ".login-lang-select");
  assert.ok(sel, "LoginView has .login-lang-select");
  const opts = $$(sel, "option");
  assert.equal(opts.length, 11, "11 language options on LoginView");
  assert.equal(sel.value, "ru");

  const ruText = host.textContent;
  sel.value = "ja";
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  await t$.flush();
  await new Promise((r) => setTimeout(r, 15));
  await t$.flush();

  assert.equal(ui.lang.value, "ja");
  assert.notEqual(host.textContent, ruText, "LoginView re-rendered in Japanese");
});
