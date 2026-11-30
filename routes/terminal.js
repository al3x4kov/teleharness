// FEAT-21.4: admin-only маршруты и WebSocket upgrade мобильного Web-терминала.
// Защита от CSWSH: строгая проверка Origin === Host (+ cookie-сессия и one-time ticket для WS).
// Никакого логирования stdin/stdout.
import { upgradeWebSocket } from "../lib/ws-frame.js";

/**
 * Checks whether the request's Origin header matches the request's Host / X-Forwarded-Host.
 * If requireOrigin=true (WebSocket upgrade), a missing Origin is rejected (403).
 */
export function isSameOrigin(req, { requireOrigin = false } = {}) {
  const origin = req?.headers?.origin;
  if (!origin) return !requireOrigin;
  let originHost;
  try {
    originHost = new URL(String(origin)).host.toLowerCase();
  } catch {
    return false;
  }
  const rawHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (!rawHost) return false;
  return originHost === rawHost;
}

export function terminalRoutes({ sendJson, readJsonBody, manager }) {
  const getMgr = () => (typeof manager === "function" ? manager() : manager);

  const checkOrigin = (req, res) => {
    if (!isSameOrigin(req, { requireOrigin: false })) {
      sendJson(res, 403, { error: "origin mismatch" });
      return false;
    }
    return true;
  };

  return [
    {
      method: "GET",
      path: "/teleharness/api/terminal/status",
      scope: "admin",
      handler: ({ res }) => {
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { enabled: false, reason: "terminal_unavailable" });
        return sendJson(res, 200, mgr.status());
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/terminal/sessions",
      scope: "admin",
      handler: ({ res }) => {
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const st = mgr.status();
        return sendJson(res, 200, { ...st, sessions: mgr.list() });
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/terminal/sessions",
      scope: "admin",
      handler: async ({ req, res }) => {
        if (!checkOrigin(req, res)) return;
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const body = (await readJsonBody(req, 16 * 1024)) ?? {};
        const r = mgr.create({
          directory: body.directory ?? body.cwd ?? "",
          cols: body.cols,
          rows: body.rows,
        });
        if (!r.ok) {
          return sendJson(res, r.status || 400, {
            error: r.error,
            code: r.code ?? null,
            ...(r.fallbackDir ? { fallbackDir: r.fallbackDir } : {}),
            ...(r.sessions ? { sessions: r.sessions } : {}),
          });
        }
        return sendJson(res, 201, r.session);
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/terminal\/sessions\/([A-Za-z0-9_-]{4,64})\/ticket$/,
      scope: "admin",
      handler: ({ req, res, user, match }) => {
        if (!checkOrigin(req, res)) return;
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const st = mgr.status();
        if (!st.enabled) return sendJson(res, 503, { error: st.message, code: st.reason });
        const issued = mgr.issueTicket(match[1], user?.id);
        if (!issued) return sendJson(res, 404, { error: "Сессия терминала не найдена", code: "session_not_found" });
        return sendJson(res, 200, issued);
      },
    },
    {
      method: "GET",
      path: /^\/teleharness\/api\/terminal\/sessions\/([A-Za-z0-9_-]{4,64})\/stream$/,
      scope: "admin",
      handler: ({ req, res, match }) => {
        if (!checkOrigin(req, res)) return;
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const sess = mgr.get(match[1]);
        if (!sess) return sendJson(res, 404, { error: "Сессия терминала не найдена", code: "session_not_found" });

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        res.write(": connected\n\n");

        const sendEvt = (evt) => {
          if (res.writableEnded || res.destroyed) return;
          res.write(`data: ${JSON.stringify(evt)}\n\n`);
        };
        const unsub = sess.subscribe({
          send: sendEvt,
          onClose: () => {
            if (!res.writableEnded && !res.destroyed) res.end();
          },
        });
        const keepalive = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
        }, 15_000);
        keepalive.unref?.();

        const cleanup = () => {
          clearInterval(keepalive);
          unsub();
        };
        req.on("close", cleanup);
        res.on("close", cleanup);
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/terminal\/sessions\/([A-Za-z0-9_-]{4,64})\/input$/,
      scope: "admin",
      handler: async ({ req, res, match }) => {
        if (!checkOrigin(req, res)) return;
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const sess = mgr.get(match[1]);
        if (!sess || !sess.alive) return sendJson(res, 404, { error: "Сессия терминала не найдена", code: "session_not_found" });
        const body = await readJsonBody(req, 64 * 1024);
        if (body === null) return sendJson(res, 400, { error: "Некорректный JSON" });
        if (typeof body.signal === "string") {
          sess.signal(body.signal);
          return sendJson(res, 200, { ok: true });
        }
        if (typeof body.data !== "string") return sendJson(res, 400, { error: "Ожидается строковое поле data" });
        sess.write(body.data);
        return sendJson(res, 200, { ok: true });
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/terminal\/sessions\/([A-Za-z0-9_-]{4,64})\/resize$/,
      scope: "admin",
      handler: async ({ req, res, match }) => {
        if (!checkOrigin(req, res)) return;
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const sess = mgr.get(match[1]);
        if (!sess || !sess.alive) return sendJson(res, 404, { error: "Сессия терминала не найдена", code: "session_not_found" });
        const body = await readJsonBody(req, 4096);
        if (!body) return sendJson(res, 400, { error: "Некорректный JSON" });
        sess.resize(body.cols, body.rows);
        return sendJson(res, 200, { ok: true });
      },
    },
    {
      method: "DELETE",
      path: /^\/teleharness\/api\/terminal\/sessions\/([A-Za-z0-9_-]{4,64})$/,
      scope: "admin",
      handler: ({ req, res, url, match }) => {
        if (!checkOrigin(req, res)) return;
        const mgr = getMgr();
        if (!mgr) return sendJson(res, 503, { error: "terminal unavailable" });
        const force = url.searchParams.get("force") === "1";
        const r = mgr.close(match[1], { force });
        if (!r.ok) return sendJson(res, r.status || 404, { error: r.error });
        return sendJson(res, 200, { ok: true });
      },
    },
  ];
}

function rejectUpgrade(socket, status, text) {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${text}`);
  } catch {}
  socket.destroy();
}

/**
 * Handles HTTP Upgrade requests for /teleharness/api/terminal/ws (and legacy /teleharness/api/terminal/ws).
 * Strictly enforces:
 *   1. terminal enabled
 *   2. matching Origin header (CSWSH defense)
 *   3. valid admin session via userFromReq
 *   4. valid single-use ticket for the requested session id
 */
export function createTerminalUpgradeHandler({ manager, userFromReq, isAdmin }) {
  return (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      return rejectUpgrade(socket, 400, "Bad Request");
    }
    const p = url.pathname;
    if (p !== "/teleharness/api/terminal/ws" && p !== "/teleharness/api/terminal/ws") {
      return rejectUpgrade(socket, 404, "Not Found");
    }
    const mgr = typeof manager === "function" ? manager() : manager;
    if (!mgr || !mgr.status().enabled) {
      return rejectUpgrade(socket, 503, "Terminal Disabled");
    }
    // Strict CSWSH check: WebSocket MUST present matching Origin
    if (!isSameOrigin(req, { requireOrigin: true })) {
      return rejectUpgrade(socket, 403, "Forbidden Origin");
    }
    const auth = userFromReq(req);
    if (!auth?.user || !isAdmin(auth.user)) {
      return rejectUpgrade(socket, 403, "Admin Only");
    }
    const id = url.searchParams.get("id") || "";
    const ticket = url.searchParams.get("ticket") || "";
    if (!mgr.consumeTicket(ticket, id, auth.user.id)) {
      return rejectUpgrade(socket, 403, "Invalid Ticket");
    }
    const sess = mgr.get(id);
    if (!sess || !sess.alive) {
      return rejectUpgrade(socket, 404, "Session Not Found");
    }

    const ws = upgradeWebSocket(req, socket, head);
    if (!ws) {
      return rejectUpgrade(socket, 400, "Bad WebSocket Handshake");
    }

    const unsub = sess.subscribe({
      send: (evt) => ws.send(JSON.stringify(evt)),
      onClose: () => ws.close(1000, "session ended"),
    });

    ws.onMessage((raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.type === "input" && typeof msg.data === "string") {
        sess.write(msg.data);
      } else if (msg.type === "resize") {
        sess.resize(msg.cols, msg.rows);
      } else if (msg.type === "signal" && typeof msg.signal === "string") {
        sess.signal(msg.signal);
      } else if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      }
    });

    ws.onClose(() => {
      unsub();
    });
  };
}
