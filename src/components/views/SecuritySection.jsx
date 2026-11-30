// FEAT-20.5: Раздел «Настройки → Безопасность» для обычного пользователя и администратора.
import { useEffect, useState } from "preact/hooks";
import { connection, me } from "../../lib/store.js";
import { navigate } from "../../lib/router.js";
import { L, locale } from "../../lib/i18n.js";
import {
  NETWORK_MODE_HINTS,
  NETWORK_MODE_LABELS,
  applyPendingChange,
  createDomainRequest,
  decideAdminRequest,
  exportSecurityJournalUrl,
  fetchAdminRequests,
  fetchCodexCheck,
  fetchSecurityJournal,
  fetchSecurityOverview,
  fetchSelftest,
  fetchUserNetwork,
  rejectPendingChange,
  runCodexCheck,
  runSelftest,
  saveProtectedFiles,
  saveUserNetwork,
  securityPendingRequestsCount,
  securityTick,
  setAdminSandbox,
  validateDomainClient,
} from "../../lib/security-client.js";
import "./security.css";

function getAdminTabs() {
  return [
    { id: "overview", label: L("Overview", "Обзор") },
    { id: "requests", label: L("Requests", "Запросы") },
    { id: "network", label: L("Network", "Сеть") },
    { id: "selftest", label: L("Self-test", "Проверка") },
    { id: "codex", label: "Codex" },
    { id: "journal", label: L("Journal", "Журнал") },
  ];
}

function getTenantTabs() {
  return [
    { id: "overview", label: L("Overview", "Обзор") },
    { id: "journal", label: L("My journal", "Мой журнал") },
  ];
}

const ADMIN_ONLY_TAB_IDS = new Set(["requests", "network", "selftest", "codex"]);

function getKindLabels() {
  return {
    command: L("Command", "Команда"),
    network: L("Network", "Сеть"),
    memory: L("Protected file", "Защищённый файл"),
    request: L("Access request", "Запрос доступа"),
    policy: L("Policy", "Политика"),
    selftest: L("Self-test", "Самопроверка"),
    codex: "Codex",
    codex_gate: L("Codex gate", "Ворота Codex"),
    sandbox: L("Sandbox", "Песочница"),
    turn: L("Turn", "Ход"),
    file: L("File", "Файл"),
    mcp: "MCP",
    permission: L("Permission", "Разрешение"),
  };
}

function getResultLabels() {
  return {
    ok: L("Succeeded", "Выполнено"),
    allowed: L("Allowed", "Разрешено"),
    approved: L("Approved", "Одобрено"),
    blocked: L("Blocked", "Заблокировано"),
    denied: L("Denied", "Отклонено"),
    pending: L("Pending", "Ждёт решения"),
    deferred: L("Deferred", "Отложено"),
    reverted: L("Reverted", "Откатано"),
    error: L("Error", "Ошибка"),
    timeout: L("Timeout", "Таймаут"),
    interrupted: L("Interrupted", "Прервано"),
  };
}

function getRequestStatusLabels() {
  return {
    pending: L("Pending", "Ждёт решения"),
    approved_once: L("Allowed (24h)", "Разрешён (24 ч)"),
    approved_always: L("Allowed always", "Разрешён навсегда"),
    denied: L("Denied", "Отклонён"),
    expired: L("Expired", "Истёк"),
  };
}

function fmtTime(ts) {
  if (!ts) return "—";
  try {
    return new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return String(ts);
  }
}

function isOffline() {
  return connection.value?.state === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false);
}

function StatusPill({ tone = "muted", icon = "•", children }) {
  return (
    <span class={`sec-pill is-${tone}`}>
      <span aria-hidden="true">{icon}</span>
      <span>{children}</span>
    </span>
  );
}

function RequestDomainCard({ onCreated, offline }) {
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState("");
  const [reason, setReason] = useState("");
  const [fieldErr, setFieldErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    const v = validateDomainClient(domain, { allowWildcard: false });
    if (!v.ok) {
      setFieldErr(v.error);
      return;
    }
    setBusy(true);
    setFieldErr("");
    setNotice(null);
    try {
      const res = await createDomainRequest({ domain: v.normalized, reason: reason.trim() });
      setDomain("");
      setReason("");
      setOpen(false);
      setNotice({
        tone: "ok",
        text: res?.duplicate
          ? L(`Request for ${v.normalized} has already been sent to the administrator.`, `Запрос на ${v.normalized} уже отправлен администратору.`)
          : L(`Request for ${v.normalized} sent to the administrator.`, `Запрос на ${v.normalized} отправлен администратору.`),
      });
      onCreated?.();
    } catch (err) {
      setNotice({
        tone: "bad",
        text: err?.status === 429
          ? L("Active request limit reached (10). Wait for administrator approval.", "Достигнут лимит активных запросов (10). Дождитесь решения администратора.")
          : err?.body?.error || L("Failed to submit request — check your connection.", "Не удалось отправить запрос — проверьте связь."),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="sec-form">
      {notice && (
        <div class={`sec-banner is-${notice.tone}`} role={notice.tone === "bad" ? "alert" : "status"}>
          <span>{notice.text}</span>
        </div>
      )}
      {!open ? (
        <div class="sec-actions">
          <button class="access-btn" type="button" disabled={offline} onClick={() => setOpen(true)}>
            {L("Request domain access", "Запросить доступ к домену")}
          </button>
        </div>
      ) : (
        <form class="sec-form" onSubmit={submit} novalidate>
          <div class="sec-field">
            <label htmlFor="sec-req-domain">{L("Domain", "Домен")}</label>
            <input
              id="sec-req-domain"
              class={"sec-input" + (fieldErr ? " is-invalid" : "")}
              type="text"
              autocomplete="off"
              spellcheck={false}
              placeholder="api.example.com"
              value={domain}
              aria-invalid={fieldErr ? "true" : undefined}
              onInput={(e) => {
                setDomain(e.currentTarget.value);
                setFieldErr("");
              }}
            />
            {fieldErr && <div class="sec-field-err" role="alert">{fieldErr}</div>}
          </div>
          <div class="sec-field">
            <label htmlFor="sec-req-reason">{L("Reason for access (optional)", "Зачем нужен доступ (необязательно)")}</label>
            <input
              id="sec-req-reason"
              class="sec-input"
              type="text"
              maxLength={300}
              placeholder={L("e.g., fetching API documentation", "Например, загрузка документации API")}
              value={reason}
              onInput={(e) => setReason(e.currentTarget.value)}
            />
          </div>
          <div class="sec-actions">
            <button class="access-btn is-primary" type="submit" disabled={busy || offline || !domain.trim()}>
              {busy ? L("Sending…", "Отправляем…") : L("Submit request", "Отправить запрос")}
            </button>
            <button class="access-btn" type="button" disabled={busy} onClick={() => { setOpen(false); setFieldErr(""); }}>
              {L("Cancel", "Отмена")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function OverviewTab({ data, isAdmin, offline, onReload }) {
  const [sbxBusy, setSbxBusy] = useState(false);
  const [sbxErr, setSbxErr] = useState("");
  const [pendingBusy, setPendingBusy] = useState(null);
  const [pendingMsg, setPendingMsg] = useState(null);
  const [protEdit, setProtEdit] = useState(false);
  const [protText, setProtText] = useState("");
  const [protBusy, setProtBusy] = useState(false);
  const [protMsg, setProtMsg] = useState(null);

  const toggleAdminSandbox = async () => {
    if (sbxBusy || offline) return;
    setSbxBusy(true);
    setSbxErr("");
    try {
      await setAdminSandbox(!data.adminSandbox);
      await onReload();
    } catch (err) {
      setSbxErr(err?.body?.error || L("Failed to change sandbox mode.", "Не удалось изменить режим песочницы."));
    } finally {
      setSbxBusy(false);
    }
  };

  const handlePending = async (id, action) => {
    setPendingBusy(id);
    setPendingMsg(null);
    try {
      if (action === "apply") await applyPendingChange(id);
      else await rejectPendingChange(id);
      setPendingMsg({ tone: "ok", text: action === "apply" ? L("Change applied.", "Изменение применено.") : L("Change rejected.", "Изменение отклонено.") });
      await onReload();
    } catch (err) {
      if (err?.status === 409) {
        setPendingMsg({
          tone: "warn",
          text: err?.body?.error || L("The file changed since the edit was staged. List refreshed.", "Файл изменился с момента создания правки. Список обновлён."),
        });
        await onReload();
      } else {
        setPendingMsg({ tone: "bad", text: err?.body?.error || L("Failed to process the edit.", "Не удалось обработать правку.") });
      }
    } finally {
      setPendingBusy(null);
    }
  };

  const openProtectedEditor = () => {
    setProtText((data.protectedFiles?.custom || []).join("\n"));
    setProtMsg(null);
    setProtEdit(true);
  };

  const saveProtected = async (e) => {
    e.preventDefault();
    setProtBusy(true);
    setProtMsg(null);
    try {
      const lines = protText.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      await saveProtectedFiles(lines);
      setProtEdit(false);
      setProtMsg({ tone: "ok", text: L("Protected files list updated.", "Список защищённых файлов обновлён.") });
      await onReload();
    } catch (err) {
      setProtMsg({ tone: "bad", text: err?.body?.error || L("Failed to save list.", "Не удалось сохранить список.") });
    } finally {
      setProtBusy(false);
    }
  };

  const sbxOk = Boolean(data.sandbox?.ok);
  const net = data.network || { mode: "registries", domains: [], grants: [] };
  const modeLabel = NETWORK_MODE_LABELS[net.mode] || net.mode;
  const pendingItems = Array.isArray(data.pendingChanges) ? data.pendingChanges : [];
  const capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
  const mandatoryPatterns = data.protectedFiles?.mandatory || [".git/hooks/**", ".git/config"];
  const allProtected = data.protectedFiles?.patterns || [];
  const userProtected = allProtected.filter((p) => !mandatoryPatterns.includes(p));

  return (
    <ul class="card-list">
      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{L("Command sandbox", "Песочница команд")}</div>
            <StatusPill tone={sbxOk ? "ok" : "bad"} icon={sbxOk ? "✓" : "✕"}>
              {sbxOk ? L("Running", "Работает") : L("Unavailable", "Недоступна")}
            </StatusPill>
          </div>
          <div class="set-hint">
            {sbxOk
              ? L("Agent commands run isolated in your workspace without access to other users' or server files.", "Команды агентов выполняются изолированно в вашей рабочей папке без доступа к файлам других пользователей и сервера.")
              : L("Command sandbox is unavailable — user command execution is blocked (fail-closed).", "Песочница команд недоступна — запуск команд пользователей заблокирован (безопасный отказ).")}
          </div>
          {isAdmin && (
            <>
              <div class="sec-meta">
                <span>{L("Engine:", "Движок:")} <b>{data.sandbox?.engine || "—"}</b></span>
                {data.sandbox?.latencyMs != null && <span>{L("Avg latency:", "Средняя задержка:")} <b>{data.sandbox.latencyMs} {L("ms", "мс")}</b></span>}
                {data.selftest?.ranAt && (
                  <span>
                    {L("Self-test:", "Самопроверка:")} <b>{data.selftest.ok ? L("passed", "пройдена") : L("has errors", "есть ошибки")}</b> ({fmtTime(data.selftest.ranAt)})
                  </span>
                )}
              </div>
              {data.sandbox?.slow && (
                <div class="sec-banner is-warn" role="status">
                  <span>{L(`Sandbox container startup takes over 3 seconds (${data.sandbox.latencyMs} ms).`, `Запуск контейнера песочницы занимает больше 3 секунд (${data.sandbox.latencyMs} мс).`)}</span>
                </div>
              )}
              {data.audit?.status === "degraded" && (
                <div class="sec-banner is-bad" role="alert">
                  <span>{L(`Security journal is in degraded mode (lost: ${data.audit.lost ?? 0}). Check free disk space.`, `Журнал безопасности в деградированном режиме (потерь: ${data.audit.lost ?? 0}). Проверьте свободное место на диске.`)}</span>
                </div>
              )}
              <div class="set-row" style="padding: 6px 0 0 0;">
                <div class="set-main">
                  <div class="row-title" id="sec-admin-sbx-title">{L("Sandbox my chats", "Мои чаты в песочнице")}</div>
                  <div class="set-hint">
                    {L("By default, administrator chats run without a sandbox. Memory file protection and the journal always remain active.", "По умолчанию чаты администратора работают без песочницы. Защита файлов памяти и журнал действуют всегда.")}
                  </div>
                </div>
                <button
                  class="switch"
                  type="button"
                  role="switch"
                  aria-labelledby="sec-admin-sbx-title"
                  aria-checked={data.adminSandbox ? "true" : "false"}
                  disabled={sbxBusy || offline}
                  onClick={toggleAdminSandbox}
                />
              </div>
              {sbxErr && <div class="sec-field-err" role="alert">{sbxErr}</div>}
            </>
          )}
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{L("Network access", "Доступ к сети")}</div>
            <StatusPill tone={net.mode === "none" ? "muted" : "ok"} icon="●">{modeLabel}</StatusPill>
          </div>
          <div class="set-hint">{NETWORK_MODE_HINTS[net.mode] || ""}</div>
          {net.domains?.length > 0 && (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{L("Allowed domains:", "Разрешённые домены:")}</div>
              <div class="sec-chips">
                {net.domains.map((d) => <span class="sec-chip" key={d}>{d}</span>)}
              </div>
            </div>
          )}
          {net.grants?.length > 0 && (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{L("Temporary grants (24h):", "Временные разрешения (24 ч):")}</div>
              <div class="sec-chips">
                {net.grants.map((g) => (
                  <span class="sec-chip" key={g.id || g.domain}>
                    {g.domain} · {L("until", "до")} {fmtTime(g.expiresAt)}
                  </span>
                ))}
              </div>
            </div>
          )}
          <RequestDomainCard offline={offline} onCreated={onReload} />
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{L("Protected file edits (pending approval)", "Правки защищённых файлов (ждут решения)")}</div>
            <StatusPill tone={pendingItems.length ? "warn" : "muted"} icon={pendingItems.length ? "!" : "✓"}>
              {pendingItems.length ? L(`Pending: ${pendingItems.length}`, `Ждут: ${pendingItems.length}`) : L("None pending", "Нет ожидающих")}
            </StatusPill>
          </div>
          {pendingMsg && (
            <div class={`sec-banner is-${pendingMsg.tone}`} role={pendingMsg.tone === "bad" ? "alert" : "status"}>
              <span>{pendingMsg.text}</span>
            </div>
          )}
          {pendingItems.length === 0 ? (
            <div class="set-hint">{L("When an agent tries to modify a protected file (e.g., CLAUDE.md or .git/config), the edit appears here for approval.", "Когда агент пытается изменить защищённый файл (например, CLAUDE.md или .git/config), правка появляется здесь для подтверждения.")}</div>
          ) : (
            <ul class="sec-list">
              {pendingItems.map((it) => (
                <li class="sec-item" key={it.id}>
                  <div class="sec-row-head">
                    <b>{it.relPath}</b>
                    <span class="sec-meta">{fmtTime(it.createdAt)}</span>
                  </div>
                  <div class="sec-meta">
                    <span>{L("Action:", "Действие:")} {it.action === "create" ? L("create", "создание") : L("modify", "изменение")}</span>
                    {it.reason && <span>{L("Reason:", "Причина:")} {it.reason}</span>}
                  </div>
                  <div class="sec-actions">
                    <button
                      class="access-btn is-primary"
                      type="button"
                      disabled={pendingBusy === it.id || offline}
                      onClick={() => handlePending(it.id, "apply")}
                    >
                      {pendingBusy === it.id ? L("Applying…", "Применяем…") : L("Apply", "Применить")}
                    </button>
                    <button
                      class="access-btn is-danger"
                      type="button"
                      disabled={pendingBusy === it.id || offline}
                      onClick={() => handlePending(it.id, "reject")}
                    >
                      {L("Reject", "Отклонить")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div class="row-title">{L("Protected memory & Git files", "Защищённые файлы памяти и Git")}</div>
            {isAdmin && !protEdit && (
              <button class="access-btn" type="button" disabled={offline} onClick={openProtectedEditor}>
                {L("Edit list", "Изменить список")}
              </button>
            )}
          </div>
          <div class="set-hint">{L("Agents cannot silently modify these files — edits require your confirmation.", "Агенты не могут молча менять эти файлы — правки требуют вашего подтверждения.")}</div>
          {protMsg && (
            <div class={`sec-banner is-${protMsg.tone}`} role={protMsg.tone === "bad" ? "alert" : "status"}>
              <span>{protMsg.text}</span>
            </div>
          )}
          <div>
            <div class="sec-meta" style="margin-bottom: 6px;">{L("Mandatory (cannot be removed):", "Обязательные (нельзя убрать):")}</div>
            <div class="sec-chips">
              {mandatoryPatterns.map((p) => (
                <span class="sec-chip is-locked" key={p} title={L("Mandatory protection", "Обязательная защита")}>{p}</span>
              ))}
            </div>
          </div>
          {!protEdit ? (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{L("Memory and instruction files:", "Файлы памяти и инструкций:")}</div>
              <div class="sec-chips">
                {userProtected.map((p) => <span class="sec-chip" key={p}>{p}</span>)}
              </div>
            </div>
          ) : (
            <form class="sec-form" onSubmit={saveProtected}>
              <div class="sec-field">
                <label htmlFor="sec-prot-text">{L("Patterns (one per line)", "Шаблоны (по одному на строку)")}</label>
                <textarea
                  id="sec-prot-text"
                  class="sec-textarea"
                  value={protText}
                  onInput={(e) => setProtText(e.currentTarget.value)}
                />
              </div>
              <div class="sec-actions">
                <button class="access-btn is-primary" type="submit" disabled={protBusy || offline}>
                  {protBusy ? L("Saving…", "Сохраняем…") : L("Save", "Сохранить")}
                </button>
                <button class="access-btn" type="button" disabled={protBusy} onClick={() => setProtEdit(false)}>
                  {L("Cancel", "Отмена")}
                </button>
              </div>
            </form>
          )}
        </div>
      </li>

      <li class="card">
        <div class="sec-card-body">
          <div class="row-title">{L("What works in the sandbox", "Что работает в песочнице")}</div>
          <div>
            {capabilities.map((cap) => (
              <div class="sec-cap-row" key={cap.id}>
                <StatusPill tone={cap.available ? "ok" : "muted"} icon={cap.available ? "✓" : "—"}>
                  {cap.available ? L("Available", "Доступно") : L("Disabled", "Отключено")}
                </StatusPill>
                <div class="sec-probe-main">
                  <div class="sec-probe-title">{cap.label}</div>
                  <div class="sec-probe-detail">{cap.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </li>
    </ul>
  );
}

function RequestsTab({ offline, tick }) {
  const [items, setItems] = useState(null);
  const [filter, setFilter] = useState("pending");
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [banner, setBanner] = useState(null);

  const load = async () => {
    try {
      const res = await fetchAdminRequests({ status: filter === "all" ? "" : filter });
      setItems(res.items || []);
      setErr("");
    } catch (e) {
      setErr(e?.status === 403 ? "__FORBIDDEN__" : e?.body?.error || L("Failed to load requests.", "Не удалось загрузить запросы."));
    }
  };

  useEffect(() => {
    load();
  }, [filter, tick]);

  const decide = async (reqItem, action) => {
    setBusyId(reqItem.id);
    setBanner(null);
    try {
      await decideAdminRequest(reqItem.id, { action, version: reqItem.version });
      setBanner({ tone: "ok", text: L(`Decision for domain ${reqItem.domain} saved.`, `Решение по домену ${reqItem.domain} сохранено.`) });
      await load();
    } catch (e) {
      if (e?.status === 409) {
        setBanner({ tone: "warn", text: L("Request was already handled on another device — list refreshed.", "Запрос уже был обработан на другом устройстве — список обновлён.") });
        await load();
      } else {
        setBanner({ tone: "bad", text: e?.body?.error || L("Failed to save decision.", "Не удалось сохранить решение.") });
      }
    } finally {
      setBusyId(null);
    }
  };

  if (err === "__FORBIDDEN__") {
    return <div class="sec-banner is-bad" role="alert">{L("Administrator only.", "Только администратору.")}</div>;
  }

  const requestStatusLabels = getRequestStatusLabels();

  return (
    <div class="sec-wrap">
      <div class="sec-actions">
        {[
          { id: "pending", label: L("Pending", "Ожидают") },
          { id: "all", label: L("All", "Все") },
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            class={"access-btn" + (filter === f.id ? " is-primary" : "")}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
        <button class="access-btn" type="button" onClick={load}>{L("Refresh", "Обновить")}</button>
      </div>

      {banner && (
        <div class={`sec-banner is-${banner.tone}`} role={banner.tone === "bad" ? "alert" : "status"}>
          <span>{banner.text}</span>
        </div>
      )}
      {err && (
        <div class="sec-banner is-bad" role="alert">
          <span>{err}</span>
          <button class="access-btn" type="button" onClick={load}>{L("Retry", "Повторить")}</button>
        </div>
      )}

      {items == null ? (
        <div class="card"><div class="sec-card-body">{L("Loading requests…", "Загрузка запросов…")}</div></div>
      ) : items.length === 0 ? (
        <div class="card">
          <div class="sec-card-body">
            <div class="set-hint">{L("No requests in the selected status.", "Нет запросов в выбранном статусе.")}</div>
          </div>
        </div>
      ) : (
        <ul class="sec-list">
          {items.map((r) => (
            <li class="sec-item" key={r.id}>
              <div class="sec-row-head">
                <div>
                  <b>{r.domain}</b>{" "}
                  <span class="sec-meta">{L("from", "от")} {r.userName || r.userId}</span>
                </div>
                <StatusPill
                  tone={r.status === "pending" ? "warn" : r.status === "denied" || r.status === "expired" ? "bad" : "ok"}
                  icon={r.status === "pending" ? "!" : r.status === "denied" ? "✕" : "✓"}
                >
                  {requestStatusLabels[r.status] || r.status}
                </StatusPill>
              </div>
              {r.reason && <div class="set-hint">{L("Reason:", "Причина:")} {r.reason}</div>}
              <div class="sec-meta">
                <span>{L("Created:", "Создан:")} {fmtTime(r.createdAt)}</span>
                {r.chatId && <span>{L("Chat:", "Чат:")} {r.chatId}</span>}
              </div>
              {r.status === "pending" && (
                <div class="sec-actions">
                  <button
                    class="access-btn is-primary"
                    type="button"
                    disabled={busyId === r.id || offline}
                    onClick={() => decide(r, "allow_once")}
                  >
                    {L("Once (24h)", "Разово (24 ч)")}
                  </button>
                  <button
                    class="access-btn"
                    type="button"
                    disabled={busyId === r.id || offline}
                    onClick={() => decide(r, "allow_always")}
                  >
                    {L("Always", "Всегда")}
                  </button>
                  <button
                    class="access-btn is-danger"
                    type="button"
                    disabled={busyId === r.id || offline}
                    onClick={() => decide(r, "deny")}
                  >
                    {L("Deny", "Отклонить")}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UserNetworkTab({ users, offline, onReload }) {
  const nonAdminUsers = (users || []).filter((u) => u.role !== "admin");
  const list = nonAdminUsers.length > 0 ? nonAdminUsers : (users || []);
  const [selectedId, setSelectedId] = useState(list[0]?.id || "");
  const [mode, setMode] = useState("registries");
  const [domainsText, setDomainsText] = useState("");
  const [grants, setGrants] = useState([]);
  const [fieldErrors, setFieldErrors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (!selectedId && list[0]?.id) setSelectedId(list[0].id);
  }, [list.length]);

  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    setLoading(true);
    setNotice(null);
    setFieldErrors([]);
    fetchUserNetwork(selectedId)
      .then((res) => {
        if (!alive) return;
        setMode(res.network?.mode || "registries");
        setDomainsText((res.network?.domains || []).join("\n"));
        setGrants(res.grants || []);
      })
      .catch((e) => {
        if (alive) setNotice({ tone: "bad", text: e?.body?.error || L("Failed to load network settings.", "Не удалось загрузить настройки сети.") });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [selectedId]);

  const validateLines = (rawText) => {
    const lines = rawText.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const errs = [];
    const clean = [];
    for (const line of lines) {
      const v = validateDomainClient(line, { allowWildcard: true });
      if (!v.ok) errs.push({ value: line, error: v.error });
      else clean.push(v.normalized);
    }
    return { errs, clean };
  };

  const onSave = async (e) => {
    e.preventDefault();
    if (!selectedId) return;
    const { errs, clean } = validateLines(domainsText);
    setFieldErrors(errs);
    if (errs.length > 0) return;
    setBusy(true);
    setNotice(null);
    try {
      await saveUserNetwork(selectedId, { mode, domains: clean });
      setDomainsText(clean.join("\n"));
      setNotice({ tone: "ok", text: L("Network settings saved.", "Настройки сети сохранены.") });
      onReload?.();
    } catch (err) {
      if (Array.isArray(err?.body?.fieldErrors)) {
        setFieldErrors(err.body.fieldErrors);
      } else {
        setNotice({ tone: "bad", text: err?.body?.error || L("Failed to save network settings.", "Не удалось сохранить настройки сети.") });
      }
    } finally {
      setBusy(false);
    }
  };

  if (list.length === 0) {
    return (
      <div class="card">
        <div class="sec-card-body">
          <div class="set-hint">{L("No users yet. Create an account in Settings → Users.", "Пользователей пока нет. Создайте учётную запись в «Настройки → Пользователи».")}</div>
        </div>
      </div>
    );
  }

  return (
    <div class="card">
      <div class="sec-card-body">
        <div class="row-title">{L("User network", "Сеть пользователей")}</div>
        <form class="sec-form" onSubmit={onSave}>
          <div class="sec-field">
            <label htmlFor="sec-net-user">{L("User", "Пользователь")}</label>
            <select
              id="sec-net-user"
              class="sec-select"
              value={selectedId}
              onChange={(e) => setSelectedId(e.currentTarget.value)}
            >
              {list.map((u) => (
                <option key={u.id} value={u.id}>{u.name} ({u.role === "admin" ? L("admin", "админ") : L("member", "участник")})</option>
              ))}
            </select>
          </div>

          <div class="sec-field">
            <label htmlFor="sec-net-mode">{L("Network mode", "Режим сети")}</label>
            <select
              id="sec-net-mode"
              class="sec-select"
              value={mode}
              disabled={loading || busy}
              onChange={(e) => setMode(e.currentTarget.value)}
            >
              {Object.entries(NETWORK_MODE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
            <div class="set-hint">{NETWORK_MODE_HINTS[mode]}</div>
          </div>

          <div class="sec-field">
            <label htmlFor="sec-net-domains">{L("Allowed domains (one per line)", "Разрешённые домены (по одному на строку)")}</label>
            <textarea
              id="sec-net-domains"
              class={"sec-textarea" + (fieldErrors.length ? " is-invalid" : "")}
              placeholder={"api.example.com\n*.docs.example.com"}
              value={domainsText}
              disabled={loading || busy}
              onInput={(e) => {
                setDomainsText(e.currentTarget.value);
                if (fieldErrors.length) setFieldErrors(validateLines(e.currentTarget.value).errs);
              }}
            />
            <div class="set-hint">
              {L("Pattern ", "Шаблон ")}<code>*.example.com</code>{L(" allows subdomains, but does ", " разрешает поддомены, но ")}<b>{L("not", "не")}</b>{L(" include ", " включает сам ")}<code>example.com</code>{L('. Local addresses, IPs, and "*" are always blocked.', ". Локальные адреса, IP и «*» всегда запрещены.")}
            </div>
            {fieldErrors.length > 0 && (
              <div class="sec-field-err" role="alert">
                {fieldErrors.map((fe) => (
                  <div key={`${fe.value}-${fe.error}`}><b>{fe.value}:</b> {fe.error}</div>
                ))}
              </div>
            )}
          </div>

          {grants.length > 0 && (
            <div>
              <div class="sec-meta" style="margin-bottom: 6px;">{L("Active one-time grants (24h):", "Активные разовые разрешения (24 ч):")}</div>
              <div class="sec-chips">
                {grants.map((g) => (
                  <span class="sec-chip" key={g.id || g.domain}>{g.domain} · {L("until", "до")} {fmtTime(g.expiresAt)}</span>
                ))}
              </div>
            </div>
          )}

          {notice && (
            <div class={`sec-banner is-${notice.tone}`} role={notice.tone === "bad" ? "alert" : "status"}>
              <span>{notice.text}</span>
            </div>
          )}

          <div class="sec-actions">
            <button class="access-btn is-primary" type="submit" disabled={busy || loading || offline}>
              {busy ? L("Saving…", "Сохраняем…") : L("Save network policy", "Сохранить политику сети")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SelftestTab({ initial, offline, onReload }) {
  const [data, setData] = useState(initial || null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (initial) setData(initial);
    else {
      fetchSelftest().then(setData).catch(() => {});
    }
  }, [initial]);

  const start = async () => {
    setRunning(true);
    setErr("");
    try {
      const res = await runSelftest();
      setData(res);
      onReload?.();
    } catch (e) {
      if (e?.status === 409) {
        setErr(L("Self-test is already running — wait for it to finish.", "Самопроверка уже выполняется — подождите завершения."));
      } else {
        setErr(e?.body?.error || L("Failed to start sandbox self-test.", "Не удалось запустить проверку песочницы."));
      }
    } finally {
      setRunning(false);
    }
  };

  const probes = Array.isArray(data?.probes) ? data.probes : [];
  const passed = probes.filter((p) => p.ok).length;

  return (
    <div class="sec-wrap">
      <div class="card">
        <div class="sec-card-body">
          <div class="sec-row-head">
            <div>
              <div class="row-title">{L("Sandbox self-test (11 probes)", "Проверка песочницы (11 проб)")}</div>
              <div class="sec-meta">
                {data?.ranAt
                  ? <>{L("Last run:", "Последний запуск:")} {fmtTime(data.ranAt)} · {data.durationMs ?? 0} {L("ms", "мс")} · {L(`passed ${passed} of ${probes.length}`, `пройдено ${passed} из ${probes.length}`)}</>
                  : L("Self-test has not been run yet.", "Самопроверка ещё не запускалась.")}
              </div>
            </div>
            <button class="access-btn is-primary" type="button" disabled={running || offline} onClick={start}>
              {running ? L("Testing…", "Проверяем…") : L("Run self-test", "Запустить проверку")}
            </button>
          </div>
          {data?.ranAt && (
            <StatusPill tone={data.ok ? "ok" : "bad"} icon={data.ok ? "✓" : "✕"}>
              {data.ok ? L("All probes passed", "Все пробы пройдены") : L("Isolation issues detected", "Обнаружены проблемы изоляции")}
            </StatusPill>
          )}
          {err && <div class="sec-banner is-warn" role="alert"><span>{err}</span></div>}
        </div>
      </div>

      {probes.length > 0 && (
        <ul class="sec-list">
          {probes.map((p) => (
            <li class="sec-probe" key={p.id}>
              <div class="sec-probe-main">
                <div class="sec-probe-title">{p.label || p.id}</div>
                {p.detail && <div class="sec-probe-detail">{p.detail}</div>}
              </div>
              <StatusPill tone={p.ok ? "ok" : "bad"} icon={p.ok ? "✓" : "✕"}>
                {p.ok ? L("Passed", "Пройдена") : L("Failed", "Ошибка")}
              </StatusPill>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CodexTab({ initialCheck, initialGate, offline, onReload }) {
  const [state, setState] = useState({ check: initialCheck || null, gate: initialGate || null });
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (initialCheck || initialGate) {
      setState({ check: initialCheck || null, gate: initialGate || null });
    } else {
      fetchCodexCheck().then(setState).catch(() => {});
    }
  }, [initialCheck, initialGate]);

  const start = async () => {
    setRunning(true);
    setErr("");
    try {
      const res = await runCodexCheck();
      setState(res);
      onReload?.();
    } catch (e) {
      setErr(e?.status === 409 ? L("Codex check is already running.", "Проверка Codex уже выполняется.") : e?.body?.error || L("Failed to run Codex check.", "Не удалось выполнить проверку Codex."));
    } finally {
      setRunning(false);
    }
  };

  const gate = state.gate || {};
  const check = state.check || {};

  return (
    <div class="card">
      <div class="sec-card-body">
        <div class="sec-row-head">
          <div class="row-title">{L("Codex for users", "Codex для пользователей")}</div>
          <StatusPill tone={gate.allowed ? "ok" : "warn"} icon={gate.allowed ? "✓" : "!"}>
            {gate.allowed ? L("Ready to enable", "Готов к выдаче") : L("Granting blocked", "Выдача заблокирована")}
          </StatusPill>
        </div>
        <div class="set-hint">
          {L("Codex for regular users runs in ", "Codex для обычных пользователей работает в режиме ")}<code>read-only</code>{L(" mode with the built-in shell disabled and the ", " с отключённым встроенным shell и инструментом ")}<code>teleharness_shell</code>{L(" tool inside the sandbox. Access can be granted only after a passing Codex check and a fresh (under 24h) sandbox self-test.", " в песочнице. Выдача открывается только после успешной проверки Codex и свежей (не старше 24 ч) самопроверки песочницы.")}
        </div>
        {!gate.allowed && gate.reason && (
          <div class="sec-banner is-warn" role="status">
            <span>{gate.reason}</span>
          </div>
        )}
        <div class="sec-meta">
          <span>{L("Codex version:", "Версия Codex:")} <b>{check.version || L("unknown", "не определена")}</b></span>
          <span>{L("Last check:", "Последняя проверка:")} <b>{fmtTime(check.ranAt ?? check.checkedAt)}</b></span>
          <span>{L("Check status:", "Статус проверки:")} <b>{check.ok ? L("passed", "пройдена") : (check.ranAt ?? check.checkedAt) ? L("failed", "не пройдена") : L("not run", "не запускалась")}</b></span>
        </div>
        {err && <div class="sec-banner is-bad" role="alert"><span>{err}</span></div>}
        <div class="sec-actions">
          <button class="access-btn is-primary" type="button" disabled={running || offline} onClick={start}>
            {running ? L("Checking Codex…", "Проверяем Codex…") : L("Run Codex check", "Запустить проверку Codex")}
          </button>
          <button class="access-btn" type="button" onClick={() => navigate("/settings/users")}>
            {L("Go to accounts", "К учётным записям")}
          </button>
        </div>
      </div>
    </div>
  );
}

function JournalTab({ isAdmin, users, noticeText, tick }) {
  const [userFilter, setUserFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [resultFilter, setResultFilter] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [exportErr, setExportErr] = useState("");

  const load = async ({ cursor = "", append = false } = {}) => {
    setLoading(true);
    setErr("");
    try {
      const res = await fetchSecurityJournal({
        admin: isAdmin,
        user: isAdmin ? userFilter : "",
        kind: kindFilter,
        result: resultFilter,
        q: query.trim(),
        cursor,
        limit: 50,
      });
      setItems((prev) => (append && Array.isArray(prev) ? [...prev, ...(res.items || [])] : (res.items || [])));
      setNextCursor(res.nextCursor || null);
    } catch (e) {
      setErr(e?.body?.error || L("Failed to load journal.", "Не удалось загрузить журнал."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [isAdmin, userFilter, kindFilter, resultFilter, tick]);

  const onSearch = (e) => {
    e.preventDefault();
    load();
  };

  const onExport = async () => {
    setExportErr("");
    const url = exportSecurityJournalUrl({
      user: userFilter,
      kind: kindFilter,
      result: resultFilter,
      q: query.trim(),
    });
    try {
      const res = await fetch(url);
      if (res.status === 413) {
        const body = await res.json().catch(() => ({}));
        setExportErr(body.error || L("Too many records to export (>100,000). Narrow the filters.", "Слишком много записей для выгрузки (>100 000). Сузьте фильтры."));
        return;
      }
      if (!res.ok) {
        setExportErr(L(`Failed to export journal (HTTP ${res.status}).`, `Не удалось выгрузить журнал (HTTP ${res.status}).`));
        return;
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "teleharness-security-journal.jsonl";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch {
      setExportErr(L("Failed to export journal — check your connection.", "Не удалось выгрузить журнал — проверьте связь."));
    }
  };

  const kindLabels = getKindLabels();
  const resultLabels = getResultLabels();

  return (
    <div class="sec-wrap">
      {!isAdmin && (
        <div class="sec-banner" role="status">
          <span>{noticeText || L("Administrator can view the agent activity journal", "Администратор видит журнал действий агентов")}</span>
        </div>
      )}

      <div class="card">
        <div class="sec-card-body">
          <form class="sec-form" onSubmit={onSearch}>
            <div class="sec-filters">
              {isAdmin && (
                <select class="sec-select" aria-label={L("Filter by user", "Фильтр по пользователю")} value={userFilter} onChange={(e) => setUserFilter(e.currentTarget.value)}>
                  <option value="">{L("All users", "Все пользователи")}</option>
                  {(users || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              )}
              <select class="sec-select" aria-label={L("Event type", "Тип события")} value={kindFilter} onChange={(e) => setKindFilter(e.currentTarget.value)}>
                <option value="">{L("All types", "Все типы")}</option>
                {Object.entries(kindLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <select class="sec-select" aria-label={L("Result", "Результат")} value={resultFilter} onChange={(e) => setResultFilter(e.currentTarget.value)}>
                <option value="">{L("All results", "Все результаты")}</option>
                {Object.entries(resultLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <input
                class="sec-input"
                type="search"
                placeholder={L("Search by target or reason", "Поиск по цели или причине")}
                aria-label={L("Search journal", "Поиск в журнале")}
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
            </div>
            <div class="sec-actions">
              <button class="access-btn is-primary" type="submit" disabled={loading}>{L("Search", "Найти")}</button>
              {isAdmin && (
                <button class="access-btn" type="button" onClick={onExport}>
                  {L("Export JSONL", "Выгрузить JSONL")}
                </button>
              )}
            </div>
          </form>
          {exportErr && <div class="sec-banner is-warn" role="alert"><span>{exportErr}</span></div>}
        </div>
      </div>

      {err && (
        <div class="sec-banner is-bad" role="alert">
          <span>{err}</span>
          <button class="access-btn" type="button" onClick={() => load()}>{L("Retry", "Повторить")}</button>
        </div>
      )}

      {items == null ? (
        <div class="card"><div class="sec-card-body">{L("Loading journal…", "Загрузка журнала…")}</div></div>
      ) : items.length === 0 ? (
        <div class="card"><div class="sec-card-body"><div class="set-hint">{L("No entries yet.", "Записей пока нет.")}</div></div></div>
      ) : (
        <ul class="sec-list">
          {items.map((it, idx) => (
            <li class="sec-item" key={it.id || `${it.at ?? it.ts}-${idx}`}>
              <div class="sec-row-head">
                <div>
                  <b>{kindLabels[it.kind] || it.kind}</b>
                  {it.target && <> · <code>{it.target}</code></>}
                </div>
                <StatusPill
                  tone={it.result === "ok" || it.result === "allowed" || it.result === "approved" ? "ok" : it.result === "pending" || it.result === "deferred" ? "warn" : "bad"}
                  icon={it.result === "ok" || it.result === "allowed" || it.result === "approved" ? "✓" : it.result === "pending" || it.result === "deferred" ? "!" : "✕"}
                >
                  {resultLabels[it.result] || it.result}
                </StatusPill>
              </div>
              <div class="sec-meta">
                <span>{fmtTime(it.at ?? it.ts)}</span>
                {isAdmin && (it.userName || it.userId) && <span>{L("User:", "Пользователь:")} {it.userName || it.userId}</span>}
                {it.reason && <span>{it.reason}</span>}
              </div>
              {isAdmin && it.cmd && <pre class="sec-code">{it.cmd}</pre>}
            </li>
          ))}
        </ul>
      )}

      {nextCursor && (
        <div class="sec-actions">
          <button class="access-btn" type="button" disabled={loading} onClick={() => load({ cursor: nextCursor, append: true })}>
            {loading ? L("Loading…", "Загружаем…") : L("Load more", "Загрузить ещё")}
          </button>
        </div>
      )}
    </div>
  );
}

export default function SecuritySection({ sub = null } = {}) {
  const isAdmin = me.value?.role === "admin";
  const offline = isOffline();
  const tick = securityTick.value;
  const pendingCount = securityPendingRequestsCount.value;
  const tabs = isAdmin ? getAdminTabs() : getTenantTabs();
  const activeTab = sub && tabs.some((t) => t.id === sub)
    ? sub
    : (sub && ADMIN_ONLY_TAB_IDS.has(sub) && !isAdmin ? "forbidden" : "overview");

  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const loadOverview = async () => {
    setLoading((prev) => (overview == null ? true : prev));
    try {
      const data = await fetchSecurityOverview({ admin: isAdmin });
      setOverview(data);
      setErr("");
    } catch (e) {
      setErr(e?.status === 403 ? L("Administrator only", "Только администратору") : e?.body?.error || L("Failed to load security settings.", "Не удалось загрузить настройки безопасности."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, [isAdmin, tick]);

  const pickTab = (id) => {
    navigate(id === "overview" ? "/settings/security" : `/settings/security/${id}`);
  };

  if (activeTab === "forbidden") {
    return (
      <div class="sec-wrap" data-feat="FEAT-20.5">
        <div class="sec-banner is-bad" role="alert">
          <span>{L("Administrator only.", "Только администратору.")}</span>
          <button class="access-btn" type="button" onClick={() => pickTab("overview")}>{L("Back to overview", "К обзору")}</button>
        </div>
      </div>
    );
  }

  return (
    <div class="sec-wrap" data-feat="FEAT-20.5">
      <div class="sec-tabs" role="tablist" aria-label={L("Security sections", "Разделы безопасности")}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            class={"sec-tab" + (activeTab === t.id ? " is-active" : "")}
            aria-selected={activeTab === t.id ? "true" : "false"}
            onClick={() => pickTab(t.id)}
          >
            <span>{t.label}</span>
            {t.id === "requests" && pendingCount > 0 && (
              <span class="sec-badge" aria-label={L(`Pending approval: ${pendingCount}`, `Ожидают решения: ${pendingCount}`)}>{pendingCount}</span>
            )}
          </button>
        ))}
      </div>

      {offline && (
        <div class="sec-banner is-warn" role="status">
          <span>{L("No connection to server — showing last known data, changes are unavailable.", "Нет связи с сервером — показаны последние данные, изменения недоступны.")}</span>
        </div>
      )}

      {loading && overview == null ? (
        <div class="card">
          <div class="sec-card-body" role="status">{L("Loading security section…", "Загрузка раздела безопасности…")}</div>
        </div>
      ) : err && overview == null ? (
        <div class="sec-banner is-bad" role="alert">
          <span>{err}</span>
          <button class="access-btn" type="button" onClick={loadOverview}>{L("Retry", "Повторить")}</button>
        </div>
      ) : (
        <>
          {activeTab === "overview" && (
            <OverviewTab data={overview} isAdmin={isAdmin} offline={offline} onReload={loadOverview} />
          )}
          {activeTab === "requests" && isAdmin && (
            <RequestsTab offline={offline} tick={tick} />
          )}
          {activeTab === "network" && isAdmin && (
            <UserNetworkTab users={overview?.users} offline={offline} onReload={loadOverview} />
          )}
          {activeTab === "selftest" && isAdmin && (
            <SelftestTab initial={overview?.selftest} offline={offline} onReload={loadOverview} />
          )}
          {activeTab === "codex" && isAdmin && (
            <CodexTab
              initialCheck={overview?.codexCheck}
              initialGate={overview?.codexGate}
              offline={offline}
              onReload={loadOverview}
            />
          )}
          {activeTab === "journal" && (
            <JournalTab
              isAdmin={isAdmin}
              users={overview?.users}
              noticeText={overview?.journalNotice}
              tick={tick}
            />
          )}
        </>
      )}
    </div>
  );
}
