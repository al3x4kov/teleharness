// FEAT-21.3 / FEAT-21.5: общая редакция секретов и безопасное форматирование
// для Telegram-моста и журнала systemd (journald). Zero-dependency.

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PRIVATE_KEY_HEAD_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\n]*/g;

const SECRET_PATTERNS = [
  // GitHub tokens
  /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  // OpenAI / Anthropic / Stripe-like keys
  /\bsk-(?:proj-|ant-|live-|test-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g,
  // Slack tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // Google API keys
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  // AWS access key IDs
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Telegram bot tokens (e.g. 123456789:ABCdef... or bot123456789:ABCdef...)
  /\b(?:bot)?\d{6,12}:[A-Za-z0-9_-]{24,}\b/g,
  // JWT tokens (3 base64url segments)
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

// Authorization: Bearer/Basic <secret>
const AUTH_HEADER_RE = /(\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{8,})/gi;

// KEY=value / "token": "value" patterns
const KV_SECRET_RE =
  /(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CLIENT_SECRET|SESSION_ID|COOKIE)\b\s*[:=]\s*)(?:"([^"\n]{4,})"|'([^'\n]{4,})'|([^\s"'`;,&|)\]}]{4,}))/gi;

// URL credentials: https://user:pass@host
const URL_CRED_RE = /(\bhttps?:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi;

export const REDACTED = "[REDACTED]";

/**
 * Replaces known tokens, private keys, Authorization headers, URL passwords,
 * and secret-like key=value pairs with [REDACTED].
 * Optionally also scrubs explicit extraValues (e.g., current bot token).
 */
export function redactSecrets(input, extraValues = []) {
  if (input == null) return "";
  let s = String(input);
  if (!s) return "";

  if (Array.isArray(extraValues)) {
    for (const raw of extraValues) {
      if (typeof raw === "string" && raw.length >= 6) {
        s = s.split(raw).join(REDACTED);
      }
    }
  }

  s = s.replace(PRIVATE_KEY_RE, REDACTED);
  s = s.replace(PRIVATE_KEY_HEAD_RE, REDACTED);
  s = s.replace(URL_CRED_RE, `$1${REDACTED}$3`);
  s = s.replace(AUTH_HEADER_RE, `$1${REDACTED}`);
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    s = s.replace(re, REDACTED);
  }
  s = s.replace(KV_SECRET_RE, (_m, prefix, dq, sq) => {
    if (dq !== undefined) return `${prefix}"${REDACTED}"`;
    if (sq !== undefined) return `${prefix}'${REDACTED}'`;
    return `${prefix}${REDACTED}`;
  });
  return s;
}

/**
 * Returns true if the input contains any secret pattern that redactSecrets would modify.
 */
export function hasSecret(input, extraValues = []) {
  const s = String(input ?? "");
  return redactSecrets(s, extraValues) !== s;
}

/**
 * Masks a token for safe display (e.g. "••••3f9a"). Never reveals more than 4 trailing chars.
 */
export function maskToken(token) {
  const s = String(token ?? "").trim();
  if (!s) return "";
  if (s.length <= 8) return "••••";
  return `••••${s.slice(-4)}`;
}

/**
 * Escapes HTML special characters for Telegram HTML parse_mode.
 */
export function escapeHtml(input) {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Truncates plain text safely before HTML escaping so the resulting Telegram
 * message stays strictly below Telegram's 4096-character limit (default 3800).
 */
export function truncateForTelegram(plainText, { maxLen = 3800, suffix = null } = {}) {
  const s = String(plainText ?? "");
  if (s.length <= maxLen) return { text: s, truncated: false, omitted: 0 };
  const omitted = s.length - maxLen;
  const tail = suffix ?? `\n… ещё ${omitted} симв. в портале`;
  const keep = Math.max(0, maxLen - tail.length);
  return {
    text: s.slice(0, keep).trimEnd() + tail,
    truncated: true,
    omitted: s.length - keep,
  };
}
