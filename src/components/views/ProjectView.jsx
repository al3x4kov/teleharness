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
  const [removing, setRemoving] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const dir = typeof id === "string" ? id : "";
  const dirKey = normDir(dir);
  const origin = "/project/" + encodeURIComponent(dir);
  const items = sessions.value.filter(
    (s) => normDir(s.directory) === dirKey && !isSubagentSession(s, agents.value) && !isPipelineStepSession(s),
  );
  const groups = groupSessionsByDate(items);
  const isUserAdded = userProjects.value.some((x) => normDir(x) === dirKey);
  const name = projectDisplayName(dir) || t("project.fallbackName");
  const isAdmin = me.value?.role === "admin";

  useEffect(() => {
    setBranchInfo(null);
    if (!dir || typeof client?.gitBranches !== "function") return undefined;
    let alive = true;
    client.gitBranches({ directory: dir }).then((r) => {
      if (alive && r?.repo) setBranchInfo(r);
    }, () => {});
    return () => { alive = false; };
  }, [dir]);

  async function newChat(targetDir = dir) {
    if (creating || creatingWt) return;
    if (targetDir === dir) setCreating(true);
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
          <div class="project-sub">{dir}</div>
        </div>
        {isUserAdded && (
          <button class="icon-btn" type="button" onClick={() => setRemoving(true)} aria-label={t("project.remove")}>
            <Glyph name="trash" size={22} />
          </button>
        )}
      </header>
      <button class="btn-primary project-new" type="button" onClick={() => newChat(dir)} disabled={creating || Boolean(creatingWt) || !dir} aria-busy={creating ? "true" : undefined}>
        {creating ? <span class="btn-spin" aria-hidden="true" /> : <Glyph name="plus" />}
        {creating ? t("home.creating") : t("project.newChat", { name })}
      </button>
      {/* FEAT-18.8: git проекта (не под git — экран так и скажет) */}
      {dir && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-18.8" onClick={() => navigate(gitHash({ directory: dir }))}>
          <BranchIcon /> Git
        </button>
      )}
      {/* FEAT-20.7: рабочие копии репозитория проекта */}
      {dir && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-20.7" onClick={() => navigate(`/worktrees?${new URLSearchParams({ directory: dir })}`)}>
          <BranchIcon /> {t("project.worktrees")}
        </button>
      )}
      {/* FEAT-21.1: OpenSpec Workbench + Beads */}
      {dir && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-21.1" onClick={() => navigate(`/specs?${new URLSearchParams({ directory: dir })}`)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
            <rect x="9" y="3" width="6" height="4" rx="1" />
            <path d="m9 14 2 2 4-4" />
          </svg>{" "}
          {t("project.specs")}
        </button>
      )}
      {/* FEAT-21.4: admin-only веб-терминал в папке проекта */}
      {dir && isAdmin && (
        <button class="gbtn git-open" type="button" data-feat="FEAT-21.4" onClick={() => navigate(`/terminal?${new URLSearchParams({ directory: dir })}`)}>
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
            <button type="button" class="gbtn git-br-btn" onClick={() => navigate(gitHash({ directory: dir }))}>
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
      {dir && isAdmin && <DevServicesCard directory={dir} client={client} />}
      {dir && <ProjectCost dir={dir} />}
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
            {t("project.removeText", { name: dirBasename(dir) || dir })}
          </p>
          <div class="modal-actions">
            <button class="btn" type="button" onClick={() => setRemoving(false)}>{t("common.cancel")}</button>
            <button
              class="btn-danger" type="button"
              onClick={() => {
                removeUserProject(dir);
                api.workspaceRemovePin(dir).catch(() => {});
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
