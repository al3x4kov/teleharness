// FEAT-20.5 (Tasks 1.4, 2.2, 2.4, 3.3, 4.3, 4.4, 4.5, 4.6):
// Declarative API routes for /teleharness/api/security/* (user) and
// /teleharness/api/admin/security/* (admin-only -> 403 for tenants),
// plus internal egress proxy handler /internal/egress/*.
import { normalizeNetworkPolicy, validateDomainPattern, NETWORK_MODES } from "../lib/security/network-policy.js";

function safeDecodeURIComponent(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return null;
  }
}

function isProxyPeer(remoteAddr) {
  const ip = String(remoteAddr || "").replace(/^::ffff:/, "");
  return ip === "127.0.0.1" || ip === "::1" || /^172\.30\.0\.\d{1,3}$/.test(ip);
}

/**
 * Handles /internal/egress/:token (GET) and /internal/egress/event (POST).
 * Returns true if the URL matched `/internal/egress/...`, false otherwise.
 */
export async function handleInternalEgress(req, res, url, { security, sendJson, readJsonBody }) {
  const p = url.pathname;
  if (!p.startsWith("/internal/egress/")) return false;
  if (!isProxyPeer(req.socket?.remoteAddress)) {
    sendJson(res, 403, { error: "forbidden peer" });
    return true;
  }
  const secret = req.headers["x-teleharness-egress-secret"];
  if (!security.egressTokens.verifySecret(String(secret || ""))) {
    sendJson(res, 401, { error: "unauthorized" });
    return true;
  }
  if (req.method === "POST" && p === "/internal/egress/event") {
    const body = await readJsonBody(req, 32_768);
    if (!body) {
      sendJson(res, 400, { error: "bad json" });
      return true;
    }
    security.handleEgressEvent(body);
    sendJson(res, 200, { ok: true });
    return true;
  }
  if (req.method === "GET") {
    const token = safeDecodeURIComponent(p.slice("/internal/egress/".length));
    if (token === null) {
      sendJson(res, 400, { error: "bad token encoding" });
      return true;
    }
    const pol = security.egressTokens.resolve(token);
    if (!pol) {
      sendJson(res, 404, { error: "token not found" });
      return true;
    }
    sendJson(res, 200, pol);
    return true;
  }
  sendJson(res, 405, { error: "method not allowed" });
  return true;
}

export function securityRoutes(deps) {
  const { sendJson, readJsonBody, security, firewall = null, getUser, setUserSecurity } = deps;
  const sec = () => (typeof security === "function" ? security() : security);
  const fw = () => (typeof firewall === "function" ? firewall() : firewall);

  return [
    // --- User / Tenant + Admin routes ---
    {
      method: "GET",
      path: "/teleharness/api/security/overview",
      scope: "user",
      handler: ({ res, user, admin }) => {
        sendJson(res, 200, sec().overviewFor(user, { admin }));
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/security/journal",
      scope: "user",
      handler: ({ res, url, user, admin }) => {
        const askedUser = url.searchParams.get("user");
        // Tenant asking for another user's journal -> 403 (spec observability)
        if (!admin && askedUser && askedUser !== user.id && askedUser !== user.name) {
          return sendJson(res, 403, { error: "Access to another user's journal is forbidden" });
        }
        const out = sec().audit.query({
          userId: user.id,
          chatId: url.searchParams.get("chat") || null,
          kind: url.searchParams.get("kind") || null,
          result: url.searchParams.get("result") || null,
          from: url.searchParams.get("from") || null,
          to: url.searchParams.get("to") || null,
          search: url.searchParams.get("q") || null,
          cursor: url.searchParams.get("cursor") || null,
          limit: url.searchParams.get("limit") || 50,
          includeCmd: false, // Tenant view NEVER includes raw command text (Q3=a)
        });
        sendJson(res, 200, out);
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/security/requests",
      scope: "user",
      handler: ({ res, user }) => {
        sendJson(res, 200, { items: sec().requests.list({ userId: user.id }) });
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/security/requests",
      scope: "user",
      handler: async ({ req, res, user }) => {
        const body = await readJsonBody(req, 16_384);
        if (!body || typeof body !== "object") return sendJson(res, 400, { error: "Malformed request body" });
        const r = sec().requests.create({
          userId: user.id,
          userName: user.name,
          chatId: body.chatId || null,
          domain: body.domain,
          reason: body.reason || "",
        });
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code });
        sendJson(res, r.duplicate ? 200 : 201, { request: r.request, duplicate: r.duplicate });
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/security/pending",
      scope: "user",
      handler: ({ res, url, user }) => {
        const status = url.searchParams.get("status") || "pending";
        sendJson(res, 200, { items: sec().pending.list({ userId: user.id, status: status === "all" ? null : status }) });
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/security\/pending\/([^/]+)\/apply$/,
      scope: "user",
      handler: ({ res, match, user, admin }) => {
        const id = safeDecodeURIComponent(match[1]);
        if (id === null) return sendJson(res, 400, { error: "Malformed change id" });
        const r = sec().pending.apply(id, { userId: user.id, isAdmin: admin });
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code, current: r.current });
        sendJson(res, 200, { ok: true, change: r.change });
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/security\/pending\/([^/]+)\/reject$/,
      scope: "user",
      handler: ({ res, match, user, admin }) => {
        const id = safeDecodeURIComponent(match[1]);
        if (id === null) return sendJson(res, 400, { error: "Malformed change id" });
        const r = sec().pending.reject(id, { userId: user.id, isAdmin: admin });
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code, current: r.current });
        sendJson(res, 200, { ok: true, change: r.change });
      },
    },

    // --- Admin-only routes (ALL return 403 for non-admin via scope: "admin") ---
    {
      method: "GET",
      path: "/teleharness/api/admin/security/overview",
      scope: "admin",
      handler: ({ res, user }) => {
        sendJson(res, 200, sec().overviewFor(user, { admin: true }));
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/selftest",
      scope: "admin",
      handler: ({ res }) => {
        sendJson(res, 200, sec().selftest.getLast());
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/admin/security/selftest",
      scope: "admin",
      handler: async ({ res }) => {
        const r = await sec().selftest.run();
        if (!r.ok) return sendJson(res, r.status || 409, { error: r.error, code: r.code });
        sendJson(res, 200, r.result);
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/requests",
      scope: "admin",
      handler: ({ res, url }) => {
        const status = url.searchParams.get("status") || null;
        const userId = url.searchParams.get("user") || null;
        sendJson(res, 200, {
          items: sec().requests.list({ userId, status }),
          pendingCount: sec().requests.pendingCount(),
        });
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/admin\/security\/requests\/([^/]+)\/decide$/,
      scope: "admin",
      handler: async ({ req, res, match, user }) => {
        const id = safeDecodeURIComponent(match[1]);
        if (id === null) return sendJson(res, 400, { error: "Malformed request id" });
        const body = await readJsonBody(req, 16_384);
        if (!body || typeof body !== "object") return sendJson(res, 400, { error: "Malformed request body" });
        const r = sec().requests.decide({
          id,
          action: body.action,
          version: body.version,
          adminId: user.id,
          note: body.note || "",
        });
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code, current: r.current });
        // If approved permanently ("allow_always"), append domain to user's security.network.domains
        if (body.action === "allow_always" && setUserSecurity) {
          const cur = sec().getUserSecurity(r.request.userId) || {};
          const net = normalizeNetworkPolicy(cur.network);
          const nextMode = net.mode === "none" ? "custom" : net.mode;
          const nextDomains = net.domains.includes(r.request.domain) ? net.domains : [...net.domains, r.request.domain];
          setUserSecurity(r.request.userId, { network: { mode: nextMode, domains: nextDomains } });
          sec().audit.record({
            userId: r.request.userId,
            userName: r.request.userName,
            kind: "policy",
            target: r.request.domain,
            result: "ok",
            reason: "настройки безопасности изменены (добавлен домен по запросу)",
            reasonCode: "netDomainGranted",
          });
        }
        sendJson(res, 200, { ok: true, request: r.request, grant: r.grant || null });
      },
    },
    {
      method: "GET",
      path: /^\/teleharness\/api\/admin\/security\/users\/([^/]+)\/network$/,
      scope: "admin",
      handler: ({ res, match }) => {
        const uid = safeDecodeURIComponent(match[1]);
        if (uid === null) return sendJson(res, 400, { error: "Malformed user id" });
        const u = getUser?.(uid);
        if (!u) return sendJson(res, 404, { error: "User not found" });
        const cur = sec().getUserSecurity(uid) || {};
        sendJson(res, 200, {
          userId: u.id,
          userName: u.name,
          network: normalizeNetworkPolicy(cur.network),
          grants: sec().requests.activeGrants(uid),
        });
      },
    },
    {
      method: "PUT",
      path: /^\/teleharness\/api\/admin\/security\/users\/([^/]+)\/network$/,
      scope: "admin",
      handler: async ({ req, res, match }) => {
        const uid = safeDecodeURIComponent(match[1]);
        if (uid === null) return sendJson(res, 400, { error: "Malformed user id" });
        const u = getUser?.(uid);
        if (!u) return sendJson(res, 404, { error: "User not found" });
        const body = await readJsonBody(req, 32_768);
        if (!body || typeof body !== "object") return sendJson(res, 400, { error: "Malformed request body" });
        if (!NETWORK_MODES.includes(body.mode)) {
          return sendJson(res, 400, { error: "Unsupported network mode" });
        }
        if (!Array.isArray(body.domains)) {
          return sendJson(res, 400, { error: "Expected an array of domains" });
        }
        const rawDomains = body.domains;
        const errors = [];
        const clean = [];
        const seen = new Set();
        for (const item of rawDomains) {
          const v = validateDomainPattern(item, { allowWildcard: true });
          if (!v.ok) {
            errors.push({ value: String(item ?? ""), code: v.code, error: v.error });
          } else if (!seen.has(v.normalized)) {
            seen.add(v.normalized);
            clean.push(v.normalized);
          }
        }
        if (errors.length > 0) {
          return sendJson(res, 400, { error: "Invalid domains list", fieldErrors: errors });
        }
        const nextNet = { mode: body.mode, domains: clean };
        setUserSecurity?.(uid, { network: nextNet });
        sec().audit.record({
          userId: uid,
          userName: u.name,
          kind: "policy",
          target: `network:${nextNet.mode}`,
          result: "ok",
          reason: `настройки безопасности изменены (${nextNet.mode}, доменов: ${clean.length})`,
          reasonCode: "netModeChanged",
          reasonParams: { mode: nextNet.mode, n: clean.length },
        });
        sendJson(res, 200, { ok: true, userId: uid, network: nextNet });
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/protected",
      scope: "admin",
      handler: ({ res }) => {
        sendJson(res, 200, sec().protectedConfig());
      },
    },
    {
      method: "PUT",
      path: "/teleharness/api/admin/security/protected",
      scope: "admin",
      handler: async ({ req, res, user }) => {
        const body = await readJsonBody(req, 32_768);
        if (!body || !Array.isArray(body.patterns)) return sendJson(res, 400, { error: "Expected an array of patterns" });
        const cfg = sec().saveProtected(body.patterns);
        sec().audit.record({
          userId: user.id,
          userName: user.name,
          kind: "policy",
          target: "protected_files",
          result: "ok",
          reason: `настройки безопасности изменены (шаблонов: ${cfg.patterns.length})`,
          reasonCode: "protectedChanged",
          reasonParams: { n: cfg.patterns.length },
        });
        sendJson(res, 200, cfg);
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/journal",
      scope: "admin",
      handler: ({ res, url }) => {
        const out = sec().audit.query({
          userId: url.searchParams.get("user") || null,
          chatId: url.searchParams.get("chat") || null,
          kind: url.searchParams.get("kind") || null,
          result: url.searchParams.get("result") || null,
          from: url.searchParams.get("from") || null,
          to: url.searchParams.get("to") || null,
          search: url.searchParams.get("q") || null,
          cursor: url.searchParams.get("cursor") || null,
          limit: url.searchParams.get("limit") || 100,
          includeCmd: true,
        });
        sendJson(res, 200, { ...out, health: sec().audit.health() });
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/journal/export",
      scope: "admin",
      handler: ({ res, url }) => {
        const out = sec().audit.exportJsonl({
          userId: url.searchParams.get("user") || null,
          chatId: url.searchParams.get("chat") || null,
          kind: url.searchParams.get("kind") || null,
          result: url.searchParams.get("result") || null,
          from: url.searchParams.get("from") || null,
          to: url.searchParams.get("to") || null,
          search: url.searchParams.get("q") || null,
        });
        if (!out.ok) return sendJson(res, out.status || 413, { error: out.error, code: out.code, count: out.count });
        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "content-disposition": 'attachment; filename="teleharness-security-journal.jsonl"',
          "cache-control": "no-store",
        });
        res.end(out.body);
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/codex-check",
      scope: "admin",
      handler: ({ res }) => {
        sendJson(res, 200, {
          check: sec().codexCheck.getStatus(),
          gate: sec().codexGateStatus(),
        });
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/admin/security/codex-check",
      scope: "admin",
      handler: async ({ res }) => {
        const r = await sec().codexCheck.runCheck();
        if (!r.ok) return sendJson(res, r.status || 409, { error: r.error, code: r.code });
        sendJson(res, 200, {
          check: r.result,
          gate: sec().codexGateStatus(r.result.version),
        });
      },
    },
    {
      method: "PUT",
      path: "/teleharness/api/admin/security/admin-sandbox",
      scope: "admin",
      handler: async ({ req, res, user }) => {
        const body = await readJsonBody(req, 4096);
        if (!body || typeof body.enabled !== "boolean") return sendJson(res, 400, { error: "Expected a boolean enabled" });
        setUserSecurity?.(user.id, { adminSandbox: body.enabled });
        sec().audit.record({
          userId: user.id,
          userName: user.name,
          kind: "policy",
          target: "admin_sandbox",
          result: "ok",
          reason: body.enabled ? "Мои чаты переведены в песочницу" : "Мои чаты переведены вне песочницы",
          reasonCode: body.enabled ? "adminSandboxOn" : "adminSandboxOff",
        });
        sendJson(res, 200, { ok: true, adminSandbox: body.enabled });
      },
    },

    // --- FEAT-22.2: Skill & MCP Security Firewall (строго admin-only -> 403 для тенантов) ---
    {
      method: "GET",
      path: "/teleharness/api/security/firewall",
      scope: "admin",
      handler: ({ res, url }) => {
        const f = fw();
        if (!f) return sendJson(res, 503, { error: "Security Firewall is not connected" });
        const force = url.searchParams.get("refresh") === "1";
        sendJson(res, 200, f.scan({ force }));
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/security/firewall/scan",
      scope: "admin",
      handler: ({ res, user }) => {
        const f = fw();
        if (!f) return sendJson(res, 503, { error: "Security Firewall is not connected" });
        sendJson(res, 200, f.scan({ force: true, actor: user }));
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/security/firewall/pin",
      scope: "admin",
      handler: async ({ req, res, user }) => {
        const f = fw();
        if (!f) return sendJson(res, 503, { error: "Security Firewall is not connected" });
        const body = await readJsonBody(req, 16_384);
        if (!body || typeof body !== "object") return sendJson(res, 400, { error: "Malformed request body" });
        if (body.scope === "clean") {
          const r = f.pinAllClean({ actor: user });
          return sendJson(res, 200, r);
        }
        const r = f.pinItem({
          kind: body.kind,
          id: body.id,
          acknowledgeCritical: body.acknowledgeCritical === true,
          actor: user,
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        sendJson(res, 200, r);
      },
    },
    {
      method: "DELETE",
      path: "/teleharness/api/security/firewall/pin",
      scope: "admin",
      handler: async ({ req, res, url, user }) => {
        const f = fw();
        if (!f) return sendJson(res, 503, { error: "Security Firewall is not connected" });
        let kind = url.searchParams.get("kind");
        let id = url.searchParams.get("id");
        if (!kind || !id) {
          const body = await readJsonBody(req, 4096).catch(() => null);
          if (body && typeof body === "object") {
            kind = kind || body.kind;
            id = id || body.id;
          }
        }
        const r = f.unpinItem({ kind, id, actor: user });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        sendJson(res, 200, r);
      },
    },
    {
      method: "PUT",
      path: "/teleharness/api/security/firewall/taint",
      scope: "admin",
      handler: async ({ req, res, user }) => {
        const f = fw();
        if (!f) return sendJson(res, 503, { error: "Security Firewall is not connected" });
        const body = await readJsonBody(req, 4096);
        if (!body || typeof body.enabled !== "boolean") {
          return sendJson(res, 400, { error: "Expected a boolean enabled" });
        }
        const r = f.setTaintPolicy(body.enabled, { actor: user });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        sendJson(res, 200, r);
      },
    },
  ];
}
