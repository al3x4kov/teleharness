// FEAT-19.43: Portal-side durable supervisor service («агент-доводчик») for Temporal pipelines.
// Handles inspect, heal (agent chat turn + automatic resume), mark, notifications and stop.
import { createHash } from "node:crypto";
import path from "node:path";
import { rm } from "node:fs/promises";
import { DefinitionError, slugOf } from "./definitions.js";
import { workspaceOf, runFolderName, pipeEngineAllowed } from "./workspace.js";
import { buildResumePlan } from "./resume-plan.js";
import { cleanInputs } from "./inputs.js";
import { listRunFiles } from "./run-files.js";
import { redactSecrets } from "../redact-secrets.js";

const WORKFLOW_ID_RE = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|teleharness-scheduled-[a-f0-9-]{36}-[0-9T:.Z-]{20,40})$/;
const STEP_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export function deterministicUuid(seed) {
  const hex = createHash("sha256").update(String(seed)).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function cleanSummary(text, maxLen = 400) {
  const safe = redactSecrets(String(text ?? "").replace(/\s+/g, " ").trim());
  if (!safe) return "";
  return safe.length > maxLen ? safe.slice(0, maxLen - 1) + "…" : safe;
}

export function parseSupervisorDirectives(text) {
  const raw = String(text ?? "");
  let action = null;
  let resumeFromStep = "auto";
  let summary = "";

  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line.replace(/[*`]/g, "").trim();
    const act = cleaned.match(/^SUPERVISOR_ACTION\s*:\s*(RESUME|ESCALATE|DONE)\b/i);
    if (act) action = act[1].toLowerCase();
    const step = cleaned.match(/^RESUME_FROM_STEP\s*:\s*([a-zA-Z0-9_-]+)/i);
    if (step) {
      const val = step[1].trim();
      resumeFromStep = val.toLowerCase() === "auto" ? "auto" : val;
    }
    const sum = cleaned.match(/^SUPERVISOR_SUMMARY\s*:\s*(.+)$/i);
    if (sum) summary = sum[1].trim();
  }

  if (!summary) {
    const paragraphs = raw
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p && !/^SUPERVISOR_(?:ACTION|SUMMARY)|^RESUME_FROM_STEP/i.test(p.replace(/[*`]/g, "").trim()));
    summary = paragraphs.at(-1) ?? raw.trim();
  }

  return {
    action: action ?? "resume",
    resumeFromStep,
    summary: cleanSummary(summary, 400),
  };
}

export function detectFailedStepId(definition, detail, stepError = null) {
  const steps = definition?.steps ?? [];
  const stepIds = new Set(steps.map((s) => s.id));
  if (stepError?.stepId && stepIds.has(stepError.stepId)) return stepError.stepId;
  const stMap = detail?.state?.steps ?? {};
  for (const s of steps) {
    if (["running", "rejected", "quota_wait", "slot_wait", "github_wait"].includes(stMap[s.id])) {
      return s.id;
    }
  }
  try {
    const plan = buildResumePlan({
      sourceDefinition: definition,
      targetDefinition: definition,
      sourceState: detail?.state ?? null,
    });
    return plan.defaultFromStepId ?? steps[0]?.id ?? null;
  } catch {
    return steps[0]?.id ?? null;
  }
}

export function buildSupervisorPrompt({
  pipeName,
  directory,
  runFolder,
  workflowId,
  rootWorkflowId,
  attempt,
  maxAttempts,
  status,
  failedStepId,
  stepError,
  steps,
  stepStates,
  stepOutputs,
  commandMeta,
  files,
  previousAttempts,
  customInstruction,
}) {
  const lines = [
    `Ты — агент-супервизор («доводчик») Temporal-пайпа «${pipeName}».`,
    `Попытка лечения: ${attempt} из ${maxAttempts}.`,
    `Текущий упавший запуск: ${workflowId} (корневой запуск: ${rootWorkflowId}, статус Temporal: ${status}).`,
    `Папка проекта: ${directory}.`,
    runFolder ? `Папка запуска (относительно рабочей папки пайпа): ${runFolder}.` : "",
    failedStepId ? `Вероятный шаг сбоя: ${failedStepId}.` : "",
  ].filter(Boolean);

  if (stepError) {
    lines.push("", "## Ошибка шага (stepError)", "```json", JSON.stringify(stepError, null, 2), "```");
  }

  lines.push("", "## Состояние шагов пайпа");
  for (const s of steps ?? []) {
    const st = stepStates?.[s.id] ?? "unknown";
    const meta = commandMeta?.[s.id];
    const metaText = meta
      ? ` (cmd=${meta.commandId ?? s.command ?? "?"}, exit=${meta.exitCode ?? "?"}, state=${meta.state ?? "?"})`
      : "";
    lines.push(`- ${s.id} (${s.type}, «${s.name || s.id}»): ${st}${metaText}`);
    if (meta?.stderrTail) {
      lines.push(`  stderr: ${String(meta.stderrTail).slice(0, 800)}`);
    }
  }

  if (files?.length) {
    lines.push("", "## Файлы в папке запуска");
    for (const f of files.slice(0, 30)) {
      lines.push(`- ${typeof f === "string" ? f : f.path || f.name}`);
    }
  }

  if (stepOutputs && Object.keys(stepOutputs).length) {
    lines.push("", "## Ответы выполненных шагов (фрагменты)");
    for (const [id, out] of Object.entries(stepOutputs)) {
      lines.push(`### Шаг ${id}`, "```", String(out).slice(0, 3000), "```");
    }
  }

  if (previousAttempts?.length) {
    lines.push("", "## Предыдущие попытки доводчика");
    for (const prev of previousAttempts) {
      lines.push(
        `- Попытка ${prev.attempt}: target=${prev.targetWorkflowId}, action=${prev.action ?? "?"}, status=${prev.status}, summary=${prev.summary ?? "—"}`,
      );
    }
  }

  if (customInstruction && customInstruction.trim()) {
    lines.push("", "## Дополнительные указания владельца пайпа", customInstruction.trim());
  }

  lines.push(
    "",
    "## Задача и строгие правила безопасности",
    "1. Диагностируй точную причину падения пайпа (изучи файлы в папке запуска, логи, код/тесты, состояние git/окружения).",
    "2. Если причину можно безопасно и надёжно исправить — исправь её и проверь исправление локально.",
    "3. НИКОГДА не печатай в ответы или файлы секреты, токены, ключи или пароли.",
    "4. НИКОГДА не перезапускай напрямую боевые сервисы портала (`systemctl restart teleharness-web`, `teleharness-opencode`).",
    "5. Если обнаружена реальная утечка секрета, аварийный откат прода (`ROLLBACK`), потеря прав/доступа или неразрешимая проблема, требующая решения человека — НЕ продолжай пайп, верни `SUPERVISOR_ACTION: ESCALATE` с ясным описанием причины.",
    "6. Если исправление готово и пайп нужно перезапустить с упавшего (или выбранного) шага — верни `SUPERVISOR_ACTION: RESUME`. Если цель пайпа уже полностью выполнена и повторный запуск шагов не требуется — верни `SUPERVISOR_ACTION: DONE`.",
    "",
    "## Обязательный формат в конце ответа",
    "SUPERVISOR_ACTION: RESUME | ESCALATE | DONE",
    "RESUME_FROM_STEP: <stepId или auto>",
    "SUPERVISOR_SUMMARY: <1–3 коротких предложения по-русски без секретов>",
  );

  return lines.join("\n");
}

function parseJsonSafe(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function supervisorService({
  db,
  store,
  getUser,
  dirAllowed,
  engineAllowed,
  lookupStart,
  describeRun,
  resumePipeline,
  signalWorkflow,
  cancelWorkflow,
  results,
  adapters,
  chatSteps,
  commandMeta = null,
  ensureDir = null,
  notify = null,
  now = Date.now,
}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS supervisor_runs (
      root_workflow_id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      definition_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      supervisor_workflow_id TEXT NOT NULL,
      status TEXT NOT NULL,
      active_workflow_id TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      last_summary TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS supervisor_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      root_workflow_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      target_workflow_id TEXT NOT NULL,
      failed_step_id TEXT,
      session_id TEXT,
      action TEXT,
      status TEXT NOT NULL,
      summary TEXT,
      next_workflow_id TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_sup_attempts_root ON supervisor_attempts(root_workflow_id, attempt);
    CREATE INDEX IF NOT EXISTS idx_sup_attempts_target ON supervisor_attempts(target_workflow_id);
    CREATE INDEX IF NOT EXISTS idx_sup_attempts_next ON supervisor_attempts(next_workflow_id);
  `);

  function ensureValidWorkflowId(id) {
    if (typeof id !== "string" || !WORKFLOW_ID_RE.test(id)) {
      throw new DefinitionError(400, "Некорректный идентификатор запуска");
    }
  }

  function resolveRootWorkflowId(workflowId) {
    const direct = db.prepare("SELECT root_workflow_id FROM supervisor_runs WHERE root_workflow_id=?").get(workflowId);
    if (direct) return direct.root_workflow_id;
    const byActive = db.prepare("SELECT root_workflow_id FROM supervisor_runs WHERE active_workflow_id=?").get(workflowId);
    if (byActive) return byActive.root_workflow_id;
    const byAttempt = db
      .prepare("SELECT root_workflow_id FROM supervisor_attempts WHERE target_workflow_id=? OR next_workflow_id=? ORDER BY id DESC LIMIT 1")
      .get(workflowId, workflowId);
    if (byAttempt) return byAttempt.root_workflow_id;
    const startRow = lookupStart?.(workflowId);
    if (startRow?.rootWorkflowId) return startRow.rootWorkflowId;
    return null;
  }

  function upsertRun({ rootWorkflowId, owner, definitionId, version, status, activeWorkflowId, attempt, maxAttempts, lastSummary = undefined }) {
    const ts = now();
    const existing = db.prepare("SELECT * FROM supervisor_runs WHERE root_workflow_id=?").get(rootWorkflowId);
    if (!existing) {
      db.prepare(
        `INSERT INTO supervisor_runs(
          root_workflow_id, owner, definition_id, version, supervisor_workflow_id,
          status, active_workflow_id, attempt, max_attempts, last_summary, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        rootWorkflowId,
        owner,
        definitionId,
        version,
        `sup-${rootWorkflowId}`,
        status,
        activeWorkflowId,
        attempt ?? 0,
        maxAttempts ?? 3,
        lastSummary ?? null,
        ts,
        ts,
      );
      return;
    }
    const nextSummary = lastSummary === undefined ? existing.last_summary : lastSummary;
    db.prepare(
      `UPDATE supervisor_runs
       SET status=?, active_workflow_id=?, attempt=?, max_attempts=?, last_summary=?, updated_at=?
       WHERE root_workflow_id=?`,
    ).run(
      status ?? existing.status,
      activeWorkflowId ?? existing.active_workflow_id,
      Number.isSafeInteger(attempt) ? attempt : existing.attempt,
      Number.isSafeInteger(maxAttempts) ? maxAttempts : existing.max_attempts,
      nextSummary,
      ts,
      rootWorkflowId,
    );
  }

  async function loadRunContext(rootWorkflowId, workflowId) {
    ensureValidWorkflowId(rootWorkflowId);
    ensureValidWorkflowId(workflowId);
    const row = lookupStart(workflowId);
    const rootRow = workflowId === rootWorkflowId ? row : lookupStart(rootWorkflowId);
    if (!row || !rootRow) throw new DefinitionError(404, "Запуск не найден");
    if (row.owner !== rootRow.owner) throw new DefinitionError(403, "Запуск принадлежит другому пользователю");
    const user = await getUser(row.owner);
    if (!user || user.disabled || user.id !== row.owner) throw new DefinitionError(403, "Доступ пользователя отозван");
    const record = store.get(user.id, row.definitionId, { deleted: true });
    const versionObj = record?.versions?.find((v) => v.version === row.version);
    const definition = versionObj?.definition;
    if (!definition) throw new DefinitionError(404, "Версия пайпа не найдена");
    if (!dirAllowed(user, definition.directory)) throw new DefinitionError(403, "Доступ к проекту отозван");
    return { row, rootRow, user, record, definition };
  }

  async function inspectRun({ rootWorkflowId, workflowId, attempt = 0, maxAttempts = 3 }) {
    const { row, definition } = await loadRunContext(rootWorkflowId, workflowId);
    const detail = await describeRun(workflowId);
    const stepsState = detail?.state?.steps ?? {};
    const rejected = Object.values(stepsState).includes("rejected");
    const stepError = parseJsonSafe(row.stepError);
    const failedStepId = ["FAILED", "TIMED_OUT"].includes(detail.status)
      ? detectFailedStepId(definition, detail, stepError)
      : null;

    const existing = db.prepare("SELECT status FROM supervisor_runs WHERE root_workflow_id=?").get(rootWorkflowId);
    const status = existing?.status && ["completed", "escalated", "stopped"].includes(existing.status)
      ? existing.status
      : "watching";
    upsertRun({
      rootWorkflowId,
      owner: row.owner,
      definitionId: row.definitionId,
      version: row.version,
      status,
      activeWorkflowId: workflowId,
      attempt,
      maxAttempts: definition.supervisor?.maxAttempts ?? maxAttempts,
    });

    return {
      status: detail.status,
      rejected,
      failedStepId,
      activeWorkflowId: workflowId,
    };
  }

  async function healRun({ rootWorkflowId, workflowId, attempt, maxAttempts, signal }) {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > 5) {
      throw new DefinitionError(400, "Некорректный номер попытки доводчика");
    }
    const { row, user, record, definition } = await loadRunContext(rootWorkflowId, workflowId);
    const sup = definition.supervisor;
    if (!sup?.enabled) throw new DefinitionError(422, "Агент-доводчик отключён в версии пайпа");
    if (!pipeEngineAllowed(engineAllowed, user, sup.engine)) {
      throw new DefinitionError(403, "Движок доводчика недоступен");
    }
    const tenantCodex = sup.engine === "codex" && user.role !== "admin";
    const adapter = tenantCodex ? adapters?.codexText : adapters?.[sup.engine];
    if (!adapter || !adapter.models?.includes(sup.model)) {
      throw new DefinitionError(503, "Модель доводчика сейчас недоступна");
    }
    if (!chatSteps) {
      throw new DefinitionError(503, "Агентские чаты для доводчика не подключены");
    }

    // Идемпотентность: если попытка (rootWorkflowId, attempt) уже завершена — вернуть её итог.
    const existingAttempt = db
      .prepare("SELECT * FROM supervisor_attempts WHERE root_workflow_id=? AND attempt=? ORDER BY id DESC LIMIT 1")
      .get(rootWorkflowId, attempt);
    if (existingAttempt && existingAttempt.status !== "running") {
      if (existingAttempt.action === "resume" && existingAttempt.next_workflow_id) {
        return {
          action: "resume",
          nextWorkflowId: existingAttempt.next_workflow_id,
          fromStepId: existingAttempt.failed_step_id,
          summary: existingAttempt.summary ?? "",
          sessionId: existingAttempt.session_id ?? null,
        };
      }
      if (existingAttempt.action === "done" || existingAttempt.action === "escalate") {
        return {
          action: existingAttempt.action,
          summary: existingAttempt.summary ?? "",
          sessionId: existingAttempt.session_id ?? null,
        };
      }
    }

    const detail = await describeRun(workflowId);
    const stepError = parseJsonSafe(row.stepError);
    const failedStepId = detectFailedStepId(definition, detail, stepError);
    const workspace = workspaceOf(definition.directory, slugOf(record));
    const folder = results?.runFolder?.(workflowId, () => runFolderName(workflowId)) ?? runFolderName(workflowId);
    const runFolder = path.join("runs", folder);
    try {
      ensureDir?.(path.join(workspace, runFolder));
    } catch {}

    const stepOutputs = {};
    let totalBudget = 16000;
    for (const s of definition.steps ?? []) {
      if (totalBudget <= 0) break;
      try {
        const text = await results?.read?.(workflowId, s.id);
        if (text) {
          const piece = redactSecrets(String(text)).slice(0, Math.min(3000, totalBudget));
          stepOutputs[s.id] = piece;
          totalBudget -= piece.length;
        }
      } catch {}
    }

    const files = listRunFiles(workspace, runFolder);
    const prevRows = db
      .prepare(
        "SELECT attempt, target_workflow_id AS targetWorkflowId, action, status, summary FROM supervisor_attempts WHERE root_workflow_id=? AND attempt<? ORDER BY attempt ASC",
      )
      .all(rootWorkflowId, attempt);

    const prompt = buildSupervisorPrompt({
      pipeName: definition.name,
      directory: definition.directory,
      runFolder,
      workflowId,
      rootWorkflowId,
      attempt,
      maxAttempts: sup.maxAttempts ?? maxAttempts,
      status: detail.status,
      failedStepId,
      stepError,
      steps: definition.steps,
      stepStates: detail?.state?.steps ?? {},
      stepOutputs,
      commandMeta: commandMeta?.(workflowId) ?? {},
      files,
      previousAttempts: prevRows,
      customInstruction: sup.instruction ?? "",
    });

    const startedAt = now();
    upsertRun({
      rootWorkflowId,
      owner: row.owner,
      definitionId: row.definitionId,
      version: row.version,
      status: "healing",
      activeWorkflowId: workflowId,
      attempt,
      maxAttempts: sup.maxAttempts ?? maxAttempts,
    });

    const insertRes = db
      .prepare(
        `INSERT INTO supervisor_attempts(
          root_workflow_id, attempt, target_workflow_id, failed_step_id, status, created_at
        ) VALUES(?,?,?,?,?,?)`,
      )
      .run(rootWorkflowId, attempt, workflowId, failedStepId, "running", startedAt);
    const attemptId = Number(insertRes.lastInsertRowid);

    const title = `🛡 Доводчик · ${definition.name} (${attempt}/${sup.maxAttempts ?? maxAttempts})`;
    const timeoutMs = Math.min(Math.max(sup.timeoutSeconds ?? 1800, 60), 2400) * 1000;
    let sessionId = null;

    let turnOut;
    try {
      turnOut = await chatSteps.run({
        user,
        engine: sup.engine,
        model: sup.model,
        directory: workspace,
        project: definition.directory,
        runFolder,
        title,
        instruction: prompt,
        timeoutMs,
        signal,
        workflowId,
        pipeName: definition.name,
        stepId: `supervisor-${attempt}`,
        onSession: (sid) => {
          sessionId = sid;
          try {
            db.prepare("UPDATE supervisor_attempts SET session_id=? WHERE id=?").run(sid, attemptId);
          } catch {}
        },
      });
    } catch (err) {
      const errSummary = cleanSummary(err?.message ?? "Сбой агентской сессии доводчика", 300);
      db.prepare("UPDATE supervisor_attempts SET status=?, action=?, summary=?, finished_at=? WHERE id=?").run(
        "error",
        "error",
        errSummary,
        now(),
        attemptId,
      );
      upsertRun({
        rootWorkflowId,
        owner: row.owner,
        definitionId: row.definitionId,
        version: row.version,
        status: "watching",
        activeWorkflowId: workflowId,
        attempt,
        maxAttempts: sup.maxAttempts ?? maxAttempts,
        lastSummary: errSummary,
      });
      throw err;
    }

    if (turnOut?.state === "quota_wait") {
      db.prepare("UPDATE supervisor_attempts SET status=?, action=?, summary=?, session_id=?, finished_at=? WHERE id=?").run(
        "quota_wait",
        "quota_wait",
        "Ожидание квоты подписки",
        turnOut.sessionId ?? sessionId,
        now(),
        attemptId,
      );
      return { action: "quota_wait", summary: "Ожидание квоты подписки", sessionId: turnOut.sessionId ?? sessionId };
    }

    sessionId = turnOut?.sessionId ?? sessionId;
    const directives = parseSupervisorDirectives(turnOut?.text ?? "");

    if (directives.action === "escalate") {
      db.prepare("UPDATE supervisor_attempts SET status=?, action=?, summary=?, session_id=?, finished_at=? WHERE id=?").run(
        "escalated",
        "escalate",
        directives.summary || "Доводчик запросил вмешательство владельца",
        sessionId,
        now(),
        attemptId,
      );
      upsertRun({
        rootWorkflowId,
        owner: row.owner,
        definitionId: row.definitionId,
        version: row.version,
        status: "escalated",
        activeWorkflowId: workflowId,
        attempt,
        maxAttempts: sup.maxAttempts ?? maxAttempts,
        lastSummary: directives.summary || "Доводчик запросил вмешательство владельца",
      });
      return {
        action: "escalate",
        summary: directives.summary || "Доводчик запросил вмешательство владельца",
        sessionId,
      };
    }

    if (directives.action === "done") {
      db.prepare("UPDATE supervisor_attempts SET status=?, action=?, summary=?, session_id=?, finished_at=? WHERE id=?").run(
        "done",
        "done",
        directives.summary || "Доводчик завершил цель пайпа",
        sessionId,
        now(),
        attemptId,
      );
      upsertRun({
        rootWorkflowId,
        owner: row.owner,
        definitionId: row.definitionId,
        version: row.version,
        status: "completed",
        activeWorkflowId: workflowId,
        attempt,
        maxAttempts: sup.maxAttempts ?? maxAttempts,
        lastSummary: directives.summary || "Доводчик завершил цель пайпа",
      });
      return {
        action: "done",
        summary: directives.summary || "Доводчик завершил цель пайпа",
        sessionId,
      };
    }

    // RESUME: строим план продолжения и запускаем следующий TeleharnessPipelineV1 с source="supervisor".
    const stepIds = new Set((definition.steps ?? []).map((s) => s.id));
    const requestedStep =
      directives.resumeFromStep && directives.resumeFromStep !== "auto" && STEP_ID_RE.test(directives.resumeFromStep) && stepIds.has(directives.resumeFromStep)
        ? directives.resumeFromStep
        : null;

    const sourceInputs = parseJsonSafe(row.inputs) ?? {};
    const declaredNames = new Set((definition.inputs ?? []).map((i) => i.name));
    const carriedInputs = Object.fromEntries(Object.entries(sourceInputs).filter(([k]) => declaredNames.has(k)));
    const inputs = cleanInputs(definition.inputs, carriedInputs);

    const plan = buildResumePlan({
      sourceDefinition: definition,
      targetDefinition: definition,
      sourceState: detail.state,
      fromStepId: requestedStep,
    });

    const resumed = await resumePipeline({
      owner: user.id,
      definitionId: row.definitionId,
      version: row.version,
      requestId: deterministicUuid(`sup-resume:${rootWorkflowId}:${attempt}:${workflowId}`),
      inputs,
      resumedFrom: workflowId,
      resumeFromStep: plan.fromStepId,
      seed: plan.seed,
      reusedSteps: plan.reusedSteps,
      source: "supervisor",
      rootWorkflowId,
      attempt,
    });

    // Очищаем устаревшие rework-*.md для перезапускаемых шагов.
    if (folder) {
      const reused = new Set(plan.reusedSteps ?? []);
      const runDir = path.join(workspace, "runs", folder);
      for (const s of definition.steps ?? []) {
        if (!reused.has(s.id)) {
          await rm(path.join(runDir, `rework-${s.id}.md`), { force: true }).catch(() => {});
        }
      }
    }

    const summary = directives.summary || `Исправлено и продолжено с шага «${plan.fromStepId}»`;
    db.prepare(
      "UPDATE supervisor_attempts SET status=?, action=?, summary=?, session_id=?, next_workflow_id=?, finished_at=? WHERE id=?",
    ).run("resumed", "resume", summary, sessionId, resumed.workflowId, now(), attemptId);

    upsertRun({
      rootWorkflowId,
      owner: row.owner,
      definitionId: row.definitionId,
      version: row.version,
      status: "watching",
      activeWorkflowId: resumed.workflowId,
      attempt,
      maxAttempts: sup.maxAttempts ?? maxAttempts,
      lastSummary: summary,
    });

    return {
      action: "resume",
      nextWorkflowId: resumed.workflowId,
      fromStepId: plan.fromStepId,
      summary,
      sessionId,
    };
  }

  async function notifyOutcome({ rootWorkflowId, workflowId, outcome, attempt = 0, maxAttempts = 3, summary = "", sessionId = null }) {
    const { row, definition } = await loadRunContext(rootWorkflowId, workflowId);
    const allowedOutcomes = new Set(["completed", "escalated", "stopped"]);
    const status = allowedOutcomes.has(outcome) ? outcome : "escalated";
    const safeSummary = cleanSummary(summary, 400);

    upsertRun({
      rootWorkflowId,
      owner: row.owner,
      definitionId: row.definitionId,
      version: row.version,
      status,
      activeWorkflowId: workflowId,
      attempt,
      maxAttempts: definition.supervisor?.maxAttempts ?? maxAttempts,
      lastSummary: safeSummary || undefined,
    });

    const shouldNotify = status === "escalated" || (status === "completed" && attempt > 0);
    if (shouldNotify && notify) {
      try {
        await notify({
          owner: row.owner,
          rootWorkflowId,
          workflowId,
          pipeName: definition.name,
          outcome: status,
          attempt,
          maxAttempts: definition.supervisor?.maxAttempts ?? maxAttempts,
          summary: safeSummary,
          sessionId: sessionId || null,
        });
      } catch {}
    }
    return { ok: true, status };
  }

  async function stopSupervisor(owner, workflowId) {
    const rootId = resolveRootWorkflowId(workflowId);
    if (!rootId) throw new DefinitionError(404, "Супервизор для этого запуска не найден");
    const rec = db.prepare("SELECT * FROM supervisor_runs WHERE root_workflow_id=?").get(rootId);
    if (!rec || rec.owner !== owner) throw new DefinitionError(404, "Супервизор для этого запуска не найден");
    if (!["watching", "healing"].includes(rec.status)) {
      return { stopped: true, status: rec.status };
    }
    const supWfId = rec.supervisor_workflow_id;
    try {
      await signalWorkflow?.(supWfId, "stop");
    } catch {
      try {
        await cancelWorkflow?.(supWfId);
      } catch {}
    }
    upsertRun({
      rootWorkflowId: rootId,
      owner: rec.owner,
      definitionId: rec.definition_id,
      version: rec.version,
      status: "stopped",
      activeWorkflowId: rec.active_workflow_id,
      attempt: rec.attempt,
      maxAttempts: rec.max_attempts,
      lastSummary: "Остановлен владельцем",
    });
    return { stopped: true, status: "stopped" };
  }

  function lookupSupervisor(owner, workflowId) {
    const rootId = resolveRootWorkflowId(workflowId);
    if (!rootId) return null;
    const rec = db.prepare("SELECT * FROM supervisor_runs WHERE root_workflow_id=?").get(rootId);
    if (!rec || rec.owner !== owner) return null;
    const attempts = db
      .prepare(
        `SELECT attempt, target_workflow_id AS targetWorkflowId, failed_step_id AS failedStepId,
                session_id AS sessionId, action, status, summary, next_workflow_id AS nextWorkflowId,
                created_at AS createdAt, finished_at AS finishedAt
         FROM supervisor_attempts WHERE root_workflow_id=? ORDER BY attempt ASC, id ASC`,
      )
      .all(rootId);
    return {
      rootWorkflowId: rec.root_workflow_id,
      supervisorWorkflowId: rec.supervisor_workflow_id,
      status: rec.status,
      activeWorkflowId: rec.active_workflow_id,
      attempt: rec.attempt,
      maxAttempts: rec.max_attempts,
      lastSummary: rec.last_summary ?? null,
      createdAt: rec.created_at,
      updatedAt: rec.updated_at,
      attempts,
    };
  }

  function supervisorStatusMap(owner) {
    const runs = db
      .prepare(
        "SELECT root_workflow_id AS rootWorkflowId, status, active_workflow_id AS activeWorkflowId, attempt, max_attempts AS maxAttempts FROM supervisor_runs WHERE owner=?",
      )
      .all(owner);
    const byWf = new Map();
    for (const r of runs) {
      const summary = { status: r.status, attempt: r.attempt, maxAttempts: r.maxAttempts, rootWorkflowId: r.rootWorkflowId };
      byWf.set(r.rootWorkflowId, summary);
      byWf.set(r.activeWorkflowId, summary);
    }
    const attempts = db
      .prepare(
        `SELECT a.root_workflow_id AS rootWorkflowId, a.target_workflow_id AS targetWorkflowId, a.next_workflow_id AS nextWorkflowId
         FROM supervisor_attempts a
         JOIN supervisor_runs r ON r.root_workflow_id = a.root_workflow_id
         WHERE r.owner=?`,
      )
      .all(owner);
    for (const a of attempts) {
      const s = byWf.get(a.rootWorkflowId);
      if (!s) continue;
      if (a.targetWorkflowId) byWf.set(a.targetWorkflowId, s);
      if (a.nextWorkflowId) byWf.set(a.nextWorkflowId, s);
    }
    return byWf;
  }

  async function dispatch(request, { signal } = {}) {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      throw new DefinitionError(400, "Некорректный запрос супервизора");
    }
    const op = request.op;
    if (op === "inspect") return inspectRun(request);
    if (op === "heal") return healRun({ ...request, signal });
    if (op === "notify") return notifyOutcome(request);
    throw new DefinitionError(400, "Неизвестная операция супервизора");
  }

  return {
    inspectRun,
    healRun,
    notifyOutcome,
    stopSupervisor,
    lookupSupervisor,
    supervisorStatusMap,
    dispatch,
  };
}
