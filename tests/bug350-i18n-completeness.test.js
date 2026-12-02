// Regression tests for BUG-350: zero leftover Russian strings when UI language !== "ru"
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validateDefinition } from "../shared/temporal-definition.js";
import { canEnableCodexForTenant } from "../lib/security/gates.js";
import * as mcpCommon from "../lib/mcp-adapters/common.js";
import * as i18n from "../src/lib/i18n.js";

const CYR = /[А-Яа-яЁё]/;
const EN_DICT = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "src/lib/i18n/locales/en.json"), "utf8"),
);

test("BUG-350: i18n exports dictTick signal and updates on registerDict", () => {
  assert.ok(i18n.dictTick && typeof i18n.dictTick === "object", "dictTick must be exported");
  const before = i18n.dictTick.value;
  i18n.registerDict("en", EN_DICT);
  assert.ok(i18n.dictTick.value > before, "dictTick increments on registerDict");
});

test("BUG-350: validateDefinition honors options.tr and emits zero Cyrillic in en", async () => {
  i18n.registerDict("en", EN_DICT);
  await i18n.setLang("en", { persist: false, sync: false });
  try {
    const res = validateDefinition(
      {
        name: "",
        directory: "",
        inputs: [{ name: "bad name", type: "nope", required: "yes" }],
        steps: [
          { id: "s1", type: "model", name: "", engine: "bad", model: "", instruction: "", dependsOn: [] },
          { id: "s2", type: "verify", name: "v", engine: "claude", model: "", targetStep: "missing", dependsOn: ["s1"] },
          { id: "s3", type: "timer", name: "t", seconds: 0, dependsOn: ["s1"] },
          { id: "s4", type: "command", name: "c", command: "", dependsOn: ["s1"] },
        ],
        supervisor: { enabled: true, engine: "bad", model: "", maxAttempts: 99, timeoutSeconds: 1 },
      },
      { tr: i18n.t },
    );
    assert.equal(res.valid, false);
    assert.ok(res.errors.length >= 10, `expected >= 10 errors, got ${res.errors.length}`);
    for (const err of res.errors) {
      assert.doesNotMatch(err.message, CYR, `Russian leftover in validation message: ${err.message}`);
    }
  } finally {
    await i18n.setLang("ru", { persist: false, sync: false });
  }
});

test("BUG-350: Pickers ENGINE_GROUPS title updates dynamically on language switch", async () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/components/Pickers.jsx"), "utf8");
  // Ensure ENGINE_GROUPS uses getters for opencode/claude/codex titles instead of module-load snapshot
  assert.doesNotMatch(src, /engine:\s*"claude",\s*title:\s*ENGINE_LABEL\.claude/);
  assert.doesNotMatch(src, /engine:\s*"opencode",\s*title:\s*ENGINE_LABEL\.opencode/);
  assert.doesNotMatch(src, /engine:\s*"codex",\s*title:\s*ENGINE_LABEL\.codex/);
});

test("BUG-350: canEnableCodexForTenant exposes fromVersion and toVersion on version change", () => {
  const gate = canEnableCodexForTenant({
    platform: "linux",
    codexCheck: { ok: true, version: "0.1.0" },
    currentCodexVersion: "0.2.0",
    selftest: { ok: true, ranAt: Date.now() },
  });
  assert.equal(gate.allowed, false);
  assert.equal(gate.code, "codex_version_changed");
  assert.equal(gate.fromVersion, "0.1.0");
  assert.equal(gate.toVersion, "0.2.0");
});

test("BUG-350: diffServerItems returns structured i18n-friendly drift descriptors", () => {
  assert.equal(typeof mcpCommon.diffServerItems, "function", "diffServerItems must be exported");
  const a = { enabled: true, transport: "stdio", command: "npx", args: ["-y", "a"], url: "", env: { K: "1" }, headers: {} };
  const b = { enabled: false, transport: "http", command: "node", args: ["b"], url: "https://x", env: { K: "2" }, headers: { Auth: "x" } };
  const items = mcpCommon.diffServerItems(a, b, "claude", "codex");
  const kinds = new Set(items.map((x) => x.kind));
  assert.ok(kinds.has("enabled"));
  assert.ok(kinds.has("transport"));
  assert.ok(kinds.has("command"));
  assert.ok(kinds.has("args"));
  assert.ok(kinds.has("url"));
  assert.ok(kinds.has("envValue"));
  assert.ok(kinds.has("headers"));
});

test("BUG-350: BoardView and ChatView subscribe document.title to dictTick", () => {
  const boardSrc = fs.readFileSync(path.join(process.cwd(), "src/components/views/BoardView.jsx"), "utf8");
  const chatSrc = fs.readFileSync(path.join(process.cwd(), "src/components/views/ChatView.jsx"), "utf8");
  assert.match(boardSrc, /dictTick\.value/);
  assert.match(chatSrc, /dictTick\.value/);
});
