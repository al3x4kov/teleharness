// FEAT-20.5 (Task 4.5): Codex tenant-safety verifier («Проверка Codex»).
// Verifies installed codex CLI version, confirms features.shell_tool=false and
// features.unified_exec=false are honored by `codex app-server`, and confirms
// the `teleharness_shell` MCP server starts and registers cleanly.
// Persists state to <dataDir>/security/codex-check.json and supports tripping
// the gate immediately on version change or built-in shell attempt.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MCP_SHELL_SCRIPT = path.resolve(__dirname, "../../ops/sandbox/codex/teleharness-shell-mcp.mjs");

function atomicWriteJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

export function detectCodexVersion(codexBin = process.env.TELEHARNESS_CODEX_BIN || "/opt/teleharness/bin/codex") {
  return new Promise((resolve) => {
    if (!codexBin || !existsSync(codexBin)) return resolve(null);
    let out = "";
    const child = spawn(codexBin, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
    const t = setTimeout(() => { try { child.kill("SIGTERM"); } catch {} resolve(null); }, 4000);
    child.stdout.on("data", (d) => out += d.toString("utf8"));
    child.on("error", () => { clearTimeout(t); resolve(null); });
    child.on("close", (code) => {
      clearTimeout(t);
      if (code !== 0) return resolve(null);
      const m = /(\d+\.\d+\.\d+(?:[-+][^\s]+)?)/.exec(out);
      resolve(m ? m[1] : out.trim() || null);
    });
  });
}

export function probeCodexAppServer({
  codexBin = process.env.TELEHARNESS_CODEX_BIN || "/opt/teleharness/bin/codex",
  nodeBin = process.execPath,
  mcpScript = MCP_SHELL_SCRIPT,
  timeoutMs = 15_000,
} = {}) {
  return new Promise((resolve) => {
    if (!codexBin || !existsSync(codexBin)) {
      return resolve({ ok: false, code: "codex_not_installed", reason: "Codex CLI не установлен на сервере" });
    }
    if (!existsSync(mcpScript)) {
      return resolve({ ok: false, code: "mcp_shell_missing", reason: "Не найден MCP-сервер teleharness-shell" });
    }
    const args = [
      "app-server",
      "-c", "features.shell_tool=false",
      "-c", "features.unified_exec=false",
      "-c", "features.shell_snapshot=false",
      "-c", `mcp_servers.teleharness_shell.command=${JSON.stringify(nodeBin)}`,
      "-c", `mcp_servers.teleharness_shell.args=[${JSON.stringify(mcpScript)}]`,
    ];
    let child;
    try {
      child = spawn(codexBin, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      return resolve({ ok: false, code: "codex_spawn_failed", reason: `Не удалось запустить codex app-server: ${err.message}` });
    }

    let settled = false;
    let buf = "";
    let features = null;
    let mcpServers = [];
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill("SIGTERM"); } catch {}
      resolve(res);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, code: "codex_probe_timeout", reason: "Превышено время ожидания проверки codex app-server" });
    }, timeoutMs);

    const send = (obj) => {
      try { child.stdin.write(JSON.stringify(obj) + "\n"); } catch {}
    };

    child.on("error", (err) => finish({ ok: false, code: "codex_spawn_failed", reason: String(err.message) }));
    child.on("close", () => {
      if (!settled) {
        finish({ ok: false, code: "codex_exited_early", reason: "codex app-server завершился до ответа на config/read" });
      }
    });

    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1 && msg.result) {
          send({ jsonrpc: "2.0", method: "initialized", params: {} });
          send({ jsonrpc: "2.0", id: 2, method: "config/read", params: {} });
        } else if (msg.id === 2) {
          const cfg = msg.result?.config || {};
          features = cfg.features || {};
          mcpServers = Object.keys(cfg.mcp_servers || {});
          const shellDisabled = features.shell_tool === false && features.unified_exec === false;
          const hasMcp = mcpServers.includes("teleharness_shell");
          if (!shellDisabled) {
            return finish({
              ok: false,
              code: "codex_shell_not_disabled",
              reason: "Встроенный shell Codex не отключается — Codex работает только у администратора",
              details: { features, mcpServers },
            });
          }
          if (!hasMcp) {
            return finish({
              ok: false,
              code: "mcp_shell_not_registered",
              reason: "Инструмент песочницы teleharness-shell не подключился к Codex",
              details: { features, mcpServers },
            });
          }
          return finish({
            ok: true,
            code: "ok",
            reason: "Встроенный shell Codex отключён, команды маршрутизируются через teleharness-shell",
            details: { features, mcpServers },
          });
        }
      }
    });

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "teleharness-codex-check", version: "1.0.0" }, capabilities: {} },
    });
  });
}

export function createCodexChecker({
  dataDir,
  codexBin = process.env.TELEHARNESS_CODEX_BIN || "/opt/teleharness/bin/codex",
  getVersion = () => detectCodexVersion(codexBin),
  probe = () => probeCodexAppServer({ codexBin }),
  now = () => Date.now(),
  onEvent = null,
} = {}) {
  const file = dataDir ? path.join(dataDir, "security", "codex-check.json") : null;
  let state = null;
  let running = false;

  if (file && existsSync(file)) {
    try {
      state = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      state = null;
    }
  }

  function save() {
    if (!file || !state) return;
    atomicWriteJson(file, state);
  }

  function getStatus() {
    return state
      ? { ...state, running }
      : { ok: false, code: "not_checked", version: null, ranAt: null, reason: "Проверка Codex ещё не выполнялась", running };
  }

  async function runCheck() {
    if (running) {
      return { ok: false, status: 409, code: "codex_check_running", error: "Проверка Codex уже выполняется" };
    }
    running = true;
    try {
      const version = await getVersion();
      if (!version) {
        state = {
          ok: false,
          code: "codex_not_installed",
          version: null,
          ranAt: now(),
          reason: "Codex CLI не установлен на сервере",
        };
      } else {
        const res = await probe(version);
        state = {
          ok: Boolean(res.ok),
          code: res.code || (res.ok ? "ok" : "codex_shell_not_disabled"),
          version,
          ranAt: now(),
          reason: res.reason || "",
          details: res.details || null,
        };
      }
      save();
      onEvent?.("checked", { ...state });
      return { ok: true, status: 200, result: { ...state } };
    } finally {
      running = false;
    }
  }

  function tripGate(reason = "Обнаружена попытка запуска встроенного shell Codex — ворота закрыты") {
    state = {
      ...(state || {}),
      ok: false,
      code: "codex_builtin_shell_attempted",
      ranAt: now(),
      reason,
    };
    save();
    onEvent?.("tripped", { ...state });
    return { ...state };
  }

  async function checkVersionFresh() {
    const current = await getVersion();
    if (state?.ok && current && state.version && state.version !== current) {
      state = {
        ...state,
        ok: false,
        code: "codex_version_changed",
        reason: `Codex обновлён (${state.version} → ${current}) — ждём проверки безопасности`,
        detectedVersion: current,
      };
      save();
      onEvent?.("version_changed", { ...state });
    }
    return { currentVersion: current, status: getStatus() };
  }

  return {
    getStatus,
    runCheck,
    tripGate,
    checkVersionFresh,
  };
}
