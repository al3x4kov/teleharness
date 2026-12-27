// FEAT-21.3: Telegram-бот мост для Attention Board, апрувов и постановки задач.
// Zero-dependency: native fetch (+ встроенный HTTP/HTTPS CONNECT туннель для прокси),
// атомарное хранение data/telegram.json (0600), long-polling с exponential backoff,
// защита от 409 на стенде, /pair с лимитом 5 попыток и 15-мин cooldown,
// anti-replay actionId (TTL 24ч), защита опасных команд и редакция секретов.
import { chmodSync, mkdirSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import path from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import { readJsonStore, writeJsonAtomic } from "./json-store.js";
import { escapeHtml, maskToken, redactSecrets, truncateForTelegram } from "./redact-secrets.js";

const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // без 0/O/1/I
const PAIR_TTL_MS = 5 * 60_000;
const PAIR_MAX_ATTEMPTS = 5;
const PAIR_COOLDOWN_MS = 15 * 60_000;
const ACTION_TTL_MS = 24 * 3600_000;
const MAX_ACTIONS = 500;
const MAX_ALERTS = 20;
const BACKOFF_STEPS_MS = [2000, 4000, 8000, 16000, 32000, 60000];
const UNAUTH_LOG_COOLDOWN_MS = 5 * 60_000;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const DANGEROUS_PATTERNS = [
  /\brm\s+-[^\s]*r[^\s]*f/i,
  /\brm\s+-[^\s]*f[^\s]*r/i,
  /\bsudo\b/i,
  /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f(?:\s|$))/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=/i,
  /\bchmod\s+-R\s+777\b/i,
  /:\(\)\s*\{/,
  />\s*\/dev\/(?:sd|nvme|hd|vd)/i,
  /\bshutdown\b|\breboot\b|\bsystemctl\s+(?:stop|restart|disable)\s+(?:teleharness-web|teleharness-web|teleharness-edge)/i,
];

export function isDangerousCommand(text) {
  const s = String(text ?? "");
  if (!s.trim()) return false;
  return DANGEROUS_PATTERNS.some((re) => re.test(s));
}

export function isTelegramDisabledByEnv(env = process.env) {
  if (String(env.TELEHARNESS_TELEGRAM_DISABLE ?? "").trim() === "1") {
    return { disabled: true, reason: "disabled_by_env", message: "Отключено через TELEHARNESS_TELEGRAM_DISABLE=1" };
  }
  const stageEnv = String(env.TELEHARNESS_ENV ?? env.TELEHARNESS_ENV ?? "").trim().toLowerCase();
  const allowStand = String(env.TELEHARNESS_TELEGRAM_ALLOW_STAND ?? "").trim() === "1";
  if (stageEnv === "stand" && !allowStand) {
    return { disabled: true, reason: "disabled_on_stand", message: "На стенде (TELEHARNESS_ENV=stand) polling отключён по умолчанию, чтобы не конфликтовать с продом (409)" };
  }
  return { disabled: false, reason: null, message: null };
}

export function validateProxyUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: true, value: "" };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: "Некорректный URL прокси" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, error: "Поддерживаются только http:// и https:// прокси" };
  }
  return { ok: true, value: s };
}

export function parseMuteDuration(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return 60 * 60_000; // default 1h
  const m = /^(\d{1,3})\s*([mhчм]?)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2] || "m";
  const mult = unit === "h" || unit === "ч" ? 3600_000 : 60_000;
  return Math.min(24 * 3600_000, n * mult);
}

export function generatePairCode(len = 6) {
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += PAIR_ALPHABET[randomInt(0, PAIR_ALPHABET.length)];
  }
  return out;
}

function isInQuietHours(quietHours, nowMs = Date.now()) {
  if (!quietHours?.enabled) return false;
  if (!HHMM_RE.test(String(quietHours.from ?? "")) || !HHMM_RE.test(String(quietHours.to ?? ""))) return false;
  const d = new Date(nowMs);
  let hh = d.getHours();
  let mm = d.getMinutes();
  if (quietHours.tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: quietHours.tz, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
      const hPart = parts.find((p) => p.type === "hour")?.value;
      const mPart = parts.find((p) => p.type === "minute")?.value;
      if (hPart != null && mPart != null) {
        hh = Number(hPart);
        mm = Number(mPart);
      }
    } catch {}
  }
  const cur = hh * 60 + mm;
  const [fh, fm] = quietHours.from.split(":").map(Number);
  const [th, tm] = quietHours.to.split(":").map(Number);
  const from = fh * 60 + fm;
  const to = th * 60 + tm;
  if (from === to) return false;
  if (from < to) return cur >= from && cur < to;
  return cur >= from || cur < to;
}

function formatTimeHHMM(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function defaultState() {
  return {
    v: 1,
    enabled: false,
    botToken: "",
    botUsername: null,
    proxyUrl: "",
    portalUrl: "",
    allowedChats: [],
    filters: {
      permission: true,
      question: true,
      temporalGate: true,
      turnDone: true,
      turnError: true,
    },
    blockDangerousApprove: true,
    quietHours: { enabled: false, from: "23:00", to: "08:00", tz: null },
    mutedUntil: null,
    lastUpdateId: 0,
    actions: {},
    pairCode: null,
    pairCooldownUntil: null,
    securityAlerts: [],
  };
}

// Zero-dep HTTP/HTTPS JSON POST with optional HTTP CONNECT proxy support.
async function postJson(urlStr, payload, { proxyUrl = "", timeoutMs = 15_000, signal = null } = {}) {
  const body = JSON.stringify(payload ?? {});
  if (!proxyUrl) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const onAbort = () => ac.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new Error("aborted");
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const res = await fetch(urlStr, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: ac.signal,
      });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {}
      return { status: res.status, data, rawText: text };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
    }
  }

  // Proxied request (HTTP proxy or CONNECT tunnel for HTTPS target)
  const target = new URL(urlStr);
  const proxy = new URL(proxyUrl);
  const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
  const proxyMod = proxy.protocol === "https:" ? https : http;
  const authHeader = proxy.username || proxy.password
    ? "Basic " + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")
    : null;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      if (err) reject(err);
      else resolve(val);
    };
    let activeReq = null;
    let activeSocket = null;
    const onAbort = () => {
      activeReq?.destroy?.();
      activeSocket?.destroy?.();
      finish(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      activeReq?.destroy?.();
      activeSocket?.destroy?.();
      finish(new Error("timeout"));
    }, timeoutMs);
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }

    if (target.protocol === "http:") {
      const headers = {
        host: target.host,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      };
      if (authHeader) headers["proxy-authorization"] = authHeader;
      activeReq = proxyMod.request(
        { host: proxy.hostname, port: proxyPort, method: "POST", path: target.href, headers },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8");
            let data = null;
            try {
              data = JSON.parse(rawText);
            } catch {}
            finish(null, { status: res.statusCode ?? 0, data, rawText });
          });
        },
      );
      activeReq.on("error", (err) => finish(err));
      activeReq.end(body);
      return;
    }

    const targetPort = Number(target.port) || 443;
    const connectHeaders = { host: `${target.hostname}:${targetPort}` };
    if (authHeader) connectHeaders["proxy-authorization"] = authHeader;
    const connectReq = proxyMod.request({
      host: proxy.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
    });
    activeReq = connectReq;
    connectReq.on("connect", (res, socket) => {
      activeSocket = socket;
      if (res.statusCode !== 200) {
        socket.destroy();
        return finish(new Error(`proxy CONNECT ${res.statusCode}`));
      }
      const tlsSock = tls.connect({ socket, servername: target.hostname });
      activeSocket = tlsSock;
      activeReq = https.request(
        {
          host: target.hostname,
          port: targetPort,
          path: target.pathname + target.search,
          method: "POST",
          createConnection: () => tlsSock,
          headers: {
            host: target.host,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          },
        },
        (ures) => {
          const chunks = [];
          ures.on("data", (c) => chunks.push(c));
          ures.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8");
            let data = null;
            try {
              data = JSON.parse(rawText);
            } catch {}
            finish(null, { status: ures.statusCode ?? 0, data, rawText });
          });
        },
      );
      activeReq.on("error", (err) => finish(err));
      activeReq.end(body);
    });
    connectReq.on("error", (err) => finish(err));
    connectReq.end();
  });
}

export class TelegramBridge {
  #file;
  #env;
  #apiBase;
  #now;
  #log;
  #pollTimeoutSec;
  #backoffSteps;
  #digestWindowMs;
  #state;
  #running = false;
  #pollState = "stopped"; // stopped | disabled_env | connecting | connected | error | conflict_409
  #lastError = null;
  #lastOkAt = null;
  #nextRetryAt = null;
  #backoffIdx = 0;
  #pollTimer = null;
  #pollAbort = null;
  #unauthLogAt = new Map();
  #digestQueue = [];
  #digestTimer = null;
  #hooks;
  #stats = { sent: 0, callbacks: 0, commands: 0, rejectedUnauth: 0 };

  constructor({
    dataDir,
    env = process.env,
    apiBase = null,
    now = () => Date.now(),
    log = (m) => console.log(`[teleharness-tg] ${m}`),
    pollTimeoutSec = 25,
    backoffSteps = BACKOFF_STEPS_MS,
    digestWindowMs = 2000,
    hooks = {},
  } = {}) {
    this.#file = path.join(dataDir, "telegram.json");
    this.#env = env;
    this.#apiBase = String(apiBase || env.TELEHARNESS_TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, "");
    this.#now = now;
    this.#log = log;
    this.#pollTimeoutSec = pollTimeoutSec;
    this.#backoffSteps = backoffSteps;
    this.#digestWindowMs = digestWindowMs;
    this.#hooks = hooks;

    mkdirSync(dataDir, { recursive: true });
    const raw = readJsonStore(this.#file, {
      fallback: () => null,
      validate: (v) => v && typeof v === "object",
      log: (m) => this.#log(m),
    });
    this.#state = this.#hydrate(raw);
    const envCheck = isTelegramDisabledByEnv(this.#env);
    if (envCheck.disabled) {
      this.#pollState = "disabled_env";
    }
  }

  #hydrate(raw) {
    const base = defaultState();
    if (!raw) return base;
    return {
      ...base,
      enabled: raw.enabled === true,
      botToken: typeof raw.botToken === "string" ? raw.botToken : "",
      botUsername: typeof raw.botUsername === "string" ? raw.botUsername : null,
      proxyUrl: typeof raw.proxyUrl === "string" ? raw.proxyUrl : "",
      portalUrl: typeof raw.portalUrl === "string" ? raw.portalUrl : "",
      allowedChats: Array.isArray(raw.allowedChats)
        ? raw.allowedChats
            .filter((c) => c && c.chatId != null)
            .map((c) => ({
              chatId: String(c.chatId),
              username: typeof c.username === "string" ? c.username : null,
              firstName: typeof c.firstName === "string" ? c.firstName : null,
              pairedAt: Number(c.pairedAt) || this.#now(),
            }))
        : [],
      filters: {
        permission: raw.filters?.permission !== false,
        question: raw.filters?.question !== false,
        temporalGate: raw.filters?.temporalGate !== false,
        turnDone: raw.filters?.turnDone !== false,
        turnError: raw.filters?.turnError !== false,
      },
      blockDangerousApprove: raw.blockDangerousApprove !== false,
      quietHours: {
        enabled: raw.quietHours?.enabled === true,
        from: HHMM_RE.test(String(raw.quietHours?.from ?? "")) ? raw.quietHours.from : "23:00",
        to: HHMM_RE.test(String(raw.quietHours?.to ?? "")) ? raw.quietHours.to : "08:00",
        tz: typeof raw.quietHours?.tz === "string" && raw.quietHours.tz.length <= 64 ? raw.quietHours.tz : null,
      },
      mutedUntil: Number.isFinite(raw.mutedUntil) ? raw.mutedUntil : null,
      lastUpdateId: Number.isInteger(raw.lastUpdateId) ? raw.lastUpdateId : 0,
      actions: raw.actions && typeof raw.actions === "object" && !Array.isArray(raw.actions) ? raw.actions : {},
      pairCode: raw.pairCode && typeof raw.pairCode === "object" ? raw.pairCode : null,
      pairCooldownUntil: Number.isFinite(raw.pairCooldownUntil) ? raw.pairCooldownUntil : null,
      securityAlerts: Array.isArray(raw.securityAlerts) ? raw.securityAlerts.slice(-MAX_ALERTS) : [],
    };
  }

  #save() {
    this.#pruneActions();
    const ok = writeJsonAtomic(this.#file, this.#state, { log: (m) => this.#log(m) });
    if (ok && process.platform !== "win32") {
      try {
        chmodSync(this.#file, 0o600);
      } catch {}
    }
    return ok;
  }

  #pruneActions() {
    const cut = this.#now() - ACTION_TTL_MS;
    const entries = Object.entries(this.#state.actions).filter(([, a]) => a && Number(a.createdAt) >= cut);
    if (entries.length > MAX_ACTIONS) {
      entries.sort((a, b) => (b[1].createdAt ?? 0) - (a[1].createdAt ?? 0));
      entries.length = MAX_ACTIONS;
    }
    this.#state.actions = Object.fromEntries(entries);
  }

  #addSecurityAlert(kind, text) {
    const item = { at: this.#now(), kind, text: redactSecrets(text, [this.#state.botToken]) };
    this.#state.securityAlerts.push(item);
    if (this.#state.securityAlerts.length > MAX_ALERTS) {
      this.#state.securityAlerts = this.#state.securityAlerts.slice(-MAX_ALERTS);
    }
    this.#save();
    try {
      this.#hooks.onSecurityAlert?.(item);
    } catch {}
  }

  #isAllowedChat(chatId) {
    const id = String(chatId ?? "");
    return this.#state.allowedChats.some((c) => c.chatId === id);
  }

  #safeText(text) {
    return redactSecrets(String(text ?? ""), this.#state.botToken ? [this.#state.botToken] : []);
  }

  #portalHref(hashPath = "") {
    const base = String(this.#state.portalUrl || "").trim().replace(/\/+$/, "");
    if (!base) return null;
    if (!hashPath) return base + "/";
    return `${base}/${hashPath.startsWith("#") ? hashPath : "#" + hashPath}`;
  }

  async #tgCall(method, payload = {}, { token = null, proxyUrl = null, timeoutMs = 15_000, signal = null } = {}) {
    const tok = token ?? this.#state.botToken;
    if (!tok) return { ok: false, status: 0, errorCode: 0, description: "Токен бота не задан" };
    const url = `${this.#apiBase}/bot${encodeURIComponent(tok)}/${method}`;
    try {
      const res = await postJson(url, payload, {
        proxyUrl: proxyUrl ?? this.#state.proxyUrl,
        timeoutMs,
        signal,
      });
      if (res.data && typeof res.data === "object") {
        if (res.data.ok === true) {
          return { ok: true, status: res.status, result: res.data.result };
        }
        return {
          ok: false,
          status: res.status,
          errorCode: Number(res.data.error_code) || res.status,
          description: this.#safeText(res.data.description || `HTTP ${res.status}`),
          retryAfter: Number(res.data.parameters?.retry_after) || null,
        };
      }
      return {
        ok: false,
        status: res.status,
        errorCode: res.status,
        description: this.#safeText(`HTTP ${res.status}`),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        errorCode: 0,
        network: true,
        aborted: err?.name === "AbortError" || err?.message === "aborted",
        description: this.#safeText(err?.message || "Ошибка сети"),
      };
    }
  }

  // ---- Public API for routes/telegram.js -----------------------------------

  getStatus() {
    const now = this.#now();
    const envCheck = isTelegramDisabledByEnv(this.#env);
    let activePair = null;
    if (this.#state.pairCode && this.#state.pairCode.expiresAt > now) {
      activePair = {
        code: this.#state.pairCode.code,
        expiresAt: this.#state.pairCode.expiresAt,
        ttlSec: Math.max(0, Math.ceil((this.#state.pairCode.expiresAt - now) / 1000)),
        failedAttempts: this.#state.pairCode.failedAttempts ?? 0,
      };
    }
    const cooldownActive = Number.isFinite(this.#state.pairCooldownUntil) && this.#state.pairCooldownUntil > now;
    return {
      enabled: this.#state.enabled,
      hasToken: Boolean(this.#state.botToken),
      tokenMask: maskToken(this.#state.botToken),
      botUsername: this.#state.botUsername,
      proxyUrl: this.#state.proxyUrl ? redactSecrets(this.#state.proxyUrl) : "",
      hasProxy: Boolean(this.#state.proxyUrl),
      portalUrl: this.#state.portalUrl,
      allowedChats: this.#state.allowedChats.map((c) => ({ ...c })),
      filters: { ...this.#state.filters },
      blockDangerousApprove: this.#state.blockDangerousApprove,
      quietHours: { ...this.#state.quietHours },
      mutedUntil: this.#state.mutedUntil && this.#state.mutedUntil > now ? this.#state.mutedUntil : null,
      state: envCheck.disabled ? "disabled_env" : this.#pollState,
      envDisabled: envCheck.disabled,
      envDisabledReason: envCheck.reason,
      envDisabledMessage: envCheck.message,
      lastError: this.#lastError,
      lastOkAt: this.#lastOkAt,
      nextRetryAt: this.#nextRetryAt,
      pairCode: activePair,
      pairCooldownUntil: cooldownActive ? this.#state.pairCooldownUntil : null,
      securityAlerts: this.#state.securityAlerts.slice(-10),
      stats: { ...this.#stats },
    };
  }

  async updateConfig(body = {}) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { ok: false, status: 400, error: "Некорректное тело запроса" };
    }
    let nextProxy = this.#state.proxyUrl;
    if ("proxyUrl" in body) {
      const candidateProxy = String(body.proxyUrl ?? "").trim();
      const redactedExisting = this.#state.proxyUrl ? redactSecrets(this.#state.proxyUrl) : "";
      const isRedactedPlaceholder =
        Boolean(this.#state.proxyUrl) &&
        (candidateProxy === redactedExisting || candidateProxy.includes("[REDACTED]"));
      if (!isRedactedPlaceholder) {
        nextProxy = candidateProxy;
      }
    }
    const proxyCheck = validateProxyUrl(nextProxy);
    if (!proxyCheck.ok) {
      return { ok: false, status: 400, error: proxyCheck.error };
    }

    let nextToken = this.#state.botToken;
    let nextUsername = this.#state.botUsername;
    let verifiedBot = null;

    const tokenProvided = typeof body.botToken === "string" && body.botToken.trim().length > 0;
    const clearToken = body.clearToken === true;

    if (clearToken) {
      nextToken = "";
      nextUsername = null;
    } else if (tokenProvided) {
      const candidate = body.botToken.trim();
      if (!/^[A-Za-z0-9:_-]{3,200}$/.test(candidate)) {
        return {
          ok: false,
          status: 400,
          code: "invalid_token_format",
          error: "Некорректный формат токена бота — скопируйте токен целиком из @BotFather (вида 123456789:AAH...)",
        };
      }
      const check = await this.#tgCall("getMe", {}, { token: candidate, proxyUrl: proxyCheck.value, timeoutMs: 10_000 });
      if (!check.ok) {
        const isInvalid = check.errorCode === 401 || check.errorCode === 404;
        const msg = isInvalid
          ? "Токен отклонён Telegram — проверьте формат (123456789:AAH...) в @BotFather"
          : check.network
            ? `Не удаётся подключиться к api.telegram.org (${check.description})`
            : `Ошибка Telegram API (${check.errorCode || check.status}): ${check.description}`;
        return { ok: false, status: isInvalid ? 401 : 502, code: isInvalid ? "invalid_token" : "telegram_unreachable", error: msg };
      }
      nextToken = candidate;
      nextUsername = check.result?.username ? `@${String(check.result.username).replace(/^@/, "")}` : null;
      verifiedBot = check.result;
    } else if (body.verify === true && nextToken) {
      const check = await this.#tgCall("getMe", {}, { token: nextToken, proxyUrl: proxyCheck.value, timeoutMs: 10_000 });
      if (!check.ok) {
        const isInvalid = check.errorCode === 401 || check.errorCode === 404;
        const msg = isInvalid
          ? "Токен отклонён Telegram — проверьте формат (123456789:AAH...) в @BotFather"
          : `Не удаётся подключиться к api.telegram.org (${check.description})`;
        return { ok: false, status: isInvalid ? 401 : 502, error: msg };
      }
      nextUsername = check.result?.username ? `@${String(check.result.username).replace(/^@/, "")}` : nextUsername;
      verifiedBot = check.result;
    }

    if ("portalUrl" in body) {
      const pu = String(body.portalUrl ?? "").trim();
      if (pu) {
        try {
          const parsed = new URL(pu);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return { ok: false, status: 400, error: "URL портала должен начинаться с http:// или https://" };
          }
          this.#state.portalUrl = pu;
        } catch {
          return { ok: false, status: 400, error: "Некорректный URL портала" };
        }
      } else {
        this.#state.portalUrl = "";
      }
    }

    if (body.filters && typeof body.filters === "object") {
      for (const k of ["permission", "question", "temporalGate", "turnDone", "turnError"]) {
        if (typeof body.filters[k] === "boolean") this.#state.filters[k] = body.filters[k];
      }
    }
    if (typeof body.blockDangerousApprove === "boolean") {
      this.#state.blockDangerousApprove = body.blockDangerousApprove;
    }
    if (body.quietHours && typeof body.quietHours === "object") {
      const q = body.quietHours;
      if (typeof q.enabled === "boolean") this.#state.quietHours.enabled = q.enabled;
      if (typeof q.from === "string" && HHMM_RE.test(q.from)) this.#state.quietHours.from = q.from;
      if (typeof q.to === "string" && HHMM_RE.test(q.to)) this.#state.quietHours.to = q.to;
      if (q.tz === null || (typeof q.tz === "string" && q.tz.length <= 64)) this.#state.quietHours.tz = q.tz;
    }
    if ("mutedUntil" in body) {
      this.#state.mutedUntil = body.mutedUntil == null ? null : Number(body.mutedUntil) || null;
    }

    this.#state.proxyUrl = proxyCheck.value;
    this.#state.botToken = nextToken;
    this.#state.botUsername = nextUsername;

    if (typeof body.enabled === "boolean") {
      this.#state.enabled = body.enabled && Boolean(this.#state.botToken);
    } else if (tokenProvided) {
      this.#state.enabled = true;
    } else if (clearToken) {
      this.#state.enabled = false;
    }

    this.#lastError = null;
    this.#save();

    if (this.#state.enabled && this.#state.botToken) {
      this.start();
    } else {
      this.stop();
    }
    return { ok: true, status: 200, verifiedBot, state: this.getStatus() };
  }

  generatePairCode() {
    const now = this.#now();
    if (!this.#state.botToken) {
      return { ok: false, status: 400, error: "Сначала сохраните токен бота" };
    }
    if (Number.isFinite(this.#state.pairCooldownUntil) && this.#state.pairCooldownUntil > now) {
      const leftMin = Math.ceil((this.#state.pairCooldownUntil - now) / 60_000);
      return {
        ok: false,
        status: 429,
        code: "pair_cooldown",
        error: `Слишком много неверных попыток /pair. Повторите через ${leftMin} мин.`,
        cooldownUntil: this.#state.pairCooldownUntil,
      };
    }
    const code = generatePairCode(6);
    const expiresAt = now + PAIR_TTL_MS;
    this.#state.pairCode = { code, expiresAt, failedAttempts: 0 };
    this.#save();
    if (this.#state.enabled && !this.#running) this.start();
    return { ok: true, status: 200, code, expiresAt, ttlSec: Math.round(PAIR_TTL_MS / 1000) };
  }

  removeChat(chatId) {
    const id = String(chatId ?? "");
    const before = this.#state.allowedChats.length;
    this.#state.allowedChats = this.#state.allowedChats.filter((c) => c.chatId !== id);
    if (this.#state.allowedChats.length === before) {
      return { ok: false, status: 404, error: "Чат не найден" };
    }
    this.#save();
    return { ok: true, status: 200, state: this.getStatus() };
  }

  async sendTestMessage() {
    if (!this.#state.botToken) return { ok: false, status: 400, error: "Токен бота не задан" };
    if (this.#state.allowedChats.length === 0) {
      return { ok: false, status: 400, error: "Нет привязанных чатов — сначала выполните /pair" };
    }
    const text = `<b>Teleharness · проверка связи</b>\nМост работает корректно (${formatTimeHHMM(this.#now())}).`;
    const results = [];
    for (const chat of this.#state.allowedChats) {
      const r = await this.#tgCall("sendMessage", {
        chat_id: chat.chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      if (r.ok) this.#stats.sent += 1;
      results.push({ chatId: chat.chatId, ok: r.ok, error: r.ok ? null : r.description });
    }
    const allOk = results.every((r) => r.ok);
    return { ok: allOk, status: allOk ? 200 : 502, results };
  }

  emergencyRevoke() {
    const now = this.#now();
    this.stop();
    this.#state.allowedChats = [];
    this.#state.pairCode = null;
    this.#state.enabled = false;
    for (const a of Object.values(this.#state.actions)) {
      if (a && a.status === "pending") {
        a.status = "expired";
        a.resolvedBy = "emergency_revoke";
        a.resolvedAt = now;
      }
    }
    this.#addSecurityAlert("emergency_revoke", "Выполнен аварийный отзыв всех Telegram-чатов и остановка бота");
    this.#save();
    return { ok: true, status: 200, state: this.getStatus() };
  }

  // ---- Lifecycle: long-polling ---------------------------------------------

  start() {
    const envCheck = isTelegramDisabledByEnv(this.#env);
    if (envCheck.disabled) {
      this.#pollState = "disabled_env";
      this.#lastError = null;
      return false;
    }
    if (!this.#state.enabled || !this.#state.botToken) {
      this.#pollState = "stopped";
      return false;
    }
    if (this.#running) return true;
    this.#running = true;
    this.#pollState = "connecting";
    this.#lastError = null;
    this.#nextRetryAt = null;
    this.#backoffIdx = 0;
    this.#schedulePoll(0);
    return true;
  }

  stop() {
    this.#running = false;
    if (this.#pollTimer) {
      clearTimeout(this.#pollTimer);
      this.#pollTimer = null;
    }
    if (this.#digestTimer) {
      clearTimeout(this.#digestTimer);
      this.#digestTimer = null;
    }
    try {
      this.#pollAbort?.abort();
    } catch {}
    this.#pollAbort = null;
    const envCheck = isTelegramDisabledByEnv(this.#env);
    this.#pollState = envCheck.disabled ? "disabled_env" : "stopped";
    this.#nextRetryAt = null;
  }

  #schedulePoll(delayMs) {
    if (!this.#running) return;
    if (this.#pollTimer) clearTimeout(this.#pollTimer);
    if (delayMs > 0) this.#nextRetryAt = this.#now() + delayMs;
    else this.#nextRetryAt = null;
    this.#pollTimer = setTimeout(() => {
      this.#pollTimer = null;
      void this.#pollOnce();
    }, delayMs);
    this.#pollTimer.unref?.();
  }

  async #pollOnce() {
    if (!this.#running) return;
    const ac = new AbortController();
    this.#pollAbort = ac;
    const r = await this.#tgCall(
      "getUpdates",
      {
        offset: this.#state.lastUpdateId ? this.#state.lastUpdateId + 1 : undefined,
        timeout: this.#pollTimeoutSec,
        allowed_updates: ["message", "callback_query"],
      },
      { timeoutMs: (this.#pollTimeoutSec + 10) * 1000, signal: ac.signal },
    );
    if (!this.#running) return;

    if (r.ok) {
      this.#pollState = "connected";
      this.#lastError = null;
      this.#lastOkAt = this.#now();
      this.#backoffIdx = 0;
      const updates = Array.isArray(r.result) ? r.result : [];
      for (const upd of updates) {
        try {
          await this.handleUpdate(upd);
        } catch (err) {
          this.#log(`update error: ${this.#safeText(err?.message ?? err)}`);
        }
        if (Number.isInteger(upd?.update_id) && upd.update_id >= this.#state.lastUpdateId) {
          this.#state.lastUpdateId = upd.update_id;
          this.#save();
        }
      }
      this.#schedulePoll(50);
      return;
    }

    if (r.aborted) return;

    // 409 Conflict — another poller (prod/stand) uses the same bot token
    if (r.errorCode === 409) {
      this.#running = false;
      this.#pollState = "conflict_409";
      this.#lastError = "Токен используется другим экземпляром (409)";
      this.#nextRetryAt = null;
      this.#log("polling paused: 409 Conflict (token used by another instance)");
      return;
    }

    // 401 Unauthorized — revoked token
    if (r.errorCode === 401) {
      this.#running = false;
      this.#pollState = "error";
      this.#lastError = "Токен отклонён Telegram (401)";
      this.#nextRetryAt = null;
      this.#log("polling stopped: 401 Unauthorized");
      return;
    }

    // 429 Too Many Requests — honor retry_after
    if (r.errorCode === 429 && r.retryAfter) {
      const waitMs = Math.max(1000, r.retryAfter * 1000);
      this.#pollState = "error";
      this.#lastError = `Ограничение частоты Telegram (429), повтор через ${r.retryAfter} с`;
      this.#schedulePoll(waitMs);
      return;
    }

    // Network / 5xx — exponential backoff 2s -> 60s
    const waitMs = this.#backoffSteps[Math.min(this.#backoffIdx, this.#backoffSteps.length - 1)];
    this.#backoffIdx += 1;
    this.#pollState = "error";
    this.#lastError = `Нет связи с Telegram (${r.description}) · повтор через ${Math.round(waitMs / 1000)} с`;
    this.#schedulePoll(waitMs);
  }

  // ---- Incoming updates: commands, pairing, callback_query -----------------

  async handleUpdate(update) {
    if (!update || typeof update !== "object") return;
    if (update.callback_query) {
      await this.#handleCallbackQuery(update.callback_query);
      return;
    }
    if (update.message) {
      await this.#handleMessage(update.message);
    }
  }

  async #handleMessage(msg) {
    const chatId = msg.chat?.id != null ? String(msg.chat.id) : null;
    if (!chatId) return;
    const text = String(msg.text ?? "").trim();
    if (!text) return;

    // 1. /pair <CODE> is allowed from an unauthenticated chat if a valid pair code is active
    const pairMatch = /^\/pair(?:@\S+)?\s+([A-Za-z0-9_-]{3,20})$/i.exec(text);
    if (pairMatch) {
      await this.#handlePairAttempt(chatId, msg.from, pairMatch[1].toUpperCase());
      return;
    }

    // 2. Strict allowlist check — never reveal server state to unauthorized chat_ids
    if (!this.#isAllowedChat(chatId)) {
      this.#stats.rejectedUnauth += 1;
      const last = this.#unauthLogAt.get(chatId) ?? 0;
      if (this.#now() - last >= UNAUTH_LOG_COOLDOWN_MS) {
        this.#unauthLogAt.set(chatId, this.#now());
        this.#log(`unauthorized message ignored from chat_id=${chatId}`);
      }
      return;
    }

    // 3. Authorized commands (RU + EN)
    this.#stats.commands += 1;
    const [rawCmd, ...restParts] = text.split(/\s+/);
    const cmd = rawCmd.toLowerCase().replace(/@\S+$/, "");
    const rest = restParts.join(" ").trim();

    if (cmd === "/board" || cmd === "/доска") {
      const summary = await this.#hooks.getBoardSummary?.();
      await this.#sendHtml(chatId, this.#formatBoard(summary));
      return;
    }
    if (cmd === "/status" || cmd === "/статус") {
      const st = await this.#hooks.getServerStatus?.();
      await this.#sendHtml(chatId, this.#formatStatus(st));
      return;
    }
    if (cmd === "/mute" || cmd === "/тихо") {
      const durMs = parseMuteDuration(rest || "1h");
      if (!durMs) {
        await this.#sendHtml(chatId, "Укажите длительность, например: <code>/mute 1h</code> или <code>/mute 30m</code>");
        return;
      }
      this.#state.mutedUntil = this.#now() + durMs;
      this.#save();
      await this.#sendHtml(chatId, `Уведомления на паузе до <b>${formatTimeHHMM(this.#state.mutedUntil)}</b>. Снять: <code>/unmute</code>`);
      return;
    }
    if (cmd === "/unmute" || cmd === "/вкл") {
      this.#state.mutedUntil = null;
      this.#save();
      await this.#sendHtml(chatId, "Пауза уведомлений снята.");
      return;
    }
    if (cmd === "/new" || cmd === "/новая") {
      const m = /^(\S+)\s+([\s\S]+)$/.exec(rest);
      if (!m) {
        await this.#sendHtml(chatId, "Использование: <code>/new &lt;проект&gt; &lt;задача&gt;</code>");
        return;
      }
      const [, project, prompt] = m;
      try {
        const created = await this.#hooks.createTask?.({ project, prompt });
        if (!created?.ok) {
          await this.#sendHtml(chatId, `Не удалось запустить задачу: ${escapeHtml(this.#safeText(created?.error || "проект не найден"))}`);
          return;
        }
        const link = this.#portalHref(`/chat/${encodeURIComponent(created.sessionId)}`);
        const linkLine = link ? `\n<a href="${escapeHtml(link)}">Открыть чат в портале</a>` : "";
        await this.#sendHtml(
          chatId,
          `<b>Задача запущена</b>\nПроект: <code>${escapeHtml(created.projectName || project)}</code>\nЧат: <code>${escapeHtml(created.sessionId)}</code>${linkLine}`,
        );
      } catch (err) {
        await this.#sendHtml(chatId, `Ошибка запуска: ${escapeHtml(this.#safeText(err?.message ?? err))}`);
      }
      return;
    }
    if (cmd === "/stop" || cmd === "/стоп") {
      if (!rest) {
        await this.#sendHtml(chatId, "Использование: <code>/stop &lt;id чата&gt;</code>");
        return;
      }
      const check = await this.#hooks.checkTurnActive?.(rest);
      if (!check?.active) {
        await this.#sendHtml(chatId, `Ход <code>${escapeHtml(rest)}</code> уже завершён или не найден.`);
        return;
      }
      const actionId = this.#registerAction({ kind: "stop_confirm", targetId: rest, sessionID: rest, dangerous: false });
      await this.#sendHtml(chatId, `Остановить активный ход <code>${escapeHtml(rest)}</code>?`, {
        inline_keyboard: [
          [
            { text: "✕ Остановить ход", callback_data: `cb:${actionId}:confirm_stop` },
            { text: "Отмена", callback_data: `cb:${actionId}:cancel` },
          ],
        ],
      });
      return;
    }
    if (cmd === "/help" || cmd === "/start" || cmd === "/помощь") {
      await this.#sendHtml(chatId, this.#helpHtml());
      return;
    }
    await this.#sendHtml(chatId, `Неизвестная команда.\n\n${this.#helpHtml()}`);
  }

  async #handlePairAttempt(chatId, from, submittedCode) {
    const now = this.#now();
    if (Number.isFinite(this.#state.pairCooldownUntil) && this.#state.pairCooldownUntil > now) {
      return;
    }
    const pc = this.#state.pairCode;
    if (!pc || pc.expiresAt <= now) {
      if (pc) {
        this.#state.pairCode = null;
        this.#save();
      }
      return;
    }
    if (submittedCode === pc.code) {
      this.#state.pairCode = null;
      const existing = this.#state.allowedChats.find((c) => c.chatId === chatId);
      const record = {
        chatId,
        username: from?.username ? `@${String(from.username).replace(/^@/, "")}` : null,
        firstName: typeof from?.first_name === "string" ? from.first_name.slice(0, 80) : null,
        pairedAt: now,
      };
      if (existing) Object.assign(existing, record);
      else this.#state.allowedChats.push(record);
      this.#save();
      await this.#sendHtml(
        chatId,
        `<b>Чат привязан к Teleharness ✓</b>\nТеперь вы будете получать уведомления Attention Board и сможете управлять задачами.\n\n${this.#helpHtml()}`,
      );
      return;
    }

    // Wrong code: increment counter; after 5 failures burn code & trigger 15-min cooldown + portal alert
    pc.failedAttempts = (pc.failedAttempts ?? 0) + 1;
    if (pc.failedAttempts >= PAIR_MAX_ATTEMPTS) {
      this.#state.pairCode = null;
      this.#state.pairCooldownUntil = now + PAIR_COOLDOWN_MS;
      this.#addSecurityAlert(
        "pair_bruteforce",
        `5 неверных попыток /pair (последняя от chat_id ${chatId}). Код аннулирован, включена блокировка на 15 мин.`,
      );
    } else {
      this.#save();
    }
  }

  async #handleCallbackQuery(cb) {
    const cbId = cb.id;
    const chatId = cb.message?.chat?.id != null ? String(cb.message.chat.id) : cb.from?.id != null ? String(cb.from.id) : null;
    const messageId = cb.message?.message_id ?? null;
    if (!chatId || !this.#isAllowedChat(chatId)) {
      this.#stats.rejectedUnauth += 1;
      return;
    }
    this.#stats.callbacks += 1;
    const data = String(cb.data ?? "");
    const m = /^cb:([a-f0-9]{6,20}):([a-z0-9_]{1,24})$/i.exec(data);
    if (!m) {
      await this.#tgCall("answerCallbackQuery", { callback_query_id: cbId, text: "Неизвестное действие" });
      return;
    }
    const [, actionId, choice] = m;
    const action = this.#state.actions[actionId];
    if (!action) {
      await this.#tgCall("answerCallbackQuery", { callback_query_id: cbId, text: "Запрос устарел или уже обработан" });
      if (messageId) await this.#clearButtons(chatId, messageId);
      return;
    }
    if (action.status !== "pending") {
      const when = action.resolvedAt ? ` (${formatTimeHHMM(action.resolvedAt)})` : "";
      const where = action.resolvedBy === "web" ? "в веб-портале" : "ранее";
      await this.#tgCall("answerCallbackQuery", { callback_query_id: cbId, text: `Уже обработано ${where}${when}` });
      if (messageId) await this.#clearButtons(chatId, messageId);
      return;
    }

    // Server-side guard: never allow 1-tap approve of a dangerous command when blockDangerousApprove is enabled
    if (action.kind === "permission" && action.dangerous && this.#state.blockDangerousApprove && (choice === "once" || choice === "always")) {
      await this.#tgCall("answerCallbackQuery", {
        callback_query_id: cbId,
        text: "Опасную команду нужно одобрить в веб-портале",
        show_alert: true,
      });
      return;
    }

    let result = { ok: false, error: "Обработчик недоступен" };
    try {
      if (action.kind === "permission") {
        result = (await this.#hooks.replyPermission?.({ requestId: action.targetId, sessionID: action.sessionID, dir: action.dir, reply: choice })) ?? result;
      } else if (action.kind === "question") {
        result = (await this.#hooks.replyQuestion?.({ requestId: action.targetId, sessionID: action.sessionID, dir: action.dir, choice, options: action.meta?.options ?? [] })) ?? result;
      } else if (action.kind === "temporal_gate") {
        result = (await this.#hooks.replyTemporalGate?.({ workflowId: action.targetId, runId: action.meta?.runId ?? null, action: choice })) ?? result;
      } else if (action.kind === "stop_confirm") {
        if (choice === "cancel") {
          result = { ok: true, label: "Отменено" };
        } else {
          result = (await this.#hooks.stopTurn?.({ sessionID: action.targetId })) ?? result;
        }
      }
    } catch (err) {
      result = { ok: false, error: this.#safeText(err?.message ?? err) };
    }

    const now = this.#now();
    if (result.alreadyHandled) {
      action.status = "resolved";
      action.resolvedBy = "web";
      action.resolvedAt = now;
      this.#save();
      await this.#tgCall("answerCallbackQuery", { callback_query_id: cbId, text: "Запрос уже обработан в портале" });
      await this.#finalizeActionMessages(action, `✓ Уже обработано в веб-портале (${formatTimeHHMM(now)})`);
      return;
    }

    if (!result.ok) {
      await this.#tgCall("answerCallbackQuery", {
        callback_query_id: cbId,
        text: (result.error || "Не удалось выполнить").slice(0, 180),
        show_alert: true,
      });
      return;
    }

    action.status = "resolved";
    action.resolvedBy = "telegram";
    action.resolvedAt = now;
    this.#save();

    const LABELS = {
      once: "✓ Разрешено",
      always: "✓ Разрешено всегда",
      reject: "✕ Отклонено",
      approve: "✓ Одобрено",
      cancel: "✕ Отменено",
      confirm_stop: "✕ Ход остановлен",
    };
    const label = result.label || LABELS[choice] || "✓ Выполнено";
    await this.#tgCall("answerCallbackQuery", { callback_query_id: cbId, text: label });
    await this.#finalizeActionMessages(action, `${label} в ${formatTimeHHMM(now)}`);
  }

  async #clearButtons(chatId, messageId) {
    await this.#tgCall("editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [] },
    });
  }

  async #finalizeActionMessages(action, footerLine) {
    for (const m of action.messages ?? []) {
      const updated = action.baseHtml ? `${action.baseHtml}\n\n<i>${escapeHtml(footerLine)}</i>` : null;
      if (updated) {
        const edited = await this.#tgCall("editMessageText", {
          chat_id: m.chatId,
          message_id: m.messageId,
          text: updated,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [] },
        });
        if (!edited.ok) await this.#clearButtons(m.chatId, m.messageId);
      } else {
        await this.#clearButtons(m.chatId, m.messageId);
      }
    }
  }

  #registerAction({ kind, targetId, sessionID = null, dir = null, dangerous = false, baseHtml = "", meta = null }) {
    const id = randomBytes(5).toString("hex");
    this.#state.actions[id] = {
      id,
      kind,
      targetId: String(targetId),
      sessionID,
      dir,
      dangerous: Boolean(dangerous),
      status: "pending",
      resolvedBy: null,
      resolvedAt: null,
      createdAt: this.#now(),
      baseHtml,
      messages: [],
      meta,
    };
    this.#save();
    return id;
  }

  // Called when the user resolves a permission/question/gate in the web portal.
  // BUG-534: when sessionID is provided, only resolve actions belonging to that session.
  async markHandledFromPortal(targetId, { resolvedBy = "web", sessionID = null } = {}) {
    const tid = String(targetId ?? "");
    const sid = typeof sessionID === "string" && sessionID ? sessionID : null;
    const now = this.#now();
    const matched = Object.values(this.#state.actions).filter(
      (a) => a && a.status === "pending" && a.targetId === tid && (!sid || !a.sessionID || a.sessionID === sid),
    );
    if (matched.length === 0) return 0;
    for (const a of matched) {
      a.status = "resolved";
      a.resolvedBy = resolvedBy;
      a.resolvedAt = now;
    }
    this.#save();
    for (const a of matched) {
      await this.#finalizeActionMessages(a, `✓ Обработано в веб-портале (${formatTimeHHMM(now)})`).catch(() => {});
    }
    return matched.length;
  }

  // ---- Outgoing notifications ----------------------------------------------

  #canSend(filterKey, { urgent = false } = {}) {
    if (!this.#state.enabled || !this.#state.botToken || this.#state.allowedChats.length === 0) return false;
    if (isTelegramDisabledByEnv(this.#env).disabled) return false;
    if (this.#state.filters[filterKey] === false) return false;
    const now = this.#now();
    if (!urgent) {
      if (this.#state.mutedUntil && this.#state.mutedUntil > now) return false;
      if (isInQuietHours(this.#state.quietHours, now)) return false;
    }
    return true;
  }

  async #sendHtml(chatId, html, replyMarkup = null) {
    const payload = {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const r = await this.#tgCall("sendMessage", payload);
    if (r.ok) this.#stats.sent += 1;
    return r;
  }

  async #broadcastHtml(html, replyMarkup = null) {
    const sent = [];
    for (const chat of this.#state.allowedChats) {
      const r = await this.#sendHtml(chat.chatId, html, replyMarkup);
      if (r.ok && r.result?.message_id != null) {
        sent.push({ chatId: chat.chatId, messageId: r.result.message_id });
      }
    }
    return sent;
  }

  async notifyPermission({ requestId, sessionID, dir = null, projectName = "", tool = "", command = "", summary = "" }) {
    if (!this.#canSend("permission", { urgent: true })) return null;
    const rawDetail = command || summary || tool || "Запрос разрешения";
    const dangerous = isDangerousCommand(rawDetail);
    const safeDetail = truncateForTelegram(this.#safeText(rawDetail), { maxLen: 2600 }).text;
    const safeProject = escapeHtml(this.#safeText(projectName || (dir ? path.basename(dir) : "проект")));
    const safeTool = tool ? ` · <code>${escapeHtml(this.#safeText(tool))}</code>` : "";
    const warnLine = dangerous && this.#state.blockDangerousApprove ? "\n⚠️ <i>Опасная команда: одобрение только в веб-портале</i>" : "";
    const baseHtml = `<b>🔐 Запрос разрешения</b> (${safeProject}${safeTool})\n<pre>${escapeHtml(safeDetail)}</pre>${warnLine}`;

    const actionId = this.#registerAction({ kind: "permission", targetId: requestId, sessionID, dir, dangerous, baseHtml });
    const row1 =
      dangerous && this.#state.blockDangerousApprove
        ? [{ text: "✕ Отклонить", callback_data: `cb:${actionId}:reject` }]
        : [
            { text: "✓ Разрешить", callback_data: `cb:${actionId}:once` },
            { text: "✓ Всегда", callback_data: `cb:${actionId}:always` },
            { text: "✕ Отклонить", callback_data: `cb:${actionId}:reject` },
          ];
    const rows = [row1];
    const link = sessionID ? this.#portalHref(`/chat/${encodeURIComponent(sessionID)}`) : this.#portalHref("/board");
    if (link) rows.push([{ text: "Открыть в портале", url: link }]);

    const msgs = await this.#broadcastHtml(baseHtml, { inline_keyboard: rows });
    if (this.#state.actions[actionId]) {
      this.#state.actions[actionId].messages = msgs;
      this.#save();
    }
    return { actionId, dangerous, sent: msgs.length };
  }

  async notifyQuestion({ requestId, sessionID, dir = null, projectName = "", question = "", options = [] }) {
    if (!this.#canSend("question", { urgent: true })) return null;
    const safeProject = escapeHtml(this.#safeText(projectName || (dir ? path.basename(dir) : "проект")));
    const safeQ = escapeHtml(truncateForTelegram(this.#safeText(question || "Агент задаёт вопрос"), { maxLen: 2600 }).text);
    const baseHtml = `<b>❓ Вопрос агента</b> (${safeProject})\n${safeQ}`;
    const optList = (Array.isArray(options) ? options : []).slice(0, 4).map((o) => String(typeof o === "string" ? o : o?.label ?? o?.value ?? "").slice(0, 60));
    const actionId = this.#registerAction({ kind: "question", targetId: requestId, sessionID, dir, baseHtml, meta: { options: optList } });

    const rows = [];
    if (optList.length > 0) {
      rows.push(optList.map((label, idx) => ({ text: label.slice(0, 32), callback_data: `cb:${actionId}:opt_${idx}` })));
    }
    rows.push([{ text: "✕ Пропустить / Отклонить", callback_data: `cb:${actionId}:reject` }]);
    const link = sessionID ? this.#portalHref(`/chat/${encodeURIComponent(sessionID)}`) : this.#portalHref("/board");
    if (link) rows.push([{ text: "Открыть в портале", url: link }]);

    const msgs = await this.#broadcastHtml(baseHtml, { inline_keyboard: rows });
    if (this.#state.actions[actionId]) {
      this.#state.actions[actionId].messages = msgs;
      this.#save();
    }
    return { actionId, sent: msgs.length };
  }

  async notifyTemporalGate({ workflowId, runId = null, title = "", summary = "" }) {
    if (!this.#canSend("temporalGate", { urgent: true })) return null;
    const safeTitle = escapeHtml(this.#safeText(title || workflowId));
    const safeSum = summary ? `\n${escapeHtml(truncateForTelegram(this.#safeText(summary), { maxLen: 2600 }).text)}` : "";
    const baseHtml = `<b>🚦 Одобрение шага Temporal</b>\n<b>${safeTitle}</b>${safeSum}`;
    const actionId = this.#registerAction({ kind: "temporal_gate", targetId: workflowId, baseHtml, meta: { runId } });
    const rows = [
      [
        { text: "✓ Одобрить", callback_data: `cb:${actionId}:approve` },
        { text: "✕ Отменить", callback_data: `cb:${actionId}:cancel` },
      ],
    ];
    const link = this.#portalHref(`/temporal/run/${encodeURIComponent(workflowId)}`);
    if (link) rows.push([{ text: "Открыть в портале", url: link }]);

    const msgs = await this.#broadcastHtml(baseHtml, { inline_keyboard: rows });
    if (this.#state.actions[actionId]) {
      this.#state.actions[actionId].messages = msgs;
      this.#save();
    }
    return { actionId, sent: msgs.length };
  }

  async notifyTemporalSupervisor({ workflowId, pipeName = "", outcome = "escalated", attempt = 0, maxAttempts = 3, summary = "", sessionId = null }) {
    const isEsc = outcome !== "completed";
    const filterKey = isEsc ? "temporalGate" : "turnDone";
    if (!this.#canSend(filterKey, { urgent: isEsc })) return null;
    const icon = isEsc ? "⚠" : "✅";
    const heading = isEsc
      ? `Агент-доводчик эскалировал пайп (${attempt}/${maxAttempts})`
      : `Агент-доводчик довёл пайп до успеха (попыток: ${attempt})`;
    const safeName = escapeHtml(this.#safeText(pipeName || workflowId));
    const safeSum = summary ? `\n${escapeHtml(truncateForTelegram(this.#safeText(summary), { maxLen: 2600 }).text)}` : "";
    const runLink = this.#portalHref(`/temporal/run/${encodeURIComponent(workflowId)}`);
    const chatLink = sessionId ? this.#portalHref(`/chat/${encodeURIComponent(sessionId)}`) : null;
    const rows = [];
    if (runLink) rows.push([{ text: "Открыть запуск в портале", url: runLink }]);
    if (chatLink) rows.push([{ text: "Открыть чат доводчика", url: chatLink }]);
    const html = `<b>${icon} ${escapeHtml(heading)}</b>\n<b>${safeName}</b>${safeSum}`;
    const msgs = await this.#broadcastHtml(html, rows.length ? { inline_keyboard: rows } : undefined);
    return { sent: msgs.length };
  }

  notifyTurnOutcome({ sessionID, dir = null, projectName = "", kind = "done", snippet = "", title = "" }) {
    const isErr = kind !== "done";
    const filterKey = isErr ? "turnError" : "turnDone";
    if (!this.#canSend(filterKey, { urgent: isErr })) return false;
    const item = {
      sessionID,
      project: this.#safeText(projectName || (dir ? path.basename(dir) : "проект")),
      title: this.#safeText(title || sessionID),
      kind,
      snippet: this.#safeText(snippet || ""),
    };
    this.#digestQueue.push(item);
    if (!this.#digestTimer) {
      this.#digestTimer = setTimeout(() => {
        this.#digestTimer = null;
        void this.flushDigest();
      }, this.#digestWindowMs);
      this.#digestTimer.unref?.();
    }
    return true;
  }

  async flushDigest() {
    if (this.#digestTimer) {
      clearTimeout(this.#digestTimer);
      this.#digestTimer = null;
    }
    const items = this.#digestQueue.splice(0);
    if (items.length === 0) return 0;

    if (items.length <= 3) {
      for (const it of items) {
        const icon = it.kind === "done" ? "✅" : "❌";
        const heading = it.kind === "done" ? "Ход завершён" : `Ошибка хода (${it.kind})`;
        const snip = it.snippet ? `\n${escapeHtml(truncateForTelegram(it.snippet, { maxLen: 2600 }).text)}` : "";
        const link = it.sessionID ? this.#portalHref(`/chat/${encodeURIComponent(it.sessionID)}`) : null;
        const linkLine = link ? `\n<a href="${escapeHtml(link)}">Открыть чат в портале</a>` : "";
        const html = `<b>${icon} ${escapeHtml(heading)}</b> · ${escapeHtml(it.project)}\n<i>${escapeHtml(it.title)}</i>${snip}${linkLine}`;
        await this.#broadcastHtml(html);
      }
      return items.length;
    }

    // Collapse >3 burst events into a single digest (N-8)
    const lines = items.slice(0, 15).map((it) => {
      const icon = it.kind === "done" ? "✅" : "❌";
      const s = it.snippet ? ` — ${truncateForTelegram(it.snippet, { maxLen: 90 }).text}` : "";
      return `${icon} <b>${escapeHtml(it.project)}</b>: ${escapeHtml(it.title)}${escapeHtml(s)}`;
    });
    if (items.length > 15) lines.push(`… и ещё ${items.length - 15}`);
    const body = truncateForTelegram(lines.join("\n"), { maxLen: 3600 }).text;
    const link = this.#portalHref("/board");
    const linkLine = link ? `\n\n<a href="${escapeHtml(link)}">Открыть доску внимания</a>` : "";
    await this.#broadcastHtml(`<b>📋 Сводка (${items.length} событий)</b>\n${body}${linkLine}`);
    return 1;
  }

  // ---- Formatters ----------------------------------------------------------

  #formatBoard(summary) {
    if (!summary) return "<b>Доска внимания</b>\nДанные недоступны.";
    const c = summary.counts ?? {};
    const lines = [
      "<b>📋 Доска внимания</b>",
      `• Ждут ответа: <b>${c.needs ?? 0}</b>`,
      `• Работают сейчас: <b>${c.working ?? 0}</b>`,
      `• Упали / ошибка: <b>${c.failed ?? 0}</b>`,
      `• Готово: <b>${c.done ?? 0}</b>`,
    ];
    if (Array.isArray(summary.topItems) && summary.topItems.length > 0) {
      lines.push("");
      for (const it of summary.topItems.slice(0, 6)) {
        lines.push(`— <code>${escapeHtml(it.id || "")}</code> ${escapeHtml(this.#safeText(it.title || ""))}`);
      }
    }
    const link = this.#portalHref("/board");
    if (link) lines.push(`\n<a href="${escapeHtml(link)}">Открыть в портале</a>`);
    return lines.join("\n");
  }

  #formatStatus(st) {
    if (!st) return "<b>Статус сервера</b>\nДанные недоступны.";
    const lines = [
      "<b>🖥 Статус Teleharness</b>",
      `• Версия: <code>${escapeHtml(st.version || "—")}</code>`,
      `• Активных ходов: <b>${st.busyCount ?? 0}</b>`,
      `• Состояние: ${st.degraded ? "⚠️ degraded" : "✅ ok"}`,
    ];
    if (Array.isArray(st.activeIds) && st.activeIds.length > 0) {
      lines.push(`• ID: ${st.activeIds.slice(0, 5).map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}`);
    }
    return lines.join("\n");
  }

  #helpHtml() {
    return [
      "<b>Команды Teleharness</b>",
      "• <code>/board</code> (<code>/доска</code>) — сводка Attention Board",
      "• <code>/status</code> (<code>/статус</code>) — активные ходы и сервер",
      "• <code>/new &lt;проект&gt; &lt;задача&gt;</code> — создать чат и запустить ход",
      "• <code>/stop &lt;id&gt;</code> — остановить ход",
      "• <code>/mute 1h</code> / <code>/unmute</code> — пауза уведомлений",
      "• <code>/help</code> — эта справка",
    ].join("\n");
  }
}
