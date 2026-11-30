// FEAT-21.2: адаптер ACP MCP-конфига ({ mcpServers: { ... } }, совместимый с lib/acp-chat.js:loadAcpMcpServers).
import { extractJsonErrorLine, normalizeServer, safeReadTextFile } from "./common.js";

export function parseAcpText(rawText) {
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch (err) {
    const { line, message } = extractJsonErrorLine(rawText, err);
    return { ok: false, line, message };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, line: 1, message: "Корень ACP MCP конфига должен быть JSON-объектом" };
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

export function readAcp(filePath) {
  const rd = safeReadTextFile(filePath);
  if (rd.status !== "ok") {
    return { cli: "acp", label: "ACP (портал)", filePath, ...rd, servers: {} };
  }
  const parsed = parseAcpText(rd.rawText);
  if (!parsed.ok) {
    return {
      cli: "acp",
      label: "ACP (портал)",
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
    cli: "acp",
    label: "ACP (портал)",
    filePath,
    status: "ok",
    sha256: rd.sha256,
    rawText: rd.rawText,
    servers: parsed.servers,
  };
}

export function patchAcp(rawText, desiredServers) {
  const baseDoc = rawText && rawText.trim() ? JSON.parse(rawText) : {};
  if (!baseDoc || typeof baseDoc !== "object" || Array.isArray(baseDoc)) {
    throw new Error("Корень ACP MCP конфига должен быть JSON-объектом");
  }
  const prevMap = baseDoc.mcpServers && typeof baseDoc.mcpServers === "object" && !Array.isArray(baseDoc.mcpServers)
    ? baseDoc.mcpServers
    : {};
  const nextMap = {};
  for (const [name, rawSrv] of Object.entries(desiredServers || {})) {
    if (!rawSrv) continue;
    const srv = normalizeServer(name, rawSrv);
    const prev = prevMap[name] && typeof prevMap[name] === "object" ? { ...prevMap[name] } : {};
    if (srv.transport === "stdio") {
      prev.type = "stdio";
      prev.command = srv.command;
      prev.args = [...(srv.args || [])];
      delete prev.url;
      delete prev.headers;
      if (Object.keys(srv.env || {}).length > 0) prev.env = { ...(srv.env || {}) };
      else delete prev.env;
    } else {
      prev.type = srv.transport;
      prev.url = srv.url;
      delete prev.command;
      delete prev.args;
      delete prev.env;
      if (Object.keys(srv.headers || {}).length > 0) prev.headers = { ...(srv.headers || {}) };
      else delete prev.headers;
    }
    if (srv.enabled === false) prev.disabled = true;
    else delete prev.disabled;
    nextMap[name] = prev;
  }
  const outDoc = { ...baseDoc, mcpServers: nextMap };
  const outText = JSON.stringify(outDoc, null, 2) + "\n";
  const check = parseAcpText(outText);
  if (!check.ok) {
    throw new Error(`Round-trip ошибка ACP JSON: ${check.message}`);
  }
  return outText;
}
