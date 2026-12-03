// FEAT-21.3: Настройки → Telegram-мост (admin-only, BRIEF-21.3).
// Write-only Bot Token (в GET только маска + @bot_username), одноразовый /pair (5 мин),
// фильтры Attention Board, защита опасных команд, тихие часы, Proxy URL, аварийный отзыв.
import { useEffect, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { t, locale } from "../../lib/i18n.js";
import "./telegram.css";

function getStateView() {
  return {
    connected: { label: t("tg.state.connected"), cls: "is-ok" },
    connecting: { label: t("tg.state.connecting"), cls: "is-warn" },
    stopped: { label: t("tg.state.stopped"), cls: "" },
    disabled_env: { label: t("tg.state.disabledEnv"), cls: "is-warn" },
    conflict_409: { label: t("tg.state.conflict409"), cls: "is-err" },
    error: { label: t("tg.state.error"), cls: "is-err" },
  };
}

function getFilterItems() {
  return [
    ["permission", t("tg.filter.permission.label"), t("tg.filter.permission.hint")],
    ["question", t("tg.filter.question.label"), t("tg.filter.question.hint")],
    ["temporalGate", t("tg.filter.temporalGate.label"), t("tg.filter.temporalGate.hint")],
    ["turnError", t("tg.filter.turnError.label"), t("tg.filter.turnError.hint")],
    ["turnDone", t("tg.filter.turnDone.label"), t("tg.filter.turnDone.hint")],
  ];
}

function getCommands() {
  return [
    ["/board", t("tg.cmd.board")],
    ["/status", t("tg.cmd.status")],
    [t("tg.cmd.newCmd"), t("tg.cmd.newDesc")],
    ["/stop <id>", t("tg.cmd.stop")],
    ["/mute 1h", t("tg.cmd.mute")],
    ["/help", t("tg.cmd.help")],
  ];
}

function fmtCountdown(expiresAt, now) {
  const sec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export default function TelegramSection({ client = api } = {}) {
  const [st, setSt] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [tokenInput, setTokenInput] = useState("");
  const [proxyInput, setProxyInput] = useState("");
  const [portalInput, setPortalInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null); // { ok, text }
  const [pairBusy, setPairBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  async function refresh() {
    setLoadErr(null);
    try {
      const data = await client.telegramStatus();
      setSt(data);
      setProxyInput(data.proxyUrl || "");
      setPortalInput(data.portalUrl || (typeof location !== "undefined" ? `${location.origin}/teleharness` : ""));
    } catch (err) {
      setLoadErr(err?.message || t("tg.errLoad"));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (!st?.pairCode?.expiresAt) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [st?.pairCode?.expiresAt]);

  async function saveConfig(patch = {}) {
    setSaving(true);
    setNotice(null);
    try {
      const payload = {
        portalUrl: portalInput.trim(),
        ...patch,
      };
      const trimmedProxy = proxyInput.trim();
      const unchangedRedactedProxy =
        trimmedProxy === (st?.proxyUrl || "") &&
        trimmedProxy.includes("[REDACTED]");
      if (!("proxyUrl" in patch) && !unchangedRedactedProxy) {
        payload.proxyUrl = trimmedProxy;
      }
      if (tokenInput.trim()) payload.botToken = tokenInput.trim();
      const next = await client.telegramUpdateConfig(payload);
      setSt(next);
      setProxyInput(next.proxyUrl || "");
      setTokenInput("");
      setNotice({ ok: true, text: next.botUsername ? t("tg.savedBot", { bot: next.botUsername }) : t("tg.saved") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || t("tg.errSave") });
    } finally {
      setSaving(false);
    }
  }

  async function genPairCode() {
    setPairBusy(true);
    setNotice(null);
    try {
      const res = await client.telegramPairCode();
      setSt((prev) => (prev ? { ...prev, pairCode: res } : prev));
      setNow(Date.now());
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || t("tg.errPairCode") });
    } finally {
      setPairBusy(false);
    }
  }

  async function copyPair() {
    if (!st?.pairCode?.code) return;
    const cmd = `/pair ${st.pairCode.code}`;
    try {
      await navigator.clipboard?.writeText(cmd);
      setNotice({ ok: true, text: t("tg.copied", { cmd }) });
    } catch {
      setNotice({ ok: true, text: t("tg.sendToBot", { cmd }) });
    }
  }

  async function sendTest() {
    setTestBusy(true);
    setNotice(null);
    try {
      const r = await client.telegramTest();
      setNotice(r.ok ? { ok: true, text: t("tg.testSent") } : { ok: false, text: r.error || t("tg.sendFailed") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || t("tg.errSendTest") });
    } finally {
      setTestBusy(false);
    }
  }

  async function removeChat(chatId) {
    setNotice(null);
    try {
      const next = await client.telegramRemoveChat(chatId);
      setSt(next);
      setNotice({ ok: true, text: t("tg.chatUnlinked") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || t("tg.errUnlink") });
    }
  }

  async function emergencyRevoke() {
    setNotice(null);
    try {
      const next = await client.telegramEmergencyRevoke();
      setSt(next);
      setConfirmRevoke(false);
      setNotice({ ok: true, text: t("tg.revokedAll") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || t("tg.errRevoke") });
    }
  }

  if (loadErr) {
    return (
      <div class="tg-section" data-feat="FEAT-21.3">
        <div class="tg-banner is-err" role="alert">{loadErr}</div>
        <button class="btn" type="button" onClick={refresh}>{t("tg.retry")}</button>
      </div>
    );
  }

  if (!st) {
    return (
      <div class="sk-lines set-sk" role="status" aria-label={t("tg.loading")}>
        <span class="sk sk-line" />
        <span class="sk sk-line sk-line-60" />
        <span class="sk sk-line sk-line-40" />
      </div>
    );
  }

  const stateView = getStateView();
  const badge = stateView[st.state] ?? stateView.stopped;
  const pairActive = st.pairCode && st.pairCode.expiresAt > now;

  return (
    <div class="tg-section" data-feat="FEAT-21.3">
      {/* Status card */}
      <section class="tg-card">
        <div class="tg-head">
          <h2 class="tg-title">{t("tg.title")}</h2>
          <span class={`tg-badge ${badge.cls}`} data-tg-state={st.state}>
            <span class="tg-dot" aria-hidden="true" />
            {badge.label}
          </span>
        </div>
        {st.envDisabled && (
          <div class="tg-banner" role="status">
            {st.envDisabledMessage || t("tg.envDisabledDefault")}
          </div>
        )}
        {st.lastError && (
          <div class="tg-banner is-err" role="alert">{st.lastError}</div>
        )}
        {notice && (
          <div class={`tg-banner ${notice.ok ? "is-ok" : "is-err"}`} role={notice.ok ? "status" : "alert"}>
            {notice.text}
          </div>
        )}
        <div class="tg-toggle-row">
          <div class="tg-toggle-label">
            <span class="tg-toggle-title" id="tg-enabled-label">{t("tg.enableBridge")}</span>
            <span class="tg-hint">
              {st.botUsername
                ? t("tg.botInfo", { bot: st.botUsername, mask: st.tokenMask })
                : st.hasToken
                  ? t("tg.tokenSet", { mask: st.tokenMask })
                  : t("tg.noToken")}
            </span>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="tg-enabled-label"
            aria-checked={st.enabled ? "true" : "false"}
            disabled={saving || !st.hasToken}
            onClick={() => saveConfig({ enabled: !st.enabled })}
          />
        </div>
        <div class="tg-stats">
          <span>{t("tg.statSent")} {st.stats?.sent ?? 0}</span>
          <span>{t("tg.statCommands")} {st.stats?.commands ?? 0}</span>
          <span>{t("tg.statApprovals")} {st.stats?.callbacks ?? 0}</span>
          <span>{t("tg.statRejected")} {st.stats?.rejectedUnauth ?? 0}</span>
        </div>
      </section>

      {/* Bot token + Proxy + Portal URL */}
      <section class="tg-card">
        <h3 class="tg-title">{t("tg.botConnTitle")}</h3>
        <div class="tg-field">
          <label htmlFor="tg-token-input">{t("tg.botTokenLabel")}</label>
          <input
            id="tg-token-input"
            class="tg-input"
            type="password"
            autocomplete="off"
            value={tokenInput}
            placeholder={st.hasToken ? t("tg.tokenSavedPh", { mask: st.tokenMask }) : "123456789:AAH..."}
            onInput={(e) => setTokenInput(e.currentTarget.value)}
          />
          <p class="tg-hint">{t("tg.tokenHint")}</p>
        </div>
        <div class="tg-field">
          <label htmlFor="tg-proxy-input">{t("tg.proxyLabel")}</label>
          <input
            id="tg-proxy-input"
            class="tg-input"
            type="url"
            value={proxyInput}
            placeholder="http://127.0.0.1:8080"
            onInput={(e) => setProxyInput(e.currentTarget.value)}
          />
          <p class="tg-hint">{t("tg.proxyHint")}</p>
        </div>
        <div class="tg-field">
          <label htmlFor="tg-portal-input">{t("tg.portalUrlLabel")}</label>
          <input
            id="tg-portal-input"
            class="tg-input"
            type="url"
            value={portalInput}
            placeholder="https://portal.example.com/teleharness"
            onInput={(e) => setPortalInput(e.currentTarget.value)}
          />
        </div>
        <div class="tg-actions">
          <button class="btn-primary" type="button" disabled={saving} onClick={() => saveConfig()}>
            {saving ? t("tg.checking") : t("tg.saveVerify")}
          </button>
          {st.hasToken && (
            <button class="btn" type="button" disabled={saving} onClick={() => saveConfig({ verify: true })}>
              {t("tg.testConn")}
            </button>
          )}
        </div>
      </section>

      {/* Pairing & Allowed Chats */}
      <section class="tg-card">
        <div class="tg-head">
          <h3 class="tg-title">{t("tg.linkedChats")} ({st.allowedChats?.length ?? 0})</h3>
          <button class="btn" type="button" disabled={pairBusy || !st.hasToken} onClick={genPairCode}>
            {pairBusy ? t("tg.generating") : t("tg.genPairCode")}
          </button>
        </div>
        {st.pairCooldownUntil && st.pairCooldownUntil > now && (
          <div class="tg-banner is-err" role="alert">
            {t("tg.pairCooldown", { time: new Date(st.pairCooldownUntil).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) })}
          </div>
        )}
        {pairActive && (
          <div class="tg-pair-box" data-testid="tg-pair-box">
            <div>
              <div class="tg-pair-code">/pair {st.pairCode.code}</div>
              <div class="tg-pair-ttl">{t("tg.sendWithin")} {fmtCountdown(st.pairCode.expiresAt, now)}</div>
            </div>
            <button class="btn" type="button" onClick={copyPair}>{t("tg.copy")}</button>
          </div>
        )}
        {st.allowedChats?.length ? (
          <ul class="tg-chat-list">
            {st.allowedChats.map((c) => (
              <li class="tg-chat-row" key={c.chatId}>
                <div class="tg-chat-meta">
                  <span class="tg-chat-name">{c.username || c.firstName || t("tg.telegramUser")}</span>
                  <span class="tg-chat-id">chat_id: {c.chatId}</span>
                </div>
                <button class="btn" type="button" onClick={() => removeChat(c.chatId)}>{t("tg.unlink")}</button>
              </li>
            ))}
          </ul>
        ) : (
          <p class="tg-hint">{t("tg.noChatsHint")}</p>
        )}
        {st.allowedChats?.length > 0 && (
          <div class="tg-actions">
            <button class="btn" type="button" disabled={testBusy} onClick={sendTest}>
              {testBusy ? t("tg.sending") : t("tg.sendTest")}
            </button>
          </div>
        )}
      </section>

      {/* Event filters, Dangerous commands, Quiet hours */}
      <section class="tg-card">
        <h3 class="tg-title">{t("tg.eventsTitle")}</h3>
        {getFilterItems().map(([key, label, hint]) => (
          <div class="tg-toggle-row" key={key}>
            <div class="tg-toggle-label">
              <span class="tg-toggle-title" id={`tg-f-${key}`}>{label}</span>
              <span class="tg-hint">{hint}</span>
            </div>
            <button
              class="switch"
              type="button"
              role="switch"
              aria-labelledby={`tg-f-${key}`}
              aria-checked={st.filters?.[key] !== false ? "true" : "false"}
              disabled={saving}
              onClick={() => saveConfig({ filters: { ...st.filters, [key]: !(st.filters?.[key] !== false) } })}
            />
          </div>
        ))}
        <div class="tg-toggle-row">
          <div class="tg-toggle-label">
            <span class="tg-toggle-title" id="tg-danger-guard">{t("tg.dangerGuardTitle")}</span>
            <span class="tg-hint">{t("tg.dangerGuardHint")}</span>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="tg-danger-guard"
            aria-checked={st.blockDangerousApprove !== false ? "true" : "false"}
            disabled={saving}
            onClick={() => saveConfig({ blockDangerousApprove: !(st.blockDangerousApprove !== false) })}
          />
        </div>
        <div class="tg-toggle-row">
          <div class="tg-toggle-label">
            <span class="tg-toggle-title" id="tg-quiet-label">{t("tg.quietHoursTitle")}</span>
            <span class="tg-hint">{t("tg.quietHoursHint")}</span>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="tg-quiet-label"
            aria-checked={st.quietHours?.enabled ? "true" : "false"}
            disabled={saving}
            onClick={() =>
              saveConfig({
                quietHours: {
                  ...st.quietHours,
                  enabled: !st.quietHours?.enabled,
                  tz: st.quietHours?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || null,
                },
              })
            }
          />
        </div>
        {st.quietHours?.enabled && (
          <div class="tg-quiet-times">
            <span>{t("tg.from")}</span>
            <input
              type="time"
              value={st.quietHours.from || "23:00"}
              onChange={(e) => saveConfig({ quietHours: { ...st.quietHours, from: e.currentTarget.value } })}
            />
            <span>{t("tg.to")}</span>
            <input
              type="time"
              value={st.quietHours.to || "08:00"}
              onChange={(e) => saveConfig({ quietHours: { ...st.quietHours, to: e.currentTarget.value } })}
            />
          </div>
        )}
      </section>

      {/* Commands reference */}
      <section class="tg-card">
        <h3 class="tg-title">{t("tg.commandsTitle")}</h3>
        <div class="tg-cmd-list">
          {getCommands().map(([cmd, desc]) => (
            <div class="tg-cmd-item" key={cmd}>
              <div><code>{cmd}</code></div>
              <div class="tg-hint">{desc}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Security alerts */}
      {st.securityAlerts?.length > 0 && (
        <section class="tg-card">
          <h3 class="tg-title">{t("tg.securityLogTitle")}</h3>
          <ul class="tg-chat-list">
            {[...st.securityAlerts].reverse().slice(0, 5).map((a, i) => (
              <li class="tg-chat-row" key={`${a.at}-${i}`}>
                <div class="tg-chat-meta">
                  <span class="tg-chat-name">{a.text}</span>
                  <span class="tg-chat-id">{new Date(a.at).toLocaleString(locale())}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Emergency revoke */}
      <section class="tg-card tg-danger">
        <h3 class="tg-title">{t("tg.revokeTitle")}</h3>
        <p class="tg-hint">{t("tg.revokeHint")}</p>
        {!confirmRevoke ? (
          <button class="btn-danger tg-danger-btn" type="button" onClick={() => setConfirmRevoke(true)}>
            {t("tg.revokeBtn")}
          </button>
        ) : (
          <div class="tg-actions">
            <button class="btn-danger" type="button" onClick={emergencyRevoke}>{t("tg.revokeConfirm")}</button>
            <button class="btn" type="button" onClick={() => setConfirmRevoke(false)}>{t("tg.cancel")}</button>
          </div>
        )}
      </section>
    </div>
  );
}
