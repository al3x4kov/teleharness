// teleharness mock API: replays recorded fixtures for /teleharness/api/* so the frontend can
// develop without hitting (or paying for) the real opencode server.
// mockHandler(req, res) returns true when it fully handled the request.
import { appendFile } from "node:fs/promises";
import { mockTemporal } from "./mock-temporal.js";
import { mock249 } from "./mock-249.js";
import { mockV219 } from "./mock-v219.js";
import { readdirSync, readFileSync } from "node:fs";
import { DEFAULT_LANG, isLang } from "../shared/i18n-langs.js";
import { buildSnippet, extractMessageText, tokenizeQuery } from "./chat-search.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

// TELEHARNESS_FIXTURES overrides the fixtures dir for QA harnesses (unit tests read
// the repo fixtures directly and are unaffected by the override).
const FIXTURES = process.env.TELEHARNESS_FIXTURES
  ?? path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "fixtures");

function sendJson(res, status, text) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}

function sendFixture(res, file) {
  try {
    const raw = readFileSync(path.join(FIXTURES, file));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(raw);
    return true;
  } catch {
    sendJson(res, 404, JSON.stringify({ error: `no fixture: ${file}` }));
    return true;
  }
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function capturePost(req, res) {
  const body = await readBody(req);
  await appendFile(
    path.join(FIXTURES, "_captured.jsonl"),
    JSON.stringify({ ts: Date.now(), url: req.url, body }) + "\n",
  );
  sendJson(res, 200, JSON.stringify({ mock: true }));
}

async function streamEvents(res) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const frames = readFileSync(path.join(FIXTURES, "events.sse"), "utf8")
    .split("\n\n")
    .filter((frame) => frame.trim().length > 0);
  for (const frame of frames) {
    res.write(frame + "\n\n");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const ping = setInterval(() => res.write(": ping\n\n"), 10_000);
  res.on("close", () => clearInterval(ping));
}

const mockAutoRelay = { on: false, order: [] };

// Turn changes and Git in the demo: the api-server project is a repository
// with the two files the "Refactor the auth module" chat changed. Synthetic
// data only — nothing on disk is read or written.
const DEMO_REPO = "/home/dev/projects/api-server";
const DEMO_REPO_SIDS = new Set(["ses_demo_auth_refactor", "ses_demo_ci_node22", "ses_demo_slow_join", "ses_demo_precommit", "ses_demo_codex_flaky_test", "ses_demo_orders_migration"]);
const DEMO_PATCHES = {
  "src/auth/session.ts": [
    "diff --git a/src/auth/session.ts b/src/auth/session.ts",
    "--- a/src/auth/session.ts",
    "+++ b/src/auth/session.ts",
    "@@ -1,12 +1,14 @@",
    " import type { Request, Response } from \"express\";",
    "-import { decodeJwt, isExpired } from \"./jwt\";",
    "+import { readToken, refreshIfNeeded, validToken } from \"./token\";",
    " import { setSessionCookie } from \"./cookies\";",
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
const demoGit = { pushAllowed: true, authorName: "Demo User", authorEmail: "demo-user@teleharness.local", messageLang: "ui", preselect: "modified", committed: false };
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
// → true when handled. GET status/diff, me/git; POST commit/suggest/push; PUT me/git.
function mockGit(req, res, url, p) {
  if (!p.startsWith("/teleharness/api/git/") && p !== "/teleharness/api/me/git") return false;
  const reply = (status, obj) => {
    sendJson(res, status, JSON.stringify(obj));
    return true;
  };
  const sid = url.searchParams.get("sid");
  const dir = url.searchParams.get("directory");
  const inRepo = sid ? DEMO_REPO_SIDS.has(sid) : String(dir ?? "").replace(/\/+$/, "") === DEMO_REPO;
  const { committed, ...settings } = demoGit;
  if (p === "/teleharness/api/me/git") {
    if (req.method === "GET") return reply(200, settings);
    if (req.method !== "PUT") return reply(405, { error: "method not allowed" });
    (async () => {
      const body = await readBody(req);
      for (const k of ["authorName", "authorEmail", "messageLang", "preselect", "pushAllowed"]) if (body && body[k] !== undefined) demoGit[k] = body[k];
      const { committed: _c, ...next } = demoGit;
      sendJson(res, 200, JSON.stringify(next));
    })().catch(() => res.destroy());
    return true;
  }
  if (req.method === "GET" && p === "/teleharness/api/git/status") return reply(200, inRepo ? demoGitStatus() : { repo: false });
  if (req.method === "GET" && p === "/teleharness/api/git/diff") {
    const file = url.searchParams.get("file") ?? "";
    const patch = inRepo && !demoGit.committed ? DEMO_PATCHES[file] : null;
    if (!patch) return reply(200, { file, patch: "", additions: 0, deletions: 0, binary: false, truncated: false });
    const lines = patch.split("\n");
    const additions = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
    const deletions = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
    return reply(200, { file, patch, additions, deletions, binary: false, truncated: false });
  }
  if (p === "/teleharness/api/git/branches" && req.method === "GET") {
    return reply(200, {
      repo: true,
      current: "main",
      detached: false,
      canSwitch: true,
      canFetch: true,
      local: [
        { name: "main", current: true, upstream: "origin/main", ahead: 0, behind: 0, gone: false, oid: "abc1234", at: Date.now() - 60_000, subject: "feat: multi-repo api", checkedOutElsewhere: false, worktreePath: "/mock/work/alpha/api" },
        { name: "feat/auth-v2", current: false, upstream: "origin/feat/auth-v2", ahead: 1, behind: 0, gone: false, oid: "def5678", at: Date.now() - 3600_000, subject: "wip: auth", checkedOutElsewhere: true, worktreePath: "/mock/work/alpha/api-auth" },
      ],
      remote: [
        { name: "origin/main", remote: "origin", shortName: "main", oid: "abc1234", at: Date.now() - 60_000, subject: "feat: multi-repo api", hasLocal: true },
        { name: "origin/hotfix/panic", remote: "origin", shortName: "hotfix/panic", oid: "fed9876", at: Date.now() - 1800_000, subject: "fix: panic", hasLocal: false },
      ],
      worktrees: [
        { path: "/mock/work/alpha/api", label: "api", head: "abc1234", branch: "main", detached: false, bare: false, locked: false, prunable: false, isMain: true, isCurrent: true },
        { path: "/mock/work/alpha/api-auth", label: "api-auth", head: "def5678", branch: "feat/auth-v2", detached: false, bare: false, locked: false, prunable: false, isMain: false, isCurrent: false },
      ],
    });
  }
  if (req.method !== "POST") return reply(405, { error: "method not allowed" });
  (async () => {
    const body = await readBody(req);
    if (!inRepo) return sendJson(res, 200, JSON.stringify({ repo: false }));
    if (p === "/teleharness/api/git/fetch") {
      return sendJson(res, 200, JSON.stringify({ ok: true, repo: true, current: "main", detached: false, canSwitch: true, canFetch: true, local: [], remote: [], worktrees: [] }));
    }
    if (p === "/teleharness/api/git/switch") {
      return sendJson(res, 200, JSON.stringify({ ok: true, branch: typeof body?.branch === "string" ? body.branch : "main", created: Boolean(body?.create) }));
    }
    if (p === "/teleharness/api/git/suggest-message") {
      return sendJson(res, 200, JSON.stringify({ message: "refactor(auth): move token checks into token.ts\n\nhandleSession reads, validates and refreshes the token through the new helpers;\nthe session cookie is renewed when the token is refreshed." }));
    }
    if (p === "/teleharness/api/git/commit") {
      const files = Array.isArray(body?.files) ? body.files : [];
      const subject = String(body?.message ?? "").split("\n")[0] || "demo commit";
      demoGit.committed = subject;
      return sendJson(res, 200, JSON.stringify({ hash: "4e7a91c", subject, files }));
    }
    if (p === "/teleharness/api/git/push") return sendJson(res, 200, JSON.stringify({ ok: true, pushed: demoGitStatus().ahead }));
    sendJson(res, 404, JSON.stringify({ error: "unknown route" }));
  })().catch(() => res.destroy());
  return true;
}

// Chats created in this demo run (memory only; never written to fixtures).
const created = [];
let mockPins = [];

// BUG-499: язык пользователя в моке — DEFAULT_LANG ("en"), PUT /me/lang держит
// смену в памяти (раньше GET был захардкожен в {"lang":"ru"} вопреки DEFAULT_LANG).
const mockLang = { value: DEFAULT_LANG };

export function mockHandler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;
  if (!p.startsWith("/teleharness/api/")) return false;
  if (mockGit(req, res, url, p)) return true;
  if (mockTemporal(req, res, url, p, { sendJson, readBody })) return true; // README demo of Temporal pipelines
  if (mock249(req, res, url, p, { sendJson, readBody })) return true; // README demo of 2.4.9 features
  if (mockV219(req, res, url, p, { sendJson, readBody })) return true; // Demo of v2.19.0 features

  if (req.method === "POST") {
    // Uploads answer like the real endpoint (the mock never touches disk).
    if (p === "/teleharness/api/upload") {
      (async () => {
        const chunks = [];
        for await (const c of req) chunks.push(c); // raw bytes: no JSON parsing
        const size = Buffer.concat(chunks).length;
        sendJson(res, 200, JSON.stringify({ name: url.searchParams.get("name") ?? "file", size }));
      })().catch(() => res.destroy());
      return true;
    }
    // Dialog replies validate like upstream 1.19.5 — the QA matrix must catch
    // contract drift here instead of green-lighting a broken payload shape:
    //   question   {answers: string[][]}  (per question: array of labels)
    //   permission {reply: "once"|"always"|"reject"}
    if (/^\/teleharness\/api\/(question|permission)\/[^/]+\/reply$/.test(p)) {
      (async () => {
        const body = await readBody(req);
        const okShape =
          p.includes("/question/") &&
          Array.isArray(body?.answers) &&
          body.answers.every((a) => Array.isArray(a) && a.every((x) => typeof x === "string"));
        const okPerm =
          p.includes("/permission/") &&
          ["once", "always", "reject"].includes(body?.reply);
        if (okShape || okPerm) sendJson(res, 200, JSON.stringify(true));
        else {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ name: "BadRequest", data: { message: "mock: invalid reply shape" } }));
        }
      })().catch(() => res.destroy());
      return true;
    }
    // A new chat: the demo keeps it in memory (listed first, empty history) so
    // «New chat» opens a real chat instead of #/chat/undefined.
    if (p === "/teleharness/api/session") {
      (async () => {
        const body = (await readBody(req)) ?? {};
        const now = Date.now();
        const model = body.model && typeof body.model === "object" ? body.model : null;
        const s = {
          id: `ses_demo_new_${now.toString(36)}${(created.length + 1).toString(36)}`,
          slug: "new-chat",
          projectID: "global",
          directory: url.searchParams.get("directory") || (typeof body.directory === "string" && body.directory) || "/home/dev",
          title: typeof body.title === "string" ? body.title : "",
          time: { created: now, updated: now },
          teleharness: { model, agent: typeof body.agent === "string" ? body.agent : null, prompted: false },
        };
        created.unshift(s);
        sendJson(res, 200, JSON.stringify(s));
      })().catch(() => res.destroy());
      return true;
    }
    // Settings → Connect a phone: a one-time sign-in link like the real
    // POST /auth/pair (the mock points it at this very server; claiming it
    // fails, which is what a demo link should do).
    if (p === "/teleharness/api/auth/pair") {
      const code = `demo${Math.random().toString(36).slice(2, 12)}`;
      const host = req.headers.host ?? "127.0.0.1";
      sendJson(res, 200, JSON.stringify({ configured: true, url: `http://${host}/teleharness/#/pair/${code}`, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }));
      return true;
    }
    if (p === "/teleharness/api/security/firewall/scan") {
      sendJson(res, 200, JSON.stringify({
        scannedAt: new Date().toISOString(),
        lockfileExists: true,
        lockfileUpdatedAt: new Date().toISOString(),
        taintPolicy: { enabled: true, updatedAt: new Date().toISOString() },
        roots: [{ source: "portal", dir: "/mock/skills", exists: true }],
        counts: { total: 2, skills: 1, mcps: 1, pinned: 2, unpinned: 0, drifted: 0, missing: 0, critical: 0, high: 0, medium: 0, clean: 2 },
        items: [
          { kind: "mcp", id: "playwright", name: "playwright", source: "mcp", transport: "stdio", activeCount: 1, clis: [{ cli: "claude", enabled: true }], toolCount: 2, sha256: "a".repeat(64), pinnedSha256: "a".repeat(64), integrity: "pinned", driftReasons: [], findings: [], riskLevel: "clean" },
          { kind: "skill", id: "portal:demo-skill", name: "demo-skill", source: "portal", path: "/mock/skills/demo-skill", relPath: "demo-skill", fileCount: 1, scriptCount: 0, sha256: "b".repeat(64), pinnedSha256: "b".repeat(64), integrity: "pinned", driftReasons: [], findings: [], riskLevel: "clean" },
        ],
        mcpByName: { playwright: { integrity: "pinned", riskLevel: "clean", findingsCount: 0, driftReasons: [] } },
      }));
      return true;
    }
    if (p === "/teleharness/api/security/firewall/pin") {
      sendJson(res, 200, JSON.stringify({ ok: true, pinnedCount: 0, skippedCritical: 0, skippedDrifted: 0 }));
      return true;
    }
    if (/^\/teleharness\/api\/review\/[^/]+\/verify\/cancel$/.test(p)) {
      sendJson(res, 200, JSON.stringify({ ok: true, cancelled: true }));
      return true;
    }
    if (/^\/teleharness\/api\/review\/[^/]+\/verify\/drafts$/.test(p)) {
      (async () => {
        await readBody(req);
        sendJson(res, 200, JSON.stringify({ added: 1, skipped: 0, drafts: [], comments: [] }));
      })().catch(() => res.destroy());
      return true;
    }
    if (/^\/teleharness\/api\/session\/[^/]+\/compact$/.test(p)) {
      (async () => {
        const body = await readBody(req);
        const mode = body?.mode === "fork" ? "fork" : "compact";
        sendJson(res, 200, JSON.stringify({ ok: true, mode, engine: "claude", handoffChars: 420 }));
      })().catch(() => res.destroy());
      return true;
    }
    capturePost(req, res).catch(() => res.destroy());
    return true;
  }
  // A removed attachment chip deletes its upload (ISSUE-009); the mock
  // never wrote one.
  const answer = (obj) => {
    sendJson(res, 200, JSON.stringify(obj));
    return true;
  };
  if (req.method === "DELETE" && p === "/teleharness/api/upload") return answer({ ok: true });
  const delSession = req.method === "DELETE" && p.match(/^\/teleharness\/api\/session\/([^/]+)$/);
  if (delSession) {
    const sid = decodeURIComponent(delSession[1]);
    const idx = created.findIndex((x) => x.id === sid);
    if (idx >= 0) created.splice(idx, 1);
    return answer(true);
  }
  const patchSession = req.method === "PATCH" && p.match(/^\/teleharness\/api\/session\/([^/]+)$/);
  if (patchSession) {
    const sid = decodeURIComponent(patchSession[1]);
    readBody(req)
      .then((b) => {
        const cur = created.find((x) => x.id === sid);
        if (cur && typeof b?.title === "string") cur.title = b.title;
        sendJson(res, 200, JSON.stringify(cur ?? { id: sid, title: b?.title ?? "" }));
      })
      .catch(() => res.destroy());
    return true;
  }
  if (req.method === "PUT" && p === "/teleharness/api/me/pins") {
    readBody(req)
      .then((b) => {
        mockPins = Array.isArray(b?.ids) ? b.ids.slice(0, 20) : [];
        sendJson(res, 200, JSON.stringify({ ids: mockPins, max: 20 }));
      })
      .catch(() => res.destroy());
    return true;
  }
  // BUG-333: настройки пользователя в моке (PUT echoes payload).
  if (req.method === "PUT" && (p === "/teleharness/api/me/worktrees" || p === "/teleharness/api/me/push-prefs" || p === "/teleharness/api/me/git")) {
    readBody(req)
      .then((b) => sendJson(res, 200, JSON.stringify(b ?? {})))
      .catch(() => res.destroy());
    return true;
  }
  // BUG-499: PUT /me/lang — валидация как на живом сервере (isLang), сохранение в памяти.
  if (req.method === "PUT" && p === "/teleharness/api/me/lang") {
    readBody(req)
      .then((b) => {
        if (b === null || typeof b !== "object") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "bad json body" }));
          return;
        }
        if (!isLang(b.lang)) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unsupported lang" }));
          return;
        }
        mockLang.value = b.lang;
        sendJson(res, 200, JSON.stringify({ lang: mockLang.value }));
      })
      .catch(() => res.destroy());
    return true;
  }
  if (req.method === "PUT" && p === "/teleharness/api/workspaces/config") {
    return answer({ ok: true, roots: [{ path: "/mock/work", maxDepth: 3 }], scannedAt: new Date().toISOString(), discoveredCount: 2, truncated: false });
  }
  if (req.method === "PUT" && p === "/teleharness/api/workspaces/pins") {
    return answer({ ok: true, pins: ["/mock/work/alpha/api"] });
  }
  if (req.method === "PUT" && p === "/teleharness/api/security/firewall/taint") {
    return answer({ ok: true, taintPolicy: { enabled: true, updatedAt: new Date().toISOString() } });
  }
  // FEAT-03.22: the user's system prompt — empty in the mock; PUT echoes.
  if (req.method === "PUT" && p === "/teleharness/api/me/system-prompt") return answer({ text: "", max: 4000 });
  // Auto-handoff on a usage limit: kept in memory for the life of the mock.
  if (req.method === "PUT" && p === "/teleharness/api/me/auto-relay") {
    (async () => {
      const body = await readBody(req);
      if (typeof body?.on === "boolean") mockAutoRelay.on = body.on;
      if (Array.isArray(body?.order)) mockAutoRelay.order = body.order.slice(0, 3);
      sendJson(res, 200, JSON.stringify({ ...mockAutoRelay, max: 3 }));
    })().catch(() => res.destroy());
    return true;
  }
  if (req.method !== "GET") return false;
  if (p === "/teleharness/api/me/auto-relay") return answer({ ...mockAutoRelay, max: 3 });
  if (p === "/teleharness/api/me/lang") return answer({ lang: mockLang.value });
  // BUG-499: пакетная проверка существования файлов (карточки «угаданных» картинок) —
  // контракт как на живом сервере: {exists:[bool…]} в порядке ?path=…, 1..100 параметров.
  if (p === "/teleharness/api/file/exists") {
    const paths = url.searchParams.getAll("path");
    if (paths.length === 0 || paths.length > 100) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "1..100 path params required" }));
      return true;
    }
    return answer({ exists: paths.map(() => true) });
  }
  // BUG-499: открытые permission/question-запросы — в моке их нет (как dialogs.json: []).
  if (p === "/teleharness/api/permission" || p === "/teleharness/api/question") return answer([]);
  // BUG-329: фоновые маршруты оболочки/настроек в моке без шумовых 404.
  if (p === "/teleharness/api/attention") {
    return answer({
      now: Date.now(),
      counts: { needs: 0, review: 0, working: 0, done: 0, failed: 0, unknown: 0, snoozed: 0, older: 0 },
      items: [],
      sources: { opencode: "ok", claude: "ok", temporal: "ok", reviews: "off" },
      projects: [],
      truncated: null,
      reviews: null,
      epoch: "mock",
      away: null,
      admin: true,
    });
  }
  if (p === "/teleharness/api/github/connection") return answer({ connected: false });
  if (p === "/teleharness/api/push/key") return answer({ enabled: false, publicKey: null });
  // BUG-333 (ISSUE-010): остальные стандартные маршруты SPA в моке.
  if (p === "/teleharness/api/worktrees") return answer({ repo: true, items: [], branches: [], item: null, pending: null, limits: { max: 20 } });
  if (p === "/teleharness/api/worktrees/plan") return answer({ repo: false, reason: "not-git" });
  if (p === "/teleharness/api/me/worktrees") return answer({ mergeMethod: "squash", testTimeoutMin: 10 });
  const costChat = p.match(/^\/teleharness\/api\/costs\/chat\/([^/]+)$/);
  if (costChat) return answer({ sid: decodeURIComponent(costChat[1]), turns: 0, totalMicro: 0, banner: null, tz: "Europe/Moscow", ledger: { ok: true } });
  if (p === "/teleharness/api/costs/summary") return answer({ totals: { turns: 0, subscriptionMicro: 0, apiPaidMicro: 0, subscriptionTurns: 0, apiTurns: 0, freeTurns: 0 }, tokens: { in: 0, out: 0, reason: 0, cacheRead: 0, w5m: 0, w1h: 0, total: 0 }, noData: { count: 0, byReason: {} }, byDay: [], byModel: [], byEngine: [], byProject: [], topChats: [], runs: [], admin: true, ledger: { ok: true }, backfill: [] });
  if (p === "/teleharness/api/skills") return answer([]);
  const sessionPlan = p.match(/^\/teleharness\/api\/session\/([^/]+)\/plan$/);
  if (sessionPlan) return answer({ sessionID: decodeURIComponent(sessionPlan[1]), todos: [] });
  if (/^\/teleharness\/api\/review\/[^/]+\/verify\/options$/.test(p)) {
    return answer({
      authorEngine: "claude",
      engines: [
        { id: "codex", label: "Codex", family: "openai", models: ["gpt-5-codex"], defaultModel: "gpt-5-codex", sameFamily: false, crossFamily: true },
        { id: "claude", label: "Claude", family: "anthropic", models: ["claude-sonnet-4-6", "claude-opus-4-6"], defaultModel: "claude-sonnet-4-6", sameFamily: true, crossFamily: false },
      ],
      recommended: { engine: "codex", model: "gpt-5-codex", crossFamily: true },
      openspecChanges: [{ id: "adversarial-verification-gate", title: "Adversarial Verification Gate" }],
      busy: false,
    });
  }
  if (/^\/teleharness\/api\/review\/chat\/[^/]+$/.test(p)) return answer({ review: null, sends: [], plans: [] });
  if (p === "/teleharness/api/review") return answer({ items: [], nextCursor: null });
  if (p === "/teleharness/api/me/push-prefs") return answer({ enabled: false, kinds: {} });
  if (p === "/teleharness/api/me/git") return answer({ authorName: "", authorEmail: "" });
  if (p === "/teleharness/api/acp/registry") return answer({ agents: [] });
  if (p === "/teleharness/api/admin/background") {
    return answer({ adminStopped: false, claudePerDay: 10, claudeUsedToday: 0, claudeLeftToday: 10, triggersTotal: 0, triggersEnabled: 0, activeRuns: 0, connections: [] });
  }
  if (p === "/teleharness/api/workspaces") {
    const projects = [
      {
        directory: "/mock/work/alpha/api",
        name: "api",
        displayLabel: "alpha / api",
        parentHint: "alpha",
        duplicateName: true,
        pathHint: "/mock/work/alpha/api",
        source: "discovered",
        pinned: false,
        recent: false,
        exists: true,
        isGit: true,
        isWorktree: false,
        branch: "main",
        hasOpenspec: true,
        openspecChanges: 2,
        stacks: ["node", "docker"],
        sessionCount: 3,
      },
      {
        directory: "/mock/work/beta/api",
        name: "api",
        displayLabel: "beta / api",
        parentHint: "beta",
        duplicateName: true,
        pathHint: "/mock/work/beta/api",
        source: "discovered",
        pinned: false,
        recent: false,
        exists: true,
        isGit: true,
        isWorktree: false,
        branch: "feat/payments",
        hasOpenspec: true,
        openspecChanges: 1,
        stacks: ["python", "go"],
        sessionCount: 1,
      },
    ];
    return answer({ projects, default: projects[0].directory, roots: [{ path: "/mock/work", maxDepth: 3 }], scannedAt: new Date().toISOString(), truncated: false, admin: true });
  }
  if (p === "/teleharness/api/workspaces/browse") {
    const cur = url.searchParams.get("path") || "/mock/work";
    return answer({
      ok: true,
      path: cur,
      parent: cur === "/mock" ? null : "/mock",
      current: { isGit: false, isWorktree: false, branch: null, hasOpenspec: false, openspecChanges: 0, stacks: [] },
      entries: [
        { name: "alpha", path: "/mock/work/alpha", isGit: false, hasOpenspec: false, stacks: [] },
        { name: "beta", path: "/mock/work/beta", isGit: false, hasOpenspec: false, stacks: [] },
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
        cwd: "/mock/work/alpha/api",
        exe: "/usr/bin/node",
        projectDir: "/mock/work/alpha/api",
        projectLabel: "alpha / api",
        url: "http://127.0.0.1:8080",
        description: null,
        sshTunnel: "ssh -N -L 8080:127.0.0.1:8080 mock-host",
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
        cwd: "/mock/work/alpha/api",
        exe: "/usr/bin/node",
        projectDir: "/mock/work/alpha/api",
        projectLabel: "alpha / api",
        url: null,
        description: null,
        sshTunnel: "ssh -N -L 9229:127.0.0.1:9229 mock-host",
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
        cwd: "/mock/work/alpha/api",
        exe: "/usr/bin/python3",
        projectDir: "/mock/work/alpha/api",
        projectLabel: "alpha / api",
        url: "http://127.0.0.1:8000",
        description: null,
        sshTunnel: "ssh -N -L 8000:127.0.0.1:8000 mock-host",
        attachSnippet: JSON.stringify({ type: "python", request: "attach", name: "Attach Python (ml-worker)", connect: { host: "127.0.0.1", port: 5678 } }, null, 2),
      },
    ];
    const items = dir ? all.filter((s) => s.projectDir === dir) : all;
    return answer({
      items,
      services: items.filter((s) => s.kind !== "debugger"),
      debuggers: items.filter((s) => s.kind === "debugger"),
      docker: { ok: true, count: 0, error: null },
      portsDiscovery: "supported",
      scannedAt: new Date().toISOString(),
      host: "mock-host",
      directory: dir,
    });
  }
  if (p === "/teleharness/api/security/firewall") {
    return answer({
      scannedAt: new Date().toISOString(),
      lockfileExists: true,
      lockfileUpdatedAt: new Date().toISOString(),
      taintPolicy: { enabled: true, updatedAt: new Date().toISOString() },
      roots: [{ source: "portal", dir: "/mock/skills", exists: true }],
      counts: { total: 2, skills: 1, mcps: 1, pinned: 2, unpinned: 0, drifted: 0, missing: 0, critical: 0, high: 0, medium: 0, clean: 2 },
      items: [
        { kind: "mcp", id: "playwright", name: "playwright", source: "mcp", transport: "stdio", activeCount: 1, clis: [{ cli: "claude", enabled: true }], toolCount: 2, sha256: "a".repeat(64), pinnedSha256: "a".repeat(64), integrity: "pinned", driftReasons: [], findings: [], riskLevel: "clean" },
        { kind: "skill", id: "portal:demo-skill", name: "demo-skill", source: "portal", path: "/mock/skills/demo-skill", relPath: "demo-skill", fileCount: 1, scriptCount: 0, sha256: "b".repeat(64), pinnedSha256: "b".repeat(64), integrity: "pinned", driftReasons: [], findings: [], riskLevel: "clean" },
      ],
      mcpByName: { playwright: { integrity: "pinned", riskLevel: "clean", findingsCount: 0, driftReasons: [] } },
    });
  }
  if (p === "/teleharness/api/mcp/control/state") {
    return answer({
      cliOrder: ["claude", "codex", "opencode", "acp"],
      adapters: {
        claude: { cli: "claude", label: "Claude Code", filePath: "/mock/.claude.json", status: "ok", line: null, message: null, sha256: "mock1", serverCount: 1, writeLocked: false },
        codex: { cli: "codex", label: "Codex", filePath: "/mock/.codex/config.toml", status: "ok", line: null, message: null, sha256: "mock2", serverCount: 1, writeLocked: false },
        opencode: { cli: "opencode", label: "OpenCode", filePath: "/mock/opencode.json", status: "ok", line: null, message: null, sha256: "mock3", serverCount: 1, writeLocked: false },
        acp: { cli: "acp", label: "ACP (portal)", filePath: "/mock/acp-mcp.json", status: "missing", line: null, message: null, sha256: null, serverCount: 0, writeLocked: false },
      },
      fileHashes: { claude: "mock1", codex: "mock2", opencode: "mock3", acp: null },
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
          estimatedTokens: 4400,
          estimatedSource: "estimate",
          lastProbe: null,
        },
      ],
      driftCount: 0,
      tokenBudget: { totalTokens: 4400, activeServerCount: 1, warnThreshold: 15000, dangerThreshold: 30000, defaultWarnThreshold: 15000, isDefaultThreshold: true, level: "ok", breakdown: [{ name: "playwright", tokens: 4400, source: "estimate" }] },
      budgetSettings: { warnThreshold: 15000, dangerThreshold: 30000, defaultWarnThreshold: 15000, defaultDangerThreshold: 30000, minWarnThreshold: 1000, maxWarnThreshold: 500000, isDefault: true },
      profiles: [
        { id: "minimal", name: "Minimal", builtin: true, description: "Minimal footprint", enabledServers: [] },
        { id: "web-qa", name: "Web + QA", builtin: true, description: "Browser testing", enabledServers: ["playwright"] },
        { id: "full", name: "Full", builtin: true, description: "All MCPs", enabledServers: ["playwright"] },
      ],
      activeProfileId: "full",
      backupsCount: 0,
      busyCount: 0,
      checkedAt: new Date().toISOString(),
    });
  }
  if (p === "/teleharness/api/mcp/control/budget" && req.method === "PUT") {
    return answer({
      ok: true,
      budgetSettings: { warnThreshold: 15000, dangerThreshold: 30000, defaultWarnThreshold: 15000, defaultDangerThreshold: 30000, minWarnThreshold: 1000, maxWarnThreshold: 500000, isDefault: true },
    });
  }
  if (p === "/teleharness/api/mcp/control/backups") {
    return answer({ backups: [] });
  }

  if (p === "/teleharness/api/about") return answer({ version: null, opencodeVersion: "2.2.6", harness: { name: "slim", version: "3.0.7" }, mock: true });
  if (p === "/teleharness/api/dircheck") return answer({ ok: true });
  // Routes the mock has no recordings for: empty answers instead of 404s.
  if (p === "/teleharness/api/claude/agents") return answer({ agents: [] });
  if (p === "/teleharness/api/me/pins") return answer({ ids: mockPins, max: 20 });
  if (p === "/teleharness/api/voice") return answer({ enabled: false, ready: false, voices: [], stt: false, defaultVoice: "eugene" });
  if (p === "/teleharness/api/acp/catalog") return answer({ agents: [] });
  if (p === "/teleharness/api/admin/users") return answer({ users: [] });
  if (p === "/teleharness/api/turn-files") return answer({ files: [] });
  if (p === "/teleharness/api/me/system-prompt") return answer({ text: "", max: 4000 });

  // Merged busy/idle statuses: the client polls this every 3s; an empty
  // record = every session idle (real route exists only on the live proxy).
  if (p === "/teleharness/api/status") return answer({});
  if (p === "/teleharness/api/session/search") {
    const q = url.searchParams.get("q") ?? "";
    const { raw, words } = tokenizeQuery(q);
    if (!raw || words.length === 0) return answer({ query: raw, hits: [], indexing: { ready: true, indexed: 0, total: 0 } });
    const hits = [];
    try {
      const files = readdirSync(FIXTURES).filter((f) => /^messages-.+\.json$/.test(f));
      for (const f of files) {
        const sid = f.slice("messages-".length, -".json".length);
        const list = JSON.parse(readFileSync(path.join(FIXTURES, f), "utf8"));
        let best = null;
        let matchCount = 0;
        for (const m of Array.isArray(list) ? list : []) {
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
    } catch {}
    return answer({ query: raw, hits, indexing: { ready: true, indexed: hits.length, total: hits.length } });
  }
  if (p === "/teleharness/api/session") {
    if (created.length === 0) return sendFixture(res, "sessions.json");
    let list = [];
    try {
      list = JSON.parse(readFileSync(path.join(FIXTURES, "sessions.json"), "utf8"));
    } catch {}
    return answer([...created, ...list]);
  }
  const message = p.match(/^\/teleharness\/api\/session\/([^/]+)\/message$/);
  if (message && created.some((s) => s.id === decodeURIComponent(message[1]))) return answer([]);
  if (message) return sendFixture(res, `messages-${decodeURIComponent(message[1])}.json`);
  const plan = p.match(/^\/teleharness\/api\/session\/([^/]+)\/plan$/);
  if (plan) {
    const sid = decodeURIComponent(plan[1]);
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
    return answer({ sessionID: sid, todos: plans[sid] ?? [] });
  }
  if (p === "/teleharness/api/skills") {
    let list = [];
    try {
      list = JSON.parse(readFileSync(path.join(FIXTURES, "skills.json"), "utf8"));
    } catch {}
    return answer(list.map(({ content: _c, ...meta }) => meta));
  }
  const skillOne = p.match(/^\/teleharness\/api\/skills\/([^/]+)$/);
  if (skillOne) {
    const id = decodeURIComponent(skillOne[1]);
    let list = [];
    try {
      list = JSON.parse(readFileSync(path.join(FIXTURES, "skills.json"), "utf8"));
    } catch {}
    const found = list.find((s) => s.id === id || s.name === id);
    if (!found) {
      sendJson(res, 404, JSON.stringify({ error: "skill_not_found" }));
      return true;
    }
    return answer(found);
  }
  if (p === "/teleharness/api/browser/status") {
    return answer({ enabled: true, engine: "patchright", headful: true, executableFound: true, maxSessions: 24, activeSessions: 0, totalSessions: 0, browsersRunning: 0, savedProfiles: [] });
  }
  if (p === "/teleharness/api/browser/sessions") {
    return answer({ enabled: true, engine: "patchright", headful: true, executableFound: true, maxSessions: 24, activeSessions: 0, totalSessions: 0, browsersRunning: 0, savedProfiles: [], sessions: [] });
  }
  if (p === "/teleharness/api/provider") return sendFixture(res, "provider.json");
  if (p === "/teleharness/api/agent") return sendFixture(res, "agents.json");
  if (p === "/teleharness/api/project") return sendFixture(res, "projects.json");
  if (p === "/teleharness/api/mcp") return sendFixture(res, "mcp.json");
  if (p === "/teleharness/api/host") return sendFixture(res, "host.json");
  if (p === "/teleharness/api/usage") return sendFixture(res, "usage.json");
  // FEAT-11.18: раздел «Подписки» — карточки провайдеров; z.ai берётся из той же фикстуры usage.json
  if (p === "/teleharness/api/subscriptions") {
    let u = null;
    try {
      u = JSON.parse(readFileSync(path.join(FIXTURES, "usage.json"), "utf8"));
    } catch {}
    const zai = u?.ok ? { id: "zai", title: "z.ai", badge: "Coding Plan", state: "ok", plan: u.plan ?? null, fetchedAt: u.fetchedAt ?? Date.now(), windows: u.windows ?? [] } : { id: "zai", title: "z.ai", badge: "Coding Plan", state: "error", reason: "network" };
    sendJson(res, 200, JSON.stringify({ providers: [zai, { id: "claude", title: "Claude", badge: "подписка", state: "no-api", hint: "claude-subscription" }] }));
    return true;
  }
  if (p === "/teleharness/api/dialogs") return sendFixture(res, "dialogs.json");
  if (p === "/teleharness/api/event") {
    streamEvents(res).catch(() => res.destroy());
    return true;
  }
  return false;
}
