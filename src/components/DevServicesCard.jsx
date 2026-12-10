// FEAT-23.3: Admin-only Dev Services & Debugger Radar card (incl. Rust debuggers).
// Renders in ProjectView (per project), RightPanel (compact, per chat dir),
// and SettingsView -> ComputerSection (host-wide).
// Strictly admin-only: never renders or issues API requests for non-admin users.
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";
import { me, setNotice } from "../lib/store.js";
import "./dev-services.css";

async function copyText(text) {
  const s = String(text ?? "");
  if (!s) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(s);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = s;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand?.("copy");
    ta.remove();
    return true;
  } catch {
    return false;
  }
}

export default function DevServicesCard({
  directory = "",
  compact = false,
  title = t("devServices.title"),
  client = api,
  hideWhenEmpty = false,
} = {}) {
  const isAdmin = me.value?.role === "admin";
  const [snap, setSnap] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const copyTimer = useRef(0);

  const markCopied = (key, msg) => {
    setCopiedId(key);
    if (msg) setNotice(msg, 3500);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedId(null), 2200);
  };

  const load = async (refresh = false) => {
    if (!isAdmin || typeof client?.devServices !== "function") return;
    setLoading(true);
    setError(null);
    try {
      const r = await client.devServices({ directory: directory || "", refresh });
      setSnap(r ?? { items: [], summary: { total: 0, running: 0, stopped: 0, debuggers: 0 } });
    } catch (err) {
      setError(err?.body?.error || err?.message || t("devServices.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAdmin) {
      setSnap(null);
      return undefined;
    }
    load(false);
    return () => clearTimeout(copyTimer.current);
  }, [isAdmin, directory]);

  if (!isAdmin) return null;

  const items = Array.isArray(snap?.items) ? snap.items : [];
  if (hideWhenEmpty && !loading && !error && items.length === 0) return null;

  const runningCount = snap?.summary?.running ?? items.filter((i) => i.status === "running").length;
  const dbgCount = snap?.summary?.debuggers ?? items.filter((i) => i.kind === "debugger").length;
  const portsUnsupported = snap?.portsDiscovery === "unsupported";

  const renderUnsupportedNote = () => {
    const [before, after = ""] = t("devServices.portsUnsupported", { manifest: "\u0000" }).split("\u0000");
    return (
      <div class="dsv-empty" data-ports-discovery="unsupported">
        {before}<code>.teleharness/services.json</code>{after}
      </div>
    );
  };

  const handleCopyContext = async () => {
    if (typeof client?.devServicesContext !== "function") return;
    try {
      const r = await client.devServicesContext({ directory: directory || "" });
      const text = r?.text || "";
      if (text) {
        await copyText(text);
        markCopied("ctx", t("devServices.contextCopied"));
      }
    } catch {
      setNotice(t("devServices.contextFailed"), 4000);
    }
  };

  return (
    <section
      class={"dsv-card" + (compact ? " is-compact" : "")}
      data-feat="FEAT-23.3"
      aria-label={title}
    >
      <div class="dsv-head">
        <div class="dsv-title-wrap">
          <b class="dsv-title">{title}</b>
          <span class="dsv-counts">
            {runningCount > 0 && <em class="dsv-pill is-run">{t("devServices.runningCount", { count: runningCount })}</em>}
            {dbgCount > 0 && <em class="dsv-pill is-dbg">{t("devServices.debuggersCount", { count: dbgCount })}</em>}
            {items.length === 0 && !loading && <em class="dsv-pill">0</em>}
          </span>
        </div>
        <div class="dsv-head-acts">
          {items.length > 0 && (
            <button
              type="button"
              class="dsv-btn"
              onClick={handleCopyContext}
              title={t("devServices.copyContextTitle")}
            >
              {copiedId === "ctx" ? t("devServices.copied") : t("devServices.toContext")}
            </button>
          )}
          <button
            type="button"
            class="dsv-btn"
            disabled={loading}
            aria-busy={loading ? "true" : undefined}
            onClick={() => load(true)}
            aria-label={t("devServices.refreshAria")}
          >
            {loading ? "…" : "↻"}
          </button>
        </div>
      </div>

      {error && (
        <div class="dsv-err" role="alert">
          ! {error}
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        portsUnsupported ? (
          renderUnsupportedNote()
        ) : (
          <div class="dsv-empty">
            {t("devServices.emptyBefore")} <code>.teleharness/services.json</code> {t("devServices.emptyAfter")}
          </div>
        )
      )}

      {items.length > 0 && (
        <div class="dsv-list" role="list">
          {items.map((it, idx) => {
            const isRun = it.status === "running";
            const isDbg = it.kind === "debugger" || it.debuggable;
            const bindsTitle = Array.isArray(it.binds) && it.binds.length > 1 ? it.binds.join(", ") : it.bind || undefined;
            return (
              <div class={"dsv-row" + (isRun ? " is-running" : " is-stopped")} role="listitem" key={it.id ? `${it.id}:${it.bind ?? ""}:${idx}` : `dsv-${idx}`}>
                <div class="dsv-main">
                  <div class="dsv-line">
                    <span class={"dsv-state" + (isRun ? " is-run" : " is-stop")}>
                      <span aria-hidden="true">{isRun ? "●" : "○"}</span>{" "}
                      {isRun ? t("devServices.running") : t("devServices.stopped")}
                    </span>
                    <b class="dsv-name">{it.name}</b>
                    <code class="dsv-port" title={bindsTitle}>:{it.port}</code>
                    {it.label && <span class={"dsv-badge" + (it.kind === "debugger" ? " is-dbg" : it.stack === "rust" ? " is-rust" : "")}>{it.label}</span>}
                    {!directory && (it.projectHome || it.projectLabel) && <span class="dsv-proj">{it.projectHome ? t("project.home") : it.projectLabel}</span>}
                  </div>
                  {(it.description || it.cmdline) && (
                    <div class="dsv-sub" title={it.cmdline || it.description}>
                      {it.description || it.cmdline}
                    </div>
                  )}
                </div>
                <div class="dsv-acts">
                  {it.sshTunnel && (
                    <button
                      type="button"
                      class="dsv-btn"
                      onClick={async () => {
                        await copyText(it.sshTunnel);
                        markCopied(`ssh:${it.id}`, t("devServices.sshCopied", { port: it.port }));
                      }}
                    >
                      {copiedId === `ssh:${it.id}` ? "✓ SSH" : "SSH -L"}
                    </button>
                  )}
                  {it.attachSnippet && (
                    <button
                      type="button"
                      class="dsv-btn"
                      onClick={async () => {
                        await copyText(it.attachSnippet);
                        markCopied(
                          `att:${it.id}`,
                          isDbg
                            ? t("devServices.attachCopied", { name: it.name })
                            : t("devServices.urlCopied", { name: it.name }),
                        );
                      }}
                    >
                      {copiedId === `att:${it.id}` ? t("devServices.copiedShort") : isDbg ? "Attach" : "URL"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !error && items.length > 0 && portsUnsupported && renderUnsupportedNote()}
    </section>
  );
}
