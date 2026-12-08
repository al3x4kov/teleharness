// Полноэкранный интерактивный режим стриминга браузера (admin-only).
// Поддерживает мышь, тач, прокрутку, клавиатуру, мобильный ввод текста, сохранение cookies
// и явное уведомление при завершении стрима с сохранением последнего кадра.
import { createPortal } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../lib/i18n.js";

const SPECIAL_KEYS = new Set([
  "Enter", "Backspace", "Tab", "Escape", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageUp", "PageDown",
]);

const TOUCH_TAP_SLOP_PX = 10;

export function mapClientToNormalized(imgEl, clientX, clientY) {
  if (!imgEl) return null;
  const rect = imgEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;

  // Если к <img> применён object-fit: contain (или бокс шире/выше пропорций кадра),
  // проецируем координаты строго на фактическую область нарисованного кадра,
  // исключая чёрные letterbox-поля.
  let left = rect.left;
  let top = rect.top;
  let width = rect.width;
  let height = rect.height;
  const nw = Number(imgEl.naturalWidth) || 0;
  const nh = Number(imgEl.naturalHeight) || 0;
  if (nw > 0 && nh > 0) {
    const imgRatio = nw / nh;
    const boxRatio = rect.width / rect.height;
    if (Math.abs(imgRatio - boxRatio) > 0.01) {
      if (boxRatio > imgRatio) {
        width = rect.height * imgRatio;
        left = rect.left + (rect.width - width) / 2;
      } else {
        height = rect.width / imgRatio;
        top = rect.top + (rect.height - height) / 2;
      }
    }
  }

  const rx = (clientX - left) / width;
  const ry = (clientY - top) / height;
  if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
  return { x: rx, y: ry };
}

export default function BrowserFullscreenModal({
  sessionId,
  frameSrc,
  url,
  title,
  viewport,
  transport,
  ended,
  endedReason,
  onSendInput,
  onSaveCookies,
  onExit,
}) {
  const imgRef = useRef(null);
  const stageRef = useRef(null);
  const lastMoveRef = useRef(0);
  const lastWheelRef = useRef(0);
  const pointerStateRef = useRef(null); // { pointerId, isTouch, startX, startY, dragged, downSent }
  const [urlDraft, setUrlDraft] = useState(url || "");
  const [textDraft, setTextDraft] = useState("");
  const [cookieState, setCookieState] = useState(null); // null | "saving" | "saved" | string(err)
  const [clickRipple, setClickRipple] = useState(null);

  useEffect(() => {
    setUrlDraft(url || "");
  }, [url]);

  // Блокируем скролл фона пока открыт полноэкранный режим
  useEffect(() => {
    const prev = document.body?.style?.overflow;
    if (document.body?.style) document.body.style.overflow = "hidden";
    return () => {
      if (document.body?.style) document.body.style.overflow = prev ?? "";
    };
  }, []);

  // Глобальная клавиатура: Esc всегда закрывает fullscreen; остальные клавиши идут в браузер,
  // если фокус не в поле URL или мобильного ввода.
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = String(e.target?.tagName || "").toLowerCase();
      const inInput = tag === "input" || tag === "textarea";
      if (e.key === "Escape") {
        e.preventDefault();
        onExit?.();
        return;
      }
      if (inInput || ended) return;

      if (SPECIAL_KEYS.has(e.key)) {
        e.preventDefault();
        onSendInput?.({ kind: "key", key: e.key });
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        onSendInput?.({ kind: "text", text: e.key });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ended, onExit, onSendInput]);

  const showRipple = (clientX, clientY) => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const id = Date.now() + Math.random();
    setClickRipple({ id, x: clientX - rect.left, y: clientY - rect.top });
    setTimeout(() => {
      setClickRipple((cur) => (cur?.id === id ? null : cur));
    }, 360);
  };

  const buttonName = (b) => (b === 2 ? "right" : b === 1 ? "middle" : "left");

  const handlePointerDown = (e) => {
    if (ended) return;
    const pt = mapClientToNormalized(imgRef.current, e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    try { e.currentTarget?.setPointerCapture?.(e.pointerId); } catch {}
    showRipple(e.clientX, e.clientY);

    const isTouch = e.pointerType === "touch";
    if (isTouch) {
      // На сенсорном экране ждём pointerup: обычный тап уйдёт единой командой click
      // (с плавным подводом курсора и естественной задержкой на сервере — нужно для Cloudflare Turnstile).
      pointerStateRef.current = {
        pointerId: e.pointerId,
        isTouch: true,
        startX: e.clientX,
        startY: e.clientY,
        dragged: false,
        downSent: false,
      };
      return;
    }

    pointerStateRef.current = {
      pointerId: e.pointerId,
      isTouch: false,
      startX: e.clientX,
      startY: e.clientY,
      dragged: false,
      downSent: true,
    };
    onSendInput?.({ kind: "mousedown", x: pt.x, y: pt.y, button: buttonName(e.button) });
  };

  const handlePointerMove = (e) => {
    const ps = pointerStateRef.current;
    if (ended || !ps) return;
    const now = Date.now();
    if (now - lastMoveRef.current < 50) return;
    const pt = mapClientToNormalized(imgRef.current, e.clientX, e.clientY);
    if (!pt) return;

    if (ps.isTouch && !ps.downSent) {
      const dist = Math.hypot(e.clientX - ps.startX, e.clientY - ps.startY);
      if (dist < TOUCH_TAP_SLOP_PX) return;
      ps.dragged = true;
      ps.downSent = true;
      const startPt = mapClientToNormalized(imgRef.current, ps.startX, ps.startY) || pt;
      onSendInput?.({ kind: "mousedown", x: startPt.x, y: startPt.y, button: "left" });
    }

    lastMoveRef.current = now;
    onSendInput?.({ kind: "mousemove", x: pt.x, y: pt.y });
  };

  const handlePointerUp = (e) => {
    const ps = pointerStateRef.current;
    if (ended || !ps) return;
    pointerStateRef.current = null;
    try { e.currentTarget?.releasePointerCapture?.(e.pointerId); } catch {}
    const pt = mapClientToNormalized(imgRef.current, e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    if (ps.isTouch && !ps.downSent) {
      onSendInput?.({ kind: "click", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      return;
    }
    onSendInput?.({ kind: "mouseup", x: pt.x, y: pt.y, button: buttonName(e.button) });
  };

  const handlePointerCancel = () => {
    pointerStateRef.current = null;
  };

  const handleContextMenu = (e) => {
    if (ended) return;
    e.preventDefault();
  };

  const handleWheel = (e) => {
    if (ended) return;
    const now = Date.now();
    if (now - lastWheelRef.current < 45) return;
    lastWheelRef.current = now;
    const pt = mapClientToNormalized(imgRef.current, e.clientX, e.clientY) || { x: 0.5, y: 0.5 };
    e.preventDefault();
    onSendInput?.({ kind: "wheel", x: pt.x, y: pt.y, deltaX: Math.round(e.deltaX), deltaY: Math.round(e.deltaY) });
  };

  const submitUrl = (e) => {
    e.preventDefault();
    const target = urlDraft.trim();
    if (!target || ended) return;
    const normalized = /^https?:\/\//i.test(target) ? target : `https://${target}`;
    onSendInput?.({ kind: "navigate", url: normalized });
  };

  const submitText = (e) => {
    e.preventDefault();
    if (!textDraft || ended) return;
    onSendInput?.({ kind: "text", text: textDraft });
    setTextDraft("");
  };

  const handleSaveCookies = async () => {
    if (!onSaveCookies || cookieState === "saving") return;
    setCookieState("saving");
    try {
      await onSaveCookies();
      setCookieState("saved");
      setTimeout(() => setCookieState((cur) => (cur === "saved" ? null : cur)), 3500);
    } catch (err) {
      setCookieState(err?.body?.error || err?.message || t("browser.cookiesError"));
    }
  };

  const overlay = (
    <div
      class="browser-fs-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t("browser.fullscreenAria")}
      data-browser-session={sessionId}
    >
      <header class="browser-fs-bar">
        <div class="browser-fs-nav">
          <button
            type="button"
            class="browser-fs-btn"
            disabled={ended}
            title={t("browser.back")}
            aria-label={t("browser.back")}
            onClick={() => onSendInput?.({ kind: "back" })}
          >
            ←
          </button>
          <button
            type="button"
            class="browser-fs-btn"
            disabled={ended}
            title={t("browser.reload")}
            aria-label={t("browser.reload")}
            onClick={() => onSendInput?.({ kind: "reload" })}
          >
            ↻
          </button>
        </div>

        <form class="browser-fs-url-form" onSubmit={submitUrl}>
          <input
            type="text"
            class="browser-fs-url"
            value={urlDraft}
            disabled={ended}
            placeholder="https://…"
            aria-label={t("browser.urlAria")}
            onInput={(e) => setUrlDraft(e.currentTarget.value)}
          />
        </form>

        <div class="browser-fs-actions">
          <span class={"browser-pill " + (ended ? "is-ended" : "is-live")} role="status">
            <span class="browser-pill-dot" aria-hidden="true" />
            {ended ? t("browser.statusEnded") : transport === "sse" ? t("browser.statusLiveSse") : t("browser.statusLive")}
          </span>
          <button
            type="button"
            class="browser-fs-btn browser-fs-cookies"
            disabled={ended || cookieState === "saving"}
            onClick={handleSaveCookies}
          >
            {cookieState === "saving"
              ? t("browser.cookiesSaving")
              : cookieState === "saved"
                ? t("browser.cookiesSaved")
                : t("browser.saveCookies")}
          </button>
          <button
            type="button"
            class="browser-fs-btn is-exit"
            onClick={onExit}
            data-browser-fs-exit="1"
          >
            ✕ {t("browser.exitFullscreen")}
          </button>
        </div>
      </header>

      {cookieState && cookieState !== "saving" && cookieState !== "saved" && (
        <div class="browser-fs-alert" role="alert">{cookieState}</div>
      )}

      {ended && (
        <div class="browser-ended-banner is-fullscreen" role="status" aria-live="polite" data-browser-ended-banner="1">
          <span class="browser-ended-text" title={endedReason || undefined}>
            {t("browser.streamEndedBanner")}
          </span>
          <button type="button" class="browser-fs-btn is-exit" onClick={onExit}>
            {t("browser.exitFullscreen")}
          </button>
        </div>
      )}

      <div
        class={"browser-fs-stage" + (ended ? " is-ended" : "")}
        ref={stageRef}
        onWheel={handleWheel}
        onContextMenu={handleContextMenu}
      >
        {frameSrc ? (
          <img
            ref={imgRef}
            class="browser-fs-frame"
            src={frameSrc}
            alt={title || url || t("browser.frameAlt")}
            draggable={false}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          />
        ) : (
          <div class="browser-empty-frame">{t("browser.connecting")}</div>
        )}
        {clickRipple && (
          <span
            class="browser-click-ripple"
            style={{ left: `${clickRipple.x}px`, top: `${clickRipple.y}px` }}
            aria-hidden="true"
          />
        )}
      </div>

      <footer class="browser-fs-input-bar">
        <form class="browser-fs-type-form" onSubmit={submitText}>
          <input
            type="text"
            class="browser-fs-type-input"
            value={textDraft}
            disabled={ended}
            placeholder={t("browser.typePlaceholder")}
            aria-label={t("browser.typePlaceholder")}
            onInput={(e) => setTextDraft(e.currentTarget.value)}
          />
          <button type="submit" class="browser-fs-btn is-primary" disabled={ended || !textDraft}>
            {t("browser.sendText")}
          </button>
        </form>
        <div class="browser-fs-keys">
          <button type="button" class="browser-fs-key" disabled={ended} onClick={() => onSendInput?.({ kind: "key", key: "Enter" })}>Enter</button>
          <button type="button" class="browser-fs-key" disabled={ended} onClick={() => onSendInput?.({ kind: "key", key: "Backspace" })}>⌫</button>
          <button type="button" class="browser-fs-key" disabled={ended} onClick={() => onSendInput?.({ kind: "key", key: "Tab" })}>Tab</button>
          <button type="button" class="browser-fs-key" disabled={ended} onClick={() => onSendInput?.({ kind: "key", key: "Escape" })}>Esc</button>
        </div>
      </footer>
    </div>
  );

  return typeof document !== "undefined" && document.body
    ? createPortal(overlay, document.body)
    : overlay;
}
