// AppShell: route container + navigation. FEAT-09.20 (стиль приложения
// Claude): навигация — боковое меню Drawer (телефон: выезжает по ☰ в шапке
// экрана; десктоп >=900px: закреплённая левая панель). Нижний таббар и рейл
// удалены. Views re-mount on path change -> enter animation.
//
// Auth gate: boot() resolves the session cookie → me signal. null = checking,
// false = anonymous (LoginView instead of the shell), user = normal shell.
// Tenant management lives in Настройки (admin-only AccessSection, 2026-11-01):
// the «Доступ» tab is gone; /access deep links redirect there.
import { useEffect, useState } from "preact/hooks";
import { accessTarget, useRoute, navigate } from "../lib/router.js";
import { startKbTrace } from "../lib/kb-trace.js";
import { installAppUpdate } from "../lib/app-update.js";
import { KB_KEY, KB_MOVE_MS, learnKbH, predictFor, shellFrame } from "../lib/kb-predict.js";
import { active, boot, connection, me, notice, noticeAction, onUnauthorized, sessions, setNavigate, setNotice } from "../lib/store.js";
import HomeView from "./views/HomeView.jsx";
import LoginView from "./views/LoginView.jsx";
import ChatView from "./views/ChatView.jsx";
import { startBoard, stopBoard, syncTitleBadge } from "../lib/attention.js";
import Drawer from "./Drawer.jsx";
import { t } from "../lib/i18n.js";

// FEAT-09.32: lazy-load secondary views & desktop RightPanel on demand while
// keeping the critical path (HomeView, ChatView, LoginView, Drawer) sync.
// Resolved components are cached so subsequent visits render in 0 ms.
function lazyView(loader, { silent = false } = {}) {
  let Resolved = null;
  let inflight = null;
  return function LazyRouteView(props) {
    const [Comp, setComp] = useState(() => Resolved);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
      if (Resolved) {
        if (Comp !== Resolved) setComp(() => Resolved);
        return undefined;
      }
      let alive = true;
      setFailed(false);
      if (!inflight) {
        inflight = loader().then(
          (mod) => {
            Resolved = mod?.default ?? mod;
            return Resolved;
          },
          (err) => {
            inflight = null;
            throw err;
          },
        );
      }
      inflight.then(
        (c) => {
          if (alive) setComp(() => c);
        },
        () => {
          if (alive) setFailed(true);
        },
      );
      return () => {
        alive = false;
      };
    }, [attempt]);

    if (Comp) return <Comp {...props} />;
    if (failed) {
      if (silent) return null;
      return (
        <div class="load-error" role="alert">
          <p class="load-error-title">{t("home.loadFailedHint")}</p>
          <button class="btn" type="button" onClick={() => setAttempt((n) => n + 1)}>{t("common.retry")}</button>
        </div>
      );
    }
    if (silent) return null;
    return (
      <div class="login-splash" role="status" aria-label={t("common.loading")}>
        <span class="login-splash-dot" />
      </div>
    );
  };
}

const ProjectsView = lazyView(() => import("./views/ProjectsView.jsx"));
const ProjectView = lazyView(() => import("./views/ProjectView.jsx"));
const SettingsView = lazyView(() => import("./views/SettingsView.jsx"));
const PairView = lazyView(() => import("./views/PairView.jsx"));
const GitView = lazyView(() => import("./views/GitView.jsx")); // FEAT-18.8
const TemporalView = lazyView(() => import("./views/TemporalView.jsx")); // FEAT-19.1
const BoardView = lazyView(() => import("./views/BoardView.jsx")); // FEAT-20.2
const ReviewView = lazyView(() => import("./views/ReviewView.jsx")); // FEAT-20.1
const WorktreesView = lazyView(() => import("./views/WorktreesView.jsx")); // FEAT-20.7
const SpecsView = lazyView(() => import("./views/SpecsView.jsx")); // FEAT-21.1
const TerminalView = lazyView(() => import("./views/TerminalView.jsx")); // FEAT-21.4
const RightPanel = lazyView(() => import("./chat/RightPanel.jsx"), { silent: true }); // FEAT-20.37

const VIEWS = { terminal: TerminalView, specs: SpecsView, worktrees: WorktreesView, reviewItem: ReviewView, board: BoardView, home: HomeView, projects: ProjectsView, project: ProjectView, settings: SettingsView, chat: ChatView, git: GitView, temporal: TemporalView };
const RIGHT_PANEL_MQ = "(min-width: 1024px)";

// BUG-307: правая панель видна только на ПК (>= 1024 px); на телефоне компонент
// не монтируется, чтобы не гонять холостые /mcp, /skills (с ретраями) и /plan.
export function useRightPanelViewport() {
  const read = () => {
    if (typeof window === "undefined") return false;
    if (typeof window.matchMedia === "function") return Boolean(window.matchMedia(RIGHT_PANEL_MQ)?.matches);
    return (window.innerWidth ?? 0) >= 1024;
  };
  const [wide, setWide] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia(RIGHT_PANEL_MQ);
    if (!mq) return undefined;
    setWide(Boolean(mq.matches));
    const onChange = (e) => setWide(Boolean(e?.matches ?? mq.matches));
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    if (typeof mq.addListener === "function") {
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }
    return undefined;
  }, []);
  return wide;
}

export default function AppShell() {
  const { view, path, params, query } = useRoute();
  const isWideViewport = useRightPanelViewport();

  // Navigation wiring lives here, not in HomeView: createAndOpen() is also
  // called from ProjectView (and any future screen) — AppShell is the only
  // always-mounted component, so the store's navigate is never a no-op.
  // boot() rides the same mount: it resolves /auth/me before anything renders.
  useEffect(() => {
    setNavigate(navigate);
    // A dead/expired/overwritten cookie used to leave the shell fully
    // rendered with every API call failing 401 in the background («dead
    // button»). Drop to the login screen on the FIRST unauthorized answer.
    onUnauthorized(() => {
      me.value = false;
    });
    boot();
    // BUG-179: новая сборка фронта подхватывается при возврате в приложение.
    return installAppUpdate();
  }, []);

  // Pin the shell to the visual viewport (CSS: .shell height: var(--vvh)).
  // iOS Safari overlays the keyboard without resizing the layout viewport and
  // pans the page to reveal the focused input — the tab bar floated above a
  // blank strip. Following visualViewport.height removes the need to pan.
  // .kb marks «keyboard open» (typing + viewport shrank well past its tallest
  // state): the tab bar's safe-area strip collapses (.kb .tabbar). Pinch-zoom
  // also resizes the visual viewport — ignored via scale !== 1.
  //
  // Device hardening (BUG-003, iPhone 17 Pro Max / iOS 26, репорт 2026-11-02):
  // в сессии клавиатуры Safari может ЗАМОРОЗИТЬ vv.height (или не прислать
  // resize вовсе) — --vvh оставался до-клавиатурным, документ не сжимался,
  // iOS панорамировал страницу до низа: композер-щелчок вверху экрана, под
  // ним таббар, ниже чернота до клавиатуры. Два слоя защиты:
  //  1) высота = min(vv.height, innerHeight) пока typing — если один сигнал
  //     застыл, второй честно уменьшается;
  //  2) опрос 300мс, пока фокус в поле: работает даже если НИ одного события
  //     resize не пришло (kb-shell диспатчит их сам и ловить такое не умеет).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const root = document.documentElement;
    let tall = vv.height;
    let lastW = vv.width;
    let pred = null;
    let kbH = null;
    try {
      kbH = Number(localStorage.getItem(KB_KEY)) || null;
    } catch {}
    let raf = 0;
    let settleTimer = 0;
    let poll = 0;
    // BUG-300: ignore readonly/disabled/clipboard-fallback textareas and
    // non-textual inputs so mobile copy/selection never triggers keyboard jump.
    const NON_TEXT_INPUT = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "hidden", "range", "color"]);
    const isEditableText = (el) => {
      if (!el) return false;
      const tag = el.tagName;
      if (tag !== "TEXTAREA" && tag !== "INPUT") return false;
      if (el.readOnly || el.disabled) return false;
      if (el.hasAttribute?.("readonly") || el.hasAttribute?.("data-teleharness-clipboard")) return false;
      if (tag === "INPUT" && NON_TEXT_INPUT.has(String(el.type || "text").toLowerCase())) return false;
      return true;
    };
    const apply = () => {
      // Pinch-zoom тоже ресайзит visual viewport — это транзитное состояние,
      // его пропускаем; пропуск НЕ теряет обновление навсегда: расписание
      // ниже перезапускает apply, когда жест уляжется (scale вернётся в 1).
      if (vv.scale !== 1) return;
      // BUG-304: portrait ↔ landscape changes viewport width significantly —
      // reset tall so landscape height is not misread as an open keyboard.
      if (Math.abs(vv.width - lastW) >= 40) {
        lastW = vv.width;
        tall = vv.height;
        pred = null;
      }
      if (vv.height > tall) tall = vv.height;
      const typing = isEditableText(document.activeElement);
      // BUG-177 (запись с iPhone): Safari сообщает новую высоту с опозданием
      // ~130–150 мс — пока предсказание в силе, верим ему (src/lib/kb-predict.js).
      const now = performance.now();
      const { h, kb } = shellFrame({ vvH: vv.height, innerH: window.innerHeight || vv.height, tall, typing, pred, now });
      if (pred && (now >= pred.until || Math.abs(vv.height - pred.base) >= 2)) pred = null;
      if (kb && !pred) {
        const k = learnKbH(tall, h);
        if (k && k !== kbH) {
          kbH = k;
          try {
            localStorage.setItem(KB_KEY, String(k));
          } catch {}
        }
      }
      root.style.setProperty("--vvh", `${h}px`);
      // The offset matters as much as the height: WebKit shifts the visual
      // viewport down the document (offsetTop > 0, scrollY === 0) instead of
      // scrolling — .shell anchors at top: var(--vv-top) to follow it.
      root.style.setProperty("--vv-top", `${vv.offsetTop}px`);
      root.classList.toggle("kb", kb);
      // Legacy pan (actual window scroll): undo it — nothing to scroll anymore.
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    const stopPoll = () => {
      if (poll) {
        clearInterval(poll);
        poll = 0;
      }
    };
    // BUG-177 (видео владельца 2026-11-05): клавиатура iOS едет ~0,3 с, а
    // visualViewport меняется ПОКАДРОВО при редких событиях — один apply()
    // через кадр оставлял шелл на 12–14 кадров мимо видимой области (шапка
    // уезжала, поле ввода прыгало на середину). Теперь: apply() сразу на
    // событии и покадровый цикл ещё ~0,8 с после последнего сигнала.
    let follow = 0;
    const tick = () => {
      apply();
      raf = performance.now() < follow ? requestAnimationFrame(tick) : 0;
    };
    const schedule = () => {
      apply();
      follow = performance.now() + 800;
      if (!raf) raf = requestAnimationFrame(tick);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(apply, 900);
    };
    apply();
    // Named handlers: the cleanup must remove exactly these (CC-22 — the old
    // anonymous ones leaked and doubled the 300ms poll on every remount).
    // BUG-177: admin device trace of the keyboard transition (src/lib/kb-trace.js).
    const trace = (e, kind) => {
      if (me.value?.role === "admin" && isEditableText(e?.target)) startKbTrace(kind);
    };
    // BUG-177: предсказанный переход не прыжком, а вместе с клавиатурой (.kb-move → transition).
    let moveTimer = 0;
    const move = () => {
      if (!pred) return;
      root.classList.add("kb-move");
      clearTimeout(moveTimer);
      moveTimer = setTimeout(() => root.classList.remove("kb-move"), KB_MOVE_MS + 50);
    };
    const onFocusOut = (e) => {
      trace(e, "blur");
      // BUG-304: transferring focus directly to another editable field keeps
      // the keyboard open — do not flash a close prediction.
      if (isEditableText(e?.relatedTarget)) return;
      if (isEditableText(e?.target)) pred = predictFor("close", { vvH: vv.height, tall, kbH, now: performance.now() });
      move();
      stopPoll();
      schedule();
    };
    const onFocusIn = (e) => {
      if (!isEditableText(e?.target)) return;
      trace(e, "focus");
      pred = predictFor("open", { vvH: vv.height, tall, kbH, now: performance.now() });
      move();
      stopPoll();
      if (poll === 0) poll = setInterval(apply, 300);
      schedule();
    };
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      stopPoll();
      cancelAnimationFrame(raf);
      clearTimeout(moveTimer);
      clearTimeout(settleTimer);
      root.classList.remove("kb-move");
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("focusin", onFocusIn);
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
      root.classList.remove("kb");
    };
  }, []);

  // The «Доступ» tab is gone; old deep links land in Настройки, where the
  // admin section now lives (AccessSection, admin-only server-side too).
  // Up here with the other hooks — after-conditional hooks break Preact.
  // FEAT-03.23 (П32.Н11): /access → «Пользователи» for admin, the settings
  // root for everyone else (no hint that such a section exists).
  // FEAT-20.2: доска считается для всего приложения (счётчик меню, «(N)» во
  // вкладке, значок приложения, полоса на «Чатах») — только после входа.
  useEffect(() => {
    if (!me.value) return undefined;
    startBoard();
    return stopBoard;
  }, [!!me.value]);
  // экраны (чат) ставят свой заголовок — «(N)» возвращается после них
  useEffect(() => {
    syncTitleBadge();
  }, [path]);
  // FEAT-20.2: очередь ревью — вкладка доски; отдельного раздела «Ревью» нет
  useEffect(() => {
    if (view === "review") navigate("/board/review", { replace: true });
  }, [view]);

  useEffect(() => {
    if (view !== "access") return;
    const to = accessTarget(me.value);
    if (to) navigate(to, { replace: true });
  }, [view, me.value]);

  // Login gate: the cookie check runs first; the splash avoids a flash of
  // the whole portal for anonymous devices (SSE would also 401-loop).
  useEffect(() => {
    if (view === "terminal" && me.value && me.value.role !== "admin") {
      navigate("/", { replace: true });
    }
  }, [view, me.value]);

  const user = me.value;
  // FEAT-18.2: the sign-in link from the QR comes before the login gate —
  // an anonymous phone is exactly who opens it (PairView waits for boot).
  if (view === "pair") return <PairView code={params.code} />;
  if (user === null) {
    return (
      <div class="login-splash" role="status" aria-label={t("shell.checkingLogin")}>
        <span class="login-splash-dot" />
      </div>
    );
  }
  if (user === false) return <LoginView />;
  if (view === "terminal" && user.role !== "admin") return null;
  if (view === "access") return null; // one frame until the redirect lands

  const View = VIEWS[view] ?? HomeView;
  const conn = connection.value; // R-20: offline / «Связь восстановлена»
  const chatNotFound =
    view === "chat" &&
    Boolean(params?.id) &&
    active.value?.id === params.id &&
    !active.value.loading &&
    Boolean(active.value.loadError) &&
    !sessions.value.some((s) => s.id === params.id);
  const hasRightPanel = view === "chat" && Boolean(params?.id) && isWideViewport && !chatNotFound;
  return (
    <div class={"shell" + (hasRightPanel ? " has-right-panel" : "")}>
      <Drawer view={view} chatId={view === "chat" ? params.id : null} />
      {/* FEAT-03.23: the settings sections share one mount — a section change
          keeps the layout (and unsaved input across a resize, П32.Н8). */}
      <main class={"view" + (conn.state === "offline" || conn.restoredAt ? " has-conn" : "")} key={view === "settings" ? "settings" : path}>
        {conn.state === "offline" ? (
          <div class="conn-bar is-offline" role="status">{t("shell.offline")}</div>
        ) : conn.restoredAt ? (
          <div class="conn-bar is-restored" role="status">{t("shell.restored")}</div>
        ) : null}
        {notice.value && (
          <div class="notice-bar global" role="status">
            <span class="notice-text">{notice.value}</span>
            {noticeAction.value && (
              <button class="notice-action" type="button" onClick={() => {
                const a = noticeAction.value;
                setNotice(null);
                a?.run?.();
              }}>{noticeAction.value.label}</button>
            )}
            <button class="notice-close" type="button" aria-label={t("shell.closeNotice")} onClick={() => setNotice(null)}>×</button>
          </div>
        )}
        <View {...params} {...(view === "git" || view === "worktrees" ? { directory: query?.directory || null } : {})} />
      </main>
      {hasRightPanel ? <RightPanel id={params.id} /> : null}
    </div>
  );
}
