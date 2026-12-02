// FEAT-21.5: Systemd + Timers + Journald Lite UI внутри Настройки → Компьютер.
// Подвкладки: «Ресурсы» (в SettingsView), «Службы», «Таймеры», «Журнал».
// По умолчанию read-only; защищённые юниты (teleharness-web/teleharness-edge/sshd) всегда с щитом;
// кнопка «Разобрать с агентом» отправляет очищенный [REDACTED] хвост в новый чат.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "./systemd.css";
import { api } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { createAndOpen, send } from "../../lib/store.js";
import { Modal } from "./HomeView.jsx";

const MAX_DOM_LINES = 500;

export function fmtBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return null;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} ${t("systemd.unitGb")}`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} ${t("systemd.unitMb")}`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} ${t("systemd.unitKb")}`;
  return `${bytes} ${t("systemd.unitB")}`;
}

export function fmtDurationSec(sec) {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const abs = Math.abs(Math.round(sec));
  if (abs < 60) return t("systemd.durSec", { n: abs });
  const m = Math.floor(abs / 60);
  if (m < 60) return t("systemd.durMin", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("systemd.durHrMin", { h, m: m % 60 });
  const d = Math.floor(h / 24);
  return t("systemd.durDayHr", { d, h: h % 24 });
}

function getSubStates() {
  return {
    running: t("systemd.sub.running"),
    exited: t("systemd.sub.exited"),
    dead: t("systemd.sub.dead"),
    failed: t("systemd.sub.failed"),
    listening: t("systemd.sub.listening"),
    waiting: t("systemd.sub.waiting"),
    "auto-restart": t("systemd.sub.autoRestart"),
    start: t("systemd.sub.start"),
    "start-pre": t("systemd.sub.startPre"),
    "start-post": t("systemd.sub.start"),
    stop: t("systemd.sub.stop"),
    "stop-sigterm": t("systemd.sub.stop"),
    "stop-sigkill": t("systemd.sub.stopSigkill"),
    reload: t("systemd.sub.reload"),
  };
}

function fmtSubState(sub) {
  if (!sub) return "";
  return getSubStates()[String(sub).toLowerCase()] || sub;
}

function unitStatusView(u) {
  if (u.active === "failed") return { cls: "is-fail", icon: "✕", label: t("systemd.statusFailed") };
  if (u.active === "active") return { cls: "is-ok", icon: "●", label: u.sub === "exited" ? t("systemd.statusActive") : t("systemd.statusRunning") };
  if (u.active === "activating" || u.active === "reloading") return { cls: "is-idle", icon: "◐", label: t("systemd.statusStarting") };
  return { cls: "is-idle", icon: "○", label: t("systemd.statusStopped") };
}

function renderRedactedText(text) {
  const parts = String(text ?? "").split("[REDACTED]");
  if (parts.length === 1) return text;
  const out = [];
  parts.forEach((part, idx) => {
    if (part) out.push(part);
    if (idx < parts.length - 1) out.push(<span key={`r-${idx}`} class="sd-redacted">[REDACTED]</span>);
  });
  return out;
}

export function ComputerTabs({ active = "resources", failedCount = 0, onPick }) {
  const items = [
    { id: "resources", label: t("systemd.tabResources") },
    { id: "services", label: t("systemd.tabServices"), badge: failedCount > 0 ? failedCount : 0 },
    { id: "timers", label: t("systemd.tabTimers") },
    { id: "logs", label: t("systemd.tabLogs") },
  ];
  return (
    <div class="sd-tabs" role="tablist" aria-label={t("systemd.tabsAria")} data-feat="FEAT-21.5">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="tab"
          aria-selected={active === it.id ? "true" : "false"}
          class={"sd-tab" + (active === it.id ? " is-active" : "")}
          onClick={() => onPick(it.id)}
        >
          <span>{it.label}</span>
          {it.badge > 0 && (
            <span class="sd-tab-badge" aria-label={t("systemd.failedCountAria", { count: it.badge })}>
              {it.badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function ServicesTab({ onOpenLogs, onFailedCount }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const [confirmAct, setConfirmAct] = useState(null); // { unit, action }
  const [busyUnit, setBusyUnit] = useState(null);
  const [actFeedback, setActFeedback] = useState(null); // { kind, text, tail }

  const load = async (allFlag = showAll) => {
    setLoading(true);
    setError("");
    try {
      const r = await api.systemdUnits({ all: allFlag });
      setData(r);
      onFailedCount?.(r?.failedCount ?? 0);
    } catch (err) {
      setError(err?.message || t("systemd.errLoadServices"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(showAll);
  }, [showAll]);

  const runAction = async () => {
    if (!confirmAct) return;
    const { unit, action } = confirmAct;
    setConfirmAct(null);
    setBusyUnit(unit);
    setActFeedback(null);
    try {
      await api.systemdAction(unit, action);
      setActFeedback({ kind: "ok", text: t("systemd.cmdDone", { action, unit }) });
      await load(showAll);
    } catch (err) {
      setActFeedback({
        kind: "err",
        text: err?.message || t("systemd.cmdErr", { action, unit }),
        tail: Array.isArray(err?.body?.tail) ? err.body.tail : [],
      });
    } finally {
      setBusyUnit(null);
    }
  };

  const q = query.trim().toLowerCase();
  const filterList = (arr) =>
    !q ? arr : arr.filter((u) => u.unit.toLowerCase().includes(q) || (u.description || "").toLowerCase().includes(q));

  const stack = filterList(data?.stack ?? []);
  const failed = data?.failed ?? [];
  const otherAll = filterList((data?.allUnits ?? []).filter((u) => !u.isStack));

  const renderUnitCard = (u) => {
    const st = unitStatusView(u);
    const mem = fmtBytes(u.memoryBytes);
    return (
      <li key={u.unit} class={"sd-card" + (u.active === "failed" ? " is-failed" : "")}>
        <div class="sd-card-top">
          <div class="sd-unit-info">
            <div class="sd-unit-name">{u.unit}</div>
            {u.description && <div class="sd-unit-desc">{u.description}</div>}
          </div>
          <span class={"sd-status " + st.cls}>
            <span aria-hidden="true">{st.icon}</span>
            <span>{st.label}</span>
          </span>
        </div>
        <div class="sd-meta">
          {u.uptimeS != null && <span>{t("systemd.uptime")} {fmtDurationSec(u.uptimeS)}</span>}
          {mem && <span>{t("systemd.memory")} {mem}</span>}
          {u.restarts > 0 && <span>{t("systemd.restarts")} {u.restarts}</span>}
          {u.sub && <span title={u.sub}>{t("systemd.state")} {fmtSubState(u.sub)}</span>}
        </div>
        {u.selfProtected && (
          <div class="sd-shield" data-self-protected="1">
            <span aria-hidden="true">🛡</span>
            <span>{t("systemd.selfProtected")}</span>
          </div>
        )}
        <div class="sd-actions">
          <button type="button" class="sd-btn" onClick={() => onOpenLogs(u.unit)}>
            {t("systemd.tabLogs")}
          </button>
          {u.canManage && !u.selfProtected && (
            <>
              <button
                type="button"
                class="sd-btn"
                disabled={busyUnit === u.unit}
                onClick={() => setConfirmAct({ unit: u.unit, action: "restart" })}
              >
                {busyUnit === u.unit ? t("systemd.running") : t("systemd.restart")}
              </button>
              {u.active === "active" ? (
                <button
                  type="button"
                  class="sd-btn is-danger"
                  disabled={busyUnit === u.unit}
                  onClick={() => setConfirmAct({ unit: u.unit, action: "stop" })}
                >
                  {t("systemd.stop")}
                </button>
              ) : (
                <button
                  type="button"
                  class="sd-btn is-primary"
                  disabled={busyUnit === u.unit}
                  onClick={() => setConfirmAct({ unit: u.unit, action: "start" })}
                >
                  {t("systemd.start")}
                </button>
              )}
            </>
          )}
        </div>
      </li>
    );
  };

  if (loading && !data) return <div class="sd-empty" role="status">{t("systemd.loadingServices")}</div>;
  if (error) {
    return (
      <div class="sd-banner is-danger" role="alert">
        <div class="sd-banner-title">{t("systemd.errLoadServicesTitle")}</div>
        <p class="sd-banner-text">{error}</p>
        <div class="sd-actions">
          <button type="button" class="sd-btn" onClick={() => load(showAll)}>{t("systemd.retry")}</button>
        </div>
      </div>
    );
  }

  return (
    <div class="sd-wrap">
      <div class="sd-toolbar">
        <span
          class="sd-mode-pill"
          data-read-only={data?.readOnly ? "1" : "0"}
          title={
            data?.readOnly
              ? t("systemd.readOnlyHint")
              : t("systemd.allowlistHint")
          }
        >
          {data?.readOnly
            ? t("systemd.readOnlyMode")
            : t("systemd.manageAllowed", { count: data?.allowlist?.length ?? 0 })}
        </span>
        <button type="button" class="sd-btn" onClick={() => load(showAll)} disabled={loading}>
          {loading ? t("systemd.refreshing") : t("systemd.refresh")}
        </button>
      </div>

      {actFeedback && (
        <div class={"sd-banner " + (actFeedback.kind === "err" ? "is-danger" : "")} role="status">
          <div class="sd-banner-title">{actFeedback.kind === "err" ? t("systemd.cmdErrTitle") : t("systemd.doneTitle")}</div>
          <p class="sd-banner-text">{actFeedback.text}</p>
          {actFeedback.tail?.length > 0 && (
            <div class="sd-log-box is-wrap">
              {actFeedback.tail.map((l, i) => (
                <div key={i} class={"sd-log-line is-" + (l.level || "info")}>
                  {renderRedactedText(l.text)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {failed.length > 0 && (
        <div class="sd-banner is-danger" role="alert" data-failed-banner="1">
          <div class="sd-banner-head">
            <span class="sd-banner-title">{t("systemd.failedUnits", { count: failed.length })}</span>
          </div>
          <ul class="sd-list">
            {failed.map((u) => (
              <li key={u.unit} class="sd-card is-failed">
                <div class="sd-card-top">
                  <div class="sd-unit-info">
                    <div class="sd-unit-name">{u.unit}</div>
                    {u.description && <div class="sd-unit-desc">{u.description}</div>}
                  </div>
                  <button type="button" class="sd-btn" onClick={() => onOpenLogs(u.unit)}>
                    {t("systemd.tabLogs")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div class="sd-controls">
        <input
          class="sd-input"
          type="search"
          placeholder={t("systemd.searchPh")}
          aria-label={t("systemd.searchAria")}
          value={query}
          onInput={(e) => setQuery((e.target ?? e.currentTarget)?.value ?? "")}
        />
        <button
          type="button"
          class={"sd-pill" + (showAll ? " is-active" : "")}
          aria-pressed={showAll ? "true" : "false"}
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? t("systemd.allServicesChecked") : t("systemd.showAllServices")}
        </button>
      </div>

      <div class="sd-group-title">{t("systemd.stackGroup", { count: stack.length })}</div>
      {stack.length === 0 ? (
        <div class="sd-empty">{t("systemd.stackEmpty")}</div>
      ) : (
        <ul class="sd-list">{stack.map(renderUnitCard)}</ul>
      )}

      {showAll && (
        <>
          <div class="sd-group-title">{t("systemd.systemGroup", { count: otherAll.length })}</div>
          {otherAll.length === 0 ? (
            <div class="sd-empty">{t("systemd.systemEmpty")}</div>
          ) : (
            <ul class="sd-list">{otherAll.map(renderUnitCard)}</ul>
          )}
        </>
      )}

      {confirmAct && (
        <Modal title={t("systemd.confirmTitle")} onClose={() => setConfirmAct(null)}>
          <p class="sd-banner-text">
            {t("systemd.confirmRunPrefix")}<b>{confirmAct.action}</b>{t("systemd.confirmForUnit")}<code>{confirmAct.unit}</code>?
          </p>
          <div class="sd-actions" style="margin-top: 12px; justify-content: flex-end">
            <button type="button" class="sd-btn" onClick={() => setConfirmAct(null)}>{t("systemd.cancel")}</button>
            <button type="button" class="sd-btn is-primary" onClick={runAction}>{t("systemd.confirm")}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function TimersTab({ onOpenLogs }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [onlyStack, setOnlyStack] = useState(false);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api.systemdTimers());
    } catch (err) {
      setError(err?.message || t("systemd.errLoadTimers"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading && !data) return <div class="sd-empty" role="status">{t("systemd.loadingTimers")}</div>;
  if (error) {
    return (
      <div class="sd-banner is-danger" role="alert">
        <div class="sd-banner-title">{t("systemd.errLoadTimers")}</div>
        <p class="sd-banner-text">{error}</p>
        <div class="sd-actions">
          <button type="button" class="sd-btn" onClick={load}>{t("systemd.retry")}</button>
        </div>
      </div>
    );
  }

  const all = data?.timers ?? [];
  const list = onlyStack ? all.filter((tm) => tm.isStack) : all;

  return (
    <div class="sd-wrap">
      <div class="sd-toolbar">
        <button
          type="button"
          class={"sd-pill" + (onlyStack ? " is-active" : "")}
          aria-pressed={onlyStack ? "true" : "false"}
          onClick={() => setOnlyStack((v) => !v)}
        >
          {onlyStack ? t("systemd.onlyStackChecked") : t("systemd.onlyStack")}
        </button>
        <button type="button" class="sd-btn" onClick={load} disabled={loading}>
          {loading ? t("systemd.refreshing") : t("systemd.refresh")}
        </button>
      </div>

      {list.length === 0 ? (
        <div class="sd-empty">{t("systemd.noTimers")}</div>
      ) : (
        <ul class="sd-list">
          {list.map((tm) => (
            <li key={tm.unit} class={"sd-card" + (tm.lastFailed ? " is-failed" : "")}>
              <div class="sd-card-top">
                <div class="sd-unit-info">
                  <div class="sd-unit-name">
                    {tm.unit}
                    {tm.isStack && <span class="sd-tag-stack">Teleharness</span>}
                  </div>
                  {tm.description && <div class="sd-unit-desc">{tm.description}</div>}
                </div>
                <span class={"sd-status " + (tm.lastFailed ? "is-fail" : "is-ok")}>
                  <span aria-hidden="true">{tm.lastFailed ? "✕" : "✓"}</span>
                  <span>{tm.lastFailed ? t("systemd.timerErr") : t("systemd.timerOk")}</span>
                </span>
              </div>
              <div class="sd-meta">
                <span>{t("systemd.lastRun")} {tm.lastAgoS != null ? t("systemd.ago", { dur: fmtDurationSec(tm.lastAgoS) }) : "—"}</span>
                <span>{t("systemd.nextRun")} {tm.nextInS != null ? (tm.nextInS <= 0 ? t("systemd.now") : t("systemd.inDur", { dur: fmtDurationSec(tm.nextInS) })) : "—"}</span>
                {tm.activates && <span>{t("systemd.serviceLabel")} {tm.activates}</span>}
              </div>
              {tm.activates && (
                <div class="sd-actions">
                  <button type="button" class="sd-btn" onClick={() => onOpenLogs(tm.activates)}>
                    {t("systemd.serviceLogs")}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LogsTab({ initialUnit = "" }) {
  const [unitOptions, setUnitOptions] = useState([]);
  const [unit, setUnit] = useState(initialUnit || "teleharness-web.service");
  const [since, setSince] = useState("1h");
  const [priority, setPriority] = useState("all");
  const [query, setQuery] = useState("");
  const [wrap, setWrap] = useState(true);

  const [lines, setLines] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [accessDeniedCmd, setAccessDeniedCmd] = useState("");
  const [copied, setCopied] = useState("");

  const [live, setLive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [dropped, setDropped] = useState(0);
  const [diagnosing, setDiagnosing] = useState(false);

  const esRef = useRef(null);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  useEffect(() => {
    if (initialUnit) setUnit(initialUnit);
  }, [initialUnit]);

  useEffect(() => {
    api.systemdUnits({ all: false }).then((r) => {
      const names = [];
      for (const u of [...(r?.failed ?? []), ...(r?.stack ?? [])]) {
        if (u?.unit && !names.includes(u.unit)) names.push(u.unit);
      }
      if (initialUnit && !names.includes(initialUnit)) names.unshift(initialUnit);
      if (names.length === 0) names.push("teleharness-web.service", "teleharness-opencode.service", "teleharness-edge.service");
      setUnitOptions(names);
      if (!initialUnit && names.length && !names.includes(unit)) setUnit(names[0]);
    }).catch(() => {
      setUnitOptions(["teleharness-web.service", "teleharness-opencode.service", "teleharness-edge.service"]);
    });
  }, []);

  const stopLive = () => {
    if (esRef.current) {
      try {
        esRef.current.close();
      } catch {}
      esRef.current = null;
    }
    setLive(false);
    setPaused(false);
  };

  useEffect(() => () => stopLive(), []);

  const loadSnapshot = async (u = unit, s = since, p = priority, q = query) => {
    if (!u) return;
    stopLive();
    setLoading(true);
    setError("");
    setAccessDeniedCmd("");
    setDropped(0);
    try {
      const r = await api.systemdJournal({ unit: u, since: s, priority: p, lines: 200, q });
      if (r?.journalAccess === "denied") {
        setAccessDeniedCmd(r.hintCmd || "sudo usermod -aG systemd-journal teleharness");
        setLines([]);
      } else {
        setLines(Array.isArray(r?.lines) ? r.lines : []);
      }
    } catch (err) {
      setError(err?.message || t("systemd.errReadJournal"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSnapshot(unit, since, priority, query);
  }, [unit, since, priority]);

  const startLive = () => {
    if (!unit || typeof EventSource === "undefined") return;
    stopLive();
    setError("");
    setAccessDeniedCmd("");
    setDropped(0);
    setLines([]);
    const es = new EventSource(api.systemdJournalStreamUrl({ unit, priority }), { withCredentials: true });
    esRef.current = es;
    setLive(true);
    setPaused(false);

    es.addEventListener("lines", (ev) => {
      try {
        const payload = JSON.parse(ev.data || "{}");
        if (payload.dropped) setDropped((d) => d + Number(payload.dropped));
        if (pausedRef.current) {
          setDropped((d) => d + (payload.lines?.length ?? 0));
          return;
        }
        if (Array.isArray(payload.lines) && payload.lines.length) {
          setLines((prev) => {
            const next = prev.concat(payload.lines);
            return next.length > MAX_DOM_LINES ? next.slice(next.length - MAX_DOM_LINES) : next;
          });
        }
      } catch {}
    });

    es.addEventListener("access_denied", (ev) => {
      try {
        const payload = JSON.parse(ev.data || "{}");
        setAccessDeniedCmd(payload.hintCmd || "sudo usermod -aG systemd-journal teleharness");
      } catch {
        setAccessDeniedCmd("sudo usermod -aG systemd-journal teleharness");
      }
      stopLive();
    });

    es.addEventListener("timeout", () => {
      stopLive();
    });

    es.onerror = () => {
      setError(t("systemd.streamInterrupted"));
      stopLive();
    };
  };

  const copyText = async (text, tag) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(tag);
      setTimeout(() => setCopied(""), 2000);
    } catch {}
  };

  const diagnoseWithAgent = async () => {
    if (diagnosing) return;
    setDiagnosing(true);
    try {
      const tail = lines.slice(-60).map((l) => l.text).join("\n");
      const prompt = [
        t("systemd.diagHeader", { unit, since, priority }),
        tail
          ? t("systemd.diagTail", { tail })
          : t("systemd.diagEmpty"),
        t("systemd.diagFooter"),
      ].join("");
      const session = await createAndOpen();
      if (session?.id) {
        await send({ text: prompt, sessionId: session.id });
      }
    } catch (err) {
      setError(err?.message || t("systemd.errCreateChat"));
    } finally {
      setDiagnosing(false);
    }
  };

  const visibleLines = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) => String(l.text || "").toLowerCase().includes(q));
  }, [lines, query]);

  return (
    <div class="sd-wrap">
      <div class="sd-controls">
        <select
          class="sd-select"
          aria-label={t("systemd.serviceForLogAria")}
          value={unit}
          onChange={(e) => setUnit((e.target ?? e.currentTarget)?.value ?? unit)}
        >
          {!unitOptions.includes(unit) && <option value={unit}>{unit}</option>}
          {unitOptions.map((u) => (
            <option key={u} value={u}>{u}</option>
          ))}
        </select>
        <select
          class="sd-select"
          style="flex: 0 1 130px"
          aria-label={t("systemd.timeWindowAria")}
          value={since}
          disabled={live}
          onChange={(e) => setSince((e.target ?? e.currentTarget)?.value ?? "1h")}
        >
          <option value="15m">{t("systemd.win15m")}</option>
          <option value="1h">{t("systemd.win1h")}</option>
          <option value="6h">{t("systemd.win6h")}</option>
          <option value="24h">{t("systemd.win24h")}</option>
          <option value="7d">{t("systemd.win7d")}</option>
        </select>
      </div>

      <div class="sd-controls">
        <div class="sd-pills" role="group" aria-label={t("systemd.logLevelAria")}>
          {[
            { id: "all", label: t("systemd.levelAll") },
            { id: "warn", label: t("systemd.levelWarn") },
            { id: "err", label: t("systemd.levelErr") },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              class={"sd-pill" + (priority === p.id ? " is-active" : "")}
              aria-pressed={priority === p.id ? "true" : "false"}
              onClick={() => setPriority(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <input
          class="sd-input"
          type="search"
          placeholder={t("systemd.filterTextPh")}
          aria-label={t("systemd.filterTextAria")}
          value={query}
          onInput={(e) => setQuery((e.target ?? e.currentTarget)?.value ?? "")}
        />
      </div>

      <div class="sd-actions">
        {!live ? (
          <button type="button" class="sd-btn" onClick={startLive}>
            {t("systemd.liveStream")}
          </button>
        ) : (
          <>
            <button
              type="button"
              class={"sd-btn " + (paused ? "" : "is-live")}
              onClick={() => setPaused((v) => !v)}
            >
              {paused ? t("systemd.resume") : t("systemd.pause")}
            </button>
            <button type="button" class="sd-btn is-danger" onClick={stopLive}>
              {t("systemd.stop")}
            </button>
          </>
        )}
        <button type="button" class="sd-btn" onClick={() => loadSnapshot(unit, since, priority, query)} disabled={loading}>
          {t("systemd.refresh")}
        </button>
        <button
          type="button"
          class={"sd-pill" + (wrap ? " is-active" : "")}
          aria-pressed={wrap ? "true" : "false"}
          onClick={() => setWrap((v) => !v)}
        >
          {t("systemd.wrapLines")}
        </button>
        <button
          type="button"
          class="sd-btn"
          disabled={visibleLines.length === 0}
          onClick={() => copyText(visibleLines.map((l) => l.text).join("\n"), "log")}
        >
          {copied === "log" ? t("systemd.copied") : t("systemd.copy")}
        </button>
        <button
          type="button"
          class={"sd-btn" + (accessDeniedCmd ? "" : " is-primary")}
          disabled={diagnosing}
          onClick={diagnoseWithAgent}
        >
          {diagnosing ? t("systemd.openingChat") : t("systemd.diagnose")}
        </button>
      </div>

      {dropped > 0 && (
        <div class="sd-mode-pill" role="status">
          {t("systemd.droppedLines", { count: dropped })}
        </div>
      )}

      {accessDeniedCmd && (
        <div class="sd-banner is-warn" role="alert" data-journal-denied="1">
          <div class="sd-banner-title">{t("systemd.noJournalPermTitle")}</div>
          <p class="sd-banner-text">
            {t("systemd.noJournalPermPrefix")}<code>systemd-journal</code>{t("systemd.noJournalPermSuffix")}
          </p>
          <div class="sd-code-row">
            <code class="sd-cmd">{accessDeniedCmd}</code>
            <button type="button" class="sd-btn" onClick={() => copyText(accessDeniedCmd, "cmd")}>
              {copied === "cmd" ? t("systemd.copied") : t("systemd.copyCmd")}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div class="sd-banner is-danger" role="alert">
          <div class="sd-banner-title">{t("systemd.journalErrTitle")}</div>
          <p class="sd-banner-text">{error}</p>
        </div>
      )}

      {loading && visibleLines.length === 0 ? (
        <div class="sd-empty" role="status">{t("systemd.loadingJournal")}</div>
      ) : visibleLines.length === 0 && !accessDeniedCmd ? (
        <div class="sd-empty">{t("systemd.noJournalEntries")}</div>
      ) : visibleLines.length > 0 ? (
        <div class={"sd-log-box" + (wrap ? " is-wrap" : "")} role="log" aria-label={t("systemd.journalAria", { unit })}>
          {visibleLines.map((l, idx) => (
            <div key={idx} class={"sd-log-line is-" + (l.level || "info")}>
              {renderRedactedText(l.text)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function SystemdSection({ tab = "services", initialUnit = "", onOpenLogs, onFailedCount }) {
  if (tab === "timers") return <TimersTab onOpenLogs={onOpenLogs} />;
  if (tab === "logs") return <LogsTab initialUnit={initialUnit} />;
  return <ServicesTab onOpenLogs={onOpenLogs} onFailedCount={onFailedCount} />;
}
