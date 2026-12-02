// FEAT-23.1: Безопасный read-only серверный браузер папок (admin-only)
// для AddProjectModal и секции «Настройки → Проекты (Workspace Roots)».
import { useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";
import "./project-picker.css";

export default function DirBrowser({
  initialPath = "",
  onSelect,
  selectLabel = t("dirBrowser.selectFolder"),
  apiClient = api,
}) {
  const [curPath, setCurPath] = useState(initialPath || "");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("");

  const load = async (target) => {
    setLoading(true);
    setError(null);
    try {
      const r = await apiClient.workspaceBrowse(target || "");
      setData(r);
      setCurPath(r.path || target || "");
      setFilter("");
    } catch (err) {
      setError(err?.body?.error || err?.message || t("dirBrowser.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(initialPath || "");
  }, [initialPath]);

  const entries = useMemo(() => {
    const list = data?.entries ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) => e.name.toLowerCase().includes(q));
  }, [data, filter]);

  return (
    <div class="db-box" data-dir-browser="">
      <div class="db-head">
        <button
          type="button"
          class="pp-icon-btn"
          disabled={loading || !data?.parent}
          aria-label={t("dirBrowser.upAria")}
          title={t("dirBrowser.upAria")}
          onClick={() => data?.parent && load(data.parent)}
        >
          ↑
        </button>
        <span class="db-path" title={data?.path || curPath}>
          {loading ? t("dirBrowser.reading") : (data?.path || curPath || "/")}
        </span>
      </div>

      {error ? (
        <div class="pp-empty" role="alert">
          {error}
          {data?.parent && (
            <>
              {" "}
              <button type="button" class="link-btn" onClick={() => load(data.parent)}>{t("dirBrowser.up")}</button>
            </>
          )}
        </div>
      ) : (
        <>
          <input
            type="search"
            class="db-filter"
            value={filter}
            placeholder={t("dirBrowser.filterPlaceholder")}
            aria-label={t("dirBrowser.filterAria")}
            onInput={(e) => setFilter(e.currentTarget.value)}
          />
          <ul class="db-list" role="list">
            {loading ? (
              <li class="pp-empty">{t("dirBrowser.loadingSubs")}</li>
            ) : entries.length === 0 ? (
              <li class="pp-empty">
                {filter.trim() ? t("dirBrowser.emptyFiltered") : t("dirBrowser.empty")}
              </li>
            ) : (
              entries.map((ent) => (
                <li key={ent.path}>
                  <button
                    type="button"
                    class="db-row"
                    onClick={() => load(ent.path)}
                  >
                    <span class="db-name">📁 {ent.name}</span>
                    <span class="pp-badges">
                      {ent.isGit && <span class="pp-badge is-git">git</span>}
                      {ent.hasOpenspec && <span class="pp-badge is-spec">OpenSpec</span>}
                      {ent.stacks?.includes("rust") && <span class="pp-badge is-rust">Rust</span>}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
          <div class="db-foot">
            <span class="pp-badges">
              {data?.current?.isGit && <span class="pp-badge is-git">⎇ {data.current.branch || "git"}</span>}
              {data?.current?.hasOpenspec && <span class="pp-badge is-spec">OpenSpec</span>}
              {data?.current?.stacks?.includes("rust") && <span class="pp-badge is-rust">Rust</span>}
            </span>
            <button
              type="button"
              class="btn-primary"
              disabled={loading || !data?.path}
              onClick={() => data?.path && onSelect?.(data.path)}
            >
              {selectLabel}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
