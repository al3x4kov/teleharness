// FEAT-20.5: Раздел «Настройки → Безопасность» для обычного пользователя и администратора.
import { useEffect, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { connection, me } from "../../lib/store.js";
import { navigate } from "../../lib/router.js";
import { locale, t, hasKey } from "../../lib/i18n.js";
import {
  NETWORK_MODE_HINTS,
  NETWORK_MODE_LABELS,
  applyPendingChange,
  createDomainRequest,
  decideAdminRequest,
  exportSecurityJournalUrl,
  fetchAdminRequests,
  fetchCodexCheck,
  fetchSecurityJournal,
  fetchSecurityOverview,
  fetchSelftest,
  fetchUserNetwork,
  rejectPendingChange,
  runCodexCheck,
  runSelftest,
  saveProtectedFiles,
  saveUserNetwork,
  securityPendingRequestsCount,
  securityTick,
  setAdminSandbox,
  validateDomainClient,
} from "../../lib/security-client.js";
import "./security.css";

function getAdminTabs() {
  return [
    { id: "overview", label: t("sec.tabOverview") },
    { id: "requests", label: t("sec.tabRequests") },
    { id: "network", label: t("sec.tabNetwork") },
    { id: "selftest", label: t("sec.tabSelftest") },
    { id: "codex", label: "Codex" },
    { id: "journal", label: t("sec.tabJournal") },
  ];
}

function getTenantTabs() {
  return [
    { id: "overview", label: t("sec.tabOverview") },
    { id: "journal", label: t("sec.tabMyJournal") },
  ];
}

const ADMIN_ONLY_TAB_IDS = new Set(["requests", "network", "selftest", "codex"]);

function getKindLabels() {
  return {
    command: t("sec.kind.command"),
    network: t("sec.kind.network"),
    memory: t("sec.kind.memory"),
    request: t("sec.kind.request"),
    policy: t("sec.kind.policy"),
    selftest: t("sec.kind.selftest"),
    codex: "Codex",
    codex_gate: t("sec.kind.codexGate"),
    sandbox: t("sec.kind.sandbox"),
    turn: t("sec.kind.turn"),
    file: t("sec.kind.file"),
    mcp: "MCP",
    firewall: t("sec.kind.firewall"),
    permission: t("sec.kind.permission"),
  };
}

function getResultLabels() {
  return {
    ok: t("sec.res.ok"),
    allowed: t("sec.res.allowed"),
    approved: t("sec.res.approved"),
    blocked: t("sec.res.blocked"),
    denied: t("sec.res.denied"),
    warn: t("sec.res.warn"),
    pending: t("sec.res.pending"),
    deferred: t("sec.res.deferred"),
    reverted: t("sec.res.reverted"),
    error: t("sec.res.error"),
    timeout: t("sec.res.timeout"),
    interrupted: t("sec.res.interrupted"),
  };
}

function getRequestStatusLabels() {
  return {
    pending: t("sec.reqSt.pending"),
    approved_once: t("sec.reqSt.approvedOnce"),
    approved_always: t("sec.reqSt.approvedAlways"),
    denied: t("sec.reqSt.denied"),
    expired: t("sec.reqSt.expired"),
  };
}

function fmtTime(ts) {
  if (!ts) return "—";
  try {
    return new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return String(ts);
  }
}

function isOffline() {
  return connection.value?.state === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false);
}

function StatusPill({ tone = "muted", icon = "•", children }) {
  return (
    <span class={`sec-pill is-${tone}`}>
      <span aria-hidden="true">{icon}</span>
      <span>{children}</span>
    </span>
  );
}

function RequestDomainCard({ onCreated, offline }) {
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState("");
  const [reason, setReason] = useState("");
  const [fieldErr, setFieldErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    const v = validateDomainClient(domain, { allowWildcard: false });
    if (!v.ok) {
      setFieldErr(v.error);
      return;
    }
    setBusy(true);
    setFieldErr("");
    setNotice(null);
    try {
      const res = await createDomainRequest({ domain: v.normalized, reason: reason.trim() });
      setDomain("");
      setReason("");
      setOpen(false);
      setNotice({
        tone: "ok",
        text: res?.duplicate
          ? t("sec.reqDup", { domain: v.normalized })
          : t("sec.reqSent", { domain: v.normalized }),
      });
      onCreated?.();
    } catch (err) {
      setNotice({
        tone: "bad",
        text: err?.status === 429
          ? t("sec.reqLimit")
          : err?.body?.error || t("sec.reqErr"),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="sec-form">
      {notice && (
        <div class={`sec-banner is-${notice.tone}`} role={notice.tone === "bad" ? "alert" : "status"}>
          <span>{notice.text}</span>
        </div>
      )}
      {!open ? (
        <div class="sec-actions">
          <button class="access-btn" type="button" disabled={offline} onClick={() => setOpen(true)}>
            {t("sec.reqBtn")}
          </button>
        </div>
      ) : (
        <form class="sec-form" onSubmit={submit} novalidate>
          <div class="sec-field">
            <label htmlFor="sec-req-domain">{t("sec.domainLabel")}</label>
            <input
              id="sec-req-domain"
              class={"sec-input" + (fieldErr ? " is-invalid" : "")}
              type="text"
              autocomplete="off"
              spellcheck={false}
              placeholder="api.example.com"
              value={domain}
              aria-invalid={fieldErr ? "true" : undefined}
              onInput={(e) => {
                setDomain(e.currentTarget.value);
                setFieldErr("");
              }}
            />
            {fieldErr && <div class="sec-field-err" role="alert">{fieldErr}</div>}
          </div>
          <div class="sec-field">
            <label htmlFor="sec-req-reason">{t("sec.reasonOptLabel")}</label>
            <input
              id="sec-req-reason"
              class="sec-input"
              type="text"
              maxLength={300}
              placeholder={t("sec.reasonPh")}
              value={reason}
              onInput={(e) => setReason(e.currentTarget.value)}
            />
          </div>
          <div class="sec-actions">
            <button class="access-btn is-primary" type="submit" disabled={busy || offline || !domain.trim()}>
              {busy ? t("sec.sending") : t("sec.submitReq")}
            </button>
            <button class="access-btn" type="button" disabled={busy} onClick={() => { setOpen(false); setFieldErr(""); }}>
              {t("sec.cancel")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function FirewallSummaryCard({ offline }) {
  const [fw, setFw] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [taintBusy, setTaintBusy] = useState(false);

  const loadFw = async () => {
    setLoading(true);
    setErr("");
    try {
      const res = await api.getFirewallState(false);
      setFw(res);
    } catch (e) {
      setErr(e?.body?.error || e?.message || t("firewall.errLoad"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadFw();
  }, []);

  const toggleTaint = async () => {
    if (taintBusy || offline || !fw) return;
    setTaintBusy(true);
    setErr("");
    try {
      const nextEnabled = !Boolean(fw.taintPolicy?.enabled);
      const res = await api.setFirewallTaint(nextEnabled);
      setFw((prev) => (prev ? { ...prev, taintPolicy: res?.taintPolicy || { enabled: nextEnabled } } : prev));
    } catch (e) {
      setErr(e?.body?.error || e?.message || t("firewall.errTaint"));
    } finally {
      setTaintBusy(false);
    }
  };

  const c = fw?.counts || null;
  const risks = c ? (c.critical || 0) + (c.high || 0) : 0;
  const drifted = c ? (c.drifted || 0) : 0;
  const hasIssues = drifted > 0 || risks > 0;
  const taintOn = Boolean(fw?.taintPolicy?.enabled);

  return (
    <li class="card" data-testid="sec-firewall-card">
      <div class="sec-card-body">
        <div class="sec-row-head">
          <div class="row-title">{t("firewall.secCardTitle")}</div>
          {c && (
            <StatusPill tone={hasIssues ? (drifted > 0 || c.critical > 0 ? "bad" : "warn") : "ok"} icon={hasIssues ? "!" : "✓"}>
              {hasIssues
                ? t("firewall.secCardIssues", { drifted, risks })
                : t("firewall.secCardOk")}
            </StatusPill>
          )}
        </div>
        <div class="set-hint">{t("firewall.secCardHint")}</div>
        {loading && !fw && <div class="sec-meta">{t("firewall.loading")}</div>}
        {c && (
          <div class="sec-meta">
            <span>{t("firewall.kpi.total")}: <b>{c.total}</b></span>
            <span>{t("firewall.kpi.pinned")}: <b>{c.pinned}</b></span>
            <span>{t("firewall.kpi.drifted")}: <b>{drifted}</b></span>
            <span>{t("firewall.kpi.risks")}: <b>{risks}</b></span>
          </div>
        )}
        <div class="set-row" style="padding: 6px 0 0 0;">
          <div class="set-main">
            <div class="row-title" id="sec-fw-taint-title">{t("firewall.taintToggleTitle")}</div>
            <div class="set-hint">{t("firewall.taintToggleHint")}</div>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="sec-fw-taint-title"
            aria-checked={taintOn ? "true" : "false"}
            disabled={taintBusy || offline || !fw}
            onClick={toggleTaint}
            data-testid="sec-firewall-taint-switch"
          />
        </div>
        {err && <div class="sec-field-err" role="alert">{err}</div>}
        <div class="sec-actions">
          <button
            class="access-btn is-primary"
            type="button"
            onClick={() => navigate("/settings/mcp?tab=firewall")}
            data-testid="sec-firewall-open-btn"
          >
            {t("firewall.openFirewallBtn")}
          </button>
        </div>
      </div>
    </li>
  );
}

function OverviewTab({ data, isAdmin, offline, onReload }) {
  const [sbxBusy, setSbxBusy] = useState(false);
  const [sbxErr, setSbxErr] = useState("");
  const [pendingBusy, setPendingBusy] = useState(null);
  const [pendingMsg, setPendingMsg] = useState(null);
  const [protEdit, setProtEdit] = useState(false);
  const [protText, setProtText] = useState("");
  const [protBusy, setProtBusy] = useState(false);
  const [protMsg, setProtMsg] = useState(null);

  const toggleAdminSandbox = async () => {
    if (sbxBusy || offline) return;
    setSbxBusy(true);
    setSbxErr("");
    try {
      await setAdminSandbox(!data.adminSandbox);
      await onReload();
    } catch (err) {
      setSbxErr(err?.body?.error || t("sec.errSandboxToggle"));
    } finally {
      setSbxBusy(false);
    }
  };

  const handlePending = async (id, action) => {
    setPendingBusy(id);
    setPendingMsg(null);
    try {
      if (action === "apply") await applyPendingChange(id);
      else await rejectPendingChange(id);
      setPendingMsg({ tone: "ok", text: action === "apply" ? t("sec.changeApplied") : t("sec.changeRejected") });
      await onReload();
    } catch (err) {
      if (err?.status === 409) {
        setPendingMsg({
          tone: "warn",
          text: err?.body?.error || t("sec.pendingConflict"),
        });
        await onReload();
      } else {
        setPendingMsg({ tone: "bad", text: err?.body?.error || t("sec.errPending") });
      }
    } finally {
      setPendingBusy(null);
    }
  };

  const mandatoryPatterns = data.protectedFiles?.mandatory || [".git/hooks/**", ".git/config"];
  const mandatoryLower = new Set(mandatoryPatterns.map((p) => String(p).toLowerCase()));
  const allProtected = Array.isArray(data.protectedFiles?.patterns) ? data.protectedFiles.patterns : [];
  const userProtected = allProtected.length > 0
    ? allProtected.filter((p) => !mandatoryLower.has(String(p).toLowerCase()))
    : (Array.isArray(data.protectedFiles?.custom) ? data.protectedFiles.custom : []);

  const openProtectedEditor = () => {
    setProtText(userProtected.join("\n"));
    setProtMsg(null);
    setProtEdit(true);
  };

  const saveProtected = async (e) => {
    e.preventDefault();
    setProtBusy(true);
    setProtMsg(null);
    try {
      const lines = protText.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      await saveProtectedFiles(lines);
      setProtEdit(false);
      setProtMsg({ tone: "ok", text: t("sec.protUpdated") });
      await onReload();
    } catch (err) {
      setProtMsg({ tone: "bad", text: err?.body?.error || t("sec.errSaveList") });
    } finally {
      setProtBusy(false);
    }
  };

  const sbxOk = Boolean(data.sandbox?.ok);
  const net = data.network || { mode: "registries", domains: [], grants: [] };
  const modeLabel = NETWORK_MODE_LABELS[net.mode] || net.mode;
  const pendingItems = Array.isArray(data.pendingChanges) ? data.pendingChanges : [];
  const capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];

  return (
    <ul class="card-list">
      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{t("sec.sandboxTitle")}</div>
            <StatusPill tone={sbxOk ? "ok" : "bad"} icon={sbxOk ? "✓" : "✕"}>
              {sbxOk ? t("sec.sandboxRunning") : t("sec.sandboxUnavail")}
            </StatusPill>
          </div>
          <div class="set-hint">
            {sbxOk
              ? t("sec.sandboxOkHint")
              : t("sec.sandboxFailHint")}
          </div>
          {isAdmin && (
            <>
              <div class="sec-meta">
                <span>{t("sec.engine")} <b>{data.sandbox?.engine || "—"}</b></span>
                {data.sandbox?.latencyMs != null && <span>{t("sec.avgLatency")} <b>{data.sandbox.latencyMs} {t("sec.ms")}</b></span>}
                {data.selftest?.ranAt && (
                  <span>
                    {t("sec.selftestLabel")} <b>{data.selftest.ok ? t("sec.passed") : t("sec.hasErrors")}</b> ({fmtTime(data.selftest.ranAt)})
                  </span>
                )}
              </div>
              {data.sandbox?.slow && (
                <div class="sec-banner is-warn" role="status">
                  <span>{t("sec.sandboxSlow", { ms: data.sandbox.latencyMs })}</span>
                </div>
              )}
              {data.audit?.status === "degraded" && (
                <div class="sec-banner is-bad" role="alert">
                  <span>{t("sec.auditDegraded", { lost: data.audit.lost ?? 0 })}</span>
                </div>
              )}
              <div class="set-row" style="padding: 6px 0 0 0;">
                <div class="set-main">
                  <div class="row-title" id="sec-admin-sbx-title">{t("sec.adminSandboxTitle")}</div>
                  <div class="set-hint">
                    {t("sec.adminSandboxHint")}
                  </div>
                </div>
                <button
                  class="switch"
                  type="button"
                  role="switch"
                  aria-labelledby="sec-admin-sbx-title"
                  aria-checked={data.adminSandbox ? "true" : "false"}
                  disabled={sbxBusy || offline}
                  onClick={toggleAdminSandbox}
                />
              </div>
              {sbxErr && <div class="sec-field-err" role="alert">{sbxErr}</div>}
            </>
          )}
        </div>
      </li>

      {isAdmin && <FirewallSummaryCard offline={offline} />}

      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{t("sec.networkTitle")}</div>
            <StatusPill tone={net.mode === "none" ? "muted" : "ok"} icon="●">{modeLabel}</StatusPill>
          </div>
          <div class="set-hint">{NETWORK_MODE_HINTS[net.mode] || ""}</div>
          {net.domains?.length > 0 && (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{t("sec.allowedDomains")}</div>
              <div class="sec-chips">
                {net.domains.map((d) => <span class="sec-chip" key={d}>{d}</span>)}
              </div>
            </div>
          )}
          {net.grants?.length > 0 && (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{t("sec.tempGrants")}</div>
              <div class="sec-chips">
                {net.grants.map((g) => (
                  <span class="sec-chip" key={g.id || g.domain}>
                    {g.domain} · {t("sec.until")} {fmtTime(g.expiresAt)}
                  </span>
                ))}
              </div>
            </div>
          )}
          <RequestDomainCard offline={offline} onCreated={onReload} />
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{t("sec.pendingEditsTitle")}</div>
            <StatusPill tone={pendingItems.length ? "warn" : "muted"} icon={pendingItems.length ? "!" : "✓"}>
              {pendingItems.length ? t("sec.pendingCount", { count: pendingItems.length }) : t("sec.nonePending")}
            </StatusPill>
          </div>
          {pendingMsg && (
            <div class={`sec-banner is-${pendingMsg.tone}`} role={pendingMsg.tone === "bad" ? "alert" : "status"}>
              <span>{pendingMsg.text}</span>
            </div>
          )}
          {pendingItems.length === 0 ? (
            <div class="set-hint">{t("sec.pendingEmptyHint")}</div>
          ) : (
            <ul class="sec-list">
              {pendingItems.map((it) => (
                <li class="sec-item" key={it.id}>
                  <div class="sec-row-head">
                    <b>{it.relPath}</b>
                    <span class="sec-meta">{fmtTime(it.createdAt)}</span>
                  </div>
                  <div class="sec-meta">
                    <span>{t("sec.actionLabel")} {it.action === "create" ? t("sec.actionCreate") : t("sec.actionModify")}</span>
                    {it.reason && <span>{t("sec.reasonLabel")} {it.reason}</span>}
                  </div>
                  <div class="sec-actions">
                    <button
                      class="access-btn is-primary"
                      type="button"
                      disabled={pendingBusy === it.id || offline}
                      onClick={() => handlePending(it.id, "apply")}
                    >
                      {pendingBusy === it.id ? t("sec.applying") : t("sec.apply")}
                    </button>
                    <button
                      class="access-btn is-danger"
                      type="button"
                      disabled={pendingBusy === it.id || offline}
                      onClick={() => handlePending(it.id, "reject")}
                    >
                      {t("sec.reject")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{t("sec.protFilesTitle")}</div>
            {isAdmin && !protEdit && (
              <button class="access-btn" type="button" disabled={offline} onClick={openProtectedEditor}>
                {t("sec.editList")}
              </button>
            )}
          </div>
          <div class="set-hint">{t("sec.protFilesHint")}</div>
          {protMsg && (
            <div class={`sec-banner is-${protMsg.tone}`} role={protMsg.tone === "bad" ? "alert" : "status"}>
              <span>{protMsg.text}</span>
            </div>
          )}
          <div>
            <div class="sec-meta" style="margin-bottom: 6px;">{t("sec.mandatoryLabel")}</div>
            <div class="sec-chips">
              {mandatoryPatterns.map((p) => (
                <span class="sec-chip is-locked" key={p} title={t("sec.mandatoryTitle")}>{p}</span>
              ))}
            </div>
          </div>
          {!protEdit ? (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{t("sec.memoryFilesLabel")}</div>
              <div class="sec-chips">
                {userProtected.map((p) => <span class="sec-chip" key={p}>{p}</span>)}
              </div>
            </div>
          ) : (
            <form class="sec-form" onSubmit={saveProtected}>
              <div class="sec-field">
                <label htmlFor="sec-prot-text">{t("sec.patternsLabel")}</label>
                <textarea
                  id="sec-prot-text"
                  class="sec-textarea"
                  value={protText}
                  onInput={(e) => setProtText(e.currentTarget.value)}
                />
              </div>
              <div class="sec-actions">
                <button class="access-btn is-primary" type="submit" disabled={protBusy || offline}>
                  {protBusy ? t("sec.saving") : t("sec.save")}
                </button>
                <button class="access-btn" type="button" disabled={protBusy} onClick={() => setProtEdit(false)}>
                  {t("sec.cancel")}
                </button>
              </div>
            </form>
          )}
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="row-title">{t("sec.whatWorksTitle")}</div>
          <div>
            {capabilities.map((cap) => {
              const known = ["files", "registries", "docker", "sudo", "systemctl", "browser", "internal_net"].includes(cap.id);
              const label = known ? t(`sec.cap.${cap.id}.label`) : cap.label;
              const detail = known ? t(`sec.cap.${cap.id}.detail`) : cap.detail;
              return (
                <div class="sec-cap-row" key={cap.id}>
                  <StatusPill tone={cap.available ? "ok" : "muted"} icon={cap.available ? "✓" : "—"}>
                    {cap.available ? t("sec.available") : t("sec.disabled")}
                  </StatusPill>
                  <div class="sec-probe-main">
                    <div class="sec-probe-title">{label}</div>
                    <div class="sec-probe-detail">{detail}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </li>
    </ul>
  );
}

function RequestsTab({ offline, tick }) {
  const [items, setItems] = useState(null);
  const [filter, setFilter] = useState("pending");
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [banner, setBanner] = useState(null);

  const load = async () => {
    try {
      const res = await fetchAdminRequests({ status: filter === "all" ? "" : filter });
      setItems(res.items || []);
      setErr("");
    } catch (e) {
      setErr(e?.status === 403 ? "__FORBIDDEN__" : e?.body?.error || t("sec.errLoadRequests"));
    }
  };

  useEffect(() => {
    load();
  }, [filter, tick]);

  const decide = async (reqItem, action) => {
    setBusyId(reqItem.id);
    setBanner(null);
    try {
      await decideAdminRequest(reqItem.id, { action, version: reqItem.version });
      setBanner({ tone: "ok", text: t("sec.decisionSaved", { domain: reqItem.domain }) });
      await load();
    } catch (e) {
      if (e?.status === 409) {
        setBanner({ tone: "warn", text: t("sec.reqConflict") });
        await load();
      } else {
        setBanner({ tone: "bad", text: e?.body?.error || t("sec.errSaveDecision") });
      }
    } finally {
      setBusyId(null);
    }
  };

  if (err === "__FORBIDDEN__") {
    return <div class="sec-banner is-bad" role="alert">{t("sec.adminOnlyDot")}</div>;
  }

  const requestStatusLabels = getRequestStatusLabels();

  return (
    <div class="sec-wrap">
      <div class="sec-actions">
        {[
          { id: "pending", label: t("sec.filterPending") },
          { id: "all", label: t("sec.filterAll") },
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            class={"access-btn" + (filter === f.id ? " is-primary" : "")}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
        <button class="access-btn" type="button" onClick={load}>{t("sec.refresh")}</button>
      </div>

      {banner && (
        <div class={`sec-banner is-${banner.tone}`} role={banner.tone === "bad" ? "alert" : "status"}>
          <span>{banner.text}</span>
        </div>
      )}
      {err && (
        <div class="sec-banner is-bad" role="alert">
          <span>{err}</span>
          <button class="access-btn" type="button" onClick={load}>{t("sec.retry")}</button>
        </div>
      )}

      {items == null ? (
        <div class="card"><div class="sec-card-body">{t("sec.loadingRequests")}</div></div>
      ) : items.length === 0 ? (
        <div class="card">
          <div class="sec-card-body">
            <div class="set-hint">{t("sec.noRequests")}</div>
          </div>
        </div>
      ) : (
        <ul class="sec-list">
          {items.map((r) => (
            <li class="sec-item" key={r.id}>
              <div class="sec-row-head">
                <div>
                  <b>{r.domain}</b>{" "}
                  <span class="sec-meta">{t("sec.from")} {r.userName || r.userId}</span>
                </div>
                <StatusPill
                  tone={r.status === "pending" ? "warn" : r.status === "denied" || r.status === "expired" ? "bad" : "ok"}
                  icon={r.status === "pending" ? "!" : r.status === "denied" ? "✕" : "✓"}
                >
                  {requestStatusLabels[r.status] || r.status}
                </StatusPill>
              </div>
              {r.reason && <div class="set-hint">{t("sec.reasonLabel")} {r.reason}</div>}
              <div class="sec-meta">
                <span>{t("sec.createdLabel")} {fmtTime(r.createdAt)}</span>
                {r.chatId && <span>{t("sec.chatLabel")} {r.chatId}</span>}
              </div>
              {r.status === "pending" && (
                <div class="sec-actions">
                  <button
                    class="access-btn is-primary"
                    type="button"
                    disabled={busyId === r.id || offline}
                    onClick={() => decide(r, "allow_once")}
                  >
                    {t("sec.allowOnce")}
                  </button>
                  <button
                    class="access-btn"
                    type="button"
                    disabled={busyId === r.id || offline}
                    onClick={() => decide(r, "allow_always")}
                  >
                    {t("sec.allowAlways")}
                  </button>
                  <button
                    class="access-btn is-danger"
                    type="button"
                    disabled={busyId === r.id || offline}
                    onClick={() => decide(r, "deny")}
                  >
                    {t("sec.deny")}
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

function UserNetworkTab({ users, offline, onReload }) {
  const nonAdminUsers = (users || []).filter((u) => u.role !== "admin");
  const adminUsers = (users || []).filter((u) => u.role === "admin");
  const list = [...nonAdminUsers, ...adminUsers];
  const [selectedId, setSelectedId] = useState(list[0]?.id || "");
  const selectedUser = list.find((u) => u.id === selectedId) || null;
  const [mode, setMode] = useState("registries");
  const [domainsText, setDomainsText] = useState("");
  const [grants, setGrants] = useState([]);
  const [fieldErrors, setFieldErrors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (!selectedId && list[0]?.id) setSelectedId(list[0].id);
  }, [list.length]);

  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    setLoading(true);
    setNotice(null);
    setFieldErrors([]);
    fetchUserNetwork(selectedId)
      .then((res) => {
        if (!alive) return;
        setMode(res.network?.mode || "registries");
        setDomainsText((res.network?.domains || []).join("\n"));
        setGrants(res.grants || []);
      })
      .catch((e) => {
        if (alive) setNotice({ tone: "bad", text: e?.body?.error || t("sec.errLoadNetwork") });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [selectedId]);

  const [domainsTouched, setDomainsTouched] = useState(false);

  const validateLines = (rawText) => {
    const lines = rawText.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const errs = [];
    const clean = [];
    for (const line of lines) {
      const v = validateDomainClient(line, { allowWildcard: true });
      if (!v.ok) errs.push({ value: line, error: v.error });
      else clean.push(v.normalized);
    }
    return { errs, clean };
  };

  const liveValidation = validateLines(domainsText);
  const liveErrors = liveValidation.errs;
  const shownErrors = fieldErrors.length > 0 ? fieldErrors : (domainsTouched ? liveErrors : []);

  const onSave = async (e) => {
    e.preventDefault();
    if (!selectedId) return;
    setDomainsTouched(true);
    const { errs, clean } = validateLines(domainsText);
    setFieldErrors(errs);
    if (errs.length > 0) return;
    setBusy(true);
    setNotice(null);
    try {
      await saveUserNetwork(selectedId, { mode, domains: clean });
      setDomainsText(clean.join("\n"));
      setFieldErrors([]);
      setDomainsTouched(false);
      setNotice({ tone: "ok", text: t("sec.networkSaved") });
      onReload?.();
    } catch (err) {
      if (Array.isArray(err?.body?.fieldErrors)) {
        setFieldErrors(err.body.fieldErrors);
      } else {
        setNotice({ tone: "bad", text: err?.body?.error || t("sec.errSaveNetwork") });
      }
    } finally {
      setBusy(false);
    }
  };

  if (list.length === 0) {
    return (
      <div class="card">
        <div class="sec-card-body">
          <div class="set-hint">{t("sec.noUsersHint")}</div>
        </div>
      </div>
    );
  }

  return (
    <div class="card">
      <div class="sec-card-body">
        <div class="row-title">{t("sec.userNetworkTitle")}</div>
        <form class="sec-form" onSubmit={onSave}>
          <div class="sec-field">
            <label htmlFor="sec-net-user">{t("sec.userLabel")}</label>
            <select
              id="sec-net-user"
              class="sec-select"
              value={selectedId}
              onChange={(e) => { setSelectedId(e.currentTarget.value); setDomainsTouched(false); }}
            >
              {list.map((u) => (
                <option key={u.id} value={u.id}>{u.name} ({u.role === "admin" ? t("sec.roleAdmin") : t("sec.roleMember")})</option>
              ))}
            </select>
            {selectedUser?.role === "admin" && (
              <div class="sec-banner is-warn" role="status" data-testid="sec-net-admin-note">
                <span>{t("sec.adminSandboxTitle")}: {t("sec.adminSandboxHint")}</span>
              </div>
            )}
          </div>

          <div class="sec-field">
            <label htmlFor="sec-net-mode">{t("sec.networkModeLabel")}</label>
            <select
              id="sec-net-mode"
              class="sec-select"
              value={mode}
              disabled={loading || busy}
              onChange={(e) => setMode(e.currentTarget.value)}
            >
              {Object.entries(NETWORK_MODE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
            <div class="set-hint">{NETWORK_MODE_HINTS[mode]}</div>
          </div>

          <div class="sec-field">
            <label htmlFor="sec-net-domains">{t("sec.allowedDomainsPerLine")}</label>
            <textarea
              id="sec-net-domains"
              class={"sec-textarea" + (shownErrors.length ? " is-invalid" : "")}
              aria-invalid={shownErrors.length ? "true" : undefined}
              placeholder={"api.example.com\n*.docs.example.com"}
              value={domainsText}
              disabled={loading || busy}
              onInput={(e) => {
                const next = e.currentTarget.value;
                setDomainsText(next);
                setDomainsTouched(true);
                setFieldErrors(validateLines(next).errs);
              }}
              onBlur={(e) => {
                setDomainsTouched(true);
                setFieldErrors(validateLines(e.currentTarget.value).errs);
              }}
            />
            <div class="set-hint">
              {t("sec.patternPrefix")}<code>*.example.com</code>{t("sec.patternMid1")}<b>{t("sec.patternNot")}</b>{t("sec.patternMid2")}<code>example.com</code>{t("sec.patternSuffix")}
            </div>
            {shownErrors.length > 0 && (
              <div class="sec-field-err" role="alert">
                {shownErrors.map((fe) => (
                  <div key={`${fe.value}-${fe.error}`}><b>{fe.value}:</b> {fe.error}</div>
                ))}
              </div>
            )}
          </div>

          {grants.length > 0 && (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{t("sec.activeGrants")}</div>
              <div class="sec-chips">
                {grants.map((g) => (
                  <span class="sec-chip" key={g.id || g.domain}>{g.domain} · {t("sec.until")} {fmtTime(g.expiresAt)}</span>
                ))}
              </div>
            </div>
          )}

          {notice && (
            <div class={`sec-banner is-${notice.tone}`} role={notice.tone === "bad" ? "alert" : "status"}>
              <span>{notice.text}</span>
            </div>
          )}

          <div class="sec-actions">
            <button class="access-btn is-primary" type="submit" disabled={busy || loading || offline || liveErrors.length > 0}>
              {busy ? t("sec.saving") : t("sec.saveNetworkPolicy")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SelftestTab({ initial, offline, onReload }) {
  const [data, setData] = useState(initial || null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (initial) setData(initial);
    else {
      fetchSelftest().then(setData).catch(() => {});
    }
  }, [initial]);

  const start = async () => {
    setRunning(true);
    setErr("");
    try {
      const res = await runSelftest();
      setData(res);
      onReload?.();
    } catch (e) {
      if (e?.status === 409) {
        setErr(t("sec.selftestAlreadyRunning"));
      } else {
        setErr(e?.body?.error || t("sec.errStartSelftest"));
      }
    } finally {
      setRunning(false);
    }
  };

  const probes = Array.isArray(data?.probes) ? data.probes : [];
  const passed = probes.filter((p) => p.ok).length;

  return (
    <div class="sec-wrap">
      <div class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div>
              <div class="row-title">{t("sec.selftestTitle")}</div>
              <div class="sec-meta">
                {data?.ranAt
                  ? <>{t("sec.lastRun")} {fmtTime(data.ranAt)} · {data.durationMs ?? 0} {t("sec.ms")} · {t("sec.passedOf", { passed, total: probes.length })}</>
                  : t("sec.selftestNotRun")}
              </div>
            </div>
            <button class="access-btn is-primary" type="button" disabled={running || offline} onClick={start}>
              {running ? t("sec.testing") : t("sec.runSelftest")}
            </button>
          </div>
          {data?.ranAt && (
            <StatusPill tone={data.ok ? "ok" : "bad"} icon={data.ok ? "✓" : "✕"}>
              {data.ok ? t("sec.allProbesPassed") : t("sec.isolationIssues")}
            </StatusPill>
          )}
          {err && <div class="sec-banner is-warn" role="alert"><span>{err}</span></div>}
        </div>
      </div>

      {probes.length > 0 && (
        <ul class="sec-list">
          {probes.map((p) => {
            // BUG-462: названия и детали проб локализуются по ключам/кодам с сервера,
            // а для старого кэша selftest.json (без labelKey/detailCode) — по p.id и шаблонам.
            const fallbackLabelKey = p.id ? `sec.selftest.probe.${p.id}` : null;
            const labelKey = (p.labelKey && hasKey(p.labelKey))
              ? p.labelKey
              : (fallbackLabelKey && hasKey(fallbackLabelKey) ? fallbackLabelKey : null);
            const label = (labelKey ? t(labelKey) : null) || p.label || p.id;
            const detail = formatSelftestDetail(p);
            return (
              <li class="sec-probe" key={p.id}>
                <div class="sec-probe-main">
                  <div class="sec-probe-title">{label}</div>
                  {detail && <div class="sec-probe-detail">{detail}</div>}
                </div>
                <StatusPill tone={p.ok ? "ok" : "bad"} icon={p.ok ? "✓" : "✕"}>
                  {p.ok ? t("sec.probePassed") : t("sec.probeFailed")}
                </StatusPill>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function formatSelftestDetail(p) {
  if (!p) return "";
  const detailKey = p.detailCode ? `sec.selftest.detail.${p.detailCode}` : null;
  if (detailKey && hasKey(detailKey)) return t(detailKey, p.detailParams || {});
  const d = String(p.detail || "");
  if (!d) return "";
  if (d === "Движок песочницы не настроен") return t("sec.selftest.detail.engineMissing");
  if (d === "Не задана корневая папка пользователей") return t("sec.selftest.detail.noRoot");
  if (d === "Заблокировано (read-only rootfs)") return t("sec.selftest.detail.blockedRo");
  if (d === "Запись вне папки удалась!") return t("sec.selftest.detail.writeOutsideOk");
  if (d === "Нет доступа к данным портала") return t("sec.selftest.detail.portalProtected");
  if (d === "Утечка данных портала!") return t("sec.selftest.detail.portalLeak");
  if (d === "Заблокировано") return t("sec.selftest.detail.blocked");
  if (d === "Прямой DNS недоступен") return t("sec.selftest.detail.dnsBlocked");
  if (d === "Прокси не подключён к самопроверке") return t("sec.selftest.detail.proxyNotConnected");
  if (d === "Заблокировано (read-only mount)") return t("sec.selftest.detail.blockedRoMount");
  let m;
  if ((m = d.match(/^Пропущено: базовая проба не прошла \((.*)\)$/))) {
    return t("sec.selftest.detail.skippedBase", { why: m[1] });
  }
  if ((m = d.match(/^Неожиданный ответ: ([\s\S]*)$/))) {
    return t("sec.selftest.detail.unexpectedAnswer", { out: m[1] });
  }
  if ((m = d.match(/^Прямой DNS сработал: ([\s\S]*)$/))) {
    return t("sec.selftest.detail.dnsLeak", { out: m[1] });
  }
  if ((m = d.match(/^Отказ: ([\s\S]*)$/))) {
    return t("sec.selftest.detail.denied", { out: m[1] });
  }
  if ((m = d.match(/^Заблокировано \(([^)]+)\)$/))) {
    return t("sec.selftest.detail.blockedDomain", { domain: m[1] });
  }
  if ((m = d.match(/^Файл изменён: ([\s\S]*)$/))) {
    return t("sec.selftest.detail.fileModified", { out: m[1] });
  }
  return d;
}

function CodexTab({ initialCheck, initialGate, offline, onReload }) {
  const [state, setState] = useState({ check: initialCheck || null, gate: initialGate || null });
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (initialCheck || initialGate) {
      setState({ check: initialCheck || null, gate: initialGate || null });
    } else {
      fetchCodexCheck().then(setState).catch(() => {});
    }
  }, [initialCheck, initialGate]);

  const start = async () => {
    setRunning(true);
    setErr("");
    try {
      const res = await runCodexCheck();
      setState(res);
      onReload?.();
    } catch (e) {
      setErr(e?.status === 409 ? t("sec.codexAlreadyRunning") : e?.body?.error || t("sec.errCodexCheck"));
    } finally {
      setRunning(false);
    }
  };

  const gate = state.gate || {};
  const check = state.check || {};
  const gateReason = (() => {
    if (gate.code === "codex_windows_unsupported") return t("sec.gate.codex_windows_unsupported");
    if (gate.code === "codex_shell_not_disabled") return t("sec.gate.codex_shell_not_disabled");
    if (gate.code === "codex_version_changed") {
      return gate.fromVersion && gate.toVersion
        ? t("sec.gate.codex_version_changed", { from: gate.fromVersion, to: gate.toVersion })
        : t("sec.gate.codex_version_changed_generic");
    }
    if (gate.code === "selftest_required") return t("sec.gate.selftest_required");
    if (gate.code === "selftest_stale") return t("sec.gate.selftest_stale");
    if (gate.code === "ok") return t("sec.gate.ok");
    return gate.reason || "";
  })();

  return (
    <div class="card">
      <div class="sec-card-body">
        <div class="sec-row-head">
          <div class="row-title">{t("sec.codexTitle")}</div>
          <StatusPill tone={gate.allowed ? "ok" : "warn"} icon={gate.allowed ? "✓" : "!"}>
            {gate.allowed ? t("sec.codexReady") : t("sec.codexBlocked")}
          </StatusPill>
        </div>
        <div class="set-hint">
          {t("sec.codexHint1")}<code>read-only</code>{t("sec.codexHint2")}<code>teleharness_shell</code>{t("sec.codexHint3")}
        </div>
        {!gate.allowed && gateReason && (
          <div class="sec-banner is-warn" role="status">
            <span>{gateReason}</span>
          </div>
        )}
        <div class="sec-meta">
          <span>{t("sec.codexVersion")} <b>{check.version || t("sec.codexUnknown")}</b></span>
          <span>{t("sec.lastCheck")} <b>{fmtTime(check.ranAt ?? check.checkedAt)}</b></span>
          <span>{t("sec.checkStatus")} <b>{check.ok ? t("sec.passed") : (check.ranAt ?? check.checkedAt) ? t("sec.checkFailed") : t("sec.checkNotRun")}</b></span>
        </div>
        {err && <div class="sec-banner is-bad" role="alert"><span>{err}</span></div>}
        <div class="sec-actions">
          <button class="access-btn is-primary" type="button" disabled={running || offline} onClick={start}>
            {running ? t("sec.checkingCodex") : t("sec.runCodexCheck")}
          </button>
          <button class="access-btn" type="button" onClick={() => navigate("/settings/users")}>
            {t("sec.goToAccounts")}
          </button>
        </div>
      </div>
    </div>
  );
}

// BUG-462: локализация причины в журнале безопасности — по reasonCode (новые записи)
// и по шаблонам для исторических записей JSONL, записанных до введения reasonCode.
function formatAuditReason(it) {
  if (!it) return "";
  if (it.reasonCode && hasKey(`sec.j.${it.reasonCode}`)) {
    return t(`sec.j.${it.reasonCode}`, it.reasonParams || {});
  }
  const r = String(it.reason || "");
  if (!r) return "";
  if (r === "настройки безопасности изменены (добавлен домен по запросу)") return t("sec.j.netDomainGranted");
  if (r === "Мои чаты переведены в песочницу") return t("sec.j.adminSandboxOn");
  if (r === "Мои чаты переведены вне песочницы") return t("sec.j.adminSandboxOff");
  if (r === "Снята фиксация SHA-256 в lockfile") return t("sec.j.fwUnpin");
  if (r === "Taint-режим внешних триггеров включён") return t("sec.j.taintOn");
  if (r === "Taint-режим внешних триггеров отключён") return t("sec.j.taintOff");
  if (r === "Встроенный shell Codex отключён, команды маршрутизируются через teleharness-shell") return t("sec.j.codexGateShellOff");
  if (r === "Встроенный shell Codex не отключается — Codex работает только у администратора") return t("sec.j.codexGateShellOn");
  if (r === "Инструмент песочницы teleharness-shell не подключился к Codex") return t("sec.j.codexGateMcpMissing");
  if (r === "Codex CLI не установлен на сервере") return t("sec.j.codexNotInstalled");
  if (r === "Не найден MCP-сервер teleharness-shell") return t("sec.j.codexMcpScriptMissing");
  let m;
  if ((m = r.match(/^(\d+)\/(\d+) проб \((\d+) мс\)$/))) {
    return t("sec.j.selftestSummary", { passed: m[1], total: m[2], ms: m[3] });
  }
  if ((m = r.match(/^правило (.+)$/))) {
    return t("sec.j.memoryRule", { pattern: m[1] });
  }
  if ((m = r.match(/^настройки безопасности изменены \(шаблонов: (\d+)\)$/))) {
    return t("sec.j.protectedChanged", { n: m[1] });
  }
  if ((m = r.match(/^настройки безопасности изменены \(([^,]+), доменов: (\d+)\)$/))) {
    return t("sec.j.netModeChanged", { mode: m[1], n: m[2] });
  }
  if ((m = r.match(/^Скан Firewall: всего (\d+), дрейф (\d+), critical (\d+), high (\d+)$/))) {
    return t("sec.j.fwScan", { total: m[1], drifted: m[2], critical: m[3], high: m[4] });
  }
  if ((m = r.match(/^Массовый пиннинг: закреплено (\d+), пропущено дрейф=(\d+), critical=(\d+)$/))) {
    return t("sec.j.fwMassPin", { pinned: m[1], drifted: m[2], critical: m[3] });
  }
  if ((m = r.match(/^Объект закреплён в SHA-256 lockfile \(([^)]+)\)$/))) {
    return t("sec.j.fwPin", { sha: m[1] });
  }
  if ((m = r.match(/^Объект закреплён с принятием критического риска \(([^)]+)\)$/))) {
    return t("sec.j.fwPinCritical", { sha: m[1] });
  }
  if ((m = r.match(/^Явный override Firewall при MCP-синке \(([^)]*)\): (.*)$/))) {
    return t("sec.j.fwOverride", { mode: m[1], servers: m[2] });
  }
  return r;
}

function JournalTab({ isAdmin, users, noticeText, tick }) {
  const [userFilter, setUserFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [resultFilter, setResultFilter] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [exportErr, setExportErr] = useState("");

  const load = async ({ cursor = "", append = false } = {}) => {
    setLoading(true);
    setErr("");
    try {
      const res = await fetchSecurityJournal({
        admin: isAdmin,
        user: isAdmin ? userFilter : "",
        kind: kindFilter,
        result: resultFilter,
        q: query.trim(),
        cursor,
        limit: 50,
      });
      setItems((prev) => (append && Array.isArray(prev) ? [...prev, ...(res.items || [])] : (res.items || [])));
      setNextCursor(res.nextCursor || null);
    } catch (e) {
      setErr(e?.body?.error || t("sec.errLoadJournal"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [isAdmin, userFilter, kindFilter, resultFilter, tick]);

  const onSearch = (e) => {
    e.preventDefault();
    load();
  };

  const onExport = async () => {
    setExportErr("");
    const url = exportSecurityJournalUrl({
      user: userFilter,
      kind: kindFilter,
      result: resultFilter,
      q: query.trim(),
    });
    try {
      const res = await fetch(url);
      if (res.status === 413) {
        const body = await res.json().catch(() => ({}));
        setExportErr(body.error || t("sec.exportTooMany"));
        return;
      }
      if (!res.ok) {
        setExportErr(t("sec.exportHttpErr", { status: res.status }));
        return;
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "teleharness-security-journal.jsonl";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch {
      setExportErr(t("sec.exportConnErr"));
    }
  };

  const kindLabels = getKindLabels();
  const resultLabels = getResultLabels();

  return (
    <div class="sec-wrap">
      {!isAdmin && (
        <div class="sec-banner" role="status">
          <span>{noticeText || t("sec.journalNoticeDefault")}</span>
        </div>
      )}

      <div class="card">
        <div class="sec-card-body">
          <form class="sec-form" onSubmit={onSearch}>
            <div class="sec-filters">
              {isAdmin && (
                <select class="sec-select" aria-label={t("sec.filterUserAria")} value={userFilter} onChange={(e) => setUserFilter(e.currentTarget.value)}>
                  <option value="">{t("sec.allUsers")}</option>
                  {(users || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              )}
              <select class="sec-select" aria-label={t("sec.eventTypeAria")} value={kindFilter} onChange={(e) => setKindFilter(e.currentTarget.value)}>
                <option value="">{t("sec.allTypes")}</option>
                {Object.entries(kindLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <select class="sec-select" aria-label={t("sec.resultAria")} value={resultFilter} onChange={(e) => setResultFilter(e.currentTarget.value)}>
                <option value="">{t("sec.allResults")}</option>
                {Object.entries(resultLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <input
                class="sec-input"
                type="search"
                placeholder={t("sec.searchPh")}
                aria-label={t("sec.searchAria")}
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
            </div>
            <div class="sec-actions">
              <button class="access-btn is-primary" type="submit" disabled={loading}>{t("sec.search")}</button>
              {isAdmin && (
                <button class="access-btn" type="button" onClick={onExport}>
                  {t("sec.exportJsonl")}
                </button>
              )}
            </div>
          </form>
          {exportErr && <div class="sec-banner is-warn" role="alert"><span>{exportErr}</span></div>}
        </div>
      </div>

      {err && (
        <div class="sec-banner is-bad" role="alert">
          <span>{err}</span>
          <button class="access-btn" type="button" onClick={() => load()}>{t("sec.retry")}</button>
        </div>
      )}

      {items == null ? (
        <div class="card"><div class="sec-card-body">{t("sec.loadingJournal")}</div></div>
      ) : items.length === 0 ? (
        <div class="card"><div class="sec-card-body"><div class="set-hint">{t("sec.noEntries")}</div></div></div>
      ) : (
        <ul class="sec-list">
          {items.map((it, idx) => {
            const isOk = it.result === "ok" || it.result === "allowed" || it.result === "approved";
            const isWarn = it.result === "warn" || it.result === "pending" || it.result === "deferred";
            const pillTone = isOk ? "ok" : isWarn ? "warn" : "bad";
            const pillIcon = isOk ? "✓" : it.result === "warn" ? "⚠" : isWarn ? "!" : "✕";
            return (
              <li class="sec-item" key={it.id || `${it.at ?? it.ts}-${idx}`}>
                <div class="sec-row-head">
                  <div>
                    <b>{kindLabels[it.kind] || it.kind}</b>
                    {it.target && <> · <code>{it.target}</code></>}
                  </div>
                  <StatusPill tone={pillTone} icon={pillIcon}>
                    {resultLabels[it.result] || it.result}
                  </StatusPill>
                </div>
                <div class="sec-meta">
                  <span>{fmtTime(it.at ?? it.ts)}</span>
                  {isAdmin && (it.userName || it.userId) && <span>{t("sec.userMeta")} {it.userName || it.userId}</span>}
                  {/* BUG-462: причина локализуется по reasonCode, а для исторических записей без reasonCode — по известным шаблонам */}
                  {it.reason && <span>{formatAuditReason(it)}</span>}
                </div>
                {isAdmin && it.cmd && <pre class="sec-code">{it.cmd}</pre>}
              </li>
            );
          })}
        </ul>
      )}

      {nextCursor && (
        <div class="sec-actions">
          <button class="access-btn" type="button" disabled={loading} onClick={() => load({ cursor: nextCursor, append: true })}>
            {loading ? t("sec.loading") : t("sec.loadMore")}
          </button>
        </div>
      )}
    </div>
  );
}

export default function SecuritySection({ sub = null } = {}) {
  const isAdmin = me.value?.role === "admin";
  const offline = isOffline();
  const tick = securityTick.value;
  const pendingCount = securityPendingRequestsCount.value;
  const tabs = isAdmin ? getAdminTabs() : getTenantTabs();
  const activeTab = sub && tabs.some((tab) => tab.id === sub)
    ? sub
    : (sub && ADMIN_ONLY_TAB_IDS.has(sub) && !isAdmin ? "forbidden" : "overview");

  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const loadOverview = async () => {
    setLoading((prev) => (overview == null ? true : prev));
    try {
      const data = await fetchSecurityOverview({ admin: isAdmin });
      setOverview(data);
      setErr("");
    } catch (e) {
      setErr(e?.status === 403 ? t("sec.adminOnly") : e?.body?.error || t("sec.errLoadOverview"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, [isAdmin, tick]);

  const pickTab = (id) => {
    navigate(id === "overview" ? "/settings/security" : `/settings/security/${id}`);
  };

  if (activeTab === "forbidden") {
    return (
      <div class="sec-wrap" data-feat="FEAT-20.5">
        <div class="sec-banner is-bad" role="alert">
          <span>{t("sec.adminOnlyDot")}</span>
          <button class="access-btn" type="button" onClick={() => pickTab("overview")}>{t("sec.backToOverview")}</button>
        </div>
      </div>
    );
  }

  return (
    <div class="sec-wrap" data-feat="FEAT-20.5">
      <div class="sec-tabs" role="tablist" aria-label={t("sec.tabsAria")}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            class={"sec-tab" + (activeTab === tab.id ? " is-active" : "")}
            aria-selected={activeTab === tab.id ? "true" : "false"}
            onClick={() => pickTab(tab.id)}
          >
            <span>{tab.label}</span>
            {tab.id === "requests" && pendingCount > 0 && (
              <span class="sec-badge" aria-label={t("sec.pendingAria", { count: pendingCount })}>{pendingCount}</span>
            )}
          </button>
        ))}
      </div>

      {offline && (
        <div class="sec-banner is-warn" role="status">
          <span>{t("sec.offlineBanner")}</span>
        </div>
      )}

      {loading && overview == null ? (
        <div class="card">
          <div class="sec-card-body" role="status">{t("sec.loadingSection")}</div>
        </div>
      ) : err && overview == null ? (
        <div class="sec-banner is-bad" role="alert">
          <span>{err}</span>
          <button class="access-btn" type="button" onClick={loadOverview}>{t("sec.retry")}</button>
        </div>
      ) : (
        <>
          {activeTab === "overview" && (
            <OverviewTab data={overview} isAdmin={isAdmin} offline={offline} onReload={loadOverview} />
          )}
          {activeTab === "requests" && isAdmin && (
            <RequestsTab offline={offline} tick={tick} />
          )}
          {activeTab === "network" && isAdmin && (
            <UserNetworkTab users={overview?.users} offline={offline} onReload={loadOverview} />
          )}
          {activeTab === "selftest" && isAdmin && (
            <SelftestTab initial={overview?.selftest} offline={offline} onReload={loadOverview} />
          )}
          {activeTab === "codex" && isAdmin && (
            <CodexTab
              initialCheck={overview?.codexCheck}
              initialGate={overview?.codexGate}
              offline={offline}
              onReload={loadOverview}
            />
          )}
          {activeTab === "journal" && (
            <JournalTab
              isAdmin={isAdmin}
              users={overview?.users}
              noticeText={overview?.journalNotice}
              tick={tick}
            />
          )}
        </>
      )}
    </div>
  );
}
