// FEAT-20.6: лист «Расход чата» — открывается нажатием на полоску контекста (решение владельца Q1-а:
// в самой полоске и в строках ответов «$» нет, BUG-01.12). Телефон — нижний лист, широкий экран —
// тот же лист по центру. Итог «≈ по ценам API», модели (после Relay — обе), субагенты, служебные
// вызовы, токены по видам, «нет данных» с причиной. Баннер бюджета — один раз за порог за месяц.
import { useEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import "../costs.css";
import { NO_DATA_TEXT, costApi, costBudgetEvent, costTick, dayTitle, fmtCost, fmtTokens, turnsWord } from "../../lib/costs.js";
import { chatContext, chatCost, chatTokens, contextHint, contextText, fmtExactNum } from "../../lib/context-cost.js";
import { fmtNum } from "../../lib/normalize.js";
import { api, explainApiError } from "../../lib/api.js";
import { busyMap, handleEvent, providerCfg, refreshMessages, saveDraft, setNotice } from "../../lib/store.js";
import { navigate } from "../../lib/router.js";
import { locale, t } from "../../lib/i18n.js";
import { useModalFocus } from "../Pickers.jsx";

const NB = " ";
const ENGINE_CLASS = { claude: "is-claude", codex: "is-codex", acp: "is-acp", opencode: "is-teleharness" };
const hhmm = (ms) => new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const REASON_LONG = {
  interrupted: (l) => t("costs.reason.interrupted", { at: l?.at ? t("costs.reason.interruptedAt", { time: hhmm(l.at) }) : "", engine: l?.engine === "codex" ? "Codex" : l?.engine === "opencode" ? "opencode" : l?.engine === "acp" ? "ACP" : "Claude" }),
  legacy: () => t("costs.reason.legacy"),
  "no-price": (l) => t("costs.reason.noPrice", { model: l?.model ? ` (${l.model})` : "" }),
  "engine-silent": () => t("costs.reason.engineSilent"),
};

function ChatContextCard({ messages, session }) {
  const ctx = chatContext(messages, providerCfg.value, session);
  const totalTok = chatTokens(messages, session);
  if (!ctx && totalTok <= 0) return null;
  const cost = chatCost(messages);
  const costText = cost ? (cost.kind === "money" ? t("ctx.chatCost", { cost: cost.text }) + (cost.partial ? t("ctx.plusUnknown") : "") : cost.text) : "";
  const isWarn = Boolean(ctx?.warn || ctx?.longCtxWarn);
  const tokParts = [];
  if (ctx?.window) tokParts.push(`${fmtNum(ctx.used)} / ${fmtNum(ctx.window)}`);
  if (totalTok > 0 && ctx) tokParts.push(t("ctx.spentTotal", { total: fmtNum(totalTok) }));
  if (costText) tokParts.push(costText);
  const hintBase = ctx ? contextHint(ctx) : "";
  const hintTotal = totalTok > 0 ? t("ctx.spentTotalExact", { total: fmtExactNum(totalTok) }) : "";
  const fullHint = [hintBase, hintTotal].filter(Boolean).join(" · ");
  return (
    <section class={"cost-card chat-ctx-card" + (isWarn ? " is-warn" : "")} data-req="FEAT-01.118" title={fullHint || undefined}>
      <div class="chat-ctx-head">
        <h3>{t("ctx.sheetWindow")}</h3>
        <span class={"chat-ctx-status" + (isWarn ? " is-warn" : "")}>
          {isWarn && <span aria-hidden="true">⚠ </span>}
          {ctx ? contextText(ctx) : t("ctx.spentTotal", { total: fmtNum(totalTok) })}
        </span>
      </div>
      {ctx?.pct != null && (
        <div class={"cost-bar chat-ctx-bar" + (isWarn ? " is-warn" : "")} aria-hidden="true">
          <span style={`width:${Math.max(2, ctx.pct)}%`} />
        </div>
      )}
      {tokParts.length > 0 && <p class="cost-muted cost-small">{tokParts.join(" · ")}</p>}
    </section>
  );
}

export function ChatCostSheet({ sid, onClose, messages = null, session = null, title = null }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const tick = costTick.value;
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    let off = false;
    setErr(null);
    costApi.chat(sid).then(
      (d) => {
        if (!off) {
          setErr(null);
          setData(d);
        }
      },
      (e) => {
        if (!off) setErr(e);
      },
    );
    return () => { off = true; };
  }, [sid, tick]);
  useModalFocus(ref, { inertShell: true });
  useEffect(() => {
    ref.current?.querySelector("button")?.focus();
    const key = (e) => { if (e.key === "Escape") closeRef.current?.(); };
    addEventListener("keydown", key);
    return () => { removeEventListener("keydown", key); };
  }, []);
  const hasContext = Boolean(messages || session);
  const canCompact = Boolean(sid && ((Array.isArray(messages) && messages.length > 0) || (session && (session.tokens?.total > 0 || session.contextUsed > 0))));
  const node = (
    <div class="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeRef.current?.()}>
      <div class="sheet chat-cost-sheet" role="dialog" aria-modal="true" aria-labelledby="chat-cost-title" tabIndex={-1} ref={ref} data-req="FEAT-20.6">
        <div class="sheet-handle" aria-hidden="true" />
        <div class="sheet-head">
          <h2 class="sheet-title" id="chat-cost-title">{title || t("costs.chat.title")}</h2>
          <button type="button" class="icon-btn" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        <div class="chat-cost">
          {hasContext && <ChatContextCard messages={messages} session={session} />}
          {err ? <ChatCostError err={err} /> : !data ? <p class="cost-muted" role="status">{t("costs.chat.loading")}</p> : <ChatCostBody data={data} sid={sid} onClose={onClose} allowCompact={canCompact} />}
        </div>
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(node, document.body) : node;
}

function ChatCostError({ err }) {
  if (err.status === 403) return <p class="cost-banner is-error" role="alert"><span aria-hidden="true">✕ </span>{t("costs.chat.err403")}</p>;
  if (err.status === 503) return <p class="cost-banner is-error" role="alert">{t("costs.chat.err503")}</p>;
  return <p class="cost-banner" role="alert">{t("costs.chat.errGeneric")}</p>;
}

function ChatTurnsWaterfall({ sid }) {
  const [items, setItems] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  function onToggle(e) {
    if (!e.currentTarget.open || items !== null || loading || !sid) return;
    setLoading(true);
    costApi.turns({ sid, limit: 50 }).then(
      (r) => { setItems(Array.isArray(r?.items) ? r.items : []); setLoading(false); },
      (e2) => { setErr(e2); setLoading(false); },
    );
  }
  return (
    <details class="cost-more" onToggle={onToggle}>
      <summary>{t("costs.chat.byTurns")}</summary>
      {loading && <p class="cost-muted cost-small">{t("costs.chat.loading")}</p>}
      {err && <p class="cost-muted cost-small">{t("costs.chat.errGeneric")}</p>}
      {items && items.length === 0 && <p class="cost-muted cost-small">{t("costs.chat.empty")}</p>}
      {items && items.length > 0 && (
        <ul class="cost-rows cost-turns-list">
          {items.map((item) => {
            const tok = item.tokens || {};
            const readDenom = (tok.in || 0) + (tok.cacheRead || 0) + (tok.w5m || 0) + (tok.w1h || 0);
            const cachePct = readDenom > 0 && tok.cacheRead > 0 ? Math.round((tok.cacheRead / readDenom) * 100) : 0;
            const ctxTok = tok.context || readDenom;
            return (
              <li key={`${item.engine}:${item.answerId}`} class="cost-row cost-turn-row">
                <span class="cost-row-main">
                  <span class="cost-row-title">
                    {item.completedAt ? hhmm(item.completedAt) + " · " : ""}{item.model || item.engine}
                    {item.longCtx && <span class="cost-tag is-warn">⚠ &gt;200K</span>}
                  </span>
                  <span class="cost-muted cost-small">
                    {t("costs.chat.turnMeta", { ctx: fmtTokens(ctxTok), out: fmtTokens(tok.out || 0), cache: cachePct })}
                  </span>
                </span>
                <span class="cost-num">
                  {item.costMicro == null ? <span class="cost-tag is-nodata">?</span> : fmtCost(item.costMicro)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}

export function ChatCostBody({ data, sid = null, onClose, allowCompact = false }) {
  const [compactBusy, setCompactBusy] = useState(null); // "compact" | "fork" | null
  const busy = Boolean(sid && busyMap.value[sid]);
  async function runCompact(mode) {
    if (!sid || compactBusy || busy) return;
    setCompactBusy(mode);
    try {
      const r = await api.compactSession(sid, { mode });
      onClose?.();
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
      setCompactBusy(null);
    }
  }
  const compactControls = sid ? (
    <div class="cost-actions">
      <button type="button" class="btn" disabled={busy || Boolean(compactBusy)} onClick={() => runCompact("compact")}>
        {compactBusy === "compact" ? "…" : t("ctx.compactAction")}
      </button>
      <button type="button" class="btn" disabled={busy || Boolean(compactBusy)} onClick={() => runCompact("fork")}>
        {compactBusy === "fork" ? "…" : t("ctx.forkAction")}
      </button>
    </div>
  ) : null;
  if (data.turns === 0) {
    return (
      <>
        {allowCompact && compactControls}
        <p class="cost-muted">{t("costs.chat.empty")}</p>
      </>
    );
  }
  const nd = data.noData;
  const total = data.totalMicro;
  const sub = data.billing === "subscription";
  const pv = data.priceVersion;
  const tok = data.tokens ?? {};
  const totalTokens =
    Number(tok.total) > 0
      ? Number(tok.total)
      : (Number(tok.in) || 0) + (Number(tok.out) || 0) + (Number(tok.reason) || 0) + (Number(tok.cacheRead) || 0) + (Number(tok.w5m) || 0) + (Number(tok.w1h) || 0);
  const allNoData = data.turns > 0 && (nd?.count ?? 0) >= data.turns;
  const tokensHeadline = allNoData && totalTokens > 0;
  return (
    <>
      <div>
        <p class="cost-big" title={tokensHeadline ? fmtExactNum(totalTokens) : undefined}>
          {tokensHeadline
            ? t("costs.chat.tokensHeadline", { n: fmtTokens(totalTokens) })
            : allNoData
              ? fmtCost(null)
              : fmtCost(total, { approx: true })}
        </p>
        <p class="cost-muted">
          {tokensHeadline
            ? t("costs.chat.noPriceMeta", { turns: turnsWord(data.turns) })
            : t("costs.chat.apiPricesMeta", { turns: turnsWord(data.turns) })}
          {sub ? t("costs.chat.subNote") : ""}
        </p>
        {nd.count > 0 && !tokensHeadline && <p class="cost-small cost-warn-text"><span aria-hidden="true">? </span>{t("costs.chat.incomplete")}</p>}
      </div>
      {compactControls}
      {data.byModel.length > 1 && (
        <div class="chat-cost-shares" aria-hidden="true">
          {data.byModel.filter((m) => m.micro > 0).map((m) => <span key={m.model} class={ENGINE_CLASS[m.engine] ?? ""} style={`width:${total > 0 ? (m.micro / total) * 100 : 0}%`} />)}
        </div>
      )}
      <ul class="cost-rows">
        {data.byModel.map((m) => (
          <li key={m.model} class="cost-row">
            <span class="cost-row-main"><span class="cost-row-title" title={m.model}>{m.title}</span><span class="cost-muted cost-small">{t("costs.chat.modelMeta", { turns: turnsWord(m.turns), tokens: fmtTokens(m.tokens) })}{m.noData ? t("costs.chat.noDataCount", { n: m.noData }) : ""}</span></span>
            <span class="cost-num">{m.turns > 0 && m.noData >= m.turns ? <span class="cost-tag is-nodata"><span aria-hidden="true">? </span>{m.tokens > 0 ? t("costs.overview.noPriceTag") : t("costs.noDataShort")}</span> : fmtCost(m.micro)}</span>
          </li>
        ))}
        {data.subagents.count > 0 && (
          <li class="cost-row"><span>{t("costs.chat.subagents", { n: data.subagents.count })}</span><span class="cost-num">{(data.subagents.noData ?? 0) >= data.subagents.count ? <span class="cost-tag is-nodata"><span aria-hidden="true">? </span>{t("costs.noDataShort")}</span> : fmtCost(data.subagents.micro)}</span></li>
        )}
        {data.service.count > 0 && (
          <li class="cost-row"><span>{t("costs.chat.service", { n: data.service.count })}</span><span class="cost-num">{(data.service.noData ?? 0) >= data.service.count ? <span class="cost-tag is-nodata"><span aria-hidden="true">? </span>{t("costs.noDataShort")}</span> : fmtCost(data.service.micro)}</span></li>
        )}
      </ul>
      <section class="cost-card">
        <h3>{t("costs.chat.tokens")}</h3>
        <ul class="cost-rows">
          <li class="cost-row"><span>{t("costs.chat.tokIn")}</span><span class="cost-num">{fmtTokens(data.tokens.in)}</span></li>
          <li class="cost-row"><span>{t("costs.chat.tokOut")}{data.tokens.reason ? t("costs.chat.tokReasoning", { n: fmtTokens(data.tokens.reason) }) : ""}</span><span class="cost-num">{fmtTokens(data.tokens.out)}</span></li>
          <li class="cost-row"><span>{t("costs.chat.tokCacheRead")}</span><span class="cost-num">{fmtTokens(data.tokens.cacheRead)}</span></li>
          <li class="cost-row"><span>{t("costs.chat.tokCacheWrite")}</span><span class="cost-num">{fmtTokens(data.tokens.w5m)} / {fmtTokens(data.tokens.w1h)}</span></li>
        </ul>
        {data.cacheSavingPct > 0 && <p class="cost-muted cost-small">{t("costs.chat.cacheSaved", { pct: data.cacheSavingPct })}</p>}
      </section>
      {sid && <ChatTurnsWaterfall sid={sid} />}
      {nd.count > 0 && (
        <p class="cost-banner"><span class="cost-tag is-nodata"><span aria-hidden="true">? </span>{t("costs.noDataShort")}</span> {t("costs.chat.noDataLabel", { turns: turnsWord(nd.count), reason: Object.keys(nd.byReason).length === 1 ? (REASON_LONG[Object.keys(nd.byReason)[0]] ?? (() => NO_DATA_TEXT[Object.keys(nd.byReason)[0]]))(nd.last) : Object.entries(nd.byReason).map(([k, n]) => `${NO_DATA_TEXT[k] ?? k}: ${n}`).join(", ") })}</p>
      )}
      {(data.partialTurns > 0 || data.longCtxTurns > 0 || data.pricedLateTurns > 0 || data.engineEstimateTurns > 0) && (
        <ul class="cost-muted cost-small cost-ul">
          {data.partialTurns > 0 && <li>{t("costs.partialTurns", { count: data.partialTurns })}</li>}
          {data.longCtxTurns > 0 && <li>{t("costs.chat.longCtx", { n: data.longCtxTurns })}</li>}
          {data.pricedLateTurns > 0 && <li>{t("costs.chat.pricedLate", { n: data.pricedLateTurns })}</li>}
          {data.engineEstimateTurns > 0 && <li>{t("costs.chat.engineEst", { n: data.engineEstimateTurns })}</li>}
        </ul>
      )}
      <p class="cost-muted cost-small">{t("costs.chat.footer", { pv: pv ? t("costs.chat.pvFrom", { v: pv.version, date: dayTitle(new Date(pv.createdAt).toISOString().slice(0, 10)) }) : "" })}</p>
      <button type="button" class="cost-link" onClick={() => { onClose?.(); navigate("/settings/costs"); }}>{t("costs.chat.allCosts")}</button>
    </>
  );
}

// Баннер бюджета в чате: один раз за порог за месяц (кр. 12; T-18). Ход не блокируется.
export function BudgetBanner({ sid }) {
  const [b, setB] = useState(null);
  const ev = costBudgetEvent.value;
  useEffect(() => {
    if (!sid) return;
    let off = false;
    costApi.chat(sid).then((d) => { if (!off) setB(d.banner ?? null); }, () => {});
    return () => { off = true; };
  }, [sid, ev?.at]);
  if (!b) return null;
  const close = () => {
    setB(null);
    costApi.bannerSeen(sid).catch(() => {});
  };
  return (
    <div class="cost-budget-banner" role="status" data-req="FEAT-20.6">
      <span><span aria-hidden="true">! </span>{t("costs.budgetBanner.text", { pct: b.pct })}</span>
      <button type="button" class="cost-link" onClick={close}>{t("costs.budgetBanner.ok")}</button>
    </div>
  );
}
