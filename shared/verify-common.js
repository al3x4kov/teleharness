// FEAT-22.1: shared engine family & verdict metadata for Adversarial Verification Gate
// (used by lib/verify.js, shared/temporal-definition.js, and Preact UI).

export const ENGINE_FAMILIES = Object.freeze({
  claude: "anthropic",
  codex: "openai",
  acp: "google-acp",
  opencode: "opencode",
});

export const ENGINE_PRIORITY = Object.freeze(["codex", "claude", "acp", "opencode"]);

export const VERIFY_VERDICTS = Object.freeze(["pass", "fail", "needs_human"]);
export const VERIFY_POLICIES = Object.freeze(["block", "approve", "report"]);
export const FINDING_SEVERITIES = Object.freeze(["blocker", "warning", "info"]);
export const CRITERION_STATUSES = Object.freeze(["proven", "unproven", "disputed"]);

export function familyOf(engine) {
  const key = String(engine ?? "").trim().toLowerCase();
  if (!key) return null;
  if (Object.hasOwn(ENGINE_FAMILIES, key)) return ENGINE_FAMILIES[key];
  if (key.includes("claude") || key.includes("anthropic")) return "anthropic";
  if (key.includes("codex") || key.includes("openai") || key.includes("gpt")) return "openai";
  if (key.includes("acp") || key.includes("gemini") || key.includes("google") || key.includes("antigravity")) return "google-acp";
  if (key.includes("opencode")) return "opencode";
  return key;
}

export function isCrossFamily(authorEngine, verifierEngine) {
  const a = familyOf(authorEngine);
  const v = familyOf(verifierEngine);
  if (!a || !v) return false;
  return a !== v;
}

/**
 * Picks the best available verifier engine preferring a different family than authorEngine.
 * available: array of engine ids or objects `{ id, defaultModel?, models? }`.
 */
export function recommendVerifier(authorEngine, available = []) {
  const list = (Array.isArray(available) ? available : [])
    .map((e) => (typeof e === "string" ? { id: e } : e))
    .filter((e) => e && typeof e.id === "string" && e.id);
  if (!list.length) return null;
  const authorFam = familyOf(authorEngine);
  const rank = (id) => {
    const idx = ENGINE_PRIORITY.indexOf(id);
    return idx >= 0 ? idx : 99;
  };
  const sorted = [...list].sort((a, b) => rank(a.id) - rank(b.id));
  const different = authorFam ? sorted.find((e) => familyOf(e.id) !== authorFam) : sorted[0];
  const pick = different ?? sorted[0];
  return {
    engine: pick.id,
    model: pick.defaultModel ?? (Array.isArray(pick.models) ? pick.models[0] ?? null : null),
    crossFamily: authorFam ? familyOf(pick.id) !== authorFam : false,
    sameFamily: authorFam ? familyOf(pick.id) === authorFam : false,
  };
}
