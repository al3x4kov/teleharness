// Project screen (Claude-style container): header with the folder, a
// "Новый чат" scoped to this directory (POST /session?directory=X), and the
// folder's chats — the same date-grouped swipe/hover rows as «Чаты» (rename /
// delete, BUG-02.6). `id` is the decoded directory from the router. Folders
// added via «Добавить проект» can be removed from the list here (their chats
// stay in history); auto-projects (folders with chats) have no trash can.
// Chats opened here remember the project as their «Назад» target.
import { useEffect, useState } from "preact/hooks";
import "../views.css";
import {
  busyMap, createAndOpen, deleteChat, explainApiError, me, removeUserProject, renameSession, agents, sessions, setNotice, userProjects,
} from "../../lib/store.js";
import { api } from "../../lib/api.js";
import { dirBasename, groupSessionsByDate, isPipelineStepSession, isSubagentSession, projectDisplayName } from "../../lib/normalize.js";
import { navigate } from "../../lib/router.js";
import { gitHash } from "../../lib/git-client.js"; // FEAT-18.8
import BranchIcon from "../git/BranchIcon.jsx"; // TASK-18.13 D9
import "../git/git.css";
import { Glyph } from "../Pickers.jsx";
import { ProjectCost } from "./ProjectCost.jsx"; // FEAT-20.6
import DevServicesCard from "../DevServicesCard.jsx"; // FEAT-23.3
import {
  DeleteModal, LoadError, Modal, RenameModal, SessionRow, useSessionList,
} from "./HomeView.jsx";
import { t } from "../../lib/i18n.js";

function normDir(p) {
  const s = String(p ?? "").trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
}

export default function ProjectView({ id, client = api }) {
  const [loadState, retry] = useSessionList();
  const [creating, setCreating] = useState(false);
  const [creatingWt, setCreatingWt] = useState(null);
  const [branchInfo, setBranchInfo] = useState(null);
  const [wsProject, setWsProject] = useState(null);
  const [resolvedCanonical, setResolvedCanonical] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const dir = typeof id === "string" ? id : "";
  const dirKey = normDir(dir);

  // BUG-413 + BUG-435: fetch server Workspace Registry entry to merge symlink aliases
  // (e.g. symlink aliases <-> canonical paths) and detect server-pinned projects.
  useEffect(() => {
    setWsProject(null);
    setResolvedCanonical(null);
    if (!dir || typeof client?.workspaces !== "function") return undefined;
    let alive = true;
    const findMatch = (projects, key) =>
      projects.find(
        (p) =>
          normDir(p?.directory) === key ||
          (Array.isArray(p?.aliases) && p.aliases.some((a) => normDir(a) === key)),
      ) ?? null;

    client.workspaces().then(async (r) => {
      if (!alive) return;
      const projects = Array.isArray(r?.projects) ? r.projects : [];
      let matched = findMatch(projects, dirKey);
      if (!matched && typeof client?.checkDir === "function") {
        try {
          const chk = await client.checkDir(dir);
          if (!alive) return;
          const canon = typeof chk?.canonical === "string" ? chk.canonical.trim() : "";
          if (canon && normDir(canon) !== dirKey) {
            setResolvedCanonical(canon);
            matched = findMatch(projects, normDir(canon));
          }
        } catch {
          // Ignore dircheck fallback errors
        }
      }
      if (alive && matched) setWsProject(matched);
    }, () => {});
    return () => { alive = false; };
  }, [dir]);

  const effectiveDir = wsProject?.directory || resolvedCanonical || dir;
  const dirKeys = new Set([dirKey]);
  if (wsProject?.directory) dirKeys.add(normDir(wsProject.directory));
  if (resolvedCanonical) dirKeys.add(normDir(resolvedCanonical));
  if (Array.isArray(wsProject?.aliases)) {
    for (const a of wsProject.aliases) {
      const k = normDir(a);
      if (k) dirKeys.add(k);
    }
  }

  const origin = "/project/" + encodeURIComponent(effectiveDir);
  const items = sessions.value.filter(
    (s) => dirKeys.has(normDir(s.directory)) && !isSubagentSession(s, agents.value) && !isPipelineStepSession(s),
  );
  const groups = groupSessionsByDate(items);
  const isUserAdded = userProjects.value.some((x) => dirKeys.has(normDir(x)));
  const isServerPinned = Boolean(wsProject?.pinned);
  const canRemove = isUserAdded || isServerPinned;
  const name = wsProject?.isHome
    ? t("project.home")
    : (wsProject?.displayLabel || projectDisplayName(effectiveDir) || t("project.fallbackName"));
  const isAdmin = me.value?.role === "admin";

  useEffect(() => {
    setBranchInfo(null);
    if (!effectiveDir || typeof client?.gitBranches !== "function") return undefined;
    let alive = true;
    client.gitBranches({ directory: effectiveDir }).then((r) => {
      if (alive && r?.repo) setBranchInfo(r);
    }, () => {});
    return () => { alive = false; };
  }, [effectiveDir]);

  async function newChat(targetDir = effectiveDir) {
    if (creating || creatingWt) return;
    if (targetDir === effectiveDir) setCreating(true);
    else setCreatingWt(targetDir);
    try {
      await createAndOpen({ directory: targetDir }); // navigates into the chat
    } catch (err) {
      // Same honesty as Home (BUG-01.40): a silent reset reads as a dead
      // button; policy refusals are named (ISSUE-002).
      setCreating(false);
      setCreatingWt(null);
      setNotice(explainApiError(err, t("project.createFailed", { name: projectDisplayName(targetDir) || name })), 10_000);
    }
  }

  return (
    <div class="page">
      <header class="page-header is-project">
        <button class="icon-btn" type="button" onClick={() => navigate("/projects")} aria-label={t("project.back")}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div class="project-heading">
          <h1>{name}</h1>
          <div class="project-sub">{effectiveDir}</div>
        </div>
        {canRemove && (
          <button class="icon-btn" type="button" onClick={() => setRemoving(true)} aria-label={t("project.remove")}>
            <Glyph name="trash" size={22} />
          </button>
        )}
      </header>
      <button class="btn-primary project-new" type="button" onClick={() => newChat(effectiveDir)} disabled={creating || Boolean(creatingWt) || !effectiveDir} aria-busy={creating ? "true" : undefined}>
        {creating ? <span class="btn-spin" aria-hidden="true" /> : <Glyph name="plus" />}
        {creating ? t("home.creating") : t("project.newChat", { name })}
      </button>
      {/* FEAT-18.8: git проекта (не под git — экран так и скажет) */}
      {effectiveDir && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-18.8" onClick={() => navigate(gitHash({ directory: effectiveDir }))}>
          <BranchIcon /> Git
        </button>
      )}
      {/* FEAT-20.7: рабочие копии репозитория проекта */}
      {effectiveDir && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-20.7" onClick={() => navigate(`/worktrees?${new URLSearchParams({ directory: effectiveDir })}`)}>
          <BranchIcon /> {t("project.worktrees")}
        </button>
      )}
      {/* FEAT-21.1: OpenSpec Workbench + Beads */}
      {effectiveDir && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-21.1" onClick={() => navigate(`/specs?${new URLSearchParams({ directory: effectiveDir })}`)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
            <rect x="9" y="3" width="6" height="4" rx="1" />
            <path d="m9 14 2 2 4-4" />
          </svg>{" "}
          {t("project.specs")}
        </button>
      )}
      {/* FEAT-21.4: admin-only веб-терминал в папке проекта */}
      {effectiveDir && isAdmin && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-21.4" onClick={() => navigate(`/terminal?${new URLSearchParams({ directory: effectiveDir })}`)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m4 17 6-6-6-6" />
            <path d="M12 19h8" />
          </svg>{" "}
          {t("project.terminal")}
        </button>
      )}
      {/* FEAT-23.2: компактная полоса веток и существующих git worktree */}
      {branchInfo?.repo && ((branchInfo.worktrees?.length ?? 0) > 1 || (branchInfo.local?.length ?? 0) > 1) && (
        <section class="proj-wt-strip" data-feat="FEAT-23.2" aria-label={t("project.branchesAria")}>
          <div class="proj-wt-head">
            <span>
              <BranchIcon /> {t("project.branchesCount", { count: branchInfo.local?.length ?? 0 })}
              {(branchInfo.worktrees?.length ?? 0) > 1 ? ` · ${t("project.worktreesCount", { count: branchInfo.worktrees.length })}` : ""}
            </span>
            <button type="button" class="gbtn git-br-btn" onClick={() => navigate(gitHash({ directory: effectiveDir }))}>
              {t("project.manageBranches")}
            </button>
          </div>
          {(branchInfo.worktrees?.length ?? 0) > 1 && branchInfo.worktrees.map((w, idx) => (
            <div class="proj-wt-row" key={w.path || `pwt-${idx}`}>
              <div class="proj-wt-meta">
                <b>{w.label || (w.isMain ? t("project.worktreeMain") : t("project.worktreeIndex", { n: idx + 1 }))}</b>
                {w.branch && <em class="git-br-tag">{w.branch}</em>}
                {w.isCurrent && <em class="git-br-tag is-on">{t("project.worktreeCurrent")}</em>}
              </div>
              {isAdmin && w.path && (
                <div class="proj-wt-actions">
                  <button
                    type="button"
                    class="gbtn git-br-btn"
                    disabled={creating || Boolean(creatingWt)}
                    aria-busy={creatingWt === w.path ? "true" : undefined}
                    onClick={() => newChat(w.path)}
                  >
                    {creatingWt === w.path ? t("home.creating") : t("project.chatInWorktree")}
                  </button>
                  {!w.isCurrent && (
                    <button
                      type="button"
                      class="gbtn git-br-btn"
                      onClick={() => navigate(gitHash({ directory: w.path }))}
                    >
                      Git
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {effectiveDir && isAdmin && <DevServicesCard directory={effectiveDir} client={client} />}
      {effectiveDir && <ProjectCost dir={effectiveDir} />}
      {loadState === "loading" ? (
        <div class="sk-list" role="status" aria-label={t("project.loading")}>
          {[0, 1, 2].map((i) => (
            <div class="sk-row" key={i}>
              <div class="sk sk-title" />
              <div class="sk sk-meta" />
            </div>
          ))}
        </div>
      ) : loadState === "error" ? (
        <LoadError what={t("project.what")} onRetry={retry} />
      ) : items.length === 0 ? (
        <p class="hint">{t("project.empty")}</p>
      ) : (
        groups.map((g) => (
          <section class="group" key={g.key}>
            <h2 class="group-label">{g.label}</h2>
            {g.items.map((s) => (
              <SessionRow
                key={s.id} session={s} origin={origin} open={openId === s.id}
                onOpen={(sid) => setOpenId(sid)}
                onRename={setRenaming} onDelete={setDeleting}
              />
            ))}
          </section>
        ))
      )}
      {renaming && (
        <RenameModal
          session={renaming} onClose={() => setRenaming(null)}
          onSave={async (title) => {
            let error = null;
            const ok = await renameSession(renaming.id, title, { onError: (m) => (error = m) });
            if (!ok) return error ?? t("home.renameFailed");
            setRenaming(null);
            setOpenId(null);
            return null;
          }}
        />
      )}
      {deleting && (
        <DeleteModal
          session={deleting}
          // BUG-216: как в «Чатах» — предупреждение и стоп хода перед удалением.
          busy={!!busyMap.value[deleting.id]}
          pending={deletingBusy}
          onClose={() => !deletingBusy && setDeleting(null)}
          onConfirm={async () => {
            if (deletingBusy) return;
            setDeletingBusy(true);
            try {
              await deleteChat(deleting.id, { stopFirst: !!busyMap.value[deleting.id] });
              setDeleting(null);
              setOpenId(null);
            } finally {
              setDeletingBusy(false);
            }
          }}
        />
      )}
      {removing && (
        <Modal title={t("project.removeQ")} onClose={() => setRemoving(false)}>
          <p class="modal-text">
            {t("project.removeText", { name: dirBasename(effectiveDir) || effectiveDir })}
          </p>
          <div class="modal-actions">
            <button class="btn" type="button" onClick={() => setRemoving(false)}>{t("common.cancel")}</button>
            <button
              class="btn-danger" type="button"
              onClick={async () => {
                for (const u of [...userProjects.value]) {
                  if (dirKeys.has(normDir(u))) removeUserProject(u);
                }
                removeUserProject(effectiveDir);
                if (effectiveDir !== dir) removeUserProject(dir);
                const rmPin = client?.workspaceRemovePin ?? api.workspaceRemovePin;
                if (typeof rmPin === "function") {
                  await rmPin(effectiveDir).catch(() => {});
                }
                setRemoving(false);
                navigate("/projects");
              }}
            >
              {t("project.removeBtn")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
