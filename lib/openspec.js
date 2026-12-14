// FEAT-21.1: Zero-dependency OpenSpec reader, validator, git-drift inspector,
// optimistic-lock tasks.md checkbox toggler, safe archiver and initializer.
// Works without external `openspec` CLI installed on host.
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gitConfigArgs, gitEnv } from "./git.js";

const execFileAsync = promisify(execFile);

export const CHANGE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
export const ARCHIVE_SUFFIX_RE = /^(?:-[A-Za-z0-9]{1,16})?$/;
export const MAX_FILE_BYTES = 1024 * 1024; // 1 MB hard cap
const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 512 * 1024;

export function isValidChangeId(id) {
  if (typeof id !== "string" || !CHANGE_ID_RE.test(id)) return false;
  if (id === "." || id === ".." || id === "archive" || id.includes("..")) return false;
  return true;
}

export function isValidSpecId(id) {
  if (typeof id !== "string" || !CHANGE_ID_RE.test(id)) return false;
  if (id === "." || id === ".." || id.includes("..")) return false;
  return true;
}

function isInsideReal(rootReal, targetReal) {
  const normRoot = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const normTarget = process.platform === "win32" ? targetReal.toLowerCase() : targetReal;
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normTarget.startsWith(prefix);
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function toPosixRel(relPath) {
  return String(relPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
}

/**
 * Resolves a relative path inside rootDir and enforces realpath containment
 * against symlink traversal attacks (N-6 / N1.6).
 */
export async function resolveContained(rootDir, relPath, { mustExist = true } = {}) {
  const rootReal = await fs.realpath(rootDir);
  const candidate = path.resolve(rootReal, relPath);
  if (!isInsideReal(rootReal, candidate)) {
    return { ok: false, unsafe: true, error: "path_traversal", rootReal, candidate };
  }
  try {
    const targetReal = await fs.realpath(candidate);
    if (!isInsideReal(rootReal, targetReal)) {
      return { ok: false, unsafe: true, error: "symlink_escape", rootReal, candidate, targetReal };
    }
    return { ok: true, rootReal, candidate, targetReal };
  } catch (err) {
    if (err?.code === "ENOENT" && !mustExist) {
      // Check nearest existing parent to prevent writing through an escaping symlink parent
      let cur = path.dirname(candidate);
      while (cur && cur !== path.dirname(cur)) {
        try {
          const parentReal = await fs.realpath(cur);
          if (!isInsideReal(rootReal, parentReal)) {
            return { ok: false, unsafe: true, error: "symlink_escape", rootReal, candidate };
          }
          break;
        } catch (e) {
          if (e?.code === "ENOENT") cur = path.dirname(cur);
          else return { ok: false, error: e?.code ?? "stat_failed", rootReal, candidate };
        }
      }
      return { ok: true, missing: true, rootReal, candidate, targetReal: candidate };
    }
    if (err?.code === "ENOENT") return { ok: false, missing: true, error: "enoent", rootReal, candidate };
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      return { ok: false, unreadable: true, error: "permission_denied", rootReal, candidate };
    }
    return { ok: false, error: err?.code ?? "resolve_failed", rootReal, candidate };
  }
}

/**
 * Safely reads a UTF-8 text file within rootDir with realpath containment and size limit.
 * Never throws on bad symlinks, >1MB files, broken UTF-8 or permission errors.
 */
export async function safeReadText(rootDir, relPath, { maxBytes = MAX_FILE_BYTES } = {}) {
  const cleanRel = toPosixRel(relPath);
  let resolved;
  try {
    resolved = await resolveContained(rootDir, cleanRel, { mustExist: true });
  } catch (err) {
    return { ok: false, error: err?.code ?? "root_unavailable", relPath: cleanRel };
  }
  if (!resolved.ok) {
    return {
      ok: false,
      unsafe: !!resolved.unsafe,
      missing: !!resolved.missing,
      unreadable: !!resolved.unreadable,
      error: resolved.error,
      relPath: cleanRel,
    };
  }
  let fh;
  try {
    fh = await fs.open(resolved.targetReal, "r");
    const st = await fh.stat();
    if (!st.isFile()) {
      return { ok: false, error: "not_a_file", relPath: cleanRel };
    }
    if (st.size > maxBytes) {
      return { ok: false, tooLarge: true, size: st.size, maxBytes, error: "file_too_large", relPath: cleanRel };
    }
    const buf = await fh.readFile();
    let invalidUtf8 = false;
    if (buf.includes(0)) {
      invalidUtf8 = true;
    } else {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        invalidUtf8 = true;
      }
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
    return {
      ok: true,
      text,
      size: st.size,
      mtimeMs: st.mtimeMs,
      sha256: sha256Hex(text),
      invalidUtf8,
      relPath: cleanRel,
    };
  } catch (err) {
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      return { ok: false, unreadable: true, error: "permission_denied", relPath: cleanRel };
    }
    if (err?.code === "ENOENT") {
      return { ok: false, missing: true, error: "enoent", relPath: cleanRel };
    }
    return { ok: false, error: err?.code ?? "read_failed", relPath: cleanRel };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

const GENERIC_HEADINGS = new Set(["why", "overview", "summary", "context", "background", "зачем", "контекст", "описание"]);

export function extractTitle(markdown, fallback = "") {
  if (typeof markdown !== "string") return fallback;
  const lines = markdown.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^#\s+(.+?)\s*$/);
    if (m) {
      let title = m[1]
        .trim()
        .replace(/`([^`]+)`/g, "$1")
        .replace(/^(?:Proposal|Change|Предложение|Изменение)\s*:\s*/i, "")
        .trim();
      if (!title || GENERIC_HEADINGS.has(title.toLowerCase())) {
        return fallback;
      }
      return title;
    }
  }
  return fallback;
}

const CHECKBOX_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s*)(.*)$/;

/**
 * Parses markdown checkbox tasks into flat items and grouped sections.
 * Skips fenced code blocks so code examples are not counted as tasks.
 */
export function parseTasks(markdown) {
  const text = typeof markdown === "string" ? markdown : "";
  const lines = text.split(/\r?\n/);
  const items = [];
  const sections = [];
  let currentSection = null;
  let inFence = false;

  const ensureSection = (title) => {
    const name = title || "Задачи";
    if (!currentSection || currentSection.title !== name) {
      currentSection = { title: name, done: 0, total: 0, items: [] };
      sections.push(currentSection);
    }
    return currentSection;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = raw.match(/^#{2,6}\s+(.+?)\s*$/);
    if (h) {
      currentSection = { title: h[1].trim(), done: 0, total: 0, items: [] };
      sections.push(currentSection);
      continue;
    }
    const m = raw.match(CHECKBOX_RE);
    if (m) {
      const checked = m[2].toLowerCase() === "x";
      const taskText = m[4].trim();
      const sec = ensureSection(currentSection?.title);
      const item = {
        line: i + 1,
        index: items.length,
        checked,
        text: taskText,
        section: sec.title,
      };
      items.push(item);
      sec.items.push(item);
      sec.total += 1;
      if (checked) sec.done += 1;
    }
  }

  const nonEmptySections = sections.filter((s) => s.items.length > 0);
  const done = items.filter((it) => it.checked).length;
  const total = items.length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return { done, total, percent, sections: nonEmptySections, items };
}

/**
 * Parses spec.md delta sections (ADDED/MODIFIED/REMOVED Requirements, SHALL, Scenarios).
 */
export function parseSpecMarkdown(markdown) {
  const text = typeof markdown === "string" ? markdown : "";
  const lines = text.split(/\r?\n/);
  const sections = [];
  let requirementsCount = 0;
  let shallCount = 0;
  let scenariosCount = 0;
  let gwtScenariosCount = 0;
  let currentScenario = null;
  let inFence = false;

  const flushScenario = () => {
    if (!currentScenario) return;
    if (currentScenario.hasGiven && currentScenario.hasWhen && currentScenario.hasThen) {
      gwtScenariosCount += 1;
    }
    currentScenario = null;
  };

  for (const raw of lines) {
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const deltaH = raw.match(/^##\s+(ADDED|MODIFIED|REMOVED)\s+Requirements\b/i);
    if (deltaH) {
      flushScenario();
      sections.push(deltaH[1].toUpperCase());
      continue;
    }
    if (/^###\s+(?:Requirement|Требование)\s*:/i.test(raw)) {
      flushScenario();
      requirementsCount += 1;
      continue;
    }
    if (/^####\s+(?:Scenario|Сценарий)\s*:/i.test(raw)) {
      flushScenario();
      scenariosCount += 1;
      currentScenario = { hasGiven: false, hasWhen: false, hasThen: false };
      continue;
    }
    if (/\b(?:SHALL|MUST)\b|(?:\bДОЛЖЕН\b|\bДОЛЖНА\b|\bДОЛЖНО\b|\bДОЛЖНЫ\b|\bОБЯЗАН\b)/u.test(raw)) {
      shallCount += 1;
    }
    if (currentScenario) {
      if (/\*\*(?:GIVEN|ДАНО)\*\*|\bGIVEN\b/i.test(raw)) currentScenario.hasGiven = true;
      if (/\*\*(?:WHEN|КОГДА)\*\*|\bWHEN\b/i.test(raw)) currentScenario.hasWhen = true;
      if (/\*\*(?:THEN|ТОГДА)\*\*|\bTHEN\b/i.test(raw)) currentScenario.hasThen = true;
    }
  }
  flushScenario();

  return {
    title: extractTitle(text, ""),
    deltaSections: sections,
    requirementsCount,
    shallCount,
    scenariosCount,
    gwtScenariosCount,
  };
}

const OUT_OF_SCOPE_RE = /(?:^#{1,4}\s*(?:Out\s+of\s+Scope|Вне\s+скоупа|Не\s+входит)\b|\*\*(?:Out\s+of\s+Scope|Вне\s+скоупа)\*\*)/im;

async function listSubdirsSafe(rootDir, relDir) {
  const resolved = await resolveContained(rootDir, relDir, { mustExist: true });
  if (!resolved.ok) return { ok: false, entries: [], error: resolved.error, unsafe: !!resolved.unsafe };
  let dirents;
  try {
    dirents = await fs.readdir(resolved.targetReal, { withFileTypes: true });
  } catch (err) {
    return { ok: false, entries: [], error: err?.code ?? "readdir_failed" };
  }
  const entries = [];
  const warnings = [];
  for (const d of dirents) {
    const childRel = path.posix.join(toPosixRel(relDir), d.name);
    if (d.isSymbolicLink()) {
      const check = await resolveContained(rootDir, childRel, { mustExist: true });
      if (!check.ok) {
        if (check.unsafe) {
          warnings.push({ code: "symlink_escape", file: childRel, message: `Симлинк ${childRel} выходит за пределы проекта и проигнорирован.` });
        }
        continue;
      }
      try {
        const st = await fs.stat(check.targetReal);
        if (st.isDirectory()) entries.push({ name: d.name, relPath: childRel, mtimeMs: st.mtimeMs });
      } catch {}
    } else if (d.isDirectory()) {
      let mtimeMs = 0;
      try {
        const st = await fs.stat(path.join(resolved.targetReal, d.name));
        mtimeMs = st.mtimeMs;
      } catch {}
      entries.push({ name: d.name, relPath: childRel, mtimeMs });
    }
  }
  return { ok: true, entries, warnings };
}

function describeReadFailure(readRes, fallbackFile) {
  const file = readRes.relPath || fallbackFile;
  if (readRes.unsafe) {
    return { code: "symlink_escape", file, message: `Файл ${file} — симлинк за пределы корня проекта (заблокирован из соображений безопасности).` };
  }
  if (readRes.tooLarge) {
    const mb = (readRes.size / (1024 * 1024)).toFixed(1);
    return { code: "file_too_large", file, message: `Файл ${file} слишком большой (${mb} МБ > 1 МБ) — откройте его в редакторе.` };
  }
  if (readRes.unreadable) {
    return { code: "permission_denied", file, message: `Нет прав на чтение файла ${file}.` };
  }
  return { code: readRes.error || "read_failed", file, message: `Не удалось прочитать ${file}: ${readRes.error || "ошибка чтения"}.` };
}

/**
 * Validates an OpenSpec change directory without external CLI.
 */
export async function validateChange(rootDir, changeId, { archived = false } = {}) {
  const baseRel = archived ? `openspec/changes/archive/${changeId}` : `openspec/changes/${changeId}`;
  const errors = [];
  const warnings = [];

  const proposalRel = `${baseRel}/proposal.md`;
  const proposal = await safeReadText(rootDir, proposalRel);
  if (!proposal.ok) {
    if (proposal.missing) {
      errors.push({ code: "missing_proposal", file: proposalRel, message: "Отсутствует proposal.md." });
    } else if (proposal.tooLarge) {
      warnings.push(describeReadFailure(proposal, proposalRel));
    } else {
      errors.push(describeReadFailure(proposal, proposalRel));
    }
  } else {
    if (proposal.invalidUtf8) {
      warnings.push({ code: "invalid_utf8", file: proposalRel, message: `${proposalRel}: обнаружены некорректные UTF-8 байты.` });
    }
    if (!OUT_OF_SCOPE_RE.test(proposal.text)) {
      errors.push({ code: "missing_out_of_scope", file: proposalRel, message: "В proposal.md не указана секция Out of Scope / Вне скоупа." });
    }
  }

  const tasksRel = `${baseRel}/tasks.md`;
  const tasksRes = await safeReadText(rootDir, tasksRel);
  let tasks = parseTasks("");
  if (!tasksRes.ok) {
    if (tasksRes.missing) {
      errors.push({ code: "missing_tasks", file: tasksRel, message: "Отсутствует tasks.md." });
    } else if (tasksRes.tooLarge) {
      warnings.push(describeReadFailure(tasksRes, tasksRel));
    } else {
      errors.push(describeReadFailure(tasksRes, tasksRel));
    }
  } else {
    if (tasksRes.invalidUtf8) {
      warnings.push({ code: "invalid_utf8", file: tasksRel, message: `${tasksRel}: обнаружены некорректные UTF-8 байты.` });
    }
    tasks = parseTasks(tasksRes.text);
    if (tasks.total === 0) {
      errors.push({ code: "empty_tasks", file: tasksRel, message: "В tasks.md нет ни одного пункта чек-листа (- [ ] / - [x])." });
    }
  }

  const designRel = `${baseRel}/design.md`;
  const design = await safeReadText(rootDir, designRel);
  if (!design.ok && !design.missing) {
    if (design.unsafe) errors.push(describeReadFailure(design, designRel));
    else warnings.push(describeReadFailure(design, designRel));
  } else if (design.ok && design.invalidUtf8) {
    warnings.push({ code: "invalid_utf8", file: designRel, message: `${designRel}: обнаружены некорректные UTF-8 байты.` });
  }

  // Specs deltas under <change>/specs/*/spec.md
  const specsRel = `${baseRel}/specs`;
  const specDirs = await listSubdirsSafe(rootDir, specsRel);
  const specDeltas = [];
  if (specDirs.unsafe) {
    errors.push({ code: "symlink_escape", file: specsRel, message: `Папка ${specsRel} — симлинк за пределы проекта.` });
  } else if (specDirs.warnings?.length) {
    for (const w of specDirs.warnings) errors.push(w);
  }
  if (!specDirs.ok || specDirs.entries.length === 0) {
    errors.push({ code: "missing_specs", file: specsRel, message: "Нет дельт спецификаций (specs/*/spec.md)." });
  } else {
    let validSpecCount = 0;
    for (const entry of specDirs.entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const specFileRel = `${entry.relPath}/spec.md`;
      const specRes = await safeReadText(rootDir, specFileRel);
      if (!specRes.ok) {
        if (specRes.missing) {
          errors.push({ code: "missing_spec_file", file: specFileRel, message: `В ${entry.relPath} отсутствует spec.md.` });
        } else if (specRes.tooLarge) {
          warnings.push(describeReadFailure(specRes, specFileRel));
          specDeltas.push({ capability: entry.name, relPath: specFileRel, tooLarge: true, size: specRes.size });
        } else {
          errors.push(describeReadFailure(specRes, specFileRel));
        }
        continue;
      }
      validSpecCount += 1;
      if (specRes.invalidUtf8) {
        warnings.push({ code: "invalid_utf8", file: specFileRel, message: `${specFileRel}: некорректный UTF-8.` });
      }
      const parsed = parseSpecMarkdown(specRes.text);
      if (parsed.deltaSections.length === 0) {
        errors.push({ code: "missing_delta_heading", file: specFileRel, message: `${specFileRel}: нет заголовка ## ADDED|MODIFIED|REMOVED Requirements.` });
      }
      if (parsed.shallCount === 0) {
        errors.push({ code: "missing_shall", file: specFileRel, message: `${specFileRel}: нет нормативных требований с SHALL/MUST.` });
      }
      if (parsed.scenariosCount === 0) {
        errors.push({ code: "missing_scenario", file: specFileRel, message: `${specFileRel}: нет ни одного #### Scenario:.` });
      } else if (parsed.gwtScenariosCount === 0) {
        warnings.push({ code: "missing_gwt", file: specFileRel, message: `${specFileRel}: в сценариях не найдена полная тройка GIVEN/WHEN/THEN.` });
      }
      specDeltas.push({
        capability: entry.name,
        relPath: specFileRel,
        ...parsed,
        markdown: specRes.text,
        size: specRes.size,
      });
    }
    if (validSpecCount === 0 && errors.every((e) => e.code !== "missing_specs" && e.code !== "missing_spec_file")) {
      errors.push({ code: "missing_specs", file: specsRel, message: "Не найдено читаемых specs/*/spec.md." });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    proposal,
    design,
    tasksRes,
    tasks,
    specDeltas,
  };
}

function openspecGitEnv() {
  const env = gitEnv(process.env);
  // computeGitDrift uses pathspec magic `:(exclude)openspec`, so keep pathspec magic enabled
  delete env.GIT_LITERAL_PATHSPECS;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_ATTR_NOSYSTEM = "1";
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

const OPENSPEC_GIT_CONFIG_ARGS = [
  ...gitConfigArgs({ untrusted: true }),
  "-c", "core.sshCommand=/bin/false",
  "-c", "credential.helper=",
];

async function runGit(rootDir, args) {
  const { stdout } = await execFileAsync("git", [...OPENSPEC_GIT_CONFIG_ARGS, ...args], {
    cwd: rootDir,
    env: openspecGitEnv(),
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
  });
  return stdout.trim();
}

/**
 * Inspects git drift for a change directory relative to repository commits.
 * Safely degrades to { available: false, status: "not_git" } for non-git folders.
 */
export async function computeGitDrift(rootDir, changeRelPath) {
  try {
    const inside = await runGit(rootDir, ["rev-parse", "--is-inside-work-tree"]);
    if (inside !== "true") return { available: false, isGit: false, status: "not_git", reason: "not_git" };
  } catch {
    return { available: false, isGit: false, status: "not_git", reason: "not_git" };
  }

  let specCommitHash = null;
  let specCommitAt = null;
  let repoCommitAt = null;
  let commitsBehind = 0;
  let dirtyFiles = [];
  let hasConflicts = false;

  try {
    const line = await runGit(rootDir, ["log", "-1", "--format=%H %ct", "--", changeRelPath]);
    if (line) {
      const [hash, ts] = line.split(/\s+/);
      specCommitHash = hash || null;
      specCommitAt = ts ? Number(ts) * 1000 : null;
    }
  } catch {}

  try {
    const ts = await runGit(rootDir, ["log", "-1", "--format=%ct", "--", ".", ":(exclude)openspec"]);
    if (ts) repoCommitAt = Number(ts) * 1000;
  } catch {
    try {
      const ts = await runGit(rootDir, ["log", "-1", "--format=%ct"]);
      if (ts) repoCommitAt = Number(ts) * 1000;
    } catch {}
  }

  if (specCommitHash) {
    try {
      const countStr = await runGit(rootDir, ["rev-list", "--count", `${specCommitHash}..HEAD`, "--", ".", ":(exclude)openspec"]);
      commitsBehind = Number.parseInt(countStr, 10) || 0;
    } catch {
      commitsBehind = 0;
    }
  }

  try {
    const porcelain = await runGit(rootDir, ["status", "--porcelain", "--", changeRelPath]);
    if (porcelain) {
      const rows = porcelain.split(/\r?\n/).filter(Boolean);
      dirtyFiles = rows.map((r) => r.slice(3).trim());
      hasConflicts = rows.some((r) => /^(UU|AA|DD|AU|UA|DU|UD)/.test(r));
    }
  } catch {}

  let status = "synced";
  if (hasConflicts) status = "conflict";
  else if (!specCommitHash) status = "untracked";
  else if (commitsBehind > 0 && repoCommitAt && specCommitAt && repoCommitAt > specCommitAt) status = "drifted";
  else if (dirtyFiles.length > 0) status = "dirty";

  return {
    available: true,
    isGit: true,
    status,
    specCommitHash,
    specCommitAt,
    repoCommitAt,
    commitsBehind,
    dirtyFiles,
    hasConflicts,
  };
}

export function computeArchiveReadiness({ tasks, validation, drift, busy = false, archived = false }) {
  const blockers = [];
  if (archived) blockers.push({ code: "already_archived", message: "Изменение уже находится в архиве." });
  if (busy) blockers.push({ code: "active_turn", message: "В проекте сейчас идёт активный ход агента — дождитесь завершения." });
  if (!tasks || tasks.total === 0) blockers.push({ code: "empty_tasks", message: "В tasks.md нет задач." });
  else if (tasks.done < tasks.total) {
    const left = tasks.total - tasks.done;
    blockers.push({ code: "open_tasks", message: `Осталось незавершённых пунктов в tasks.md: ${left} из ${tasks.total}.` });
  }
  if (validation && validation.errors.length > 0) {
    blockers.push({ code: "validation_errors", message: `Ошибки валидации схемы: ${validation.errors.length}.` });
  }
  if (drift?.hasConflicts) {
    blockers.push({ code: "git_conflicts", message: "В папке изменения есть незавершённые конфликты слияния Git." });
  }
  return { archiveReady: blockers.length === 0, archiveBlockers: blockers };
}

/**
 * Fork-free async check whether rootDir is inside a git work tree (BUG-410).
 * Avoids spawning `git rev-parse` per project during /api/specs/overview, which
 * previously caused massive page-table copy stalls under high RSS.
 */
async function isInsideGitWorkTree(rootDir) {
  let cur;
  try {
    cur = await fs.realpath(rootDir);
  } catch {
    cur = path.resolve(rootDir);
  }
  // Check whether any path segment is `.git` itself
  const parts = cur.split(path.sep);
  if (parts.includes(".git")) return false;

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
  for (let depth = 0; depth < 32; depth += 1) {
    const dotGit = path.join(cur, ".git");
    try {
      await fs.access(path.join(dotGit, "HEAD"));
      return true;
    } catch {}
    let fh;
    try {
      fh = await fs.open(dotGit, openFlags);
      const st = await fh.stat();
      if (st.isFile() && st.size <= 64 * 1024) {
        const text = await fh.readFile("utf8");
        if (/^gitdir:\s*\S+/im.test(text)) return true;
      }
    } catch {} finally {
      await fh?.close().catch(() => {});
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * Scans a project folder for openspec/changes, openspec/specs, openspec/changes/archive and .beads/.
 */
export async function scanProjectSpecs(rootDir, { withDrift = false } = {}) {
  const result = {
    directory: rootDir,
    projectName: path.basename(rootDir) || rootDir,
    dirMissing: false,
    hasOpenspec: false,
    hasBeads: false,
    isGit: false,
    config: null,
    changes: [],
    specs: [],
    archive: [],
    summary: { active: 0, specs: 0, archived: 0, doneTasks: 0, totalTasks: 0, errorChanges: 0, readyToArchive: 0 },
    warnings: [],
  };

  try {
    const st = await fs.stat(rootDir);
    if (!st.isDirectory()) {
      result.dirMissing = true;
      return result;
    }
  } catch {
    result.dirMissing = true;
    return result;
  }

  try {
    const beadsCheck = await resolveContained(rootDir, ".beads", { mustExist: true });
    if (beadsCheck.ok) {
      const st = await fs.stat(beadsCheck.targetReal);
      result.hasBeads = st.isDirectory();
    }
  } catch {}

  result.isGit = await isInsideGitWorkTree(rootDir);

  const osCheck = await resolveContained(rootDir, "openspec", { mustExist: true });
  if (!osCheck.ok) {
    if (osCheck.unsafe) {
      result.warnings.push({ code: "symlink_escape", file: "openspec", message: "openspec — симлинк за пределы проекта." });
    }
    return result;
  }
  try {
    const osStat = await fs.stat(osCheck.targetReal);
    if (!osStat.isDirectory()) return result;
  } catch {
    return result;
  }
  result.hasOpenspec = true;

  // Config
  const cfg = await safeReadText(rootDir, "openspec/config.yaml");
  if (cfg.ok) {
    result.config = { relPath: cfg.relPath, text: cfg.text, size: cfg.size };
  } else if (!cfg.missing) {
    result.warnings.push(describeReadFailure(cfg, "openspec/config.yaml"));
  }

  // Active changes
  const changesList = await listSubdirsSafe(rootDir, "openspec/changes");
  if (changesList.warnings?.length) result.warnings.push(...changesList.warnings);
  if (changesList.ok) {
    const activeEntries = changesList.entries
      .filter((e) => e.name !== "archive" && isValidChangeId(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of activeEntries) {
      const val = await validateChange(rootDir, entry.name, { archived: false });
      const title = val.proposal?.ok ? extractTitle(val.proposal.text, entry.name) : entry.name;
      const drift = withDrift ? await computeGitDrift(rootDir, entry.relPath) : null;
      const readiness = computeArchiveReadiness({ tasks: val.tasks, validation: val, drift, busy: false });
      const item = {
        id: entry.name,
        title,
        relPath: entry.relPath,
        mtimeMs: entry.mtimeMs,
        tasks: { done: val.tasks.done, total: val.tasks.total, percent: val.tasks.percent },
        validation: {
          ok: val.ok,
          errorsCount: val.errors.length,
          warningsCount: val.warnings.length,
          errors: val.errors,
          warnings: val.warnings,
        },
        specCount: val.specDeltas.length,
        drift,
        archiveReady: readiness.archiveReady,
      };
      result.changes.push(item);
      result.summary.doneTasks += val.tasks.done;
      result.summary.totalTasks += val.tasks.total;
      if (!val.ok) result.summary.errorChanges += 1;
      if (readiness.archiveReady) result.summary.readyToArchive += 1;
    }
    // Prioritize changes with errors, then open tasks, then alphabetical
    result.changes.sort((a, b) => {
      if (b.validation.errorsCount !== a.validation.errorsCount) return b.validation.errorsCount - a.validation.errorsCount;
      const openA = a.tasks.total - a.tasks.done;
      const openB = b.tasks.total - b.tasks.done;
      if (openB !== openA) return openB - openA;
      return a.id.localeCompare(b.id);
    });
  }

  // Canonical specs
  const specsList = await listSubdirsSafe(rootDir, "openspec/specs");
  if (specsList.warnings?.length) result.warnings.push(...specsList.warnings);
  if (specsList.ok) {
    for (const entry of specsList.entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const specRel = `${entry.relPath}/spec.md`;
      const res = await safeReadText(rootDir, specRel);
      if (!res.ok) {
        if (!res.missing) result.warnings.push(describeReadFailure(res, specRel));
        result.specs.push({
          id: entry.name,
          title: entry.name,
          relPath: specRel,
          mtimeMs: entry.mtimeMs,
          requirementsCount: 0,
          scenariosCount: 0,
          tooLarge: !!res.tooLarge,
          error: res.missing ? "missing_spec_file" : res.error,
        });
        continue;
      }
      const parsed = parseSpecMarkdown(res.text);
      result.specs.push({
        id: entry.name,
        title: parsed.title || entry.name,
        relPath: specRel,
        mtimeMs: res.mtimeMs ?? entry.mtimeMs,
        size: res.size,
        requirementsCount: parsed.requirementsCount,
        shallCount: parsed.shallCount,
        scenariosCount: parsed.scenariosCount,
      });
    }
  }

  // Archived changes
  const archList = await listSubdirsSafe(rootDir, "openspec/changes/archive");
  if (archList.warnings?.length) result.warnings.push(...archList.warnings);
  if (archList.ok) {
    const entries = archList.entries
      .filter((e) => isValidSpecId(e.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      const m = entry.name.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
      const date = m ? m[1] : null;
      const slug = m ? m[2] : entry.name;
      const prop = await safeReadText(rootDir, `${entry.relPath}/proposal.md`);
      const tasksRes = await safeReadText(rootDir, `${entry.relPath}/tasks.md`);
      const tasks = tasksRes.ok ? parseTasks(tasksRes.text) : { done: 0, total: 0, percent: 0 };
      result.archive.push({
        id: entry.name,
        slug,
        date,
        title: prop.ok ? extractTitle(prop.text, slug) : slug,
        relPath: entry.relPath,
        mtimeMs: entry.mtimeMs,
        tasks: { done: tasks.done, total: tasks.total, percent: tasks.percent },
      });
    }
  }

  result.summary.active = result.changes.length;
  result.summary.specs = result.specs.length;
  result.summary.archived = result.archive.length;
  return result;
}

/**
 * Full detail for a single active or archived OpenSpec change.
 */
export async function getChangeDetail(rootDir, changeId, { archived = false, busy = false } = {}) {
  if (archived ? !isValidSpecId(changeId) : !isValidChangeId(changeId)) {
    return { ok: false, status: 400, code: "invalid_change_id", error: "Недопустимый идентификатор изменения." };
  }
  const baseRel = archived ? `openspec/changes/archive/${changeId}` : `openspec/changes/${changeId}`;
  const dirCheck = await resolveContained(rootDir, baseRel, { mustExist: true });
  if (!dirCheck.ok) {
    if (dirCheck.unsafe) return { ok: false, status: 403, code: "symlink_escape", error: "Путь выходит за пределы проекта." };
    return { ok: false, status: 404, code: "not_found", error: "Изменение не найдено." };
  }

  const val = await validateChange(rootDir, changeId, { archived });
  const drift = await computeGitDrift(rootDir, baseRel);
  const readiness = computeArchiveReadiness({ tasks: val.tasks, validation: val, drift, busy, archived });

  return {
    ok: true,
    id: changeId,
    archived,
    directory: rootDir,
    relPath: baseRel,
    title: val.proposal?.ok ? extractTitle(val.proposal.text, changeId) : changeId,
    proposal: val.proposal?.ok
      ? { relPath: val.proposal.relPath, text: val.proposal.text, size: val.proposal.size, invalidUtf8: val.proposal.invalidUtf8 }
      : { relPath: `${baseRel}/proposal.md`, missing: !!val.proposal?.missing, tooLarge: !!val.proposal?.tooLarge, size: val.proposal?.size ?? 0, error: val.proposal?.error ?? null },
    design: val.design?.ok
      ? { relPath: val.design.relPath, text: val.design.text, size: val.design.size, invalidUtf8: val.design.invalidUtf8 }
      : { relPath: `${baseRel}/design.md`, missing: !!val.design?.missing, tooLarge: !!val.design?.tooLarge, size: val.design?.size ?? 0, error: val.design?.error ?? null },
    tasks: val.tasks,
    tasksSha256: val.tasksRes?.ok ? val.tasksRes.sha256 : null,
    tasksError: val.tasksRes?.ok ? null : describeReadFailure(val.tasksRes, `${baseRel}/tasks.md`),
    specDeltas: val.specDeltas,
    validation: {
      ok: val.ok,
      errors: val.errors,
      warnings: val.warnings,
    },
    drift,
    busy,
    ...readiness,
  };
}

/**
 * Reads a canonical spec under openspec/specs/<specId>/spec.md.
 */
export async function getCanonicalSpec(rootDir, specId) {
  if (!isValidSpecId(specId)) {
    return { ok: false, status: 400, code: "invalid_spec_id", error: "Недопустимый идентификатор спецификации." };
  }
  const relPath = `openspec/specs/${specId}/spec.md`;
  const res = await safeReadText(rootDir, relPath);
  if (!res.ok) {
    if (res.unsafe) return { ok: false, status: 403, code: "symlink_escape", error: "Симлинк выходит за пределы проекта." };
    if (res.missing) return { ok: false, status: 404, code: "not_found", error: "Спецификация не найдена." };
    return { ok: false, status: 422, code: res.error, error: describeReadFailure(res, relPath).message, tooLarge: !!res.tooLarge, size: res.size };
  }
  const parsed = parseSpecMarkdown(res.text);
  return {
    ok: true,
    id: specId,
    relPath,
    title: parsed.title || specId,
    markdown: res.text,
    size: res.size,
    invalidUtf8: res.invalidUtf8,
    ...parsed,
  };
}

/**
 * Toggles a single checkbox line in openspec/changes/<id>/tasks.md using sha256 optimistic lock
 * and atomic tmp + rename write.
 */
export async function toggleTaskCheckbox(rootDir, changeId, { line, checked, sha256 }) {
  if (!isValidChangeId(changeId)) {
    return { ok: false, status: 400, code: "invalid_change_id", error: "Недопустимый идентификатор изменения." };
  }
  if (!Number.isInteger(line) || line < 1) {
    return { ok: false, status: 400, code: "invalid_line", error: "Номер строки должен быть положительным целым числом." };
  }
  if (typeof checked !== "boolean") {
    return { ok: false, status: 400, code: "invalid_checked", error: "Поле checked должно быть boolean." };
  }
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256)) {
    return { ok: false, status: 400, code: "invalid_sha256", error: "Требуется валидный sha256 файла tasks.md." };
  }

  const relPath = `openspec/changes/${changeId}/tasks.md`;
  const resolved = await resolveContained(rootDir, relPath, { mustExist: true });
  if (!resolved.ok) {
    if (resolved.unsafe) return { ok: false, status: 403, code: "symlink_escape", error: "Симлинк выходит за пределы проекта." };
    if (resolved.missing) return { ok: false, status: 404, code: "not_found", error: "Файл tasks.md не найден." };
    return { ok: false, status: 500, code: resolved.error, error: "Не удалось открыть tasks.md." };
  }

  const readRes = await safeReadText(rootDir, relPath);
  if (!readRes.ok) {
    return { ok: false, status: readRes.tooLarge ? 413 : 422, code: readRes.error, error: describeReadFailure(readRes, relPath).message };
  }
  if (readRes.sha256 !== sha256.toLowerCase()) {
    return {
      ok: false,
      status: 409,
      conflict: true,
      code: "sha_mismatch",
      error: "Файл tasks.md был изменён на диске (вероятно, агентом). Обновите данные без перезаписи.",
      sha256: readRes.sha256,
      tasks: parseTasks(readRes.text),
    };
  }

  const eol = readRes.text.includes("\r\n") ? "\r\n" : "\n";
  const lines = readRes.text.split(/\r?\n/);
  if (line > lines.length) {
    return { ok: false, status: 400, code: "line_out_of_range", error: "Указанная строка не существует в tasks.md." };
  }
  const target = lines[line - 1];
  const m = target.match(CHECKBOX_RE);
  if (!m) {
    return { ok: false, status: 422, code: "not_a_checkbox", error: "На указанной строке нет чекбокса задачи." };
  }

  lines[line - 1] = `${m[1]}${checked ? "x" : " "}${m[3]}${m[4]}`;
  const nextText = lines.join(eol);
  const tmpPath = `${resolved.targetReal}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmpPath, nextText, { encoding: "utf8", mode: 0o644 });
    await fs.rename(tmpPath, resolved.targetReal);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    return { ok: false, status: 500, code: err?.code ?? "write_failed", error: "Не удалось сохранить tasks.md." };
  }

  const nextSha = sha256Hex(nextText);
  return {
    ok: true,
    sha256: nextSha,
    tasks: parseTasks(nextText),
    line,
    checked,
  };
}

function formatDateIso(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Atomically archives a completed, valid change into openspec/changes/archive/YYYY-MM-DD-<id>[suffix].
 */
export async function archiveChange(rootDir, changeId, { suffix = "", busy = false, today = null } = {}) {
  if (!isValidChangeId(changeId)) {
    return { ok: false, status: 400, code: "invalid_change_id", error: "Недопустимый идентификатор изменения." };
  }
  const cleanSuffix = typeof suffix === "string" ? suffix.trim() : "";
  if (!ARCHIVE_SUFFIX_RE.test(cleanSuffix)) {
    return { ok: false, status: 400, code: "invalid_suffix", error: "Недопустимый суффикс архива (ожидается например -2)." };
  }

  const srcRel = `openspec/changes/${changeId}`;
  const srcCheck = await resolveContained(rootDir, srcRel, { mustExist: true });
  if (!srcCheck.ok) {
    if (srcCheck.unsafe) return { ok: false, status: 403, code: "symlink_escape", error: "Симлинк выходит за пределы проекта." };
    return { ok: false, status: 404, code: "not_found", error: "Изменение не найдено." };
  }

  const val = await validateChange(rootDir, changeId, { archived: false });
  const drift = await computeGitDrift(rootDir, srcRel);
  const { archiveReady, archiveBlockers } = computeArchiveReadiness({ tasks: val.tasks, validation: val, drift, busy, archived: false });
  if (!archiveReady) {
    return {
      ok: false,
      status: 422,
      code: "archive_blocked",
      error: archiveBlockers[0]?.message ?? "Изменение не готово к архивации.",
      blockers: archiveBlockers,
    };
  }

  const archiveRootCheck = await resolveContained(rootDir, "openspec/changes/archive", { mustExist: false });
  if (!archiveRootCheck.ok) {
    return { ok: false, status: 403, code: "symlink_escape", error: "Папка archive указывает за пределы проекта." };
  }
  await fs.mkdir(archiveRootCheck.candidate, { recursive: true });
  const archiveReal = await fs.realpath(archiveRootCheck.candidate);
  if (!isInsideReal(srcCheck.rootReal, archiveReal)) {
    return { ok: false, status: 403, code: "symlink_escape", error: "Папка archive выходит за пределы проекта." };
  }

  const datePrefix = typeof today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : formatDateIso();
  const baseName = `${datePrefix}-${changeId}`;
  const targetName = `${baseName}${cleanSuffix}`;
  const targetPath = path.join(archiveReal, targetName);

  try {
    await fs.lstat(targetPath);
    // Collision: suggest next free suffix (-2, -3, ...)
    let nextNum = 2;
    while (nextNum <= 99) {
      const probe = path.join(archiveReal, `${baseName}-${nextNum}`);
      try {
        await fs.lstat(probe);
        nextNum += 1;
      } catch {
        break;
      }
    }
    return {
      ok: false,
      status: 409,
      conflict: true,
      code: "archive_exists",
      error: `Папка архива ${targetName} уже существует.`,
      targetName,
      suggestedSuffix: `-${nextNum}`,
    };
  } catch (err) {
    if (err?.code !== "ENOENT") {
      return { ok: false, status: 500, code: err?.code ?? "stat_failed", error: "Не удалось проверить папку архива." };
    }
  }

  try {
    await fs.rename(srcCheck.targetReal, targetPath);
  } catch (err) {
    return { ok: false, status: 500, code: err?.code ?? "rename_failed", error: `Не удалось перенести изменение в архив: ${err?.message ?? err}` };
  }

  return {
    ok: true,
    id: changeId,
    archivedName: targetName,
    archivedRelPath: `openspec/changes/archive/${targetName}`,
  };
}

const DEFAULT_CONFIG_YAML = `schema: spec-driven
context: |
  Project managed with OpenSpec Workbench in Teleharness.
rules:
  proposal:
    - Include an explicit "Out of Scope" / "Вне скоупа" section.
  specs:
    - Use SHALL/MUST requirements and GIVEN/WHEN/THEN scenarios.
`;

/**
 * Initializes minimal openspec/ directory structure without overwriting existing files.
 */
export async function initOpenspec(rootDir) {
  const rootCheck = await resolveContained(rootDir, ".", { mustExist: true });
  if (!rootCheck.ok) {
    return { ok: false, status: 404, code: "dir_not_found", error: "Папка проекта не найдена." };
  }
  const st = await fs.stat(rootCheck.targetReal);
  if (!st.isDirectory()) {
    return { ok: false, status: 400, code: "not_a_directory", error: "Указанный путь не является папкой." };
  }

  const dirs = ["openspec", "openspec/specs", "openspec/changes", "openspec/changes/archive"];
  const created = [];
  const existed = [];
  for (const rel of dirs) {
    const check = await resolveContained(rootDir, rel, { mustExist: false });
    if (!check.ok) {
      return { ok: false, status: 403, code: "symlink_escape", error: `Путь ${rel} выходит за пределы проекта.` };
    }
    if (check.missing) {
      await fs.mkdir(check.candidate, { recursive: true });
      created.push(rel);
    } else {
      existed.push(rel);
    }
  }

  const cfgCheck = await resolveContained(rootDir, "openspec/config.yaml", { mustExist: false });
  if (!cfgCheck.ok) {
    return { ok: false, status: 403, code: "symlink_escape", error: "config.yaml выходит за пределы проекта." };
  }
  try {
    await fs.writeFile(cfgCheck.candidate, DEFAULT_CONFIG_YAML, { encoding: "utf8", flag: "wx", mode: 0o644 });
    created.push("openspec/config.yaml");
  } catch (err) {
    if (err?.code === "EEXIST") existed.push("openspec/config.yaml");
    else return { ok: false, status: 500, code: err?.code ?? "write_failed", error: "Не удалось создать openspec/config.yaml." };
  }

  return { ok: true, created, existed };
}
