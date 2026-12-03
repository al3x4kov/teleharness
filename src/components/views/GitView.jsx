// FEAT-18.8: the «Git» screen (design/mockups-v2/changes-git.html, frames
// 4–6). #/git/<sid> — the chat's folder (chat menu «⋯ → Git», «Git проекта»
// in the turn sheet); #/git?directory=<dir> — a project (the project card).
// Branch, ↑/↓ to upstream, the last commit, changed files with checkboxes
// (preselect from Настройки → Git), a file → its diff against the last
// commit, the message (by hand or «✦ Предложить сообщение» — a one-off
// request to this chat's model), «Коммит · N файлов», a toast and a refresh.
// Admin: the «Отправка» card with «Отправить ↑N» only when sending is allowed
// in Настройки → Git, the branch has an upstream and is ahead. A user: the
// note that sending and branches are the admin's.
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { me, refreshSessions, sessions } from "../../lib/store.js";
import { navigate, useRoute } from "../../lib/router.js";
import { t } from "../../lib/i18n.js";
import { dirBasename, projectDisplayName } from "../../lib/normalize.js";
import { agoLabel, gitErrorText, gitHash, hashDirectory, preselected, pushErrorView, remoteOf, rootInfo, setGitRepo, suggestErrorView, takeReviewSelection } from "../../lib/git-client.js";
import { filesLabel, splitPath } from "../../lib/diff.js";
import DiffView, { FileRow } from "../git/DiffView.jsx";
import BranchIcon from "../git/BranchIcon.jsx";
import ProjectPicker from "../ProjectPicker.jsx";
import "../git/git.css";

export const tenantNote = () => t("git.tenantNote");
export const TENANT_NOTE = t("git.tenantNote");

// The subtitle under «Git» (TASK-18.13 D10): the chat's title / the project's
// name — never the internal folder of a tenant chat (chats\<id>) and never a
// second «Git» (also on the error screens, where there is no status yet).
export function gitSubtitle({ sid, directory, session, data, admin }) {
  if (sid) {
    const title = typeof session?.title === "string" ? session.title.trim() : "";
    return title || (admin && data?.root ? dirBasename(data.root) : "") || projectDisplayName(session?.directory) || t("common.chat");
  }
  return projectDisplayName(directory) || (typeof data?.name === "string" ? data.name : "") || t("git.view.projectFallback");
}

const short = (s, n = 24) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);

// The chat whose model writes the message: the chat itself, or — on a
// project — its most recent chat.
export function suggestSid(sid, directory, list) {
  if (sid) return sid;
  if (!directory) return null;
  const low = directory.toLowerCase();
  const mine = (Array.isArray(list) ? list : []).filter((s) => String(s?.directory ?? "").toLowerCase() === low);
  mine.sort((a, b) => (b?.time?.updated ?? 0) - (a?.time?.updated ?? 0));
  return mine[0]?.id ?? null;
}

function BackIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}
function RefreshIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </svg>
  );
}

export default function GitView({ id = null, directory: dirProp = null, client = api }) {
  const route = useRoute();
  const sid = id || null;
  const routeDir = route?.view === "git" && route?.query?.directory ? String(route.query.directory) : null;
  const directory = sid ? null : (dirProp ?? routeDir ?? hashDirectory());
  const noTarget = !sid && !directory;
  const where = sid ? { sid } : { directory };
  const isAdmin = me.value?.role === "admin";
  const session = sid ? sessions.value.find((s) => s.id === sid) : null;

  const [st, setSt] = useState({ phase: noTarget ? "empty" : "loading", data: null, error: null, errorStatus: null });
  const [wsProjects, setWsProjects] = useState([]);
  const [branches, setBranches] = useState(null);
  const [branchSearch, setBranchSearch] = useState("");
  const [branchOp, setBranchOp] = useState({ busy: null, error: null }); // busy: 'fetch' | 'switch:<name>' | 'create'
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [newBranchFrom, setNewBranchFrom] = useState("");
  const [preselect, setPreselect] = useState(null); // null until /me/git answered
  const [checked, setChecked] = useState(() => new Set());
  const [msg, setMsg] = useState("");
  const [suggest, setSuggest] = useState({ busy: false, error: null });
  const [commit, setCommit] = useState({ busy: false, error: null });
  const [push, setPush] = useState({ busy: false, error: null });
  const [toast, setToast] = useState(null);
  const [diffAt, setDiffAt] = useState(null);
  const seeded = useRef(false);
  const knownPaths = useRef(new Set());
  const toastTimer = useRef(0);
  const mountedRef = useRef(true);
  const statusReqId = useRef(0);
  const branchesReqId = useRef(0);
  const settingsReqId = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadBranches = async (targetWhere = where) => {
    if (typeof client?.gitBranches !== "function") return;
    const reqId = ++branchesReqId.current;
    try {
      const b = await client.gitBranches(targetWhere);
      if (!mountedRef.current || reqId !== branchesReqId.current) return;
      setBranches(b && b.repo ? b : null);
    } catch {
      // non-fatal: status card still works even if branches endpoint is unavailable
    }
  };

  const load = async ({ reseed = false, reset = false } = {}) => {
    const reqId = ++statusReqId.current;
    branchesReqId.current += 1;
    if (noTarget) {
      setSt({ phase: "empty", data: null, error: null, errorStatus: null });
      return;
    }
    const targetWhere = where;
    const targetSid = sid;
    setSt((s) =>
      reset
        ? { phase: "loading", data: null, error: null, errorStatus: null }
        : { ...s, phase: s.data ? "refreshing" : "loading", error: null, errorStatus: null },
    );
    try {
      const r = await client.gitStatus(targetWhere);
      if (!mountedRef.current || reqId !== statusReqId.current) return;
      if (targetSid) setGitRepo(targetSid, r?.repo === true, rootInfo(r));
      if (reseed) {
        seeded.current = false;
        knownPaths.current = new Set();
      }
      setSt({ phase: "ready", data: r ?? { repo: false }, error: null, errorStatus: null });
      if (r?.repo) loadBranches(targetWhere);
      else setBranches(null);
    } catch (err) {
      if (!mountedRef.current || reqId !== statusReqId.current) return;
      setSt((s) => ({
        ...s,
        phase: "error",
        error: gitErrorText(err, t("git.view.loadFailed")),
        errorStatus: err?.status ?? null,
      }));
    }
  };

  useEffect(() => {
    seeded.current = false;
    knownPaths.current = new Set();
    setBranches(null);
    setBranchOp({ busy: null, error: null });
    setNewBranchOpen(false);
    setNewBranchName("");
    setNewBranchFrom("");
    setBranchSearch("");
    setDiffAt(null);
    setMsg("");
    setSuggest({ busy: false, error: null });
    setCommit({ busy: false, error: null });
    setPush({ busy: false, error: null });
    if (noTarget) {
      statusReqId.current += 1;
      branchesReqId.current += 1;
      setSt({ phase: "empty", data: null, error: null, errorStatus: null });
      api.workspaces().then(
        (r) => mountedRef.current && setWsProjects(Array.isArray(r?.projects) ? r.projects : []),
        () => mountedRef.current && setWsProjects([]),
      );
      return () => clearTimeout(toastTimer.current);
    }
    load({ reset: true });
    const sReqId = ++settingsReqId.current;
    client.getGitSettings().then(
      (r) => {
        if (mountedRef.current && sReqId === settingsReqId.current) {
          setPreselect(r?.preselect === "none" ? "none" : "modified");
        }
      },
      () => {
        if (mountedRef.current && sReqId === settingsReqId.current) setPreselect("modified");
      },
    );
    // a deep link (#/git/<sid>) before any list was loaded: the chat's title
    // for the subtitle comes from the session list (D10)
    if (sid && !sessions.value.some((s) => s.id === sid)) refreshSessions();
    return () => {
      statusReqId.current += 1;
      branchesReqId.current += 1;
      settingsReqId.current += 1;
      clearTimeout(toastTimer.current);
    };
  }, [sid, directory]);

  // Ticks: preselect once both answers are in; after a refresh keep what the
  // user ticked for files still there, new files follow the preselect.
  const files = st.data?.repo ? (Array.isArray(st.data.files) ? st.data.files : []) : [];
  useEffect(() => {
    if (!st.data?.repo || preselect == null) return;
    const paths = new Set(files.map((f) => f.path));
    if (!seeded.current) {
      seeded.current = true;
      knownPaths.current = paths;
      // FEAT-20.1 «Принять и закоммитить»: отмечены ровно файлы принятого пункта ревью
      const fromReview = sid ? takeReviewSelection(sid) : null;
      setChecked(new Set(fromReview ? files.filter((f) => fromReview.includes(f.path) || (f.oldPath && fromReview.includes(f.oldPath))).map((f) => f.path) : preselected(files, preselect)));
    } else {
      const prevKnown = knownPaths.current;
      const added = files.filter((f) => !prevKnown.has(f.path));
      const addedTicks = preselected(added, preselect);
      knownPaths.current = paths;
      setChecked((prev) => {
        const next = new Set([...prev].filter((p) => paths.has(p)));
        for (const p of addedTicks) next.add(p);
        return next;
      });
    }
  }, [st.data, preselect]);

  const flash = (text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  };

  const back = () => {
    if (sid) navigate(`/chat/${encodeURIComponent(sid)}`);
    else if (directory) navigate(`/project/${encodeURIComponent(directory)}`);
    else navigate("/");
  };

  const ticked = files.filter((f) => checked.has(f.path)).map((f) => f.path);
  const toggle = (p) => {
    const next = new Set(checked);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setChecked(next);
  };

  const askSid = suggestSid(sid, directory, sessions.value);
  const doSuggest = async () => {
    if (suggest.busy || ticked.length === 0) return;
    setSuggest({ busy: true, error: null });
    try {
      const r = await client.gitSuggest({ ...where, ...(askSid ? { sid: askSid } : {}) }, ticked);
      const text = typeof r?.message === "string" ? r.message.trim() : "";
      if (text) setMsg(text);
      setSuggest({ busy: false, error: text ? null : { text: t("git.view.noSuggestion"), detail: null } });
    } catch (err) {
      setSuggest({ busy: false, error: suggestErrorView(err) });
    }
  };

  const doCommit = async () => {
    const message = msg.trim();
    if (commit.busy || !message || ticked.length === 0) return;
    setCommit({ busy: true, error: null });
    setPush({ busy: false, error: null });
    try {
      const r = await client.gitCommit(where, ticked, message);
      const subject = String(r?.subject ?? message.split("\n")[0]);
      const n = Array.isArray(r?.files) ? r.files.length : ticked.length;
      setCommit({ busy: false, error: null });
      setMsg("");
      flash(t("git.view.committed", { subject: short(subject), files: filesLabel(n) }));
      await load({ reseed: true });
    } catch (err) {
      setCommit({ busy: false, error: gitErrorText(err, t("git.view.commitFailed")) });
    }
  };

  const doPush = async () => {
    if (push.busy) return;
    setPush({ busy: true, error: null });
    try {
      const r = await client.gitPush(where);
      setPush({ busy: false, error: null });
      const n = Number(r?.pushed) || st.data?.ahead || 0;
      flash(t("git.view.pushed", { remote: remoteOf(st.data?.upstream), n }));
      await load();
    } catch (err) {
      setPush({ busy: false, error: pushErrorView(err) });
    }
  };

  const doFetch = async () => {
    if (branchOp.busy || typeof client?.gitFetch !== "function") return;
    setBranchOp({ busy: "fetch", error: null });
    try {
      const r = await client.gitFetch(where);
      if (r?.repo) setBranches(r);
      setBranchOp({ busy: null, error: null });
      flash(t("git.branches.fetched"));
      await load();
    } catch (err) {
      setBranchOp({
        busy: null,
        error: {
          text: gitErrorText(err, t("git.branches.fetchFailed")),
          kind: err?.body?.kind ?? "unknown",
        },
      });
    }
  };

  const doSwitch = async ({ branch, create = false, from = null }) => {
    if (branchOp.busy || typeof client?.gitSwitch !== "function") return;
    const name = String(branch ?? "").trim();
    if (!name) return;
    setBranchOp({ busy: create ? "create" : `switch:${name}`, error: null });
    try {
      const r = await client.gitSwitch(where, { branch: name, create, from: from || null });
      setBranchOp({ busy: null, error: null });
      if (create) {
        setNewBranchOpen(false);
        setNewBranchName("");
        setNewBranchFrom("");
        flash(t("git.branches.created", { branch: r?.branch || name }));
      } else {
        flash(t("git.branches.switched", { branch: r?.branch || name }));
      }
      await load({ reseed: true });
    } catch (err) {
      setBranchOp({
        busy: null,
        error: {
          text: gitErrorText(err, create ? t("git.branches.createFailed") : t("git.branches.switchFailed")),
          kind: err?.body?.kind ?? "unknown",
          worktreePath: err?.body?.worktreePath ?? null,
          branch: err?.body?.branch ?? name,
        },
      });
    }
  };

  const data = st.data;
  const folder = gitSubtitle({ sid, directory, session, data, admin: isAdmin });
  const loading = st.phase === "loading";

  let body;
  if (noTarget) {
    body = (
      <div class="set">
        <div class="gcard">
          <b>{t("git.empty.title")}</b>
          <div class="muted">{t("git.empty.hint")}</div>
          <div style="margin-top:10px">
            <ProjectPicker
              projects={wsProjects}
              value=""
              placeholder={t("git.empty.pickPlaceholder")}
              showPath={isAdmin}
              onChange={(dir) => dir && navigate(gitHash({ directory: dir }))}
            />
          </div>
        </div>
      </div>
    );
  } else if (loading) {
    body = (
      <div class="set" role="status" aria-label={t("git.view.loading")}>
        <div class="git-skel" />
        <div class="git-skel" style="min-height:156px" />
      </div>
    );
  } else if (!data && st.phase === "error") {
    const isNotFound = st.errorStatus === 404;
    body = (
      <div class="set">
        <div class="gcard warn" role="alert">
          <b>
            <i aria-hidden="true">!</i>
            {isNotFound ? (sid ? t("chat.notFound.title") : t("specs.dirMissing.title")) : t("git.view.notLoaded")}
          </b>
          <div class="muted">{st.error}</div>
          <div class="btns">
            {isNotFound ? (
              <button type="button" class="gbtn" onClick={() => navigate(sid ? "/" : "/projects")}>
                {sid ? t("chat.notFound.back") : t("common.projects")}
              </button>
            ) : (
              <button type="button" class="gbtn" onClick={() => load()}>{t("common.retry")}</button>
            )}
          </div>
        </div>
      </div>
    );
  } else if (!data?.repo) {
    body = (
      <div class="set">
        <div class="gcard">
          <b>{t("git.view.notRepo")}</b>
          <div class="muted">{t("git.view.notRepoNote")}</div>
        </div>
      </div>
    );
  } else {
    const ahead = Number(data.ahead) || 0;
    const behind = Number(data.behind) || 0;
    const remote = remoteOf(data.upstream);
    const canPush = isAdmin && data.pushAllowed === true && Boolean(data.upstream) && ahead > 0;
    const commitDisabled = commit.busy || !msg.trim() || ticked.length === 0;
    const rows = files.map((f) => ({ ...f, key: f.path, gitPath: f.path, ...splitPath(f.path), additions: Number(f.additions) || 0, deletions: Number(f.deletions) || 0 }));
    body = (
      <div class="set">
        {st.phase === "error" && <div class="gcard warn" role="alert"><b><i aria-hidden="true">!</i>{t("git.view.notRefreshed")}</b><div class="muted">{st.error}</div></div>}
        <div class="gcard">
          <div class="br">
            <span class="bname"><BranchIcon /> {data.detached ? (data.lastCommit?.hash ? data.lastCommit.hash.slice(0, 7) : "HEAD") : data.branch}</span>
            {data.detached && <em>{t("git.view.detached")}</em>}
            {data.upstream && ahead > 0 && <em>{t("git.view.ahead", { n: ahead, remote })}</em>}
            {data.upstream && behind > 0 && <em>{t("git.view.behind", { n: behind, remote })}</em>}
            {files.length > 0 && <em>{t("git.view.changedCount", { n: files.length })}</em>}
          </div>
          {data.lastCommit?.subject && (
            <div class="muted">{t("git.view.lastCommit", { subject: data.lastCommit.subject })}{data.lastCommit.at ? ` · ${agoLabel(data.lastCommit.at)}` : ""}</div>
          )}
          {data.detached && <div class="muted">{t("git.branches.detachedNote")}</div>}
        </div>
        {branches?.repo && (() => {
          const canSwitch = isAdmin && branches.canSwitch !== false;
          const canFetch = isAdmin && branches.canFetch !== false;
          const q = branchSearch.trim().toLowerCase();
          const allLocal = Array.isArray(branches.local) ? branches.local : [];
          const allRemoteOnly = (Array.isArray(branches.remote) ? branches.remote : []).filter((r) => !r.hasLocal);
          const allWorktrees = Array.isArray(branches.worktrees) ? branches.worktrees : [];
          const filteredLocal = q ? allLocal.filter((b) => b.name.toLowerCase().includes(q) || (b.subject || "").toLowerCase().includes(q)) : allLocal;
          const filteredRemote = q ? allRemoteOnly.filter((b) => b.name.toLowerCase().includes(q) || (b.subject || "").toLowerCase().includes(q)) : allRemoteOnly;
          return (
            <div class="gcard git-branches" data-feat="FEAT-23.2">
              <div class="git-br-head">
                <div class="br">
                  <b>{t("git.branches.title")}</b>
                  <em>{t("git.branches.localShort", { count: allLocal.length })}</em>
                  {allRemoteOnly.length > 0 && <em>{t("git.branches.remoteShort", { count: allRemoteOnly.length })}</em>}
                  {allWorktrees.length > 1 && <em>{t("git.branches.worktreesShort", { count: allWorktrees.length })}</em>}
                </div>
                {(canFetch || canSwitch) && (
                  <div class="btns">
                    {canFetch && (
                      <button
                        type="button"
                        class="gbtn git-br-btn"
                        disabled={Boolean(branchOp.busy)}
                        aria-busy={branchOp.busy === "fetch" ? "true" : undefined}
                        onClick={doFetch}
                      >
                        {branchOp.busy === "fetch" ? "Fetch…" : "↻ Fetch"}
                      </button>
                    )}
                    {canSwitch && (
                      <button
                        type="button"
                        class="gbtn git-br-btn"
                        disabled={Boolean(branchOp.busy)}
                        onClick={() => {
                          setNewBranchOpen((v) => !v);
                          setBranchOp((o) => ({ ...o, error: null }));
                        }}
                      >
                        {newBranchOpen ? t("chat.dismiss") : t("git.branches.newBranch")}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {canSwitch && newBranchOpen && (
                <form
                  class="git-new-br"
                  onSubmit={(e) => {
                    e.preventDefault();
                    doSwitch({ branch: newBranchName, create: true, from: newBranchFrom || null });
                  }}
                >
                  <input
                    type="text"
                    class="git-br-input"
                    aria-label={t("git.branches.newNameAria")}
                    placeholder="feat/new-branch"
                    value={newBranchName}
                    onInput={(e) => setNewBranchName(e.currentTarget.value)}
                    disabled={Boolean(branchOp.busy)}
                  />
                  <select
                    class="git-br-select"
                    aria-label={t("git.branches.baseAria")}
                    value={newBranchFrom}
                    onChange={(e) => setNewBranchFrom(e.currentTarget.value)}
                    disabled={Boolean(branchOp.busy)}
                  >
                    <option value="">{t("git.branches.fromCurrent", { branch: data.branch || "HEAD" })}</option>
                    {allLocal.map((b) => (
                      <option key={`from-l-${b.name}`} value={b.name}>{b.name}</option>
                    ))}
                    {allRemoteOnly.map((b) => (
                      <option key={`from-r-${b.name}`} value={b.name}>{b.name}</option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    class="gbtn pri git-br-btn"
                    disabled={Boolean(branchOp.busy) || !newBranchName.trim()}
                    aria-busy={branchOp.busy === "create" ? "true" : undefined}
                  >
                    {branchOp.busy === "create" ? t("git.branches.creating") : t("projects.create")}
                  </button>
                </form>
              )}

              {branchOp.error && (
                <div class="gcard warn git-br-alert" role="alert" data-kind={branchOp.error.kind}>
                  <b><i aria-hidden="true">!</i>{t("git.branches.opFailed")}</b>
                  <div class="muted">{branchOp.error.text}</div>
                  {branchOp.error.kind === "checked_out_elsewhere" && isAdmin && branchOp.error.worktreePath && (
                    <div class="btns">
                      <button
                        type="button"
                        class="gbtn git-br-btn"
                        onClick={() => navigate(gitHash({ directory: branchOp.error.worktreePath }))}
                      >
                        {t("git.branches.openWorktree")}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {(allLocal.length + allRemoteOnly.length) > 3 && (
                <input
                  type="search"
                  class="git-br-input"
                  aria-label={t("git.branches.searchAria")}
                  placeholder={t("git.branches.searchPlaceholder")}
                  value={branchSearch}
                  onInput={(e) => setBranchSearch(e.currentTarget.value)}
                />
              )}

              <div class="git-br-list" role="list" aria-label={t("git.branches.localAria")}>
                {filteredLocal.map((b) => (
                  <div class={"git-br-row" + (b.current ? " is-current" : "")} role="listitem" key={`loc-${b.name}`}>
                    <div class="git-br-info">
                      <div class="git-br-name">
                        <BranchIcon /> <span>{b.name}</span>
                        {b.current && <em class="git-br-tag is-on">{t("project.worktreeCurrent")}</em>}
                        {b.ahead > 0 && <em class="git-br-tag">↑{b.ahead}</em>}
                        {b.behind > 0 && <em class="git-br-tag">↓{b.behind}</em>}
                        {b.checkedOutElsewhere && <em class="git-br-tag is-wt">{t("git.branches.inOtherWorktree")}</em>}
                      </div>
                      {b.subject && <div class="git-br-sub" title={b.subject}>{b.subject}</div>}
                    </div>
                    {canSwitch && !b.current && (
                      <div class="git-br-acts">
                        {b.checkedOutElsewhere && b.worktreePath ? (
                          <button
                            type="button"
                            class="gbtn git-br-btn"
                            onClick={() => navigate(gitHash({ directory: b.worktreePath }))}
                          >
                            {t("git.branches.openWorktree")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            class="gbtn git-br-btn"
                            disabled={Boolean(branchOp.busy)}
                            aria-busy={branchOp.busy === `switch:${b.name}` ? "true" : undefined}
                            onClick={() => doSwitch({ branch: b.name })}
                          >
                            {branchOp.busy === `switch:${b.name}` ? "…" : t("git.branches.switch")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {filteredLocal.length === 0 && filteredRemote.length === 0 && (
                  <div class="muted">{t("git.branches.notFound")}</div>
                )}
              </div>

              {filteredRemote.length > 0 && (
                <div class="git-br-section">
                  <div class="git-br-sec-title">{t("git.branches.remoteTitle")}</div>
                  <div class="git-br-list" role="list" aria-label={t("git.branches.remoteTitle")}>
                    {filteredRemote.map((b) => (
                      <div class="git-br-row" role="listitem" key={`rem-${b.name}`}>
                        <div class="git-br-info">
                          <div class="git-br-name">
                            <BranchIcon /> <span>{b.name}</span>
                          </div>
                          {b.subject && <div class="git-br-sub" title={b.subject}>{b.subject}</div>}
                        </div>
                        {canSwitch && (
                          <div class="git-br-acts">
                            <button
                              type="button"
                              class="gbtn git-br-btn"
                              disabled={Boolean(branchOp.busy)}
                              aria-busy={branchOp.busy === `switch:${b.name}` ? "true" : undefined}
                              onClick={() => doSwitch({ branch: b.name })}
                            >
                              {branchOp.busy === `switch:${b.name}` ? "…" : t("git.branches.switch")}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {allWorktrees.length > 1 && (
                <div class="git-br-section">
                  <div class="git-br-sec-title">{t("git.branches.worktreesTitle")}</div>
                  <div class="git-br-list" role="list" aria-label={t("project.worktrees")}>
                    {allWorktrees.map((w, idx) => (
                      <div class={"git-br-row" + (w.isCurrent ? " is-current" : "")} role="listitem" key={w.path || `wt-${idx}`}>
                        <div class="git-br-info">
                          <div class="git-br-name">
                            <span>{w.label || (w.isMain ? t("project.worktreeMain") : t("project.worktreeIndex", { n: idx + 1 }))}</span>
                            {w.branch && <em class="git-br-tag">{w.branch}</em>}
                            {w.detached && <em class="git-br-tag">detached</em>}
                            {w.isCurrent && <em class="git-br-tag is-on">{t("project.worktreeCurrent")}</em>}
                            {w.isMain && <em class="git-br-tag">{t("project.worktreeMain")}</em>}
                          </div>
                          {isAdmin && w.path && <div class="git-br-sub git-br-path" title={w.path}>{w.path}</div>}
                        </div>
                        {isAdmin && w.path && !w.isCurrent && (
                          <div class="git-br-acts">
                            <button
                              type="button"
                              class="gbtn git-br-btn"
                              onClick={() => navigate(gitHash({ directory: w.path }))}
                            >
                              Git
                            </button>
                            <button
                              type="button"
                              class="gbtn git-br-btn"
                              onClick={() => navigate(`/project/${encodeURIComponent(w.path)}`)}
                            >
                              {t("project.fallbackName")}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
        {files.length === 0 ? (
          <div class="gcard">
            <b>{t("git.noChanges")}</b>
            <div class="muted">{t("git.view.clean")}</div>
          </div>
        ) : (
          <>
            <div class="gcard git-files">
              {rows.map((f, i) => {
                const on = checked.has(f.path);
                return (
                  <div class="git-file" key={f.path}>
                    <button type="button" class="chk-btn" role="checkbox" aria-checked={on ? "true" : "false"} aria-label={t("git.view.tick", { name: f.name })} onClick={() => toggle(f.path)}>
                      <span class={"chk" + (on ? " on" : "")} aria-hidden="true">{on ? "✓" : ""}</span>
                    </button>
                    <FileRow f={f} chevron={false} onOpen={() => setDiffAt(i)} />
                  </div>
                );
              })}
            </div>
            <textarea
              class="git-msg"
              aria-label={t("git.commitMessage")}
              placeholder={t("git.commitMessage")}
              value={msg}
              onInput={(e) => setMsg(e.currentTarget.value)}
            />
            <div class="btns">
              {askSid && (
                <button type="button" class="gbtn" disabled={suggest.busy || ticked.length === 0} aria-busy={suggest.busy ? "true" : undefined} onClick={doSuggest}>
                  {suggest.busy ? <span class="spin" aria-hidden="true" /> : <span aria-hidden="true">✦</span>} {t("git.view.suggest")}
                </button>
              )}
              <button type="button" class="gbtn pri" disabled={commitDisabled} aria-busy={commit.busy ? "true" : undefined} onClick={doCommit}>
                {t("git.view.commit")} · {filesLabel(ticked.length)}
              </button>
            </div>
            {suggest.busy && <p class="muted" role="status">{t("git.view.suggesting")}</p>}
            {suggest.error && (
              <div class="git-err" role="alert">
                <p>{suggest.error.text}</p>
                {suggest.error.detail && (
                  <details class="git-detail">
                    <summary>{t("git.view.modelAnswer")}</summary>
                    <span lang="en">{suggest.error.detail}</span>
                  </details>
                )}
              </div>
            )}
            {commit.error && <div class="gcard warn" role="alert"><b><i aria-hidden="true">!</i>{t("git.view.commitFailed")}</b><div class="muted">{commit.error}</div></div>}
          </>
        )}
        {canPush && (
          <div class="gcard">
            <div class="br">{t("git.view.push")}</div>
            <div class="muted">{t("git.view.pushTo", { upstream: data.upstream })}</div>
            <div class="btns">
              <button type="button" class="gbtn" disabled={push.busy} aria-busy={push.busy ? "true" : undefined} onClick={doPush}>{t("git.view.pushBtn", { n: ahead })}</button>
            </div>
          </div>
        )}
        {push.error && (
          <div class="gcard warn" role="alert" data-kind={push.error.kind}>
            <b><i aria-hidden="true">!</i>{push.error.title}</b>
            <div class="muted">{push.error.text}</div>
          </div>
        )}
        {!isAdmin && <p class="muted git-tenant">{tenantNote()}</p>}
        {diffAt != null && rows.length > 0 && (
          <DiffView files={rows} index={diffAt} mode="git" where={where} listTitle={`${t("git.changes.title")} · ${filesLabel(rows.length)}`} client={client} onClose={() => setDiffAt(null)} />
        )}
      </div>
    );
  }

  return (
    <div class="page git-page" data-feat="FEAT-18.8">
      <header class="page-header is-project">
        <button class="icon-btn" type="button" onClick={back} aria-label={t("common.back")}>
          <BackIcon />
        </button>
        <div class="project-heading">
          <h1>Git</h1>
          <div class="project-sub">{folder}</div>
        </div>
        <button class="icon-btn" type="button" onClick={() => load()} aria-label={t("git.view.refresh")} disabled={noTarget || st.phase === "loading" || st.phase === "refreshing"}>
          <RefreshIcon />
        </button>
      </header>
      {body}
      {toast && <div class="git-toast" role="status">{toast}</div>}
    </div>
  );
}
