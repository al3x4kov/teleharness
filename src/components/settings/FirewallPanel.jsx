// FEAT-22.2: Skill & MCP Security Firewall (admin-only панель аудита навыков и MCP).
// KPI-полоса, сканирование, закрепление SHA-256 (lockfile), детект дрейфа (rug pull),
// просмотр находок статического сканера с санированными сниппетами и inline-подтверждение critical.
import { useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { t, hasKey } from "../../lib/i18n.js";

function shortSha(sha) {
  if (!sha) return "—";
  return `${String(sha).slice(0, 12)}…`;
}

export function integrityMeta(status) {
  switch (status) {
    case "pinned":
      return { tone: "ok", icon: "✓", label: t("firewall.status.pinned") };
    case "drifted":
      return { tone: "bad", icon: "⚠", label: t("firewall.status.drifted") };
    case "missing":
      return { tone: "warn", icon: "◌", label: t("firewall.status.missing") };
    default:
      return { tone: "muted", icon: "○", label: t("firewall.status.unpinned") };
  }
}

export function riskMeta(risk) {
  switch (risk) {
    case "critical":
      return { tone: "bad", icon: "✕", label: t("firewall.risk.critical") };
    case "high":
      return { tone: "warn", icon: "!", label: t("firewall.risk.high") };
    case "medium":
      return { tone: "info", icon: "i", label: t("firewall.risk.medium") };
    default:
      return { tone: "ok", icon: "✓", label: t("firewall.risk.clean") };
  }
}

export default function FirewallPanel({ onStateChange = null }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  // Filters
  const [filter, setFilter] = useState("all"); // all | drifted | risks | skill | mcp
  const [query, setQuery] = useState("");

  // Expanded findings per item key
  const [expanded, setExpanded] = useState({});

  // Inline critical acknowledgement confirmation: { key, kind, id, checked }
  const [critConfirm, setCritConfirm] = useState(null);

  const applyState = (next) => {
    setData(next);
    if (typeof onStateChange === "function") onStateChange(next);
  };

  const load = async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getFirewallState(refresh);
      applyState(res);
    } catch (err) {
      setError(err?.body?.error || err?.message || t("firewall.errLoad"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(false);
  }, []);

  const handleScan = async () => {
    setScanning(true);
    setNotice(null);
    setError(null);
    try {
      const res = await api.scanFirewall();
      applyState(res);
      setNotice({ tone: "ok", text: t("firewall.scanDone", { count: res?.counts?.total ?? 0 }) });
    } catch (err) {
      setNotice({ tone: "danger", text: err?.body?.error || err?.message || t("firewall.errScan") });
    } finally {
      setScanning(false);
    }
  };

  const handlePinClean = async () => {
    setBusyKey("__clean__");
    setNotice(null);
    try {
      const res = await api.pinFirewallItem({ scope: "clean" });
      if (res?.state) applyState(res.state);
      else await load(true);
      const pinned = res?.pinnedCount ?? res?.pinned ?? 0;
      const skipped = (res?.skippedCritical ?? 0) + (res?.skippedDrifted ?? 0);
      setNotice({
        tone: "ok",
        text: t("firewall.pinCleanDone", { pinned, skipped }),
      });
    } catch (err) {
      setNotice({ tone: "danger", text: err?.body?.error || err?.message || t("firewall.errPin") });
    } finally {
      setBusyKey(null);
    }
  };

  const doPinItem = async (item, acknowledgeCritical = false) => {
    const key = `${item.kind}:${item.id}`;
    const itemRisk = item.riskLevel || item.risk || "clean";
    if (itemRisk === "critical" && !acknowledgeCritical) {
      setCritConfirm({ key, kind: item.kind, id: item.id, checked: false });
      setExpanded((prev) => ({ ...prev, [key]: true }));
      return;
    }
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await api.pinFirewallItem({
        kind: item.kind,
        id: item.id,
        acknowledgeCritical: Boolean(acknowledgeCritical),
      });
      if (res?.state) applyState(res.state);
      else await load(true);
      setCritConfirm(null);
      setNotice({ tone: "ok", text: t("firewall.pinnedOk", { name: item.name || item.id }) });
    } catch (err) {
      if (err?.status === 422 && err?.body?.code === "critical_ack_required") {
        setCritConfirm({ key, kind: item.kind, id: item.id, checked: false });
        setExpanded((prev) => ({ ...prev, [key]: true }));
      } else {
        setNotice({ tone: "danger", text: err?.body?.error || err?.message || t("firewall.errPin") });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnpin = async (item) => {
    const key = `${item.kind}:${item.id}`;
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await api.unpinFirewallItem({ kind: item.kind, id: item.id });
      if (res?.state) applyState(res.state);
      else await load(true);
      if (critConfirm?.key === key) setCritConfirm(null);
      setNotice({ tone: "ok", text: t("firewall.unpinnedOk", { name: item.name || item.id }) });
    } catch (err) {
      setNotice({ tone: "danger", text: err?.body?.error || err?.message || t("firewall.errUnpin") });
    } finally {
      setBusyKey(null);
    }
  };

  const items = Array.isArray(data?.items) ? data.items : [];
  const counts = data?.counts || {
    total: 0,
    skills: 0,
    mcps: 0,
    pinned: 0,
    unpinned: 0,
    drifted: 0,
    missing: 0,
    critical: 0,
    high: 0,
    medium: 0,
    clean: 0,
  };
  const risksTotal = (counts.critical || 0) + (counts.high || 0);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      const r = it.riskLevel || it.risk || "clean";
      if (filter === "drifted" && it.integrity !== "drifted") return false;
      if (filter === "risks" && r !== "critical" && r !== "high" && r !== "medium") return false;
      if (filter === "skill" && it.kind !== "skill") return false;
      if (filter === "mcp" && it.kind !== "mcp") return false;
      if (q) {
        const hay = `${it.name || ""} ${it.id || ""} ${it.source || ""} ${it.relPath || ""} ${it.transport || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, filter, query]);

  if (loading && !data) {
    return (
      <div class="mcpc-card" role="status" data-testid="firewall-loading">
        {t("firewall.loading")}
      </div>
    );
  }

  if (error && !data) {
    return (
      <div class="mcpc-banner is-danger" role="alert" data-testid="firewall-error">
        <span>✕ {error}</span>
        <button class="mcpc-btn is-sm" type="button" onClick={() => load(true)}>
          {t("common.retry")}
        </button>
      </div>
    );
  }

  const filterChips = [
    { id: "all", label: t("firewall.filter.all", { n: counts.total }) },
    { id: "drifted", label: t("firewall.filter.drifted", { n: counts.drifted }) },
    { id: "risks", label: t("firewall.filter.risks", { n: risksTotal + (counts.medium || 0) }) },
    { id: "skill", label: t("firewall.filter.skills", { n: counts.skills }) },
    { id: "mcp", label: t("firewall.filter.mcp", { n: counts.mcps ?? counts.mcp ?? 0 }) },
  ];

  const cleanPinCandidates = items.filter(
    (it) => it.integrity === "unpinned" && (it.riskLevel || it.risk) !== "critical",
  ).length;

  return (
    <div class="fw-panel" data-testid="firewall-panel">
      {/* KPI-полоса */}
      <section class="mcpc-card" aria-label={t("firewall.kpiAria")}>
        <div class="mcpc-head">
          <div>
            <h2 class="mcpc-title">{t("firewall.title")}</h2>
            <div class="mcpc-sub">{t("firewall.subtitle")}</div>
          </div>
          <div class="mcpc-actions">
            <button
              class="mcpc-btn is-primary"
              type="button"
              disabled={scanning || busyKey !== null}
              onClick={handleScan}
              data-testid="firewall-scan-btn"
            >
              {scanning ? t("firewall.scanning") : t("firewall.scanBtn")}
            </button>
            <button
              class="mcpc-btn"
              type="button"
              disabled={scanning || busyKey !== null || cleanPinCandidates === 0}
              onClick={handlePinClean}
              data-testid="firewall-pin-clean-btn"
            >
              {busyKey === "__clean__" ? t("firewall.pinning") : t("firewall.pinCleanBtn")}
            </button>
          </div>
        </div>

        <div class="fw-kpi-grid">
          <div class="fw-kpi" data-testid="fw-kpi-total">
            <div class="fw-kpi-val">{counts.total}</div>
            <div class="fw-kpi-lbl">{t("firewall.kpi.total")}</div>
          </div>
          <div class="fw-kpi is-ok" data-testid="fw-kpi-pinned">
            <div class="fw-kpi-val">{counts.pinned}</div>
            <div class="fw-kpi-lbl">{t("firewall.kpi.pinned")}</div>
          </div>
          <div class={"fw-kpi" + (counts.drifted > 0 ? " is-bad" : "")} data-testid="fw-kpi-drifted">
            <div class="fw-kpi-val">{counts.drifted > 0 ? `⚠ ${counts.drifted}` : counts.drifted}</div>
            <div class="fw-kpi-lbl">{t("firewall.kpi.drifted")}</div>
          </div>
          <div class={"fw-kpi" + (risksTotal > 0 ? (counts.critical > 0 ? " is-bad" : " is-warn") : "")} data-testid="fw-kpi-risks">
            <div class="fw-kpi-val">{risksTotal > 0 ? `🛡 ${risksTotal}` : risksTotal}</div>
            <div class="fw-kpi-lbl">{t("firewall.kpi.risks")}</div>
          </div>
        </div>

        {counts.drifted === 0 && risksTotal === 0 && counts.total > 0 && (
          <div class="mcpc-banner is-ok" role="status" style="margin-top:10px">
            <span>✓ {t("firewall.allClean")}</span>
          </div>
        )}
      </section>

      {notice && (
        <div class={`mcpc-banner is-${notice.tone}`} role={notice.tone === "danger" ? "alert" : "status"}>
          <span>{notice.text}</span>
          <button class="mcpc-btn is-sm" type="button" onClick={() => setNotice(null)}>
            {t("common.close")}
          </button>
        </div>
      )}

      {/* Поиск и чипы фильтрации */}
      <section class="mcpc-card" aria-label={t("firewall.filtersAria")}>
        <div class="fw-toolbar">
          <input
            type="search"
            class="mcpc-input fw-search"
            placeholder={t("firewall.searchPh")}
            aria-label={t("firewall.searchPh")}
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
            data-testid="firewall-search"
          />
          <div class="mcpc-profiles" role="group" aria-label={t("firewall.filtersAria")}>
            {filterChips.map((c) => (
              <button
                key={c.id}
                type="button"
                class={"mcpc-chip" + (filter === c.id ? " is-active" : "")}
                aria-pressed={filter === c.id ? "true" : "false"}
                onClick={() => setFilter(c.id)}
                data-testid={`fw-filter-${c.id}`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        {/* Список карточек */}
        {filteredItems.length === 0 ? (
          <div class="fw-empty" data-testid="firewall-empty">
            <div>{items.length === 0 ? t("firewall.emptyAll") : t("firewall.emptyFiltered")}</div>
            {(filter !== "all" || query) && (
              <button
                class="mcpc-btn is-sm"
                type="button"
                onClick={() => { setFilter("all"); setQuery(""); }}
              >
                {t("firewall.resetFilter")}
              </button>
            )}
          </div>
        ) : (
          <div class="fw-list">
            {filteredItems.map((item) => {
              const key = `${item.kind}:${item.id}`;
              const itemRisk = item.riskLevel || item.risk || "clean";
              const im = integrityMeta(item.integrity);
              const rm = riskMeta(itemRisk);
              const findings = Array.isArray(item.findings) ? item.findings : [];
              const defaultOpen = itemRisk === "critical" || item.integrity === "drifted";
              const isOpen = expanded[key] !== undefined ? expanded[key] : defaultOpen;
              const isBusy = busyKey === key;
              const isCritBox = critConfirm?.key === key;
              const canPin = item.integrity === "unpinned" || item.integrity === "drifted";
              const canUnpin = item.integrity === "pinned" || item.integrity === "drifted" || item.integrity === "missing";

              return (
                <article
                  key={key}
                  class={
                    "fw-item" +
                    (item.integrity === "drifted" || itemRisk === "critical" ? " is-bad" : itemRisk === "high" ? " is-warn" : "")
                  }
                  data-testid={`fw-item-${item.kind}-${item.id}`}
                >
                  <div class="fw-item-head">
                    <div class="fw-item-id">
                      <span class="mcpc-badge">{item.kind === "mcp" ? "MCP" : t("firewall.kindSkill")}</span>
                      <span class="mcpc-srv-name">{item.name || item.id}</span>
                      {item.source && <span class="mcpc-badge">{item.source}</span>}
                      <span class={`mcpc-badge is-${im.tone}`} data-testid="fw-badge-integrity">
                        <span aria-hidden="true">{im.icon}</span> {im.label}
                      </span>
                      <span class={`mcpc-badge is-${rm.tone}`} data-testid="fw-badge-risk">
                        <span aria-hidden="true">{rm.icon}</span> {rm.label}
                      </span>
                    </div>

                    <div class="mcpc-actions">
                      {canPin && (
                        <button
                          class={"mcpc-btn is-sm" + (item.integrity === "drifted" ? " is-primary" : "")}
                          type="button"
                          disabled={isBusy || scanning}
                          onClick={() => doPinItem(item, false)}
                          data-testid={`fw-pin-${item.kind}-${item.id}`}
                        >
                          {item.integrity === "drifted" ? t("firewall.acceptChanges") : t("firewall.pinBtn")}
                        </button>
                      )}
                      {canUnpin && (
                        <button
                          class="mcpc-btn is-sm"
                          type="button"
                          disabled={isBusy || scanning}
                          onClick={() => handleUnpin(item)}
                          data-testid={`fw-unpin-${item.kind}-${item.id}`}
                        >
                          {t("firewall.unpinBtn")}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Метаданные: SHA-256, файлы/инструменты, путь/транспорт */}
                  <div class="fw-meta">
                    {item.sha256 && (
                      <span class="fw-mono" title={item.sha256}>
                        SHA-256: <code>{shortSha(item.sha256)}</code>
                      </span>
                    )}
                    {item.kind === "skill" && item.fileCount != null && (
                      <span>{t("firewall.filesCount", { n: item.fileCount })}</span>
                    )}
                    {item.kind === "mcp" && item.transport && (
                      <span>{item.transport}</span>
                    )}
                    {item.kind === "mcp" && item.toolCount != null && (
                      <span>{t("firewall.toolsCount", { n: item.toolCount })}</span>
                    )}
                    {item.relPath && (
                      <span class="fw-path" title={item.relPath}>{item.relPath}</span>
                    )}
                  </div>

                  {/* Блок дрейфа (rug pull) */}
                  {item.integrity === "drifted" && (
                    <div class="fw-drift-box" role="alert" data-testid="fw-drift-box">
                      <div class="fw-drift-title">⚠ {t("firewall.driftDetected")}</div>
                      <div class="fw-drift-hashes">
                        <span>{t("firewall.pinnedHash")}: <code>{shortSha(item.pinnedSha256)}</code></span>
                        <span aria-hidden="true">→</span>
                        <span>{t("firewall.currentHash")}: <code>{shortSha(item.sha256)}</code></span>
                      </div>
                      {Array.isArray(item.driftReasons) && item.driftReasons.length > 0 && (
                        <div class="fw-drift-reasons">{item.driftReasons.join(" · ")}</div>
                      )}
                    </div>
                  )}

                  {/* Inline-подтверждение закрепления critical-объекта */}
                  {isCritBox && (
                    <div class="fw-crit-confirm" role="alert" data-testid="fw-crit-confirm">
                      <div class="fw-crit-title">✕ {t("firewall.critConfirmTitle")}</div>
                      <label class="fw-crit-check">
                        <input
                          type="checkbox"
                          checked={critConfirm.checked}
                          onChange={(e) => setCritConfirm((c) => (c ? { ...c, checked: e.currentTarget.checked } : c))}
                          data-testid="fw-crit-checkbox"
                        />
                        <span>{t("firewall.critConfirmLabel")}</span>
                      </label>
                      <div class="mcpc-actions">
                        <button
                          class="mcpc-btn is-sm is-danger"
                          type="button"
                          disabled={!critConfirm.checked || isBusy}
                          onClick={() => doPinItem(item, true)}
                          data-testid="fw-crit-submit"
                        >
                          {t("firewall.critConfirmBtn")}
                        </button>
                        <button
                          class="mcpc-btn is-sm"
                          type="button"
                          disabled={isBusy}
                          onClick={() => setCritConfirm(null)}
                        >
                          {t("common.cancel")}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Находки сканера */}
                  {findings.length > 0 && (
                    <div class="fw-findings-wrap">
                      <button
                        type="button"
                        class="fw-findings-toggle"
                        aria-expanded={isOpen ? "true" : "false"}
                        onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isOpen }))}
                      >
                        <span>{isOpen ? "▾" : "▸"} {t("firewall.findingsCount", { n: findings.length })}</span>
                      </button>
                      {isOpen && (
                        <ul class="fw-findings-list" data-testid="fw-findings-list">
                          {findings.map((f, idx) => {
                            const frm = riskMeta(f.severity);
                            // BUG-462: сообщение находки локализуется по коду правила
                            // (firewall.finding.<code>), серверный message — фолбэк.
                            const msgKey = `firewall.finding.${f.code || f.ruleId}`;
                            const msg = hasKey(msgKey) ? t(msgKey, f.params || {}) : f.message;
                            return (
                              <li key={`${f.ruleId}-${idx}`} class="fw-finding">
                                <div class="fw-finding-head">
                                  <span class={`mcpc-badge is-${frm.tone}`}>
                                    <span aria-hidden="true">{frm.icon}</span> {frm.label}
                                  </span>
                                  <code class="fw-rule-id">{f.ruleId}</code>
                                  {f.file && (
                                    <span class="fw-finding-loc">
                                      {f.file}{f.line ? `:${f.line}` : ""}
                                    </span>
                                  )}
                                </div>
                                {msg && <div class="fw-finding-msg">{msg}</div>}
                                {f.snippet && <pre class="fw-snippet">{f.snippet}</pre>}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
