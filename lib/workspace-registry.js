// FEAT-23.1: Серверный Workspace Registry — автообнаружение git/openspec-проектов
// под настроенными Workspace Roots, серверные закреплённые папки (pins),
// лёгкие метаданные (.git/HEAD, openspec/changes, stack hints включая Rust),
// дизамбигуация одинаковых имён папок и безопасный read-only браузер директорий.
//
// Zero runtime dependencies — node stdlib only.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readJsonStore, writeJsonAtomic } from "./json-store.js";
import { dirProblem as defaultDirProblem, dirProblemText, isUnderAny } from "./paths.js";

export const DEFAULT_MAX_DEPTH = 3;
export const MAX_ROOT_DEPTH = 4;
export const MAX_ROOTS = 24;
export const MAX_DISCOVERED_PROJECTS = 200;
export const MAX_SCANNED_DIRS = 4000;
export const DEFAULT_CACHE_TTL_MS = 30_000;

export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "target",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".cache",
  "vendor",
  ".cargo",
  ".rustup",
  "coverage",
  ".tox",
  ".gradle",
  ".idea",
  ".vscode",
  ".teleharness-uploads",
]);

export function normDirKey(dir) {
  const s = String(dir ?? "").trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : (process.platform === "win32" ? s.toLowerCase() : s);
}

// Canonicalize symlinked directories via realpathSync with a safe fallback.
export function canonicalDir(dir) {
  const trimmed = String(dir ?? "").trim();
  if (!trimmed) return "";
  try {
    return fs.realpathSync(trimmed);
  } catch {
    return trimmed;
  }
}

export function splitPathSegments(dir) {
  const clean = String(dir ?? "").trim().replace(/[\\/]+$/, "");
  if (!clean) return [];
  return clean.split(/[\\/]+/).filter(Boolean);
}

export function baseNameOf(dir) {
  const segs = splitPathSegments(dir);
  return segs.length ? segs[segs.length - 1] : String(dir ?? "");
}

function isHomePath(dir) {
  return /[\\/](?:users|home)[\\/]+[^\\/]+$/i.test(String(dir ?? "").trim().replace(/[\\/]+$/, ""));
}

/**
 * Единая дизамбигуация одинаковых имён папок.
 * Если два и более проектов имеют одинаковый basename (без учёта регистра),
 * добавляет минимальный различающийся суффикс родительских сегментов:
 *   /srv/work/alpha/api -> "alpha / api"
 *   /srv/work/beta/api  -> "beta / api"
 *   /srv/a/svc/api + /srv/b/svc/api -> "a/svc / api" и "b/svc / api"
 */
export function disambiguateProjects(items) {
  const list = Array.isArray(items) ? items : [];
  const prepared = list.map((it) => {
    const dir = String(it?.directory ?? "");
    const segs = splitPathSegments(dir);
    const rawBase = segs.length ? segs[segs.length - 1] : dir;
    const isHome = isHomePath(dir);
    const base = isHome ? "Домашняя папка" : rawBase;
    const parents = segs.slice(0, -1);
    return { item: it, dir, segs, base, isHome, parents };
  });

  const groups = new Map();
  for (const entry of prepared) {
    const k = entry.base.toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(entry);
  }

  for (const group of groups.values()) {
    if (group.length <= 1) {
      const e = group[0];
      e.displayLabel = e.base;
      e.parentHint = e.parents.length ? e.parents[e.parents.length - 1] : "";
      e.duplicateName = false;
      continue;
    }

    // Расширяем число родительских сегментов для каждого элемента, пока его
    // суффикс не станет уникальным среди остальных членов группы.
    const maxLen = Math.max(...group.map((g) => g.parents.length), 1);
    for (const e of group) {
      let chosen = "";
      for (let k = 1; k <= maxLen; k++) {
        const suffix = e.parents.slice(-k).join("/");
        const key = suffix.toLowerCase();
        const collides = group.some(
          (other) => other !== e && other.parents.slice(-k).join("/").toLowerCase() === key,
        );
        chosen = suffix;
        if (!collides) break;
      }
      e.parentHint = chosen;
      e.displayLabel = chosen ? `${chosen} / ${e.base}` : e.base;
      e.duplicateName = true;
    }
  }

  return prepared.map((e) => ({
    ...e.item,
    name: e.base,
    isHome: e.isHome,
    displayLabel: e.displayLabel,
    parentHint: e.parentHint,
    duplicateName: e.duplicateName,
  }));
}

function parseGitHead(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (text.startsWith("ref:")) {
    const ref = text.slice(4).trim();
    if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
    return ref.split("/").pop() || ref;
  }
  if (/^[0-9a-f]{7,40}$/i.test(text)) return `detached@${text.slice(0, 7)}`;
  return null;
}

async function readGitMeta(dir) {
  const dotGit = path.join(dir, ".git");
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let gitDir = dotGit;
  let isWorktree = false;

  let fh;
  try {
    fh = await fsp.open(dotGit, flags);
  } catch (err) {
    if (err?.code === "EISDIR") {
      // Directory on platforms where open(O_RDONLY) rejects directories
    } else if (process.platform === "win32" && (err?.code === "EPERM" || err?.code === "EACCES")) {
      try {
        const st = await fsp.lstat(dotGit);
        if (!st.isDirectory()) return { isGit: false, isWorktree: false, branch: null };
      } catch {
        return { isGit: false, isWorktree: false, branch: null };
      }
    } else {
      return { isGit: false, isWorktree: false, branch: null };
    }
  }

  if (fh) {
    try {
      const st = await fh.stat();
      if (st.isFile()) {
        if (st.size > 64 * 1024) return { isGit: true, isWorktree: false, branch: null };
        const content = await fh.readFile("utf8");
        const m = /^gitdir:\s*(.+)$/im.exec(content);
        if (!m) return { isGit: true, isWorktree: false, branch: null };
        const target = m[1].trim();
        gitDir = path.isAbsolute(target) ? target : path.resolve(dir, target);
        isWorktree = /[\\/]\.git[\\/]worktrees[\\/]/i.test(gitDir) || /\/worktrees\//.test(gitDir.replace(/\\/g, "/"));
      } else if (!st.isDirectory()) {
        return { isGit: false, isWorktree: false, branch: null };
      }
    } catch {
      return { isGit: true, isWorktree: false, branch: null };
    } finally {
      await fh.close().catch(() => {});
    }
  }

  let branch = null;
  try {
    const headRaw = await fsp.readFile(path.join(gitDir, "HEAD"), "utf8");
    branch = parseGitHead(headRaw);
  } catch {
    branch = null;
  }
  return { isGit: true, isWorktree, branch };
}

async function readOpenspecMeta(dir) {
  const specDir = path.join(dir, "openspec");
  let st;
  try {
    st = await fsp.stat(specDir);
  } catch {
    return { hasOpenspec: false, openspecChanges: 0 };
  }
  if (!st.isDirectory()) return { hasOpenspec: false, openspecChanges: 0 };

  let openspecChanges = 0;
  try {
    const entries = await fsp.readdir(path.join(specDir, "changes"), { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === "archive" || ent.name.startsWith(".")) continue;
      openspecChanges += 1;
    }
  } catch {
    openspecChanges = 0;
  }
  return { hasOpenspec: true, openspecChanges };
}

function detectStacksFromNames(names) {
  const set = new Set(names.map((n) => n.toLowerCase()));
  const stacks = [];
  if (set.has("cargo.toml")) stacks.push("rust");
  if (set.has("package.json")) stacks.push("node");
  if (set.has("pyproject.toml") || set.has("requirements.txt") || set.has("setup.py")) stacks.push("python");
  if (set.has("go.mod")) stacks.push("go");
  if (set.has("pom.xml") || set.has("build.gradle") || set.has("build.gradle.kts")) stacks.push("java");
  if (names.some((n) => /\.(csproj|sln|fsproj)$/i.test(n))) stacks.push("dotnet");
  if (names.some((n) => /^(docker-)?compose(\.[^.]+)?\.ya?ml$/i.test(n))) stacks.push("docker");
  return stacks;
}

export async function inspectProjectDir(dir) {
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return {
      exists: false,
      isGit: false,
      isWorktree: false,
      branch: null,
      hasOpenspec: false,
      openspecChanges: 0,
      stacks: [],
    };
  }
  const [git, ospec] = await Promise.all([readGitMeta(dir), readOpenspecMeta(dir)]);
  const stacks = detectStacksFromNames(names);
  return {
    exists: true,
    ...git,
    ...ospec,
    stacks,
  };
}

/**
 * BFS-сканер корневых каталогов (без следования по симлинкам, с жёсткими лимитами).
 */
export async function scanWorkspaceRoots(
  roots,
  {
    maxProjects = MAX_DISCOVERED_PROJECTS,
    maxDirs = MAX_SCANNED_DIRS,
    dirProblem = defaultDirProblem,
  } = {},
) {
  const discovered = [];
  const seenDirs = new Set();
  let visited = 0;
  let truncated = false;

  for (const rootEntry of Array.isArray(roots) ? roots : []) {
    const rootPath = typeof rootEntry === "string" ? rootEntry : rootEntry?.path;
    if (!rootPath || !path.isAbsolute(rootPath) || dirProblem(rootPath)) continue;
    const maxDepth = Math.min(
      MAX_ROOT_DEPTH,
      Math.max(1, Number(rootEntry?.maxDepth ?? DEFAULT_MAX_DEPTH) || DEFAULT_MAX_DEPTH),
    );
    const rootLabel = typeof rootEntry?.label === "string" ? rootEntry.label.trim() : "";

    let rootStat;
    try {
      rootStat = await fsp.stat(rootPath);
    } catch {
      continue;
    }
    if (!rootStat.isDirectory()) continue;

    const queue = [{ dir: rootPath, depth: 0 }];
    while (queue.length > 0) {
      if (visited >= maxDirs || discovered.length >= maxProjects) {
        truncated = true;
        break;
      }
      const { dir, depth } = queue.shift();
      const key = normDirKey(dir);
      if (seenDirs.has(key)) continue;
      seenDirs.add(key);
      visited += 1;

      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      const names = entries.map((e) => e.name);
      const hasDotGit = names.includes(".git");
      const hasOpenspec = entries.some((e) => e.name === "openspec" && e.isDirectory());

      if (hasDotGit || hasOpenspec) {
        const [git, ospec] = await Promise.all([
          hasDotGit ? readGitMeta(dir) : Promise.resolve({ isGit: false, isWorktree: false, branch: null }),
          hasOpenspec ? readOpenspecMeta(dir) : Promise.resolve({ hasOpenspec: false, openspecChanges: 0 }),
        ]);
        discovered.push({
          directory: dir,
          rootPath,
          rootLabel,
          source: "discovered",
          exists: true,
          ...git,
          ...ospec,
          stacks: detectStacksFromNames(names),
        });
      }

      if (depth >= maxDepth) continue;

      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        if (!ent.isDirectory()) continue;
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
        const child = path.join(dir, ent.name);
        if (dirProblem(child)) continue;
        queue.push({ dir: child, depth: depth + 1 });
      }
    }
  }

  return { projects: discovered, visited, truncated, scannedAt: new Date().toISOString() };
}

/**
 * Безопасный read-only браузер каталогов на сервере (admin-only).
 */
export async function browseDirectory(
  targetPath,
  {
    fallbackDir = os.homedir(),
    showHidden = false,
    limit = 200,
    dirProblem = defaultDirProblem,
  } = {},
) {
  const raw = String(targetPath ?? "").trim();
  const resolved = raw ? path.resolve(raw) : path.resolve(fallbackDir);

  if (raw && /(^|[\\/])\.\.([\\/]|$)/.test(raw)) {
    return { ok: false, status: 400, error: "Путь не должен содержать «..»." };
  }
  const prob = dirProblem(resolved);
  if (prob) {
    return { ok: false, status: 403, error: dirProblemText(prob) };
  }

  let st;
  try {
    st = await fsp.stat(resolved);
  } catch {
    return { ok: false, status: 404, error: "Каталог не найден на сервере." };
  }
  if (!st.isDirectory()) {
    return { ok: false, status: 400, error: "Указанный путь не является каталогом." };
  }

  let dirents;
  try {
    dirents = await fsp.readdir(resolved, { withFileTypes: true });
  } catch (err) {
    return { ok: false, status: 403, error: `Нет доступа к каталогу: ${err?.code ?? "EACCES"}` };
  }

  const dirs = [];
  for (const ent of dirents) {
    if (!showHidden && ent.name.startsWith(".")) continue;
    if (SKIP_DIRS.has(ent.name)) continue;
    let isDir = ent.isDirectory();
    if (!isDir && ent.isSymbolicLink()) {
      try {
        isDir = (await fsp.stat(path.join(resolved, ent.name))).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const childPath = path.join(resolved, ent.name);
    if (dirProblem(childPath)) continue;
    dirs.push({ name: ent.name, path: childPath });
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const truncated = dirs.length > limit;
  const slice = dirs.slice(0, limit);

  const entries = await Promise.all(
    slice.map(async (d) => {
      let names = [];
      try {
        names = await fsp.readdir(d.path);
      } catch {
        names = [];
      }
      const isGit = names.includes(".git");
      const hasOpenspec = names.includes("openspec");
      const stacks = detectStacksFromNames(names);
      return { ...d, isGit, hasOpenspec, stacks };
    }),
  );

  const parentRaw = path.dirname(resolved);
  const parent = parentRaw && parentRaw !== resolved && !dirProblem(parentRaw) ? parentRaw : null;
  const currentMeta = await inspectProjectDir(resolved);

  return {
    ok: true,
    path: resolved,
    parent,
    current: {
      isGit: currentMeta.isGit,
      isWorktree: currentMeta.isWorktree,
      branch: currentMeta.branch,
      hasOpenspec: currentMeta.hasOpenspec,
      openspecChanges: currentMeta.openspecChanges,
      stacks: currentMeta.stacks,
    },
    entries,
    truncated,
  };
}

function emptyStore(defaultRoots = []) {
  return {
    version: 1,
    roots: normalizeRoots(defaultRoots),
    pinsByUser: {},
  };
}

function normalizeRoots(roots, dirProblem = defaultDirProblem) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(roots) ? roots : []) {
    const rawPath = typeof r === "string" ? r : r?.path;
    const trimmed = String(rawPath ?? "").trim();
    if (!trimmed || !path.isAbsolute(trimmed)) continue;
    if (/(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) continue;
    const resolved = path.resolve(trimmed);
    if (dirProblem(resolved)) continue;
    const key = normDirKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    const depth = Math.min(
      MAX_ROOT_DEPTH,
      Math.max(1, Number(r?.maxDepth ?? DEFAULT_MAX_DEPTH) || DEFAULT_MAX_DEPTH),
    );
    const label = typeof r?.label === "string" ? r.label.trim().slice(0, 80) : "";
    out.push({ path: resolved, maxDepth: depth, ...(label ? { label } : {}) });
    if (out.length >= MAX_ROOTS) break;
  }
  return out;
}

function tenantPathHint(dir, allowedDirs) {
  const roots = Array.isArray(allowedDirs) ? allowedDirs : [];
  for (const r of roots) {
    if (!r) continue;
    const rel = path.relative(r, dir);
    if (!rel) return baseNameOf(dir);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join("/");
    }
  }
  return baseNameOf(dir);
}

export class WorkspaceRegistry {
  constructor({
    file,
    defaultRoots = [],
    dirProblem = defaultDirProblem,
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    log = console.error,
  } = {}) {
    this.file = file || null;
    this.dirProblem = dirProblem;
    this.cacheTtlMs = cacheTtlMs;
    this.log = log;
    this.data = this._load(defaultRoots);
    this._scanCache = null; // { at, result }
  }

  _load(defaultRoots) {
    if (!this.file) return emptyStore(defaultRoots);
    const raw = readJsonStore(this.file, {
      fallback: () => emptyStore(defaultRoots),
      validate: (v) => v && typeof v === "object" && Array.isArray(v.roots),
      log: this.log,
    });
    const roots = normalizeRoots(raw.roots, this.dirProblem);
    const pinsByUser = {};
    if (raw.pinsByUser && typeof raw.pinsByUser === "object") {
      for (const [uid, arr] of Object.entries(raw.pinsByUser)) {
        if (!Array.isArray(arr)) continue;
        const clean = [];
        const seen = new Set();
        for (const p of arr) {
          if (typeof p !== "string" || !path.isAbsolute(p)) continue;
          const k = normDirKey(p);
          if (seen.has(k)) continue;
          seen.add(k);
          clean.push(p);
        }
        pinsByUser[uid] = clean;
      }
    }
    return { version: 1, roots, pinsByUser };
  }

  _save() {
    if (!this.file) return true;
    return writeJsonAtomic(this.file, this.data, { log: this.log });
  }

  invalidateCache() {
    this._scanCache = null;
  }

  getConfig() {
    return {
      roots: this.data.roots.map((r) => ({ ...r })),
      scannedAt: this._scanCache?.result?.scannedAt ?? null,
      discoveredCount: this._scanCache?.result?.projects?.length ?? 0,
      truncated: Boolean(this._scanCache?.result?.truncated),
    };
  }

  async setConfig({ roots }) {
    if (!Array.isArray(roots)) {
      return { ok: false, status: 400, error: "Ожидается массив roots." };
    }
    if (roots.length > MAX_ROOTS) {
      return { ok: false, status: 400, error: `Не более ${MAX_ROOTS} корневых каталогов.` };
    }
    const next = [];
    const seen = new Set();
    for (const r of roots) {
      const rawPath = typeof r === "string" ? r : r?.path;
      const trimmed = String(rawPath ?? "").trim();
      if (!trimmed) continue;
      if (/(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) {
        return { ok: false, status: 400, error: `Путь не должен содержать «..»: ${trimmed}` };
      }
      if (!path.isAbsolute(trimmed)) {
        return { ok: false, status: 400, error: `Нужен абсолютный путь: ${trimmed}` };
      }
      const resolved = path.resolve(trimmed);
      const prob = this.dirProblem(resolved);
      if (prob) {
        return { ok: false, status: 400, error: `${resolved}: ${dirProblemText(prob)}` };
      }
      try {
        const st = await fsp.stat(resolved);
        if (!st.isDirectory()) {
          return { ok: false, status: 400, error: `Не является каталогом: ${resolved}` };
        }
      } catch {
        return { ok: false, status: 404, error: `Каталог не найден на сервере: ${resolved}` };
      }
      const key = normDirKey(resolved);
      if (seen.has(key)) continue;
      seen.add(key);
      const maxDepth = Math.min(
        MAX_ROOT_DEPTH,
        Math.max(1, Number(r?.maxDepth ?? DEFAULT_MAX_DEPTH) || DEFAULT_MAX_DEPTH),
      );
      const label = typeof r?.label === "string" ? r.label.trim().slice(0, 80) : "";
      next.push({ path: resolved, maxDepth, ...(label ? { label } : {}) });
    }
    this.data.roots = next;
    this._save();
    this.invalidateCache();
    const scan = await this.discover({ force: true });
    return {
      ok: true,
      roots: this.data.roots.map((r) => ({ ...r })),
      scannedAt: scan.scannedAt,
      discoveredCount: scan.projects.length,
      truncated: scan.truncated,
    };
  }

  getPins(userId) {
    const list = this.data.pinsByUser[String(userId ?? "")];
    return Array.isArray(list) ? [...list] : [];
  }

  addPin(userId, dir) {
    const uid = String(userId ?? "");
    const trimmed = String(dir ?? "").trim();
    if (!trimmed || !path.isAbsolute(trimmed)) {
      return { ok: false, status: 400, error: "Нужен абсолютный путь к папке." };
    }
    if (/(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) {
      return { ok: false, status: 400, error: "Путь не должен содержать «..»." };
    }
    const prob = this.dirProblem(trimmed);
    if (prob) {
      return { ok: false, status: 400, error: dirProblemText(prob) };
    }
    const current = this.getPins(uid);
    const key = normDirKey(trimmed);
    if (!current.some((p) => normDirKey(p) === key)) {
      this.data.pinsByUser[uid] = [...current, trimmed];
      this._save();
    }
    return { ok: true, pins: this.getPins(uid) };
  }

  removePin(userId, dir) {
    const uid = String(userId ?? "");
    const key = normDirKey(dir);
    const current = this.getPins(uid);
    const next = current.filter((p) => normDirKey(p) !== key);
    this.data.pinsByUser[uid] = next;
    this._save();
    return { ok: true, pins: next };
  }

  async discover({ force = false } = {}) {
    if (
      !force &&
      this._scanCache &&
      Date.now() - this._scanCache.at < this.cacheTtlMs
    ) {
      return this._scanCache.result;
    }
    const result = await scanWorkspaceRoots(this.data.roots, {
      dirProblem: this.dirProblem,
    });
    this._scanCache = { at: Date.now(), result };
    return result;
  }

  /**
   * Полный объединённый каталог проектов пользователя с метаданными и дизамбигуацией.
   */
  async listForUser(
    user,
    {
      admin = false,
      dirAllowed = () => true,
      extraDirs = [],
      recentDir = null,
      sessionCounts = null,
      force = false,
    } = {},
  ) {
    const uid = String(user?.id ?? "");
    const pins = this.getPins(uid);
    const pinSet = new Set();
    for (const p of pins) {
      pinSet.add(normDirKey(p));
      pinSet.add(normDirKey(canonicalDir(p)));
    }
    const discoveredScan = this.data.roots.length > 0 ? await this.discover({ force }) : { projects: [], scannedAt: null, truncated: false };
    const discoveredByKey = new Map();
    for (const p of discoveredScan.projects) {
      discoveredByKey.set(normDirKey(p.directory), p);
      discoveredByKey.set(normDirKey(canonicalDir(p.directory)), p);
    }

    // Схлопываем sessionCounts по каноническому realpath (BUG-353)
    const canonicalCounts = new Map();
    if (sessionCounts instanceof Map) {
      for (const [rawKey, val] of sessionCounts.entries()) {
        const n = Number(val) || 0;
        if (n <= 0) continue;
        const ck = normDirKey(canonicalDir(rawKey));
        canonicalCounts.set(ck, (canonicalCounts.get(ck) ?? 0) + n);
      }
    }
    const recentKey = recentDir ? normDirKey(canonicalDir(recentDir)) : null;

    const candidates = new Map();
    const put = (dir, source, meta = null) => {
      if (typeof dir !== "string" || !dir.trim() || !path.isAbsolute(dir)) return;
      if (this.dirProblem(dir)) return;
      if (!dirAllowed(user, dir)) return;
      if (!admin && !isUnderAny(dir, user?.directories ?? [])) return;
      const real = canonicalDir(dir);
      const chosenDir = real && !this.dirProblem(real) && dirAllowed(user, real) && (admin || isUnderAny(real, user?.directories ?? []))
        ? real
        : dir;
      const key = normDirKey(real || dir);
      const prev = candidates.get(key);
      if (prev) {
        if (pinSet.has(key) || pinSet.has(normDirKey(dir))) prev.pinned = true;
        if (recentKey && recentKey === key) prev.recent = true;
        if (meta && !prev._inspected) Object.assign(prev, meta, { _inspected: true });
        return;
      }
      candidates.set(key, {
        directory: chosenDir,
        source,
        pinned: pinSet.has(key) || pinSet.has(normDirKey(dir)),
        recent: Boolean(recentKey && recentKey === key),
        sessionCount: canonicalCounts.get(key) ?? 0,
        ...(meta ?? {}),
        _inspected: Boolean(meta),
      });
    };

    if (recentDir) put(recentDir, "recent", discoveredByKey.get(recentKey) ?? null);
    for (const d of pins) put(d, "pinned", discoveredByKey.get(normDirKey(canonicalDir(d))) ?? null);
    if (admin) {
      for (const p of discoveredScan.projects) put(p.directory, "discovered", p);
    } else {
      // Тенант видит только обнаруженные папки строго внутри своих user.directories
      for (const p of discoveredScan.projects) {
        if (isUnderAny(p.directory, user?.directories ?? [])) put(p.directory, "discovered", p);
      }
      for (const d of user?.directories ?? []) put(d, "allowed", discoveredByKey.get(normDirKey(canonicalDir(d))) ?? null);
    }
    for (const d of Array.isArray(extraDirs) ? extraDirs : []) {
      put(d, "session", discoveredByKey.get(normDirKey(canonicalDir(d))) ?? null);
    }

    // Доинспектируем метаданные для несканированных папок (ограниченный батч)
    const rawList = [...candidates.values()];
    await Promise.all(
      rawList.map(async (item) => {
        if (!item._inspected) {
          const meta = await inspectProjectDir(item.directory);
          Object.assign(item, meta);
        }
        delete item._inspected;
      }),
    );

    // Сортировка: recent -> pinned -> с сессиями/openspec/git -> по имени
    rawList.sort((a, b) => {
      if (a.recent !== b.recent) return a.recent ? -1 : 1;
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if ((b.sessionCount || 0) !== (a.sessionCount || 0)) return (b.sessionCount || 0) - (a.sessionCount || 0);
      if (Boolean(b.hasOpenspec) !== Boolean(a.hasOpenspec)) return b.hasOpenspec ? 1 : -1;
      return baseNameOf(a.directory).localeCompare(baseNameOf(b.directory), undefined, { sensitivity: "base" });
    });

    const disambiguated = disambiguateProjects(rawList);
    const projects = disambiguated.map((p) => {
      const pathHint = admin ? p.directory : tenantPathHint(p.directory, user?.directories ?? []);
      return {
        directory: p.directory,
        name: p.name,
        isHome: Boolean(p.isHome),
        displayLabel: admin ? p.displayLabel : (p.duplicateName ? pathHint : p.name),
        parentHint: admin ? p.parentHint : (p.duplicateName ? path.dirname(pathHint) : ""),
        duplicateName: p.duplicateName,
        pathHint,
        source: p.source,
        pinned: Boolean(p.pinned),
        recent: Boolean(p.recent),
        exists: p.exists !== false,
        isGit: Boolean(p.isGit),
        isWorktree: Boolean(p.isWorktree),
        branch: p.branch ?? null,
        hasOpenspec: Boolean(p.hasOpenspec),
        openspecChanges: Number(p.openspecChanges ?? 0),
        stacks: Array.isArray(p.stacks) ? p.stacks : [],
        sessionCount: Number(p.sessionCount ?? 0),
      };
    });

    return {
      projects,
      default: projects[0]?.directory ?? null,
      roots: admin ? this.data.roots.map((r) => ({ ...r })) : [],
      scannedAt: discoveredScan.scannedAt,
      truncated: Boolean(discoveredScan.truncated),
    };
  }
}

export function existingDirSync(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
