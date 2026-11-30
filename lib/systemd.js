// FEAT-21.5: Systemd + Timers + Journald Lite UI (zero-dep, строго admin-only, Linux + systemd).
// Все вызовы systemctl/journalctl идут только через execFile/spawn (без shell: true),
// с валидацией имён юнитов, жёсткой самозащитой портала (SELF_PROTECTED_RE), режимом
// «Только чтение» по умолчанию и редакцией секретов (lib/redact-secrets.js).
import fs from "node:fs";
import os from "node:os";
import { execFile as cpExecFile, spawn as cpSpawn } from "node:child_process";
import { redactSecrets } from "./redact-secrets.js";

export const UNIT_RE = /^[a-zA-Z0-9@_.:-]{1,128}$/;

export const SELF_PROTECTED_PATTERNS = [
  /^teleharness-(web|edge)(\.service)?$/i,
  /^ssh(d)?(\.service)?$/i,
  /^systemd-/i,
];

export const STACK_UNIT_RE = /^teleharness-/i;

export const DEFAULT_STACK_UNITS = [
  "teleharness-web.service",
  "teleharness-opencode.service",
  "teleharness-edge.service",
  "teleharness-temporal-stack.service",
  "teleharness-temporal-pipeline-v1.service",
  "teleharness-temporal-grpc.service",
  "teleharness-backup.service",
];

export const SINCE_MAP = Object.freeze({
  "15m": "15 minutes ago",
  "1h": "1 hour ago",
  "6h": "6 hours ago",
  "24h": "24 hours ago",
  "7d": "7 days ago",
});

export const PRIO_MAP = Object.freeze({
  all: "7",
  warn: "4",
  err: "3",
});

export const ALLOWED_ACTIONS = new Set(["restart", "start", "stop"]);

export function isValidUnitName(unit) {
  if (typeof unit !== "string") return false;
  if (!UNIT_RE.test(unit)) return false;
  if (unit.startsWith("-") || unit.includes("..")) return false;
  return true;
}

export function isSelfProtected(unit) {
  const s = String(unit ?? "").trim();
  if (!s) return false;
  return SELF_PROTECTED_PATTERNS.some((re) => re.test(s));
}

export function parseAllowlist(raw) {
  const set = new Set();
  for (const part of String(raw ?? "").split(",")) {
    const u = part.trim();
    if (u && isValidUnitName(u)) set.add(u);
  }
  return set;
}

export function isJournalPermissionDenied(text = "") {
  const s = String(text ?? "");
  return /insufficient permissions|No journal files were opened|Users in groups ['"]?(adm|systemd-journal)/i.test(s);
}

export function detectLineLevel(line) {
  const s = String(line ?? "");
  if (/\b(EMERG|ALERT|CRIT|ERR|ERROR|FATAL|PANIC|Traceback|UnhandledPromiseRejection)\b/i.test(s)) return "err";
  if (/\b(WARN|WARNING|DEPRECATED)\b/i.test(s)) return "warn";
  return "info";
}

function defaultExecFile(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    cpExecFile(cmd, args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 10_000, ...opts }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        errCode: err && typeof err.code === "string" ? err.code : null,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        error: err ? err.message : null,
      });
    });
  });
}

// Парсит вывод `systemctl show unit1 unit2 --property=...` (блоки разделены пустой строкой).
export function parseShowOutput(stdout) {
  const blocks = String(stdout ?? "").split(/\r?\n\r?\n+/);
  const out = [];
  for (const block of blocks) {
    const rec = {};
    for (const rawLine of block.split(/\r?\n/)) {
      const idx = rawLine.indexOf("=");
      if (idx <= 0) continue;
      rec[rawLine.slice(0, idx)] = rawLine.slice(idx + 1);
    }
    if (rec.Id) out.push(rec);
  }
  return out;
}

function parseTimestampMs(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s === "n/a") return null;
  // systemctl ActiveEnterTimestamp: "Mon 2026-11-30 15:56:35 MSK" или ISO
  const cleaned = s.replace(/^[A-Za-z]{3}\s+/, "");
  const ms = Date.parse(cleaned);
  if (Number.isFinite(ms)) return ms;
  // Fallback без локальной TZ-аббревиатуры
  const noTz = cleaned.replace(/\s+[A-Z]{2,5}$/, "");
  const ms2 = Date.parse(noTz);
  return Number.isFinite(ms2) ? ms2 : null;
}

function parseMemoryBytes(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s === "[not set]" || s === "infinity") return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n >= 1e16) return null;
  return n;
}

// Парсит JSON или текстовый вывод `systemctl list-units --plain --no-legend --full`.
export function parseUnitList(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        return arr
          .filter((x) => x && typeof x.unit === "string")
          .map((x) => ({
            unit: x.unit,
            load: x.load ?? "loaded",
            active: x.active ?? "unknown",
            sub: x.sub ?? "unknown",
            description: x.description ?? "",
          }));
      }
    } catch {}
  }
  const out = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const m = line.trim().match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!m) continue;
    out.push({ unit: m[1], load: m[2], active: m[3], sub: m[4], description: (m[5] ?? "").trim() });
  }
  return out;
}

// Парсит JSON или текстовый вывод `systemctl list-timers --all --no-pager`.
export function parseTimersList(stdout, nowMs = Date.now()) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        return arr
          .filter((x) => x && (typeof x.unit === "string" || typeof x.activates === "string"))
          .map((x) => {
            const nextMs = typeof x.next === "number" && x.next > 0 ? Math.round(x.next / 1000) : null;
            const lastMs = typeof x.last === "number" && x.last > 0 ? Math.round(x.last / 1000) : null;
            return {
              unit: String(x.unit ?? ""),
              activates: String(x.activates ?? ""),
              nextAt: nextMs ? new Date(nextMs).toISOString() : null,
              nextInS: nextMs != null ? Math.round((nextMs - nowMs) / 1000) : null,
              lastAt: lastMs ? new Date(lastMs).toISOString() : null,
              lastAgoS: lastMs != null ? Math.max(0, Math.round((nowMs - lastMs) / 1000)) : null,
            };
          });
      }
    } catch {}
  }
  const out = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || /^NEXT\s+LEFT/i.test(s) || /^\d+\s+timers\s+listed/i.test(s)) continue;
    const m = s.match(/(\S+\.timer)\s+(\S+\.service)\s*$/);
    if (!m) continue;
    out.push({
      unit: m[1],
      activates: m[2],
      nextAt: null,
      nextInS: null,
      lastAt: null,
      lastAgoS: null,
    });
  }
  return out;
}

export function createSystemdManager({
  platform = process.platform,
  hasSystemdDir = () => fs.existsSync("/run/systemd/system"),
  execFile = defaultExecFile,
  spawn = cpSpawn,
  env = process.env,
  now = () => Date.now(),
  maxStreams = 2,
  batchMs = 250,
  maxLinesPerBatch = 100,
  maxStreamMs = 15 * 60_000,
  serviceUser = null,
  userName = () => {
    if (serviceUser) return String(serviceUser);
    try {
      return os.userInfo().username || "teleharness";
    } catch {
      return "teleharness";
    }
  },
} = {}) {
  const allowlist = parseAllowlist(env.TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST ?? env.TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST ?? "");
  const activeStreams = new Set();

  function hintCmd() {
    const u = userName();
    return `sudo usermod -aG systemd-journal ${u} && sudo systemctl restart teleharness-web`;
  }

  function checkAvailability() {
    if (platform !== "linux") {
      return { available: false, reason: "non_linux", platform };
    }
    let hasDir = false;
    try {
      hasDir = Boolean(hasSystemdDir());
    } catch {
      hasDir = false;
    }
    if (!hasDir) {
      return { available: false, reason: "no_systemd", platform };
    }
    return { available: true, reason: null, platform };
  }

  function getStatus() {
    const avail = checkAvailability();
    const list = [...allowlist].filter((u) => !isSelfProtected(u));
    return {
      ...avail,
      readOnly: list.length === 0,
      allowlist: list,
      activeStreams: activeStreams.size,
      maxStreams,
    };
  }

  function enrichUnit(u, showRec, nowMs) {
    const name = u.unit || showRec?.Id || "";
    const active = showRec?.ActiveState || u.active || "unknown";
    const sub = showRec?.SubState || u.sub || "unknown";
    const load = showRec?.LoadState || u.load || "loaded";
    const activeSinceMs = parseTimestampMs(showRec?.ActiveEnterTimestamp);
    const uptimeS = active === "active" && activeSinceMs != null ? Math.max(0, Math.floor((nowMs - activeSinceMs) / 1000)) : null;
    const memoryBytes = parseMemoryBytes(showRec?.MemoryCurrent);
    const restarts = showRec?.NRestarts != null && /^\d+$/.test(showRec.NRestarts) ? Number(showRec.NRestarts) : 0;
    const selfProtected = isSelfProtected(name);
    const canManage = !selfProtected && allowlist.has(name);
    return {
      unit: name,
      load,
      active,
      sub,
      description: showRec?.Description || u.description || "",
      result: showRec?.Result || null,
      memoryBytes,
      activeSince: activeSinceMs ? new Date(activeSinceMs).toISOString() : null,
      uptimeS,
      restarts,
      isStack: STACK_UNIT_RE.test(name),
      selfProtected,
      canManage,
    };
  }

  async function fetchShowMap(unitNames) {
    const unique = [...new Set(unitNames.filter(isValidUnitName))];
    const map = new Map();
    if (unique.length === 0) return map;
    const props = "Id,LoadState,ActiveState,SubState,MemoryCurrent,ActiveEnterTimestamp,NRestarts,Description,Result,ExecMainStatus";
    // Чанками по 40 юнитов, чтобы не упираться в ARG_MAX
    for (let i = 0; i < unique.length; i += 40) {
      const chunk = unique.slice(i, i + 40);
      const r = await execFile("systemctl", ["show", ...chunk, `--property=${props}`, "--no-pager"]);
      if (r.stdout) {
        for (const rec of parseShowOutput(r.stdout)) {
          map.set(rec.Id, rec);
        }
      }
    }
    return map;
  }

  async function listUnits({ all = false } = {}) {
    const avail = checkAvailability();
    if (!avail.available) return { ...avail, stack: [], failed: [], failedCount: 0, allUnits: [] };
    const nowMs = now();

    // 1. Стек Teleharness
    let stackRaw = [];
    const stackRes = await execFile("systemctl", [
      "list-units",
      "--all",
      "--type=service",
      "--no-legend",
      "--plain",
      "--full",
      "--no-pager",
      "--output=json",
      
      "teleharness-*.service",
    ]);
    if (stackRes.ok) {
      stackRaw = parseUnitList(stackRes.stdout);
    } else {
      const fb = await execFile("systemctl", [
        "list-units",
        "--all",
        "--type=service",
        "--no-legend",
        "--plain",
        "--full",
        "--no-pager",
        
        "teleharness-*.service",
      ]);
      stackRaw = parseUnitList(fb.stdout);
    }

    // 2. Упавшие юниты (всех типов)
    let failedRaw = [];
    const failRes = await execFile("systemctl", [
      "list-units",
      "--failed",
      "--no-legend",
      "--plain",
      "--full",
      "--no-pager",
      "--output=json",
    ]);
    if (failRes.ok) {
      failedRaw = parseUnitList(failRes.stdout);
    } else {
      const fb = await execFile("systemctl", ["list-units", "--failed", "--no-legend", "--plain", "--full", "--no-pager"]);
      failedRaw = parseUnitList(fb.stdout);
    }

    // 3. Детали (память, аптайм, рестарты) для стека + упавших
    const showTargets = [
      ...(stackRaw.length ? stackRaw.map((x) => x.unit) : DEFAULT_STACK_UNITS),
      ...failedRaw.map((x) => x.unit),
    ];
    const showMap = await fetchShowMap(showTargets);

    const stackNames = stackRaw.length
      ? stackRaw.map((x) => x.unit)
      : DEFAULT_STACK_UNITS.filter((u) => showMap.get(u)?.LoadState && showMap.get(u).LoadState !== "not-found");
    const stackByUnit = new Map(stackRaw.map((x) => [x.unit, x]));
    const stack = stackNames
      .map((name) => enrichUnit(stackByUnit.get(name) ?? { unit: name }, showMap.get(name), nowMs))
      .filter((u) => u.load !== "not-found")
      .sort((a, b) => {
        // Приоритет: failed → web/opencode/edge → active → остальные
        const rank = (x) =>
          x.active === "failed" ? 0
          : /^teleharness-(web|opencode|edge)\.service$/i.test(x.unit) ? 1
          : x.active === "active" ? 2
          : 3;
        return rank(a) - rank(b) || a.unit.localeCompare(b.unit);
      });

    const failed = failedRaw
      .map((x) => enrichUnit(x, showMap.get(x.unit), nowMs))
      .sort((a, b) => a.unit.localeCompare(b.unit));

    // 4. Все системные сервисы (по запросу ?all=1)
    let allUnits = [];
    if (all) {
      let allRaw = [];
      const allRes = await execFile("systemctl", [
        "list-units",
        "--type=service",
        "--all",
        "--no-legend",
        "--plain",
        "--full",
        "--no-pager",
        "--output=json",
      ]);
      if (allRes.ok) allRaw = parseUnitList(allRes.stdout);
      else {
        const fb = await execFile("systemctl", ["list-units", "--type=service", "--all", "--no-legend", "--plain", "--full", "--no-pager"]);
        allRaw = parseUnitList(fb.stdout);
      }
      allUnits = allRaw
        .slice(0, 250)
        .map((x) => enrichUnit(x, showMap.get(x.unit), nowMs))
        .sort((a, b) => {
          const r = (x) => (x.active === "failed" ? 0 : x.isStack ? 1 : x.active === "active" ? 2 : 3);
          return r(a) - r(b) || a.unit.localeCompare(b.unit);
        });
    }

    return {
      ...getStatus(),
      stack,
      failed,
      failedCount: failed.length,
      allUnits,
    };
  }

  async function listTimers() {
    const avail = checkAvailability();
    if (!avail.available) return { ...avail, timers: [] };
    const nowMs = now();

    let raw = [];
    const res = await execFile("systemctl", ["list-timers", "--all", "--no-pager", "--full", "--output=json"]);
    if (res.ok) raw = parseTimersList(res.stdout, nowMs);
    else {
      const fb = await execFile("systemctl", ["list-timers", "--all", "--no-pager", "--no-legend", "--full"]);
      raw = parseTimersList(fb.stdout, nowMs);
    }

    const svcNames = raw.map((t) => t.activates).filter(isValidUnitName);
    const timerNames = raw.map((t) => t.unit).filter(isValidUnitName);
    const showMap = await fetchShowMap([...svcNames, ...timerNames]);

    const timers = raw
      .map((t) => {
        const svc = showMap.get(t.activates);
        const tm = showMap.get(t.unit);
        const lastResult = svc?.Result || null;
        const lastFailed = svc?.ActiveState === "failed" || (lastResult && lastResult !== "success");
        return {
          ...t,
          description: tm?.Description || svc?.Description || "",
          serviceState: svc?.ActiveState || null,
          lastResult: lastResult || (svc?.ActiveState === "failed" ? "failed" : "success"),
          lastFailed: Boolean(lastFailed),
          isStack: STACK_UNIT_RE.test(t.unit) || STACK_UNIT_RE.test(t.activates),
        };
      })
      .sort((a, b) => {
        if (a.lastFailed !== b.lastFailed) return a.lastFailed ? -1 : 1;
        if (a.isStack !== b.isStack) return a.isStack ? -1 : 1;
        return a.unit.localeCompare(b.unit);
      });

    return { ...getStatus(), timers };
  }

  async function readJournal({ unit, since = "1h", priority = "all", lines = 200, q = "" } = {}) {
    const avail = checkAvailability();
    if (!avail.available) return { ok: false, status: 503, code: avail.reason, error: "Systemd недоступен на этом хосте" };
    if (!isValidUnitName(unit)) {
      return { ok: false, status: 400, code: "invalid_unit", error: "Некорректное имя юнита" };
    }
    const sinceArg = SINCE_MAP[since] ?? SINCE_MAP["1h"];
    const prioArg = PRIO_MAP[priority] ?? PRIO_MAP.all;
    const limit = Math.max(10, Math.min(500, Number(lines) || 200));

    const args = ["-u", unit, "--since", sinceArg, "-p", prioArg, "-n", String(limit), "--no-pager", "-o", "short-iso"];
    const r = await execFile("journalctl", args);
    const combinedErr = `${r.stderr}\n${r.stdout}`;
    if (isJournalPermissionDenied(combinedErr) || r.errCode === "EACCES") {
      return {
        ok: true,
        unit,
        since: SINCE_MAP[since] ? since : "1h",
        priority: PRIO_MAP[priority] ? priority : "all",
        journalAccess: "denied",
        hintCmd: hintCmd(),
        lines: [],
        total: 0,
        redactedCount: 0,
      };
    }

    const query = String(q ?? "").trim().toLowerCase();
    const rawLines = r.stdout ? r.stdout.split(/\r?\n/).filter((l) => l && !/^--\s*(No entries|Boot|Journal)/i.test(l)) : [];
    const parsed = [];
    let redactedCount = 0;
    for (const rawLine of rawLines) {
      const cleaned = redactSecrets(rawLine);
      const redacted = cleaned !== rawLine;
      if (redacted) redactedCount++;
      if (query && !cleaned.toLowerCase().includes(query)) continue;
      parsed.push({
        text: cleaned,
        level: detectLineLevel(cleaned),
        redacted,
      });
    }

    return {
      ok: true,
      unit,
      since: SINCE_MAP[since] ? since : "1h",
      priority: PRIO_MAP[priority] ? priority : "all",
      journalAccess: "ok",
      hintCmd: null,
      lines: parsed,
      total: parsed.length,
      redactedCount,
    };
  }

  function streamJournal({ unit, priority = "all" } = {}, req, res) {
    const avail = checkAvailability();
    if (!avail.available) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Systemd недоступен на этом хосте", code: avail.reason }));
      return null;
    }
    if (!isValidUnitName(unit)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Некорректное имя юнита", code: "invalid_unit" }));
      return null;
    }
    if (activeStreams.size >= maxStreams) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Достигнут лимит одновременных live-потоков (${maxStreams})`, code: "stream_limit" }));
      return null;
    }

    const prioArg = PRIO_MAP[priority] ?? PRIO_MAP.all;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const child = spawn("journalctl", ["-u", unit, "-f", "-n", "50", "-p", prioArg, "--no-pager", "-o", "short-iso"], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const streamToken = { child, unit };
    activeStreams.add(streamToken);

    let closed = false;
    let buf = "";
    let batch = [];
    let dropped = 0;
    let deniedSent = false;

    const sendEvent = (event, data) => {
      if (closed || res.writableEnded) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {}
    };

    sendEvent("ready", { unit, priority: PRIO_MAP[priority] ? priority : "all" });

    const flush = () => {
      if (closed || (batch.length === 0 && dropped === 0)) return;
      const out = batch;
      const drop = dropped;
      batch = [];
      dropped = 0;
      sendEvent("lines", { lines: out, dropped: drop });
    };

    const batchTimer = setInterval(flush, batchMs);
    batchTimer.unref?.();
    const hbTimer = setInterval(() => {
      if (!closed && !res.writableEnded) {
        try {
          res.write(": ping\n\n");
        } catch {}
      }
    }, 15_000);
    hbTimer.unref?.();

    let killTimer = null;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(batchTimer);
      clearInterval(hbTimer);
      clearTimeout(maxTimer);
      activeStreams.delete(streamToken);
      try {
        if (child && !child.killed && child.exitCode == null) {
          child.kill("SIGTERM");
          killTimer = setTimeout(() => {
            try {
              if (!child.killed && child.exitCode == null) child.kill("SIGKILL");
            } catch {}
          }, 1000);
          killTimer.unref?.();
        }
      } catch {}
      try {
        if (!res.writableEnded) res.end();
      } catch {}
    };

    const maxTimer = setTimeout(() => {
      sendEvent("timeout", { message: "Живой поток остановлен по таймауту (15 мин)" });
      cleanup();
    }, maxStreamMs);
    maxTimer.unref?.();

    const handleDenied = (chunkStr) => {
      if (!deniedSent && isJournalPermissionDenied(chunkStr)) {
        deniedSent = true;
        sendEvent("access_denied", { hintCmd: hintCmd() });
        cleanup();
      }
    };

    child.stdout?.on("data", (chunk) => {
      const s = chunk.toString("utf8");
      handleDenied(s);
      if (closed) return;
      buf += s;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? "";
      for (const rawLine of parts) {
        if (!rawLine || /^--\s*(No entries|Boot|Journal)/i.test(rawLine)) continue;
        if (batch.length >= maxLinesPerBatch) {
          dropped++;
          continue;
        }
        const cleaned = redactSecrets(rawLine);
        batch.push({ text: cleaned, level: detectLineLevel(cleaned), redacted: cleaned !== rawLine });
      }
    });

    child.stderr?.on("data", (chunk) => {
      handleDenied(chunk.toString("utf8"));
    });

    child.on("error", (err) => {
      sendEvent("error", { message: err?.message || "Ошибка запуска journalctl" });
      cleanup();
    });

    child.on("exit", (code) => {
      flush();
      if (!closed) {
        sendEvent("done", { code: code ?? 0 });
        cleanup();
      }
      if (killTimer) clearTimeout(killTimer);
    });

    req.on("close", cleanup);
    res.on("close", cleanup);
    return streamToken;
  }

  async function runUnitAction(unit, action) {
    const avail = checkAvailability();
    if (!avail.available) {
      return { ok: false, status: 503, code: avail.reason, error: "Systemd недоступен на этом хосте" };
    }
    if (!isValidUnitName(unit)) {
      return { ok: false, status: 400, code: "invalid_unit", error: "Некорректное имя юнита" };
    }
    if (!ALLOWED_ACTIONS.has(action)) {
      return { ok: false, status: 400, code: "invalid_action", error: "Допустимы только restart, start или stop" };
    }
    // ЖЁСТКАЯ САМОЗАЩИТА — выполняется ДО проверки allowlist!
    if (isSelfProtected(unit)) {
      return {
        ok: false,
        status: 403,
        code: "self_protected",
        error: "Юнит защищён от обрыва сессии — перезапуск портала выполняется отложенным деплоем.",
      };
    }
    if (!allowlist.has(unit)) {
      return {
        ok: false,
        status: 403,
        code: "not_allowed",
        error: allowlist.size === 0
          ? "Включён режим «Только чтение». Для управления юнитами задайте TELEHARNESS_SYSTEMD_MANAGE_ALLOWLIST."
          : `Юнит ${unit} не входит в разрешённый список управления.`,
      };
    }

    const r = await execFile("systemctl", [action, unit], { timeout: 15_000 });
    if (!r.ok) {
      const tailRes = await readJournal({ unit, since: "15m", priority: "all", lines: 15 });
      return {
        ok: false,
        status: 500,
        code: "action_failed",
        exitCode: r.code,
        error: redactSecrets((r.stderr || r.error || `Команда systemctl ${action} завершилась с кодом ${r.code}`).trim()),
        tail: tailRes.ok ? tailRes.lines : [],
      };
    }
    const showMap = await fetchShowMap([unit]);
    return {
      ok: true,
      unit,
      action,
      state: enrichUnit({ unit }, showMap.get(unit), now()),
    };
  }

  function closeAllStreams() {
    for (const st of [...activeStreams]) {
      try {
        st.child?.kill("SIGTERM");
      } catch {}
    }
    activeStreams.clear();
  }

  return {
    checkAvailability,
    getStatus,
    listUnits,
    listTimers,
    readJournal,
    streamJournal,
    runUnitAction,
    closeAllStreams,
  };
}
