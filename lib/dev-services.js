// FEAT-23.3: Dev Services & Debugger Radar (admin-only).
// Discovers listening local dev services (ss -tlnpH + /proc/<pid>),
// Docker Compose containers, and declarative .teleharness/services.json manifests,
// classifies debuggers (including Rust: codelldb, lldb-dap, lldb-server, gdbserver,
// target/debug/*, tokio-console) and always redacts secrets from command lines.
//
// Zero runtime dependencies — node stdlib only.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { redactSecrets } from "./redact-secrets.js";
import { baseNameOf, disambiguateProjects, normDirKey } from "./workspace-registry.js";

const execFileAsync = promisify(execFile);

const MANIFEST_MAX_BYTES = 64 * 1024;
const CMDLINE_MAX_CHARS = 2048;
const CACHE_TTL_MS = 4000;

const SYSTEM_DAEMON_NAMES = new Set([
  "sshd",
  "systemd",
  "systemd-resolve",
  "systemd-resolved",
  "systemd-timesyn",
  "systemd-journal",
  "dbus-daemon",
  "cupsd",
  "avahi-daemon",
  "chronyd",
  "ntpd",
  "rsyslogd",
  "rpcbind",
  "dhclient",
  "NetworkManager",
  "containerd",
  "dockerd",
]);

function insideReal(rootReal, targetReal) {
  const r = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const t = process.platform === "win32" ? targetReal.toLowerCase() : targetReal;
  if (t === r) return true;
  const sep = r.endsWith(path.sep) ? "" : path.sep;
  return t.startsWith(r + sep);
}

function parseBindAndPort(addr) {
  const raw = String(addr ?? "").trim();
  if (!raw) return { bind: "", port: null };
  // Examples: 127.0.0.1:8080, [::1]:6669, *:3000, [::]:8080, 0.0.0.0:9229, 127.0.0.1%lo:53
  const lastColon = raw.lastIndexOf(":");
  if (lastColon <= 0) return { bind: raw, port: null };
  const bind = raw.slice(0, lastColon).replace(/^\[|\]$/g, "");
  const port = Number.parseInt(raw.slice(lastColon + 1), 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return { bind, port: null };
  return { bind, port };
}

/**
 * Pure parser for `ss -tlnpH` stdout.
 * Returns [{ bind, port, proto: "tcp", procName, pid }].
 */
export function parseSsOutput(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  const out = [];
  const seen = new Set();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    // `ss -tlnpH`: State Recv-Q Send-Q LocalAddress:Port PeerAddress:Port [Process]
    if (cols.length < 5) continue;
    const state = cols[0].toUpperCase();
    if (state !== "LISTEN" && state !== "UNCONN") continue;
    const { bind, port } = parseBindAndPort(cols[3]);
    if (!port) continue;

    const procCol = cols.slice(5).join(" ");
    const matches = [...procCol.matchAll(/\("([^"]+)",pid=(\d+)/g)];
    if (matches.length === 0) {
      const key = `${bind}:${port}:0`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ bind, port, proto: "tcp", procName: "", pid: null });
      }
      continue;
    }

    for (const m of matches) {
      const procName = m[1] || "";
      const pid = Number.parseInt(m[2], 10) || null;
      const key = `${bind}:${port}:${pid ?? 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ bind, port, proto: "tcp", procName, pid });
    }
  }
  return out;
}

/**
 * Pure parser for `docker ps --format '{{json .}}'` stdout.
 */
export function parseDockerPs(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).filter((l) => l.trim());
  const out = [];

  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || typeof row !== "object") continue;
    const labels = {};
    for (const pair of String(row.Labels ?? "").split(",")) {
      const eq = pair.indexOf("=");
      if (eq > 0) labels[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
    const workDir = labels["com.docker.compose.project.working_dir"] || null;
    const composeService = labels["com.docker.compose.service"] || null;
    const composeProject = labels["com.docker.compose.project"] || null;
    const portsStr = String(row.Ports ?? "");
    const portMatches = [...portsStr.matchAll(/(?:([0-9a-fA-F.:*[\]]+):)?(\d+)->(\d+)\/(tcp|udp)/g)];
    if (portMatches.length === 0) continue;

    const seenPorts = new Set();
    for (const pm of portMatches) {
      const hostBind = (pm[1] || "0.0.0.0").replace(/^\[|\]$/g, "");
      const port = Number.parseInt(pm[2], 10);
      const containerPort = Number.parseInt(pm[3], 10);
      const proto = pm[4] || "tcp";
      if (!port || proto !== "tcp" || seenPorts.has(port)) continue;
      seenPorts.add(port);
      out.push({
        containerId: String(row.ID ?? "").slice(0, 12),
        name: composeService || String(row.Names ?? row.ID ?? "container"),
        containerName: String(row.Names ?? ""),
        image: String(row.Image ?? ""),
        statusText: String(row.Status ?? "Up"),
        bind: hostBind,
        port,
        containerPort,
        proto: "tcp",
        cwd: workDir,
        composeProject,
        composeService,
      });
    }
  }
  return out;
}

/**
 * Pure classifier for processes, debuggers (explicitly including Rust), and dev servers.
 */
export function classifyProcess({ procName = "", exe = "", cmdline = "", cwd = "", port = null } = {}) {
  const name = String(procName ?? "").toLowerCase();
  const exeLow = String(exe ?? "").replace(/\\/g, "/").toLowerCase();
  const cmdLow = String(cmdline ?? "").replace(/\\/g, "/").toLowerCase();
  const hay = `${name} ${exeLow} ${cmdLow}`;

  // 1. Rust debuggers & telemetry (first-class support)
  if (/\bcodelldb\b/.test(hay)) {
    return { kind: "debugger", stack: "rust", tool: "codelldb", label: "Rust · CodeLLDB", protocol: "dap" };
  }
  if (/\blldb-(?:dap|vscode)\b/.test(hay)) {
    return { kind: "debugger", stack: "rust", tool: "lldb-dap", label: "Rust · LLDB-DAP", protocol: "dap" };
  }
  if (/\blldb-server\b/.test(hay)) {
    return { kind: "debugger", stack: "rust", tool: "lldb-server", label: "Rust · lldb-server", protocol: "gdb-remote" };
  }
  if (/\bgdbserver\b/.test(hay)) {
    return { kind: "debugger", stack: "rust", tool: "gdbserver", label: "Rust/C++ · gdbserver", protocol: "gdb-remote" };
  }
  if (/\btokio-console\b/.test(hay) || (port === 6669 && (/\/target\/(?:debug|release)\//.test(hay) || /\bcargo\b/.test(hay) || /\btokio\b/.test(hay)))) {
    return { kind: "debugger", stack: "rust", tool: "tokio-console", label: "Rust · tokio-console", protocol: "grpc" };
  }

  // 2. Other language & browser debuggers
  if (/--inspect(?:-brk|-port)?(?:=|\s|$)/.test(cmdLow) || (port === 9229 && /\bnode\b/.test(hay))) {
    return { kind: "debugger", stack: "node", tool: "node-inspect", label: "Node · Inspector", protocol: "cdp" };
  }
  if (/\b(?:debugpy|pydevd)\b/.test(hay)) {
    return { kind: "debugger", stack: "python", tool: "debugpy", label: "Python · debugpy", protocol: "dap" };
  }
  if (/\b(?:dlv|delve)\b/.test(hay) && /\b(?:dap|debug|attach|exec|test|headless)\b/.test(cmdLow || "dap")) {
    return { kind: "debugger", stack: "go", tool: "delve", label: "Go · Delve", protocol: "dap" };
  }
  if (/agentlib:jdwp|jdwp=transport/.test(cmdLow)) {
    return { kind: "debugger", stack: "java", tool: "jdwp", label: "Java · JDWP", protocol: "jdwp" };
  }
  if (/\b(?:netcoredbg|vsdbg)\b/.test(hay)) {
    return { kind: "debugger", stack: "dotnet", tool: "netcoredbg", label: ".NET · Debugger", protocol: "dap" };
  }
  if (/--remote-debugging-port(?:=|\s)/.test(cmdLow) || (port === 9222 && /\b(?:chrom|edge|brave|vivaldi)\b/.test(hay))) {
    return { kind: "debugger", stack: "browser", tool: "cdp", label: "Browser · CDP", protocol: "cdp" };
  }

  // 3. Rust dev binaries & tools
  if (/\/target\/debug\/[^/\s]+/.test(exeLow) || /\/target\/debug\/[^/\s]+/.test(cmdLow)) {
    return { kind: "service", stack: "rust", tool: "rust-debug-bin", label: "Rust · target/debug", debuggable: true };
  }
  if (/\/target\/release\/[^/\s]+/.test(exeLow) || /\bcargo\s+(?:run|watch|test|leptos)\b|\bbacon\b|\btrunk\s+serve\b|\bdx\s+serve\b/.test(cmdLow)) {
    return { kind: "service", stack: "rust", tool: "cargo", label: "Rust · Cargo" };
  }

  // 4. Node / Python / Go / Java / .NET dev servers
  if (/\b(?:node|bun|deno|vite|next|nuxt|tsx|esbuild|webpack)\b/.test(hay)) {
    return { kind: "service", stack: "node", tool: "node", label: "Node / JS" };
  }
  if (/\b(?:uvicorn|gunicorn|flask|django|pytest|python3?|celery|fastapi)\b/.test(hay)) {
    return { kind: "service", stack: "python", tool: "python", label: "Python" };
  }
  if (/\b(?:go\s+run|air|gin)\b/.test(cmdLow) || name === "go") {
    return { kind: "service", stack: "go", tool: "go", label: "Go" };
  }
  if (/\b(?:java|gradle|mvn)\b/.test(hay)) {
    return { kind: "service", stack: "java", tool: "java", label: "Java" };
  }
  if (/\bdotnet\b/.test(hay)) {
    return { kind: "service", stack: "dotnet", tool: "dotnet", label: ".NET" };
  }

  return { kind: "service", stack: "other", tool: procName || "tcp", label: procName || "TCP" };
}

export function buildSshTunnel(item, hostAlias = "<server>") {
  const port = Number(item?.port);
  if (!Number.isFinite(port) || port <= 0) return "";
  return `ssh -N -L ${port}:127.0.0.1:${port} ${hostAlias}`;
}

export function buildAttachSnippet(item) {
  const port = Number(item?.port);
  const name = item?.name || item?.tool || "service";
  const tool = item?.tool || "";
  const pid = item?.pid ?? null;

  if (tool === "codelldb" || tool === "lldb-dap") {
    return JSON.stringify(
      {
        type: "lldb",
        request: "attach",
        name: `Attach ${name}`,
        ...(port ? { debugServer: port } : {}),
        ...(pid ? { pid } : {}),
      },
      null,
      2,
    );
  }
  if (tool === "lldb-server" || tool === "gdbserver") {
    return `gdb-multiarch -ex "target remote 127.0.0.1:${port}"`;
  }
  if (tool === "tokio-console") {
    return `tokio-console http://127.0.0.1:${port}`;
  }
  if (tool === "rust-debug-bin") {
    return JSON.stringify(
      {
        type: "lldb",
        request: "attach",
        name: `Attach Rust (${name})`,
        ...(pid ? { pid } : { program: item?.exe || "target/debug/" + name }),
      },
      null,
      2,
    );
  }
  if (tool === "node-inspect") {
    return JSON.stringify({ type: "node", request: "attach", name: `Attach ${name}`, address: "127.0.0.1", port }, null, 2);
  }
  if (tool === "debugpy") {
    return JSON.stringify({ type: "debugpy", request: "attach", name: `Attach ${name}`, connect: { host: "127.0.0.1", port } }, null, 2);
  }
  if (tool === "delve") {
    return JSON.stringify({ type: "go", request: "attach", mode: "remote", name: `Attach ${name}`, host: "127.0.0.1", port }, null, 2);
  }
  if (tool === "jdwp") {
    return JSON.stringify({ type: "java", request: "attach", name: `Attach ${name}`, hostName: "127.0.0.1", port }, null, 2);
  }
  if (tool === "netcoredbg") {
    return JSON.stringify({ type: "coreclr", request: "attach", name: `Attach ${name}`, ...(pid ? { processId: pid } : { port }) }, null, 2);
  }
  if (tool === "cdp") {
    return `http://127.0.0.1:${port}/json/list`;
  }
  if (item?.url) return item.url;
  return port ? `http://127.0.0.1:${port}` : "";
}

/**
 * Safely reads <projectDir>/.teleharness/services.json with realpath containment and 64KB cap.
 */
export async function readServicesManifest(projectDir) {
  if (!projectDir || typeof projectDir !== "string") return [];
  let rootReal;
  try {
    rootReal = await fsp.realpath(projectDir);
  } catch {
    return [];
  }
  const rel = path.join(".teleharness", "services.json");
  const candidate = path.resolve(rootReal, rel);
  if (!insideReal(rootReal, candidate)) return [];
  let targetReal;
  try {
    targetReal = await fsp.realpath(candidate);
  } catch {
    return [];
  }
  if (!insideReal(rootReal, targetReal)) return [];

  let fh;
  try {
    fh = await fsp.open(targetReal, "r");
    const st = await fh.stat();
    if (!st.isFile() || st.size > MANIFEST_MAX_BYTES) return [];
    const text = (await fh.readFile()).toString("utf8");
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.services) ? parsed.services : [];
    const out = [];
    for (const raw of list.slice(0, 64)) {
      if (!raw || typeof raw !== "object") continue;
      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : null;
      const port = Number.parseInt(raw.port, 10);
      if (!name || !Number.isFinite(port) || port <= 0 || port > 65535) continue;
      const kind = raw.kind === "debugger" || raw.debugger ? "debugger" : "service";
      const stack = typeof raw.stack === "string" && raw.stack.trim() ? raw.stack.trim().toLowerCase().slice(0, 32) : "other";
      const hint = `${name} ${raw.command ?? ""}`.toLowerCase();
      let inferredTool = kind === "debugger" ? "debugger" : "manifest";
      if (kind === "debugger") {
        if (hint.includes("codelldb") || hint.includes("lldb-dap") || hint.includes("lldb-vscode")) inferredTool = "codelldb";
        else if (hint.includes("lldb-server")) inferredTool = "lldb-server";
        else if (hint.includes("gdbserver")) inferredTool = "gdbserver";
        else if (hint.includes("tokio-console") || port === 6669) inferredTool = "tokio-console";
        else if (hint.includes("debugpy")) inferredTool = "debugpy";
        else if (hint.includes("delve") || /\bdlv\b/.test(hint)) inferredTool = "delve";
        else if (hint.includes("jdwp")) inferredTool = "jdwp";
        else if (hint.includes("netcoredbg")) inferredTool = "netcoredbg";
        else if (hint.includes("inspect")) inferredTool = "node-inspect";
      }
      const tool = typeof raw.debugger === "string" && raw.debugger.trim()
        ? raw.debugger.trim().toLowerCase().slice(0, 40)
        : (typeof raw.tool === "string" && raw.tool.trim() ? raw.tool.trim().toLowerCase().slice(0, 40) : inferredTool);
      const stackTitle = stack === "other" ? "" : (stack === "node" ? "Node" : stack === "go" ? "Go" : stack[0].toUpperCase() + stack.slice(1));
      const toolTitle = tool === "codelldb" ? "CodeLLDB" : tool === "manifest" ? "manifest" : tool;
      const autoLabel = stackTitle && toolTitle.toLowerCase() !== stackTitle.toLowerCase()
        ? `${stackTitle} · ${toolTitle}`
        : (stackTitle || toolTitle);
      out.push({
        name,
        port,
        kind,
        stack,
        tool,
        label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 60) : autoLabel,
        url: typeof raw.url === "string" && raw.url.trim() ? redactSecrets(raw.url.trim().slice(0, 240)) : null,
        command: typeof raw.command === "string" && raw.command.trim() ? redactSecrets(raw.command.trim().slice(0, 240)) : null,
        description: typeof raw.description === "string" && raw.description.trim() ? redactSecrets(raw.description.trim().slice(0, 200)) : null,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function defaultReadProc(pid) {
  if (!pid || process.platform !== "linux") return { cwd: null, exe: null, cmdline: "" };
  const base = `/proc/${pid}`;
  const [cwd, exe, cmdRaw] = await Promise.all([
    fsp.readlink(`${base}/cwd`).catch(() => null),
    fsp.readlink(`${base}/exe`).catch(() => null),
    fsp.readFile(`${base}/cmdline`).catch(() => null),
  ]);
  const cmdline = cmdRaw
    ? cmdRaw.toString("utf8").replace(/\0+/g, " ").trim().slice(0, CMDLINE_MAX_CHARS)
    : "";
  return { cwd, exe, cmdline };
}

async function defaultRunSs() {
  if (process.platform !== "linux") return "";
  try {
    const { stdout } = await execFileAsync("ss", ["-tlnpH"], { timeout: 3000, maxBuffer: 1024 * 1024 });
    return stdout;
  } catch {
    return "";
  }
}

async function defaultRunDockerPs() {
  try {
    const { stdout } = await execFileAsync("docker", ["ps", "--format", "{{json .}}"], { timeout: 2000, maxBuffer: 1024 * 1024 });
    return stdout;
  } catch {
    return "";
  }
}

function matchProjectByPrefix(candidatePaths, projects) {
  let best = null;
  let bestLen = -1;
  for (const raw of candidatePaths) {
    if (!raw || typeof raw !== "string") continue;
    const key = normDirKey(raw);
    for (const p of projects) {
      const pKey = p._key;
      if (!pKey) continue;
      if (key === pKey || key.startsWith(pKey + "/")) {
        if (pKey.length > bestLen) {
          bestLen = pKey.length;
          best = p;
        }
      }
    }
  }
  return best;
}

export function formatServicesContext(directory, items) {
  const list = Array.isArray(items) ? items : [];
  const label = directory ? baseNameOf(directory) : "Хост";
  if (list.length === 0) {
    return `Dev-сервисы и дебаггеры (${label}): активных портов и описаний .teleharness/services.json не найдено.`;
  }
  const lines = [`Dev-сервисы и дебаггеры (${label}${directory ? ` — ${directory}` : ""}):`];
  for (const it of list) {
    const state = it.status === "running" ? "running" : "stopped";
    const kindTag = it.kind === "debugger" ? `[debugger:${it.tool}]` : `[${it.stack || "service"}]`;
    const extras = [];
    if (it.pid) extras.push(`pid=${it.pid}`);
    if (it.url) extras.push(it.url);
    if (it.sshTunnel) extras.push(`tunnel: \`${it.sshTunnel}\``);
    lines.push(`- (${state}) ${it.name} :${it.port} ${kindTag}${extras.length ? ` — ${extras.join(" · ")}` : ""}`);
  }
  return lines.join("\n");
}

export function createDevServicesRadar({
  runSs = defaultRunSs,
  readProc = defaultReadProc,
  runDockerPs = defaultRunDockerPs,
  readManifest = readServicesManifest,
  hostAlias = os.hostname() || "<server>",
  cacheTtlMs = CACHE_TTL_MS,
  now = () => Date.now(),
} = {}) {
  let cache = null;

  async function scan({ projects = [], directory = null, refresh = false } = {}) {
    const cleanProjects = disambiguateProjects(
      (Array.isArray(projects) ? projects : [])
        .filter((p) => p && typeof p.directory === "string" && p.directory.trim())
        .map((p) => ({ ...p, directory: p.directory.trim() })),
    ).map((p) => ({ ...p, _key: normDirKey(p.directory) }));

    // Ensure requested directory is included for manifest/matching even if not in workspace registry
    const dirKey = directory ? normDirKey(directory) : null;
    if (directory && !cleanProjects.some((p) => p._key === dirKey)) {
      cleanProjects.push({
        directory,
        name: baseNameOf(directory),
        displayLabel: baseNameOf(directory),
        _key: dirKey,
      });
    }

    const sig = cleanProjects.map((p) => p._key).sort().join("|");
    let rawSnap;
    if (!refresh && cache && cache.sig === sig && now() - cache.at < cacheTtlMs) {
      rawSnap = cache.data;
    } else {
      const [ssOut, dockerOut] = await Promise.all([runSs(), runDockerPs()]);
      const sockets = parseSsOutput(ssOut);
      const dockerItems = parseDockerPs(dockerOut);

      // Deduplicate proc reads per PID
      const pids = [...new Set(sockets.map((s) => s.pid).filter(Boolean))];
      const procMap = new Map();
      await Promise.all(
        pids.map(async (pid) => {
          procMap.set(pid, await readProc(pid));
        }),
      );

      // Read manifests for known projects (bounded)
      const manifestProjects = cleanProjects.slice(0, 120);
      const manifestMap = new Map();
      await Promise.all(
        manifestProjects.map(async (p) => {
          const entries = await readManifest(p.directory);
          if (entries.length > 0) manifestMap.set(p._key, entries);
        }),
      );

      const items = [];
      const procById = new Map(); // `proc:${pid}:${port}` -> item (BUG-487 dual-stack dedup)
      const runningPortByProj = new Map(); // `${projKey}:${port}` -> item
      const runningPortGlobal = new Map(); // port -> item

      for (const sock of sockets) {
        const id = `proc:${sock.pid ?? 0}:${sock.port}`;
        const dup = procById.get(id);
        if (dup) {
          if (sock.bind && !dup.binds.includes(sock.bind)) {
            dup.binds.push(sock.bind);
            // Prefer IPv4 / wildcard as primary display bind when both IPv4 and IPv6 are bound
            if (dup.bind.includes(":") && !sock.bind.includes(":")) {
              dup.bind = sock.bind;
            }
          }
          continue;
        }

        const proc = sock.pid ? procMap.get(sock.pid) ?? {} : {};
        const safeCmd = redactSecrets(proc.cmdline || "");
        const cls = classifyProcess({
          procName: sock.procName,
          exe: proc.exe || "",
          cmdline: proc.cmdline || "",
          cwd: proc.cwd || "",
          port: sock.port,
        });
        const matched = matchProjectByPrefix([proc.cwd, proc.exe], cleanProjects);
        const isSys = SYSTEM_DAEMON_NAMES.has(sock.procName);
        // Keep anything matched to a workspace project, any debugger, or non-system dev processes
        if (!matched && cls.kind !== "debugger" && (isSys || cls.stack === "other")) {
          continue;
        }
        const displayName =
          (cls.tool === "rust-debug-bin" && proc.exe ? path.basename(proc.exe) : null) ||
          sock.procName ||
          cls.tool ||
          `port-${sock.port}`;

        const item = {
          id,
          source: "process",
          status: "running",
          name: displayName,
          port: sock.port,
          bind: sock.bind,
          binds: sock.bind ? [sock.bind] : [],
          proto: sock.proto,
          pid: sock.pid,
          kind: cls.kind,
          stack: cls.stack,
          tool: cls.tool,
          label: cls.label,
          protocol: cls.protocol ?? null,
          debuggable: Boolean(cls.debuggable || cls.kind === "debugger"),
          cmdline: safeCmd,
          cwd: proc.cwd || null,
          exe: proc.exe || null,
          projectDir: matched?.directory ?? null,
          projectLabel: matched?.displayLabel ?? null,
          projectHome: matched?.isHome === true, // BUG-462: клиент локализует домашнюю папку
          url: cls.kind === "service" ? `http://127.0.0.1:${sock.port}` : null,
          description: null,
        };
        item.sshTunnel = buildSshTunnel(item, hostAlias);
        item.attachSnippet = buildAttachSnippet(item);
        procById.set(id, item);
        items.push(item);

        if (matched) runningPortByProj.set(`${matched._key}:${sock.port}`, item);
        if (!runningPortGlobal.has(sock.port)) runningPortGlobal.set(sock.port, item);
      }

      for (const dk of dockerItems) {
        const matched = matchProjectByPrefix([dk.cwd], cleanProjects);
        const item = {
          id: `docker:${dk.containerId}:${dk.port}`,
          source: "docker",
          status: "running",
          name: dk.name,
          port: dk.port,
          bind: dk.bind,
          proto: dk.proto,
          pid: null,
          kind: "service",
          stack: "docker",
          tool: "docker",
          label: dk.composeService ? `Docker · ${dk.composeProject || "compose"}` : `Docker · ${dk.image}`,
          protocol: null,
          debuggable: false,
          cmdline: redactSecrets(dk.image),
          cwd: dk.cwd,
          exe: null,
          projectDir: matched?.directory ?? null,
          projectLabel: matched?.displayLabel ?? null,
          projectHome: matched?.isHome === true, // BUG-462: клиент локализует домашнюю папку
          url: `http://127.0.0.1:${dk.port}`,
          description: dk.statusText || null,
        };
        item.sshTunnel = buildSshTunnel(item, hostAlias);
        item.attachSnippet = buildAttachSnippet(item);
        items.push(item);
        if (matched) runningPortByProj.set(`${matched._key}:${dk.port}`, item);
        if (!runningPortGlobal.has(dk.port)) runningPortGlobal.set(dk.port, item);
      }

      for (const p of manifestProjects) {
        const entries = manifestMap.get(p._key);
        if (!entries) continue;
        for (const m of entries) {
          // BUG-441: match strictly by project ownership; only claim a global port
          // when the running item has no owner project, no cwd, and no prior manifest.
          const byProj = runningPortByProj.get(`${p._key}:${m.port}`) ?? null;
          const globalCand = runningPortGlobal.get(m.port) ?? null;
          const live =
            byProj ??
            (globalCand && !globalCand.projectDir && !globalCand.cwd && !globalCand.manifest ? globalCand : null);
          if (live) {
            // Enrich live item with manifest metadata
            live.name = m.name;
            live.manifest = true;
            if (!live.projectDir) {
              live.projectDir = p.directory;
              live.projectLabel = p.displayLabel;
              live.projectHome = p.isHome === true;
            }
            if (m.url) live.url = m.url;
            if (m.description) live.description = m.description;
            if (m.kind === "debugger") {
              live.kind = "debugger";
              live.debuggable = true;
            }
            if (m.stack !== "other" && live.stack === "other") live.stack = m.stack;
            if (m.tool !== "manifest" && (live.tool === "tcp" || live.tool === "node")) live.tool = m.tool;
            live.attachSnippet = buildAttachSnippet(live);
            continue;
          }
          const stopped = {
            id: `manifest:${p._key}:${m.port}:${m.name}`,
            source: "manifest",
            manifest: true,
            status: "stopped",
            name: m.name,
            port: m.port,
            bind: "127.0.0.1",
            proto: "tcp",
            pid: null,
            kind: m.kind,
            stack: m.stack,
            tool: m.tool,
            label: m.label,
            protocol: null,
            debuggable: m.kind === "debugger",
            cmdline: m.command || "",
            cwd: p.directory,
            exe: null,
            projectDir: p.directory,
            projectLabel: p.displayLabel,
            projectHome: p.isHome === true,
            url: m.url || (m.kind === "service" ? `http://127.0.0.1:${m.port}` : null),
            description: m.description,
          };
          stopped.sshTunnel = buildSshTunnel(stopped, hostAlias);
          stopped.attachSnippet = buildAttachSnippet(stopped);
          items.push(stopped);
        }
      }

      // Sort: running first, debuggers first, then port ascending
      items.sort((a, b) => {
        if (a.status !== b.status) return a.status === "running" ? -1 : 1;
        if (a.kind !== b.kind) return a.kind === "debugger" ? -1 : 1;
        return (a.port ?? 0) - (b.port ?? 0);
      });

      rawSnap = { items, scannedAt: new Date(now()).toISOString() };
      cache = { sig, at: now(), data: rawSnap };
    }

    const filtered = dirKey
      ? rawSnap.items.filter((it) => it.projectDir && normDirKey(it.projectDir) === dirKey)
      : rawSnap.items;

    const summary = {
      total: filtered.length,
      running: filtered.filter((i) => i.status === "running").length,
      stopped: filtered.filter((i) => i.status !== "running").length,
      debuggers: filtered.filter((i) => i.kind === "debugger").length,
    };

    return {
      directory: directory || null,
      items: filtered,
      summary,
      scannedAt: rawSnap.scannedAt,
    };
  }

  return { scan };
}
