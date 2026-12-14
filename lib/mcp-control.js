// FEAT-21.2: Cross-CLI MCP Control Plane — ядро управления MCP поверх Claude Code, Codex, OpenCode и ACP.
// Единый каталог и детектор дрейфа, профили Working Sets, оценка бюджета токенов, write-only секреты,
// транзакционный синк с sha256-блокировкой, бэкапами 0600 и автооткатом, Live Health (initialize + tools/list).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { patchAcp, readAcp } from "./mcp-adapters/acp.js";
import { patchClaude, readClaude } from "./mcp-adapters/claude.js";
import { patchCodex, readCodex } from "./mcp-adapters/codex.js";
import {
  diffServerItems,
  diffServerReasons,
  isEnvRef,
  isSecretKey,
  maskServerForClient,
  normalizeServer,
  resolveKvForWrite,
  scrubSecretsFromText,
  serverCompareSignature,
  sha256Text,
  writeFileAtomic,
} from "./mcp-adapters/common.js";
import { patchOpencode, readOpencode } from "./mcp-adapters/opencode.js";
import { isInternalIp } from "./security/network-policy.js";

export const CLI_ORDER = Object.freeze(["claude", "codex", "opencode", "acp"]);
export const CLI_LABELS = Object.freeze({
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  acp: "ACP (портал)",
});

export const TOKEN_WARN_THRESHOLD = 15000;
export const TOKEN_DANGER_THRESHOLD = 30000;
export const MIN_TOKEN_WARN_THRESHOLD = 1000;
export const MAX_TOKEN_WARN_THRESHOLD = 500000;
export const DEFAULT_TOKENS_PER_MCP = 1600;
export const MAX_BACKUPS = 10;
export const PROBE_TIMEOUT_MS = 8000;
export const PROBE_KILL_GRACE_MS = 2000;

const ADAPTERS = {
  claude: { read: readClaude, patch: patchClaude, ext: "json" },
  codex: { read: readCodex, patch: patchCodex, ext: "toml" },
  opencode: { read: readOpencode, patch: patchOpencode, ext: "json" },
  acp: { read: readAcp, patch: patchAcp, ext: "json" },
};

const VALID_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidServerName(name) {
  return typeof name === "string" && VALID_ID_RE.test(name.trim());
}

export function isValidBackupId(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/.test(id) && !id.includes("..");
}

export function resolveAdapterPaths(opts = {}) {
  const home = opts.home || process.env.TELEHARNESS_HOME || process.env.HOME || "";
  const dataDir = opts.dataDir || path.join(process.cwd(), "data");
  const claudeFile = opts.claudeFile
    || process.env.TELEHARNESS_MCP_CLAUDE_FILE
    || (home ? path.join(home, ".claude.json") : "");
  const codexFile = opts.codexFile
    || process.env.TELEHARNESS_MCP_CODEX_FILE
    || (home ? path.join(home, ".codex", "config.toml") : "");
  const opencodeFile = opts.opencodeFile
    || process.env.TELEHARNESS_MCP_OPENCODE_FILE
    || process.env.TELEHARNESS_OC_CONFIG_FILE
    || (home ? path.join(home, ".config", "opencode", "opencode.json") : "");
  const acpFile = opts.acpFile
    || process.env.TELEHARNESS_MCP_ACP_FILE
    || opts.claudeMcpConfig
    || process.env.TELEHARNESS_CLAUDE_MCP_CONFIG
    || path.join(dataDir, "acp-mcp.json");
  return {
    dataDir,
    files: {
      claude: claudeFile,
      codex: codexFile,
      opencode: opencodeFile,
      acp: acpFile,
    },
  };
}

function profilesPath(dataDir) {
  return path.join(dataDir, "mcp-profiles.json");
}

function probeCachePath(dataDir) {
  return path.join(dataDir, "mcp-probe-cache.json");
}

function backupsRoot(dataDir) {
  return path.join(dataDir, "mcp-backups");
}

function settingsPath(dataDir) {
  return path.join(dataDir, "mcp-control-settings.json");
}

function fmtThresholdK(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return "0k";
  return num % 1000 === 0 ? `${num / 1000}k` : `${(num / 1000).toFixed(1)}k`;
}

function isValidWarnThreshold(v) {
  return typeof v === "number" && Number.isInteger(v) && v >= MIN_TOKEN_WARN_THRESHOLD && v <= MAX_TOKEN_WARN_THRESHOLD;
}

export function getTokenBudgetSettings(opts = {}) {
  const { dataDir } = resolveAdapterPaths(opts);
  const doc = readJsonSafe(settingsPath(dataDir), null);
  const raw = doc && typeof doc === "object" && !Array.isArray(doc) ? doc.warnThreshold : null;
  const warnThreshold = isValidWarnThreshold(raw) ? raw : TOKEN_WARN_THRESHOLD;
  return {
    warnThreshold,
    dangerThreshold: warnThreshold * 2,
    defaultWarnThreshold: TOKEN_WARN_THRESHOLD,
    defaultDangerThreshold: TOKEN_DANGER_THRESHOLD,
    minWarnThreshold: MIN_TOKEN_WARN_THRESHOLD,
    maxWarnThreshold: MAX_TOKEN_WARN_THRESHOLD,
    isDefault: warnThreshold === TOKEN_WARN_THRESHOLD,
  };
}

export function saveTokenBudgetSettings(opts = {}, input = {}) {
  const { dataDir } = resolveAdapterPaths(opts);
  const reset = input?.reset === true || input?.warnThreshold === null;
  let stored = null;
  if (!reset) {
    const raw = input?.warnThreshold;
    if (!isValidWarnThreshold(raw)) {
      return {
        ok: false,
        status: 422,
        error: `Порог предупреждения должен быть целым числом от ${MIN_TOKEN_WARN_THRESHOLD} до ${MAX_TOKEN_WARN_THRESHOLD}.`,
      };
    }
    stored = raw === TOKEN_WARN_THRESHOLD ? null : raw;
  }
  writeFileAtomic(
    settingsPath(dataDir),
    JSON.stringify({ warnThreshold: stored, updatedAt: new Date().toISOString() }, null, 2) + "\n",
    { mode: 0o600 },
  );
  const budgetSettings = getTokenBudgetSettings(opts);
  const state = inspectAll(opts);
  return { ok: true, budgetSettings, tokenBudget: state.tokenBudget, state };
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function readProbeCache(dataDir) {
  const doc = readJsonSafe(probeCachePath(dataDir), {});
  return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
}

function writeProbeCache(dataDir, cache) {
  try {
    writeFileAtomic(probeCachePath(dataDir), JSON.stringify(cache, null, 2) + "\n", { mode: 0o600 });
  } catch {}
}

function readRawAdapters(files) {
  const out = {};
  for (const cli of CLI_ORDER) {
    out[cli] = ADAPTERS[cli].read(files[cli]);
  }
  return out;
}

function estimateServerTokens(name, probeEntry) {
  if (probeEntry && typeof probeEntry.estimatedTokens === "number" && probeEntry.estimatedTokens > 0) {
    return { tokens: probeEntry.estimatedTokens, source: "probe" };
  }
  // Консервативная оценка до первого live-probe (playwright ~4.5k, marketplace ~3.8k, прочие ~1.6k)
  const low = String(name || "").toLowerCase();
  if (low.includes("playwright") || low.includes("browser")) return { tokens: 4400, source: "estimate" };
  if (low.includes("marketplace")) return { tokens: 3800, source: "estimate" };
  if (low.includes("github") || low.includes("gitlab")) return { tokens: 3200, source: "estimate" };
  return { tokens: DEFAULT_TOKENS_PER_MCP, source: "estimate" };
}

export function computeTokenBudget(serverRows, { warnThreshold = TOKEN_WARN_THRESHOLD, dangerThreshold = warnThreshold * 2 } = {}) {
  let totalTokens = 0;
  let activeServerCount = 0;
  const breakdown = [];
  const byCli = {};
  for (const cli of CLI_ORDER) {
    byCli[cli] = { totalTokens: 0, activeServerCount: 0, level: "ok" };
  }
  for (const row of serverRows) {
    const isActive = row.activeCount > 0;
    if (row.perCli && typeof row.perCli === "object") {
      for (const cli of CLI_ORDER) {
        if (row.perCli[cli]?.enabled) {
          byCli[cli].activeServerCount++;
          byCli[cli].totalTokens += row.estimatedTokens;
        }
      }
    }
    if (!isActive) continue;
    activeServerCount++;
    totalTokens += row.estimatedTokens;
    breakdown.push({ name: row.name, tokens: row.estimatedTokens, source: row.estimatedSource });
  }
  for (const cli of CLI_ORDER) {
    const t = byCli[cli].totalTokens;
    byCli[cli].level = t >= dangerThreshold ? "danger" : t >= warnThreshold ? "warn" : "ok";
  }
  const level = totalTokens >= dangerThreshold ? "danger" : totalTokens >= warnThreshold ? "warn" : "ok";
  return {
    totalTokens,
    activeServerCount,
    warnThreshold,
    dangerThreshold,
    defaultWarnThreshold: TOKEN_WARN_THRESHOLD,
    isDefaultThreshold: warnThreshold === TOKEN_WARN_THRESHOLD,
    level,
    byCli,
    breakdown: breakdown.sort((a, b) => b.tokens - a.tokens),
  };
}

// Token Efficiency: materialise a per-chat filtered MCP JSON file for Claude CLI / ACP
// from a profile ID ("none" → disable all MCPs; named profile → subset of configured servers).
export function resolveChatMcpConfig(opts = {}, profileId = null, baseMcpConfig = null) {
  if (!profileId) return null;
  if (profileId === "none") return { mode: "none", file: null };
  if (!isValidServerName(profileId)) return null;
  const { dataDir, files } = resolveAdapterPaths(opts);
  const rawAdapters = readRawAdapters(files);
  const discovered = new Set();
  for (const cli of CLI_ORDER) {
    if (rawAdapters[cli].status === "ok") {
      for (const name of Object.keys(rawAdapters[cli].servers || {})) discovered.add(name);
    }
  }
  const profiles = listProfiles(opts, [...discovered].sort());
  const profile = profiles.find((p) => p.id === profileId);
  if (!profile) return null;
  const allow = new Set(Array.isArray(profile.enabledServers) ? profile.enabledServers : []);
  if (allow.size === 0) return { mode: "none", file: null };

  // Collect raw server configs: prefer baseMcpConfig / acp file, then claude file
  const rawServers = {};
  const candidates = [baseMcpConfig, files.acp, files.claude].filter(Boolean);
  for (const f of candidates) {
    const doc = readJsonSafe(f, null);
    const map = doc && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers) ? doc.mcpServers : null;
    if (!map) continue;
    for (const [name, cfg] of Object.entries(map)) {
      if (allow.has(name) && !Object.hasOwn(rawServers, name) && cfg && typeof cfg === "object") {
        rawServers[name] = cfg;
      }
    }
  }
  if (Object.keys(rawServers).length === 0) return { mode: "none", file: null };
  const scopedDir = path.join(dataDir, "mcp-scoped");
  const target = path.join(scopedDir, `${profileId}.json`);
  const payload = JSON.stringify({ mcpServers: rawServers }, null, 2) + "\n";
  try {
    const prev = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
    if (prev !== payload) writeFileAtomic(target, payload, { mode: 0o600 });
    return { mode: "file", file: target, servers: Object.keys(rawServers) };
  } catch {
    return null;
  }
}

function buildDefaultProfiles(allNames) {
  const minimal = allNames.filter((n) => /context7|docs|filesystem|git/i.test(n)).slice(0, 2);
  const webQa = allNames.filter((n) => /playwright|browser|devtools|context7|fetch/i.test(n));
  return [
    {
      id: "minimal",
      name: "Минимальный",
      builtin: true,
      description: "Минимальная нагрузка на контекст для длинных кодовых задач",
      enabledServers: minimal,
    },
    {
      id: "web-qa",
      name: "Веб + QA",
      builtin: true,
      description: "Браузерное тестирование и документация",
      enabledServers: webQa.length > 0 ? webQa : allNames.slice(0, 2),
    },
    {
      id: "full",
      name: "Полный",
      builtin: true,
      description: "Все настроенные MCP-серверы",
      enabledServers: [...allNames],
    },
  ];
}

export function listProfiles(opts = {}, discoveredNames = []) {
  const { dataDir } = resolveAdapterPaths(opts);
  const saved = readJsonSafe(profilesPath(dataDir), null);
  const custom = Array.isArray(saved?.profiles) ? saved.profiles : [];
  const builtins = buildDefaultProfiles(discoveredNames);
  const customMap = new Map(custom.map((p) => [p.id, p]));
  const merged = builtins.map((b) => (customMap.has(b.id) ? { ...b, ...customMap.get(b.id), builtin: true } : b));
  for (const p of custom) {
    if (!builtins.some((b) => b.id === p.id)) merged.push({ ...p, builtin: false });
  }
  return merged;
}

export function saveProfile(opts = {}, profile) {
  const { dataDir } = resolveAdapterPaths(opts);
  const id = String(profile?.id || "").trim();
  const name = String(profile?.name || "").trim();
  if (!isValidServerName(id)) {
    return { ok: false, status: 400, error: "Некорректный id профиля (латиница, цифры, -, _)" };
  }
  if (!name) {
    return { ok: false, status: 400, error: "Укажите название профиля" };
  }
  const enabledServers = Array.isArray(profile?.enabledServers)
    ? [...new Set(profile.enabledServers.map((s) => String(s).trim()).filter(Boolean))]
    : [];
  const saved = readJsonSafe(profilesPath(dataDir), { profiles: [] });
  const list = Array.isArray(saved?.profiles) ? saved.profiles.filter((p) => p.id !== id) : [];
  const next = {
    id,
    name: name.slice(0, 80),
    description: String(profile?.description || "").slice(0, 200),
    enabledServers,
    updatedAt: new Date().toISOString(),
  };
  list.push(next);
  writeFileAtomic(profilesPath(dataDir), JSON.stringify({ profiles: list }, null, 2) + "\n", { mode: 0o600 });
  return { ok: true, profile: next };
}

export function deleteProfile(opts = {}, id) {
  const { dataDir } = resolveAdapterPaths(opts);
  if (["minimal", "web-qa", "full"].includes(id)) {
    return { ok: false, status: 400, error: "Встроенный профиль нельзя удалить" };
  }
  const saved = readJsonSafe(profilesPath(dataDir), { profiles: [] });
  const before = Array.isArray(saved?.profiles) ? saved.profiles : [];
  const after = before.filter((p) => p.id !== id);
  if (after.length === before.length) {
    return { ok: false, status: 404, error: "Профиль не найден" };
  }
  writeFileAtomic(profilesPath(dataDir), JSON.stringify({ profiles: after }, null, 2) + "\n", { mode: 0o600 });
  return { ok: true, id };
}

function buildCatalogRows(rawAdapters, probeCache) {
  const allNamesSet = new Set();
  const okClis = [];
  for (const cli of CLI_ORDER) {
    if (rawAdapters[cli].status === "ok") {
      okClis.push(cli);
      for (const name of Object.keys(rawAdapters[cli].servers || {})) {
        allNamesSet.add(name);
      }
    }
  }
  const allNames = [...allNamesSet].sort((a, b) => a.localeCompare(b));
  const rows = [];

  for (const name of allNames) {
    const perCli = {};
    const presentClis = [];
    let activeCount = 0;
    let firstPresent = null;
    for (const cli of CLI_ORDER) {
      const adapter = rawAdapters[cli];
      const srv = adapter.status === "ok" ? adapter.servers[name] || null : null;
      if (srv) {
        presentClis.push(cli);
        if (!firstPresent) firstPresent = { cli, srv };
        if (srv.enabled) activeCount++;
      }
      perCli[cli] = srv
        ? { present: true, enabled: srv.enabled, config: maskServerForClient(srv) }
        : { present: false, enabled: false, config: null };
    }

    // Детектор дрейфа среди реально существующих (status === "ok") CLI-конфигов
    const driftReasons = [];
    const driftItems = [];
    if (okClis.length > 1) {
      const missingClis = okClis.filter((cli) => !rawAdapters[cli].servers[name]);
      if (missingClis.length > 0 && presentClis.length > 0) {
        driftReasons.push(`Отсутствует в: ${missingClis.map((c) => CLI_LABELS[c]).join(", ")}`);
        driftItems.push({ kind: "missing", clis: missingClis });
      }
      if (presentClis.length > 1 && firstPresent) {
        const refSig = serverCompareSignature(firstPresent.srv);
        for (const cli of presentClis.slice(1)) {
          const curSrv = rawAdapters[cli].servers[name];
          if (serverCompareSignature(curSrv) !== refSig) {
            const reasons = diffServerReasons(firstPresent.srv, curSrv, CLI_LABELS[firstPresent.cli], CLI_LABELS[cli]);
            driftReasons.push(...(reasons.length ? reasons : [`Конфиг отличается в ${CLI_LABELS[cli]}`]));
            const items = diffServerItems(firstPresent.srv, curSrv, firstPresent.cli, cli);
            driftItems.push(...(items.length ? items : [{ kind: "configDiff", cli }]));
          }
        }
      }
    }

    const lastProbe = probeCache[name] || null;
    const est = estimateServerTokens(name, lastProbe);
    const primary = firstPresent ? maskServerForClient(firstPresent.srv) : null;

    rows.push({
      name,
      transport: primary?.transport || "stdio",
      activeCount,
      presentCount: presentClis.length,
      perCli,
      drift: driftReasons.length > 0,
      driftReasons,
      driftItems,
      estimatedTokens: est.tokens,
      estimatedSource: est.source,
      lastProbe,
    });
  }

  return { allNames, rows };
}

export function listBackups(opts = {}) {
  const { dataDir } = resolveAdapterPaths(opts);
  const root = backupsRoot(dataDir);
  if (!fs.existsSync(root)) return [];
  const entries = [];
  for (const name of fs.readdirSync(root)) {
    if (!isValidBackupId(name)) continue;
    const manifestPath = path.join(root, name, "manifest.json");
    const manifest = readJsonSafe(manifestPath, null);
    if (!manifest) continue;
    entries.push({
      id: name,
      createdAt: manifest.createdAt || null,
      reason: manifest.reason || "",
      targets: Array.isArray(manifest.targets)
        ? manifest.targets.map((t) => ({ cli: t.cli, existed: Boolean(t.existed), filePath: t.filePath }))
        : [],
    });
  }
  return entries.sort((a, b) => String(b.createdAt || b.id).localeCompare(String(a.createdAt || a.id)));
}

export function inspectAll(opts = {}) {
  const { dataDir, files } = resolveAdapterPaths(opts);
  const rawAdapters = readRawAdapters(files);
  const probeCache = readProbeCache(dataDir);
  const { allNames, rows } = buildCatalogRows(rawAdapters, probeCache);

  const adapters = {};
  const fileHashes = {};
  for (const cli of CLI_ORDER) {
    const a = rawAdapters[cli];
    adapters[cli] = {
      cli,
      label: a.label,
      filePath: a.filePath,
      status: a.status,
      line: a.line ?? null,
      message: a.message ?? null,
      sha256: a.sha256 ?? null,
      serverCount: Object.keys(a.servers || {}).length,
      writeLocked: a.status === "parse_error" || a.status === "read_error",
    };
    fileHashes[cli] = a.sha256 ?? null;
  }

  const budgetSettings = getTokenBudgetSettings(opts);
  const budgetOpts = {
    ...opts,
    warnThreshold: opts.warnThreshold ?? budgetSettings.warnThreshold,
    dangerThreshold: opts.dangerThreshold ?? (opts.warnThreshold != null ? opts.warnThreshold * 2 : budgetSettings.dangerThreshold),
  };
  const tokenBudget = computeTokenBudget(rows, budgetOpts);
  const profiles = listProfiles(opts, allNames);
  const backups = listBackups(opts);
  const busyCount = typeof opts.getBusyCount === "function" ? Number(opts.getBusyCount() || 0) : 0;

  // Определяем, совпадает ли текущее состояние с каким-либо профилем
  const activeNames = rows.filter((r) => r.activeCount > 0).map((r) => r.name).sort();
  const activeProfile = profiles.find((p) => {
    const sorted = [...(p.enabledServers || [])].sort();
    return JSON.stringify(sorted) === JSON.stringify(activeNames);
  });

  return {
    cliOrder: [...CLI_ORDER],
    adapters,
    fileHashes,
    servers: rows,
    driftCount: rows.filter((r) => r.drift).length,
    tokenBudget,
    budgetSettings,
    profiles,
    activeProfileId: activeProfile?.id || null,
    backupsCount: backups.length,
    busyCount,
    checkedAt: new Date().toISOString(),
  };
}

function summarizeServerChanges(prevMap, nextMap) {
  const names = [...new Set([...Object.keys(prevMap || {}), ...Object.keys(nextMap || {})])].sort();
  const diffLines = [];
  for (const name of names) {
    const prev = prevMap?.[name] || null;
    const next = nextMap?.[name] || null;
    if (!prev && next) {
      diffLines.push(`+ ${name} (${next.transport}, ${next.enabled ? "вкл" : "выкл"})`);
    } else if (prev && !next) {
      diffLines.push(`- ${name} (удалён)`);
    } else if (prev && next && serverCompareSignature(prev) !== serverCompareSignature(next)) {
      const reasons = diffServerReasons(prev, next, "было", "станет");
      diffLines.push(`~ ${name}: ${reasons.join("; ") || "обновлён конфиг"}`);
    }
  }
  return diffLines;
}

function resolveDesiredForCli(rawAdapters, request, cli) {
  const adapter = rawAdapters[cli];
  const current = { ...(adapter.servers || {}) };
  const mode = String(request?.mode || "");

  if (mode === "profile") {
    const enabledSet = new Set((request.enabledServers || []).map(String));
    // В профиле переключаем только серверы, которые уже есть в этом CLI (либо все известные, если includeMissing)
    for (const [name, srv] of Object.entries(current)) {
      current[name] = { ...srv, enabled: enabledSet.has(name) };
    }
    return current;
  }

  if (mode === "toggle") {
    const name = String(request.serverName || "").trim();
    if (!name || !current[name]) return current;
    current[name] = { ...current[name], enabled: Boolean(request.enabled) };
    return current;
  }

  if (mode === "delete") {
    const name = String(request.serverName || "").trim();
    delete current[name];
    return current;
  }

  if (mode === "align") {
    const name = String(request.serverName || "").trim();
    const sourceCli = String(request.sourceCli || "");
    const sourceSrv = rawAdapters[sourceCli]?.servers?.[name];
    if (!sourceSrv) throw new Error(`Эталонный сервер "${name}" не найден в ${sourceCli}`);
    current[name] = normalizeServer(name, sourceSrv);
    return current;
  }

  if (mode === "upsert") {
    const srvIn = request.server || {};
    const name = String(srvIn.name || "").trim();
    if (!isValidServerName(name)) {
      throw new Error("Некорректное имя MCP-сервера (допустимы латиница, цифры, ., -, _)");
    }
    // Берём существующие секреты из текущего CLI, либо из любого другого CLI, где этот сервер уже есть
    let existingRaw = current[name] || null;
    if (!existingRaw) {
      for (const c of CLI_ORDER) {
        if (rawAdapters[c]?.servers?.[name]) {
          existingRaw = rawAdapters[c].servers[name];
          break;
        }
      }
    }
    const resolvedEnv = resolveKvForWrite(srvIn.env, existingRaw?.env || {});
    const resolvedHeaders = resolveKvForWrite(srvIn.headers, existingRaw?.headers || {});
    const enabledByCli = request.enabledByCli && typeof request.enabledByCli === "object" ? request.enabledByCli : null;
    const enabled = enabledByCli && Object.prototype.hasOwnProperty.call(enabledByCli, cli)
      ? Boolean(enabledByCli[cli])
      : (srvIn.enabled !== undefined ? Boolean(srvIn.enabled) : true);

    const normalized = normalizeServer(name, {
      transport: srvIn.transport || srvIn.type,
      enabled,
      command: srvIn.command,
      args: srvIn.args,
      url: srvIn.url,
      env: resolvedEnv,
      headers: resolvedHeaders,
      secretKeys: srvIn.secretKeys,
    });
    if (normalized.transport === "stdio" && !normalized.command) {
      throw new Error("Для stdio-сервера необходимо указать команду (command)");
    }
    if (normalized.transport !== "stdio" && !normalized.url) {
      throw new Error("Для HTTP/SSE-сервера необходимо указать URL");
    }
    current[name] = normalized;
    return current;
  }

  throw new Error(`Неизвестный режим синка: ${mode}`);
}

export function planSync(opts = {}, request = {}) {
  const { dataDir, files } = resolveAdapterPaths(opts);
  const rawAdapters = readRawAdapters(files);
  const probeCache = readProbeCache(dataDir);
  const { rows: beforeRows } = buildCatalogRows(rawAdapters, probeCache);
  const budgetSettings = getTokenBudgetSettings(opts);
  const budgetOpts = {
    ...opts,
    warnThreshold: opts.warnThreshold ?? budgetSettings.warnThreshold,
    dangerThreshold: opts.dangerThreshold ?? (opts.warnThreshold != null ? opts.warnThreshold * 2 : budgetSettings.dangerThreshold),
  };
  const budgetBefore = computeTokenBudget(beforeRows, budgetOpts);

  const requestedClis = Array.isArray(request.targetClis) && request.targetClis.length > 0
    ? request.targetClis.filter((c) => CLI_ORDER.includes(c))
    : [...CLI_ORDER];
  const createMissing = Boolean(request.createMissing);

  const targetChanges = [];
  const blockedTargets = [];
  const warnings = [];
  const simulatedAdapters = {};
  for (const cli of CLI_ORDER) {
    simulatedAdapters[cli] = { ...rawAdapters[cli], servers: { ...(rawAdapters[cli].servers || {}) } };
  }

  // Если режим profile с profileId — подтягиваем enabledServers из профиля
  let effectiveRequest = { ...request };
  if (effectiveRequest.mode === "profile" && effectiveRequest.profileId && !Array.isArray(effectiveRequest.enabledServers)) {
    const allNames = beforeRows.map((r) => r.name);
    const profiles = listProfiles(opts, allNames);
    const found = profiles.find((p) => p.id === effectiveRequest.profileId);
    if (!found) {
      return { ok: false, status: 404, error: `Профиль "${effectiveRequest.profileId}" не найден` };
    }
    effectiveRequest.enabledServers = found.enabledServers;
  }

  for (const cli of requestedClis) {
    const a = rawAdapters[cli];
    if (a.status === "parse_error") {
      blockedTargets.push({
        cli,
        label: a.label,
        filePath: a.filePath,
        reason: "parse_error",
        line: a.line,
        message: `Ошибка разбора (строка ${a.line}) — запись заблокирована`,
      });
      continue;
    }
    if (a.status === "read_error") {
      blockedTargets.push({
        cli,
        label: a.label,
        filePath: a.filePath,
        reason: "read_error",
        message: a.message || "Не удалось прочитать файл — запись заблокирована",
      });
      continue;
    }
    if (a.status === "missing" && !createMissing) {
      targetChanges.push({
        cli,
        label: a.label,
        filePath: a.filePath,
        action: "skip_missing",
        diffLines: [],
        summary: "Файл не найден (пропущен; отметьте «Создать конфиг», чтобы создать)",
      });
      continue;
    }

    let nextServers;
    try {
      nextServers = resolveDesiredForCli(rawAdapters, effectiveRequest, cli);
    } catch (err) {
      return { ok: false, status: 422, error: err?.message || String(err) };
    }

    const diffLines = summarizeServerChanges(a.servers, nextServers);
    if (diffLines.length === 0 && a.status === "ok") {
      targetChanges.push({
        cli,
        label: a.label,
        filePath: a.filePath,
        action: "noop",
        diffLines: [],
        summary: "Без изменений",
      });
      continue;
    }

    let patchedText;
    try {
      patchedText = ADAPTERS[cli].patch(a.status === "ok" ? a.rawText : "", nextServers);
    } catch (err) {
      return { ok: false, status: 422, error: `${a.label}: ${err?.message || String(err)}` };
    }

    simulatedAdapters[cli] = { ...a, status: "ok", servers: nextServers };
    targetChanges.push({
      cli,
      label: a.label,
      filePath: a.filePath,
      action: a.status === "missing" ? "create" : "update",
      diffLines,
      summary: a.status === "missing" ? `Создать файл (${diffLines.length} изм.)` : `Обновить (${diffLines.length} изм.)`,
      _patchedText: patchedText,
      _expectedSha256: a.sha256,
      _existed: a.status === "ok",
    });
  }

  const { rows: afterRows } = buildCatalogRows(simulatedAdapters, probeCache);
  const budgetAfter = computeTokenBudget(afterRows, budgetOpts);
  const busyCount = typeof opts.getBusyCount === "function" ? Number(opts.getBusyCount() || 0) : 0;

  if (busyCount > 0) {
    warnings.push(`Идёт активных ходов: ${busyCount} — изменения вступят со следующего запуска CLI (текущие ходы не прервутся).`);
  }
  if (budgetAfter.level === "danger") {
    warnings.push(`Активные MCP займут ~${(budgetAfter.totalTokens / 1000).toFixed(1)}k токенов (> ${fmtThresholdK(budgetAfter.dangerThreshold)}) — это снижает качество и ускоряет лимит.`);
  } else if (budgetAfter.level === "warn") {
    warnings.push(`Активные MCP займут ~${(budgetAfter.totalTokens / 1000).toFixed(1)}k токенов (> ${fmtThresholdK(budgetAfter.warnThreshold)}).`);
  }

  const fileHashes = {};
  for (const cli of CLI_ORDER) fileHashes[cli] = rawAdapters[cli].sha256 ?? null;

  // FEAT-22.2: оценка безопасности планируемого синка через Skill & MCP Security Firewall
  let security = null;
  if (opts.firewall && typeof opts.firewall.evaluateMcpSync === "function") {
    try {
      security = opts.firewall.evaluateMcpSync({ request: effectiveRequest, rawAdapters, probeCache });
      if (Array.isArray(security?.warnings) && security.warnings.length > 0) {
        warnings.push(...security.warnings);
      }
    } catch {
      security = null;
    }
  }

  return {
    ok: true,
    fileHashes,
    targetChanges,
    blockedTargets,
    budgetBefore,
    budgetAfter,
    busyCount,
    warnings,
    ...(security ? { security } : {}),
  };
}

export function sanitizePlanForClient(plan) {
  if (!plan || !plan.ok) return plan;
  return {
    ok: true,
    fileHashes: plan.fileHashes,
    targetChanges: plan.targetChanges.map(({ _patchedText, _expectedSha256, _existed, ...pub }) => pub),
    blockedTargets: plan.blockedTargets,
    budgetBefore: plan.budgetBefore,
    budgetAfter: plan.budgetAfter,
    busyCount: plan.busyCount,
    warnings: plan.warnings,
    ...(plan.security ? { security: plan.security } : {}),
  };
}

function rotateBackups(dataDir, maxKeep = MAX_BACKUPS) {
  const list = listBackups({ dataDir });
  if (list.length <= maxKeep) return;
  const root = backupsRoot(dataDir);
  for (const old of list.slice(maxKeep)) {
    try {
      fs.rmSync(path.join(root, old.id), { recursive: true, force: true });
    } catch {}
  }
}

function createBackupSnapshot(dataDir, targets, reason) {
  const root = backupsRoot(dataDir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const id = `${ts}-${crypto.randomBytes(2).toString("hex")}`;
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const manifestTargets = [];
  for (const t of targets) {
    const snapFile = `${t.cli}.${ADAPTERS[t.cli].ext}`;
    const snapPath = path.join(dir, snapFile);
    const existed = fs.existsSync(t.filePath);
    let sha = null;
    if (existed) {
      const content = fs.readFileSync(t.filePath, "utf8");
      sha = sha256Text(content);
      fs.writeFileSync(snapPath, content, { encoding: "utf8", mode: 0o600 });
    }
    manifestTargets.push({
      cli: t.cli,
      filePath: t.filePath,
      existed,
      snapFile: existed ? snapFile : null,
      sha256: sha,
    });
  }
  const manifest = {
    id,
    createdAt: new Date().toISOString(),
    reason: String(reason || "sync"),
    targets: manifestTargets,
  };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  rotateBackups(dataDir);
  return { id, dir, manifest };
}

export function applySync(opts = {}, request = {}) {
  const { dataDir } = resolveAdapterPaths(opts);
  const plan = planSync(opts, request);
  if (!plan.ok) return plan;

  // FEAT-22.2: блокировка синка при critical-находках или дрейфе SHA-256 без явного override
  if (plan.security?.blockedServers?.length > 0 && request.allowRiskyOverride !== true) {
    return {
      ok: false,
      status: 422,
      code: "firewall_blocked",
      error: `Синк заблокирован Firewall (${plan.security.blockedServers.map((b) => b.name).join(", ")}): обнаружены критические находки или дрейф SHA-256.`,
      security: plan.security,
      blockedServers: plan.security.blockedServers,
    };
  }

  const writable = plan.targetChanges.filter((c) => c.action === "update" || c.action === "create");
  if (writable.length === 0) {
    if (plan.blockedTargets.length > 0) {
      return {
        ok: false,
        status: 422,
        code: "parse_error",
        error: "Целевые файлы заблокированы из-за ошибки разбора.",
        blockedTargets: plan.blockedTargets,
      };
    }
    return { ok: true, backupId: null, written: [], state: inspectAll(opts) };
  }

  // Оптимистичная блокировка: сверяем expectedFileHashes перед записью (N-3 / 409 Conflict)
  const expected = request.expectedFileHashes && typeof request.expectedFileHashes === "object"
    ? request.expectedFileHashes
    : null;
  if (expected) {
    const conflicts = [];
    for (const t of writable) {
      if (Object.prototype.hasOwnProperty.call(expected, t.cli)) {
        const expHash = expected[t.cli] ?? null;
        const curHash = t._expectedSha256 ?? null;
        if (expHash !== curHash) {
          conflicts.push({ cli: t.cli, label: t.label, filePath: t.filePath, expected: expHash, current: curHash });
        }
      }
    }
    if (conflicts.length > 0) {
      return {
        ok: false,
        status: 409,
        code: "conflict",
        error: "Один или несколько конфигов изменились на диске — перечитайте и проверьте новый diff.",
        conflicts,
        state: inspectAll(opts),
      };
    }
  }

  // Создаём снимок до любых записей
  const snap = createBackupSnapshot(
    dataDir,
    writable.map((t) => ({ cli: t.cli, filePath: t.filePath })),
    request.reason || `mode:${request.mode}`,
  );

  const writeFn = typeof opts.writeFileFn === "function" ? opts.writeFileFn : writeFileAtomic;
  const written = [];
  try {
    for (const t of writable) {
      writeFn(t.filePath, t._patchedText, { mode: 0o600, cli: t.cli });
      written.push(t.cli);
    }
  } catch (err) {
    // Автоматический откат всех уже записанных файлов из снимка (N-2)
    const rolledBack = [];
    const rollbackErrors = [];
    for (const cli of written) {
      const m = snap.manifest.targets.find((x) => x.cli === cli);
      if (!m) continue;
      try {
        if (m.existed && m.snapFile) {
          const prevContent = fs.readFileSync(path.join(snap.dir, m.snapFile), "utf8");
          writeFileAtomic(m.filePath, prevContent, { mode: 0o600 });
        } else if (!m.existed) {
          try { fs.unlinkSync(m.filePath); } catch {}
        }
        rolledBack.push(cli);
      } catch (rbErr) {
        rollbackErrors.push({ cli, error: rbErr?.message || String(rbErr) });
      }
    }
    const failedTarget = writable[written.length];
    return {
      ok: false,
      status: 500,
      code: "sync_rolled_back",
      error: `Сбой записи ${failedTarget?.label || "конфига"}: ${err?.message || String(err)}. Все изменения откатаны.`,
      failedCli: failedTarget?.cli || null,
      rolledBack,
      rollbackErrors,
      backupId: snap.id,
      state: inspectAll(opts),
    };
  }

  if (plan.security?.blockedServers?.length > 0 && request.allowRiskyOverride === true) {
    try {
      opts.firewall?.recordOverrideAudit?.({
        servers: plan.security.blockedServers.map((b) => b.name),
        actor: request._actor || null,
        mode: String(request.mode || ""),
      });
    } catch {}
  }
  try { opts.firewall?.invalidate?.(); } catch {}

  return {
    ok: true,
    backupId: snap.id,
    written,
    blockedTargets: plan.blockedTargets,
    warnings: plan.warnings,
    ...(plan.security ? { security: plan.security } : {}),
    state: inspectAll(opts),
  };
}

export function restoreBackup(opts = {}, backupId) {
  if (!isValidBackupId(backupId)) {
    return { ok: false, status: 400, error: "Некорректный идентификатор снимка" };
  }
  const { dataDir } = resolveAdapterPaths(opts);
  const root = path.resolve(backupsRoot(dataDir));
  const dir = path.resolve(root, backupId);
  if (!dir.startsWith(root + path.sep)) {
    return { ok: false, status: 400, error: "Недопустимый путь снимка" };
  }
  const manifest = readJsonSafe(path.join(dir, "manifest.json"), null);
  if (!manifest || !Array.isArray(manifest.targets)) {
    return { ok: false, status: 404, error: "Снимок не найден" };
  }

  // Страховочный снимок перед откатом
  createBackupSnapshot(
    dataDir,
    manifest.targets.map((t) => ({ cli: t.cli, filePath: t.filePath })),
    `pre-restore:${backupId}`,
  );

  const restored = [];
  for (const t of manifest.targets) {
    if (t.existed && t.snapFile) {
      const content = fs.readFileSync(path.join(dir, t.snapFile), "utf8");
      writeFileAtomic(t.filePath, content, { mode: 0o600 });
      restored.push(t.cli);
    } else if (!t.existed) {
      try { fs.unlinkSync(t.filePath); } catch {}
      restored.push(t.cli);
    }
  }
  return { ok: true, backupId, restored, state: inspectAll(opts) };
}

// ---- SSRF guard для HTTP/SSE MCP probe (N-8, BUG-407) -----------------------

function isBlockedIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 AWS/GCP/Azure metadata & link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Alibaba metadata
  return false;
}

function isBlockedIpv6(ip) {
  // Blocks ::, ::1, fc00::/7 (incl. fd00::/8), fe80::/10, fec0::/10, ff00::/8,
  // and BOTH dotted (::ffff:127.0.0.1) and hex-normalized (::ffff:7f00:1, ::ffff:a9fe:a9fe,
  // 0:0:0:0:0:ffff:...) IPv4-mapped / IPv4-compatible / NAT64 / 6to4 internal addresses.
  return isInternalIp(ip);
}

export function isBlockedIp(ip) {
  const clean = String(ip ?? "").trim().replace(/^\[|\]$/g, "").split("%")[0];
  const ver = net.isIP(clean);
  if (ver === 4) return isBlockedIpv4(clean);
  if (ver === 6) return isBlockedIpv6(clean);
  return true;
}

export async function validateProbeUrl(rawUrl, lookupFn = (host) => dns.lookup(host, { all: true }), { allowLocalhost = true } = {}) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    return { ok: false, status: 422, code: "invalid_url", error: "Некорректный URL MCP-сервера" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, status: 422, code: "ssrf_blocked", error: "Разрешены только схемы http:// и https://" };
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "metadata.google.internal" || host === "metadata.goog" || host === "instance-data") {
    return { ok: false, status: 422, code: "ssrf_blocked", error: "Недопустимый адрес (SSRF: metadata host)" };
  }
  const checkIp = allowLocalhost ? isBlockedIp : isInternalIp;
  if (net.isIP(host)) {
    if (checkIp(host)) {
      return { ok: false, status: 422, code: "ssrf_blocked", error: `Недопустимый адрес (SSRF: ${host})` };
    }
    return { ok: true, url: u.toString() };
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    if (!allowLocalhost) {
      return { ok: false, status: 422, code: "ssrf_blocked", error: `Недопустимый адрес (SSRF: ${host})` };
    }
    return { ok: true, url: u.toString() };
  }
  try {
    const records = await lookupFn(host);
    const list = Array.isArray(records) ? records : [records];
    for (const r of list) {
      const addr = typeof r === "string" ? r : r?.address;
      if (addr && checkIp(addr)) {
        return { ok: false, status: 422, code: "ssrf_blocked", error: `Недопустимый адрес (SSRF: ${host} → ${addr})` };
      }
    }
  } catch {
    // DNS ошибка пусть всплывёт при fetch как понятная сетевая ошибка
  }
  return { ok: true, url: u.toString() };
}

// ---- Live Health Probe: initialize + tools/list (P-3, N-4, N-5, N-8) --------

function killProcessGroup(child, graceMs = PROBE_KILL_GRACE_MS) {
  if (!child || child.exitCode != null || child.killed) return;
  const pid = child.pid;
  const sendSig = (sig) => {
    try {
      if (process.platform !== "win32" && pid > 0) process.kill(-pid, sig);
      else child.kill(sig);
    } catch {
      try { child.kill(sig); } catch {}
    }
  };
  sendSig("SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode == null) sendSig("SIGKILL");
  }, graceMs);
  timer.unref?.();
}

async function probeStdioServer(srv, { timeoutMs = PROBE_TIMEOUT_MS, graceMs = PROBE_KILL_GRACE_MS } = {}) {
  const started = Date.now();
  const secretValues = Object.entries(srv.env || {})
    .filter(([k, v]) => isSecretKey(k) && !isEnvRef(v))
    .map(([, v]) => v);

  return await new Promise((resolve) => {
    let settled = false;
    let stderrBuf = "";
    let stdoutBuf = "";
    let initDone = false;
    let child;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killProcessGroup(child, graceMs);
      resolve({
        ...result,
        latencyMs: Date.now() - started,
        stderr: scrubSecretsFromText(stderrBuf.slice(0, 800), secretValues),
      });
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        code: "timeout",
        error: `Таймаут (${Math.round(timeoutMs / 1000)} с): сервер не ответил на initialize/tools/list`,
      });
    }, timeoutMs);

    try {
      child = spawn(srv.command, srv.args || [], {
        env: { ...process.env, ...(srv.env || {}) },
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      return finish({
        ok: false,
        code: err?.code === "ENOENT" ? "enoent" : "spawn_error",
        error: err?.code === "ENOENT"
          ? `Команда "${srv.command}" не найдена (ENOENT). Проверен PATH: ${(process.env.PATH || "").slice(0, 120)}`
          : (err?.message || String(err)),
      });
    }

    child.on("error", (err) => {
      finish({
        ok: false,
        code: err?.code === "ENOENT" ? "enoent" : "spawn_error",
        error: err?.code === "ENOENT"
          ? `Команда "${srv.command}" не найдена (ENOENT). Проверен PATH: ${(process.env.PATH || "").slice(0, 120)}`
          : (err?.message || String(err)),
      });
    });

    child.on("close", (code, sig) => {
      if (!settled) {
        finish({
          ok: false,
          code: "exited",
          error: `Процесс завершился до ответа (exit=${code ?? "null"}, signal=${sig ?? "none"})`,
        });
      }
    });

    child.stderr.on("data", (chunk) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.toString("utf8");
    });

    const handleJsonMessage = (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.id === 1 && !initDone) {
        if (msg.error) {
          return finish({ ok: false, code: "rpc_error", error: msg.error.message || "Ошибка initialize" });
        }
        initDone = true;
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
        } catch {}
        return;
      }
      if (msg.id === 2) {
        if (msg.error) {
          return finish({ ok: false, code: "rpc_error", error: msg.error.message || "Ошибка tools/list" });
        }
        const tools = Array.isArray(msg.result?.tools) ? msg.result.tools : [];
        const estimatedTokens = Math.max(50, Math.ceil(JSON.stringify(tools).length / 4));
        finish({
          ok: true,
          code: "ok",
          toolCount: tools.length,
          tools: tools.slice(0, 100).map((t) => ({
            name: String(t?.name || ""),
            description: String(t?.description || "").slice(0, 160),
          })),
          estimatedTokens,
        });
      }
    };

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      // Поддерживаем и NDJSON, и Content-Length фрейминг
      let guard = 0;
      while (stdoutBuf.length > 0 && guard++ < 64) {
        const clMatch = stdoutBuf.match(/^Content-Length:\s*(\d+)\r?\n\r?\n/i);
        if (clMatch) {
          const len = Number(clMatch[1]);
          const hdrLen = clMatch[0].length;
          if (Buffer.byteLength(stdoutBuf.slice(hdrLen), "utf8") < len) break;
          const bodyBuf = Buffer.from(stdoutBuf.slice(hdrLen), "utf8");
          const body = bodyBuf.subarray(0, len).toString("utf8");
          stdoutBuf = bodyBuf.subarray(len).toString("utf8");
          try { handleJsonMessage(JSON.parse(body)); } catch {}
          continue;
        }
        const nl = stdoutBuf.indexOf("\n");
        if (nl < 0) break;
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line || !line.startsWith("{")) continue;
        try { handleJsonMessage(JSON.parse(line)); } catch {}
      }
    });

    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "teleharness-mcp-probe", version: "1.0.0" },
        },
      }) + "\n");
    } catch (err) {
      finish({ ok: false, code: "write_error", error: err?.message || String(err) });
    }
  });
}

const REDIRECT_SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
]);

function stripHeadersForCrossOrigin(headers, userHeaderKeys = []) {
  if (!headers || typeof headers !== "object") return headers;
  const blocked = new Set(REDIRECT_SENSITIVE_HEADERS);
  for (const k of userHeaderKeys) blocked.add(String(k).toLowerCase());
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!blocked.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

async function fetchWithSafeRedirects(startUrl, reqInit, { lookupFn, fetchFn = fetch, maxRedirects = 3, userHeaderKeys = [] } = {}) {
  let currentUrl = startUrl;
  const initialOrigin = new URL(startUrl).origin;
  let originChanged = false;
  let currentHeaders = reqInit?.headers ? { ...reqInit.headers } : undefined;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const hopInit = {
      ...reqInit,
      ...(currentHeaders ? { headers: currentHeaders } : {}),
      redirect: "manual",
    };
    const resp = await fetchFn(currentUrl, hopInit);
    if (resp && resp.status >= 300 && resp.status < 400) {
      const location = resp.headers?.get?.("location");
      if (!location) {
        return { ok: true, resp, finalUrl: currentUrl, originChanged };
      }
      try { resp.body?.cancel?.().catch?.(() => {}); } catch {}
      if (hop >= maxRedirects) {
        return {
          ok: false,
          status: 422,
          code: "ssrf_blocked",
          error: "Слишком много HTTP-редиректов при проверке MCP-сервера",
        };
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        return {
          ok: false,
          status: 422,
          code: "ssrf_blocked",
          error: "Некорректный адрес перенаправления (Location)",
        };
      }
      const check = await validateProbeUrl(nextUrl, lookupFn, { allowLocalhost: false });
      if (!check.ok) return check;
      if (new URL(check.url).origin !== initialOrigin) {
        originChanged = true;
        currentHeaders = stripHeadersForCrossOrigin(currentHeaders, userHeaderKeys);
      }
      currentUrl = check.url;
      continue;
    }
    return { ok: true, resp, finalUrl: currentUrl, originChanged };
  }
  return {
    ok: false,
    status: 422,
    code: "ssrf_blocked",
    error: "Слишком много HTTP-редиректов при проверке MCP-сервера",
  };
}

async function probeHttpServer(srv, { timeoutMs = PROBE_TIMEOUT_MS, lookupFn, fetchFn = fetch } = {}) {
  const started = Date.now();
  const urlCheck = await validateProbeUrl(srv.url, lookupFn);
  if (!urlCheck.ok) {
    return { ...urlCheck, latencyMs: Date.now() - started };
  }
  const secretValues = Object.entries(srv.headers || {})
    .filter(([k, v]) => isSecretKey(k) && !isEnvRef(v))
    .map(([, v]) => v);
  const userHeaderKeys = Object.keys(srv.headers || {});

  const baseHeaders = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const headers = {
    ...baseHeaders,
    ...(srv.headers || {}),
  };

  try {
    const initFetch = await fetchWithSafeRedirects(
      urlCheck.url,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "teleharness-mcp-probe", version: "1.0.0" },
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
      { lookupFn, fetchFn, userHeaderKeys },
    );
    if (!initFetch.ok) {
      return { ...initFetch, latencyMs: Date.now() - started };
    }
    const initResp = initFetch.resp;

    if (!initResp.ok) {
      const errBody = scrubSecretsFromText((await initResp.text().catch(() => "")).slice(0, 300), secretValues);
      return {
        ok: false,
        status: 200,
        code: `http_${initResp.status}`,
        error: `HTTP ${initResp.status}: ${errBody || initResp.statusText}`,
        latencyMs: Date.now() - started,
      };
    }

    const sessionId = initResp.headers?.get?.("mcp-session-id");
    const listBaseHeaders = initFetch.originChanged
      ? stripHeadersForCrossOrigin(headers, userHeaderKeys)
      : headers;
    const listHeaders = sessionId ? { ...listBaseHeaders, "mcp-session-id": sessionId } : listBaseHeaders;
    const listFetch = await fetchWithSafeRedirects(
      initFetch.finalUrl,
      {
        method: "POST",
        headers: listHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        signal: AbortSignal.timeout(Math.max(1000, timeoutMs - (Date.now() - started))),
      },
      { lookupFn, fetchFn, userHeaderKeys },
    );
    if (!listFetch.ok) {
      return { ...listFetch, latencyMs: Date.now() - started };
    }
    const listResp = listFetch.resp;
    if (!listResp.ok) {
      const errBody = scrubSecretsFromText((await listResp.text().catch(() => "")).slice(0, 300), secretValues);
      return {
        ok: false,
        status: 200,
        code: `http_${listResp.status}`,
        error: `HTTP ${listResp.status}: ${errBody || listResp.statusText}`,
        latencyMs: Date.now() - started,
      };
    }
    const text = await listResp.text();
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      // SSE-ответ вида "data: {...}\n"
      const dataLine = text.split(/\r?\n/).find((l) => l.startsWith("data:"));
      if (dataLine) {
        try { payload = JSON.parse(dataLine.slice(5).trim()); } catch {}
      }
    }
    if (!payload || typeof payload !== "object") {
      return {
        ok: false,
        code: "invalid_json",
        error: "MCP-сервер вернул некорректный JSON-ответ",
        latencyMs: Date.now() - started,
      };
    }
    const tools = Array.isArray(payload?.result?.tools) ? payload.result.tools : [];
    const estimatedTokens = tools.length > 0 ? Math.max(50, Math.ceil(JSON.stringify(tools).length / 4)) : DEFAULT_TOKENS_PER_MCP;
    return {
      ok: true,
      code: "ok",
      toolCount: tools.length,
      tools: tools.slice(0, 100).map((t) => ({
        name: String(t?.name || ""),
        description: String(t?.description || "").slice(0, 160),
      })),
      estimatedTokens,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      ok: false,
      code: isTimeout ? "timeout" : "network_error",
      error: isTimeout
        ? `Таймаут (${Math.round(timeoutMs / 1000)} с)`
        : scrubSecretsFromText(err?.message || String(err), secretValues),
      latencyMs: Date.now() - started,
    };
  }
}

export async function probeServer(opts = {}, payload = {}) {
  const { dataDir, files } = resolveAdapterPaths(opts);
  const rawAdapters = readRawAdapters(files);
  let targetSrv = null;
  let cacheKey = null;
  const isDraftProbe = Boolean(payload?.draft) || Boolean(payload?.server && typeof payload.server === "object");

  if (payload?.server && typeof payload.server === "object") {
    const name = String(payload.server.name || "custom").trim();
    let existing = null;
    for (const cli of CLI_ORDER) {
      if (rawAdapters[cli]?.servers?.[name]) { existing = rawAdapters[cli].servers[name]; break; }
    }
    targetSrv = normalizeServer(name, {
      ...payload.server,
      env: resolveKvForWrite(payload.server.env, existing?.env || {}),
      headers: resolveKvForWrite(payload.server.headers, existing?.headers || {}),
    });
    // BUG-448: ad-hoc/draft probe via payload.server must NOT overwrite mcp-probe-cache.json or invalidate Firewall
  } else {
    const name = String(payload?.name || "").trim();
    const preferredCli = payload?.cli && CLI_ORDER.includes(payload.cli) ? payload.cli : null;
    if (preferredCli && rawAdapters[preferredCli]?.servers?.[name]) {
      targetSrv = rawAdapters[preferredCli].servers[name];
    } else {
      for (const cli of CLI_ORDER) {
        if (rawAdapters[cli]?.servers?.[name]) { targetSrv = rawAdapters[cli].servers[name]; break; }
      }
    }
    if (!targetSrv) {
      return { ok: false, status: 404, code: "not_found", error: `MCP-сервер "${name}" не найден` };
    }
    if (!isDraftProbe) cacheKey = name;
  }

  let result;
  if (targetSrv.transport === "stdio") {
    if (!targetSrv.command) {
      return { ok: false, status: 422, code: "invalid_config", error: "Не задана команда запуска (command)" };
    }
    result = await probeStdioServer(targetSrv, opts);
  } else {
    result = await probeHttpServer(targetSrv, opts);
    if (result.status === 422) return result;
  }

  const record = {
    ok: Boolean(result.ok),
    code: result.code || (result.ok ? "ok" : "error"),
    latencyMs: result.latencyMs ?? 0,
    toolCount: result.toolCount ?? 0,
    tools: result.tools || [],
    estimatedTokens: result.estimatedTokens ?? null,
    error: result.error || null,
    stderr: result.stderr || "",
    checkedAt: new Date().toISOString(),
  };

  if (cacheKey) {
    const cache = readProbeCache(dataDir);
    cache[cacheKey] = record;
    writeProbeCache(dataDir, cache);
    try { opts.firewall?.invalidate?.(); } catch {}
  }
  return record;
}
