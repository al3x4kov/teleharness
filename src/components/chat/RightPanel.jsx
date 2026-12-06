// FEAT-20.37 + FEAT-20.38: правая панель открытого чата на ПК (>= 1024 px).
// Поиск по MCP и Skills, секции «MCP», «Skills» (клик открывает модальное окно
// с названием и полным текстом SKILL.md) и «План» (только когда текущий ход
// его отдал). Состояния загрузка/пусто/ошибка у каждой секции независимы.
import { useEffect, useState } from "preact/hooks";
import { t } from "../../lib/i18n.js";
import { mcpView } from "../../lib/mcp-status.js";
import {
  active,
  hydratePlanFromHistory,
  loadPlan,
  me,
  panelDirOf,
  panelMcp,
  panelMcpError,
  panelSkills,
  panelSkillsError,
  planOf,
  refreshPanelEnvironment,
  retryPanelMcp,
  retryPanelSkills,
  sessions,
  stopPanelEnvironment,
} from "../../lib/store.js";
import { bindingOf } from "../../lib/engine.js";
import { api } from "../../lib/api.js";
import DevServicesCard from "../DevServicesCard.jsx";
import { navigate } from "../../lib/router.js";
import { fmtTokens } from "../settings/McpControlPlane.jsx";
import SkillModal from "./SkillModal.jsx";
import "../right-panel.css";

// До 5 видимых строк, дальше — «Показать все (N)» / «Свернуть» (BRIEF-20.37).
const VISIBLE = 5;

// Слова статусов этапов — в aria-label (бриф: значки в списке, слова — для
// доступных имён).
function stepLabel(status) {
  if (status === "completed") return t("rightPanel.stepCompleted");
  if (status === "in_progress") return t("rightPanel.stepInProgress");
  return t("rightPanel.stepPending");
}

// FEAT-20.38: регистронезависимая фильтрация MCP (имя + русский статус) и
// Skills (имя + id + описание). При пустом запросе возвращает исходные списки.
export function filterPanelItems(query, mcpList, skillsList) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return { filtering: false, mcp: mcpList, skills: skillsList };
  const mcp = Array.isArray(mcpList)
    ? mcpList.filter((s) => {
        const name = String(s?.name ?? "").toLowerCase();
        const statusText = String(mcpView(s).text ?? "").toLowerCase();
        return name.includes(q) || statusText.includes(q);
      })
    : mcpList;
  const skills = Array.isArray(skillsList)
    ? skillsList.filter((s) => {
        const name = String(s?.name ?? "").toLowerCase();
        const id = String(s?.id ?? "").toLowerCase();
        const desc = String(s?.description ?? "").toLowerCase();
        return name.includes(q) || id.includes(q) || desc.includes(q);
      })
    : skillsList;
  return { filtering: true, mcp, skills };
}

function Section({ label, title, count, children }) {
  return (
    <section class="rp-section" aria-label={label}>
      <header class="rp-head">
        <h3 class="rp-h">{title}</h3>
        {count != null && <span class="rp-count">{count}</span>}
      </header>
      {children}
    </section>
  );
}

// Скелетон загрузки: role="status" с подписью для скрин-ридеров.
function SkeletonBody({ label }) {
  return (
    <div class="rp-skeleton" role="status">
      <span class="rp-sr">{label}</span>
      <span class="rp-sk-line" />
      <span class="rp-sk-line" />
      <span class="rp-sk-line" />
    </div>
  );
}

// Ошибка секции: ✕ + «Не удалось загрузить» + «Повторить» (role="status").
function ErrorBody({ onRetry }) {
  return (
    <div class="rp-error" role="status">
      <span class="rp-error-text">
        <span class="rp-error-x" aria-hidden="true">✕</span> {t("rightPanel.loadError")}
      </span>
      <button class="rp-retry" type="button" onClick={onRetry}>
        {t("rightPanel.retry")}
      </button>
    </div>
  );
}

// Секция MCP: точка цвета статуса + имя моно + слово статуса справа; «why» —
// тултип (в строку не выводим, BUG-03.13).
function McpBody({ list, total, filtering, error, open, onToggle }) {
  if (error && (total === 0 || list == null)) return <ErrorBody onRetry={retryPanelMcp} />;
  if (list == null) return <SkeletonBody label={t("rightPanel.mcpLoading")} />;
  if (total === 0) return <div class="rp-empty">{t("rightPanel.mcpEmpty")}</div>;
  if (filtering && list.length === 0) return <div class="rp-empty">{t("rightPanel.noMatches")}</div>;
  const rows = filtering || open ? list : list.slice(0, VISIBLE);
  return (
    <>
      <div class="rp-rows">
        {rows.map((s) => {
          const v = mcpView(s);
          // ИСКЛЮЧЕНИЕ (бриф): «подключается» — точка акцентом с пульсацией.
          const pending = s.status === "pending";
          return (
            <div class="rp-row rp-mcp" key={s.name} title={v.why ?? undefined}>
              <span class={"rp-dot dot-" + (pending ? "pending" : v.tone)} aria-hidden="true" />
              <span class="rp-name">{s.name}</span>
              <span class={"rp-word" + (v.tone === "bad" ? " w-bad" : v.tone === "warn" ? " w-warn" : "")}>{v.text}</span>
            </div>
          );
        })}
      </div>
      {!filtering && list.length > VISIBLE && (
        <button class="rp-more" type="button" aria-expanded={open} onClick={onToggle}>
          {open ? t("rightPanel.collapse") : t("rightPanel.showAll", { n: list.length })}
        </button>
      )}
    </>
  );
}

// Секция Skills: кликабельная кнопка >= 40px — имя моно + описание в одну
// строку с многоточием; клик открывает SkillModal (FEAT-20.38).
function SkillsBody({ list, total, filtering, error, open, onToggle, onSelect }) {
  if (error && (total === 0 || list == null)) return <ErrorBody onRetry={retryPanelSkills} />;
  if (list == null) return <SkeletonBody label={t("rightPanel.skillsLoading")} />;
  if (total === 0) return <div class="rp-empty">{t("rightPanel.skillsEmpty")}</div>;
  if (filtering && list.length === 0) return <div class="rp-empty">{t("rightPanel.noMatches")}</div>;
  const rows = filtering || open ? list : list.slice(0, VISIBLE);
  return (
    <>
      <div class="rp-rows rp-skill-rows">
        {rows.map((s) => (
          <button
            class="rp-skill"
            type="button"
            key={s.id || s.name}
            title={s.description || s.name || s.id}
            onClick={() => onSelect(s)}
          >
            <span class="rp-name">{s.name || s.id}</span>
            {s.description && <span class="rp-desc">{s.description}</span>}
          </button>
        ))}
      </div>
      {!filtering && list.length > VISIBLE && (
        <button class="rp-more" type="button" aria-expanded={open} onClick={onToggle}>
          {open ? t("rightPanel.collapse") : t("rightPanel.showAll", { n: list.length })}
        </button>
      )}
    </>
  );
}

export default function RightPanel({ id }) {
  // Раскрытие списков, строка поиска и открытый скилл — локальное состояние панели.
  const [mcpOpen, setMcpOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedSkill, setSelectedSkill] = useState(null);
  const [mcpBudget, setMcpBudget] = useState(null);

  // Реактивно читаем папку чата, роль и длину загруженной истории: на F5
  // me.value, sessions.value и active.value.messages доезжают асинхронно
  // после первого монтажа панели.
  const dir = panelDirOf(id);
  const isAdmin = me.value?.role === "admin";
  const msgCount = active.value?.id === id && Array.isArray(active.value.messages) ? active.value.messages.length : 0;

  useEffect(() => {
    if (!isAdmin || typeof api?.getMcpControlState !== "function") {
      setMcpBudget(null);
      return;
    }
    let cancelled = false;
    api.getMcpControlState()
      .then((d) => {
        if (!cancelled && d?.tokenBudget) setMcpBudget(d.tokenBudget);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isAdmin, id]);

  useEffect(() => {
    // Смена чата сбрасывает локальный фильтр и открытую модалку.
    setQuery("");
    setSelectedSkill(null);
  }, [id]);

  useEffect(() => {
    // Окружение — по папке открытого чата (admin; тенанту сервер считает сам).
    // Смена чата или приезд папки чата после F5 — новый запрос (panel.js гасит гонки);
    // при уходе из чата — отмена таймеров ретрая и ответов в полёте.
    refreshPanelEnvironment(dir);
    return () => stopPanelEnvironment();
  }, [id, dir]);

  useEffect(() => {
    // План дочитывается с сервера один раз за жизнь страницы.
    loadPlan(id);
  }, [id]);

  useEffect(() => {
    // Если на F5 /plan ответил [] раньше, чем доехали роль admin и история чата.
    if (isAdmin && msgCount > 0) hydratePlanFromHistory(id);
  }, [id, isAdmin, msgCount]);

  const rawMcp = panelMcp.value;
  const rawSkills = panelSkills.value;
  const { filtering, mcp: filteredMcp, skills: filteredSkills } = filterPanelItems(query, rawMcp, rawSkills);
  const mcpTotal = Array.isArray(rawMcp) ? rawMcp.length : 0;
  const skillsTotal = Array.isArray(rawSkills) ? rawSkills.length : 0;

  const plan = planOf(id);
  const planShown = Array.isArray(plan) && plan.length > 0;
  const done = planShown ? plan.filter((item) => item.status === "completed").length : 0;

  const session = Array.isArray(sessions.value) ? sessions.value.find((s) => s.id === id) : null;
  const chatEngine = bindingOf(session)?.engine ?? null;
  const activeBudget = (chatEngine && mcpBudget?.byCli?.[chatEngine]) ? mcpBudget.byCli[chatEngine] : mcpBudget;

  return (
    <>
      <aside class="right-panel" aria-label={planShown ? t("rightPanel.ariaWithPlan") : t("rightPanel.ariaBase")}>
        <div class="rp-search">
          <input
            class="rp-search-input"
            type="search"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder={t("rightPanel.searchPlaceholder")}
            aria-label={t("rightPanel.searchAria")}
          />
          {query && (
            <button
              class="rp-search-clear"
              type="button"
              aria-label={t("rightPanel.searchClear")}
              onClick={() => setQuery("")}
            >
              ×
            </button>
          )}
        </div>
        <Section
          label={t("rightPanel.mcpLabel")}
          title={t("rightPanel.mcpTitle")}
          count={filtering && mcpTotal > 0 ? `${filteredMcp.length}/${mcpTotal}` : null}
        >
          {isAdmin && activeBudget && activeBudget.totalTokens > 0 && (
            <button
              type="button"
              class={"rp-mcp-budget" + (activeBudget.level === "danger" ? " is-danger" : activeBudget.level === "warn" ? " is-warn" : "")}
              title={t("rightPanel.mcpBudgetTitle")}
              data-testid="rp-mcp-budget"
              onClick={() => navigate("/settings/mcp")}
            >
              <span>
                {activeBudget.level === "danger" ? "✕ " : activeBudget.level === "warn" ? "⚠ " : ""}
                {t("rightPanel.mcpBudget")}
                {chatEngine && mcpBudget?.byCli?.[chatEngine] ? ` (${chatEngine})` : ""}
              </span>
              <span class="rp-mcp-budget-val">{fmtTokens(activeBudget.totalTokens)}</span>
            </button>
          )}
          <McpBody
            list={filteredMcp}
            total={mcpTotal}
            filtering={filtering}
            error={panelMcpError.value}
            open={mcpOpen}
            onToggle={() => setMcpOpen(!mcpOpen)}
          />
        </Section>
        <Section
          label={t("rightPanel.skillsLabel")}
          title={t("rightPanel.skillsTitle")}
          count={filtering && skillsTotal > 0 ? `${filteredSkills.length}/${skillsTotal}` : null}
        >
          <SkillsBody
            list={filteredSkills}
            total={skillsTotal}
            filtering={filtering}
            error={panelSkillsError.value}
            open={skillsOpen}
            onToggle={() => setSkillsOpen(!skillsOpen)}
            onSelect={(s) => setSelectedSkill(s)}
          />
        </Section>
        {isAdmin && dir && (
          <Section label={t("rightPanel.servicesLabel")} title={t("rightPanel.servicesTitle")}>
            <DevServicesCard directory={dir} compact title={t("rightPanel.servicesCardTitle")} />
          </Section>
        )}
        {planShown && (
          <Section label={t("rightPanel.planLabel")} title={t("rightPanel.planTitle")} count={`${done}/${plan.length}`}>
            <ol class="rp-plan">
              {plan.map((item, i) => (
                <li key={item.id ?? `${i}:${item.content}`} class={"rp-step st-" + item.status} aria-label={stepLabel(item.status)}>
                  <span class="rp-step-dot" aria-hidden="true">
                    {item.status === "completed" ? "✓" : null}
                  </span>
                  <span class="rp-step-text">{item.content}</span>
                </li>
              ))}
            </ol>
            <p class="rp-plan-hint">{t("rightPanel.planHint")}</p>
          </Section>
        )}
      </aside>
      {selectedSkill && (
        <SkillModal skill={selectedSkill} directory={dir} onClose={() => setSelectedSkill(null)} />
      )}
    </>
  );
}
