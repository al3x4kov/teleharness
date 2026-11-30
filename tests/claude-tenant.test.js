// @suite: unit — spawnSync чистого hook-процесса stdin→JSON (явное исключение, BUG-222/QA-05)
// FEAT-04.11: tenant kit of Claude chats — jail hook decisions, jail name parity
// with the opencode plugin, chat folder → tenant jail, skills plugin copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decide, jailLine } from "../lib/claude-jail-hook.mjs";
import { jailName, tenantJailFor, syncTenantPlugin, tenantKitArgs, withJailHook } from "../lib/claude-tenant.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const opts = { name: "teleharness-t-alice", home: "C:/Users/dev/.teleharness-tenants/alice", jail: "D:/j/teleharness-jail.exe", py: "D:/py", exists: () => true, real: (p) => p.replace(/\\/g, "/"), platform: "win32" }; // TASK-17.18: Windows-ветка закреплена платформой

// teleharness-jail is a Windows AppContainer: the rewrite itself exists only on Windows.
const WIN_ONLY = { skip: process.platform !== "win32" && "Windows-only" };

test("jail hook: Bash is rewritten into the launcher; the command rides base64 in cmd /c", WIN_ONLY, () => {
  const cmd = 'python -c "print(1)" & echo "x|y"';
  const out = decide({ tool_name: "Bash", tool_input: { command: cmd, description: "d" }, cwd: "C:\\Users\\dev\\.teleharness-tenants\\alice\\sub" }, opts);
  const h = out.hookSpecificOutput;
  assert.equal(h.permissionDecision, "allow");
  assert.equal(h.updatedInput.description, "d");
  const argv = h.updatedInput.command.split(" ");
  assert.equal(argv[0], "D:/j/teleharness-jail.exe");
  assert.equal(argv[argv.indexOf("--name") + 1], "teleharness-t-alice");
  assert.equal(argv[argv.indexOf("--cwd") + 1], "C:/Users/dev/.teleharness-tenants/alice/sub");
  assert.match(h.updatedInput.command, /^[A-Za-z0-9_\-.\/: ]+$/, "only shell-neutral characters on the host line");
  assert.equal(Buffer.from(argv[argv.indexOf("--b64") + 1], "base64url").toString("utf8"), `cmd.exe /d /s /c "${cmd}"`);
});

test("jail hook: fail-closed — cwd outside the home, missing launcher/python, bad name, other tools", () => {
  const no = (ev, o = opts) => assert.equal(decide(ev, o).hookSpecificOutput.permissionDecision, "deny", JSON.stringify(ev));
  no({ tool_name: "Bash", tool_input: { command: "echo" }, cwd: "C:/Users/dev/.teleharness-tenants/bob" });
  no({ tool_name: "Bash", tool_input: { command: "echo" }, cwd: "C:/Users/dev/.teleharness-tenants/alice/../bob" });
  no({ tool_name: "Bash", tool_input: { command: "echo" }, cwd: "D:/Apps/teleharness" });
  no({ tool_name: "Bash", tool_input: { command: "" } });
  no({ tool_name: "Bash", tool_input: { command: "echo" } }, { ...opts, exists: () => false });
  no({ tool_name: "Bash", tool_input: { command: "echo" } }, { ...opts, name: "evil; rm" });
  no({ tool_name: "Bash", tool_input: { command: "echo" } }, { ...opts, home: "C:/Users/dev/My Tenants/alice" });
  no({ tool_name: "PowerShell", tool_input: { command: "echo" } });
  assert.equal(jailLine("a\0b", opts).error, "недопустимый символ в команде");
});

test("jail hook process: stdin event → JSON decision; a garbled event or a missing launcher is denied", () => {
  const hook = path.join(HERE, "..", "lib", "claude-jail-hook.mjs");
  const run = (input) => JSON.parse(spawnSync(process.execPath, [hook, "--name", "teleharness-t-alice", "--home", "C:/Users/dev/.teleharness-tenants/alice", "--jail", "D:/nope/teleharness-jail.exe"], { input, encoding: "utf8" }).stdout);
  assert.equal(run("{not json").hookSpecificOutput.permissionDecision, "deny");
  const r = run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "echo hi" }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }));
  assert.equal(r.hookSpecificOutput.permissionDecision, "deny");
});

test("jail name = the opencode plugin's (one AppContainer per tenant); chat folder → tenant", () => {
  assert.equal(jailName("Carol"), "teleharness-t-Carol");
  assert.match(jailName("Мария"), /^teleharness-t-h[0-9a-f]{16}$/);
  const src = readFileSync(path.join(HERE, "..", "ops", "opencode", "vault-cache.ts"), "utf8");
  assert.ok(src.includes('`teleharness-t-${JAIL_ID.test(tenant) ? tenant : "h" + createHash("sha1").update(tenant, "utf8").digest("hex").slice(0, 16)}`'), "same formula as the plugin");
  const home = path.resolve("C:/Users/dev/.teleharness-tenants");
  assert.deepEqual(tenantJailFor(path.join(home, "alice", "proj"), home), { name: "teleharness-t-alice", home: path.join(home, "alice") });
  assert.equal(tenantJailFor(home, home), null);
  assert.equal(tenantJailFor("D:/Apps/teleharness", home), null);
  assert.equal(tenantJailFor(path.join(home, "..", "x"), home), null);
});

test("kit args and hook merge keep the undo hook", () => {
  const kit = { pluginDir: "P", mcpConfig: "M", promptFile: null, jailExe: "D:/j.exe", sandboxPy: "D:/py", nodePath: "D:/n/node.exe" };
  const a = tenantKitArgs(kit);
  assert.ok(a.includes("--plugin-dir") && a.includes("--mcp-config") && !a.includes("--append-system-prompt-file"));
  assert.deepEqual(tenantKitArgs(null), []);
  const undo = { PreToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "undo" }] }] };
  const merged = withJailHook(undo, kit, { name: "teleharness-t-a", home: "C:/h/a" });
  assert.equal(merged.PreToolUse.length, 2);
  assert.equal(merged.PreToolUse[0].hooks[0].command, "undo");
  assert.equal(withJailHook(undo, kit, null), undo);
});

test("skills plugin: teleharness-* copied with a manifest; nothing to copy → null", () => {
  const T = mkdtempSync(path.join(tmpdir(), "teleharness-kit-"));
  try {
    mkdirSync(path.join(T, "src", "teleharness-xlsx"), { recursive: true });
    writeFileSync(path.join(T, "src", "teleharness-xlsx", "SKILL.md"), "---\nname: teleharness-xlsx\n---\n");
    mkdirSync(path.join(T, "src", "dogfood"), { recursive: true });
    writeFileSync(path.join(T, "src", "dogfood", "SKILL.md"), "x");
    const out = syncTenantPlugin(path.join(T, "src"), path.join(T, "out"));
    assert.equal(JSON.parse(readFileSync(path.join(out, ".claude-plugin", "plugin.json"), "utf8")).name, "teleharness");
    assert.ok(existsSync(path.join(out, "skills", "teleharness-xlsx", "SKILL.md")));
    assert.equal(existsSync(path.join(out, "skills", "dogfood")), false, "only teleharness-* skills reach tenants");
    assert.equal(syncTenantPlugin(path.join(T, "none"), path.join(T, "out2")), null);
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
});

// FEAT-04.12: more rights for tenants — `cd /d <own folder> &&` no longer dies
// with «Access is denied», WebFetch only to public addresses, subagents (Task).
test("FEAT-04.12: `cd /d <своя подпапка> && …` → cwd подпапки, в песочницу уходит остаток команды", WIN_ONLY, () => {
  const out = decide({ tool_name: "Bash", tool_input: { command: String.raw`cd /d "C:\Users\dev\.teleharness-tenants\alice\deck" && python build.py` }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }, opts);
  const h = out.hookSpecificOutput;
  assert.equal(h.permissionDecision, "allow");
  const argv = h.updatedInput.command.split(" ");
  assert.equal(argv[argv.indexOf("--cwd") + 1], "C:/Users/dev/.teleharness-tenants/alice/deck");
  assert.equal(Buffer.from(argv[argv.indexOf("--b64") + 1], "base64url").toString("utf8"), 'cmd.exe /d /s /c "python build.py"');
  const rel = decide({ tool_name: "Bash", tool_input: { command: "cd deck && dir" }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }, opts).hookSpecificOutput;
  assert.equal(rel.updatedInput.command.split(" ")[rel.updatedInput.command.split(" ").indexOf("--cwd") + 1], "C:/Users/dev/.teleharness-tenants/alice/deck");
  const own = decide({ tool_name: "Bash", tool_input: { command: String.raw`cd /d C:\Users\dev\.teleharness-tenants\alice && python -I a.py` }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }, opts).hookSpecificOutput;
  assert.equal(Buffer.from(own.updatedInput.command.split(" ").pop(), "base64url").toString("utf8"), 'cmd.exe /d /s /c "python -I a.py"');
  // чужая папка через cd — отказ, как и раньше
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: String.raw`cd /d D:\Apps\teleharness && type server.js` }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }, opts).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: "cd .. && type x" }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }, opts).hookSpecificOutput.permissionDecision, "deny");
});

test("FEAT-04.12: WebFetch — только публичные адреса http(s); локальные, LAN и не-http — отказ", async () => {
  const { decideWebFetch } = await import("../lib/claude-jail-hook.mjs");
  const dns = { "example.com": ["93.184.215.14"], "evil.local": ["127.0.0.1"], "lan.test": ["192.168.1.20"], "mixed.test": ["8.8.8.8", "10.0.0.5"], "v6.test": ["::1"] };
  const lookup = async (h) => (dns[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  const d = async (url) => (await decideWebFetch({ tool_name: "WebFetch", tool_input: { url, prompt: "p" } }, { lookup })).hookSpecificOutput.permissionDecision;
  assert.equal(await d("https://example.com/page"), "allow");
  for (const u of ["http://127.0.0.1:4096/session", "http://localhost:4170/", "https://evil.local/", "http://lan.test/", "http://mixed.test/", "http://v6.test/", "http://[::1]/", "http://192.168.1.1/", "http://10.1.2.3/", "http://169.254.169.254/", "http://0.0.0.0/", "file:///C:/Windows/win.ini", "ftp://example.com/", "not a url", "http://nohost.test/"])
    assert.equal(await d(u), "deny", u);
});

test("FEAT-04.12: набор тенанта — WebFetch и Task; WebFetch одобряет только хук (не в allowedTools)", async () => {
  const { TENANT_TOOLS, TENANT_ALLOWED } = await import("../lib/claude-tenant.js");
  assert.ok(TENANT_TOOLS.includes("WebFetch") && TENANT_TOOLS.includes("Task"));
  assert.ok(!TENANT_ALLOWED.includes("WebFetch") && !TENANT_ALLOWED.includes("Bash"));
  const kit = { pluginDir: null, mcpConfig: null, promptFile: null, jailExe: "D:/j.exe", sandboxPy: "D:/py", nodePath: "D:/n/node.exe" };
  const merged = withJailHook({}, kit, { name: "teleharness-t-a", home: "C:/h/a" });
  assert.equal(merged.PreToolUse[0].matcher, "Bash|WebFetch");
});

test("FEAT-04.12: `teleharness-render <файл>` уходит в рендерер на хосте (не в песочницу), аргументы — base64", WIN_ONLY, () => {
  const ropts = { ...opts, render: "D:/Apps/teleharness/ops/render/teleharness_render.py" };
  const h = decide({ tool_name: "Bash", tool_input: { command: 'teleharness-render "Новый дизайн.pptx" --pages 1-3' }, cwd: "C:/Users/dev/.teleharness-tenants/alice/deck" }, ropts).hookSpecificOutput;
  assert.equal(h.permissionDecision, "allow");
  const argv = h.updatedInput.command.split(" ");
  assert.equal(argv[0], "D:/py/Scripts/python.exe");
  assert.deepEqual(argv.slice(1, 3), ["-I", "D:/Apps/teleharness/ops/render/teleharness_render.py"]);
  assert.equal(argv[argv.indexOf("--root") + 1], "C:/Users/dev/.teleharness-tenants/alice");
  assert.equal(argv[argv.indexOf("--cwd") + 1], "C:/Users/dev/.teleharness-tenants/alice/deck");
  assert.equal(Buffer.from(argv[argv.indexOf("--b64") + 1], "base64url").toString("utf8"), '"Новый дизайн.pptx" --pages 1-3');
  assert.match(h.updatedInput.command, /^[A-Za-z0-9_\-.\/: ]+$/);
  // в составе цепочки — это обычная команда песочницы (там teleharness-render только подсказка)
  const chain = decide({ tool_name: "Bash", tool_input: { command: "teleharness-render a.pptx && del a.pptx" }, cwd: "C:/Users/dev/.teleharness-tenants/alice" }, ropts).hookSpecificOutput;
  assert.ok(chain.updatedInput.command.startsWith("D:/j/teleharness-jail.exe"));
  // рабочая папка вне корня — отказ
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: "teleharness-render x.pptx" }, cwd: "D:/Apps/teleharness" }, ropts).hookSpecificOutput.permissionDecision, "deny");
});

test("macOS / Linux: no sandbox — every tenant command (and teleharness-render) is denied with a reason (fail-closed)", async () => {
  const { NO_SANDBOX } = await import("../lib/claude-jail-hook.mjs");
  for (const posix of [{ ...opts, platform: "darwin" }, { ...opts, platform: "linux", linuxRunner: false }]) for (const command of ["echo hi", "teleharness-render a.pptx", "cd deck && ls"]) {
    const h = decide({ tool_name: "Bash", tool_input: { command }, cwd: opts.home }, posix).hookSpecificOutput;
    assert.equal(h.permissionDecision, "deny", command);
    assert.equal(h.updatedInput, undefined, "nothing is rewritten");
    assert.ok(h.permissionDecisionReason.includes(NO_SANDBOX), h.permissionDecisionReason);
  }
});

// ---- TASK-17.18: Linux-ветка хука и кавычки команды хука ----
// withJailHook берёт платформу из process.platform (параметра нет) — подменяем её на время вызова.
const onPlatform = (platform, fn) => {
  const orig = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...orig, value: platform });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", orig);
  }
};

test("TASK-17.18: withJailHook — win32 кавычки \"…\" со слэшами, POSIX '…' с экранированием одинарной кавычки", () => {
  const kit = { pluginDir: null, mcpConfig: null, promptFile: null, jailExe: "D:\\j.exe", sandboxPy: "D:/py", nodePath: "D:\\n\\node.exe" };
  const w = onPlatform("win32", () => withJailHook({}, kit, { name: "teleharness-t-a", home: "C:\\h\\a" })).PreToolUse[0].hooks[0].command;
  assert.ok(w.startsWith('"D:/n/node.exe" '), w);
  assert.ok(w.includes('--home "C:/h/a"'), w);
  const pkit = { ...kit, jailExe: "/opt/j", sandboxPy: "/opt/py", nodePath: "/usr/bin/node" };
  const l = onPlatform("linux", () => withJailHook({}, pkit, { name: "teleharness-t-a", home: "/home/o'brien/t" })).PreToolUse[0].hooks[0].command;
  assert.ok(l.startsWith("'/usr/bin/node' "), l);
  assert.ok(l.includes(`--home '/home/o'"'"'brien/t' --jail '/opt/j' --py '/opt/py'`), l);
  if (process.platform !== "win32") {
    // POSIX-оболочка разбирает строку обратно в исходный аргумент
    const arg = l.split(" --home ")[1].split(" --jail ")[0];
    assert.equal(spawnSync("/bin/sh", ["-c", `printf '%s' ${arg}`], { encoding: "utf8" }).stdout, "/home/o'brien/t");
  }
});

test("TASK-17.18: jailLine на linux — отдельная Linux-ветка: fail-closed, команда уходит в teleharness-tenant-run base64", { skip: process.platform === "win32" && "Linux/macOS-only feature (POSIX paths, Unix socket, uid)" }, () => {
  const T = mkdtempSync(path.join(tmpdir(), "teleharness-ljail-"));
  try {
    mkdirSync(path.join(T, "alice", "sub"), { recursive: true });
    mkdirSync(path.join(T, "bob"), { recursive: true });
    const lo = { name: "teleharness-t-alice", home: path.join(T, "alice"), platform: "linux", linuxRunner: true };
    assert.equal(jailLine("a\0b", lo).error, "пустая или недопустимая команда");
    assert.ok(jailLine("echo", { ...lo, cwd: path.join(T, "bob") }).error, "чужая папка");
    assert.ok(jailLine("echo", { ...lo, cwd: path.join(T, "alice", "..", "bob") }).error, "traversal");
    assert.ok(jailLine("echo", { ...lo, name: "evil; rm" }).error, "плохое имя");
    const ok = jailLine("echo 'x'", { ...lo, cwd: path.join(T, "alice", "sub") });
    assert.match(ok.command, /^\/usr\/bin\/sudo -n \/usr\/local\/libexec\/teleharness-tenant-run --b64 [A-Za-z0-9_-]+$/);
    const payload = JSON.parse(Buffer.from(ok.command.split(" ").pop(), "base64url").toString("utf8"));
    assert.deepEqual(payload, { name: "teleharness-t-alice", home: path.join(T, "alice"), cwd: path.join(T, "alice", "sub"), command: "echo 'x'" });
    // decide: with the runner installed a Linux tenant command is rewritten into it
    const h = decide({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: path.join(T, "alice") }, { ...lo, linuxRunner: true }).hookSpecificOutput;
    assert.equal(h.permissionDecision, "allow");
    assert.match(h.updatedInput.command, /teleharness-tenant-run --b64 /);
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
});
