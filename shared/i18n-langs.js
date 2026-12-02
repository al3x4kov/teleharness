// FEAT-03.30: Single source of truth for supported portal UI languages.
// Used by both the server (validation of GET|PUT /teleharness/api/me/lang)
// and the client (Settings -> Language, LoginView picker, Intl.*, RTL dir).
// Default is strictly Russian ("ru"): Russian + Top-10 global AI-sphere languages.

export const DEFAULT_LANG = "ru";

export const LANGS = Object.freeze([
  Object.freeze({ id: "ru", label: "Русский", english: "Russian", bcp47: "ru-RU", dir: "ltr" }),
  Object.freeze({ id: "en", label: "English", english: "English", bcp47: "en-US", dir: "ltr" }),
  Object.freeze({ id: "zh-CN", label: "中文 (简体)", english: "Chinese (Simplified)", bcp47: "zh-CN", dir: "ltr" }),
  Object.freeze({ id: "ja", label: "日本語", english: "Japanese", bcp47: "ja-JP", dir: "ltr" }),
  Object.freeze({ id: "ko", label: "한국어", english: "Korean", bcp47: "ko-KR", dir: "ltr" }),
  Object.freeze({ id: "de", label: "Deutsch", english: "German", bcp47: "de-DE", dir: "ltr" }),
  Object.freeze({ id: "fr", label: "Français", english: "French", bcp47: "fr-FR", dir: "ltr" }),
  Object.freeze({ id: "es", label: "Español", english: "Spanish", bcp47: "es-ES", dir: "ltr" }),
  Object.freeze({ id: "pt", label: "Português", english: "Portuguese", bcp47: "pt-BR", dir: "ltr" }),
  Object.freeze({ id: "hi", label: "हिन्दी", english: "Hindi", bcp47: "hi-IN", dir: "ltr" }),
  Object.freeze({ id: "ar", label: "العربية", english: "Arabic", bcp47: "ar-AE", dir: "rtl" }),
]);

export const LANG_MAP = Object.freeze(Object.fromEntries(LANGS.map((l) => [l.id, l])));
export const LANG_IDS = Object.freeze(LANGS.map((l) => l.id));

export function isLang(v) {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(LANG_MAP, v);
}

export function langMeta(id) {
  return isLang(id) ? LANG_MAP[id] : LANG_MAP[DEFAULT_LANG];
}

export function normalizeLang(v) {
  return isLang(v) ? v : DEFAULT_LANG;
}
