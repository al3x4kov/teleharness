// FEAT-21.1: OpenSpec Workbench + коннектор Beads.
// Работает в двух режимах:
//  1) Страница проекта (#/specs?directory=…&change=…&tab=…) — 1 <h1>
//  2) Встроенная сводка на Доске (#/board/specs, prop embedded=true) — <h2>
import { useEffect, useMemo, useState } from "preact/hooks";
import "../views.css";
import "../board.css";
import "../specs.css";
import { api } from "../../lib/api.js";
import { hashDirectory } from "../../lib/git-client.js";
import { L } from "../../lib/i18n.js";
import { navigate, parseQuery } from "../../lib/router.js";
import { connection, createAndOpen, explainApiError, me, saveDraft, setNotice } from "../../lib/store.js";
import { wtApi } from "../../lib/worktree-client.js";
import Markdown from "../chat/Markdown.jsx";
import { Modal } from "./HomeView.jsx";

export function driftBadge(drift) {
  if (!drift) return null;
  if (!drift.available || drift.status === "not_git") {
    return { cls: "is-muted", icon: "○", text: L("Not a git repository", "Не git-репозиторий") };
  }
  if (drift.status === "conflict") {
    return { cls: "is-err", icon: "✕", text: L("Git conflict", "Конфликт Git") };
  }
  if (drift.status === "drifted") {
    const n = drift.commitsBehind ?? 0;
    return { cls: "is-warn", icon: "!", text: n > 0 ? L(`Code drift (+${n})`, `Дрейф кода (+${n})`) : L("Code drift", "Дрейф кода") };
  }
  if (drift.status === "dirty") {
    return { cls: "is-warn", icon: "✎", text: L("Uncommitted changes", "Есть незакоммиченные правки") };
  }
  if (drift.status === "untracked") {
    return { cls: "is-muted", icon: "◌", text: L("Spec not committed yet", "Спека ещё не в коммите") };
  }
  return { cls: "is-ok", icon: "✓", text: L("In sync with code", "Синхронно с кодом") };
}

export function buildWorkPrompt(detail) {
  const open = (detail?.tasks?.items ?? []).filter((it) => !it.checked);
  const lines = [
    L(
      `Continue implementing OpenSpec change \`${detail.id}\` (${detail.relPath}).`,
      `Продолжи реализацию OpenSpec-изменения \`${detail.id}\` (${detail.relPath}).`,
    ),
    L(
      `Review \`${detail.relPath}/proposal.md\`, \`${detail.relPath}/design.md\`, and specs in \`${detail.relPath}/specs/\`.`,
      `Изучи \`${detail.relPath}/proposal.md\`, \`${detail.relPath}/design.md\` и спецификации в \`${detail.relPath}/specs/\`.`,
    ),
  ];
  if (open.length > 0) {
    lines.push("", L(
      `Incomplete items from \`${detail.relPath}/tasks.md\` (${open.length}):`,
      `Незавершённые пункты из \`${detail.relPath}/tasks.md\` (${open.length}):`,
    ));
    for (const it of open.slice(0, 12)) {
      lines.push(`- [ ] ${it.text}`);
    }
    if (open.length > 12) lines.push(L(`…and ${open.length - 12} more.`, `…и ещё ${open.length - 12} п.`));
  }
  lines.push("", L(
    "Complete the tasks in order, run tests, and check off completed items in tasks.md.",
    "Выполни задачи по порядку, прогони тесты и отметь готовые чекбоксы в tasks.md.",
  ));
  return lines.join("\n");
}

export function buildFixSpecPrompt(detail) {
  const errs = detail?.validation?.errors ?? [];
  const warns = detail?.validation?.warnings ?? [];
  const lines = [
    L(
      `Update and validate OpenSpec change \`${detail.id}\` (${detail.relPath}).`,
      `Обнови и проверь OpenSpec-изменение \`${detail.id}\` (${detail.relPath}).`,
    ),
  ];
  if (errs.length > 0) {
    lines.push("", L("Schema validation errors:", "Ошибки валидации схемы:"));
    for (const e of errs) lines.push(`- ${e.file}: ${e.message}`);
  }
  if (warns.length > 0) {
    lines.push("", L("Warnings:", "Предупреждения:"));
    for (const w of warns) lines.push(`- ${w.file}: ${w.message}`);
  }
  lines.push("", L(
    "Fix the findings without losing requirement intent and confirm schema validity.",
    "Исправь замечания без потери смысла требований и подтверди валидность схемы.",
  ));
  return lines.join("\n");
}

export function buildBeadsPrompt(bead) {
  const lines = [
    L(
      `Work on Beads task \`${bead.id}\`: ${bead.title}.`,
      `Возьми в работу задачу Beads \`${bead.id}\`: ${bead.title}.`,
    ),
  ];
  if (bead.description) lines.push("", bead.description);
  lines.push("", L(
    `After finishing, update the status via the \`bd\` CLI and run tests.`,
    `После завершения обнови статус через \`bd\` CLI и прогони тесты.`,
  ));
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
    return <span class="sp-badge is-ok">{L("✓ Schema OK", "✓ Схема ОК")}</span>;
  }
  const n = validation.errorsCount ?? validation.errors?.length ?? 0;
  return <span class="sp-badge is-err">{L(`! ${n} issue${n === 1 ? "" : "s"}`, `! ${n} замечан.`)}</span>;
}

export default function SpecsView({ embedded = false, apiClient = api } = {}) {
  const query = parseQuery();
  const initialDir = embedded ? "" : (hashDirectory() || query.directory || "");
  const [directory, setDirectory] = useState(initialDir);
  const [tab, setTab] = useState(() => {
    const t = query.tab;
    return ["changes", "specs", "archive", "beads"].includes(t) ? t : "changes";
  });
  const [search, setSearch] = useState("");

  // Overview state (embedded mode on #/board/specs)
  const [overview, setOverview] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(embedded);
  const [overviewError, setOverviewError] = useState(null);

  // Project scan state
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [errorStatus, setErrorStatus] = useState(null);

  // Selected change / canonical spec detail
  const [selectedId, setSelectedId] = useState(query.change || null);
  const [selectedArchived, setSelectedArchived] = useState(false);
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

  const offline = connection.value.state === "offline";
  const isAdmin = me.value?.role === "admin";

  // Sync directory/tab/change when hash changes in standalone mode
  useEffect(() => {
    if (embedded) return;
    const syncFromHash = () => {
      const q = parseQuery();
      const nextDir = hashDirectory() || q.directory || "";
      setDirectory((prev) => {
        if (prev !== nextDir) {
          setProject(null);
          setDetail(null);
          setSpecDetail(null);
          setBeads(null);
          setConflictBanner(null);
          setSelectedId(q.change || null);
          setSelectedArchived(false);
        } else if (q.change) {
          setSelectedId(q.change);
        }
        return nextDir;
      });
      if (q.tab && ["changes", "specs", "archive", "beads"].includes(q.tab)) {
        setTab(q.tab);
      }
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, [embedded]);

  const loadOverview = async (refresh = false) => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const r = await apiClient.specsOverview({ refresh });
      setOverview(r);
    } catch (err) {
      setOverviewError(explainApiError(err, L("Failed to load specs overview", "Не удалось загрузить сводку спецификаций")));
    } finally {
      setOverviewLoading(false);
    }
  };

  const loadProject = async (dir, { keepSelection = true } = {}) => {
    if (!dir) return;
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    try {
      const r = await apiClient.specsList(dir, { drift: true });
      setProject(r);
      if (!keepSelection) {
        setSelectedId(r.changes?.[0]?.id ?? null);
        setSelectedArchived(false);
      } else if (!selectedId && r.changes?.length) {
        setSelectedId(r.changes[0].id);
        setSelectedArchived(false);
      }
    } catch (err) {
      const msg = err?.status === 403
        ? L("No access to directory", "Нет доступа к каталогу")
        : explainApiError(err, L("Failed to load project specs", "Не удалось загрузить спецификации проекта"));
      setError(msg);
      setErrorStatus(err?.status ?? null);
      setProject(null);
    } finally {
      setLoading(false);
    }
  };

  const loadChangeDetail = async (id, dir, archived = false) => {
    if (!id || !dir) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setConflictBanner(null);
    try {
      const r = await apiClient.specChange(id, dir, { archived });
      setDetail(r);
    } catch (err) {
      setDetail(null);
      setNotice(explainApiError(err, L("Failed to open change", "Не удалось открыть изменение")), 7000);
    } finally {
      setDetailLoading(false);
    }
  };

  const loadCanonicalSpec = async (id, dir) => {
    if (!id || !dir) {
      setSpecDetail(null);
      return;
    }
    setSpecLoading(true);
    try {
      const r = await apiClient.specCanonical(id, dir);
      setSpecDetail(r);
    } catch (err) {
      setSpecDetail({ error: explainApiError(err, L("Failed to read specification", "Не удалось прочитать спецификацию")) });
    } finally {
      setSpecLoading(false);
    }
  };

  const loadBeads = async (dir) => {
    if (!dir) return;
    if (!isAdmin) {
      setBeadsError(L("Beads connector (CLI `bd`) is available to administrators only.", "Коннектор Beads (CLI `bd`) доступен только администратору."));
      setBeads(null);
      return;
    }
    setBeadsLoading(true);
    setBeadsError(null);
    try {
      const r = await apiClient.beadsList(dir);
      setBeads(r);
    } catch (err) {
      const msg = err?.status === 403
        ? L("Beads connector (CLI `bd`) is available to administrators only.", "Коннектор Beads (CLI `bd`) доступен только администратору.")
        : explainApiError(err, L("Failed to check Beads", "Не удалось проверить Beads"));
      setBeadsError(msg);
      setBeads(null);
    } finally {
      setBeadsLoading(false);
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
        if (r.tasks.total === 0) return [{ code: "empty_tasks", message: L("No tasks in tasks.md.", "В tasks.md нет задач.") }, ...rest];
        if (remaining > 0) return [{ code: "open_tasks", message: L(`Remaining incomplete items in tasks.md: ${remaining} of ${r.tasks.total}.`, `Осталось незавершённых пунктов в tasks.md: ${remaining} из ${r.tasks.total}.`) }, ...rest];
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
          message: err?.body?.error || L("tasks.md was modified on disk — your edits did not overwrite it.", "Файл tasks.md изменён на диске — ваши правки не перезаписали его."),
          freshTasks: err?.body?.tasks ?? null,
          freshSha: err?.body?.sha256 ?? null,
        });
      } else {
        setNotice(explainApiError(err, L("Failed to update checkbox", "Не удалось обновить чекбокс")), 8000);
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
          ? [{ code: "empty_tasks", message: L("No tasks in tasks.md.", "В tasks.md нет задач.") }, ...rest]
          : rem > 0
            ? [{ code: "open_tasks", message: L(`Remaining incomplete items in tasks.md: ${rem} of ${ft.total}.`, `Осталось незавершённых пунктов в tasks.md: ${rem} из ${ft.total}.`) }, ...rest]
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
            setNotice(L("Chat created without a worktree — you can enable a separate copy in the chat header.", "Чат создан без worktree — вы можете включить отдельную копию в шапке чата."), 6000);
          }
        }
      }
    } catch (err) {
      setNotice(explainApiError(err, L("Failed to create chat", "Не удалось создать чат")), 9000);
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
      setNotice(L(`Change moved to ${r.archivedRelPath}`, `Изменение перенесено в ${r.archivedRelPath}`), 7000);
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
        setNotice(explainApiError(err, L("Failed to archive change", "Не удалось архивировать изменение")), 9000);
      }
    }
  };

  const handleInitOpenspec = async () => {
    if (initBusy || !directory) return;
    setInitBusy(true);
    try {
      await apiClient.specInit(directory);
      setInitModal(false);
      setNotice(L("openspec/ structure initialized", "Структура openspec/ инициализирована"), 5000);
      await loadProject(directory, { keepSelection: false });
    } catch (err) {
      setNotice(explainApiError(err, L("Failed to initialize openspec/", "Не удалось инициализировать openspec/")), 8000);
    } finally {
      setInitBusy(false);
    }
  };

  // ---- EMBEDDED BOARD OVERVIEW MODE (#/board/specs) ----
  if (embedded) {
    const q = search.trim().toLowerCase();
    const ovChanges = (overview?.changes ?? []).filter(
      (c) => !q || c.id.toLowerCase().includes(q) || (c.title || "").toLowerCase().includes(q) || (c.projectName || "").toLowerCase().includes(q),
    );
    return (
      <div class="specs-embedded" data-feat="FEAT-21.1">
        {offline && (
          <div class="sp-banner is-err" role="status">
            <span class="sp-banner-body"><b>{L("No connection to portal", "Нет связи с порталом")}</b>{L(" — showing last known data; actions are temporarily unavailable.", " — показаны последние данные; действия временно недоступны.")}</span>
          </div>
        )}
        {overviewError && (
          <div class="sp-banner is-err" role="alert">
            <span class="sp-banner-body">{overviewError}</span>
            <button type="button" class="sp-btn" onClick={() => loadOverview(true)}>{L("Retry", "Повторить")}</button>
          </div>
        )}
        {overview?.summary && (
          <div class="sp-kpi-row">
            <div class="sp-kpi"><div class="sp-kpi-val">{overview.summary.active}</div><div class="sp-kpi-lbl">{L("Active changes", "Активных изменений")}</div></div>
            <div class={"sp-kpi" + (overview.summary.errorChanges ? " is-err" : " is-ok")}><div class="sp-kpi-val">{overview.summary.errorChanges}</div><div class="sp-kpi-lbl">{L("With schema errors", "С ошибками схемы")}</div></div>
            <div class="sp-kpi is-ok"><div class="sp-kpi-val">{overview.summary.readyToArchive}</div><div class="sp-kpi-lbl">{L("Ready to archive", "Готово к архиву")}</div></div>
            <div class="sp-kpi"><div class="sp-kpi-val">{overview.summary.doneTasks}/{overview.summary.totalTasks}</div><div class="sp-kpi-lbl">{L("Checkboxes done", "Чекбоксов готово")}</div></div>
          </div>
        )}
        <div class="sp-toolbar">
          <input
            type="search"
            class="sp-search"
            placeholder={L("Search by change or project", "Поиск по изменению или проекту")}
            aria-label={L("Search by change or project", "Поиск по изменению или проекту")}
            value={search}
            onInput={(e) => setSearch(e.currentTarget.value)}
          />
          <button type="button" class="sp-btn" onClick={() => loadOverview(true)} disabled={overviewLoading || offline}>
            {overviewLoading ? L("Refreshing…", "Обновляю…") : L("Refresh", "Обновить")}
          </button>
        </div>
        {overviewLoading && !overview ? (
          <div class="sk-list" role="status" aria-label={L("Loading specs…", "Загрузка спецификаций…")}>
            <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
            <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
          </div>
        ) : ovChanges.length === 0 ? (
          <div class="sp-empty">
            <h2>{L("No active OpenSpec changes", "Активных OpenSpec-изменений нет")}</h2>
            <p>{L("Open any project card and click “Specs” to view specifications or initialize ", "Откройте карточку любого проекта и нажмите «Спеки», чтобы просмотреть спецификации или инициализировать ")}<code>openspec/</code>.</p>
            <a class="sp-btn is-primary" href="#/projects">{L("Open projects", "Открыть проекты")}</a>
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
                <div class="sp-card-slug">{c.projectName} · {c.id}</div>
                <div class="sp-progress" aria-hidden="true">
                  <div class={"sp-progress-bar" + (c.tasks.total > 0 && c.tasks.done === c.tasks.total ? " is-done" : "")} style={{ width: `${c.tasks.percent}%` }} />
                </div>
                <div class="sp-card-meta">
                  <span>{L("Tasks:", "Задачи:")} <b>{c.tasks.done}/{c.tasks.total}</b></span>
                  <span>{L("Deltas:", "Дельт:")} {c.specCount}</span>
                  {c.archiveReady && <span class="sp-badge is-ok">{L("✓ Ready to archive", "✓ Готово к архиву")}</span>}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- STANDALONE PROJECT VIEW (#/specs?directory=…) ----
  const projectName = project?.projectName || (directory ? directory.split(/[\\/]/).filter(Boolean).pop() : L("Specs", "Спеки"));
  const showBeadsTab = Boolean(project?.hasBeads || tab === "beads");
  const todayStr = new Date().toISOString().slice(0, 10);

  return (
    <div class="page specs-view" data-feat="FEAT-21.1">
      <header class="page-header is-project">
        <button
          class="icon-btn"
          type="button"
          onClick={() => (directory ? navigate(`/project/${encodeURIComponent(directory)}`) : navigate("/board/specs"))}
          aria-label={L("Back", "Назад")}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div class="project-heading">
          <h1>{L("Specs", "Спеки")} · {projectName}</h1>
          <div class="project-sub">{directory || L("No project selected", "Проект не выбран")}</div>
        </div>
      </header>

      {offline && (
        <div class="sp-banner is-err" role="status">
          <span class="sp-banner-body"><b>{L("No connection to portal", "Нет связи с порталом")}</b>{L(" — reading is available, mutations (checkboxes, archiving, initialization) are temporarily locked.", " — чтение доступно, мутации (чекбоксы, архивация, инициализация) временно заблокированы.")}</span>
        </div>
      )}

      {!directory ? (
        <div class="sp-empty">
          <h2>{L("No project selected", "Проект не выбран")}</h2>
          <p>{L("Open “Specs” from a project card or go to the Board overview tab.", "Откройте «Спеки» из карточки проекта или перейдите на сводную вкладку Доски.")}</p>
          <div class="sp-actions">
            <a class="sp-btn is-primary" href="#/board/specs">{L("Board overview", "Сводка на Доске")}</a>
            <a class="sp-btn" href="#/projects">{L("Projects", "Проекты")}</a>
          </div>
        </div>
      ) : error ? (
        <div class="sp-banner is-err" role="alert">
          <span class="sp-banner-body">✕ {error}</span>
          {errorStatus === 403 ? (
            <a class="sp-btn" href="#/projects">{L("To projects", "К проектам")}</a>
          ) : (
            <button type="button" class="sp-btn" onClick={() => loadProject(directory)}>{L("Retry", "Повторить")}</button>
          )}
        </div>
      ) : loading && !project ? (
        <div class="sk-list" role="status" aria-label={L("Loading specs…", "Загрузка спецификаций…")}>
          <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
          <div class="sk-row"><div class="sk sk-title" /><div class="sk sk-meta" /></div>
        </div>
      ) : project?.dirMissing ? (
        <div class="sp-empty" data-state="dir-missing">
          <h2>{L("Directory not found on disk", "Каталог не найден на диске")}</h2>
          <p>{L("Path ", "Путь ")}<code>{directory}</code>{L(" does not exist or is not accessible as a directory. Select an existing project from the list.", " не существует или недоступен как папка. Выберите существующий проект из списка.")}</p>
          <div class="sp-actions">
            <a class="sp-btn is-primary" href="#/projects">{L("To projects", "К проектам")}</a>
            <a class="sp-btn" href="#/board/specs">{L("Board overview", "Сводка на Доске")}</a>
          </div>
        </div>
      ) : project && !project.hasOpenspec && tab !== "beads" ? (
        <div class="sp-empty" data-state="no-openspec">
          <h2>{L("This project doesn't have ", "В проекте ещё нет ")}<code>openspec/</code>{L(" yet", "")}</h2>
          <p>{L("OpenSpec Workbench reads specs directly from disk without installing the CLI. You can create a minimal structure (", "OpenSpec Workbench читает спецификации напрямую с диска без установки CLI. Можно создать минимальную структуру (")}<code>openspec/config.yaml</code>, <code>specs/</code>, <code>changes/</code>{L(") — existing files will not be touched.", ") — существующие файлы затронуты не будут.")}</p>
          <div class="sp-actions">
            <button type="button" class="sp-btn is-primary" disabled={offline} onClick={() => setInitModal(true)}>
              {L("Initialize OpenSpec", "Инициализировать OpenSpec")}
            </button>
            {project.hasBeads && (
              <button type="button" class="sp-btn" onClick={() => setTab("beads")}>{L("Open Beads", "Открыть Beads")}</button>
            )}
          </div>
        </div>
      ) : project ? (
        <>
          {project.warnings?.length > 0 && (
            <div class="sp-banner" role="status">
              <div class="sp-banner-body">
                <b>{L(`Read warnings (${project.warnings.length}):`, `Предупреждения при чтении (${project.warnings.length}):`)}</b>{" "}
                {project.warnings.map((w) => w.message).join(" · ")}
              </div>
            </div>
          )}

          <div class="sp-tabs" role="tablist" aria-label={L("Specification sections", "Разделы спецификаций")}>
            <button type="button" role="tab" class="sp-tab" aria-selected={tab === "changes" ? "true" : "false"} onClick={() => { setTab("changes"); setSelectedArchived(false); }}>
              {L("Changes", "Изменения")} <span class="sp-cnt">{project.summary.active}</span>
            </button>
            <button type="button" role="tab" class="sp-tab" aria-selected={tab === "specs" ? "true" : "false"} onClick={() => setTab("specs")}>
              {L("Canonical", "Канонические")} <span class="sp-cnt">{project.summary.specs}</span>
            </button>
            <button type="button" role="tab" class="sp-tab" aria-selected={tab === "archive" ? "true" : "false"} onClick={() => setTab("archive")}>
              {L("Archive", "Архив")} <span class="sp-cnt">{project.summary.archived}</span>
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
                placeholder={L("Search by title or id", "Поиск по названию или коду")}
                aria-label={L("Search by title or id", "Поиск по названию или коду")}
                value={search}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
              <button type="button" class="sp-btn" disabled={loading || offline} onClick={() => loadProject(directory)}>
                {loading ? L("Refreshing…", "Обновляю…") : L("Refresh", "Обновить")}
              </button>
            </div>
          )}

          {/* TAB: CHANGES or ARCHIVE */}
          {(tab === "changes" || tab === "archive") && (
            <div class={"sp-layout" + (detail || detailLoading ? " has-detail" : "")}>
              <div class="sp-list">
                {(tab === "changes" ? filteredChanges : filteredArchive).length === 0 ? (
                  <div class="sp-empty">
                    <h3>{tab === "changes" ? L("No active changes", "Активных изменений нет") : L("Archive is empty", "Архив пуст")}</h3>
                    <p>{tab === "changes" ? L("Create a change in openspec/changes/ or ask an agent to write a specification.", "Создайте change в openspec/changes/ или попросите агента оформить спецификацию.") : L("Completed and archived changes will appear here.", "Завершённые и архивированные изменения появятся здесь.")}</p>
                  </div>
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
                          <span>{L("Tasks:", "Задачи:")} <b>{c.tasks.done}/{c.tasks.total}</b></span>
                          {drift && <span class={"sp-badge " + drift.cls}>{drift.icon} {drift.text}</span>}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* DETAIL PANEL */}
              {detailLoading ? (
                <div class="sp-detail" role="status" aria-label={L("Loading change details…", "Загрузка деталей изменения…")}>
                  <div class="sk sk-title" />
                  <div class="sk sk-meta" />
                </div>
              ) : detail ? (
                <section class="sp-detail" aria-label={L(`Change details ${detail.id}`, `Детали изменения ${detail.id}`)}>
                  <div class="sp-detail-head">
                    <div class="sp-detail-head-row">
                      <h2 class="sp-detail-title">{detail.title}</h2>
                      <ValidationBadge validation={detail.validation} />
                    </div>
                    <div class="sp-detail-path">{detail.relPath}</div>
                    <div class="sp-card-meta">
                      <span>{L("Tasks:", "Задачи:")} <b>{detail.tasks.done}/{detail.tasks.total}</b> ({detail.tasks.percent}%)</span>
                      {(() => {
                        const d = driftBadge(detail.drift);
                        return d ? <span class={"sp-badge " + d.cls}>{d.icon} {d.text}</span> : null;
                      })()}
                      {detail.busy && <span class="sp-badge is-warn">{L("⏳ Agent turn in progress", "⏳ Идёт ход агента")}</span>}
                    </div>
                  </div>

                  {!detail.archived && (
                    <div class="sp-actions">
                      <button
                        type="button"
                        class="sp-btn is-primary"
                        disabled={offline || launching}
                        title={project.isGit ? L("Create a separate copy (git worktree) and open a chat with an agent", "Создать отдельную копию (git worktree) и открыть чат с агентом") : L("Open a new chat with an agent for this task", "Открыть новый чат с агентом по этой задаче")}
                        onClick={() => startInChat({ prompt: buildWorkPrompt(detail), worktree: Boolean(project.isGit), branchHint: detail.id })}
                      >
                        {project.isGit ? L("Start work (worktree)", "В работу (копия)") : L("Open regular chat", "Открыть обычный чат")}
                      </button>
                      <button
                        type="button"
                        class="sp-btn"
                        disabled={offline}
                        title={L("Run a Temporal pipeline for this change", "Запустить Temporal-пайплайн по этому изменению")}
                        onClick={() => navigate(`/temporal/start?${new URLSearchParams({ directory, change: detail.id })}`)}
                      >
                        {L("Run pipeline", "Запустить пайп")}
                      </button>
                      <button
                        type="button"
                        class="sp-btn"
                        disabled={offline || launching}
                        onClick={() => startInChat({ prompt: buildFixSpecPrompt(detail), worktree: false })}
                      >
                        {L("Ask agent to update spec", "Попросить агента обновить спеку")}
                      </button>
                      <button
                        type="button"
                        class="sp-btn is-danger"
                        disabled={offline || !detail.archiveReady}
                        title={detail.archiveReady ? L("Move change to archive", "Перенести изменение в архив") : (detail.archiveBlockers?.[0]?.message || L("Archiving unavailable", "Архивация недоступна"))}
                        onClick={() => setArchiveModal({ id: detail.id, busy: false, collision: null })}
                      >
                        {L("Archive", "Архивировать")}
                      </button>
                    </div>
                  )}

                  {!detail.archived && detail.archiveBlockers?.length > 0 && (
                    <div class="sp-issues" role="note" aria-label={L("Archive blockers", "Причины блокировки архивации")}>
                      {detail.archiveBlockers.map((b, i) => (
                        <div key={i} class="sp-issue-item is-warn">
                          <strong>{L("! Cannot archive:", "! Нельзя архивировать:")}</strong> {b.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {(detail.validation?.errors?.length > 0 || detail.validation?.warnings?.length > 0) && (
                    <div class="sp-issues" role="region" aria-label={L("Validation results", "Результаты валидации")}>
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
                      <span class="sp-banner-body"><b>{L("! Write conflict (409):", "! Конфликт записи (409):")}</b> {conflictBanner.message}</span>
                      <button type="button" class="sp-btn is-primary" onClick={applyFreshFromDisk}>{L("Reload from disk", "Обновить с диска")}</button>
                    </div>
                  )}

                  <div class="sp-subtabs" role="tablist" aria-label={L("Change files", "Файлы изменения")}>
                    <button type="button" role="tab" class="sp-subtab" aria-selected={detailSubtab === "tasks" ? "true" : "false"} onClick={() => setDetailSubtab("tasks")}>
                      {L("Tasks", "Задачи")} ({detail.tasks.done}/{detail.tasks.total})
                    </button>
                    <button type="button" role="tab" class="sp-subtab" title="proposal.md" aria-selected={detailSubtab === "proposal" ? "true" : "false"} onClick={() => setDetailSubtab("proposal")}>
                      {L("Proposal", "Описание")}
                    </button>
                    <button type="button" role="tab" class="sp-subtab" title="design.md" aria-selected={detailSubtab === "design" ? "true" : "false"} onClick={() => setDetailSubtab("design")}>
                      {L("Design", "Архитектура")}
                    </button>
                    <button type="button" role="tab" class="sp-subtab" title="specs/*/spec.md" aria-selected={detailSubtab === "deltas" ? "true" : "false"} onClick={() => setDetailSubtab("deltas")}>
                      {L("Specs", "Спеки")} ({detail.specDeltas?.length ?? 0})
                    </button>
                  </div>

                  {detailSubtab === "tasks" && (
                    <div>
                      {detail.tasksError ? (
                        <div class="sp-banner is-err"><span class="sp-banner-body">{detail.tasksError.message}</span></div>
                      ) : detail.tasks.sections.length === 0 ? (
                        <p class="hint">{L("No checkboxes in ", "В ")}<code>tasks.md</code>{L(".", " нет чекбоксов.")}</p>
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
                      {detail.proposal?.text ? <Markdown text={detail.proposal.text} /> : <p class="hint">{detail.proposal?.tooLarge ? L("proposal.md is larger than 1 MB — open it in an editor.", "Файл proposal.md больше 1 МБ — откройте его в редакторе.") : L("proposal.md is missing.", "proposal.md отсутствует.")}</p>}
                    </div>
                  )}

                  {detailSubtab === "design" && (
                    <div class="sp-md-box">
                      {detail.design?.text ? <Markdown text={detail.design.text} /> : <p class="hint">{detail.design?.tooLarge ? L("design.md is larger than 1 MB — open it in an editor.", "Файл design.md больше 1 МБ — откройте его в редакторе.") : L("design.md is missing.", "design.md отсутствует.")}</p>}
                    </div>
                  )}

                  {detailSubtab === "deltas" && (
                    <div class="sp-list">
                      {(detail.specDeltas ?? []).length === 0 ? (
                        <p class="hint">{L("No ", "Нет файлов ")}<code>specs/*/spec.md</code>{L(" files.", ".")}</p>
                      ) : (
                        detail.specDeltas.map((d) => (
                          <div class="sp-md-box" key={d.capability}>
                            <div class="sp-card-meta" style={{ marginBottom: "8px" }}>
                              <b>{d.capability}</b>
                              <span class="sp-badge is-muted">SHALL: {d.shallCount ?? 0}</span>
                              <span class="sp-badge is-muted">{L("Scenarios:", "Сценариев:")} {d.scenariosCount ?? 0}</span>
                            </div>
                            {d.tooLarge ? <p class="hint">{L("File is too large (> 1 MB).", "Файл слишком большой (> 1 МБ).")}</p> : <Markdown text={d.markdown || ""} />}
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
                  <div class="sp-empty">
                    <h3>{L("No canonical specifications", "Канонических спецификаций нет")}</h3>
                    <p>{L("After changes are merged, specifications are stored in ", "После слияния изменений спецификации сохраняются в ")}<code>openspec/specs/*/spec.md</code>.</p>
                  </div>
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
                        <span>{L("Requirements:", "Требований:")} {s.requirementsCount}</span>
                        <span>{L("Scenarios:", "Сценариев:")} {s.scenariosCount}</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
              {specLoading ? (
                <div class="sp-detail" role="status"><div class="sk sk-title" /></div>
              ) : specDetail ? (
                <section class="sp-detail">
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
                <div class="sk-list" role="status" aria-label={L("Checking Beads…", "Проверка Beads…")}>
                  <div class="sk-row"><div class="sk sk-title" /></div>
                </div>
              ) : beadsError ? (
                <div class="sp-banner is-err" role="alert">
                  <span class="sp-banner-body">✕ {beadsError}</span>
                </div>
              ) : beads && !beads.hasBeadsDir ? (
                <div class="sp-empty">
                  <h2>{L("This project has no ", "В этом проекте нет ")}<code>.beads/</code></h2>
                  <p>{L("The Beads connector activates automatically when a ", "Коннектор Beads активируется автоматически, когда в корне проекта появляется папка ")}<code>.beads/</code>{L(" directory appears in the project root.", ".")}</p>
                </div>
              ) : beads && beads.cliAvailable === false ? (
                <div class="sp-empty" data-beads-missing-cli="true">
                  <h2>! CLI <code>bd</code>{L(" is not installed on the server", " не установлен на сервере")}</h2>
                  <p>{L("A ", "В проекте найдена папка ")}<code>.beads/</code>{L(" directory was found in the project, but the ", ", но бинарник ")}<code>bd</code>{L(" binary is missing from PATH. Install it to view the task graph (the OpenSpec tab continues working without limitations):", " отсутствует в PATH. Установите его, чтобы просматривать граф задач (вкладка OpenSpec продолжает работать без ограничений):")}</p>
                  <code class="sp-code">{beads.installHint}</code>
                  <button type="button" class="sp-btn is-primary" disabled={offline} onClick={() => loadBeads(directory)}>
                    {L("Check again", "Проверить снова")}
                  </button>
                </div>
              ) : beads?.error ? (
                <div class="sp-empty" role="alert">
                  <h2>{L("✕ Failed to read Beads: ", "✕ Ошибка чтения Beads: ")}{beads.error.message}</h2>
                  {beads.error.stderr && <code class="sp-code">{beads.error.stderr}</code>}
                  <button type="button" class="sp-btn is-primary" disabled={offline} onClick={() => loadBeads(directory)}>
                    {L("Retry", "Повторить")}
                  </button>
                </div>
              ) : beads ? (
                <>
                  <div class="sp-kpi-row">
                    <div class="sp-kpi is-ok"><div class="sp-kpi-val">{beads.summary.ready}</div><div class="sp-kpi-lbl">{L("Ready", "Готово к работе")}</div></div>
                    <div class="sp-kpi"><div class="sp-kpi-val">{beads.summary.inProgress}</div><div class="sp-kpi-lbl">{L("In progress", "В работе")}</div></div>
                    <div class="sp-kpi is-err"><div class="sp-kpi-val">{beads.summary.blocked}</div><div class="sp-kpi-lbl">{L("Blocked", "Заблокировано")}</div></div>
                    <div class="sp-kpi"><div class="sp-kpi-val">{beads.summary.closed}</div><div class="sp-kpi-lbl">{L("Closed", "Закрыто")}</div></div>
                  </div>
                  <div class="sp-toolbar">
                    <button type="button" class="sp-btn" disabled={offline} onClick={() => loadBeads(directory)}>{L("Refresh graph", "Обновить граф")}</button>
                  </div>
                  {[
                    { key: "ready", title: L("✓ Ready", "✓ Готово к работе (ready)"), items: beads.ready },
                    { key: "inProgress", title: L("⏳ In progress", "⏳ В работе"), items: beads.inProgress },
                    { key: "blocked", title: L("! Blocked", "! Заблокировано (blocked)"), items: beads.blocked },
                  ].map((grp) => (
                    <section class="sp-beads-group" key={grp.key}>
                      <h3>{grp.title} <span class="sp-cnt">{grp.items.length}</span></h3>
                      {grp.items.length === 0 ? (
                        <p class="hint">{L("Empty", "Пусто")}</p>
                      ) : (
                        grp.items.map((b) => (
                          <div class="sp-bead-card" key={b.id}>
                            <div class="sp-card-top">
                              <span class="sp-card-title">{b.title}</span>
                              <span class="sp-bead-id">{b.id}</span>
                            </div>
                            {b.activeBlockers?.length > 0 && (
                              <div class="sp-card-meta">
                                <span class="sp-badge is-err">{L("Blocked:", "Заблокировано:")} {b.activeBlockers.join(", ")}</span>
                              </div>
                            )}
                            <div class="sp-actions">
                              <button
                                type="button"
                                class="sp-btn"
                                disabled={offline || launching}
                                onClick={() => startInChat({ prompt: buildBeadsPrompt(b), worktree: Boolean(project.isGit), branchHint: b.id })}
                              >
                                {L("Start in chat", "Запустить в чат")}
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
        <Modal title={L("Archive change?", "Архивировать изменение?")} onClose={() => !archiveModal.busy && setArchiveModal(null)}>
          {archiveModal.collision ? (
            <div class="modal-body">
              <p><b>{L("! An archive with this name already exists:", "! Архив с таким именем уже существует:")}</b> <code>{archiveModal.collision.targetName}</code>.</p>
              <p>{L("The source folder was not modified. You can move it with suffix ", "Исходная папка не тронута. Можно перенести с суффиксом ")}<code>{archiveModal.collision.suggestedSuffix}</code>:</p>
              <code class="sp-code">openspec/changes/archive/{archiveModal.collision.targetName}{archiveModal.collision.suggestedSuffix}</code>
              <div class="sp-actions" style={{ marginTop: "14px" }}>
                <button type="button" class="sp-btn" disabled={archiveModal.busy} onClick={() => setArchiveModal(null)}>{L("Cancel", "Отмена")}</button>
                <button
                  type="button"
                  class="sp-btn is-primary"
                  disabled={archiveModal.busy}
                  onClick={() => handleArchiveConfirm(archiveModal.collision.suggestedSuffix)}
                >
                  {archiveModal.busy ? L("Moving…", "Переношу…") : L(`Archive with ${archiveModal.collision.suggestedSuffix}`, `Архивировать с ${archiveModal.collision.suggestedSuffix}`)}
                </button>
              </div>
            </div>
          ) : (
            <div class="modal-body">
              <p>{L("All ", "Все пункты ")}<code>tasks.md</code>{L(" items are complete and the schema is valid. The change folder will be atomically moved to:", " выполнены и схема валидна. Папка изменения будет атомарно перенесена в:")}</p>
              <code class="sp-code">openspec/changes/archive/{todayStr}-{archiveModal.id}</code>
              <div class="sp-actions" style={{ marginTop: "14px" }}>
                <button type="button" class="sp-btn" disabled={archiveModal.busy} onClick={() => setArchiveModal(null)}>{L("Cancel", "Отмена")}</button>
                <button type="button" class="sp-btn is-primary" disabled={archiveModal.busy} onClick={() => handleArchiveConfirm("")}>
                  {archiveModal.busy ? L("Archiving…", "Архивирую…") : L("Archive", "Архивировать")}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* MODAL: INIT OPENSPEC */}
      {initModal && (
        <Modal title={L("Initialize OpenSpec?", "Инициализировать OpenSpec?")} onClose={() => !initBusy && setInitModal(false)}>
          <div class="modal-body">
            <p>{L("In directory ", "В каталоге ")}<code>{directory}</code>{L(", folders ", " будут созданы папки ")}<code>openspec/specs/</code>, <code>openspec/changes/</code>{L(" and a default ", " и базовый ")}<code>openspec/config.yaml</code>{L(" will be created. Existing files will not be overwritten.", ". Существующие файлы не перезаписываются.")}</p>
            <div class="sp-actions" style={{ marginTop: "14px" }}>
              <button type="button" class="sp-btn" disabled={initBusy} onClick={() => setInitModal(false)}>{L("Cancel", "Отмена")}</button>
              <button type="button" class="sp-btn is-primary" disabled={initBusy} onClick={handleInitOpenspec}>
                {initBusy ? L("Creating…", "Создаю…") : L("Create openspec/", "Создать openspec/")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
