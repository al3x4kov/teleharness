// portable definition validation; never evaluates code or expressions.
import { templateRefs } from "./temporal-template.js";
import { isCrossFamily, VERIFY_POLICIES } from "./verify-common.js";
export const STEP_TYPES = ["model", "approval", "timer", "condition", "parallel", "artifact", "pull_request", "command", "verify"];
const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const CMD_ID = /^[a-z][a-z0-9-]{0,63}$/;
const CHANGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const reserved = new Set(["__proto__", "prototype", "constructor"]);
const key = v => typeof v === "string" && ID.test(v) && !reserved.has(v);
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v,max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const integer = (v,min,max) => Number.isSafeInteger(v) && v >= min && v <= max;

function resolveCatalogEntry(catalog, id) {
  if (!catalog) return undefined;
  if (typeof catalog.get === "function") return catalog.get(id);
  if (Array.isArray(catalog)) return catalog.find((c) => c?.id === id) ?? null;
  if (typeof catalog === "object") return Object.hasOwn(catalog, id) ? catalog[id] : null;
  return null;
}

// Drafts may have unfinished instructions, missing edges and cycles, but must
// remain renderable. Publication performs the separate semantic validation.
export function validDraftShape(value) {
  const string = (v,max=160) => typeof v === "string" && v.length <= max;
  if (!object(value) || !text(value.name,160) || !text(value.directory,2048) || Object.keys(value).some(k=>!["name","directory","inputs","steps","supervisor"].includes(k))) return false;
  if (value.supervisor !== undefined) {
    const sup = value.supervisor;
    if (!object(sup) || Object.keys(sup).some(k=>!["enabled","engine","model","maxAttempts","timeoutSeconds","instruction"].includes(k))) return false;
    if (typeof sup.enabled !== "boolean") return false;
    if (sup.engine !== undefined && !string(sup.engine, 64)) return false;
    if (sup.model !== undefined && !string(sup.model, 160)) return false;
    if (sup.maxAttempts !== undefined && !Number.isFinite(sup.maxAttempts)) return false;
    if (sup.timeoutSeconds !== undefined && !Number.isFinite(sup.timeoutSeconds)) return false;
    if (sup.instruction !== undefined && !string(sup.instruction, 4000)) return false;
  }
  if (!Array.isArray(value.inputs) || value.inputs.length>32 || !Array.isArray(value.steps) || value.steps.length>64) return false;
  if (value.inputs.some(i=>!object(i) || !string(i.name,64) || !["string","number","boolean","array"].includes(i.type) || typeof i.required!=="boolean")) return false;
  const ids=new Set();
  for (const s of value.steps) {
    if (!object(s) || !key(s.id) || ids.has(s.id) || !STEP_TYPES.includes(s.type) || !string(s.name) || !Array.isArray(s.dependsOn) || s.dependsOn.length>64 || s.dependsOn.some(d=>!string(d,64))) return false;
    ids.add(s.id);
    if (s.type==="model" && (!string(s.engine) || !string(s.model) || !string(s.instruction,16000) || !Number.isFinite(s.timeoutSeconds) || !Number.isFinite(s.maxAttempts))) return false;
    if (s.type==="verify") {
      if (s.engine !== undefined && !string(s.engine, 64)) return false;
      if (s.model !== undefined && !string(s.model, 160)) return false;
      if (s.targetStep !== undefined && !string(s.targetStep, 64)) return false;
      if (s.testStep !== undefined && s.testStep !== null && !string(s.testStep, 64)) return false;
      if (s.openspecChange !== undefined && s.openspecChange !== null && !string(s.openspecChange, 100)) return false;
      if (s.criteria !== undefined && !string(s.criteria, 4000)) return false;
      if (s.onFail !== undefined && !string(s.onFail, 16)) return false;
      if (s.allowSameFamily !== undefined && typeof s.allowSameFamily !== "boolean") return false;
      if (s.maxReworks !== undefined && !Number.isFinite(s.maxReworks)) return false;
      if (s.timeoutSeconds !== undefined && !Number.isFinite(s.timeoutSeconds)) return false;
      if (s.maxAttempts !== undefined && !Number.isFinite(s.maxAttempts)) return false;
    }
    if (s.type==="command") {
      if (!string(s.command ?? "", 64)) return false;
      if (s.args !== undefined && (!object(s.args) || Object.keys(s.args).length > 32 || Object.values(s.args).some(v => typeof v !== "string" || v.length > 500))) return false;
      if (s.timeoutSeconds !== undefined && !Number.isFinite(s.timeoutSeconds)) return false;
      if (s.maxAttempts !== undefined && !Number.isFinite(s.maxAttempts)) return false;
      if (s.successWhen !== undefined && !string(s.successWhen, 16)) return false;
    }
    if (s.type==="timer" && !Number.isFinite(s.seconds)) return false;
    if (s.type==="parallel" && !string(s.join)) return false;
    if (s.when!==undefined && (!object(s.when) || !string(s.when.input,64) || !["string","number","boolean"].includes(typeof s.when.equals))) return false;
    if (s.mapping!==undefined && (!object(s.mapping) || Object.keys(s.mapping).length>32)) return false;
    if (s.check!==undefined && (!object(s.check) || !string(s.check.source,16) || !string(s.check.ref,64) || !string(s.check.op,16) || (s.check.value!==undefined && !string(s.check.value,500)))) return false;
    if (s.source!==undefined && !string(s.source,64)) return false;
    if (s.filename!==undefined && !string(s.filename,100)) return false;
  }
  return true;
}

export function validateDefinition(value, options = {}) {
  const { catalog, tr } = options ?? {};
  const msg = (k, fallback, params) => (typeof tr === "function" ? tr(k, params) : fallback);
  const errors = [];
  const error = (field, message) => errors.push({ field, message });
  if (!object(value)) return { valid: false, errors: [{ field: "definition", message: msg("temporal.val.expectedObject", "Ожидается определение пайпа") }] };
  if (!text(value.name, 160)) error("name", msg("temporal.val.nameRange", "Название: от 1 до 160 символов"));
  if (!text(value.directory, 2048)) error("directory", msg("temporal.val.directoryRequired", "Укажите папку проекта"));
  const allowed = new Set(["name", "directory", "inputs", "steps", "supervisor"]);
  if (Object.keys(value).some((k) => !allowed.has(k))) error("definition", msg("temporal.val.unknownFields", "Неизвестные поля определения"));
  if (value.supervisor !== undefined) {
    const sup = value.supervisor;
    const supKeys = new Set(["enabled", "engine", "model", "maxAttempts", "timeoutSeconds", "instruction"]);
    if (!object(sup) || Object.keys(sup).some((k) => !supKeys.has(k)) || typeof sup.enabled !== "boolean") {
      error("supervisor", msg("temporal.val.supInvalid", "Некорректные настройки агента-доводчика"));
    } else {
      if (sup.instruction !== undefined && (typeof sup.instruction !== "string" || sup.instruction.length > 4000)) {
        error("supervisor", msg("temporal.val.supInstructionMax", "Указания доводчику: до 4000 символов"));
      }
      if (sup.enabled) {
        if (!["opencode", "claude", "codex", "acp"].includes(sup.engine)) error("supervisor", msg("temporal.val.supEngine", "Доводчик: выберите движок"));
        if (!text(sup.model, 160)) error("supervisor", msg("temporal.val.supModel", "Доводчик: выберите модель подписки"));
        if (sup.maxAttempts !== undefined && !integer(sup.maxAttempts, 1, 5)) error("supervisor", msg("temporal.val.supMaxAttempts", "Доводчик: лимит попыток от 1 до 5"));
        if (sup.timeoutSeconds !== undefined && !integer(sup.timeoutSeconds, 60, 2400)) error("supervisor", msg("temporal.val.supTimeout", "Доводчик: время на попытку от 60 до 2400 секунд"));
      }
    }
  }
  const inputs = Array.isArray(value.inputs) ? value.inputs : [];
  if (!Array.isArray(value.inputs) || inputs.length > 32) error("inputs", msg("temporal.val.inputsMax", "Допускается до 32 входов"));
  const inputNames = new Set();
  for (const input of inputs) {
    if (!object(input) || !key(input.name) || inputNames.has(input.name)) { error("inputs", msg("temporal.val.inputNamesUnique", "Имена входов должны быть уникальными идентификаторами")); continue; }
    inputNames.add(input.name);
    if (!["string", "number", "boolean", "array"].includes(input.type) || typeof input.required !== "boolean") error("inputs", msg("temporal.val.inputTypeInvalid", "Некорректный тип или обязательность входа"));
  }
  const steps = Array.isArray(value.steps) ? value.steps : [];
  if (steps.length < 1 || steps.length > 64) error("steps", msg("temporal.val.stepsRange", "Добавьте от 1 до 64 шагов"));
  const byId = new Map();
  for (const step of steps) {
    if (!object(step) || !key(step.id) || byId.has(step.id)) { error("steps", msg("temporal.val.stepIdsUnique", "Идентификаторы шагов должны быть уникальны")); continue; }
    byId.set(step.id, step);
    if (!STEP_TYPES.includes(step.type)) error(step.id, msg("temporal.val.stepTypeUnknown", "Неизвестный тип шага"));
    if (!text(step.name, 160)) error(step.id, msg("temporal.val.stepNameRequired", "Укажите название шага"));
    if (!Array.isArray(step.dependsOn) || step.dependsOn.length > 64 || step.dependsOn.some((d) => !key(d)) || new Set(step.dependsOn).size !== step.dependsOn.length) error(step.id, msg("temporal.val.dependsInvalid", "Некорректные зависимости"));
    if (step.type === "model") {
      if (!["opencode", "claude", "codex", "acp"].includes(step.engine)) error(step.id, msg("temporal.val.modelEngine", "Выберите движок"));
      if (!text(step.model, 160) || !text(step.instruction, 16000)) error(step.id, msg("temporal.val.modelAndInstruction", "Укажите модель и инструкцию до 16000 символов"));
      if (!integer(step.timeoutSeconds, 1, 86400) || !integer(step.maxAttempts, 1, 10)) error(step.id, msg("temporal.val.modelLimits", "Время шага 1–86400 секунд, попытки 1–10"));
      // «Отдельная рабочая копия» — одна копия запуска для всех шагов с галочкой
      if (step.worktree !== undefined && typeof step.worktree !== "boolean") error(step.id, msg("temporal.val.worktreeBool", "Отдельная рабочая копия: включите или выключите"));
    }
    if (step.type === "verify") {
      if (!["opencode", "claude", "codex", "acp"].includes(step.engine)) error(step.id, msg("temporal.val.verifyEngine", "Верификация: выберите движок"));
      if (!text(step.model, 160)) error(step.id, msg("temporal.val.verifyModel", "Верификация: укажите модель"));
      if (step.onFail !== undefined && !VERIFY_POLICIES.includes(step.onFail)) error(step.id, msg("temporal.val.verifyOnFail", "Верификация: политика при проблемах — block, approve или report"));
      if (step.allowSameFamily !== undefined && typeof step.allowSameFamily !== "boolean") error(step.id, msg("temporal.val.verifySameFamilyFlag", "Верификация: некорректный флаг allowSameFamily"));
      if (step.openspecChange !== undefined && step.openspecChange !== null && step.openspecChange !== "" && (typeof step.openspecChange !== "string" || !CHANGE_ID_RE.test(step.openspecChange))) {
        error(step.id, msg("temporal.val.verifyOpenspecId", "Верификация: некорректный идентификатор изменения OpenSpec"));
      }
      if (step.criteria !== undefined && (typeof step.criteria !== "string" || step.criteria.length > 4000)) {
        error(step.id, msg("temporal.val.verifyCriteriaMax", "Верификация: дополнительные критерии до 4000 символов"));
      }
      if (step.maxReworks !== undefined && !integer(step.maxReworks, 1, 3)) {
        error(step.id, msg("temporal.val.verifyMaxReworks", "Верификация: лимит доработок от 1 до 3"));
      }
      if (step.timeoutSeconds !== undefined && !integer(step.timeoutSeconds, 30, 1800)) {
        error(step.id, msg("temporal.val.verifyTimeout", "Верификация: время шага 30–1800 секунд"));
      }
      if (step.maxAttempts !== undefined && !integer(step.maxAttempts, 1, 5)) {
        error(step.id, msg("temporal.val.verifyMaxAttempts", "Верификация: попытки 1–5"));
      }
    }
    if (step.type === "command") {
      const cmdOk = typeof step.command === "string" && CMD_ID.test(step.command);
      if (!cmdOk) error(step.id, msg("temporal.val.cmdPick", "Выберите команду из каталога"));
      if (step.timeoutSeconds !== undefined && !integer(step.timeoutSeconds, 1, 86400)) error(step.id, msg("temporal.val.cmdTimeout", "Время шага команды: 1–86400 секунд"));
      if (step.maxAttempts !== undefined && !integer(step.maxAttempts, 1, 10)) error(step.id, msg("temporal.val.cmdMaxAttempts", "Попытки шага команды: 1–10"));
      if (step.successWhen !== undefined && !["exit0", "always"].includes(step.successWhen)) error(step.id, msg("temporal.val.cmdSuccessWhen", "Условие успеха команды: exit0 или always"));
      const argsObj = step.args === undefined ? {} : step.args;
      if (!object(argsObj) || Object.keys(argsObj).length > 32) {
        error(step.id, msg("temporal.val.cmdArgsObject", "Аргументы команды должны быть объектом (до 32 параметров)"));
      } else {
        for (const [k, v] of Object.entries(argsObj)) {
          if (!key(k) || typeof v !== "string" || v.length > 500) {
            error(step.id, msg("temporal.val.cmdArgInvalid", `Некорректный параметр команды «${k}»`, { key: k }));
          }
        }
      }
      if (cmdOk && catalog !== undefined) {
        const entry = resolveCatalogEntry(catalog, step.command);
        if (!entry) {
          error(step.id, msg("temporal.val.cmdNotFound", "Команда не найдена в каталоге"));
        } else {
          const declared = new Map((entry.params ?? []).map((p) => [p.name, p]));
          if (object(argsObj)) {
            for (const k of Object.keys(argsObj)) {
              if (!declared.has(k)) error(step.id, msg("temporal.val.cmdParamUnknown", `Неизвестный параметр команды: «${k}»`, { key: k }));
            }
            for (const [pname, pspec] of declared) {
              if (pspec.required && (typeof argsObj[pname] !== "string" || !argsObj[pname].trim())) {
                error(step.id, msg("temporal.val.cmdParamRequired", `Заполните обязательный параметр «${pname}»`, { key: pname }));
              }
            }
          }
        }
      }
    }
    if (step.type === "timer" && !integer(step.seconds, 1, 2592000)) error(step.id, msg("temporal.val.timerRange", "Таймер: 1–2592000 секунд"));
    if (step.type === "parallel" && !["all-success", "collect-results"].includes(step.join)) error(step.id, msg("temporal.val.parallelJoin", "Выберите правило объединения ветвей"));
    if (step.when !== undefined && (!object(step.when) || !inputNames.has(step.when.input) || !Object.hasOwn(step.when, "equals") || !["string", "number", "boolean"].includes(typeof step.when.equals))) error(step.id, msg("temporal.val.whenInvalid", "Условие должно сравнивать объявленный вход со значением"));
    if (step.type === "condition" && !step.when && !step.check) error(step.id, msg("temporal.val.condRequired", "Укажите условие шага"));
  }
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) { error("steps", msg("temporal.val.cycle", "Циклическая зависимость шагов")); return; }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of Array.isArray(byId.get(id)?.dependsOn) ? byId.get(id).dependsOn : []) {
      if (!byId.has(dep)) error(id, msg("temporal.val.depMissing", "Зависимость ссылается на отсутствующий шаг"));
      else visit(dep);
    }
    visiting.delete(id); visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  function ancestors(id, found = new Set()) {
    for (const dep of Array.isArray(byId.get(id)?.dependsOn) ? byId.get(id).dependsOn : []) if (!found.has(dep)) { found.add(dep); ancestors(dep, found); }
    return found;
  }
  for (const [id, step] of byId) {
    if (step.mapping === undefined) continue;
    if (!object(step.mapping) || Object.keys(step.mapping).length > 32) { error(id, msg("temporal.val.mappingInvalid", "Некорректная передача данных")); continue; }
    const prior = ancestors(id);
    for (const [name, source] of Object.entries(step.mapping)) {
      if (!key(name) || !object(source) || !prior.has(source.step) || source.step === id) { error(id, msg("temporal.val.mappingPriorOnly", "Данные можно читать только из предыдущих шагов")); continue; }
      if (byId.get(source.step)?.when && !Object.hasOwn(source, "fallback")) error(id, msg("temporal.val.mappingFallbackRequired", "Для условной ветви нужно значение по умолчанию"));
    }
  }
  // condition / artifact / {{refs}} — only declared inputs and earlier steps.
  const OPS = ["equals", "contains", "not_contains", "yes", "no"];
  for (const [id, step] of byId) {
    const prior = ancestors(id);
    const argTexts = step.type === "command" && object(step.args) ? Object.values(step.args) : [];
    const texts = [step.instruction, step.criteria, step.check?.value, ...argTexts].filter((t) => typeof t === "string");
    for (const ref of texts.flatMap(templateRefs)) {
      if (ref.kind === "input" && !inputNames.has(ref.name)) error(id, msg("temporal.val.refMissingInput", `Нет входа «${ref.name}» для ${ref.token}`, { name: ref.name, token: ref.token }));
      if (ref.kind === "steps" && !prior.has(ref.name)) error(id, msg("temporal.val.refPriorOnly", `${ref.token}: можно ссылаться только на шаги, после которых идёт этот`, { token: ref.token }));
    }
    if (step.type === "verify") {
      const target = key(step.targetStep) ? byId.get(step.targetStep) : null;
      if (!target || !prior.has(step.targetStep) || target.type !== "model") {
        error(id, msg("temporal.val.verifyTargetPrior", "Верификация: выберите проверяемый модельный шаг, который идёт раньше"));
      } else if (["opencode", "claude", "codex", "acp"].includes(step.engine) && !isCrossFamily(target.engine, step.engine) && step.allowSameFamily !== true) {
        error(id, msg("temporal.val.verifyCrossFamily", "Верификатор и автор относятся к одному семейству моделей — выберите другое семейство или разрешите проверку той же семьёй"));
      }
      if (step.testStep !== undefined && step.testStep !== null && step.testStep !== "") {
        const testTarget = key(step.testStep) ? byId.get(step.testStep) : null;
        if (!testTarget || !prior.has(step.testStep) || testTarget.type !== "command") {
          error(id, msg("temporal.val.verifyTestPrior", "Верификация: шаг тестов должен быть предыдущим шагом типа «Команда»"));
        }
      }
    }
    if (step.type === "condition" && step.check !== undefined) {
      const c = step.check;
      if (!object(c) || !["input", "step"].includes(c.source) || !key(c.ref) || !OPS.includes(c.op)) error(id, msg("temporal.val.condCheckInvalid", "Условие: выберите что проверять и как"));
      else {
        if (c.source === "input" && !inputNames.has(c.ref)) error(id, msg("temporal.val.condMissingInput", "Условие ссылается на несуществующий вход"));
        if (c.source === "step" && !prior.has(c.ref)) error(id, msg("temporal.val.condStepPrior", "Условие проверяет ответ шага, который идёт раньше"));
        if (["equals", "contains", "not_contains"].includes(c.op) && !text(c.value, 500)) error(id, msg("temporal.val.condValueRequired", "Условие: укажите значение"));
      }
    }
    if (step.type === "artifact") {
      if (!key(step.source) || !prior.has(step.source)) error(id, msg("temporal.val.artifactSourcePrior", "Артефакт: выберите шаг, ответ которого сохранить (он должен идти раньше)"));
      if (typeof step.filename !== "string" || !/^[^\\/:*?"<>|\u0000-\u001f]{1,100}\.(md|txt|json|csv|html)$/i.test(step.filename) || step.filename.startsWith(".")) error(id, msg("temporal.val.artifactFilename", "Артефакт: имя файла с расширением .md, .txt, .json, .csv или .html"));
    }
    if (step.type === "approval") {
      // опциональный возврат на доработку (≤ 3 циклов)
      if (step.reworkTarget !== undefined && (!key(step.reworkTarget) || !prior.has(step.reworkTarget) || byId.get(step.reworkTarget)?.type !== "model")) {
        error(id, msg("temporal.val.reworkTargetPrior", "Доработка: укажите предыдущий модельный шаг"));
      }
      if (step.maxReworks !== undefined && !integer(step.maxReworks, 1, 3)) {
        error(id, msg("temporal.val.reworkMaxRange", "Лимит доработок: от 1 до 3"));
      }
    }
    if (step.type === "pull_request") {
      // описание PR — ответ модельного шага, который идёт раньше.
      if (!key(step.source) || !prior.has(step.source) || byId.get(step.source)?.type !== "model") error(id, msg("temporal.val.prSourcePrior", "PR: выберите модельный шаг, который идёт раньше — его ответ станет описанием PR"));
      if (step.mode !== undefined && !["new", "same-branch"].includes(step.mode)) error(id, msg("temporal.val.prMode", "PR: режим «новая ветка» или «та же ветка»"));
      if (step.repo !== undefined && (typeof step.repo !== "string" || step.repo.length > 200 || !/^[^\s/]+\/[^\s/]+$/.test(step.repo.trim()))) error(id, msg("temporal.val.prRepo", "PR: репозиторий должен быть в виде owner/name"));
      const branchFields = [step.branch, step.base, step.title].filter((v) => v !== undefined);
      for (const v of branchFields) if (typeof v !== "string" || v.length > 200) { error(id, msg("temporal.val.prFieldLength", "PR: ветка, база и заголовок — строки до 200 символов")); break; }
      for (const ref of branchFields.filter((v) => typeof v === "string").flatMap(templateRefs)) {
        if (ref.kind === "input" && !inputNames.has(ref.name)) error(id, msg("temporal.val.prMissingInput", `PR: нет входа «${ref.name}» для ${ref.token}`, { name: ref.name, token: ref.token }));
        if (ref.kind === "steps") error(id, msg("temporal.val.prInputsOnly", `PR: в ветке и заголовке допустимы только входы (${ref.token} — нет)`, { token: ref.token }));
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

// a version equal to the draft (key order ignored) is not published again.
const canon = (v) => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}" : JSON.stringify(v);
export const sameDefinition = (a, b) => canon(a) === canon(b);
