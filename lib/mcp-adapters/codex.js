// FEAT-21.2: адаптер Codex (~/.codex/config.toml).
// Zero-dep структурный парсер, строгий валидатор синтаксиса (с точным номером строки)
// и патчер секций [mcp_servers.<name>], сохраняющий все прочие секции и комментарии байт-в-байт.
import { normalizeServer, safeReadTextFile } from "./common.js";

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === "\"") inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === "\"") inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === "#") return line.slice(0, i);
    }
  }
  return line;
}

function unescapeBasicString(inner, lineNo) {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i++;
    if (i >= inner.length) throw { line: lineNo, message: "Незавершённая escape-последовательность в строке" };
    const esc = inner[i];
    if (esc === "n") out += "\n";
    else if (esc === "r") out += "\r";
    else if (esc === "t") out += "\t";
    else if (esc === "\"") out += "\"";
    else if (esc === "\\") out += "\\";
    else if (esc === "b") out += "\b";
    else if (esc === "f") out += "\f";
    else if (esc === "u") {
      const hex = inner.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw { line: lineNo, message: "Некорректный \\uXXXX escape" };
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else {
      throw { line: lineNo, message: `Неизвестный escape \\${esc}` };
    }
  }
  return out;
}

function parseKeyPath(raw, lineNo) {
  const s = raw.trim();
  if (!s) throw { line: lineNo, message: "Пустое имя ключа/секции" };
  const parts = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i >= s.length) break;
    if (s[i] === "\"") {
      let j = i + 1;
      let closed = false;
      while (j < s.length) {
        if (s[j] === "\\") { j += 2; continue; }
        if (s[j] === "\"") { closed = true; break; }
        j++;
      }
      if (!closed) throw { line: lineNo, message: "Незакрытая двойная кавычка в имени ключа" };
      parts.push(unescapeBasicString(s.slice(i + 1, j), lineNo));
      i = j + 1;
    } else if (s[i] === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) throw { line: lineNo, message: "Незакрытая одинарная кавычка в имени ключа" };
      parts.push(s.slice(i + 1, j));
      i = j + 1;
    } else {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_-]/.test(s[j])) j++;
      if (j === i) throw { line: lineNo, message: `Недопустимый символ в ключе: "${s[i]}"` };
      parts.push(s.slice(i, j));
      i = j;
    }
    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i < s.length) {
      if (s[i] !== ".") throw { line: lineNo, message: `Ожидалась точка в составном ключе, найдено "${s[i]}"` };
      i++;
      while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
      if (i >= s.length) throw { line: lineNo, message: "Лишняя точка в конце ключа" };
    }
  }
  return parts;
}

function splitTopLevel(str, sep, lineNo) {
  const items = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  let depthBracket = 0;
  let depthBrace = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inDouble) {
      cur += ch;
      if (ch === "\\" && i + 1 < str.length) { cur += str[++i]; continue; }
      if (ch === "\"") inDouble = false;
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "\"") { inDouble = true; cur += ch; continue; }
    if (ch === "'") { inSingle = true; cur += ch; continue; }
    if (ch === "[") { depthBracket++; cur += ch; continue; }
    if (ch === "]") {
      depthBracket--;
      if (depthBracket < 0) throw { line: lineNo, message: "Лишняя закрывающая скобка ]" };
      cur += ch;
      continue;
    }
    if (ch === "{") { depthBrace++; cur += ch; continue; }
    if (ch === "}") {
      depthBrace--;
      if (depthBrace < 0) throw { line: lineNo, message: "Лишняя закрывающая скобка }" };
      cur += ch;
      continue;
    }
    if (ch === sep && depthBracket === 0 && depthBrace === 0) {
      items.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (inSingle || inDouble) throw { line: lineNo, message: "Незакрытая строка" };
  if (depthBracket !== 0) throw { line: lineNo, message: "Незакрытый массив [...]" };
  if (depthBrace !== 0) throw { line: lineNo, message: "Незакрытая inline-таблица {...}" };
  items.push(cur);
  return items;
}

function parseValue(raw, lineNo) {
  const s = raw.trim();
  if (!s) throw { line: lineNo, message: "Пустое значение" };
  if (s.startsWith("\"")) {
    if (!s.endsWith("\"") || s.length < 2) throw { line: lineNo, message: "Незакрытая строка в двойных кавычках" };
    // Проверяем отсутствие неэкранированной кавычки внутри
    let i = 1;
    while (i < s.length - 1) {
      if (s[i] === "\\") { i += 2; continue; }
      if (s[i] === "\"") throw { line: lineNo, message: "Лишний текст после закрывающей кавычки" };
      i++;
    }
    if (i !== s.length - 1) throw { line: lineNo, message: "Незакрытая строка в двойных кавычках" };
    return unescapeBasicString(s.slice(1, -1), lineNo);
  }
  if (s.startsWith("'")) {
    const closeIdx = s.indexOf("'", 1);
    if (closeIdx !== s.length - 1) throw { line: lineNo, message: "Незакрытая строка в одинарных кавычках" };
    return s.slice(1, -1);
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(s)) {
    return Number(s.replace(/_/g, ""));
  }
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) throw { line: lineNo, message: "Незакрытый массив" };
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const parts = splitTopLevel(inner, ",", lineNo);
    const out = [];
    for (let idx = 0; idx < parts.length; idx++) {
      const piece = parts[idx].trim();
      if (!piece) {
        if (idx === parts.length - 1) continue; // trailing comma allowed in TOML arrays
        throw { line: lineNo, message: "Пустой элемент в массиве" };
      }
      out.push(parseValue(piece, lineNo));
    }
    return out;
  }
  if (s.startsWith("{")) {
    if (!s.endsWith("}")) throw { line: lineNo, message: "Незакрытая inline-таблица" };
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    const parts = splitTopLevel(inner, ",", lineNo);
    for (const part of parts) {
      const p = part.trim();
      if (!p) throw { line: lineNo, message: "Пустая пара в inline-таблице" };
      const eqIdx = findTopLevelEquals(p);
      if (eqIdx < 0) throw { line: lineNo, message: "Отсутствует '=' в inline-таблице" };
      const kParts = parseKeyPath(p.slice(0, eqIdx), lineNo);
      const val = parseValue(p.slice(eqIdx + 1), lineNo);
      assignNested(obj, kParts, val, lineNo);
    }
    return obj;
  }
  throw { line: lineNo, message: `Некорректное значение TOML: ${s.slice(0, 40)}` };
}

function findTopLevelEquals(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === "\"") inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === "\"") inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === "=") return i;
    }
  }
  return -1;
}

function assignNested(target, keyParts, value, lineNo) {
  let cur = target;
  for (let i = 0; i < keyParts.length - 1; i++) {
    const k = keyParts[i];
    if (cur[k] == null) cur[k] = {};
    if (typeof cur[k] !== "object" || Array.isArray(cur[k])) {
      throw { line: lineNo, message: `Конфликт типов ключа "${k}"` };
    }
    cur = cur[k];
  }
  const last = keyParts[keyParts.length - 1];
  if (Object.prototype.hasOwnProperty.call(cur, last)) {
    throw { line: lineNo, message: `Дублирующийся ключ "${last}"` };
  }
  cur[last] = value;
}

function balanceDelta(str) {
  let inSingle = false;
  let inDouble = false;
  let bracket = 0;
  let brace = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === "\"") inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === "\"") inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === "[") bracket++;
      else if (ch === "]") bracket--;
      else if (ch === "{") brace++;
      else if (ch === "}") brace--;
    }
  }
  return { bracket, brace, unclosedQuote: inSingle || inDouble };
}

export function parseTomlStrict(rawText) {
  const lines = String(rawText ?? "").split(/\r?\n/);
  const root = {};
  let currentTable = root;
  const seenTables = new Set();

  try {
    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const cleaned = stripComment(lines[i]).trim();
      if (!cleaned) continue;

      if (cleaned.startsWith("[")) {
        const isArrayTable = cleaned.startsWith("[[");
        if (isArrayTable) {
          if (!cleaned.endsWith("]]")) {
            throw { line: lineNo, message: "Незакрытый заголовок таблицы массива [[...]]" };
          }
          const inner = cleaned.slice(2, -2).trim();
          const parts = parseKeyPath(inner, lineNo);
          let cur = root;
          for (let j = 0; j < parts.length - 1; j++) {
            const p = parts[j];
            if (cur[p] == null) cur[p] = {};
            if (Array.isArray(cur[p])) cur = cur[p][cur[p].length - 1];
            else cur = cur[p];
          }
          const last = parts[parts.length - 1];
          if (!Array.isArray(cur[last])) cur[last] = [];
          const nextObj = {};
          cur[last].push(nextObj);
          currentTable = nextObj;
          continue;
        }
        if (!cleaned.endsWith("]")) {
          throw { line: lineNo, message: "Незакрытый заголовок секции [...]" };
        }
        const inner = cleaned.slice(1, -1).trim();
        const parts = parseKeyPath(inner, lineNo);
        const tableKey = JSON.stringify(parts);
        if (seenTables.has(tableKey)) {
          throw { line: lineNo, message: `Дублирующаяся секция [${inner}]` };
        }
        seenTables.add(tableKey);
        let cur = root;
        for (const p of parts) {
          if (cur[p] == null) cur[p] = {};
          if (typeof cur[p] !== "object" || Array.isArray(cur[p])) {
            throw { line: lineNo, message: `Конфликт секции [${inner}] с существующим значением` };
          }
          cur = cur[p];
        }
        currentTable = cur;
        continue;
      }

      const eqIdx = findTopLevelEquals(cleaned);
      if (eqIdx < 0) {
        throw { line: lineNo, message: `Ожидалось "ключ = значение", получено "${cleaned.slice(0, 40)}"` };
      }
      const keyParts = parseKeyPath(cleaned.slice(0, eqIdx), lineNo);
      let valStr = cleaned.slice(eqIdx + 1).trim();
      let bal = balanceDelta(valStr);
      // Многострочный массив [...]
      while (bal.bracket > 0 && !bal.unclosedQuote && i + 1 < lines.length) {
        i++;
        const nextClean = stripComment(lines[i]).trim();
        if (nextClean) valStr += " " + nextClean;
        bal = balanceDelta(valStr);
      }
      const value = parseValue(valStr, lineNo);
      assignNested(currentTable, keyParts, value, lineNo);
    }
    return { ok: true, doc: root };
  } catch (err) {
    if (err && typeof err.line === "number") {
      return { ok: false, line: err.line, message: err.message || "Синтаксическая ошибка TOML" };
    }
    return { ok: false, line: 1, message: err?.message || String(err) };
  }
}

export function parseCodexText(rawText) {
  const parsed = parseTomlStrict(rawText);
  if (!parsed.ok) return parsed;
  const rawMap = parsed.doc.mcp_servers && typeof parsed.doc.mcp_servers === "object" && !Array.isArray(parsed.doc.mcp_servers)
    ? parsed.doc.mcp_servers
    : {};
  const servers = {};
  for (const [name, cfg] of Object.entries(rawMap)) {
    if (!name || !cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
    const transport = cfg.url ? (cfg.type === "sse" ? "sse" : "http") : "stdio";
    servers[name] = normalizeServer(name, {
      transport,
      enabled: cfg.enabled !== undefined ? Boolean(cfg.enabled) : cfg.disabled !== true,
      command: cfg.command,
      args: cfg.args,
      url: cfg.url,
      env: cfg.env,
      headers: cfg.http_headers || cfg.headers,
    });
  }
  return { ok: true, doc: parsed.doc, servers };
}

export function readCodex(filePath) {
  const rd = safeReadTextFile(filePath);
  if (rd.status !== "ok") {
    return { cli: "codex", label: "Codex", filePath, ...rd, servers: {} };
  }
  const parsed = parseCodexText(rd.rawText);
  if (!parsed.ok) {
    return {
      cli: "codex",
      label: "Codex",
      filePath,
      status: "parse_error",
      line: parsed.line,
      message: parsed.message,
      sha256: rd.sha256,
      rawText: rd.rawText,
      servers: {},
    };
  }
  return {
    cli: "codex",
    label: "Codex",
    filePath,
    status: "ok",
    sha256: rd.sha256,
    rawText: rd.rawText,
    servers: parsed.servers,
  };
}

function formatTomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(String(key));
}

function formatTomlString(val) {
  return JSON.stringify(String(val ?? ""));
}

function serializeCodexBlock(name, rawSrv) {
  const srv = normalizeServer(name, rawSrv);
  const key = formatTomlKey(name);
  const lines = [`[mcp_servers.${key}]`];
  if (srv.transport === "stdio") {
    lines.push(`command = ${formatTomlString(srv.command)}`);
    lines.push(`args = [${(srv.args || []).map(formatTomlString).join(", ")}]`);
  } else {
    lines.push(`url = ${formatTomlString(srv.url)}`);
    if (srv.transport === "sse") lines.push(`type = "sse"`);
  }
  if (srv.enabled === false) {
    lines.push("enabled = false");
  }
  const envEntries = Object.entries(srv.env || {});
  if (srv.transport === "stdio" && envEntries.length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${key}.env]`);
    for (const [k, v] of envEntries) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  }
  const headerEntries = Object.entries(srv.headers || {});
  if (srv.transport !== "stdio" && headerEntries.length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${key}.http_headers]`);
    for (const [k, v] of headerEntries) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  }
  return lines.join("\n");
}

function isMcpServerSectionHeader(line) {
  const cleaned = stripComment(line).trim();
  if (!cleaned.startsWith("[") || cleaned.startsWith("[[") || !cleaned.endsWith("]")) return false;
  try {
    const parts = parseKeyPath(cleaned.slice(1, -1), 1);
    return parts[0] === "mcp_servers";
  } catch {
    return false;
  }
}

export function patchCodex(rawText, desiredServers) {
  if (rawText && rawText.trim()) {
    const preCheck = parseCodexText(rawText);
    if (!preCheck.ok) {
      throw new Error(`Нельзя патчить битый TOML (строка ${preCheck.line}): ${preCheck.message}`);
    }
  }
  const eol = rawText && rawText.includes("\r\n") ? "\r\n" : "\n";
  const keptLines = [];
  if (rawText && rawText.length > 0) {
    const lines = rawText.split(/\r?\n/);
    let skipping = false;
    for (const line of lines) {
      const cleaned = stripComment(line).trim();
      if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
        skipping = isMcpServerSectionHeader(line);
      }
      if (!skipping) keptLines.push(line);
    }
  }
  // Убираем лишние пустые строки на конце перед добавлением новых секций
  while (keptLines.length > 0 && keptLines[keptLines.length - 1].trim() === "") {
    keptLines.pop();
  }
  const blocks = [];
  for (const [name, srv] of Object.entries(desiredServers || {})) {
    if (!srv) continue;
    blocks.push(serializeCodexBlock(name, srv));
  }
  const parts = [];
  if (keptLines.length > 0) parts.push(keptLines.join("\n"));
  if (blocks.length > 0) parts.push(blocks.join("\n\n"));
  const outText = (parts.join("\n\n") + (parts.length > 0 ? "\n" : "")).replace(/\n/g, eol);

  // Обязательная round-trip валидация до записи
  const check = parseCodexText(outText);
  if (!check.ok) {
    throw new Error(`Round-trip ошибка Codex TOML (строка ${check.line}): ${check.message}`);
  }
  return outText;
}
