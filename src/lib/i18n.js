// Dependency-free i18n with English ("en") and Russian ("ru") bundled
// synchronously and 9 additional top global AI-sphere languages lazy-loaded
// from /teleharness/locales/<code>.json (including Arabic with RTL).
//
// Reactivity: t(), L(), locale(), dir() read Preact signals (`lang`, `dictTick`),
// so switching languages re-renders every view without a page reload.
// Persistence: localStorage["teleharness.lang"] (instant + works on LoginView)
// synced with per-user server preference GET|PUT /teleharness/api/me/lang.

import { signal } from "@preact/signals";
import { DEFAULT_LANG, LANGS, LANG_IDS, LANG_MAP, isLang, langMeta } from "../../shared/i18n-langs.js";
import en from "./i18n/en.js";
import ruBoot from "./i18n/ru-boot.js";

export { DEFAULT_LANG, LANGS, LANG_IDS, LANG_MAP, isLang, langMeta };
export const LANG_KEY = "teleharness.lang";

const DICTS = new Map([["en", en]]);
if (ruBoot) DICTS.set("ru", ruBoot);
const inflight = new Map();

// Pure detection (exported for tests): pinned > stored > headless("ru") > strict DEFAULT_LANG ("en").
export function detectLang({ pinned, stored, headless } = {}) {
  if (isLang(pinned)) return pinned;
  if (isLang(stored)) return stored;
  if (headless) return "ru";
  return DEFAULT_LANG;
}

export function readStoredLang() {
  try {
    const v = globalThis.localStorage?.getItem?.(LANG_KEY) ?? null;
    return isLang(v) ? v : null;
  } catch {
    return null;
  }
}

function writeStoredLang(id) {
  try {
    globalThis.localStorage?.setItem?.(LANG_KEY, id);
  } catch {}
}

function isHeadless() {
  return typeof process !== "undefined" && !!process.versions?.node;
}

function initialLang() {
  const detected = detectLang({
    pinned: globalThis.__TELEHARNESS_LANG__,
    stored: readStoredLang(),
    headless: isHeadless(),
  });
  return DICTS.has(detected) ? detected : DEFAULT_LANG;
}

export const lang = signal(initialLang());
export const dictTick = signal(0);
export const langLoading = signal(null);
export const langError = signal(null);

let pendingServerSync = false;

function syncDocument(id) {
  const meta = langMeta(id);
  try {
    const root = globalThis.document?.documentElement;
    if (root) {
      root.lang = meta.bcp47;
      root.dir = meta.dir;
    }
  } catch {}
}
syncDocument(lang.value);

export function registerDict(id, dict) {
  if (!isLang(id) || !dict || typeof dict !== "object") return;
  DICTS.set(id, dict);
  dictTick.value += 1;
}

function localeUrl(id) {
  return `/teleharness/locales/${encodeURIComponent(id)}.json`;
}

export async function loadDict(id) {
  if (!isLang(id)) throw new Error(`unsupported language: ${id}`);
  if (DICTS.has(id)) return DICTS.get(id);
  if (inflight.has(id)) return inflight.get(id);

  const p = (async () => {
    if (typeof globalThis.__TELEHARNESS_LOAD_DICT__ === "function") {
      const d = await globalThis.__TELEHARNESS_LOAD_DICT__(id);
      if (d && typeof d === "object") {
        DICTS.set(id, d);
        dictTick.value += 1;
        return d;
      }
    }
    if (typeof globalThis.fetch !== "function") {
      throw new Error(`fetch unavailable for locale ${id}`);
    }
    const res = await globalThis.fetch(localeUrl(id), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading locale ${id}`);
    const data = await res.json();
    if (!data || typeof data !== "object") throw new Error(`invalid locale payload for ${id}`);
    DICTS.set(id, data);
    dictTick.value += 1;
    return data;
  })();

  inflight.set(id, p);
  try {
    return await p;
  } finally {
    inflight.delete(id);
  }
}

async function pushLangToServer(id) {
  if (typeof globalThis.fetch !== "function") return;
  try {
    const res = await globalThis.fetch("/teleharness/api/me/lang", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lang: id }),
    });
    if (res.status === 401) pendingServerSync = true;
    else if (res.ok) pendingServerSync = false;
  } catch {
    // Offline or unauthenticated — localStorage retains the choice.
  }
}

// Switch active UI language. For bundled en/ru updates synchronously before any
// await; for lazy-loaded locales fetches the JSON first so UI transitions
// atomically without a flash of untranslated keys.
export async function setLang(id, { sync = true, persist = true } = {}) {
  if (!isLang(id)) return false;
  langError.value = null;
  if (!DICTS.has(id)) {
    langLoading.value = id;
    try {
      await loadDict(id);
    } catch {
      langLoading.value = null;
      langError.value = id;
      return false;
    }
    langLoading.value = null;
  }
  if (persist) writeStoredLang(id);
  lang.value = id;
  dictTick.value += 1;
  syncDocument(id);
  if (sync) {
    void pushLangToServer(id);
  }
  return true;
}

// Boot-time initializer (called from main.jsx).
// If the user previously saved a lazy-loaded language (or browser prefers one),
// fetches its dictionary and activates it seamlessly during splash.
export async function initLang() {
  const wanted = detectLang({
    pinned: globalThis.__TELEHARNESS_LANG__,
    stored: readStoredLang(),
    headless: isHeadless(),
  });
  if (DICTS.has(wanted)) {
    lang.value = wanted;
    syncDocument(wanted);
    return wanted;
  }
  const ok = await setLang(wanted, { sync: false, persist: false });
  return ok ? wanted : (isHeadless() ? "ru" : DEFAULT_LANG);
}

// Called after GET /teleharness/api/auth/me resolves with user.lang.
// Syncs language across devices (PC <-> phone) without overriding an explicit
// choice the user just made on LoginView before signing in.
export async function syncServerLang(serverLang) {
  if (pendingServerSync) {
    pendingServerSync = false;
    await pushLangToServer(lang.value);
    return lang.value;
  }
  const stored = readStoredLang();
  if (!stored && isLang(serverLang) && serverLang !== lang.value) {
    await setLang(serverLang, { sync: false, persist: true });
    return serverLang;
  }
  return lang.value;
}

// BCP 47 locale of the active language — for Intl.*, toLocaleString, Speech/TTS.
export function locale(id = lang.value) {
  return langMeta(id).bcp47;
}

// Text direction of the active language ("ltr" or "rtl").
export function dir(id = lang.value) {
  return langMeta(id).dir;
}

const pluralRules = new Map();
function pluralCategory(id, n) {
  let pr = pluralRules.get(id);
  if (!pr) {
    pr = new Intl.PluralRules(langMeta(id).bcp47);
    pluralRules.set(id, pr);
  }
  return pr.select(Number(n) || 0);
}

function lookup(id, key) {
  const dict = DICTS.get(id);
  return dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

export function t(key, params) {
  const id = lang.value;
  void dictTick.value;
  let v = lookup(id, key);
  let resolvedId = id;
  if (v == null && id !== "en") {
    v = lookup("en", key);
    resolvedId = "en";
  }
  if (v == null && id !== DEFAULT_LANG) {
    v = lookup(DEFAULT_LANG, key);
    resolvedId = DEFAULT_LANG;
  }
  if (v == null) return key;
  if (typeof v === "object") {
    const n = params?.count;
    v = v[pluralCategory(resolvedId, n)] ?? v.other ?? v.many ?? v.one ?? "";
  }
  if (typeof v === "function") return v(params ?? {});
  if (!params) return v;
  return v.replace(/\{(\w+)\}/g, (m, name) => (params[name] != null ? String(params[name]) : m));
}

export function hasKey(key, id = lang.value) {
  return lookup(id, key) != null;
}

export function fmtNumber(n, opts) {
  return Number(n).toLocaleString(locale(), opts);
}

// Fallback bilingual helper (legacy compatibility; all portal UI uses t()).
export function L(enText, ruText) {
  return lang.value === "ru" ? ruText : enText;
}

export const DICTIONARIES = new Proxy(Object.create(null), {
  get(_target, prop) {
    return typeof prop === "string" ? DICTS.get(prop) : undefined;
  },
  has(_target, prop) {
    return typeof prop === "string" && DICTS.has(prop);
  },
  ownKeys() {
    return [...DICTS.keys()];
  },
  getOwnPropertyDescriptor(_target, prop) {
    if (typeof prop === "string" && DICTS.has(prop)) {
      return { configurable: true, enumerable: true, value: DICTS.get(prop), writable: false };
    }
    return undefined;
  },
});
