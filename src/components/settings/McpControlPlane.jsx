// FEAT-21.2: Cross-CLI MCP Control Plane (admin-only UI в Настройки → MCP).
// Профили Working Sets, бюджет токенов, 4 CLI-адаптера (Claude/Codex/OpenCode/ACP),
// детектор дрейфа + выравнивание, write-only секреты, Live Health probe, diff-превью и снимки/откат.
import { useEffect, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { L } from "../../lib/i18n.js";
import "./mcp-control.css";

const CLI_SHORT = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  acp: "ACP",
};

export function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1000) return L(`~${(num / 1000).toFixed(1)}k tok.`, `~${(num / 1000).toFixed(1)}k ток.`);
  return L(`~${num} tok.`, `~${num} ток.`);
}

function kvEntriesFromMasked(maskedMap = {}) {
  return Object.entries(maskedMap).map(([key, info]) => ({
    key,
    isSecret: Boolean(info?.masked),
    hint: info?.masked ? info.hint : "",
    keep: Boolean(info?.masked),
    value: info?.masked ? "" : String(info?.value ?? ""),
  }));
}

function buildWriteKv(rows) {
  const out = {};
  for (const r of rows) {
    const k = String(r.key || "").trim();
    if (!k) continue;
    if (r.isSecret && r.keep && !r.value) {
      out[k] = { keep: true };
    } else {
      out[k] = { value: String(r.value ?? "") };
    }
  }
  return out;
}

export default function McpControlPlane() {
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  // Live probe state per server name
  const [probing, setProbing] = useState({});
  const [expandedTools, setExpandedTools] = useState({});

  // Sync preview modal
  const [syncDraft, setSyncDraft] = useState(null); // { request, plan, title, applying, conflict, createMissing }

  // Server editor / wizard modal
  const [editor, setEditor] = useState(null); // { isNew, name, transport, command, argsText, url, envRows, headerRows, targetClis, probeRes, probing }

  // Backups modal
  const [backupsModal, setBackupsModal] = useState(null); // { list, loading, restoringId, error }

  const loadState = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getMcpControlState();
      setState(data);
    } catch (err) {
      setError(err?.message || L("Failed to load MCP control plane.", "Не удалось загрузить панель управления MCP."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadState();
  }, []);

  const openPlanPreview = async (request, title, createMissing = false) => {
    setNotice(null);
    const reqWithFlag = { ...request, createMissing };
    try {
      const plan = await api.planMcpSync(reqWithFlag);
      setSyncDraft({ request: reqWithFlag, plan, title, applying: false, conflict: null, createMissing });
    } catch (err) {
      setNotice({ tone: "danger", text: err?.message || L("Failed to build change plan.", "Не удалось построить план изменений.") });
    }
  };

  const confirmApply = async () => {
    if (!syncDraft) return;
    setSyncDraft((d) => (d ? { ...d, applying: true, conflict: null } : d));
    try {
      const res = await api.applyMcpSync({
        ...syncDraft.request,
        expectedFileHashes: syncDraft.plan.fileHashes,
      });
      if (res?.state) setState(res.state);
      else await loadState();
      setSyncDraft(null);
      const writtenLabels = (res.written || []).map((c) => CLI_SHORT[c] || c).join(", ");
      setNotice({
        tone: "ok",
        text: writtenLabels
          ? L(
              `Sync completed (${writtenLabels}). Rollback snapshot: ${res.backupId || "created"}.`,
              `Синк выполнен (${writtenLabels}). Снимок для отката: ${res.backupId || "создан"}.`,
            )
          : L("No changes needed to be written.", "Изменений для записи не потребовалось."),
      });
    } catch (err) {
      if (err?.status === 409) {
        setSyncDraft((d) => (d ? { ...d, applying: false, conflict: err?.message || L("Config modified on disk", "Конфиг изменён на диске") } : d));
      } else {
        setSyncDraft(null);
        setNotice({
          tone: "danger",
          text: err?.message || L("Sync cancelled — all files restored to their original state.", "Синк отменён — все файлы возвращены в исходное состояние."),
        });
        await loadState();
      }
    }
  };

  const handleProbe = async (serverName) => {
    setProbing((p) => ({ ...p, [serverName]: true }));
    try {
      const res = await api.probeMcpServer({ name: serverName });
      setState((prev) => {
        if (!prev) return prev;
        const servers = prev.servers.map((s) =>
          s.name === serverName
            ? {
                ...s,
                lastProbe: res,
                estimatedTokens: res.estimatedTokens || s.estimatedTokens,
                estimatedSource: res.estimatedTokens ? "probe" : s.estimatedSource,
              }
            : s,
        );
        return { ...prev, servers };
      });
    } catch (err) {
      setNotice({ tone: "danger", text: L(`Probe failed for ${serverName}: ${err?.message || "error"}`, `Ошибка проверки ${serverName}: ${err?.message || "сбой"}`) });
    } finally {
      setProbing((p) => ({ ...p, [serverName]: false }));
    }
  };

  const openEditorFor = (srvRow = null) => {
    const cliOrder = state?.cliOrder || ["claude", "codex", "opencode", "acp"];
    const firstCfg = srvRow
      ? cliOrder.map((c) => srvRow.perCli?.[c]?.config).find(Boolean)
      : null;
    const defaultTargets = cliOrder.filter((c) => state?.adapters?.[c]?.status === "ok");
    setEditor({
      isNew: !srvRow,
      name: srvRow?.name || "",
      transport: firstCfg?.transport || "stdio",
      command: firstCfg?.command || "",
      argsText: Array.isArray(firstCfg?.args) ? firstCfg.args.join(" ") : "",
      url: firstCfg?.url || "",
      envRows: kvEntriesFromMasked(firstCfg?.env || {}),
      headerRows: kvEntriesFromMasked(firstCfg?.headers || {}),
      targetClis: defaultTargets.length ? defaultTargets : ["claude"],
      createMissing: false,
      probeRes: null,
      probing: false,
      err: null,
    });
  };

  const buildEditorServerPayload = (ed) => ({
    name: ed.name.trim(),
    transport: ed.transport,
    enabled: true,
    command: ed.command.trim(),
    args: ed.argsText.trim() ? ed.argsText.trim().split(/\s+/) : [],
    url: ed.url.trim(),
    env: buildWriteKv(ed.envRows),
    headers: buildWriteKv(ed.headerRows),
    secretKeys: [
      ...ed.envRows.filter((r) => r.isSecret && r.key.trim()).map((r) => r.key.trim()),
      ...ed.headerRows.filter((r) => r.isSecret && r.key.trim()).map((r) => r.key.trim()),
    ],
  });

  const probeInEditor = async () => {
    if (!editor) return;
    setEditor((e) => (e ? { ...e, probing: true, err: null, probeRes: null } : e));
    try {
      const res = await api.probeMcpServer({ server: buildEditorServerPayload(editor) });
      setEditor((e) => (e ? { ...e, probing: false, probeRes: res } : e));
    } catch (err) {
      setEditor((e) => (e ? { ...e, probing: false, err: err?.message || L("Probe error", "Ошибка проверки") } : e));
    }
  };

  const saveEditorToPlan = async () => {
    if (!editor) return;
    const srv = buildEditorServerPayload(editor);
    if (!srv.name) {
      setEditor((e) => ({ ...e, err: L("Specify MCP server name", "Укажите имя MCP-сервера") }));
      return;
    }
    const targetClis = editor.targetClis;
    const createMissing = editor.createMissing;
    setEditor(null);
    await openPlanPreview(
      { mode: "upsert", server: srv, targetClis, reason: `upsert:${srv.name}` },
      L(`Save MCP “${srv.name}”`, `Сохранить MCP «${srv.name}»`),
      createMissing,
    );
  };

  const openBackups = async () => {
    setBackupsModal({ list: [], loading: true, restoringId: null, error: null });
    try {
      const data = await api.getMcpBackups();
      setBackupsModal({ list: data.backups || [], loading: false, restoringId: null, error: null });
    } catch (err) {
      setBackupsModal({ list: [], loading: false, restoringId: null, error: err?.message || L("Failed to load snapshots", "Не удалось загрузить снимки") });
    }
  };

  const handleRestore = async (id) => {
    setBackupsModal((m) => (m ? { ...m, restoringId: id, error: null } : m));
    try {
      const res = await api.restoreMcpBackup(id);
      if (res?.state) setState(res.state);
      else await loadState();
      setBackupsModal(null);
      setNotice({ tone: "ok", text: L(`Snapshot ${id} restored (${(res.restored || []).join(", ")}).`, `Снимок ${id} восстановлен (${(res.restored || []).join(", ")}).`) });
    } catch (err) {
      setBackupsModal((m) => (m ? { ...m, restoringId: null, error: err?.message || L("Restore failed", "Ошибка отката") } : m));
    }
  };

  if (loading && !state) {
    return (
      <div class="mcpc-card" role="status">
        {L("Loading MCP control plane…", "Загрузка панели управления MCP…")}
      </div>
    );
  }

  if (error && !state) {
    return (
      <div class="mcpc-banner is-danger" role="alert">
        <span>✕ {error}</span>
        <button class="mcpc-btn is-sm" type="button" onClick={loadState}>{L("Retry", "Повторить")}</button>
      </div>
    );
  }

  const budget = state.tokenBudget || { totalTokens: 0, warnThreshold: 15000, dangerThreshold: 30000, level: "ok" };
  const pct = Math.min(100, Math.round((budget.totalTokens / budget.dangerThreshold) * 100));
  const brokenAdapters = (state.cliOrder || []).map((c) => state.adapters[c]).filter((a) => a?.writeLocked);

  return (
    <div class="mcpc" data-testid="mcp-control-plane">
      {/* Шапка + Профили + Бюджет токенов */}
      <section class="mcpc-card" aria-label={L("MCP control and token budget", "Управление MCP и бюджет токенов")}>
        <div class="mcpc-head">
          <div>
            <h2 class="mcpc-title">{L("MCP Control (Cross-CLI)", "Управление MCP (Cross-CLI)")}</h2>
            <div class="mcpc-sub">
              {L("Unified panel for Claude Code, Codex, OpenCode, and ACP", "Единая панель для Claude Code, Codex, OpenCode и ACP")}
              {state.driftCount > 0 ? L(` · ⚠ Drift: ${state.driftCount}`, ` · ⚠ Дрейф: ${state.driftCount}`) : L(" · ✓ Synced", " · ✓ Синхронизировано")}
            </div>
          </div>
          <div class="mcpc-actions">
            <button class="mcpc-btn is-primary" type="button" onClick={() => openEditorFor(null)}>
              {L("+ Add MCP", "+ Добавить MCP")}
            </button>
            <button class="mcpc-btn" type="button" onClick={openBackups}>
              {L("Snapshots", "Снимки")} ({state.backupsCount || 0})
            </button>
            <button class="mcpc-btn" type="button" onClick={loadState} disabled={loading}>
              {L("Refresh", "Обновить")}
            </button>
          </div>
        </div>

        {/* Бюджет контекста */}
        <div class="mcpc-budget" style="margin-top:12px">
          <div class="mcpc-budget-top">
            <span>
              {L(`Context budget (${budget.activeServerCount || 0} active MCP)`, `Бюджет контекста (${budget.activeServerCount || 0} активных MCP)`)}
            </span>
            <span class={`mcpc-budget-val is-${budget.level}`} data-testid="mcp-budget-value">
              {budget.level === "danger" ? "✕ " : budget.level === "warn" ? "⚠ " : "✓ "}
              {fmtTokens(budget.totalTokens)} / {(budget.warnThreshold / 1000).toFixed(0)}k {L("threshold", "порог")}
            </span>
          </div>
          <div class="mcpc-bar" aria-hidden="true">
            <div class={`mcpc-bar-fill is-${budget.level}`} style={`width:${pct}%`} />
          </div>
          {budget.level === "danger" && (
            <div class="mcpc-banner is-danger" role="alert">
              <span>
                {L("✕ Active MCP servers use ", "✕ Активные MCP занимают ")}{fmtTokens(budget.totalTokens)}{L(" (> 30k) — this reduces quality and hits limits faster.", " (> 30k) — это снижает качество и ускоряет лимит.")}
              </span>
              <button
                class="mcpc-btn is-sm"
                type="button"
                onClick={() => openPlanPreview({ mode: "profile", profileId: "minimal" }, L("Profile “Minimal”", "Профиль «Минимальный»"))}
              >
                {L("Switch to Minimal", "Переключить на Минимальный")}
              </button>
            </div>
          )}
        </div>

        {/* Чипы профилей (Working Sets) */}
        <div class="mcpc-profiles" style="margin-top:12px" role="group" aria-label={L("MCP profiles", "Профили MCP")}>
          {(state.profiles || []).map((p) => (
            <button
              key={p.id}
              type="button"
              class={"mcpc-chip" + (state.activeProfileId === p.id ? " is-active" : "")}
              title={p.description || p.name}
              onClick={() => openPlanPreview({ mode: "profile", profileId: p.id }, L(`Profile “${p.name}”`, `Профиль «${p.name}»`))}
            >
              <span>{p.name}</span>
              <span style="opacity:.75">({(p.enabledServers || []).length})</span>
            </button>
          ))}
        </div>
      </section>

      {/* Баннер результата / ошибки */}
      {notice && (
        <div class={`mcpc-banner is-${notice.tone}`} role="status">
          <span>{notice.text}</span>
          <button class="mcpc-btn is-sm" type="button" onClick={() => setNotice(null)}>{L("Close", "Закрыть")}</button>
        </div>
      )}

      {/* Баннеры битых конфигов CLI (N-1) */}
      {brokenAdapters.map((a) => (
        <div key={a.cli} class="mcpc-banner is-danger" role="alert" data-testid={`mcp-broken-${a.cli}`}>
          <span>
            ✕ <strong>{a.label}</strong>{L(`: Parse error (line ${a.line || 1}) — writing is locked. `, `: Ошибка разбора (строка ${a.line || 1}) — запись заблокирована. `)}{a.message}
          </span>
          <button class="mcpc-btn is-sm" type="button" onClick={openBackups}>
            {L("Restore from snapshot", "Восстановить из снимка")}
          </button>
        </div>
      ))}

      {/* Статус 4 CLI-файлов */}
      <section class="mcpc-card" aria-label={L("CLI configs on server", "Конфиги CLI на сервере")}>
        <div class="mcpc-adapters">
          {(state.cliOrder || []).map((cli) => {
            const a = state.adapters[cli];
            const statusText = a.status === "ok"
              ? `✓ ${a.serverCount} MCP`
              : a.status === "missing"
                ? L("— Not configured", "— Не настроен")
                : L(`✕ Error (line ${a.line || 1})`, `✕ Ошибка (стр. ${a.line || 1})`);
            return (
              <div key={cli} class={"mcpc-adapter" + (a.writeLocked ? " is-bad" : "")}>
                <div class="mcpc-adapter-name">{a.label}</div>
                <div class="mcpc-adapter-meta">{statusText}</div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Единый каталог серверов */}
      <section class="mcpc-card" aria-label={L("MCP server catalog", "Каталог MCP-серверов")}>
        <div class="mcpc-head" style="margin-bottom:10px">
          <div>
            <h3 class="mcpc-title" style="font-size:15px">{L(`Servers in CLI configs (${(state.servers || []).length})`, `Серверы в конфигах CLI (${(state.servers || []).length})`)}</h3>
            <div class="mcpc-sub">{L("Click a CLI to enable or disable a server (applied only after preview).", "Нажмите на CLI, чтобы включить или выключить сервер (применяется только после предпросмотра).")}</div>
          </div>
        </div>
        {(state.servers || []).length === 0 ? (
          <div class="mcpc-sub">{L("No MCP servers found in any CLI. Click “+ Add MCP”.", "MCP-серверы не найдены ни в одном CLI. Нажмите «+ Добавить MCP».")}</div>
        ) : (
          <div class="mcpc-server-list">
            {state.servers.map((srv) => {
              const firstPresentCli = (state.cliOrder || []).find((c) => srv.perCli?.[c]?.present);
              const probe = srv.lastProbe;
              const toolsOpen = Boolean(expandedTools[srv.name]);
              return (
                <article key={srv.name} class={"mcpc-srv" + (srv.drift ? " is-drift" : "")} data-testid={`mcp-srv-${srv.name}`}>
                  <div class="mcpc-srv-top">
                    <div class="mcpc-srv-id">
                      <span class="mcpc-srv-name">{srv.name}</span>
                      <span class="mcpc-badge">{srv.transport}</span>
                      <span class="mcpc-badge">{fmtTokens(srv.estimatedTokens)}</span>
                      {srv.drift && <span class="mcpc-badge is-warn">{L("⚠ Drift", "⚠ Дрейф")}</span>}
                      {probe && (
                        <span class={"mcpc-badge " + (probe.ok ? "is-ok" : "is-bad")}>
                          {probe.ok
                            ? L(`✓ ${probe.latencyMs} ms · ${probe.toolCount} tools`, `✓ ${probe.latencyMs} мс · ${probe.toolCount} инстр.`)
                            : `✕ ${probe.code === "timeout" ? L("Timeout", "Таймаут") : probe.code === "enoent" ? L("Binary not found", "Нет бинарника") : L("Error", "Ошибка")}`}
                        </span>
                      )}
                    </div>
                    <div class="mcpc-actions">
                      <button
                        class="mcpc-btn is-sm"
                        type="button"
                        disabled={Boolean(probing[srv.name])}
                        onClick={() => handleProbe(srv.name)}
                      >
                        {probing[srv.name] ? L("Probing…", "Проверяю…") : L("Probe", "Проверить")}
                      </button>
                      {srv.drift && firstPresentCli && (
                        <button
                          class="mcpc-btn is-sm"
                          type="button"
                          onClick={() =>
                            openPlanPreview(
                              {
                                mode: "align",
                                serverName: srv.name,
                                sourceCli: firstPresentCli,
                                targetClis: (state.cliOrder || []).filter((c) => state.adapters[c]?.status === "ok" && c !== firstPresentCli),
                              },
                              L(`Align “${srv.name}” to ${CLI_SHORT[firstPresentCli]}`, `Выровнять «${srv.name}» по ${CLI_SHORT[firstPresentCli]}`),
                            )
                          }
                        >
                          {L("Align to reference", "Выровнять по эталону")}
                        </button>
                      )}
                      <button class="mcpc-btn is-sm" type="button" onClick={() => openEditorFor(srv)}>
                        {L("Edit", "Редактировать")}
                      </button>
                    </div>
                  </div>

                  {/* Переключатели по 4 CLI */}
                  <div class="mcpc-cli-grid">
                    {(state.cliOrder || []).map((cli) => {
                      const cell = srv.perCli?.[cli];
                      const adapter = state.adapters?.[cli];
                      const locked = Boolean(adapter?.writeLocked);
                      const configMissing = adapter?.status === "missing";
                      const cls = cell?.present
                        ? (cell.enabled ? "is-on" : "is-off")
                        : "is-missing";
                      const mark = locked
                        ? "!"
                        : cell?.present
                          ? (cell.enabled ? "✓" : "○")
                          : (configMissing ? "—" : "+");
                      return (
                        <button
                          key={cli}
                          type="button"
                          class={`mcpc-cli-toggle ${cls}`}
                          aria-pressed={cell?.present && cell.enabled ? "true" : "false"}
                          disabled={locked || configMissing}
                          title={
                            locked
                              ? L("Config locked due to parse error", "Конфиг заблокирован из-за ошибки разбора")
                              : configMissing
                                ? L(
                                    `${CLI_SHORT[cli]} config not found on server — configure this CLI or add a server via “+ Add MCP”`,
                                    `Конфиг ${CLI_SHORT[cli]} не найден на сервере — настройте этот CLI или добавьте сервер через «+ Добавить MCP»`,
                                  )
                                : cell?.present
                                  ? `${CLI_SHORT[cli]}: ${cell.enabled ? L("enabled (click to disable)", "включён (нажмите, чтобы выключить)") : L("disabled (click to enable)", "выключен (нажмите, чтобы включить)")}`
                                  : L(`Add “${srv.name}” to ${CLI_SHORT[cli]}`, `Добавить «${srv.name}» в ${CLI_SHORT[cli]}`)
                          }
                          onClick={() => {
                            if (cell?.present) {
                              openPlanPreview(
                                { mode: "toggle", serverName: srv.name, cli, targetClis: [cli], enabled: !cell.enabled },
                                L(
                                  `${!cell.enabled ? "Enable" : "Disable"} “${srv.name}” in ${CLI_SHORT[cli]}`,
                                  `${!cell.enabled ? "Включить" : "Выключить"} «${srv.name}» в ${CLI_SHORT[cli]}`,
                                ),
                              );
                            } else if (firstPresentCli) {
                              openPlanPreview(
                                { mode: "align", serverName: srv.name, sourceCli: firstPresentCli, targetClis: [cli] },
                                L(`Add “${srv.name}” to ${CLI_SHORT[cli]}`, `Добавить «${srv.name}» в ${CLI_SHORT[cli]}`),
                              );
                            }
                          }}
                        >
                          <span>{CLI_SHORT[cli]}</span>
                          <span aria-hidden="true">{mark}</span>
                        </button>
                      );
                    })}
                  </div>

                  {srv.drift && srv.driftReasons?.length > 0 && (
                    <div class="mcpc-drift-note">
                      {L("⚠ Drift:", "⚠ Расхождение:")} {srv.driftReasons.join(" · ")}
                    </div>
                  )}

                  {probe && (
                    <div class="mcpc-probe-box">
                      {probe.ok ? (
                        <>
                          <div>
                            {L(
                              `✓ Connected (${probe.latencyMs} ms · ${probe.toolCount} tools · ${fmtTokens(probe.estimatedTokens)})`,
                              `✓ Подключено (${probe.latencyMs} мс · ${probe.toolCount} инструментов · ${fmtTokens(probe.estimatedTokens)})`,
                            )}
                            {probe.tools?.length > 0 && (
                              <button
                                class="mcpc-btn is-sm"
                                type="button"
                                style="margin-left:8px;min-height:32px"
                                onClick={() => setExpandedTools((m) => ({ ...m, [srv.name]: !m[srv.name] }))}
                              >
                                {toolsOpen ? L("Hide tools", "Скрыть инструменты") : L("Show tools", "Показать инструменты")}
                              </button>
                            )}
                          </div>
                          {toolsOpen && (
                            <ul class="mcpc-tools">
                              {probe.tools.map((t) => (
                                <li key={t.name}>
                                  <strong>{t.name}</strong>{t.description ? ` — ${t.description}` : ""}
                                </li>
                              ))}
                            </ul>
                          )}
                        </>
                      ) : (
                        <div>
                          ✕ {probe.error || L("Probe error", "Ошибка проверки")}
                          {probe.stderr && <pre class="mcpc-diff-pre">{probe.stderr}</pre>}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Модалка превью diff и применения синка */}
      {syncDraft && (
        <div class="mcpc-modal-backdrop" role="dialog" aria-modal="true" aria-label={L("MCP change plan", "План изменений MCP")}>
          <div class="mcpc-modal">
            <div class="mcpc-head">
              <h3 class="mcpc-title">{syncDraft.title}</h3>
              <button class="mcpc-btn is-sm" type="button" onClick={() => setSyncDraft(null)}>✕</button>
            </div>

            {syncDraft.conflict && (
              <div class="mcpc-banner is-danger" role="alert">
                <span>⚠ {syncDraft.conflict}</span>
                <button
                  class="mcpc-btn is-sm"
                  type="button"
                  onClick={() => openPlanPreview(syncDraft.request, syncDraft.title, syncDraft.createMissing)}
                >
                  {L("Reload from disk", "Перечитать с диска")}
                </button>
              </div>
            )}

            {(syncDraft.plan.warnings || []).map((w, i) => (
              <div key={i} class="mcpc-banner is-warn" role="status">
                <span>⚠ {w}</span>
              </div>
            ))}

            {(syncDraft.plan.blockedTargets || []).map((b) => (
              <div key={b.cli} class="mcpc-banner is-danger" role="alert">
                <span>✕ {b.label}: {b.message}</span>
              </div>
            ))}

            <div class="mcpc-sub">
              {L("Token budget:", "Бюджет токенов:")} <strong>{fmtTokens(syncDraft.plan.budgetBefore?.totalTokens)}</strong> →{" "}
              <strong>{fmtTokens(syncDraft.plan.budgetAfter?.totalTokens)}</strong>
            </div>

            <div>
              {(syncDraft.plan.targetChanges || []).map((t) => (
                <div key={t.cli} style="margin-bottom:8px">
                  <div style="font-size:13px;font-weight:600">
                    {t.label} — {t.summary}
                  </div>
                  {t.diffLines?.length > 0 && (
                    <pre class="mcpc-diff-pre">{t.diffLines.join("\n")}</pre>
                  )}
                </div>
              ))}
            </div>

            {(syncDraft.plan.targetChanges || []).some((t) => t.action === "skip_missing") && (
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;min-height:44px">
                <input
                  type="checkbox"
                  checked={syncDraft.createMissing}
                  onChange={(e) => openPlanPreview(syncDraft.request, syncDraft.title, e.currentTarget.checked)}
                />
                {L("Create missing CLI configs", "Создать отсутствующие конфиги CLI")}
              </label>
            )}

            <div class="mcpc-actions" style="justify-content:flex-end">
              <button class="mcpc-btn" type="button" onClick={() => setSyncDraft(null)} disabled={syncDraft.applying}>
                {L("Cancel", "Отмена")}
              </button>
              <button
                class="mcpc-btn is-primary"
                type="button"
                disabled={
                  syncDraft.applying ||
                  !(syncDraft.plan.targetChanges || []).some((t) => t.action === "update" || t.action === "create")
                }
                onClick={confirmApply}
              >
                {syncDraft.applying ? L("Applying…", "Применяю…") : L("Apply", "Применить")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Модалка добавления / редактирования MCP с write-only секретами */}
      {editor && (
        <div class="mcpc-modal-backdrop" role="dialog" aria-modal="true" aria-label={editor.isNew ? L("Add MCP", "Добавить MCP") : L("Edit MCP", "Редактировать MCP")}>
          <div class="mcpc-modal">
            <div class="mcpc-head">
              <h3 class="mcpc-title">{editor.isNew ? L("Add MCP server", "Добавить MCP-сервер") : L(`Edit “${editor.name}”`, `Редактировать «${editor.name}»`)}</h3>
              <button class="mcpc-btn is-sm" type="button" onClick={() => setEditor(null)}>✕</button>
            </div>

            {editor.err && <div class="mcpc-banner is-danger" role="alert">✕ {editor.err}</div>}

            <div class="mcpc-field">
              <label for="mcpc-name">{L("Server name", "Имя сервера")}</label>
              <input
                id="mcpc-name"
                class="mcpc-input is-mono"
                value={editor.name}
                disabled={!editor.isNew}
                placeholder={L("e.g. context7", "например: context7")}
                onInput={(e) => setEditor((x) => ({ ...x, name: e.currentTarget.value }))}
              />
            </div>

            <div class="mcpc-field">
              <label for="mcpc-transport">{L("Transport", "Транспорт")}</label>
              <select
                id="mcpc-transport"
                class="mcpc-input"
                value={editor.transport}
                onChange={(e) => setEditor((x) => ({ ...x, transport: e.currentTarget.value }))}
              >
                <option value="stdio">{L("stdio (local process)", "stdio (локальный процесс)")}</option>
                <option value="http">http (Streamable HTTP)</option>
                <option value="sse">sse (Server-Sent Events)</option>
              </select>
            </div>

            {editor.transport === "stdio" ? (
              <>
                <div class="mcpc-field">
                  <label for="mcpc-cmd">{L("Command", "Команда")}</label>
                  <input
                    id="mcpc-cmd"
                    class="mcpc-input is-mono"
                    value={editor.command}
                    placeholder="npx / uvx / /usr/bin/node"
                    onInput={(e) => setEditor((x) => ({ ...x, command: e.currentTarget.value }))}
                  />
                </div>
                <div class="mcpc-field">
                  <label for="mcpc-args">{L("Arguments (space-separated)", "Аргументы (через пробел)")}</label>
                  <input
                    id="mcpc-args"
                    class="mcpc-input is-mono"
                    value={editor.argsText}
                    placeholder="-y @upstash/context7-mcp"
                    onInput={(e) => setEditor((x) => ({ ...x, argsText: e.currentTarget.value }))}
                  />
                </div>
              </>
            ) : (
              <div class="mcpc-field">
                <label for="mcpc-url">{L("Server URL", "URL сервера")}</label>
                <input
                  id="mcpc-url"
                  class="mcpc-input is-mono"
                  value={editor.url}
                  placeholder="https://mcp.example.com/mcp"
                  onInput={(e) => setEditor((x) => ({ ...x, url: e.currentTarget.value }))}
                />
              </div>
            )}

            {/* Env / Headers с write-only секретами */}
            <div class="mcpc-field">
              <label>
                {editor.transport === "stdio" ? L("Environment variables (env)", "Переменные окружения (env)") : L("HTTP headers", "HTTP-заголовки")} · {L("supports", "поддерживается")} {"${ENV_VAR}"}
              </label>
              {(editor.transport === "stdio" ? editor.envRows : editor.headerRows).map((row, idx) => {
                const listKey = editor.transport === "stdio" ? "envRows" : "headerRows";
                return (
                  <div key={idx} class="mcpc-kv-row">
                    <input
                      class="mcpc-input is-mono"
                      placeholder="KEY"
                      value={row.key}
                      onInput={(e) => {
                        const v = e.currentTarget.value;
                        setEditor((x) => {
                          const next = [...x[listKey]];
                          next[idx] = { ...next[idx], key: v };
                          return { ...x, [listKey]: next };
                        });
                      }}
                    />
                    <input
                      class="mcpc-input is-mono"
                      type={row.isSecret ? "password" : "text"}
                      placeholder={
                        row.isSecret && row.keep
                          ? L(
                              `${row.hint || "••••"} saved (leave blank to keep)`,
                              `${row.hint || "••••"} сохранено (оставьте пустым, чтобы не менять)`,
                            )
                          : L("value or ${ENV_VAR}", "значение или ${ENV_VAR}")
                      }
                      value={row.value}
                      onInput={(e) => {
                        const v = e.currentTarget.value;
                        setEditor((x) => {
                          const next = [...x[listKey]];
                          next[idx] = { ...next[idx], value: v, keep: v ? false : next[idx].keep };
                          return { ...x, [listKey]: next };
                        });
                      }}
                    />
                    <button
                      class="mcpc-btn is-sm"
                      type="button"
                      onClick={() =>
                        setEditor((x) => ({ ...x, [listKey]: x[listKey].filter((_, j) => j !== idx) }))
                      }
                    >
                      {L("Remove", "Удалить")}
                    </button>
                  </div>
                );
              })}
              <button
                class="mcpc-btn is-sm"
                type="button"
                onClick={() => {
                  const listKey = editor.transport === "stdio" ? "envRows" : "headerRows";
                  setEditor((x) => ({
                    ...x,
                    [listKey]: [...x[listKey], { key: "", value: "", isSecret: false, keep: false, hint: "" }],
                  }));
                }}
              >
                {L("+ Add variable", "+ Добавить переменную")}
              </button>
            </div>

            {/* Выбор целевых CLI */}
            <div class="mcpc-field">
              <label>{L("Target CLIs", "Целевые CLI")}</label>
              <div class="mcpc-profiles">
                {(state.cliOrder || []).map((cli) => {
                  const checked = editor.targetClis.includes(cli);
                  return (
                    <button
                      key={cli}
                      type="button"
                      class={"mcpc-chip" + (checked ? " is-active" : "")}
                      onClick={() =>
                        setEditor((x) => ({
                          ...x,
                          targetClis: checked ? x.targetClis.filter((c) => c !== cli) : [...x.targetClis, cli],
                        }))
                      }
                    >
                      {checked ? "✓ " : ""}{CLI_SHORT[cli]}
                    </button>
                  );
                })}
              </div>
            </div>

            {editor.probeRes && (
              <div class={"mcpc-banner " + (editor.probeRes.ok ? "is-ok" : "is-danger")}>
                {editor.probeRes.ok
                  ? L(
                      `✓ Connection OK: ${editor.probeRes.latencyMs} ms · ${editor.probeRes.toolCount} tools · ${fmtTokens(editor.probeRes.estimatedTokens)}`,
                      `✓ Подключение OK: ${editor.probeRes.latencyMs} мс · ${editor.probeRes.toolCount} инстр. · ${fmtTokens(editor.probeRes.estimatedTokens)}`,
                    )
                  : `✕ ${editor.probeRes.error || L("Probe error", "Ошибка проверки")}`}
              </div>
            )}

            <div class="mcpc-actions" style="justify-content:space-between">
              <button class="mcpc-btn" type="button" disabled={editor.probing} onClick={probeInEditor}>
                {editor.probing ? L("Probing…", "Проверяю…") : L("Test connection", "Проверить подключение")}
              </button>
              <div class="mcpc-actions">
                <button class="mcpc-btn" type="button" onClick={() => setEditor(null)}>{L("Cancel", "Отмена")}</button>
                <button class="mcpc-btn is-primary" type="button" onClick={saveEditorToPlan}>
                  {L("Show change plan", "Показать план изменений")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Модалка снимков и отката */}
      {backupsModal && (
        <div class="mcpc-modal-backdrop" role="dialog" aria-modal="true" aria-label={L("MCP snapshots and rollback", "Снимки и откат MCP")}>
          <div class="mcpc-modal">
            <div class="mcpc-head">
              <h3 class="mcpc-title">{L("Snapshots and rollback", "Снимки и откат")}</h3>
              <button class="mcpc-btn is-sm" type="button" onClick={() => setBackupsModal(null)}>✕</button>
            </div>
            {backupsModal.error && <div class="mcpc-banner is-danger" role="alert">✕ {backupsModal.error}</div>}
            {backupsModal.loading ? (
              <div class="mcpc-sub">{L("Loading snapshots…", "Загрузка снимков…")}</div>
            ) : backupsModal.list.length === 0 ? (
              <div class="mcpc-sub">{L("No snapshots yet. They are created automatically before each sync (last 10 are kept).", "Снимков пока нет. Они создаются автоматически перед каждым синком (хранятся последние 10).")}</div>
            ) : (
              <div class="mcpc-server-list">
                {backupsModal.list.map((b) => (
                  <div key={b.id} class="mcpc-srv">
                    <div class="mcpc-srv-top">
                      <div>
                        <div class="mcpc-srv-name">{b.id}</div>
                        <div class="mcpc-sub">
                          {b.reason || "sync"} · {L("files:", "файлы:")} {(b.targets || []).map((t) => CLI_SHORT[t.cli] || t.cli).join(", ")}
                        </div>
                      </div>
                      <button
                        class="mcpc-btn is-sm is-danger"
                        type="button"
                        disabled={backupsModal.restoringId === b.id}
                        onClick={() => handleRestore(b.id)}
                      >
                        {backupsModal.restoringId === b.id ? L("Restoring…", "Откат…") : L("Restore snapshot", "Восстановить снимок")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
