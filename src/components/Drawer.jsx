// Drawer: боковое меню в стиле приложения Claude (FEAT-09.20) — заменяет
// нижний таббар и рейл. <900px: выезжает слева поверх экрана по кнопке ☰
// (MenuButton в шапке экрана), закрывается затемнением, Esc, выбором пункта
// и сменой роута. ≥900px: закреплённая левая панель, кнопка ☰ скрыта CSS.
// Содержимое: знак teleharness, разделы, «Недавние» (те же фильтры, что «Чаты»),
// «Показать все», инициалы → Настройки, тёмная пилюля «Новый чат».
import { startTemporalAttention, stopTemporalAttention, temporalAttention } from "../lib/temporal-attention.js";
import { boardCount } from "../lib/attention.js";
import { refreshPendingRequestsCount, securityPendingRequestsCount } from "../lib/security-client.js";
import { L } from "../lib/i18n.js"; // FEAT-20.2
import { useEffect, useRef, useState } from "preact/hooks";
import { agents, createAndOpen, explainApiError, me, pins, PINNED_FOLD, sessions, setNotice, splitPinned } from "../lib/store.js";
import { navigate } from "../lib/router.js";
import ChatMenu from "./ChatMenu.jsx";
import { isHiddenDir, isPipelineStepSession, isSubagentSession, parseTime } from "../lib/normalize.js";
import { chatTitle } from "./views/HomeView.jsx";
import { Glyph, restoreFocus } from "./Pickers.jsx";
import { closeDrawer, drawerOpen, PinIcon, TeleharnessMark } from "./Menu.jsx";
import { t } from "../lib/i18n.js";

export { closeDrawer, drawerOpen, openDrawer, MenuButton, TeleharnessMark } from "./Menu.jsx";

export const RECENT_LIMIT = 8;
export const DESKTOP_BP = 900;
export const RECENT_MAX = 100;
export const DEFAULT_ROW_H = 46;
export const DEFAULT_FOOT_H = 76;
export const DEFAULT_LABEL_H = 40;
export const DEFAULT_MORE_H = 44;

// FEAT-09.31: сколько строк «Недавних» помещается в свободную высоту
// левой панели на ПК (≥ 900px) без пустоты снизу и без лишнего скролла.
export function calcRecentLimit({
  containerHeight = 0,
  navHeight = 0,
  pinnedHeight = 0,
  labelHeight = DEFAULT_LABEL_H,
  moreHeight = DEFAULT_MORE_H,
  footReserve = DEFAULT_FOOT_H,
  rowHeight = DEFAULT_ROW_H,
  min = RECENT_LIMIT,
  max = RECENT_MAX,
} = {}) {
  const ch = Number(containerHeight) || 0;
  const rh = Number(rowHeight) > 0 ? Number(rowHeight) : DEFAULT_ROW_H;
  if (ch <= 0) return min;
  const used =
    (Number(navHeight) || 0) +
    (Number(pinnedHeight) || 0) +
    (Number(labelHeight) || 0) +
    (Number(moreHeight) || 0) +
    (Number(footReserve) || 0);
  const fit = Math.floor((ch - used) / rh);
  return Math.max(min, Math.min(max, fit));
}

function Svg({ children, size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export function initials(name) {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const s = parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[1][0];
  return s.toUpperCase();
}

// Последние чаты для «Недавних»: те же правила видимости, что у «Чатов»,
// по убыванию последней активности.
export function recentSessions(list, agentList, limit = RECENT_LIMIT) {
  const when = (s) => parseTime(s?.time?.updated ?? s?.time?.created) || 0;
  return (list ?? [])
    .filter((s) => !isHiddenDir(s.directory) && !isSubagentSession(s, agentList) && !isPipelineStepSession(s))
    .slice()
    .sort((a, b) => when(b) - when(a))
    .slice(0, limit);
}

const NAV = [
  { view: "board", href: "#/board", labelKey: "nav.board", icon: <><rect x="3.5" y="4" width="7" height="16" rx="2" /><rect x="13.5" y="4" width="7" height="9" rx="2" /><path d="M13.5 16.5h7M13.5 20h4" /></> },
  { view: "home", href: "#/", labelKey: "common.chats", icon: <><path d="M20 11.5a7.5 7.5 0 0 1-11.2 6.5L4 19.5l1.5-4.3A7.5 7.5 0 1 1 20 11.5Z" /></> },
  { view: "projects", href: "#/projects", labelKey: "common.projects", icon: <><path d="M5 9h14v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" /><path d="M4 9h16" /><path d="M7 5.5h10" /></> },
  { view: "temporal", href: "#/temporal", labelKey: "nav.temporal", icon: <><path d="M5 7h14l-3-3M19 17H5l3 3M19 7v4M5 17v-4" /></> }, // FEAT-19.1
  { view: "settings", href: "#/settings", labelKey: "common.settings", icon: <><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></> },
];

export default function Drawer({ view, chatId }) {
  const open = drawerOpen.value;
  const [creating, setCreating] = useState(false);
  const panelRef = useRef(null);
  const scrollRef = useRef(null);
  const navRef = useRef(null);
  const pinnedRef = useRef(null);
  const recentRef = useRef(null);
  const [recentLimit, setRecentLimit] = useState(RECENT_LIMIT);
  const [isMobile, setIsMobile] = useState(() => (typeof window !== "undefined" ? (window.innerWidth || 0) < DESKTOP_BP : false));
  useEffect(() => { startTemporalAttention(); if (me.value?.role === "admin") refreshPendingRequestsCount(); return stopTemporalAttention; }, []); // FEAT-19.14

  // Смена экрана закрывает панель (выбор пункта = переход).
  useEffect(() => {
    closeDrawer();
  }, [view, chatId]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") closeDrawer();
      // Открытое меню модально (BUG-097): Tab ходит по кругу внутри панели,
      // а не уходит в экран под затемнением.
      if (e.key === "Tab" && panelRef.current) {
        const items = [...panelRef.current.querySelectorAll("a[href], button:not([disabled])")];
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        const inside = panelRef.current.contains(document.activeElement);
        if (e.shiftKey && (document.activeElement === first || !inside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    // BUG-01.38: closing returns the focus to ☰ (or whatever opened the menu)
    // — it used to stay on the hidden panel. A link that navigated away
    // leaves its own new screen alone (the opener is gone or the hash moved).
    const opener = document.activeElement;
    const hash = location.hash;
    document.addEventListener("keydown", onKey);
    panelRef.current?.querySelector("a, button")?.focus?.();
    return () => {
      document.removeEventListener("keydown", onKey);
      const a = document.activeElement;
      if (location.hash === hash && (!a || a === document.body || panelRef.current?.contains(a))) restoreFocus(opener);
    };
  }, [open]);

  async function newChat() {
    if (creating) return;
    setCreating(true);
    try {
      await createAndOpen();
    } catch (err) {
      setNotice(explainApiError(err, t("home.createFailed")), 10_000);
    } finally {
      setCreating(false);
      closeDrawer();
    }
  }

  const user = me.value || null;
  // FEAT-01.69: «Закреплённые» над «Недавними» (те же правила видимости);
  // в «Недавних» их уже нет.
  const all = recentSessions(sessions.value, agents.value, Infinity);
  const { pinned, rest } = splitPinned(all, pins.value);
  const [pinsOpen, setPinsOpen] = useState(false);
  const pinnedShown = pinsOpen || pinned.length <= PINNED_FOLD + 1 ? pinned : pinned.slice(0, PINNED_FOLD);

  // FEAT-09.31: на ПК (≥ 900px) пересчитываем число «Недавних» по свободной высоте панели.
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl || typeof window === "undefined") return undefined;
    const measure = () => {
      const mobileNow = (window.innerWidth || 0) < DESKTOP_BP;
      setIsMobile((prev) => (prev === mobileNow ? prev : mobileNow));
      if (mobileNow) {
        setRecentLimit(RECENT_LIMIT);
        return;
      }
      // BUG-304: resizing mobile → desktop (>= 900px) must clear mobile modal
      // drawerOpen so the pinned desktop sidebar does not keep role=dialog / Tab trap.
      if (drawerOpen.value) closeDrawer();
      const ch = scrollEl.clientHeight || 0;
      if (ch <= 0) {
        setRecentLimit(RECENT_LIMIT);
        return;
      }
      let footReserve = DEFAULT_FOOT_H;
      try {
        const rawPb = getComputedStyle(scrollEl).paddingBottom;
        const pb = parseFloat(rawPb);
        if (rawPb && Number.isFinite(pb) && pb >= 0) footReserve = pb;
      } catch {}
      const navHeight = navRef.current?.offsetHeight || 0;
      const pinnedHeight = pinnedRef.current?.offsetHeight || 0;
      const recentEl = recentRef.current;
      const labelHeight = recentEl?.querySelector?.(".drawer-label")?.offsetHeight || DEFAULT_LABEL_H;
      const moreHeight = recentEl?.querySelector?.(".drawer-more")?.offsetHeight || DEFAULT_MORE_H;
      const rowHeight = recentEl?.querySelector?.(".drawer-row")?.offsetHeight || DEFAULT_ROW_H;
      const next = calcRecentLimit({
        containerHeight: ch,
        navHeight,
        pinnedHeight,
        labelHeight,
        moreHeight,
        footReserve,
        rowHeight,
      });
      setRecentLimit((prev) => (prev === next ? prev : next));
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(scrollEl);
    if (navRef.current) ro?.observe(navRef.current);
    if (pinnedRef.current) ro?.observe(pinnedRef.current);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [pinnedShown.length, rest.length]);

  const recent = rest.slice(0, recentLimit);
  const row = (s, isPinned) => {
    const cur = view === "chat" && chatId === s.id;
    return (
      <li key={s.id} class="drawer-row">
        <a class={"drawer-item is-chat" + (cur ? " is-active" : "")}
          href={"#/chat/" + encodeURIComponent(s.id)}
          aria-current={cur ? "page" : null}>
          {isPinned ? (
            <span class="drawer-pin" role="img" aria-label={t("home.pinned")}><PinIcon size={18} /></span>
          ) : (
            <Svg size={20}><path d="M20 11.5a7.5 7.5 0 0 1-11.2 6.5L4 19.5l1.5-4.3A7.5 7.5 0 1 1 20 11.5Z" /></Svg>
          )}
          <span class="drawer-chat-title">{chatTitle(s)}</span>
        </a>
        {/* У3: в браузере «⋯» строки — при наведении/фокусе; то же меню. */}
        <ChatMenu sessionId={s.id} variant="row" onDeleted={(id) => {
          if (view === "chat" && chatId === id) navigate("/", { replace: true });
        }} />
      </li>
    );
  };

  const mobileHidden = isMobile && !open;
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    el.inert = mobileHidden;
    if (mobileHidden) el.setAttribute("inert", "");
    else el.removeAttribute("inert");
  }, [mobileHidden]);

  return (
    <>
      <div class={"drawer-scrim" + (open ? " is-open" : "")} onClick={closeDrawer} aria-hidden="true" />
      <nav class={"drawer" + (open ? " is-open" : "")} ref={panelRef} aria-label={t("menu.menu")} data-req="FEAT-09.20"
        role={open ? "dialog" : undefined} aria-modal={open ? "true" : undefined}
        aria-hidden={mobileHidden ? "true" : undefined}
        inert={mobileHidden ? true : undefined}
        onClick={(e) => {
          // Тап по ссылке текущего экрана хэш не меняет — закрываем меню сами
          // (BUG-095), иначе оно остаётся висеть.
          if (e.target?.closest?.("a")) closeDrawer();
        }}>
        <div class="drawer-head">
          <a class="drawer-brand" href="#/" aria-label={t("drawer.brand")}>
            <TeleharnessMark size={26} />
            <span class="drawer-word">{t("common.app")}</span>
          </a>
          <button class="icon-btn float-btn drawer-close" type="button" aria-label={t("drawer.close")} onClick={closeDrawer}>
            <Glyph name="close" size={20} />
          </button>
        </div>
        <div class="drawer-scroll" ref={scrollRef}>
          <ul class="drawer-nav" ref={navRef}>
            {NAV.map((n) => (
              <li key={n.view}>
                <a class={"drawer-item" + (view === n.view || (n.view === "board" && view === "reviewItem") ? " is-active" : "")} href={n.href}
                  aria-current={view === n.view || (n.view === "board" && view === "reviewItem") ? "page" : null}>
                  <Svg>{n.icon}</Svg>
                  <span>{t(n.labelKey)}</span>
                  {n.view === "settings" && me.value?.role === "admin" && securityPendingRequestsCount.value > 0 && (
                    <span class="drawer-board is-failed" aria-label={L(`Security requests: ${securityPendingRequestsCount.value}`, `Запросов безопасности: ${securityPendingRequestsCount.value}`)} title={L(`Pending approval: ${securityPendingRequestsCount.value}`, `Ожидают решения: ${securityPendingRequestsCount.value}`)}>{securityPendingRequestsCount.value}</span>
                  )}
                  {n.view === "board" && boardCount.value && (
                    <span class={"drawer-board" + (boardCount.value.kind === "failed" ? " is-failed" : "")} aria-label={boardCount.value.label} title={boardCount.value.label}>{boardCount.value.text}</span>
                  )}
                  {n.view === "temporal" && temporalAttention.value > 0 && (
                    <span class="drawer-count" aria-label={t("temporal.view.waitingAria", { count: temporalAttention.value })}>{temporalAttention.value}</span>
                  )}
                </a>
              </li>
            ))}
          </ul>
          {pinned.length > 0 && (
            <section class="drawer-recent drawer-pinned" ref={pinnedRef} aria-label={t("home.pinnedGroup")} data-req="FEAT-01.69">
              <h2 class="drawer-label">{t("home.pinnedGroup")}</h2>
              <ul>{pinnedShown.map((s) => row(s, true))}</ul>
              {pinned.length > pinnedShown.length && (
                <button class="drawer-more" type="button" onClick={() => setPinsOpen(true)}>
                  {t("home.more", { count: pinned.length - pinnedShown.length })}
                </button>
              )}
            </section>
          )}
          {recent.length > 0 && (
            <section class="drawer-recent" ref={recentRef} aria-label={t("drawer.recent")} data-req="FEAT-09.31">
              <h2 class="drawer-label">{t("drawer.recent")}</h2>
              <ul>{recent.map((s) => row(s, false))}</ul>
              <a class="drawer-more" href="#/">{t("drawer.showAll")} <Glyph name="chevron" size={14} /></a>
            </section>
          )}
        </div>
        <div class="drawer-foot">
          <a class="drawer-avatar" href="#/settings" aria-label={t("drawer.account", { name: user?.name || t("drawer.profile") })} title={user?.name || ""}>
            {initials(user?.name)}
          </a>
          <button class="dark-pill" type="button" aria-label={creating ? t("home.creating") : t("home.newChat")} onClick={newChat} disabled={creating}>
            <Glyph name="plus" size={20} /> {creating ? t("home.creating") : t("home.newChat")}
          </button>
        </div>
      </nav>
    </>
  );
}
