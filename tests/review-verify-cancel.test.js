// BUG-398: route tests for non-blocking review verification cancellation & running status
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { ReviewService, ReviewStore } from "../lib/review.js";
import { reviewRoutes } from "../routes/review.js";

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

async function setupHarness({ runImpl }) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rv-verify-cancel-"));
  const projDir = path.join(tmp, "proj");
  await fs.mkdir(projDir, { recursive: true });

  const store = new ReviewStore({ dir: path.join(tmp, "review") });
  const reviews = new ReviewService({
    store,
    objectsRoot: path.join(tmp, "objects"),
    tmpDir: path.join(tmp, "tmp"),
    emit: () => {},
    projectDirOf: () => projDir,
    titleOf: () => "Cancel demo",
  });

  const itemId = "rv_Cn12Cl34Ef56";
  const data = store.data("u1");
  data.items[itemId] = {
    id: itemId,
    state: "pending",
    mode: "turns",
    dir: projDir,
    title: "Cancel demo",
    engine: "claude",
    model: "claude-opus-4-6",
    source: { kind: "chat", sid: "c_cancel_1" },
    base: { at: 1000 },
    revision: 1,
    version: 1,
    revisions: [
      {
        n: 1,
        at: 1000,
        turns: ["t1"],
        files: [{ path: "src/app.js", status: "M", additions: 2, deletions: 0 }],
        changes: [
          {
            path: "src/app.js",
            hunks: [{ header: "@@ -1,1 +1,3 @@", lines: [{ t: "+", text: "export const ok = true;" }] }],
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

  const verifier = {
    listEnginesFor: () => ({
      authorEngine: "claude",
      engines: [{ id: "codex", label: "Codex", family: "openai", models: ["gpt-5-codex"], defaultModel: "gpt-5-codex", sameFamily: false, crossFamily: true }],
      recommended: { engine: "codex", model: "gpt-5-codex", crossFamily: true },
    }),
    run: runImpl,
  };

  const routes = reviewRoutes({
    reviews,
    verifier,
    sendJson: (res, status, payload) => { res.writeHead(status); res.end(payload); },
    readJsonBody: async (req) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      return raw ? JSON.parse(raw) : undefined;
    },
    untrusted: () => false,
    dirAllowed: () => true,
  });

  return { tmp, itemId, store, dispatch: dispatchFactory(routes) };
}

describe("BUG-398: review verification cancel & running status", () => {
  it("POST /verify/cancel aborts verifier signal, frees runningVerify slot, and records no false verdict", async () => {
    let seenSignal = null;
    let startedResolve;
    const started = new Promise((r) => { startedResolve = r; });

    const { tmp, itemId, store, dispatch } = await setupHarness({
      runImpl: ({ signal }) => new Promise((resolve, reject) => {
        seenSignal = signal;
        startedResolve();
        signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        }, { once: true });
      }),
    });

    try {
      const user = { id: "u1", role: "admin" };
      const verifyPromise = dispatch("POST", `/teleharness/api/review/${itemId}/verify`, {
        user,
        admin: true,
        body: { engine: "codex", model: "gpt-5-codex", revision: 1 },
      });

      await started;
      assert.ok(seenSignal && !seenSignal.aborted, "verifier receives active AbortSignal");

      // GET /verify/options and GET /review/:id expose running state
      const optsBusy = await dispatch("GET", `/teleharness/api/review/${itemId}/verify/options`, { user, admin: true });
      assert.equal(optsBusy.status, 200);
      assert.equal(optsBusy.data.busy, true);
      assert.equal(optsBusy.data.running.engine, "codex");

      const detailBusy = await dispatch("GET", `/teleharness/api/review/${itemId}`, { user, admin: true });
      assert.equal(detailBusy.status, 200);
      assert.equal(detailBusy.data.verifying?.engine, "codex");

      // Concurrent POST /verify returns 409 verify-busy
      const dup = await dispatch("POST", `/teleharness/api/review/${itemId}/verify`, {
        user,
        admin: true,
        body: { engine: "codex", revision: 1 },
      });
      assert.equal(dup.status, 409);
      assert.equal(dup.data.code, "verify-busy");

      // POST /verify/cancel aborts and frees slot immediately
      const cancelRes = await dispatch("POST", `/teleharness/api/review/${itemId}/verify/cancel`, { user, admin: true });
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.data.ok, true);
      assert.equal(cancelRes.data.cancelled, true);
      assert.equal(seenSignal.aborted, true, "AbortController signal was aborted");

      const verifyRes = await verifyPromise;
      assert.equal(verifyRes.status, 499);
      assert.equal(verifyRes.data.code, "verify-cancelled");
      assert.equal(verifyRes.data.cancelled, true);

      // Slot is free and no verdict was saved
      const optsAfter = await dispatch("GET", `/teleharness/api/review/${itemId}/verify/options`, { user, admin: true });
      assert.equal(optsAfter.data.busy, false);
      assert.equal(optsAfter.data.running, null);
      assert.equal((store.item("u1", itemId).verifications ?? []).length, 0);

      // Second cancel on idle item is idempotent
      const cancelIdle = await dispatch("POST", `/teleharness/api/review/${itemId}/verify/cancel`, { user, admin: true });
      assert.equal(cancelIdle.status, 200);
      assert.equal(cancelIdle.data.cancelled, false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
