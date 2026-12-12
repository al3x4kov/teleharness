// FEAT-21.2 (L3): контрактные тесты HTTP-маршрутов /teleharness/api/mcp/control/* (admin + изоляция тенанта 403).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mcpControlRoutes } from "../routes/mcp-control.js";
import { dispatchRoute, validateTable } from "../routes/router.js";

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

async function readJsonBody(req) {
  let s = "";
  for await (const chunk of req) s += chunk;
  return s.trim() ? JSON.parse(s) : {};
}

async function startHarness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-mcp-routes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const claudeFile = path.join(dir, ".claude.json");
  const codexFile = path.join(dir, ".codex", "config.toml");
  const opencodeFile = path.join(dir, "opencode.json");
  const acpFile = path.join(dataDir, "acp-mcp.json");
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });

  fs.writeFileSync(claudeFile, JSON.stringify({
    mcpServers: {
      playwright: { type: "stdio", command: "npx", args: ["@playwright/mcp"], env: { API_TOKEN: "secret_tok_7788" } },
    },
  }, null, 2));
  fs.writeFileSync(codexFile, '[projects."/srv/app"]\ntrust_level = "trusted"\n');
  fs.writeFileSync(opencodeFile, JSON.stringify({
    mcp: { servers: { playwright: { type: "stdio", command: ["npx", "@playwright/mcp"], disabled: false } } },
  }, null, 2));

  const routes = validateTable(mcpControlRoutes({
    sendJson,
    readJsonBody,
    controlOpts: () => ({ dataDir, claudeFile, codexFile, opencodeFile, acpFile, getBusyCount: () => 1 }),
  }));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const role = req.headers["x-test-role"] || "admin";
    const admin = role === "admin";
    const user = { id: admin ? "admin" : "tenant-1", role };
    const handled = await dispatchRoute(routes, { req, res, url, user, admin }, { sendJson, dirAllowed: () => true });
    if (!handled) sendJson(res, 404, { error: "not_found" });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, claudeFile, codexFile, opencodeFile, acpFile };
}

test("изоляция тенанта: все маршруты /api/mcp/control/* отвечают 403 для не-admin (N-10)", async (t) => {
  const { base } = await startHarness(t);
  const calls = [
    ["GET", "/teleharness/api/mcp/control/state"],
    ["PUT", "/teleharness/api/mcp/control/budget"],
    ["POST", "/teleharness/api/mcp/control/plan"],
    ["POST", "/teleharness/api/mcp/control/apply"],
    ["POST", "/teleharness/api/mcp/control/probe"],
    ["GET", "/teleharness/api/mcp/control/profiles"],
    ["PUT", "/teleharness/api/mcp/control/profiles/p1"],
    ["DELETE", "/teleharness/api/mcp/control/profiles/p1"],
    ["GET", "/teleharness/api/mcp/control/backups"],
    ["POST", "/teleharness/api/mcp/control/backups/snap1/restore"],
  ];
  for (const [method, p] of calls) {
    const r = await fetch(base + p, {
      method,
      headers: { "x-test-role": "tenant", "content-type": "application/json" },
      body: method === "GET" || method === "DELETE" ? undefined : "{}",
    });
    assert.equal(r.status, 403, `${method} ${p} должен вернуть 403 для тенанта`);
    const body = await r.text();
    assert.equal(body.includes("secret_tok_7788"), false);
  }
});

test("admin E2E: state → plan (align) → apply → backups → restore → SSRF 422 → profiles CRUD → budget threshold", async (t) => {
  const { base, codexFile } = await startHarness(t);
  const hdrs = { "x-test-role": "admin", "content-type": "application/json" };

  // 1. GET state (проверка маскирования секрета и busyCount)
  const stR = await fetch(base + "/teleharness/api/mcp/control/state", { headers: hdrs });
  assert.equal(stR.status, 200);
  const st = await stR.json();
  assert.equal(JSON.stringify(st).includes("secret_tok_7788"), false);
  assert.equal(st.driftCount, 1);
  assert.equal(st.busyCount, 1);
  assert.equal(st.tokenBudget.warnThreshold, 15000);
  assert.equal(st.tokenBudget.dangerThreshold, 30000);
  assert.equal(st.budgetSettings.isDefault, true);

  // 2. POST plan (выравнивание playwright из claude в codex и opencode)
  const alignBody = { mode: "align", serverName: "playwright", sourceCli: "claude", targetClis: ["codex", "opencode"] };
  const plR = await fetch(base + "/teleharness/api/mcp/control/plan", {
    method: "POST",
    headers: hdrs,
    body: JSON.stringify(alignBody),
  });
  assert.equal(plR.status, 200);
  const pl = await plR.json();
  assert.equal(pl.targetChanges[0].action, "update");
  assert.ok(pl.warnings.some((w) => w.includes("активных ходов")));

  // 3. POST apply
  const apR = await fetch(base + "/teleharness/api/mcp/control/apply", {
    method: "POST",
    headers: hdrs,
    body: JSON.stringify({ ...alignBody, expectedFileHashes: st.fileHashes }),
  });
  assert.equal(apR.status, 200);
  const ap = await apR.json();
  assert.deepEqual(ap.written, ["codex", "opencode"]);
  assert.equal(ap.state.driftCount, 0);
  assert.ok(fs.readFileSync(codexFile, "utf8").includes("[mcp_servers.playwright]"));

  // 4. GET backups & POST restore
  const bkR = await fetch(base + "/teleharness/api/mcp/control/backups", { headers: hdrs });
  const bk = await bkR.json();
  assert.ok(bk.backups.length >= 1);
  const rsR = await fetch(base + `/teleharness/api/mcp/control/backups/${encodeURIComponent(ap.backupId)}/restore`, {
    method: "POST",
    headers: hdrs,
  });
  assert.equal(rsR.status, 200);
  assert.equal(fs.readFileSync(codexFile, "utf8").includes("[mcp_servers.playwright]"), false);

  // 5. POST probe SSRF → 422
  const prR = await fetch(base + "/teleharness/api/mcp/control/probe", {
    method: "POST",
    headers: hdrs,
    body: JSON.stringify({ server: { name: "evil", transport: "http", url: "http://169.254.169.254/latest/meta-data" } }),
  });
  assert.equal(prR.status, 422);

  // 6. Profiles PUT / GET / DELETE
  const pPut = await fetch(base + "/teleharness/api/mcp/control/profiles/custom-qa", {
    method: "PUT",
    headers: hdrs,
    body: JSON.stringify({ name: "Мой QA", enabledServers: ["playwright"] }),
  });
  assert.equal(pPut.status, 200);
  const pDel = await fetch(base + "/teleharness/api/mcp/control/profiles/custom-qa", {
    method: "DELETE",
    headers: hdrs,
  });
  assert.equal(pDel.status, 200);

  // 7. FEAT-21.20: PUT /budget — валидация 422, сохранение 4000 → warn, сброс к 15000
  const bBad = await fetch(base + "/teleharness/api/mcp/control/budget", {
    method: "PUT",
    headers: hdrs,
    body: JSON.stringify({ warnThreshold: 500 }),
  });
  assert.equal(bBad.status, 422);

  const bSave = await fetch(base + "/teleharness/api/mcp/control/budget", {
    method: "PUT",
    headers: hdrs,
    body: JSON.stringify({ warnThreshold: 4000 }),
  });
  assert.equal(bSave.status, 200);
  const bSaved = await bSave.json();
  assert.equal(bSaved.budgetSettings.warnThreshold, 4000);
  assert.equal(bSaved.budgetSettings.dangerThreshold, 8000);
  assert.equal(bSaved.budgetSettings.isDefault, false);
  assert.equal(bSaved.state.tokenBudget.level, "warn");

  const bReset = await fetch(base + "/teleharness/api/mcp/control/budget", {
    method: "PUT",
    headers: hdrs,
    body: JSON.stringify({ warnThreshold: null }),
  });
  assert.equal(bReset.status, 200);
  const bRes = await bReset.json();
  assert.equal(bRes.budgetSettings.warnThreshold, 15000);
  assert.equal(bRes.budgetSettings.dangerThreshold, 30000);
  assert.equal(bRes.budgetSettings.isDefault, true);
  assert.equal(bRes.state.tokenBudget.level, "ok");
});
