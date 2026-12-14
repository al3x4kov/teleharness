#!/usr/bin/env node
// Stealth Browser MCP Server (stdio JSON-RPC 2.0).
// Проксирует вызовы в Teleharness BrowserHub (Patchright headful + 20+ изолированных BrowserContext
// + интерактивный стриминг в чат). При отсутствии запущенного портала работает автономно через локальный BrowserHub.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserHub, parseBrowserHeadlessEnv } from "../lib/browser-hub.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, "..");

export const MCP_SERVER_INFO = {
  name: "teleharness-stealth-browser",
  version: "1.0.0",
};

export const BROWSER_TOOLS = [
  {
    name: "browser_navigate",
    description: "Open a URL in this isolated stealth browser session (streams live into Teleharness chat).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target http:// or https:// URL" },
        useSavedCookies: { type: "boolean", description: "Load saved cookies profile if available" },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_navigate_back",
    description: "Go back to the previous page in browser history.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_snapshot",
    description: "Capture compact interactive DOM snapshot with element refs (e1, e2, ...) and page text excerpt.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_click",
    description: "Click an element by snapshot ref (e.g. 'e3'), CSS selector, or visible text.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        selector: { type: "string" },
        element: { type: "string" },
        button: { type: "string", enum: ["left", "right", "middle"] },
      },
    },
  },
  {
    name: "browser_hover",
    description: "Hover over an element by ref, selector, or text.",
    inputSchema: {
      type: "object",
      properties: { ref: { type: "string" }, selector: { type: "string" }, element: { type: "string" } },
    },
  },
  {
    name: "browser_type",
    description: "Type text into an input element (or focused element).",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        selector: { type: "string" },
        element: { type: "string" },
        text: { type: "string" },
        submit: { type: "boolean" },
        slowly: { type: "boolean" },
      },
      required: ["text"],
    },
  },
  {
    name: "browser_press_key",
    description: "Press a keyboard key (e.g. Enter, Escape, Tab, ArrowDown).",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
    },
  },
  {
    name: "browser_select_option",
    description: "Select option(s) in a <select> element.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        selector: { type: "string" },
        values: { type: "array", items: { type: "string" } },
      },
      required: ["values"],
    },
  },
  {
    name: "browser_fill_form",
    description: "Fill multiple form fields at once.",
    inputSchema: {
      type: "object",
      properties: {
        fields: {
          type: "array",
          items: {
            type: "object",
            properties: {
              ref: { type: "string" },
              selector: { type: "string" },
              type: { type: "string" },
              value: {},
            },
          },
        },
      },
      required: ["fields"],
    },
  },
  {
    name: "browser_wait_for",
    description: "Wait for text to appear/disappear or wait for seconds.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        textGone: { type: "string" },
        time: { type: "number" },
      },
    },
  },
  {
    name: "browser_evaluate",
    description: "Evaluate a JavaScript function in the page context.",
    inputSchema: {
      type: "object",
      properties: { function: { type: "string" } },
      required: ["function"],
    },
  },
  {
    name: "browser_take_screenshot",
    description: "Take a screenshot of the current page.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["jpeg", "png"] },
        fullPage: { type: "boolean" },
      },
    },
  },
  {
    name: "browser_tabs",
    description: "List, open, select, or close tabs in this browser session.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "new", "select", "close"] },
        index: { type: "number" },
      },
      required: ["action"],
    },
  },
  {
    name: "browser_resize",
    description: "Resize the browser viewport.",
    inputSchema: {
      type: "object",
      properties: { width: { type: "number" }, height: { type: "number" } },
      required: ["width", "height"],
    },
  },
  {
    name: "browser_console_messages",
    description: "Return recent console messages from the page.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_network_requests",
    description: "Return recent network responses from the page.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_close",
    description: "Close this browser session and notify the user that live streaming has ended.",
    inputSchema: { type: "object", properties: {} },
  },
];

function readBridgeToken() {
  if (process.env.TELEHARNESS_BROWSER_HUB_TOKEN) return process.env.TELEHARNESS_BROWSER_HUB_TOKEN.trim();
  const dataDir = process.env.TELEHARNESS_DATA_DIR || path.join(APP_ROOT, "data");
  const tokenFile = path.join(dataDir, "browser-hub-token");
  try {
    return readFileSync(tokenFile, "utf8").trim();
  } catch {
    return "";
  }
}

export class StealthBrowserMcpRuntime {
  #hubUrl;
  #token;
  #chatSessionId;
  #localHub = null;
  #driver;
  #sessionId = null;
  #mode = null; // "remote" | "local"

  constructor({
    hubUrl = process.env.TELEHARNESS_BROWSER_HUB_URL || "http://127.0.0.1:4170",
    token = readBridgeToken(),
    chatSessionId = process.env.TELEHARNESS_CHAT_SESSION_ID || null,
    driver = null,
    localHub = null,
  } = {}) {
    this.#hubUrl = String(hubUrl || "").replace(/\/+$/, "");
    this.#token = String(token || "");
    this.#chatSessionId = chatSessionId || null;
    this.#driver = driver;
    this.#localHub = localHub;
  }

  async #ensureSession({ label = "", useSavedCookies = undefined } = {}) {
    if (this.#sessionId) return this.#sessionId;

    if (!this.#token) this.#token = readBridgeToken();

    const payload = {
      chatSessionId: this.#chatSessionId,
      label,
      ...(useSavedCookies !== undefined ? { useSavedCookies: Boolean(useSavedCookies) } : {}),
    };

    // 1. Попытка подключиться к портальному BrowserHub (для стриминга в чат)
    if (!this.#localHub && this.#hubUrl && this.#token) {
      try {
        const res = await fetch(`${this.#hubUrl}/teleharness/api/browser/bridge/session`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-teleharness-browser-token": this.#token,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.id) {
            this.#sessionId = data.id;
            this.#mode = "remote";
            return this.#sessionId;
          }
        }
      } catch {}
    }

    // 2. Автономный fallback через локальный BrowserHub (Patchright headful)
    if (!this.#localHub) {
      this.#localHub = new BrowserHub({
        driver: this.#driver,
        dataDir: process.env.TELEHARNESS_DATA_DIR || path.join(APP_ROOT, "data"),
        headless: parseBrowserHeadlessEnv(process.env),
      });
    }
    const created = await this.#localHub.createSession(payload);
    if (!created.ok) throw new Error(created.error || "Failed to start browser session");
    this.#sessionId = created.session.id;
    this.#mode = "local";
    return this.#sessionId;
  }

  async callTool(name, args = {}) {
    if (name === "browser_close") {
      const sid = this.#sessionId;
      await this.close("agent_closed");
      return {
        content: [{ type: "text", text: JSON.stringify({ closed: true, sessionId: sid }) + (sid ? `\n[browser-session:${sid}]` : "") }],
      };
    }

    const label = name === "browser_navigate" && args?.url ? String(args.url) : name;
    const useSavedCookies = args?.useSavedCookies === undefined ? undefined : Boolean(args.useSavedCookies);
    const sid = await this.#ensureSession({ label, useSavedCookies });

    let out;
    if (this.#mode === "remote") {
      const res = await fetch(`${this.#hubUrl}/teleharness/api/browser/bridge/session/${encodeURIComponent(sid)}/exec`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-teleharness-browser-token": this.#token,
        },
        body: JSON.stringify({ tool: name, args }),
        signal: AbortSignal.timeout(45_000),
      });
      out = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !out?.ok) {
        let errText = out?.error || "Browser error";
        if (out?.code === "session_ended" || out?.code === "session_not_found") {
          this.#sessionId = null;
          errText += " (сессия сброшена — следующий вызов browser_navigate откроет новую сессию)";
        }
        return {
          isError: true,
          content: [{ type: "text", text: `${errText}\n[browser-session:${sid}]` }],
        };
      }
    } else {
      out = await this.#localHub.execTool(sid, name, args);
      if (!out?.ok) {
        let errText = out?.error || "Browser error";
        if (out?.code === "session_ended" || out?.code === "session_not_found") {
          this.#sessionId = null;
          errText += " (сессия сброшена — следующий вызов browser_navigate откроет новую сессию)";
        }
        return {
          isError: true,
          content: [{ type: "text", text: `${errText}\n[browser-session:${sid}]` }],
        };
      }
    }

    if (name === "browser_take_screenshot" && out.result?.data) {
      return {
        content: [
          { type: "image", data: out.result.data, mimeType: out.result.mime || "image/jpeg" },
          { type: "text", text: `[browser-session:${sid}]` },
        ],
      };
    }

    return {
      content: [
        {
          type: "text",
          text: `${JSON.stringify(out.result ?? { ok: true }, null, 2)}\n[browser-session:${sid}]`,
        },
      ],
    };
  }

  async close(reason = "mcp_exit") {
    const sid = this.#sessionId;
    this.#sessionId = null;
    if (!sid) {
      if (this.#localHub) await this.#localHub.shutdown().catch(() => {});
      return;
    }
    if (this.#mode === "remote") {
      await fetch(`${this.#hubUrl}/teleharness/api/browser/bridge/session/${encodeURIComponent(sid)}?reason=${encodeURIComponent(reason)}`, {
        method: "DELETE",
        headers: { "x-teleharness-browser-token": this.#token },
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    } else if (this.#localHub) {
      await this.#localHub.endSession(sid, reason).catch(() => {});
      await this.#localHub.shutdown().catch(() => {});
    }
  }

  async handleRpc(msg) {
    if (!msg || typeof msg !== "object") return null;
    const { id, method, params } = msg;
    if (method === "notifications/initialized" || id === undefined) return null;

    try {
      if (method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: MCP_SERVER_INFO,
          },
        };
      }
      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }
      if (method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: BROWSER_TOOLS } };
      }
      if (method === "tools/call") {
        const name = String(params?.name || "");
        if (!BROWSER_TOOLS.some((t) => t.name === name)) {
          return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
        }
        const res = await this.callTool(name, params?.arguments || {});
        return { jsonrpc: "2.0", id, result: res };
      }
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (err) {
      return { jsonrpc: "2.0", id, error: { code: -32603, message: err?.message || "Internal error" } };
    }
  }
}

// Запуск как CLI MCP stdio-сервер (только если запущен напрямую)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const runtime = new StealthBrowserMcpRuntime();
  let buf = "";
  const writeMsg = (obj) => {
    if (!obj) return;
    process.stdout.write(JSON.stringify(obj) + "\n");
  };

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      void runtime.handleRpc(msg).then(writeMsg);
    }
  });

  const cleanup = () => {
    void runtime.close("mcp_exit").finally(() => process.exit(0));
  };
  process.stdin.on("end", cleanup);
  process.on("SIGTERM", cleanup);
  process.on("SIGINT", cleanup);
}
