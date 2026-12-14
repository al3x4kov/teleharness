// FEAT-21.1: OpenSpec Workbench + Beads connector API routes (/teleharness/api/specs*, /teleharness/api/beads).
import fsp from "node:fs/promises";
import path from "node:path";
import {
  archiveChange,
  getCanonicalSpec,
  getChangeDetail,
  initOpenspec,
  isValidChangeId,
  isValidSpecId,
  scanProjectSpecs,
  toggleTaskCheckbox,
} from "../lib/openspec.js";
import { listBeads } from "../lib/beads.js";
import { isUnderAny } from "../lib/paths.js";
import { canonicalDir, disambiguateProjects, normDirKey } from "../lib/workspace-registry.js";

const OVERVIEW_CACHE_TTL_MS = 5000;
const OVERVIEW_MAX_PROJECTS = 200;
const OVERVIEW_CONCURRENCY = 6;

async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const results = new Array(list.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, concurrency), list.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < list.length) {
        const idx = cursor++;
        results[idx] = await worker(list[idx], idx);
      }
    }),
  );
  return results;
}

function safeDecode(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return null;
  }
}

function filterOverviewPayload(base, url) {
  const qRaw = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const projectRaw = (url.searchParams.get("project") ?? "").trim();
  const projectKey = projectRaw ? normDirKey(canonicalDir(projectRaw)) : "";
  const status = (url.searchParams.get("status") ?? "").trim().toLowerCase();
  const kind = (url.searchParams.get("kind") ?? "").trim().toLowerCase();

  if (!qRaw && !projectKey && (!status || status === "all") && (!kind || kind === "all")) {
    return base;
  }

  const matchProject = (it) => !projectKey || normDirKey(it.directory) === projectKey;
  const matchQuery = (it) => {
    if (!qRaw) return true;
    return [it.id, it.slug, it.title, it.projectName, it.displayLabel]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(qRaw));
  };
  const matchStatus = (c) => {
    if (!status || status === "all") return true;
    if (status === "errors") return (c.validation?.errorsCount ?? 0) > 0;
    if (status === "ready") return Boolean(c.archiveReady);
    if (status === "in-progress") return !c.archiveReady && (c.validation?.errorsCount ?? 0) === 0;
    return true;
  };

  let changes = base.changes.filter((c) => matchProject(c) && matchQuery(c) && matchStatus(c));
  let specs = base.specs.filter((s) => matchProject(s) && matchQuery(s));
  let archived = base.archived.filter((a) => matchProject(a) && matchQuery(a));

  if (kind === "changes") {
    specs = [];
    archived = [];
  } else if (kind === "specs") {
    changes = [];
    archived = [];
  } else if (kind === "archived" || kind === "archive") {
    changes = [];
    specs = [];
  }

  return {
    ...base,
    changes,
    specs,
    archived,
    filtered: true,
  };
}

export function specsRoutes(deps) {
  const {
    sendJson,
    readJsonBody,
    errLog = () => {},
    dirAllowed = () => false,
    projectDirs = async () => [],
    isDirBusy = () => false,
    beadsOptions = () => ({}),
  } = deps;

  // Per-user 5s overview cache invalidated on mutations
  const overviewCache = new Map();
  const invalidateCache = () => {
    overviewCache.clear();
  };

  return [
    // GET /teleharness/api/specs?directory=<dir>[&drift=1]
    {
      method: "GET",
      path: "/teleharness/api/specs",
      scope: "dirQuery",
      handler: async ({ res, url, dir, admin }) => {
        try {
          const withDrift = url.searchParams.get("drift") === "1";
          const data = await scanProjectSpecs(dir, { withDrift });
          sendJson(res, 200, { ...data, admin: !!admin });
        } catch (err) {
          errLog("specs.list", err);
          sendJson(res, 500, { error: "Не удалось прочитать openspec/ проекта." });
        }
      },
    },

    // GET /teleharness/api/specs/overview — aggregated across user's allowed projects
    {
      method: "GET",
      path: "/teleharness/api/specs/overview",
      scope: "user",
      handler: async ({ res, url, user, admin }) => {
        try {
          const cacheKey = `${user?.id ?? "anon"}:${admin ? "1" : "0"}`;
          const force = url.searchParams.get("refresh") === "1";
          const cached = !force ? overviewCache.get(cacheKey) : null;
          if (cached && Date.now() - cached.at < OVERVIEW_CACHE_TTL_MS) {
            return sendJson(res, 200, filterOverviewPayload(cached.payload, url));
          }

          const rawDirs = await projectDirs(user, admin);
          const preSeen = new Set();
          const candidates = [];
          for (const d of Array.isArray(rawDirs) ? rawDirs : []) {
            if (typeof d !== "string" || !d.trim() || !path.isAbsolute(d)) continue;
            const trimmed = d.trim();
            const rawKey = normDirKey(trimmed);
            if (preSeen.has(rawKey)) continue;
            preSeen.add(rawKey);
            candidates.push(trimmed);
          }

          const resolvedList = await mapWithConcurrency(candidates, OVERVIEW_CONCURRENCY, async (d) => {
            try {
              const canon = await fsp.realpath(d);
              return { raw: d, canon };
            } catch {
              return { raw: d, canon: path.resolve(d) };
            }
          });

          const rawUserRoots =
            !admin && Array.isArray(user?.directories)
              ? user.directories.filter((d) => typeof d === "string" && d.trim())
              : [];
          const realUserRoots = await Promise.all(
            rawUserRoots.map((r) => fsp.realpath(r).catch(() => path.resolve(r))),
          );

          const seen = new Set();
          const dirs = [];
          for (const entry of resolvedList) {
            if (!entry) continue;
            const { raw, canon } = entry;
            if (admin) {
              if (!dirAllowed(user, canon)) continue;
            } else {
              if (!dirAllowed(user, raw)) continue;
              const canonOk = dirAllowed(user, canon) || (realUserRoots.length > 0 && isUnderAny(canon, realUserRoots));
              if (!canonOk) continue;
            }
            const norm = normDirKey(canon);
            if (seen.has(norm)) continue;
            seen.add(norm);
            dirs.push(canon);
          }

          const scanned = await mapWithConcurrency(
            dirs.slice(0, OVERVIEW_MAX_PROJECTS),
            OVERVIEW_CONCURRENCY,
            (d) => scanProjectSpecs(d, { withDrift: false }).catch(() => null),
          );

          const validScanned = scanned.filter((item) => item && (item.hasOpenspec || item.hasBeads));
          const disambiguated = disambiguateProjects(
            validScanned.map((item) => ({ directory: item.directory })),
          );
          const labelByDir = new Map(disambiguated.map((d) => [normDirKey(d.directory), d]));

          const projects = [];
          const changes = [];
          const specs = [];
          const archived = [];
          const summary = { projectsWithSpecs: 0, active: 0, specs: 0, archived: 0, errorChanges: 0, readyToArchive: 0, doneTasks: 0, totalTasks: 0 };

          for (const item of validScanned) {
            const meta = labelByDir.get(normDirKey(item.directory));
            const displayLabel = meta?.displayLabel || item.projectName;
            const parentHint = meta?.parentHint || "";
            const duplicateName = Boolean(meta?.duplicateName);
            if (item.hasOpenspec) summary.projectsWithSpecs += 1;
            summary.active += item.summary.active;
            summary.specs += item.summary.specs;
            summary.archived += item.summary.archived;
            summary.errorChanges += item.summary.errorChanges;
            summary.readyToArchive += item.summary.readyToArchive;
            summary.doneTasks += item.summary.doneTasks;
            summary.totalTasks += item.summary.totalTasks;
            projects.push({
              directory: item.directory,
              projectName: item.projectName,
              displayLabel,
              parentHint,
              duplicateName,
              hasOpenspec: item.hasOpenspec,
              hasBeads: item.hasBeads,
              isGit: item.isGit,
              summary: item.summary,
            });
            for (const c of item.changes ?? []) {
              changes.push({
                ...c,
                directory: item.directory,
                projectName: item.projectName,
                displayLabel,
                isGit: item.isGit,
              });
            }
            for (const s of item.specs ?? []) {
              specs.push({
                ...s,
                directory: item.directory,
                projectName: item.projectName,
                displayLabel,
                isGit: item.isGit,
              });
            }
            for (const a of item.archive ?? []) {
              archived.push({
                ...a,
                directory: item.directory,
                projectName: item.projectName,
                displayLabel,
                isGit: item.isGit,
              });
            }
          }

          // Sort changes: errors first, then most remaining tasks, then project+id
          changes.sort((a, b) => {
            if (b.validation.errorsCount !== a.validation.errorsCount) return b.validation.errorsCount - a.validation.errorsCount;
            const openA = a.tasks.total - a.tasks.done;
            const openB = b.tasks.total - b.tasks.done;
            if (openB !== openA) return openB - openA;
            return `${a.displayLabel}/${a.id}`.localeCompare(`${b.displayLabel}/${b.id}`);
          });
          specs.sort((a, b) => `${a.displayLabel}/${a.id}`.localeCompare(`${b.displayLabel}/${b.id}`));
          archived.sort((a, b) => {
            const cmp = String(b.date ?? b.id).localeCompare(String(a.date ?? a.id));
            if (cmp !== 0) return cmp;
            return `${a.displayLabel}/${a.id}`.localeCompare(`${b.displayLabel}/${b.id}`);
          });

          const payload = { projects, changes, specs, archived, summary, cachedAt: Date.now() };
          overviewCache.set(cacheKey, { at: Date.now(), payload });
          if (overviewCache.size > 32) {
            const oldest = overviewCache.keys().next().value;
            overviewCache.delete(oldest);
          }
          sendJson(res, 200, filterOverviewPayload(payload, url));
        } catch (err) {
          errLog("specs.overview", err);
          sendJson(res, 500, { error: "Не удалось собрать сводку спецификаций." });
        }
      },
    },

    // GET /teleharness/api/specs/change/:id?directory=<dir>[&archived=1]
    {
      method: "GET",
      path: /^\/teleharness\/api\/specs\/change\/([^/]+)$/,
      scope: "dirQuery",
      handler: async ({ res, url, match, dir }) => {
        const changeId = safeDecode(match?.[1]);
        const archived = url.searchParams.get("archived") === "1";
        if (!changeId || (archived ? !isValidSpecId(changeId) : !isValidChangeId(changeId))) {
          return sendJson(res, 400, { code: "invalid_change_id", error: "Недопустимый идентификатор изменения." });
        }
        try {
          const busy = Boolean(await isDirBusy(dir));
          const detail = await getChangeDetail(dir, changeId, { archived, busy });
          if (!detail.ok) return sendJson(res, detail.status || 404, detail);
          sendJson(res, 200, detail);
        } catch (err) {
          errLog("specs.change", err);
          sendJson(res, 500, { error: "Не удалось прочитать изменение." });
        }
      },
    },

    // GET /teleharness/api/specs/spec/:id?directory=<dir>
    {
      method: "GET",
      path: /^\/teleharness\/api\/specs\/spec\/([^/]+)$/,
      scope: "dirQuery",
      handler: async ({ res, match, dir }) => {
        const specId = safeDecode(match?.[1]);
        if (!specId || !isValidSpecId(specId)) {
          return sendJson(res, 400, { code: "invalid_spec_id", error: "Недопустимый идентификатор спецификации." });
        }
        try {
          const detail = await getCanonicalSpec(dir, specId);
          if (!detail.ok) return sendJson(res, detail.status || 404, detail);
          sendJson(res, 200, detail);
        } catch (err) {
          errLog("specs.spec", err);
          sendJson(res, 500, { error: "Не удалось прочитать спецификацию." });
        }
      },
    },

    // PATCH /teleharness/api/specs/change/:id/tasks?directory=<dir>
    {
      method: "PATCH",
      path: /^\/teleharness\/api\/specs\/change\/([^/]+)\/tasks$/,
      scope: "dirQuery",
      handler: async ({ req, res, match, dir }) => {
        const changeId = safeDecode(match?.[1]);
        if (!changeId || !isValidChangeId(changeId)) {
          return sendJson(res, 400, { code: "invalid_change_id", error: "Недопустимый идентификатор изменения." });
        }
        let body;
        try {
          body = await readJsonBody(req, 65_536);
        } catch {
          return sendJson(res, 400, { error: "Некорректный JSON." });
        }
        if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
        const ifMatch = typeof req.headers?.["if-match"] === "string"
          ? req.headers["if-match"].replace(/^W\//, "").replace(/^"|"$/g, "").trim()
          : "";
        const sha256 = typeof body?.sha256 === "string" && body.sha256 ? body.sha256 : ifMatch;
        try {
          const out = await toggleTaskCheckbox(dir, changeId, {
            line: body?.line,
            checked: body?.checked,
            sha256,
          });
          if (!out.ok) return sendJson(res, out.status || 400, out);
          invalidateCache();
          sendJson(res, 200, out);
        } catch (err) {
          errLog("specs.toggleTask", err);
          sendJson(res, 500, { error: "Не удалось обновить tasks.md." });
        }
      },
    },

    // POST /teleharness/api/specs/change/:id/archive?directory=<dir>
    {
      method: "POST",
      path: /^\/teleharness\/api\/specs\/change\/([^/]+)\/archive$/,
      scope: "dirQuery",
      handler: async ({ req, res, match, dir }) => {
        const changeId = safeDecode(match?.[1]);
        if (!changeId || !isValidChangeId(changeId)) {
          return sendJson(res, 400, { code: "invalid_change_id", error: "Недопустимый идентификатор изменения." });
        }
        let body = {};
        try {
          body = (await readJsonBody(req, 65_536)) ?? {};
        } catch {
          return sendJson(res, 400, { error: "Некорректный JSON." });
        }
        if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
        try {
          const busy = Boolean(await isDirBusy(dir));
          const out = await archiveChange(dir, changeId, {
            suffix: typeof body?.suffix === "string" ? body.suffix : "",
            busy,
          });
          if (!out.ok) return sendJson(res, out.status || 400, out);
          invalidateCache();
          sendJson(res, 200, out);
        } catch (err) {
          errLog("specs.archive", err);
          sendJson(res, 500, { error: "Не удалось архивировать изменение." });
        }
      },
    },

    // POST /teleharness/api/specs/init?directory=<dir>
    {
      method: "POST",
      path: "/teleharness/api/specs/init",
      scope: "dirQuery",
      handler: async ({ res, dir }) => {
        try {
          const out = await initOpenspec(dir);
          if (!out.ok) return sendJson(res, out.status || 400, out);
          invalidateCache();
          sendJson(res, 200, out);
        } catch (err) {
          errLog("specs.init", err);
          sendJson(res, 500, { error: "Не удалось инициализировать openspec/." });
        }
      },
    },

    // GET /teleharness/api/beads?directory=<dir> — admin-only
    {
      method: "GET",
      path: "/teleharness/api/beads",
      scope: "admin",
      handler: async ({ res, url, user }) => {
        const dir = url.searchParams.get("directory") || "";
        if (!dir || !path.isAbsolute(dir)) {
          return sendJson(res, 400, { error: "directory required" });
        }
        if (!dirAllowed(user, dir)) {
          return sendJson(res, 403, { error: "outside your scope" });
        }
        try {
          const data = await listBeads(dir, beadsOptions());
          sendJson(res, 200, data);
        } catch (err) {
          errLog("specs.beads", err);
          sendJson(res, 500, { error: "Не удалось прочитать Beads." });
        }
      },
    },
  ];
}
