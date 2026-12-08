// Тесты MCP-сервера bin/teleharness-browser-mcp.mjs (JSON-RPC 2.0 initialize,
// tools/list, tools/call через локальный bridge и автономный fallback).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserHub } from "../lib/browser-hub.js";
import { createBrowserBridgeHandler } from "../routes/browser.js";
import { StealthBrowserMcpRuntime, BROWSER_TOOLS } from "../bin/teleharness-browser-mcp.mjs";

function fakeDriver() {
  return {
    async launch() {
      let connected = true;
      return {
        isConnected: () => connected,
        async newContext() {
          let url = "about:blank";
          return {
            async newPage() {
              return {
                url: () => url,
                title: async () => `Page ${url}`,
                isClosed: () => false,
                on: () => {},
                async goto(u) { url = u; },
                async goBack() { url = "https://back.example"; },
                async reload() {},
                async setViewportSize() {},
                async screenshot() { return Buffer.from("PNG"); },
                async evaluate() {
                  return {
                    url,
                    title: `Page ${url}`,
                    elements: [{ ref: "e1", role: "button", tag: "button", label: "Login" }],
                    textExcerpt: "Welcome",
                  };
                },
                locator() { return { first: () => ({ click: async () => {}, hover: async () => {}, fill: async () => {}, selectOption: async () => {} }) }; },
                getByText() { return this.locator(); },
                mouse: { move: async () => {}, down: async () => {}, up: async () => {}, click: async () => {}, wheel: async () => {} },
                keyboard: { insertText: async () => {}, press: async () => {}, down: async () => {}, up: async () => {} },
                async close() {},
              };
            },
            async newCDPSession() { return { on: () => {}, send: async () => ({}), detach: async () => {} }; },
            async storageState() { return { cookies: [], origins: [] }; },
            async close() {},
          };
        },
        async close() { connected = false; },
      };
    },
  };
}

test("Browser MCP JSON-RPC: initialize, tools/list и tools/call через HTTP bridge с маркером [browser-session:<id>]", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "th-bmcp-"));
  const hub = new BrowserHub({ dataDir: tmp, driver: fakeDriver() });
  const sendJson = (res, st, data) => {
    res.writeHead(st, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const readJsonBody = (req) => new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve(null); } });
  });
  const bridge = createBrowserBridgeHandler({ hub: () => hub, sendJson, readJsonBody });
  const server = http.createServer((req, res) => bridge(req, res, new URL(req.url, "http://localhost")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  const mcp = new StealthBrowserMcpRuntime({
    hubUrl: `http://127.0.0.1:${port}`,
    token: hub.getBridgeToken(),
    chatSessionId: "chat-mcp-1",
  });
  try {
    const init = await mcp.handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(init.result.serverInfo.name, "teleharness-stealth-browser");

    const listed = await mcp.handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.equal(listed.result.tools.length, BROWSER_TOOLS.length);
    assert.ok(listed.result.tools.some((t) => t.name === "browser_navigate"));
    assert.ok(listed.result.tools.some((t) => t.name === "browser_snapshot"));

    const nav = await mcp.handleRpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "browser_navigate", arguments: { url: "https://example.com" } },
    });
    assert.equal(nav.result.isError, undefined);
    const outText = nav.result.content[0].text;
    assert.match(outText, /\[browser-session:[A-Za-z0-9_-]+\]/, "вывод содержит маркер сессии для привязки стрима в чате");
    assert.equal(hub.status().activeSessions, 1);

    const snap = await mcp.handleRpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "browser_snapshot", arguments: {} },
    });
    assert.match(snap.result.content[0].text, /"ref":\s*"e1"/);

    const closed = await mcp.handleRpc({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "browser_close", arguments: {} },
    });
    assert.match(closed.result.content[0].text, /closed|закры/i);
    assert.equal(hub.status().activeSessions, 0);
  } finally {
    await mcp.close();
    await new Promise((r) => server.close(r));
    await hub.shutdown();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Browser MCP JSON-RPC: автономный локальный fallback без запущенного портала", async () => {
  const mcp = new StealthBrowserMcpRuntime({
    hubUrl: "http://127.0.0.1:1",
    token: "",
    driver: fakeDriver(),
  });
  try {
    const nav = await mcp.handleRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "browser_navigate", arguments: { url: "https://offline.example" } },
    });
    assert.equal(nav.result.isError, undefined);
    assert.match(nav.result.content[0].text, /https:\/\/offline\.example/);
  } finally {
    await mcp.close();
  }
});
