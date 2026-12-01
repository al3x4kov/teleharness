// FEAT-20.5: Компонентные тесты раздела «Безопасность», карточек в ToolCard,
// гейта Codex в AccessSection и бейджа в Drawer.
// Run: node --test --test-timeout=60000 tests/components/security-section.test.js
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    SecuritySection: "src/components/views/SecuritySection.jsx",
    SettingsView: "src/components/views/SettingsView.jsx",
    sectionsFor: "src/components/views/SettingsView.jsx#sectionsFor",
    resolveSettings: "src/components/views/SettingsView.jsx#resolveSettings",
    AccessSection: "src/components/views/AccessSection.jsx",
    ToolCard: "src/components/chat/ToolCard.jsx",
    Drawer: "src/components/Drawer.jsx",
    validateDomainClient: "src/lib/security-client.js#validateDomainClient",
    parseSecurityToolOutput: "src/lib/security-client.js#parseSecurityToolOutput",
    onSecurityEvent: "src/lib/security-client.js#onSecurityEvent",
    securityPendingRequestsCount: "src/lib/security-client.js#securityPendingRequestsCount",
    securityTick: "src/lib/security-client.js#securityTick",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.providerCfg.value = null;
  ui.securityPendingRequestsCount.value = 0;
  installFetch();
});

const TENANT_OVERVIEW = () => ({
  role: "tenant",
  sandbox: { ok: true, status: "ok", label: "Песочница команд: работает" },
  network: { mode: "registries", domains: ["api.github.com"], grants: [] },
  protectedFiles: { mandatory: [".git/hooks/**", ".git/config"], patterns: [".git/hooks/**", ".git/config", "CLAUDE.md"], custom: ["CLAUDE.md"] },
  pendingChanges: [
    { id: "chg_1", relPath: "CLAUDE.md", action: "modify", reason: "Правка защищённого файла", createdAt: Date.now() },
  ],
  requests: [],
  capabilities: [
    { id: "files", available: true, label: "Файлы и проекты в вашей папке", detail: "Чтение и правка." },
    { id: "docker", available: false, label: "Docker и контейнеры", detail: "Отключено." },
  ],
  journalNotice: "Администратор видит журнал действий агентов",
});

const ADMIN_OVERVIEW = () => ({
  ...TENANT_OVERVIEW(),
  role: "admin",
  sandbox: { ok: true, status: "ok", label: "Песочница команд: работает", engine: "linux-docker", latencyMs: 420, slow: false },
  adminSandbox: false,
  pendingRequestsCount: 2,
  audit: { status: "ok", lost: 0 },
  selftest: {
    ok: true,
    ranAt: Date.now(),
    durationMs: 1450,
    probes: [
      { id: "p1_outside_write", label: "Запись вне домашней папки", ok: true, detail: "заблокировано" },
      { id: "p2_portal_read", label: "Чтение файлов портала", ok: true, detail: "заблокировано" },
    ],
  },
  codexCheck: { ok: false, version: "0.169.0", ranAt: null },
  codexGate: { allowed: false, reason: "Запустите проверку Codex в «Настройки → Безопасность»" },
  users: [
    { id: "u_admin", name: "admin", role: "admin", engines: ["opencode", "claude", "codex"], network: { mode: "internet", domains: [] } },
    { id: "u_bob", name: "bob", role: "user", engines: ["opencode"], network: { mode: "registries", domains: [] } },
  ],
});

test("validateDomainClient и parseSecurityToolOutput корректно разбирают ввод и ошибки", () => {
  assert.equal(ui.validateDomainClient("api.github.com").ok, true);
  assert.equal(ui.validateDomainClient("*.docs.example.com").ok, true);
  assert.equal(ui.validateDomainClient("https://example.com").ok, false);
  assert.equal(ui.validateDomainClient("127.0.0.1").ok, false);
  assert.equal(ui.validateDomainClient("localhost").ok, false);
  assert.equal(ui.validateDomainClient("*").ok, false);

  const eg = ui.parseSecurityToolOutput("curl failed\nteleharness-egress: blocked not-in-list example.org\n");
  assert.equal(eg.kind, "egress_blocked");
  assert.equal(eg.host, "example.org");
  assert.equal(eg.requestable, true);

  const sbx = ui.parseSecurityToolOutput("teleharness-sandbox: container_failed");
  assert.equal(sbx.kind, "sandbox_failed");
  assert.match(sbx.title, /Песочница не запустилась/);

  const lim = ui.parseSecurityToolOutput("Cannot connect to the Docker daemon");
  assert.equal(lim.kind, "sandbox_limit");
  assert.equal(lim.code, "docker");

  const mem = ui.parseSecurityToolOutput("Saved to .teleharness-pending/abc");
  assert.equal(mem.kind, "memory_pending");
});

test("SettingsView: раздел «Безопасность» доступен всем, админ-подвкладки скрыты от пользователя", () => {
  assert.ok(ui.sectionsFor({ admin: false }).some((s) => s.id === "security" && s.title === "Безопасность"));
  assert.deepEqual(ui.resolveSettings("security", "journal", { admin: false }), { section: "security", sub: "journal" });
  assert.equal(ui.resolveSettings("security", "requests", { admin: false }), "unknown");
  assert.deepEqual(ui.resolveSettings("security", "requests", { admin: true }), { section: "security", sub: "requests" });
});

test("SecuritySection (обычный пользователь): обзор, запрос домена, журнал без cmd и 403 на админ-вкладку", async () => {
  ui.store.me.value = { id: "u_bob", name: "bob", role: "user" };
  installFetch([
    { method: "GET", path: "/teleharness/api/security/overview", reply: () => TENANT_OVERVIEW() },
    {
      method: "POST",
      path: "/teleharness/api/security/requests",
      reply: () => ({ status: 201, body: { request: { id: "req_1", domain: "api.openai.com", status: "pending" }, duplicate: false } }),
    },
    {
      method: "GET",
      path: "/teleharness/api/security/journal",
      reply: () => ({
        items: [{ id: "e1", ts: Date.now(), kind: "network", target: "example.org", result: "blocked", reason: "не в списке" }],
        nextCursor: null,
      }),
    },
  ]);

  const { root: el } = t$.mount(ui.SecuritySection, {});
  await t$.flush();
  const txt = el.textContent;
  assert.match(txt, /Песочница команд/);
  assert.match(txt, /Работает/);
  assert.match(txt, /Реестры пакетов и GitHub/);
  assert.match(txt, /CLAUDE\.md/);
  assert.equal($$(el, "button[role='tab']").length, 2, "только Обзор и Мой журнал");

  t$.click(byText(el, "button", "Запросить доступ к домену"));
  await t$.flush();
  t$.typeInto($(el, "#sec-req-domain"), "api.openai.com");
  t$.fire($(el, "form"), "submit");
  await t$.flush();
  assert.ok(fetchCalls.some((c) => c.path === "/teleharness/api/security/requests" && c.method === "POST"));

  // Админ-вкладка напрямую для пользователя → Только администратору
  t$.cleanup();
  const { root: elForb } = t$.mount(ui.SecuritySection, { sub: "requests" });
  await t$.flush();
  assert.match(elForb.textContent, /Только администратору/);

  // Журнал пользователя → плашка уведомления
  t$.cleanup();
  const { root: elJ } = t$.mount(ui.SecuritySection, { sub: "journal" });
  await t$.waitFor(() => /example\.org/.test(elJ.textContent));
  assert.match(elJ.textContent, /Администратор видит журнал действий агентов/);
  assert.match(elJ.textContent, /example\.org/);
});

test("SecuritySection (админ): все 6 вкладок, 409 на запросах, валидация сети, selftest и codex", async () => {
  ui.store.me.value = { id: "u_admin", name: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/security/overview", reply: () => ADMIN_OVERVIEW() },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/requests",
      reply: () => ({
        items: [{ id: "req_1", userId: "u_bob", userName: "bob", domain: "docs.rs", status: "pending", version: 1, createdAt: Date.now() }],
        pendingCount: 1,
      }),
    },
    { method: "POST", path: "/teleharness/api/admin/security/requests/req_1/decide", reply: () => ({ status: 409, body: { error: "conflict" } }) },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/users/u_bob/network",
      reply: () => ({ userId: "u_bob", userName: "bob", network: { mode: "registries", domains: [] }, grants: [] }),
    },
    { method: "POST", path: "/teleharness/api/admin/security/selftest", reply: () => ADMIN_OVERVIEW().selftest },
    {
      method: "POST",
      path: "/teleharness/api/admin/security/codex-check",
      reply: () => ({ check: { ok: true, version: "0.169.0", ranAt: Date.now() }, gate: { allowed: true } }),
    },
    { method: "PUT", path: "/teleharness/api/admin/security/admin-sandbox", reply: () => ({ ok: true, adminSandbox: true }) },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/journal",
      reply: () => ({
        items: [{ id: "j1", ts: Date.now(), userName: "bob", kind: "command", target: "bash", result: "ok", cmd: "echo •••" }],
        nextCursor: null,
      }),
    },
  ]);

  const { root: el } = t$.mount(ui.SecuritySection, {});
  await t$.flush();
  assert.equal($$(el, "button[role='tab']").length, 6, "6 вкладок у админа");
  assert.match(el.textContent, /Мои чаты в песочнице/);
  t$.click($(el, "button[role='switch']"));
  await t$.flush();
  assert.ok(fetchCalls.some((c) => c.path === "/teleharness/api/admin/security/admin-sandbox" && c.method === "PUT"));

  // Запросы + 409 конфликт
  t$.cleanup();
  const { root: elReq } = t$.mount(ui.SecuritySection, { sub: "requests" });
  await t$.waitFor(() => /docs\.rs/.test(elReq.textContent));
  assert.match(elReq.textContent, /docs\.rs/);
  t$.click(byText(elReq, "button", "Разово"));
  await t$.flush();
  assert.match(elReq.textContent, /на другом устройстве/);

  // Сеть пользователей + валидация неверного домена
  t$.cleanup();
  const { root: elNet } = t$.mount(ui.SecuritySection, { sub: "network" });
  await t$.waitFor(() => $(elNet, "#sec-net-domains") && !$(elNet, "#sec-net-domains").disabled);
  t$.typeInto($(elNet, "#sec-net-domains"), "https://bad.url\n127.0.0.1");
  t$.fire($(elNet, "form"), "submit");
  await t$.flush();
  assert.match(elNet.textContent, /без http:\/\//);
  assert.match(elNet.textContent, /не IP-адрес/);

  // Проверка песочницы
  t$.cleanup();
  const { root: elSt } = t$.mount(ui.SecuritySection, { sub: "selftest" });
  await t$.flush();
  assert.match(elSt.textContent, /Запись вне домашней папки/);

  // Журнал админа с редактированным cmd и экспортом
  t$.cleanup();
  const { root: elJ } = t$.mount(ui.SecuritySection, { sub: "journal" });
  await t$.waitFor(() => /echo •••/.test(elJ.textContent));
  assert.match(elJ.textContent, /echo •••/);
  assert.match(elJ.textContent, /Выгрузить JSONL/);
});

test("ToolCard: инлайн-карточка egress-blocked с формой запроса и карточка отказа песочницы", async () => {
  ui.store.me.value = { id: "u_bob", name: "bob", role: "user" };
  installFetch([
    {
      method: "POST",
      path: "/teleharness/api/security/requests",
      reply: () => ({ status: 201, body: { request: { id: "r1", domain: "example.org" } } }),
    },
  ]);

  const { root: el1 } = t$.mount(ui.ToolCard, {
    part: {
      tool: "bash",
      sessionID: "ses_1",
      state: { status: "error", input: { command: "curl https://example.org" }, output: "teleharness-egress: blocked not-in-list example.org" },
    },
  });
  await t$.flush();
  assert.match(el1.textContent, /Доступ к example\.org заблокирован/);
  t$.click(byText(el1, "button", "Запросить доступ"));
  await t$.flush();
  t$.fire($(el1, "form"), "submit");
  await t$.flush();
  assert.match(el1.textContent, /Запрос на example\.org отправлен/);

  t$.cleanup();
  const { root: el2 } = t$.mount(ui.ToolCard, {
    part: {
      tool: "bash",
      state: { status: "error", input: { command: "ls" }, output: "teleharness-sandbox: container_failed" },
    },
  });
  await t$.flush();
  assert.match(el2.textContent, /Песочница не запустилась — команда не выполнена/);
});

test("AccessSection: при закрытом гейте кнопка «Разрешить Codex» отключена с пояснением", async () => {
  ui.store.me.value = { id: "u_admin", name: "admin", role: "admin" };
  ui.store.providerCfg.value = { connected: ["openai-codex"] };
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/admin/users",
      reply: () => [{ id: "u_bob", name: "bob", role: "user", engines: ["opencode"], directories: ["/tmp/bob"] }],
    },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/codex-check",
      reply: () => ({ check: { ok: false }, gate: { allowed: false, reason: "Нет свежей проверки песочницы" } }),
    },
  ]);

  const { root: el } = t$.mount(ui.AccessSection, {});
  await t$.flush();
  const codexBtn = byText(el, "button", "Разрешить Codex");
  assert.ok(codexBtn, "кнопка Разрешить Codex присутствует");
  assert.equal(codexBtn.disabled, true, "кнопка отключена пока гейт закрыт");
  assert.match(el.textContent, /Нет свежей проверки песочницы/);
});

test("Drawer и SSE onSecurityEvent: бейдж ожидающих запросов на «Настройки» у администратора", async () => {
  ui.store.me.value = { id: "u_admin", name: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/security/requests", reply: () => ({ items: [], pendingCount: 3 }) },
  ]);
  ui.onSecurityEvent("teleharness.security.request", { action: "created", pendingCount: 3 });
  assert.equal(ui.securityPendingRequestsCount.value, 3);

  const { root: el } = t$.mount(ui.Drawer, { view: "home", chatId: null });
  await t$.flush();
  const settingsLink = $(el, "a[href='#/settings']");
  assert.ok(settingsLink);
  assert.match(settingsLink.textContent, /3/);
});

test("CodexTab отображает ranAt из codex-check API (и «не пройдена» при ok:false с ranAt)", async () => {
  ui.store.me.value = { id: "u_admin", name: "admin", role: "admin" };
  const ov = ADMIN_OVERVIEW();
  ov.codexCheck = { ok: false, version: "0.169.0", ranAt: Date.now() - 60_000 };
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/security/overview", reply: () => ov },
  ]);
  const { root } = t$.mount(ui.SecuritySection, { sub: "codex" });
  await t$.waitFor(() => /0\.169\.0/.test(root.textContent));
  const txt = root.textContent;
  assert.match(txt, /0\.169\.0/);
  assert.match(txt, /не пройдена/);
  assert.doesNotMatch(txt, /Последняя проверка:\s*—/);
});

test("JournalTab отображает audit.at, codex_gate по-русски и allowed зелёным «Разрешено»", async () => {
  ui.store.me.value = { id: "u_admin", name: "admin", role: "admin" };
  installFetch([
    { method: "GET", path: "/teleharness/api/admin/security/overview", reply: () => ADMIN_OVERVIEW() },
    {
      method: "GET",
      path: "/teleharness/api/admin/security/journal",
      reply: () => ({
        items: [
          { id: "a1", at: Date.now(), userId: "_system", kind: "codex_gate", target: "0.169.0", result: "ok" },
          { id: "a2", at: Date.now(), userId: "_selftest", userName: "_selftest", kind: "network", target: "pypi.org", result: "allowed" },
        ],
        nextCursor: null,
      }),
    },
  ]);
  const { root } = t$.mount(ui.SecuritySection, { sub: "journal" });
  await t$.waitFor(() => $$(root, ".sec-item").length === 2);
  const txt = root.textContent;
  assert.match(txt, /Ворота Codex/);
  assert.match(txt, /Разрешено/);
  assert.doesNotMatch(txt, /codex_gate/);
  const pills = $$(root, ".sec-pill");
  assert.equal(pills.length, 2);
  assert.ok(pills[1].className.includes("is-ok"), "allowed должен иметь тон is-ok");
  const metas = $$(root, ".sec-item .sec-meta");
  assert.doesNotMatch(metas[0].textContent, /^—/);
});
