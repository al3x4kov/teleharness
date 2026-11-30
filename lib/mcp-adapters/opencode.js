// FEAT-21.2: адаптер OpenCode (opencode.json — поддержка v2 mcp.servers и v1 плоского mcp).
// Сохраняет все остальные поля ($schema, model, providers, policies, permissions, plugins).
import { extractJsonErrorLine, normalizeServer, safeReadTextFile } from "./common.js";

function detectLayout(doc) {
  if (!doc || typeof doc !== "object") return "v2";
  if (doc.mcp && typeof doc.mcp === "object" && !Array.isArray(doc.mcp)) {
    if (doc.mcp.servers && typeof doc.mcp.servers === "object" && !Array.isArray(doc.mcp.servers)) {
      return "v2";
    }
    const keys = Object.keys(doc.mcp);
    if (keys.length > 0 && keys.every((k) => {
      const v = doc.mcp[k];
      return v && typeof v === "object" && ("command" in v || "url" in v || "type" in v);
    })) {
      return "v1";
    }
  }
  // По умолчанию для новых файлов — актуальный формат opencode v2
  return "v2";
}

export function parseOpencodeText(rawText) {
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch (err) {
    const { line, message } = extractJsonErrorLine(rawText, err);
    return { ok: false, line, message };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, line: 1, message: "Корень opencode.json должен быть JSON-объектом" };
  }
  const layout = detectLayout(doc);
  const rawMap = layout === "v2"
    ? (doc.mcp?.servers && typeof doc.mcp.servers === "object" && !Array.isArray(doc.mcp.servers) ? doc.mcp.servers : {})
    : (doc.mcp && typeof doc.mcp === "object" && !Array.isArray(doc.mcp) ? doc.mcp : {});

  const servers = {};
  for (const [name, cfg] of Object.entries(rawMap)) {
    if (!name || !cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
    let command = "";
    let args = [];
    if (Array.isArray(cfg.command) && cfg.command.length > 0) {
      command = String(cfg.command[0]);
      args = cfg.command.slice(1).map(String);
    } else if (typeof cfg.command === "string") {
      command = cfg.command;
      args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
    }
    const enabled = cfg.enabled !== undefined ? Boolean(cfg.enabled) : cfg.disabled !== true;
    const rawType = String(cfg.type || "").toLowerCase();
    const transport = rawType === "remote" || rawType === "http"
      ? "http"
      : rawType === "sse"
        ? "sse"
        : (cfg.url ? "http" : "stdio");
    servers[name] = normalizeServer(name, {
      transport,
      enabled,
      command,
      args,
      url: cfg.url,
      env: cfg.environment || cfg.env,
      headers: cfg.headers,
    });
  }
  return { ok: true, doc, layout, servers };
}

export function readOpencode(filePath) {
  const rd = safeReadTextFile(filePath);
  if (rd.status !== "ok") {
    return { cli: "opencode", label: "OpenCode", filePath, ...rd, layout: "v2", servers: {} };
  }
  const parsed = parseOpencodeText(rd.rawText);
  if (!parsed.ok) {
    return {
      cli: "opencode",
      label: "OpenCode",
      filePath,
      status: "parse_error",
      line: parsed.line,
      message: parsed.message,
      sha256: rd.sha256,
      rawText: rd.rawText,
      layout: "v2",
      servers: {},
    };
  }
  return {
    cli: "opencode",
    label: "OpenCode",
    filePath,
    status: "ok",
    sha256: rd.sha256,
    rawText: rd.rawText,
    layout: parsed.layout,
    servers: parsed.servers,
  };
}

function serializeOpencodeEntry(srv, prevRaw, layout) {
  const base = prevRaw && typeof prevRaw === "object" && !Array.isArray(prevRaw) ? { ...prevRaw } : {};
  if (srv.transport === "stdio") {
    base.type = layout === "v2" ? (base.type === "local" ? "local" : "stdio") : "local";
    base.command = [srv.command, ...(srv.args || [])].filter((x, i) => i === 0 ? Boolean(x) : true);
    delete base.args;
    delete base.url;
    delete base.headers;
    if (Object.keys(srv.env || {}).length > 0) {
      base.environment = { ...(srv.env || {}) };
    } else {
      delete base.environment;
    }
    delete base.env;
  } else {
    base.type = layout === "v2" ? (srv.transport === "sse" ? "sse" : "http") : "remote";
    base.url = srv.url;
    delete base.command;
    delete base.args;
    delete base.environment;
    delete base.env;
    if (Object.keys(srv.headers || {}).length > 0) {
      base.headers = { ...(srv.headers || {}) };
    } else {
      delete base.headers;
    }
  }
  if (layout === "v2") {
    base.disabled = srv.enabled === false;
    delete base.enabled;
  } else {
    base.enabled = srv.enabled !== false;
    delete base.disabled;
  }
  return base;
}

export function patchOpencode(rawText, desiredServers) {
  const hasBase = Boolean(rawText && rawText.trim());
  const baseDoc = hasBase ? JSON.parse(rawText) : {};
  if (!baseDoc || typeof baseDoc !== "object" || Array.isArray(baseDoc)) {
    throw new Error("Корень opencode.json должен быть JSON-объектом");
  }
  const layout = detectLayout(baseDoc);
  const prevMap = layout === "v2"
    ? (baseDoc.mcp?.servers && typeof baseDoc.mcp.servers === "object" ? baseDoc.mcp.servers : {})
    : (baseDoc.mcp && typeof baseDoc.mcp === "object" ? baseDoc.mcp : {});

  const nextMap = {};
  for (const [name, srv] of Object.entries(desiredServers || {})) {
    if (!srv) continue;
    nextMap[name] = serializeOpencodeEntry(normalizeServer(name, srv), prevMap[name], layout);
  }
  const outDoc = { ...baseDoc };
  if (layout === "v2") {
    outDoc.mcp = { ...(baseDoc.mcp && typeof baseDoc.mcp === "object" ? baseDoc.mcp : {}), servers: nextMap };
  } else {
    outDoc.mcp = nextMap;
  }
  const outText = JSON.stringify(outDoc, null, 2) + "\n";
  const check = parseOpencodeText(outText);
  if (!check.ok) {
    throw new Error(`Round-trip ошибка OpenCode JSON: ${check.message}`);
  }
  return outText;
}
