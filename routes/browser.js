// admin-only маршруты, WebSocket upgrade и SSE/POST fallback
// для интерактивного стриминга браузера в чате, а также локальный bridge для MCP-сервера.
import { upgradeWebSocket } from "../lib/ws-frame.js";
import { isSameOrigin } from "./terminal.js";

const SESSION_ID_RE = "[A-Za-z0-9_-]{4,64}";

export function browserRoutes({ sendJson, readJsonBody, hub }) {
  const getHub = () => (typeof hub === "function" ? hub() : hub);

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
      path: "/teleharness/api/browser/status",
      scope: "admin",
      handler: ({ res }) => {
        const h = getHub();
        if (!h) return sendJson(res, 503, { enabled: false, reason: "browser_unavailable" });
        return sendJson(res, 200, h.status());
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/browser/sessions",
      scope: "admin",
      handler: ({ res, url }) => {
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const chatSessionId = url.searchParams.get("chatSessionId") || null;
        const includeEnded = url.searchParams.get("includeEnded") !== "0";
        return sendJson(res, 200, {
          ...h.status(),
          sessions: h.list({ chatSessionId, includeEnded }),
        });
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/browser/sessions",
      scope: "admin",
      handler: async ({ req, res }) => {
        if (!checkOrigin(req, res)) return;
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const body = (await readJsonBody(req, 16 * 1024)) ?? {};
        const r = await h.createSession({
          chatSessionId: body.chatSessionId || null,
          label: body.label || "",
          viewport: body.viewport,
          useSavedCookies: body.useSavedCookies === undefined ? true : Boolean(body.useSavedCookies),
          profileName: body.profileName || "default",
        });
        if (!r.ok) {
          return sendJson(res, r.status || 400, {
            error: r.error,
            code: r.code ?? null,
            ...(r.sessions ? { sessions: r.sessions } : {}),
          });
        }
        return sendJson(res, 201, r.session);
      },
    },
    {
      method: "GET",
      path: new RegExp(`^/teleharness/api/browser/sessions/(${SESSION_ID_RE})$`),
      scope: "admin",
      handler: ({ res, match }) => {
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const summary = h.getSummary(match[1]);
        if (!summary) return sendJson(res, 404, { error: "Сессия браузера не найдена", code: "session_not_found" });
        return sendJson(res, 200, summary);
      },
    },
    {
      method: "POST",
      path: new RegExp(`^/teleharness/api/browser/sessions/(${SESSION_ID_RE})/ticket$`),
      scope: "admin",
      handler: ({ req, res, user, match }) => {
        if (!checkOrigin(req, res)) return;
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const st = h.status();
        if (!st.enabled) return sendJson(res, 503, { error: "Стриминг браузера отключён", code: "browser_disabled" });
        const issued = h.issueTicket(match[1], user?.id);
        if (!issued) return sendJson(res, 404, { error: "Сессия браузера не найдена", code: "session_not_found" });
        return sendJson(res, 200, issued);
      },
    },
    {
      method: "GET",
      path: new RegExp(`^/teleharness/api/browser/sessions/(${SESSION_ID_RE})/stream$`),
      scope: "admin",
      handler: ({ req, res, url, match }) => {
        if (!checkOrigin(req, res)) return;
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        if (!h.get(match[1])) {
          return sendJson(res, 404, { error: "Сессия браузера не найдена", code: "session_not_found" });
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        res.write(": connected\n\n");

        const MAX_SSE_BUFFER = 256 * 1024;
        const MAX_CONSECUTIVE_DROPS = 40;
        let cleaned = false;
        let keepalive = null;
        let sub = null;
        let consecutiveDrops = 0;

        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          if (keepalive) {
            clearInterval(keepalive);
            keepalive = null;
          }
          sub?.unsubscribe?.();
        };

        const sendEvt = (evt) => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          // Backpressure: если клиент (например, свёрнутый телефон) не успевает читать SSE,
          // сбрасываем видеокадры вместо бесконечной буферизации в V8 heap (защита от OOM).
          if (evt?.type === "frame") {
            if (res.writableNeedDrain || (res.writableLength || 0) > MAX_SSE_BUFFER) {
              consecutiveDrops += 1;
              if (consecutiveDrops >= MAX_CONSECUTIVE_DROPS) {
                cleanup();
                if (!res.writableEnded && !res.destroyed) {
                  try { res.end(); } catch {}
                }
              }
              return;
            }
            consecutiveDrops = 0;
          }
          try {
            res.write(`data: ${JSON.stringify(evt)}\n\n`);
          } catch {
            cleanup();
          }
        };
        const mode = url.searchParams.get("mode") === "fullscreen" ? "fullscreen" : "preview";
        sub = h.subscribe(match[1], {
          send: sendEvt,
          mode,
          onClose: () => {
            cleanup();
            if (!res.writableEnded && !res.destroyed) {
              try { res.end(); } catch {}
            }
          },
        });
        if (!sub) {
          cleanup();
          if (!res.writableEnded && !res.destroyed) res.end();
          return;
        }
        keepalive = setInterval(() => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          if (res.writableNeedDrain || (res.writableLength || 0) > MAX_SSE_BUFFER) return;
          try { res.write(": ping\n\n"); } catch { cleanup(); }
        }, 15_000);
        keepalive.unref?.();

        req.on("close", cleanup);
        req.on("aborted", cleanup);
        res.on("close", cleanup);
        res.on("error", cleanup);
      },
    },
    {
      method: "POST",
      path: new RegExp(`^/teleharness/api/browser/sessions/(${SESSION_ID_RE})/input$`),
      scope: "admin",
      handler: async ({ req, res, match }) => {
        if (!checkOrigin(req, res)) return;
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const body = await readJsonBody(req, 64 * 1024);
        if (!body) return sendJson(res, 400, { error: "Некорректный JSON" });
        const r = await h.dispatchInput(match[1], body);
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code ?? null });
        return sendJson(res, 200, r);
      },
    },
    {
      method: "POST",
      path: new RegExp(`^/teleharness/api/browser/sessions/(${SESSION_ID_RE})/save-cookies$`),
      scope: "admin",
      handler: async ({ req, res, match }) => {
        if (!checkOrigin(req, res)) return;
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const body = (await readJsonBody(req, 4096)) ?? {};
        const r = await h.saveCookies(match[1], body.profileName || "default");
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code ?? null });
        return sendJson(res, 200, r);
      },
    },
    {
      method: "DELETE",
      path: new RegExp(`^/teleharness/api/browser/sessions/(${SESSION_ID_RE})$`),
      scope: "admin",
      handler: async ({ req, res, match }) => {
        if (!checkOrigin(req, res)) return;
        const h = getHub();
        if (!h) return sendJson(res, 503, { error: "browser hub unavailable" });
        const r = await h.endSession(match[1], "user_closed");
        if (!r.ok) return sendJson(res, r.status || 404, { error: r.error });
        return sendJson(res, 200, { ok: true, session: r.session });
      },
    },
  ];
}

// Внутренний loopback-bridge для bin/teleharness-browser-mcp.mjs (до cookie-auth, строго 127.0.0.1 + токен 0600).
export function createBrowserBridgeHandler({ hub, sendJson, readJsonBody }) {
  const getHub = () => (typeof hub === "function" ? hub() : hub);

  return async (req, res, url) => {
    const p = url.pathname;
    if (!p.startsWith("/teleharness/api/browser/bridge/")) return false;

    const remote = String(req.socket?.remoteAddress || "");
    const isLocal = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    if (!isLocal || req.headers["x-forwarded-for"]) {
      sendJson(res, 403, { error: "loopback only" });
      return true;
    }

    const h = getHub();
    if (!h) {
      sendJson(res, 503, { error: "browser hub unavailable" });
      return true;
    }

    const token = String(req.headers["x-teleharness-browser-token"] || "");
    if (!h.verifyBridgeToken(token)) {
      sendJson(res, 403, { error: "invalid bridge token" });
      return true;
    }

    if (req.method === "POST" && p === "/teleharness/api/browser/bridge/session") {
      const body = (await readJsonBody(req, 32 * 1024)) ?? {};
      const r = await h.createSession({
        id: body.id || null,
        chatSessionId: body.chatSessionId || null,
        label: body.label || "",
        viewport: body.viewport,
        useSavedCookies: body.useSavedCookies === undefined ? true : Boolean(body.useSavedCookies),
        profileName: body.profileName || "default",
      });
      if (!r.ok) sendJson(res, r.status || 400, { error: r.error, code: r.code ?? null });
      else sendJson(res, 201, r.session);
      return true;
    }

    const execMatch = p.match(new RegExp(`^/teleharness/api/browser/bridge/session/(${SESSION_ID_RE})/exec$`));
    if (req.method === "POST" && execMatch) {
      const body = (await readJsonBody(req, 256 * 1024)) ?? {};
      const r = await h.execTool(execMatch[1], String(body.tool || ""), body.args || {});
      if (!r.ok) sendJson(res, r.status || 422, { error: r.error, code: r.code ?? null });
      else sendJson(res, 200, r);
      return true;
    }

    const closeMatch = p.match(new RegExp(`^/teleharness/api/browser/bridge/session/(${SESSION_ID_RE})$`));
    if (req.method === "DELETE" && closeMatch) {
      const reason = url.searchParams.get("reason") || "agent_closed";
      const r = await h.endSession(closeMatch[1], reason);
      if (!r.ok) sendJson(res, r.status || 404, { error: r.error });
      else sendJson(res, 200, { ok: true, session: r.session });
      return true;
    }

    sendJson(res, 404, { error: "unknown bridge endpoint" });
    return true;
  };
}

function rejectUpgrade(socket, status, text) {
  const body = String(text || "");
  try {
    socket.end(
      `HTTP/1.1 ${status} ${body}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      () => {
        try { socket.destroy(); } catch {}
      },
    );
  } catch {
    try { socket.destroy(); } catch {}
  }
}

export function createBrowserUpgradeHandler({ hub, userFromReq, isAdmin }) {
  return (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      return rejectUpgrade(socket, 400, "Bad Request");
    }
    const p = url.pathname;
    if (p !== "/teleharness/api/browser/ws") {
      return rejectUpgrade(socket, 404, "Not Found");
    }
    const h = typeof hub === "function" ? hub() : hub;
    if (!h || !h.status().enabled) {
      return rejectUpgrade(socket, 503, "Browser Stream Disabled");
    }
    if (!isSameOrigin(req, { requireOrigin: true })) {
      return rejectUpgrade(socket, 403, "Forbidden Origin");
    }
    const auth = userFromReq(req);
    if (!auth?.user || !isAdmin(auth.user)) {
      return rejectUpgrade(socket, 403, "Admin Only");
    }
    const id = url.searchParams.get("id") || "";
    const ticket = url.searchParams.get("ticket") || "";
    if (!h.consumeTicket(ticket, id, auth.user.id)) {
      return rejectUpgrade(socket, 403, "Invalid Ticket");
    }
    if (!h.get(id)) {
      return rejectUpgrade(socket, 404, "Session Not Found");
    }

    const ws = upgradeWebSocket(req, socket, head);
    if (!ws) {
      return rejectUpgrade(socket, 400, "Bad WebSocket Handshake");
    }

    const mode = url.searchParams.get("mode") === "fullscreen" ? "fullscreen" : "preview";
    const sub = h.subscribe(id, {
      mode,
      send: (evt) => {
        if (evt?.type === "frame" && (socket.writableNeedDrain || (socket.writableLength || 0) > 512 * 1024)) {
          return;
        }
        ws.send(JSON.stringify(evt));
      },
      onClose: () => ws.close(1000, "server shutdown"),
    });
    if (!sub) {
      ws.close(1011, "subscribe failed");
      return;
    }

    ws.onMessage((raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.type === "input") {
        void h.dispatchInput(id, msg);
      } else if (msg.type === "mode") {
        sub.setMode(msg.mode);
      } else if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      }
    });

    ws.onClose(() => {
      sub.unsubscribe();
      try { socket.destroy(); } catch {}
    });
  };
}
