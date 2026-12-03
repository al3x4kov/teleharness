// FEAT-19.14 (was FEAT-19.4): pipe editor v2 — project from your own list,
// steps as cards top to bottom (dependencies follow the order, no ids typed),
// a «Готовность» panel that names every reason a version would not run,
// autosave of the draft with a choice on a conflict (409), immutable versions
// with start/schedule next to them.
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { t, locale } from "../../lib/i18n.js";
import { navigate, setLeaveGuard } from "../../lib/router.js";
import { me } from "../../lib/store.js";
import { projectDisplayName } from "../../lib/normalize.js";
import { validateDefinition, sameDefinition } from "../../../shared/temporal-definition.js";
import { isCrossFamily, recommendVerifier } from "../../../shared/verify-common.js";
import { Banner, Sheet, STEP_TYPES_UI, errorText, hashQuery } from "./ui.jsx";
import { unsupportedReasons } from "./readiness.js";
import { inputToken, stepToken } from "../../../shared/temporal-template.js";
import { TEMPLATES } from "./PipesList.jsx";
import { CommandFormSheet } from "./CommandsList.jsx";
import ProjectPicker from "../ProjectPicker.jsx";

const blank = () => ({ name: "", directory: "", inputs: [], steps: [] });
const UNITS = [[1, "sec"], [60, "min"], [3600, "hour"], [86400, "day"]];
const unitLabel = (u) => t("temporal.unit." + UNITS.find((x) => x[0] === u)[1]);
function chain(steps) { return steps.map((s, i) => ({ ...s, dependsOn: i ? [steps[i - 1].id] : [] })); }
function fromTemplate(id) {
  const tpl = TEMPLATES.find((x) => x.id === id);
  if (!tpl) return blank();
  return { ...blank(), name: tpl.id === "blank" ? "" : tpl.name, inputs: (tpl.inputs ?? []).map((x) => ({ ...x })), steps: chain(tpl.steps.map((s) => ({ ...s }))) };
}
function unitOf(seconds) { return [...UNITS].reverse().find(([u]) => seconds >= u && seconds % u === 0)?.[0] ?? 1; }
const ENGINE_LABELS = { claude: "Claude", codex: "Codex", acp: "Gemini (ACP)", opencode: "OpenCode" };
const engineLabel = (e) => ENGINE_LABELS[e] ?? e;

function dependsOnTransitively(steps, fromId, targetId) {
  const byId = new Map(steps.map((x) => [x.id, x]));
  const seen = new Set();
  const stack = [fromId];
  while (stack.length) {
    const cur = stack.pop();
    if (cur === targetId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of byId.get(cur)?.dependsOn ?? []) stack.push(d);
  }
  return false;
}

function stepSummary(step, steps, modelLabels = {}, commands = []) {
  const label = STEP_TYPES_UI[step.type]?.label ?? step.type;
  const after = step.dependsOn?.length ? t("temporal.ed.after", { list: step.dependsOn.map((d) => t("temporal.quote", { text: steps.find((x) => x.id === d)?.name || d })).join(", ") }) : t("temporal.ed.atStart");
  if (step.type === "timer") { const u = unitOf(step.seconds || 1); return `${label} · ${t("temporal.ed.waitFor", { count: (step.seconds || 0) / u, unit: unitLabel(u) })} · ${after}`; }
  if (step.type === "model" || step.type === "verify") {
    const modelText = step.model ? (modelLabels[step.model] ?? step.model) : null;
    return [label, engineLabel(step.engine), modelText, after].filter(Boolean).join(" · ");
  }
  if (step.type === "command") {
    const cmd = commands.find((c) => c.id === step.command);
    return `${label} · ${cmd?.name || step.command || t("temporal.ed.cmd.notPicked")} · ${after}`;
  }
  return `${label} · ${after}`;
}

// BUG-251 + FEAT-23.1: projects come from the server (Workspace Registry + user's sessions).
function useProjects(current, onDefault) {
  const [state, setState] = useState({ list: null, error: null, refreshing: false });
  const load = (refresh = false) => {
    if (refresh) setState((s) => ({ ...s, refreshing: true }));
    api.temporalProjects(refresh ? { refresh: true } : undefined).then((r) => {
      setState({ list: r.projects ?? [], error: null, refreshing: false });
      if (!current && r.default) onDefault(r.default);
    }, (e) => setState((s) => ({ list: s.list ?? [], error: e, refreshing: false })));
  };
  useEffect(() => { load(false); }, []);
  const list = state.list ?? [];
  const withCurrent = current && !list.some((p) => p.directory === current) ? [{ directory: current, name: projectDisplayName(current) }, ...list] : list;
  return { list: withCurrent, loading: state.list === null, refreshing: state.refreshing, error: state.error, refresh: () => load(true) };
}

// Безопасный числовой ввод: позволяет стереть поле при редактировании без записи 0/NaN в черновик.
function NumInput({ value, onNumber, class: cls = "t-input", ...rest }) {
  const [text, setText] = useState(() => (value == null ? "" : String(value)));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value == null ? "" : String(value));
  }, [value]);
  return (
    <input
      {...rest}
      type="number"
      class={cls}
      value={text}
      onFocus={() => { focused.current = true; }}
      onBlur={() => {
        focused.current = false;
        const trimmed = text.trim();
        const n = Number(trimmed);
        if (!trimmed || !Number.isFinite(n)) setText(value == null ? "" : String(value));
      }}
      onInput={(e) => {
        const raw = e.currentTarget.value;
        setText(raw);
        const trimmed = raw.trim();
        if (!trimmed) return;
        const n = Number(trimmed);
        if (Number.isFinite(n)) onNumber(n);
      }}
    />
  );
}

function StepCard({
  step, index, steps, open, onToggle, onChange, onMove, onRemove, errors,
  engines, subscriptionModels, modelLabels = {}, inputs = [], codexTextOnly = false,
  commands = [], commandsLoading = false, commandsError = null, isAdmin = false, ledger = "postgres", onCreateCommand,
  verifyAvailable, verifyModels, openspecChanges = [],
}) {
  const ty = STEP_TYPES_UI[step.type] ?? { icon: "?", label: step.type };
  const unsupported = unsupportedReasons(
    { inputs: [], steps: [step] },
    subscriptionModels,
    { ledger, commands: commandsLoading ? undefined : commands, verifyAvailable, verifyModels },
  );
  const bad = errors.length > 0;
  const earlier = steps.slice(0, index);
  const depIds = Array.isArray(step.dependsOn) ? step.dependsOn : [];
  const depCandidates = steps.filter((x, i) => i < index || depIds.includes(x.id));
  const outputSteps = earlier.filter((x) => x.type === "model" || x.type === "command");
  const modelAncestors = earlier.filter((x) => x.type === "model");
  const cmdAncestors = earlier.filter((x) => x.type === "command");
  const unit = unitOf(step.seconds || 60);
  const selectedCmd = step.type === "command" ? commands.find((c) => c.id === step.command) ?? null : null;
  const effVerifyModels = verifyModels && Object.keys(verifyModels).length ? verifyModels : (subscriptionModels ?? {});
  const targetStepObj = step.type === "verify" && step.targetStep ? modelAncestors.find((x) => x.id === step.targetStep) ?? null : null;
  const verifyCross = targetStepObj ? isCrossFamily(targetStepObj.engine, step.engine) : null;
  return (
    <div class={"t-stepc" + (open ? " is-open" : "") + (bad ? " is-bad" : unsupported.length ? " is-warn" : "")}>
      <div class="t-row t-nowrap">
        <span class="t-typeic" aria-hidden="true">{ty.icon}</span>
        <button type="button" class="t-stepc-head" aria-expanded={open} onClick={onToggle}>
          <b>{step.name || t("temporal.untitled")}</b><span class="t-meta">{stepSummary(step, steps, modelLabels, commands)}</span>
        </button>
        <button type="button" class="t-iconbtn" aria-label={t("temporal.ed.up", { name: step.name || index + 1 })} disabled={index === 0} onClick={() => onMove(-1)}>↑</button>
        <button type="button" class="t-iconbtn" aria-label={t("temporal.ed.down", { name: step.name || index + 1 })} disabled={index === steps.length - 1} onClick={() => onMove(1)}>↓</button>
        <button type="button" class="t-iconbtn t-danger-text" aria-label={t("temporal.ed.removeStep", { n: index + 1 })} onClick={onRemove}>✕</button>
      </div>
      {errors.map((e) => <p key={e} class="t-err-text">✕ {e}</p>)}
      {unsupported.map((e) => <p key={e} class="t-warn-text">⚠ {e}</p>)}
      {open && (
        <div class="t-stepc-body">
          <label class="t-field"><span>{t("temporal.ed.stepName")}</span>
            <input class="t-input" aria-label={t("temporal.ed.stepNameAria", { n: index + 1 })} maxLength={160} value={step.name} onInput={(e) => onChange({ name: e.currentTarget.value })} /></label>
          {step.type === "timer" && (
            <div class="t-field"><span>{t("temporal.ed.wait")}</span>
              <div class="t-row t-nowrap">
                <NumInput class="t-input t-num" min="1" aria-label={t("temporal.ed.wait")} value={(step.seconds || 0) / unit}
                  onNumber={(n) => onChange({ seconds: Math.round(n * unit) })} />
                <select class="t-input t-auto" aria-label={t("temporal.ed.waitUnit")} value={unit} onChange={(e) => onChange({ seconds: Math.round((step.seconds || 0) / unit * Number(e.currentTarget.value)) })}>
                  {UNITS.map(([u]) => <option key={u} value={u}>{unitLabel(u)}</option>)}</select>
              </div><span class="t-help">{t("temporal.ed.waitHelp")}</span></div>
          )}
          {step.type === "model" && (
            <>
              <div class="t-two">
                <label class="t-field"><span>{t("temporal.ed.engine")}</span>
                  <select class="t-input" aria-label={t("temporal.ed.engine")} value={step.engine} onChange={(e) => {
                    const nextEng = e.currentTarget.value;
                    onChange({ engine: nextEng, model: subscriptionModels?.[nextEng]?.[0] ?? "" });
                  }}>
                    {[...new Set([...engines, step.engine])].map((x) => <option key={x} value={x} disabled={!engines.includes(x)}>{engineLabel(x)}{engines.includes(x) ? "" : t("temporal.ed.unavailable")}</option>)}</select></label>
                <label class="t-field"><span>{t("temporal.ed.subModel")}</span>
                  <select class="t-input" aria-label={t("temporal.ed.subModel")} value={step.model ?? ""} onChange={(e) => onChange({ model: e.currentTarget.value })}>
                    {!step.model && <option value="" disabled>—</option>}
                    {[...new Set([...(subscriptionModels?.[step.engine] ?? []), step.model].filter(Boolean))].map((m) => <option key={m} value={m} disabled={!subscriptionModels?.[step.engine]?.includes(m)}>{modelLabels[m] ?? m}</option>)}</select></label>
              </div>
              <label class="t-field"><span>{t("temporal.ed.instrLabel")}</span>
                <textarea class="t-input" rows="5" maxLength={16000} aria-label={t("temporal.ed.instrAria")} placeholder={t("temporal.ed.instrPh")} value={step.instruction} onInput={(e) => onChange({ instruction: e.currentTarget.value })} /></label>
              {(inputs.length > 0 || outputSteps.length > 0) && (
                <div class="t-field"><span class="t-small">{t("temporal.ed.insert")}</span>
                  <div class="t-tokens">
                    {inputs.map((x) => <button key={x.name} type="button" class="t-token" onClick={() => onChange({ instruction: (step.instruction || "") + inputToken(x.name) })}>{t("temporal.ed.tokInput", { name: x.name })}</button>)}
                    {outputSteps.map((x) => <button key={x.id} type="button" class="t-token" onClick={() => onChange({ instruction: (step.instruction || "") + stepToken(x.id) })}>{t(x.type === "command" ? "temporal.ed.cmd.tokOutput" : "temporal.ed.tokAnswer", { name: x.name || x.id })}</button>)}
                  </div></div>)}
              <p class="t-help">{t("temporal.ed.modelHelp")}{step.engine === "codex" && codexTextOnly ? t("temporal.ed.codexText") : ""}{step.engine === "acp" && codexTextOnly ? t("temporal.ed.acpTenantText") : ""}</p>
              {/* FEAT-20.7: шаг в отдельной рабочей копии запуска */}
              <label class="t-check wt-check" data-req="FEAT-20.7">
                <input type="checkbox" aria-label={t("temporal.ed.worktree")} checked={Boolean(step.worktree)} disabled={step.engine === "codex" && codexTextOnly}
                  onChange={(e) => onChange({ worktree: e.currentTarget.checked })} />
                <span>{t("temporal.ed.worktree")} <small class="t-help">{step.engine === "codex" && codexTextOnly ? t("temporal.ed.worktreeCodexRo") : t("temporal.ed.worktreeHelp")}</small></span>
              </label>
              <div class="t-two">
                <label class="t-field"><span>{t("temporal.ed.timeout")}</span>
                  <NumInput min="1" max="60" aria-label={t("temporal.ed.timeoutAria")} value={Math.round((step.timeoutSeconds || 60) / 60)} onNumber={(n) => onChange({ timeoutSeconds: Math.round(n * 60) })} /></label>
                <label class="t-field"><span>{t("temporal.ed.attempts")}</span>
                  <NumInput min="1" max="10" aria-label={t("temporal.ed.attempts")} value={step.maxAttempts} onNumber={(n) => onChange({ maxAttempts: Math.round(n) })} /></label>
              </div>
            </>
          )}
          {step.type === "verify" && (
            <>
              <div class="t-two">
                <label class="t-field"><span>{t("temporal.verify.engine")}</span>
                  <select class="t-input" aria-label={t("temporal.verify.engine")} value={step.engine} onChange={(e) => {
                    const nextEng = e.currentTarget.value;
                    onChange({ engine: nextEng, model: effVerifyModels?.[nextEng]?.[0] ?? (nextEng === "opencode" ? "project-default" : "") });
                  }}>
                    {[...new Set([...engines, step.engine].filter(Boolean))].map((x) => (
                      <option key={x} value={x} disabled={!engines.includes(x)}>
                        {engineLabel(x)}{targetStepObj ? (isCrossFamily(targetStepObj.engine, x) ? t("review.verify.optCross") : t("review.verify.optSame")) : ""}{engines.includes(x) ? "" : t("temporal.ed.unavailable")}
                      </option>
                    ))}
                  </select></label>
                <label class="t-field"><span>{t("temporal.verify.model")}</span>
                  <select class="t-input" aria-label={t("temporal.verify.model")} value={step.model ?? ""} onChange={(e) => onChange({ model: e.currentTarget.value })}>
                    {!step.model && <option value="" disabled>—</option>}
                    {[...new Set([...(effVerifyModels?.[step.engine] ?? []), step.model].filter(Boolean))].map((m) => (
                      <option key={m} value={m} disabled={Boolean(effVerifyModels?.[step.engine]?.length) && !effVerifyModels?.[step.engine]?.includes(m)}>
                        {modelLabels[m] ?? m}
                      </option>
                    ))}
                  </select></label>
              </div>
              {verifyCross === true && (
                <p class="t-ok-text t-small" data-testid="verify-cross-badge">{t("temporal.verify.crossBadge", { author: engineLabel(targetStepObj.engine), verifier: engineLabel(step.engine) })}</p>
              )}
              {verifyCross === false && (
                <div class="t-verify-same" data-testid="verify-same-warning">
                  <p class="t-warn-text">{t("temporal.verify.sameWarn", { name: targetStepObj.name || targetStepObj.id })}</p>
                  <label class="t-check">
                    <input type="checkbox" aria-label={t("temporal.verify.allowSameAria")} checked={Boolean(step.allowSameFamily)}
                      onChange={(e) => onChange({ allowSameFamily: e.currentTarget.checked || undefined })} />
                    <span>{t("temporal.verify.allowSame")}</span>
                  </label>
                </div>
              )}
              <div class="t-two">
                <label class="t-field"><span>{t("temporal.verify.targetStep")}</span>
                  <select class="t-input" aria-label={t("temporal.verify.targetStepAria")} value={step.targetStep ?? ""} onChange={(e) => {
                    const v = e.currentTarget.value || undefined;
                    const patch = { targetStep: v };
                    if ((step.onFail ?? "approve") === "approve") {
                      patch.reworkTarget = v;
                      patch.maxReworks = v ? (step.maxReworks ?? 3) : undefined;
                    }
                    onChange(patch);
                  }}>
                    <option value="">{t("temporal.verify.targetWhole")}</option>
                    {modelAncestors.map((x) => <option key={x.id} value={x.id}>{t("temporal.quote", { text: x.name || x.id })} ({engineLabel(x.engine)})</option>)}
                  </select></label>
                <label class="t-field"><span>{t("temporal.verify.testStep")} <span class="t-muted t-small">{t("temporal.sup.optional")}</span></span>
                  <select class="t-input" aria-label={t("temporal.verify.testStep")} value={step.testStep ?? ""} onChange={(e) => onChange({ testStep: e.currentTarget.value || undefined })}>
                    <option value="">{t("temporal.verify.testStepNone")}</option>
                    {cmdAncestors.map((x) => <option key={x.id} value={x.id}>{t("temporal.quote", { text: x.name || x.id })}</option>)}
                  </select></label>
              </div>
              <div class="t-two">
                <label class="t-field"><span>{t("temporal.verify.onFail")}</span>
                  <select class="t-input" aria-label={t("temporal.verify.onFailAria")} value={step.onFail ?? "approve"} onChange={(e) => {
                    const pol = e.currentTarget.value;
                    onChange({
                      onFail: pol,
                      ...(pol === "approve" && step.targetStep ? { reworkTarget: step.targetStep, maxReworks: step.maxReworks ?? 3 } : { reworkTarget: undefined }),
                    });
                  }}>
                    <option value="approve">{t("temporal.verify.policy.approve")}</option>
                    <option value="block">{t("temporal.verify.policy.block")}</option>
                    <option value="report">{t("temporal.verify.policy.report")}</option>
                  </select></label>
                {(step.onFail ?? "approve") === "approve" && step.targetStep && (
                  <label class="t-field"><span>{t("temporal.verify.maxReworks")}</span>
                    <NumInput min="1" max="3" aria-label={t("temporal.verify.maxReworksAria")} value={step.maxReworks ?? 3}
                      onNumber={(n) => onChange({ maxReworks: Math.min(3, Math.max(1, Math.round(n))) })} /></label>
                )}
              </div>
              <div class="t-field">
                <label class="t-field" style="margin:0"><span>{t("temporal.verify.openspec")} <span class="t-muted t-small">{t("temporal.sup.optional")}</span></span>
                  <input class="t-input t-mono" maxLength={120} aria-label={t("temporal.verify.openspec")}
                    list={`openspec-changes-${step.id}`}
                    placeholder={t("temporal.verify.openspecPlaceholder")}
                    value={step.openspecChange ?? ""}
                    onInput={(e) => onChange({ openspecChange: e.currentTarget.value.trim() || undefined })} /></label>
                {openspecChanges.length > 0 && (
                  <>
                    <datalist id={`openspec-changes-${step.id}`}>
                      {openspecChanges.map((ch) => (
                        <option key={ch.id} value={ch.id}>{ch.title ? `${ch.id} — ${ch.title}` : ch.id}</option>
                      ))}
                    </datalist>
                    <div class="t-tokens" role="group" aria-label={t("temporal.verify.openspecActiveAria")}>
                      <button type="button" class={"t-token" + (!step.openspecChange ? " is-on" : "")}
                        onClick={() => onChange({ openspecChange: undefined })}>{t("temporal.verify.openspecAuto")}</button>
                      {openspecChanges.slice(0, 8).map((ch) => (
                        <button key={ch.id} type="button"
                          class={"t-token" + (step.openspecChange === ch.id ? " is-on" : "")}
                          title={ch.title || ch.id}
                          onClick={() => onChange({ openspecChange: ch.id })}>
                          {ch.id}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <label class="t-field"><span>{t("temporal.verify.criteria")} <span class="t-muted t-small">{t("temporal.sup.optional")}</span></span>
                <textarea class="t-input" rows="3" maxLength={4000} aria-label={t("temporal.verify.criteriaAria")} placeholder={t("temporal.verify.criteriaPlaceholder")} value={step.criteria ?? ""}
                  onInput={(e) => onChange({ criteria: e.currentTarget.value })} /></label>
              {(inputs.length > 0 || outputSteps.length > 0) && (
                <div class="t-field"><span class="t-small">{t("temporal.verify.insertCriteria")}</span>
                  <div class="t-tokens">
                    {inputs.map((x) => <button key={x.name} type="button" class="t-token" onClick={() => onChange({ criteria: (step.criteria || "") + inputToken(x.name) })}>{t("temporal.ed.tokInput", { name: x.name })}</button>)}
                    {outputSteps.map((x) => <button key={x.id} type="button" class="t-token" onClick={() => onChange({ criteria: (step.criteria || "") + stepToken(x.id) })}>{t(x.type === "command" ? "temporal.ed.cmd.tokOutput" : "temporal.ed.tokAnswer", { name: x.name || x.id })}</button>)}
                  </div></div>)}
              <p class="t-help">{t("temporal.verify.stepHelp")}</p>
              <div class="t-two">
                <label class="t-field"><span>{t("temporal.verify.timeoutMin")}</span>
                  <NumInput min="1" max="30" aria-label={t("temporal.verify.timeoutAria")} value={Math.round((step.timeoutSeconds || 300) / 60)} onNumber={(n) => onChange({ timeoutSeconds: Math.round(n * 60) })} /></label>
                <label class="t-field"><span>{t("temporal.ed.attempts")}</span>
                  <NumInput min="1" max="5" aria-label={t("temporal.verify.attemptsAria")} value={step.maxAttempts ?? 2} onNumber={(n) => onChange({ maxAttempts: Math.round(n) })} /></label>
              </div>
            </>
          )}
          {step.type === "command" && (
            <>
              {commandsError && (
                <Banner tone="err" icon="⚠" title={t("temporal.ed.cmd.catalogUnavailable")}>
                  {errorText(commandsError)}
                </Banner>
              )}
              {!commandsLoading && !commandsError && commands.length === 0 ? (
                <div class="t-cmd-empty" data-testid="command-empty-catalog">
                  <b>{isAdmin ? t("temporal.cmd.empty") : t("temporal.ed.cmd.noAvail")}</b>
                  <p class="t-help">
                    {isAdmin
                      ? t("temporal.ed.cmd.emptyAdmin")
                      : t("temporal.ed.cmd.emptyUser")}
                  </p>
                  {isAdmin && (
                    <div class="t-row">
                      <button type="button" class="t-btn t-primary t-tight" data-action="quick-new-command"
                        onClick={() => onCreateCommand?.(step.id)}>{t("temporal.ed.cmd.quickNew")}</button>
                      <a class="t-btn t-tight" href="#/temporal/commands">{t("temporal.ed.cmd.openTab")}</a>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div class="t-field">
                    <span>{t("temporal.ed.cmd.selectLabel")}</span>
                    <div class="t-row t-nowrap">
                      <select class="t-input" aria-label={t("temporal.ed.cmd.selectLabel")} disabled={commandsLoading} value={step.command ?? ""}
                        onChange={(e) => {
                          const nextId = e.currentTarget.value;
                          const nextCmd = commands.find((c) => c.id === nextId);
                          onChange({
                            command: nextId,
                            args: {},
                            ...(nextCmd?.timeoutSeconds ? { timeoutSeconds: nextCmd.timeoutSeconds } : {}),
                          });
                        }}>
                        <option value="" disabled>{commandsLoading ? t("temporal.ed.cmd.loading") : t("temporal.ed.cmd.pick")}</option>
                        {step.command && !commands.some((c) => c.id === step.command) && (
                          <option value={step.command}>{t("temporal.ed.cmd.missingOpt", { id: step.command })}</option>
                        )}
                        {commands.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.kind === "temporal-workflow" ? t("temporal.cmd.kindWf") : "exec"})
                          </option>
                        ))}
                      </select>
                      {isAdmin && (
                        <button type="button" class="t-btn t-tight" data-action="quick-new-command"
                          onClick={() => onCreateCommand?.(step.id)}>{t("temporal.ed.cmd.quickNew")}</button>
                      )}
                    </div>
                  </div>

                  {selectedCmd && (
                    <div class="t-cmd-preview" data-testid="command-preview">
                      <div class="t-cmd-preview-head">
                        <b>{t("temporal.ed.cmd.previewTitle")}</b>
                        <span class="t-pill t-off">{selectedCmd.kind === "temporal-workflow" ? t("temporal.cmd.kindWf") : t("temporal.ed.cmd.scriptBadge")}</span>
                      </div>
                      {selectedCmd.description && <p class="t-meta">{selectedCmd.description}</p>}
                      {isAdmin && selectedCmd.kind === "exec" && selectedCmd.exec && (
                        <code class="t-cmd-line">
                          {selectedCmd.exec.file}{selectedCmd.exec.argv?.length ? " " + selectedCmd.exec.argv.join(" ") : ""}
                        </code>
                      )}
                      {isAdmin && selectedCmd.kind === "temporal-workflow" && selectedCmd.temporal && (
                        <code class="t-cmd-line">
                          {selectedCmd.temporal.address} · {selectedCmd.temporal.namespace} ·{" "}
                          {selectedCmd.temporal.schedule
                            ? `schedule: ${selectedCmd.temporal.schedule}`
                            : `workflow: ${selectedCmd.temporal.workflow} (${selectedCmd.temporal.taskQueue})`}
                        </code>
                      )}
                    </div>
                  )}

                  {selectedCmd?.params?.length > 0 && (
                    <div class="t-cmd-params">
                      {selectedCmd.params.map((p) => {
                        const val = step.args?.[p.name] ?? "";
                        const setVal = (next) => onChange({ args: { ...(step.args ?? {}), [p.name]: next } });
                        return (
                          <div class="t-field" key={p.name}>
                            <span>
                              <span class="t-mono">{p.name}</span>
                              {p.required && <span class="t-err-text"> *</span>}
                              {p.description && <span class="t-muted t-small"> — {p.description}</span>}
                            </span>
                            <input class="t-input t-mono" maxLength={500} aria-label={t("temporal.ed.cmd.paramAria", { name: p.name })}
                              placeholder={p.pattern ? t("temporal.ed.cmd.paramPatternPh", { pattern: p.pattern }) : t("temporal.ed.cmd.paramPh")}
                              value={val} onInput={(e) => setVal(e.currentTarget.value)} />
                            {(inputs.length > 0 || outputSteps.length > 0) && (
                              <div class="t-tokens">
                                {inputs.map((x) => (
                                  <button key={x.name} type="button" class="t-token"
                                    onClick={() => setVal(val + inputToken(x.name))}>{t("temporal.ed.tokInput", { name: x.name })}</button>
                                ))}
                                {outputSteps.map((x) => (
                                  <button key={x.id} type="button" class="t-token"
                                    onClick={() => setVal(val + stepToken(x.id))}>{t("temporal.ed.cmd.tokOutput", { name: x.name || x.id })}</button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              <div class="t-two">
                <label class="t-field"><span>{t("temporal.ed.cmd.timeout")}</span>
                  <NumInput min="1" max="86400" aria-label={t("temporal.ed.cmd.timeoutAria")}
                    value={step.timeoutSeconds ?? 300}
                    onNumber={(n) => onChange({ timeoutSeconds: Math.round(n) })} /></label>
                <label class="t-field"><span>{t("temporal.ed.attempts")}</span>
                  <NumInput min="1" max="10" aria-label={t("temporal.ed.cmd.attemptsAria")}
                    value={step.maxAttempts ?? 1}
                    onNumber={(n) => onChange({ maxAttempts: Math.round(n) })} /></label>
              </div>
              <label class="t-field"><span>{t("temporal.ed.cmd.successWhen")}</span>
                <select class="t-input" aria-label={t("temporal.ed.cmd.successWhenAria")} value={step.successWhen ?? "exit0"}
                  onChange={(e) => onChange({ successWhen: e.currentTarget.value })}>
                  <option value="exit0">{t("temporal.ed.cmd.exit0")}</option>
                  <option value="always">{t("temporal.ed.cmd.always")}</option>
                </select>
              </label>
            </>
          )}
          {step.type === "condition" && (
            <div class="t-two">
              <label class="t-field"><span>{t("temporal.ed.check")}</span>
                <select class="t-input" aria-label={t("temporal.ed.check")} value={(step.check?.source ?? "step") + ":" + (step.check?.ref ?? "")}
                  onChange={(e) => { const [source, ref] = e.currentTarget.value.split(":"); onChange({ check: { op: "contains", value: "", ...step.check, source, ref } }); }}>
                  <option value="step:" disabled>{t("temporal.ed.choose")}</option>
                  {outputSteps.map((x) => <option key={x.id} value={"step:" + x.id}>{t("temporal.ed.outputOf", { name: x.name || x.id })}</option>)}
                  {inputs.map((x) => <option key={x.name} value={"input:" + x.name}>{t("temporal.ed.inputOf", { name: x.name })}</option>)}
                </select></label>
              <label class="t-field"><span>{t("temporal.ed.condition")}</span>
                <select class="t-input" aria-label={t("temporal.ed.opAria")} value={step.check?.op ?? "contains"} onChange={(e) => onChange({ check: { source: "step", ref: "", value: "", ...step.check, op: e.currentTarget.value } })}>
                  {["contains", "not_contains", "equals", "yes", "no"].map((op) => <option key={op} value={op}>{t("temporal.ed.op." + op)}</option>)}</select></label>
              {!["yes", "no"].includes(step.check?.op) && <label class="t-field"><span>{t("temporal.ed.value")}</span>
                <input class="t-input" aria-label={t("temporal.ed.valueAria")} maxLength={500} value={step.check?.value ?? ""} onInput={(e) => onChange({ check: { source: "step", ref: "", op: "contains", ...step.check, value: e.currentTarget.value } })} /></label>}
              <span class="t-help">{t("temporal.ed.condHelp")}</span>
            </div>
          )}
          {step.type === "artifact" && (
            <div class="t-two">
              <label class="t-field"><span>{t("temporal.ed.saveAnswer")}</span>
                <select class="t-input" aria-label={t("temporal.ed.saveAnswerAria")} value={step.source ?? ""} onChange={(e) => onChange({ source: e.currentTarget.value })}>
                  <option value="" disabled>{t("temporal.ed.chooseStep")}</option>
                  {outputSteps.map((x) => <option key={x.id} value={x.id}>{t("temporal.quote", { text: x.name || x.id })}</option>)}
                </select></label>
              <label class="t-field"><span>{t("temporal.ed.fileName")}</span>
                <input class="t-input" aria-label={t("temporal.ed.fileName")} maxLength={100} placeholder={t("temporal.ed.defaultFile")} value={step.filename ?? ""} onInput={(e) => onChange({ filename: e.currentTarget.value })} />
                <span class="t-help">{t("temporal.ed.fileHelp")}</span></label>
            </div>
          )}
          {step.type === "approval" && earlier.some((x) => x.type === "model") && (
            <div class="t-two">
              <label class="t-field"><span>{t("temporal.ed.reworkLabel")}</span>
                <select class="t-input" aria-label={t("temporal.ed.reworkAria")} value={step.reworkTarget ?? ""} onChange={(e) => {
                  const v = e.currentTarget.value;
                  onChange(v ? { reworkTarget: v, maxReworks: step.maxReworks ?? 3 } : { reworkTarget: undefined, maxReworks: undefined });
                }}>
                  <option value="">{t("temporal.ed.reworkNone")}</option>
                  {earlier.filter((x) => x.type === "model").map((x) => <option key={x.id} value={x.id}>{t("temporal.quote", { text: x.name || x.id })}</option>)}
                </select></label>
              {step.reworkTarget && (
                <label class="t-field"><span>{t("temporal.ed.reworkMaxLabel")}</span>
                  <NumInput min="1" max="3" aria-label={t("temporal.ed.reworkMaxAria")} value={step.maxReworks ?? 3}
                    onNumber={(n) => onChange({ maxReworks: Math.round(n) })} /></label>
              )}
            </div>
          )}
          {step.type === "parallel" && (
            <label class="t-field"><span>{t("temporal.ed.whenNext")}</span>
              <select class="t-input" aria-label={t("temporal.ed.joinAria")} value={step.join} onChange={(e) => onChange({ join: e.currentTarget.value })}>
                <option value="all-success">{t("temporal.ed.join.all")}</option><option value="collect-results">{t("temporal.ed.join.collect")}</option></select></label>
          )}
          {depCandidates.length > 0 && (
            <div class="t-field"><span>{t("temporal.ed.startAfter")}</span>
              <div class="t-chips" role="group" aria-label={t("temporal.ed.startAfterAria", { n: index + 1 })}>
                {depCandidates.map((x) => {
                  const on = depIds.includes(x.id);
                  const wouldCycle = !on && dependsOnTransitively(steps, x.id, step.id);
                  return (
                    <button
                      key={x.id}
                      type="button"
                      class={"t-chip" + (on ? " is-on" : "")}
                      aria-pressed={on}
                      disabled={wouldCycle}
                      title={wouldCycle ? t("temporal.val.cycle") : undefined}
                      onClick={() => {
                        if (wouldCycle) return;
                        onChange({ dependsOn: on ? depIds.filter((d) => d !== x.id) : [...depIds, x.id] });
                      }}
                    >
                      {x.name || x.id}
                    </button>
                  );
                })}
              </div>
              <span class="t-help">{depIds.length ? t("temporal.ed.depsHelp") : t("temporal.ed.noDepsHelp")}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AddMenu({ onAdd, onClose, engines, subscriptionModels, ledger = "postgres", verifyAvailable, verifyModels }) {
  const noModels = ledger === "none" || !engines.some((e) => subscriptionModels?.[e]?.length);
  const modelHelp = ledger === "none"
    ? t("temporal.ed.add.modelNoLedgerFull")
    : noModels
      ? t("temporal.ed.add.modelOff")
      : t("temporal.ed.add.modelWithGemini");
  const effVerifyModels = verifyModels && Object.keys(verifyModels).length ? verifyModels : (subscriptionModels ?? {});
  const noVerify = verifyAvailable === false || (!engines.some((e) => effVerifyModels?.[e]?.length) && !engines.includes("opencode"));
  const verifyHelp = verifyAvailable === false
    ? t("temporal.verify.addUnavailable")
    : noVerify
      ? t("temporal.verify.addNoEngines")
      : t("temporal.verify.addHelp");
  const opt = (type, text, disabled) => (
    <button key={type} type="button" class="t-tile" aria-disabled={disabled ? "true" : undefined} data-type={type}
      onClick={() => !disabled && onAdd(type)}>
      <span class="t-typeic" aria-hidden="true">{STEP_TYPES_UI[type].icon}</span>
      <span><b>{STEP_TYPES_UI[type].label}</b><small>{text}</small></span>
    </button>
  );
  return (
    <div class="t-addmenu">
      <h3>{t("temporal.ed.addWhich")}</h3>
      <div class="t-tiles">
        {opt("command", t("temporal.ed.add.commandCatalog"))}
        {opt("timer", t("temporal.ed.add.timer"))}
        {opt("approval", t("temporal.ed.add.approval"))}
        {opt("model", modelHelp, noModels)}
        {opt("verify", verifyHelp, noVerify)}
        {opt("parallel", t("temporal.ed.add.parallel"))}
        {opt("condition", t("temporal.ed.add.condition"))}
        {opt("artifact", t("temporal.ed.add.artifact"))}
      </div>
      <button type="button" class="t-btn t-ghost" onClick={onClose}>{t("temporal.cancel")}</button>
    </div>
  );
}

export default function DefinitionEditor({
  record = null, engines = [], pipelineAvailable = false, schedulesAvailable = false,
  subscriptionModels, modelLabels = {}, codexTextOnly = false, ledger = "postgres",
  verifyAvailable, verifyModels, onSaved = null,
}) {
  const [saved, setSaved] = useState(record);
  const [draft, setDraft] = useState(() => structuredClone(record?.draft ?? fromTemplate(hashQuery().get("template"))));
  const [dirty, setDirty] = useState(!record && !!hashQuery().get("template"));
  const [status, setStatus] = useState(record ? "saved" : "new"); // new | saving | saved | error | conflict
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(() => (record ? null : draft.steps[0]?.id ?? null)), [adding, setAdding] = useState(false);
  const [showIssues, setShowIssues] = useState(false), [removed, setRemoved] = useState(null);
  const [deleting, setDeleting] = useState(null); // BUG-264 п.6: null | { busy, error, gone }
  const [cmdState, setCmdState] = useState({ list: null, error: null });
  const [creatingCmdFor, setCreatingCmdFor] = useState(null); // stepId | null
  const [allowedRoots, setAllowedRoots] = useState([]);
  const [openspecChanges, setOpenspecChanges] = useState([]);
  const openspecCache = useRef(new Map());
  const savedAt = useRef(record ? new Date() : null);
  const latest = useRef({ draft, saved, dirty });
  latest.current = { draft, saved, dirty };
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const modelEngines = engines.filter((e) => subscriptionModels?.[e]?.length);
  const effVerifyModels = verifyModels && Object.keys(verifyModels).length ? verifyModels : (subscriptionModels ?? {});
  const isAdmin = me.value?.role === "admin";
  const hasVerifyStep = draft.steps.some((s) => s.type === "verify");

  useEffect(() => {
    const dir = draft.directory?.trim();
    if (!hasVerifyStep || !dir) {
      setOpenspecChanges([]);
      return undefined;
    }
    if (openspecCache.current.has(dir)) {
      setOpenspecChanges(openspecCache.current.get(dir));
      return undefined;
    }
    let alive = true;
    api.specsList(dir, { drift: false }).then((r) => {
      const list = Array.isArray(r?.changes) ? r.changes : [];
      openspecCache.current.set(dir, list);
      if (alive) setOpenspecChanges(list);
    }, () => {
      if (alive) setOpenspecChanges([]);
    });
    return () => { alive = false; };
  }, [hasVerifyStep, draft.directory]);

  function loadCommands() {
    api.temporalCommands().then(
      (r) => setCmdState({ list: r?.items ?? [], error: null }),
      (e) => setCmdState({ list: [], error: e }),
    );
  }
  useEffect(() => { loadCommands(); }, []);

  function openQuickCreateCommand(stepId) {
    setCreatingCmdFor(stepId);
    if (isAdmin && !allowedRoots.length) {
      api.adminTemporalCommands().then((r) => {
        if (Array.isArray(r?.allowedRoots)) setAllowedRoots(r.allowedRoots);
      }, () => {});
    }
  }

  useEffect(() => {
    const before = (e) => { if (latest.current.dirty) { e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", before);
    setLeaveGuard(() => !latest.current.dirty || globalThis.confirm(t("temporal.ed.leave")));
    return () => { removeEventListener("beforeunload", before); setLeaveGuard(null); };
  }, []);

  const canSave = draft.name.trim() && draft.directory.trim();
  const savingRef = useRef(null);
  async function save() {
    if (savingRef.current) {
      const prev = await savingRef.current;
      if (!latest.current.dirty) return prev;
    }
    const { draft: d, saved: s } = latest.current;
    if (!d.name.trim() || !d.directory.trim()) return s;
    setStatus("saving");
    const p = (async () => {
      try {
        const next = s ? await api.temporalSave(s.id, s.revision, d) : await api.temporalCreate(d);
        latest.current.saved = next;
        setSaved(next); savedAt.current = new Date();
        if (latest.current.draft === d) { latest.current.dirty = false; setDirty(false); }
        setStatus("saved"); setError("");
        if (!s && typeof history !== "undefined") history.replaceState(history.state ?? null, "", "#/temporal/pipe/" + encodeURIComponent(next.id));
        onSavedRef.current?.(next);
        return next;
      } catch (e) {
        if (e.status === 409) setStatus("conflict");
        else { setStatus("error"); setError(errorText(e)); }
        return null;
      } finally {
        if (savingRef.current === p) savingRef.current = null;
      }
    })();
    savingRef.current = p;
    return p;
  }
  // Autosave 1.2 s after the last change.
  useEffect(() => {
    if (!dirty || !canSave || status === "conflict") return undefined;
    const timer = setTimeout(save, 1200);
    return () => clearTimeout(timer);
  }, [draft, dirty, status]);

  const commands = cmdState.list ?? [];
  const commandsLoading = cmdState.list === null;

  function update(fields) { setDraft((d) => ({ ...d, ...fields })); setDirty(true); setMessage(""); }
  function setSteps(steps) { update({ steps }); }
  function patch(id, p) { setSteps(draft.steps.map((s) => (s.id === id ? { ...s, ...p } : s))); }
  function addStep(type) {
    let n = draft.steps.length + 1; while (draft.steps.some((s) => s.id === "step" + n)) n++;
    const id = "step" + n;
    const last = draft.steps.at(-1);
    const lastOut = [...draft.steps].reverse().find((x) => x.type === "model" || x.type === "command")?.id ?? "";
    const lastModel = [...draft.steps].reverse().find((x) => x.type === "model") ?? null;
    const lastCmd = [...draft.steps].reverse().find((x) => x.type === "command") ?? null;
    const firstCmd = commands[0];
    let verifyDefaults = {};
    if (type === "verify") {
      const candidates = engines
        .map((eid) => ({ id: eid, models: effVerifyModels?.[eid] ?? [], defaultModel: effVerifyModels?.[eid]?.[0] ?? null }))
        .filter((c) => c.models.length > 0 || c.id === "opencode");
      const rec = recommendVerifier(lastModel?.engine ?? null, candidates);
      const vEng = rec?.engine ?? candidates[0]?.id ?? engines[0] ?? "codex";
      const vMod = rec?.model ?? effVerifyModels?.[vEng]?.[0] ?? (vEng === "opencode" ? "project-default" : "");
      verifyDefaults = {
        engine: vEng,
        model: vMod,
        onFail: "approve",
        criteria: "",
        timeoutSeconds: 300,
        maxAttempts: 2,
        ...(lastModel ? { targetStep: lastModel.id, reworkTarget: lastModel.id, maxReworks: 3 } : {}),
        ...(lastCmd ? { testStep: lastCmd.id } : {}),
      };
    }
    const step = { id, type, name: STEP_TYPES_UI[type].label, dependsOn: last ? (type === "parallel" ? draft.steps.map((s) => s.id).filter((x) => !draft.steps.some((o) => o.dependsOn.includes(x))) : [last.id]) : [],
      ...(type === "model" ? { engine: modelEngines[0] ?? "opencode", model: subscriptionModels?.[modelEngines[0]]?.[0] ?? "project-default", instruction: "", timeoutSeconds: 600, maxAttempts: 2 } : {}),
      ...(type === "verify" ? verifyDefaults : {}),
      ...(type === "command" ? { command: firstCmd?.id ?? "", args: {}, timeoutSeconds: firstCmd?.timeoutSeconds ?? 300, maxAttempts: 1, successWhen: "exit0" } : {}),
      ...(type === "timer" ? { seconds: 60 } : {}), ...(type === "parallel" ? { join: "all-success" } : {}),
      ...(type === "condition" ? { check: { source: "step", ref: lastOut, op: "contains", value: "" } } : {}),
      ...(type === "artifact" ? { source: lastOut, filename: t("temporal.ed.defaultFile") } : {}) };
    setSteps([...draft.steps, step]); setOpen(id); setAdding(false);
  }
  function move(index, delta) {
    const steps = draft.steps.slice(); const [s] = steps.splice(index, 1); steps.splice(index + delta, 0, s);
    // Keep the simple chain simple: a step that followed its neighbour keeps following whoever is above it now.
    const wasChain = draft.steps.every((x, i) => i === 0 ? !x.dependsOn.length : x.dependsOn.length === 1 && x.dependsOn[0] === draft.steps[i - 1].id);
    setSteps(wasChain ? chain(steps) : steps);
  }
  function remove(index) {
    const gone = draft.steps[index];
    const steps = draft.steps.filter((_, i) => i !== index).map((s) => s.dependsOn.includes(gone.id)
      ? { ...s, dependsOn: [...new Set([...s.dependsOn.filter((d) => d !== gone.id), ...gone.dependsOn])] } : s);
    setRemoved({ steps: draft.steps, name: gone.name }); setSteps(steps);
  }
  async function reloadTheirs() {
    try { const r = await api.temporalDefinition(saved.id); latest.current.saved = r; setSaved(r); setDraft(structuredClone(r.draft)); setDirty(false); setStatus("saved"); }
    catch (e) { setError(errorText(e)); }
  }
  async function overwrite() {
    try { const r = await api.temporalDefinition(saved.id); setSaved(r); latest.current.saved = r; setStatus("saved"); await save(); }
    catch (e) { setError(errorText(e)); }
  }
  async function publish() {
    setShowIssues(true);
    if (!checks.valid) return;
    setBusy(true); setError("");
    try {
      if (savingRef.current) await savingRef.current;
      let s = latest.current.dirty || !latest.current.saved ? await save() : latest.current.saved;
      if (!s) return;
      s = await api.temporalPublish(s.id, s.revision);
      latest.current.saved = s;
      setSaved(s); setMessage(t("temporal.ed.published", { n: s.versions.at(-1).version })); setShowIssues(false);
    } catch (e) {
      if (e.status === 409 && e.body?.unchanged) setError(t("temporal.ed.unchanged", { n: e.body.unchanged }));
      else if (e.status === 409 && /Изменений нет/.test(e.body?.error ?? "")) setError(e.body.error);
      else if (e.status === 409) setStatus("conflict"); else setError(errorText(e));
    } finally { setBusy(false); }
  }

  // BUG-264 п.6: delete without cascade — the server refuses (409) while runs go or a schedule is on.
  async function deletePipe() {
    setDeleting({ busy: true });
    try {
      await api.temporalDelete(saved.id);
      latest.current.dirty = false; setDirty(false); setDeleting(null);
      navigate("/temporal/pipes");
    } catch (e) {
      const error = e.status === 409 ? e.body?.error || t("temporal.ed.deleteBusy")
        : e.status === 403 ? t("temporal.ed.deleteNoAccess")
          : e.status === 404 ? t("temporal.ed.deleteGone") : errorText(e);
      setDeleting({ error, gone: e.status === 404 });
    }
  }

  const catalogOpt = !commandsLoading && !cmdState.error ? commands : undefined;
  const validation = validateDefinition(draft, catalogOpt ? { tr: t, catalog: catalogOpt } : { tr: t });
  const stepErrors = (id) => validation.errors.filter((e) => e.field === id).map((e) => e.message);
  const general = validation.errors.filter((e) => !draft.steps.some((s) => s.id === e.field));
  const reasons = unsupportedReasons(draft, subscriptionModels, { ledger, commands: catalogOpt, verifyAvailable, verifyModels });
  const checks = { valid: validation.valid };
  const projects = useProjects(draft.directory, (d) => setDraft((x) => (x.directory ? x : { ...x, directory: d })));
  const versions = saved?.versions ?? [];
  const nextVersion = versions.length + 1;
  // BUG-259: nothing changed since the last version — nothing to publish.
  const unchanged = versions.length > 0 && sameDefinition(versions.at(-1).definition, draft);
  const statusText = status === "saving" ? t("temporal.ed.st.saving") : status === "error" ? t("temporal.ed.st.error") : status === "conflict" ? t("temporal.ed.st.conflict")
    : dirty ? (canSave ? t("temporal.ed.st.dirty") : t("temporal.ed.st.needFields")) : saved ? (savedAt.current ? t("temporal.ed.st.savedAt", { time: savedAt.current.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) }) : t("temporal.ed.st.saved")) : t("temporal.ed.st.new");

  return (
    <div class="t-editor">
      {status === "conflict" && (
        <Banner tone="err" icon="⇆" title={t("temporal.ed.conflict")}>
          {t("temporal.ed.conflictText")}
          <div class="t-row"><button class="t-btn" type="button" onClick={reloadTheirs}>{t("temporal.ed.loadSaved")}</button>
            <button class="t-btn t-danger" type="button" onClick={overwrite}>{t("temporal.ed.overwrite")}</button></div>
        </Banner>
      )}
      {status === "error" && <Banner tone="err" icon="⚠" title={t("temporal.ed.notSaved")} action={<button class="t-btn" type="button" onClick={save}>{t("temporal.retry")}</button>}>{error}</Banner>}
      {message && <Banner icon="✓" title={message} action={<a class="t-btn t-primary" href={"#/temporal/start/" + encodeURIComponent(saved.id) + "?v=" + versions.at(-1)?.version}>{t("temporal.pipes.run")}</a>}>
        {t("temporal.ed.publishedText")}</Banner>}
      {error && status !== "error" && <Banner tone="err" icon="✕" title={t("temporal.ed.failed")}>{error}</Banner>}
      {removed && <div class="t-toast" role="status">{t("temporal.ed.removed", { name: removed.name })} <button class="t-link" type="button" onClick={() => { setSteps(removed.steps); setRemoved(null); }}>{t("temporal.ed.undo")}</button></div>}
      <div class="t-head">
        <div><h1>{draft.name.trim() || t("temporal.title.new")}</h1>
          <p class="t-lead">{versions.length ? t("temporal.ed.publishedCount", { count: versions.length }) : t("temporal.ed.notPublished")}</p></div>
        <span class="t-pill t-off" role="status">✎ {statusText}</span>
      </div>
      <div class="t-ed">
        <div>
          <section class="t-card t-sec">
            <h2><span class="t-n">1</span>{t("temporal.ed.basics")}</h2>
            <label class="t-field"><span>{t("temporal.ed.name")}</span>
              <input class={"t-input" + (showIssues && !draft.name.trim() ? " is-bad" : "")} aria-label={t("temporal.ed.nameAria")} maxLength={160} placeholder={t("temporal.ed.namePh")} value={draft.name} onInput={(e) => update({ name: e.currentTarget.value })} />
              {showIssues && !draft.name.trim() && <span class="t-err-text">{t("temporal.ed.nameErr")}</span>}</label>
            <div class="t-field"><span>{t("temporal.ed.project")}</span>
              <ProjectPicker
                projects={projects.list}
                value={draft.directory}
                loading={projects.loading}
                invalid={showIssues && !draft.directory.trim()}
                ariaLabel={t("temporal.ed.project")}
                showPath={isAdmin}
                onRefresh={isAdmin ? projects.refresh : null}
                refreshing={projects.refreshing}
                onChange={(dir) => update({ directory: dir })}
              />
              <span class="t-help">{saved?.folder ? <>{t("temporal.ed.folderPre")}<span class="t-mono">{saved.folder}</span>{t("temporal.ed.folderPost")}</>
                : t("temporal.ed.folderNew")}</span>
              {!projects.loading && !projects.list.length && <span class="t-err-text">{t("temporal.ed.noProjects")}</span>}
              {showIssues && !draft.directory.trim() && projects.list.length > 0 && <span class="t-err-text">{t("temporal.ed.projectErr")}</span>}</div>
          </section>
          <section class="t-card t-sec">
            <h2><span class="t-n">2</span>{t("temporal.ed.steps")} <span class="t-muted t-small">{t("temporal.ed.stepsHint")}</span></h2>
            {draft.steps.length === 0 && <p class="t-muted">{t("temporal.ed.noStepsCmd")}</p>}
            <div class="t-flow">
              {draft.steps.map((step, i) => (
                <div key={step.id}>
                  {i > 0 && <div class="t-conn" aria-hidden="true" />}
                  <StepCard step={step} index={i} steps={draft.steps} open={open === step.id} onToggle={() => setOpen(open === step.id ? null : step.id)}
                    onChange={(p) => patch(step.id, p)} onMove={(d) => move(i, d)} onRemove={() => remove(i)}
                    errors={showIssues ? stepErrors(step.id) : []} engines={engines} subscriptionModels={subscriptionModels} modelLabels={modelLabels}
                    inputs={draft.inputs} codexTextOnly={codexTextOnly} commands={commands} commandsLoading={commandsLoading}
                    commandsError={cmdState.error} isAdmin={isAdmin} ledger={ledger} onCreateCommand={openQuickCreateCommand}
                    verifyAvailable={verifyAvailable} verifyModels={verifyModels} openspecChanges={openspecChanges} />
                </div>
              ))}
            </div>
            {adding ? <AddMenu onAdd={addStep} onClose={() => setAdding(false)} engines={engines} subscriptionModels={subscriptionModels} ledger={ledger} verifyAvailable={verifyAvailable} verifyModels={verifyModels} />
              : <button type="button" class="t-btn t-block t-dashed" disabled={draft.steps.length >= 64} onClick={() => setAdding(true)}>{t("temporal.ed.addStep")}</button>}
          </section>
          <section class="t-card t-sec">
            <h2><span class="t-n">3</span>{t("temporal.ed.inputs")} <span class="t-muted t-small">{t("temporal.ed.inputsHint")}</span></h2>
            {draft.inputs.length === 0 && <p class="t-muted">{t("temporal.ed.noInputs")}</p>}
            {draft.inputs.map((input, i) => (
              <div class="t-inputrow" key={i}>
                <label class="t-field"><span>{t("temporal.ed.inputName")}</span><input class="t-input t-mono" aria-label={t("temporal.ed.inputNameAria", { n: i + 1 })} maxLength={64} value={input.name}
                  onInput={(e) => update({ inputs: draft.inputs.map((x, j) => (j === i ? { ...x, name: e.currentTarget.value.replace(/[^a-zA-Z0-9_-]/g, "") } : x)) })} /></label>
                <label class="t-field"><span>{t("temporal.ed.type")}</span><select class="t-input" aria-label={t("temporal.ed.inputTypeAria", { n: i + 1 })} value={input.type}
                  onChange={(e) => update({ inputs: draft.inputs.map((x, j) => (j === i ? { ...x, type: e.currentTarget.value } : x)) })}>
                  {["string", "number", "boolean", "array"].map((ty) => <option key={ty} value={ty}>{t("temporal.ed.it." + ty)}</option>)}</select></label>
                <label class="t-check"><input type="checkbox" checked={input.required} onChange={(e) => update({ inputs: draft.inputs.map((x, j) => (j === i ? { ...x, required: e.currentTarget.checked } : x)) })} /> {t("temporal.ed.required")}</label>
                <button class="t-iconbtn t-danger-text" type="button" aria-label={t("temporal.ed.removeInput", { name: input.name })} onClick={() => update({ inputs: draft.inputs.filter((_, j) => j !== i) })}>✕</button>
              </div>
            ))}
            <button class="t-btn" type="button" disabled={draft.inputs.length >= 32} onClick={() => { let n = draft.inputs.length + 1; while (draft.inputs.some((x) => x.name === "input" + n)) n++; update({ inputs: [...draft.inputs, { name: n === 1 ? "task" : "input" + n, type: "string", required: true }] }); }}>{t("temporal.ed.addInput")}</button>
            {draft.inputs.length > 0 && <p class="t-help">{t("temporal.ed.inputHelpPreCmd")}<span class="t-mono">{t("temporal.ed.inputToken")}</span>{t("temporal.ed.inputHelpPostField")}</p>}
          </section>
          <section class="t-card t-sec" data-testid="supervisor-section">
            <h2><span class="t-n">4</span>{t("temporal.sup.title")} <span class="t-muted t-small">{t("temporal.sup.subtitle")}</span></h2>
            <p class="t-help" style="margin-top:0">{t("temporal.sup.help")}</p>
            {(() => {
              const sup = draft.supervisor ?? { enabled: false };
              const defaultEngine = engines.find((e) => subscriptionModels?.[e]?.length) ?? engines[0] ?? "acp";
              const currentEngine = sup.engine || defaultEngine;
              const currentModel = sup.model || subscriptionModels?.[currentEngine]?.[0] || "";
              const patchSup = (patch) => {
                const next = {
                  enabled: Boolean(sup.enabled),
                  engine: currentEngine,
                  model: currentModel,
                  maxAttempts: sup.maxAttempts ?? 3,
                  timeoutSeconds: sup.timeoutSeconds ?? 1800,
                  ...(sup.instruction ? { instruction: sup.instruction } : {}),
                  ...patch,
                };
                if (!next.instruction) delete next.instruction;
                update({ supervisor: next });
              };
              const supErrors = showIssues ? validation.errors.filter((e) => e.field === "supervisor") : [];
              return (
                <>
                  <label class="t-check" style="cursor:pointer;font-weight:500">
                    <input type="checkbox" aria-label={t("temporal.sup.enable")} style="width:18px;height:18px;margin:0;flex:0 0 auto" checked={Boolean(sup.enabled)}
                      onChange={(e) => patchSup({ enabled: e.currentTarget.checked })} />
                    <span>{t("temporal.sup.enable")}</span>
                  </label>
                  {!sup.enabled ? (
                    <p class="t-muted t-small">{t("temporal.sup.disabledHint")}</p>
                  ) : (
                    <>
                      <div class="t-two">
                        <label class="t-field"><span>{t("temporal.sup.engine")}</span>
                          <select class="t-input" aria-label={t("temporal.sup.engine")} value={currentEngine}
                            onChange={(e) => {
                              const eng = e.currentTarget.value;
                              patchSup({ engine: eng, model: subscriptionModels?.[eng]?.[0] ?? "" });
                            }}>
                            {[...new Set([...engines, currentEngine])].map((x) => (
                              <option key={x} value={x} disabled={!engines.includes(x)}>
                                {engineLabel(x)}{engines.includes(x) ? "" : t("temporal.sup.engineUnavailable")}
                              </option>
                            ))}
                          </select></label>
                        <label class="t-field"><span>{t("temporal.sup.model")}</span>
                          <select class="t-input" aria-label={t("temporal.sup.model")} value={currentModel}
                            onChange={(e) => patchSup({ model: e.currentTarget.value })}>
                            {[...new Set([...(subscriptionModels?.[currentEngine] ?? []), currentModel].filter(Boolean))].map((m) => (
                              <option key={m} value={m} disabled={!subscriptionModels?.[currentEngine]?.includes(m)}>
                                {modelLabels[m] ?? m}
                              </option>
                            ))}
                          </select></label>
                      </div>
                      <div class="t-two">
                        <label class="t-field"><span>{t("temporal.sup.maxAttempts")}</span>
                          <NumInput min="1" max="5" aria-label={t("temporal.sup.maxAttempts")} value={sup.maxAttempts ?? 3}
                            onNumber={(n) => patchSup({ maxAttempts: Math.min(5, Math.max(1, Math.round(n))) })} /></label>
                        <label class="t-field"><span>{t("temporal.sup.timeoutMin")}</span>
                          <NumInput min="1" max="40" aria-label={t("temporal.sup.timeoutAria")} value={Math.round((sup.timeoutSeconds ?? 1800) / 60)}
                            onNumber={(n) => patchSup({ timeoutSeconds: Math.min(2400, Math.max(60, Math.round(n * 60))) })} /></label>
                      </div>
                      <label class="t-field"><span>{t("temporal.sup.instruction")} <span class="t-muted t-small">{t("temporal.sup.optional")}</span></span>
                        <textarea class="t-input" rows="3" maxLength={4000} aria-label={t("temporal.sup.instructionAria")}
                          placeholder={t("temporal.sup.instructionPlaceholder")}
                          value={sup.instruction ?? ""}
                          onInput={(e) => patchSup({ instruction: e.currentTarget.value })} /></label>
                      {supErrors.map((e, i) => <p key={i} class="t-err-text">✕ {e.message}</p>)}
                    </>
                  )}
                </>
              );
            })()}
          </section>
        </div>
        <aside class="t-side">
          <section class="t-card t-ready" aria-live="polite">
            <h2>{t("temporal.ed.readiness")}</h2>
            {!validation.valid && !showIssues && <p class="t-help" style="margin-top:0">{t("temporal.ed.toPublish")}</p>}
            <ul>
              {validation.valid ? <li class="t-ok-text">{t("temporal.ed.schemaOk")}</li> : [...general, ...validation.errors.filter((e) => draft.steps.some((s) => s.id === e.field))].slice(0, 8).map((e, i) =>
                <li key={i} class={showIssues ? "t-err-text" : "t-todo-text"}>{showIssues ? "✕" : "○"} {draft.steps.find((s) => s.id === e.field) ? t("temporal.quote", { text: draft.steps.find((s) => s.id === e.field).name || e.field }) + ": " : ""}{e.message}</li>)}
              {reasons.length ? reasons.map((r) => <li key={r} class="t-warn-text">⚠ {r}</li>) : validation.valid && <li class="t-ok-text">{t("temporal.ed.allRunnable")}</li>}
              {!pipelineAvailable && <li class="t-warn-text">{t("temporal.ed.noExec")}</li>}
            </ul>
            <p class="t-help">{reasons.length ? t("temporal.ed.publishButCant") : t("temporal.ed.readyHelp")}</p>
          </section>
          {versions.length > 0 && (
            <section class="t-card">
              <h2>{t("temporal.ed.versions")}</h2>
              <ul class="t-versions">
                {versions.slice().reverse().map((v) => {
                  const why = unsupportedReasons(v.definition, subscriptionModels, { ledger, commands: catalogOpt, verifyAvailable, verifyModels });
                  return (
                    <li key={v.version}>
                      <b>{t("temporal.runs.version", { n: v.version })}</b> <span class="t-meta">{v.definition.steps.map((s) => s.name).join(" → ")}</span>
                      {why.length ? <details><summary class="t-warn-text">{t("temporal.ed.cannotRun")}</summary><ul>{why.map((r) => <li key={r}>{r}</li>)}</ul></details>
                        : <div class="t-row">
                          {pipelineAvailable && <a class="t-btn t-tight" data-action="start" href={"#/temporal/start/" + encodeURIComponent(saved.id) + "?v=" + v.version}>{t("temporal.pipes.run")}</a>}
                          {schedulesAvailable && <a class="t-btn t-tight" href={"#/temporal/schedules/new?def=" + encodeURIComponent(saved.id) + "&v=" + v.version}>{t("temporal.ed.schedule")}</a>}
                        </div>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {saved && (
            <section class="t-card">
              <button class="t-btn t-danger t-block" type="button" data-action="delete-pipe" onClick={() => setDeleting({})}>{t("temporal.ed.delete")}</button>
            </section>
          )}
        </aside>
      </div>
      {deleting && (
        <Sheet title={t("temporal.ed.deleteTitle", { name: saved.draft?.name || draft.name || t("temporal.untitled") })} onClose={() => setDeleting(null)}>
          <ul class="t-consequences"><li>{t("temporal.ed.deleteC1")}</li>
            <li>{t("temporal.ed.deleteC2")}</li>
            <li>{t("temporal.ed.deleteC3")}</li></ul>
          {deleting.error && <p class="t-err-text" role="alert">{deleting.error}</p>}
          <div class="t-row t-stretch">
            {deleting.gone ? <button class="t-btn t-primary" type="button" onClick={() => { latest.current.dirty = false; setDirty(false); navigate("/temporal/pipes"); }}>{t("temporal.view.toPipes")}</button> : <>
              <button class="t-btn" type="button" onClick={() => setDeleting(null)}>{t("temporal.ed.keep")}</button>
              <button class="t-btn t-danger-fill" type="button" data-action="confirm-delete" disabled={deleting.busy} onClick={deletePipe}>{deleting.busy ? t("temporal.ed.deleting") : t("temporal.ed.deleteConfirm")}</button></>}
          </div>
        </Sheet>
      )}
      {creatingCmdFor && (
        <CommandFormSheet
          allowedRoots={allowedRoots}
          onClose={() => setCreatingCmdFor(null)}
          onSaved={(created) => {
            const targetStep = creatingCmdFor;
            setCreatingCmdFor(null);
            loadCommands();
            if (created?.id && targetStep) {
              patch(targetStep, {
                command: created.id,
                args: {},
                ...(created.timeoutSeconds ? { timeoutSeconds: created.timeoutSeconds } : {}),
              });
            }
          }}
        />
      )}
      <div class="t-savebar">
        <span class="t-muted t-small t-hide-phone t-grow">{statusText}</span>
        <button class="t-btn t-primary" type="button" data-action="publish" aria-disabled={!validation.valid ? "true" : undefined} disabled={busy || unchanged} title={unchanged ? t("temporal.ed.changeToPublish") : undefined} onClick={publish}>
          {busy ? t("temporal.ed.publishing") : unchanged ? t("temporal.ed.upToDate", { n: versions.length }) : t("temporal.ed.publish", { n: nextVersion })}</button>
      </div>
    </div>
  );
}
