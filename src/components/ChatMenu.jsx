// FEAT-01.69: меню чата «⋯» — «Закрепить/Открепить · Переименовать ·
// Удалить» (макеты chat-menu-settings.html кадры 2–3, E1–E5;
// chat-menu-settings-wide.html D1). Одна и та же кнопка в шапке чата
// (variant="header") и у строки боковой панели в браузере (variant="row",
// видна при наведении/фокусе). Переименование и удаление — те же модалки,
// что в списке чатов (RenameModal / DeleteModal из HomeView).
//
// Ветки П31: Н1 (сбой закрепления — откат + «Повторить», store/pins.js),
// Н2 (чат удалён в другом месте — chatGone), Н4 (пустой чат — «Закрепить» и
// «Переименовать» неактивны), Н5 (удаление во время хода — предупреждение,
// сначала стоп), Н6 (сбой удаления — чат на месте, notice), Н7 (модалка
// переименования), Н8 (один запрос на действие), Н9 (без сети пункты
// неактивны с «Нет связи»), Н13 (поворот/ресайз закрывает меню).
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import {
  busyMap, chatGone, connection, deleteChat, pinBusy, pins, renameSession, sessions, togglePin,
} from "../lib/store.js";
import { DeleteModal, RenameModal } from "./views/HomeView.jsx";
import { WorktreeDeleteModal } from "./chat/Worktree.jsx"; // FEAT-20.7
import { wtApi } from "../lib/worktree-client.js"; // FEAT-20.7
import { Glyph } from "./Pickers.jsx";
import { PinIcon } from "./Menu.jsx";
import { t } from "../lib/i18n.js";

export { PinIcon };

function Dots({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5.5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="18.5" cy="12" r="1.7" />
    </svg>
  );
}

export const isOffline = () =>
  connection.value?.state === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false);

// Пункты меню для чата: что видно и что неактивно (чистая функция — тесты).
//   pinned — чат закреплён; empty — ни одного сообщения (Н4); offline (Н9);
//   pinning — закрепление этого чата в полёте (Н8).
// FEAT-11.18: значок передачи — две встречные стрелки
const RelayIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 8h13M13 4l4 4-4 4" />
    <path d="M20 16H7M11 12l-4 4 4 4" />
  </svg>
);

// Git: a branch glyph (circles and a branch line)
const GitIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="6" cy="5" r="2" />
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="8" r="2" />
    <path d="M6 7v10M18 10c0 4-6 3-11.5 7.5" />
  </svg>
);

// BUG-478: Terminal prompt glyph (>_ inside a rounded frame)
const TerminalIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-ico="terminal">
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="m7 9 3.5 3L7 15" />
    <path d="M12.5 15h4.5" />
  </svg>
);

// FEAT-01.118: значок контекста (спидометр / кольцо заполнения)
const ContextIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3.5 2" />
  </svg>
);

// FEAT-01.118: значок усилия размышления (молния)
const EffortIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M13 2 4.5 13h6.5l-1 9L19.5 11H13l0-9Z" />
  </svg>
);

// FEAT-01.118: значок MCP (модули / узлы подключения)
const McpIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="7" height="7" rx="1.5" />
    <rect x="14" y="4" width="7" height="7" rx="1.5" />
    <rect x="8.5" y="13" width="7" height="7" rx="1.5" />
    <path d="M10 7.5h4M12 11v2" />
  </svg>
);

export function menuItems({
  pinned = false,
  empty = false,
  offline = false,
  pinning = false,
  context = false,
  contextNote = null,
  contextWarn = false,
  mode = false,
  modeLabel = null,
  modeNote = null,
  effort = false,
  effortNote = null,
  mcp = false,
  mcpNote = null,
  relay = false,
  running = false,
  git = false,
  terminal = false,
} = {}) {
  const off = offline ? t("chatMenu.offline") : null;
  return [
    {
      id: "pin",
      label: pinning ? "…" : pinned ? t("chatMenu.unpin") : t("chatMenu.pin"),
      note: off ?? (empty && !pinned ? t("chatMenu.sendFirst") : null),
      disabled: offline || pinning || (empty && !pinned),
    },
    { id: "rename", label: t("common.rename"), note: off, disabled: offline || empty },
    // FEAT-01.118: управление контекстом и параметры хода в меню «⋯» (по аналогии с Relay)
    ...(context ? [{
      id: "context",
      label: t("chatMenu.context"),
      note: off ?? contextNote ?? (empty ? t("chatMenu.contextEmpty") : null),
      warn: !off && Boolean(contextWarn),
      disabled: offline,
    }] : []),
    ...(mode ? [{
      id: "mode",
      label: modeLabel || t("chatMenu.mode"),
      note: off ?? modeNote,
      disabled: offline,
    }] : []),
    ...(effort ? [{
      id: "effort",
      label: t("chatMenu.effort"),
      note: off ?? effortNote,
      disabled: offline,
    }] : []),
    ...(mcp ? [{
      id: "mcp",
      label: t("chatMenu.mcp"),
      note: off ?? mcpNote,
      disabled: offline,
    }] : []),
    // FEAT-11.18: передача чата на другой движок или модель (в любой момент, пока ход не идёт)
    ...(relay ? [{ id: "relay", label: t("relay.title"), note: off ?? (empty ? t("chatMenu.sendFirst") : running ? t("chatMenu.waitTurn") : null), disabled: offline || empty || running }] : []),
    // «⋯ → Git»: the git screen of the chat folder (a folder outside git says so on the screen)
    ...(git ? [{ id: "git", label: t("chatMenu.git"), note: off, disabled: offline }] : []),
    ...(terminal ? [{ id: "terminal", label: t("chatMenu.terminal"), note: off, disabled: offline }] : []),
    { id: "delete", label: t("common.delete"), note: off, disabled: offline, danger: true },
  ];
}

// Позиция выпадающего меню у кнопки: справа под ней, не за краем экрана
// (320 px — Н12/У1); не помещается вниз — над кнопкой.
export function menuPlacement(rect, { vw, vh, width = 248, height = 168, gap = 6, margin = 8 } = {}) {
  const w = Math.min(width, vw - margin * 2);
  const effH = Math.min(height, Math.max(120, vh - margin * 2));
  let left = Math.min(rect.right - w, vw - margin - w);
  left = Math.max(margin, left);
  const below = rect.bottom + gap;
  const top = below + effH <= vh - margin ? below : Math.max(margin, rect.top - gap - effH);
  return { left, top, width: w };
}

export default function ChatMenu({
  sessionId,
  busy = null,
  empty = false,
  variant = "header",
  onDeleted = null,
  onContext = null,
  contextNote = null,
  contextWarn = false,
  onMode = null,
  modeLabel = null,
  modeNote = null,
  onEffort = null,
  effortNote = null,
  onMcp = null,
  mcpNote = null,
  onRelay = null,
  onGit = null,
  onTerminal = null,
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(null); // null | "ask" | "pending"
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const session = sessions.value.find((s) => s.id === sessionId) ?? { id: sessionId };
  const pinned = pins.value.includes(sessionId);
  const running = busy ?? !!busyMap.value[sessionId];
  const offline = isOffline();
  const items = menuItems({
    pinned,
    empty,
    offline,
    pinning: pinBusy.value === sessionId,
    context: typeof onContext === "function",
    contextNote,
    contextWarn,
    mode: typeof onMode === "function",
    modeLabel,
    modeNote,
    effort: typeof onEffort === "function",
    effortNote,
    mcp: typeof onMcp === "function",
    mcpNote,
    relay: typeof onRelay === "function",
    running,
    git: typeof onGit === "function",
    terminal: typeof onTerminal === "function",
  });

  const close = (focusBtn = true) => {
    setOpen(false);
    if (focusBtn) btnRef.current?.focus?.({ preventScroll: true });
  };

  const place = () => {
    const r = btnRef.current?.getBoundingClientRect?.();
    if (!r) return;
    const h = menuRef.current?.offsetHeight || 168;
    const vw = window.visualViewport?.width || window.innerWidth || 402;
    const vh = window.visualViewport?.height || window.innerHeight || 874;
    setPos(menuPlacement(r, { vw, vh, height: h }));
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    // focus the first enabled item (keyboard: Enter on «⋯» → ↑↓ → Enter)
    const first = menuRef.current?.querySelector('[role="menuitem"]:not([disabled])');
    first?.focus?.({ preventScroll: true });
    const onDown = (e) => {
      const t = e.target;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close(false); // тап мимо
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      } else if (e.key === "Tab") {
        close(false);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const list = [...(menuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') ?? [])];
        if (!list.length) return;
        e.preventDefault();
        const i = list.indexOf(document.activeElement);
        const next = e.key === "ArrowDown" ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
        list[next].focus();
      }
    };
    // Н13: поворот экрана / ресайз окна закрывает меню (позиция устарела)
    let w = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth !== w) close(false);
      w = window.innerWidth;
    };
    const onRotate = () => close(false);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onRotate);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onRotate);
    };
  }, [open]);

  const pick = (it) => {
    if (it.disabled) return;
    close(it.id === "pin");
    if (it.id === "pin") togglePin(sessionId);
    else if (it.id === "rename") setRenaming(true);
    else if (it.id === "context") onContext?.(sessionId);
    else if (it.id === "mode") onMode?.(sessionId);
    else if (it.id === "effort") onEffort?.(sessionId);
    else if (it.id === "mcp") onMcp?.(sessionId);
    else if (it.id === "relay") onRelay?.(sessionId);
    else if (it.id === "git") onGit?.(sessionId);
    else if (it.id === "terminal") onTerminal?.(sessionId);
    else if (it.id === "delete") {
      // FEAT-20.7: чат с рабочей копией — диалог о несохранённой работе копии
      setDeleting("ask");
      wtApi.ofChat(sessionId, { overlaps: false }).then((r) => r?.item && setDeleting((d) => (d === "ask" ? { wt: r.item } : d))).catch(() => {});
    }
  };

  const confirmDelete = async () => {
    if (deleting === "pending") return; // Н8: один запрос
    setDeleting("pending");
    const ok = await deleteChat(sessionId, { stopFirst: running });
    setDeleting(null);
    if (ok) onDeleted?.(sessionId);
  };

  const dotsLabel = t("chatMenu.actions");
  const iconFor = (id) => {
    if (id === "pin") return <PinIcon off={pinned} size={20} />;
    if (id === "context") return <ContextIcon />;
    if (id === "mode") return <Glyph name="shield" size={20} />;
    if (id === "effort") return <EffortIcon />;
    if (id === "mcp") return <McpIcon />;
    if (id === "relay") return <RelayIcon />;
    if (id === "git") return <GitIcon />;
    if (id === "terminal") return <TerminalIcon />;
    return <Glyph name={id === "rename" ? "pencil" : "trash"} size={20} />;
  };

  return (
    <>
      <button
        ref={btnRef}
        class={"icon-btn chat-menu-btn" + (variant === "header" ? " float-btn" : " row-menu-btn") + (open ? " is-open" : "")}
        type="button"
        aria-label={dotsLabel}
        aria-haspopup="menu"
        aria-expanded={open ? "true" : "false"}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v); // повторный «⋯» закрывает
        }}
      >
        <Dots size={variant === "row" ? 18 : 22} />
      </button>
      {open &&
        createPortal(
          <div
            class="chat-menu"
            role="menu"
            aria-label={t("chatMenu.actions")}
            ref={menuRef}
            data-req="FEAT-01.69"
            style={pos ? `left:${pos.left}px;top:${pos.top}px;width:${pos.width}px` : "visibility:hidden"}
          >
            {items.map((it) => (
              <button
                key={it.id}
                type="button"
                role="menuitem"
                class={"chat-menu-item" + (it.danger ? " is-danger" : "")}
                disabled={it.disabled}
                aria-disabled={it.disabled ? "true" : undefined}
                data-act={it.id}
                onClick={() => pick(it)}
              >
                <span class="chat-menu-ico" aria-hidden="true">
                  {iconFor(it.id)}
                </span>
                <span class="chat-menu-text">
                  <span class="chat-menu-label">{it.label}</span>
                  {it.note && <span class={"chat-menu-note" + (it.warn ? " is-warn" : "")}>{it.note}</span>}
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}
      {renaming &&
        createPortal(
          <RenameModal
            session={session}
            onClose={() => setRenaming(false)}
            onSave={async (title) => {
              let error = null;
              let status = 0;
              const ok = await renameSession(sessionId, title, {
                onError: (m, err) => {
                  error = m;
                  status = err?.status ?? 0;
                },
              });
              if (ok) {
                setRenaming(false);
                return null;
              }
              if (status === 404) {
                setRenaming(false);
                chatGone(sessionId); // Н2
                return null;
              }
              return error ?? t("home.renameFailed"); // Н7: имя в поле, ошибка в модалке
            }}
          />,
          document.body,
        )}
      {deleting?.wt &&
        createPortal(
          <WorktreeDeleteModal
            sessionId={sessionId}
            item={deleting.wt}
            title={session.title || t("chat.defaultTitle")}
            onClose={() => !deleting.pending && setDeleting(null)}
            onDelete={async () => {
              if (deleting.pending) return;
              setDeleting((d) => (d && typeof d === "object" ? { ...d, pending: true } : d));
              const ok = await deleteChat(sessionId, { stopFirst: running });
              setDeleting(null);
              if (ok) onDeleted?.(sessionId);
            }}
          />,
          document.body,
        )}
      {deleting && !deleting.wt &&
        createPortal(
          <DeleteModal
            session={session}
            busy={running}
            pending={deleting === "pending"}
            onClose={() => deleting !== "pending" && setDeleting(null)}
            onConfirm={confirmDelete}
          />,
          document.body,
        )}
    </>
  );
}
