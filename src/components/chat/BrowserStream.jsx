// Встроенный live-стрим браузера внутри раскрытого шага инструмента (.tool-body).
// По умолчанию шаг свёрнут и этот компонент НЕ смонтирован (0 сетевых соединений).
// При раскрытии подключается по WebSocket (с авто-fallback на SSE + POST /input),
// сохраняет высоту в рамках .tool-body (max-height: 240px) и позволяет открыть полный экран.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { browserSessions, setNotice } from "../../lib/store.js";
import { t } from "../../lib/i18n.js";
import BrowserFullscreenModal from "./BrowserFullscreenModal.jsx";

// За обратным прокси без WS-апгрейда (например teleharness-edge) не бьёмся в /ticket + /ws -> 404
// на каждом раскрытии шага: после первого отказа рукопожатия 10 минут идём сразу по SSE.
const WS_SKIP_TTL_MS = 10 * 60 * 1000;
let wsSkipUntil = 0;

export function __resetBrowserStreamTransportCache() {
  wsSkipUntil = 0;
}

export default function BrowserStream({
  sessionId: explicitSessionId = null,
  chatSessionId = null,
  stepStatus = "running",
}) {
  const [resolvedId, setResolvedId] = useState(explicitSessionId);
  const [frameSrc, setFrameSrc] = useState(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [viewport, setViewport] = useState({ width: 1280, height: 800 });
  const [transport, setTransport] = useState("connecting"); // connecting | ws | sse | ended | error | unavailable
  const [ended, setEnded] = useState(false);
  const [endedReason, setEndedReason] = useState(null);
  const [errMsg, setErrMsg] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [reconnectSeq, setReconnectSeq] = useState(0);

  const wsRef = useRef(null);
  const esRef = useRef(null);
  const openSseRef = useRef(null);
  const modeRef = useRef("preview");
  const endedRef = useRef(false);

  // Резолвим sessionId: сначала явный (из метаданных / [browser-session:<id>]),
  // затем из SSE-реестра browserSessions или через GET /browser/sessions?chatSessionId=...
  useEffect(() => {
    if (explicitSessionId) {
      setResolvedId(explicitSessionId);
      return;
    }
    const map = browserSessions.value || {};
    const list = Object.values(map);
    const match = list
      .filter((s) => (!chatSessionId || !s.chatSessionId || s.chatSessionId === chatSessionId))
      .sort((a, b) => (b.lastActivityAt || b.createdAt || 0) - (a.lastActivityAt || a.createdAt || 0))[0];
    if (match?.id) {
      setResolvedId(match.id);
      return;
    }
    let cancelled = false;
    api.browserSessions({ chatSessionId, includeEnded: true })
      .then((resp) => {
        if (cancelled) return;
        const found = Array.isArray(resp?.sessions) ? resp.sessions[0] : null;
        if (found?.id) {
          setResolvedId(found.id);
          if (found.url) setUrl(found.url);
          if (found.title) setTitle(found.title);
          if (found.status === "ended") {
            endedRef.current = true;
            setEnded(true);
            setEndedReason(found.endedReason || null);
            setTransport("ended");
          }
        } else {
          setTransport("unavailable");
        }
      })
      .catch(() => {
        if (!cancelled) setTransport("unavailable");
      });
    return () => { cancelled = true; };
  }, [explicitSessionId, chatSessionId, browserSessions.value]);

  // Синхронизируем статус завершения из глобального SSE-сигнала browserSessions
  const knownSession = resolvedId ? browserSessions.value?.[resolvedId] : null;
  useEffect(() => {
    if (!knownSession) return;
    if (knownSession.url) setUrl(knownSession.url);
    if (knownSession.title) setTitle(knownSession.title);
    if (knownSession.status === "ended" && !endedRef.current) {
      endedRef.current = true;
      setEnded(true);
      setEndedReason(knownSession.endedReason || null);
      setTransport("ended");
    }
  }, [knownSession?.status, knownSession?.url, knownSession?.title, knownSession?.endedReason]);

  const applyEvent = useCallback((evt) => {
    if (!evt || typeof evt !== "object") return;
    if (evt.type === "meta") {
      const info = evt.session && typeof evt.session === "object" ? evt.session : evt;
      if (info.url) setUrl(info.url);
      if (info.title) setTitle(info.title);
      if (info.viewport) setViewport(info.viewport);
      if (info.status === "ended") {
        endedRef.current = true;
        setEnded(true);
        setEndedReason(info.endedReason || info.endReason || null);
        setTransport("ended");
      }
      return;
    }
    if (evt.type === "frame" && typeof evt.data === "string" && evt.data) {
      const mime = evt.mime || "image/jpeg";
      setFrameSrc(`data:${mime};base64,${evt.data}`);
      if (evt.width && evt.height) setViewport({ width: evt.width, height: evt.height });
      return;
    }
    if (evt.type === "ended") {
      endedRef.current = true;
      setEnded(true);
      setEndedReason(evt.reason || null);
      setTransport("ended");
      setNotice(t("browser.streamEndedShort"), 6000);
    }
  }, []);

  // Подключение к стриму (WS с автоматическим fallback на SSE и кешированием отказа WS).
  // Разрывается автоматически при размонтировании (сворачивании шага).
  useEffect(() => {
    if (!resolvedId) return undefined;
    let disposed = false;
    let fallbackTimer = null;
    let fellBack = false;
    let sseErrCount = 0;

    const cleanup = () => {
      disposed = true;
      openSseRef.current = null;
      clearTimeout(fallbackTimer);
      if (wsRef.current) {
        try { wsRef.current.close(); } catch {}
        wsRef.current = null;
      }
      if (esRef.current) {
        try { esRef.current.close(); } catch {}
        esRef.current = null;
      }
    };

    const openSse = (mode = modeRef.current) => {
      if (disposed || endedRef.current) return;
      if (typeof EventSource === "undefined") {
        setTransport("error");
        setErrMsg(t("browser.connectError"));
        return;
      }
      if (esRef.current) {
        try { esRef.current.close(); } catch {}
        esRef.current = null;
      }
      sseErrCount = 0;
      setTransport("sse");
      setErrMsg(null);
      const es = new EventSource(api.browserStreamUrl(resolvedId, mode));
      esRef.current = es;
      es.onopen = () => {
        if (disposed || esRef.current !== es) return;
        sseErrCount = 0;
        setErrMsg(null);
        if (!endedRef.current) setTransport("sse");
      };
      es.onmessage = (e) => {
        if (disposed || esRef.current !== es) return;
        sseErrCount = 0;
        try {
          applyEvent(JSON.parse(e.data));
        } catch {}
      };
      es.onerror = () => {
        if (disposed || endedRef.current || esRef.current !== es) return;
        sseErrCount += 1;
        // Проверяем статус сессии: отличаем завершение/404 от кратковременного разрыва мобильной сети.
        api.browserSession(resolvedId)
          .then((info) => {
            if (disposed || esRef.current !== es) return;
            if (info?.status === "ended") {
              endedRef.current = true;
              setEnded(true);
              setEndedReason(info.endedReason || info.endReason || null);
              setTransport("ended");
              try { es.close(); } catch {}
              esRef.current = null;
              return;
            }
            if (sseErrCount >= 4) {
              try { es.close(); } catch {}
              esRef.current = null;
              setTransport("error");
              setErrMsg(t("browser.connectError"));
            }
          })
          .catch((err) => {
            if (disposed || endedRef.current || esRef.current !== es) return;
            if (err?.status === 404) {
              try { es.close(); } catch {}
              esRef.current = null;
              setErrMsg(null);
              setTransport("unavailable");
              return;
            }
            if (sseErrCount >= 3) {
              try { es.close(); } catch {}
              esRef.current = null;
              setTransport("error");
              setErrMsg(t("browser.connectError"));
            }
          });
      };
    };
    openSseRef.current = openSse;

    const fallbackToSse = (markSkip = true) => {
      if (disposed || endedRef.current || fellBack) return;
      fellBack = true;
      clearTimeout(fallbackTimer);
      if (markSkip) wsSkipUntil = Date.now() + WS_SKIP_TTL_MS;
      if (wsRef.current) {
        const w = wsRef.current;
        wsRef.current = null;
        try { w.close(); } catch {}
      }
      openSse(modeRef.current);
    };

    const connect = async () => {
      setErrMsg(null);
      setTransport("connecting");
      try {
        const meta = await api.browserSession(resolvedId);
        if (disposed) return;
        if (meta?.url) setUrl(meta.url);
        if (meta?.title) setTitle(meta.title);
        if (meta?.viewport) setViewport(meta.viewport);
        if (meta?.lastFrame?.data) {
          setFrameSrc(`data:${meta.lastFrame.mime || "image/jpeg"};base64,${meta.lastFrame.data}`);
        }
        if (meta?.status === "ended") {
          endedRef.current = true;
          setEnded(true);
          setEndedReason(meta.endedReason || meta.endReason || null);
          setTransport("ended");
          return;
        }
      } catch (err) {
        if (disposed) return;
        if (err?.status === 404) {
          setTransport("unavailable");
          return;
        }
      }

      if (typeof WebSocket === "undefined" || Date.now() < wsSkipUntil) {
        fallbackToSse(false);
        return;
      }

      try {
        const ticketResp = await api.browserTicket(resolvedId);
        if (disposed) return;
        if (!ticketResp?.ticket) {
          fallbackToSse(false);
          return;
        }
        const ws = new WebSocket(api.browserWsUrl(resolvedId, ticketResp.ticket, modeRef.current));
        wsRef.current = ws;
        let opened = false;

        fallbackTimer = setTimeout(() => {
          if (!opened && !disposed) fallbackToSse(true);
        }, 2500);

        ws.onopen = () => {
          opened = true;
          clearTimeout(fallbackTimer);
          if (!disposed && !endedRef.current) setTransport("ws");
        };
        ws.onmessage = (e) => {
          try {
            applyEvent(JSON.parse(e.data));
          } catch {}
        };
        ws.onerror = () => {
          if (!opened && !disposed) fallbackToSse(true);
        };
        ws.onclose = () => {
          if (wsRef.current === ws) wsRef.current = null;
          if (!disposed && !endedRef.current && !opened) fallbackToSse(true);
        };
      } catch {
        if (!disposed) fallbackToSse(false);
      }
    };

    void connect();
    return cleanup;
  }, [resolvedId, applyEvent, reconnectSeq]);

  // Авто-восстановление после возврата сети или разблокировки экрана телефона
  useEffect(() => {
    if (transport !== "error" || ended || !resolvedId) return undefined;
    const retry = () => setReconnectSeq((n) => n + 1);
    const onVis = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") retry();
    };
    globalThis.addEventListener?.("online", retry);
    document?.addEventListener?.("visibilitychange", onVis);
    return () => {
      globalThis.removeEventListener?.("online", retry);
      document?.removeEventListener?.("visibilitychange", onVis);
    };
  }, [transport, ended, resolvedId]);

  // Обновление режима качества (preview ↔ fullscreen)
  useEffect(() => {
    const nextMode = fullscreen ? "fullscreen" : "preview";
    if (modeRef.current === nextMode) return;
    modeRef.current = nextMode;
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ type: "mode", mode: nextMode })); } catch {}
    } else if (esRef.current && resolvedId && !endedRef.current && openSseRef.current) {
      // Переоткрываем SSE через общий openSse, сохраняя onerror и защиту от утечек
      openSseRef.current(nextMode);
    }
  }, [fullscreen, resolvedId]);

  const sendInput = useCallback((payload) => {
    if (!resolvedId || endedRef.current) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: "input", ...payload }));
        return;
      } catch {}
    }
    api.browserInput(resolvedId, payload).catch(() => {});
  }, [resolvedId]);

  const handleSaveCookies = useCallback(async () => {
    if (!resolvedId) return;
    await api.browserSaveCookies(resolvedId, "default");
  }, [resolvedId]);

  if (transport === "unavailable") {
    return (
      <div class="browser-stream is-empty" data-browser-stream="unavailable">
        <div class="browser-stream-head">
          <span class="browser-stream-url">{t("browser.noActiveSession")}</span>
          {(stepStatus === "completed" || stepStatus === "error" || Boolean(resolvedId)) && (
            <span class="browser-pill is-ended">{t("browser.statusEnded")}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <div class={"browser-stream" + (ended ? " is-ended" : "")} data-browser-stream={resolvedId || "pending"}>
        <div class="browser-stream-head">
          <span class={"browser-pill " + (ended ? "is-ended" : transport === "error" ? "is-err" : "is-live")}>
            <span class="browser-pill-dot" aria-hidden="true" />
            {ended
              ? t("browser.statusEnded")
              : transport === "sse"
                ? t("browser.statusLiveSse")
                : transport === "ws"
                  ? t("browser.statusLive")
                  : transport === "error"
                    ? t("browser.statusError")
                    : t("browser.connectingShort")}
          </span>
          <span class="browser-stream-url" title={url || title || ""}>
            {url || title || t("browser.waitingUrl")}
          </span>
          {transport === "error" && !ended ? (
            <button
              type="button"
              class="browser-stream-expand-btn"
              onClick={() => setReconnectSeq((n) => n + 1)}
              data-browser-retry="1"
            >
              ↻ {t("browser.reload")}
            </button>
          ) : (
            <button
              type="button"
              class="browser-stream-expand-btn"
              onClick={() => setFullscreen(true)}
              data-browser-expand="1"
            >
              ⤢ {t("browser.fullscreen")}
            </button>
          )}
        </div>

        <button
          type="button"
          class="browser-stream-viewport"
          onClick={() => (transport === "error" && !ended ? setReconnectSeq((n) => n + 1) : setFullscreen(true))}
          aria-label={t("browser.openFullscreenAria")}
        >
          {frameSrc ? (
            <img
              class="browser-stream-img"
              src={frameSrc}
              alt={title || url || t("browser.frameAlt")}
              draggable={false}
            />
          ) : (
            <span class="browser-stream-placeholder">
              {errMsg || (ended ? t("browser.streamEndedShort") : t("browser.connecting"))}
            </span>
          )}
        </button>

        {ended && (
          <div class="browser-ended-banner is-inline" role="status" aria-live="polite" data-browser-ended-inline="1">
            {t("browser.streamEndedBanner")}
          </div>
        )}
      </div>

      {fullscreen && (
        <BrowserFullscreenModal
          sessionId={resolvedId}
          frameSrc={frameSrc}
          url={url}
          title={title}
          viewport={viewport}
          transport={transport}
          ended={ended}
          endedReason={endedReason}
          onSendInput={sendInput}
          onSaveCookies={handleSaveCookies}
          onExit={() => setFullscreen(false)}
        />
      )}
    </>
  );
}
