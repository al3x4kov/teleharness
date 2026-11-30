// FEAT-20.5 (Task 4.1): Command truncation (<=2000 chars) and secret redaction for audit journal.
// Zero external dependencies.

export const MAX_CMD_LENGTH = 2000;
const MASK = "•••";

const PATTERNS = [
  // OpenAI / Anthropic / Stripe-like sk-* keys
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g,
  // GitHub tokens
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}\b/g,
  // Slack tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // AWS access key IDs
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Bearer tokens (e.g. Authorization: Bearer <tok>)
  /(\bBearer\s+)([^\s'"`;|&)]+)/gi,
  // password= / passwd= / pwd=
  /(\b(?:password|passwd|pwd)\s*=\s*)([^\s&;'"`]+)/gi,
  // --token <val> or --token=<val>
  /(--token(?:=|\s+))([^\s'"`;|&]+)/gi,
  // ENV assignments *_KEY= / *_TOKEN= / *_SECRET= / *_PASSWORD=
  /(\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)\s*=\s*)(["']?)([^"'\s;|&]+)\2/gi,
  // user:pass@ in URLs
  /((?:https?|socks5h?|ftp):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function collectEnvSecrets(env = process.env) {
  const out = [];
  const seen = new Set();
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v !== "string" || v.length < 8) continue;
    if (!/(KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH|COOKIE)/i.test(k)) continue;
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

export function redactText(raw, { envSecrets = [], maxLen = MAX_CMD_LENGTH } = {}) {
  if (raw == null) return "";
  let s = String(raw);
  // First redact exact server env secrets (>=8 chars) before truncation so partial leaks don't survive
  for (const sec of envSecrets) {
    if (typeof sec === "string" && sec.length >= 8 && s.includes(sec)) {
      s = s.replace(new RegExp(escapeRegExp(sec), "g"), MASK);
    }
  }
  // Apply structured regex patterns
  s = s.replace(PATTERNS[0], MASK);
  s = s.replace(PATTERNS[1], MASK);
  s = s.replace(PATTERNS[2], MASK);
  s = s.replace(PATTERNS[3], MASK);
  s = s.replace(PATTERNS[4], MASK);
  s = s.replace(PATTERNS[5], `$1${MASK}`);
  s = s.replace(PATTERNS[6], `$1${MASK}`);
  s = s.replace(PATTERNS[7], `$1${MASK}`);
  s = s.replace(PATTERNS[8], `$1$2${MASK}$2`);
  s = s.replace(PATTERNS[9], `$1${MASK}$3`);

  if (maxLen > 0 && s.length > maxLen) {
    s = s.slice(0, maxLen - 1) + "…";
  }
  return s;
}
