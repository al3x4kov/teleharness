#!/usr/bin/env node
// FEAT-20.5 (Task 4.5): Minimal zero-dependency stdio MCP server exposing
// `teleharness_shell` for tenant Codex turns. Every command runs strictly inside
// createSandboxEngine() — NEVER directly on the host.
import { createInterface } from "node:readline";
import path from "node:path";
import { createSandboxEngine, USER_FAIL_CLOSED_TEXT } from "../../../lib/security/sandbox.js";

const SANDBOX_NAME = process.env.TELEHARNESS_SANDBOX_NAME || "";
const SANDBOX_HOME = process.env.TELEHARNESS_SANDBOX_HOME || "";
const SANDBOX_NETWORK = process.env.TELEHARNESS_SANDBOX_NETWORK || "none";
const EGRESS_TOKEN = process.env.TELEHARNESS_EGRESS_TOKEN || null;
const SANDBOX_TIMEOUT = Number(process.env.TELEHARNESS_SANDBOX_TIMEOUT || 180);

const engine = createSandboxEngine();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleRequest(req) {
  const { id, method, params } = req || {};
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "teleharness-shell", version: "1.0.0" },
      },
    });
  }
  if (method === "notifications/initialized" || id === undefined) return;
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "teleharness_shell",
            description: "Run a shell command inside the user's isolated Teleharness sandbox container.",
            inputSchema: {
              type: "object",
              properties: {
                command: { type: "string", description: "POSIX shell command to execute inside the sandbox" },
                cwd: { type: "string", description: "Optional working directory inside the user's workspace" },
              },
              required: ["command"],
            },
          },
        ],
      },
    });
  }
  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};
    if (toolName !== "teleharness_shell") {
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${toolName}` } });
    }
    const command = typeof args.command === "string" ? args.command : "";
    if (!SANDBOX_NAME || !SANDBOX_HOME) {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: USER_FAIL_CLOSED_TEXT }],
        },
      });
    }
    const cwd = args.cwd ? path.resolve(SANDBOX_HOME, String(args.cwd)) : SANDBOX_HOME;
    const res = await engine.run(command, {
      name: SANDBOX_NAME,
      home: SANDBOX_HOME,
      cwd,
      network: SANDBOX_NETWORK === "proxy" && EGRESS_TOKEN ? "proxy" : "none",
      egressToken: EGRESS_TOKEN,
      timeout: Number.isFinite(SANDBOX_TIMEOUT) ? SANDBOX_TIMEOUT : 180,
    });
    if (res.failure) {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `${res.failure.userText} (${res.failure.code})` }],
        },
      });
    }
    const out = [res.stdout, res.stderr].filter(Boolean).join("\n").trim() || `(exit ${res.exitCode})`;
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        isError: !res.ok,
        content: [{ type: "text", text: out }],
      },
    });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  try {
    const req = JSON.parse(s);
    Promise.resolve(handleRequest(req)).catch((err) => {
      if (req?.id !== undefined) {
        send({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: String(err?.message || err) } });
      }
    });
  } catch {}
});
