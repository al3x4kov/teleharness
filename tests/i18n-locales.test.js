// BUG-477: словарная валидация против АКТИВНЫХ словарей. en.js — мастер-словарь,
// из него собираются locales/en.json и (по ключам) все остальные локали; ru.js
// и locales/ru.json — русский мастер того же множества ключей. Тест проверяет:
// паритет en.js↔en.json и ru.js↔ru.json (ключи+значения), паритет en.js↔ru.js,
// полноту всех 11 локалей (ключи, плейсхолдеры, plural, непустые значения),
// отсутствие кириллицы в en.js и не-RU локалях (без допуска 1–2 символов),
// t()-call-sites против en.js и контентное равенство public/locales бандлам.
// Run: node --test tests/i18n-locales.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LANG, LANG_IDS, isLang, langMeta } from "../shared/i18n-langs.js";
import en from "../src/lib/i18n/en.js";
import ru from "../src/lib/i18n/ru.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES_DIR = path.join(ROOT, "src", "lib", "i18n", "locales");
const PUBLIC_LOCALES_DIR = path.join(ROOT, "public", "locales");
const SRC_DIR = path.join(ROOT, "src");
const CYR = /[А-Яа-яЁё]/;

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

function valuesOf(v) {
  return v && typeof v === "object" ? Object.values(v) : [v];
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

test("en.js is the master dictionary: >3500 keys, non-empty values, zero Cyrillic", () => {
  const keys = Object.keys(en);
  assert.ok(keys.length > 3500, `expected >3500 keys in en.js, got ${keys.length}`);

  const empty = [];
  const cyr = [];
  for (const [k, v] of Object.entries(en)) {
    for (const s of valuesOf(v)) {
      if (typeof s !== "string") { empty.push(k); continue; }
      if (s === "") continue; // намеренно пустая строка — легаси-маркер (costs.run.status.ok)
      if (!s.trim()) empty.push(k);
      else if (CYR.test(s)) cyr.push(`${k}: ${s.slice(0, 60)}`);
    }
  }
  assert.deepEqual(empty.slice(0, 10), [], `empty EN values (${empty.length})`);
  assert.deepEqual(cyr.slice(0, 10), [], `Cyrillic leaked into en.js (${cyr.length})`);
});

test("ru.js exposes exactly the same key set as en.js (100% parity)", () => {
  const enKeys = Object.keys(en);
  const ruKeys = Object.keys(ru);
  const onlyEn = enKeys.filter((k) => !(k in ru));
  const onlyRu = ruKeys.filter((k) => !(k in en));
  assert.deepEqual(onlyEn.slice(0, 20), [], `keys only in en.js (${onlyEn.length})`);
  assert.deepEqual(onlyRu.slice(0, 20), [], `keys only in ru.js (${onlyRu.length})`);
});

test("locales/en.json mirrors en.js and locales/ru.json mirrors ru.js (keys and values)", () => {
  for (const [jsId, mod] of [["en", en], ["ru", ru]]) {
    const fp = path.join(LOCALES_DIR, `${jsId}.json`);
    assert.ok(existsSync(fp), `missing dictionary mirror: ${fp}`);
    const dict = JSON.parse(readFileSync(fp, "utf8"));
    const missing = Object.keys(mod).filter((k) => !(k in dict));
    const extra = Object.keys(dict).filter((k) => !(k in mod));
    assert.deepEqual(missing.slice(0, 20), [], `${jsId}.json missing keys (${missing.length})`);
    assert.deepEqual(extra.slice(0, 20), [], `${jsId}.json extra keys (${extra.length})`);
    const drift = Object.keys(mod).filter((k) => JSON.stringify(mod[k]) !== JSON.stringify(dict[k]));
    assert.deepEqual(
      drift.slice(0, 10),
      [],
      `${jsId}.json value drift vs ${jsId}.js (${drift.length}): ${drift.slice(0, 5).join(", ")}`,
    );
  }
});

test("all 11 locale JSON files match en.js: keys, placeholders, plurals, non-empty values, zero Cyrillic in non-ru", () => {
  const enKeys = Object.keys(en).sort();
  assert.equal(LANG_IDS.length, 11);
  assert.deepEqual(
    readdirSync(LOCALES_DIR).filter((f) => f.endsWith(".json")).sort(),
    LANG_IDS.map((id) => `${id}.json`).sort(),
    "src locale file set must match LANG_IDS exactly",
  );

  for (const id of LANG_IDS) {
    const fp = path.join(LOCALES_DIR, `${id}.json`);
    assert.ok(existsSync(fp), `missing locale file: ${fp}`);
    const dict = JSON.parse(readFileSync(fp, "utf8"));
    const keys = Object.keys(dict).sort();

    const missing = enKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in en));
    assert.deepEqual(missing.slice(0, 20), [], `${id}: missing ${missing.length} keys (first 20 shown)`);
    assert.deepEqual(extra.slice(0, 20), [], `${id}: extra ${extra.length} keys (first 20 shown)`);

    const badEmpty = [];
    const badPlaceholders = [];
    const badPlural = [];
    const leakedCyrillic = [];

    for (const k of enKeys) {
      const ev = en[k];
      const dv = dict[k];
      if (typeof ev === "string" && ev === "") {
        // намеренно пустая строка в мастере — локаль обязана зеркалить её
        if (dv !== "") badEmpty.push(`${k}: master value is intentionally empty`);
        continue;
      }
      if (dv && typeof dv === "object") {
        if (ev && typeof ev === "object") {
          // plural: формы зависят от языка. Для не-RU обязательна other (CLDR);
          // для ru достаточно хотя бы одной непустой формы (one/few/many).
          if (typeof dv.other !== "string" || !dv.other.trim()) {
            const anyNonEmpty = Object.values(dv).some((t) => typeof t === "string" && t.trim());
            if (id !== "ru" || !anyNonEmpty) {
              badPlural.push(`${k}: missing non-empty 'other' plural form`);
            }
          }
        } else {
          badPlural.push(`${k}: plural object where en.js keeps a plain string`);
        }
        for (const [form, text] of Object.entries(dv)) {
          if (typeof text !== "string" || !text.trim()) badEmpty.push(`${k}.${form}`);
          else if (id !== "ru" && CYR.test(text)) leakedCyrillic.push(`${k}.${form}: ${text.slice(0, 40)}`);
        }
      } else {
        if (typeof dv !== "string" || !dv.trim()) {
          badEmpty.push(k);
          continue;
        }
        if (id !== "ru" && CYR.test(dv)) {
          leakedCyrillic.push(`${k}: ${dv.slice(0, 50)}`);
        }
      }

      const ep = extractPlaceholders(ev);
      const dp = extractPlaceholders(dv);
      if (JSON.stringify(ep) !== JSON.stringify(dp)) {
        badPlaceholders.push(`${k}: expected ${JSON.stringify(ep)}, got ${JSON.stringify(dp)}`);
      }
    }

    assert.deepEqual(badEmpty.slice(0, 15), [], `${id}: empty values (${badEmpty.length})`);
    assert.deepEqual(badPlural.slice(0, 15), [], `${id}: invalid plural shapes (${badPlural.length})`);
    assert.deepEqual(badPlaceholders.slice(0, 15), [], `${id}: placeholder mismatches (${badPlaceholders.length})`);
    assert.deepEqual(leakedCyrillic.slice(0, 15), [], `${id}: leaked Cyrillic, even 1-2 chars (${leakedCyrillic.length})`);
  }
});

test("every static t('...') key referenced across src/ exists in en.js and zero L(en, ru) calls remain", () => {
  const files = walkJs(SRC_DIR);
  const missingKeys = [];
  const legacyL = [];

  for (const fp of files) {
    const rel = path.relative(ROOT, fp);
    if (rel === "src/lib/i18n.js") continue;
    const text = readFileSync(fp, "utf8");
    for (const m of text.matchAll(/(?:^|[^A-Za-z0-9_$.])t\(\s*["']([a-zA-Z0-9_.-]+)["']\s*(?:,|\))/g)) {
      const key = m[1];
      if (!(key in en)) missingKeys.push(`${rel}: ${key}`);
    }
    if (/(?:^|[^A-Za-z0-9_$.])L\(\s*["'`]/.test(text)) {
      legacyL.push(rel);
    }
  }

  assert.deepEqual(missingKeys.slice(0, 30), [], `missing keys in en.js (${missingKeys.length})`);
  assert.deepEqual(legacyL, [], `legacy 2-lang L() calls still present in: ${legacyL.join(", ")}`);
});

test("public/locales/*.json bundles are content-identical to src/lib/i18n/locales/*.json", () => {
  assert.ok(existsSync(PUBLIC_LOCALES_DIR), "public/locales missing — run build");
  const srcFiles = readdirSync(LOCALES_DIR).filter((f) => f.endsWith(".json")).sort();
  const pubFiles = readdirSync(PUBLIC_LOCALES_DIR).filter((f) => f.endsWith(".json")).sort();
  assert.deepEqual(pubFiles, srcFiles, "public/locales file set differs from src (regenerate via build.mjs)");
  for (const f of srcFiles) {
    const srcDict = JSON.parse(readFileSync(path.join(LOCALES_DIR, f), "utf8"));
    const pubDict = JSON.parse(readFileSync(path.join(PUBLIC_LOCALES_DIR, f), "utf8"));
    assert.deepEqual(pubDict, srcDict, `public/locales/${f} content differs from src (regenerate via build.mjs)`);
  }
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
