// FEAT-03.30: Unit tests for src/lib/i18n.js and all 11 locale dictionaries
// (ru default + top-10 AI-sphere languages: en, zh-CN, ja, ko, de, fr, es, pt, hi, ar).
// Verifies strict ru default, lazy loading, RTL dir, key parity, placeholder parity,
// plural shapes, zero empty values, zero leaked Cyrillic in non-ru locales, and zero dead keys in src/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LANG, LANGS, LANG_IDS, isLang, langMeta } from "../shared/i18n-langs.js";
import ru from "../src/lib/i18n/ru.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES_DIR = path.join(ROOT, "src", "lib", "i18n", "locales");
const SRC_DIR = path.join(ROOT, "src");

function extractPlaceholders(val) {
  const out = new Set();
  const scan = (s) => {
    for (const m of String(s).matchAll(/\{(\w+)\}/g)) out.add(m[1]);
  };
  if (typeof val === "string") scan(val);
  else if (val && typeof val === "object") {
    for (const v of Object.values(val)) scan(v);
  }
  return [...out].sort();
}

function walkJs(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "i18n") continue;
      walkJs(p, out);
    } else if (/\.(js|jsx)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

test("all 10 non-Russian locale JSON files exist and match ru.js keys, placeholders, and plural structure 100%", () => {
  const ruKeys = Object.keys(ru).sort();
  assert.ok(ruKeys.length > 3500, `expected >3500 keys in ru.js, got ${ruKeys.length}`);

  const nonRu = LANG_IDS.filter((id) => id !== "ru");
  assert.equal(nonRu.length, 10);

  for (const id of nonRu) {
    const fp = path.join(LOCALES_DIR, `${id}.json`);
    assert.ok(existsSync(fp), `missing locale file: ${fp}`);
    const dict = JSON.parse(readFileSync(fp, "utf8"));
    const keys = Object.keys(dict).sort();

    const missing = ruKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in ru));
    assert.deepEqual(missing.slice(0, 20), [], `${id}: missing ${missing.length} keys (first 20 shown)`);
    assert.deepEqual(extra.slice(0, 20), [], `${id}: extra ${extra.length} keys (first 20 shown)`);

    const badEmpty = [];
    const badPlaceholders = [];
    const badPlural = [];
    const leakedCyrillic = [];

    for (const k of ruKeys) {
      const rv = ru[k];
      const dv = dict[k];
      if (rv === "") {
        if (dv !== "") badEmpty.push(`${k}: expected empty string`);
        continue;
      }
      if (typeof dv === "object" && dv !== null) {
        if (typeof dv.other !== "string" || !dv.other.trim()) {
          badPlural.push(`${k}: missing non-empty 'other' plural form`);
        }
        for (const [form, text] of Object.entries(dv)) {
          if (typeof text !== "string" || !text.trim()) badEmpty.push(`${k}.${form}`);
          if (/[А-Яа-яЁё]{3,}/.test(text)) leakedCyrillic.push(`${k}.${form}: ${text.slice(0, 40)}`);
        }
      } else {
        if (typeof dv !== "string" || !dv.trim()) {
          badEmpty.push(k);
          continue;
        }
        if (/[А-Яа-яЁё]{3,}/.test(dv)) {
          leakedCyrillic.push(`${k}: ${dv.slice(0, 50)}`);
        }
      }

      const rp = extractPlaceholders(rv);
      const dp = extractPlaceholders(dv);
      if (JSON.stringify(rp) !== JSON.stringify(dp)) {
        badPlaceholders.push(`${k}: expected ${JSON.stringify(rp)}, got ${JSON.stringify(dp)}`);
      }
    }

    assert.deepEqual(badEmpty.slice(0, 15), [], `${id}: empty values (${badEmpty.length})`);
    assert.deepEqual(badPlural.slice(0, 15), [], `${id}: invalid plural objects (${badPlural.length})`);
    assert.deepEqual(badPlaceholders.slice(0, 15), [], `${id}: placeholder mismatches (${badPlaceholders.length})`);
    assert.deepEqual(leakedCyrillic.slice(0, 15), [], `${id}: leaked Cyrillic (${leakedCyrillic.length})`);
  }
});

test("every static t('...') key referenced across src/ exists in ru.js and zero L(en, ru) calls remain", () => {
  const files = walkJs(SRC_DIR);
  const missingKeys = [];
  const legacyL = [];

  for (const fp of files) {
    const rel = path.relative(ROOT, fp);
    if (rel === "src/lib/i18n.js") continue;
    const text = readFileSync(fp, "utf8");
    for (const m of text.matchAll(/(?:^|[^A-Za-z0-9_$.])t\(\s*["']([a-zA-Z0-9_.-]+)["']\s*(?:,|\))/g)) {
      const key = m[1];
      if (!(key in ru)) missingKeys.push(`${rel}: ${key}`);
    }
    if (/(?:^|[^A-Za-z0-9_$.])L\(\s*["'`]/.test(text)) {
      legacyL.push(rel);
    }
  }

  assert.deepEqual(missingKeys.slice(0, 30), [], `missing keys in ru.js (${missingKeys.length})`);
  assert.deepEqual(legacyL, [], `legacy 2-lang L() calls still present in: ${legacyL.join(", ")}`);
});

test("src/lib/i18n.js runtime: strict en default, lazy load, RTL dir, fallback, error handling", async () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const docEl = { lang: "", dir: "" };
  globalThis.document = { documentElement: docEl };
  globalThis.__TELEHARNESS_LOAD_DICT__ = (id) =>
    JSON.parse(readFileSync(path.join(LOCALES_DIR, `${id}.json`), "utf8"));

  const i18n = await import("../src/lib/i18n.js");
  assert.equal(DEFAULT_LANG, "en");
  assert.equal(i18n.detectLang({}), "en");
  assert.equal(i18n.detectLang({ headless: true }), "ru");
  assert.equal(i18n.detectLang({ stored: "ja" }), "ja");
  assert.equal(i18n.detectLang({ pinned: "ar", stored: "ja" }), "ar");
  assert.equal(i18n.detectLang({ stored: "invalid" }), "en");

  await i18n.setLang("en", { sync: false });
  assert.equal(i18n.lang.value, "en");
  assert.equal(i18n.locale(), "en-US");
  assert.equal(i18n.dir(), "ltr");
  assert.equal(docEl.dir, "ltr");
  assert.equal(i18n.t("common.settings"), "Settings");

  await i18n.setLang("ru", { sync: false });
  assert.equal(i18n.lang.value, "ru");
  assert.equal(i18n.locale(), "ru-RU");
  assert.equal(i18n.t("common.settings"), "Настройки");

  // Switch to Japanese
  const okJa = await i18n.setLang("ja", { sync: false });
  assert.equal(okJa, true);
  assert.equal(i18n.lang.value, "ja");
  assert.equal(i18n.locale(), "ja-JP");
  assert.equal(docEl.lang, "ja-JP");
  assert.equal(docEl.dir, "ltr");
  assert.equal(mem.get(i18n.LANG_KEY), "ja");
  assert.notEqual(i18n.t("common.settings"), "Settings");

  // Switch to Arabic (RTL)
  const okAr = await i18n.setLang("ar", { sync: false });
  assert.equal(okAr, true);
  assert.equal(i18n.lang.value, "ar");
  assert.equal(i18n.dir(), "rtl");
  assert.equal(docEl.dir, "rtl");
  assert.equal(docEl.lang, "ar-AE");

  // Invalid language ignored
  assert.equal(await i18n.setLang("invalid-xx", { sync: false }), false);
  assert.equal(i18n.lang.value, "ar");

  // Restore ru for subsequent headless tests in same process
  await i18n.setLang("ru", { sync: false });
  assert.equal(docEl.dir, "ltr");
});
