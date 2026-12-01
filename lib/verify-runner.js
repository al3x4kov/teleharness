// FEAT-22.1: shared clean-context cross-model verification executor for Diff Review and Temporal.
// Enforces engineAllowed, runs read-only no-tools one-shot calls across claude/codex/acp/opencode,
// records service costs (FEAT-20.6), and returns normalized Verdict objects.
import {
  OneshotError,
  runAcpOneshot,
  runClaudeOneshot,
  runCodexOneshot,
  runOpencodeOneshot,
  suggestFailure,
} from "./oneshot.js";
import {
  VERIFY_LIMITS,
  VERIFY_SYSTEM_PROMPT,
  buildVerifyPrompt,
  familyOf,
  isCrossFamily,
  parseVerifyOutput,
  recommendVerifier,
} from "./verify.js";
import { ACP_PROVIDERS } from "../shared/engine.js";

const ENGINE_LABELS = {
  claude: "Claude",
  codex: "Codex",
  acp: "Gemini (ACP)",
  opencode: "OpenCode",
};

export function resolveAcpTarget(model, resolveProvider = null) {
  const s = String(model ?? "").trim();
  if (!s) {
    const hint = typeof resolveProvider === "function" ? resolveProvider("") : null;
    const agent = hint ? (ACP_PROVIDERS[hint] || hint) : "antigravity";
    return { agent, modelId: null };
  }
  const slash = s.indexOf("/");
  if (slash > 0) {
    const prov = s.slice(0, slash);
    const id = s.slice(slash + 1);
    const agent = ACP_PROVIDERS[prov] || prov;
    return { agent, modelId: id === prov ? null : id };
  }
  if (ACP_PROVIDERS[s]) return { agent: ACP_PROVIDERS[s], modelId: null };
  const hint = typeof resolveProvider === "function" ? resolveProvider(s) : null;
  if (hint) return { agent: ACP_PROVIDERS[hint] || hint, modelId: s };
  return { agent: "antigravity", modelId: s };
}

export function resolveOpencodeTarget(model, resolveProvider = null) {
  if (!model) return null;
  if (typeof model === "object" && model.providerID && model.modelID) return model;
  const s = String(model).trim();
  if (!s) return null;
  const i = s.indexOf("/");
  if (i > 0) return { providerID: s.slice(0, i), modelID: s.slice(i + 1) };
  const providerID = typeof resolveProvider === "function" ? resolveProvider(s) : null;
  if (providerID) return { providerID, modelID: s };
  return null;
}

export function verifyFailure(err) {
  const f = suggestFailure(err);
  const msg = String(err?.message ?? "");
  const detail = f.detail ?? (msg ? msg.slice(0, 300) : null);
  const out = (kind, error) => ({ kind, error, ...(detail ? { detail } : {}) });
  if (f.kind === "limit") {
    return out("limit", "Лимит выбранного верификатора исчерпан — выберите другую модель или повторите позже.");
  }
  if (f.kind === "timeout") {
    const t = /не ответила за (\d+) с/.exec(msg);
    return out("timeout", `Верификатор не ответил${t ? ` за ${t[1]} с` : " вовремя"} — повторите попытку или выберите более быструю модель.`);
  }
  if (f.kind === "start") {
    return out("start", "Не удалось запустить верификатор — выберите другой движок или проверьте настройки сервера.");
  }
  if (f.kind === "no-model") {
    return out("no-model", "Для выбранного верификатора нет подходящей модели — выберите другую модель.");
  }
  return out("model", "Верификатор вернул ошибку — повторите попытку или выберите другую модель.");
}

/**
 * Creates a reusable verifier service backed by the portal's oneshot runners.
 * deps: {
 *   engineAllowed(user, engine) -> bool,
 *   availableModels() -> { claude?: string[], codex?: string[], acp?: string[], opencode?: string[] },
 *   resolveAcpAgent?: (model) => string|null,
 *   resolveOpencodeModel?: (model) => string|null,
 *   oneshot: { claudeBin, codexShim, acpShim, dataDir, acpOwner, token, oc, timeoutMs? },
 *   tenantAgent?: () => Promise<string|null>,
 *   recordService?: (rec) => void,
 *   customRun?: ({ engine, model, prompt, systemPrompt, timeoutMs, signal, user, admin, sid }) => Promise<string>,
 *   now?: () => number,
 * }
 */
export function createVerifyRunner(deps) {
  const now = deps.now ?? Date.now;

  function listEnginesFor(user, authorEngine = null) {
    const modelsMap = deps.availableModels?.() ?? {};
    const out = [];
    for (const id of ["claude", "codex", "acp", "opencode"]) {
      if (!deps.engineAllowed(user, id)) continue;
      const models = Array.isArray(modelsMap[id]) ? modelsMap[id].filter(Boolean) : [];
      if (!models.length && id !== "opencode") continue;
      const defaultModel = models[0] ?? null;
      const fam = familyOf(id);
      const authorFam = familyOf(authorEngine);
      out.push({
        id,
        label: ENGINE_LABELS[id] ?? id,
        family: fam,
        models,
        defaultModel,
        sameFamily: Boolean(authorFam && fam === authorFam),
        crossFamily: Boolean(authorFam && fam !== authorFam),
      });
    }
    const recommended = recommendVerifier(authorEngine, out);
    return { authorEngine: authorEngine ?? null, engines: out, recommended };
  }

  async function invokeEngine({ engine, model, prompt, systemPrompt, timeoutMs, signal, user, admin, sid }) {
    if (typeof deps.customRun === "function") {
      return deps.customRun({ engine, model, prompt, systemPrompt, timeoutMs, signal, user, admin, sid });
    }
    const s = deps.oneshot ?? {};
    const ms = Number.isFinite(timeoutMs) ? timeoutMs : (s.timeoutMs ?? VERIFY_LIMITS.defaultTimeoutMs);
    const onResult = (rec) => deps.recordService?.({ engine, kind: "verify", sid: sid ?? null, user, model: model ? { modelID: model } : null, result: rec });

    if (engine === "claude") {
      if (!s.claudeBin) throw new OneshotError("Claude CLI не настроен на сервере");
      return runClaudeOneshot({
        binPath: s.claudeBin,
        model,
        prompt,
        systemPrompt,
        token: s.token ?? null,
        timeoutMs: ms,
        onResult,
        signal,
      });
    }
    if (engine === "codex") {
      if (!s.codexShim) throw new OneshotError("Codex shim не настроен на сервере");
      return runCodexOneshot({
        shimPath: s.codexShim,
        model,
        prompt,
        systemPrompt,
        token: s.token ?? null,
        timeoutMs: ms,
        onResult,
        signal,
      });
    }
    if (engine === "acp") {
      if (!s.acpShim) throw new OneshotError("ACP shim не настроен на сервере");
      const { agent, modelId } = resolveAcpTarget(model, deps.resolveAcpAgent);
      return runAcpOneshot({
        shimPath: s.acpShim,
        dataDir: s.dataDir,
        owner: s.acpOwner ? s.acpOwner(user) : user.id,
        agent,
        modelId,
        prompt,
        systemPrompt,
        timeoutMs: ms,
        onResult,
        signal,
      });
    }
    if (engine === "opencode") {
      if (!s.oc) throw new OneshotError("OpenCode не подключён");
      const agent = admin ? null : await deps.tenantAgent?.();
      return runOpencodeOneshot({
        oc: s.oc,
        model: resolveOpencodeTarget(model, deps.resolveOpencodeModel),
        agent,
        prompt,
        systemPrompt,
        title: "teleharness: verify",
        timeoutMs: ms,
        onAnswer: (info) => deps.recordService?.({ engine: "opencode", kind: "verify", sid: sid ?? null, user, info }),
        signal,
      });
    }
    throw new OneshotError(`неизвестный движок верификации: ${engine}`);
  }

  /**
   * Executes one clean-context adversarial verification and returns a normalized Verdict.
   */
  async function run({
    user,
    admin = false,
    sid = null,
    authorEngine = null,
    engine = null,
    model = null,
    diff = "",
    files = [],
    specText = "",
    testOutput = "",
    criteria = "",
    authorOutput = "",
    openspecChange = null,
    revision = null,
    truncated = false,
    lang = "ru",
    timeoutMs = VERIFY_LIMITS.defaultTimeoutMs,
    signal = null,
    allowEngineCheckOverride = false,
  }) {
    const opts = listEnginesFor(user, authorEngine);
    let chosenEngine = engine || opts.recommended?.engine || null;
    if (!chosenEngine) {
      throw Object.assign(new Error("Нет доступных движков верификации"), { status: 503, code: "no-verifier" });
    }
    if (!allowEngineCheckOverride && !deps.engineAllowed(user, chosenEngine)) {
      throw Object.assign(new Error("Выбранный движок верификации недоступен вашей роли"), { status: 403, code: "engine-forbidden" });
    }
    const engineInfo = opts.engines.find((e) => e.id === chosenEngine);
    const chosenModel = model || engineInfo?.defaultModel || null;
    if (!chosenModel && chosenEngine !== "opencode") {
      throw Object.assign(new Error("Для выбранного движка нет доступной модели"), { status: 503, code: "no-model" });
    }

    const built = buildVerifyPrompt({
      diff,
      files,
      specText,
      testOutput,
      criteria,
      authorOutput,
      lang,
      truncated,
    });
    const started = now();
    let raw;
    try {
      raw = await invokeEngine({
        engine: chosenEngine,
        model: chosenModel,
        prompt: built.prompt,
        systemPrompt: VERIFY_SYSTEM_PROMPT,
        timeoutMs,
        signal,
        user,
        admin,
        sid,
      });
    } catch (err) {
      const f = verifyFailure(err);
      const status = f.kind === "limit" ? 429 : f.kind === "timeout" ? 504 : 502;
      throw Object.assign(new Error(f.error), { status, code: `verify-${f.kind}`, detail: f.detail ?? err?.message ?? null, failureKind: f.kind });
    }
    const durationMs = Math.max(0, now() - started);
    return parseVerifyOutput(raw, {
      authorEngine,
      verifierEngine: chosenEngine,
      verifierModel: chosenModel,
      crossFamily: isCrossFamily(authorEngine, chosenEngine),
      openspecChange,
      revision,
      truncated: built.truncated,
      durationMs,
      lang,
      now: now(),
    });
  }

  return { listEnginesFor, run };
}
