// FEAT-20.5 (Task 4.1–4.3): Security audit journal (JSONL per user/day),
// 10 MB rotation, 30/90/365d retention, 200 MB/user & 2 GB total caps,
// non-blocking disk-full degradation with loss counter, tenant view without `cmd`,
// admin query & JSONL export up to 100 000 rows (413 above limit).
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import { collectEnvSecrets, redactText } from "./redact.js";

export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;   // 10 MB
export const DEFAULT_MAX_USER_BYTES = 200 * 1024 * 1024;  // 200 MB
export const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
export const VALID_RETENTION_DAYS = [30, 90, 365];
export const EXPORT_ROW_LIMIT = 100_000;

function safeUserDir(userId) {
  const s = String(userId || "_system").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64);
  return s || "_system";
}

function dayKey(ts) {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function createAuditJournal({
  dataDir,
  retentionDays = 90,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  maxUserBytes = DEFAULT_MAX_USER_BYTES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  envSecrets = collectEnvSecrets(),
  now = () => Date.now(),
  appendFn = appendFileSync,
} = {}) {
  const rootDir = dataDir ? path.join(dataDir, "security", "audit") : null;
  let lost = 0;
  let status = "ok";
  let lastError = null;
  let warnings = []; // [{ userId, oldestKeptDate, at }]
  let retention = VALID_RETENTION_DAYS.includes(retentionDays) ? retentionDays : 90;
  let seq = 0;

  function activeFileFor(uDir, day) {
    const dir = path.join(rootDir, uDir);
    mkdirSync(dir, { recursive: true });
    let idx = 0;
    while (true) {
      const name = idx === 0 ? `${day}.jsonl` : `${day}.${idx}.jsonl`;
      const full = path.join(dir, name);
      if (!existsSync(full)) return full;
      try {
        if (statSync(full).size < maxFileBytes) return full;
      } catch {
        return full;
      }
      idx++;
      if (idx > 999) return full;
    }
  }

  function record(event = {}) {
    const t = event.at || now();
    const entry = {
      id: `${t}-${++seq}`,
      at: t,
      userId: String(event.userId || "_system"),
      userName: event.userName ? String(event.userName) : null,
      chatId: event.chatId ? String(event.chatId) : null,
      engine: event.engine ? String(event.engine) : null,
      kind: String(event.kind || "event"), // command | network | memory_file | request | policy | selftest | codex_gate | sandbox_error
      target: event.target ? redactText(String(event.target), { envSecrets, maxLen: 400 }) : null,
      result: String(event.result || "ok"), // ok | allowed | blocked | denied | pending | applied | rejected | error | interrupted
      reason: event.reason ? redactText(String(event.reason), { envSecrets, maxLen: 400 }) : null,
      reasonCode: event.reasonCode ? String(event.reasonCode) : undefined,
      reasonParams: event.reasonParams && typeof event.reasonParams === "object" ? event.reasonParams : undefined,
      cmd: event.cmd != null ? redactText(String(event.cmd), { envSecrets }) : null,
      meta: event.meta && typeof event.meta === "object" ? event.meta : undefined,
    };
    if (!rootDir) return entry;
    try {
      const uDir = safeUserDir(entry.userId);
      const file = activeFileFor(uDir, dayKey(t));
      appendFn(file, JSON.stringify(entry) + "\n", "utf8");
      if (status === "degraded") {
        // Disk recovered, keep lost count visible until reset/inspect
        status = lost > 0 ? "degraded" : "ok";
      }
    } catch (err) {
      lost++;
      status = "degraded";
      lastError = String(err?.code || err?.message || err);
    }
    return entry;
  }

  function listAllFiles() {
    if (!rootDir || !existsSync(rootDir)) return [];
    const out = [];
    for (const uEntry of readdirSync(rootDir, { withFileTypes: true })) {
      if (!uEntry.isDirectory()) continue;
      const uPath = path.join(rootDir, uEntry.name);
      for (const fEntry of readdirSync(uPath, { withFileTypes: true })) {
        if (!fEntry.isFile() || !fEntry.name.endsWith(".jsonl")) continue;
        const full = path.join(uPath, fEntry.name);
        try {
          const st = statSync(full);
          const day = fEntry.name.slice(0, 10);
          out.push({ userDir: uEntry.name, name: fEntry.name, full, day, size: st.size, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
    return out;
  }

  function sweep() {
    if (!rootDir || !existsSync(rootDir)) return { removed: 0, warnings: [] };
    const t = now();
    const cutoffDay = dayKey(t - retention * 24 * 60 * 60 * 1000);
    let files = listAllFiles();
    let removed = 0;

    // 1. Retention by age
    const kept = [];
    for (const f of files) {
      if (f.day < cutoffDay) {
        try { unlinkSync(f.full); removed++; } catch {}
      } else {
        kept.push(f);
      }
    }
    files = kept;

    // 2. Per-user cap (200 MB)
    const byUser = new Map();
    for (const f of files) {
      if (!byUser.has(f.userDir)) byUser.set(f.userDir, []);
      byUser.get(f.userDir).push(f);
    }
    const newWarnings = [];
    const afterUserCap = [];
    for (const [uDir, uFiles] of byUser) {
      uFiles.sort((a, b) => a.name.localeCompare(b.name));
      let total = uFiles.reduce((acc, x) => acc + x.size, 0);
      let trimmed = false;
      while (total > maxUserBytes && uFiles.length > 1) {
        const oldest = uFiles.shift();
        try { unlinkSync(oldest.full); removed++; } catch {}
        total -= oldest.size;
        trimmed = true;
      }
      if (trimmed && uFiles.length > 0) {
        newWarnings.push({ userId: uDir, oldestKeptDate: uFiles[0].day, at: t });
      }
      for (const f of uFiles) afterUserCap.push(f);
    }

    // 3. Global cap (2 GB)
    afterUserCap.sort((a, b) => a.name.localeCompare(b.name));
    let grandTotal = afterUserCap.reduce((acc, x) => acc + x.size, 0);
    while (grandTotal > maxTotalBytes && afterUserCap.length > 1) {
      const oldest = afterUserCap.shift();
      try { unlinkSync(oldest.full); removed++; } catch {}
      grandTotal -= oldest.size;
    }

    warnings = newWarnings;
    return { removed, warnings: [...warnings] };
  }

  function sanitizeForTenant(entry) {
    const { cmd: _omit, ...rest } = entry;
    return rest;
  }

  function collectMatching({ userId = null, chatId = null, kind = null, result = null, from = null, to = null, search = null, includeCmd = false } = {}) {
    let files = listAllFiles();
    if (userId) {
      const targetDir = safeUserDir(userId);
      files = files.filter((f) => f.userDir === targetDir);
    }
    const fromDay = from ? dayKey(Number(from)) : null;
    const toDay = to ? dayKey(Number(to)) : null;
    if (fromDay) files = files.filter((f) => f.day >= fromDay);
    if (toDay) files = files.filter((f) => f.day <= toDay);
    // Newest first
    files.sort((a, b) => b.name.localeCompare(a.name));

    const q = search ? String(search).trim().toLowerCase() : null;
    const rows = [];
    for (const f of files) {
      let lines;
      try {
        lines = readFileSync(f.full, "utf8").split("\n").filter(Boolean);
      } catch {
        continue;
      }
      for (let i = lines.length - 1; i >= 0; i--) {
        let obj;
        try { obj = JSON.parse(lines[i]); } catch { continue; }
        if (userId && obj.userId !== String(userId)) continue;
        if (chatId && obj.chatId !== String(chatId)) continue;
        if (kind && obj.kind !== kind) continue;
        if (result && obj.result !== result) continue;
        if (from && obj.at < Number(from)) continue;
        if (to && obj.at > Number(to)) continue;
        if (q) {
          const hay = [obj.target, obj.reason, obj.kind, obj.result, obj.engine, obj.userName, includeCmd ? obj.cmd : ""].filter(Boolean).join(" ").toLowerCase();
          if (!hay.includes(q)) continue;
        }
        rows.push(includeCmd ? obj : sanitizeForTenant(obj));
      }
    }
    rows.sort((a, b) => b.at - a.at || String(b.id).localeCompare(String(a.id)));
    return rows;
  }

  function query(opts = {}) {
    const limit = Math.min(500, Math.max(1, Number(opts.limit) || 50));
    const rows = collectMatching(opts);
    let startIdx = 0;
    if (opts.cursor) {
      const idx = rows.findIndex((r) => r.id === opts.cursor);
      if (idx >= 0) startIdx = idx + 1;
    }
    const items = rows.slice(startIdx, startIdx + limit);
    const nextCursor = startIdx + limit < rows.length ? items[items.length - 1]?.id ?? null : null;
    return { items, nextCursor, total: rows.length };
  }

  function exportJsonl(opts = {}) {
    const rows = collectMatching({ ...opts, includeCmd: true });
    if (rows.length > EXPORT_ROW_LIMIT) {
      return {
        ok: false,
        status: 413,
        code: "export_too_large",
        count: rows.length,
        error: `Сузьте период: больше ${EXPORT_ROW_LIMIT.toLocaleString("ru-RU")} записей (${rows.length})`,
      };
    }
    const body = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
    return { ok: true, status: 200, count: rows.length, body };
  }

  function health() {
    return { status, lost, lastError, retentionDays: retention, warnings: [...warnings] };
  }

  function setRetentionDays(days) {
    if (!VALID_RETENTION_DAYS.includes(Number(days))) {
      return { ok: false, error: "Допустимые сроки хранения: 30, 90 или 365 дней" };
    }
    retention = Number(days);
    return { ok: true, retentionDays: retention };
  }

  return {
    record,
    query,
    exportJsonl,
    sweep,
    health,
    setRetentionDays,
  };
}
