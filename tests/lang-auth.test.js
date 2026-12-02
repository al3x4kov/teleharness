// FEAT-03.30: unit tests for shared/i18n-langs.js, lib/auth.js (getUserLang/setUserLang),
// and routes/admin.js GET|PUT /teleharness/api/me/lang (admin, tenant, 400, 405, isolation).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_LANG, LANGS, LANG_IDS, isLang, langMeta, normalizeLang } from "../shared/i18n-langs.js";
import { adminRoutes } from "../routes/admin.js";

const TMP = mkdtempSync(path.join(tmpdir(), "teleharness-lang-auth-"));
let auth;

before(async () => {
  process.env.TELEHARNESS_DATA_DIR = path.join(TMP, "data");
  process.env.TELEHARNESS_TENANT_HOME = path.join(TMP, "tenants");
  process.env.TELEHARNESS_TENANT_VAULT = path.join(TMP, "vault");
  process.env.TELEHARNESS_ADMIN_TOKEN = "l".repeat(24) + "-lang-unit-" + "1".repeat(24);
  auth = await import("../lib/auth.js");
  auth.initAuth();
});

after(() => {
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

test("shared/i18n-langs.js: strictly 11 languages (en default + top 10 AI-sphere), ar is rtl", () => {
  assert.equal(DEFAULT_LANG, "en");
  assert.equal(LANGS.length, 11);
  assert.deepEqual(LANG_IDS, ["en", "ru", "zh-CN", "ja", "ko", "de", "fr", "es", "pt", "hi", "ar"]);
  assert.equal(isLang("en"), true);
  assert.equal(isLang("ru"), true);
  assert.equal(isLang("zh-CN"), true);
  assert.equal(isLang("ar"), true);
  assert.equal(isLang("xx"), false);
  assert.equal(isLang(null), false);
  assert.equal(langMeta("ar").dir, "rtl");
  assert.equal(langMeta("en").dir, "ltr");
  assert.equal(langMeta("unknown").id, "en");
  assert.equal(normalizeLang("ja"), "ja");
  assert.equal(normalizeLang("invalid"), "en");
});

test("lib/auth.js getUserLang/setUserLang: per-user persistence, en removes field, never in publicUser, 400/404", () => {
  const a = auth.createUser({ name: "lang-a" }).user;
  const b = auth.createUser({ name: "lang-b" }).user;
  assert.equal(auth.getUserLang(a.id), "en");
  assert.equal(auth.setUserLang(a.id, "ja"), "ja");
  assert.equal(auth.getUserLang(a.id), "ja");
  assert.equal(auth.getUserLang(b.id), "en", "isolated per user");

  const stored = JSON.parse(readFileSync(path.join(process.env.TELEHARNESS_DATA_DIR, "users.json"), "utf8"));
  const ua = stored.users.find((u) => u.id === a.id);
  assert.equal(ua.lang, "ja");
  assert.equal("lang" in auth.publicUser(ua), false, "not leaked in admin user list");

  assert.equal(auth.setUserLang(a.id, "en"), "en");
  const storedAfter = JSON.parse(readFileSync(path.join(process.env.TELEHARNESS_DATA_DIR, "users.json"), "utf8"));
  assert.equal("lang" in storedAfter.users.find((u) => u.id === a.id), false, "en default removes field");

  assert.throws(() => auth.setUserLang(a.id, "xx-bad"), (e) => e.status === 400);
  assert.throws(() => auth.setUserLang("nobody", "en"), (e) => e.status === 404);
});

test("routes/admin.js GET|PUT /teleharness/api/me/lang: user-scoped, validates lang, 400/405", async () => {
  const tenant = auth.createUser({ name: "lang-route-user" }).user;
  const routes = adminRoutes({
    sendJson: (res, status, data) => {
      res.status = status;
      res.data = data;
    },
    apiError: (res, err) => {
      res.status = err.status ?? 500;
      res.data = { error: err.message };
    },
    readJsonBody: async (req) => req.body,
    getUserLang: auth.getUserLang,
    setUserLang: auth.setUserLang,
  });
  const route = routes.find((r) => r.path === "/teleharness/api/me/lang");
  assert.ok(route, "route /teleharness/api/me/lang registered");
  assert.equal(route.scope, "user");

  const r1 = {};
  await route.handler({ req: { method: "GET" }, res: r1, user: tenant });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.data, { lang: "en" });

  const r2 = {};
  await route.handler({ req: { method: "PUT", body: { lang: "ar" } }, res: r2, user: tenant });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.data, { lang: "ar" });

  const r3 = {};
  await route.handler({ req: { method: "GET" }, res: r3, user: tenant });
  assert.deepEqual(r3.data, { lang: "ar" });

  const rBad = {};
  await route.handler({ req: { method: "PUT", body: { lang: "klingon" } }, res: rBad, user: tenant });
  assert.equal(rBad.status, 400);

  const r405 = {};
  await route.handler({ req: { method: "DELETE" }, res: r405, user: tenant });
  assert.equal(r405.status, 405);
});
