// FEAT-21.2: общие утилиты адаптеров Cross-CLI MCP Control Plane.
// Zero-dep: sha256, безопасное чтение/атомарная запись, классификация и маскирование секретов,
// нормализация MCP-серверов и вычисление канонической сигнатуры для детектора дрейфа.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAX_CONFIG_BYTES = 5 * 1024 * 1024; // 5 МБ (с запасом под .claude.json)
export const SECRET_KEY_RE = /(key|token|secret|password|passwd|auth|cookie|bearer|private|credential)/i;
export const ENV_REF_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

export function sha256Text(text) {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

export function isSecretKey(key, explicitSet) {
  const k = String(key ?? "").trim();
  if (!k) return false;
  if (explicitSet && explicitSet.has(k)) return true;
  return SECRET_KEY_RE.test(k);
}

export function isEnvRef(value) {
  return typeof value === "string" && ENV_REF_RE.test(value.trim());
}

export function maskSecretValue(value) {
  const s = String(value ?? "");
  const tail = s.length >= 6 ? s.slice(-4) : "";
  return { masked: true, hint: tail ? `••••${tail}` : "••••" };
}

export function safeReadTextFile(filePath) {
  if (!filePath || typeof filePath !== "string") {
    return { status: "missing", rawText: "", sha256: null, size: 0 };
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(filePath, flags);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { status: "missing", rawText: "", sha256: null, size: 0 };
    }
    return { status: "read_error", message: err?.message || String(err), rawText: "", sha256: null, size: 0 };
  }
  let size = 0;
  try {
    const stat = fs.fstatSync(fd);
    size = stat.size;
    if (!stat.isFile()) {
      return { status: "read_error", message: "Путь не является обычным файлом", rawText: "", sha256: null, size };
    }
    if (size > MAX_CONFIG_BYTES) {
      return {
        status: "read_error",
        message: `Файл слишком большой (${(size / (1024 * 1024)).toFixed(1)} МБ, лимит 5 МБ)`,
        rawText: "",
        sha256: null,
        size,
      };
    }
    const rawText = fs.readFileSync(fd, "utf8");
    return { status: "ok", rawText, sha256: sha256Text(rawText), size };
  } catch (err) {
    return { status: "read_error", message: err?.message || String(err), rawText: "", sha256: null, size };
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

export function writeFileAtomic(filePath, content, { mode = 0o600 } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`);
  let existed = false;
  let existingMode = mode;
  try {
    const st = fs.statSync(filePath);
    existed = true;
    existingMode = st.mode & 0o777;
  } catch {}
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: existed ? existingMode : mode });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

export function toStringRecord(obj) {
  const out = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k ?? "").trim();
    if (!key || v == null) continue;
    out[key] = String(v);
  }
  return out;
}

export function normalizeServer(name, raw) {
  const rec = raw && typeof raw === "object" ? raw : {};
  let transport = String(rec.transport || rec.type || "").toLowerCase();
  if (transport === "local") transport = "stdio";
  if (transport === "remote") transport = "http";
  if (transport !== "stdio" && transport !== "http" && transport !== "sse") {
    transport = rec.url ? "http" : "stdio";
  }
  const enabled = rec.enabled !== undefined ? Boolean(rec.enabled) : rec.disabled !== true;
  const command = transport === "stdio" ? String(rec.command ?? "").trim() : "";
  const args = transport === "stdio" && Array.isArray(rec.args) ? rec.args.map((a) => String(a)) : [];
  const url = transport !== "stdio" ? String(rec.url ?? "").trim() : "";
  const env = toStringRecord(rec.env);
  const headers = toStringRecord(rec.headers);
  const secretKeys = Array.isArray(rec.secretKeys)
    ? [...new Set(rec.secretKeys.map((k) => String(k).trim()).filter(Boolean))]
    : [];
  return { name: String(name), transport, enabled, command, args, url, env, headers, secretKeys };
}

export function maskKvMapForClient(map, explicitSecretKeys) {
  const explicitSet = explicitSecretKeys instanceof Set ? explicitSecretKeys : new Set(explicitSecretKeys || []);
  const out = {};
  for (const [k, v] of Object.entries(map || {})) {
    const strVal = String(v ?? "");
    if (isEnvRef(strVal)) {
      out[k] = { masked: false, envRef: true, value: strVal };
    } else if (isSecretKey(k, explicitSet)) {
      out[k] = maskSecretValue(strVal);
    } else {
      out[k] = { masked: false, envRef: false, value: strVal };
    }
  }
  return out;
}

export function maskServerForClient(srv) {
  if (!srv) return null;
  const explicitSet = new Set(srv.secretKeys || []);
  return {
    name: srv.name,
    transport: srv.transport,
    enabled: srv.enabled,
    command: srv.command,
    args: [...(srv.args || [])],
    url: srv.url,
    env: maskKvMapForClient(srv.env, explicitSet),
    headers: maskKvMapForClient(srv.headers, explicitSet),
    secretKeys: [...explicitSet],
  };
}

/**
 * Разрешает write-only словарь секретов/env/headers:
 * - { keep: true } → сохраняет текущее значение с диска (existingMap[k])
 * - { remove: true } | null → удаляет ключ
 * - { value: "..." } | "..." → записывает новое значение
 */
export function resolveKvForWrite(incoming, existingMap = {}) {
  const out = {};
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return { ...toStringRecord(existingMap) };
  }
  for (const [rawKey, spec] of Object.entries(incoming)) {
    const k = String(rawKey ?? "").trim();
    if (!k || spec === null || spec === undefined) continue;
    if (typeof spec === "string") {
      out[k] = spec;
      continue;
    }
    if (typeof spec === "object") {
      if (spec.remove === true) continue;
      if (spec.keep === true) {
        if (Object.prototype.hasOwnProperty.call(existingMap, k)) {
          out[k] = String(existingMap[k]);
        }
        continue;
      }
      if (typeof spec.value === "string") {
        out[k] = spec.value;
      }
    }
  }
  return out;
}

// Каноническая сигнатура для сравнения двух серверов без утечки значений секретов.
export function serverCompareSignature(srv) {
  if (!srv) return null;
  const hashMap = (m) => {
    const entries = Object.entries(m || {}).sort(([a], [b]) => a.localeCompare(b));
    return entries.map(([k, v]) => `${k}=${sha256Text(String(v)).slice(0, 12)}`).join("&");
  };
  return JSON.stringify({
    transport: srv.transport,
    enabled: Boolean(srv.enabled),
    command: srv.command || "",
    args: srv.args || [],
    url: srv.url || "",
    env: hashMap(srv.env),
    headers: hashMap(srv.headers),
  });
}

// Структурированный дифф между двумя нормализованными серверами для клиентской локализации (без секретов).
export function diffServerItems(a, b, cliA, cliB) {
  const items = [];
  if (!a || !b) return items;
  if (a.enabled !== b.enabled) {
    items.push({ kind: "enabled", a: cliA, b: cliB, enabledA: Boolean(a.enabled), enabledB: Boolean(b.enabled) });
  }
  if (a.transport !== b.transport) {
    items.push({ kind: "transport", a: cliA, b: cliB, valA: a.transport, valB: b.transport });
  }
  if (a.command !== b.command) {
    items.push({ kind: "command", a: cliA, b: cliB });
  }
  if (JSON.stringify(a.args) !== JSON.stringify(b.args)) {
    items.push({ kind: "args", a: cliA, b: cliB });
  }
  if (a.url !== b.url) {
    items.push({ kind: "url", a: cliA, b: cliB });
  }
  const keysA = Object.keys(a.env || {}).sort();
  const keysB = Object.keys(b.env || {}).sort();
  if (JSON.stringify(keysA) !== JSON.stringify(keysB)) {
    items.push({ kind: "envKeys", a: cliA, b: cliB });
  } else {
    for (const k of keysA) {
      if (a.env[k] !== b.env[k]) {
        items.push({ kind: "envValue", key: k, a: cliA, b: cliB });
        break;
      }
    }
  }
  const hKeysA = Object.keys(a.headers || {}).sort();
  const hKeysB = Object.keys(b.headers || {}).sort();
  if (JSON.stringify(hKeysA) !== JSON.stringify(hKeysB)) {
    items.push({ kind: "headers", a: cliA, b: cliB });
  } else {
    for (const k of hKeysA) {
      if (a.headers[k] !== b.headers[k]) {
        items.push({ kind: "headerValue", key: k, a: cliA, b: cliB });
        break;
      }
    }
  }
  return items;
}

// Возвращает конкретные причины дрейфа между двумя нормализованными серверами (без секретов).
export function diffServerReasons(a, b, labelA, labelB) {
  const reasons = [];
  if (!a || !b) return reasons;
  if (a.enabled !== b.enabled) {
    reasons.push(`статус включения (${labelA}: ${a.enabled ? "вкл" : "выкл"}, ${labelB}: ${b.enabled ? "вкл" : "выкл"})`);
  }
  if (a.transport !== b.transport) {
    reasons.push(`транспорт (${labelA}: ${a.transport}, ${labelB}: ${b.transport})`);
  }
  if (a.command !== b.command) {
    reasons.push(`команда (${labelA} ≠ ${labelB})`);
  }
  if (JSON.stringify(a.args) !== JSON.stringify(b.args)) {
    reasons.push(`аргументы (${labelA} ≠ ${labelB})`);
  }
  if (a.url !== b.url) {
    reasons.push(`URL (${labelA} ≠ ${labelB})`);
  }
  const keysA = Object.keys(a.env || {}).sort();
  const keysB = Object.keys(b.env || {}).sort();
  if (JSON.stringify(keysA) !== JSON.stringify(keysB)) {
    reasons.push(`ключи env (${labelA} ≠ ${labelB})`);
  } else {
    for (const k of keysA) {
      if (a.env[k] !== b.env[k]) {
        reasons.push(`значение env.${k} (${labelA} ≠ ${labelB})`);
        break;
      }
    }
  }
  const hKeysA = Object.keys(a.headers || {}).sort();
  const hKeysB = Object.keys(b.headers || {}).sort();
  if (JSON.stringify(hKeysA) !== JSON.stringify(hKeysB)) {
    reasons.push(`заголовки (${labelA} ≠ ${labelB})`);
  } else {
    for (const k of hKeysA) {
      if (a.headers[k] !== b.headers[k]) {
        reasons.push(`значение header.${k} (${labelA} ≠ ${labelB})`);
        break;
      }
    }
  }
  return reasons;
}

export function extractJsonErrorLine(text, err) {
  const msg = String(err?.message || err || "JSON parse error");
  const posMatch = msg.match(/position\s+(\d+)/i);
  if (posMatch) {
    const idx = Number(posMatch[1]);
    if (Number.isFinite(idx) && idx >= 0) {
      const line = text.slice(0, idx).split(/\r?\n/).length;
      return { line, message: msg };
    }
  }
  const lineMatch = msg.match(/line\s+(\d+)/i);
  if (lineMatch) {
    return { line: Number(lineMatch[1]), message: msg };
  }
  return { line: 1, message: msg };
}

export function scrubSecretsFromText(text, secretValues = []) {
  let out = String(text ?? "");
  for (const val of secretValues) {
    if (typeof val === "string" && val.length >= 4) {
      out = out.split(val).join("••••");
    }
  }
  return out;
}
