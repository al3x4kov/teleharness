// FEAT-22.2: Skill & MCP Security Firewall — SHA-256 Lockfile, детектор дрейфа (rug pull),
// интеграция со статическим сканером, гейт синка MCP Control Plane и глобальная политика Taint.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectAll } from "../mcp-control.js";
import { computeRiskLevel, isScriptFile, scanMcpServer, scanSkillFiles } from "./skill-mcp-scanner.js";

const LOCKFILE_VERSION = 1;
const MAX_SKILL_SEARCH_DEPTH = 3;
const MAX_SKILL_INNER_DEPTH = 3;
const MAX_FILES_PER_SKILL = 64;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".next"]);

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256Text(text) {
  return sha256Buf(Buffer.from(String(text ?? ""), "utf8"));
}

function writeJsonAtomic0600(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}`;
  const body = JSON.stringify(data, null, 2) + "\n";
  fs.writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, 0o600); } catch {}
}

function isLikelyBinary(buf) {
  const len = Math.min(buf.length, 512);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function parseExtraRootsEnv(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const out = [];
  for (const part of raw.split(path.delimiter)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0 && !trimmed.slice(0, eq).includes(path.sep)) {
      out.push({ source: trimmed.slice(0, eq).trim(), dir: path.resolve(trimmed.slice(eq + 1).trim()) });
    } else {
      out.push({ source: "custom", dir: path.resolve(trimmed) });
    }
  }
  return out;
}

export function defaultSkillRoots({ homeDir = os.homedir(), appRoot = process.cwd(), extraSkillRoots = null } = {}) {
  const roots = [
    { source: "claude", dir: path.join(homeDir, ".claude", "skills") },
    { source: "codex", dir: path.join(homeDir, ".codex", "skills") },
    { source: "opencode", dir: path.join(homeDir, ".config", "opencode", "skills") },
    { source: "portal", dir: path.join(appRoot, "ops", "opencode", "skills") },
  ];
  const extras = Array.isArray(extraSkillRoots)
    ? extraSkillRoots
    : parseExtraRootsEnv(process.env.TELEHARNESS_FIREWALL_SKILL_ROOTS || "");
  for (const item of extras) {
    if (!item) continue;
    if (typeof item === "string") roots.push({ source: "custom", dir: path.resolve(item) });
    else if (item.dir) roots.push({ source: String(item.source || "custom"), dir: path.resolve(item.dir) });
  }
  // Дедупликация по реальному пути
  const seen = new Set();
  const dedup = [];
  for (const r of roots) {
    const key = path.resolve(r.dir);
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push({ source: r.source, dir: key });
  }
  return dedup;
}

function collectSkillFiles(skillDir) {
  const files = [];
  const visitedDirs = new Set();

  function walk(dir, relPrefix, depth) {
    if (depth > MAX_SKILL_INNER_DEPTH || files.length >= MAX_FILES_PER_SKILL) return;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      return;
    }
    if (visitedDirs.has(real)) return;
    visitedDirs.add(real);

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const ent of entries) {
      if (files.length >= MAX_FILES_PER_SKILL) break;
      if (SKIP_DIRS.has(ent.name)) continue;
      if (!ent.isDirectory() && !ent.isFile() && !ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel, depth + 1);
        continue;
      }
      let fd;
      let isDir = false;
      let buf = null;
      try {
        fd = fs.openSync(full, fs.constants.O_RDONLY);
        const st = fs.fstatSync(fd);
        if (st.isDirectory()) {
          isDir = true;
        } else if (st.isFile() && st.size <= MAX_FILE_BYTES) {
          const read = fs.readFileSync(fd);
          if (read.length <= MAX_FILE_BYTES) buf = read;
        }
      } catch (err) {
        if (ent.isSymbolicLink() && (err?.code === "EISDIR" || process.platform === "win32")) {
          isDir = true;
        }
      } finally {
        if (fd !== undefined) {
          try { fs.closeSync(fd); } catch {}
        }
      }
      if (isDir) {
        walk(full, rel, depth + 1);
        continue;
      }
      if (!buf) continue;
      const fileHash = sha256Buf(buf);
      const binary = isLikelyBinary(buf);
      files.push({
        relPath: rel,
        bytes: buf.length,
        sha256: fileHash,
        binary,
        content: binary ? null : buf.toString("utf8"),
      });
    }
  }

  walk(skillDir, "", 0);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}

function extractSkillTitle(skillMd, fallbackName) {
  if (typeof skillMd !== "string" || !skillMd) return fallbackName;
  const fmName = skillMd.match(/^---\r?\n[\s\S]*?\bname:\s*["']?([^\r\n"']+)["']?/);
  if (fmName && fmName[1]?.trim()) return fmName[1].trim().slice(0, 100);
  const h1 = skillMd.match(/^#\s+(.+)$/m);
  if (h1 && h1[1]?.trim()) return h1[1].trim().slice(0, 100);
  return fallbackName;
}

export function discoverSkills(roots = []) {
  const discovered = [];
  const seenIds = new Set();

  for (const root of roots) {
    if (!root?.dir || !fs.existsSync(root.dir)) continue;
    const visitedSearch = new Set();

    function findSkillDirs(curDir, relDir, depth) {
      if (depth > MAX_SKILL_SEARCH_DEPTH) return;
      let real;
      try {
        real = fs.realpathSync(curDir);
      } catch {
        return;
      }
      if (visitedSearch.has(real)) return;
      visitedSearch.add(real);

      const skillMdPath = path.join(curDir, "SKILL.md");
      if (depth > 0 && fs.existsSync(skillMdPath)) {
        const slug = relDir.split(path.sep).join("/");
        const id = `${root.source}:${slug}`;
        if (!seenIds.has(id)) {
          seenIds.add(id);
          const files = collectSkillFiles(curDir);
          const manifest = files.map((f) => `${f.relPath}\0${f.sha256}`).join("\n");
          const sha256 = sha256Text(manifest);
          const mdFile = files.find((f) => f.relPath === "SKILL.md");
          const scriptCount = files.filter((f) => !f.binary && isScriptFile(f.relPath, f.content || "")).length;
          const scan = scanSkillFiles(files.filter((f) => !f.binary && typeof f.content === "string"));
          discovered.push({
            kind: "skill",
            id,
            name: extractSkillTitle(mdFile?.content || "", path.basename(curDir)),
            source: root.source,
            path: curDir,
            relPath: slug,
            sha256,
            fileCount: files.length,
            scriptCount,
            files: files.map((f) => ({ relPath: f.relPath, sha256: f.sha256, bytes: f.bytes })),
            findings: scan.findings,
            riskLevel: scan.riskLevel,
          });
        }
        return;
      }

      let entries;
      try {
        entries = fs.readdirSync(curDir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
        const nextDir = path.join(curDir, ent.name);
        let st;
        try {
          st = fs.statSync(nextDir);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          findSkillDirs(nextDir, relDir ? `${relDir}/${ent.name}` : ent.name, depth + 1);
        }
      }
    }

    findSkillDirs(root.dir, "", 0);
  }

  discovered.sort((a, b) => a.id.localeCompare(b.id));
  return discovered;
}

function canonicalMcpConfig(row) {
  const perCliOut = {};
  for (const cli of Object.keys(row.perCli || {}).sort()) {
    const slot = row.perCli[cli];
    if (!slot?.present || !slot.config) continue;
    const c = slot.config;
    perCliOut[cli] = {
      enabled: Boolean(slot.enabled),
      transport: c.transport || "stdio",
      command: c.command || "",
      args: Array.isArray(c.args) ? c.args : [],
      url: c.url || "",
      env: c.env && typeof c.env === "object"
        ? Object.keys(c.env).sort().map((k) => {
            const v = c.env[k];
            // Секреты уже замаскированы maskServerForClient ({ masked: true, hint })
            return [k, typeof v === "object" && v !== null ? { masked: true, hint: v.hint || "" } : String(v ?? "")];
          })
        : [],
      headers: c.headers && typeof c.headers === "object"
        ? Object.keys(c.headers).sort().map((k) => {
            const v = c.headers[k];
            return [k, typeof v === "object" && v !== null ? { masked: true, hint: v.hint || "" } : String(v ?? "")];
          })
        : [],
    };
  }
  return perCliOut;
}

function canonicalProbeTools(probe) {
  if (!probe || !Array.isArray(probe.tools)) return [];
  return probe.tools
    .map((t) => ({ name: String(t?.name || ""), description: String(t?.description || "") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function primaryMcpConfig(row) {
  for (const cli of Object.keys(row.perCli || {})) {
    const slot = row.perCli[cli];
    if (slot?.present && slot.config) return slot.config;
  }
  return {};
}

export function discoverMcpServers(mcpState) {
  const servers = Array.isArray(mcpState?.servers) ? mcpState.servers : [];
  const items = [];
  for (const row of servers) {
    const cfgCanon = canonicalMcpConfig(row);
    const toolsCanon = canonicalProbeTools(row.lastProbe);
    const configSha256 = sha256Text(JSON.stringify(cfgCanon));
    const toolsSha256 = sha256Text(JSON.stringify(toolsCanon));
    const sha256 = sha256Text(`${configSha256}:${toolsSha256}`);
    const primary = primaryMcpConfig(row);
    const scan = scanMcpServer({ name: row.name, transport: row.transport, config: primary }, row.lastProbe);
    const clis = Object.entries(row.perCli || {})
      .filter(([, s]) => s?.present)
      .map(([cli, s]) => ({ cli, enabled: Boolean(s.enabled) }));

    items.push({
      kind: "mcp",
      id: row.name,
      name: row.name,
      source: "mcp",
      transport: row.transport || primary.transport || "stdio",
      activeCount: row.activeCount || 0,
      clis,
      toolCount: toolsCanon.length,
      probedAt: row.lastProbe?.checkedAt || row.lastProbe?.probedAt || null,
      sha256,
      configSha256,
      toolsSha256,
      findings: scan.findings,
      riskLevel: scan.riskLevel,
    });
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  return items;
}

function entryKey(kind, id) {
  return `${kind}:${id}`;
}

function defaultLockfile() {
  return {
    version: LOCKFILE_VERSION,
    updatedAt: null,
    taintPolicy: { enabled: true, updatedAt: null },
    entries: {},
  };
}

export function createSkillMcpFirewall({
  dataDir,
  appRoot = process.cwd(),
  homeDir = os.homedir(),
  skillRoots = null,
  mcpControlOpts = null,
  audit = null,
} = {}) {
  const lockPath = path.join(dataDir, "security", "skill-mcp-lock.json");

  function readLockfile() {
    try {
      if (!fs.existsSync(lockPath)) return defaultLockfile();
      const raw = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (!raw || typeof raw !== "object") return defaultLockfile();
      return {
        version: LOCKFILE_VERSION,
        updatedAt: raw.updatedAt || null,
        taintPolicy: {
          enabled: raw.taintPolicy?.enabled !== false,
          updatedAt: raw.taintPolicy?.updatedAt || null,
        },
        entries: raw.entries && typeof raw.entries === "object" ? raw.entries : {},
      };
    } catch {
      return defaultLockfile();
    }
  }

  function writeLockfile(lock) {
    const next = {
      version: LOCKFILE_VERSION,
      updatedAt: new Date().toISOString(),
      taintPolicy: {
        enabled: lock.taintPolicy?.enabled !== false,
        updatedAt: lock.taintPolicy?.updatedAt || new Date().toISOString(),
      },
      entries: lock.entries || {},
    };
    writeJsonAtomic0600(lockPath, next);
    return next;
  }

  function resolveRoots() {
    if (typeof skillRoots === "function") return skillRoots();
    if (Array.isArray(skillRoots)) return skillRoots;
    return defaultSkillRoots({ homeDir, appRoot });
  }

  function resolveMcpState() {
    try {
      const opts = typeof mcpControlOpts === "function" ? mcpControlOpts() : (mcpControlOpts || { dataDir });
      return inspectAll(opts);
    } catch {
      return { servers: [] };
    }
  }

  let cachedSnapshot = null;

  function scan({ force = false, actor = null } = {}) {
    if (!force && cachedSnapshot && Date.now() - cachedSnapshot._at < 2000) {
      return cachedSnapshot.data;
    }
    const lock = readLockfile();
    const roots = resolveRoots();
    const skills = discoverSkills(roots);
    const mcps = discoverMcpServers(resolveMcpState());
    const presentKeys = new Set();

    const annotate = (item) => {
      const key = entryKey(item.kind, item.id);
      presentKeys.add(key);
      const pinned = lock.entries[key] || null;
      let integrity = "unpinned";
      let driftReasons = [];
      if (pinned) {
        if (pinned.sha256 === item.sha256) {
          integrity = "pinned";
        } else {
          integrity = "drifted";
          if (item.kind === "mcp") {
            if (pinned.toolsSha256 && item.toolsSha256 && pinned.toolsSha256 !== item.toolsSha256) {
              driftReasons.push("tools_changed");
            }
            if (pinned.configSha256 && item.configSha256 && pinned.configSha256 !== item.configSha256) {
              driftReasons.push("config_changed");
            }
            if (driftReasons.length === 0) driftReasons.push("hash_changed");
          } else {
            driftReasons.push("files_changed");
          }
        }
      }
      return {
        ...item,
        integrity,
        driftReasons,
        pinnedSha256: pinned?.sha256 || null,
        pinnedAt: pinned?.pinnedAt || null,
        pinnedBy: pinned?.pinnedBy || null,
      };
    };

    const annotatedSkills = skills.map(annotate);
    const annotatedMcps = mcps.map(annotate);

    const missing = [];
    for (const [key, entry] of Object.entries(lock.entries)) {
      if (!presentKeys.has(key) && entry && typeof entry === "object") {
        missing.push({
          kind: entry.kind || (key.startsWith("mcp:") ? "mcp" : "skill"),
          id: entry.id || key.replace(/^(?:skill|mcp):/, ""),
          name: entry.name || entry.id || key,
          source: entry.source || (entry.kind === "mcp" ? "mcp" : "unknown"),
          integrity: "missing",
          driftReasons: ["missing_from_host"],
          sha256: null,
          pinnedSha256: entry.sha256 || null,
          pinnedAt: entry.pinnedAt || null,
          pinnedBy: entry.pinnedBy || null,
          findings: [],
          riskLevel: "clean",
        });
      }
    }

    const allItems = [...annotatedMcps, ...annotatedSkills, ...missing];
    const counts = {
      total: annotatedSkills.length + annotatedMcps.length,
      skills: annotatedSkills.length,
      mcps: annotatedMcps.length,
      pinned: allItems.filter((i) => i.integrity === "pinned").length,
      unpinned: allItems.filter((i) => i.integrity === "unpinned").length,
      drifted: allItems.filter((i) => i.integrity === "drifted").length,
      missing: missing.length,
      critical: allItems.filter((i) => i.riskLevel === "critical").length,
      high: allItems.filter((i) => i.riskLevel === "high").length,
      medium: allItems.filter((i) => i.riskLevel === "medium").length,
      clean: allItems.filter((i) => i.riskLevel === "clean" && i.integrity !== "missing").length,
    };

    const data = {
      scannedAt: new Date().toISOString(),
      lockfileExists: fs.existsSync(lockPath),
      lockfileUpdatedAt: lock.updatedAt,
      taintPolicy: lock.taintPolicy,
      roots: roots.map((r) => ({ source: r.source, dir: r.dir, exists: fs.existsSync(r.dir) })),
      counts,
      items: allItems,
      mcpByName: Object.fromEntries(annotatedMcps.map((m) => [m.id, {
        integrity: m.integrity,
        riskLevel: m.riskLevel,
        findingsCount: m.findings.length,
        driftReasons: m.driftReasons,
        sha256: m.sha256,
        pinnedSha256: m.pinnedSha256,
      }])),
    };

    cachedSnapshot = { _at: Date.now(), data };
    if (force && actor) {
      audit?.record?.({
        userId: actor.id || "admin",
        userName: actor.name || "admin",
        kind: "firewall",
        target: "scan",
        result: counts.critical > 0 || counts.drifted > 0 ? "warn" : "ok",
        reason: `Скан Firewall: всего ${counts.total}, дрейф ${counts.drifted}, critical ${counts.critical}, high ${counts.high}`,
        reasonCode: "fwScan", // BUG-462: клиент локализует (sec.j.fwScan)
        reasonParams: { total: counts.total, drifted: counts.drifted, critical: counts.critical, high: counts.high },
      });
    }
    return data;
  }

  function invalidate() {
    cachedSnapshot = null;
  }

  function pinItem({ kind, id, acknowledgeCritical = false, actor = null } = {}) {
    if (kind !== "skill" && kind !== "mcp") {
      return { ok: false, status: 400, code: "invalid_kind", error: "Ожидается kind: skill или mcp" };
    }
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      return { ok: false, status: 400, code: "invalid_id", error: "Укажите идентификатор объекта" };
    }
    const snap = scan({ force: true });
    const item = snap.items.find((x) => x.kind === kind && x.id === cleanId && x.integrity !== "missing");
    if (!item) {
      return { ok: false, status: 404, code: "not_found", error: "Объект не найден на хосте" };
    }
    if (item.riskLevel === "critical" && acknowledgeCritical !== true) {
      return {
        ok: false,
        status: 422,
        code: "critical_ack_required",
        error: "Объект содержит критические находки безопасности — подтвердите принятие риска явно (acknowledgeCritical: true)",
        findings: item.findings,
        riskLevel: item.riskLevel,
      };
    }

    const lock = readLockfile();
    const key = entryKey(kind, cleanId);
    lock.entries[key] = {
      kind,
      id: cleanId,
      name: item.name,
      source: item.source,
      sha256: item.sha256,
      ...(item.configSha256 ? { configSha256: item.configSha256 } : {}),
      ...(item.toolsSha256 ? { toolsSha256: item.toolsSha256 } : {}),
      riskLevel: item.riskLevel,
      acknowledgedCritical: item.riskLevel === "critical" ? true : undefined,
      pinnedAt: new Date().toISOString(),
      pinnedBy: actor?.name || actor?.id || "admin",
    };
    writeLockfile(lock);
    invalidate();
    audit?.record?.({
      userId: actor?.id || "admin",
      userName: actor?.name || "admin",
      kind: "firewall",
      target: key,
      result: item.riskLevel === "critical" ? "warn" : "ok",
      reason: item.riskLevel === "critical"
        ? `Объект закреплён с принятием критического риска (${item.sha256.slice(0, 12)})`
        : `Объект закреплён в SHA-256 lockfile (${item.sha256.slice(0, 12)})`,
      reasonCode: item.riskLevel === "critical" ? "fwPinCritical" : "fwPin", // BUG-462
      reasonParams: { sha: item.sha256.slice(0, 12) },
    });
    return { ok: true, entry: lock.entries[key], state: scan({ force: true }) };
  }

  function pinAllClean({ actor = null } = {}) {
    const snap = scan({ force: true });
    const lock = readLockfile();
    let pinnedCount = 0;
    let skippedCritical = 0;
    let skippedDrifted = 0;

    for (const item of snap.items) {
      if (item.integrity === "missing") continue;
      if (item.integrity === "drifted") {
        // Дрейф (возможный rug pull) никогда не утверждается массовой кнопкой.
        skippedDrifted += 1;
        continue;
      }
      if (item.riskLevel === "critical") {
        skippedCritical += 1;
        continue;
      }
      if (item.integrity === "pinned") continue;
      const key = entryKey(item.kind, item.id);
      lock.entries[key] = {
        kind: item.kind,
        id: item.id,
        name: item.name,
        source: item.source,
        sha256: item.sha256,
        ...(item.configSha256 ? { configSha256: item.configSha256 } : {}),
        ...(item.toolsSha256 ? { toolsSha256: item.toolsSha256 } : {}),
        riskLevel: item.riskLevel,
        pinnedAt: new Date().toISOString(),
        pinnedBy: actor?.name || actor?.id || "admin",
      };
      pinnedCount += 1;
    }
    writeLockfile(lock);
    invalidate();
    audit?.record?.({
      userId: actor?.id || "admin",
      userName: actor?.name || "admin",
      kind: "firewall",
      target: "pin_all_clean",
      result: "ok",
      reason: `Массовый пиннинг: закреплено ${pinnedCount}, пропущено дрейф=${skippedDrifted}, critical=${skippedCritical}`,
      reasonCode: "fwMassPin", // BUG-462: клиент локализует (sec.j.fwMassPin)
      reasonParams: { pinned: pinnedCount, drifted: skippedDrifted, critical: skippedCritical },
    });
    return { ok: true, pinnedCount, skippedCritical, skippedDrifted, state: scan({ force: true }) };
  }

  function unpinItem({ kind, id, actor = null } = {}) {
    if (kind !== "skill" && kind !== "mcp") {
      return { ok: false, status: 400, code: "invalid_kind", error: "Ожидается kind: skill или mcp" };
    }
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      return { ok: false, status: 400, code: "invalid_id", error: "Укажите идентификатор объекта" };
    }
    const lock = readLockfile();
    const key = entryKey(kind, cleanId);
    if (!lock.entries[key]) {
      return { ok: false, status: 404, code: "not_pinned", error: "Запись в lockfile не найдена" };
    }
    delete lock.entries[key];
    writeLockfile(lock);
    invalidate();
    audit?.record?.({
      userId: actor?.id || "admin",
      userName: actor?.name || "admin",
      kind: "firewall",
      target: key,
      result: "ok",
      reason: "Снята фиксация SHA-256 в lockfile",
      reasonCode: "fwUnpin", // BUG-462: клиент локализует (sec.j.fwUnpin)
    });
    return { ok: true, state: scan({ force: true }) };
  }

  function getTaintPolicy() {
    return readLockfile().taintPolicy;
  }

  function setTaintPolicy(enabled, { actor = null } = {}) {
    if (typeof enabled !== "boolean") {
      return { ok: false, status: 400, error: "Ожидается boolean enabled" };
    }
    const lock = readLockfile();
    lock.taintPolicy = { enabled, updatedAt: new Date().toISOString() };
    writeLockfile(lock);
    invalidate();
    audit?.record?.({
      userId: actor?.id || "admin",
      userName: actor?.name || "admin",
      kind: "policy",
      target: "taint_mode",
      result: "ok",
      reason: enabled
        ? "Taint-режим внешних триггеров включён"
        : "Taint-режим внешних триггеров отключён",
      reasonCode: enabled ? "taintOn" : "taintOff",
    });
    return { ok: true, taintPolicy: lock.taintPolicy };
  }

  /**
   * Оценка безопасности планируемого MCP-синка (вызывается из planSync / applySync).
   * Проверяет:
   * - новый/обновляемый сервер (mode === "upsert") на статические риски (critical/high/medium)
   * - включаемые или выравниваемые серверы (toggle/profile/align/upsert) на critical-находки или статус drifted.
   */
  function evaluateMcpSync({ request = {}, rawAdapters = {}, probeCache = {} } = {}) {
    const mode = String(request?.mode || "");
    if (mode === "delete") {
      return { status: "ok", riskLevel: "clean", blockedServers: [], driftedServers: [], criticalServers: [], findings: [], warnings: [] };
    }
    if (mode === "toggle" && request.enabled === false) {
      return { status: "ok", riskLevel: "clean", blockedServers: [], driftedServers: [], criticalServers: [], findings: [], warnings: [] };
    }

    const snap = scan({ force: true });
    const mcpMap = new Map(snap.items.filter((i) => i.kind === "mcp").map((i) => [i.id, i]));
    const targetNames = new Set();

    if (mode === "upsert" && request.server?.name) {
      targetNames.add(String(request.server.name).trim());
    } else if ((mode === "toggle" || mode === "align") && request.serverName) {
      targetNames.add(String(request.serverName).trim());
    } else if (mode === "profile" && Array.isArray(request.enabledServers)) {
      for (const n of request.enabledServers) targetNames.add(String(n));
    }

    const blockedServers = [];
    const driftedServers = [];
    const criticalServers = [];
    const findings = [];
    const warnings = [];

    for (const name of targetNames) {
      if (!name) continue;
      const existing = mcpMap.get(name) || null;
      const probe = probeCache?.[name] || null;
      let candidateFindings = existing?.findings || [];
      let candidateRisk = existing?.riskLevel || "clean";

      if (mode === "upsert" && request.server) {
        const scanNew = scanMcpServer({ name, config: request.server }, probe);
        candidateFindings = scanNew.findings;
        candidateRisk = scanNew.riskLevel;
      }

      const isDrifted = existing?.integrity === "drifted";
      const isCritical = candidateRisk === "critical";

      if (isDrifted) {
        driftedServers.push({ name, driftReasons: existing.driftReasons || [], pinnedSha256: existing.pinnedSha256, sha256: existing.sha256 });
      }
      if (isCritical) {
        criticalServers.push({ name, findings: candidateFindings.filter((f) => f.severity === "critical") });
      }
      if (isCritical || isDrifted) {
        blockedServers.push({
          name,
          reason: isCritical && isDrifted ? "critical_and_drifted" : isCritical ? "critical_findings" : "lockfile_drift",
          riskLevel: candidateRisk,
          integrity: existing?.integrity || "unpinned",
          findingsCount: candidateFindings.length,
        });
      }
      for (const f of candidateFindings) {
        findings.push({ server: name, ...f });
      }
      if (candidateRisk === "high" && !isDrifted) {
        warnings.push(`Firewall: у MCP «${name}» обнаружены риски уровня high (${candidateFindings.length})`);
      }
    }

    const riskLevel = computeRiskLevel(findings);
    const status = blockedServers.length > 0 ? "blocked" : (riskLevel === "high" || riskLevel === "medium" ? "warn" : "ok");
    if (blockedServers.length > 0) {
      warnings.push(
        `Firewall заблокировал синк для: ${blockedServers.map((b) => b.name).join(", ")} (critical-находки или дрейф SHA-256). Подтвердите изменения в Firewall или используйте явный override.`,
      );
    }

    return {
      status,
      riskLevel,
      blockedServers,
      driftedServers,
      criticalServers,
      findings: findings.slice(0, 30),
      warnings,
    };
  }

  return {
    lockPath,
    scan,
    invalidate,
    pinItem,
    pinAllClean,
    unpinItem,
    getTaintPolicy,
    setTaintPolicy,
    evaluateMcpSync,
    recordOverrideAudit({ servers = [], actor = null, mode = "" } = {}) {
      audit?.record?.({
        userId: actor?.id || "admin",
        userName: actor?.name || "admin",
        kind: "firewall",
        target: `mcp.firewall.override:${servers.join(",")}`,
        result: "warn",
        reason: `Явный override Firewall при MCP-синке (${mode}): ${servers.join(", ")}`,
        reasonCode: "fwOverride", // BUG-462: клиент локализует (sec.j.fwOverride)
        reasonParams: { mode, servers: servers.join(", ") },
      });
    },
  };
}
