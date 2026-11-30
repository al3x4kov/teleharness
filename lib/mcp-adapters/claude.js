// FEAT-21.2: адаптер Claude Code (~/.claude.json).
// Читает и патчит ТОЛЬКО ключ mcpServers, сохраняя все остальные поля (80+ КБ, projects, oauthAccount).
import { extractJsonErrorLine, normalizeServer, safeReadTextFile } from "./common.js";

export function parseClaudeText(rawText) {
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch (err) {
    const { line, message } = extractJsonErrorLine(rawText, err);
    return { ok: false, line, message };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, line: 1, message: "Корень .claude.json должен быть JSON-объектом" };
  }
  const rawMap = doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers)
    ? doc.mcpServers
    : {};
  const servers = {};
  for (const [name, cfg] of Object.entries(rawMap)) {
    if (!name || !cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
    servers[name] = normalizeServer(name, {
      type: cfg.type || (cfg.url ? "http" : "stdio"),
      command: cfg.command,
      args: cfg.args,
      url: cfg.url,
      env: cfg.env,
      headers: cfg.headers,
      disabled: cfg.disabled === true,
    });
  }
  return { ok: true, doc, servers };
}

export function readClaude(filePath) {
  const rd = safeReadTextFile(filePath);
  if (rd.status !== "ok") {
    return { cli: "claude", label: "Claude Code", filePath, ...rd, servers: {} };
  }
  const parsed = parseClaudeText(rd.rawText);
  if (!parsed.ok) {
    return {
      cli: "claude",
      label: "Claude Code",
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
    cli: "claude",
    label: "Claude Code",
    filePath,
    status: "ok",
    sha256: rd.sha256,
    rawText: rd.rawText,
    servers: parsed.servers,
  };
}

function serializeClaudeEntry(srv, prevRaw) {
  const base = prevRaw && typeof prevRaw === "object" && !Array.isArray(prevRaw) ? { ...prevRaw } : {};
  if (srv.transport === "stdio") {
    base.type = "stdio";
    base.command = srv.command;
    base.args = [...(srv.args || [])];
    delete base.url;
    delete base.headers;
    if (Object.keys(srv.env || {}).length > 0 || base.env) {
      base.env = { ...(srv.env || {}) };
    }
  } else {
    base.type = srv.transport; // "http" | "sse"
    base.url = srv.url;
    delete base.command;
    delete base.args;
    delete base.env;
    if (Object.keys(srv.headers || {}).length > 0 || base.headers) {
      base.headers = { ...(srv.headers || {}) };
    }
  }
  if (srv.enabled === false) {
    base.disabled = true;
  } else {
    delete base.disabled;
  }
  return base;
}

export function patchClaude(rawText, desiredServers) {
  const baseDoc = rawText && rawText.trim() ? JSON.parse(rawText) : {};
  if (!baseDoc || typeof baseDoc !== "object" || Array.isArray(baseDoc)) {
    throw new Error("Корень .claude.json должен быть JSON-объектом");
  }
  const prevMap = baseDoc.mcpServers && typeof baseDoc.mcpServers === "object" && !Array.isArray(baseDoc.mcpServers)
    ? baseDoc.mcpServers
    : {};
  const nextMap = {};
  for (const [name, srv] of Object.entries(desiredServers || {})) {
    if (!srv) continue;
    nextMap[name] = serializeClaudeEntry(normalizeServer(name, srv), prevMap[name]);
  }
  const outDoc = { ...baseDoc, mcpServers: nextMap };
  const outText = JSON.stringify(outDoc, null, 2) + "\n";
  // Round-trip validation before write
  const check = parseClaudeText(outText);
  if (!check.ok) {
    throw new Error(`Round-trip ошибка Claude JSON: ${check.message}`);
  }
  return outText;
}
