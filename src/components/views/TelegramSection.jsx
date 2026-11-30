// FEAT-21.3: Настройки → Telegram-мост (admin-only, BRIEF-21.3).
// Write-only Bot Token (в GET только маска + @bot_username), одноразовый /pair (5 мин),
// фильтры Attention Board, защита опасных команд, тихие часы, Proxy URL, аварийный отзыв.
import { useEffect, useState } from "preact/hooks";
import { api } from "../../lib/api.js";
import { L, locale } from "../../lib/i18n.js";
import "./telegram.css";

function getStateView() {
  return {
    connected: { label: L("Connected", "Подключён"), cls: "is-ok" },
    connecting: { label: L("Connecting…", "Подключаемся…"), cls: "is-warn" },
    stopped: { label: L("Stopped", "Остановлен"), cls: "" },
    disabled_env: { label: L("Disabled in env", "Отключён на стенде"), cls: "is-warn" },
    conflict_409: { label: L("Conflict 409: token in use", "Конфликт 409: токен занят"), cls: "is-err" },
    error: { label: L("No connection to Telegram", "Нет связи с Telegram"), cls: "is-err" },
  };
}

function getFilterItems() {
  return [
    ["permission", L("Permission requests", "Запросы разрешений"), L("Approve or deny agent actions directly from Telegram", "Подтверждение или отклонение действий агента прямо из Telegram")],
    ["question", L("Questions and agent plan", "Вопросы и план агента"), L("Question card with answer choices", "Карточка вопроса с вариантами ответа")],
    ["temporalGate", L("Temporal step approvals", "Одобрение шагов Temporal"), L("Approval for key pipeline steps", "Подтверждение ключевых шагов пайпов")],
    ["turnError", L("Errors and crashes", "Ошибки и падения"), L("Turn failures, limits, nightly pipeline crashes", "Сбои ходов, лимиты, падения ночных пайпов")],
    ["turnDone", L("Turn summaries", "Итоги ходов"), L("Brief summary after a long turn finishes", "Краткий итог после завершения длинного хода")],
  ];
}

function getCommands() {
  return [
    ["/board", L("Attention Board summary", "Сводка Attention Board")],
    ["/status", L("Active turns and server status", "Активные ходы и состояние сервера")],
    [L("/new <project> <task>", "/new <проект> <задача>"), L("Create a chat and start a turn", "Создать чат и запустить ход")],
    ["/stop <id>", L("Stop a turn with confirmation", "Остановить ход с подтверждением")],
    ["/mute 1h", L("Pause notifications (/unmute to resume)", "Пауза уведомлений (/unmute — снять)")],
    ["/help", L("Command reference", "Справка по командам")],
  ];
}

function fmtCountdown(expiresAt, now) {
  const sec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export default function TelegramSection({ client = api } = {}) {
  const [st, setSt] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [tokenInput, setTokenInput] = useState("");
  const [proxyInput, setProxyInput] = useState("");
  const [portalInput, setPortalInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null); // { ok, text }
  const [pairBusy, setPairBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  async function refresh() {
    setLoadErr(null);
    try {
      const data = await client.telegramStatus();
      setSt(data);
      setProxyInput(data.proxyUrl || "");
      setPortalInput(data.portalUrl || (typeof location !== "undefined" ? `${location.origin}/teleharness` : ""));
    } catch (err) {
      setLoadErr(err?.message || L("Failed to load Telegram bridge status", "Не удалось загрузить статус Telegram-моста"));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (!st?.pairCode?.expiresAt) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [st?.pairCode?.expiresAt]);

  async function saveConfig(patch = {}) {
    setSaving(true);
    setNotice(null);
    try {
      const payload = {
        proxyUrl: proxyInput.trim(),
        portalUrl: portalInput.trim(),
        ...patch,
      };
      if (tokenInput.trim()) payload.botToken = tokenInput.trim();
      const next = await client.telegramUpdateConfig(payload);
      setSt(next);
      setTokenInput("");
      setNotice({ ok: true, text: next.botUsername ? L(`Saved (${next.botUsername})`, `Сохранено (${next.botUsername})`) : L("Settings saved", "Настройки сохранены") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || L("Failed to save settings", "Не удалось сохранить настройки") });
    } finally {
      setSaving(false);
    }
  }

  async function genPairCode() {
    setPairBusy(true);
    setNotice(null);
    try {
      const res = await client.telegramPairCode();
      setSt((prev) => (prev ? { ...prev, pairCode: res } : prev));
      setNow(Date.now());
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || L("Failed to generate code", "Не удалось сгенерировать код") });
    } finally {
      setPairBusy(false);
    }
  }

  async function copyPair() {
    if (!st?.pairCode?.code) return;
    const cmd = `/pair ${st.pairCode.code}`;
    try {
      await navigator.clipboard?.writeText(cmd);
      setNotice({ ok: true, text: L(`Copied: ${cmd}`, `Скопировано: ${cmd}`) });
    } catch {
      setNotice({ ok: true, text: L(`Send to bot: ${cmd}`, `Отправьте боту: ${cmd}`) });
    }
  }

  async function sendTest() {
    setTestBusy(true);
    setNotice(null);
    try {
      const r = await client.telegramTest();
      setNotice(r.ok ? { ok: true, text: L("Test message sent to Telegram", "Тестовое сообщение отправлено в Telegram") } : { ok: false, text: r.error || L("Send failed", "Ошибка отправки") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || L("Failed to send test", "Не удалось отправить тест") });
    } finally {
      setTestBusy(false);
    }
  }

  async function removeChat(chatId) {
    setNotice(null);
    try {
      const next = await client.telegramRemoveChat(chatId);
      setSt(next);
      setNotice({ ok: true, text: L("Chat unlinked", "Чат отвязан") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || L("Failed to unlink chat", "Не удалось отвязать чат") });
    }
  }

  async function emergencyRevoke() {
    setNotice(null);
    try {
      const next = await client.telegramEmergencyRevoke();
      setSt(next);
      setConfirmRevoke(false);
      setNotice({ ok: true, text: L("All chats unlinked, bot stopped, pending buttons invalidated", "Все чаты отвязаны, бот остановлен, ожидающие кнопки аннулированы") });
    } catch (err) {
      setNotice({ ok: false, text: err?.body?.error || err?.message || L("Emergency revoke failed", "Ошибка аварийного отзыва") });
    }
  }

  if (loadErr) {
    return (
      <div class="tg-section" data-feat="FEAT-21.3">
        <div class="tg-banner is-err" role="alert">{loadErr}</div>
        <button class="btn" type="button" onClick={refresh}>{L("Retry", "Повторить")}</button>
      </div>
    );
  }

  if (!st) {
    return (
      <div class="sk-lines set-sk" role="status" aria-label={L("Loading Telegram bridge…", "Загрузка Telegram-моста…")}>
        <span class="sk sk-line" />
        <span class="sk sk-line sk-line-60" />
        <span class="sk sk-line sk-line-40" />
      </div>
    );
  }

  const stateView = getStateView();
  const badge = stateView[st.state] ?? stateView.stopped;
  const pairActive = st.pairCode && st.pairCode.expiresAt > now;

  return (
    <div class="tg-section" data-feat="FEAT-21.3">
      {/* Status card */}
      <section class="tg-card">
        <div class="tg-head">
          <h2 class="tg-title">{L("Telegram bridge", "Telegram-мост")}</h2>
          <span class={`tg-badge ${badge.cls}`} data-tg-state={st.state}>
            <span class="tg-dot" aria-hidden="true" />
            {badge.label}
          </span>
        </div>
        {st.envDisabled && (
          <div class="tg-banner" role="status">
            {st.envDisabledMessage || L("Polling is disabled by environment policy.", "Polling отключён политикой окружения.")}
          </div>
        )}
        {st.lastError && (
          <div class="tg-banner is-err" role="alert">{st.lastError}</div>
        )}
        {notice && (
          <div class={`tg-banner ${notice.ok ? "is-ok" : "is-err"}`} role={notice.ok ? "status" : "alert"}>
            {notice.text}
          </div>
        )}
        <div class="tg-toggle-row">
          <div class="tg-toggle-label">
            <span class="tg-toggle-title" id="tg-enabled-label">{L("Enable bridge", "Включить мост")}</span>
            <span class="tg-hint">
              {st.botUsername ? L(`Bot ${st.botUsername} (${st.tokenMask})`, `Бот ${st.botUsername} (${st.tokenMask})`) : st.hasToken ? L(`Token set (${st.tokenMask})`, `Токен задан (${st.tokenMask})`) : L("No token set", "Токен не задан")}
            </span>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="tg-enabled-label"
            aria-checked={st.enabled ? "true" : "false"}
            disabled={saving || !st.hasToken}
            onClick={() => saveConfig({ enabled: !st.enabled })}
          />
        </div>
        <div class="tg-stats">
          <span>{L("Sent:", "Отправлено:")} {st.stats?.sent ?? 0}</span>
          <span>{L("Commands:", "Команд:")} {st.stats?.commands ?? 0}</span>
          <span>{L("Approvals:", "Подтверждений:")} {st.stats?.callbacks ?? 0}</span>
          <span>{L("Unauthorized rejected:", "Чужих отклонено:")} {st.stats?.rejectedUnauth ?? 0}</span>
        </div>
      </section>

      {/* Bot token + Proxy + Portal URL */}
      <section class="tg-card">
        <h3 class="tg-title">{L("Bot connection (@BotFather)", "Подключение бота (@BotFather)")}</h3>
        <div class="tg-field">
          <label htmlFor="tg-token-input">{L("Bot token (@BotFather)", "Токен бота (@BotFather)")}</label>
          <input
            id="tg-token-input"
            class="tg-input"
            type="password"
            autocomplete="off"
            value={tokenInput}
            placeholder={st.hasToken ? L(`${st.tokenMask} saved (leave empty to keep)`, `${st.tokenMask} сохранено (оставьте пустым, чтобы не менять)`) : "123456789:AAH..."}
            onInput={(e) => setTokenInput(e.currentTarget.value)}
          />
          <p class="tg-hint">{L("Stored only in data/telegram.json (0600) and never sent back to the browser.", "Хранится только в data/telegram.json (0600) и никогда не возвращается в браузер.")}</p>
        </div>
        <div class="tg-field">
          <label htmlFor="tg-proxy-input">{L("HTTPS / HTTP proxy (optional)", "HTTPS / HTTP прокси (опционально)")}</label>
          <input
            id="tg-proxy-input"
            class="tg-input"
            type="url"
            value={proxyInput}
            placeholder="http://127.0.0.1:8080"
            onInput={(e) => setProxyInput(e.currentTarget.value)}
          />
          <p class="tg-hint">{L("Specify if api.telegram.org is not directly reachable from the server.", "Укажите, если api.telegram.org недоступен напрямую с сервера.")}</p>
        </div>
        <div class="tg-field">
          <label htmlFor="tg-portal-input">{L("Portal URL for \"Open in portal\" buttons", "URL портала для кнопок «Открыть в портале»")}</label>
          <input
            id="tg-portal-input"
            class="tg-input"
            type="url"
            value={portalInput}
            placeholder="https://portal.example.com/teleharness"
            onInput={(e) => setPortalInput(e.currentTarget.value)}
          />
        </div>
        <div class="tg-actions">
          <button class="btn-primary" type="button" disabled={saving} onClick={() => saveConfig()}>
            {saving ? L("Checking…", "Проверяем…") : L("Save and verify", "Сохранить и проверить")}
          </button>
          {st.hasToken && (
            <button class="btn" type="button" disabled={saving} onClick={() => saveConfig({ verify: true })}>
              {L("Test connection", "Проверить соединение")}
            </button>
          )}
        </div>
      </section>

      {/* Pairing & Allowed Chats */}
      <section class="tg-card">
        <div class="tg-head">
          <h3 class="tg-title">{L("Linked chats", "Привязанные чаты")} ({st.allowedChats?.length ?? 0})</h3>
          <button class="btn" type="button" disabled={pairBusy || !st.hasToken} onClick={genPairCode}>
            {pairBusy ? L("Generating…", "Генерируем…") : L("Generate pairing code", "Сгенерировать код привязки")}
          </button>
        </div>
        {st.pairCooldownUntil && st.pairCooldownUntil > now && (
          <div class="tg-banner is-err" role="alert">
            {L(`Pairing is temporarily locked after 5 failed /pair attempts (until ${new Date(st.pairCooldownUntil).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}).`, `Привязка временно заблокирована после 5 неверных попыток /pair (до ${new Date(st.pairCooldownUntil).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}).`)}
          </div>
        )}
        {pairActive && (
          <div class="tg-pair-box" data-testid="tg-pair-box">
            <div>
              <div class="tg-pair-code">/pair {st.pairCode.code}</div>
              <div class="tg-pair-ttl">{L("Send to the bot within", "Отправьте боту в течение")} {fmtCountdown(st.pairCode.expiresAt, now)}</div>
            </div>
            <button class="btn" type="button" onClick={copyPair}>{L("Copy", "Скопировать")}</button>
          </div>
        )}
        {st.allowedChats?.length ? (
          <ul class="tg-chat-list">
            {st.allowedChats.map((c) => (
              <li class="tg-chat-row" key={c.chatId}>
                <div class="tg-chat-meta">
                  <span class="tg-chat-name">{c.username || c.firstName || L("Telegram user", "Пользователь Telegram")}</span>
                  <span class="tg-chat-id">chat_id: {c.chatId}</span>
                </div>
                <button class="btn" type="button" onClick={() => removeChat(c.chatId)}>{L("Unlink", "Отвязать")}</button>
              </li>
            ))}
          </ul>
        ) : (
          <p class="tg-hint">{L("No linked chats yet. Save the token, click \"Generate pairing code\", and send the /pair command to the bot.", "Пока нет привязанных чатов. Сохраните токен, нажмите «Сгенерировать код привязки» и отправьте команду /pair боту.")}</p>
        )}
        {st.allowedChats?.length > 0 && (
          <div class="tg-actions">
            <button class="btn" type="button" disabled={testBusy} onClick={sendTest}>
              {testBusy ? L("Sending…", "Отправляем…") : L("Send test", "Отправить тест")}
            </button>
          </div>
        )}
      </section>

      {/* Event filters, Dangerous commands, Quiet hours */}
      <section class="tg-card">
        <h3 class="tg-title">{L("Events and security", "События и безопасность")}</h3>
        {getFilterItems().map(([key, label, hint]) => (
          <div class="tg-toggle-row" key={key}>
            <div class="tg-toggle-label">
              <span class="tg-toggle-title" id={`tg-f-${key}`}>{label}</span>
              <span class="tg-hint">{hint}</span>
            </div>
            <button
              class="switch"
              type="button"
              role="switch"
              aria-labelledby={`tg-f-${key}`}
              aria-checked={st.filters?.[key] !== false ? "true" : "false"}
              disabled={saving}
              onClick={() => saveConfig({ filters: { ...st.filters, [key]: !(st.filters?.[key] !== false) } })}
            />
          </div>
        ))}
        <div class="tg-toggle-row">
          <div class="tg-toggle-label">
            <span class="tg-toggle-title" id="tg-danger-guard">{L("Guard against accidental approval of dangerous commands", "Защита от случайного подтверждения опасных команд")}</span>
            <span class="tg-hint">{L("For rm -rf, sudo, git push --force, show only \"Deny\" and \"Open in portal\". Secrets are always masked as [REDACTED].", "Для rm -rf, sudo, git push --force показывать только «Отклонить» и «Открыть в портале». Секреты всегда маскируются в [REDACTED].")}</span>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="tg-danger-guard"
            aria-checked={st.blockDangerousApprove !== false ? "true" : "false"}
            disabled={saving}
            onClick={() => saveConfig({ blockDangerousApprove: !(st.blockDangerousApprove !== false) })}
          />
        </div>
        <div class="tg-toggle-row">
          <div class="tg-toggle-label">
            <span class="tg-toggle-title" id="tg-quiet-label">{L("Quiet hours", "Тихие часы")}</span>
            <span class="tg-hint">{L("Suppress regular turn summaries; critical requests arrive immediately.", "Подавляют итоги обычных ходов; критические запросы приходят сразу.")}</span>
          </div>
          <button
            class="switch"
            type="button"
            role="switch"
            aria-labelledby="tg-quiet-label"
            aria-checked={st.quietHours?.enabled ? "true" : "false"}
            disabled={saving}
            onClick={() =>
              saveConfig({
                quietHours: {
                  ...st.quietHours,
                  enabled: !st.quietHours?.enabled,
                  tz: st.quietHours?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || null,
                },
              })
            }
          />
        </div>
        {st.quietHours?.enabled && (
          <div class="tg-quiet-times">
            <span>{L("From", "С")}</span>
            <input
              type="time"
              value={st.quietHours.from || "23:00"}
              onChange={(e) => saveConfig({ quietHours: { ...st.quietHours, from: e.currentTarget.value } })}
            />
            <span>{L("to", "до")}</span>
            <input
              type="time"
              value={st.quietHours.to || "08:00"}
              onChange={(e) => saveConfig({ quietHours: { ...st.quietHours, to: e.currentTarget.value } })}
            />
          </div>
        )}
      </section>

      {/* Commands reference */}
      <section class="tg-card">
        <h3 class="tg-title">{L("Bot commands", "Команды бота")}</h3>
        <div class="tg-cmd-list">
          {getCommands().map(([cmd, desc]) => (
            <div class="tg-cmd-item" key={cmd}>
              <div><code>{cmd}</code></div>
              <div class="tg-hint">{desc}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Security alerts */}
      {st.securityAlerts?.length > 0 && (
        <section class="tg-card">
          <h3 class="tg-title">{L("Security log", "Журнал безопасности")}</h3>
          <ul class="tg-chat-list">
            {[...st.securityAlerts].reverse().slice(0, 5).map((a, i) => (
              <li class="tg-chat-row" key={`${a.at}-${i}`}>
                <div class="tg-chat-meta">
                  <span class="tg-chat-name">{a.text}</span>
                  <span class="tg-chat-id">{new Date(a.at).toLocaleString(locale())}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Emergency revoke */}
      <section class="tg-card tg-danger">
        <h3 class="tg-title">{L("Emergency revoke", "Аварийный отзыв")}</h3>
        <p class="tg-hint">{L("If your phone is lost, immediately unlinks all chats, stops the bot, and invalidates all pending buttons in chat.", "При потере телефона мгновенно отвязывает все чаты, останавливает бота и аннулирует все ожидающие кнопки в чате.")}</p>
        {!confirmRevoke ? (
          <button class="btn-danger tg-danger-btn" type="button" onClick={() => setConfirmRevoke(true)}>
            {L("Unlink all chats and stop bot", "Отвязать все чаты и остановить бота")}
          </button>
        ) : (
          <div class="tg-actions">
            <button class="btn-danger" type="button" onClick={emergencyRevoke}>{L("Yes, unlink and stop", "Да, отвязать и остановить")}</button>
            <button class="btn" type="button" onClick={() => setConfirmRevoke(false)}>{L("Cancel", "Отмена")}</button>
          </div>
        )}
      </section>
    </div>
  );
}
