// FEAT-20.5: клиентский модуль безопасности портала (песочница, сеть, запросы,
// защищённые файлы, журнал, самопроверка, проверка Codex, SSE-сигналы).
import { signal } from "@preact/signals";
import { L, locale } from "./i18n.js";

const BASE = "/teleharness/api";

export const securityOverview = signal(null);
export const securityPendingRequestsCount = signal(0);
export const securityTick = signal(0);
export const securityLastAlert = signal(null);

export const NETWORK_MODE_LABELS = {
  get none() { return L("Disabled", "Отключена"); },
  get registries() { return L("Package registries & GitHub", "Реестры пакетов и GitHub"); },
  get custom() { return L("Allowlist only", "Только список"); },
  get internet() { return L("Internet", "Интернет"); },
};

export const NETWORK_MODE_HINTS = {
  get none() { return L("Commands run without network access.", "Команды выполняются без доступа к сети."); },
  get registries() { return L("npm, PyPI, and GitHub are allowed (plus added domains). All other addresses are blocked.", "Доступны npm, PyPI и GitHub (плюс добавленные домены). Остальные адреса заблокированы."); },
  get custom() { return L("Only domains from the list below are allowed.", "Доступны только домены из списка ниже."); },
  get internet() { return L("Internet access is open; internal addresses (127.0.0.1, local network, metadata) remain blocked.", "Доступ в интернет открыт; внутренние адреса (127.0.0.1, локальная сеть, метаданные) всё равно заблокированы."); },
};

export const EGRESS_REASON_LABELS = {
  get "not-in-list"() { return L("Domain is not in the allowlist", "Домен не входит в разрешённый список"); },
  get "mode-none"() { return L("Network is disabled for your account", "Сеть отключена для вашей учётной записи"); },
  get "internal-ip"() { return L("Internal and local addresses are always blocked", "Внутренние и локальные адреса всегда запрещены"); },
  get "bad-host"() { return L("Invalid host address", "Некорректный адрес хоста"); },
  get "dns-error"() { return L("Failed to resolve domain IP address", "Не удалось определить IP-адрес домена"); },
};

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function validateDomainClient(raw, { allowWildcard = true } = {}) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return { ok: false, error: L("Enter a domain, e.g. api.github.com", "Введите домен, например api.github.com") };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return { ok: false, error: L("Enter only the domain, without http:// or https://", "Укажите только домен, без http:// или https://") };
  if (s.includes("/") || s.includes("?") || s.includes("#") || s.includes("@") || /\s/.test(s)) {
    return { ok: false, error: L("Enter only the domain name, without path or spaces", "Укажите только имя домена, без пути и пробелов") };
  }
  if (s.includes(":")) return { ok: false, error: L("Do not include a port or IPv6 address", "Не указывайте порт или IPv6-адрес") };
  if (s === "*" || s === "*.*") return { ok: false, error: L('Wildcard "*" is not allowed — enter a specific domain', "Шаблон «*» запрещён — укажите конкретный домен") };
  let host = s;
  let wildcard = false;
  if (host.startsWith("*.")) {
    if (!allowWildcard) return { ok: false, error: L("Wildcard *. is not allowed in this field", "Подстановочный шаблон *. запрещён в этом поле") };
    wildcard = true;
    host = host.slice(2);
  } else if (host.includes("*")) {
    return { ok: false, error: L("Wildcard is only allowed in the form *.example.com", "Подстановка разрешена только в виде *.example.com") };
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, error: L("Local and internal hostnames are not allowed", "Локальные и внутренние имена запрещены") };
  }
  if (IPV4_RE.test(host)) return { ok: false, error: L("Enter a domain name, not an IP address", "Укажите доменное имя, а не IP-адрес") };
  const labels = host.split(".");
  if (labels.length < 2 || host.length > 253) return { ok: false, error: L("Invalid domain name", "Некорректное доменное имя") };
  for (const l of labels) {
    if (!DOMAIN_LABEL_RE.test(l)) return { ok: false, error: L("Only Latin letters, digits, hyphens, and dots are allowed", "Допустимы только латинские буквы, цифры, дефис и точки") };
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
      title: L(`Access to ${host} blocked`, `Доступ к ${host} заблокирован`),
      detail: EGRESS_REASON_LABELS[reason] || L("Request blocked by network policy.", "Запрос заблокирован политикой сети."),
    };
  }

  const sbxMatch = /teleharness-sandbox:\s*([a-z0-9_-]+)/i.exec(s);
  if (sbxMatch) {
    const code = sbxMatch[1].toLowerCase();
    if (code === "timeout") {
      return {
        kind: "sandbox_limit",
        code,
        title: L("Command timed out", "Команда остановлена по таймауту"),
        detail: L("Execution time expired — the sandbox container was stopped.", "Время выполнения истекло — контейнер песочницы остановлен."),
      };
    }
    return {
      kind: "sandbox_failed",
      code,
      title: L("Sandbox failed to start — command did not run", "Песочница не запустилась — команда не выполнена"),
      detail: L(`Code: ${code}. Command did not run on the server. Contact your administrator.`, `Код: ${code}. Команда не запускалась на сервере. Сообщите администратору.`),
    };
  }

  if (/teleharness-security:\s*codex_builtin_shell_attempted/i.test(s)) {
    return {
      kind: "codex_builtin_shell",
      title: L("Sandbox bypass attempt blocked", "Попытка обхода песочницы заблокирована"),
      detail: L("Built-in Codex shell is disabled; commands run only through the sandbox.", "Встроенный shell Codex отключён; команды выполняются только через песочницу."),
    };
  }

  if (/\.teleharness-pending|защищённый файл|protected memory/i.test(s)) {
    return {
      kind: "memory_pending",
      title: L("Protected file edit awaiting approval", "Правка защищённого файла ждёт решения"),
      detail: L("Open Settings → Security to review and apply or reject the change.", "Откройте «Настройки → Безопасность», чтобы просмотреть и применить или отклонить изменение."),
    };
  }

  // Known sandbox capability limits (best-effort explanation on command errors)
  const lower = s.toLowerCase();
  if (/cannot connect to the docker daemon|docker:\s*not found|docker\.sock/.test(lower)) {
    return { kind: "sandbox_limit", code: "docker", title: L("Sandbox limit: Docker", "Ограничение песочницы: Docker"), detail: L("Running containers inside the sandbox is disabled.", "Запуск контейнеров внутри песочницы отключён.") };
  }
  if (/sudo:\s*(not found|effective uid|a terminal is required|no new privileges)/.test(lower)) {
    return { kind: "sandbox_limit", code: "sudo", title: L("Sandbox limit: sudo", "Ограничение песочницы: sudo"), detail: L("Superuser privileges are not available in the sandbox.", "Права суперпользователя недоступны в песочнице.") };
  }
  if (/systemctl.*(not found|system has not been booted|failed to connect to bus)/.test(lower)) {
    return { kind: "sandbox_limit", code: "systemctl", title: L("Sandbox limit: systemd", "Ограничение песочницы: systemd"), detail: L("Managing server services is not available from the sandbox.", "Управление службами сервера недоступно из песочницы.") };
  }
  if (/apt-get|apt:\s*not found|could not open lock file \/var\/lib\/dpkg/.test(lower)) {
    return { kind: "sandbox_limit", code: "apt", title: L("Sandbox limit: system packages", "Ограничение песочницы: системные пакеты"), detail: L("Installing system packages is disabled. Use a local environment (.venv, node_modules).", "Установка системных пакетов отключена. Используйте локальное окружение (.venv, node_modules).") };
  }
  if (/playwright.*executable doesn't exist|chromium.*not found|failed to launch the browser/.test(lower)) {
    return { kind: "sandbox_limit", code: "browser", title: L("Sandbox limit: browser", "Ограничение песочницы: браузер"), detail: L("Local browser and Playwright are unavailable inside the container sandbox.", "Локальный браузер и Playwright недоступны внутри контейнерной песочницы.") };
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
    onNotice(L(`Edit to protected file ${props.relPath || ""} is awaiting approval in Settings → Security.`, `Правка защищённого файла ${props.relPath || ""} ждёт решения в «Настройки → Безопасность».`), 10_000);
  }
  return true;
}
