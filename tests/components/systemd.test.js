// FEAT-21.5: L2 тесты UI Systemd + Timers + Journald Lite (ComputerTabs, ServicesTab,
// TimersTab, LogsTab, скрытие вкладок при available:false, щит self-protected, диагностика
// systemd-journal, «Разобрать с агентом» с отредактированным [REDACTED] хвостом).
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    SettingsView: "src/components/views/SettingsView.jsx",
    SystemdSection: "src/components/views/SystemdSection.jsx",
    ComputerTabs: "src/components/views/SystemdSection.jsx#ComputerTabs",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.host.value = null;
  ui.store.hostError.value = false;
  installFetch();
});

const ADMIN = { id: "admin", name: "admin", role: "admin" };
const HOST_OK = {
  cpu: { loadPct: 12, cores: 8 },
  ram: { usedGb: 4.2, totalGb: 16 },
  disks: [{ drive: "/", usedGb: 40, totalGb: 100, usedPct: 40 }],
  temp: { c: 45, label: "CPU" },
};

test("SettingsView → Компьютер: при available:false вкладки Systemd скрыты, на available:true показаны 4 вкладки + бейдж failed", async () => {
  ui.store.me.value = ADMIN;
  ui.store.host.value = HOST_OK;

  // 1) available: false → вкладок нет
  installFetch([
    { method: "GET", path: "/teleharness/api/host/systemd/status", reply: () => ({ available: false, reason: "non_linux", readOnly: true }) },
  ]);
  const h1 = t$.mount(ui.SettingsView, { section: "computer" });
  await t$.flush(8);
  assert.equal($(h1.root, ".sd-tabs"), null, "на non-Linux вкладки Systemd скрыты");
  assert.ok(h1.root.textContent.includes("Веб-терминал"));
  h1.unmount();

  // 2) available: true + failedCount: 2 → 4 вкладки и красный бейдж «2»
  installFetch([
    { method: "GET", path: "/teleharness/api/host/systemd/status", reply: () => ({ available: true, readOnly: true, failedCount: 2, manageableUnits: [] }) },
  ]);
  const h2 = t$.mount(ui.SettingsView, { section: "computer" });
  const tabs = await t$.waitFor(() => $(h2.root, ".sd-tabs"));
  assert.deepEqual(
    $$(tabs, "button[role='tab'] > span:first-child").map((x) => x.textContent),
    ["Ресурсы", "Службы", "Таймеры", "Журнал"],
  );
  assert.equal($(tabs, ".sd-tab-badge").textContent, "2");
});

test("ServicesTab: упавший баннер, щит на teleharness-web.service, бейдж read-only и подтверждение рестарта из allowlist", async () => {
  let restarted = false;
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/units",
      reply: () => ({
        available: true,
        readOnly: false,
        failedCount: 1,
        failed: [
          { unit: "broken.service", active: "failed", sub: "failed", description: "Broken unit", selfProtected: false, canManage: false, isStack: false },
        ],
        stack: [
          { unit: "teleharness-web.service", active: "active", sub: "running", description: "Teleharness Portal", memoryBytes: 104857600, uptimeS: 3600, restarts: 0, selfProtected: true, canManage: false, isStack: true },
          { unit: "teleharness-opencode.service", active: "active", sub: "running", description: "OpenCode", memoryBytes: 209715200, uptimeS: 1200, restarts: 1, selfProtected: false, canManage: true, isStack: true },
        ],
        allUnits: [],
      }),
    },
    {
      method: "POST",
      path: "/teleharness/api/host/systemd/units/teleharness-opencode.service/restart",
      reply: () => {
        restarted = true;
        return { ok: true, unit: "teleharness-opencode.service", action: "restart" };
      },
    },
  ]);

  let openedLogUnit = null;
  let lastFailed = -1;
  const { root } = t$.mount(ui.SystemdSection, {
    tab: "services",
    onOpenLogs: (u) => { openedLogUnit = u; },
    onFailedCount: (n) => { lastFailed = n; },
  });

  await t$.waitFor(() => root.textContent.includes("teleharness-web.service"));
  assert.equal(lastFailed, 1);
  assert.ok(root.textContent.includes("Упавшие юниты (1)"));
  assert.ok(root.textContent.includes("broken.service"));

  // На teleharness-web.service есть щит «Защищено от обрыва сессии» и НЕТ кнопки «Перезапустить»
  const webCard = $$(root, ".sd-card").find((el) => el.textContent.includes("teleharness-web.service"));
  assert.ok(webCard.querySelector('[data-self-protected="1"]'));
  assert.ok(webCard.textContent.includes("Защищено от обрыва сессии"));
  assert.equal(byText(webCard, "button", "Перезапустить"), null);

  // Клик «Журнал» на teleharness-web.service открывает журнал для него
  t$.click(byText(webCard, "button", "Журнал"));
  assert.equal(openedLogUnit, "teleharness-web.service");

  // На teleharness-opencode.service (в allowlist) есть кнопка «Перезапустить» → открывается модалка подтверждения
  const ocCard = $$(root, ".sd-card").find((el) => el.textContent.includes("teleharness-opencode.service"));
  t$.click(byText(ocCard, "button", "Перезапустить"));
  const modal = await t$.waitFor(() => document.querySelector(".modal"));
  assert.ok(modal.textContent.includes("teleharness-opencode.service"));
  t$.click(byText(modal, "button", "Подтвердить"));
  await t$.waitFor(() => restarted === true);
});

test("TimersTab отображает расписание и переходит в журнал активируемого сервиса", async () => {
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/timers",
      reply: () => ({
        available: true,
        timers: [
          {
            unit: "teleharness-backup.timer",
            activates: "teleharness-backup.service",
            description: "Ночной бэкап",
            nextIso: "2026-12-01T03:00:00Z",
            leftSec: 7200,
            lastIso: "2026-11-30T03:00:00Z",
            passedSec: 43200,
            lastResult: "success",
            lastFailed: false,
            isStack: true,
          },
        ],
      }),
    },
  ]);

  let logTarget = null;
  const { root } = t$.mount(ui.SystemdSection, { tab: "timers", onOpenLogs: (u) => { logTarget = u; } });
  await t$.waitFor(() => root.textContent.includes("teleharness-backup.timer"));
  assert.ok(root.textContent.includes("Ночной бэкап"));
  t$.click(byText(root, "button", "Журнал"));
  assert.equal(logTarget, "teleharness-backup.service");
});

test("LogsTab: показывает диагностику systemd-journal при access denied, и умеет «Разобрать с агентом» с [REDACTED]", async () => {
  // 1) Access denied → жёлтая диагностическая карточка с командой usermod
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/units",
      reply: () => ({ available: true, stack: [{ unit: "teleharness-web.service" }], failed: [] }),
    },
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/journal",
      reply: () => ({
        ok: true,
        unit: "teleharness-web.service",
        journalAccess: "denied",
        hintCmd: "sudo usermod -aG systemd-journal teleharness && sudo systemctl restart teleharness-web",
        lines: [],
        total: 0,
        redactedCount: 0,
      }),
    },
  ]);
  const h1 = t$.mount(ui.SystemdSection, { tab: "logs", initialUnit: "teleharness-web.service" });
  const deniedCard = await t$.waitFor(() => $(h1.root, '[data-journal-denied="1"]'));
  assert.ok(deniedCard.textContent.includes("systemd-journal"));
  assert.ok(deniedCard.textContent.includes("sudo usermod -aG systemd-journal teleharness"));
  h1.unmount();

  // 2) Нормальные логи с [REDACTED] + «Разобрать с агентом»
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/units",
      reply: () => ({ available: true, stack: [{ unit: "teleharness-web.service" }], failed: [] }),
    },
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/journal",
      reply: () => ({
        ok: true,
        unit: "teleharness-web.service",
        journalAccess: "ok",
        hintCmd: null,
        lines: [
          { text: "2026-11-30T12:00:00+03:00 srv teleharness[1]: ERROR auth failed Bearer [REDACTED]", level: "err", redacted: true },
        ],
        total: 1,
        redactedCount: 1,
      }),
    },
    {
      method: "POST",
      path: "/teleharness/api/session",
      reply: () => ({ id: "ses_diag_1", title: "Разбор" }),
    },
    {
      // BUG-474 (a19-05): api.prompt шлёт POST /prompt (не /prompt_async), а
      // openSession — GET /message. Прежний мёртвый мок пропускал 404 в afterEach.
      method: "GET",
      path: "/teleharness/api/session/ses_diag_1/message",
      reply: () => [],
    },
    {
      method: "POST",
      path: "/teleharness/api/session/ses_diag_1/prompt",
      reply: () => ({ ok: true }),
    },
  ]);
  const h2 = t$.mount(ui.SystemdSection, { tab: "logs", initialUnit: "teleharness-web.service" });
  await t$.waitFor(() => $(h2.root, ".sd-log-box"));
  assert.equal($(h2.root, ".sd-redacted").textContent, "[REDACTED]", "маркер [REDACTED] подсвечен");
  const askBtn = byText(h2.root, "button", "Разобрать с агентом");
  assert.ok(askBtn && !askBtn.disabled);
  t$.click(askBtn);
  // BUG-474 (a19-05): дожидаемся фактической отправки промпта и проверяем, что
  // уходит очищенный хвост с [REDACTED] — раньше тест завершался раньше запроса.
  const promptCall = await t$.waitFor(() => fetchCalls.find((c) => c.method === "POST" && c.path === "/teleharness/api/session/ses_diag_1/prompt"));
  const promptText = JSON.stringify(promptCall.body);
  assert.ok(promptText.includes("[REDACTED]"), "в промпт уходит [REDACTED]-хвост логов");
  assert.ok(promptText.includes("teleharness-web.service"), "в промпте назван юнит");
});
