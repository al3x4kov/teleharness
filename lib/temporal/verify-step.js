// FEAT-22.1: portal executor for Temporal pipeline "verify" (Adversarial Verification Gate) steps.
// Runs clean-context cross-model verification on the target model step's diff / output + optional
// test command output + OpenSpec criteria, saves Markdown artifact and full JSON verdict outside
// Temporal history, and returns compact summary metadata to TeleharnessPipelineV1.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { renderTemplate, templateRefs } from "../../shared/temporal-template.js";
import { isCrossFamily } from "../../shared/verify-common.js";
import {
  VERIFY_LIMITS,
  formatVerifyMarkdown,
  listProjectOpenSpecChanges,
  loadOpenSpecCriteria,
} from "../verify.js";
import { slugOf } from "./definitions.js";
import { pipeEngineAllowed, runFolderName, workspaceOf } from "./workspace.js";

const execFileAsync = promisify(execFile);

const UNTRUSTED_GIT_FLAGS = [
  "-c", "protocol.ext.allow=never",
  "-c", "core.fsmonitor=false",
  "-c", "core.hooksPath=/dev/null",
];

function gitEnv() {
  return {
    PATH: process.env.PATH || "/usr/bin:/bin",
    HOME: process.env.HOME || "/tmp",
    LANG: "C.UTF-8",
    GIT_TERMINAL_PROMPT: "0",
  };
}

async function runGit(args, { cwd, untrusted = false, timeoutMs = 15000 }) {
  const finalArgs = untrusted ? [...UNTRUSTED_GIT_FLAGS, ...args] : args;
  const { stdout } = await execFileAsync("git", finalArgs, {
    cwd,
    env: gitEnv(),
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
  });
  return String(stdout ?? "");
}

// Stream stdout up to maxChars without throwing ERR_CHILD_PROCESS_STDIO_MAXBUFFER (BUG-469).
const MAX_DIFF_CHARS = VERIFY_LIMITS.diffMax ?? 60_000;

function runGitBounded(args, { cwd, untrusted = false, timeoutMs = 15000, maxChars = MAX_DIFF_CHARS }) {
  const finalArgs = untrusted ? [...UNTRUSTED_GIT_FLAGS, ...args] : args;
  return new Promise((resolve, reject) => {
    const child = spawn("git", finalArgs, {
      cwd,
      env: gitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let length = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let stderr = "";

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (truncated) return;
      if (length + chunk.length > maxChars) {
        const take = maxChars - length;
        if (take > 0) chunks.push(chunk.slice(0, take));
        length = maxChars;
        truncated = true;
        child.kill("SIGTERM");
        return;
      }
      chunks.push(chunk);
      length += chunk.length;
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 2048) stderr += chunk.slice(0, 2048 - stderr.length);
    });

    child.on("error", (err) => finish(err));
    child.on("close", (code) => {
      if (truncated) return finish(null, { output: chunks.join(""), truncated: true });
      if (timedOut) return finish(new Error(`git timed out after ${timeoutMs}ms`));
      if (code !== 0) return finish(new Error(stderr.trim() || `git exited with code ${code}`));
      return finish(null, { output: chunks.join(""), truncated: false });
    });
  });
}

async function formatUntrackedDiff(dir, relPath, budgetChars) {
  if (budgetChars <= 0) return { chunk: "", truncated: true };
  const fullPath = path.join(dir, relPath);
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
  const fh = await open(fullPath, flags).catch(() => null);
  if (!fh) return { chunk: "", truncated: false };

  let buf = Buffer.alloc(0);
  let fileTruncated = false;
  try {
    const st = await fh.stat().catch(() => null);
    if (!st || !st.isFile()) return { chunk: "", truncated: false };
    const readBytes = Math.min(st.size, Math.max(budgetChars + 1, 1024));
    fileTruncated = st.size > readBytes;
    if (readBytes > 0) {
      buf = Buffer.alloc(readBytes);
      const { bytesRead } = await fh.read(buf, 0, readBytes, 0);
      buf = buf.subarray(0, bytesRead);
    }
  } finally {
    await fh.close().catch(() => {});
  }

  const header = `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n`;
  if (buf.includes(0)) {
    const bin = `${header}Binary files /dev/null and b/${relPath} differ\n`;
    if (bin.length > budgetChars) return { chunk: bin.slice(0, budgetChars), truncated: true };
    return { chunk: bin, truncated: false };
  }

  const text = buf.toString("utf8");
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const body = lines.length
    ? `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`
    : `--- /dev/null\n+++ b/${relPath}\n`;
  const full = header + body;
  if (full.length > budgetChars) {
    return { chunk: full.slice(0, budgetChars), truncated: true };
  }
  return { chunk: full, truncated: fileTruncated };
}

export async function collectRunDiff({ dir, base = null, untrusted = false }) {
  if (!dir) return { diff: "", files: [], truncated: false };
  try {
    await runGit(["rev-parse", "--is-inside-work-tree"], { cwd: dir, untrusted, timeoutMs: 5000 });
  } catch {
    return { diff: "", files: [], truncated: false };
  }

  let diff = "";
  let namesRaw = "";
  let truncated = false;
  const maxChars = MAX_DIFF_CHARS;
  try {
    if (base) {
      // Worktree diff against base branch (includes both committed and uncommitted changes).
      const d = await runGitBounded(["diff", "--no-color", base], { cwd: dir, untrusted, maxChars });
      diff = d.output;
      truncated = d.truncated;
      const n = await runGitBounded(["diff", "--name-only", base], { cwd: dir, untrusted, maxChars: 256 * 1024 });
      namesRaw = n.output;
    } else {
      try {
        const d = await runGitBounded(["diff", "--no-color", "HEAD"], { cwd: dir, untrusted, maxChars });
        diff = d.output;
        truncated = d.truncated;
        const n = await runGitBounded(["diff", "--name-only", "HEAD"], { cwd: dir, untrusted, maxChars: 256 * 1024 });
        namesRaw = n.output;
      } catch {
        const staged = await runGitBounded(["diff", "--no-color", "--cached"], { cwd: dir, untrusted, maxChars }).catch(() => ({ output: "", truncated: false }));
        const rem = Math.max(0, maxChars - staged.output.length);
        const unstaged = staged.truncated
          ? { output: "", truncated: true }
          : await runGitBounded(["diff", "--no-color"], { cwd: dir, untrusted, maxChars: rem }).catch(() => ({ output: "", truncated: false }));
        diff = [staged.output, unstaged.output].filter(Boolean).join("\n");
        truncated = staged.truncated || unstaged.truncated;
        const sNames = await runGitBounded(["diff", "--name-only", "--cached"], { cwd: dir, untrusted, maxChars: 256 * 1024 }).catch(() => ({ output: "" }));
        const uNames = await runGitBounded(["diff", "--name-only"], { cwd: dir, untrusted, maxChars: 256 * 1024 }).catch(() => ({ output: "" }));
        namesRaw = [sNames.output, uNames.output].filter(Boolean).join("\n");
      }
    }
  } catch {
    diff = "";
    namesRaw = "";
    truncated = false;
  }

  // Include untracked non-ignored files in both files list and diff (BUG-469).
  let untrackedFiles = [];
  try {
    const u = await runGitBounded(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: dir, untrusted, maxChars: 256 * 1024 });
    untrackedFiles = u.output.split("\0").map((s) => s.trim()).filter(Boolean);
  } catch {
    untrackedFiles = [];
  }

  const trackedFiles = namesRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const files = [...new Set([...trackedFiles, ...untrackedFiles])].slice(0, 200);

  if (diff.length > maxChars) {
    diff = diff.slice(0, maxChars);
    truncated = true;
  }

  for (const relPath of untrackedFiles) {
    if (diff.length >= maxChars) {
      truncated = true;
      break;
    }
    const sep = diff && !diff.endsWith("\n") ? "\n" : "";
    const budget = maxChars - diff.length - sep.length;
    const res = await formatUntrackedDiff(dir, relPath, budget);
    if (res.chunk) diff += sep + res.chunk;
    if (res.truncated) {
      truncated = true;
      break;
    }
  }

  if (diff.length > maxChars) {
    diff = diff.slice(0, maxChars);
    truncated = true;
  }
  return { diff, files, truncated };
}

export async function readVerifyDetails(workspace, folder, stepIds = []) {
  if (!workspace || !folder || !Array.isArray(stepIds) || !stepIds.length) return {};
  const dir = path.join(workspace, "runs", folder);
  const out = {};
  for (const id of stepIds) {
    if (typeof id !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id)) continue;
    try {
      const raw = await readFile(path.join(dir, `verify-${id}.json`), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out[id] = parsed;
      }
    } catch {
      // Step not yet verified or file absent.
    }
  }
  return out;
}

export function createVerifyStepRunner({
  db = null,
  verifier,
  results,
  artifactDirectory,
  dirAllowed,
  engineAllowed,
  worktreeOf = null,
  collectDiff = collectRunDiff,
  now = Date.now,
} = {}) {
  if (db) {
    db.exec(`CREATE TABLE IF NOT EXISTS verify_runs(
      workflow_id TEXT NOT NULL,
      step TEXT NOT NULL,
      state TEXT NOT NULL,
      receipt TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(workflow_id, step)
    )`);
  }
  const upsertVerifyRun = db
    ? db.prepare(
        "INSERT INTO verify_runs(workflow_id, step, state, receipt, updated_at) VALUES(?,?,?,?,?) " +
          "ON CONFLICT(workflow_id, step) DO UPDATE SET state=excluded.state, receipt=excluded.receipt, updated_at=excluded.updated_at",
      )
    : null;

  async function saveArtifactText(text) {
    const receipt = randomUUID();
    await mkdir(artifactDirectory, { recursive: true, mode: 0o700 });
    await writeFile(path.join(artifactDirectory, receipt), text, { encoding: "utf8", mode: 0o600 });
    return receipt;
  }

  async function runStep({ user, workflowId, stepId, definition, record, step, inputs = {}, signal }) {
    if (!verifier) {
      return { state: "failed", error: "Сервис верификации не подключён", nonRetryable: true };
    }
    if (!dirAllowed(user, definition.directory)) {
      return { state: "failed", error: "Нет доступа к каталогу проекта", nonRetryable: true };
    }
    if (!pipeEngineAllowed(engineAllowed, user, step.engine)) {
      return { state: "failed", error: "Движок верификатора недоступен вашей роли", nonRetryable: true };
    }

    const authorStep = (definition.steps ?? []).find((s) => s.id === step.targetStep) ?? null;
    const authorEngine = authorStep?.engine ?? null;
    if (authorEngine && !isCrossFamily(authorEngine, step.engine) && step.allowSameFamily !== true) {
      return {
        state: "failed",
        error: "Верификатор и автор относятся к одному семейству моделей",
        nonRetryable: true,
      };
    }

    // 1. Resolve working directory (prefer run worktree if one was created).
    const wt = typeof worktreeOf === "function" ? worktreeOf(workflowId) : null;
    const effectiveDir = wt?.path && wt.state !== "orphaned" ? wt.path : definition.directory;
    const base = wt?.base ?? null;
    const admin = user?.role === "admin";

    // 2. Collect git diff + author step output + optional test command output.
    const diffInfo = await collectDiff({ dir: effectiveDir, base, untrusted: !admin });
    let authorOutput = "";
    if (step.targetStep && results) {
      try {
        authorOutput = await results.read(workflowId, step.targetStep);
      } catch {
        authorOutput = "";
      }
    }
    let testOutput = "";
    if (step.testStep && results) {
      try {
        testOutput = await results.read(workflowId, step.testStep);
      } catch {
        testOutput = "";
      }
    }

    // 3. Load OpenSpec criteria (explicit change or single active change auto-detection).
    let openspecChange = step.openspecChange || null;
    let specText = "";
    try {
      if (!openspecChange) {
        const changes = await listProjectOpenSpecChanges(effectiveDir);
        if (changes.length === 1) openspecChange = changes[0].id;
      }
      if (openspecChange) {
        const loaded = await loadOpenSpecCriteria(effectiveDir, openspecChange);
        if (loaded?.ok && loaded.text) specText = loaded.text;
      }
    } catch {
      specText = "";
    }

    // 4. Render custom criteria template with {{input.*}} and {{steps.*}}.
    let criteria = "";
    if (typeof step.criteria === "string" && step.criteria.trim()) {
      const answers = {};
      for (const ref of templateRefs(step.criteria)) {
        if (ref.kind === "steps" && results && !(ref.name in answers)) {
          try {
            answers[ref.name] = await results.read(workflowId, ref.name);
          } catch {
            answers[ref.name] = "";
          }
        }
      }
      criteria = renderTemplate(step.criteria, { inputs, steps: answers });
    }

    const timeoutMs = Number.isSafeInteger(step.timeoutSeconds)
      ? step.timeoutSeconds * 1000
      : VERIFY_LIMITS.defaultTimeoutMs;

    let verdict;
    try {
      verdict = await verifier.run({
        user,
        admin,
        sid: null,
        authorEngine,
        engine: step.engine,
        model: step.model,
        diff: diffInfo.diff,
        files: diffInfo.files,
        specText,
        testOutput,
        criteria,
        authorOutput,
        openspecChange,
        truncated: diffInfo.truncated,
        lang: "ru",
        timeoutMs,
        signal,
        allowEngineCheckOverride: true, // pipeEngineAllowed already verified above
      });
    } catch (err) {
      if (signal?.aborted) {
        return { state: "failed", error: "Верификация отменена", nonRetryable: true };
      }
      if (err?.failureKind === "limit" || err?.status === 429) {
        return { state: "quota_wait", reason: err?.code || "quota_wait" };
      }
      const nonRetryable = Boolean(err?.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429);
      return {
        state: "failed",
        error: String(err?.message || "Ошибка верификации").slice(0, 400),
        nonRetryable,
      };
    }

    // 5. Persist Markdown artifact (for results endpoint + downstream {{steps.<id>}}) and full JSON in run folder.
    const md = formatVerifyMarkdown(verdict);
    if (artifactDirectory && results) {
      const receipt = await saveArtifactText(md);
      if (typeof results.rememberReplace === "function") {
        results.rememberReplace(workflowId, stepId, receipt);
      } else {
        results.remember(workflowId, stepId, receipt);
      }
      upsertVerifyRun?.run(workflowId, stepId, "done", receipt, now());
    }

    if (record) {
      try {
        const workspace = workspaceOf(definition.directory, slugOf(record));
        const folder = results?.runFolder?.(workflowId, () => runFolderName(workflowId)) ?? runFolderName(workflowId);
        const runDir = path.join(workspace, "runs", folder);
        await mkdir(runDir, { recursive: true });
        await writeFile(
          path.join(runDir, `verify-${stepId}.json`),
          JSON.stringify({ ...verdict, stepId, workflowId, savedAt: new Date(now()).toISOString() }, null, 2),
          { encoding: "utf8", mode: 0o600 },
        );
      } catch {
        // Best-effort run-folder persistence; artifact markdown is already saved.
      }
    }

    return {
      state: "done",
      verdict: verdict.verdict,
      summary: String(verdict.summary || "").slice(0, 300),
      blockers: verdict.counts?.blockers ?? 0,
      warnings: verdict.counts?.warnings ?? 0,
      info: verdict.counts?.info ?? 0,
      proven: verdict.counts?.proven ?? 0,
      unproven: verdict.counts?.unproven ?? 0,
      disputed: verdict.counts?.disputed ?? 0,
      engine: verdict.verifierEngine,
      model: verdict.verifierModel,
      authorEngine: verdict.authorEngine,
      crossFamily: Boolean(verdict.crossFamily),
      parseFallback: Boolean(verdict.parseFallback),
      openspecChange: verdict.openspecChange || null,
      durationMs: verdict.durationMs ?? 0,
    };
  }

  return { runStep };
}
