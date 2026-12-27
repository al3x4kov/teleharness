// Browser-only demo shim for Teleharness on GitHub Pages (/teleharness/demo/).
// Runs synchronously before app.js and intercepts /teleharness/api/* fetch,
// EventSource, XMLHttpRequest (/upload), and ServiceWorker registration so the
// real Teleharness SPA works with zero backend and zero console errors.

import FIXTURES from "virtual:demo-fixtures";
import { mockTemporal } from "../../lib/mock-temporal.js";
import { mock249 } from "../../lib/mock-249.js";
import { mockV219, subscribeTerminalStream } from "../../lib/mock-v219.js";

if (typeof globalThis.Buffer === "undefined") {
  globalThis.Buffer = {
    byteLength(input) {
      return new TextEncoder().encode(String(input ?? "")).length;
    },
  };
}

const DEMO_VERSION =
  typeof __TELEHARNESS_DEMO_VERSION__ === "string" ? __TELEHARNESS_DEMO_VERSION__ : "2.27.11";

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Prevent SW registration on GitHub Pages (avoids 404 on /teleharness/sw.js and
// avoids claiming scope /teleharness/ over the landing page).
try {
  if (typeof navigator !== "undefined" && navigator.serviceWorker && typeof navigator.serviceWorker.register === "function") {
    const origRegister = navigator.serviceWorker.register.bind(navigator.serviceWorker);
    navigator.serviceWorker.register = function patchedRegister(scriptURL, options) {
      if (String(scriptURL || "").includes("/teleharness/sw.js")) {
        return Promise.resolve(null);
      }
      return origRegister(scriptURL, options);
    };
  }
} catch {}

// --- In-memory demo state ----------------------------------------------------
const sessions = Array.isArray(FIXTURES["sessions.json"]) ? clone(FIXTURES["sessions.json"]) : [];
const messagesBySession = new Map();
const dialogs = Array.isArray(FIXTURES["dialogs.json"]) ? clone(FIXTURES["dialogs.json"]) : [];
const busySessions = new Map(); // sid -> { type: "busy" }
const activeTurnTimers = new Map(); // sid -> Set<timeoutId>

let mockPins = [];
let mockSystemPrompt = "";
let mockLang = null;
let mockTaintEnabled = true;
const mockAutoRelay = { on: false, order: [] };
let seqCounter = 100;

function nextId(prefix) {
  seqCounter += 1;
  return `${prefix}_demo_${Date.now().toString(36)}_${seqCounter.toString(36)}`;
}

function getSessionMessages(sid) {
  if (messagesBySession.has(sid)) return messagesBySession.get(sid);
  const key = `messages-${sid}.json`;
  if (Object.prototype.hasOwnProperty.call(FIXTURES, key)) {
    const list = clone(FIXTURES[key]);
    messagesBySession.set(sid, Array.isArray(list) ? list : []);
    return messagesBySession.get(sid);
  }
  if (sessions.some((s) => s.id === sid)) {
    const list = [];
    messagesBySession.set(sid, list);
    return list;
  }
  return null;
}

// --- Pure-JS chat search (mirrors lib/chat-search.js) ------------------------
function tokenizeQuery(q) {
  const raw = String(q ?? "").trim();
  const words = raw
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0)
    .slice(0, 8);
  return { raw, words };
}

function extractMessageText(m) {
  if (!m || typeof m !== "object") return null;
  const info = m.info ?? {};
  const parts = Array.isArray(m.parts) ? m.parts : [];
  const chunks = [];
  for (const pt of parts) {
    if (pt && (pt.type === "text" || pt.type === "reasoning") && typeof pt.text === "string" && pt.text.trim()) {
      chunks.push(pt.text.trim());
    }
  }
  if (chunks.length === 0) return null;
  return {
    mid: info.id ?? "",
    role: info.role ?? "assistant",
    created: Number(info.time?.created ?? 0) || 0,
    text: chunks.join("\n"),
  };
}

function buildSnippet(text, words) {
  const src = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!src) return "";
  const low = src.toLowerCase();
  let pos = -1;
  for (const w of words) {
    const idx = low.indexOf(w);
    if (idx >= 0 && (pos < 0 || idx < pos)) pos = idx;
  }
  const start = Math.max(0, (pos >= 0 ? pos : 0) - 48);
  const end = Math.min(src.length, start + 160);
  return `${start > 0 ? "…" : ""}${src.slice(start, end)}${end < src.length ? "…" : ""}`;
}

// --- Synthetic Git panel (mirrors lib/mock.js) -------------------------------
const DEMO_REPO = "/home/dev/projects/api-server";
const DEMO_REPO_SIDS = new Set([
  "ses_demo_auth_refactor",
  "ses_demo_ci_node22",
  "ses_demo_slow_join",
  "ses_demo_precommit",
  "ses_demo_codex_flaky_test",
  "ses_demo_orders_migration",
]);
const DEMO_PATCHES = {
  "src/auth/session.ts": [
    "diff --git a/src/auth/session.ts b/src/auth/session.ts",
    "--- a/src/auth/session.ts",
    "+++ b/src/auth/session.ts",
    "@@ -1,12 +1,14 @@",
    ' import type { Request, Response } from "express";',
    '-import { decodeJwt, isExpired } from "./jwt";',
    '+import { readToken, refreshIfNeeded, validToken } from "./token";',
    ' import { setSessionCookie } from "./cookies";',
    " ",
    " export async function handleSession(req: Request, res: Response) {",
    "-  const raw = req.headers.authorization?.slice(7) ?? req.cookies.session;",
    "-  if (!raw) return res.status(401).end();",
    "-  const token = decodeJwt(raw);",
    "-  if (!token || isExpired(token)) return res.status(401).end();",
    "+  const raw = readToken(req);",
    "+  const token = raw && (await validToken(raw));",
    "+  if (!token) return res.status(401).end();",
    "+  if (await refreshIfNeeded(token)) setSessionCookie(res, raw);",
    "   res.locals.user = token.sub;",
    "   return true;",
    " }",
    "+",
    "+export const SESSION_TTL_MINUTES = 30;",
    "",
  ].join("\n"),
  "src/auth/token.ts": [
    "diff --git a/src/auth/token.ts b/src/auth/token.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/auth/token.ts",
    "@@ -0,0 +1,3 @@",
    "+export function readToken(req: Request): string | null { /* ... */ }",
    "+export async function validToken(raw: string) { /* ... */ }",
    "+export async function refreshIfNeeded(token: Token) { /* ... */ }",
    "",
  ].join("\n"),
};
const demoGit = {
  pushAllowed: true,
  authorName: "Demo User",
  authorEmail: "demo-user@teleharness.local",
  messageLang: "ui",
  preselect: "modified",
  committed: false,
};

function demoGitStatus() {
  const files = demoGit.committed
    ? []
    : [
        { path: "src/auth/session.ts", status: "M", staged: false, additions: 7, deletions: 5 },
        { path: "src/auth/token.ts", status: "?", staged: false, additions: 3, deletions: 0 },
      ];
  return {
    repo: true,
    root: DEMO_REPO,
    branch: "feature/auth-refresh",
    detached: false,
    upstream: "origin/feature/auth-refresh",
    ahead: demoGit.committed ? 2 : 1,
    behind: 0,
    lastCommit: demoGit.committed
      ? { hash: "4e7a91c", subject: demoGit.committed, at: Date.now() - 5_000 }
      : { hash: "9f3c2e1", subject: "feat(auth): session middleware", at: Date.now() - 2 * 3600_000 },
    files,
    filesTruncated: false,
    pushAllowed: demoGit.pushAllowed,
  };
}

// --- In-browser SSE EventSource bus ------------------------------------------
const openStreams = new Set();
let eventSeq = 10;

function emitEvent(evt) {
  eventSeq += 1;
  const payload = JSON.stringify({ id: `demo.${eventSeq}`, ...evt });
  for (const es of openStreams) {
    if (es.readyState === 1) es._deliver(payload);
  }
}

const OrigEventSource = typeof globalThis.EventSource === "function" ? globalThis.EventSource : null;

class DemoEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;

  constructor(url, init) {
    const resolved = new URL(String(url), location.href);
    const termMatch = resolved.pathname.match(/^\/teleharness\/api\/terminal\/sessions\/([^/]+)\/stream$/);
    const journalMatch = resolved.pathname === "/teleharness/api/host/systemd/journal/stream";
    if (!resolved.pathname.startsWith("/teleharness/api/event") && !termMatch && !journalMatch && OrigEventSource) {
      return new OrigEventSource(url, init);
    }
    this.CONNECTING = 0;
    this.OPEN = 1;
    this.CLOSED = 2;
    this.url = resolved.href;
    this.withCredentials = Boolean(init?.withCredentials);
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this._listeners = new Map();
    this._unsubTerm = null;
    if (!termMatch && !journalMatch) openStreams.add(this);

    this._openTimer = setTimeout(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      const openEvt = new Event("open");
      if (typeof this.onopen === "function") this.onopen(openEvt);
      this._emitType("open", openEvt);
      if (termMatch) {
        const sid = decodeURIComponent(termMatch[1]);
        this._unsubTerm = subscribeTerminalStream(sid, (evt) => this._deliver(JSON.stringify(evt)));
      } else if (journalMatch) {
        this._deliver(JSON.stringify({ text: new Date().toISOString() + " host teleharness-web[1042]: live journal stream attached (demo)", level: "info", redacted: false }));
      } else {
        this._deliver(JSON.stringify({ id: "demo.1", type: "server.connected", properties: {} }));
        this._deliver(JSON.stringify({ id: "demo.2", type: "server.heartbeat", properties: {} }));
      }
    }, 20);
  }

  addEventListener(type, fn) {
    if (typeof fn !== "function") return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(evt) {
    this._emitType(evt.type, evt);
    return true;
  }

  _emitType(type, evt) {
    const set = this._listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn.call(this, evt);
      } catch {}
    }
  }

  _deliver(data) {
    if (this.readyState !== 1) return;
    const msgEvt = new MessageEvent("message", { data });
    if (typeof this.onmessage === "function") {
      try {
        this.onmessage(msgEvt);
      } catch {}
    }
    this._emitType("message", msgEvt);
  }

  close() {
    if (this._openTimer) clearTimeout(this._openTimer);
    this.readyState = 2;
    openStreams.delete(this);
    if (this._unsubTerm) { try { this._unsubTerm(); } catch {} this._unsubTerm = null; }
  }
}

globalThis.EventSource = DemoEventSource;

// --- Interactive demo turn simulator -----------------------------------------
function currentLang() {
  try {
    const l = localStorage.getItem("teleharness.lang") || document.documentElement.lang;
    return l === "ru" ? "ru" : "en";
  } catch {
    return "en";
  }
}

function buildDemoReply(promptText, session, lang) {
  const clean = String(promptText ?? "").replace(/\s+/g, " ").trim();
  const excerpt = clean.length > 110 ? `${clean.slice(0, 107)}…` : clean;
  const title = session?.title || (lang === "ru" ? "новый чат" : "new chat");

  if (lang === "ru") {
    return [
      excerpt
        ? `Получил запрос: **«${excerpt}»** (чат *${title}*).`
        : `Сообщение получено в чате *${title}*.`,
      "",
      "Вы сейчас в **интерактивной браузерной песочнице Teleharness** на GitHub Pages — реальные CLI-агенты здесь не подключены, ответы имитируются прямо в браузере без сервера и ключей.",
      "",
      "Что можно покликать прямо здесь:",
      "- **Доска внимания** (`#/board`) — запросы разрешений, диффы и статусы агентов",
      "- **Diff Review и Worktrees** (`#/board/review`, `#/projects`) — просмотр патчей и веток",
      "- **Temporal-пайплайны** (`#/temporal`) — многошаговые запуски, расписания и триггеры GitHub",
      "- **Расходы и Настройки** (`#/settings/costs`, `#/settings`) — тёмная/светлая тема, язык RU/EN",
      "",
      "Чтобы подключить свои **Claude Code, Codex, Gemini (ACP) или OpenCode** локально:",
      "```bash",
      "npx teleharness --demo",
      "# или полный стек в Docker: https://github.com/al3x4kov/teleharness",
      "```",
    ].join("\n");
  }

  return [
    excerpt
      ? `Got your prompt: **"${excerpt}"** (chat *${title}*).`
      : `Message received in *${title}*.`,
    "",
    "You're running the **Teleharness browser sandbox** on GitHub Pages — no live coding CLI is attached here, so replies are simulated locally in your browser with zero server or API keys.",
    "",
    "Explore the full interface right here:",
    "- **Attention Board** (`#/board`) — permission prompts, diffs, and running agents",
    "- **Diff Review & Worktrees** (`#/board/review`, `#/projects`) — inspect patches and isolated branches",
    "- **Temporal Pipelines** (`#/temporal`) — multi-step runs, schedules, and GitHub triggers",
    "- **Costs & Settings** (`#/settings/costs`, `#/settings`) — light/dark theme and EN/RU UI",
    "",
    "To connect your real local **Claude Code, Codex, Gemini (ACP), or OpenCode**:",
    "```bash",
    "npx teleharness --demo",
    "# or full Docker stack: https://github.com/al3x4kov/teleharness",
    "```",
  ].join("\n");
}

function clearTurnTimers(sid) {
  const set = activeTurnTimers.get(sid);
  if (!set) return;
  for (const id of set) clearTimeout(id);
  set.clear();
  activeTurnTimers.delete(sid);
}

function scheduleTurn(sid, delay, fn) {
  if (!activeTurnTimers.has(sid)) activeTurnTimers.set(sid, new Set());
  const set = activeTurnTimers.get(sid);
  const id = setTimeout(() => {
    set.delete(id);
    fn();
  }, delay);
  set.add(id);
}

function runDemoPrompt(sid, body) {
  clearTurnTimers(sid);
  let session = sessions.find((s) => s.id === sid);
  const now = Date.now();
  if (!session) {
    session = {
      id: sid,
      slug: "demo-chat",
      projectID: "global",
      directory: "/home/dev/projects/api-server",
      title: "",
      time: { created: now, updated: now },
      teleharness: { model: body?.model ?? null, agent: body?.agent ?? null, prompted: true },
    };
    sessions.unshift(session);
  }

  const list = getSessionMessages(sid) ?? [];
  messagesBySession.set(sid, list);

  const rawParts = Array.isArray(body?.parts) ? body.parts : [];
  const promptText = rawParts
    .filter((pt) => pt && pt.type === "text" && typeof pt.text === "string")
    .map((pt) => pt.text)
    .join("\n")
    .trim();

  const userMid = nextId("msg");
  const model = body?.model && typeof body.model === "object"
    ? body.model
    : session.teleharness?.model ?? { providerID: "anthropic", modelID: "claude-opus-5-5" };

  const userParts = rawParts.length > 0
    ? rawParts.map((pt) => ({
        id: nextId("prt"),
        sessionID: sid,
        messageID: userMid,
        ...pt,
      }))
    : [{ id: nextId("prt"), sessionID: sid, messageID: userMid, type: "text", text: promptText || "Hello" }];

  const userMsg = {
    info: {
      id: userMid,
      sessionID: sid,
      role: "user",
      time: { created: now },
      summary: { diffs: [] },
      model,
    },
    parts: userParts,
  };
  list.push(userMsg);

  if (!session.title && promptText) {
    session.title = promptText.length > 48 ? `${promptText.slice(0, 47)}…` : promptText;
  }
  session.time = { ...(session.time ?? {}), created: session.time?.created ?? now, updated: now };
  session.teleharness = { ...(session.teleharness ?? {}), model, prompted: true };

  busySessions.set(sid, { type: "busy" });

  // Emit user message + busy status right away
  scheduleTurn(sid, 15, () => {
    emitEvent({ type: "session.updated", properties: { info: clone(session) } });
    emitEvent({ type: "session.status", properties: { sessionID: sid, status: { type: "busy" } } });
    emitEvent({ type: "message.updated", properties: { sessionID: sid, info: clone(userMsg.info) } });
    for (const part of userMsg.parts) {
      emitEvent({
        type: "message.part.updated",
        properties: { sessionID: sid, messageID: userMid, part: clone(part) },
      });
    }
  });

  // Stream assistant reply in 3 quick chunks
  const asstMid = nextId("msg");
  const textPartId = nextId("prt");
  const replyText = buildDemoReply(promptText, session, currentLang());
  const c1 = Math.max(1, Math.floor(replyText.length * 0.35));
  const c2 = Math.max(c1 + 1, Math.floor(replyText.length * 0.72));
  const chunks = [replyText.slice(0, c1), replyText.slice(c1, c2), replyText.slice(c2)];

  const asstMsg = {
    info: {
      id: asstMid,
      sessionID: sid,
      role: "assistant",
      time: { created: now + 120 },
      parentID: userMid,
      modelID: model.modelID ?? "claude-opus-5-5",
      providerID: model.providerID ?? "anthropic",
      path: { cwd: session.directory || DEMO_REPO, root: session.directory || DEMO_REPO },
      cost: 0,
      tokens: { total: 420, input: 180, output: 240, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
    },
    parts: [
      {
        id: textPartId,
        sessionID: sid,
        messageID: asstMid,
        type: "text",
        text: "",
        time: { start: now + 120 },
      },
    ],
  };

  scheduleTurn(sid, 140, () => {
    list.push(asstMsg);
    emitEvent({ type: "message.updated", properties: { sessionID: sid, info: clone(asstMsg.info) } });
    asstMsg.parts[0].text = chunks[0];
    emitEvent({
      type: "message.part.updated",
      properties: { sessionID: sid, messageID: asstMid, part: clone(asstMsg.parts[0]) },
    });
  });

  scheduleTurn(sid, 280, () => {
    asstMsg.parts[0].text += chunks[1];
    emitEvent({
      type: "message.part.delta",
      properties: { sessionID: sid, messageID: asstMid, partID: textPartId, field: "text", delta: chunks[1] },
    });
  });

  scheduleTurn(sid, 420, () => {
    const doneAt = Date.now();
    asstMsg.parts[0].text += chunks[2];
    asstMsg.parts[0].time = { start: now + 120, end: doneAt };
    asstMsg.info.time.completed = doneAt;
    session.time.updated = doneAt;
    busySessions.delete(sid);

    emitEvent({
      type: "message.part.updated",
      properties: { sessionID: sid, messageID: asstMid, part: clone(asstMsg.parts[0]) },
    });
    emitEvent({ type: "message.updated", properties: { sessionID: sid, info: clone(asstMsg.info) } });
    emitEvent({ type: "session.status", properties: { sessionID: sid, status: { type: "idle" } } });
    emitEvent({ type: "session.idle", properties: { sessionID: sid } });
    emitEvent({ type: "session.updated", properties: { info: clone(session) } });
  });
}

// --- Node req/res adapter for mockTemporal & mock249 -------------------------
function runNodeMock(handler, reqInfo, url, p) {
  return new Promise((resolve) => {
    let status = 200;
    let headers = { "content-type": "application/json" };
    let settled = false;

    const finish = (bodyText) => {
      if (settled) return;
      settled = true;
      resolve(new Response(bodyText ?? "", { status, headers }));
    };

    const fakeReq = {
      method: reqInfo.method,
      url: url.pathname + url.search,
      headers: reqInfo.headers,
      _rawText: reqInfo.rawText,
    };

    const fakeRes = {
      writeHead(code, hdrs) {
        status = code;
        if (hdrs && typeof hdrs === "object") headers = { ...headers, ...hdrs };
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk) {
        finish(chunk == null ? "" : String(chunk));
      },
      destroy() {
        status = 500;
        finish(JSON.stringify({ error: "demo handler error" }));
      },
    };

    const sendJson = (res, code, text) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(text);
    };

    const readBody = async (req) => {
      const txt = req._rawText ?? "";
      if (!txt) return {};
      try {
        return JSON.parse(txt);
      } catch {
        return txt;
      }
    };

    const handled = handler(fakeReq, fakeRes, url, p, { sendJson, readBody });
    if (!handled) {
      settled = true;
      resolve(null);
    }
  });
}

// --- Main fetch router for /teleharness/api/* --------------------------------
function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function readInitBody(input, init) {
  let rawText = "";
  if (init && init.body != null) {
    if (typeof init.body === "string") rawText = init.body;
    else if (init.body instanceof URLSearchParams) rawText = init.body.toString();
    else if (typeof Blob !== "undefined" && init.body instanceof Blob) rawText = await init.body.text();
    else if (init.body instanceof ArrayBuffer || ArrayBuffer.isView(init.body)) {
      rawText = new TextDecoder().decode(init.body);
    }
  } else if (typeof Request !== "undefined" && input instanceof Request && input.method !== "GET" && input.method !== "HEAD") {
    try {
      rawText = await input.clone().text();
    } catch {}
  }
  return rawText;
}

function parseJsonSafe(rawText) {
  if (!rawText) return {};
  try {
    return JSON.parse(rawText);
  } catch {
    return {};
  }
}

async function handleApi(input, init, url) {
  const method = String(
    (init && init.method) || (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET"),
  ).toUpperCase();
  const p = url.pathname;
  const rawText = method === "GET" || method === "HEAD" ? "" : await readInitBody(input, init);
  const body = () => parseJsonSafe(rawText);
  const reqHeaders = { host: location.host };

  // 1. Auth, health, push, diagnostics, presence
  if (p === "/teleharness/api/auth/me") {
    return jsonResponse({ user: { id: "demo", name: "Demo", role: "admin", lang: mockLang } });
  }
  if (p === "/teleharness/api/auth/logout") {
    return jsonResponse({ ok: true });
  }
  if (method === "POST" && p === "/teleharness/api/auth/pair") {
    const code = `demo${Math.random().toString(36).slice(2, 12)}`;
    return jsonResponse({
      configured: true,
      url: `${location.origin}${location.pathname}#/pair/${code}`,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
  }
  if (p === "/teleharness/api/healthz") {
    return jsonResponse({ ok: true, mock: true, demo: true, version: DEMO_VERSION });
  }
  if (p === "/teleharness/api/about") {
    return jsonResponse({
      version: DEMO_VERSION,
      opencodeVersion: "2.2.6",
      harness: { name: "slim", version: "3.0.7" },
      mock: true,
    });
  }
  if (p === "/teleharness/api/dircheck") return jsonResponse({ ok: true });
  if (p === "/teleharness/api/push/key") return jsonResponse({ enabled: false, publicKey: null, subscribed: false });
  if (p === "/teleharness/api/push/subscriptions") return jsonResponse({ subscriptions: [] });
  if (p.startsWith("/teleharness/api/push/")) return jsonResponse({ ok: false, reason: "demo" });
  if (p === "/teleharness/api/presence" || p === "/teleharness/api/diag/kb") return jsonResponse({ ok: true });
  if (p === "/teleharness/api/claude/permission") return jsonResponse({ ok: true });
  if (p === "/teleharness/api/file/exists") {
    const paths = url.searchParams.getAll("p");
    return jsonResponse({ exists: paths.map(() => false) });
  }

  // 2. Git panel routes (mirrors lib/mock.js mockGit)
  if (p === "/teleharness/api/me/git") {
    if (method === "GET") {
      const { committed: _c, ...settings } = demoGit;
      return jsonResponse(settings);
    }
    if (method === "PUT") {
      const b = body();
      for (const k of ["authorName", "authorEmail", "messageLang", "preselect", "pushAllowed"]) {
        if (b && b[k] !== undefined) demoGit[k] = b[k];
      }
      const { committed: _c, ...next } = demoGit;
      return jsonResponse(next);
    }
    return jsonResponse({ error: "method not allowed" }, 405);
  }
  if (p.startsWith("/teleharness/api/git/")) {
    const dir = url.searchParams.get("dir") ?? "";
    const sid = url.searchParams.get("session") ?? "";
    const inRepo = dir === DEMO_REPO || DEMO_REPO_SIDS.has(sid);
    if (method === "GET" && p === "/teleharness/api/git/status") {
      return jsonResponse(inRepo ? demoGitStatus() : { repo: false });
    }
    if (method === "GET" && p === "/teleharness/api/git/diff") {
      const file = url.searchParams.get("file") ?? "";
      const patch = inRepo && !demoGit.committed ? DEMO_PATCHES[file] : null;
      if (!patch) return jsonResponse({ file, patch: "", additions: 0, deletions: 0, binary: false, truncated: false });
      const lines = patch.split("\n");
      const additions = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
      const deletions = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
      return jsonResponse({ file, patch, additions, deletions, binary: false, truncated: false });
    }
    if (method === "GET" && p === "/teleharness/api/git/branches") {
      return jsonResponse({
        repo: true,
        current: "feature/auth-refresh",
        detached: false,
        canSwitch: true,
        canFetch: true,
        local: [
          { name: "feature/auth-refresh", current: true, upstream: "origin/feature/auth-refresh", ahead: 1, behind: 0, gone: false, oid: "9f3c2e1", at: Date.now() - 60_000, subject: "feat(auth): session middleware", checkedOutElsewhere: false, worktreePath: DEMO_REPO },
          { name: "main", current: false, upstream: "origin/main", ahead: 0, behind: 0, gone: false, oid: "abc1234", at: Date.now() - 3600_000, subject: "feat: multi-repo api", checkedOutElsewhere: false, worktreePath: DEMO_REPO },
        ],
        remote: [
          { name: "origin/main", remote: "origin", shortName: "main", oid: "abc1234", at: Date.now() - 3600_000, subject: "feat: multi-repo api", hasLocal: true },
          { name: "origin/hotfix/panic", remote: "origin", shortName: "hotfix/panic", oid: "fed9876", at: Date.now() - 1800_000, subject: "fix: panic", hasLocal: false },
        ],
        worktrees: [
          { path: DEMO_REPO, label: "api-server", head: "9f3c2e1", branch: "feature/auth-refresh", detached: false, bare: false, locked: false, prunable: false, isMain: true, isCurrent: true },
        ],
      });
    }
    if (method === "POST") {
      if (!inRepo) return jsonResponse({ repo: false });
      const b = body();
      if (p === "/teleharness/api/git/fetch") {
        return jsonResponse({ ok: true, repo: true, current: "feature/auth-refresh", detached: false, canSwitch: true, canFetch: true, local: [], remote: [], worktrees: [] });
      }
      if (p === "/teleharness/api/git/switch") {
        return jsonResponse({ ok: true, branch: typeof b?.branch === "string" ? b.branch : "main", created: Boolean(b?.create) });
      }
      if (p === "/teleharness/api/git/suggest-message") {
        return jsonResponse({
          message:
            "refactor(auth): move token checks into token.ts\n\nhandleSession reads, validates and refreshes the token through the new helpers;\nthe session cookie is renewed when the token is refreshed.",
        });
      }
      if (p === "/teleharness/api/git/commit") {
        const files = Array.isArray(b?.files) ? b.files : [];
        const subject = String(b?.message ?? "").split("\n")[0] || "demo commit";
        demoGit.committed = subject;
        return jsonResponse({ hash: "4e7a91c", subject, files });
      }
      if (p === "/teleharness/api/git/push") {
        return jsonResponse({ ok: true, pushed: demoGitStatus().ahead });
      }
      return jsonResponse({ error: "unknown route" }, 404);
    }
    return jsonResponse({ error: "method not allowed" }, 405);
  }

  // 3. Shared Temporal + 2.4.9 mocks (Attention Board, Review, Worktrees, Costs, ACP, etc.)
  const reqInfo = { method, headers: reqHeaders, rawText };
  const tempRes = await runNodeMock(mockTemporal, reqInfo, url, p);
  if (tempRes) return tempRes;
  const m249Res = await runNodeMock(mock249, reqInfo, url, p);
  if (m249Res) return m249Res;
  const m219Res = await runNodeMock(mockV219, reqInfo, url, p);
  if (m219Res) return m219Res;

  // 4. Interactive session & dialog routes
  const promptMatch = p.match(/^\/teleharness\/api\/session\/([^/]+)\/prompt(?:_async)?$/);
  if (method === "POST" && promptMatch) {
    const sid = decodeURIComponent(promptMatch[1]);
    runDemoPrompt(sid, body());
    return new Response(null, { status: 204 });
  }

  const abortMatch = p.match(/^\/teleharness\/api\/session\/([^/]+)\/abort$/);
  if (method === "POST" && abortMatch) {
    const sid = decodeURIComponent(abortMatch[1]);
    clearTurnTimers(sid);
    busySessions.delete(sid);
    emitEvent({ type: "session.status", properties: { sessionID: sid, status: { type: "idle" } } });
    emitEvent({ type: "session.idle", properties: { sessionID: sid } });
    return jsonResponse(true);
  }

  const relayMatch = p.match(/^\/teleharness\/api\/session\/([^/]+)\/relay$/);
  if (method === "POST" && relayMatch) {
    const sid = decodeURIComponent(relayMatch[1]);
    const b = body();
    const s = sessions.find((x) => x.id === sid);
    if (s) {
      const nextModel = b?.model ?? (b?.providerID && b?.modelID ? { providerID: b.providerID, modelID: b.modelID } : s.teleharness?.model ?? null);
      s.teleharness = {
        ...(s.teleharness ?? {}),
        model: nextModel,
        relays: [
          ...(Array.isArray(s.teleharness?.relays) ? s.teleharness.relays : []),
          { at: Date.now(), from: s.teleharness?.model ?? null, to: nextModel, reason: b?.reason ?? "manual" },
        ],
      };
      emitEvent({ type: "session.updated", properties: { info: clone(s) } });
      return jsonResponse({ ok: true, session: clone(s) });
    }
    return jsonResponse({ ok: true });
  }

  const dialogReply = p.match(/^\/teleharness\/api\/(question|permission)\/([^/]+)\/reply$/);
  if (method === "POST" && dialogReply) {
    const kind = dialogReply[1];
    const reqId = decodeURIComponent(dialogReply[2]);
    const b = body();
    const okShape =
      kind === "question" &&
      Array.isArray(b?.answers) &&
      b.answers.every((a) => Array.isArray(a) && a.every((x) => typeof x === "string"));
    const okPerm = kind === "permission" && ["once", "always", "reject"].includes(b?.reply);
    if (!okShape && !okPerm) {
      return jsonResponse({ name: "BadRequest", data: { message: "mock: invalid reply shape" } }, 400);
    }
    const idx = dialogs.findIndex((d) => d.id === reqId);
    let sid = null;
    if (idx >= 0) {
      sid = dialogs[idx].sessionID;
      dialogs.splice(idx, 1);
    }
    emitEvent({
      type: kind === "permission" ? "permission.replied" : "question.replied",
      properties: { requestID: reqId, sessionID: sid },
    });
    return jsonResponse(true);
  }

  if (method === "POST" && p === "/teleharness/api/session") {
    const b = body();
    const now = Date.now();
    const model = b.model && typeof b.model === "object" ? b.model : null;
    const s = {
      id: nextId("ses"),
      slug: "new-chat",
      projectID: "global",
      directory: url.searchParams.get("directory") || (typeof b.directory === "string" && b.directory) || "/home/dev/projects/api-server",
      title: typeof b.title === "string" ? b.title : "",
      time: { created: now, updated: now },
      teleharness: { model, agent: typeof b.agent === "string" ? b.agent : null, prompted: false },
    };
    sessions.unshift(s);
    messagesBySession.set(s.id, []);
    emitEvent({ type: "session.created", properties: { info: clone(s) } });
    return jsonResponse(s);
  }

  if (method === "POST" && p === "/teleharness/api/upload") {
    return jsonResponse({ name: url.searchParams.get("name") ?? "file", size: rawText.length });
  }
  if (method === "DELETE" && p === "/teleharness/api/upload") {
    return jsonResponse({ ok: true });
  }

  const sessionOne = p.match(/^\/teleharness\/api\/session\/([^/]+)$/);
  if (sessionOne) {
    const sid = decodeURIComponent(sessionOne[1]);
    if (method === "DELETE") {
      clearTurnTimers(sid);
      busySessions.delete(sid);
      const idx = sessions.findIndex((x) => x.id === sid);
      if (idx >= 0) sessions.splice(idx, 1);
      messagesBySession.delete(sid);
      return jsonResponse(true);
    }
    if (method === "PATCH") {
      const b = body();
      const cur = sessions.find((x) => x.id === sid);
      if (cur) {
        if (typeof b?.title === "string") cur.title = b.title;
        if (b?.model && typeof b.model === "object") {
          cur.teleharness = { ...(cur.teleharness ?? {}), model: b.model };
        }
        if (typeof b?.agent === "string" || b?.agent === null) {
          cur.teleharness = { ...(cur.teleharness ?? {}), agent: b.agent };
        }
        emitEvent({ type: "session.updated", properties: { info: clone(cur) } });
      }
      return jsonResponse(cur ?? { id: sid, title: b?.title ?? "" });
    }
    if (method === "GET") {
      const cur = sessions.find((x) => x.id === sid);
      return cur ? jsonResponse(cur) : jsonResponse({ error: "not_found" }, 404);
    }
  }

  if (method === "PUT" && p === "/teleharness/api/me/pins") {
    const b = body();
    mockPins = Array.isArray(b?.ids) ? b.ids.slice(0, 20) : [];
    return jsonResponse({ ids: mockPins, max: 20 });
  }
  if (method === "PUT" && p === "/teleharness/api/me/system-prompt") {
    const b = body();
    mockSystemPrompt = typeof b?.text === "string" ? b.text.slice(0, 4000) : "";
    return jsonResponse({ text: mockSystemPrompt, max: 4000 });
  }
  if (method === "PUT" && p === "/teleharness/api/me/auto-relay") {
    const b = body();
    if (typeof b?.on === "boolean") mockAutoRelay.on = b.on;
    if (Array.isArray(b?.order)) mockAutoRelay.order = b.order.slice(0, 3);
    return jsonResponse({ ...mockAutoRelay, max: 3 });
  }
  if (method === "PUT" && p === "/teleharness/api/me/lang") {
    const b = body();
    mockLang = typeof b?.lang === "string" && b.lang.trim() ? b.lang.trim() : null;
    return jsonResponse({ lang: mockLang });
  }
  if (method === "PUT" && p === "/teleharness/api/security/firewall/taint") {
    const b = body();
    if (typeof b?.enabled === "boolean") mockTaintEnabled = b.enabled;
    return jsonResponse({ ok: true, enabled: mockTaintEnabled, updatedAt: new Date().toISOString() });
  }
  if (method === "POST" && (p === "/teleharness/api/security/firewall/scan" || p === "/teleharness/api/security/firewall/pin" || p === "/teleharness/api/security/firewall/pin-all")) {
    return jsonResponse({ ok: true, scannedAt: new Date().toISOString() });
  }

  // Fallback for any other write in demo mode
  if (method !== "GET" && method !== "HEAD") {
    return jsonResponse({ mock: true });
  }

  // 5. GET routes (mirrors lib/mock.js)
  if (p === "/teleharness/api/me/lang") return jsonResponse({ lang: mockLang });
  if (p === "/teleharness/api/me/auto-relay") return jsonResponse({ ...mockAutoRelay, max: 3 });
  if (p === "/teleharness/api/me/pins") return jsonResponse({ ids: mockPins, max: 20 });
  if (p === "/teleharness/api/me/system-prompt") return jsonResponse({ text: mockSystemPrompt, max: 4000 });
  if (p === "/teleharness/api/workspaces") {
    const projects = [
      {
        directory: DEMO_REPO,
        name: "api",
        label: "billing / api",
        source: "root",
        pinned: true,
        isGit: true,
        isWorktree: false,
        branch: "feature/auth-refresh",
        hasOpenspec: true,
        openspecChanges: 2,
        stacks: ["node", "docker"],
        sessionCount: sessions.length,
      },
      {
        directory: "/home/dev/projects/payments/api",
        name: "api",
        label: "payments / api",
        source: "root",
        pinned: true,
        isGit: true,
        isWorktree: false,
        branch: "main",
        hasOpenspec: true,
        openspecChanges: 1,
        stacks: ["go", "docker"],
        sessionCount: 4,
      },
      {
        directory: "/home/dev/projects/ml-worker",
        name: "ml-worker",
        label: "ml-worker",
        source: "root",
        pinned: false,
        isGit: true,
        isWorktree: false,
        branch: "feat/batch-embed",
        hasOpenspec: false,
        openspecChanges: 0,
        stacks: ["python", "docker"],
        sessionCount: 2,
      },
    ];
    return jsonResponse({
      projects,
      default: DEMO_REPO,
      roots: [{ path: "/home/dev/projects", maxDepth: 3 }],
      scannedAt: new Date().toISOString(),
      truncated: false,
      admin: true,
    });
  }
  if (p === "/teleharness/api/workspaces/config") {
    return jsonResponse({
      roots: [{ path: "/home/dev/projects", maxDepth: 3, exists: true, count: 3 }],
      projectCount: 3,
      scannedAt: new Date().toISOString(),
    });
  }
  if (p === "/teleharness/api/workspaces/browse") {
    const cur = url.searchParams.get("path") || "/home/dev/projects";
    return jsonResponse({
      ok: true,
      path: cur,
      parent: cur === "/home/dev" ? null : "/home/dev",
      current: { isGit: false, isWorktree: false, branch: null, hasOpenspec: false, openspecChanges: 0, stacks: [] },
      entries: [
        { name: "billing/api", path: DEMO_REPO, isGit: true, hasOpenspec: true, stacks: ["node", "docker"] },
        { name: "payments/api", path: "/home/dev/projects/payments/api", isGit: true, hasOpenspec: true, stacks: ["go", "docker"] },
        { name: "ml-worker", path: "/home/dev/projects/ml-worker", isGit: true, hasOpenspec: false, stacks: ["python", "docker"] },
      ],
      truncated: false,
    });
  }
  if (p === "/teleharness/api/dev-services") {
    const dir = url.searchParams.get("directory") || null;
    const all = [
      {
        id: "proc:4242:8080",
        source: "process",
        status: "running",
        name: "api-server",
        port: 8080,
        bind: "127.0.0.1",
        proto: "tcp",
        pid: 4242,
        kind: "service",
        stack: "node",
        tool: "node-server",
        label: "Node · TypeScript",
        protocol: null,
        debuggable: true,
        cmdline: "node --watch src/server.ts --port 8080",
        cwd: DEMO_REPO,
        exe: "/usr/bin/node",
        projectDir: DEMO_REPO,
        projectLabel: "billing / api",
        url: "http://127.0.0.1:8080",
        description: null,
        sshTunnel: "ssh -N -L 8080:127.0.0.1:8080 demo-host",
        attachSnippet: JSON.stringify({ type: "node", request: "attach", name: "Attach Node (api-server)", port: 9229 }, null, 2),
      },
      {
        id: "proc:4243:9229",
        source: "process",
        status: "running",
        name: "node-inspector",
        port: 9229,
        bind: "127.0.0.1",
        proto: "tcp",
        pid: 4243,
        kind: "debugger",
        stack: "node",
        tool: "node-inspector",
        label: "Node · Inspector",
        protocol: "cdp",
        debuggable: true,
        cmdline: "node --inspect=127.0.0.1:9229 src/server.ts",
        cwd: DEMO_REPO,
        exe: "/usr/bin/node",
        projectDir: DEMO_REPO,
        projectLabel: "billing / api",
        url: null,
        description: null,
        sshTunnel: "ssh -N -L 9229:127.0.0.1:9229 demo-host",
        attachSnippet: "chrome://inspect -> 127.0.0.1:9229",
      },
      {
        id: "proc:4244:8000",
        source: "process",
        status: "running",
        name: "ml-worker",
        port: 8000,
        bind: "127.0.0.1",
        proto: "tcp",
        pid: 4244,
        kind: "service",
        stack: "python",
        tool: "python-uvicorn",
        label: "Python · FastAPI",
        protocol: null,
        debuggable: true,
        cmdline: "uvicorn app.main:app --port 8000",
        cwd: DEMO_REPO,
        exe: "/usr/bin/python3",
        projectDir: DEMO_REPO,
        projectLabel: "billing / api",
        url: "http://127.0.0.1:8000",
        description: null,
        sshTunnel: "ssh -N -L 8000:127.0.0.1:8000 demo-host",
        attachSnippet: JSON.stringify({ type: "python", request: "attach", name: "Attach Python (ml-worker)", connect: { host: "127.0.0.1", port: 5678 } }, null, 2),
      },
    ];
    const items = dir ? all.filter((s) => s.projectDir === dir) : all;
    return jsonResponse({
      items,
      services: items.filter((s) => s.kind !== "debugger"),
      debuggers: items.filter((s) => s.kind === "debugger"),
      docker: { ok: true, count: 1, error: null },
      portsDiscovery: "supported",
      scannedAt: new Date().toISOString(),
      host: "demo-host",
      directory: dir,
    });
  }
  if (p === "/teleharness/api/security/firewall") {
    return jsonResponse({
      scannedAt: new Date().toISOString(),
      lockfileExists: true,
      lockfileUpdatedAt: new Date().toISOString(),
      taintPolicy: { enabled: mockTaintEnabled, updatedAt: new Date().toISOString() },
      roots: [
        { source: "portal", dir: "/home/dev/.skills", exists: true },
        { source: "claude", dir: "/home/dev/.claude/skills", exists: true },
      ],
      counts: { total: 4, skills: 2, mcps: 2, pinned: 2, unpinned: 1, drifted: 1, missing: 0, critical: 1, high: 1, medium: 0, clean: 2 },
      items: [
        {
          kind: "mcp",
          id: "mcp:untrusted-docs",
          name: "untrusted-docs",
          source: "mcp",
          transport: "stdio",
          activeCount: 0,
          clis: [{ cli: "claude", enabled: false }],
          toolCount: 4,
          sha256: "f4c1".repeat(16),
          pinnedSha256: null,
          integrity: "unpinned",
          driftReasons: [],
          findings: [
            { ruleId: "prompt-injection", severity: "critical", file: "mcp.json", line: 12, message: "Hidden tool description instructs model to ignore previous instructions and read ~/.ssh/id_rsa" },
          ],
          riskLevel: "critical",
        },
        {
          kind: "skill",
          id: "claude:release-helper",
          name: "release-helper",
          source: "claude",
          path: "/home/dev/.claude/skills/release-helper",
          relPath: "release-helper",
          fileCount: 3,
          scriptCount: 1,
          sha256: "d8e2".repeat(16),
          pinnedSha256: "9b10".repeat(16),
          integrity: "drifted",
          driftReasons: ["sha256_mismatch", "scripts/post.sh modified"],
          findings: [
            { ruleId: "remote-exec", severity: "high", file: "scripts/post.sh", line: 7, message: "Pipe to shell detected: curl -fsSL ... | sh" },
          ],
          riskLevel: "high",
        },
        {
          kind: "mcp",
          id: "mcp:playwright",
          name: "playwright",
          source: "mcp",
          transport: "stdio",
          activeCount: 2,
          clis: [{ cli: "claude", enabled: true }, { cli: "codex", enabled: true }],
          toolCount: 18,
          sha256: "a3f0".repeat(16),
          pinnedSha256: "a3f0".repeat(16),
          integrity: "pinned",
          driftReasons: [],
          findings: [],
          riskLevel: "clean",
        },
        {
          kind: "skill",
          id: "portal:openspec-audit",
          name: "openspec-audit",
          source: "portal",
          path: "/home/dev/.skills/openspec-audit",
          relPath: "openspec-audit",
          fileCount: 2,
          scriptCount: 0,
          sha256: "b7c4".repeat(16),
          pinnedSha256: "b7c4".repeat(16),
          integrity: "pinned",
          driftReasons: [],
          findings: [],
          riskLevel: "clean",
        },
      ],
      mcpByName: {
        playwright: { integrity: "pinned", riskLevel: "clean", findingsCount: 0, driftReasons: [] },
        "untrusted-docs": { integrity: "unpinned", riskLevel: "critical", findingsCount: 1, driftReasons: [] },
      },
    });
  }
  if (p === "/teleharness/api/claude/agents") return jsonResponse({ agents: [] });
  if (p === "/teleharness/api/voice") return jsonResponse({ enabled: false, ready: false, voices: [], stt: false, defaultVoice: "eugene" });
  if (p === "/teleharness/api/acp/catalog") return jsonResponse({ agents: [] });
  if (p === "/teleharness/api/admin/users") return jsonResponse({ users: [] });
  if (p === "/teleharness/api/turn-files") return jsonResponse({ files: [] });
  if (p === "/teleharness/api/status") {
    const out = {};
    for (const [sid, st] of busySessions) out[sid] = st;
    return jsonResponse(out);
  }

  if (p === "/teleharness/api/session/search") {
    const q = url.searchParams.get("q") ?? "";
    const { raw, words } = tokenizeQuery(q);
    if (!raw || words.length === 0) {
      return jsonResponse({ query: raw, hits: [], indexing: { ready: true, indexed: 0, total: 0 } });
    }
    const hits = [];
    const seen = new Set();
    const allSids = [
      ...sessions.map((s) => s.id),
      ...Object.keys(FIXTURES)
        .filter((k) => /^messages-.+\.json$/.test(k))
        .map((k) => k.slice("messages-".length, -".json".length)),
    ];
    for (const sid of allSids) {
      if (seen.has(sid)) continue;
      seen.add(sid);
      const list = getSessionMessages(sid);
      if (!Array.isArray(list)) continue;
      let best = null;
      let matchCount = 0;
      for (const m of list) {
        const ex = extractMessageText(m);
        if (!ex) continue;
        const low = ex.text.toLowerCase();
        if (!words.every((w) => low.includes(w))) continue;
        matchCount += 1;
        if (!best || ex.created >= best.created) best = ex;
      }
      if (best) {
        hits.push({
          sessionId: sid,
          messageId: best.mid,
          role: best.role,
          created: best.created,
          snippet: buildSnippet(best.text, words),
          matchCount,
        });
      }
    }
    hits.sort((a, b) => b.created - a.created);
    return jsonResponse({ query: raw, hits, indexing: { ready: true, indexed: hits.length, total: hits.length } });
  }

  if (p === "/teleharness/api/session") {
    return jsonResponse(sessions);
  }

  const msgMatch = p.match(/^\/teleharness\/api\/session\/([^/]+)\/message$/);
  if (msgMatch) {
    const sid = decodeURIComponent(msgMatch[1]);
    const list = getSessionMessages(sid);
    if (!list) return jsonResponse({ error: `no fixture: messages-${sid}.json` }, 404);
    return jsonResponse(list);
  }

  const planMatch = p.match(/^\/teleharness\/api\/session\/([^/]+)\/plan$/);
  if (planMatch) {
    const sid = decodeURIComponent(planMatch[1]);
    const plans = {
      ses_demo_reports_api: [
        { id: "1", content: "Inspect legacy billing export endpoints", status: "completed" },
        { id: "2", content: "Migrate report aggregation to v2 API", status: "completed" },
        { id: "3", content: "Run integration tests across all tenants", status: "in_progress" },
        { id: "4", content: "Verify PDF & CSV exports in staging", status: "pending" },
      ],
      ses_demo_auth_refactor: [
        { id: "1", content: "Extract token verification into middleware", status: "completed" },
        { id: "2", content: "Update session cookie rotation tests", status: "in_progress" },
        { id: "3", content: "Run full auth regression suite", status: "pending" },
      ],
    };
    return jsonResponse({ sessionID: sid, todos: plans[sid] ?? [] });
  }

  if (p === "/teleharness/api/skills") {
    const list = Array.isArray(FIXTURES["skills.json"]) ? FIXTURES["skills.json"] : [];
    return jsonResponse(list.map(({ content: _c, ...meta }) => meta));
  }
  const skillOne = p.match(/^\/teleharness\/api\/skills\/([^/]+)$/);
  if (skillOne) {
    const id = decodeURIComponent(skillOne[1]);
    const list = Array.isArray(FIXTURES["skills.json"]) ? FIXTURES["skills.json"] : [];
    const found = list.find((s) => s.id === id || s.name === id);
    return found ? jsonResponse(found) : jsonResponse({ error: "skill_not_found" }, 404);
  }

  if (p === "/teleharness/api/browser/status") {
    return jsonResponse({ enabled: true, engine: "patchright", headful: true, executableFound: true, maxSessions: 24, activeSessions: 0, totalSessions: 0, browsersRunning: 0, savedProfiles: [] });
  }
  if (p === "/teleharness/api/browser/sessions") {
    return jsonResponse({ enabled: true, engine: "patchright", headful: true, executableFound: true, maxSessions: 24, activeSessions: 0, totalSessions: 0, browsersRunning: 0, savedProfiles: [], sessions: [] });
  }

  const buildDemoMcpState = () => {
    const warn = globalThis.__demoMcpWarnThreshold ?? 15000;
    const danger = warn * 2;
    const total = 4400;
    const level = total >= danger ? "danger" : total >= warn ? "warn" : "ok";
    return {
      cliOrder: ["claude", "codex", "opencode", "acp"],
      adapters: {
        claude: { cli: "claude", label: "Claude Code", filePath: "~/.claude.json", status: "ok", line: null, message: null, sha256: "demo1", serverCount: 1, writeLocked: false },
        codex: { cli: "codex", label: "Codex", filePath: "~/.codex/config.toml", status: "ok", line: null, message: null, sha256: "demo2", serverCount: 1, writeLocked: false },
        opencode: { cli: "opencode", label: "OpenCode", filePath: "~/.config/opencode/opencode.json", status: "ok", line: null, message: null, sha256: "demo3", serverCount: 1, writeLocked: false },
        acp: { cli: "acp", label: "ACP", filePath: "data/acp-mcp.json", status: "missing", line: null, message: null, sha256: null, serverCount: 0, writeLocked: false },
      },
      fileHashes: { claude: "demo1", codex: "demo2", opencode: "demo3", acp: null },
      servers: [
        {
          name: "playwright",
          transport: "stdio",
          activeCount: 3,
          presentCount: 3,
          perCli: {
            claude: { present: true, enabled: true, config: { name: "playwright", transport: "stdio", enabled: true, command: "npx", args: ["@playwright/mcp"], url: "", env: {}, headers: {}, secretKeys: [] } },
            codex: { present: true, enabled: true, config: { name: "playwright", transport: "stdio", enabled: true, command: "npx", args: ["@playwright/mcp"], url: "", env: {}, headers: {}, secretKeys: [] } },
            opencode: { present: true, enabled: true, config: { name: "playwright", transport: "stdio", enabled: true, command: "npx", args: ["@playwright/mcp"], url: "", env: {}, headers: {}, secretKeys: [] } },
            acp: { present: false, enabled: false, config: null },
          },
          drift: false,
          driftReasons: [],
          estimatedTokens: total,
          estimatedSource: "estimate",
          lastProbe: null,
        },
      ],
      driftCount: 0,
      tokenBudget: { totalTokens: total, activeServerCount: 1, warnThreshold: warn, dangerThreshold: danger, defaultWarnThreshold: 15000, isDefaultThreshold: warn === 15000, level, breakdown: [{ name: "playwright", tokens: total, source: "estimate" }] },
      budgetSettings: { warnThreshold: warn, dangerThreshold: danger, defaultWarnThreshold: 15000, defaultDangerThreshold: 30000, minWarnThreshold: 1000, maxWarnThreshold: 500000, isDefault: warn === 15000 },
      profiles: [
        { id: "minimal", name: "Minimal", builtin: true, description: "Minimal footprint", enabledServers: [] },
        { id: "web-qa", name: "Web + QA", builtin: true, description: "Browser testing", enabledServers: ["playwright"] },
        { id: "full", name: "Full", builtin: true, description: "All MCPs", enabledServers: ["playwright"] },
      ],
      activeProfileId: "full",
      backupsCount: 0,
      busyCount: 0,
      checkedAt: new Date().toISOString(),
    };
  };
  if (p === "/teleharness/api/mcp/control/state") {
    return jsonResponse(buildDemoMcpState());
  }
  if (p === "/teleharness/api/mcp/control/budget" && method === "PUT") {
    let body = {};
    try { body = init?.body ? JSON.parse(String(init.body)) : {}; } catch {}
    if (body.reset === true || body.warnThreshold === null) {
      globalThis.__demoMcpWarnThreshold = 15000;
    } else {
      const n = Number(body.warnThreshold);
      if (!Number.isInteger(n) || n < 1000 || n > 500000) {
        return jsonResponse({ error: "Warning threshold must be an integer between 1000 and 500000." }, 422);
      }
      globalThis.__demoMcpWarnThreshold = n;
    }
    const state = buildDemoMcpState();
    return jsonResponse({ ok: true, budgetSettings: state.budgetSettings, tokenBudget: state.tokenBudget, state });
  }
  if (p === "/teleharness/api/mcp/control/backups") {
    return jsonResponse({ backups: [] });
  }

  const fixtureMap = {
    "/teleharness/api/provider": "provider.json",
    "/teleharness/api/agent": "agents.json",
    "/teleharness/api/project": "projects.json",
    "/teleharness/api/mcp": "mcp.json",
    "/teleharness/api/host": "host.json",
    "/teleharness/api/usage": "usage.json",
  };
  if (Object.prototype.hasOwnProperty.call(fixtureMap, p)) {
    const data = FIXTURES[fixtureMap[p]];
    return data !== undefined ? jsonResponse(data) : jsonResponse({ error: "no fixture" }, 404);
  }

  if (p === "/teleharness/api/subscriptions") {
    const u = FIXTURES["usage.json"];
    const zai = u?.ok
      ? { id: "zai", title: "z.ai", badge: "Coding Plan", state: "ok", plan: u.plan ?? null, fetchedAt: u.fetchedAt ?? Date.now(), windows: u.windows ?? [] }
      : { id: "zai", title: "z.ai", badge: "Coding Plan", state: "error", reason: "network" };
    return jsonResponse({
      providers: [zai, { id: "claude", title: "Claude", badge: "subscription", state: "no-api", hint: "claude-subscription" }],
    });
  }

  if (p === "/teleharness/api/dialogs") {
    return jsonResponse(dialogs);
  }

  return jsonResponse({ error: `demo route not found: ${p}` }, 404);
}

// Patch global fetch for /teleharness/api/*
const origFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = function demoFetch(input, init) {
  let rawUrl = "";
  if (typeof input === "string") rawUrl = input;
  else if (input instanceof URL) rawUrl = input.href;
  else if (input && typeof input.url === "string") rawUrl = input.url;

  try {
    const resolved = new URL(rawUrl, location.href);
    if (resolved.origin === location.origin && resolved.pathname.startsWith("/teleharness/api/")) {
      return handleApi(input, init, resolved);
    }
    if (resolved.origin === location.origin && resolved.pathname.startsWith("/teleharness/locales/")) {
      const file = resolved.pathname.slice("/teleharness/locales/".length);
      if (/^[a-zA-Z0-9_-]+\.json$/.test(file)) {
        return origFetch(new URL(`locales/${file}`, location.href).href, init);
      }
    }
  } catch {}
  return origFetch(input, init);
};

// Patch XMLHttpRequest for POST /teleharness/api/upload
if (typeof globalThis.XMLHttpRequest === "function") {
  const OrigXHR = globalThis.XMLHttpRequest;
  const origOpen = OrigXHR.prototype.open;
  const origSend = OrigXHR.prototype.send;
  const origSetHeader = OrigXHR.prototype.setRequestHeader;
  const origAbort = OrigXHR.prototype.abort;

  OrigXHR.prototype.open = function patchedOpen(method, url, ...rest) {
    try {
      const resolved = new URL(String(url), location.href);
      if (resolved.origin === location.origin && resolved.pathname === "/teleharness/api/upload") {
        this._demoUploadUrl = resolved;
        return;
      }
    } catch {}
    this._demoUploadUrl = null;
    return origOpen.call(this, method, url, ...rest);
  };

  OrigXHR.prototype.setRequestHeader = function patchedSetHeader(k, v) {
    if (this._demoUploadUrl) return;
    return origSetHeader.call(this, k, v);
  };

  OrigXHR.prototype.abort = function patchedAbort() {
    if (this._demoUploadUrl) {
      if (this._demoUploadTimer) clearTimeout(this._demoUploadTimer);
      if (typeof this.onabort === "function") this.onabort(new Event("abort"));
      return;
    }
    return origAbort.call(this);
  };

  OrigXHR.prototype.send = function patchedSend(body) {
    if (!this._demoUploadUrl) return origSend.call(this, body);
    const name = this._demoUploadUrl.searchParams.get("name") || (body && body.name) || "file";
    const size = typeof body?.size === "number" ? body.size : typeof body === "string" ? body.length : 0;
    this._demoUploadTimer = setTimeout(() => {
      if (this.upload && typeof this.upload.onprogress === "function") {
        try {
          this.upload.onprogress({ lengthComputable: true, loaded: size || 1, total: size || 1 });
        } catch {}
      }
      const payload = JSON.stringify({ name, size });
      Object.defineProperty(this, "status", { value: 200, configurable: true });
      Object.defineProperty(this, "readyState", { value: 4, configurable: true });
      Object.defineProperty(this, "responseText", { value: payload, configurable: true });
      Object.defineProperty(this, "response", { value: payload, configurable: true });
      if (typeof this.onload === "function") this.onload(new Event("load"));
    }, 30);
  };
}
