// FEAT-18.5: строка над полем ввода (под пилюлями модели) — сколько контекста
// модели занято последним ответом и итог расхода чата:
//   «▮▮▮▯ Контекст 42 % · чат $0,123»
//   «▮▮▮▮ ⚠ Контекст 85 % · почти заполнен · подписка» (> 80 %: текст, не только цвет)
//   «Контекст 170k ток · цена неизвестна» (окно модели неизвестно — без процента и полоски).
// Расчёт — src/lib/context-cost.js. Нет ответа с токенами — строки нет.
import { busyMap, handleEvent, providerCfg, refreshMessages, saveDraft, setNotice } from "../../lib/store.js";
import { api, explainApiError } from "../../lib/api.js";
import { navigate } from "../../lib/router.js";
import { chatContext, chatCost, chatTokens, contextHint, contextText, fmtExactNum } from "../../lib/context-cost.js";
import { fmtNum } from "../../lib/normalize.js";
import { t } from "../../lib/i18n.js";
import "../context-meter.css";
import { useState } from "preact/hooks";
import { BudgetBanner, ChatCostSheet } from "./ChatCost.jsx";

// FEAT-20.6 / BUG-501: с sid полоска — кнопка, открывает лист «Расход чата» (сумма по ценам API — только там).
// Показывает занятость окна (used / window) и суммарно потраченные токены чата для всех движков.
export default function ContextMeter({ messages, sid = null, session = null }) {
  const [open, setOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const ctx = chatContext(messages, providerCfg.value, session);
  const totalTok = chatTokens(messages, session);
  if (!ctx && totalTok <= 0) return sid ? <BudgetBanner sid={sid} /> : null;
  const cost = chatCost(messages);
  const costText = cost ? (cost.kind === "money" ? t("ctx.chatCost", { cost: cost.text }) + (cost.partial ? t("ctx.plusUnknown") : "") : cost.text) : "";
  const isWarn = Boolean(ctx?.warn || ctx?.longCtxWarn);
  const busy = Boolean(sid && busyMap.value[sid]);
  const Tag = sid ? "button" : "div";

  // BUG-501: явное отображение съеденного контекста и суммарных токенов чата в штуках.
  const tokParts = [];
  if (ctx?.window) tokParts.push(`${fmtNum(ctx.used)} / ${fmtNum(ctx.window)}`);
  if (totalTok > 0 && ctx) tokParts.push(t("ctx.spentTotal", { total: fmtNum(totalTok) }));
  const tokensText = tokParts.join(" · ");
  const hintBase = ctx ? contextHint(ctx) : "";
  const hintTotal = totalTok > 0 ? t("ctx.spentTotalExact", { total: fmtExactNum(totalTok) }) : "";
  const fullHint = [hintBase, hintTotal].filter(Boolean).join(" · ");

  async function onCompactInline() {
    if (!sid || compacting || busy) return;
    setCompacting(true);
    try {
      const r = await api.compactSession(sid, { mode: "compact" });
      if (r?.mode === "fork" && r?.sid) {
        if (r.handoffPrompt) saveDraft(r.sid, r.handoffPrompt);
        setNotice(t("ctx.compactedFork"));
        navigate(`/chat/${encodeURIComponent(r.sid)}`);
      } else {
        handleEvent({ type: "teleharness.compacted", properties: { sessionID: sid, mode: "compact", summaryChars: r?.summaryChars, estTokens: r?.estTokens, contextWindow: r?.contextWindow } });
        refreshMessages(sid).catch(() => {});
        setNotice(t("ctx.compactedDone"));
      }
    } catch (err) {
      setNotice(explainApiError(err, t("ctx.compactFailed")));
    } finally {
      setCompacting(false);
    }
  }

  return (
    <>
    {sid && <BudgetBanner sid={sid} />}
    <div class="ctx-meter-row">
      <Tag {...(sid ? { type: "button", "aria-haspopup": "dialog", onClick: () => setOpen(true) } : {})} class={"ctx-meter" + (isWarn ? " is-warn" : "") + (sid ? " is-button" : "")} data-req="FEAT-18.5" title={fullHint + (sid ? t("context.clickForCost") : "")}>
        {ctx?.pct != null && (
          <span class="ctx-bar" aria-hidden="true">
            <span class="ctx-fill" style={`width:${Math.max(2, ctx.pct)}%`} />
          </span>
        )}
        {isWarn && <span class="ctx-warn-ico" aria-hidden="true">⚠</span>}
        <span class="ctx-text">{ctx ? contextText(ctx) : t("ctx.spentTotal", { total: fmtNum(totalTok) })}</span>
        {tokensText && <span class="ctx-tokens">· {tokensText}</span>}
        {costText && <span class={"ctx-cost is-" + cost.kind}>· {costText}</span>}
        <span class="sr-only">{`, ${fullHint}${sid ? t("context.srOpenCost") : ""}`}</span>
      </Tag>
      {sid && isWarn && (
        <button type="button" class="ctx-compact-btn" disabled={busy || compacting} onClick={onCompactInline} title={t("ctx.compactHint")}>
          {compacting ? "…" : t("ctx.compactShort")}
        </button>
      )}
    </div>
    {open && <ChatCostSheet sid={sid} onClose={() => setOpen(false)} />}
    </>
  );
}
