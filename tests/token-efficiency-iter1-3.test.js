// Token Efficiency (v2.25.0): Iterations 1-3 unit & integration tests
// Covers FEAT-09.33, FEAT-01.59, FEAT-01.89, FEAT-20.40, BUG-500
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { JournalWriter } from "../lib/chat-journal.js";
import { planExecText } from "../shared/review-message.js";
import { loadConfig } from "../lib/config.js";
import { cleanEffort, cleanMcpProfile, patchBinding, makeBinding } from "../lib/binding.js";
import { computeTokenBudget, resolveChatMcpConfig } from "../lib/mcp-control.js";
import { buildSnapshot } from "../lib/kb-cache.js";
import { normalizeAnswer } from "../lib/cost/normalize.js";
import { CostLedger } from "../lib/cost/ledger.js";
import { CostReports } from "../lib/cost/report.js";
import { EventHub } from "../lib/hub.js";
import {
  HIDDEN_KEY,
  USER_REMINDER_MARK,
  hiddenSplice,
  pruneOldToolOutputs,
  spliceModelMessage,
  stripUserPromptReminder,
} from "../ops/opencode/plugin-v2/hooks.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLAUDE_FIXTURE = path.join(REPO_ROOT, "tests", "fixtures", "claude-fake.mjs");

describe("FEAT-09.33 (Iter 1): cache & token leak fixes", () => {
  it("JournalWriter.plannedFileOf returns deterministic path before Turn 1 matching journal write", async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "th-journal-"));
    try {
      const now = Date.now();
      const writer = new JournalWriter({
        resolve: async (sid) => ({
          id: sid,
          zoneRoot: tmp,
          title: "Test",
          dir: tmp,
          messages: [{ info: { id: "m1", role: "user", time: { created: now } }, parts: [{ type: "text", text: "hi" }] }],
          relays: [],
        }),
      });
      const planned = writer.plannedFileOf("ses_det_1", tmp);
      assert.ok(planned && planned.endsWith("ses_det_1.md"), "deterministic .md path exists before any write");
      assert.equal(writer.fileOf("ses_det_1", tmp), null, "not on disk yet");
      const written = await writer.flush("ses_det_1");
      const actual = writer.fileOf("ses_det_1", tmp);
      assert.equal(written, planned, "flush writes to plannedFileOf");
      assert.equal(actual, planned, "written journal file matches plannedFileOf from Turn 1");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("planExecText omits huge plan body when edited=false and includes it when edited=true", () => {
    const bigPlan = "STEP 1: " + "x".repeat(50_000);
    const uneditedRu = planExecText(bigPlan, { lang: "ru", edited: false });
    assert.ok(uneditedRu.length < 200, "unedited plan approval stays short");
    assert.ok(!uneditedRu.includes("STEP 1:"), "does not duplicate plan body when unedited");

    const uneditedEn = planExecText(bigPlan, { lang: "en", edited: false });
    assert.ok(uneditedEn.length < 200);
    assert.ok(!uneditedEn.includes("STEP 1:"));

    const editedRu = planExecText(bigPlan, { lang: "ru", edited: true });
    assert.ok(editedRu.includes("STEP 1:"), "edited plan text IS sent to model");
    assert.ok(editedRu.length > 50_000);
  });

  it("default TELEHARNESS_GLM_VARIANT is 'high' (not 'max')", () => {
    const { config } = loadConfig({ TELEHARNESS_DATA_DIR: os.tmpdir() });
    assert.equal(config.TELEHARNESS_GLM_VARIANT, "high");
  });

  it("OpenCode plugin-v2 strips user-prompt <system-reminder> on older turns and keeps it on last user turn", () => {
    const reminder = `${USER_REMINDER_MARK} (дополняют правила):\nБудь краток.\n</system-reminder>`;
    const otherHidden = "<voice-hint>audio</voice-hint>";
    const combined = `${otherHidden}\n\n${reminder}`;

    assert.equal(stripUserPromptReminder(reminder), null);
    assert.equal(stripUserPromptReminder(combined), otherHidden);

    const oldMsg = { role: "user", content: "old question" };
    spliceModelMessage(oldMsg, { [HIDDEN_KEY]: combined }, { isLastUser: false });
    assert.ok(!oldMsg.content.includes(USER_REMINDER_MARK), "old turn drops duplicated reminder");
    assert.ok(oldMsg.content.includes(otherHidden), "old turn keeps unrelated hidden metadata");

    const lastMsg = { role: "user", content: "latest question" };
    spliceModelMessage(lastMsg, { [HIDDEN_KEY]: combined }, { isLastUser: true });
    assert.ok(lastMsg.content.includes(USER_REMINDER_MARK), "last user turn keeps reminder");

    const flatOld = { type: "user", text: "flat", metadata: { [HIDDEN_KEY]: reminder } };
    hiddenSplice(flatOld, { isLastUser: false });
    assert.equal(flatOld.text, "flat");
  });

  it("ClaudeRunner preserves prompt cache on unchanged resumed turns and disables snapshot only on prompt change", async () => {
    const { ClaudeRunner } = await import("../lib/claude.js");
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "th-claude-cache-"));
    const events = [];
    const hub = {
      markManaged() {},
      unmarkManaged() {},
      emit(evt) { events.push(evt); },
    };
    const fakeRes = () => ({ headersSent: false, writeHead() {}, end() {} });
    const waitIdle = async (n) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const idles = events.filter((e) => e.type === "session.idle").length;
        if (idles >= n) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`timeout waiting for ${n} idle events`);
    };
    try {
      const runner = new ClaudeRunner({ hub, storePath: path.join(tmp, "claude.json"), binPath: CLAUDE_FIXTURE, keepaliveMs: 1000 });
      const mkBody = (text) => Buffer.from(JSON.stringify({ model: { providerID: "anthropic", modelID: "claude-sonnet-4-6" }, parts: [{ type: "text", text }] }));

      // Turn 1
      await runner.dispatch({ res: fakeRes(), sid: "c_cache1", dir: tmp, body: mkBody("ECHO"), access: "admin", systemPrompt: "PROMPT A", portalNote: "JOURNAL A" });
      await waitIdle(1);
      let msgs = runner.messages("c_cache1");
      let argv1 = JSON.parse(msgs[1].parts.find((p) => p.type === "text").text).argv;
      assert.equal(argv1.includes("--system-prompt-snapshot"), false, "turn 1 has no snapshot flag");

      // Turn 2 with IDENTICAL prompt & portalNote → NO --system-prompt-snapshot off
      await runner.dispatch({ res: fakeRes(), sid: "c_cache1", dir: tmp, body: mkBody("ECHO"), access: "admin", systemPrompt: "PROMPT A", portalNote: "JOURNAL A" });
      await waitIdle(2);
      msgs = runner.messages("c_cache1");
      let argv2 = JSON.parse(msgs[3].parts.find((p) => p.type === "text").text).argv;
      assert.ok(argv2.includes("--resume"), "turn 2 resumes session");
      assert.equal(argv2.includes("--system-prompt-snapshot"), false, "unchanged resumed turn preserves prompt cache");

      // Turn 3 with CHANGED systemPrompt → passes --system-prompt-snapshot off
      await runner.dispatch({ res: fakeRes(), sid: "c_cache1", dir: tmp, body: mkBody("ECHO"), access: "admin", systemPrompt: "PROMPT B", portalNote: "JOURNAL A" });
      await waitIdle(3);
      msgs = runner.messages("c_cache1");
      let argv3 = JSON.parse(msgs[5].parts.find((p) => p.type === "text").text).argv;
      assert.equal(argv3[argv3.indexOf("--system-prompt-snapshot") + 1], "off", "changed prompt passes snapshot off");

      // resetContext (FEAT-01.59) clears cliId and injects pendingHandoff once on next turn
      const resetRes = runner.resetContext("c_cache1", "SUMMARY: auth done");
      assert.equal(resetRes.ok, true);
      await runner.dispatch({ res: fakeRes(), sid: "c_cache1", dir: tmp, body: mkBody("ECHO"), access: "admin", systemPrompt: "PROMPT B", portalNote: "JOURNAL A" });
      await waitIdle(4);
      msgs = runner.messages("c_cache1");
      const out4 = JSON.parse(msgs.at(-1).parts.find((p) => p.type === "text").text);
      assert.equal(out4.argv.includes("--resume"), false, "post-compact turn starts fresh CLI session");
      assert.ok(String(out4.prompt || "").includes("SUMMARY: auth done"), "handoff summary delivered once");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  });
});

describe("FEAT-01.89 (Iter 2): effort, mcpProfile, kb-cache, tool pruning & loop guard", () => {
  it("binding.js validates and patches effort & mcpProfile cleanly", () => {
    assert.equal(cleanEffort("low"), "low");
    assert.equal(cleanEffort("extreme"), null);
    assert.equal(cleanMcpProfile("none"), "none");
    assert.equal(cleanMcpProfile("minimal"), "minimal");
    assert.equal(cleanMcpProfile("../evil"), null);

    const base = makeBinding({ model: { providerID: "anthropic", modelID: "claude-sonnet-4-6" } });
    const p1 = patchBinding(base, { effort: "medium", mcpProfile: "none" });
    assert.equal(p1.error, undefined);
    assert.equal(p1.binding.effort, "medium");
    assert.equal(p1.binding.mcpProfile, "none");

    const badEffort = patchBinding(base, { effort: "turbo" });
    assert.ok(badEffort.error);
    const badMcp = patchBinding(base, { mcpProfile: "../../etc" });
    assert.ok(badMcp.error);
  });

  it("resolveChatMcpConfig handles 'none', invalid ids, and filtered profile materialization", async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "th-mcp-"));
    try {
      assert.deepEqual(resolveChatMcpConfig({ dataDir: tmp }, "none"), { mode: "none", file: null });
      assert.equal(resolveChatMcpConfig({ dataDir: tmp }, "../bad"), null);

      const claudeCfg = path.join(tmp, "claude-mcp.json");
      fs.writeFileSync(claudeCfg, JSON.stringify({
        mcpServers: {
          context7: { command: "npx", args: ["-y", "context7"] },
          playwright: { command: "npx", args: ["-y", "playwright"] },
        },
      }));
      const res = resolveChatMcpConfig({
        dataDir: tmp,
        claudeFile: claudeCfg,
        acpFile: claudeCfg,
        opencodeFile: path.join(tmp, "oc.json"),
        codexFile: path.join(tmp, "cx.toml"),
      }, "minimal");
      assert.ok(res && res.mode === "file", "materializes filtered profile config");
      const written = JSON.parse(fs.readFileSync(res.file, "utf8"));
      assert.ok(written.mcpServers.context7, "minimal profile keeps context7");
      assert.equal(written.mcpServers.playwright, undefined, "minimal profile drops playwright");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("kb-cache.js omits HH:MM from snapshot header and prioritizes project-relevant lessons", async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "th-kb-"));
    try {
      await fsp.mkdir(path.join(tmp, "lessons"), { recursive: true });
      await fsp.writeFile(path.join(tmp, "lessons", "teleharness-cache.md"), "---\nstatus: active\narea: teleharness\n---\n# Teleharness cache lesson\n");
      await fsp.writeFile(path.join(tmp, "lessons", "unrelated.md"), "---\nstatus: active\narea: kitchen\n---\n# Unrelated lesson\n");

      const t1 = new Date("2026-12-06T09:10:00Z");
      const t2 = new Date("2026-12-06T09:55:00Z");
      const s1 = buildSnapshot({ dir: "/srv/teleharness/teleharness-app", zone: { root: tmp, tenant: null }, now: t1 });
      const s2 = buildSnapshot({ dir: "/srv/teleharness/teleharness-app", zone: { root: tmp, tenant: null }, now: t2 });
      assert.equal(s1, s2, "snapshot is byte-identical across different minutes of the same day");
      assert.ok(s1.includes("дата 2026-12-06"), "uses date without HH:MM");
      assert.ok(s1.indexOf("Teleharness cache lesson") < s1.indexOf("Unrelated lesson"), "project-relevant lesson ranked first");
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("pruneOldToolOutputs trims oversized tool results older than keepRecentUserTurns and spares recent ones", () => {
    const huge = "A".repeat(10_000);
    const msgs = [];
    for (let i = 0; i < 8; i++) {
      msgs.push({ role: "user", content: `turn ${i}` });
      msgs.push({ role: "tool", content: huge });
    }
    const count = pruneOldToolOutputs(msgs, { keepRecentUserTurns: 3, maxToolChars: 2000 });
    assert.equal(count, 5, "prunes 5 older tool outputs");
    assert.ok(msgs[1].content.includes("old tool output pruned"), "oldest turn pruned");
    assert.equal(msgs.at(-1).content.length, 10_000, "recent turn tool output untouched");
  });

  it("EventHub triggers onLoopAbort for managed engine sessions on repeated identical tool calls", () => {
    const aborted = [];
    const hub = new EventHub({
      base: "",
      loopAbortCount: 3,
      onLoopAbort: (sid, info) => aborted.push({ sid, ...info }),
    });
    const sid = "c_loop_1";
    hub.markManaged(sid);
    for (let i = 0; i < 4; i++) {
      hub.emit({
        type: "message.part.updated",
        properties: {
          sessionID: sid,
          part: {
            id: `p_${i}`,
            sessionID: sid,
            messageID: "m1",
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "ls -la" }, output: "same" },
          },
        },
      });
    }
    assert.ok(aborted.length >= 1, "onLoopAbort invoked for managed chat loop");
    assert.equal(aborted[0].sid, sid);
    assert.equal(aborted[0].tool, "bash");
  });
});

describe("FEAT-20.40 & BUG-500 (Iter 3): cost observability, glm-5.4, byCli & Telegram deep-link", () => {
  it("shared/model-prices.json includes glm-5.4 and normalizeAnswer(opencode) sets non-zero t_context", () => {
    const prices = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "shared", "model-prices.json"), "utf8"));
    const hasGlm54 = Array.isArray(prices.models)
      ? prices.models.some((m) => String(m.id ?? m.match ?? "").includes("glm-5.4"))
      : Object.keys(prices.models ?? prices).some((k) => k.includes("glm-5.4"));
    assert.ok(hasGlm54, "model-prices.json defines glm-5.4");

    const norm = normalizeAnswer("opencode", {
      modelID: "glm-5.4",
      tokens: { input: 12_000, output: 800, reasoning: 400, cache: { read: 40_000, write: 2_000 } },
    });
    assert.equal(norm.tokens.context, 54_000, "t_context derived from input + cache.read + cache.write");
  });

  it("CostReports.summary filters by engine/model and returns tokens + cacheHitPct; turns filters by sid", async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "th-cost-"));
    try {
      const ledger = new CostLedger({ file: path.join(tmp, "ledger.sqlite") });
      const now = Date.UTC(2026, 11, 6, 12, 0, 0);
      ledger.record({
        engine: "claude",
        answerId: "a1",
        sid: "ses_c1",
        userId: "u1",
        providerId: "anthropic",
        modelId: "claude-sonnet-4-6",
        completedAt: now,
        norm: normalizeAnswer("claude", {
          modelID: "claude-sonnet-4-6",
          usageByModel: [{ model: "claude-sonnet-4-6", in: 1000, out: 500, reason: 0, cacheRead: 9000, w5m: 0, w1h: 0 }],
          tokens: { context: 10_000 },
        }),
      });
      ledger.record({
        engine: "opencode",
        answerId: "a2",
        sid: "ses_c2",
        userId: "u1",
        providerId: "zai-coding-plan",
        modelId: "glm-5.4",
        completedAt: now + 1000,
        norm: normalizeAnswer("opencode", {
          modelID: "glm-5.4",
          tokens: { input: 2000, output: 300, reasoning: 100, cache: { read: 2000, write: 0 } },
        }),
      });
      const reports = new CostReports({ ledger });
      const period = { from: "2026-12-06", to: "2026-12-06", kind: "day" };

      const all = reports.summary({ period });
      assert.equal(all.totals.turns, 2);
      assert.equal(all.tokens.cacheRead, 11_000);
      assert.equal(all.cacheHitPct, Math.round((11_000 * 100) / (3000 + 11_000)));

      const claudeOnly = reports.summary({ period, engine: "claude" });
      assert.equal(claudeOnly.totals.turns, 1);
      assert.equal(claudeOnly.cacheHitPct, 90);

      const chatTurns = reports.turns({ sid: "ses_c1" });
      assert.equal(chatTurns.items.length, 1);
      assert.equal(chatTurns.items[0].sid, "ses_c1");
      ledger.close();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });

  it("computeTokenBudget computes per-CLI breakdown (byCli)", () => {
    const budget = computeTokenBudget([
      { name: "playwright", activeCount: 2, estimatedTokens: 12_000, estimatedSource: "catalog", perCli: { claude: { enabled: true }, codex: { enabled: false }, opencode: { enabled: true }, acp: { enabled: false } } },
      { name: "context7", activeCount: 1, estimatedTokens: 1_500, estimatedSource: "catalog", perCli: { claude: { enabled: true }, codex: { enabled: false }, opencode: { enabled: false }, acp: { enabled: false } } },
    ]);
    assert.equal(budget.byCli.claude.totalTokens, 13_500);
    assert.equal(budget.byCli.claude.activeServerCount, 2);
    assert.equal(budget.byCli.opencode.totalTokens, 12_000);
    assert.equal(budget.byCli.codex.totalTokens, 0);
  });

  it("BUG-500: lib/telegram-bridge.js links Temporal runs to /temporal/run/ (singular, not /runs/)", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "lib", "telegram-bridge.js"), "utf8");
    assert.ok(src.includes("/temporal/run/${encodeURIComponent(workflowId)}"), "uses singular /temporal/run/:id route");
    assert.equal(src.includes("/temporal/runs/"), false, "no plural /temporal/runs/ link left");
  });
});
