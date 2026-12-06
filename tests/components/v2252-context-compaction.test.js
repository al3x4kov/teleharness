// BUG-503 (v2.25.2): L2 component tests for ContextMeter reset after compaction
// and SSE teleharness.compacted session list update.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    ContextMeter: "src/components/chat/ContextMeter.jsx",
    handleEvent: "src/lib/store/events.js#handleEvent",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.active.value = null;
  ui.store.providerCfg.value = null;
  ui.store.busyMap.value = {};
  try { sessionStorage.clear(); localStorage.clear(); } catch {}
  installFetch();
});

test("BUG-503 (L2): ContextMeter resets warning and compact button after teleharness.compacted marker while preserving total tokens", async () => {
  ui.store.providerCfg.value = {
    models: [{ providerID: "acp-antigravity", id: "gemini-4-neon-medium", contextLimit: 1_048_576 }],
  };
  const heavyTurn = {
    info: {
      id: "a1",
      role: "assistant",
      providerID: "acp-antigravity",
      modelID: "gemini-4-neon-medium",
      contextWindow: 1_048_576,
      tokens: { input: 200_000, output: 10_000, cache: { read: 2_000_000, write: 0 }, context: 205_107 },
    },
    parts: [{ type: "text", text: "heavy answer" }],
  };
  const sessionBefore = {
    id: "ses_cmp_ui",
    contextUsed: 205_107,
    contextWindow: 1_048_576,
    tokens: { input: 200_000, output: 10_000, cache: { read: 2_000_000, write: 0 } },
    teleharness: { model: { providerID: "acp-antigravity", modelID: "gemini-4-neon-medium" } },
  };

  // Before compact: warning state + Compact button visible
  const m1 = t$.mount(ui.ContextMeter, { sid: "ses_cmp_ui", messages: [heavyTurn], session: sessionBefore });
  assert.ok($(m1.root, ".ctx-meter.is-warn"), "before compact: meter is in warn state");
  assert.ok($(m1.root, ".ctx-compact-btn"), "before compact: Compact button is visible");
  m1.unmount();

  // After compact marker arrives: warn & Compact button disappear, used resets to estTokens (~1.2k), total tokens preserved (2.2M)
  const compactMarker = {
    info: {
      id: "c1",
      role: "assistant",
      providerID: "acp-antigravity",
      modelID: "gemini-4-neon-medium",
      contextWindow: 1_048_576,
      teleharness: { compacted: true, summaryChars: 4800, estTokens: 1200 },
    },
    parts: [{ type: "text", text: "**Контекст сжат**" }],
  };
  const m2 = t$.mount(ui.ContextMeter, {
    sid: "ses_cmp_ui",
    messages: [heavyTurn, compactMarker],
    session: { ...sessionBefore, contextUsed: 1200, compacted: true },
  });
  assert.equal($(m2.root, ".ctx-meter.is-warn"), null, "after compact: warning class must be cleared");
  assert.equal($(m2.root, ".ctx-compact-btn"), null, "after compact: Compact button must disappear");
  const txt = m2.root.textContent;
  assert.match(txt, /1[.,]2k\s*\/\s*1M/i, `expected reset estTokens/window in meter, got: ${txt}`);
  assert.match(txt, /2[.,]2M/i, `expected cumulative total tokens preserved in meter, got: ${txt}`);
});

test("BUG-503 (L2): SSE teleharness.compacted updates sessions.value contextUsed and compacted flag", () => {
  ui.store.sessions.value = [
    { id: "ses_sse_1", title: "Test", contextUsed: 250_000, contextWindow: 1_048_576 },
  ];
  ui.handleEvent({
    type: "teleharness.compacted",
    properties: { sessionID: "ses_sse_1", mode: "compact", summaryChars: 4000, estTokens: 1000, contextWindow: 1_048_576 },
  });
  const s = ui.store.sessions.value.find((x) => x.id === "ses_sse_1");
  assert.equal(s.contextUsed, 1000);
  assert.equal(s.compacted, true);
});
