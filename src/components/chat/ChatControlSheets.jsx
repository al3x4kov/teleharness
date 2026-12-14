// FEAT-01.118: управление контекстом и параметрами хода чата («Режим прав /
// Сначала план», «Думать», «MCP»), вынесенные из-под композера в меню «⋯»
// по аналогии с «Продолжить в другом движке» (RelaySheet).
import { useEffect, useState } from "preact/hooks";
import { busyMap, effectivePrefs, me, providerCfg, sessions, setSessionBinding } from "../../lib/store.js";
import { EFFORT_LEVELS, PERM_MODES, bindingOf, defaultBinding, effortOf, mcpProfileOf, permModeAvailable, permModeChoices, permModeOf } from "../../lib/engine.js";
import { chatContext, chatTokens } from "../../lib/context-cost.js";
import { fmtNum } from "../../lib/normalize.js";
import { api } from "../../lib/api.js";
import { Glyph, PickerSheet } from "../Pickers.jsx";
import { PlanFirstToggle } from "./ChatReview.jsx";
import { ChatCostSheet } from "./ChatCost.jsx";
import { t } from "../../lib/i18n.js";

function sessionControlState(session, { admin }) {
  if (!session) return null;
  const bound = bindingOf(session);
  const defs = effectivePrefs();
  const b = bound ?? defaultBinding(defs);
  if (!b) return null;
  const claude = b.engine === "claude";
  const codex = b.engine === "codex";
  const acp = b.engine === "acp";
  const showMode = permModeAvailable({ engine: b.engine, admin });
  const rawModeId = permModeOf(session, { admin });
  const mode = PERM_MODES.find((x) => x.id === ((codex || acp) && rawModeId === "edits" ? "ask" : rawModeId)) ?? PERM_MODES[0];
  const planFirst = session?.teleharness?.planFirst === true;
  const effort = effortOf(session);
  const mcpProfile = mcpProfileOf(session);
  const showMcpProfile = admin && (claude || codex || acp);
  return { bound, b, showMode, mode, planFirst, effort, mcpProfile, showMcpProfile };
}

export function chatControlSummary(session, { messages = null, cfg = null, admin = true } = {}) {
  const st = sessionControlState(session, { admin });
  if (!st) return null;
  const ctx = messages ? chatContext(messages, cfg, session) : null;
  const totalTok = messages ? chatTokens(messages, session) : 0;
  const contextWarn = Boolean(ctx?.warn || ctx?.longCtxWarn);
  let contextNote = null;
  if (ctx) {
    const head = ctx.pct != null ? `${ctx.pct} %` : fmtNum(ctx.used);
    const tail = ctx.window ? `${fmtNum(ctx.used)} / ${fmtNum(ctx.window)}` : null;
    contextNote = `${contextWarn ? "⚠ " : ""}${head}${tail ? ` · ${tail}` : ""}`;
  } else if (totalTok > 0) {
    contextNote = t("ctx.spentTotal", { total: fmtNum(totalTok) });
  }
  const modeLabel = st.showMode ? t("chatMenu.mode") : t("review.planFirst");
  const modeNote = st.showMode ? `${st.planFirst ? t("modelBar.planPrefix") : ""}${st.mode.short}` : t("modelBar.planShort");
  const effortNote = st.effort ? t(`modelBar.effort.${st.effort}`) : t("modelBar.effortAuto");
  const mcpNote = st.mcpProfile === "none" ? t("modelBar.mcpNone") : st.mcpProfile ? st.mcpProfile : t("modelBar.mcpDefault");
  return {
    ...st,
    contextNote,
    contextWarn,
    modeLabel,
    modeNote,
    effortNote,
    mcpNote,
  };
}

export function ChatContextSheet({ sessionId, messages = null, onClose }) {
  const session = sessions.value.find((s) => s.id === sessionId) ?? null;
  return (
    <ChatCostSheet
      sid={sessionId}
      messages={messages}
      session={session}
      title={t("chatMenu.context")}
      onClose={onClose}
    />
  );
}

export function ChatModeSheet({ sessionId, onClose }) {
  const session = sessions.value.find((s) => s.id === sessionId);
  const tenant = Boolean(me.value?.role) && me.value.role !== "admin";
  const admin = !tenant;
  const st = sessionControlState(session, { admin });
  if (!st) return null;
  const busy = Boolean(busyMap.value[sessionId]);

  async function pickMode(id) {
    onClose?.();
    if (id === st.mode.id) return;
    await setSessionBinding(sessionId, st.bound ? { permMode: id } : { model: st.b.model, agent: st.b.agent, permMode: id });
  }

  return (
    <PickerSheet title={st.showMode ? t("modelBar.modeSheet") : t("review.planFirst")} onClose={onClose}>
      <div class="picker">
        {busy && <p class="picker-empty" role="status">{t("modelBar.modeBusy")}</p>}
        <PlanFirstToggle session={session} engine={st.b.engine} admin={admin} busy={busy} binding={st.b} bound={Boolean(st.bound)} />
        {st.showMode && permModeChoices({ admin, engine: st.b.engine }).map((m) => {
          const on = m.id === st.mode.id;
          return (
            <button key={m.id} type="button" class={"picker-row" + (on ? " active" : "")} aria-pressed={on ? "true" : "false"} disabled={busy}
              onClick={() => pickMode(m.id)}>
              <span class="picker-row-main">
                <span class="picker-row-title">{m.label}</span>
                <span class="picker-row-desc">{m.desc}</span>
              </span>
              {on && (
                <span class="picker-check">
                  <Glyph name="check" size={18} />
                </span>
              )}
            </button>
          );
        })}
        {st.showMode && <p class="picker-foot">{t("modelBar.modeFoot")}{admin ? "" : t("modelBar.modeFootTenant")}</p>}
      </div>
    </PickerSheet>
  );
}

export function ChatEffortSheet({ sessionId, onClose }) {
  const session = sessions.value.find((s) => s.id === sessionId);
  const tenant = Boolean(me.value?.role) && me.value.role !== "admin";
  const st = sessionControlState(session, { admin: !tenant });
  if (!st) return null;
  const busy = Boolean(busyMap.value[sessionId]);

  async function pickEffort(level) {
    onClose?.();
    if (level === st.effort) return;
    await setSessionBinding(sessionId, st.bound ? { effort: level } : { model: st.b.model, agent: st.b.agent, effort: level });
  }

  return (
    <PickerSheet title={t("modelBar.effortSheet")} onClose={onClose}>
      <div class="picker">
        {[null, ...EFFORT_LEVELS].map((lvl) => {
          const on = lvl === st.effort;
          return (
            <button key={lvl ?? "auto"} type="button" class={"picker-row" + (on ? " active" : "")} aria-pressed={on ? "true" : "false"} disabled={busy}
              onClick={() => pickEffort(lvl)}>
              <span class="picker-row-main">
                <span class="picker-row-title">{lvl ? t(`modelBar.effort.${lvl}`) : t("modelBar.effortAuto")}</span>
                <span class="picker-row-desc">{lvl ? t(`modelBar.effortDesc.${lvl}`) : t("modelBar.effortDesc.auto")}</span>
              </span>
              {on && <span class="picker-check"><Glyph name="check" size={18} /></span>}
            </button>
          );
        })}
        <p class="picker-foot">{t("modelBar.effortFoot")}</p>
      </div>
    </PickerSheet>
  );
}

export function ChatMcpSheet({ sessionId, onClose }) {
  const [mcpProfiles, setMcpProfiles] = useState(null);
  const [mcpErr, setMcpErr] = useState(null);
  const [mcpTry, setMcpTry] = useState(0);
  const session = sessions.value.find((s) => s.id === sessionId);
  const tenant = Boolean(me.value?.role) && me.value.role !== "admin";
  const st = sessionControlState(session, { admin: !tenant });

  useEffect(() => {
    if (!st?.showMcpProfile) return;
    let off = false;
    setMcpErr(null);
    api.getMcpProfiles().then(
      (r) => {
        if (!off) {
          setMcpErr(null);
          setMcpProfiles(Array.isArray(r?.profiles) ? r.profiles : []);
        }
      },
      (e) => {
        if (!off) {
          setMcpErr(e || new Error("failed"));
          setMcpProfiles([]);
        }
      },
    );
    return () => { off = true; };
  }, [st?.showMcpProfile, mcpTry]);

  if (!st || !st.showMcpProfile) return null;
  const busy = Boolean(busyMap.value[sessionId]);

  async function pickMcpProfile(profileId) {
    onClose?.();
    if (profileId === st.mcpProfile) return;
    await setSessionBinding(sessionId, st.bound ? { mcpProfile: profileId } : { model: st.b.model, agent: st.b.agent, mcpProfile: profileId });
  }

  return (
    <PickerSheet title={t("modelBar.mcpSheet")} onClose={onClose}>
      <div class="picker">
        <button type="button" class={"picker-row" + (!st.mcpProfile ? " active" : "")} aria-pressed={!st.mcpProfile ? "true" : "false"} disabled={busy}
          onClick={() => pickMcpProfile(null)}>
          <span class="picker-row-main">
            <span class="picker-row-title">{t("modelBar.mcpDefault")}</span>
            <span class="picker-row-desc">{t("modelBar.mcpDefaultDesc")}</span>
          </span>
          {!st.mcpProfile && <span class="picker-check"><Glyph name="check" size={18} /></span>}
        </button>
        <button type="button" class={"picker-row" + (st.mcpProfile === "none" ? " active" : "")} aria-pressed={st.mcpProfile === "none" ? "true" : "false"} disabled={busy}
          onClick={() => pickMcpProfile("none")}>
          <span class="picker-row-main">
            <span class="picker-row-title">{t("modelBar.mcpNone")}</span>
            <span class="picker-row-desc">{t("modelBar.mcpNoneDesc")}</span>
          </span>
          {st.mcpProfile === "none" && <span class="picker-check"><Glyph name="check" size={18} /></span>}
        </button>
        {mcpErr && (
          <div class="picker-row picker-error" role="alert" data-testid="chat-mcp-profiles-error">
            <span class="picker-row-main">
              <span class="picker-row-title">{mcpErr?.body?.error || mcpErr?.message || t("costs.chat.errGeneric")}</span>
            </span>
            <button type="button" class="btn-link" onClick={() => setMcpTry((n) => n + 1)}>
              {t("common.retry")}
            </button>
          </div>
        )}
        {(mcpProfiles ?? []).map((p) => {
          const on = st.mcpProfile === p.id;
          return (
            <button key={p.id} type="button" class={"picker-row" + (on ? " active" : "")} aria-pressed={on ? "true" : "false"} disabled={busy}
              onClick={() => pickMcpProfile(p.id)}>
              <span class="picker-row-main">
                <span class="picker-row-title">{p.name || p.id}</span>
                <span class="picker-row-desc">{p.description || `${(p.enabledServers || []).length} MCP`}</span>
              </span>
              {on && <span class="picker-check"><Glyph name="check" size={18} /></span>}
            </button>
          );
        })}
        <p class="picker-foot">{t("modelBar.mcpFoot")}</p>
      </div>
    </PickerSheet>
  );
}

export { providerCfg };
