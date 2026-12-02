// FEAT-07.20: Настройки → «Уведомления» (BRIEF-06, design/mockups-v2/settings.html
// кадры 10–14). Переключатель на устройство (подписка этого браузера),
// «Проверить», статус словами; iPhone вне экрана «Домой» — пояснение.
import { useEffect, useState } from "preact/hooks";
import * as pushLib from "../../lib/push.js";
import { api } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";

// Texts resolve in the active language at call time (language switch re-renders).
export const hintText = () => t("notify.hint");
export const iosText = () => t("notify.ios");
export const deniedText = () => t("notify.denied");

const VALUE = {
  loading: "notify.state.loading",
  on: "notify.state.on",
  off: "notify.state.off",
  denied: "notify.state.denied",
  "ios-browser": "notify.state.iosBrowser",
  insecure: "notify.state.insecure",
  unsupported: "notify.state.unsupported",
  "server-off": "notify.state.serverOff",
  enabling: "notify.state.enabling",
  disabling: "notify.state.disabling",
};

export function enableErrorText(err) {
  if (err?.code === "denied") return null; // the state itself says it
  if (err?.code === "dismissed") return t("notify.err.dismissed");
  if (err?.code === "server-off") return t("notify.err.serverOff");
  if (err?.code === "push-service") return t("notify.err.pushService");
  if (err?.status === 400) return t("notify.err.rejected");
  return t("notify.err.enable");
}

export function testResultText(r, err) {
  if (r?.ok) return { ok: true, text: t("notify.test.sent") };
  if (err?.status === 409) return { ok: false, text: t("notify.test.notFound") };
  if (err?.status === 502 || r?.ok === false) return { ok: false, text: t("notify.test.notSent") };
  return { ok: false, text: t("notify.test.noConnection") };
}

export default function NotificationsRow({ lib = pushLib, onStateChange }) {
  const [state, setState] = useState("loading");
  const [note, setNote] = useState(null); // {ok, text}
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let live = true;
    lib.pushState().then((s) => live && setState(s)).catch(() => live && setState("off"));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    onStateChange?.(state);
  }, [state]);

  const on = state === "on";
  const busy = state === "loading" || state === "enabling" || state === "disabling";
  const blocked = ["ios-browser", "insecure", "unsupported", "server-off", "denied"].includes(state);

  async function toggle() {
    if (busy || blocked) return;
    setNote(null);
    if (on) {
      setState("disabling");
      setState(await lib.disablePush().catch(() => "off"));
      return;
    }
    setState("enabling");
    try {
      setState(await lib.enablePush());
    } catch (err) {
      setState(err?.code === "denied" ? "denied" : err?.code === "server-off" ? "server-off" : "off");
      const text = enableErrorText(err);
      if (text) setNote({ ok: false, text });
    }
  }

  async function check() {
    setTesting(true);
    setNote(null);
    try {
      setNote(testResultText(await lib.testPush(), null));
    } catch (err) {
      setNote(testResultText(null, err));
    } finally {
      setTesting(false);
    }
  }

  return (
    <li class="card" data-feat="FEAT-07.20">
      <div class="set-row notif-row">
        <div class="set-main">
          <div class="row-title" id="notif-title">{t("notify.title")}</div>
          <div class={"set-value" + (state === "denied" ? " is-error" : "")}>{t(VALUE[state] ?? VALUE.off)}</div>
          {!blocked && <div class="set-hint">{hintText()}</div>}
        </div>
        <button
          class="switch" type="button" role="switch" aria-labelledby="notif-title"
          aria-checked={on ? "true" : "false"}
          aria-busy={busy ? "true" : undefined}
          disabled={blocked || busy}
          onClick={toggle}
        />
        {state === "ios-browser" && <p class="notif-ios">{iosText()}</p>}
        {state === "denied" && <p class="notif-ios">{deniedText()}</p>}
        {(on || note) && (
          <div class="notif-actions">
            {on && (
              <button class="access-btn" type="button" disabled={testing} aria-busy={testing ? "true" : undefined} onClick={check}>
                {testing ? t("notify.state.loading") : t("notify.test")}
              </button>
            )}
            {note && (
              <span class={"notif-status " + (note.ok ? "is-ok" : "is-error")} role={note.ok ? "status" : "alert"}>
                {note.text}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

// FEAT-20.2 (кр. 15): «О чём сообщать» — виды push доски внимания и тихие часы.
// Настройка у пользователя (все его устройства), не у браузера.
export const KINDS = [
  ["needs", "notify.kinds.needs", "notify.kinds.needsHint"],
  ["failed", "notify.kinds.failed", "notify.kinds.failedHint"],
  ["done", "notify.kinds.done", "notify.kinds.doneHint"],
];
export const SUMMARY_HINT = () => t("notify.kinds.summaryHint");

export function PushKindsRow({ load = api.getPushPrefs, save = api.setPushPrefs, masterOn = true }) {
  const [prefs, setPrefs] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    load().then((p) => live && setPrefs(p)).catch(() => live && setError(t("notify.kinds.loadErr")));
    return () => {
      live = false;
    };
  }, []);
  async function put(next) {
    if (!masterOn) return;
    const prev = prefs;
    setPrefs(next);
    setSaving(true);
    setError(null);
    try {
      setPrefs(await save({ ...next, quiet: { ...next.quiet, tz: next.quiet?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || null } }));
    } catch {
      setPrefs(prev);
      setError(t("notify.kinds.saveErr"));
    } finally {
      setSaving(false);
    }
  }
  if (!prefs) {
    return (
      <li class={"card" + (masterOn ? "" : " is-push-dimmed")} data-feat="FEAT-20.2">
        <div class="set-row"><div class="set-main"><div class="row-title">{t("notify.kinds.title")}</div>
          <div class={"set-value" + (error ? " is-error" : "")}>{error ?? t("notify.kinds.loading")}</div></div></div>
      </li>
    );
  }
  const q = prefs.quiet ?? { on: false, from: "23:00", to: "08:00" };
  return (
    <li class={"card" + (masterOn ? "" : " is-push-dimmed")} data-feat="FEAT-20.2">
      <div class="set-row"><div class="set-main">
        <div class="row-title">{t("notify.kinds.title")}</div>
        <div class="set-hint">{t("notify.kinds.sub")}</div>
        {!masterOn && <div class="set-hint pk-master-off" role="status">{t("notify.kinds.masterOffHint")}</div>}
      </div></div>
      {KINDS.map(([k, titleKey, hintKey]) => (
        <div class="set-row" key={k}>
          <div class="set-main">
            <div class="row-title" id={"pk-" + k}>{t(titleKey)}</div>
            <div class="set-hint">{t(hintKey)}</div>
          </div>
          <button class="switch" type="button" role="switch" aria-labelledby={"pk-" + k} aria-checked={prefs[k] !== false ? "true" : "false"}
            aria-busy={saving ? "true" : undefined} disabled={!masterOn} onClick={() => put({ ...prefs, [k]: prefs[k] === false })} />
        </div>
      ))}
      <div class="set-row">
        <div class="set-main">
          <div class="row-title" id="pk-quiet">{t("notify.quiet.title")}</div>
          <div class="set-hint">{q.on ? t("notify.quiet.on", { from: q.from, to: q.to }) : t("notify.quiet.off")}</div>
          {q.on && (
            <div class="pk-quiet">
              <label>{t("notify.quiet.from")} <input type="time" value={q.from} disabled={!masterOn} onChange={(e) => put({ ...prefs, quiet: { ...q, from: e.currentTarget.value } })} /></label>
              <label>{t("notify.quiet.to")} <input type="time" value={q.to} disabled={!masterOn} onChange={(e) => put({ ...prefs, quiet: { ...q, to: e.currentTarget.value } })} /></label>
            </div>
          )}
        </div>
        <button class="switch" type="button" role="switch" aria-labelledby="pk-quiet" aria-checked={q.on ? "true" : "false"}
          disabled={!masterOn} onClick={() => put({ ...prefs, quiet: { ...q, on: !q.on } })} />
      </div>
      <p class="set-hint pk-summary">{SUMMARY_HINT()}</p>
      {error && <p class="notif-status is-error" role="alert">{error}</p>}
    </li>
  );
}
