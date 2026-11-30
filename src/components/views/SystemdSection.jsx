// FEAT-21.5: Systemd + Timers + Journald Lite UI внутри Настройки → Компьютер.
// Подвкладки: «Ресурсы» (в SettingsView), «Службы», «Таймеры», «Журнал».
// По умолчанию read-only; защищённые юниты (teleharness-web/teleharness-edge/sshd) всегда с щитом;
// кнопка «Разобрать с агентом» отправляет очищенный [REDACTED] хвост в новый чат.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "./systemd.css";
import { api } from "../../lib/api.js";
import { L } from "../../lib/i18n.js";
import { createAndOpen, send } from "../../lib/store.js";
import { Modal } from "./HomeView.jsx";

const MAX_DOM_LINES = 500;

export function fmtBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return null;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} ${L("GB", "ГБ")}`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} ${L("MB", "МБ")}`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} ${L("KB", "КБ")}`;
  return `${bytes} ${L("B", "Б")}`;
}

export function fmtDurationSec(sec) {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const abs = Math.abs(Math.round(sec));
  if (abs < 60) return `${abs} ${L("s", "с")}`;
  const m = Math.floor(abs / 60);
  if (m < 60) return `${m} ${L("min", "мин")}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ${L("h", "ч")} ${m % 60} ${L("min", "мин")}`;
  const d = Math.floor(h / 24);
  return `${d} ${L("d", "дн.")} ${h % 24} ${L("h", "ч")}`;
}

function getSubStates() {
  return {
    running: L("running", "работает"),
    exited: L("exited", "завершена"),
    dead: L("stopped", "остановлена"),
    failed: L("failed", "сбой"),
    listening: L("listening", "ожидает подключений"),
    waiting: L("waiting", "ожидание"),
    "auto-restart": L("restarting", "перезапуск"),
    start: L("starting", "запуск"),
    "start-pre": L("preparing to start", "подготовка к запуску"),
    "start-post": L("starting", "запуск"),
    stop: L("stopping", "остановка"),
    "stop-sigterm": L("stopping", "остановка"),
    "stop-sigkill": L("force stopping", "принудительная остановка"),
    reload: L("reloading", "перезагрузка"),
  };
}

function fmtSubState(sub) {
  if (!sub) return "";
  return getSubStates()[String(sub).toLowerCase()] || sub;
}

function unitStatusView(u) {
  if (u.active === "failed") return { cls: "is-fail", icon: "✕", label: L("Failed", "Упала") };
  if (u.active === "active") return { cls: "is-ok", icon: "●", label: u.sub === "exited" ? L("Active", "Активна") : L("Running", "Работает") };
  if (u.active === "activating" || u.active === "reloading") return { cls: "is-idle", icon: "◐", label: L("Starting", "Запускается") };
  return { cls: "is-idle", icon: "○", label: L("Stopped", "Остановлена") };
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
    { id: "resources", label: L("Resources", "Ресурсы") },
    { id: "services", label: L("Services", "Службы"), badge: failedCount > 0 ? failedCount : 0 },
    { id: "timers", label: L("Timers", "Таймеры") },
    { id: "logs", label: L("Logs", "Журнал") },
  ];
  return (
    <div class="sd-tabs" role="tablist" aria-label={L("Computer sections", "Разделы компьютера")} data-feat="FEAT-21.5">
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
            <span class="sd-tab-badge" aria-label={L(`Failed services: ${it.badge}`, `Упавших служб: ${it.badge}`)}>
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
      setError(err?.message || L("Failed to load services list", "Не удалось загрузить список служб"));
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
      setActFeedback({ kind: "ok", text: L(`Command ${action} completed for ${unit}.`, `Команда ${action} для ${unit} выполнена.`) });
      await load(showAll);
    } catch (err) {
      setActFeedback({
        kind: "err",
        text: err?.message || L(`Failed to ${action} ${unit}`, `Ошибка ${action} для ${unit}`),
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
          {u.uptimeS != null && <span>{L("Uptime:", "Аптайм:")} {fmtDurationSec(u.uptimeS)}</span>}
          {mem && <span>{L("Memory:", "Память:")} {mem}</span>}
          {u.restarts > 0 && <span>{L("Restarts:", "Рестартов:")} {u.restarts}</span>}
          {u.sub && <span title={u.sub}>{L("State:", "Состояние:")} {fmtSubState(u.sub)}</span>}
        </div>
        {u.selfProtected && (
          <div class="sd-shield" data-self-protected="1">
            <span aria-hidden="true">🛡</span>
            <span>{L("Protected against session disconnect — restart runs via deferred deploy", "Защищено от обрыва сессии — перезапуск выполняется отложенным деплоем")}</span>
          </div>
        )}
        <div class="sd-actions">
          <button type="button" class="sd-btn" onClick={() => onOpenLogs(u.unit)}>
            {L("Logs", "Журнал")}
          </button>
          {u.canManage && !u.selfProtected && (
            <>
              <button
                type="button"
                class="sd-btn"
                disabled={busyUnit === u.unit}
                onClick={() => setConfirmAct({ unit: u.unit, action: "restart" })}
              >
                {busyUnit === u.unit ? L("Running…", "Выполняется…") : L("Restart", "Перезапустить")}
              </button>
              {u.active === "active" ? (
                <button
                  type="button"
                  class="sd-btn is-danger"
                  disabled={busyUnit === u.unit}
                  onClick={() => setConfirmAct({ unit: u.unit, action: "stop" })}
                >
                  {L("Stop", "Остановить")}
                </button>
              ) : (
                <button
                  type="button"
                  class="sd-btn is-primary"
                  disabled={busyUnit === u.unit}
                  onClick={() => setConfirmAct({ unit: u.unit, action: "start" })}
                >
                  {L("Start", "Запустить")}
                </button>
              )}
            </>
          )}
        </div>
      </li>
    );
  };

  if (loading && !data) return <div class="sd-empty" role="status">{L("Loading systemd services…", "Загрузка служб systemd…")}</div>;
  if (error) {
    return (
      <div class="sd-banner is-danger" role="alert">
        <div class="sd-banner-title">{L("Failed to load services", "Не удалось загрузить службы")}</div>
        <p class="sd-banner-text">{error}</p>
        <div class="sd-actions">
          <button type="button" class="sd-btn" onClick={() => load(showAll)}>{L("Retry", "Повторить")}</button>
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
              ? L("Start, stop, and restart are disabled by default. To enable, set TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST on the server.", "Запуск, остановка и перезапуск отключены по умолчанию. Для включения задайте TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST на сервере.")
              : L("Actions are allowed only for units in TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST.", "Действия разрешены только для юнитов из TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST.")
          }
        >
          {data?.readOnly
            ? L("Read-only mode", "Режим только чтения")
            : L(`Management allowed (${data?.allowlist?.length ?? 0})`, `Управление разрешено (${data?.allowlist?.length ?? 0})`)}
        </span>
        <button type="button" class="sd-btn" onClick={() => load(showAll)} disabled={loading}>
          {loading ? L("Refreshing…", "Обновляем…") : L("Refresh", "Обновить")}
        </button>
      </div>

      {actFeedback && (
        <div class={"sd-banner " + (actFeedback.kind === "err" ? "is-danger" : "")} role="status">
          <div class="sd-banner-title">{actFeedback.kind === "err" ? L("Command error", "Ошибка команды") : L("Done", "Готово")}</div>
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
            <span class="sd-banner-title">{L(`Failed units (${failed.length})`, `Упавшие юниты (${failed.length})`)}</span>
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
                    {L("Logs", "Журнал")}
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
          placeholder={L("Search service…", "Поиск службы…")}
          aria-label={L("Search service", "Поиск службы")}
          value={query}
          onInput={(e) => setQuery((e.target ?? e.currentTarget)?.value ?? "")}
        />
        <button
          type="button"
          class={"sd-pill" + (showAll ? " is-active" : "")}
          aria-pressed={showAll ? "true" : "false"}
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? L("All services ✓", "Все службы ✓") : L("Show all services", "Показать все службы")}
        </button>
      </div>

      <div class="sd-group-title">{L(`Teleharness stack (${stack.length})`, `Стек Teleharness (${stack.length})`)}</div>
      {stack.length === 0 ? (
        <div class="sd-empty">{L("No stack services match the filter.", "Службы стека не найдены по фильтру.")}</div>
      ) : (
        <ul class="sd-list">{stack.map(renderUnitCard)}</ul>
      )}

      {showAll && (
        <>
          <div class="sd-group-title">{L(`System services (${otherAll.length})`, `Системные службы (${otherAll.length})`)}</div>
          {otherAll.length === 0 ? (
            <div class="sd-empty">{L("No other services match the filter.", "Других служб по фильтру не найдено.")}</div>
          ) : (
            <ul class="sd-list">{otherAll.map(renderUnitCard)}</ul>
          )}
        </>
      )}

      {confirmAct && (
        <Modal title={L("Confirm action", "Подтверждение действия")} onClose={() => setConfirmAct(null)}>
          <p class="sd-banner-text">
            {L("Run ", "Выполнить ")}<b>{confirmAct.action}</b>{L(" for unit ", " для юнита ")}<code>{confirmAct.unit}</code>?
          </p>
          <div class="sd-actions" style="margin-top: 12px; justify-content: flex-end">
            <button type="button" class="sd-btn" onClick={() => setConfirmAct(null)}>{L("Cancel", "Отмена")}</button>
            <button type="button" class="sd-btn is-primary" onClick={runAction}>{L("Confirm", "Подтвердить")}</button>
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
      setError(err?.message || L("Failed to load timers", "Не удалось загрузить таймеры"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading && !data) return <div class="sd-empty" role="status">{L("Loading systemd timers…", "Загрузка таймеров systemd…")}</div>;
  if (error) {
    return (
      <div class="sd-banner is-danger" role="alert">
        <div class="sd-banner-title">{L("Failed to load timers", "Не удалось загрузить таймеры")}</div>
        <p class="sd-banner-text">{error}</p>
        <div class="sd-actions">
          <button type="button" class="sd-btn" onClick={load}>{L("Retry", "Повторить")}</button>
        </div>
      </div>
    );
  }

  const all = data?.timers ?? [];
  const list = onlyStack ? all.filter((t) => t.isStack) : all;

  return (
    <div class="sd-wrap">
      <div class="sd-toolbar">
        <button
          type="button"
          class={"sd-pill" + (onlyStack ? " is-active" : "")}
          aria-pressed={onlyStack ? "true" : "false"}
          onClick={() => setOnlyStack((v) => !v)}
        >
          {onlyStack ? L("Teleharness only ✓", "Только Teleharness ✓") : L("Teleharness only", "Только Teleharness")}
        </button>
        <button type="button" class="sd-btn" onClick={load} disabled={loading}>
          {loading ? L("Refreshing…", "Обновляем…") : L("Refresh", "Обновить")}
        </button>
      </div>

      {list.length === 0 ? (
        <div class="sd-empty">{L("No active timers found.", "Активных таймеров не найдено.")}</div>
      ) : (
        <ul class="sd-list">
          {list.map((t) => (
            <li key={t.unit} class={"sd-card" + (t.lastFailed ? " is-failed" : "")}>
              <div class="sd-card-top">
                <div class="sd-unit-info">
                  <div class="sd-unit-name">
                    {t.unit}
                    {t.isStack && <span class="sd-tag-stack">Teleharness</span>}
                  </div>
                  {t.description && <div class="sd-unit-desc">{t.description}</div>}
                </div>
                <span class={"sd-status " + (t.lastFailed ? "is-fail" : "is-ok")}>
                  <span aria-hidden="true">{t.lastFailed ? "✕" : "✓"}</span>
                  <span>{t.lastFailed ? L("Error", "Ошибка") : L("Succeeded", "Успешно")}</span>
                </span>
              </div>
              <div class="sd-meta">
                <span>{L("Last run:", "Последний запуск:")} {t.lastAgoS != null ? L(`${fmtDurationSec(t.lastAgoS)} ago`, `${fmtDurationSec(t.lastAgoS)} назад`) : "—"}</span>
                <span>{L("Next:", "Следующий:")} {t.nextInS != null ? (t.nextInS <= 0 ? L("now", "сейчас") : L(`in ${fmtDurationSec(t.nextInS)}`, `через ${fmtDurationSec(t.nextInS)}`)) : "—"}</span>
                {t.activates && <span>{L("Service:", "Служба:")} {t.activates}</span>}
              </div>
              {t.activates && (
                <div class="sd-actions">
                  <button type="button" class="sd-btn" onClick={() => onOpenLogs(t.activates)}>
                    {L("Service logs", "Журнал службы")}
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
      setError(err?.message || L("Failed to read journal", "Не удалось прочитать журнал"));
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
      setError(L("Live stream interrupted (check permissions or stream limit).", "Живой поток прерван (проверьте права или лимит стримов)."));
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
        L(
          `Help diagnose the systemd service journal for \`${unit}\` (window: ${since}, filter: ${priority}).`,
          `Помоги разобрать журнал systemd-службы \`${unit}\` (окно: ${since}, фильтр: ${priority}).`
        ),
        tail
          ? L(
              `\nRecent lines (secrets redacted):\n\`\`\`\n${tail}\n\`\`\``,
              `\nПоследние строки (секреты отредактированы):\n\`\`\`\n${tail}\n\`\`\``
            )
          : L(
              "\nNo journal lines found (or no access to systemd-journal). Check the service status and explain the cause.",
              "\nСтрок в журнале не найдено (или нет доступа к systemd-journal). Проверь состояние службы и подскажи причину."
            ),
        L(
          "\nIdentify the root cause and suggest safe remediation steps.",
          "\nОпредели первопричину и предложи безопасные шаги исправления."
        ),
      ].join("");
      const session = await createAndOpen();
      if (session?.id) {
        await send({ text: prompt, sessionId: session.id });
      }
    } catch (err) {
      setError(err?.message || L("Failed to create agent chat", "Не удалось создать чат с агентом"));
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
          aria-label={L("Service for journal", "Служба для журнала")}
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
          aria-label={L("Time window", "Окно времени")}
          value={since}
          disabled={live}
          onChange={(e) => setSince((e.target ?? e.currentTarget)?.value ?? "1h")}
        >
          <option value="15m">{L("15 min", "15 мин")}</option>
          <option value="1h">{L("1 hour", "1 час")}</option>
          <option value="6h">{L("6 hours", "6 часов")}</option>
          <option value="24h">{L("24 hours", "24 часа")}</option>
          <option value="7d">{L("7 days", "7 дней")}</option>
        </select>
      </div>

      <div class="sd-controls">
        <div class="sd-pills" role="group" aria-label={L("Journal level", "Уровень журнала")}>
          {[
            { id: "all", label: L("All", "Все") },
            { id: "warn", label: L("Warn+", "Предупр.+") },
            { id: "err", label: L("Errors", "Ошибки") },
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
          placeholder={L("Filter by text…", "Фильтр по тексту…")}
          aria-label={L("Filter journal text", "Фильтр по тексту журнала")}
          value={query}
          onInput={(e) => setQuery((e.target ?? e.currentTarget)?.value ?? "")}
        />
      </div>

      <div class="sd-actions">
        {!live ? (
          <button type="button" class="sd-btn" onClick={startLive}>
            {L("● Live stream", "● Живой поток")}
          </button>
        ) : (
          <>
            <button
              type="button"
              class={"sd-btn " + (paused ? "" : "is-live")}
              onClick={() => setPaused((v) => !v)}
            >
              {paused ? L("Resume", "Продолжить") : L("Pause", "Пауза")}
            </button>
            <button type="button" class="sd-btn is-danger" onClick={stopLive}>
              {L("Stop", "Остановить")}
            </button>
          </>
        )}
        <button type="button" class="sd-btn" onClick={() => loadSnapshot(unit, since, priority, query)} disabled={loading}>
          {L("Refresh", "Обновить")}
        </button>
        <button
          type="button"
          class={"sd-pill" + (wrap ? " is-active" : "")}
          aria-pressed={wrap ? "true" : "false"}
          onClick={() => setWrap((v) => !v)}
        >
          {L("Wrap lines", "Перенос строк")}
        </button>
        <button
          type="button"
          class="sd-btn"
          disabled={visibleLines.length === 0}
          onClick={() => copyText(visibleLines.map((l) => l.text).join("\n"), "log")}
        >
          {copied === "log" ? L("Copied ✓", "Скопировано ✓") : L("Copy", "Скопировать")}
        </button>
        <button
          type="button"
          class={"sd-btn" + (accessDeniedCmd ? "" : " is-primary")}
          disabled={diagnosing}
          onClick={diagnoseWithAgent}
        >
          {diagnosing ? L("Opening chat…", "Открываем чат…") : L("Diagnose with agent", "Разобрать с агентом")}
        </button>
      </div>

      {dropped > 0 && (
        <div class="sd-mode-pill" role="status">
          {L(`Dropped ${dropped} lines (stream rate limit)`, `Пропущено ${dropped} строк (ограничение потока)`)}
        </div>
      )}

      {accessDeniedCmd && (
        <div class="sd-banner is-warn" role="alert" data-journal-denied="1">
          <div class="sd-banner-title">{L("No permission to read system journal", "Нет прав на чтение системного журнала")}</div>
          <p class="sd-banner-text">
            {L("The service user is not in the ", "Пользователь сервиса не входит в группу ")}<code>systemd-journal</code>{L(" group. Run on the server for read-only log access:", ". Выполните на сервере для read-only доступа к логам:")}
          </p>
          <div class="sd-code-row">
            <code class="sd-cmd">{accessDeniedCmd}</code>
            <button type="button" class="sd-btn" onClick={() => copyText(accessDeniedCmd, "cmd")}>
              {copied === "cmd" ? L("Copied ✓", "Скопировано ✓") : L("Copy command", "Скопировать команду")}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div class="sd-banner is-danger" role="alert">
          <div class="sd-banner-title">{L("Journal error", "Ошибка журнала")}</div>
          <p class="sd-banner-text">{error}</p>
        </div>
      )}

      {loading && visibleLines.length === 0 ? (
        <div class="sd-empty" role="status">{L("Loading journal…", "Загрузка журнала…")}</div>
      ) : visibleLines.length === 0 && !accessDeniedCmd ? (
        <div class="sd-empty">{L("No entries for the selected period.", "Записей за выбранный период нет.")}</div>
      ) : visibleLines.length > 0 ? (
        <div class={"sd-log-box" + (wrap ? " is-wrap" : "")} role="log" aria-label={L(`Journal ${unit}`, `Журнал ${unit}`)}>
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
