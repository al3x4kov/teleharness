// FEAT-20.7: «Рабочие копии» проекта (#/worktrees?directory=…, кр. 15–16;
// кадры T-15, P-4, D-5): все копии репозитория — чат/запуск, ветка, изменено,
// размер, состояние, пересечения; «Ветки без чата»; настройки слияния и тестов.
import { useEffect, useRef, useState } from "preact/hooks";
import { api, explainApiError } from "../../lib/api.js";
import { navigate, useRoute } from "../../lib/router.js";
import { hashDirectory } from "../../lib/git-client.js";
import { me, setNotice } from "../../lib/store.js";
import { t } from "../../lib/i18n.js";
import { aheadLine, filesWord, fmtBytes, shortBranch, wtApi, wtTick } from "../../lib/worktree-client.js";
import ProjectPicker from "../ProjectPicker.jsx";
import { BranchIcon } from "../chat/Worktree.jsx";
import { Modal } from "./HomeView.jsx";
import "../worktree.css";

function stateWord(it) {
  if (it.gone) return { cls: "is-warn", text: t("worktree.state.gone") };
  if (it.state === "merged") return { cls: "is-ok", text: t("worktree.state.merged") };
  if (it.state === "merging") return { cls: "", text: t("worktree.state.merging") };
  if (it.state === "orphaned") return { cls: "is-warn", text: t("worktree.state.orphaned") };
  if ((it.overlaps ?? []).some((o) => o.conflict)) return { cls: "is-warn", text: t("worktree.state.conflict") };
  if ((it.overlaps ?? []).length) return { cls: "is-warn", text: t("worktree.state.overlap") };
  return { cls: "", text: t("worktree.state.active") };
}

export default function WorktreesView({ directory: dirProp = null } = {}) {
  const route = useRoute();
  const routeDir = route?.view === "worktrees" && route?.query?.directory ? String(route.query.directory) : null;
  const dir = dirProp ?? routeDir ?? hashDirectory();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [settings, setSettings] = useState(null);
  const [testCmd, setTestCmd] = useState("");
  const [confirmBranch, setConfirmBranch] = useState(null);
  const [deletingBranch, setDeletingBranch] = useState(false);
  const [wsProjects, setWsProjects] = useState([]);
  const mountedRef = useRef(true);
  const reqIdRef = useRef(0);
  const prevDirRef = useRef(dir);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqIdRef.current += 1;
    };
  }, []);

  const load = async (targetDir = dir) => {
    const reqId = ++reqIdRef.current;
    if (!targetDir) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await wtApi.ofRepo(targetDir);
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setData(r);
      setError(null);
      const withCmd = r.items?.find((x) => x.testCmd !== undefined);
      if (withCmd) setTestCmd((prev) => prev || (withCmd.testCmd ?? ""));
    } catch (err) {
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setError(explainApiError(err, t("worktree.view.loadFailed")));
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    const dirChanged = prevDirRef.current !== dir;
    prevDirRef.current = dir;
    if (dirChanged) {
      reqIdRef.current += 1;
      setData(null);
      setError(null);
      setTestCmd("");
      setConfirmBranch(null);
    }
    if (dir) {
      void load(dir);
    } else {
      reqIdRef.current += 1;
      setLoading(false);
      api.workspaces().then(
        (r) => mountedRef.current && setWsProjects(Array.isArray(r?.projects) ? r.projects : []),
        () => mountedRef.current && setWsProjects([]),
      );
    }
    wtApi.settings().then((s) => mountedRef.current && setSettings(s)).catch(() => {});
  }, [dir, wtTick.value]);

  const name = data?.name ?? (dir ? dir.split(/[\\/]/).filter(Boolean).pop() : "");
  const isGitRepo = Boolean(data && data.repo !== false);
  const saveSettings = async (patch) => {
    try {
      setSettings(await wtApi.saveSettings(patch));
    } catch (err) {
      setNotice(err?.message ?? t("worktree.view.saveFailed"));
    }
  };
  const doDeleteBranch = async () => {
    if (!confirmBranch || deletingBranch) return;
    setDeletingBranch(true);
    try {
      await wtApi.deleteBranch(dir, confirmBranch);
      setConfirmBranch(null);
      await load();
    } catch (err) {
      setNotice(err?.message ?? t("worktree.view.deleteBranchFailed"));
    } finally {
      setDeletingBranch(false);
    }
  };
  return (
    <div class="page" data-req="FEAT-20.7">
      <header class="page-header is-project">
        <button class="icon-btn" type="button" onClick={() => history.back()} aria-label={t("common.back")}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <div class="project-heading">
          <h1 class="page-title">{t("worktree.view.title")}</h1>
          <div class="wt-muted">{name}{!error && isGitRepo && data?.items ? t("worktree.view.countOf", { n: data.items.length, max: data.limits?.max ?? 20 }) : ""}</div>
        </div>
        {dir ? (
          <button class="icon-btn" type="button" onClick={() => load()} aria-label={t("git.view.refresh")} disabled={loading}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2.3 5.7" />
              <path d="M20 4v7h-7" />
            </svg>
          </button>
        ) : null}
      </header>
      <div class="wt-list">
        {!dir ? (
          <div class="wt-card wt-full wt-empty-card">
            <p class="wt-muted">{t("worktree.view.pickProject")}</p>
            <ProjectPicker
              projects={wsProjects}
              value=""
              placeholder={t("git.empty.pickPlaceholder")}
              showPath={me.value?.role === "admin"}
              onChange={(d) => d && navigate(`/worktrees?directory=${encodeURIComponent(d)}`)}
            />
            <div class="wt-card-actions" style="margin-top:10px">
              <button type="button" class="btn" onClick={() => navigate("/")}>{t("worktree.view.goChats")}</button>
            </div>
          </div>
        ) : null}
        {error ? (
          <div class="wt-card wt-full" role="alert">
            <p class="wt-bad"><span aria-hidden="true">✕</span> {error}</p>
            <div class="wt-card-actions">
              <button type="button" class="btn" disabled={loading} onClick={() => load()}>{t("common.retry")}</button>
            </div>
          </div>
        ) : null}
        {!error && data && data.repo === false ? <p class="wt-muted wt-full">{t("worktree.view.notGit")}</p> : null}
        {!error && isGitRepo && data.items?.length === 0 ? <p class="wt-muted wt-full">{t("worktree.view.empty")}</p> : null}
        {!error && isGitRepo ? (data.items ?? []).map((it) => {
          const s = stateWord(it);
          return (
            <div class="wt-card" key={it.id}>
              <div class="wt-card-top">
                <span class="wt-card-title">{it.kind === "run" ? t("worktree.view.runTitle", { title: it.title ?? "" }) : it.title || t("worktree.view.chatFallback")}</span>
                <span class={"wt-state " + s.cls}>{s.text}</span>
              </div>
              <div class="wt-branch"><BranchIcon size={14} /><span class="wt-branch-name" title={it.branch}>{shortBranch(it.branch, 40)}</span></div>
              <div class="wt-muted">{t("worktree.view.fromBase", { base: it.base })} · {aheadLine(it)} · {filesWord(it.filesCount ?? 0)} · {fmtBytes(it.size)}</div>
              {(it.overlaps ?? []).length ? <div class="wt-muted">{t("worktree.view.overlaps", { list: it.overlaps.map((o) => (o.kind === "main" ? t("worktree.view.mainCopyLower") : o.kind === "base" ? it.base : `«${o.title ?? o.branch}»`) + ` (${o.files.length})`).join(", ") })}</div> : null}
              <div class="wt-card-actions">
                {it.sid ? <button type="button" class="btn" onClick={() => navigate(`/chat/${it.sid}`)}>{t("worktree.view.openChat")}</button> : null}
                {it.runId ? <button type="button" class="btn" onClick={() => navigate(`/temporal/run/${encodeURIComponent(it.runId)}`)}>{t("worktree.view.openRun")}</button> : null}
              </div>
            </div>
          );
        }) : null}
        {!error && isGitRepo && data.branches?.length ? (
          <div class="wt-full">
            <h2 class="wt-section-title">{t("worktree.view.orphanBranches")}</h2>
            {data.branches.map((b) => (
              <div class="wt-card" key={b.name}>
                <div class="wt-branch"><BranchIcon size={14} /><span class="wt-branch-name" title={b.name}>{shortBranch(b.name, 40)}</span></div>
                <div class="wt-muted">{b.subject}</div>
                <div class="wt-card-actions">
                  <button type="button" class="btn is-danger-outline" onClick={() => setConfirmBranch(b.name)}>{t("worktree.view.deleteBranch")}</button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {!error && isGitRepo && dir ? (
          <div class="wt-full">
            <h2 class="wt-section-title">{t("worktree.view.settings")}</h2>
            <div class="wt-settings">
              <label class="wt-field">
                <span>{t("worktree.view.defaultMerge")}</span>
                <select value={settings?.mergeMethod ?? "squash"} onChange={(e) => saveSettings({ mergeMethod: e.currentTarget.value })}>
                  <option value="squash">{t("worktree.method.squash")}</option>
                  <option value="merge">{t("worktree.method.merge")}</option>
                  <option value="ff">{t("worktree.method.ff")}</option>
                </select>
              </label>
              <label class="wt-field">
                <span>{t("worktree.view.testTimeout")}</span>
                <input type="text" inputMode="numeric" value={String(settings?.testTimeoutMin ?? 10)} onChange={(e) => saveSettings({ testTimeoutMin: Number(e.currentTarget.value) })} />
              </label>
              <label class="wt-field">
                <span>{t("worktree.view.testCmd")}</span>
                <input type="text" value={testCmd} placeholder="npm test" onInput={(e) => setTestCmd(e.currentTarget.value)} onChange={async (e) => {
                  const v = e.currentTarget.value.trim();
                  try {
                    await wtApi.setTestCmd(dir, v || null);
                    setNotice(v ? t("worktree.view.testCmdSaved") : t("worktree.view.testCmdNone"));
                  } catch (err) {
                    setNotice(err?.message ?? t("worktree.view.saveFailed"));
                  }
                }} />
              </label>
            </div>
          </div>
        ) : null}
      </div>
      {confirmBranch ? (
        <Modal title={t("worktree.view.deleteBranchTitle")} onClose={() => !deletingBranch && setConfirmBranch(null)}>
          <p class="modal-body">
            {t("worktree.view.deleteBranchLead")} <code>{confirmBranch}</code>? {t("worktree.view.deleteBranchNote")}
          </p>
          <div class="modal-actions">
            <button type="button" class="btn" disabled={deletingBranch} onClick={() => setConfirmBranch(null)}>{t("common.cancel")}</button>
            <button type="button" class="btn-danger" disabled={deletingBranch} onClick={doDeleteBranch}>{deletingBranch ? t("worktree.view.deletingBranch") : t("worktree.view.deleteBranch")}</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
