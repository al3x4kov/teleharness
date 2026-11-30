// FEAT-20.5: Tenant network exception request store + 24h chat-scoped grants.
// Zero external dependencies. Atomic JSON persistence under <dataDir>/security/requests.json.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { validateDomainPattern } from "./network-policy.js";

export const MAX_PENDING_PER_USER = 10;
export const REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;  // 7 days
export const GRANT_TTL_MS = 24 * 60 * 60 * 1000;       // 24 hours (one-time chat grant)
export const MAX_REASON_LEN = 300;

function atomicWriteJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

export function createRequestStore({ dataDir, now = () => Date.now(), onEvent = null } = {}) {
  const file = dataDir ? path.join(dataDir, "security", "requests.json") : null;
  let state = { requests: [], grants: [] };

  function load() {
    if (!file || !existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object") {
        state = {
          requests: Array.isArray(parsed.requests) ? parsed.requests : [],
          grants: Array.isArray(parsed.grants) ? parsed.grants : [],
        };
      }
    } catch {
      state = { requests: [], grants: [] };
    }
  }

  function save() {
    if (!file) return;
    atomicWriteJson(file, state);
  }

  function sweep() {
    const t = now();
    let changed = false;
    for (const r of state.requests) {
      if (r.status === "pending" && r.expiresAt <= t) {
        r.status = "expired";
        r.version = (r.version || 1) + 1;
        r.decidedAt = t;
        changed = true;
      }
    }
    const beforeGrants = state.grants.length;
    state.grants = state.grants.filter((g) => g.expiresAt > t);
    if (state.grants.length !== beforeGrants) changed = true;
    if (changed) save();
    return changed;
  }

  load();
  sweep();

  function create({ userId, userName = null, chatId = null, domain, reason = "" } = {}) {
    sweep();
    const uid = String(userId ?? "").trim();
    if (!uid) return { ok: false, status: 400, code: "missing_user", error: "Не указан пользователь" };
    const v = validateDomainPattern(domain, { allowWildcard: false });
    if (!v.ok) return { ok: false, status: 400, code: v.code, error: v.error };
    const cleanReason = String(reason ?? "").trim().slice(0, MAX_REASON_LEN);

    // Duplicate open pending request for same user + domain
    const existing = state.requests.find((r) => r.userId === uid && r.domain === v.normalized && r.status === "pending");
    if (existing) {
      return { ok: true, duplicate: true, request: { ...existing } };
    }

    const openCount = state.requests.filter((r) => r.userId === uid && r.status === "pending").length;
    if (openCount >= MAX_PENDING_PER_USER) {
      return {
        ok: false,
        status: 429,
        code: "too_many_pending",
        error: `Достигнут лимит активных запросов (${MAX_PENDING_PER_USER}). Дождитесь решения администратора.`,
      };
    }

    const t = now();
    const req = {
      id: `req_${randomUUID().slice(0, 12)}`,
      userId: uid,
      userName: userName ? String(userName) : null,
      chatId: chatId ? String(chatId) : null,
      domain: v.normalized,
      reason: cleanReason,
      status: "pending",
      version: 1,
      createdAt: t,
      expiresAt: t + REQUEST_TTL_MS,
      decidedAt: null,
      decidedBy: null,
      decision: null,
      note: null,
    };
    state.requests.unshift(req);
    // Cap historical log at 2000 items
    if (state.requests.length > 2000) state.requests.length = 2000;
    save();
    onEvent?.("created", { ...req });
    return { ok: true, duplicate: false, request: { ...req } };
  }

  function decide({ id, action, version, adminId = null, note = "" } = {}) {
    sweep();
    if (!["allow_once", "allow_always", "deny"].includes(action)) {
      return { ok: false, status: 400, code: "invalid_action", error: "Недопустимое решение" };
    }
    const req = state.requests.find((r) => r.id === id);
    if (!req) return { ok: false, status: 404, code: "not_found", error: "Запрос не найден" };
    if (req.status !== "pending") {
      return {
        ok: false,
        status: 409,
        code: "already_decided",
        error: "По этому запросу уже принято решение",
        current: { ...req },
      };
    }
    if (version !== undefined && version !== null && Number(version) !== req.version) {
      return {
        ok: false,
        status: 409,
        code: "version_conflict",
        error: "Запрос был изменён другим администратором — обновите список",
        current: { ...req },
      };
    }
    const t = now();
    req.status = action === "deny" ? "denied" : "approved";
    req.decision = action;
    req.decidedAt = t;
    req.decidedBy = adminId ? String(adminId) : null;
    req.note = String(note ?? "").trim().slice(0, MAX_REASON_LEN) || null;
    req.version = (req.version || 1) + 1;

    let grant = null;
    if (action === "allow_once") {
      grant = {
        id: `grt_${randomUUID().slice(0, 12)}`,
        requestId: req.id,
        userId: req.userId,
        chatId: req.chatId,
        domain: req.domain,
        createdAt: t,
        expiresAt: t + GRANT_TTL_MS,
      };
      state.grants.push(grant);
    }

    save();
    onEvent?.("decided", { ...req }, grant ? { ...grant } : null);
    return { ok: true, request: { ...req }, grant: grant ? { ...grant } : null };
  }

  function list({ userId = null, status = null } = {}) {
    sweep();
    let items = state.requests;
    if (userId) items = items.filter((r) => r.userId === String(userId));
    if (status) items = items.filter((r) => r.status === status);
    return items.map((r) => ({ ...r }));
  }

  function pendingCount() {
    sweep();
    return state.requests.filter((r) => r.status === "pending").length;
  }

  function activeGrants(userId, chatId = null) {
    sweep();
    const uid = String(userId ?? "");
    const cid = chatId ? String(chatId) : null;
    return state.grants
      .filter((g) => g.userId === uid && (!g.chatId || (cid && g.chatId === cid)))
      .map((g) => ({ ...g }));
  }

  return {
    create,
    decide,
    list,
    pendingCount,
    activeGrants,
    sweep,
  };
}
