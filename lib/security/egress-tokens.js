// FEAT-20.5: Per-command ephemeral tokens for teleharness-egress proxy policy lookup.
// Zero external dependencies.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { effectiveAllowlist, normalizeNetworkPolicy } from "./network-policy.js";

const DEFAULT_TTL_MS = 20 * 60 * 1000; // 20 min (> max 900s command timeout)

export function createEgressTokenStore({ secret = null, ttlMs = DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
  const tokens = new Map();
  const sharedSecret = secret || randomBytes(24).toString("hex");

  function sweep() {
    const t = now();
    for (const [k, rec] of tokens) {
      if (rec.expiresAt <= t) tokens.delete(k);
    }
  }

  function issue({ userId, userName = null, chatId = null, engine = null, policy, grants = [], ttl = ttlMs } = {}) {
    sweep();
    const token = randomBytes(24).toString("base64url");
    const norm = normalizeNetworkPolicy(policy);
    const allowlist = effectiveAllowlist(norm, grants);
    const rec = {
      token,
      userId: String(userId ?? ""),
      userName: userName ? String(userName) : null,
      chatId: chatId ? String(chatId) : null,
      engine: engine ? String(engine) : null,
      mode: norm.mode,
      allowlist,
      issuedAt: now(),
      expiresAt: now() + Math.max(5_000, Number(ttl) || ttlMs),
    };
    tokens.set(token, rec);
    return rec;
  }

  function resolve(token) {
    if (typeof token !== "string" || !token) return null;
    const rec = tokens.get(token);
    if (!rec) return null;
    if (rec.expiresAt <= now()) {
      tokens.delete(token);
      return null;
    }
    return {
      userId: rec.userId,
      userName: rec.userName,
      chatId: rec.chatId,
      engine: rec.engine,
      mode: rec.mode,
      allowlist: rec.allowlist,
      expiresAt: rec.expiresAt,
    };
  }

  function revoke(token) {
    return tokens.delete(token);
  }

  function verifySecret(candidate) {
    if (typeof candidate !== "string" || !candidate) return false;
    const a = Buffer.from(sharedSecret, "utf8");
    const b = Buffer.from(candidate, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  function size() {
    sweep();
    return tokens.size;
  }

  return {
    secret: sharedSecret,
    issue,
    resolve,
    revoke,
    verifySecret,
    sweep,
    size,
  };
}
