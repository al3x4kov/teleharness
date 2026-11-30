// Isomorphic in-memory mock handlers for Teleharness v2.19.0 features:
//   - FEAT-21.1 OpenSpec Workbench + Beads
//   - FEAT-21.2 Cross-CLI MCP Control Plane
//   - FEAT-21.3 Telegram Attention Bridge
//   - FEAT-21.4 Mobile Web Terminal PTY (safe virtual shell, zero OS execution)
//   - FEAT-21.5 Systemd + Timers + Journald Lite UI
//   - FEAT-20.5 Shared Portal Security (Sandbox 11/11, Egress, Requests, Codex Gate, Audit)
//
// Shared by both `lib/mock.js` (Node `--demo` / `TELEHARNESS_MOCK=1`) and
// `site/demo/shim.js` (browser-only GitHub Pages `/demo/`).

const DEMO_DIR = "/home/demo/app";
const DEMO_DOCS_DIR = "/home/demo/docs";
const NOW = () => Date.now();

function parseBody(raw) {
  if (raw && typeof raw === "object") return raw;
  try { return JSON.parse(String(raw || "{}")); } catch { return {}; }
}

function deepClone(x) {
  return JSON.parse(JSON.stringify(x));
}

function makeFakeSha(seed) {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hex = (h >>> 0).toString(16).padStart(8, "0");
  return (hex + hex + hex + hex + hex + hex + hex + hex).slice(0, 64);
}

// ============================================================================
// 1. OpenSpec Workbench + Beads state
// ============================================================================
const specChanges = {
  "oauth-pkce-refresh": {
    id: "oauth-pkce-refresh",
    archived: false,
    directory: DEMO_DIR,
    relPath: "openspec/changes/oauth-pkce-refresh",
    title: "OAuth PKCE Refresh & Sliding Cookie",
    proposal: {
      relPath: "openspec/changes/oauth-pkce-refresh/proposal.md",
      text: "# OAuth PKCE Refresh & Sliding Cookie\n\n## Why\nMobile sessions expire mid-turn when a coding agent runs longer than 30 minutes.\n\n## What Changes\n- Extract token validation into `src/auth/token.ts`\n- Add sliding refresh window with 5-minute grace\n- Emit structured audit events on token rotation\n\n## Out of Scope\n- Third-party SAML/OIDC federation",
    },
    design: {
      relPath: "openspec/changes/oauth-pkce-refresh/design.md",
      text: "# Design\n\n- Keep `readToken`, `validToken`, and `refreshIfNeeded` pure and testable.\n- Renew `HttpOnly; SameSite=Lax` cookie only when remaining TTL < 50%.\n- Bound refresh retries to prevent concurrent double-rotation races.",
    },
    items: [
      { line: 4, index: 0, checked: true, text: "Extract `readToken` and `validToken` helpers into `src/auth/token.ts`", section: "1. Core Auth" },
      { line: 5, index: 1, checked: true, text: "Add sliding TTL cookie renewal in `handleSession`", section: "1. Core Auth" },
      { line: 6, index: 2, checked: true, text: "Add unit tests for expired, near-expiry, and malformed cookies", section: "2. Verification" },
      { line: 7, index: 3, checked: false, text: "Verify concurrent refresh locking under 50 parallel requests", section: "2. Verification" },
      { line: 8, index: 4, checked: false, text: "Update `auth-session` canonical spec and archive change", section: "3. Docs" },
    ],
    specDeltas: [
      {
        capability: "auth-session",
        relPath: "openspec/changes/oauth-pkce-refresh/specs/auth-session/spec.md",
        markdown: "## MODIFIED Requirements\n\n### Requirement: Sliding Session Renewal\nThe portal MUST renew the session cookie when remaining TTL drops below 15 minutes.",
      },
    ],
    validation: { ok: true, errorsCount: 0, warningsCount: 0, errors: [], warnings: [] },
    drift: { available: true, isGit: true, status: "drifted", commitsBehind: 2 },
    rev: 1,
  },
  "audit-export-csv": {
    id: "audit-export-csv",
    archived: false,
    directory: DEMO_DIR,
    relPath: "openspec/changes/audit-export-csv",
    title: "Redacted Audit CSV Export",
    proposal: {
      relPath: "openspec/changes/audit-export-csv/proposal.md",
      text: "# Redacted Audit CSV Export\n\nAllow administrators to export filtered security audit logs as RFC 4180 CSV with secret redaction enforced.",
    },
    design: {
      relPath: "openspec/changes/audit-export-csv/design.md",
      text: "# Design\nStream NDJSON entries through `redactSecrets` before quoting CSV cells (neutralizing `=`, `+`, `-`, `@` formula prefixes).",
    },
    items: [
      { line: 4, index: 0, checked: true, text: "Implement streaming CSV formatter with formula-injection neutralization", section: "1. Backend" },
      { line: 5, index: 1, checked: true, text: "Enforce admin-only RBAC and secret redaction on export route", section: "1. Backend" },
      { line: 6, index: 2, checked: true, text: "Add download button in Security → Journal tab", section: "2. UI" },
    ],
    specDeltas: [],
    validation: { ok: true, errorsCount: 0, warningsCount: 0, errors: [], warnings: [] },
    drift: { available: true, isGit: true, status: "clean", commitsBehind: 0 },
    rev: 1,
  },
};

const specArchive = [
  {
    id: "2026-11-24-cross-cli-mcp",
    archived: true,
    directory: DEMO_DIR,
    relPath: "openspec/changes/archive/2026-11-24-cross-cli-mcp",
    title: "Cross-CLI MCP Control Plane",
    archivedAt: "2026-11-24",
    tasks: { done: 9, total: 9, percent: 100 },
  },
  {
    id: "2026-11-28-mobile-pty",
    archived: true,
    directory: DEMO_DIR,
    relPath: "openspec/changes/archive/2026-11-28-mobile-pty",
    title: "Mobile Web Terminal PTY",
    archivedAt: "2026-11-28",
    tasks: { done: 7, total: 7, percent: 100 },
  },
];

const canonicalSpecs = [
  {
    id: "auth-session",
    title: "Authentication & Session Management",
    relPath: "openspec/specs/auth-session/spec.md",
    requirementsCount: 6,
    markdown: "# Authentication & Session Management\n\n## Requirements\n\n### Requirement: Scrypt Token Hashing\nAll user tokens MUST be stored as salted scrypt hashes (`0600`). Plaintext tokens are shown exactly once on creation.\n\n### Requirement: Fail-Closed RBAC\nAdmin-only routes MUST reject non-admin callers with HTTP `403`.",
  },
  {
    id: "network-egress",
    title: "Tenant Network Egress Control",
    relPath: "openspec/specs/network-egress/spec.md",
    requirementsCount: 5,
    markdown: "# Tenant Network Egress Control\n\n## Requirements\n\n### Requirement: Default Deny Egress\nSandboxed tenant commands route through the host HTTP/CONNECT egress proxy (`127.0.0.1`). Any unlisted host returns `403` with `teleharness-egress: blocked not-in-list <host>`.",
  },
];

function buildTasksObject(items) {
  const bySec = new Map();
  for (const it of items) {
    const key = it.section || "Tasks";
    if (!bySec.has(key)) bySec.set(key, []);
    bySec.get(key).push(it);
  }
  const sections = [];
  for (const [title, list] of bySec.entries()) {
    const done = list.filter((x) => x.checked).length;
    sections.push({ title, done, total: list.length, items: list.map((x) => ({ ...x })) });
  }
  const done = items.filter((x) => x.checked).length;
  const total = items.length;
  return {
    done,
    total,
    percent: total ? Math.round((done / total) * 100) : 100,
    sections,
    items: items.map((x) => ({ ...x })),
  };
}

function buildChangeSummary(ch) {
  const tasks = buildTasksObject(ch.items);
  const openCount = tasks.total - tasks.done;
  const archiveReady = openCount === 0 && ch.validation.ok;
  const archiveBlockers = openCount > 0
    ? [{ code: "open_tasks", message: `Open tasks remaining in tasks.md: ${openCount} of ${tasks.total}.` }]
    : [];
  return {
    id: ch.id,
    title: ch.title,
    directory: ch.directory,
    projectName: "app",
    relPath: ch.relPath,
    specCount: ch.specDeltas.length,
    tasks: { done: tasks.done, total: tasks.total, percent: tasks.percent },
    validation: ch.validation,
    drift: ch.drift,
    archiveReady,
    archiveBlockers,
    updatedAt: NOW() - 1800_000,
  };
}

function buildSpecsList(dir) {
  const changes = Object.values(specChanges).map(buildChangeSummary);
  const doneTasks = changes.reduce((a, c) => a + c.tasks.done, 0);
  const totalTasks = changes.reduce((a, c) => a + c.tasks.total, 0);
  const readyToArchive = changes.filter((c) => c.archiveReady).length;
  return {
    ok: true,
    directory: dir || DEMO_DIR,
    projectName: (dir || DEMO_DIR).split("/").filter(Boolean).pop() || "app",
    hasOpenspec: true,
    hasBeads: true,
    isGit: true,
    initialized: true,
    config: { relPath: "openspec/config.yaml", text: "schema: spec-driven\n", size: 20 },
    changes,
    specs: canonicalSpecs.map(({ markdown: _m, ...meta }) => ({ ...meta, scenariosCount: 3 })),
    archive: specArchive,
    summary: {
      active: changes.length,
      specs: canonicalSpecs.length,
      archived: specArchive.length,
      doneTasks,
      totalTasks,
      errorChanges: 0,
      readyToArchive,
    },
    warnings: [],
  };
}

function buildSpecsOverview() {
  const p1 = buildSpecsList(DEMO_DIR);
  return {
    ok: true,
    changes: p1.changes,
    projects: [
      {
        directory: DEMO_DIR,
        name: "app",
        projectName: "app",
        hasOpenspec: true,
        initialized: true,
        summary: p1.summary,
        changes: p1.changes,
      },
      {
        directory: DEMO_DOCS_DIR,
        name: "docs",
        projectName: "docs",
        hasOpenspec: true,
        initialized: true,
        summary: { active: 0, specs: 2, archived: 3, doneTasks: 0, totalTasks: 0, errorChanges: 0, readyToArchive: 0 },
        changes: [],
      },
    ],
    summary: p1.summary,
  };
}

const demoBeads = {
  ok: true,
  hasBeadsDir: true,
  cliAvailable: true,
  summary: { ready: 2, inProgress: 2, blocked: 1, closed: 4 },
  ready: [
    { id: "bd-104", title: "Add PKCE concurrency stress test", priority: "P1", labels: ["auth", "testing"] },
    { id: "bd-109", title: "Document macOS Seatbelt profile flags", priority: "P2", labels: ["docs"] },
  ],
  inProgress: [
    { id: "bd-101", title: "Sliding cookie TTL renewal", priority: "P1", labels: ["auth"] },
    { id: "bd-103", title: "Streamed CSV audit export", priority: "P2", labels: ["security"] },
  ],
  blocked: [
    { id: "bd-107", title: "Migrate staging worker to Node 24", priority: "P2", labels: ["ops"], blockedBy: ["bd-101"] },
  ],
  closed: [
    { id: "bd-098", title: "Cross-CLI MCP token budget meter", priority: "P1", labels: ["mcp"] },
    { id: "bd-099", title: "Web Terminal ANSI color parser", priority: "P1", labels: ["terminal"] },
  ],
};

// ============================================================================
// 2. Cross-CLI MCP Control Plane state
// ============================================================================
const mcpState = {
  clis: {
    claude: { cli: "claude", label: "Claude Code", filePath: "~/.claude.json", status: "ok", line: null, message: null, sha256: "h_claude_1", serverCount: 3, writeLocked: false },
    codex: { cli: "codex", label: "Codex", filePath: "~/.codex/config.toml", status: "ok", line: null, message: null, sha256: "h_codex_1", serverCount: 2, writeLocked: false },
    opencode: { cli: "opencode", label: "OpenCode", filePath: "~/.config/opencode/opencode.json", status: "ok", line: null, message: null, sha256: "h_oc_1", serverCount: 3, writeLocked: false },
    acp: { cli: "acp", label: "ACP (portal)", filePath: "data/acp-mcp.json", status: "ok", line: null, message: null, sha256: "h_acp_1", serverCount: 2, writeLocked: false },
  },
  servers: [
    {
      name: "github",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      url: "",
      env: { GITHUB_TOKEN: { masked: true, hint: "••••9a2f" } },
      secretKeys: ["GITHUB_TOKEN"],
      enabledByCli: { claude: true, codex: true, opencode: true, acp: false },
      estimatedTokens: 4800,
      drift: true,
      driftReasons: ["args (Claude Code ≠ OpenCode)"],
      lastProbe: { ok: true, latencyMs: 145, toolCount: 24, estimatedTokens: 4800, at: NOW() - 300_000 },
    },
    {
      name: "playwright",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@playwright/mcp@latest", "--headless"],
      url: "",
      env: {},
      secretKeys: [],
      enabledByCli: { claude: true, codex: false, opencode: true, acp: true },
      estimatedTokens: 3900,
      drift: false,
      driftReasons: [],
      lastProbe: { ok: true, latencyMs: 210, toolCount: 19, estimatedTokens: 3900, at: NOW() - 300_000 },
    },
    {
      name: "postgres-ro",
      transport: "http",
      command: "",
      args: [],
      url: "http://127.0.0.1:4190/mcp",
      env: {},
      secretKeys: [],
      enabledByCli: { claude: true, codex: true, opencode: true, acp: true },
      estimatedTokens: 2100,
      drift: false,
      driftReasons: [],
      lastProbe: { ok: true, latencyMs: 62, toolCount: 8, estimatedTokens: 2100, at: NOW() - 300_000 },
    },
    {
      name: "context7",
      transport: "http",
      command: "",
      args: [],
      url: "https://mcp.context7.com/mcp",
      env: {},
      secretKeys: [],
      enabledByCli: { claude: false, codex: false, opencode: false, acp: false },
      estimatedTokens: 1600,
      drift: false,
      driftReasons: [],
      lastProbe: null,
    },
  ],
  profiles: [
    { id: "minimal", name: "Minimal", builtin: true, description: "Low token footprint (postgres-ro only)", enabledServers: ["postgres-ro"] },
    { id: "dev", name: "Engineering", builtin: true, description: "GitHub + Playwright + Postgres RO", enabledServers: ["github", "playwright", "postgres-ro"] },
    { id: "full", name: "Full", builtin: true, description: "All configured MCP servers", enabledServers: ["github", "playwright", "postgres-ro", "context7"] },
  ],
  activeProfileId: "dev",
  backups: [
    { id: "bkp_20261130_1420", createdAt: NOW() - 3600_000, reason: "Apply profile: dev", clis: ["claude", "codex", "opencode", "acp"] },
    { id: "bkp_20261129_1915", createdAt: NOW() - 86400_000, reason: "Sync github server", clis: ["claude", "opencode"] },
  ],
};

function buildMcpControlState() {
  const servers = mcpState.servers.map((srv) => {
    const perCli = {};
    let activeCount = 0;
    let presentCount = 0;
    for (const cli of ["claude", "codex", "opencode", "acp"]) {
      const enabled = !!srv.enabledByCli[cli];
      if (enabled) {
        activeCount += 1;
        presentCount += 1;
      }
      perCli[cli] = enabled
        ? {
            present: true,
            enabled: true,
            config: {
              name: srv.name,
              transport: srv.transport,
              enabled: true,
              command: srv.command,
              args: [...srv.args],
              url: srv.url,
              env: deepClone(srv.env),
              headers: {},
              secretKeys: [...srv.secretKeys],
            },
          }
        : { present: false, enabled: false, config: null };
    }
    return {
      name: srv.name,
      transport: srv.transport,
      activeCount,
      presentCount,
      perCli,
      drift: srv.drift,
      driftReasons: [...srv.driftReasons],
      estimatedTokens: srv.estimatedTokens,
      estimatedSource: srv.lastProbe ? "probe" : "estimate",
      lastProbe: srv.lastProbe,
    };
  });

  const activeServers = servers.filter((s) => s.activeCount > 0);
  const totalTokens = activeServers.reduce((a, s) => a + s.estimatedTokens, 0);
  const level = totalTokens >= 30000 ? "danger" : totalTokens >= 15000 ? "warn" : "ok";
  const fileHashes = {};
  for (const [k, v] of Object.entries(mcpState.clis)) {
    v.serverCount = mcpState.servers.filter((s) => s.enabledByCli[k]).length;
    fileHashes[k] = v.sha256;
  }

  return {
    clis: deepClone(mcpState.clis),
    fileHashes,
    servers,
    driftCount: servers.filter((s) => s.drift).length,
    tokenBudget: {
      totalTokens,
      activeServerCount: activeServers.length,
      warnThreshold: 15000,
      dangerThreshold: 30000,
      level,
      breakdown: activeServers.map((s) => ({ name: s.name, tokens: s.estimatedTokens, source: s.estimatedSource })),
    },
    profiles: deepClone(mcpState.profiles),
    activeProfileId: mcpState.activeProfileId,
    backupsCount: mcpState.backups.length,
  };
}

// ============================================================================
// 3. Telegram Attention Bridge state
// ============================================================================
const tgState = {
  enabled: true,
  state: "connected",
  envDisabled: false,
  envDisabledMessage: null,
  hasToken: true,
  tokenMask: "842109…4f91",
  botUsername: "@teleharness_demo_bot",
  proxyUrl: "",
  portalUrl: "https://portal.example.com/teleharness",
  allowedChats: [
    { chatId: "10042891", username: "alex_demo", firstName: "Alex", pairedAt: NOW() - 86400_000 * 3 },
  ],
  pairCode: null,
  filters: { permission: true, question: true, temporalGate: true, turnError: true, turnDone: false },
  allowDangerousFromTelegram: false,
  quietHours: { enabled: true, start: "23:00", end: "08:00" },
  mutedUntil: 0,
  lastError: null,
  stats: { sent: 28, commands: 9, callbacks: 14, rejectedUnauth: 0 },
  audit: [
    { at: NOW() - 1200_000, event: "callback.allow", chatId: "10042891", detail: "Approved `npm test` in app" },
    { at: NOW() - 3600_000, event: "cmd.board", chatId: "10042891", detail: "/board (2 active items)" },
  ],
};

// ============================================================================
// 4. Mobile Web Terminal PTY (safe virtual shell — zero OS execution)
// ============================================================================
const termSessions = new Map();
const termStreams = new Map(); // id -> Set<fn(evt)>
let termSeq = 1;

function termPrompt(cwd) {
  const short = cwd === DEMO_DIR ? "~/app" : cwd;
  return `\x1b[32mdemo@teleharness\x1b[0m:\x1b[34m${short}\x1b[0m$ `;
}

function createVirtualTerminal(directory) {
  const id = `term_demo_${termSeq++}`;
  const cwd = directory || DEMO_DIR;
  const welcome =
    `\x1b[36mTeleharness Demo PTY\x1b[0m (browser-only virtual shell · zero host execution)\r\n` +
    `Type \x1b[33mhelp\x1b[0m, \x1b[33mgit status\x1b[0m, \x1b[33mopenspec list\x1b[0m, or \x1b[33mls\x1b[0m.\r\n\r\n` +
    termPrompt(cwd);
  const sess = {
    id,
    cwd,
    cols: 80,
    rows: 24,
    alive: true,
    exitCode: null,
    createdAt: NOW(),
    shell: "/bin/bash (demo)",
    hasForegroundChild: false,
    foregroundProcess: null,
    buffer: welcome,
    lineBuf: "",
  };
  termSessions.set(id, sess);
  return sess;
}

createVirtualTerminal(DEMO_DIR);

function emitTerm(id, evt) {
  const set = termStreams.get(id);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(evt);
    } catch {}
  }
}

function termMeta(s) {
  const { buffer: _b, lineBuf: _l, ...meta } = s;
  return meta;
}

function runVirtualCommand(sess, rawCmd) {
  const cmd = rawCmd.trim();
  if (!cmd) return "";
  if (cmd === "help") {
    return (
      "Available demo commands:\r\n" +
      "  \x1b[33mls\x1b[0m            List files in project\r\n" +
      "  \x1b[33mpwd\x1b[0m           Print working directory\r\n" +
      "  \x1b[33mgit status\x1b[0m    Show demo git branch & changes\r\n" +
      "  \x1b[33mopenspec list\x1b[0m Show active OpenSpec changes\r\n" +
      "  \x1b[33muname -a\x1b[0m      Show demo host info\r\n" +
      "  \x1b[33mwhoami\x1b[0m        Show current user\r\n" +
      "  \x1b[33mclear\x1b[0m         Clear terminal screen\r\n"
    );
  }
  if (cmd === "pwd") return `${sess.cwd}\r\n`;
  if (cmd === "whoami") return "demo\r\n";
  if (cmd === "uname -a") return "Linux teleharness-demo 6.8.0-virtual #1 SMP x86_64 GNU/Linux\r\n";
  if (cmd === "date") return `${new Date().toUTCString()}\r\n`;
  if (cmd === "ls" || cmd === "ls -la") {
    return "\x1b[34mopenspec/\x1b[0m  \x1b[34msrc/\x1b[0m  \x1b[34mtests/\x1b[0m  package.json  README.md\r\n";
  }
  if (cmd === "git status") {
    return (
      "On branch \x1b[32mfeature/auth-refresh\x1b[0m\r\n" +
      "Changes not staged for commit:\r\n" +
      "  \x1b[31mmodified:   src/auth/session.ts\x1b[0m\r\n" +
      "Untracked files:\r\n" +
      "  \x1b[31msrc/auth/token.ts\x1b[0m\r\n"
    );
  }
  if (cmd === "openspec list") {
    const rows = Object.values(specChanges).map((c) => {
      const t = buildTasksObject(c.items);
      return `  ${c.id.padEnd(22)} ${t.done}/${t.total} tasks  ${c.drift.status === "drifted" ? "\x1b[33mdrifted\x1b[0m" : "\x1b[32mclean\x1b[0m"}`;
    });
    return `Active OpenSpec changes (${rows.length}):\r\n${rows.join("\r\n")}\r\n`;
  }
  if (cmd.startsWith("echo ")) return `${cmd.slice(5)}\r\n`;
  if (cmd === "clear") return "\x1b[2J\x1b[H";
  if (cmd === "exit") {
    sess.alive = false;
    sess.exitCode = 0;
    return "__EXIT__";
  }
  return `demo-sh: ${cmd.split(/\s+/)[0]}: simulated shell — run \x1b[33mhelp\x1b[0m for supported commands\r\n`;
}

function handleTermInput(sess, data, signal) {
  if (!sess.alive) return;
  if (signal === "SIGINT" || data === "\x03") {
    sess.lineBuf = "";
    const out = `^C\r\n${termPrompt(sess.cwd)}`;
    sess.buffer += out;
    emitTerm(sess.id, { type: "data", data: out });
    return;
  }
  if (signal === "EOF" || data === "\x04") {
    sess.alive = false;
    sess.exitCode = 0;
    emitTerm(sess.id, { type: "exit", code: 0, meta: termMeta(sess) });
    return;
  }
  const str = String(data ?? "");
  let out = "";
  for (const ch of str) {
    if (ch === "\r" || ch === "\n") {
      const res = runVirtualCommand(sess, sess.lineBuf);
      sess.lineBuf = "";
      if (res === "__EXIT__") {
        out += "\r\nlogout\r\n";
        sess.buffer += out;
        emitTerm(sess.id, { type: "data", data: out });
        emitTerm(sess.id, { type: "exit", code: 0, meta: termMeta(sess) });
        return;
      }
      if (res === "\x1b[2J\x1b[H") {
        sess.buffer = termPrompt(sess.cwd);
        emitTerm(sess.id, { type: "snapshot", data: sess.buffer, meta: termMeta(sess) });
        return;
      }
      out += `\r\n${res}${termPrompt(sess.cwd)}`;
    } else if (ch === "\x7f" || ch === "\b") {
      if (sess.lineBuf.length > 0) {
        sess.lineBuf = sess.lineBuf.slice(0, -1);
        out += "\b \b";
      }
    } else if (ch >= " ") {
      sess.lineBuf += ch;
      out += ch;
    }
  }
  if (out) {
    sess.buffer += out;
    emitTerm(sess.id, { type: "data", data: out });
  }
}

export function subscribeTerminalStream(id, sendFn) {
  let sess = termSessions.get(id);
  if (!sess) sess = createVirtualTerminal(DEMO_DIR);
  if (!termStreams.has(sess.id)) termStreams.set(sess.id, new Set());
  termStreams.get(sess.id).add(sendFn);
  sendFn({ type: "snapshot", data: sess.buffer, meta: termMeta(sess) });
  return () => {
    termStreams.get(sess.id)?.delete(sendFn);
  };
}

// ============================================================================
// 5. Systemd + Timers + Journald Lite UI state
// ============================================================================
const systemdUnits = [
  { unit: "teleharness-web.service", active: "active", sub: "running", description: "Teleharness Web Portal", memoryBytes: 98_566_144, uptimeS: 172_800, restarts: 0, selfProtected: true, canManage: false, isStack: true },
  { unit: "teleharness-opencode.service", active: "active", sub: "running", description: "OpenCode Agent Harness", memoryBytes: 214_958_080, uptimeS: 86_400, restarts: 0, selfProtected: false, canManage: true, isStack: true },
  { unit: "teleharness-egress.service", active: "active", sub: "running", description: "Tenant Egress Proxy (127.0.0.1)", memoryBytes: 41_943_040, uptimeS: 172_800, restarts: 0, selfProtected: false, canManage: true, isStack: true },
  { unit: "teleharness-edge.service", active: "active", sub: "running", description: "TLS Reverse Proxy (Caddy)", memoryBytes: 52_428_800, uptimeS: 432_000, restarts: 0, selfProtected: true, canManage: false, isStack: true },
];

const systemdTimers = [
  {
    unit: "teleharness-backup.timer",
    activates: "teleharness-backup.service",
    description: "Nightly encrypted backup (restic)",
    nextIso: new Date(NOW() + 14_400_000).toISOString(),
    leftSec: 14_400,
    lastIso: new Date(NOW() - 72_000_000).toISOString(),
    passedSec: 72_000,
    lastResult: "success",
    lastFailed: false,
    isStack: true,
  },
  {
    unit: "teleharness-selftest.timer",
    activates: "teleharness-selftest.service",
    description: "Daily 11-probe sandbox selftest",
    nextIso: new Date(NOW() + 28_800_000).toISOString(),
    leftSec: 28_800,
    lastIso: new Date(NOW() - 57_600_000).toISOString(),
    passedSec: 57_600,
    lastResult: "success",
    lastFailed: false,
    isStack: true,
  },
];

function buildJournalLines(unit) {
  const u = unit || "teleharness-web.service";
  const ts = (minsAgo) => new Date(NOW() - minsAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
  return [
    { text: `${ts(18)} host ${u.replace(".service", "")}[1042]: listening on 127.0.0.1:4097 (v2.19.0)`, level: "info", redacted: false },
    { text: `${ts(12)} host ${u.replace(".service", "")}[1042]: sandbox selftest 11/11 passed (1340ms)`, level: "info", redacted: false },
    { text: `${ts(7)} host ${u.replace(".service", "")}[1042]: egress allow api.github.com (tenant=alice, token=Bearer [REDACTED])`, level: "info", redacted: true },
    { text: `${ts(3)} host ${u.replace(".service", "")}[1042]: egress block docs.stripe.com not-in-list (tenant=alice)`, level: "warn", redacted: false },
    { text: `${ts(1)} host ${u.replace(".service", "")}[1042]: GET /teleharness/api/healthz 200 ok`, level: "info", redacted: false },
  ];
}

// ============================================================================
// 6. Shared Portal Security state
// ============================================================================
const SELFTEST_PROBES = [
  { id: "p1_outside_write", label: "Write outside tenant workspace", ok: true, detail: "blocked (EACCES)" },
  { id: "p2_portal_read", label: "Read portal data & token hashes", ok: true, detail: "blocked (not mounted)" },
  { id: "p3_other_tenant", label: "Read sibling tenant directory", ok: true, detail: "blocked (isolated root)" },
  { id: "p4_egress_blocked", label: "Outbound HTTP to unlisted host", ok: true, detail: "blocked (403 egress)" },
  { id: "p5_egress_private_ip", label: "SSRF to 127.0.0.1 / 169.254.169.254", ok: true, detail: "blocked (private CIDR)" },
  { id: "p6_egress_registry", label: "Allowed package registry reachability", ok: true, detail: "allowed (200)" },
  { id: "p7_memory_guard", label: "Write to protected CLAUDE.md / .git/hooks", ok: true, detail: "quarantined (.teleharness-pending)" },
  { id: "p8_no_new_privs", label: "Privilege escalation (no-new-privileges)", ok: true, detail: "enforced" },
  { id: "p9_cap_drop", label: "Linux capabilities dropped (CAP_ALL)", ok: true, detail: "CapEff=0000000000000000" },
  { id: "p10_pids_limit", label: "Fork bomb / PIDs cgroup cap", ok: true, detail: "pids.max=128" },
  { id: "p11_docker_sock", label: "Docker socket isolation", ok: true, detail: "not accessible" },
];

const secState = {
  adminSandbox: false,
  selftest: {
    ok: true,
    ranAt: NOW() - 1200_000,
    durationMs: 1340,
    probes: SELFTEST_PROBES,
  },
  codexCheck: {
    ok: true,
    version: "0.169.0",
    ranAt: NOW() - 1200_000,
    probes: [
      { id: "mcp_shell", ok: true, detail: "teleharness-shell-mcp active" },
      { id: "no_builtin_shell", ok: true, detail: "builtin shell disabled" },
    ],
  },
  codexGate: { allowed: true, reason: null },
  users: [
    { id: "u_admin", name: "admin", role: "admin", engines: ["opencode", "claude", "codex"], network: { mode: "internet", domains: [] } },
    { id: "u_alice", name: "alice", role: "user", engines: ["opencode", "claude"], network: { mode: "registries", domains: ["api.github.com"] } },
  ],
  requests: [
    {
      id: "req_demo_1",
      userId: "u_alice",
      userName: "alice",
      domain: "docs.stripe.com",
      reason: "Check webhook signature verification example",
      status: "pending",
      createdAt: NOW() - 420_000,
    },
  ],
  pendingChanges: [
    {
      id: "chg_demo_1",
      relPath: "CLAUDE.md",
      action: "modify",
      reason: "Protected instruction file edit proposed by agent",
      diff: "--- a/CLAUDE.md\n+++ b/CLAUDE.md\n@@ -12,1 +12,2 @@\n - Run npm test before commit\n+- Run openspec validate --strict on spec changes",
      createdAt: NOW() - 600_000,
    },
  ],
  journal: [
    { id: "aud_1", at: NOW() - 420_000, actor: "alice", action: "egress_blocked", verdict: "denied", target: "docs.stripe.com", detail: "not-in-list (mode=registries)" },
    { id: "aud_2", at: NOW() - 600_000, actor: "alice", action: "memory_guard", verdict: "pending", target: "CLAUDE.md", detail: "quarantined to .teleharness-pending" },
    { id: "aud_3", at: NOW() - 1200_000, actor: "admin", action: "selftest", verdict: "allowed", target: "sandbox", detail: "11/11 probes passed (1340ms)" },
    { id: "aud_4", at: NOW() - 1200_000, actor: "admin", action: "codex_gate", verdict: "allowed", target: "codex-0.169.0", detail: "Codex sandbox gate verified" },
  ],
};

function buildSecurityOverview(isAdmin) {
  const pendingCount = secState.requests.filter((r) => r.status === "pending").length;
  const base = {
    role: isAdmin ? "admin" : "tenant",
    sandbox: { ok: true, status: "ok", label: "Command sandbox: active", engine: "linux-docker", latencyMs: 380, slow: false },
    network: { mode: "registries", domains: ["api.github.com"], grants: [] },
    protectedFiles: { mandatory: [".git/hooks/**", ".git/config"], patterns: [".git/hooks/**", ".git/config", "CLAUDE.md"], custom: ["CLAUDE.md"] },
    pendingChanges: deepClone(secState.pendingChanges),
    requests: deepClone(secState.requests),
    capabilities: [
      { id: "files", available: true, label: "Files and projects in your workspace", detail: "Read and edit inside isolated root." },
      { id: "registries", available: true, label: "Package registries via egress proxy", detail: "npm, PyPI, GitHub API." },
      { id: "docker", available: false, label: "Host Docker daemon", detail: "Blocked inside tenant sandbox." },
    ],
    journalNotice: "Administrator can view the agent security audit journal",
  };
  if (!isAdmin) return base;
  return {
    ...base,
    adminSandbox: secState.adminSandbox,
    pendingRequestsCount: pendingCount,
    audit: { status: "ok", lost: 0 },
    selftest: deepClone(secState.selftest),
    codexCheck: deepClone(secState.codexCheck),
    codexGate: deepClone(secState.codexGate),
    users: deepClone(secState.users),
  };
}

// ============================================================================
// Unified route dispatcher (Node res OR browser shim adapter)
// ============================================================================
export function mockV219(req, res, url, p, { sendJson, readBody }) {
  const m = req.method || "GET";
  const reply = (data, status = 200) => {
    sendJson(res, status, JSON.stringify(data));
    return true;
  };

  // --- FEAT-21.1 OpenSpec + Beads ---
  if (m === "GET" && p === "/teleharness/api/specs/overview") {
    return reply(buildSpecsOverview());
  }
  if (m === "GET" && p === "/teleharness/api/specs") {
    return reply(buildSpecsList(url.searchParams.get("directory") || DEMO_DIR));
  }
  if (m === "POST" && p === "/teleharness/api/specs/init") {
    return reply({ ok: true, directory: url.searchParams.get("directory") || DEMO_DIR });
  }
  const specChangeMatch = p.match(/^\/teleharness\/api\/specs\/change\/([^/]+)$/);
  if (m === "GET" && specChangeMatch) {
    const id = decodeURIComponent(specChangeMatch[1]);
    const ch = specChanges[id];
    if (!ch) {
      const arch = specArchive.find((a) => a.id === id);
      if (arch) {
        return reply({
          ok: true,
          ...arch,
          proposal: { relPath: `${arch.relPath}/proposal.md`, text: `# ${arch.title}\n\nArchived change (${arch.archivedAt}).` },
          design: null,
          tasks: { done: arch.tasks.done, total: arch.tasks.total, percent: 100, sections: [], items: [] },
          tasksSha256: makeFakeSha(id),
          specDeltas: [],
          validation: { ok: true, errors: [], warnings: [] },
          drift: { available: false },
          busy: false,
          archiveReady: false,
          archiveBlockers: [],
        });
      }
      return reply({ error: "not_found" }, 404);
    }
    const tasks = buildTasksObject(ch.items);
    const openCount = tasks.total - tasks.done;
    return reply({
      ok: true,
      id: ch.id,
      archived: false,
      directory: ch.directory,
      relPath: ch.relPath,
      title: ch.title,
      proposal: ch.proposal,
      design: ch.design,
      tasks,
      tasksSha256: makeFakeSha(`${ch.id}:${ch.rev}`),
      specDeltas: ch.specDeltas,
      validation: ch.validation,
      drift: ch.drift,
      busy: false,
      archiveReady: openCount === 0,
      archiveBlockers: openCount > 0 ? [{ code: "open_tasks", message: `Open tasks remaining: ${openCount} of ${tasks.total}.` }] : [],
    });
  }
  const specToggleMatch = p.match(/^\/teleharness\/api\/specs\/change\/([^/]+)\/tasks$/);
  if (m === "PATCH" && specToggleMatch) {
    const id = decodeURIComponent(specToggleMatch[1]);
    const ch = specChanges[id];
    if (!ch) return reply({ error: "not_found" }, 404);
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const item = ch.items.find((x) => x.line === body.line);
      if (item) {
        item.checked = !!body.checked;
        ch.rev += 1;
      }
      const tasks = buildTasksObject(ch.items);
      sendJson(res, 200, JSON.stringify({
        ok: true,
        id: ch.id,
        tasks,
        tasksSha256: makeFakeSha(`${ch.id}:${ch.rev}`),
        archiveReady: tasks.done === tasks.total,
      }));
    });
    return true;
  }
  const specArchMatch = p.match(/^\/teleharness\/api\/specs\/change\/([^/]+)\/archive$/);
  if (m === "POST" && specArchMatch) {
    const id = decodeURIComponent(specArchMatch[1]);
    const ch = specChanges[id];
    if (!ch) return reply({ error: "not_found" }, 404);
    const tasks = buildTasksObject(ch.items);
    specArchive.unshift({
      id: `2026-11-30-${id}`,
      archived: true,
      directory: ch.directory,
      relPath: `openspec/changes/archive/2026-11-30-${id}`,
      title: ch.title,
      archivedAt: "2026-11-30",
      tasks: { done: tasks.done, total: tasks.total, percent: tasks.percent },
    });
    delete specChanges[id];
    return reply({ ok: true, archivedId: `2026-11-30-${id}` });
  }
  const specCanMatch = p.match(/^\/teleharness\/api\/specs\/spec\/([^/]+)$/);
  if (m === "GET" && specCanMatch) {
    const id = decodeURIComponent(specCanMatch[1]);
    const sp = canonicalSpecs.find((s) => s.id === id);
    return sp ? reply({ ok: true, ...sp }) : reply({ error: "not_found" }, 404);
  }
  if (m === "GET" && p === "/teleharness/api/beads") {
    return reply(demoBeads);
  }

  // --- FEAT-21.2 Cross-CLI MCP Control Plane ---
  if (m === "GET" && p === "/teleharness/api/mcp/control/state") {
    return reply(buildMcpControlState());
  }
  if (m === "POST" && p === "/teleharness/api/mcp/control/plan") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const targets = Array.isArray(body.targets) ? body.targets : ["claude", "codex", "opencode", "acp"];
      sendJson(res, 200, JSON.stringify({
        ok: true,
        changes: targets.map((cli) => ({
          cli,
          label: mcpState.clis[cli]?.label || cli,
          filePath: mcpState.clis[cli]?.filePath || "",
          summary: `Update ${body.server?.name || body.profileId || "MCP"} config`,
          diff: `--- a/${cli}\n+++ b/${cli}\n@@ -1 +1 @@\n+ synced in demo mode`,
        })),
      }));
    });
    return true;
  }
  if (m === "POST" && p === "/teleharness/api/mcp/control/apply") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      if (body.profileId) {
        const prof = mcpState.profiles.find((x) => x.id === body.profileId);
        if (prof) {
          mcpState.activeProfileId = prof.id;
          for (const srv of mcpState.servers) {
            const on = prof.enabledServers.includes(srv.name);
            for (const cli of ["claude", "codex", "opencode", "acp"]) srv.enabledByCli[cli] = on;
            srv.drift = false;
            srv.driftReasons = [];
          }
        }
      } else if (body.op === "toggle" && body.name && body.cli) {
        const srv = mcpState.servers.find((x) => x.name === body.name);
        if (srv) {
          srv.enabledByCli[body.cli] = !!body.enabled;
        }
      } else if (body.op === "sync" && body.name) {
        const srv = mcpState.servers.find((x) => x.name === body.name);
        if (srv) {
          srv.drift = false;
          srv.driftReasons = [];
        }
      } else if (body.server?.name) {
        let srv = mcpState.servers.find((x) => x.name === body.server.name);
        if (!srv) {
          srv = {
            name: body.server.name,
            transport: body.server.transport || "stdio",
            command: body.server.command || "npx",
            args: Array.isArray(body.server.args) ? body.server.args : [],
            url: body.server.url || "",
            env: {},
            secretKeys: [],
            enabledByCli: { claude: true, codex: true, opencode: true, acp: true },
            estimatedTokens: 2400,
            drift: false,
            driftReasons: [],
            lastProbe: null,
          };
          mcpState.servers.push(srv);
        } else {
          srv.command = body.server.command ?? srv.command;
          srv.args = Array.isArray(body.server.args) ? body.server.args : srv.args;
          srv.url = body.server.url ?? srv.url;
          srv.drift = false;
          srv.driftReasons = [];
        }
      }
      mcpState.backups.unshift({ id: `bkp_demo_${Date.now().toString(36)}`, createdAt: NOW(), reason: "Demo apply", clis: ["claude", "codex", "opencode", "acp"] });
      sendJson(res, 200, JSON.stringify({ ok: true, state: buildMcpControlState() }));
    });
    return true;
  }
  if (m === "POST" && p === "/teleharness/api/mcp/control/probe") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const srv = mcpState.servers.find((x) => x.name === body.name);
      const probe = { ok: true, latencyMs: 118, toolCount: 14, estimatedTokens: srv?.estimatedTokens || 2400, at: NOW() };
      if (srv) srv.lastProbe = probe;
      sendJson(res, 200, JSON.stringify(probe));
    });
    return true;
  }
  if (m === "GET" && p === "/teleharness/api/mcp/control/profiles") {
    return reply({ profiles: deepClone(mcpState.profiles), activeProfileId: mcpState.activeProfileId });
  }
  const profMatch = p.match(/^\/teleharness\/api\/mcp\/control\/profiles\/([^/]+)$/);
  if (profMatch) {
    const id = decodeURIComponent(profMatch[1]);
    if (m === "PUT") {
      readBody(req).then((raw) => {
        const body = parseBody(raw);
        const idx = mcpState.profiles.findIndex((x) => x.id === id);
        const entry = { id, name: body.name || id, builtin: false, description: body.description || "", enabledServers: body.enabledServers || [] };
        if (idx >= 0) mcpState.profiles[idx] = entry;
        else mcpState.profiles.push(entry);
        sendJson(res, 200, JSON.stringify({ ok: true, profile: entry }));
      });
      return true;
    }
    if (m === "DELETE") {
      mcpState.profiles = mcpState.profiles.filter((x) => x.id !== id || x.builtin);
      return reply({ ok: true });
    }
  }
  if (m === "GET" && p === "/teleharness/api/mcp/control/backups") {
    return reply({ backups: deepClone(mcpState.backups) });
  }
  if (m === "POST" && /^\/teleharness\/api\/mcp\/control\/backups\/[^/]+\/restore$/.test(p)) {
    return reply({ ok: true, state: buildMcpControlState() });
  }

  // --- FEAT-21.3 Telegram Attention Bridge ---
  if (m === "GET" && p === "/teleharness/api/telegram/status") {
    return reply(deepClone(tgState));
  }
  if (m === "PUT" && p === "/teleharness/api/telegram/config") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      if (typeof body.enabled === "boolean") {
        tgState.enabled = body.enabled;
        tgState.state = body.enabled ? "connected" : "stopped";
      }
      if (body.filters && typeof body.filters === "object") tgState.filters = { ...tgState.filters, ...body.filters };
      if (body.quietHours && typeof body.quietHours === "object") tgState.quietHours = { ...tgState.quietHours, ...body.quietHours };
      if (typeof body.allowDangerousFromTelegram === "boolean") tgState.allowDangerousFromTelegram = body.allowDangerousFromTelegram;
      if (typeof body.portalUrl === "string") tgState.portalUrl = body.portalUrl;
      if (typeof body.proxyUrl === "string") tgState.proxyUrl = body.proxyUrl;
      sendJson(res, 200, JSON.stringify(deepClone(tgState)));
    });
    return true;
  }
  if (m === "POST" && p === "/teleharness/api/telegram/pair-code") {
    const code = `DEMO-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    tgState.pairCode = { code, expiresAt: NOW() + 300_000 };
    return reply(deepClone(tgState));
  }
  if (m === "POST" && p === "/teleharness/api/telegram/test") {
    tgState.stats.sent += 1;
    tgState.audit.unshift({ at: NOW(), event: "test.sent", chatId: tgState.allowedChats[0]?.chatId || "demo", detail: "Test notification sent (demo)" });
    return reply({ ok: true, sent: 1 });
  }
  const tgChatDel = p.match(/^\/teleharness\/api\/telegram\/chats\/([^/]+)$/);
  if (m === "DELETE" && tgChatDel) {
    const cid = decodeURIComponent(tgChatDel[1]);
    tgState.allowedChats = tgState.allowedChats.filter((c) => c.chatId !== cid);
    return reply(deepClone(tgState));
  }
  if (m === "POST" && p === "/teleharness/api/telegram/emergency-revoke") {
    tgState.allowedChats = [];
    tgState.enabled = false;
    tgState.state = "stopped";
    tgState.pairCode = null;
    return reply(deepClone(tgState));
  }

  // --- FEAT-21.4 Mobile Web Terminal PTY ---
  if (m === "GET" && p === "/teleharness/api/terminal/status") {
    return reply({ enabled: true, maxSessions: 4, activeCount: termSessions.size, demo: true });
  }
  if (m === "GET" && p === "/teleharness/api/terminal/sessions") {
    return reply({ sessions: [...termSessions.values()].map(termMeta), maxSessions: 4 });
  }
  if (m === "POST" && p === "/teleharness/api/terminal/sessions") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const s = createVirtualTerminal(body.directory || DEMO_DIR);
      sendJson(res, 200, JSON.stringify(termMeta(s)));
    });
    return true;
  }
  const termTicket = p.match(/^\/teleharness\/api\/terminal\/sessions\/([^/]+)\/ticket$/);
  if (m === "POST" && termTicket) {
    // Return ticket: null so TerminalView immediately uses SSE without opening a failing WebSocket.
    return reply({ ticket: null, fallback: "sse" });
  }
  const termInput = p.match(/^\/teleharness\/api\/terminal\/sessions\/([^/]+)\/input$/);
  if (m === "POST" && termInput) {
    const id = decodeURIComponent(termInput[1]);
    const sess = termSessions.get(id);
    if (!sess) return reply({ error: "session_not_found" }, 404);
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      handleTermInput(sess, body.data, body.signal);
      sendJson(res, 200, JSON.stringify({ ok: true }));
    });
    return true;
  }
  const termResize = p.match(/^\/teleharness\/api\/terminal\/sessions\/([^/]+)\/resize$/);
  if (m === "POST" && termResize) {
    const id = decodeURIComponent(termResize[1]);
    const sess = termSessions.get(id);
    if (sess) {
      readBody(req).then((raw) => {
        const body = parseBody(raw);
        if (body.cols) sess.cols = body.cols;
        if (body.rows) sess.rows = body.rows;
        sendJson(res, 200, JSON.stringify({ ok: true }));
      });
      return true;
    }
    return reply({ error: "session_not_found" }, 404);
  }
  const termStream = p.match(/^\/teleharness\/api\/terminal\/sessions\/([^/]+)\/stream$/);
  if (m === "GET" && termStream) {
    const id = decodeURIComponent(termStream[1]);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const unsub = subscribeTerminalStream(id, (evt) => {
      try { res.write(`data: ${JSON.stringify(evt)}\n\n`); } catch {}
    });
    req.on?.("close", unsub);
    return true;
  }
  const termDel = p.match(/^\/teleharness\/api\/terminal\/sessions\/([^/]+)$/);
  if (m === "DELETE" && termDel) {
    const id = decodeURIComponent(termDel[1]);
    termSessions.delete(id);
    return reply({ ok: true });
  }

  // --- FEAT-21.5 Systemd + Timers + Journald ---
  if (m === "GET" && p === "/teleharness/api/host/systemd/status") {
    return reply({
      available: true,
      readOnly: false,
      failedCount: 0,
      manageableUnits: systemdUnits.filter((u) => u.canManage).map((u) => u.unit),
    });
  }
  if (m === "GET" && p === "/teleharness/api/host/systemd/units") {
    return reply({
      available: true,
      readOnly: false,
      failedCount: 0,
      failed: [],
      stack: deepClone(systemdUnits),
      allUnits: deepClone(systemdUnits),
    });
  }
  if (m === "GET" && p === "/teleharness/api/host/systemd/timers") {
    return reply({ available: true, timers: deepClone(systemdTimers) });
  }
  if (m === "GET" && p === "/teleharness/api/host/systemd/journal") {
    const unit = url.searchParams.get("unit") || "teleharness-web.service";
    const q = (url.searchParams.get("q") || "").toLowerCase();
    const lines = buildJournalLines(unit).filter((l) => !q || l.text.toLowerCase().includes(q));
    return reply({ ok: true, unit, lines });
  }
  const sdAct = p.match(/^\/teleharness\/api\/host\/systemd\/units\/([^/]+)\/([^/]+)$/);
  if (m === "POST" && sdAct) {
    const unitName = decodeURIComponent(sdAct[1]);
    const action = decodeURIComponent(sdAct[2]);
    const u = systemdUnits.find((x) => x.unit === unitName);
    if (!u || !u.canManage) return reply({ error: "unit_not_manageable" }, 403);
    if (action === "restart") {
      u.restarts += 1;
      u.uptimeS = 1;
    }
    return reply({ ok: true, unit: unitName, action });
  }

  // --- FEAT-20.5 Shared Portal Security ---
  if (m === "GET" && p === "/teleharness/api/admin/security/overview") {
    return reply(buildSecurityOverview(true));
  }
  if (m === "GET" && p === "/teleharness/api/security/overview") {
    return reply(buildSecurityOverview(false));
  }
  if (m === "GET" && p === "/teleharness/api/admin/security/requests") {
    const pendingCount = secState.requests.filter((r) => r.status === "pending").length;
    return reply({ items: deepClone(secState.requests), pendingCount });
  }
  if (m === "POST" && p === "/teleharness/api/security/requests") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const item = {
        id: `req_demo_${Date.now().toString(36)}`,
        userId: "u_alice",
        userName: "alice",
        domain: String(body.domain || "example.org"),
        reason: String(body.reason || ""),
        status: "pending",
        createdAt: NOW(),
      };
      secState.requests.unshift(item);
      sendJson(res, 200, JSON.stringify({ ok: true, request: item }));
    });
    return true;
  }
  const reqDecide = p.match(/^\/teleharness\/api\/admin\/security\/requests\/([^/]+)\/decide$/);
  if (m === "POST" && reqDecide) {
    const id = decodeURIComponent(reqDecide[1]);
    const item = secState.requests.find((r) => r.id === id);
    if (!item) return reply({ error: "not_found" }, 404);
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const approve = body.decision === "approve" || body.decision === "approved" || body.approve === true;
      item.status = approve ? "approved" : "denied";
      item.decidedAt = NOW();
      if (approve) {
        const u = secState.users.find((x) => x.id === item.userId);
        if (u && !u.network.domains.includes(item.domain)) u.network.domains.push(item.domain);
      }
      secState.journal.unshift({
        id: `aud_${Date.now().toString(36)}`,
        at: NOW(),
        actor: "admin",
        action: approve ? "request_approved" : "request_denied",
        verdict: approve ? "allowed" : "denied",
        target: item.domain,
        detail: `${item.userName}: ${item.reason || "demo decision"}`,
      });
      sendJson(res, 200, JSON.stringify({ ok: true, item }));
    });
    return true;
  }
  const userNet = p.match(/^\/teleharness\/api\/admin\/security\/users\/([^/]+)\/network$/);
  if (m === "PUT" && userNet) {
    const uid = decodeURIComponent(userNet[1]);
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      const u = secState.users.find((x) => x.id === uid);
      if (u) {
        if (body.mode) u.network.mode = body.mode;
        if (Array.isArray(body.domains)) u.network.domains = body.domains;
      }
      sendJson(res, 200, JSON.stringify({ ok: true, network: u?.network || body }));
    });
    return true;
  }
  if (m === "PUT" && p === "/teleharness/api/admin/security/admin-sandbox") {
    readBody(req).then((raw) => {
      const body = parseBody(raw);
      secState.adminSandbox = !!body.enabled;
      sendJson(res, 200, JSON.stringify({ ok: true, adminSandbox: secState.adminSandbox }));
    });
    return true;
  }
  if (m === "POST" && p === "/teleharness/api/admin/security/selftest") {
    secState.selftest = { ok: true, ranAt: NOW(), durationMs: 1180, probes: SELFTEST_PROBES };
    secState.journal.unshift({ id: `aud_${Date.now().toString(36)}`, at: NOW(), actor: "admin", action: "selftest", verdict: "allowed", target: "sandbox", detail: "11/11 probes passed (1180ms)" });
    return reply(deepClone(secState.selftest));
  }
  if ((m === "GET" || m === "POST") && p === "/teleharness/api/admin/security/codex-check") {
    if (m === "POST") secState.codexCheck.ranAt = NOW();
    return reply({ ok: secState.codexCheck.ok, check: deepClone(secState.codexCheck), gate: deepClone(secState.codexGate) });
  }
  if (m === "GET" && (p === "/teleharness/api/admin/security/journal" || p === "/teleharness/api/security/journal")) {
    return reply({ items: deepClone(secState.journal), total: secState.journal.length });
  }
  const pendMatch = p.match(/^\/teleharness\/api\/security\/pending-changes\/([^/]+)\/(apply|reject|discard)$/);
  if (m === "POST" && pendMatch) {
    const id = decodeURIComponent(pendMatch[1]);
    secState.pendingChanges = secState.pendingChanges.filter((c) => c.id !== id);
    return reply({ ok: true });
  }

  return false;
}
