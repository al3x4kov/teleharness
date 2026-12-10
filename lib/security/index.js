// FEAT-20.5: Unified Teleharness Security Manager facade.
// Coordinates sandbox engine, egress tokens, exception requests, protected memory guard,
// pending changes, audit journal, selftest, Codex gate, healthz summary, and SSE alerts.
import { readFileSync } from "node:fs";
import { SANDBOX_ERRORS, createSandboxEngine, sandboxErrorInfo } from "./sandbox.js";
import { createEgressTokenStore } from "./egress-tokens.js";
import { createEgressProxy } from "../../ops/sandbox/egress/egress.mjs";
import { createRequestStore } from "./requests.js";
import { createPendingStore } from "./pending-changes.js";
import { createAuditJournal } from "./audit.js";
import { createSelftestRunner } from "./selftest.js";
import { createCodexChecker } from "./codex-check.js";
import { canEnableCodexForTenant } from "./gates.js";
import { loadProtectedConfig, saveProtectedConfig } from "./memory-guard.js";
import {
  DEFAULT_NETWORK_MODE,
  REGISTRIES_DOMAINS,
  defaultNetworkPolicy,
  normalizeNetworkPolicy,
} from "./network-policy.js";

const ALERT_THROTTLE_MS = 15 * 60 * 1000; // <= 1 admin alert per 15 min per failure code
const SLOW_SANDBOX_MS = 3000;

function readEgressEnvSecret() {
  if (process.env.TELEHARNESS_EGRESS_SECRET) return process.env.TELEHARNESS_EGRESS_SECRET.trim();
  try {
    const raw = readFileSync("/etc/teleharness/egress.env", "utf8");
    const m = /^TELEHARNESS_EGRESS_SECRET=(.+)$/m.exec(raw);
    if (m) return m[1].trim().replace(/^["']|["']$/g, "");
  } catch {}
  return null;
}

export function createSecurityManager({
  dataDir = null,
  tenantHome = null,
  platform = process.platform,
  egressSecret = readEgressEnvSecret(),
  embeddedEgress = platform === "darwin",
  egressListenPort = 0,
  sandboxEngine = null,
  getUser = () => null,
  listUsers = () => [],
  getUserSecurity = () => ({ network: defaultNetworkPolicy(), adminSandbox: false }),
  setUserSecurity = null,
  broadcastToUser = () => {},
  broadcastToAdmins = () => {},
  now = () => Date.now(),
} = {}) {
  let egressServer = null;
  let localEgressUrl = null;
  let egressStartPromise = null;

  const engine = sandboxEngine || createSandboxEngine({
    platform,
    egressProxyUrl: () => localEgressUrl || process.env.TELEHARNESS_MACOS_EGRESS_PROXY || null,
  });
  const egressTokens = createEgressTokenStore({ secret: egressSecret || undefined, now });
  const audit = createAuditJournal({ dataDir, now });
  const alertThrottle = new Map(); // code -> lastNotifiedAt
  let lastSandboxError = null;
  let lastProbeOkAt = null;
  let latencySamples = [];

  function emitUserEvent(userId, type, properties) {
    if (!userId) return;
    try {
      broadcastToUser(String(userId), JSON.stringify({ type, properties }));
    } catch {}
  }

  function emitAdminEvent(type, properties) {
    try {
      broadcastToAdmins(JSON.stringify({ type, properties }));
    } catch {}
  }

  function recordLatency(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return;
    latencySamples.push(ms);
    if (latencySamples.length > 50) latencySamples.shift();
  }

  function avgLatencyMs() {
    if (latencySamples.length === 0) return selftest.getLast()?.latencyMs ?? null;
    return Math.round(latencySamples.reduce((a, b) => a + b, 0) / latencySamples.length);
  }

  function notifyAdminFailure(code, detail = "") {
    const info = sandboxErrorInfo(code);
    lastSandboxError = { code: info.code, at: now(), detail: detail || info.adminHint };
    audit.record({
      userId: "_system",
      kind: "sandbox_error",
      target: info.code,
      result: "error",
      reason: detail || info.adminHint,
    });
    const last = alertThrottle.get(info.code) || 0;
    if (now() - last >= ALERT_THROTTLE_MS) {
      alertThrottle.set(info.code, now());
      emitAdminEvent("teleharness.security.alert", {
        code: info.code,
        message: info.adminHint,
        at: now(),
      });
      return true;
    }
    return false;
  }

  async function ensureEgressProxy() {
    if (!embeddedEgress) return null;
    if (localEgressUrl) return localEgressUrl;
    if (egressStartPromise) return egressStartPromise;
    egressStartPromise = new Promise((resolve, reject) => {
      const { server } = createEgressProxy({
        fetchPolicy: (token) => egressTokens.resolve(token),
        reportEvent: (ev) => handleEgressEvent(ev),
        now,
      });
      const onErr = (err) => {
        egressStartPromise = null;
        reject(err);
      };
      server.once("error", onErr);
      server.listen(egressListenPort ?? 0, "127.0.0.1", () => {
        server.off("error", onErr);
        server.unref();
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : null;
        if (!port) {
          egressStartPromise = null;
          try { server.close(); } catch {}
          reject(new Error("egress_listen_failed"));
          return;
        }
        egressServer = server;
        localEgressUrl = `http://127.0.0.1:${port}`;
        process.env.TELEHARNESS_MACOS_EGRESS_PROXY = localEgressUrl;
        resolve(localEgressUrl);
      });
    });
    return egressStartPromise;
  }

  function close() {
    const prevUrl = localEgressUrl;
    localEgressUrl = null;
    egressStartPromise = null;
    if (prevUrl && process.env.TELEHARNESS_MACOS_EGRESS_PROXY === prevUrl) {
      delete process.env.TELEHARNESS_MACOS_EGRESS_PROXY;
    }
    if (egressServer) {
      const srv = egressServer;
      egressServer = null;
      try { srv.close(); } catch {}
    }
  }

  function classifyBaseFailure(runProbe) {
    if (engine.name === "none") return "no_engine";
    const rawDetail = String(runProbe?.detail || "").trim().toLowerCase();
    if (rawDetail && SANDBOX_ERRORS[rawDetail]) return rawDetail;
    return "engine_broken";
  }

  function selftestBaseFailure(st) {
    if (!st || !st.ranAt || st.ok) return null;
    const runProbe = Array.isArray(st.probes) ? st.probes.find((p) => p.id === "run") : null;
    if (!runProbe || runProbe.ok) return null;
    if (lastProbeOkAt !== null && lastProbeOkAt >= st.ranAt) return null;
    return classifyBaseFailure(runProbe);
  }

  const requests = createRequestStore({
    dataDir,
    now,
    onEvent(type, req, grant) {
      audit.record({
        userId: req.userId,
        userName: req.userName,
        chatId: req.chatId,
        kind: "request",
        target: req.domain,
        result: type === "created" ? "pending" : req.status,
        reason: type === "created" ? req.reason : `${req.decision || req.status}${req.note ? `: ${req.note}` : ""}`,
      });
      const payload = { action: type, request: req, grant: grant || null, pendingCount: requests.pendingCount() };
      emitUserEvent(req.userId, "teleharness.security.request", payload);
      emitAdminEvent("teleharness.security.request", payload);
    },
  });

  const pending = createPendingStore({
    dataDir,
    now,
    onEvent(type, rec) {
      audit.record({
        userId: rec.userId,
        chatId: rec.chatId,
        kind: "memory_file",
        target: rec.relPath,
        result: type === "staged" ? "pending" : type,
        reason: rec.pattern ? `правило ${rec.pattern}` : null,
        reasonCode: rec.pattern ? "memoryRule" : undefined,
        reasonParams: rec.pattern ? { pattern: rec.pattern } : undefined,
      });
      emitUserEvent(rec.userId, "teleharness.security.pending", { action: type, change: rec });
      emitAdminEvent("teleharness.security.pending", { action: type, change: rec });
    },
  });

  const selftest = createSelftestRunner({
    engine,
    dataDir,
    tenantHome,
    egressTokens,
    ensureEgressProxy: embeddedEgress ? ensureEgressProxy : null,
    now,
    onEvent(result) {
      if (result.latencyMs != null) recordLatency(result.latencyMs);
      const runProbe = Array.isArray(result.probes) ? result.probes.find((p) => p.id === "run") : null;
      if (result.ok) {
        lastSandboxError = null;
        lastProbeOkAt = result.ranAt || now();
      } else if (runProbe && !runProbe.ok) {
        const code = classifyBaseFailure(runProbe);
        lastSandboxError = {
          code,
          at: result.ranAt || now(),
          detail: runProbe.detail || sandboxErrorInfo(code).adminHint,
        };
      } else if (runProbe?.ok && lastSandboxError?.code === "engine_broken") {
        lastSandboxError = null;
      }
      audit.record({
        userId: "_system",
        kind: "selftest",
        target: result.engine,
        result: result.ok ? "ok" : "error",
        reason: `${result.passed}/${result.total} проб (${result.durationMs} мс)`,
        reasonCode: "selftestSummary",
        reasonParams: { passed: result.passed, total: result.total, ms: result.durationMs },
      });
      emitAdminEvent("teleharness.security.selftest", result);
    },
  });

  const CODEX_REASON_CODES = {
    ok: "codexGateShellOff",
    codex_shell_not_disabled: "codexGateShellOn",
    mcp_shell_not_registered: "codexGateMcpMissing",
    codex_not_installed: "codexNotInstalled",
    mcp_shell_missing: "codexMcpScriptMissing",
  };
  const codexCheck = createCodexChecker({
    dataDir,
    now,
    onEvent(type, status) {
      audit.record({
        userId: "_system",
        kind: "codex_gate",
        target: status.version || "codex",
        result: status.ok ? "ok" : "blocked",
        reason: status.reason || type,
        reasonCode: CODEX_REASON_CODES[status.code] || undefined,
      });
      emitAdminEvent("teleharness.security.codex_check", status);
    },
  });

  function handleEgressEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    audit.record({
      userId: ev.userId || "_system",
      userName: ev.userName || null,
      chatId: ev.chatId || null,
      engine: ev.engine || null,
      kind: "network",
      target: ev.host || null,
      result: ev.result === "allowed" ? "allowed" : "blocked",
      reason: ev.reason || null,
      at: ev.at || now(),
    });
    if (ev.result === "blocked" && ev.userId && ev.userId !== "_selftest") {
      emitUserEvent(ev.userId, "teleharness.security.blocked", {
        chatId: ev.chatId || null,
        host: ev.host || "",
        reason: ev.reason || "not-in-list",
        canRequest: ev.reason !== "internal" && ev.reason !== "ip-literal",
        at: ev.at || now(),
      });
    }
  }

  function issueCommandEgress({ userId, userName = null, chatId = null, engineName = null } = {}) {
    const sec = getUserSecurity(userId) || {};
    const policy = normalizeNetworkPolicy(sec.network);
    const grants = requests.activeGrants(userId, chatId);
    if (policy.mode === "none" && grants.length === 0) {
      return { network: "none", egressToken: null };
    }
    if (embeddedEgress && !localEgressUrl) {
      ensureEgressProxy().catch(() => {});
    }
    const rec = egressTokens.issue({
      userId,
      userName,
      chatId,
      engine: engineName,
      policy,
      grants,
    });
    return { network: "proxy", egressToken: rec.token };
  }

  async function probeSandbox(opts = {}) {
    if (embeddedEgress && !localEgressUrl) {
      ensureEgressProxy().catch(() => {});
    }
    if (typeof engine.probe !== "function") {
      return { ok: engine.name !== "none", engine: engine.name };
    }
    const res = await engine.probe(opts);
    if (res?.latencyMs != null) recordLatency(res.latencyMs);
    if (res?.ok) {
      lastSandboxError = null;
      lastProbeOkAt = now();
    } else {
      const code = res?.code || (engine.name === "none" ? "no_engine" : "engine_broken");
      lastSandboxError = {
        code,
        at: now(),
        detail: res?.detail || res?.adminHint || sandboxErrorInfo(code).adminHint,
      };
    }
    return res;
  }

  function codexGateStatus(currentCodexVersion = null) {
    return canEnableCodexForTenant({
      platform,
      selftest: selftest.getLast(),
      codexCheck: codexCheck.getStatus(),
      currentCodexVersion,
      now,
    });
  }

  function healthSummary() {
    const st = selftest.getLast();
    const avg = avgLatencyMs();
    const stErr = selftestBaseFailure(st);
    const errCode = lastSandboxError?.code ?? (engine.name === "none" ? "no_engine" : stErr);
    const ok = engine.name !== "none" && !errCode;
    return {
      sandbox: {
        ok,
        engine: engine.name,
        latencyMs: avg,
        slow: avg !== null && avg > SLOW_SANDBOX_MS,
        selftestOk: Boolean(st?.ok),
        selftestAt: st?.ranAt ?? null,
        error: errCode,
      },
      audit: audit.health(),
    };
  }

  function sandboxCapabilitiesInfo() {
    return [
      { id: "files", available: true, label: "Файлы и проекты в вашей папке", detail: "Чтение, редактирование, сборка и запуск скриптов внутри рабочей папки." },
      { id: "registries", available: true, label: "Пакеты (npm, PyPI) и GitHub", detail: "Работают через прокси портала согласно режиму вашей сети." },
      { id: "docker", available: false, label: "Docker и контейнеры", detail: "Запуск контейнеров внутри песочницы отключён." },
      { id: "sudo", available: false, label: "sudo и системные пакеты (apt/apk)", detail: "Используйте локальные окружения (.venv, node_modules)." },
      { id: "systemctl", available: false, label: "Системные службы (systemctl)", detail: "Песочница не имеет доступа к службам сервера." },
      { id: "browser", available: false, label: "Локальный браузер / Playwright", detail: "Недоступен в контейнерной песочнице команд." },
      { id: "internal_net", available: false, label: "Внутренняя сеть и 127.0.0.1", detail: "Доступ к локальным и внутренним адресам всегда заблокирован." },
    ];
  }

  function overviewFor(user, { admin = false } = {}) {
    const uid = user?.id;
    const sec = getUserSecurity(uid) || {};
    const network = normalizeNetworkPolicy(sec.network);
    const protectedCfg = loadProtectedConfig(dataDir);
    const st = selftest.getLast();
    const h = healthSummary();
    const userPending = pending.list({ userId: uid, status: "pending" });
    const userRequests = requests.list({ userId: uid });

    const base = {
      role: admin ? "admin" : "tenant",
      sandbox: {
        ok: h.sandbox.ok,
        status: h.sandbox.ok ? "ok" : "unavailable",
        label: h.sandbox.ok ? "Песочница команд: работает" : "Песочница команд: недоступна",
      },
      network: {
        mode: network.mode,
        domains: network.domains,
        registriesPreset: REGISTRIES_DOMAINS,
        grants: requests.activeGrants(uid),
      },
      protectedFiles: protectedCfg,
      pendingChanges: userPending,
      requests: userRequests,
      capabilities: sandboxCapabilitiesInfo(),
      journalNotice: "Администратор видит журнал действий агентов",
    };

    if (!admin) return base;

    const gate = codexGateStatus();
    const allUsers = listUsers().map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      engines: u.engines,
      network: normalizeNetworkPolicy((getUserSecurity(u.id) || {}).network),
    }));

    return {
      ...base,
      sandbox: {
        ...base.sandbox,
        engine: h.sandbox.engine,
        latencyMs: h.sandbox.latencyMs,
        slow: h.sandbox.slow,
        error: h.sandbox.error,
      },
      adminSandbox: Boolean(sec.adminSandbox),
      selftest: st,
      codexCheck: codexCheck.getStatus(),
      codexGate: gate,
      pendingRequestsCount: requests.pendingCount(),
      audit: h.audit,
      users: allUsers,
    };
  }

  async function startupOrphanCleanup() {
    if (typeof engine.cleanupOrphans !== "function") return;
    try {
      const r = await engine.cleanupOrphans();
      if (r?.removed > 0) {
        audit.record({
          userId: "_system",
          kind: "command",
          target: "orphan-cleanup",
          result: "interrupted",
          reason: `Команда прервана перезапуском сервера (удалено контейнеров: ${r.removed})`,
        });
      }
    } catch {}
  }

  return {
    engine,
    egressTokens,
    requests,
    pending,
    audit,
    selftest,
    codexCheck,
    notifyAdminFailure,
    handleEgressEvent,
    issueCommandEgress,
    probeSandbox,
    ensureEgressProxy,
    egressProxyUrl: () => localEgressUrl,
    close,
    codexGateStatus,
    healthSummary,
    overviewFor,
    protectedConfig: () => loadProtectedConfig(dataDir),
    saveProtected: (patterns) => saveProtectedConfig(dataDir, patterns),
    startupOrphanCleanup,
    recordLatency,
    getUserSecurity,
    setUserSecurity,
  };
}
