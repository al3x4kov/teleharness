// FEAT-21.4: Mobile Web Terminal PTY (admin-only).
// Dual transport: WebSocket (cookie + single-use ticket, Origin-checked) with
// automatic fallback to SSE + POST within 1.8s. Zero disk/storage I/O logging.
import { useEffect, useRef, useState } from "preact/hooks";
import "./terminal.css";
import { api } from "../../lib/api.js";
import { L } from "../../lib/i18n.js";
import { createAnsiScreen, splitUrls } from "../../lib/ansi.js";
import { me } from "../../lib/store.js";
import { navigate, useRoute } from "../../lib/router.js";
import { MenuButton } from "../Menu.jsx";
import { Modal } from "./HomeView.jsx";

const FONT_KEY = "teleharness.terminal.fontSize";
const MIN_FONT = 11;
const MAX_FONT = 20;
const DEFAULT_FONT = 13;
const WS_FALLBACK_MS = 1800;

export function ctrlChar(ch) {
  if (!ch || typeof ch !== "string") return "";
  const code = ch.toUpperCase().charCodeAt(0);
  if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  return ch;
}

function readFontSize() {
  try {
    const n = Number(localStorage.getItem(FONT_KEY));
    if (Number.isFinite(n) && n >= MIN_FONT && n <= MAX_FONT) return Math.round(n);
  } catch {}
  return DEFAULT_FONT;
}

function saveFontSize(n) {
  try {
    localStorage.setItem(FONT_KEY, String(n));
  } catch {}
}

function estimateGrid(el, fontSize) {
  if (!el) return { cols: 80, rows: 24 };
  const w = Math.max(200, el.clientWidth - 24);
  const h = Math.max(120, el.clientHeight - 20);
  const charW = Math.max(6, fontSize * 0.61);
  const lineH = Math.max(14, fontSize * 1.42);
  const cols = Math.max(24, Math.min(240, Math.floor(w / charW)));
  const rows = Math.max(8, Math.min(100, Math.floor(h / lineH)));
  return { cols, rows };
}

function getQuickCommands() {
  return [
    { id: "claude-login", label: L("Sign in to Claude", "Войти в Claude"), cmd: "claude auth login\r", sub: "claude auth login" },
    { id: "codex-login", label: L("Sign in to Codex", "Войти в Codex"), cmd: "codex login\r", sub: "codex login" },
    { id: "git-status", label: L("Check git status", "Проверить git status"), cmd: "git status\r", sub: "git status" },
  ];
}

function getSpecialKeys() {
  return [
    { id: "esc", label: "Esc", seq: "\x1b" },
    { id: "tab", label: "Tab", seq: "\t" },
    { id: "ctrl", label: "Ctrl", sticky: true },
    { id: "ctrl-c", label: "Ctrl+C", seq: "\x03", danger: true },
    { id: "up", label: "↑", seq: "\x1b[A", aria: L("Up arrow", "Стрелка вверх") },
    { id: "down", label: "↓", seq: "\x1b[B", aria: L("Down arrow", "Стрелка вниз") },
    { id: "left", label: "←", seq: "\x1b[D", aria: L("Left arrow", "Стрелка влево") },
    { id: "right", label: "→", seq: "\x1b[C", aria: L("Right arrow", "Стрелка вправо") },
    { id: "pipe", label: "|", seq: "|" },
    { id: "slash", label: "/", seq: "/" },
    { id: "tilde", label: "~", seq: "~" },
    { id: "paste", label: L("Paste", "Вставить"), paste: true },
  ];
}

export default function TerminalView({ wsTimeoutMs = WS_FALLBACK_MS } = {}) {
  const user = me.value;
  const isAdmin = user?.role === "admin";
  const route = useRoute();
  const requestedDir = route?.query?.directory ? String(route.query.directory) : "";
  const requestedSid = route?.query?.sid ? String(route.query.sid) : "";
  const back = () => {
    if (requestedSid) navigate(`/chat/${encodeURIComponent(requestedSid)}`);
    else if (requestedDir) navigate(`/project/${encodeURIComponent(requestedDir)}`);
    else navigate("/settings/computer");
  };

  const [loading, setLoading] = useState(true);
  const [disabledInfo, setDisabledInfo] = useState(null); // { reason, message }
  const [sessions, setSessions] = useState([]);
  const [maxSessions, setMaxSessions] = useState(4);
  const [defaultDir, setDefaultDir] = useState("");
  const [activeId, setActiveId] = useState(null);
  const [transport, setTransport] = useState("connecting"); // connecting | ws | sse | closed | reconnecting
  const [banner, setBanner] = useState(null); // { tone, text, action?: { label, run } }
  const [fontSize, setFontSize] = useState(readFontSize);
  const [ctrlSticky, setCtrlSticky] = useState(false);
  const [inputVal, setInputVal] = useState("");
  const [quickOpen, setQuickOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(null); // session obj
  const [lines, setLines] = useState([[]]);

  const screensRef = useRef(new Map()); // sessionId -> createAnsiScreen()
  const wsRef = useRef(null);
  const esRef = useRef(null);
  const canvasRef = useRef(null);
  const inputRef = useRef(null);
  const quickRef = useRef(null);
  const lastSizeRef = useRef({ cols: 0, rows: 0 });
  const activeIdRef = useRef(null);
  activeIdRef.current = activeId;

  // Strict admin-only client guard: redirect tenant immediately without any API requests.
  useEffect(() => {
    if (user && !isAdmin) {
      navigate("/", { replace: true });
    }
  }, [user, isAdmin]);

  const getScreen = (id) => {
    let scr = screensRef.current.get(id);
    if (!scr) {
      scr = createAnsiScreen({ maxLines: 2000 });
      screensRef.current.set(id, scr);
    }
    return scr;
  };

  const syncLines = (id) => {
    if (activeIdRef.current !== id) return;
    const scr = getScreen(id);
    setLines(scr.toLines());
    requestAnimationFrame(() => {
      const el = canvasRef.current;
      if (!el) return;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 140) el.scrollTop = el.scrollHeight;
    });
  };

  const createSession = async (directory = "") => {
    const grid = estimateGrid(canvasRef.current, fontSize);
    try {
      const created = await api.terminalCreate({
        directory: directory || undefined,
        cols: grid.cols,
        rows: grid.rows,
      });
      setBanner(null);
      setSessions((prev) => {
        const filtered = prev.filter((s) => s.id !== created.id);
        return [...filtered, created];
      });
      setActiveId(created.id);
      return created;
    } catch (err) {
      const code = err?.body?.code;
      if (err?.status === 503 || code === "terminal_disabled") {
        setDisabledInfo({ reason: code || "terminal_disabled", message: err?.body?.error || L("Terminal is disabled on the server (TELEHARNESS_TERMINAL=0)", "Терминал отключён на сервере (TELEHARNESS_TERMINAL=0)") });
      } else if (err?.status === 429 || code === "max_sessions") {
        if (Array.isArray(err?.body?.sessions)) setSessions(err.body.sessions);
        setBanner({
          tone: "warn",
          text: err?.body?.error || L(`Maximum of ${maxSessions} sessions reached. Close one to open a new one.`, `Открыто максимум ${maxSessions} сессии. Закройте одну, чтобы открыть новую.`),
        });
      } else if (code === "cwd_not_found") {
        const fb = err?.body?.fallbackDir || defaultDir;
        setBanner({
          tone: "error",
          text: err?.body?.error || L("Directory not found on server.", "Папка не найдена на сервере."),
          action: fb ? { label: L("Open in home directory", "Открыть в домашней папке"), run: () => createSession(fb) } : null,
        });
      } else {
        setBanner({ tone: "error", text: err?.body?.error || err?.message || L("Failed to open terminal", "Не удалось открыть терминал") });
      }
      return null;
    }
  };

  // Boot: load existing sessions & auto-open requested directory or first session
  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const data = await api.terminalSessions();
        if (cancelled) return;
        if (data?.enabled === false) {
          setDisabledInfo({ reason: data.reason || "terminal_disabled", message: data.message || L("Terminal is disabled on the server", "Терминал отключён на сервере") });
          setLoading(false);
          return;
        }
        setDisabledInfo(null);
        setMaxSessions(data?.maxSessions || 4);
        setDefaultDir(data?.defaultDir || "");
        const list = Array.isArray(data?.sessions) ? data.sessions : [];
        setSessions(list);

        if (requestedDir) {
          const existing = list.find((s) => s.alive && s.cwd === requestedDir);
          if (existing) {
            setActiveId(existing.id);
          } else {
            await createSession(requestedDir);
          }
        } else if (list.length > 0) {
          const aliveFirst = list.find((s) => s.alive) || list[0];
          setActiveId(aliveFirst.id);
        } else {
          await createSession(data?.defaultDir || "");
        }
      } catch (err) {
        if (cancelled) return;
        if (err?.status === 503) {
          setDisabledInfo({ reason: "terminal_disabled", message: err?.body?.error || L("Terminal is disabled on the server", "Терминал отключён на сервере") });
        } else {
          setBanner({ tone: "error", text: err?.body?.error || L("Failed to load terminal sessions", "Не удалось загрузить сессии терминала") });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, requestedDir]);

  // Connect active session: WebSocket first, automatic fallback to SSE + POST within wsTimeoutMs
  useEffect(() => {
    if (!isAdmin || !activeId) return undefined;
    let dead = false;
    let wsTimer = null;
    let fallbackStarted = false;

    const cleanupTransport = () => {
      if (wsTimer) {
        clearTimeout(wsTimer);
        wsTimer = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.onopen = null;
          wsRef.current.onmessage = null;
          wsRef.current.onerror = null;
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }
      if (esRef.current) {
        try {
          esRef.current.close();
        } catch {}
        esRef.current = null;
      }
    };

    const handleEvent = (evt) => {
      if (dead || !evt || typeof evt !== "object") return;
      const scr = getScreen(activeId);
      if (evt.type === "snapshot") {
        scr.reset();
        if (evt.data) scr.write(evt.data);
        if (evt.meta) {
          setSessions((prev) => prev.map((s) => (s.id === activeId ? { ...s, ...evt.meta } : s)));
        }
        syncLines(activeId);
      } else if (evt.type === "data") {
        if (evt.data) {
          scr.write(evt.data);
          syncLines(activeId);
        }
      } else if (evt.type === "meta" && evt.meta) {
        setSessions((prev) => prev.map((s) => (s.id === activeId ? { ...s, ...evt.meta } : s)));
      } else if (evt.type === "exit") {
        setTransport("closed");
        const code = evt.code ?? 0;
        const meta = evt.meta;
        setSessions((prev) => prev.map((s) => (s.id === activeId ? { ...s, ...(meta || {}), alive: false, exitCode: code, hasForegroundChild: false, foregroundProcess: null } : s)));
        setBanner({
          tone: "warn",
          text: L(`Session exited (code ${code}).`, `Сессия завершена (код ${code}).`),
          action: {
            label: L("Open new in this folder", "Открыть новую в этой папке"),
            run: () => {
              const cur = sessions.find((s) => s.id === activeId);
              createSession(meta?.cwd || cur?.cwd || defaultDir);
            },
          },
        });
      }
    };

    const startSse = () => {
      if (dead || fallbackStarted) return;
      fallbackStarted = true;
      if (wsTimer) {
        clearTimeout(wsTimer);
        wsTimer = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }
      if (typeof EventSource !== "function") {
        setTransport("closed");
        return;
      }
      setTransport("connecting");
      const es = new EventSource(api.terminalStreamUrl(activeId));
      esRef.current = es;
      es.onopen = () => {
        if (!dead && esRef.current === es) setTransport("sse");
      };
      es.onmessage = (e) => {
        if (dead || esRef.current !== es) return;
        setTransport("sse");
        try {
          handleEvent(JSON.parse(e.data));
        } catch {}
      };
      es.onerror = () => {
        if (dead || esRef.current !== es) return;
        if (es.readyState === 2) {
          setTransport("closed");
        } else {
          setTransport("reconnecting");
        }
      };
    };

    const startWs = async () => {
      syncLines(activeId);
      setTransport("connecting");
      let issued;
      try {
        issued = await api.terminalTicket(activeId);
      } catch (err) {
        if (dead) return;
        if (err?.status === 404 || err?.body?.code === "session_not_found") {
          setTransport("closed");
          setSessions((prev) => prev.map((s) => (s.id === activeId ? { ...s, alive: false } : s)));
          setBanner({
            tone: "warn",
            text: L("Session ended after server restart.", "Сессия завершена после перезапуска сервера."),
            action: {
              label: L("Open new in this folder", "Открыть новую в этой папке"),
              run: () => {
                const cur = sessions.find((s) => s.id === activeId);
                createSession(cur?.cwd || defaultDir);
              },
            },
          });
          return;
        }
        startSse();
        return;
      }
      if (dead) return;
      if (typeof WebSocket !== "function" || !issued?.ticket) {
        startSse();
        return;
      }
      let opened = false;
      wsTimer = setTimeout(() => {
        if (!opened && !dead) startSse();
      }, wsTimeoutMs);

      let ws;
      try {
        ws = new WebSocket(api.terminalWsUrl(activeId, issued.ticket));
      } catch {
        startSse();
        return;
      }
      wsRef.current = ws;
      ws.onopen = () => {
        if (dead || wsRef.current !== ws) return;
        opened = true;
        if (wsTimer) {
          clearTimeout(wsTimer);
          wsTimer = null;
        }
        setTransport("ws");
        const grid = estimateGrid(canvasRef.current, fontSize);
        lastSizeRef.current = grid;
        try {
          ws.send(JSON.stringify({ type: "resize", cols: grid.cols, rows: grid.rows }));
        } catch {}
      };
      ws.onmessage = (e) => {
        if (dead || wsRef.current !== ws) return;
        try {
          handleEvent(JSON.parse(e.data));
        } catch {}
      };
      ws.onerror = () => {
        if (!opened && !dead) startSse();
      };
      ws.onclose = () => {
        if (dead || wsRef.current !== ws) return;
        wsRef.current = null;
        if (!opened) {
          startSse();
        } else {
          setTransport((t) => (t === "closed" ? "closed" : "reconnecting"));
          startSse();
        }
      };
    };

    startWs();
    return () => {
      dead = true;
      cleanupTransport();
    };
  }, [isAdmin, activeId]);

  // Keep PTY dimensions synced with viewport & font size
  useEffect(() => {
    if (!isAdmin || !activeId) return undefined;
    const syncResize = () => {
      const grid = estimateGrid(canvasRef.current, fontSize);
      if (grid.cols === lastSizeRef.current.cols && grid.rows === lastSizeRef.current.rows) return;
      lastSizeRef.current = grid;
      const ws = wsRef.current;
      if (ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({ type: "resize", cols: grid.cols, rows: grid.rows }));
          return;
        } catch {}
      }
      api.terminalResize(activeId, grid.cols, grid.rows).catch(() => {});
    };
    syncResize();
    window.addEventListener("resize", syncResize);
    window.visualViewport?.addEventListener?.("resize", syncResize);
    return () => {
      window.removeEventListener("resize", syncResize);
      window.visualViewport?.removeEventListener?.("resize", syncResize);
    };
  }, [isAdmin, activeId, fontSize]);

  // Close quick menu on outside tap
  useEffect(() => {
    if (!quickOpen) return undefined;
    const onDown = (e) => {
      if (quickRef.current && !quickRef.current.contains(e.target)) setQuickOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [quickOpen]);

  if (!user || !isAdmin) return null;

  const activeSession = sessions.find((s) => s.id === activeId) || null;

  const sendData = async (raw) => {
    if (!activeId || !raw) return;
    let payload = raw;
    if (ctrlSticky && raw.length === 1) {
      payload = ctrlChar(raw);
      setCtrlSticky(false);
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: "input", data: payload }));
        return;
      } catch {}
    }
    try {
      await api.terminalInput(activeId, payload);
    } catch (err) {
      if (err?.status === 404) {
        setTransport("closed");
        setBanner({
          tone: "warn",
          text: L("Session ended after server restart.", "Сессия завершена после перезапуска сервера."),
          action: {
            label: L("Open new in this folder", "Открыть новую в этой папке"),
            run: () => createSession(activeSession?.cwd || defaultDir),
          },
        });
      }
    }
  };

  const sendSignal = async (sig) => {
    if (!activeId) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: "signal", signal: sig }));
        return;
      } catch {}
    }
    await api.terminalSignal(activeId, sig).catch(() => {});
  };

  const doCloseSession = async (sess, force = false) => {
    setConfirmClose(null);
    try {
      await api.terminalClose(sess.id, { force });
    } catch {}
    screensRef.current.delete(sess.id);
    setSessions((prev) => {
      const next = prev.filter((x) => x.id !== sess.id);
      if (activeId === sess.id) {
        setActiveId(next[0]?.id ?? null);
        if (!next.length) setLines([[]]);
      }
      return next;
    });
    setBanner(null);
  };

  const requestClose = (sess) => {
    if (sess.alive && sess.hasForegroundChild) {
      setConfirmClose(sess);
    } else {
      doCloseSession(sess, false);
    }
  };

  const changeFont = (delta) => {
    setFontSize((prev) => {
      const next = Math.max(MIN_FONT, Math.min(MAX_FONT, prev + delta));
      saveFontSize(next);
      return next;
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!activeId) return;
    const text = inputVal;
    setInputVal("");
    if (ctrlSticky && text.length === 1) {
      sendData(text);
    } else {
      sendData(text + "\r");
    }
  };

  const handleInputKeyDown = (e) => {
    if (!activeId) return;
    if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
      const k = e.key.toLowerCase();
      if (k === "c" && !window.getSelection?.()?.toString()) {
        e.preventDefault();
        sendData("\x03");
        return;
      }
      if (k === "d" || k === "l" || k === "z") {
        e.preventDefault();
        sendData(ctrlChar(k));
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      sendData("\x1b");
    } else if (e.key === "Tab") {
      e.preventDefault();
      if (inputVal) {
        sendData(inputVal + "\t");
        setInputVal("");
      } else {
        sendData("\t");
      }
    } else if (e.key === "ArrowUp" && !inputVal) {
      e.preventDefault();
      sendData("\x1b[A");
    } else if (e.key === "ArrowDown" && !inputVal) {
      e.preventDefault();
      sendData("\x1b[B");
    }
  };

  const handleSpecialKey = async (k) => {
    if (k.sticky) {
      setCtrlSticky((v) => !v);
      inputRef.current?.focus?.();
      return;
    }
    if (k.paste) {
      try {
        const text = await navigator.clipboard?.readText?.();
        if (text) await sendData(text);
      } catch {
        setBanner({ tone: "warn", text: L("Clipboard access was denied by the browser — paste text into the input field.", "Доступ к буферу обмена запрещён браузером — вставьте текст в поле ввода.") });
      }
      inputRef.current?.focus?.();
      return;
    }
    await sendData(k.seq);
    inputRef.current?.focus?.();
  };

  const transportLabel =
    transport === "ws" ? "WS"
    : transport === "sse" ? "SSE"
    : transport === "reconnecting" ? L("Reconnecting…", "Переподключение…")
    : transport === "closed" ? L("Closed", "Завершена")
    : L("Connecting…", "Подключение…");

  const transportClass =
    transport === "ws" ? "is-ws"
    : transport === "sse" ? "is-sse"
    : transport === "closed" ? "is-dead"
    : "is-warn";

  return (
    <div class="term-page" data-feat="FEAT-21.4">
      <header class="term-topbar">
        <button class="icon-btn" type="button" onClick={back} aria-label={L("Back", "Назад")}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div class="term-title-wrap">
          <h1 class="term-title">{L("Terminal", "Терминал")}</h1>
        </div>
        <div class="term-head-actions">
          <button class="term-btn" type="button" onClick={() => changeFont(-1)} disabled={fontSize <= MIN_FONT} aria-label={L("Decrease font size", "Уменьшить шрифт")}>
            A−
          </button>
          <button class="term-btn" type="button" onClick={() => changeFont(1)} disabled={fontSize >= MAX_FONT} aria-label={L("Increase font size", "Увеличить шрифт")}>
            A+
          </button>
          <div class="term-quick-wrap" ref={quickRef}>
            <button
              class="term-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={quickOpen ? "true" : "false"}
              disabled={!activeSession?.alive}
              onClick={() => setQuickOpen((v) => !v)}
            >
              {L("Commands ▾", "Команды ▾")}
            </button>
            {quickOpen && (
              <div class="term-quick-menu" role="menu" aria-label={L("Quick commands", "Быстрые команды")}>
                {getQuickCommands().map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    role="menuitem"
                    class="term-quick-item"
                    onClick={() => {
                      setQuickOpen(false);
                      sendData(q.cmd);
                    }}
                  >
                    <span>{q.label}</span>
                    <span class="term-quick-sub">{q.sub}</span>
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  class="term-quick-item"
                  onClick={() => {
                    setQuickOpen(false);
                    if (activeId) {
                      getScreen(activeId).reset();
                      setLines([[]]);
                      sendData("\x0c");
                    }
                  }}
                >
                  <span>{L("Clear screen", "Очистить экран")}</span>
                  <span class="term-quick-sub">Ctrl+L</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="term-quick-item is-danger"
                  onClick={() => {
                    setQuickOpen(false);
                    sendSignal("SIGKILL");
                  }}
                >
                  <span>{L("Force kill (SIGKILL)", "Принудительно завершить (SIGKILL)")}</span>
                  <span class="term-quick-sub">{L("Stop a hung process", "Остановить зависший процесс")}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {disabledInfo ? (
        <div class="term-empty-state" role="status">
          <h2>{L("Terminal is disabled on the server", "Терминал отключён на сервере")}</h2>
          <p>{disabledInfo.message}</p>
          <p>{L("To enable the web terminal, remove the environment variable ", "Чтобы включить веб-терминал, уберите переменную окружения ")}<code>TELEHARNESS_TERMINAL=0</code>{L(" and restart the server.", " и перезапустите сервер.")}</p>
        </div>
      ) : (
        <>
          <div class="term-tabs-bar" role="tablist" aria-label={L("Terminal sessions", "Сессии терминала")}>
            {sessions.map((s) => {
              const isActive = s.id === activeId;
              const dotClass = !s.alive ? "is-dead" : s.hasForegroundChild ? "is-busy" : "";
              return (
                <div key={s.id} class={"term-tab" + (isActive ? " is-active" : "")} role="presentation">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive ? "true" : "false"}
                    class="term-tab-btn"
                    title={s.cwd}
                    onClick={() => {
                      setBanner(null);
                      setActiveId(s.id);
                    }}
                  >
                    <span class={"term-tab-dot " + dotClass} aria-hidden="true" />
                    <span class="term-tab-name">{s.name || s.cwd}</span>
                  </button>
                  <button
                    type="button"
                    class="term-tab-close"
                    aria-label={L(`Close session ${s.name || s.id}`, `Закрыть сессию ${s.name || s.id}`)}
                    onClick={() => requestClose(s)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              class="term-btn"
              aria-label={L("New terminal session", "Новая сессия терминала")}
              disabled={sessions.filter((s) => s.alive).length >= maxSessions}
              onClick={() => createSession(activeSession?.cwd || requestedDir || defaultDir)}
            >
              {L("+ New", "+ Новая")}
            </button>
          </div>

          {banner && (
            <div class={"term-banner" + (banner.tone === "error" ? " is-error" : "")} role="alert">
              <span>{banner.text}</span>
              {banner.action && (
                <button type="button" class="term-btn is-primary" onClick={banner.action.run}>
                  {banner.action.label}
                </button>
              )}
            </div>
          )}

          {loading ? (
            <div class="term-empty-state" role="status">
              <p>{L("Connecting to terminal…", "Подключение к терминалу…")}</p>
            </div>
          ) : !activeSession ? (
            <div class="term-empty-state">
              <h2>{L("No active sessions", "Нет активных сессий")}</h2>
              <p>{L("Open a shell session on the server host. Input and output are not saved to disk.", "Откройте shell-сессию на хосте сервера. Ввод и вывод не сохраняются на диск.")}</p>
              <button type="button" class="term-btn is-primary" onClick={() => createSession(requestedDir || defaultDir)}>
                {L("Open terminal", "Открыть терминал")}
              </button>
            </div>
          ) : (
            <>
              <div class="term-status-bar">
                <div class="term-status-left">
                  <span class={"term-pill " + transportClass} data-transport={transport}>{transportLabel}</span>
                  <span class="term-cwd" title={activeSession.cwd}>{activeSession.cwd}</span>
                  {activeSession.foregroundProcess && (
                    <span class="term-pill is-warn" title={L("Active process", "Активный процесс")}>{activeSession.foregroundProcess}</span>
                  )}
                </div>
                <span class="term-privacy">{L("Input and output are not saved to disk", "Ввод и вывод не сохраняются на диск")}</span>
              </div>

              <div
                class="term-canvas-wrap"
                ref={canvasRef}
                onClick={() => {
                  if (!window.getSelection?.()?.toString()) inputRef.current?.focus?.();
                }}
              >
                <pre class="term-output" style={`font-size:${fontSize}px`} aria-live="off">
                  {lines.map((spans, idx) => (
                    <div class="term-line" key={idx}>
                      {spans.length === 0 ? "\u00a0" : spans.map((sp, j) => (
                        <span key={j} style={sp.style}>
                          {splitUrls(sp.text).map((part, k) =>
                            part.type === "url" ? (
                              <a key={k} class="term-link" href={part.href} target="_blank" rel="noopener noreferrer">
                                {part.value}
                              </a>
                            ) : (
                              part.value
                            )
                          )}
                        </span>
                      ))}
                    </div>
                  ))}
                </pre>
              </div>

              <form class="term-input-bar" onSubmit={handleSubmit}>
                <input
                  ref={inputRef}
                  class="term-input"
                  type="text"
                  value={inputVal}
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  spellcheck={false}
                  disabled={!activeSession.alive}
                  placeholder={ctrlSticky ? L("Ctrl mode: press a letter (e.g. c, d, l)…", "Режим Ctrl: нажмите букву (например c, d, l)…") : L("Type a command and press Enter…", "Введите команду и нажмите Enter…")}
                  aria-label={L("Terminal command input", "Ввод команды в терминал")}
                  onInput={(e) => {
                    const val = (e.target ?? e.currentTarget)?.value ?? "";
                    if (ctrlSticky && val.length === 1) {
                      setInputVal("");
                      sendData(val);
                    } else {
                      setInputVal(val);
                    }
                  }}
                  onKeyDown={handleInputKeyDown}
                />
                <button class="term-send-btn" type="submit" disabled={!activeSession.alive}>
                  Enter ↵
                </button>
              </form>

              <div class="term-keys-bar" role="toolbar" aria-label={L("Terminal special keys", "Спецклавиши терминала")} data-testid="term-keys-bar">
                {getSpecialKeys().map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    class={"term-key" + (k.sticky && ctrlSticky ? " is-sticky" : "") + (k.danger ? " is-danger" : "")}
                    aria-label={k.aria || k.label}
                    aria-pressed={k.sticky ? (ctrlSticky ? "true" : "false") : undefined}
                    disabled={!activeSession.alive && !k.sticky}
                    onClick={() => handleSpecialKey(k)}
                  >
                    {k.sticky && ctrlSticky ? L("Ctrl (on)", "Ctrl (вкл)") : k.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {confirmClose && (
        <Modal title={L("Close active session?", "Закрыть активную сессию?")} onClose={() => setConfirmClose(null)}>
          <p class="modal-text">
            {L(`Terminal "${confirmClose.name}" is running `, `В терминале «${confirmClose.name}» запущен процесс `)}<code>{confirmClose.foregroundProcess || L("child process", "дочерний процесс")}</code>{L(". Close the session and terminate the process?", ". Закрыть сессию и завершить процесс?")}
          </p>
          <div class="modal-actions">
            <button class="btn" type="button" onClick={() => setConfirmClose(null)}>{L("Cancel", "Отмена")}</button>
            <button class="btn-danger" type="button" onClick={() => doCloseSession(confirmClose, true)}>
              {L("Close and terminate", "Закрыть и завершить")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
