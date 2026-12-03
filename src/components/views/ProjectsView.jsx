// Projects, Claude-style: a project is a folder with its chats. The list is
// derived in render from the cross-directory sessions signal (never copied
// into a second signal — that goes stale on SSE updates) merged with folders
// the user added manually. Tapping a card opens the project screen;
// system/temp folders are hidden by default.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "../views.css";
import { MenuButton } from "../Menu.jsx";
import { addUserProject, agents, explainApiError, me, sessions, userProjects } from "../../lib/store.js";
import { api } from "../../lib/api.js";
import { buildProjects, isPipelineStepSession, isSubagentSession, projectDisplayName, validateProjectDir } from "../../lib/normalize.js";
import { navigate } from "../../lib/router.js";
import { Glyph } from "../Pickers.jsx";
import { filterPickerProjects, normalizePickerProjects, ProjectMetaBadges } from "../ProjectPicker.jsx";
import DirBrowser from "../DirBrowser.jsx";
import { fmtWhen, LoadError, Modal, useSessionList } from "./HomeView.jsx";
import { locale, t } from "../../lib/i18n.js";

export function projectHref(dir) {
  return "#/project/" + encodeURIComponent(dir);
}

// P-8 / BUG-436: a path that is already a project (including via symlink alias)
// must not vanish silently — and an auto-project must not leak into the manual list.
// Returns the existing directory (original spelling) or null.
export function findExistingProject(dir, projects) {
  const norm = (p) => String(p ?? "").trim().replace(/[\\/]+$/, "").toLowerCase();
  const want = norm(dir);
  if (!want) return null;
  return (
    (projects ?? []).find(
      (p) =>
        norm(p?.directory) === want ||
        (Array.isArray(p?.aliases) && p.aliases.some((a) => norm(a) === want)),
    )?.directory ?? null
  );
}

export function pluralChats(n) {
  return t("projects.chatCount", { count: n });
}

// localStorage "teleharness.hiddenDirs": exact directory strings to hide in addition
// to the built-in system/temp rules. Reading is defensive, like prefs.
function loadHiddenDirs() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem?.("teleharness.hiddenDirs") ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function normKey(p) {
  const s = String(p ?? "").trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
}

export function AddProjectModal({ projects, onCreate, onClose }) {
  const [path, setPath] = useState("");
  const [error, setError] = useState(null);
  const [existing, setExisting] = useState(null); // directory of the duplicate
  const [checking, setChecking] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const isAdmin = me.value?.role === "admin";
  const inputRef = useRef(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const save = async () => {
    const p = path.trim();
    if (!p || checking) return;
    const err = validateProjectDir(p); // BUG-013: no relative/system paths
    if (err) {
      setError(err);
      inputRef.current?.focus();
      return;
    }
    const dup = findExistingProject(p, projects);
    if (dup) {
      setExisting(dup);
      setError(t("projects.duplicate"));
      inputRef.current?.focus();
      return;
    }
    // ISSUE-006 / BUG-436 / BUG-438: server verdict (missing drive, regular file,
    // outside tenant scope) + canonical realpath check for symlink duplicates.
    setChecking(true);
    let targetDir = p;
    let problem = null;
    try {
      const r = await api.checkDir(p);
      if (r?.ok === false) {
        problem = r.error || t("store.dir.unavailable");
      } else if (typeof r?.canonical === "string" && r.canonical.trim()) {
        targetDir = r.canonical.trim();
      }
    } catch (e) {
      if (e?.status) {
        const reason = typeof e?.body?.error === "string" ? e.body.error : "";
        if (e.status === 400 && /[а-яё]/i.test(reason)) {
          problem = `${reason[0].toUpperCase()}${reason.slice(1)}.`;
        } else {
          problem = explainApiError(e, t("store.dir.addFailed"));
        }
      }
    }
    setChecking(false);
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    if (targetDir !== p) {
      const canonDup = findExistingProject(targetDir, projects);
      if (canonDup) {
        setExisting(canonDup);
        setError(t("projects.duplicate"));
        inputRef.current?.focus();
        return;
      }
    }
    onCreate(targetDir);
  };
  return (
    <Modal title={t("projects.newProject")} onClose={onClose}>
      <p class="modal-text">{t("projects.newProjectText")}</p>
      <div class="pp-modal-input-row">
        <input
          ref={inputRef} class="modal-input" value={path}
          placeholder={t("projects.folderPlaceholder")} spellcheck="false"
          aria-label={t("projects.folder")}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "project-dir-error" : "project-dir-hint"}
          onInput={(e) => {
            setPath(e.currentTarget.value);
            setError(null);
            setExisting(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
        {isAdmin && (
          <button
            type="button"
            class="btn"
            aria-expanded={browsing ? "true" : "false"}
            onClick={() => setBrowsing((v) => !v)}
          >
            {browsing ? t("projects.hideFolders") : t("workspaces.browseFolders")}
          </button>
        )}
      </div>
      {isAdmin && browsing && (
        <div style="margin:8px 0">
          <DirBrowser
            initialPath={path.trim()}
            selectLabel={t("projects.pickFolder")}
            onSelect={(dir) => {
              setPath(dir);
              setError(null);
              setExisting(null);
              setBrowsing(false);
              inputRef.current?.focus();
            }}
          />
        </div>
      )}
      {error ? (
        <p class="modal-error" id="project-dir-error" role="alert">
          {error}
          {existing && (
            <>
              {" "}
              <button
                class="link-btn" type="button"
                onClick={() => {
                  onClose?.();
                  navigate("/project/" + encodeURIComponent(existing));
                }}
              >
                {t("projects.openExisting")}
              </button>
            </>
          )}
        </p>
      ) : (
        <p class="modal-hint" id="project-dir-hint">{t("projects.folderHint")}</p>
      )}
      <div class="modal-actions">
        <button class="btn" type="button" onClick={onClose}>{t("common.cancel")}</button>
        <button class="btn-primary" type="button" onClick={save} disabled={!path.trim() || checking} aria-busy={checking ? "true" : undefined}>
          {checking ? t("projects.checking") : t("projects.create")}
        </button>
      </div>
    </Modal>
  );
}

const FILTERS = [
  { id: "all", labelKey: "projects.filter.all" },
  { id: "git", labelKey: "projects.filter.git" },
  { id: "openspec", labelKey: "projects.filter.openspec" },
  { id: "pinned", labelKey: "projects.filter.pinned" },
];

export default function ProjectsView() {
  const [loadState, retry] = useSessionList();
  const [adding, setAdding] = useState(false);
  const [wsProjects, setWsProjects] = useState([]);
  const [wsRefreshing, setWsRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const isAdmin = me.value?.role === "admin";

  const loadWorkspaces = async (refresh = false) => {
    if (refresh) setWsRefreshing(true);
    try {
      const r = await api.workspaces(refresh ? { refresh: true } : undefined);
      if (Array.isArray(r?.projects)) setWsProjects(r.projects);
    } catch {
      // Graceful fallback to sessions + local userProjects
    } finally {
      setWsRefreshing(false);
    }
  };

  useEffect(() => {
    void loadWorkspaces(false);
  }, []);

  const hiddenDirs = loadHiddenDirs();
  const hiddenSet = new Set(hiddenDirs.map((d) => normKey(d)));
  const sessionProjects = buildProjects(
    sessions.value.filter((s) => !isSubagentSession(s, agents.value) && !isPipelineStepSession(s)),
    { hidden: hiddenDirs, extraDirs: userProjects.value },
  );

  // BUG-413: map symlink aliases from server Workspace Registry to canonical directory
  const aliasToCanon = useMemo(() => {
    const map = new Map();
    for (const w of wsProjects) {
      if (!w?.directory) continue;
      const canonKey = normKey(w.directory);
      map.set(canonKey, w.directory);
      if (Array.isArray(w.aliases)) {
        for (const a of w.aliases) {
          const ak = normKey(a);
          if (ak) map.set(ak, w.directory);
        }
      }
    }
    return map;
  }, [wsProjects]);

  const manual = new Set(
    userProjects.value.map((d) => normKey(aliasToCanon.get(normKey(d)) || d)),
  );
  const curLocale = locale();

  const list = useMemo(() => {
    const byKey = new Map();
    for (const p of sessionProjects) {
      const rawKey = normKey(p.directory);
      const mappedDir = aliasToCanon.get(rawKey) || p.directory;
      const key = normKey(mappedDir);
      if (hiddenSet.has(key) || hiddenSet.has(rawKey)) continue;
      const prev = byKey.get(key);
      if (prev) {
        prev.count = (prev.count || 0) + (p.count || 0);
        prev.lastUpdated = Math.max(prev.lastUpdated || 0, p.lastUpdated || 0);
        if (rawKey !== key) {
          const nextAliases = new Set(Array.isArray(prev.aliases) ? prev.aliases : []);
          nextAliases.add(p.directory);
          prev.aliases = [...nextAliases];
        }
      } else {
        const aliases = rawKey !== key ? [p.directory] : [];
        byKey.set(key, {
          ...p,
          directory: mappedDir,
          path: mappedDir,
          ...(aliases.length ? { aliases } : {}),
        });
      }
    }
    for (const w of wsProjects) {
      if (!w?.directory) continue;
      const key = normKey(w.directory);
      if (hiddenSet.has(key)) continue;
      const existing = byKey.get(key);
      if (existing) {
        const mergedAliases = [...new Set([...(existing.aliases ?? []), ...(w.aliases ?? [])])];
        byKey.set(key, {
          ...existing,
          ...w,
          directory: w.directory,
          path: w.pathHint || existing.path || w.directory,
          count: existing.count > 0 ? existing.count : Number(w.sessionCount ?? 0),
          lastUpdated: existing.lastUpdated,
          ...(mergedAliases.length ? { aliases: mergedAliases } : {}),
        });
      } else {
        byKey.set(key, {
          ...w,
          path: w.pathHint || w.directory,
          count: Number(w.sessionCount ?? 0),
          lastUpdated: 0,
        });
      }
    }
    const merged = normalizePickerProjects([...byKey.values()]);
    merged.sort((a, b) => {
      if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
      if ((b.lastUpdated || 0) !== (a.lastUpdated || 0)) return (b.lastUpdated || 0) - (a.lastUpdated || 0);
      if ((b.count || 0) !== (a.count || 0)) return (b.count || 0) - (a.count || 0);
      return String(a.displayLabel || a.name).localeCompare(String(b.displayLabel || b.name), curLocale);
    });
    return merged;
  }, [sessionProjects, wsProjects, aliasToCanon, hiddenDirs.join("|"), curLocale]);

  const filtered = useMemo(() => {
    let items = list;
    if (filter === "git") items = items.filter((p) => p.isGit);
    else if (filter === "openspec") items = items.filter((p) => p.hasOpenspec);
    else if (filter === "pinned") items = items.filter((p) => p.pinned || manual.has(normKey(p.directory)));
    return filterPickerProjects(items, search);
  }, [list, filter, search, userProjects.value, aliasToCanon]);

  // A failed load with no chats leaves only the manual folders — that is not
  // the real list, so the error wins (P-2).
  const failed = loadState === "error";

  return (
    <div class="page">
      <header class="page-header">
        <MenuButton />
        <h1>{t("common.projects")}</h1>
        <button class="icon-btn page-action" type="button" onClick={() => setAdding(true)} aria-label={t("projects.add")}>
          <Glyph name="plus" size={22} />
        </button>
      </header>
      {loadState === "loading" ? (
        <div class="sk-list" role="status" aria-label={t("projects.loading")}>
          {[0, 1, 2].map((i) => (
            <div class="sk-row sk-card" key={i}>
              <div class="sk sk-title" />
              <div class="sk sk-meta" />
            </div>
          ))}
        </div>
      ) : failed ? (
        <LoadError what={t("projects.what")} onRetry={retry} />
      ) : list.length === 0 ? (
        <div class="empty">
          <p class="hint">{t("projects.empty")}</p>
          <div class="proj-empty-actions">
            <button class="btn-primary empty-cta" type="button" onClick={() => setAdding(true)}>
              <Glyph name="plus" /> {t("projects.add")}
            </button>
            {isAdmin && (
              <a class="btn" href="#/settings/workspaces">{t("projects.configureRoots")}</a>
            )}
          </div>
        </div>
      ) : (
        <>
          <div class="proj-toolbar" data-feat="FEAT-23.1">
            <div class="proj-search-row">
              <input
                type="search"
                class="proj-search-input"
                aria-label={t("projects.searchAria")}
                placeholder={t("projectPicker.searchPlaceholder")}
                value={search}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
              <button
                type="button"
                class="btn"
                disabled={wsRefreshing}
                title={t("projects.rescanTitle")}
                onClick={() => loadWorkspaces(true)}
              >
                {wsRefreshing ? t("workspaces.scanning") : t("projects.scan")}
              </button>
              {isAdmin && (
                <a class="btn" href="#/settings/workspaces" title={t("projects.rootsTitle")}>
                  {t("projects.roots")}
                </a>
              )}
            </div>
            <div class="proj-filter-chips" role="group" aria-label={t("projects.filterAria")}>
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  class={"proj-chip" + (filter === f.id ? " is-on" : "")}
                  aria-pressed={filter === f.id ? "true" : "false"}
                  onClick={() => setFilter(f.id)}
                >
                  {t(f.labelKey)}
                </button>
              ))}
            </div>
          </div>

          {filtered.length === 0 ? (
            <div class="empty">
              <p class="hint">{t("projects.noFilterMatch")}</p>
              <button class="btn" type="button" onClick={() => { setSearch(""); setFilter("all"); }}>
                {t("projects.resetFilter")}
              </button>
            </div>
          ) : (
            <ul class="card-list">
              {filtered.map((p) => (
                <li key={p.directory} class="card project-card">
                  <a class="project-head" href={projectHref(p.directory)}>
                    <div class="set-main">
                      <div class="project-name">
                        {p.displayLabel || projectDisplayName(p.directory)}
                        {manual.has(normKey(p.directory)) && <span class="project-tag">{t("projects.manualTag")}</span>}
                      </div>
                      <ProjectMetaBadges project={p} />
                      <div class="project-path">{p.path || p.directory}</div>
                      <div class="set-value">
                        {p.count > 0 ? pluralChats(p.count) : t("projects.noChats")}
                        {p.lastUpdated > 0 && <> · {fmtWhen(p.lastUpdated)}</>}
                      </div>
                    </div>
                    <span class="project-chevron">
                      <Glyph name="chevron" size={18} />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p class="footnote">{t("projects.footnoteWorkspaces")}</p>
      {adding && (
        <AddProjectModal
          projects={list}
          onClose={() => setAdding(false)}
          onCreate={(dir) => {
            addUserProject(dir);
            api.workspaceAddPin(dir).then(() => loadWorkspaces(false), () => {});
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}
