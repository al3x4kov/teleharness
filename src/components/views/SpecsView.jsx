// FEAT-21.1: OpenSpec Workbench + коннектор Beads.
// Работает в двух режимах:
//  1) Страница проекта (#/specs?directory=…&change=…&tab=…) — 1 <h1>
//  2) Встроенная сводка на Доске (#/board/specs, prop embedded=true) — <h2>
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "../views.css";
import "../board.css";
import "../specs.css";
import { api } from "../../lib/api.js";
import { hashDirectory } from "../../lib/git-client.js";
import { t } from "../../lib/i18n.js";
import { navigate, parseQuery } from "../../lib/router.js";
import { connection, createAndOpen, explainApiError, me, saveDraft, setNotice } from "../../lib/store.js";
import { wtApi } from "../../lib/worktree-client.js";
import Markdown from "../chat/Markdown.jsx";
import { Modal } from "./HomeView.jsx";
import ProjectPicker from "../ProjectPicker.jsx";

export function driftBadge(drift) {
  if (!drift) return null;
  if (!drift.available || drift.status === "not_git") {
    return { cls: "is-muted", icon: "○", text: t("specs.drift.notGit") };
  }
  if (drift.status === "conflict") {
    return { cls: "is-err", icon: "✕", text: t("specs.drift.conflict") };
  }
  if (drift.status === "drifted") {
    const n = drift.commitsBehind ?? 0;
    return { cls: "is-warn", icon: "!", text: n > 0 ? t("specs.drift.behindCount", { n }) : t("specs.drift.behind") };
  }
  if (drift.status === "dirty") {
    return { cls: "is-warn", icon: "✎", text: t("specs.drift.dirty") };
  }
  if (drift.status === "untracked") {
    return { cls: "is-muted", icon: "◌", text: t("specs.drift.untracked") };
  }
  return { cls: "is-ok", icon: "✓", text: t("specs.drift.synced") };
}

export function buildWorkPrompt(detail) {
  const open = (detail?.tasks?.items ?? []).filter((it) => !it.checked);
  const lines = [
    t("specs.prompt.workIntro", { id: detail.id, relPath: detail.relPath }),
    t("specs.prompt.workReview", { relPath: detail.relPath }),
  ];
  if (open.length > 0) {
    lines.push("", t("specs.prompt.workOpenTasks", { relPath: detail.relPath, count: open.length }));
    for (const it of open.slice(0, 12)) {
      lines.push(`- [ ] ${it.text}`);
    }
    if (open.length > 12) lines.push(t("specs.prompt.workMore", { count: open.length - 12 }));
  }
  lines.push("", t("specs.prompt.workOutro"));
  return lines.join("\n");
}

export function buildFixSpecPrompt(detail) {
  const errs = detail?.validation?.errors ?? [];
  const warns = detail?.validation?.warnings ?? [];
  const lines = [
    t("specs.prompt.fixIntro", { id: detail.id, relPath: detail.relPath }),
  ];
  if (errs.length > 0) {
    lines.push("", t("specs.prompt.fixErrors"));
    for (const e of errs) lines.push(`- ${e.file}: ${e.message}`);
  }
  if (warns.length > 0) {
    lines.push("", t("specs.prompt.fixWarnings"));
    for (const w of warns) lines.push(`- ${w.file}: ${w.message}`);
  }
  lines.push("", t("specs.prompt.fixOutro"));
  return lines.join("\n");
}

export function buildBeadsPrompt(bead) {
  const lines = [
    t("specs.prompt.beadsIntro", { id: bead.id, title: bead.title }),
  ];
  if (bead.description) lines.push("", bead.description);
  lines.push("", t("specs.prompt.beadsOutro"));
  return lines.join("\n");
}

export function projectSpecsHash(directory, { change, tab } = {}) {
  const q = new URLSearchParams();
  if (directory) q.set("directory", directory);
  if (change) q.set("change", change);
  if (tab) q.set("tab", tab);
  return `/specs?${q.toString()}`;
}

function renderInlineCode(text) {
  const s = String(text ?? "");
  if (!s.includes("`")) return s;
  const parts = s.split(/(`[^`]+`)/g);
  return parts.map((p, i) =>
    p.length >= 2 && p.startsWith("`") && p.endsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : p
  );
}

function ValidationBadge({ validation }) {
  if (!validation) return null;
  if (validation.ok) {
    return <span class="sp-badge is-ok">✓ {t("specs.validation.ok")}</span>;
  }
  const n = validation.errorsCount ?? validation.errors?.length ?? 0;
  return <span class="sp-badge is-err">! {t("specs.validation.issues", { count: n })}</span>;
}

export default function SpecsView({ embedded = false, apiClient = api } = {}) {
  const query = parseQuery();
  const initialDir = embedded ? "" : (hashDirectory() || query.directory || "");
  const [directory, setDirectory] = useState(initialDir);
  const [tab, setTab] = useState(() => {
    const qtab = query.tab;
    return ["changes", "specs", "archive", "beads"].includes(qtab) ? qtab : "changes";
  });
  const [search, setSearch] = useState("");

  // Overview state (embedded mode on #/board/specs)
  const [overview, setOverview] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(embedded);
  const [overviewError, setOverviewError] = useState(null);
  const [ovProject, setOvProject] = useState("");
  const [ovKind, setOvKind] = useState("changes"); // changes | specs | archived
  const [ovStatus, setOvStatus] = useState("all"); // all | errors | ready | in-progress

  // Project scan state
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [errorStatus, setErrorStatus] = useState(null);

  // Selected change / canonical spec detail
  const [selectedId, setSelectedId] = useState(query.change || null);
  const [selectedArchived, setSelectedArchived] = useState(query.tab === "archive");
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailSubtab, setDetailSubtab] = useState("tasks");
  const [conflictBanner, setConflictBanner] = useState(null);
  const [togglingLine, setTogglingLine] = useState(null);

  // Canonical spec detail
  const [specDetail, setSpecDetail] = useState(null);
  const [specLoading, setSpecLoading] = useState(false);

  // Beads state
  const [beads, setBeads] = useState(null);
  const [beadsLoading, setBeadsLoading] = useState(false);
  const [beadsError, setBeadsError] = useState(null);

  // Modals & action busy flags
  const [archiveModal, setArchiveModal] = useState(null); // { id, collision?: { targetName, suggestedSuffix }, busy }
  const [initModal, setInitModal] = useState(false);
  const [initBusy, setInitBusy] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [wsProjects, setWsProjects] = useState([]);

  const mountedRef = useRef(true);
  const directoryRef = useRef(initialDir);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const overviewReqIdRef = useRef(0);
  const projectReqIdRef = useRef(0);
  const detailReqIdRef = useRef(0);
  const specReqIdRef = useRef(0);
  const beadsReqIdRef = useRef(0);
  const detailPaneRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      overviewReqIdRef.current += 1;
      projectReqIdRef.current += 1;
      detailReqIdRef.current += 1;
      specReqIdRef.current += 1;
      beadsReqIdRef.current += 1;
    };
  }, []);

  const offline = connection.value.state === "offline";
  const isAdmin = me.value?.role === "admin";

  useEffect(() => {
    if (embedded || typeof apiClient?.workspaces !== "function") return undefined;
    let alive = true;
    apiClient.workspaces().then((r) => {
      if (alive && Array.isArray(r?.projects)) setWsProjects(r.projects);
    }, () => {});
    return () => { alive = false; };
  }, [embedded]);

  // Sync directory/tab/change when hash changes in standalone mode (BUG-488)
  useEffect(() => {
    if (embedded) return;
    const syncFromHash = () => {
      const q = parseQuery();
      const nextDir = hashDirectory() || q.directory || "";
      const dirChanged = directoryRef.current !== nextDir;
      const validTab = q.tab && ["changes", "specs", "archive", "beads"].includes(q.tab) ? q.tab : null;
      if (dirChanged) {
        directoryRef.current = nextDir;
        projectReqIdRef.current += 1;
        detailReqIdRef.current += 1;
        specReqIdRef.current += 1;
        beadsReqIdRef.current += 1;
        setDirectory(nextDir);
        setProject(null);
        setError(null);
        setErrorStatus(null);
        setDetail(null);
        setDetailLoading(false);
        setSpecDetail(null);
        setSpecLoading(false);
        setBeads(null);
        setBeadsError(null);
        setConflictBanner(null);
        setSearch("");
        const nextSel = q.change || null;
        selectedIdRef.current = nextSel;
        setSelectedId(nextSel);
        setSelectedArchived(validTab === "archive");
      } else if (q.change) {
        selectedIdRef.current = q.change;
        setSelectedId(q.change);
        setSelectedArchived(validTab === "archive");
      }
      if (validTab) {
        setTab(validTab);
      } else if (q.change || dirChanged) {
        setTab("changes");
      }
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, [embedded]);

  const loadOverview = async (refresh = false) => {
    const reqId = ++overviewReqIdRef.current;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const r = await apiClient.specsOverview({ refresh });
      if (!mountedRef.current || reqId !== overviewReqIdRef.current) return;
      setOverview(r);
    } catch (err) {
      if (!mountedRef.current || reqId !== overviewReqIdRef.current) return;
      setOverviewError(explainApiError(err, t("specs.err.loadOverview")));
    } finally {
      if (mountedRef.current && reqId === overviewReqIdRef.current) setOverviewLoading(false);
    }
  };

  const loadProject = async (dir, { keepSelection = true } = {}) => {
    const reqId = ++projectReqIdRef.current;
    if (!dir) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    try {
      const r = await apiClient.specsList(dir, { drift: true });
      if (!mountedRef.current || reqId !== projectReqIdRef.current) return;
      setProject(r);
      if (!keepSelection) {
        const first = r.changes?.[0]?.id ?? null;
        selectedIdRef.current = first;
        setSelectedId(first);
        setSelectedArchived(false);
      } else if (!selectedIdRef.current && r.changes?.length) {
        selectedIdRef.current = r.changes[0].id;
        setSelectedId(r.changes[0].id);
        setSelectedArchived(false);
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== projectReqIdRef.current) return;
      const msg = err?.status === 403
        ? t("specs.err.forbidden")
        : explainApiError(err, t("specs.err.loadProject"));
      setError(msg);
      setErrorStatus(err?.status ?? null);
      setProject(null);
    } finally {
      if (mountedRef.current && reqId === projectReqIdRef.current) setLoading(false);
    }
  };

  const loadChangeDetail = async (id, dir, archived = false) => {
    const reqId = ++detailReqIdRef.current;
    if (!id || !dir) {
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    setConflictBanner(null);
    try {
      const r = await apiClient.specChange(id, dir, { archived });
      if (!mountedRef.current || reqId !== detailReqIdRef.current) return;
      setDetail(r);
    } catch (err) {
      if (!mountedRef.current || reqId !== detailReqIdRef.current) return;
      setDetail(null);
      setNotice(explainApiError(err, t("specs.err.loadChange")), 7000);
    } finally {
      if (mountedRef.current && reqId === detailReqIdRef.current) setDetailLoading(false);
    }
  };

  const loadCanonicalSpec = async (id, dir) => {
    const reqId = ++specReqIdRef.current;
    if (!id || !dir) {
      setSpecDetail(null);
      setSpecLoading(false);
      return;
    }
    setSpecLoading(true);
    try {
      const r = await apiClient.specCanonical(id, dir);
      if (!mountedRef.current || reqId !== specReqIdRef.current) return;
      setSpecDetail(r);
    } catch (err) {
      if (!mountedRef.current || reqId !== specReqIdRef.current) return;
      setSpecDetail({ error: explainApiError(err, t("specs.err.loadSpec")) });
    } finally {
      if (mountedRef.current && reqId === specReqIdRef.current) setSpecLoading(false);
    }
  };

  const loadBeads = async (dir) => {
    const reqId = ++beadsReqIdRef.current;
    if (!dir) {
      setBeadsLoading(false);
      return;
    }
    if (!isAdmin) {
      setBeadsError(t("specs.beads.adminOnly"));
      setBeads(null);
      setBeadsLoading(false);
      return;
    }
    setBeadsLoading(true);
    setBeadsError(null);
    try {
      const r = await apiClient.beadsList(dir);
      if (!mountedRef.current || reqId !== beadsReqIdRef.current) return;
      setBeads(r);
    } catch (err) {
      if (!mountedRef.current || reqId !== beadsReqIdRef.current) return;
      const msg = err?.status === 403
        ? t("specs.beads.adminOnly")
        : explainApiError(err, t("specs.beads.checkFailed"));
      setBeadsError(msg);
      setBeads(null);
    } finally {
      if (mountedRef.current && reqId === beadsReqIdRef.current) setBeadsLoading(false);
    }
  };

  useEffect(() => {
    if (embedded) void loadOverview(false);
  }, [embedded]);

  useEffect(() => {
    if (!embedded && directory) void loadProject(directory, { keepSelection: true });
  }, [embedded, directory]);

  useEffect(() => {
    if (!embedded && directory && selectedId && (tab === "changes" || tab === "archive")) {
      void loadChangeDetail(selectedId, directory, selectedArchived);
    }
  }, [embedded, directory, selectedId, selectedArchived, tab]);

  useEffect(() => {
    if (!embedded && directory && tab === "beads") {
      void loadBeads(directory);
    }
  }, [embedded, directory, tab, isAdmin]);

  // BUG-439: reset internal scroll of sticky detail pane when switching items
  useEffect(() => {
    if (detailPaneRef.current) detailPaneRef.current.scrollTop = 0;
  }, [detail?.id, specDetail?.id]);

  const filteredChanges = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = project?.changes ?? [];
    if (!q) return list;
    return list.filter((c) => c.id.toLowerCase().includes(q) || (c.title || "").toLowerCase().includes(q));
  }, [project, search]);

  const filteredSpecs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = project?.specs ?? [];
    if (!q) return list;
    return list.filter((s) => s.id.toLowerCase().includes(q) || (s.title || "").toLowerCase().includes(q));
  }, [project, search]);

  const filteredArchive = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = project?.archive ?? [];
    if (!q) return list;
    return list.filter((a) => a.id.toLowerCase().includes(q) || (a.title || "").toLowerCase().includes(q));
  }, [project, search]);

  // Interactive tasks.md checkbox with optimistic sha256 lock
  const handleToggleTask = async (item) => {
    if (offline || !detail || detail.archived || togglingLine != null) return;
    const nextChecked = !item.checked;
    setTogglingLine(item.line);
    setConflictBanner(null);
    try {
      const r = await apiClient.specToggleTask(detail.id, directory, {
        line: item.line,
        checked: nextChecked,
        sha256: detail.tasksSha256,
      });
      const nextBlockers = (prev) => {
        const rest = (prev.archiveBlockers ?? []).filter((b) => b.code !== "open_tasks" && b.code !== "empty_tasks");
        const remaining = r.tasks.total - r.tasks.done;
        if (r.tasks.total === 0) return [{ code: "empty_tasks", message: t("specs.tasks.empty") }, ...rest];
        if (remaining > 0) return [{ code: "open_tasks", message: t("specs.tasks.remaining", { remaining, total: r.tasks.total }) }, ...rest];
        return rest;
      };
      setDetail((prev) => {
        if (!prev) return prev;
        const blockers = nextBlockers(prev);
        return {
          ...prev,
          tasks: r.tasks,
          tasksSha256: r.sha256,
          archiveBlockers: blockers,
          archiveReady: blockers.length === 0 && r.tasks.done === r.tasks.total && r.tasks.total > 0 && prev.validation?.ok && !prev.busy && !prev.drift?.hasConflicts,
        };
      });
      setProject((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          changes: prev.changes.map((c) => (c.id === detail.id ? { ...c, tasks: { done: r.tasks.done, total: r.tasks.total, percent: r.tasks.percent } } : c)),
        };
      });
    } catch (err) {
      if (err?.status === 409) {
        setConflictBanner({
          message: err?.body?.error || t("specs.tasks.conflict"),
          freshTasks: err?.body?.tasks ?? null,
          freshSha: err?.body?.sha256 ?? null,
        });
      } else {
        setNotice(explainApiError(err, t("specs.tasks.toggleFailed")), 8000);
      }
    } finally {
      setTogglingLine(null);
    }
  };

  const applyFreshFromDisk = () => {
    if (conflictBanner?.freshTasks && conflictBanner?.freshSha) {
      const ft = conflictBanner.freshTasks;
      setDetail((prev) => {
        if (!prev) return prev;
        const rest = (prev.archiveBlockers ?? []).filter((b) => b.code !== "open_tasks" && b.code !== "empty_tasks");
        const rem = ft.total - ft.done;
        const blockers = ft.total === 0
          ? [{ code: "empty_tasks", message: t("specs.tasks.empty") }, ...rest]
          : rem > 0
            ? [{ code: "open_tasks", message: t("specs.tasks.remaining", { remaining: rem, total: ft.total }) }, ...rest]
            : rest;
        return {
          ...prev,
          tasks: ft,
          tasksSha256: conflictBanner.freshSha,
          archiveBlockers: blockers,
          archiveReady: blockers.length === 0 && ft.done === ft.total && ft.total > 0 && prev.validation?.ok && !prev.busy && !prev.drift?.hasConflicts,
        };
      });
      setConflictBanner(null);
    } else if (detail) {
      void loadChangeDetail(detail.id, directory, detail.archived);
    }
  };

  // Start chat in worktree (or plain chat fallback if non-git)
  const startInChat = async ({ prompt, worktree = false, branchHint = "" }) => {
    if (launching || !directory) return;
    setLaunching(true);
    try {
      const session = await createAndOpen({ directory });
      if (session?.id) {
        saveDraft(session.id, prompt);
        if (worktree && project?.isGit) {
          try {
            await wtApi.pending(session.id, { on: true, ...(branchHint ? { branchHint } : {}) });
          } catch {
            setNotice(t("specs.chat.noWorktreeNotice"), 6000);
          }
        }
      }
    } catch (err) {
      setNotice(explainApiError(err, t("home.createFailed")), 9000);
    } finally {
      setLaunching(false);
    }
  };

  const handleArchiveConfirm = async (suffix = "") => {
    if (!archiveModal || archiveModal.busy || !directory) return;
    setArchiveModal((m) => (m ? { ...m, busy: true } : m));
    try {
      const r = await apiClient.specArchive(archiveModal.id, directory, { suffix });
      setArchiveModal(null);
      setDetail(null);
      setSelectedId(null);
      setNotice(t("specs.archive.moved", { path: r.archivedRelPath }), 7000);
      await loadProject(directory, { keepSelection: false });
    } catch (err) {
      if (err?.status === 409 && err?.body?.code === "archive_exists") {
        setArchiveModal((m) => (m ? {
          ...m,
          busy: false,
          collision: {
            targetName: err.body.targetName,
            suggestedSuffix: err.body.suggestedSuffix || "-2",
          },
        } : m));
      } else {
        setArchiveModal((m) => (m ? { ...m, busy: false } : m));
        setNotice(explainApiError(err, t("specs.archive.failed")), 9000);
      }
    }
  };

  const handleInitOpenspec = async () => {
    if (initBusy || !directory) return;
    setInitBusy(true);
    try {
      await apiClient.specInit(directory);
      setInitModal(false);
      setNotice(t("specs.init.done"), 5000);
      await loadProject(directory, { keepSelection: false });
    } catch (err) {
      setNotice(explainApiError(err, t("specs.init.failed")), 8000);
    } finally {
      setInitBusy(false);
    }
  };

  // ---- EMBEDDED BOARD OVERVIEW MODE (#/board/specs) ----
  if (embedded) {
    const q = search.trim().toLowerCase();
    const ovProjects = Array.isArray(overview?.projects) ? overview.projects : [];
    const matchProj = (it) => !ovProject || String(it.directory || "") === ovProject;
    const matchText = (it) =>
      !q ||
      [it.id, it.slug, it.title, it.projectName, it.displayLabel]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    const matchStatus = (c) => {
      if (ovStatus === "errors") return (c.validation?.errorsCount ?? 0) > 0;
      if (ovStatus === "ready") return Boolean(c.archiveReady);
      if (ovStatus === "in-progress") return !c.archiveReady && (c.validation?.errorsCount ?? 0) === 0;
      return true;
    };

    const allChanges = (overview?.changes ?? []).filter((c) => matchProj(c) && matchText(c));
    const ovChanges = allChanges.filter(matchStatus);
    const ovSpecs = (overview?.specs ?? []).filter((s) => matchProj(s) && matchText(s));
    const ovArchived = (overview?.archived ?? []).filter((a) => matchProj(a) && matchText(a));
    const errCount = allChanges.filter((c) => (c.validation?.errorsCount ?? 0) > 0).length;
    const readyCount = allChanges.filter((c) => c.archiveReady).length;
    const inProgCount = allChanges.filter((c) => !c.archiveReady && (c.validation?.errorsCount ?? 0) === 0).length;

    return (
      <div class="specs-embedded" data-feat="FEAT-23.2">
        {offline && (
          <div class="sp-banner is-err" role="status">
            <span class="sp-banner-body"><b>{t("specs.offline.title")}</b> — {t("specs.offline.overview")}</span>
          </div>
        )}
        {overviewError && (
          <div class="sp-banner is-err" role="alert">
            <span class="sp-banner-body">{overviewError}</span>
            <button type="button" class="sp-btn" onClick={() => loadOverview(true)}>{t("common.retry")}</button>
          </div>
        )}
        {overview?.summary && (
          <div class="sp-kpi-row">
            <div class="sp-kpi"><div class="sp-kpi-val">{overview.summary.active}</div><div class="sp-kpi-lbl">{t("specs.kpi.active")}</div></div>
            <div class={"sp-kpi" + (overview.summary.errorChanges ? " is-err" : " is-ok")}><div class="sp-kpi-val">{overview.summary.errorChanges}</div><div class="sp-kpi-lbl">{t("specs.kpi.schemaErrors")}</div></div>
            <div class="sp-kpi is-ok"><div class="sp-kpi-val">{overview.summary.readyToArchive}</div><div class="sp-kpi-lbl">{t("specs.kpi.readyToArchive")}</div></div>
            <div class="sp-kpi"><div class="sp-kpi-val">{overview.summary.doneTasks}/{overview.summary.totalTasks}</div><div class="sp-kpi-lbl">{t("specs.kpi.tasksDone")}</div></div>
          </div>
        )}
        <div class="sp-toolbar">
          <input
            type="search"
            class="sp-search"
            placeholder={t("specs.search.overviewPlaceholder")}
            aria-label={t("specs.search.overviewPlaceholder")}
            value={search}
            onInput={(e) => setSearch(e.currentTarget.value)}
          />
          {ovProjects.length > 0 && (
            <select
              class="sp-select"
              aria-label={t("specs.filter.projectAria")}
              value={ovProject}
              onChange={(e) => setOvProject(e.currentTarget.value)}
            >
              <option value="">{t("specs.filter.allProjects", { count: ovProjects.length })}</option>
              {ovProjects.map((p) => (
                <option key={p.directory} value={p.directory}>
                  {p.displayLabel || p.projectName}
                </option>
              ))}
            </select>
          )}
          <button type="button" class="sp-btn" onClick={() => loadOverview(true)} disabled={overviewLoading || offline}>
            {overviewLoading ? t("specs.refreshing") : t("specs.refresh")}
          </button>
        </div>
        <div class="sp-tabs" role="tablist" aria-label={t("specs.tabs.kindAria")}>
          <button type="button" role="tab" class="sp-tab" aria-selected={ovKind === "changes"} onClick={() => setOvKind("changes")}>
            {t("specs.tabs.changes")} <span class="sp-cnt">{allChanges.length}</span>
          </button>
          <button type="button" role="tab" class="sp-tab" aria-selected={ovKind === "specs"} onClick={() => setOvKind("specs")}>
            {t("specs.tabs.canonical")} <span class="sp-cnt">{ovSpecs.length}</span>
          </button>
          <button type="button" role="tab" class="sp-tab" aria-selected={ovKind === "archived"} onClick={() => setOvKind("archived")}>
            {t("specs.tabs.archive")} <span class="sp-cnt">{ovArchived.length}</span>
          </button>
        </div>
        {ovKind === "changes" && (
          <div class="sp-chips" role="group" aria-label={t("specs.filter.statusAria")}>
            <button type="button" class={"sp-chip" + (ovStatus === "all" ? " is-on" : "")} aria-pressed={ovStatus === "all"} onClick={() => setOvStatus("all")}>
              {t("specs.filter.all", { count: allChanges.length })}
            </button>
            <button type="button" class={"sp-chip" + (ovStatus === "errors" ? " is-on" : "")} aria-pressed={ovStatus === "errors"} onClick={() => setOvStatus("errors")}>
              {t("specs.filter.errors", { count: errCount })}
            </button>
            <button type="button" class={"sp-chip" + (ovStatus === "ready" ? " is-on" : "")} aria-pressed={ovStatus === "ready"} onClick={() => setOvStatus("ready")}>
              {t("specs.filter.ready", { count: readyCount })}
            </button>
            <button type="button" class={"sp-chip" + (ovStatus === "in-progress" ? " is-on" : "")} aria-pressed={ovStatus === "in-progress"} onClick={() => setOvStatus("in-progress")}>
              {t("specs.filter.inProgress", { count: inProgCount })}
            </button>
          </div>
        )}
        {overviewLoading && !overview ? (
          <div class="sk-list" role="status" aria-label={t("specs.loading")}>
            <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
            <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
          </div>
        ) : ovKind === "changes" ? (
          ovChanges.length === 0 ? (
            <div class="sp-empty">
              <h2>{t("specs.empty.overviewChangesTitle")}</h2>
              <p>{t("specs.empty.overviewChangesBefore")} <code>openspec/</code>.</p>
              <a class="sp-btn is-primary" href="#/projects">{t("specs.openProjects")}</a>
            </div>
          ) : (
            <div class="sp-list">
              {ovChanges.map((c) => (
                <button
                  type="button"
                  key={`${c.directory}:${c.id}`}
                  class="sp-card"
                  onClick={() => navigate(projectSpecsHash(c.directory, { change: c.id }))}
                >
                  <div class="sp-card-top">
                    <span class="sp-card-title">{c.title}</span>
                    <ValidationBadge validation={c.validation} />
                  </div>
                  <div class="sp-card-slug">{c.displayLabel || c.projectName} · {c.id}</div>
                  <div class="sp-progress" aria-hidden="true">
                    <div class={"sp-progress-bar" + (c.tasks.total > 0 && c.tasks.done === c.tasks.total ? " is-done" : "")} style={{ width: `${c.tasks.percent}%` }} />
                  </div>
                  <div class="sp-card-meta">
                    <span>{t("specs.card.tasks")} <b>{c.tasks.done}/{c.tasks.total}</b></span>
                    <span>{t("specs.card.deltas", { count: c.specCount })}</span>
                    {c.archiveReady && <span class="sp-badge is-ok">✓ {t("specs.kpi.readyToArchive")}</span>}
                  </div>
                </button>
              ))}
            </div>
          )
        ) : ovKind === "specs" ? (
          ovSpecs.length === 0 ? (
            <div class="sp-empty">
              <h2>{t("specs.empty.canonicalTitle")}</h2>
              <p>{t("specs.empty.overviewCanonicalBefore")} <code>openspec/specs/</code> {t("specs.empty.overviewCanonicalAfter")}</p>
            </div>
          ) : (
            <div class="sp-list">
              {ovSpecs.map((s) => (
                <button
                  type="button"
                  key={`spec:${s.directory}:${s.id}`}
                  class="sp-card"
                  onClick={() => navigate(projectSpecsHash(s.directory, { tab: "specs" }))}
                >
                  <div class="sp-card-top">
                    <span class="sp-card-title">{s.title}</span>
                    <span class="sp-badge is-ok">{t("specs.badge.canonical")}</span>
                  </div>
                  <div class="sp-card-slug">{s.displayLabel || s.projectName} · {s.id}</div>
                  <div class="sp-card-meta">
                    <span>{t("specs.card.requirements")} <b>{s.requirementsCount ?? 0}</b></span>
                    <span>{t("specs.card.scenarios")} <b>{s.scenariosCount ?? 0}</b></span>
                  </div>
                </button>
              ))}
            </div>
          )
        ) : ovArchived.length === 0 ? (
          <div class="sp-empty">
            <h2>{t("specs.empty.overviewArchivedTitle")}</h2>
            <p>{t("specs.empty.overviewArchivedText")}</p>
          </div>
        ) : (
          <div class="sp-list">
            {ovArchived.map((a) => (
              <button
                type="button"
                key={`arch:${a.directory}:${a.id}`}
                class="sp-card"
                onClick={() => navigate(projectSpecsHash(a.directory, { tab: "archive", change: a.id }))}
              >
                <div class="sp-card-top">
                  <span class="sp-card-title">{a.title}</span>
                  {a.date && <span class="sp-badge is-muted">{a.date}</span>}
                </div>
                <div class="sp-card-slug">{a.displayLabel || a.projectName} · {a.id}</div>
                <div class="sp-card-meta">
                  <span>{t("specs.card.tasks")} <b>{a.tasks?.done ?? 0}/{a.tasks?.total ?? 0}</b></span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- STANDALONE PROJECT VIEW (#/specs?directory=…) ----
  const projectName = project?.projectName || (directory ? directory.split(/[\\/]/).filter(Boolean).pop() : "");
  const showBeadsTab = Boolean(project?.hasBeads || tab === "beads");
  const todayStr = new Date().toISOString().slice(0, 10);

  return (
    <div class="page specs-view" data-feat="FEAT-21.1">
      <header class="page-header is-project">
        <button
          class="icon-btn"
          type="button"
          onClick={() => (directory ? navigate(`/project/${encodeURIComponent(directory)}`) : navigate("/board/specs"))}
          aria-label={t("common.back")}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div class="project-heading">
          <h1>{projectName ? `${t("project.specs")} · ${projectName}` : t("project.specs")}</h1>
          <div class="project-sub">{directory || t("specs.noProjectSelected")}</div>
        </div>
      </header>

      {(wsProjects.length > 1 || (!directory && wsProjects.length > 0)) && (
        <div class="sp-project-switcher" data-feat="FEAT-23.1" style="margin:0 0 12px">
          <ProjectPicker
            compact
            projects={wsProjects}
            value={directory}
            ariaLabel={t("specs.switcher.aria")}
            placeholder={t("specs.switcher.placeholder")}
            showPath={isAdmin}
            onChange={(nextDir) => {
              if (nextDir && nextDir !== directory) {
                navigate(projectSpecsHash(nextDir, { tab }));
              }
            }}
          />
        </div>
      )}

      {offline && (
        <div class="sp-banner is-err" role="status">
          <span class="sp-banner-body"><b>{t("specs.offline.title")}</b> — {t("specs.offline.standalone")}</span>
        </div>
      )}

      {!directory ? (
        <div class="sp-empty">
          <h2>{t("specs.noProjectSelected")}</h2>
          <p>{t("specs.empty.noDirHint")}</p>
          <div class="sp-actions">
            <a class="sp-btn is-primary" href="#/board/specs">{t("specs.boardOverview")}</a>
            <a class="sp-btn" href="#/projects">{t("common.projects")}</a>
          </div>
        </div>
      ) : error ? (
        <div class="sp-banner is-err" role="alert">
          <span class="sp-banner-body">✕ {error}</span>
          {errorStatus === 403 ? (
            <a class="sp-btn" href="#/projects">{t("specs.toProjects")}</a>
          ) : (
            <button type="button" class="sp-btn" onClick={() => loadProject(directory)}>{t("common.retry")}</button>
          )}
        </div>
      ) : loading && !project ? (
        <div class="sk-list" role="status" aria-label={t("specs.loading")}>
          <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
          <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
        </div>
      ) : project?.dirMissing ? (
        <div class="sp-empty" data-state="dir-missing">
          <h2>{t("specs.dirMissing.title")}</h2>
          <p>{t("specs.dirMissing.before")} <code>{directory}</code> {t("specs.dirMissing.after")}</p>
          <div class="sp-actions">
            <a class="sp-btn is-primary" href="#/projects">{t("specs.toProjects")}</a>
            <a class="sp-btn" href="#/board/specs">{t("specs.boardOverview")}</a>
          </div>
        </div>
      ) : project && !project.hasOpenspec && tab !== "beads" ? (
        <div class="sp-empty" data-state="no-openspec">
          <h2>{t("specs.noOpenspec.titleBefore")} <code>openspec/</code></h2>
          <p>{t("specs.noOpenspec.textBefore")} (<code>openspec/config.yaml</code>, <code>specs/</code>, <code>changes/</code>) {t("specs.noOpenspec.textAfter")}</p>
          <div class="sp-actions">
            <button type="button" class="sp-btn is-primary" disabled={offline} onClick={() => setInitModal(true)}>
              {t("specs.init.btn")}
            </button>
            {project.hasBeads && (
              <button type="button" class="sp-btn" onClick={() => setTab("beads")}>{t("specs.beads.open")}</button>
            )}
          </div>
        </div>
      ) : project ? (
        <>
          {project.warnings?.length > 0 && (
            <div class="sp-banner" role="status">
              <div class="sp-banner-body">
                <b>{t("specs.readWarnings", { count: project.warnings.length })}</b>{" "}
                {project.warnings.map((w) => w.message).join(" · ")}
              </div>
            </div>
          )}

          <div class="sp-tabs" role="tablist" aria-label={t("specs.tabs.sectionsAria")}>
            <button type="button" role="tab" class="sp-tab" aria-selected={tab === "changes" ? "true" : "false"} onClick={() => { setTab("changes"); setSelectedArchived(false); }}>
              {t("specs.tabs.changes")} <span class="sp-cnt">{project.summary.active}</span>
            </button>
            <button type="button" role="tab" class="sp-tab" aria-selected={tab === "specs" ? "true" : "false"} onClick={() => setTab("specs")}>
              {t("specs.tabs.canonical")} <span class="sp-cnt">{project.summary.specs}</span>
            </button>
            <button type="button" role="tab" class="sp-tab" aria-selected={tab === "archive" ? "true" : "false"} onClick={() => setTab("archive")}>
              {t("specs.tabs.archive")} <span class="sp-cnt">{project.summary.archived}</span>
            </button>
            {showBeadsTab && (
              <button type="button" role="tab" class="sp-tab" aria-selected={tab === "beads" ? "true" : "false"} onClick={() => setTab("beads")}>
                Beads
              </button>
            )}
          </div>

          {tab !== "beads" && (
            <div class="sp-toolbar">
              <input
                type="search"
                class="sp-search"
                placeholder={t("specs.search.projectPlaceholder")}
                aria-label={t("specs.search.projectPlaceholder")}
                value={search}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
              <button type="button" class="sp-btn" disabled={loading || offline} onClick={() => loadProject(directory)}>
                {loading ? t("specs.refreshing") : t("specs.refresh")}
              </button>
            </div>
          )}

          {/* TAB: CHANGES or ARCHIVE */}
          {(tab === "changes" || tab === "archive") && (
            <div class={"sp-layout" + (detail || detailLoading ? " has-detail" : "")}>
              <div class="sp-list">
                {(tab === "changes" ? filteredChanges : filteredArchive).length === 0 ? (
                  search.trim() && (tab === "changes" ? project.changes : project.archive)?.length > 0 ? (
                    <div class="sp-empty" data-empty-kind="search">
                      <h3>{t("pickers.nothingFound", { query: search.trim() })}</h3>
                      <p>{t("temporal.cmd.notFoundText")}</p>
                      <button type="button" class="sp-btn" onClick={() => setSearch("")}>{t("home.resetSearch")}</button>
                    </div>
                  ) : (
                    <div class="sp-empty">
                      <h3>{tab === "changes" ? t("specs.empty.changesTitle") : t("specs.empty.archiveTitle")}</h3>
                      <p>{tab === "changes" ? t("specs.empty.changesText") : t("specs.empty.archiveText")}</p>
                    </div>
                  )
                ) : (
                  (tab === "changes" ? filteredChanges : filteredArchive).map((c) => {
                    const isArch = tab === "archive";
                    const sel = selectedId === c.id && selectedArchived === isArch;
                    const drift = driftBadge(c.drift);
                    return (
                      <button
                        type="button"
                        key={c.id}
                        class={"sp-card" + (sel ? " is-selected" : "")}
                        aria-current={sel ? "true" : undefined}
                        onClick={() => { setSelectedId(c.id); setSelectedArchived(isArch); setDetailSubtab("tasks"); }}
                      >
                        <div class="sp-card-top">
                          <span class="sp-card-title">{c.title}</span>
                          {!isArch ? <ValidationBadge validation={c.validation} /> : (c.date && <span class="sp-badge is-muted">{c.date}</span>)}
                        </div>
                        <div class="sp-card-slug" title={c.id}>{c.id}</div>
                        <div class="sp-progress" aria-hidden="true">
                          <div class={"sp-progress-bar" + (c.tasks.total > 0 && c.tasks.done === c.tasks.total ? " is-done" : "")} style={{ width: `${c.tasks.percent}%` }} />
                        </div>
                        <div class="sp-card-meta">
                          <span>{t("specs.card.tasks")} <b>{c.tasks.done}/{c.tasks.total}</b></span>
                          {drift && <span class={"sp-badge " + drift.cls}>{drift.icon} {drift.text}</span>}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* DETAIL PANEL */}
              {detailLoading ? (
                <div class="sp-detail" role="status" aria-label={t("specs.detail.loading")}>
                  <div class="sk sk-title" />
                  <div class="sk sk-meta" />
                </div>
              ) : detail ? (
                <section class="sp-detail" ref={detailPaneRef} aria-label={t("specs.detail.aria", { id: detail.id })}>
                  <div class="sp-detail-head">
                    <div class="sp-detail-head-row">
                      <h2 class="sp-detail-title">{detail.title}</h2>
                      <ValidationBadge validation={detail.validation} />
                    </div>
                    <div class="sp-detail-path">{detail.relPath}</div>
                    <div class="sp-card-meta">
                      <span>{t("specs.card.tasks")} <b>{detail.tasks.done}/{detail.tasks.total}</b> ({detail.tasks.percent}%)</span>
                      {(() => {
                        const d = driftBadge(detail.drift);
                        return d ? <span class={"sp-badge " + d.cls}>{d.icon} {d.text}</span> : null;
                      })()}
                      {detail.busy && <span class="sp-badge is-warn">⏳ {t("specs.detail.agentBusy")}</span>}
                    </div>
                  </div>

                  {!detail.archived && (
                    <div class="sp-actions">
                      <button
                        type="button"
                        class="sp-btn is-primary"
                        disabled={offline || launching}
                        title={project.isGit ? t("specs.detail.workInCopyTitle") : t("specs.detail.workInChatTitle")}
                        onClick={() => startInChat({ prompt: buildWorkPrompt(detail), worktree: Boolean(project.isGit), branchHint: detail.id })}
                      >
                        {project.isGit ? t("specs.detail.workInCopy") : t("specs.detail.workInChat")}
                      </button>
                      <button
                        type="button"
                        class="sp-btn"
                        disabled={offline}
                        title={t("specs.detail.runPipeTitle")}
                        onClick={() => navigate(`/temporal/start?${new URLSearchParams({ directory, change: detail.id })}`)}
                      >
                        {t("specs.detail.runPipe")}
                      </button>
                      <button
                        type="button"
                        class="sp-btn"
                        disabled={offline || launching}
                        onClick={() => startInChat({ prompt: buildFixSpecPrompt(detail), worktree: false })}
                      >
                        {t("specs.detail.askAgentUpdate")}
                      </button>
                      <button
                        type="button"
                        class="sp-btn is-danger"
                        disabled={offline || !detail.archiveReady}
                        title={detail.archiveReady ? t("specs.archive.title") : (detail.archiveBlockers?.[0]?.message || t("specs.archive.unavailable"))}
                        onClick={() => setArchiveModal({ id: detail.id, busy: false, collision: null })}
                      >
                        {t("specs.archive.btn")}
                      </button>
                    </div>
                  )}

                  {!detail.archived && detail.archiveBlockers?.length > 0 && (
                    <div class="sp-issues" role="note" aria-label={t("specs.archive.blockersAria")}>
                      {detail.archiveBlockers.map((b, i) => (
                        <div key={i} class="sp-issue-item is-warn">
                          <strong>! {t("specs.archive.cannotPrefix")}</strong> {b.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {(detail.validation?.errors?.length > 0 || detail.validation?.warnings?.length > 0) && (
                    <div class="sp-issues" role="region" aria-label={t("specs.validation.resultsAria")}>
                      {detail.validation.errors.map((e, i) => (
                        <div key={`e-${i}`} class="sp-issue-item is-err">
                          <strong>✕ {e.message}</strong>
                          <span class="sp-issue-file">{e.file}</span>
                        </div>
                      ))}
                      {detail.validation.warnings.map((w, i) => (
                        <div key={`w-${i}`} class="sp-issue-item is-warn">
                          <strong>! {w.message}</strong>
                          <span class="sp-issue-file">{w.file}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {conflictBanner && (
                    <div class="sp-banner" role="alert" data-conflict="409">
                      <span class="sp-banner-body"><b>! {t("specs.tasks.conflictPrefix")}</b> {conflictBanner.message}</span>
                      <button type="button" class="sp-btn is-primary" onClick={applyFreshFromDisk}>{t("specs.tasks.reloadFromDisk")}</button>
                    </div>
                  )}

                  <div class="sp-subtabs" role="tablist" aria-label={t("specs.detail.filesAria")}>
                    <button type="button" role="tab" class="sp-subtab" aria-selected={detailSubtab === "tasks" ? "true" : "false"} onClick={() => setDetailSubtab("tasks")}>
                      {t("specs.detail.tabTasks", { done: detail.tasks.done, total: detail.tasks.total })}
                    </button>
                    <button type="button" role="tab" class="sp-subtab" title="proposal.md" aria-selected={detailSubtab === "proposal" ? "true" : "false"} onClick={() => setDetailSubtab("proposal")}>
                      {t("specs.detail.tabProposal")}
                    </button>
                    <button type="button" role="tab" class="sp-subtab" title="design.md" aria-selected={detailSubtab === "design" ? "true" : "false"} onClick={() => setDetailSubtab("design")}>
                      {t("specs.detail.tabDesign")}
                    </button>
                    <button type="button" role="tab" class="sp-subtab" title="specs/*/spec.md" aria-selected={detailSubtab === "deltas" ? "true" : "false"} onClick={() => setDetailSubtab("deltas")}>
                      {t("specs.detail.tabDeltas", { count: detail.specDeltas?.length ?? 0 })}
                    </button>
                  </div>

                  {detailSubtab === "tasks" && (
                    <div>
                      {detail.tasksError ? (
                        <div class="sp-banner is-err"><span class="sp-banner-body">{detail.tasksError.message}</span></div>
                      ) : detail.tasks.sections.length === 0 ? (
                        <p class="hint">{t("specs.tasks.noCheckboxesBefore")} <code>tasks.md</code> {t("specs.tasks.noCheckboxesAfter")}</p>
                      ) : (
                        detail.tasks.sections.map((sec) => (
                          <div class="sp-task-group" key={sec.title}>
                            <h3><span>{renderInlineCode(sec.title)}</span><span>{sec.done}/{sec.total}</span></h3>
                            {sec.items.map((it) => (
                              <label class={"sp-task-row" + (it.checked ? " is-checked" : "")} key={it.line}>
                                <input
                                  type="checkbox"
                                  checked={it.checked}
                                  disabled={offline || detail.archived || togglingLine === it.line}
                                  onChange={() => handleToggleTask(it)}
                                />
                                <span class="sp-task-text">{renderInlineCode(it.text)}</span>
                              </label>
                            ))}
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {detailSubtab === "proposal" && (
                    <div class="sp-md-box">
                      {detail.proposal?.text ? <Markdown text={detail.proposal.text} /> : <p class="hint">{detail.proposal?.tooLarge ? t("specs.detail.proposalTooLarge") : t("specs.detail.proposalMissing")}</p>}
                    </div>
                  )}

                  {detailSubtab === "design" && (
                    <div class="sp-md-box">
                      {detail.design?.text ? <Markdown text={detail.design.text} /> : <p class="hint">{detail.design?.tooLarge ? t("specs.detail.designTooLarge") : t("specs.detail.designMissing")}</p>}
                    </div>
                  )}

                  {detailSubtab === "deltas" && (
                    <div class="sp-list">
                      {(detail.specDeltas ?? []).length === 0 ? (
                        <p class="hint">{t("specs.detail.noDeltasBefore")} <code>specs/*/spec.md</code>.</p>
                      ) : (
                        detail.specDeltas.map((d) => (
                          <div class="sp-md-box" key={d.capability}>
                            <div class="sp-card-meta" style={{ marginBottom: "8px" }}>
                              <b>{d.capability}</b>
                              <span class="sp-badge is-muted">SHALL: {d.shallCount ?? 0}</span>
                              <span class="sp-badge is-muted">{t("specs.card.scenarios")} {d.scenariosCount ?? 0}</span>
                            </div>
                            {d.tooLarge ? <p class="hint">{t("specs.detail.fileTooLarge")}</p> : <Markdown text={d.markdown || ""} />}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          )}

          {/* TAB: CANONICAL SPECS */}
          {tab === "specs" && (
            <div class={"sp-layout" + (specDetail || specLoading ? " has-detail" : "")}>
              <div class="sp-list">
                {filteredSpecs.length === 0 ? (
                  search.trim() && (project.specs?.length ?? 0) > 0 ? (
                    <div class="sp-empty" data-empty-kind="search">
                      <h3>{t("pickers.nothingFound", { query: search.trim() })}</h3>
                      <p>{t("temporal.cmd.notFoundText")}</p>
                      <button type="button" class="sp-btn" onClick={() => setSearch("")}>{t("home.resetSearch")}</button>
                    </div>
                  ) : (
                    <div class="sp-empty">
                      <h3>{t("specs.empty.canonicalTitle")}</h3>
                      <p>{t("specs.empty.canonicalBefore")} <code>openspec/specs/*/spec.md</code>.</p>
                    </div>
                  )
                ) : (
                  filteredSpecs.map((s) => (
                    <button
                      type="button"
                      key={s.id}
                      class={"sp-card" + (specDetail?.id === s.id ? " is-selected" : "")}
                      onClick={() => loadCanonicalSpec(s.id, directory)}
                    >
                      <div class="sp-card-top">
                        <span class="sp-card-title">{s.title}</span>
                        {s.error && <span class="sp-badge is-warn">! {s.error}</span>}
                      </div>
                      <div class="sp-card-slug">{s.relPath}</div>
                      <div class="sp-card-meta">
                        <span>{t("specs.card.requirements")} {s.requirementsCount}</span>
                        <span>{t("specs.card.scenarios")} {s.scenariosCount}</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
              {specLoading ? (
                <div class="sp-detail" role="status"><div class="sk sk-title" /></div>
              ) : specDetail ? (
                <section class="sp-detail" ref={detailPaneRef}>
                  {specDetail.error ? (
                    <div class="sp-banner is-err"><span class="sp-banner-body">{specDetail.error}</span></div>
                  ) : (
                    <>
                      <h2 class="sp-detail-title">{specDetail.title}</h2>
                      <div class="sp-detail-path">{specDetail.relPath}</div>
                      <div class="sp-md-box"><Markdown text={specDetail.markdown || ""} /></div>
                    </>
                  )}
                </section>
              ) : null}
            </div>
          )}

          {/* TAB: BEADS */}
          {tab === "beads" && (
            <div data-beads-panel="true">
              {beadsLoading ? (
                <div class="sk-list" role="status" aria-label={t("specs.beads.checking")}>
                  <div class="sk-row"><div class="sk sk-title" /></div>
                </div>
              ) : beadsError ? (
                <div class="sp-banner is-err" role="alert">
                  <span class="sp-banner-body">✕ {beadsError}</span>
                </div>
              ) : beads && !beads.hasBeadsDir ? (
                <div class="sp-empty">
                  <h2>{t("specs.beads.noDirTitleBefore")} <code>.beads/</code></h2>
                  <p>{t("specs.beads.noDirTextBefore")} <code>.beads/</code>.</p>
                </div>
              ) : beads && beads.cliAvailable === false ? (
                <div class="sp-empty" data-beads-missing-cli="true">
                  <h2>! CLI <code>bd</code> {t("specs.beads.noCliTitleAfter")}</h2>
                  <p>{t("specs.beads.noCliTextBefore")} <code>.beads/</code>, {t("specs.beads.noCliTextMid")} <code>bd</code> {t("specs.beads.noCliTextAfter")}</p>
                  <code class="sp-code">{beads.installHint}</code>
                  <button type="button" class="sp-btn is-primary" disabled={offline} onClick={() => loadBeads(directory)}>
                    {t("specs.beads.checkAgain")}
                  </button>
                </div>
              ) : beads?.error ? (
                <div class="sp-empty" role="alert">
                  <h2>✕ {t("specs.beads.readError", { message: beads.error.message })}</h2>
                  {beads.error.stderr && <code class="sp-code">{beads.error.stderr}</code>}
                  <button type="button" class="sp-btn is-primary" disabled={offline} onClick={() => loadBeads(directory)}>
                    {t("common.retry")}
                  </button>
                </div>
              ) : beads ? (
                <>
                  <div class="sp-kpi-row">
                    <div class="sp-kpi is-ok"><div class="sp-kpi-val">{beads.summary.ready}</div><div class="sp-kpi-lbl">{t("specs.beads.kpiReady")}</div></div>
                    <div class="sp-kpi"><div class="sp-kpi-val">{beads.summary.inProgress}</div><div class="sp-kpi-lbl">{t("specs.beads.kpiInProgress")}</div></div>
                    <div class="sp-kpi is-err"><div class="sp-kpi-val">{beads.summary.blocked}</div><div class="sp-kpi-lbl">{t("specs.beads.kpiBlocked")}</div></div>
                    <div class="sp-kpi"><div class="sp-kpi-val">{beads.summary.closed}</div><div class="sp-kpi-lbl">{t("specs.beads.kpiClosed")}</div></div>
                  </div>
                  <div class="sp-toolbar">
                    <button type="button" class="sp-btn" disabled={offline} onClick={() => loadBeads(directory)}>{t("specs.beads.refreshGraph")}</button>
                  </div>
                  {[
                    { key: "ready", title: `✓ ${t("specs.beads.groupReady")}`, items: beads.ready },
                    { key: "inProgress", title: `⏳ ${t("specs.beads.groupInProgress")}`, items: beads.inProgress },
                    { key: "blocked", title: `! ${t("specs.beads.groupBlocked")}`, items: beads.blocked },
                  ].map((grp) => (
                    <section class="sp-beads-group" key={grp.key}>
                      <h3>{grp.title} <span class="sp-cnt">{grp.items.length}</span></h3>
                      {grp.items.length === 0 ? (
                        <p class="hint">{t("specs.beads.empty")}</p>
                      ) : (
                        grp.items.map((b) => (
                          <div class="sp-bead-card" key={b.id}>
                            <div class="sp-card-top">
                              <span class="sp-card-title">{b.title}</span>
                              <span class="sp-bead-id">{b.id}</span>
                            </div>
                            {b.activeBlockers?.length > 0 && (
                              <div class="sp-card-meta">
                                <span class="sp-badge is-err">{t("specs.beads.blockedBy", { list: b.activeBlockers.join(", ") })}</span>
                              </div>
                            )}
                            <div class="sp-actions">
                              <button
                                type="button"
                                class="sp-btn"
                                disabled={offline || launching}
                                onClick={() => startInChat({ prompt: buildBeadsPrompt(b), worktree: Boolean(project.isGit), branchHint: b.id })}
                              >
                                {t("specs.beads.startInChat")}
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </section>
                  ))}
                </>
              ) : null}
            </div>
          )}
        </>
      ) : null}

      {/* MODAL: ARCHIVE CONFIRM + COLLISION RECOVERY */}
      {archiveModal && (
        <Modal title={t("specs.archive.modalTitle")} onClose={() => !archiveModal.busy && setArchiveModal(null)}>
          {archiveModal.collision ? (
            <div class="modal-body">
              <p><b>! {t("specs.archive.collisionTitle")}</b> <code>{archiveModal.collision.targetName}</code>.</p>
              <p>{t("specs.archive.collisionHintBefore")} <code>{archiveModal.collision.suggestedSuffix}</code>:</p>
              <code class="sp-code">openspec/changes/archive/{archiveModal.collision.targetName}{archiveModal.collision.suggestedSuffix}</code>
              <div class="sp-actions" style={{ marginTop: "14px" }}>
                <button type="button" class="sp-btn" disabled={archiveModal.busy} onClick={() => setArchiveModal(null)}>{t("common.cancel")}</button>
                <button
                  type="button"
                  class="sp-btn is-primary"
                  disabled={archiveModal.busy}
                  onClick={() => handleArchiveConfirm(archiveModal.collision.suggestedSuffix)}
                >
                  {archiveModal.busy ? t("specs.archive.moving") : t("specs.archive.withSuffix", { suffix: archiveModal.collision.suggestedSuffix })}
                </button>
              </div>
            </div>
          ) : (
            <div class="modal-body">
              <p>{t("specs.archive.confirmBefore")} <code>tasks.md</code> {t("specs.archive.confirmAfter")}</p>
              <code class="sp-code">openspec/changes/archive/{todayStr}-{archiveModal.id}</code>
              <div class="sp-actions" style={{ marginTop: "14px" }}>
                <button type="button" class="sp-btn" disabled={archiveModal.busy} onClick={() => setArchiveModal(null)}>{t("common.cancel")}</button>
                <button type="button" class="sp-btn is-primary" disabled={archiveModal.busy} onClick={() => handleArchiveConfirm("")}>
                  {archiveModal.busy ? t("specs.archive.archiving") : t("specs.archive.btn")}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* MODAL: INIT OPENSPEC */}
      {initModal && (
        <Modal title={t("specs.init.modalTitle")} onClose={() => !initBusy && setInitModal(false)}>
          <div class="modal-body">
            <p>{t("specs.init.confirmBefore")} <code>{directory}</code> {t("specs.init.confirmMid1")} <code>openspec/specs/</code>, <code>openspec/changes/</code> {t("specs.init.confirmMid2")} <code>openspec/config.yaml</code>. {t("specs.init.confirmAfter")}</p>
            <div class="sp-actions" style={{ marginTop: "14px" }}>
              <button type="button" class="sp-btn" disabled={initBusy} onClick={() => setInitModal(false)}>{t("common.cancel")}</button>
              <button type="button" class="sp-btn is-primary" disabled={initBusy} onClick={handleInitOpenspec}>
                {initBusy ? t("specs.init.creating") : t("specs.init.createBtn")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
