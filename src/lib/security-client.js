// FEAT-20.5: клиентский модуль безопасности портала (песочница, сеть, запросы,
// защищённые файлы, журнал, самопроверка, проверка Codex, SSE-сигналы).
import { signal } from "@preact/signals";
import { t } from "./i18n.js";

const BASE = "/teleharness/api";

export const securityOverview = signal(null);
export const securityPendingRequestsCount = signal(0);
export const securityTick = signal(0);
export const securityLastAlert = signal(null);

export const NETWORK_MODE_LABELS = {
  get none() { return t("secClient.netMode.none"); },
  get registries() { return t("secClient.netMode.registries"); },
  get custom() { return t("secClient.netMode.custom"); },
  get internet() { return t("secClient.netMode.internet"); },
};

export const NETWORK_MODE_HINTS = {
  get none() { return t("secClient.netHint.none"); },
  get registries() { return t("secClient.netHint.registries"); },
  get custom() { return t("secClient.netHint.custom"); },
  get internet() { return t("secClient.netHint.internet"); },
};

export const EGRESS_REASON_LABELS = {
  get "not-in-list"() { return t("secClient.egress.notInList"); },
  get "mode-none"() { return t("secClient.egress.modeNone"); },
  get "internal-ip"() { return t("secClient.egress.internalIp"); },
  get "bad-host"() { return t("secClient.egress.badHost"); },
  get "dns-error"() { return t("secClient.egress.dnsError"); },
};

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.jp", "ne.jp", "or.jp",
  "com.br", "com.cn", "com.tr", "com.ua", "com.ru", "org.ru", "net.ru", "msk.ru", "spb.ru", "co.nz", "co.in",
]);

export function validateDomainClient(raw, { allowWildcard = true } = {}) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return { ok: false, error: t("secClient.domain.empty") };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return { ok: false, error: t("secClient.domain.scheme") };
  if (s.includes("/") || s.includes("?") || s.includes("#") || s.includes("@") || /\s/.test(s)) {
    return { ok: false, error: t("secClient.domain.pathOrSpaces") };
  }
  if (s.includes(":")) return { ok: false, error: t("secClient.domain.portOrIpv6") };
  if (s === "*" || s === "*.*" || s === "*.") return { ok: false, error: t("secClient.domain.starAll") };
  let host = s;
  let wildcard = false;
  if (host.startsWith("*.")) {
    if (!allowWildcard) return { ok: false, error: t("secClient.domain.wildcardForbidden") };
    wildcard = true;
    host = host.slice(2);
  }
  if (host.includes("*")) {
    return { ok: false, error: t("secClient.domain.wildcardFormat") };
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, error: t("secClient.domain.local") };
  }
  if (IPV4_RE.test(host)) return { ok: false, error: t("secClient.domain.ipv4") };
  const labels = host.split(".");
  if (labels.length < 2 || host.length > 253) return { ok: false, error: t("secClient.domain.invalid") };
  if (/^\d+$/.test(labels[labels.length - 1])) return { ok: false, error: t("secClient.domain.ipv4") };
  if (wildcard && labels.length === 2 && MULTI_PART_TLDS.has(host)) {
    return { ok: false, error: t("secClient.domain.starAll") };
  }
  for (const l of labels) {
    if (!DOMAIN_LABEL_RE.test(l)) return { ok: false, error: t("secClient.domain.chars") };
  }
  return { ok: true, normalized: wildcard ? `*.${host}` : host };
}

export function parseSecurityToolOutput(text) {
  const s = String(text ?? "");
  if (!s) return null;

  const egressMatch = /teleharness-egress:\s*blocked\s+([a-z0-9-]+)\s+([^\s\r\n]+)/i.exec(s);
  if (egressMatch) {
    const reason = egressMatch[1].toLowerCase();
    const host = egressMatch[2];
    const requestable = reason === "not-in-list" || reason === "mode-none";
    return {
      kind: "egress_blocked",
      reason,
      host,
      requestable,
      title: t("secClient.parse.egressTitle", { host }),
      detail: EGRESS_REASON_LABELS[reason] || t("secClient.parse.egressDefault"),
    };
  }

  const sbxMatch = /teleharness-sandbox:\s*([a-z0-9_-]+)/i.exec(s);
  if (sbxMatch) {
    const code = sbxMatch[1].toLowerCase();
    if (code === "timeout") {
      return {
        kind: "sandbox_limit",
        code,
        title: t("secClient.parse.timeoutTitle"),
        detail: t("secClient.parse.timeoutDetail"),
      };
    }
    return {
      kind: "sandbox_failed",
      code,
      title: t("secClient.parse.sandboxFailedTitle"),
      detail: t("secClient.parse.sandboxFailedDetail", { code }),
    };
  }

  if (/teleharness-security:\s*codex_builtin_shell_attempted/i.test(s)) {
    return {
      kind: "codex_builtin_shell",
      title: t("secClient.parse.codexShellTitle"),
      detail: t("secClient.parse.codexShellDetail"),
    };
  }

  if (/\.teleharness-pending|защищённый файл|protected memory/i.test(s)) {
    return {
      kind: "memory_pending",
      title: t("secClient.parse.memoryPendingTitle"),
      detail: t("secClient.parse.memoryPendingDetail"),
    };
  }

  // Known sandbox capability limits (best-effort explanation on command errors)
  const lower = s.toLowerCase();
  if (/cannot connect to the docker daemon|docker:\s*not found|docker\.sock/.test(lower)) {
    return { kind: "sandbox_limit", code: "docker", title: t("secClient.limit.dockerTitle"), detail: t("secClient.limit.dockerDetail") };
  }
  if (/sudo:\s*(not found|effective uid|a terminal is required|no new privileges)/.test(lower)) {
    return { kind: "sandbox_limit", code: "sudo", title: t("secClient.limit.sudoTitle"), detail: t("secClient.limit.sudoDetail") };
  }
  if (/systemctl.*(not found|system has not been booted|failed to connect to bus)/.test(lower)) {
    return { kind: "sandbox_limit", code: "systemctl", title: t("secClient.limit.systemdTitle"), detail: t("secClient.limit.systemdDetail") };
  }
  if (/apt-get|apt:\s*not found|could not open lock file \/var\/lib\/dpkg/.test(lower)) {
    return { kind: "sandbox_limit", code: "apt", title: t("secClient.limit.aptTitle"), detail: t("secClient.limit.aptDetail") };
  }
  if (/playwright.*executable doesn't exist|chromium.*not found|failed to launch the browser/.test(lower)) {
    return { kind: "sandbox_limit", code: "browser", title: t("secClient.limit.browserTitle"), detail: t("secClient.limit.browserDetail") };
  }
  return null;
}

async function reqJson(method, path, body, { signal: abortSignal } = {}) {
  const res = await fetch(BASE + path, {
    method,
    signal: abortSignal,
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

export async function fetchSecurityOverview({ admin = false, signal: abortSignal } = {}) {
  const data = await reqJson("GET", admin ? "/admin/security/overview" : "/security/overview", undefined, { signal: abortSignal });
  securityOverview.value = data;
  if (admin && typeof data?.pendingRequestsCount === "number") {
    securityPendingRequestsCount.value = data.pendingRequestsCount;
  }
  return data;
}

export async function refreshPendingRequestsCount() {
  try {
    const data = await reqJson("GET", "/admin/security/requests?status=pending");
    if (typeof data?.pendingCount === "number") {
      securityPendingRequestsCount.value = data.pendingCount;
    } else if (Array.isArray(data?.items)) {
      securityPendingRequestsCount.value = data.items.length;
    }
    return securityPendingRequestsCount.value;
  } catch {
    return securityPendingRequestsCount.value;
  }
}

export async function createDomainRequest({ domain, reason = "", chatId = null }) {
  return reqJson("POST", "/security/requests", { domain, reason, chatId });
}

export async function fetchAdminRequests({ status = "", user = "" } = {}) {
  const qs = new URLSearchParams();
  if (status) qs.set("status", status);
  if (user) qs.set("user", user);
  const q = qs.toString() ? `?${qs}` : "";
  const data = await reqJson("GET", `/admin/security/requests${q}`);
  if (typeof data?.pendingCount === "number") {
    securityPendingRequestsCount.value = data.pendingCount;
  }
  return data;
}

export async function decideAdminRequest(id, { action, version }) {
  const data = await reqJson("POST", `/admin/security/requests/${encodeURIComponent(id)}/decide`, { action, version });
  await refreshPendingRequestsCount();
  return data;
}

export async function fetchUserNetwork(userId) {
  return reqJson("GET", `/admin/security/users/${encodeURIComponent(userId)}/network`);
}

export async function saveUserNetwork(userId, { mode, domains }) {
  return reqJson("PUT", `/admin/security/users/${encodeURIComponent(userId)}/network`, { mode, domains });
}

export async function fetchProtectedFiles() {
  return reqJson("GET", "/admin/security/protected");
}

export async function saveProtectedFiles(patterns) {
  return reqJson("PUT", "/admin/security/protected", { patterns });
}

export async function fetchPendingChanges({ status = "pending" } = {}) {
  return reqJson("GET", `/security/pending?status=${encodeURIComponent(status)}`);
}

export async function applyPendingChange(id) {
  return reqJson("POST", `/security/pending/${encodeURIComponent(id)}/apply`, {});
}

export async function rejectPendingChange(id) {
  return reqJson("POST", `/security/pending/${encodeURIComponent(id)}/reject`, {});
}

export async function fetchSecurityJournal({ admin = false, user = "", chat = "", kind = "", result = "", from = "", to = "", q = "", cursor = "", limit = 100 } = {}) {
  const qs = new URLSearchParams();
  if (admin && user) qs.set("user", user);
  if (chat) qs.set("chat", chat);
  if (kind) qs.set("kind", kind);
  if (result) qs.set("result", result);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  if (q) qs.set("q", q);
  if (cursor) qs.set("cursor", cursor);
  if (limit) qs.set("limit", String(limit));
  const path = admin ? "/admin/security/journal" : "/security/journal";
  return reqJson("GET", `${path}?${qs.toString()}`);
}

export function exportSecurityJournalUrl({ user = "", chat = "", kind = "", result = "", from = "", to = "", q = "" } = {}) {
  const qs = new URLSearchParams();
  if (user) qs.set("user", user);
  if (chat) qs.set("chat", chat);
  if (kind) qs.set("kind", kind);
  if (result) qs.set("result", result);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  if (q) qs.set("q", q);
  const s = qs.toString();
  return `${BASE}/admin/security/journal/export${s ? `?${s}` : ""}`;
}

export async function fetchSelftest() {
  return reqJson("GET", "/admin/security/selftest");
}

export async function runSelftest() {
  return reqJson("POST", "/admin/security/selftest", {});
}

export async function fetchCodexCheck() {
  return reqJson("GET", "/admin/security/codex-check");
}

export async function runCodexCheck() {
  return reqJson("POST", "/admin/security/codex-check", {});
}

export async function setAdminSandbox(enabled) {
  return reqJson("PUT", "/admin/security/admin-sandbox", { enabled: Boolean(enabled) });
}

export function onSecurityEvent(type, props = {}, { onNotice } = {}) {
  if (typeof type !== "string" || !type.startsWith("teleharness.security.")) return false;
  securityTick.value += 1;
  if (type === "teleharness.security.request") {
    if (typeof props.pendingCount === "number") {
      securityPendingRequestsCount.value = props.pendingCount;
    } else if (props.action === "created") {
      securityPendingRequestsCount.value += 1;
    } else if (props.action === "decided") {
      securityPendingRequestsCount.value = Math.max(0, securityPendingRequestsCount.value - 1);
    }
  }
  if (type === "teleharness.security.alert") {
    securityLastAlert.value = { ...props, receivedAt: Date.now() };
    if (props.message && typeof onNotice === "function") onNotice(props.message, 10_000);
  }
  if (type === "teleharness.security.pending" && props.action === "staged" && typeof onNotice === "function") {
    onNotice(t("secClient.pendingStaged", { relPath: props.relPath || "" }), 10_000);
  }
  return true;
}
