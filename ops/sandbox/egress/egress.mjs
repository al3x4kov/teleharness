#!/usr/bin/env node
// FEAT-20.5 / TASK-17.20: Zero-dependency HTTP/HTTPS CONNECT egress proxy for tenant sandboxes.
// Every outbound request must carry a valid command token (Proxy-Authorization Basic u:<token>
// or X-Teleharness-Egress-Token). Resolves DNS inside the proxy, rejects internal/private/metadata
// IPs post-resolution (anti-rebinding), and connects directly to the validated IP.
import http from "node:http";
import net from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { fileURLToPath } from "node:url";
import { evaluateHostPolicy, isInternalIp } from "../../../lib/security/network-policy.js";

const DEFAULT_CACHE_TTL_MS = 5_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const BLOCK_PREFIX = "teleharness-egress: blocked";

export function extractToken(headers) {
  const explicit = headers?.["x-teleharness-egress-token"];
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  const pa = headers?.["proxy-authorization"];
  if (typeof pa === "string") {
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(pa.trim());
    if (m) {
      const decoded = Buffer.from(m[1], "base64").toString("utf8");
      const idx = decoded.indexOf(":");
      const tok = idx >= 0 ? decoded.slice(idx + 1) : decoded;
      if (tok.trim()) return tok.trim();
    }
  }
  return null;
}

export function parseConnectTarget(target) {
  const s = String(target ?? "").trim();
  if (!s) return null;
  // IPv6 bracketed `[::1]:443`
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end < 0) return null;
    const host = s.slice(1, end);
    const rest = s.slice(end + 1);
    const port = rest.startsWith(":") ? Number(rest.slice(1)) : 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  const idx = s.lastIndexOf(":");
  if (idx < 0) return { host: s, port: 443 };
  const host = s.slice(0, idx);
  const port = Number(s.slice(idx + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

export function formatBlockLine(reason, host) {
  return `${BLOCK_PREFIX} ${reason} ${host || "-"}`;
}

function defaultPolicyFetcher(portalUrl, secret) {
  const base = String(portalUrl).replace(/\/+$/, "");
  return async (token) => {
    const res = await fetch(`${base}/internal/egress/${encodeURIComponent(token)}`, {
      method: "GET",
      headers: secret ? { "x-teleharness-egress-secret": secret } : {},
      signal: AbortSignal.timeout(4000),
    });
    if (res.status === 404 || res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new Error(`policy_http_${res.status}`);
    return res.json();
  };
}

function defaultEventReporter(portalUrl, secret) {
  const base = String(portalUrl).replace(/\/+$/, "");
  return (ev) => {
    fetch(`${base}/internal/egress/event`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { "x-teleharness-egress-secret": secret } : {}),
      },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  };
}

export function createEgressProxy({
  portalUrl = process.env.TELEHARNESS_PORTAL_INTERNAL_URL || "http://127.0.0.1:4190",
  secret = process.env.TELEHARNESS_EGRESS_SECRET || "",
  fetchPolicy = null,
  reportEvent = null,
  lookup = (host) => dnsLookup(host, { all: true, verbatim: true }),
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const getPolicy = fetchPolicy || defaultPolicyFetcher(portalUrl, secret);
  const emitEvent = reportEvent || defaultEventReporter(portalUrl, secret);
  const policyCache = new Map(); // token -> { policy, expiresAt }

  async function resolvePolicy(token) {
    if (!token) return null;
    const t = now();
    const cached = policyCache.get(token);
    if (cached && cached.expiresAt > t) return cached.policy;
    try {
      const pol = await getPolicy(token);
      if (!pol) {
        policyCache.delete(token);
        return null;
      }
      policyCache.set(token, { policy: pol, expiresAt: t + cacheTtlMs });
      if (policyCache.size > 4096) {
        for (const [k, v] of policyCache) {
          if (v.expiresAt <= t) policyCache.delete(k);
        }
      }
      return pol;
    } catch {
      return null;
    }
  }

  async function authorizeAndResolve(token, rawHost, port) {
    if (!token) {
      return { ok: false, status: 407, reason: "missing-token", host: rawHost };
    }
    const policy = await resolvePolicy(token);
    if (!policy) {
      return { ok: false, status: 407, reason: "invalid-token", host: rawHost };
    }
    const check = evaluateHostPolicy(rawHost, policy);
    if (!check.allowed) {
      emitEvent({
        kind: "network",
        result: "blocked",
        reason: check.reason,
        host: check.host || rawHost,
        port,
        userId: policy.userId,
        userName: policy.userName ?? null,
        chatId: policy.chatId ?? null,
        engine: policy.engine ?? null,
        at: now(),
      });
      return { ok: false, status: 403, reason: check.reason, host: check.host || rawHost, policy };
    }

    // DNS resolution inside proxy + post-resolution internal-IP guard (anti-rebinding)
    let records;
    try {
      records = await lookup(check.host);
    } catch {
      emitEvent({
        kind: "network",
        result: "blocked",
        reason: "dns-failed",
        host: check.host,
        port,
        userId: policy.userId,
        userName: policy.userName ?? null,
        chatId: policy.chatId ?? null,
        engine: policy.engine ?? null,
        at: now(),
      });
      return { ok: false, status: 502, reason: "dns-failed", host: check.host, policy };
    }
    const list = Array.isArray(records) ? records : [records];
    const addrs = list.map((r) => (typeof r === "string" ? { address: r, family: net.isIP(r) } : r)).filter((r) => r && r.address);
    if (addrs.length === 0) {
      return { ok: false, status: 502, reason: "dns-failed", host: check.host, policy };
    }
    for (const r of addrs) {
      if (isInternalIp(r.address)) {
        emitEvent({
          kind: "network",
          result: "blocked",
          reason: "internal",
          host: check.host,
          resolvedIp: r.address,
          port,
          userId: policy.userId,
          userName: policy.userName ?? null,
          chatId: policy.chatId ?? null,
          engine: policy.engine ?? null,
          at: now(),
        });
        return { ok: false, status: 403, reason: "internal", host: check.host, policy };
      }
    }

    emitEvent({
      kind: "network",
      result: "allowed",
      reason: "allowed",
      host: check.host,
      port,
      userId: policy.userId,
      userName: policy.userName ?? null,
      chatId: policy.chatId ?? null,
      engine: policy.engine ?? null,
      at: now(),
    });
    // Prefer IPv4 if available to avoid unreachable IPv6 in container setups
    const chosen = addrs.find((a) => a.family === 4) || addrs[0];
    return { ok: true, host: check.host, address: chosen.address, family: chosen.family, port, policy };
  }

  const server = http.createServer(async (req, res) => {
    // Health endpoint for systemd/monitoring on direct non-proxy request
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "teleharness-egress" }));
      return;
    }
    let parsed;
    try {
      parsed = new URL(req.url);
    } catch {
      const msg = formatBlockLine("invalid-url", "");
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8", "x-teleharness-egress": msg });
      res.end(msg + "\n");
      return;
    }
    if (parsed.protocol !== "http:") {
      const msg = formatBlockLine("unsupported-protocol", parsed.hostname);
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8", "x-teleharness-egress": msg });
      res.end(msg + "\n");
      return;
    }
    const port = parsed.port ? Number(parsed.port) : 80;
    const token = extractToken(req.headers);
    const auth = await authorizeAndResolve(token, parsed.hostname, port);
    if (!auth.ok) {
      const msg = formatBlockLine(auth.reason, auth.host);
      const headers = { "content-type": "text/plain; charset=utf-8", "x-teleharness-egress": msg };
      if (auth.status === 407) headers["proxy-authenticate"] = 'Basic realm="teleharness-egress"';
      res.writeHead(auth.status, headers);
      res.end(msg + "\n");
      return;
    }

    const fwdHeaders = { ...req.headers };
    delete fwdHeaders["proxy-authorization"];
    delete fwdHeaders["proxy-connection"];
    delete fwdHeaders["x-teleharness-egress-token"];
    fwdHeaders.host = parsed.host;

    const upReq = http.request({
      host: auth.address,
      port: auth.port,
      family: auth.family || undefined,
      method: req.method,
      path: `${parsed.pathname}${parsed.search}`,
      headers: fwdHeaders,
      timeout: connectTimeoutMs,
    }, (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    });
    upReq.on("timeout", () => {
      upReq.destroy(new Error("upstream_timeout"));
    });
    upReq.on("error", () => {
      if (!res.headersSent) {
        const msg = formatBlockLine("upstream-error", auth.host);
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "x-teleharness-egress": msg });
        res.end(msg + "\n");
      } else {
        res.destroy();
      }
    });
    req.pipe(upReq);
  });

  server.on("clientError", (_err, sock) => {
    try { sock.destroy(); } catch {}
  });

  server.on("connect", async (req, clientSocket, head) => {
    let upstream = null;
    clientSocket.on("error", () => {
      try { upstream?.destroy(); } catch {}
      try { clientSocket.destroy(); } catch {}
    });
    const target = parseConnectTarget(req.url);
    if (!target) {
      const msg = formatBlockLine("invalid-target", String(req.url || ""));
      clientSocket.end(`HTTP/1.1 400 Bad Request\r\nX-Teleharness-Egress: ${msg}\r\nConnection: close\r\n\r\n${msg}\n`);
      return;
    }
    const token = extractToken(req.headers);
    const auth = await authorizeAndResolve(token, target.host, target.port);
    if (!auth.ok) {
      const msg = formatBlockLine(auth.reason, auth.host);
      const statusText = auth.status === 407 ? "Proxy Authentication Required" : auth.status === 502 ? "Bad Gateway" : "Forbidden";
      const extra = auth.status === 407 ? 'Proxy-Authenticate: Basic realm="teleharness-egress"\r\n' : "";
      clientSocket.end(`HTTP/1.1 ${auth.status} ${statusText}\r\n${extra}X-Teleharness-Egress: ${msg}\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${msg}\n`);
      return;
    }

    upstream = net.connect({
      host: auth.address,
      port: auth.port,
      family: auth.family || undefined,
    });
    upstream.setTimeout(connectTimeoutMs);
    let established = false;

    upstream.on("connect", () => {
      established = true;
      upstream.setTimeout(0);
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("timeout", () => {
      upstream.destroy();
      if (!established && !clientSocket.destroyed) {
        const msg = formatBlockLine("upstream-timeout", auth.host);
        clientSocket.end(`HTTP/1.1 504 Gateway Timeout\r\nX-Teleharness-Egress: ${msg}\r\nConnection: close\r\n\r\n${msg}\n`);
      }
    });
    upstream.on("error", () => {
      if (!established && !clientSocket.destroyed) {
        const msg = formatBlockLine("upstream-error", auth.host);
        clientSocket.end(`HTTP/1.1 502 Bad Gateway\r\nX-Teleharness-Egress: ${msg}\r\nConnection: close\r\n\r\n${msg}\n`);
      } else {
        clientSocket.destroy();
      }
    });

    clientSocket.on("close", () => upstream.destroy());
  });

  function clearCache() {
    policyCache.clear();
  }

  return { server, clearCache };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const host = process.env.TELEHARNESS_EGRESS_HOST || "127.0.0.1";
  const port = Number(process.env.TELEHARNESS_EGRESS_PORT || 3128);
  const { server } = createEgressProxy();
  server.listen(port, host, () => {
    process.stdout.write(`[teleharness-egress] listening on http://${host}:${port}\n`);
  });
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
}
