// FEAT-21.2 (L1): unit-тесты адаптеров 4 CLI и ядра Cross-CLI MCP Control Plane.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { patchAcp, readAcp } from "../lib/mcp-adapters/acp.js";
import { patchClaude, readClaude } from "../lib/mcp-adapters/claude.js";
import { parseCodexText, patchCodex, readCodex } from "../lib/mcp-adapters/codex.js";
import { patchOpencode, readOpencode } from "../lib/mcp-adapters/opencode.js";
import {
  applySync,
  deleteProfile,
  getTokenBudgetSettings,
  inspectAll,
  listBackups,
  planSync,
  probeServer,
  resolveAdapterPaths,
  restoreBackup,
  sanitizePlanForClient,
  saveProfile,
  saveTokenBudgetSettings,
  validateProbeUrl,
} from "../lib/mcp-control.js";

function mkEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-mcp-ctrl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const claudeFile = path.join(dir, ".claude.json");
  const codexFile = path.join(dir, ".codex", "config.toml");
  const opencodeFile = path.join(dir, "opencode.json");
  const acpFile = path.join(dataDir, "acp-mcp.json");
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });
  return { dir, dataDir, claudeFile, codexFile, opencodeFile, acpFile };
}

test("round-trip адаптеров: сохраняются неизвестные поля, OAuth, секции [projects.*] и комментарии", (t) => {
  const env = mkEnv(t);

  // 1. Claude (.claude.json с oauthAccount и projects)
  const claudeOrig = JSON.stringify({
    numStartups: 42,
    oauthAccount: { email: "owner@example.test", tokenHint: "keep-me" },
    projects: { "/srv/app": { allowedTools: ["Read"] } },
    mcpServers: {
      playwright: { type: "stdio", command: "npx", args: ["@playwright/mcp"], env: { HEADLESS: "1" } },
    },
  }, null, 2);
  fs.writeFileSync(env.claudeFile, claudeOrig, "utf8");
  const claudePatched = patchClaude(claudeOrig, {
    playwright: { transport: "stdio", enabled: true, command: "npx", args: ["@playwright/mcp", "--isolated"], env: { HEADLESS: "1" } },
    docs: { transport: "http", enabled: true, url: "https://docs.example.test/mcp", headers: { Authorization: "Bearer tok_abc9876" } },
  });
  const claudeParsed = JSON.parse(claudePatched);
  assert.equal(claudeParsed.numStartups, 42);
  assert.deepEqual(claudeParsed.oauthAccount, { email: "owner@example.test", tokenHint: "keep-me" });
  assert.deepEqual(claudeParsed.projects, { "/srv/app": { allowedTools: ["Read"] } });
  assert.deepEqual(claudeParsed.mcpServers.playwright.args, ["@playwright/mcp", "--isolated"]);
  assert.equal(claudeParsed.mcpServers.docs.url, "https://docs.example.test/mcp");

  // 2. Codex (TOML с комментариями и Windows/POSIX путями в [projects.*])
  const codexOrig = [
    "# Пользовательский комментарий",
    "[projects.'c:\\users\\user\\repo']",
    'trust_level = "trusted"',
    "",
    '[projects."/srv/teleharness/app"]',
    'trust_level = "trusted"',
    "",
    "[mcp_servers.playwright]",
    'command = "npx"',
    'args = ["@playwright/mcp"]',
    "",
  ].join("\n");
  fs.writeFileSync(env.codexFile, codexOrig, "utf8");
  const codexPatched = patchCodex(codexOrig, {
    playwright: { transport: "stdio", enabled: true, command: "npx", args: ["@playwright/mcp", "--headless"], env: { MODE: "ci" } },
    "my-http": { transport: "http", enabled: false, url: "https://mcp.example.test", headers: { "X-Api-Key": "secret_123456" } },
  });
  assert.ok(codexPatched.includes("# Пользовательский комментарий"));
  assert.ok(codexPatched.includes("[projects.'c:\\users\\user\\repo']"));
  assert.ok(codexPatched.includes('[projects."/srv/teleharness/app"]'));
  const reCodex = parseCodexText(codexPatched);
  assert.equal(reCodex.ok, true);
  assert.deepEqual(reCodex.servers.playwright.args, ["@playwright/mcp", "--headless"]);
  assert.equal(reCodex.servers.playwright.env.MODE, "ci");
  assert.equal(reCodex.servers["my-http"].enabled, false);
  assert.equal(reCodex.servers["my-http"].headers["X-Api-Key"], "secret_123456");

  // 3. OpenCode v2 (mcp.servers) и v1 (плоский mcp)
  const ocV2 = JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: "zai-coding-plan/glm-5",
    policies: { sandbox: true },
    mcp: {
      servers: {
        playwright: { type: "stdio", command: ["npx", "@playwright/mcp"], disabled: false },
      },
    },
  }, null, 2);
  fs.writeFileSync(env.opencodeFile, ocV2, "utf8");
  const ocV2Patched = patchOpencode(ocV2, {
    playwright: { transport: "stdio", enabled: false, command: "npx", args: ["@playwright/mcp"] },
  });
  const ocV2Doc = JSON.parse(ocV2Patched);
  assert.deepEqual(ocV2Doc.policies, { sandbox: true });
  assert.equal(ocV2Doc.mcp.servers.playwright.disabled, true);

  const ocV1 = JSON.stringify({
    model: "legacy",
    mcp: { playwright: { type: "local", command: ["npx", "@playwright/mcp"], enabled: true } },
  }, null, 2);
  const ocV1Patched = patchOpencode(ocV1, {
    playwright: { transport: "stdio", enabled: false, command: "npx", args: ["@playwright/mcp"] },
  });
  const ocV1Doc = JSON.parse(ocV1Patched);
  assert.equal(ocV1Doc.model, "legacy");
  assert.equal(ocV1Doc.mcp.playwright.enabled, false);

  // 4. ACP
  const acpPatched = patchAcp("", {
    playwright: { transport: "stdio", enabled: true, command: "npx", args: ["@playwright/mcp"] },
  });
  fs.writeFileSync(env.acpFile, acpPatched, "utf8");
  assert.equal(readAcp(env.acpFile).servers.playwright.command, "npx");
  assert.equal(readClaude(env.claudeFile).status, "ok");
  assert.equal(readCodex(env.codexFile).status, "ok");
  assert.equal(readOpencode(env.opencodeFile).status, "ok");
});

test("детектор дрейфа, write-only секреты (zero egress) и сохранение секрета через { keep: true }", (t) => {
  const env = mkEnv(t);
  const SECRET = "ghp_super_secret_value_9a2f";

  fs.writeFileSync(env.claudeFile, JSON.stringify({
    mcpServers: {
      github: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_TOKEN: SECRET, PUBLIC_ORG: "teleharness", REF_TOKEN: "${MY_ENV_TOKEN}" },
      },
    },
  }, null, 2));
  fs.writeFileSync(env.codexFile, '[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "old-pkg"]\n');
  fs.writeFileSync(env.opencodeFile, JSON.stringify({ mcp: { servers: {} } }, null, 2));

  const state = inspectAll(env);
  const serialized = JSON.stringify(state);
  assert.equal(serialized.includes(SECRET), false, "секрет не должен попадать в GET state");
  assert.equal(state.driftCount, 1);
  const gh = state.servers.find((s) => s.name === "github");
  assert.equal(gh.drift, true);
  assert.equal(gh.perCli.claude.config.env.GITHUB_TOKEN.masked, true);
  assert.equal(gh.perCli.claude.config.env.GITHUB_TOKEN.hint, "••••9a2f");
  assert.equal(gh.perCli.claude.config.env.PUBLIC_ORG.value, "teleharness");
  assert.equal(gh.perCli.claude.config.env.REF_TOKEN.envRef, true);
  assert.equal(gh.perCli.claude.config.env.REF_TOKEN.value, "${MY_ENV_TOKEN}");

  // Редактируем args с { keep: true } для GITHUB_TOKEN — секрет на диске сохраняется, в diff-плане его нет!
  const upsertReq = {
    mode: "upsert",
    targetClis: ["claude"],
    expectedFileHashes: state.fileHashes,
    server: {
      name: "github",
      transport: "stdio",
      enabled: true,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github", "--read-only"],
      env: {
        GITHUB_TOKEN: { keep: true },
        PUBLIC_ORG: { value: "teleharness-v2" },
        REF_TOKEN: { value: "${MY_ENV_TOKEN}" },
      },
    },
  };
  const plan = sanitizePlanForClient(planSync(env, upsertReq));
  assert.equal(plan.ok, true);
  assert.equal(JSON.stringify(plan).includes(SECRET), false, "секрет не должен попадать в diff-превью");

  const applied = applySync(env, upsertReq);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.written, ["claude"]);
  const onDisk = JSON.parse(fs.readFileSync(env.claudeFile, "utf8"));
  assert.equal(onDisk.mcpServers.github.env.GITHUB_TOKEN, SECRET, "существующий секрет сохранился на диске");
  assert.equal(onDisk.mcpServers.github.env.PUBLIC_ORG, "teleharness-v2");
  assert.deepEqual(onDisk.mcpServers.github.args, ["-y", "@modelcontextprotocol/server-github", "--read-only"]);
});

test("битый TOML (N-1), 409 Conflict при гонке (N-3), частичный отказ с автооткатом (N-2) и ручной restore (P-5)", (t) => {
  const env = mkEnv(t);
  fs.writeFileSync(env.claudeFile, JSON.stringify({
    mcpServers: { playwright: { type: "stdio", command: "npx", args: ["@playwright/mcp"] } },
  }, null, 2));
  fs.writeFileSync(env.opencodeFile, JSON.stringify({
    mcp: { servers: { playwright: { type: "stdio", command: ["npx", "@playwright/mcp"], disabled: false } } },
  }, null, 2));
  // Строка 3 содержит синтаксическую ошибку TOML (незакрытая кавычка)
  fs.writeFileSync(env.codexFile, '[projects."/ok"]\ntrust_level = "trusted"\ncommand = "unclosed\n');

  const st1 = inspectAll(env);
  assert.equal(st1.adapters.codex.status, "parse_error");
  assert.equal(st1.adapters.codex.line, 3);
  assert.equal(st1.adapters.codex.writeLocked, true);
  assert.equal(st1.adapters.claude.status, "ok");
  assert.equal(st1.adapters.opencode.status, "ok");

  // Plan блокирует Codex, но позволяет обновить Claude/OpenCode
  const plan = planSync(env, { mode: "profile", enabledServers: [], targetClis: ["claude", "codex", "opencode"] });
  assert.equal(plan.ok, true);
  assert.equal(plan.blockedTargets.length, 1);
  assert.equal(plan.blockedTargets[0].cli, "codex");
  assert.equal(plan.blockedTargets[0].line, 3);

  // N-3: гонка — внешний процесс изменил .claude.json до applySync → 409 Conflict
  const staleHashes = { ...st1.fileHashes };
  fs.writeFileSync(env.claudeFile, JSON.stringify({
    numStartups: 99,
    mcpServers: { playwright: { type: "stdio", command: "npx", args: ["@playwright/mcp"] } },
  }, null, 2));
  const conflictRes = applySync(env, {
    mode: "profile",
    enabledServers: [],
    targetClis: ["claude", "opencode"],
    expectedFileHashes: staleHashes,
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.code, "conflict");
  assert.equal(conflictRes.conflicts[0].cli, "claude");

  // N-2: частичный сбой при записи 2-го файла (opencode → ENOSPC) откатывает 1-й файл (claude)!
  const freshState = inspectAll(env);
  const claudeBefore = fs.readFileSync(env.claudeFile, "utf8");
  const ocBefore = fs.readFileSync(env.opencodeFile, "utf8");
  const failRes = applySync(
    {
      ...env,
      writeFileFn: (filePath, content, opts) => {
        if (opts?.cli === "opencode") {
          const e = new Error("ENOSPC: no space left on device");
          e.code = "ENOSPC";
          throw e;
        }
        fs.writeFileSync(filePath, content, "utf8");
      },
    },
    {
      mode: "profile",
      enabledServers: [],
      targetClis: ["claude", "opencode"],
      expectedFileHashes: freshState.fileHashes,
    },
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 500);
  assert.equal(failRes.code, "sync_rolled_back");
  assert.equal(failRes.failedCli, "opencode");
  assert.deepEqual(failRes.rolledBack, ["claude"]);
  assert.equal(fs.readFileSync(env.claudeFile, "utf8"), claudeBefore, "claude.json откатился байт-в-байт");
  assert.equal(fs.readFileSync(env.opencodeFile, "utf8"), ocBefore);

  // P-5: нормальный синк + ручной откат из списка снимков
  const okApply = applySync(env, {
    mode: "profile",
    enabledServers: [],
    targetClis: ["claude", "opencode"],
    expectedFileHashes: freshState.fileHashes,
  });
  assert.equal(okApply.ok, true);
  assert.ok(okApply.backupId);
  assert.equal(JSON.parse(fs.readFileSync(env.claudeFile, "utf8")).mcpServers.playwright.disabled, true);

  const backups = listBackups(env);
  assert.ok(backups.length >= 1);
  // Проверка прав 0600 на файле снимка (POSIX)
  if (process.platform !== "win32") {
    const mode = fs.statSync(path.join(env.dataDir, "mcp-backups", okApply.backupId, "manifest.json")).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  const restored = restoreBackup(env, okApply.backupId);
  assert.equal(restored.ok, true);
  assert.equal(fs.readFileSync(env.claudeFile, "utf8"), claudeBefore);
  assert.equal(fs.readFileSync(env.opencodeFile, "utf8"), ocBefore);

  // Path traversal в restoreBackup отклоняется
  const badRestore = restoreBackup(env, "../../etc");
  assert.equal(badRestore.ok, false);
  assert.equal(badRestore.status, 400);
});

test("профили Working Sets CRUD и бюджет токенов", (t) => {
  const env = mkEnv(t);
  fs.writeFileSync(env.claudeFile, JSON.stringify({ mcpServers: {} }));
  const saved = saveProfile(env, { id: "my-fast", name: "Быстрый", enabledServers: ["docs"] });
  assert.equal(saved.ok, true);
  const st = inspectAll(env);
  assert.ok(st.profiles.some((p) => p.id === "my-fast" && p.name === "Быстрый"));

  const denyBuiltin = deleteProfile(env, "minimal");
  assert.equal(denyBuiltin.ok, false);
  const del = deleteProfile(env, "my-fast");
  assert.equal(del.ok, true);
});

test("probeServer: живой stdio MCP (P-3), таймаут с очисткой процесса (N-4), ENOENT (N-5), HTTP и SSRF (N-8)", async (t) => {
  const env = mkEnv(t);

  // 1. SSRF защита (N-8)
  const ssrf1 = await validateProbeUrl("http://169.254.169.254/latest/meta-data/");
  assert.equal(ssrf1.ok, false);
  assert.equal(ssrf1.status, 422);
  assert.equal(ssrf1.code, "ssrf_blocked");

  const ssrf2 = await validateProbeUrl("file:///etc/passwd");
  assert.equal(ssrf2.ok, false);
  assert.equal(ssrf2.status, 422);

  const ssrfDns = await validateProbeUrl("http://evil.example.test/mcp", async () => [{ address: "169.254.169.254" }]);
  assert.equal(ssrfDns.ok, false);
  assert.equal(ssrfDns.status, 422);

  const probeSsrf = await probeServer(env, {
    server: { name: "bad-http", transport: "http", url: "http://169.254.169.254/mcp" },
  });
  assert.equal(probeSsrf.ok, false);
  assert.equal(probeSsrf.status, 422);

  // 2. Рабочий stdio mock MCP-сервер
  const goodScript = path.join(env.dir, "good-mcp.mjs");
  fs.writeFileSync(goodScript, `
    import readline from "node:readline";
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      const m = JSON.parse(line);
      if (m.method === "initialize") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }) + "\\n");
      } else if (m.method === "tools/list") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [
          { name: "search", description: "Search docs", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
          { name: "fetch", description: "Fetch page", inputSchema: { type: "object", properties: { url: { type: "string" } } } }
        ] } }) + "\\n");
      }
    });
  `);
  const okProbe = await probeServer({ ...env, timeoutMs: 3000 }, {
    server: { name: "good-stdio", transport: "stdio", command: process.execPath, args: [goodScript] },
  });
  assert.equal(okProbe.ok, true);
  assert.equal(okProbe.toolCount, 2);
  assert.ok(okProbe.estimatedTokens >= 50);

  // 3. Зависший stdio сервер → таймаут + убийство процесса, секреты вырезаны из stderr (TST-01)
  const hangScript = path.join(env.dir, "hang-mcp.mjs");
  const hangPidFile = path.join(env.dir, "hang-mcp.pid");
  fs.writeFileSync(hangScript, `
    import fs from "node:fs";
    fs.writeFileSync(${JSON.stringify(hangPidFile)}, String(process.pid));
    process.stderr.write("debug leak " + (process.env.API_SECRET || "") + "\\n");
    setInterval(() => {}, 10000);
  `);
  const hangProbe = await probeServer({ ...env, timeoutMs: 250, graceMs: 100 }, {
    server: {
      name: "hang-stdio",
      transport: "stdio",
      command: process.execPath,
      args: [hangScript],
      env: { API_SECRET: "top_secret_9876" },
    },
  });
  assert.equal(hangProbe.ok, false);
  assert.equal(hangProbe.code, "timeout");
  assert.equal(hangProbe.stderr.includes("top_secret_9876"), false, "секрет должен быть вырезан из stderr");
  if (fs.existsSync(hangPidFile)) {
    const hangPid = Number(fs.readFileSync(hangPidFile, "utf8").trim());
    assert.ok(hangPid > 0, "hang-mcp.mjs должен записать свой PID");
    const deadline = Date.now() + 3000;
    let dead = false;
    while (Date.now() < deadline) {
      try {
        process.kill(hangPid, 0);
        await new Promise((r) => setTimeout(r, 30));
      } catch (err) {
        if (err && err.code === "ESRCH") { dead = true; break; }
        dead = true;
        break;
      }
    }
    assert.equal(dead, true, `зависший stdio MCP PID ${hangPid} должен быть завершён`);
  }

  // 4. ENOENT (N-5)
  const enoentProbe = await probeServer({ ...env, timeoutMs: 2000 }, {
    server: { name: "missing-bin", transport: "stdio", command: "definitely-nonexistent-mcp-bin-xyz123", args: [] },
  });
  assert.equal(enoentProbe.ok, false);
  assert.equal(enoentProbe.code, "enoent");

  // 5. Живой локальный HTTP MCP сервер
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const m = JSON.parse(body);
      res.writeHead(200, { "content-type": "application/json" });
      if (m.method === "initialize") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05" } }));
      } else {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "ping", description: "Ping" }] } }));
      }
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const port = srv.address().port;
  const httpProbe = await probeServer({ ...env, timeoutMs: 3000 }, {
    server: { name: "local-http", transport: "http", url: `http://127.0.0.1:${port}/mcp` },
  });
  assert.equal(httpProbe.ok, true);
  assert.equal(httpProbe.toolCount, 1);
});

test("resolveAdapterPaths: пустая строка claudeMcpConfig откатывается на dataDir/acp-mcp.json", () => {
  const prev = process.env.TELEHARNESS_MCP_ACP_FILE;
  delete process.env.TELEHARNESS_MCP_ACP_FILE;
  try {
    const p = resolveAdapterPaths({ home: "/tmp/stage-home", dataDir: "/tmp/stage-data", claudeMcpConfig: "" });
    assert.equal(p.files.acp, path.join("/tmp/stage-data", "acp-mcp.json"));
    assert.equal(p.files.claude, path.join("/tmp/stage-home", ".claude.json"));
    assert.equal(p.files.codex, path.join("/tmp/stage-home", ".codex", "config.toml"));
  } finally {
    if (prev !== undefined) process.env.TELEHARNESS_MCP_ACP_FILE = prev;
  }
});

test("FEAT-21.20: управляемый порог бюджета токенов MCP (дефолт 15k/30k, сохранение 0600, пересчёт inspectAll и planSync, сброс, валидация)", (t) => {
  const env = mkEnv(t);
  fs.writeFileSync(env.claudeFile, JSON.stringify({
    mcpServers: {
      playwright: { command: "npx", args: ["@playwright/mcp"] }, // ~4400 tok
      github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] }, // ~3200 tok (total 7600)
    },
  }));
  const def = getTokenBudgetSettings(env);
  assert.equal(def.warnThreshold, 15000);
  assert.equal(def.dangerThreshold, 30000);
  assert.equal(def.isDefault, true);
  assert.equal(inspectAll(env).tokenBudget.level, "ok");

  // Невалидные значения отклоняются с 422
  for (const bad of [0, 999, 500001, 15000.5, "15000", NaN, -100]) {
    const r = saveTokenBudgetSettings(env, { warnThreshold: bad });
    assert.equal(r.ok, false);
    assert.equal(r.status, 422);
  }

  // Сохранение порога 3000 → dangerThreshold = 6000 → 7600 токенов = danger
  const saved = saveTokenBudgetSettings(env, { warnThreshold: 3000 });
  assert.equal(saved.ok, true);
  assert.equal(saved.budgetSettings.warnThreshold, 3000);
  assert.equal(saved.budgetSettings.dangerThreshold, 6000);
  assert.equal(saved.budgetSettings.isDefault, false);
  assert.equal(saved.tokenBudget.level, "danger");

  const stFile = path.join(env.dataDir, "mcp-control-settings.json");
  assert.ok(fs.existsSync(stFile));
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(stFile).mode & 0o777, 0o600);
  }

  // planSync использует сохранённый порог в warnings (без зашитого "> 30k")
  const plan = planSync(env, { mode: "align", serverName: "playwright", sourceCli: "claude", targetClis: ["opencode"], createMissing: true });
  assert.equal(plan.ok, true);
  assert.equal(plan.budgetAfter.warnThreshold, 3000);
  assert.equal(plan.budgetAfter.dangerThreshold, 6000);
  assert.ok(plan.warnings.some((w) => w.includes("> 6k")), `warnings должны содержать > 6k: ${JSON.stringify(plan.warnings)}`);

  // Порог 6000 → danger 12000 → 7600 = warn, warning содержит > 6k
  const warnSave = saveTokenBudgetSettings(env, { warnThreshold: 6000 });
  assert.equal(warnSave.tokenBudget.level, "warn");
  const planWarn = planSync(env, { mode: "align", serverName: "playwright", sourceCli: "claude", targetClis: ["opencode"], createMissing: true });
  assert.ok(planWarn.warnings.some((w) => w.includes("> 6k")));

  // Сброс к значению по умолчанию
  const reset = saveTokenBudgetSettings(env, { warnThreshold: null });
  assert.equal(reset.ok, true);
  assert.equal(reset.budgetSettings.warnThreshold, 15000);
  assert.equal(reset.budgetSettings.dangerThreshold, 30000);
  assert.equal(reset.budgetSettings.isDefault, true);
  assert.equal(reset.tokenBudget.level, "ok");
});

