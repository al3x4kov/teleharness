// FEAT-21.1: Optional Beads (.beads/) read-only connector via `bd --json` CLI.
// Never writes directly to Beads SQL/Dolt internals; degrades gracefully when `bd` is absent.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { resolveContained } from "./openspec.js";

const execFileAsync = promisify(execFile);

export const BEADS_TIMEOUT_MS = 5000;
export const BEADS_VERSION_TIMEOUT_MS = 2000;
export const BEADS_MAX_BUFFER = 2 * 1024 * 1024; // 2 MB
export const BEADS_INSTALL_HINT = "brew install beads  # или go install github.com/steveyegge/beads/cmd/bd@latest";

function clipStderr(raw, max = 600) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function emptySummary() {
  return { ready: 0, blocked: 0, inProgress: 0, closed: 0, total: 0 };
}

function normalizeIssue(raw, readySet) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? raw.issue_id ?? raw.key ?? "").trim();
  if (!id) return null;
  const title = String(raw.title ?? raw.summary ?? raw.name ?? id).trim();
  const status = String(raw.status ?? raw.state ?? "open").toLowerCase().trim();
  const priority = raw.priority ?? raw.prio ?? null;
  const type = raw.issue_type ?? raw.type ?? null;
  const labels = Array.isArray(raw.labels) ? raw.labels.map(String) : [];

  const depsRaw = raw.blocked_by ?? raw.blockedBy ?? raw.depends_on ?? raw.dependencies ?? [];
  const blockedBy = [];
  if (Array.isArray(depsRaw)) {
    for (const d of depsRaw) {
      if (typeof d === "string" && d.trim()) blockedBy.push(d.trim());
      else if (d && typeof d === "object") {
        const depId = d.id ?? d.depends_on_id ?? d.target ?? d.issue_id;
        const depType = String(d.type ?? d.kind ?? "blocks").toLowerCase();
        if (depId && (depType === "blocks" || depType === "blocked_by" || depType === "depends_on" || !d.type)) {
          blockedBy.push(String(depId));
        }
      }
    }
  }

  return {
    id,
    title,
    description: typeof raw.description === "string" ? raw.description.slice(0, 600) : "",
    status,
    priority,
    type,
    labels,
    blockedBy,
    isReady: readySet.has(id),
    updatedAt: raw.updated_at ?? raw.updatedAt ?? null,
  };
}

function parseJsonPayload(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.issues)) return parsed.issues;
  if (parsed && Array.isArray(parsed.items)) return parsed.items;
  return [];
}

/**
 * Checks whether .beads/ exists in rootDir and whether `bd` CLI is available in PATH.
 */
export async function inspectBeads(rootDir, { bdBin = "bd", versionTimeoutMs = BEADS_VERSION_TIMEOUT_MS } = {}) {
  let hasBeadsDir = false;
  try {
    const check = await resolveContained(rootDir, ".beads", { mustExist: true });
    if (check.ok) {
      const st = await fs.stat(check.targetReal);
      hasBeadsDir = st.isDirectory();
    }
  } catch {
    hasBeadsDir = false;
  }

  let cliAvailable = false;
  let version = null;
  try {
    const { stdout } = await execFileAsync(bdBin, ["--version"], {
      timeout: versionTimeoutMs,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    cliAvailable = true;
    version = String(stdout ?? "").trim().split(/\r?\n/)[0] || "installed";
  } catch (err) {
    if (err?.code === "ENOENT") {
      cliAvailable = false;
    } else {
      // Binary exists but --version returned non-zero; treat as present and surface real error in listBeads
      cliAvailable = true;
    }
  }

  return {
    hasBeadsDir,
    cliAvailable,
    version,
    installHint: BEADS_INSTALL_HINT,
  };
}

/**
 * Reads Beads issue graph via `bd list --json` and `bd ready --json`.
 * Returns a structured payload in all failure cases (missing CLI, timeout, invalid JSON).
 */
export async function listBeads(
  rootDir,
  { bdBin = "bd", timeoutMs = BEADS_TIMEOUT_MS, maxBuffer = BEADS_MAX_BUFFER } = {},
) {
  let hasBeadsDir = false;
  try {
    const check = await resolveContained(rootDir, ".beads", { mustExist: true });
    if (check.ok) {
      const st = await fs.stat(check.targetReal);
      hasBeadsDir = st.isDirectory();
    }
  } catch {
    hasBeadsDir = false;
  }

  const base = {
    directory: rootDir,
    hasBeadsDir,
    cliAvailable: null,
    installHint: BEADS_INSTALL_HINT,
    ready: [],
    blocked: [],
    inProgress: [],
    closed: [],
    summary: emptySummary(),
    error: null,
  };

  if (!hasBeadsDir) return base;

  const runBd = async (args) => {
    return execFileAsync(bdBin, args, {
      cwd: rootDir,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
    });
  };

  let listOut;
  try {
    const res = await runBd(["list", "--json"]);
    listOut = res.stdout;
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { ...base, cliAvailable: false };
    }
    const isTimeout = Boolean(err?.killed || err?.code === "ETIMEDOUT" || err?.signal === "SIGTERM");
    return {
      ...base,
      cliAvailable: true,
      error: {
        code: isTimeout ? "timeout" : "exec_failed",
        message: isTimeout
          ? `Команда bd list --json превысила таймаут (${Math.round(timeoutMs / 1000)} с).`
          : `Ошибка запуска bd list --json (код ${err?.code ?? "err"}).`,
        stderr: clipStderr(err?.stderr || err?.message),
      },
    };
  }

  let readyOut = "[]";
  try {
    const res = await runBd(["ready", "--json"]);
    readyOut = res.stdout;
  } catch {
    // Fallback: compute ready from list output when `bd ready` fails
    readyOut = "[]";
  }

  let listItems;
  let readyItems;
  try {
    listItems = parseJsonPayload(listOut);
  } catch (err) {
    return {
      ...base,
      cliAvailable: true,
      error: {
        code: "invalid_json",
        message: "bd list --json вернул невалидный JSON.",
        stderr: clipStderr(err?.message),
      },
    };
  }
  try {
    readyItems = parseJsonPayload(readyOut);
  } catch {
    readyItems = [];
  }

  const readySet = new Set(
    readyItems
      .map((x) => String(x?.id ?? x?.issue_id ?? x?.key ?? "").trim())
      .filter(Boolean),
  );

  const normalized = listItems.map((x) => normalizeIssue(x, readySet)).filter(Boolean);
  const openIds = new Set(
    normalized.filter((x) => !["closed", "done", "resolved"].includes(x.status)).map((x) => x.id),
  );

  const ready = [];
  const blocked = [];
  const inProgress = [];
  const closed = [];

  for (const it of normalized) {
    if (["closed", "done", "resolved"].includes(it.status)) {
      closed.push(it);
      continue;
    }
    if (["in_progress", "in-progress", "working", "claimed"].includes(it.status)) {
      inProgress.push(it);
      continue;
    }
    const activeBlockers = it.blockedBy.filter((b) => openIds.has(b));
    if (it.status === "blocked" || activeBlockers.length > 0) {
      blocked.push({ ...it, activeBlockers });
      continue;
    }
    if (it.isReady || readySet.size === 0) {
      ready.push(it);
    } else {
      blocked.push({ ...it, activeBlockers });
    }
  }

  return {
    ...base,
    cliAvailable: true,
    ready,
    blocked,
    inProgress,
    closed,
    summary: {
      ready: ready.length,
      blocked: blocked.length,
      inProgress: inProgress.length,
      closed: closed.length,
      total: normalized.length,
    },
  };
}
