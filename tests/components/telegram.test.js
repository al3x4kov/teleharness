// FEAT-21.3: L2 component tests for TelegramSection (Настройки → Telegram-мост).
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    TelegramSection: "src/components/views/TelegramSection.jsx",
    SettingsView: "src/components/views/SettingsView.jsx",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  installFetch();
});

function baseStatus(over = {}) {
  return {
    enabled: false,
    state: "stopped",
    envDisabled: false,
    envDisabledMessage: null,
    hasToken: true,
    tokenMask: "123456…7890",
    botUsername: "@teleharness_test_bot",
    proxyUrl: "",
    portalUrl: "https://example.test/teleharness",
    allowedChats: [
      { chatId: "111222", username: "owner", firstName: "Alex", pairedAt: Date.now() - 60_000 },
    ],
    pairCode: null,
    filters: { permission: true, question: true, temporalGate: true, turnError: true, turnDone: false },
    allowDangerousFromTelegram: false,
    quietHours: { enabled: false, start: "23:00", end: "08:00" },
    mutedUntil: 0,
    lastError: null,
    stats: { sent: 12, commands: 4, callbacks: 3, rejectedUnauth: 1 },
    ...over,
  };
}

test("TelegramSection: рендерит статус, write-only маску токена и баннер стенда без утечки секрета", async () => {
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/telegram/status",
      reply: () => baseStatus({
        state: "disabled_env",
        envDisabled: true,
        envDisabledMessage: "Отключено на стенде (TELEHARNESS_ENV=stand)",
      }),
    },
  ]);

  const { root } = t$.mount(ui.TelegramSection);
  const badge = await t$.waitFor(() => $(root, ".tg-badge"));
  assert.match(badge.textContent, /Отключён на стенде/);
  assert.match(root.textContent, /TELEHARNESS_ENV=stand/);
  assert.match(root.textContent, /@teleharness_test_bot/);
  assert.match(root.textContent, /123456…7890/);
  const tokenInput = $(root, "#tg-token-input");
  assert.equal(tokenInput.value, "", "поле токена write-only и всегда пустое при загрузке");
  assert.equal(tokenInput.type, "password");
});

test("TelegramSection: генерация /pair кода, отправка теста и переключение фильтров", async () => {
  let lastPut = null;
  let testSent = 0;
  installFetch([
    { method: "GET", path: "/teleharness/api/telegram/status", reply: () => baseStatus({ enabled: true, state: "connected" }) },
    {
      method: "POST",
      path: "/teleharness/api/telegram/pair-code",
      reply: () => ({ code: "AB12CD", expiresAt: Date.now() + 5 * 60_000 }),
    },
    {
      method: "POST",
      path: "/teleharness/api/telegram/test",
      reply: () => {
        testSent += 1;
        return { ok: true };
      },
    },
    {
      method: "PUT",
      path: "/teleharness/api/telegram/config",
      reply: ({ body }) => {
        lastPut = body;
        return baseStatus({
          enabled: true,
          state: "connected",
          filters: { ...baseStatus().filters, ...(body.filters || {}) },
          allowDangerousFromTelegram: body.allowDangerousFromTelegram ?? false,
        });
      },
    },
  ]);

  const { root } = t$.mount(ui.TelegramSection);
  await t$.waitFor(() => $(root, '[data-tg-state="connected"]'));

  // Pair code generation
  t$.click(byText(root, "button", "Сгенерировать код привязки"));
  await t$.waitFor(() => /\/pair AB12CD/.test(root.textContent));

  // Send test message
  t$.click(byText(root, "button", "Отправить тест"));
  await t$.waitFor(() => /Тестовое сообщение отправлено/.test(root.textContent));
  assert.equal(testSent, 1);

  // Toggle filter switch
  const doneSwitch = $$(root, 'button[role="switch"]').find((b) => {
    const labelId = b.getAttribute("aria-labelledby");
    return labelId && $(root, `#${labelId}`)?.textContent?.includes("Итоги ходов");
  });
  assert.ok(doneSwitch, "переключатель «Итоги ходов» найден");
  t$.click(doneSwitch);
  await t$.waitFor(() => lastPut !== null);
  assert.equal(lastPut.filters.turnDone, true);
});

test("TelegramSection: аварийный отзыв требует подтверждения и очищает чаты", async () => {
  let revoked = 0;
  installFetch([
    { method: "GET", path: "/teleharness/api/telegram/status", reply: () => baseStatus({ enabled: true, state: "connected" }) },
    {
      method: "POST",
      path: "/teleharness/api/telegram/emergency-revoke",
      reply: () => {
        revoked += 1;
        return baseStatus({ enabled: false, state: "stopped", allowedChats: [] });
      },
    },
  ]);

  const { root } = t$.mount(ui.TelegramSection);
  await t$.waitFor(() => $(root, ".tg-card"));

  const revokeBtn = byText(root, "button", "Отвязать все чаты и остановить бота");
  assert.ok(revokeBtn);
  t$.click(revokeBtn);
  const confirmBtn = await t$.waitFor(() => byText(root, "button", "Да, отвязать и остановить"));
  assert.equal(revoked, 0, "без подтверждения запрос не уходит");
  t$.click(confirmBtn);
  await t$.waitFor(() => revoked === 1);
  await t$.waitFor(() => /Все чаты отвязаны/.test(root.textContent));
});

test("SettingsView notifications: admin видит карточку Telegram-мост, тенант — нет", async () => {
  ui.store.me.value = { id: "u1", name: "Tenant", role: "user" };
  installFetch([]);
  const u = t$.mount(ui.SettingsView, { section: "notifications" });
  await t$.flush(5);
  assert.equal(u.root.textContent.includes("Telegram-мост"), false, "тенант не видит Telegram-мост в Уведомлениях");
  u.unmount();

  ui.store.me.value = { id: "admin", name: "admin", role: "admin" };
  const a = t$.mount(ui.SettingsView, { section: "notifications" });
  await t$.flush(5);
  assert.equal(a.root.textContent.includes("Telegram-мост"), true, "админ видит переход в Telegram-мост");
  a.unmount();
  assert.equal(fetchCalls.some((c) => c.path.includes("/telegram/")), false);
});
