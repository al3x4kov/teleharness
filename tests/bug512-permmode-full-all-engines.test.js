// BUG-512: режим прав чата «Без вопросов» (admin) должен работать без
// зависаний на всех 4 движках (OpenCode v2, Claude, Codex, ACP), при этом
// сохраняя явные deny-правила пользователя в OpenCode (Вариант A) и не
// ослабляя песочницу тенантов и режимы ask / edits / plan.
// Run: node --test tests/bug512-permmode-full-all-engines.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ocPermRules } from "../lib/binding.js";
import { permissionArgs, ClaudeRunner } from "../lib/claude.js";
import { parseArgs, codexPolicy, codexAppServerArgs, turnPolicy } from "../lib/codex-shim.mjs";
import { runAcpChat } from "../lib/acp-chat.js";

test("BUG-512 (OpenCode v2, Variant A): ocPermRules('full') returns [] so user deny rules in opencode.json stay intact while ask prompts are auto-approved", () => {
  assert.deepEqual(ocPermRules("full"), []);
  assert.deepEqual(ocPermRules("ask"), [
    { action: "edit", resource: "*", effect: "ask" },
    { action: "shell", resource: "*", effect: "ask" },
  ]);
  assert.deepEqual(ocPermRules("edits"), [
    { action: "edit", resource: "*", effect: "allow" },
    { action: "shell", resource: "*", effect: "ask" },
  ]);
  assert.equal(ocPermRules(null), null);
});

test("BUG-512 (Claude CLI): admin full/default emits --permission-mode bypassPermissions and --dangerously-skip-permissions; tenant never gets bypass", () => {
  const explicitFull = permissionArgs("admin", { adminMode: "acceptEdits", addDirs: [], mode: "full" });
  assert.equal(explicitFull[explicitFull.indexOf("--permission-mode") + 1], "bypassPermissions");
  assert.ok(explicitFull.includes("--dangerously-skip-permissions"));

  const defaultAdmin = permissionArgs("admin", { addDirs: [], mode: null });
  assert.equal(defaultAdmin[defaultAdmin.indexOf("--permission-mode") + 1], "bypassPermissions");
  assert.ok(defaultAdmin.includes("--dangerously-skip-permissions"));

  const edits = permissionArgs("admin", { addDirs: [], mode: "edits" });
  assert.equal(edits.includes("--dangerously-skip-permissions"), false);
  assert.equal(edits[edits.indexOf("--permission-mode") + 1], "acceptEdits");

  const ask = permissionArgs("admin", { addDirs: [], mode: "ask" });
  assert.equal(ask.includes("--dangerously-skip-permissions"), false);

  const tenant = permissionArgs("tenant", { mode: "full" });
  assert.equal(tenant.includes("--dangerously-skip-permissions"), false);
  assert.equal(tenant.includes("bypassPermissions"), false);
  assert.ok(tenant.includes("--restricted"));
});

test("BUG-512 (Claude CLI): unexpected can_use_tool in admin full mode is auto-allowed without error or dialog", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "bug512-claude-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeCli = path.join(dir, "fake-claude.mjs");
  writeFileSync(
    fakeCli,
    `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "c_full_1" });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === "user") {
    out({ type: "control_request", request_id: "req_1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "lsof -nP -iTCP:4170" } } });
  } else if (msg.type === "control_response" && msg.response?.request_id === "req_1") {
    const behavior = msg.response?.response?.behavior ?? msg.response?.subtype;
    out({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "DECISION:" + behavior }] } });
    out({ type: "result", subtype: "success", is_error: false, result: "DECISION:" + behavior, session_id: "c_full_1" });
    rl.close();
    process.exit(0);
  }
});
`,
  );
  const events = [];
  const runner = new ClaudeRunner({
    hub: { markManaged() {}, emit: (e) => events.push(e) },
    storePath: path.join(dir, "store.json"),
    binPath: fakeCli,
    addDirs: [],
  });
  t.after(() => runner.shutdown());
  const res = { writeHead() {}, end() {} };
  await runner.dispatch({
    res,
    sid: "ses_cfull",
    dir,
    access: "admin",
    permMode: "full",
    body: Buffer.from(JSON.stringify({ model: { providerID: "anthropic", modelID: "claude-haiku-4-5" }, parts: [{ type: "text", text: "run" }] })),
  });
  for (let i = 0; i < 100 && !events.some((e) => e.type === "session.idle"); i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal(events.some((e) => e.type === "permission.asked"), false, "no interactive dialog in full mode");
  const msgs = runner.messages("ses_cfull");
  const answer = msgs.find((m) => m.info.role === "assistant")?.parts?.map((p) => p.text ?? "").join("") ?? "";
  assert.ok(answer.includes("DECISION:allow"), `expected auto-allow, got: ${answer}`);
});

test("BUG-512 (Codex): parseArgs accepts --dangerously-skip-permissions, app-server gets -c overrides, turn/start gets full policy", () => {
  const o = parseArgs(["--input-format", "stream-json", "--permission-mode", "bypassPermissions", "--dangerously-skip-permissions"]);
  assert.deepEqual(o.unknown, []);
  const pol = codexPolicy(o);
  assert.equal(pol.mode, "full");
  const appArgs = codexAppServerArgs(o, pol, {});
  assert.ok(appArgs.includes('approval_policy="never"'), `appArgs: ${JSON.stringify(appArgs)}`);
  assert.ok(appArgs.includes('sandbox_mode="danger-full-access"'), `appArgs: ${JSON.stringify(appArgs)}`);

  const tp = turnPolicy(o, pol);
  assert.equal(tp.approvalPolicy, "never");
  assert.deepEqual(tp.sandboxPolicy, { type: "dangerFullAccess" });

  // Tenant must NEVER get danger-full-access or approval_policy="never"
  const to = parseArgs(["--restricted", "--permission-mode", "bypassPermissions", "--dangerously-skip-permissions"]);
  const tpol = codexPolicy(to);
  assert.equal(tpol.tenant, true);
  assert.notEqual(tpol.sandbox, "danger-full-access");
  assert.notEqual(tpol.approvalPolicy, "never");
  const tAppArgs = codexAppServerArgs(to, tpol, {});
  assert.equal(tAppArgs.some((a) => a.includes("danger-full-access") || a.includes('"never"')), false);
});

test("BUG-512 (Codex): in admin full mode, unexpected server requestApproval is auto-approved (tenant still declined)", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "bug512-codex-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeCodex = path.join(dir, "fake-codex.mjs");
  writeFileSync(
    fakeCodex,
    `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let decisions = [];
let turnStartParams = null;
rl.on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") return send({ jsonrpc: "2.0", id: m.id, result: {} });
  if (m.method === "account/read") return send({ jsonrpc: "2.0", id: m.id, result: { account: { type: "chatgpt" } } });
  if (m.method === "thread/start") return send({ jsonrpc: "2.0", id: m.id, result: { thread: { id: "thr_1", model: "gpt-5" }, model: "gpt-5" } });
  if (m.method === "turn/start") {
    turnStartParams = m.params;
    send({ jsonrpc: "2.0", id: m.id, result: { turn: { id: "turn_1" } } });
    send({ jsonrpc: "2.0", id: "req_cmd", method: "item/commandExecution/requestApproval", params: { itemId: "it1", command: "lsof -iTCP:4170" } });
    send({ jsonrpc: "2.0", id: "req_perm", method: "item/permissions/requestApproval", params: { itemId: "it2", permissions: { network: true } } });
    return;
  }
  if (m.id === "req_cmd" || m.id === "req_perm") {
    decisions.push({ id: m.id, result: m.result });
    if (decisions.length === 2) {
      const payload = JSON.stringify({ argv: process.argv.slice(2), turnStartParams, decisions });
      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "a1", delta: payload } });
      send({ jsonrpc: "2.0", method: "item/completed", params: { item: { id: "a1", type: "agentMessage", text: payload } } });
      send({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn_1", status: "completed" } } });
    }
  }
});
`,
  );
  const runShim = (extraArgs) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.resolve("lib/codex-shim.mjs"), "--input-format", "stream-json", "--output-format", "stream-json", "--model", "gpt-5", ...extraArgs],
        { cwd: dir, env: { ...process.env, TELEHARNESS_CODEX_BIN: fakeCodex }, stdio: ["pipe", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let buf = "";
      let askedCount = 0;
      child.stdout.on("data", (c) => {
        const chunk = String(c);
        stdout += chunk;
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line);
            if (ev.type === "control_request" && ev.request_id) {
              askedCount++;
              child.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: ev.request_id, response: { behavior: "deny", message: "tenant denied" } } }) + "\n");
            }
          } catch {}
        }
        if (stdout.includes('"type":"result"')) child.stdin.end();
      });
      child.stderr.on("data", (c) => (stderr += c));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr, askedCount }));
      child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "go" }] } }) + "\n");
    });

  const adminRes = await runShim(["--permission-mode", "bypassPermissions", "--dangerously-skip-permissions"]);
  assert.equal(adminRes.code, 0, adminRes.stderr);
  assert.equal(adminRes.askedCount, 0, "admin full must never prompt");
  const resLine = adminRes.stdout.trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.type === "result");
  const data = JSON.parse(resLine.result);
  assert.ok(data.argv.includes('approval_policy="never"'), JSON.stringify(data.argv));
  assert.ok(data.argv.includes('sandbox_mode="danger-full-access"'), JSON.stringify(data.argv));
  assert.equal(data.turnStartParams.approvalPolicy, "never");
  assert.deepEqual(data.turnStartParams.sandboxPolicy, { type: "dangerFullAccess" });
  assert.equal(data.decisions.find((d) => d.id === "req_cmd").result.decision, "accept");
  assert.deepEqual(data.decisions.find((d) => d.id === "req_perm").result.permissions, { network: true });

  const tenantRes = await runShim(["--restricted", "--permission-mode", "bypassPermissions"]);
  assert.equal(tenantRes.code, 0, tenantRes.stderr);
  const tLine = tenantRes.stdout.trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.type === "result");
  const tData = JSON.parse(tLine.result);
  assert.equal(tData.decisions.find((d) => d.id === "req_cmd").result.decision, "decline");
  assert.deepEqual(tData.decisions.find((d) => d.id === "req_perm").result.permissions, {});
});

test("BUG-512 (ACP): admin full switches session mode to yolo/bypass and prefers allow_always; tenant does not", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "bug512-acp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeAcp = path.join(dir, "fake-acp.mjs");
  writeFileSync(
    fakeAcp,
    `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
let modeSet = null;
let permOutcome = null;
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === "session/new") {
    return send({ id: m.id, result: { sessionId: "acp_1", modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "yolo" }] } } });
  }
  if (m.method === "session/set_mode") {
    modeSet = m.params.modeId;
    return send({ id: m.id, result: {} });
  }
  if (m.method === "session/prompt") {
    send({
      id: "p1",
      method: "session/request_permission",
      params: {
        sessionId: "acp_1",
        toolCall: { kind: "execute", title: "run shell", rawInput: { command: "echo hi" } },
        options: [
          { optionId: "opt_once", kind: "allow_once" },
          { optionId: "opt_always", kind: "allow_always" },
        ],
      },
    });
    const waitReply = (rLine) => {
      const r = JSON.parse(rLine);
      if (r.id === "p1") {
        permOutcome = r.result?.outcome;
        rl.off("line", waitReply);
        send({ method: "session/update", params: { sessionId: "acp_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify({ modeSet, permOutcome }) } } } });
        send({ id: m.id, result: { stopReason: "end_turn" } });
      }
    };
    rl.on("line", waitReply);
  }
});
`,
  );

  // Admin full
  const child1 = spawn(process.execPath, [fakeAcp], { stdio: "pipe" });
  t.after(() => child1.kill());
  let out1 = "";
  await runAcpChat(child1, {
    cwd: dir,
    agent: "antigravity",
    admin: true,
    permMode: "full",
    prompt: "hi",
    onText: (c) => (out1 += c),
    onPermission: () => true,
  });
  const parsed1 = JSON.parse(out1);
  assert.equal(parsed1.modeSet, "yolo", "admin full should call session/set_mode(yolo)");
  assert.deepEqual(parsed1.permOutcome, { outcome: "selected", optionId: "opt_always" }, "admin full prefers allow_always");

  // Tenant (even if permMode mistakenly passed) must NOT switch to yolo
  const child2 = spawn(process.execPath, [fakeAcp], { stdio: "pipe" });
  t.after(() => child2.kill());
  let out2 = "";
  await runAcpChat(child2, {
    cwd: dir,
    agent: "antigravity",
    admin: false,
    permMode: "full",
    prompt: "hi",
    onText: (c) => (out2 += c),
    onPermission: () => false,
  });
  const parsed2 = JSON.parse(out2);
  assert.equal(parsed2.modeSet, null, "tenant must never switch ACP mode to yolo");
  assert.deepEqual(parsed2.permOutcome, { outcome: "cancelled" });
});
