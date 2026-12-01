// FEAT-22.1: route & integration tests for Diff Review verification + Attention Board summary
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { ReviewService, ReviewStore } from "../lib/review.js";
import { reviewRoutes } from "../routes/review.js";
import { createVerifyRunner, resolveAcpTarget, resolveOpencodeTarget, verifyFailure } from "../lib/verify-runner.js";
import { buildBoard } from "../lib/attention.js";

function makeReq(body = null, method = "GET") {
  const s = Readable.from(body == null ? [] : [Buffer.from(JSON.stringify(body), "utf8")]);
  s.method = method;
  return s;
}

function makeRes() {
  const out = { status: null, body: null };
  return {
    out,
    writeHead(status) { out.status = status; },
    end(raw) { out.body = raw; },
  };
}

function dispatchFactory(routes) {
  return async (method, rawPath, { user, admin = false, body = null } = {}) => {
    const url = new URL(`http://localhost${rawPath}`);
    const matchRoute = routes.find((r) => {
      const mOk = Array.isArray(r.method) ? r.method.includes(method) : r.method === method;
      if (!mOk) return false;
      if (typeof r.path === "string") return r.path === url.pathname;
      return r.path.test(url.pathname);
    });
    assert.ok(matchRoute, `no route for ${method} ${url.pathname}`);
    const match = typeof matchRoute.path === "string" ? null : url.pathname.match(matchRoute.path);
    const req = makeReq(body, method);
    const res = makeRes();
    await matchRoute.handler({ req, res, url, user, admin, match });
    return { status: res.out.status, data: res.out.body };
  };
}

async function setupHarness({ customRun } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rv-verify-"));
  const projDir = path.join(tmp, "proj");
  const chDir = path.join(projDir, "openspec", "changes", "feat-demo", "specs", "demo");
  await fs.mkdir(chDir, { recursive: true });
  await fs.writeFile(path.join(projDir, "openspec", "changes", "feat-demo", "proposal.md"), "# Demo Feature\n\n## Out of Scope\nNone\n");
  await fs.writeFile(path.join(chDir, "spec.md"), "## ADDED Requirements\n### Requirement: R1\nSHALL check auth\n#### Scenario: S1\n- **GIVEN** user\n- **WHEN** req\n- **THEN** ok\n");

  const store = new ReviewStore({ dir: path.join(tmp, "review") });
  const events = [];
  const reviews = new ReviewService({
    store,
    objectsRoot: path.join(tmp, "objects"),
    tmpDir: path.join(tmp, "tmp"),
    emit: (users, props) => events.push({ users, props }),
    projectDirOf: () => projDir,
    titleOf: () => "Demo chat",
  });

  // Seed one turns-mode review item owned by admin ("u1") authored by claude
  const itemId = "rv_Ab12Cd34Ef56";
  const data = store.data("u1");
  data.items[itemId] = {
    id: itemId,
    state: "pending",
    mode: "turns",
    dir: projDir,
    title: "Demo chat",
    engine: "claude",
    model: "claude-opus-4-6",
    source: { kind: "chat", sid: "c_demo_1" },
    base: { at: 1000 },
    revision: 1,
    version: 1,
    revisions: [
      {
        n: 1,
        at: 1000,
        turns: ["t1"],
        files: [{ path: "src/auth.js", status: "M", additions: 3, deletions: 1 }],
        changes: [
          {
            path: "src/auth.js",
            hunks: [{ header: "@@ -1,2 +1,4 @@", lines: [{ t: "+", text: "if (!user) return 403;" }] }],
          },
        ],
      },
    ],
    reviewed: {},
    comments: [],
    sends: [],
    since: 1000,
    updatedAt: 1000,
  };
  store.save("u1");

  const verifier = createVerifyRunner({
    engineAllowed: (user, engine) => (user.role === "admin" ? true : engine !== "claude"),
    availableModels: () => ({
      claude: ["claude-opus-4-6"],
      codex: ["gpt-5.3-codex"],
      acp: ["gemini/gemini-3-pro"],
      opencode: ["zai/glm-5"],
    }),
    customRun: customRun ?? (async ({ prompt }) => {
      assert.ok(prompt.includes("<diff>"));
      assert.ok(prompt.includes("if (!user) return 403;"));
      return JSON.stringify({
        verdict: "fail",
        summary: "Найден 1 блокер по проверке прав.",
        criteria: [{ id: "C1", text: "Проверка прав", status: "disputed", evidence: "src/auth.js:1" }],
        findings: [
          { id: "F1", severity: "blocker", file: "src/auth.js", line: 1, criterion: "C1", title: "Отсутствует return", detail: "Нужно прерывать обработчик", suggestion: "Вернуть sendJson(403)" },
          { id: "F2", severity: "info", file: "src/auth.js", line: 2, title: "Стиль", detail: "Мелочь", suggestion: "" },
        ],
      });
    }),
  });

  const routes = reviewRoutes({
    sendJson: (res, status, data) => {
      res.writeHead(status);
      res.end(data);
    },
    readJsonBody: async (req) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8");
      return raw ? JSON.parse(raw) : {};
    },
    reviews,
    untrusted: () => false,
    verifier,
    dirAllowed: () => true,
  });

  return { tmp, projDir, itemId, store, reviews, events, call: dispatchFactory(routes) };
}

describe("FEAT-22.1: Diff Review verification routes & Attention Board integration", () => {
  it("lists cross-family recommendation, OpenSpec changes, and runs verification + idempotent drafts", async () => {
    const h = await setupHarness();
    const admin = { id: "u1", role: "admin" };
    try {
      const opts = await h.call("GET", `/teleharness/api/review/${h.itemId}/verify/options`, { user: admin, admin: true });
      assert.equal(opts.status, 200);
      assert.equal(opts.data.authorEngine, "claude");
      assert.equal(opts.data.recommended.engine, "codex");
      assert.equal(opts.data.recommended.crossFamily, true);
      assert.equal(opts.data.openspecChanges.length, 1);
      assert.equal(opts.data.openspecChanges[0].id, "feat-demo");

      const res = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: admin,
        admin: true,
        body: { engine: "codex", openspecChange: "feat-demo", revision: 1 },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.verification.verdict, "fail");
      assert.equal(res.data.verification.crossFamily, true);
      assert.equal(res.data.verification.counts.blockers, 1);
      assert.equal(res.data.verification.openspecChange, "feat-demo");
      assert.ok(h.events.length >= 1);

      // Summary and Attention Board include compact verification badge
      const summary = h.reviews.summaries("u1")[0];
      assert.equal(summary.verification.verdict, "fail");
      assert.equal(summary.verification.blockers, 1);
      assert.equal(summary.verification.stale, false);

      const board = buildBoard({
        now: 2000,
        since: 500,
        chats: [],
        live: { busy: {}, dialogs: [] },
        outcomes: new Map(),
        runs: [],
        reviews: [summary],
        pins: [],
        user: { seen: {}, snooze: {} },
        sources: { opencode: "ok", claude: "ok", temporal: "off", reviews: "ok" },
      });
      const reviewCard = board.items.find((x) => x.kind === "review");
      assert.ok(reviewCard);
      assert.equal(reviewCard.review.verification.verdict, "fail");
      assert.equal(reviewCard.review.verification.blockers, 1);

      // Import drafts twice -> idempotent
      const d1 = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify/drafts`, {
        user: admin,
        admin: true,
        body: { verificationId: res.data.verification.id },
      });
      assert.equal(d1.status, 200);
      assert.equal(d1.data.created, 1); // blocker only (info excluded by default)
      assert.equal(d1.data.skipped, 0);

      const d2 = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify/drafts`, {
        user: admin,
        admin: true,
        body: { verificationId: res.data.verification.id },
      });
      assert.equal(d2.status, 200);
      assert.equal(d2.data.created, 0);
      assert.equal(d2.data.skipped, 1);
    } finally {
      await fs.rm(h.tmp, { recursive: true, force: true });
    }
  });

  it("enforces tenant isolation (404 foreign, 403 forbidden engine), stale-revision (409), traversal (400), and busy lock (409)", async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    const h = await setupHarness({
      customRun: async () => {
        await gate;
        return JSON.stringify({ verdict: "pass", summary: "ok", criteria: [], findings: [] });
      },
    });
    const admin = { id: "u1", role: "admin" };
    const tenant = { id: "t2", role: "tenant" };
    try {
      // Foreign review -> 404
      const foreign = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, { user: tenant, body: {} });
      assert.equal(foreign.status, 404);

      // Copy item into tenant store to test forbidden engine (claude) -> 403
      h.store.data("t2").items[h.itemId] = structuredClone(h.store.data("u1").items[h.itemId]);
      h.store.save("t2");
      const forbid = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: tenant,
        body: { engine: "claude" },
      });
      assert.equal(forbid.status, 403);

      // Unknown engine -> 400 (fail-fast before diff collection)
      const badEng = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: admin,
        admin: true,
        body: { engine: "nonexistent-engine" },
      });
      assert.equal(badEng.status, 400);
      assert.equal(badEng.data.code, "bad-engine");

      // Path traversal in openspecChange -> 400
      const trav = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: admin,
        admin: true,
        body: { engine: "codex", openspecChange: "../../etc/passwd" },
      });
      assert.equal(trav.status, 400);

      // Stale revision -> 409
      const stale = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: admin,
        admin: true,
        body: { engine: "codex", revision: 99 },
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.data.code, "stale-revision");

      // Concurrent verification on same review -> 409 verify-busy
      const p1 = h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: admin,
        admin: true,
        body: { engine: "codex", revision: 1 },
      });
      // Give p1 a tick to acquire runningVerify
      await new Promise((r) => setTimeout(r, 15));
      const p2 = await h.call("POST", `/teleharness/api/review/${h.itemId}/verify`, {
        user: admin,
        admin: true,
        body: { engine: "codex", revision: 1 },
      });
      assert.equal(p2.status, 409);
      assert.equal(p2.data.code, "verify-busy");
      release();
      const r1 = await p1;
      assert.equal(r1.status, 200);
      assert.equal(r1.data.verification.verdict, "pass");
    } finally {
      release?.();
      await fs.rm(h.tmp, { recursive: true, force: true });
    }
  });

  it("BUG-340: resolves bare ACP model ID via catalog resolver instead of hardcoded gemini", () => {
    const resolved = resolveAcpTarget("gemini-4-neon-low", (m) => (m === "gemini-4-neon-low" ? "acp-antigravity" : null));
    assert.deepEqual(resolved, { agent: "antigravity", modelId: "gemini-4-neon-low" });

    // Explicit provider/model continues to work without resolver
    assert.deepEqual(resolveAcpTarget("acp-antigravity/gemini-4-neon-high"), {
      agent: "antigravity",
      modelId: "gemini-4-neon-high",
    });
    assert.deepEqual(resolveAcpTarget("acp-github-copilot-cli/gpt-5"), {
      agent: "github-copilot-cli",
      modelId: "gpt-5",
    });

    // Resolver returning raw agent id directly also works
    assert.deepEqual(resolveAcpTarget("custom-model", () => "antigravity"), {
      agent: "antigravity",
      modelId: "custom-model",
    });
  });

  it("BUG-340: resolves bare OpenCode model ID via catalog resolver instead of dropping to null", () => {
    const resolved = resolveOpencodeTarget("glm-5.3-flash", (m) => (m === "glm-5.3-flash" ? "zai-coding-plan" : null));
    assert.deepEqual(resolved, { providerID: "zai-coding-plan", modelID: "glm-5.3-flash" });

    // Explicit provider/model continues to work
    assert.deepEqual(resolveOpencodeTarget("openrouter/deepseek-v4"), {
      providerID: "openrouter",
      modelID: "deepseek-v4",
    });
    // Object form passes through
    assert.deepEqual(resolveOpencodeTarget({ providerID: "p", modelID: "m" }), {
      providerID: "p",
      modelID: "m",
    });
  });

  it("BUG-340: returns verification-specific failure messages (never commit-message copy)", async () => {
    const startErr = verifyFailure(new Error("модель не запустилась (ENOENT)"));
    assert.equal(startErr.kind, "start");
    assert.doesNotMatch(startErr.error, /сообщение|предложить/i);
    assert.match(startErr.error, /верификатор/i);

    const limitErr = verifyFailure(new Error("модель вернула ошибку: quota exceeded 429"));
    assert.equal(limitErr.kind, "limit");
    assert.doesNotMatch(limitErr.error, /сообщение/i);

    const timeoutErr = verifyFailure(new Error("модель не ответила за 120 с"));
    assert.equal(timeoutErr.kind, "timeout");
    assert.match(timeoutErr.error, /120 с/);
    assert.doesNotMatch(timeoutErr.error, /сообщение/i);

    // End-to-end through createVerifyRunner
    const runner = createVerifyRunner({
      engineAllowed: () => true,
      availableModels: () => ({ acp: ["gemini-4-neon-low"] }),
      customRun: async () => { throw new Error("модель вернула ошибку: Процесс ACP завершился"); },
    });
    await assert.rejects(
      () => runner.run({ user: { id: "u1", role: "admin" }, admin: true, engine: "acp", model: "gemini-4-neon-low", diff: "+x" }),
      (err) => {
        assert.equal(err.status, 502);
        assert.equal(err.code, "verify-model");
        assert.doesNotMatch(err.message, /сообщение|предложить/i);
        assert.match(err.message, /верификатор/i);
        return true;
      },
    );
  });
});

