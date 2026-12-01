// FEAT-22.1: portal executor for Temporal pipeline "verify" (Adversarial Verification Gate) steps.
// Runs clean-context cross-model verification on the target model step's diff / output + optional
// test command output + OpenSpec criteria, saves Markdown artifact and full JSON verdict outside
// Temporal history, and returns compact summary metadata to TeleharnessPipelineV1.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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

async function runGit(args, { cwd, untrusted = false, timeoutMs = 15000 }) {
  const finalArgs = untrusted ? [...UNTRUSTED_GIT_FLAGS, ...args] : args;
  const { stdout } = await execFileAsync("git", finalArgs, {
    cwd,
    env: {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: process.env.HOME || "/tmp",
      LANG: "C.UTF-8",
      GIT_TERMINAL_PROMPT: "0",
    },
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
  });
  return String(stdout ?? "");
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
  try {
    if (base) {
      // Worktree diff against base branch (includes both committed and uncommitted changes).
      diff = await runGit(["diff", "--no-color", base], { cwd: dir, untrusted });
      namesRaw = await runGit(["diff", "--name-only", base], { cwd: dir, untrusted });
    } else {
      try {
        diff = await runGit(["diff", "--no-color", "HEAD"], { cwd: dir, untrusted });
        namesRaw = await runGit(["diff", "--name-only", "HEAD"], { cwd: dir, untrusted });
      } catch {
        const staged = await runGit(["diff", "--no-color", "--cached"], { cwd: dir, untrusted }).catch(() => "");
        const unstaged = await runGit(["diff", "--no-color"], { cwd: dir, untrusted }).catch(() => "");
        diff = [staged, unstaged].filter(Boolean).join("\n");
        const sNames = await runGit(["diff", "--name-only", "--cached"], { cwd: dir, untrusted }).catch(() => "");
        const uNames = await runGit(["diff", "--name-only"], { cwd: dir, untrusted }).catch(() => "");
        namesRaw = [sNames, uNames].filter(Boolean).join("\n");
      }
    }
  } catch {
    diff = "";
    namesRaw = "";
  }

  const files = [...new Set(namesRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))].slice(0, 200);
  let truncated = false;
  if (diff.length > VERIFY_LIMITS.maxDiffChars) {
    diff = diff.slice(0, VERIFY_LIMITS.maxDiffChars);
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
