// Model/agent pills below the composer (BRIEF-10, FEAT-11.4/11.5, FEAT-01.118):
// the chat's OWN binding, not the Settings defaults. Before the first message
// any model of any engine can be picked; after it the engine is locked
// (opencode and claude histories do not cross) and the sheet lists only the
// chat's engine. Claude/Codex/Gemini chats pick a portal agent or «Без агента»
// (FEAT-13.17) at any time; opencode names never show there (BUG-11.2).
// FEAT-01.118: context/subscription/compact, permission mode («Без вопросов»),
// reasoning effort («Думать») and MCP profile live in the chat «⋯» menu
// (ChatMenu + ChatControlSheets) on both web and mobile.
import { useState } from "preact/hooks";
import { claudeAgents, effectivePrefs, me, providerCfg, sessions, setSessionBinding } from "../../lib/store.js";
import { bindingOf, claudeAgentName, defaultBinding, engineOf, modelName } from "../../lib/engine.js";
import { AgentPicker, ClaudeAgentPicker, Glyph, ModelPicker, PickerSheet } from "../Pickers.jsx";
import { BudgetBanner } from "./ChatCost.jsx";
import { t } from "../../lib/i18n.js";

const lockNote = () => t("modelBar.lockNote");

export default function ModelBar({ sessionId, hasMessages = false }) {
  const [sheet, setSheet] = useState(null); // "model" | "agent" | "claude-agent" | null
  const session = sessions.value.find((s) => s.id === sessionId);
  if (!session) return null;
  const bound = bindingOf(session);
  // A chat nobody has bound yet (created by a pre-binding client or the CLI)
  // will bind to the defaults on its first prompt — show exactly that.
  // effectivePrefs (ISSUE-001): what this user may really run.
  const defs = effectivePrefs();
  const b = bound ?? defaultBinding(defs);
  if (!b) return null;
  const locked = Boolean(bound?.prompted) || hasMessages;
  const claude = b.engine === "claude";
  const acp = b.engine === "acp";
  const gemini = b.model.providerID === "acp-antigravity";
  const codex = b.engine === "codex";
  // BUG-160: Claude agents are admin-only (GET /claude/agents → 403 for a
  // tenant; Settings tells tenants «У Claude-чатов агентов нет») — no pill.
  const tenant = Boolean(me.value?.role) && me.value.role !== "admin";
  const claudeAgentPill = (claude || codex || gemini) && !tenant;
  const roleEngine = gemini ? "Gemini" : codex ? "Codex" : "Claude";
  const name = modelName(providerCfg.value, b.model);
  const agentLabel = (claude || codex || gemini) ? claudeAgentName(b.agent, claudeAgents.value ?? []) ?? t("modelBar.noAgent") : null;

  async function pickModel(m) {
    setSheet(null);
    if (m.providerID === b.model.providerID && m.modelID === b.model.modelID) return;
    const patch = { model: m };
    // Crossing engines (only possible before the first message): the agent
    // follows the engine — the Settings default of that engine (Claude: none
    // unless the user picked one, FEAT-13.17).
    if (engineOf(m.providerID) !== b.engine) patch.agent = (m.providerID === "acp-antigravity" || engineOf(m.providerID) === "claude") ? defs.claudeAgent ?? null : engineOf(m.providerID) === "codex" ? defs.codexAgent ?? null : engineOf(m.providerID) === "acp" ? null : defs.agent ?? null;
    else if (!bound) patch.agent = b.agent;
    await setSessionBinding(sessionId, patch);
  }

  async function pickAgent(a) {
    setSheet(null);
    if (a === b.agent) return;
    await setSessionBinding(sessionId, bound ? { agent: a } : { model: b.model, agent: a });
  }

  return (
    <div class="model-bar">
      {/* BUG-105 / FEAT-01.118: только модель и агент под композером */}
      <div class="model-pills">
        <button class="model-pill is-model" type="button" onClick={() => setSheet("model")}
          aria-label={t("modelBar.modelLabel", { name, engine: claude ? "Claude" : codex ? "Codex" : gemini ? "Gemini" : acp ? "ACP" : "opencode" })}>
          <span class={"engine-dot" + (claude ? " is-claude" : codex ? " is-codex" : acp ? " is-acp" : "")} aria-hidden="true" />
          <span class="pill-label">{name}</span>
          <span class="pill-chev"><Glyph name="chevron" size={14} /></span>
        </button>
        {(claude || codex || acp) ? (claudeAgentPill && (
          <button class="model-pill is-agent" type="button" aria-haspopup="dialog" onClick={() => setSheet("claude-agent")}
            aria-label={b.agent ? t("modelBar.claudeAgentLabel", { engine: roleEngine, name: agentLabel }) : t("modelBar.claudeAgentNone", { engine: roleEngine })}>
            <span class="pill-label">{agentLabel}</span>
            <span class="pill-chev"><Glyph name="chevron" size={14} /></span>
          </button>
        )) : (
          <button class="model-pill is-agent" type="button" onClick={() => setSheet("agent")}
            aria-label={t("modelBar.agentLabel", { name: b.agent ?? t("modelBar.agentDefault") })}>
            <span class="pill-label">{b.agent ?? t("modelBar.agentPill")}</span>
            <span class="pill-chev"><Glyph name="chevron" size={14} /></span>
          </button>
        )}
      </div>
      {!locked && (
        <div class="model-bar-note">
          {(claude || codex || acp) && !claudeAgentPill
            ? t("modelBar.note.model")
            : (claude || codex || gemini)
            ? t("modelBar.note.claude", { engine: roleEngine })
            : t("modelBar.note.opencode")}
        </div>
      )}
      {locked && <BudgetBanner sid={sessionId} />}
      {sheet === "model" && (
        <PickerSheet title={t("modelBar.modelSheet")} onClose={() => setSheet(null)}>
          <ModelPicker value={b.model} engine={locked ? b.engine : null} note={locked ? lockNote() : null} onPick={pickModel} />
        </PickerSheet>
      )}
      {sheet === "claude-agent" && claudeAgentPill && (
        <PickerSheet title={t("modelBar.agentSheet")} onClose={() => setSheet(null)}>
          <ClaudeAgentPicker engine={gemini ? "gemini" : b.engine} value={b.agent} onPick={pickAgent} />
        </PickerSheet>
      )}
      {sheet === "agent" && (
        <PickerSheet title={t("modelBar.agentSheet")} onClose={() => setSheet(null)}>
          <AgentPicker value={b.agent} onPick={pickAgent} />
        </PickerSheet>
      )}
    </div>
  );
}