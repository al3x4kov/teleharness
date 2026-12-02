// FEAT-23.1: Секция «Настройки → Проекты (Workspace Roots)» — admin-only.
// Управление корневыми каталогами автообнаружения git/openspec-проектов.
import { useEffect, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { setNotice } from "../../lib/store.js";
import DirBrowser from "../DirBrowser.jsx";
import "../project-picker.css";

export default function WorkspacesSection({ apiClient = api }) {
  const [roots, setRoots] = useState([]);
  const [meta, setMeta] = useState({ scannedAt: null, discoveredCount: 0, truncated: false });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [newPath, setNewPath] = useState("");
  const [newDepth, setNewDepth] = useState(3);
  const [showBrowser, setShowBrowser] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await apiClient.workspacesConfig();
      setRoots(Array.isArray(r?.roots) ? r.roots : []);
      setMeta({
        scannedAt: r?.scannedAt ?? null,
        discoveredCount: r?.discoveredCount ?? 0,
        truncated: Boolean(r?.truncated),
      });
    } catch (err) {
      setError(err?.body?.error || err?.message || t("workspaces.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const persist = async (nextRoots, okMsg) => {
    setSaving(true);
    setError(null);
    try {
      const r = await apiClient.workspacesSaveConfig(nextRoots);
      setRoots(Array.isArray(r?.roots) ? r.roots : nextRoots);
      setMeta({
        scannedAt: r?.scannedAt ?? null,
        discoveredCount: r?.discoveredCount ?? 0,
        truncated: Boolean(r?.truncated),
      });
      if (okMsg) setNotice(okMsg);
      return true;
    } catch (err) {
      setError(err?.body?.error || err?.message || t("workspaces.saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addRoot = async (pathStr = newPath) => {
    const p = String(pathStr ?? "").trim();
    if (!p || saving) return;
    const ok = await persist([...roots, { path: p, maxDepth: Number(newDepth) || 3 }], t("workspaces.rootAdded"));
    if (ok) {
      setNewPath("");
      setShowBrowser(false);
    }
  };

  const removeRoot = async (idx) => {
    const next = roots.filter((_, i) => i !== idx);
    await persist(next, t("workspaces.rootRemoved"));
  };

  const changeDepth = async (idx, depth) => {
    const next = roots.map((r, i) => (i === idx ? { ...r, maxDepth: Number(depth) || 3 } : r));
    await persist(next, t("workspaces.depthUpdated"));
  };

  const rescan = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = await apiClient.workspaces({ refresh: true });
      setMeta({
        scannedAt: r?.scannedAt ?? new Date().toISOString(),
        discoveredCount: (r?.projects ?? []).filter((p) => p.source === "discovered").length,
        truncated: Boolean(r?.truncated),
      });
      setNotice(t("workspaces.scanDone", { count: (r?.projects ?? []).length }));
    } catch (err) {
      setError(err?.body?.error || err?.message || t("workspaces.rescanFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="set-panel" data-workspaces-section="">
      <p class="set-lead">
        {t("workspaces.lead")}
      </p>

      {error && <p class="modal-error" role="alert">{error}</p>}

      {loading ? (
        <p class="hint">{t("workspaces.loading")}</p>
      ) : (
        <>
          <div class="ws-root-actions" style="margin-bottom: 12px;">
            <button type="button" class="btn" disabled={saving} onClick={rescan}>
              {saving ? t("workspaces.scanning") : t("workspaces.rescan")}
            </button>
            <span class="ws-root-meta">
              {t("workspaces.foundInRoots", { count: meta.discoveredCount })}
              {meta.truncated ? ` ${t("workspaces.limitReached")}` : ""}
            </span>
          </div>

          {roots.length === 0 ? (
            <p class="hint">{t("workspaces.empty")}</p>
          ) : (
            roots.map((r, idx) => (
              <div class="ws-root-card" key={r.path}>
                <div class="ws-root-main">
                  <div class="ws-root-path">{r.path}</div>
                  <div class="ws-root-meta">{t("workspaces.searchDepth", { depth: r.maxDepth ?? 3 })}</div>
                </div>
                <div class="ws-root-actions">
                  <select
                    class="ws-depth-select"
                    aria-label={t("workspaces.depthFor", { path: r.path })}
                    value={String(r.maxDepth ?? 3)}
                    disabled={saving}
                    onChange={(e) => changeDepth(idx, e.currentTarget.value)}
                  >
                    <option value="1">{t("workspaces.depthOption", { n: 1 })}</option>
                    <option value="2">{t("workspaces.depthOption", { n: 2 })}</option>
                    <option value="3">{t("workspaces.depthOption", { n: 3 })}</option>
                    <option value="4">{t("workspaces.depthOption", { n: 4 })}</option>
                  </select>
                  <button
                    type="button"
                    class="btn is-danger-outline"
                    disabled={saving}
                    onClick={() => removeRoot(idx)}
                  >
                    {t("project.removeBtn")}
                  </button>
                </div>
              </div>
            ))
          )}

          <div class="ws-add-row">
            <input
              type="text"
              class="proj-search-input"
              value={newPath}
              placeholder={t("workspaces.pathPlaceholder")}
              aria-label={t("workspaces.pathAria")}
              spellcheck="false"
              onInput={(e) => setNewPath(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && addRoot()}
            />
            <select
              class="ws-depth-select"
              aria-label={t("workspaces.newDepthAria")}
              value={String(newDepth)}
              onChange={(e) => setNewDepth(Number(e.currentTarget.value) || 3)}
            >
              <option value="1">{t("workspaces.depthOption", { n: 1 })}</option>
              <option value="2">{t("workspaces.depthOption", { n: 2 })}</option>
              <option value="3">{t("workspaces.depthOption", { n: 3 })}</option>
              <option value="4">{t("workspaces.depthOption", { n: 4 })}</option>
            </select>
            <button type="button" class="btn" onClick={() => setShowBrowser((v) => !v)}>
              {showBrowser ? t("workspaces.hideBrowser") : t("workspaces.browseFolders")}
            </button>
            <button type="button" class="btn-primary" disabled={saving || !newPath.trim()} onClick={() => addRoot()}>
              {t("workspaces.addRoot")}
            </button>
          </div>

          {showBrowser && (
            <DirBrowser
              initialPath={newPath || ""}
              selectLabel={t("workspaces.addThisRoot")}
              apiClient={apiClient}
              onSelect={(picked) => {
                setNewPath(picked);
                void addRoot(picked);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
