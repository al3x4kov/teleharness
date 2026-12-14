// FEAT-21.2: Cross-CLI MCP Control Plane (admin-only UI в Настройки → MCP).
// FEAT-22.2: Встроенная вкладка «Firewall» (#/settings/mcp?tab=firewall), статус-бейджи на серверах
// и блокировка рискованного синка с явным override.
import { useEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { api } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { navigate, parseQuery } from "../../lib/router.js";
import { useModalFocus } from "../Pickers.jsx";
import FirewallPanel, { integrityMeta, riskMeta } from "./FirewallPanel.jsx";
import "./mcp-control.css";

function apiErrorText(err, fallback) {
  return err?.body?.error || err?.message || fallback;
}

function McpModal({ title, ariaLabel, onClose, closeDisabled = false, children }) {
  const modalRef = useRef(null);
  const startedInside = useRef(false);
  const closeRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  closeRef.current = onClose;
  closeDisabledRef.current = closeDisabled;
  useModalFocus(modalRef, { inertShell: true });

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && !closeDisabledRef.current) {
        e.preventDefault();
        closeRef.current?.();
      }
    };
    addEventListener("keydown", onKey);
    const body = document.body;
    const prevOverflow = body.style.overflow;
    body.style.overflow = "hidden";
    modalRef.current?.focus?.({ preventScroll: true });
    return () => {
      removeEventListener("keydown", onKey);
      body.style.overflow = prevOverflow;
    };
  }, []);

  return createPortal(
    <div
      class="mcpc-modal-backdrop"
      onMouseDown={(e) => {
        startedInside.current = e.target !== e.currentTarget;
      }}
      onClick={(e) => {
        const wasInside = startedInside.current;
        startedInside.current = false;
        if (!wasInside && e.target === e.currentTarget && !closeDisabled) onClose?.();
      }}
    >
      <div
        class="mcpc-modal"
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel || title}
        tabIndex={-1}
        ref={modalRef}
      >
        <div class="mcpc-head">
          <h3 class="mcpc-title">{title}</h3>
          <button
            class="mcpc-btn mcpc-modal-close"
            type="button"
            aria-label={t("mcpCtrl.close")}
            disabled={closeDisabled}
            onClick={() => !closeDisabled && onClose?.()}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

const CLI_SHORT = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  acp: "ACP",
};

const BUILTIN_PROFILE_IDS = new Set(["minimal", "web-qa", "full"]);

function cliFullLabel(cli, fallback) {
  if (cli === "acp") return t("mcpCtrl.cli.acp");
  if (cli === "claude") return "Claude Code";
  if (cli === "codex") return "Codex";
  if (cli === "opencode") return "OpenCode";
  return fallback || CLI_SHORT[cli] || cli;
}

function localizedProfileName(p) {
  if (p?.builtin && BUILTIN_PROFILE_IDS.has(p.id)) return t(`mcpCtrl.profile.${p.id}.name`);
  return p?.name || p?.id || "";
}

function localizedProfileDesc(p) {
  if (p?.builtin && BUILTIN_PROFILE_IDS.has(p.id)) return t(`mcpCtrl.profile.${p.id}.desc`);
  return p?.description || localizedProfileName(p);
}

function formatDriftItems(srv) {
  if (Array.isArray(srv?.driftItems) && srv.driftItems.length > 0) {
    return srv.driftItems.map((it) => {
      if (it.kind === "missing") {
        return t("mcpCtrl.drift.missing", { clis: (it.clis || []).map((c) => cliFullLabel(c)).join(", ") });
      }
      if (it.kind === "enabled") {
        return t("mcpCtrl.drift.enabled", {
          a: cliFullLabel(it.a),
          stateA: it.enabledA ? t("mcpCtrl.drift.on") : t("mcpCtrl.drift.off"),
          b: cliFullLabel(it.b),
          stateB: it.enabledB ? t("mcpCtrl.drift.on") : t("mcpCtrl.drift.off"),
        });
      }
      if (it.kind === "transport") {
        return t("mcpCtrl.drift.transport", { a: cliFullLabel(it.a), valA: it.valA, b: cliFullLabel(it.b), valB: it.valB });
      }
      if (it.kind === "command") return t("mcpCtrl.drift.command", { a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "args") return t("mcpCtrl.drift.args", { a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "url") return t("mcpCtrl.drift.url", { a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "envKeys") return t("mcpCtrl.drift.envKeys", { a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "envValue") return t("mcpCtrl.drift.envValue", { key: it.key, a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "headers") return t("mcpCtrl.drift.headers", { a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "headerValue") return t("mcpCtrl.drift.headerValue", { key: it.key, a: cliFullLabel(it.a), b: cliFullLabel(it.b) });
      if (it.kind === "configDiff") return t("mcpCtrl.drift.configDiff", { cli: cliFullLabel(it.cli) });
      return "";
    }).filter(Boolean);
  }
  return Array.isArray(srv?.driftReasons) ? srv.driftReasons : [];
}

function readInitialTab() {
  try {
    const q = parseQuery();
    return q?.tab === "firewall" ? "firewall" : "servers";
  } catch {
    return "servers";
  }
}

export function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1000) return t("mcpCtrl.tokensK", { n: (num / 1000).toFixed(1) });
  return t("mcpCtrl.tokens", { n: num });
}

export function fmtThresholdK(n) {
  const num = Number(n || 0);
  if (num >= 1000) {
    return num % 1000 === 0 ? `${num / 1000}k` : `${(num / 1000).toFixed(1)}k`;
  }
  return String(num);
}

function fmtExactTokens(n) {
  return Number(n || 0).toLocaleString("ru-RU");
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
  const [activeTab, setActiveTab] = useState(readInitialTab);
  const [state, setState] = useState(null);
  const [fwSummary, setFwSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  // Live probe state per server name
  const [probing, setProbing] = useState({});
  const [expandedTools, setExpandedTools] = useState({});

  // Sync preview modal
  const [syncDraft, setSyncDraft] = useState(null); // { request, plan, title, applying, conflict, createMissing, allowRiskyOverride, firewallError }

  // Server editor / wizard modal
  const [editor, setEditor] = useState(null); // { isNew, name, transport, command, argsText, url, envRows, headerRows, targetClis, probeRes, probing }

  // Backups modal
  const [backupsModal, setBackupsModal] = useState(null); // { list, loading, restoringId, error }

  // FEAT-21.20: настраиваемый порог предупреждения бюджета токенов MCP
  const [budgetEditOpen, setBudgetEditOpen] = useState(false);
  const [budgetInput, setBudgetInput] = useState("");
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [budgetErr, setBudgetErr] = useState(null);

  const switchTab = (nextTab) => {
    setActiveTab(nextTab);
    try {
      const target = nextTab === "firewall" ? "/settings/mcp?tab=firewall" : "/settings/mcp";
      navigate(target, { replace: true });
    } catch {}
  };

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onHash = () => setActiveTab(readInitialTab());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const loadState = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getMcpControlState();
      setState(data);
      if (data?.firewall?.counts) setFwSummary(data.firewall.counts);
    } catch (err) {
      setError(apiErrorText(err, t("mcpCtrl.errLoad")));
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
      setSyncDraft({
        request: reqWithFlag,
        plan,
        title,
        applying: false,
        conflict: null,
        createMissing,
        allowRiskyOverride: false,
        firewallError: null,
      });
    } catch (err) {
      setNotice({ tone: "danger", text: apiErrorText(err, t("mcpCtrl.errPlan")) });
    }
  };

  const confirmApply = async () => {
    if (!syncDraft) return;
    setSyncDraft((d) => (d ? { ...d, applying: true, conflict: null, firewallError: null } : d));
    try {
      const res = await api.applyMcpSync({
        ...syncDraft.request,
        expectedFileHashes: syncDraft.plan.fileHashes,
        allowRiskyOverride: Boolean(syncDraft.allowRiskyOverride),
      });
      if (res?.state) {
        setState(res.state);
        if (res.state?.firewall?.counts) setFwSummary(res.state.firewall.counts);
      } else {
        await loadState();
      }
      setSyncDraft(null);
      const writtenLabels = (res.written || []).map((c) => CLI_SHORT[c] || c).join(", ");
      setNotice({
        tone: "ok",
        text: writtenLabels
          ? t("mcpCtrl.syncDone", {
              clis: writtenLabels,
              backup: res.backupId || t("mcpCtrl.backupCreated"),
            })
          : t("mcpCtrl.syncNoChanges"),
      });
    } catch (err) {
      if (err?.status === 409) {
        setSyncDraft((d) => (d ? { ...d, applying: false, conflict: apiErrorText(err, t("mcpCtrl.conflictDisk")) } : d));
      } else if (err?.status === 422 && err?.body?.code === "firewall_blocked") {
        setSyncDraft((d) =>
          d
            ? {
                ...d,
                applying: false,
                firewallError: err?.body?.error || t("firewall.syncBlockedMsg"),
                plan: err?.body?.security ? { ...d.plan, security: err.body.security } : d.plan,
              }
            : d,
        );
      } else {
        setSyncDraft(null);
        setNotice({
          tone: "danger",
          text: apiErrorText(err, t("mcpCtrl.syncCancelled")),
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
      setNotice({
        tone: "danger",
        text: t("mcpCtrl.probeFailed", { name: serverName, msg: apiErrorText(err, t("mcpCtrl.probeFailure")) }),
      });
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
      const res = await api.probeMcpServer({ server: buildEditorServerPayload(editor), draft: true });
      setEditor((e) => (e ? { ...e, probing: false, probeRes: res } : e));
    } catch (err) {
      setEditor((e) => (e ? { ...e, probing: false, err: apiErrorText(err, t("mcpCtrl.probeErr")) } : e));
    }
  };

  const saveEditorToPlan = async () => {
    if (!editor) return;
    const srv = buildEditorServerPayload(editor);
    if (!srv.name) {
      setEditor((e) => ({ ...e, err: t("mcpCtrl.errNameRequired") }));
      return;
    }
    const targetClis = editor.targetClis;
    const createMissing = editor.createMissing;
    setEditor(null);
    await openPlanPreview(
      { mode: "upsert", server: srv, targetClis, reason: `upsert:${srv.name}` },
      t("mcpCtrl.saveTitle", { name: srv.name }),
      createMissing,
    );
  };

  const openBackups = async () => {
    setBackupsModal({ list: [], loading: true, restoringId: null, error: null });
    try {
      const data = await api.getMcpBackups();
      setBackupsModal((cur) => (cur ? { list: data.backups || [], loading: false, restoringId: null, error: null } : null));
    } catch (err) {
      setBackupsModal((cur) =>
        cur ? { list: [], loading: false, restoringId: null, error: apiErrorText(err, t("mcpCtrl.errLoadBackups")) } : null,
      );
    }
  };

  const handleRestore = async (id) => {
    setBackupsModal((m) => (m ? { ...m, restoringId: id, error: null } : m));
    try {
      const res = await api.restoreMcpBackup(id);
      if (res?.state) setState(res.state);
      else await loadState();
      setBackupsModal(null);
      setNotice({ tone: "ok", text: t("mcpCtrl.restoredOk", { id, list: (res.restored || []).join(", ") }) });
    } catch (err) {
      setBackupsModal((m) => (m ? { ...m, restoringId: null, error: apiErrorText(err, t("mcpCtrl.errRestore")) } : m));
    }
  };

  const fwCounts = fwSummary || state?.firewall?.counts || null;
  const fwIssues = fwCounts ? (fwCounts.drifted || 0) + (fwCounts.critical || 0) + (fwCounts.high || 0) : 0;

  const tabsBar = (
    <div class="mcpc-tabs" role="tablist" aria-label={t("firewall.tabsAria")} data-testid="mcp-firewall-tabs">
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "servers" ? "true" : "false"}
        class={"mcpc-tab" + (activeTab === "servers" ? " is-active" : "")}
        onClick={() => switchTab("servers")}
        data-testid="mcp-tab-servers"
      >
        {t("firewall.tabServers")}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "firewall" ? "true" : "false"}
        class={"mcpc-tab" + (activeTab === "firewall" ? " is-active" : "")}
        onClick={() => switchTab("firewall")}
        data-testid="mcp-tab-firewall"
      >
        <span>{t("firewall.tabFirewall")}</span>
        {fwIssues > 0 && (
          <span class="mcpc-tab-badge" data-testid="mcp-tab-firewall-badge">{fwIssues}</span>
        )}
      </button>
    </div>
  );

  if (activeTab === "firewall") {
    return (
      <div class="mcpc" data-testid="mcp-control-plane">
        {tabsBar}
        <FirewallPanel
          onStateChange={(fw) => {
            if (fw?.counts) setFwSummary(fw.counts);
          }}
        />
      </div>
    );
  }

  if (loading && !state) {
    return (
      <div class="mcpc" data-testid="mcp-control-loading">
        {tabsBar}
        <div class="mcpc-card" role="status">
          {t("mcpCtrl.loading")}
        </div>
      </div>
    );
  }

  if (error && !state) {
    return (
      <div class="mcpc" data-testid="mcp-control-error">
        {tabsBar}
        <div class="mcpc-banner is-danger" role="alert">
          <span>✕ {error}</span>
          <button class="mcpc-btn is-sm" type="button" onClick={loadState}>{t("mcpCtrl.retry")}</button>
        </div>
      </div>
    );
  }

  const budget = state.tokenBudget || { totalTokens: 0, warnThreshold: 15000, dangerThreshold: 30000, level: "ok" };
  const budgetSettings = state.budgetSettings || {
    warnThreshold: budget.warnThreshold || 15000,
    dangerThreshold: budget.dangerThreshold || (budget.warnThreshold || 15000) * 2,
    defaultWarnThreshold: budget.defaultWarnThreshold || 15000,
    minWarnThreshold: 1000,
    maxWarnThreshold: 500000,
    isDefault: budget.isDefaultThreshold !== false,
  };
  const pct = Math.min(100, Math.round((budget.totalTokens / (budget.dangerThreshold || 30000)) * 100));
  const brokenAdapters = (state.cliOrder || []).map((c) => state.adapters[c]).filter((a) => a?.writeLocked);

  const openBudgetEditor = () => {
    setBudgetErr(null);
    setBudgetInput(String(budgetSettings.warnThreshold));
    setBudgetEditOpen((v) => !v);
  };

  const saveBudgetThreshold = async (e) => {
    e?.preventDefault?.();
    const raw = String(budgetInput ?? "").trim();
    const parsed = Number(raw);
    const min = budgetSettings.minWarnThreshold || 1000;
    const max = budgetSettings.maxWarnThreshold || 500000;
    if (!raw || !Number.isInteger(parsed) || parsed < min || parsed > max) {
      setBudgetErr(t("mcpCtrl.thresholdInvalid", { min: fmtExactTokens(min), max: fmtExactTokens(max) }));
      return;
    }
    setBudgetSaving(true);
    setBudgetErr(null);
    try {
      const res = await api.saveMcpBudget({ warnThreshold: parsed });
      if (res?.state) setState(res.state);
      else await loadState();
      setBudgetEditOpen(false);
      const savedWarn = res?.budgetSettings?.warnThreshold ?? parsed;
      const savedDanger = res?.budgetSettings?.dangerThreshold ?? savedWarn * 2;
      setNotice({
        tone: "ok",
        text: t("mcpCtrl.thresholdSaved", {
          warn: fmtExactTokens(savedWarn),
          danger: fmtExactTokens(savedDanger),
        }),
      });
    } catch (err) {
      setBudgetErr(apiErrorText(err, t("mcpCtrl.thresholdErr")));
    } finally {
      setBudgetSaving(false);
    }
  };

  const resetBudgetThreshold = async () => {
    setBudgetSaving(true);
    setBudgetErr(null);
    try {
      const res = await api.saveMcpBudget({ warnThreshold: null });
      if (res?.state) setState(res.state);
      else await loadState();
      setBudgetEditOpen(false);
      const def = res?.budgetSettings?.defaultWarnThreshold ?? budgetSettings.defaultWarnThreshold ?? 15000;
      setNotice({
        tone: "ok",
        text: t("mcpCtrl.thresholdResetDone", { def: fmtExactTokens(def) }),
      });
    } catch (err) {
      setBudgetErr(apiErrorText(err, t("mcpCtrl.thresholdErr")));
    } finally {
      setBudgetSaving(false);
    }
  };

  const parsedBudgetPreview = Number(String(budgetInput ?? "").trim());
  const previewDanger = Number.isInteger(parsedBudgetPreview) && parsedBudgetPreview >= (budgetSettings.minWarnThreshold || 1000)
    ? parsedBudgetPreview * 2
    : budgetSettings.dangerThreshold;

  return (
    <div class="mcpc" data-testid="mcp-control-plane">
      {tabsBar}
      {/* Шапка + Профили + Бюджет токенов */}
      <section class="mcpc-card" aria-label={t("mcpCtrl.ariaHeader")}>
        <div class="mcpc-head">
          <div>
            <h2 class="mcpc-title">{t("mcpCtrl.title")}</h2>
            <div class="mcpc-sub">
              {t("mcpCtrl.subtitle")}
              {state.driftCount > 0 ? t("mcpCtrl.driftCount", { count: state.driftCount }) : t("mcpCtrl.synced")}
            </div>
          </div>
          <div class="mcpc-actions">
            <button class="mcpc-btn is-primary" type="button" onClick={() => openEditorFor(null)}>
              {t("mcpCtrl.addMcp")}
            </button>
            <button class="mcpc-btn" type="button" onClick={openBackups}>
              {t("mcpCtrl.snapshots")} ({state.backupsCount || 0})
            </button>
            <button class="mcpc-btn" type="button" onClick={loadState} disabled={loading}>
              {t("mcpCtrl.refresh")}
            </button>
          </div>
        </div>

        {/* Бюджет контекста */}
        <div class="mcpc-budget" style="margin-top:12px">
          <div class="mcpc-budget-top">
            <span>
              {t("mcpCtrl.budgetLabel", { count: budget.activeServerCount || 0 })}
            </span>
            <span class="mcpc-budget-val-wrap">
              <span class={`mcpc-budget-val is-${budget.level}`} data-testid="mcp-budget-value">
                {budget.level === "danger" ? "✕ " : budget.level === "warn" ? "⚠ " : "✓ "}
                {fmtTokens(budget.totalTokens)} / {fmtThresholdK(budget.warnThreshold)} {t("mcpCtrl.threshold")}
              </span>
              <button
                class="mcpc-btn is-sm"
                type="button"
                data-testid="mcp-budget-edit-btn"
                aria-expanded={budgetEditOpen ? "true" : "false"}
                aria-label={t("mcpCtrl.editThresholdAria")}
                onClick={openBudgetEditor}
              >
                {t("mcpCtrl.editThreshold")}
              </button>
            </span>
          </div>
          {budgetEditOpen && (
            <form class="mcpc-budget-editor" data-testid="mcp-budget-editor" onSubmit={saveBudgetThreshold} noValidate>
              <div class="mcpc-field">
                <label htmlFor="mcp-budget-warn-input">{t("mcpCtrl.thresholdField")}</label>
                <div class="mcpc-budget-row">
                  <input
                    id="mcp-budget-warn-input"
                    class="mcpc-input mcpc-budget-input"
                    type="number"
                    min={budgetSettings.minWarnThreshold}
                    max={budgetSettings.maxWarnThreshold}
                    step="1000"
                    value={budgetInput}
                    disabled={budgetSaving}
                    data-testid="mcp-budget-input"
                    onInput={(e) => {
                      setBudgetInput(e.currentTarget.value);
                      if (budgetErr) setBudgetErr(null);
                    }}
                  />
                  <button
                    class="mcpc-btn is-primary is-sm"
                    type="submit"
                    disabled={budgetSaving}
                    data-testid="mcp-budget-save"
                  >
                    {t("mcpCtrl.thresholdSave")}
                  </button>
                  <button
                    class="mcpc-btn is-sm"
                    type="button"
                    disabled={budgetSaving || budgetSettings.isDefault}
                    data-testid="mcp-budget-reset"
                    onClick={resetBudgetThreshold}
                  >
                    {t("mcpCtrl.thresholdReset", { def: fmtExactTokens(budgetSettings.defaultWarnThreshold) })}
                  </button>
                  <button
                    class="mcpc-btn is-sm"
                    type="button"
                    disabled={budgetSaving}
                    data-testid="mcp-budget-cancel"
                    onClick={() => { setBudgetEditOpen(false); setBudgetErr(null); }}
                  >
                    {t("mcpCtrl.thresholdCancel")}
                  </button>
                </div>
              </div>
              <div class="mcpc-budget-hint">
                {t("mcpCtrl.thresholdHint", {
                  danger: fmtExactTokens(previewDanger),
                  def: fmtExactTokens(budgetSettings.defaultWarnThreshold),
                })}
              </div>
              {budgetErr && (
                <div class="mcpc-banner is-danger" role="alert" data-testid="mcp-budget-error">
                  <span>{budgetErr}</span>
                </div>
              )}
            </form>
          )}
          <div class="mcpc-bar" aria-hidden="true">
            <div class={`mcpc-bar-fill is-${budget.level}`} style={`width:${pct}%`} />
          </div>
          {budget.level === "danger" && (
            <div class="mcpc-banner is-danger" role="alert">
              <span>
                {t("mcpCtrl.budgetDanger", {
                  tokens: fmtTokens(budget.totalTokens),
                  limit: fmtThresholdK(budget.dangerThreshold || 30000),
                })}
              </span>
              <button
                class="mcpc-btn is-sm"
                type="button"
                onClick={() => openPlanPreview({ mode: "profile", profileId: "minimal" }, t("mcpCtrl.profileMinimal"))}
              >
                {t("mcpCtrl.switchMinimal")}
              </button>
            </div>
          )}
        </div>

        {/* Чипы профилей (Working Sets) */}
        <div class="mcpc-profiles" style="margin-top:12px" role="group" aria-label={t("mcpCtrl.profilesAria")}>
          {(state.profiles || []).map((p) => {
            const pName = localizedProfileName(p);
            const pDesc = localizedProfileDesc(p);
            return (
              <button
                key={p.id}
                type="button"
                class={"mcpc-chip" + (state.activeProfileId === p.id ? " is-active" : "")}
                title={pDesc}
                onClick={() => openPlanPreview({ mode: "profile", profileId: p.id }, t("mcpCtrl.profileTitle", { name: pName }))}
              >
                <span>{pName}</span>
                <span style="opacity:.75">({(p.enabledServers || []).length})</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Баннер результата / ошибки */}
      {notice && (
        <div class={`mcpc-banner is-${notice.tone}`} role="status">
          <span>{notice.text}</span>
          <button class="mcpc-btn is-sm" type="button" onClick={() => setNotice(null)}>{t("mcpCtrl.close")}</button>
        </div>
      )}

      {/* Баннеры битых конфигов CLI (N-1) */}
      {brokenAdapters.map((a) => (
        <div key={a.cli} class="mcpc-banner is-danger" role="alert" data-testid={`mcp-broken-${a.cli}`}>
          <span>
            ✕ <strong>{cliFullLabel(a.cli, a.label)}</strong>{t("mcpCtrl.parseErrLocked", { line: a.line || 1 })}{a.message}
          </span>
          <button class="mcpc-btn is-sm" type="button" onClick={openBackups}>
            {t("mcpCtrl.restoreFromSnap")}
          </button>
        </div>
      ))}

      {/* Статус 4 CLI-файлов */}
      <section class="mcpc-card" aria-label={t("mcpCtrl.cliConfigsAria")}>
        <div class="mcpc-adapters">
          {(state.cliOrder || []).map((cli) => {
            const a = state.adapters[cli];
            const statusText = a.status === "ok"
              ? `✓ ${a.serverCount} MCP`
              : a.status === "missing"
                ? t("mcpCtrl.notConfigured")
                : t("mcpCtrl.errLine", { line: a.line || 1 });
            return (
              <div key={cli} class={"mcpc-adapter" + (a.writeLocked ? " is-bad" : "")}>
                <div class="mcpc-adapter-name">{cliFullLabel(cli, a.label)}</div>
                <div class="mcpc-adapter-meta">{statusText}</div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Единый каталог серверов */}
      <section class="mcpc-card" aria-label={t("mcpCtrl.catalogAria")}>
        <div class="mcpc-head" style="margin-bottom:10px">
          <div>
            <h3 class="mcpc-title" style="font-size:15px">{t("mcpCtrl.serversTitle", { count: (state.servers || []).length })}</h3>
            <div class="mcpc-sub">{t("mcpCtrl.serversSub")}</div>
          </div>
        </div>
        {(state.servers || []).length === 0 ? (
          <div class="mcpc-sub">{t("mcpCtrl.noServers")}</div>
        ) : (
          <div class="mcpc-server-list">
            {state.servers.map((srv) => {
              const firstPresentCli = (state.cliOrder || []).find((c) => srv.perCli?.[c]?.present);
              const probe = srv.lastProbe;
              const toolsOpen = Boolean(expandedTools[srv.name]);
              const fwInfo = state.firewall?.mcpByName?.[srv.name] || null;
              const fwRisk = fwInfo?.riskLevel || fwInfo?.risk || "clean";
              const fwBadge = fwInfo
                ? (fwRisk === "critical" || fwRisk === "high"
                    ? riskMeta(fwRisk)
                    : integrityMeta(fwInfo.integrity))
                : null;
              return (
                <article key={srv.name} class={"mcpc-srv" + (srv.drift ? " is-drift" : "")} data-testid={`mcp-srv-${srv.name}`}>
                  <div class="mcpc-srv-top">
                    <div class="mcpc-srv-id">
                      <span class="mcpc-srv-name">{srv.name}</span>
                      <span class="mcpc-badge">{srv.transport}</span>
                      <span class="mcpc-badge">{fmtTokens(srv.estimatedTokens)}</span>
                      {srv.drift && <span class="mcpc-badge is-warn">{t("mcpCtrl.driftBadge")}</span>}
                      {fwBadge && (
                        <button
                          type="button"
                          class={`mcpc-badge mcpc-badge-btn is-${fwBadge.tone}`}
                          title={t("firewall.openForServer")}
                          onClick={() => switchTab("firewall")}
                          data-testid={`mcp-srv-fw-${srv.name}`}
                        >
                          <span aria-hidden="true">{fwBadge.icon}</span> {fwBadge.label}
                        </button>
                      )}
                      {probe && (
                        <span class={"mcpc-badge " + (probe.ok ? "is-ok" : "is-bad")}>
                          {probe.ok
                            ? t("mcpCtrl.probeOkBadge", { ms: probe.latencyMs, count: probe.toolCount })
                            : `✕ ${probe.code === "timeout" ? t("mcpCtrl.probeTimeout") : probe.code === "enoent" ? t("mcpCtrl.probeNoBin") : t("mcpCtrl.probeFailShort")}`}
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
                        {probing[srv.name] ? t("mcpCtrl.probing") : t("mcpCtrl.probe")}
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
                              t("mcpCtrl.alignTitle", { name: srv.name, cli: CLI_SHORT[firstPresentCli] }),
                            )
                          }
                        >
                          {t("mcpCtrl.alignBtn")}
                        </button>
                      )}
                      <button class="mcpc-btn is-sm" type="button" onClick={() => openEditorFor(srv)}>
                        {t("mcpCtrl.edit")}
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
                              ? t("mcpCtrl.cliLockedTitle")
                              : configMissing
                                ? t("mcpCtrl.cliMissingTitle", { cli: CLI_SHORT[cli] })
                                : cell?.present
                                  ? `${CLI_SHORT[cli]}: ${cell.enabled ? t("mcpCtrl.cliEnabledHint") : t("mcpCtrl.cliDisabledHint")}`
                                  : t("mcpCtrl.addToCliTitle", { name: srv.name, cli: CLI_SHORT[cli] })
                          }
                          onClick={() => {
                            if (cell?.present) {
                              openPlanPreview(
                                { mode: "toggle", serverName: srv.name, cli, targetClis: [cli], enabled: !cell.enabled },
                                t(!cell.enabled ? "mcpCtrl.enableInCli" : "mcpCtrl.disableInCli", {
                                  name: srv.name,
                                  cli: CLI_SHORT[cli],
                                }),
                              );
                            } else if (firstPresentCli) {
                              openPlanPreview(
                                { mode: "align", serverName: srv.name, sourceCli: firstPresentCli, targetClis: [cli] },
                                t("mcpCtrl.addToCliTitle", { name: srv.name, cli: CLI_SHORT[cli] }),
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

                  {srv.drift && formatDriftItems(srv).length > 0 && (
                    <div class="mcpc-drift-note">
                      {t("mcpCtrl.driftNote")} {formatDriftItems(srv).join(" · ")}
                    </div>
                  )}

                  {probe && (
                    <div class="mcpc-probe-box">
                      {probe.ok ? (
                        <>
                          <div>
                            {t("mcpCtrl.probeConnected", {
                              ms: probe.latencyMs,
                              count: probe.toolCount,
                              tokens: fmtTokens(probe.estimatedTokens),
                            })}
                            {probe.tools?.length > 0 && (
                              <button
                                class="mcpc-btn is-sm"
                                type="button"
                                style="margin-left:8px;min-height:32px"
                                onClick={() => setExpandedTools((m) => ({ ...m, [srv.name]: !m[srv.name] }))}
                              >
                                {toolsOpen ? t("mcpCtrl.hideTools") : t("mcpCtrl.showTools")}
                              </button>
                            )}
                          </div>
                          {toolsOpen && (
                            <ul class="mcpc-tools">
                              {probe.tools.map((tool) => (
                                <li key={tool.name}>
                                  <strong>{tool.name}</strong>{tool.description ? ` — ${tool.description}` : ""}
                                </li>
                              ))}
                            </ul>
                          )}
                        </>
                      ) : (
                        <div>
                          ✕ {probe.error || t("mcpCtrl.probeErr")}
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
        <McpModal
          title={syncDraft.title}
          ariaLabel={t("mcpCtrl.planAria")}
          closeDisabled={Boolean(syncDraft.applying)}
          onClose={() => setSyncDraft(null)}
        >

            {syncDraft.conflict && (
              <div class="mcpc-banner is-danger" role="alert">
                <span>⚠ {syncDraft.conflict}</span>
                <button
                  class="mcpc-btn is-sm"
                  type="button"
                  onClick={() => openPlanPreview(syncDraft.request, syncDraft.title, syncDraft.createMissing)}
                >
                  {t("mcpCtrl.reloadDisk")}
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

            {(() => {
              const secBlocked =
                syncDraft.plan.security?.status === "blocked" ||
                (syncDraft.plan.security?.blockedServers || []).length > 0 ||
                Boolean(syncDraft.firewallError);
              if (!secBlocked) return null;
              return (
                <div class="fw-sync-block" role="alert" data-testid="mcp-sync-firewall-block">
                  <div class="fw-crit-title">🛡 {t("firewall.syncBlockedTitle")}</div>
                  <div class="mcpc-sub">{syncDraft.firewallError || t("firewall.syncBlockedMsg")}</div>
                  {(syncDraft.plan.security?.blockedServers || []).length > 0 && (
                    <ul class="fw-sync-list">
                      {syncDraft.plan.security.blockedServers.map((bs) => (
                        <li key={bs.name}>
                          <code>{bs.name}</code> — {bs.reason || (bs.reasons || []).join(", ")}
                        </li>
                      ))}
                    </ul>
                  )}
                  <label class="fw-crit-check">
                    <input
                      type="checkbox"
                      checked={Boolean(syncDraft.allowRiskyOverride)}
                      onChange={(e) =>
                        setSyncDraft((d) => (d ? { ...d, allowRiskyOverride: e.currentTarget.checked } : d))
                      }
                      data-testid="mcp-sync-override-check"
                    />
                    <span>{t("firewall.syncOverrideLabel")}</span>
                  </label>
                </div>
              );
            })()}

            <div class="mcpc-sub">
              {t("mcpCtrl.tokenBudget")} <strong>{fmtTokens(syncDraft.plan.budgetBefore?.totalTokens)}</strong> →{" "}
              <strong>{fmtTokens(syncDraft.plan.budgetAfter?.totalTokens)}</strong>
            </div>

            <div>
              {(syncDraft.plan.targetChanges || []).map((tc) => (
                <div key={tc.cli} style="margin-bottom:8px">
                  <div style="font-size:13px;font-weight:600">
                    {tc.label} — {tc.summary}
                  </div>
                  {tc.diffLines?.length > 0 && (
                    <pre class="mcpc-diff-pre">{tc.diffLines.join("\n")}</pre>
                  )}
                </div>
              ))}
            </div>

            {(syncDraft.plan.targetChanges || []).some((tc) => tc.action === "skip_missing") && (
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;min-height:44px">
                <input
                  type="checkbox"
                  checked={syncDraft.createMissing}
                  onChange={(e) => openPlanPreview(syncDraft.request, syncDraft.title, e.currentTarget.checked)}
                />
                {t("mcpCtrl.createMissing")}
              </label>
            )}

            <div class="mcpc-actions" style="justify-content:flex-end">
              <button class="mcpc-btn" type="button" onClick={() => setSyncDraft(null)} disabled={syncDraft.applying}>
                {t("mcpCtrl.cancel")}
              </button>
              {(() => {
                const secBlocked =
                  syncDraft.plan.security?.status === "blocked" ||
                  (syncDraft.plan.security?.blockedServers || []).length > 0 ||
                  Boolean(syncDraft.firewallError);
                return (
                  <button
                    class={"mcpc-btn " + (secBlocked ? "is-danger" : "is-primary")}
                    type="button"
                    disabled={
                      syncDraft.applying ||
                      !(syncDraft.plan.targetChanges || []).some((tc) => tc.action === "update" || tc.action === "create") ||
                      (secBlocked && !syncDraft.allowRiskyOverride)
                    }
                    onClick={confirmApply}
                    data-testid="mcp-sync-apply-btn"
                  >
                    {syncDraft.applying
                      ? t("mcpCtrl.applying")
                      : secBlocked
                        ? t("firewall.syncOverrideApply")
                        : t("mcpCtrl.apply")}
                  </button>
                );
              })()}
            </div>
        </McpModal>
      )}

      {/* Модалка добавления / редактирования MCP с write-only секретами */}
      {editor && (
        <McpModal
          title={editor.isNew ? t("mcpCtrl.addServerTitle") : t("mcpCtrl.editServerTitle", { name: editor.name })}
          ariaLabel={editor.isNew ? t("mcpCtrl.addAria") : t("mcpCtrl.editAria")}
          onClose={() => setEditor(null)}
        >

            {editor.err && <div class="mcpc-banner is-danger" role="alert">✕ {editor.err}</div>}

            <div class="mcpc-field">
              <label for="mcpc-name">{t("mcpCtrl.serverName")}</label>
              <input
                id="mcpc-name"
                class="mcpc-input is-mono"
                value={editor.name}
                disabled={!editor.isNew}
                placeholder={t("mcpCtrl.serverNamePh")}
                onInput={(e) => setEditor((x) => ({ ...x, name: e.currentTarget.value }))}
              />
            </div>

            <div class="mcpc-field">
              <label for="mcpc-transport">{t("mcpCtrl.transport")}</label>
              <select
                id="mcpc-transport"
                class="mcpc-input"
                value={editor.transport}
                onChange={(e) => setEditor((x) => ({ ...x, transport: e.currentTarget.value }))}
              >
                <option value="stdio">{t("mcpCtrl.transportStdio")}</option>
                <option value="http">http (Streamable HTTP)</option>
                <option value="sse">sse (Server-Sent Events)</option>
              </select>
            </div>

            {editor.transport === "stdio" ? (
              <>
                <div class="mcpc-field">
                  <label for="mcpc-cmd">{t("mcpCtrl.command")}</label>
                  <input
                    id="mcpc-cmd"
                    class="mcpc-input is-mono"
                    value={editor.command}
                    placeholder="npx / uvx / /usr/bin/node"
                    onInput={(e) => setEditor((x) => ({ ...x, command: e.currentTarget.value }))}
                  />
                </div>
                <div class="mcpc-field">
                  <label for="mcpc-args">{t("mcpCtrl.args")}</label>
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
                <label for="mcpc-url">{t("mcpCtrl.serverUrl")}</label>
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
                {editor.transport === "stdio" ? t("mcpCtrl.envVars") : t("mcpCtrl.httpHeaders")} · {t("mcpCtrl.supports")} {"${ENV_VAR}"}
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
                          ? t("mcpCtrl.secretSavedPh", { hint: row.hint || "••••" })
                          : t("mcpCtrl.valueOrEnvPh")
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
                      {t("mcpCtrl.remove")}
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
                {t("mcpCtrl.addVar")}
              </button>
            </div>

            {/* Выбор целевых CLI */}
            <div class="mcpc-field">
              <label>{t("mcpCtrl.targetClis")}</label>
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
                  ? t("mcpCtrl.editorProbeOk", {
                      ms: editor.probeRes.latencyMs,
                      count: editor.probeRes.toolCount,
                      tokens: fmtTokens(editor.probeRes.estimatedTokens),
                    })
                  : `✕ ${editor.probeRes.error || t("mcpCtrl.probeErr")}`}
              </div>
            )}

            <div class="mcpc-actions" style="justify-content:space-between">
              <button class="mcpc-btn" type="button" disabled={editor.probing} onClick={probeInEditor}>
                {editor.probing ? t("mcpCtrl.probing") : t("mcpCtrl.testConn")}
              </button>
              <div class="mcpc-actions">
                <button class="mcpc-btn" type="button" onClick={() => setEditor(null)}>{t("mcpCtrl.cancel")}</button>
                <button class="mcpc-btn is-primary" type="button" onClick={saveEditorToPlan}>
                  {t("mcpCtrl.showPlan")}
                </button>
              </div>
            </div>
        </McpModal>
      )}

      {/* Модалка снимков и отката */}
      {backupsModal && (
        <McpModal
          title={t("mcpCtrl.backupsTitle")}
          ariaLabel={t("mcpCtrl.backupsAria")}
          closeDisabled={Boolean(backupsModal.restoringId)}
          onClose={() => setBackupsModal(null)}
        >
            {backupsModal.error && <div class="mcpc-banner is-danger" role="alert">✕ {backupsModal.error}</div>}
            {backupsModal.loading ? (
              <div class="mcpc-sub">{t("mcpCtrl.backupsLoading")}</div>
            ) : backupsModal.list.length === 0 ? (
              <div class="mcpc-sub">{t("mcpCtrl.backupsEmpty")}</div>
            ) : (
              <div class="mcpc-server-list">
                {backupsModal.list.map((b) => (
                  <div key={b.id} class="mcpc-srv">
                    <div class="mcpc-srv-top">
                      <div>
                        <div class="mcpc-srv-name">{b.id}</div>
                        <div class="mcpc-sub">
                          {b.reason || "sync"} · {t("mcpCtrl.files")} {(b.targets || []).map((tg) => CLI_SHORT[tg.cli] || tg.cli).join(", ")}
                        </div>
                      </div>
                      <button
                        class="mcpc-btn is-sm is-danger"
                        type="button"
                        disabled={backupsModal.restoringId === b.id}
                        onClick={() => handleRestore(b.id)}
                      >
                        {backupsModal.restoringId === b.id ? t("mcpCtrl.restoring") : t("mcpCtrl.restoreSnap")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </McpModal>
      )}
    </div>
  );
}
