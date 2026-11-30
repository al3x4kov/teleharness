// FEAT-21.2: L2 компонентные тесты Cross-CLI MCP Control Plane (McpControlPlane.jsx + RightPanel budget badge).
import assert from "node:assert/strict";
import { afterEach, before, test } from "node:test";
import { $, $$, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    McpControlPlane: "src/components/settings/McpControlPlane.jsx",
    RightPanel: "src/components/chat/RightPanel.jsx",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = { id: "admin", name: "Admin", role: "admin" };
  ui.store.resetPlans();
  ui.store.sessions.value = [];
  ui.store.MCP_EMPTY_RETRY.delayMs = 2500;
  installFetch();
});

const SAMPLE_STATE = {
  cliOrder: ["claude", "codex", "opencode", "acp"],
  adapters: {
    claude: { cli: "claude", label: "Claude Code", filePath: "/h/.claude.json", status: "ok", line: null, message: null, sha256: "h1", serverCount: 2, writeLocked: false },
    codex: { cli: "codex", label: "Codex", filePath: "/h/.codex/config.toml", status: "parse_error", line: 14, message: "Незакрытая кавычка", sha256: "h2", serverCount: 0, writeLocked: true },
    opencode: { cli: "opencode", label: "OpenCode", filePath: "/h/opencode.json", status: "ok", line: null, message: null, sha256: "h3", serverCount: 2, writeLocked: false },
    acp: { cli: "acp", label: "ACP (портал)", filePath: "/h/acp-mcp.json", status: "missing", line: null, message: null, sha256: null, serverCount: 0, writeLocked: false },
  },
  fileHashes: { claude: "h1", codex: "h2", opencode: "h3", acp: null },
  servers: [
    {
      name: "github",
      transport: "stdio",
      activeCount: 2,
      presentCount: 2,
      perCli: {
        claude: {
          present: true,
          enabled: true,
          config: {
            name: "github",
            transport: "stdio",
            enabled: true,
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            url: "",
            env: { GITHUB_TOKEN: { masked: true, hint: "••••9a2f" } },
            headers: {},
            secretKeys: ["GITHUB_TOKEN"],
          },
        },
        codex: { present: false, enabled: false, config: null },
        opencode: {
          present: true,
          enabled: true,
          config: {
            name: "github",
            transport: "stdio",
            enabled: true,
            command: "npx",
            args: ["-y", "old-pkg"],
            url: "",
            env: {},
            headers: {},
            secretKeys: [],
          },
        },
        acp: { present: false, enabled: false, config: null },
      },
      drift: true,
      driftReasons: ["аргументы (Claude Code ≠ OpenCode)"],
      estimatedTokens: 32000,
      estimatedSource: "estimate",
      lastProbe: null,
    },
  ],
  driftCount: 1,
  tokenBudget: {
    totalTokens: 32000,
    activeServerCount: 1,
    warnThreshold: 15000,
    dangerThreshold: 30000,
    level: "danger",
    breakdown: [{ name: "github", tokens: 32000, source: "estimate" }],
  },
  profiles: [
    { id: "minimal", name: "Минимальный", builtin: true, description: "Мин", enabledServers: [] },
    { id: "full", name: "Полный", builtin: true, description: "Все", enabledServers: ["github"] },
  ],
  activeProfileId: "full",
  backupsCount: 2,
  busyCount: 1,
  checkedAt: "2026-11-30T10:00:00Z",
};

test("McpControlPlane: рендерит бюджет >30k, битый TOML (строка 14), дрейф и write-only секрет в редакторе", async () => {
  installFetch([
    { method: "GET", path: "/teleharness/api/mcp/control/state", reply: () => SAMPLE_STATE },
  ]);

  const { root } = t$.mount(ui.McpControlPlane);
  await t$.waitFor(() => $(root, '[data-testid="mcp-control-plane"]'));

  // Красный бюджет > 30k и кнопка быстрого переключения на Минимальный (N-9)
  const budgetText = $(root, '[data-testid="mcp-budget-value"]').textContent;
  assert.ok(budgetText.includes("32.0k"), `ожидали 32.0k, получили: ${budgetText}`);
  assert.ok(document.body.textContent.includes("Переключить на Минимальный"));

  // Баннер битого TOML с номером строки 14 и кнопкой восстановления (N-1)
  const broken = $(root, '[data-testid="mcp-broken-codex"]');
  assert.ok(broken, "баннер битого Codex TOML должен отображаться");
  assert.ok(broken.textContent.includes("строка 14"));

  // Дрейф и кнопка выравнивания
  const srvCard = $(root, '[data-testid="mcp-srv-github"]');
  assert.ok(srvCard.textContent.includes("Дрейф"));
  assert.ok(srvCard.textContent.includes("Выровнять по эталону"));

  // Открываем редактор — write-only секрет замаскирован, placeholder объясняет сохранение (N-6)
  const editBtn = $$(srvCard, "button").find((b) => b.textContent.includes("Редактировать"));
  t$.click(editBtn);
  await t$.waitFor(() => $(document.body, 'input[type="password"]'));
  const pwInput = $(document.body, 'input[type="password"]');
  assert.equal(pwInput.value, "");
  assert.ok(pwInput.placeholder.includes("••••9a2f"));
  assert.ok(pwInput.placeholder.includes("оставьте пустым"));
});

test("McpControlPlane: Live Health probe, модалка diff с 409 Conflict и откат снимков", async () => {
  let applyCalls = 0;
  installFetch([
    { method: "GET", path: "/teleharness/api/mcp/control/state", reply: () => SAMPLE_STATE },
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/probe",
      reply: () => ({
        ok: true,
        code: "ok",
        latencyMs: 310,
        toolCount: 2,
        tools: [{ name: "list_prs", description: "List PRs" }, { name: "get_file", description: "Get file" }],
        estimatedTokens: 2400,
      }),
    },
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/plan",
      reply: () => ({
        ok: true,
        fileHashes: { claude: "h1", codex: "h2", opencode: "h3", acp: null },
        targetChanges: [
          { cli: "claude", label: "Claude Code", action: "update", summary: "Обновить (1 изм.)", diffLines: ["~ github: статус включения"] },
        ],
        blockedTargets: [{ cli: "codex", label: "Codex", message: "Ошибка разбора (строка 14) — запись заблокирована" }],
        budgetBefore: { totalTokens: 32000 },
        budgetAfter: { totalTokens: 0 },
        busyCount: 1,
        warnings: ["Идёт активных ходов: 1 — изменения вступят со следующего запуска CLI"],
      }),
    },
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/apply",
      reply: () => {
        applyCalls++;
        return { status: 409, body: { ok: false, code: "conflict", error: "Файл изменён на диске" } };
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/mcp/control/backups",
      reply: () => ({
        backups: [{ id: "2026-11-30T10-00-00Z-ab12", reason: "mode:profile", targets: [{ cli: "claude" }] }],
      }),
    },
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/backups/2026-11-30T10-00-00Z-ab12/restore",
      reply: () => ({
        ok: true,
        restored: ["claude"],
        state: { ...SAMPLE_STATE, driftCount: 0 },
      }),
    },
  ]);

  const { root } = t$.mount(ui.McpControlPlane);
  await t$.waitFor(() => $(root, '[data-testid="mcp-srv-github"]'));

  // 1. Live probe
  const probeBtn = $$(root, '[data-testid="mcp-srv-github"] button').find((b) => b.textContent.trim() === "Проверить");
  t$.click(probeBtn);
  await t$.waitFor(() => $(root, '[data-testid="mcp-srv-github"]').textContent.includes("310 мс"));
  assert.ok($(root, '[data-testid="mcp-srv-github"]').textContent.includes("2 инстр."));

  // 2. Профиль Минимальный → модалка diff с предупреждением о 1 активном ходе → 409 Conflict при apply
  const minBtn = $$(root, "button").find((b) => b.textContent.includes("Минимальный"));
  t$.click(minBtn);
  await t$.waitFor(() => $(document.body, '[role="dialog"]'));
  assert.ok($(document.body, '[role="dialog"]').textContent.includes("активных ходов"));
  const applyBtn = $$(document.body, '[role="dialog"] button').find((b) => b.textContent.trim() === "Применить");
  t$.click(applyBtn);
  await t$.waitFor(() => $(document.body, '[role="dialog"]').textContent.includes("Перечитать с диска"));
  assert.equal(applyCalls, 1);

  // Закрываем diff-модалку и открываем снимки → восстанавливаем снимок
  const cancelBtn = $$(document.body, '[role="dialog"] button').find((b) => b.textContent.trim() === "Отмена");
  t$.click(cancelBtn);
  await t$.waitFor(() => !$(document.body, '[role="dialog"]'));

  const snapBtn = $$(root, "button").find((b) => b.textContent.includes("Снимки (2)"));
  t$.click(snapBtn);
  await t$.waitFor(() => $(document.body, '[role="dialog"]')?.textContent.includes("2026-11-30T10-00-00Z-ab12"));
  const restoreBtn = $$(document.body, '[role="dialog"] button').find((b) => b.textContent.includes("Восстановить снимок"));
  t$.click(restoreBtn);
  await t$.waitFor(() => !$(document.body, '[role="dialog"]'));
  assert.ok(document.body.textContent.includes("восстановлен"));
});

test("RightPanel: показывает компактный бейдж бюджета MCP только для admin и скрывает для тенанта", async () => {
  let controlCalls = 0;
  installFetch([
    { method: "GET", path: "/teleharness/api/mcp", reply: () => ({}) },
    { method: "GET", path: "/teleharness/api/skills", reply: () => [] },
    { method: "GET", path: /\/teleharness\/api\/session\/.+\/plan$/, reply: () => ({ sessionID: "s1", todos: [] }) },
    {
      method: "GET",
      path: "/teleharness/api/mcp/control/state",
      reply: () => {
        controlCalls++;
        return { tokenBudget: { totalTokens: 18500, level: "warn" } };
      },
    },
  ]);

  // Admin видит бейдж бюджета MCP
  ui.store.me.value = { id: "admin", role: "admin" };
  const mountedAdmin = t$.mount(ui.RightPanel, { id: "s1" });
  await t$.waitFor(() => $(mountedAdmin.root, '[data-testid="rp-mcp-budget"]'));
  assert.ok($(mountedAdmin.root, '[data-testid="rp-mcp-budget"]').textContent.includes("18.5k"));
  assert.ok($(mountedAdmin.root, '[data-testid="rp-mcp-budget"]').classList.contains("is-warn"));
  t$.cleanup();

  // Тенант НЕ видит бейдж и НЕ делает запрос к /api/mcp/control/state
  const beforeCalls = controlCalls;
  ui.store.me.value = { id: "t1", role: "tenant" };
  const mountedTenant = t$.mount(ui.RightPanel, { id: "s1" });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal($(mountedTenant.root, '[data-testid="rp-mcp-budget"]'), null);
  assert.equal(controlCalls, beforeCalls);
});
