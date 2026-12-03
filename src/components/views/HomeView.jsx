// Home: search + date-grouped session list from the store, swipe-to-actions
// rows (rename/delete) and the new-chat action. Agent/model defaults live in
// Settings (store.prefs); «Новый чат» creates a chat immediately with them —
// no picker sheet on every chat (user request 2026-10-31).
// Also wires store.setNavigate once so createAndOpen can route.
import { useEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import "../../app.css"; // tokens first; component css second — esbuild keeps order
import "../views.css";
import {
  busyMap,
  createAndOpen,
  deleteChat,
  dialogs,
  explainApiError,
  firstTexts,
  init,
  agents,
  needsSessionsRefresh,
  pins,
  PINNED_FOLD,
  splitPinned,
  refreshSessions,
  renameSession,
  sessions,
  setNotice,
} from "../../lib/store.js";
import { displayTitle, groupSessionsByDate, isHiddenDir, isPipelineStepSession, isSubagentSession, parseTime } from "../../lib/normalize.js";
import { Glyph, useModalFocus } from "../Pickers.jsx";
import { MenuButton, PinIcon } from "../Menu.jsx";
import { bindingOf } from "../../lib/engine.js";
import { locale, t } from "../../lib/i18n.js";
import { board } from "../../lib/attention.js"; // FEAT-20.2
import { api } from "../../lib/api.js"; // FEAT-01.60: серверный поиск по сообщениям

export const HOME_PAGE = 40;

export function BoardStrip({ counts = board.value?.counts }) {
  const needs = Number(counts?.needs) || 0;
  const failed = Number(counts?.failed) || 0;
  if (needs + failed === 0) return null;
  const parts = [needs > 0 && t("board.strip.needs", { count: needs }), failed > 0 && t("board.strip.failed", { count: failed })].filter(Boolean).join(" · ");
  return (
    <a class="bd-strip" href="#/board" data-req="FEAT-20.2" aria-label={t("board.strip.open", { parts })}>
      <b>{parts}</b><span class="bd-strip-go">{t("nav.board")} ›</span>
    </a>
  );
}

const SWIPE_W = 130; // keep in sync with --swipe-w in views.css

// ---- list loading with an honest failure state (BUG-01.40) ----------------
// An outage used to render as «Чем займёмся?» / «Проектов пока нет». The
// store's sessionsError signal tells a failed GET /session from an empty
// list: still empty after init() → one more refresh through the store; a
// failure shows «Не удалось загрузить · Повторить». A non-empty list is
// trusted as-is (a stale list beats an error wall).
export async function loadSessionList() {
  try {
    await init();
  } catch {}
  if (sessions.value.length > 0) return true;
  return refreshSessions();
}

// [state, retry]: state is "loading" | "ready" | "error". Shared by Home,
// Projects and the project screen — all three render the same session list.
export function useSessionList() {
  const [state, setState] = useState(sessions.value.length > 0 ? "ready" : "loading");
  const load = async () => {
    setState("loading");
    setState((await loadSessionList()) ? "ready" : "error");
  };
  useEffect(() => {
    if (sessions.value.length === 0) load();
    else if (needsSessionsRefresh()) void init();
  }, []);
  return [state, load];
}

// Error card shared by the list screens: what failed + one obvious action.
export function LoadError({ what, onRetry }) {
  return (
    <div class="load-error" role="alert">
      <p class="load-error-title">{t("home.loadFailed", { what })}</p>
      <p class="load-error-hint">{t("home.loadFailedHint")}</p>
      <button class="btn" type="button" onClick={onRetry}>{t("common.retry")}</button>
    </div>
  );
}

// «Назад» from a chat (BUG-02.6 / R-23) is decided by the router alone:
// chatBackTarget(lastSourceRoute()) in ChatView — the screen the chat was
// opened from (Home, Projects, a project, incl. «Новый чат» there).

// The name a chat row shows (BUG-01.27 / BUG-083): the server title; while
// there is none (a Claude chat before its auto-title, a fresh opencode chat)
// — the start of the first question if this tab saw it (firstTexts, the same
// displayTitle rule as the chat header), else «Без названия». A title retold
// from the vault snapshot is replaced the same way. Reads the signal, so a
// title arriving by SSE (session.updated / teleharness.session.title) re-renders.
export function chatTitle(s) {
  return displayTitle(s?.title, (s?.id && firstTexts.value[s.id]) || null);
}

// Human name of a chat for confirmations: «Без названия» alone tells nothing
// about WHICH chat goes away — add its date (H-1).
export function chatNameForConfirm(s) {
  const title = chatTitle(s);
  if (title !== t("common.untitled")) return t("home.quoted", { title });
  const ms = parseTime(s?.time?.created ?? s?.time?.updated);
  if (!Number.isFinite(ms)) return t("home.untitledChat");
  const when = new Date(ms).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return t("home.untitledChatFrom", { when });
}

export function fmtWhen(v) {
  const ms = parseTime(v);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const today0 = new Date();
  today0.setHours(0, 0, 0, 0);
  return ms >= today0.getTime()
    ? d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(locale(), { day: "2-digit", month: "2-digit" });
}

export function metaText(s) {
  // Только дата: агент·модель повторялись в каждом ряду (дефолт один и тот
  // же) — это шум, а не данные (редизайн 2026-11-01). Конфигурация чата
  // видна в его шапке и в Настройках.
  return fmtWhen(s?.time?.updated);
}

// Workload of a session in tokens (input+output+reasoning; cache reads are
// noise). On a credit-based subscription the API-list price in $ is NOT money
// the user pays (2026-11-01 feedback) — tokens are the honest heaviness
// metric, they map to the credit windows shown in Настройки.
export function tokensTotal(s) {
  const t = s?.tokens;
  if (!t || typeof t !== "object") return 0;
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0);
}

// "2,6M" / "34,5k" / "812" — compact; ru decimal comma, trailing ,0 trimmed.
export function fmtTokensShort(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1e6) return (Math.round(n / 1e5) / 10).toLocaleString(locale()).replace(/[,.]0$/, "") + "M";
  if (n >= 1000) return (Math.round(n / 100) / 10).toLocaleString(locale()).replace(/[,.]0$/, "") + "k";
  return String(n);
}

// FEAT-18.3: chats parked on the person (an open permission/question dialog
// — the same source as the «⏸ разрешение» badge), for the «Ждут вас» filter.
export function waitingChats(list, dialogList = dialogs.value) {
  const ids = new Set((dialogList ?? []).map((d) => d?.sessionID).filter(Boolean));
  return (list ?? []).filter((s) => ids.has(s?.id));
}

// Row run state (FEAT-01.31): an open dialog wins over «busy» — the turn is
// parked on the user, not working.
export function rowState(id) {
  if (dialogs.value.some((d) => d.sessionID === id)) return "waiting";
  if (busyMap.value[id]) return "busy";
  return null;
}

// FEAT-01.60 / BUG-418: безопасное разбиение сниппета на обычные и подсвеченные части (без raw HTML).
export function highlightParts(text, query) {
  const src = String(text ?? "");
  const words = [...new Set(String(query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!src || words.length === 0) return [{ text: src, hit: false }];
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  let re;
  try {
    re = new RegExp(`(${esc.join("|")})`, "gi");
  } catch {
    return [{ text: src, hit: false }];
  }
  const out = [];
  let last = 0;
  for (const m of src.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: src.slice(last, i), hit: false });
    if (m[0]) out.push({ text: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < src.length) out.push({ text: src.slice(last), hit: false });
  return out.length > 0 ? out : [{ text: src, hit: false }];
}

export function SessionBody({ session: s, pinned = false, searchHit = null, searchQuery = "" }) {
  const tokens = tokensTotal(s);
  const state = rowState(s.id);
  return (
    <>
      {pinned && (
        <span class="row-pin" title={t("home.pinned")} aria-label={t("home.pinned")} role="img">
          <PinIcon size={15} />
        </span>
      )}
      <div class="session-main">
        <div class="session-title">{chatTitle(s)}</div>
        <div class="session-meta-row">
          <span class="session-meta" title={t("home.tokensTitle")}>
            {metaText(s)}{tokens >= 1000 ? ` · ${fmtTokensShort(tokens)}` : ""}{searchHit?.matchCount > 1 ? ` · ${t("home.searchMatches", { count: searchHit.matchCount })}` : ""}
          </span>
          {/* BUG-154: состояние — под заголовком, а не колонкой справа: на 402px
              «работает» + «Claude» съедали заголовок до «Проверка зад…». */}
          {state === "waiting" && (
            <span class="badge badge-warn" title={t("home.badge.waitingTitle")}>⏸ {t("home.badge.waiting")}</span>
          )}
          {state === "busy" && (
            <span class="badge badge-busy" title={t("home.badge.busyTitle")}>
              <span class="busy-dot" aria-hidden="true" />{t("home.badge.busy")}
            </span>
          )}
        </div>
        {searchHit?.snippet && (
          <div class="session-snippet" data-req="FEAT-01.60">
            <span class="snippet-role">{searchHit.role === "user" ? t("home.snippetYou") : t("home.snippetAnswer")}</span>
            {highlightParts(searchHit.snippet, searchQuery).map((part, i) =>
              part.hit ? <mark key={i} class="search-mark">{part.text}</mark> : part.text
            )}
          </div>
        )}
      </div>
      {/* Only the non-default engine is marked: a z.ai badge on every row
          would be noise (the 2026-11-01 redesign removed per-row model). */}
      {bindingOf(s)?.engine === "claude" && (
        <span class="badge-engine" title={t("home.badge.claudeTitle")}>
          <span class="engine-dot is-claude" aria-hidden="true" />Claude
        </span>
      )}
      {bindingOf(s)?.engine === "codex" && (
        <span class="badge-engine" title={t("home.badge.codexTitle")}>
          <span class="engine-dot is-codex" aria-hidden="true" />Codex
        </span>
      )}
      {bindingOf(s)?.engine === "acp" && (
        <span class="badge-engine" title={t("home.acpTitle")}>
          <span class="engine-dot is-acp" aria-hidden="true" />{bindingOf(s)?.model?.providerID === "acp-antigravity" ? "Gemini" : bindingOf(s)?.model?.providerID === "acp-github-copilot-cli" ? "Copilot" : "ACP"}
        </span>
      )}
    </>
  );
}

// Plain row link (no swipe) — shared with ProjectsView.
export function SessionLine({ session: s }) {
  return (
    <a class="session-row" href={"#/chat/" + s.id}>
      <SessionBody session={s} />
    </a>
  );
}

// Swipe-left row: the content translates to reveal rename/delete; on
// hover-capable pointers the action cluster simply fades in on the right.
// Touch listeners are attached natively: on desktop Chrome "ontouchmove" is
// not an element property, so preact would derive the event name "TouchMove"
// and the props would never fire there.
// origin: kept for call-site compatibility; «Назад» comes from the router.
export function SessionRow({ session: s, open, onOpen, onRename, onDelete, origin = "/", pinned = false, searchHit = null, searchQuery = "" }) {
  const contentRef = useRef(null);
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const drag = useRef(null);
  const movedAt = useRef(0);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const restOffset = () => (openRef.current ? -SWIPE_W : 0);

    const onTouchStart = (e) => {
      const t = e.touches[0];
      drag.current = { x: t.clientX, y: t.clientY, dx: 0, intent: false, t: Date.now() };
    };

    const onTouchMove = (e) => {
      const d = drag.current;
      if (!d) return;
      const t = e.touches[0];
      const dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (!d.intent) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dx) <= Math.abs(dy)) {
          drag.current = null; // vertical scroll wins
          return;
        }
        d.intent = true;
        el.style.transition = "none";
      }
      e.preventDefault();
      d.dx = dx;
      let off = restOffset() + dx;
      if (off > 0) off /= 3; // rubber-band past the rest position
      const min = -SWIPE_W - 24;
      if (off < min) off = min + (off - min) / 3;
      el.style.transform = `translateX(${off}px)`;
    };

    const onTouchEnd = () => {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      el.style.transition = "";
      if (!d.intent) return;
      movedAt.current = Date.now();
      el.style.transform = ""; // class-driven transform + css transition take over
      const off = restOffset() + d.dx;
      const fast = Date.now() - d.t < 250;
      const nextOpen = off < -SWIPE_W / 2 || (fast && d.dx < -24);
      onOpenRef.current?.(nextOpen ? s.id : null);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchEnd);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, []);

  function onClick(e) {
    if (Date.now() - movedAt.current < 350) {
      e.preventDefault(); // the gesture just ended; this click is not a tap
      return;
    }
    if (open) {
      e.preventDefault();
      onOpen?.(null); // first tap on an open row closes it
      return;
    }
  }

  const name = chatTitle(s);
  const href = searchHit?.messageId
    ? `#/chat/${encodeURIComponent(s.id)}?mid=${encodeURIComponent(searchHit.messageId)}`
    : "#/chat/" + s.id;
  return (
    <div class={"swipe" + (open ? " is-open" : "")}>
      <a class={"session-row swipe-content" + (pinned ? " is-pinned" : "")} href={href} ref={contentRef} onClick={onClick}>
        <SessionBody session={s} pinned={pinned} searchHit={searchHit} searchQuery={searchQuery} />
      </a>
      {/* ISSUE-014: the actions come AFTER the row link in DOM order — Tab
          forward from the row reaches ✎/🗑 (they used to precede it, so only
          Shift+Tab found them). Absolute positioning keeps the look. */}
      <div class="swipe-actions">
        <button class="swipe-action" type="button" aria-label={t("home.renameChatNamed", { name })} onClick={() => onRename?.(s)}>
          <Glyph name="pencil" />
        </button>
        <button class="swipe-action is-danger" type="button" aria-label={t("home.deleteChatNamed", { name })} onClick={() => onDelete?.(s)}>
          <Glyph name="trash" />
        </button>
      </div>
    </div>
  );
}

// Modal shell shared with ProjectsView (add-project, remove-project).
// Focuses the dialog on open: a keyboard user starts tabbing inside, and the
// trigger button under the backdrop can't be re-fired by Enter.
// BUG-01.38: Tab stays inside the dialog; closing returns focus to the
// control that opened it (✎/🗑 of the row, «Добавить проект»).
export function Modal({ title, onClose, children }) {
  const dlgRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useModalFocus(dlgRef, { inertShell: true });
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onCloseRef.current?.();
    };
    addEventListener("keydown", onKey);
    dlgRef.current?.focus();
    return () => removeEventListener("keydown", onKey);
  }, []);
  return createPortal(
    <div class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCloseRef.current?.()}>
      <div class="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={dlgRef}>
        <h2 class="modal-title">{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

// П31.Н7: a chat name longer than this is refused in the modal (counter).
export const TITLE_MAX = 200;

export function RenameModal({ session, onSave, onClose }) {
  // BUG-015: the upstream default «New session - <ISO>» is machine text — the
  // list shows it as «Без названия», so the field starts empty for it.
  const shown = chatTitle(session);
  const [title, setTitle] = useState(shown === t("common.untitled") ? "" : shown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);
  const alive = useRef(true);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => {
      alive.current = false;
    };
  }, []);
  // ISSUE-007: onSave resolves null on success (the caller closes the modal)
  // or an error text — then the modal stays open with the typed name and
  // shows the error inside, ready for another try.
  const tooLong = [...title.trim()].length > TITLE_MAX;
  const save = async () => {
    const name = title.trim();
    if (!name || saving || tooLong) return;
    // П31.Н7: the same name — nothing to send.
    if (name === shown) {
      onClose?.();
      return;
    }
    setSaving(true);
    setError(null);
    let res = null;
    try {
      res = await onSave(name);
    } catch (err) {
      res = err?.message || t("home.renameFailed");
    }
    if (!alive.current) return;
    setSaving(false);
    if (typeof res === "string" && res) {
      setError(res);
      inputRef.current?.focus();
    }
  };
  return (
    <Modal title={t("home.renameChat")} onClose={onClose}>
      <input
        ref={inputRef} class="modal-input" value={title}
        aria-label={t("home.chatName")} placeholder={t("home.chatNamePlaceholder")}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? "rename-error" : undefined}
        onInput={(e) => {
          setTitle(e.currentTarget.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => e.key === "Enter" && save()}
      />
      {[...title].length > TITLE_MAX - 20 && (
        <p class={"modal-count" + (tooLong ? " is-over" : "")} aria-live="polite">
          {[...title.trim()].length} / {TITLE_MAX}{tooLong ? t("home.nameTooLong") : ""}
        </p>
      )}
      {error && <p class="modal-error" id="rename-error" role="alert">{error}</p>}
      <div class="modal-actions">
        <button class="btn" type="button" onClick={onClose}>{t("common.cancel")}</button>
        <button class="btn-primary" type="button" onClick={save} disabled={!title.trim() || saving || tooLong}>
          {saving ? t("home.saving") : t("common.save")}
        </button>
      </div>
    </Modal>
  );
}

// BUG-01.41 п.1: the raw upstream title («New session - <ISO>») never reaches
// the confirmation — displayTitle() + the date for untitled chats.
// FEAT-01.69: busy — the chat is answering right now (П31.Н5: the turn is
// stopped first, the dialog says so); pending — the delete is in flight
// (Н8: the button is inert, one request).
export function DeleteModal({ session, onConfirm, onClose, busy = false, pending = false }) {
  return (
    <Modal title={t("home.deleteChatQ")} onClose={onClose}>
      <p class="modal-text">{t("home.deleteChatText", { name: chatNameForConfirm(session) })}</p>
      {busy && <p class="modal-warn" role="status">{t("home.deleteBusy")}</p>}
      <div class="modal-actions">
        <button class="btn" type="button" onClick={onClose} disabled={pending}>{t("common.cancel")}</button>
        <button class="btn-danger" type="button" onClick={onConfirm} disabled={pending} aria-busy={pending ? "true" : undefined}>
          {pending ? t("home.deleting") : t("common.delete")}
        </button>
      </div>
    </Modal>
  );
}

export default function HomeView() {
  const [query, setQuery] = useState("");
  const [loadState, retry] = useSessionList();
  const ready = loadState === "ready";
  const [openId, setOpenId] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [waitingOnly, setWaitingOnly] = useState(false); // FEAT-18.3: «Ждут вас»
  // FEAT-01.60: серверный поиск по текстам вопросов и ответов.
  const [searchRes, setSearchRes] = useState({ query: "", hits: [], loading: false, error: false, indexing: null });
  const searchSeq = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    const low = trimmed.toLowerCase();
    if (!low) {
      searchSeq.current += 1;
      setSearchRes({ query: "", hits: [], loading: false, error: false, indexing: null });
      return undefined;
    }
    const seq = ++searchSeq.current;
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    let pollTimer = null;
    const run = async () => {
      try {
        const res = await api.searchSessions(trimmed, { limit: 40, signal: ac?.signal });
        if (seq !== searchSeq.current) return;
        const hits = Array.isArray(res?.hits) ? res.hits : [];
        const indexing = res?.indexing ?? null;
        setSearchRes({ query: low, hits, loading: false, error: Boolean(res?.unavailable), indexing });
        if (indexing && !indexing.ready && indexing.total > 0 && !res?.unavailable) {
          pollTimer = setTimeout(() => { if (seq === searchSeq.current) void run(); }, 1500);
        }
      } catch (err) {
        if (err?.name === "AbortError" || seq !== searchSeq.current) return;
        setSearchRes({ query: low, hits: [], loading: false, error: true, indexing: null });
      }
    };
    setSearchRes((prev) => (prev.query === low ? { ...prev, loading: true, error: false } : { query: low, hits: [], loading: true, error: false, indexing: null }));
    const timer = setTimeout(() => void run(), 160);
    return () => {
      clearTimeout(timer);
      if (pollTimer) clearTimeout(pollTimer);
      ac?.abort();
    };
  }, [query]);

  async function newChat() {
    if (creating) return;
    setCreating(true);
    try {
      await createAndOpen(); // uses prefs (Settings); navigate happens inside
    } catch (err) {
      // A silent reset reads as a dead button — say what happened instead,
      // in the server's own words for a policy refusal (ISSUE-002).
      setCreating(false);
      setNotice(explainApiError(err, t("home.createFailed")), 10_000);
    }
  }

  const q = query.trim().toLowerCase();
  // System/harness junk never belongs in Чаты: hidden directories (System32,
  // Temp\oc_*) AND tool-spawned sessions («look_at: …» — subagent machinery
  // that leaked into the list, 2026-11-01 feedback).
  const visible = sessions.value.filter(
    (s) => !isHiddenDir(s.directory) && !isSubagentSession(s, agents.value) && !isPipelineStepSession(s),
  );
  const waiting = waitingChats(visible);
  const base = waitingOnly ? waiting : visible;
  const hitsById = new Map();
  if (q && searchRes.query === q) {
    for (const h of searchRes.hits) if (h?.sessionId) hitsById.set(h.sessionId, h);
  }
  const filtered = q
    ? base.filter((s) => chatTitle(s).toLowerCase().includes(q) || hitsById.has(s.id))
    : base;
  // BUG-481: пока идёт debounce (160 мс) или запрос GET /api/session/search, не показываем ложное «Ничего не найдено».
  const searchPending = Boolean(q) && (searchRes.loading || searchRes.query !== q);
  // FEAT-01.69: «Закреплённые» — над датами, в порядке закрепления; в датах
  // их уже нет. Н14: больше PINNED_FOLD — «Ещё N».
  const { pinned, rest } = splitPinned(filtered, pins.value);
  const [pinsOpen, setPinsOpen] = useState(false);
  const pinnedShown = pinsOpen || pinned.length <= PINNED_FOLD + 1 ? pinned : pinned.slice(0, PINNED_FOLD);
  // FEAT-09.32: windowed rendering of non-pinned sessions (HOME_PAGE = 40) to keep
  // initial DOM lightweight; search & waitingOnly bypass windowing so all matches render.
  const [visibleLimit, setVisibleLimit] = useState(HOME_PAGE);
  const moreRef = useRef(null);
  const windowed = !q && !waitingOnly;
  const restShown = windowed && rest.length > visibleLimit ? rest.slice(0, visibleLimit) : rest;
  const restHidden = rest.length - restShown.length;
  useEffect(() => {
    setVisibleLimit(HOME_PAGE);
  }, [waitingOnly]);
  useEffect(() => {
    if (restHidden <= 0 || typeof IntersectionObserver !== "function" || !moreRef.current) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleLimit((n) => n + HOME_PAGE);
        }
      },
      { rootMargin: "240px 0px" },
    );
    io.observe(moreRef.current);
    return () => io.disconnect();
  }, [restHidden, visibleLimit]);
  const groups = groupSessionsByDate(restShown);
  const isEmpty = ready && visible.length === 0;

  return (
    <div class="page">
      <header class="page-header">
        <MenuButton />
        <h1>{t("common.chats")}</h1>
        {!isEmpty && ready && (
          <button class="icon-btn page-action" type="button" aria-label={t("home.newChat")} onClick={newChat} disabled={creating}>
            <Glyph name="plus" size={22} />
          </button>
        )}
      </header>
      {loadState === "error" ? (
        <LoadError what={t("home.what.chats")} onRetry={retry} />
      ) : isEmpty ? (
        <div class="empty">
          <h2 class="hero">{t("home.emptyHero")}</h2>
          <p class="hint">{t("home.emptyHint")}</p>
          <button class="btn-primary empty-cta" type="button" onClick={newChat} disabled={creating}>
            <Glyph name="plus" /> {creating ? t("home.creating") : t("home.newChat")}
          </button>
        </div>
      ) : !ready ? (
        <div class="sk-list" role="status" aria-label={t("home.loadingChats")}>
          {[0, 1, 2, 3, 4].map((i) => (
            <div class="sk-row" key={i}>
              <div class="sk sk-title" />
              <div class="sk sk-meta" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <BoardStrip />
          <input
            class="search home-search" type="search" placeholder={t("home.searchMessages")} value={query}
            aria-label={t("home.search")} autocomplete="off" spellcheck={false}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
          {q && searchRes.query === q && searchRes.indexing && !searchRes.indexing.ready && searchRes.indexing.total > 0 && (
            <p class="search-status" role="status">
              {t("home.searchIndexing", { done: searchRes.indexing.indexed, total: searchRes.indexing.total })}
            </p>
          )}
          {q && searchRes.query === q && searchRes.error && (
            <p class="search-status" role="status">
              {t("home.searchUnavailable")}
            </p>
          )}
          {(waiting.length > 0 || waitingOnly) && (
            <div class="list-filters" role="group" aria-label={t("home.filterAria")} data-req="FEAT-18.3">
              <button
                type="button" class={"filter-chip" + (waitingOnly ? " is-on" : "")} aria-pressed={waitingOnly ? "true" : "false"}
                title={t("home.waitingTitle")} onClick={() => setWaitingOnly(!waitingOnly)}
              >
                {t("home.waiting")}<span class="filter-count">{waiting.length}</span>
              </button>
            </div>
          )}
          {filtered.length === 0 ? (
            waitingOnly && !q ? (
              <p class="hint" role="status">
                {t("home.waitingNone")}{" "}
                <button class="link-btn" type="button" onClick={() => setWaitingOnly(false)}>{t("home.showAll")}</button>
              </p>
            ) : searchPending ? (
              <p class="hint" role="status" aria-busy="true">
                {t("temporal.cmd.schedLoading")}
              </p>
            ) : (
              <p class="hint" role="status">
                {t("pickers.nothingFound", { query: query.trim() })}{" "}
                <button class="link-btn" type="button" onClick={() => setQuery("")}>{t("home.resetSearch")}</button>
              </p>
            )
          ) : (
            <>
            {pinned.length > 0 && (
              <section class="group group-pinned" key="pinned" data-req="FEAT-01.69">
                <h2 class="group-label">{t("home.pinnedGroup")}</h2>
                {pinnedShown.map((s) => (
                  <SessionRow
                    key={s.id} session={s} open={openId === s.id} pinned
                    searchHit={hitsById.get(s.id) ?? null} searchQuery={q}
                    onOpen={(id) => setOpenId(id)}
                    onRename={setRenaming} onDelete={setDeleting}
                  />
                ))}
                {pinned.length > pinnedShown.length ? (
                  <button class="link-btn pins-more" type="button" onClick={() => setPinsOpen(true)}>
                    {t("home.more", { count: pinned.length - pinnedShown.length })}
                  </button>
                ) : pinsOpen && pinned.length > PINNED_FOLD + 1 ? (
                  <button class="link-btn pins-more" type="button" onClick={() => setPinsOpen(false)}>{t("home.collapse")}</button>
                ) : null}
              </section>
            )}
            {groups.map((g) => (
              <section class="group" key={g.key}>
                <h2 class="group-label">{g.label}</h2>
                {g.items.map((s) => (
                  <SessionRow
                    key={s.id} session={s} open={openId === s.id}
                    searchHit={hitsById.get(s.id) ?? null} searchQuery={q}
                    onOpen={(id) => setOpenId(id)}
                    onRename={setRenaming} onDelete={setDeleting}
                  />
                ))}
              </section>
            ))}
            {restHidden > 0 && (
              <div class="home-more-wrap" ref={moreRef} data-req="FEAT-09.32">
                <button
                  class="btn home-more-btn"
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + HOME_PAGE)}
                >
                  {t("home.more", { count: restHidden })}
                </button>
              </div>
            )}
            </>
          )}
        </>
      )}
      {renaming && (
        <RenameModal
          session={renaming} onClose={() => setRenaming(null)}
          onSave={async (title) => {
            let error = null;
            const ok = await renameSession(renaming.id, title, { onError: (m) => (error = m) });
            if (!ok) return error ?? t("home.renameFailed");
            setRenaming(null);
            setOpenId(null);
            return null;
          }}
        />
      )}
      {deleting && (
        <DeleteModal
          session={deleting}
          // BUG-216: занятость — тот же источник, что у бейджа «работает»
          // (rowState → busyMap); deleteChat, как в меню чата, сначала
          // останавливает ход и показывает то же предупреждение.
          busy={!!busyMap.value[deleting.id]}
          pending={deletingBusy}
          onClose={() => !deletingBusy && setDeleting(null)}
          onConfirm={async () => {
            if (deletingBusy) return;
            setDeletingBusy(true);
            try {
              await deleteChat(deleting.id, { stopFirst: !!busyMap.value[deleting.id] });
              setDeleting(null);
              setOpenId(null);
            } finally {
              setDeletingBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}
