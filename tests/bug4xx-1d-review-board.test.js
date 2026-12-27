// Regression tests for Track 1D (v2.24.5):
// BUG-427, BUG-428, BUG-430, BUG-431, BUG-432, BUG-433 (backend / snapshot / routes / verify / review).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { snapshotTree, worktreeDirtyPaths } from "../lib/review-snapshot.js";
import { openRepo } from "../lib/git.js";
import { ReviewService, ReviewStore, statusOf, summaryOf } from "../lib/review.js";
import { reviewRoutes } from "../routes/review.js";
import { cleanFilePath, compactVerification, findingsToReviewComments, parseVerifyOutput } from "../lib/verify.js";
import { buildBoard } from "../lib/attention.js";

function initRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "th-bug4xx-1d-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString("utf8");
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test User");
  writeFileSync(path.join(dir, "old.js"), "export const x = 1;\n");
  writeFileSync(path.join(dir, "drop.js"), "export const y = 2;\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return { dir, git };
}

function makeRawReq(rawText, method = "POST") {
  const req = Readable.from(rawText === null ? [] : [Buffer.from(rawText, "utf8")]);
  req.method = method;
  return req;
}

function makeRes() {
  let status = 0;
  let body = "";
  return {
    writeHead(s) { status = s; },
    end(d = "") { body += d; },
    json() { return { status, data: body ? JSON.parse(body) : null }; },
  };
}

describe("BUG-427: snapshotTree handles staged git mv / git rm cleanly", () => {
  test("worktreeDirtyPaths parses porcelain v2 -z without emitting oldPath or staged-only deletions", () => {
    const z = [
      "2 R. N... 100644 100644 100644 aaa bbb R100 new.js",
      "old.js",
      "1 D. N... 100644 000000 000000 aaa 000 drop.js",
      "2 RM N... 100644 100644 100644 aaa bbb R090 edited-moved.js",
      "orig-moved.js",
      "1 .D N... 100644 100644 000000 aaa aaa unstaged-del.js",
      "1 MD N... 100644 100644 000000 aaa bbb staged-then-del.js",
      "? untracked.js",
      "? nested-repo/",
      "u UU N... 100644 100644 100644 100644 a b c conflict.js",
      "",
    ].join("\0");
    const paths = worktreeDirtyPaths(z);
    assert.deepEqual(paths, [
      "edited-moved.js",
      "unstaged-del.js",
      "staged-then-del.js",
      "untracked.js",
      "conflict.js",
    ]);
  });

  test("snapshotTree, stale detection, and refresh succeed after staged git mv and git rm", async () => {
    const { dir, git } = initRepo();
    const storeDir = mkdtempSync(path.join(tmpdir(), "th-bug4xx-store-"));
    try {
      const store = new ReviewStore({ dir: storeDir });
      const svc = new ReviewService({
        store,
        objectsRoot: path.join(storeDir, "objects"),
        tmpDir: path.join(storeDir, "tmp"),
        emit: () => {},
      });
      await svc.turnStart({ users: ["u1"], sid: "ses_mv", dir, untrusted: false });
      writeFileSync(path.join(dir, "old.js"), "export const x = 2;\n");
      const [res] = await svc.turnEnd({ users: ["u1"], sid: "ses_mv", dir, untrusted: false, meta: { title: "Rename test" } });
      const item = res.item;
      assert.ok(item, "review item created");
      assert.equal(item.mode, "snapshot");

      // Perform staged git mv + staged git rm (old.js and drop.js no longer exist in index or worktree)
      git("mv", "old.js", "new.js");
      git("rm", "-q", "drop.js");

      // Direct snapshotTree must NOT throw "pathspec 'old.js' did not match any files"
      const repo = await openRepo(dir, { untrusted: false });
      const snap = await snapshotTree(repo, {
        objDir: path.join(storeDir, "direct-obj"),
        tmpDir: path.join(storeDir, "tmp"),
      });
      assert.ok(snap.tree && snap.tree.length >= 40, "snapshot tree hash produced");

      // detail() must detect stale instead of silently swallowing snapshot error
      const det = await svc.detail("u1", item.id, { untrusted: false });
      assert.ok(det.stale, "detail detects stale working tree after staged git mv/rm");

      // refresh() must advance revision cleanly
      const refreshed = await svc.refresh("u1", item.id, { untrusted: false });
      assert.equal(refreshed.revision, 2);
      const det2 = await svc.detail("u1", item.id, { untrusted: false });
      assert.equal(det2.stale, null);
      assert.ok(det2.fileList.some((f) => f.path === "new.js"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  test("snapshotTree preserves .git/index mtime so same-size racy-git edits are detected", async () => {
    const { dir, git } = initRepo();
    const storeDir = mkdtempSync(path.join(tmpdir(), "th-bug4xx-racy-"));
    try {
      git("config", "core.checkStat", "minimal");
      const oldPath = path.join(dir, "old.js");
      const idxPath = path.join(dir, ".git", "index");
      const pastSec = Math.floor(Date.now() / 1000) - 5;
      // Backdate both old.js and .git/index to the same past second, then edit
      // old.js with identical byte length and identical mtime (racy-git case).
      utimesSync(oldPath, pastSec, pastSec);
      git("add", "old.js");
      utimesSync(idxPath, pastSec, pastSec);
      const repo = await openRepo(dir, { untrusted: false });
      const baseSnap = await snapshotTree(repo, {
        objDir: path.join(storeDir, "obj"),
        tmpDir: path.join(storeDir, "tmp"),
      });
      writeFileSync(oldPath, "export const x = 2;\n");
      utimesSync(oldPath, pastSec, pastSec);
      const nextSnap = await snapshotTree(repo, {
        objDir: path.join(storeDir, "obj"),
        tmpDir: path.join(storeDir, "tmp"),
      });
      assert.notEqual(nextSnap.tree, baseSnap.tree, "racy same-size edit must produce a new tree");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("BUG-428: compactVerification includes summary and flat counts survive attention board", () => {
  test("compactVerification preserves summary and supports both nested and flat counts", () => {
    const full = {
      id: "vrf_1",
      verdict: "fail",
      summary: "Обнаружен критический блокер",
      revision: 2,
      counts: { blockers: 2, warnings: 1, proven: 1, unproven: 0, disputed: 1 },
      verifierEngine: "codex",
      verifierModel: "gpt-5-codex",
      authorEngine: "claude",
      crossFamily: true,
      at: 12345,
    };
    const c1 = compactVerification(full, 2);
    assert.equal(c1.summary, "Обнаружен критический блокер");
    assert.equal(c1.blockers, 2);
    assert.equal(c1.warnings, 1);
    assert.equal(c1.stale, false);

    // Re-compacting an already-compact summary must not wipe summary/counts/stale
    const c2 = compactVerification(c1, 3);
    assert.equal(c2.summary, "Обнаружен критический блокер");
    assert.equal(c2.blockers, 2);
    assert.equal(c2.warnings, 1);
    assert.equal(c2.stale, true);
    assert.equal(c2.engine, "codex");

    // Attention board carries review.verification with summary & blockers
    const board = buildBoard({
      now: 10_000,
      user: { id: "u1", role: "admin" },
      reviews: [{
        id: "rv_ABCDEF123456",
        key: "review:rv_ABCDEF123456",
        source: "chat",
        title: "Проверка",
        status: "waiting",
        needsYou: true,
        revision: 2,
        turns: 1,
        files: 1,
        additions: 5,
        deletions: 1,
        drafts: 0,
        since: 1000,
        at: 1000,
        href: "#/review/rv_ABCDEF123456",
        verification: c1,
      }],
    });
    const item = board.items.find((x) => x.key === "review:rv_ABCDEF123456");
    assert.ok(item?.review?.verification);
    assert.equal(item.review.verification.summary, "Обнаружен критический блокер");
    assert.equal(item.review.verification.blockers, 2);
  });
});

describe("BUG-430: POST /verify rejects malformed JSON (400) and closed reviews (409)", () => {
  test("malformed non-empty JSON returns 400 and accepted/dismissed reviews return 409 before verifier runs", async () => {
    const { dir } = initRepo();
    const storeDir = mkdtempSync(path.join(tmpdir(), "th-bug4xx-430-"));
    try {
      const store = new ReviewStore({ dir: storeDir });
      const svc = new ReviewService({
        store,
        objectsRoot: path.join(storeDir, "objects"),
        tmpDir: path.join(storeDir, "tmp"),
        emit: () => {},
      });
      await svc.turnStart({ users: ["u1"], sid: "ses_430", dir, untrusted: false });
      writeFileSync(path.join(dir, "old.js"), "export const x = 42;\n");
      const [res1] = await svc.turnEnd({ users: ["u1"], sid: "ses_430", dir, untrusted: false, meta: { title: "Verify guard" } });
      const item = res1.item;

      let verifierRuns = 0;
      const verifier = {
        listEnginesFor: () => ({ authorEngine: "claude", engines: [], recommended: null }),
        run: async ({ revision }) => {
          verifierRuns += 1;
          return parseVerifyOutput(JSON.stringify({ verdict: "pass", summary: "ok", criteria: [], findings: [] }), {
            verifierEngine: "codex",
            revision,
          });
        },
      };
      const table = reviewRoutes({
        sendJson: (res, status, data) => { res.writeHead(status); res.end(JSON.stringify(data)); },
        readJsonBody: async () => null,
        reviews: svc,
        untrusted: () => false,
        planRun: async () => ({ ok: true }),
        verifier,
      });
      const callRaw = async (method, p, rawBody) => {
        const route = table.find((x) => (Array.isArray(x.method) ? x.method.includes(method) : x.method === method) && (typeof x.path === "string" ? x.path === p : x.path.test(p)));
        const match = typeof route.path === "string" ? null : p.match(route.path);
        const res = makeRes();
        await route.handler({ req: makeRawReq(rawBody, method), res, url: new URL("http://x" + p), user: { id: "u1", role: "admin" }, admin: true, match });
        return res.json();
      };

      // 1. Malformed non-empty JSON -> 400 on /verify, /verify/drafts, /preview
      for (const ep of ["/verify", "/verify/drafts", "/preview"]) {
        const r = await callRaw("POST", `/teleharness/api/review/${item.id}${ep}`, "{bad json");
        assert.equal(r.status, 400, `${ep} rejects malformed JSON with 400`);
        const arr = await callRaw("POST", `/teleharness/api/review/${item.id}${ep}`, "[]");
        assert.equal(arr.status, 400, `${ep} rejects JSON array with 400`);
      }
      assert.equal(verifierRuns, 0, "verifier must not run on malformed JSON");

      // 2. Empty body on open review is still allowed -> 200
      const okEmpty = await callRaw("POST", `/teleharness/api/review/${item.id}/verify`, "");
      assert.equal(okEmpty.status, 200);
      assert.equal(verifierRuns, 1);

      // 3. Accept review -> POST /verify must return 409 closed and never run verifier
      await svc.accept("u1", item.id, { key: "acc_key_0001", revision: item.revision, untrusted: false });
      const closedAcc = await callRaw("POST", `/teleharness/api/review/${item.id}/verify`, "{}");
      assert.equal(closedAcc.status, 409);
      assert.equal(closedAcc.data.code, "closed");
      assert.equal(closedAcc.data.state, "accepted");
      assert.equal(verifierRuns, 1, "verifier must not run on accepted review");

      // 4. Dismissed review -> POST /verify must also return 409 closed
      await svc.turnStart({ users: ["u1"], sid: "ses_430b", dir, untrusted: false });
      writeFileSync(path.join(dir, "old.js"), "export const x = 43;\n");
      const [res2] = await svc.turnEnd({ users: ["u1"], sid: "ses_430b", dir, untrusted: false, meta: { title: "Dismiss guard" } });
      const item2 = res2.item;
      svc.dismiss("u1", item2.id, { key: "dis_key_0001" });
      const closedDis = await callRaw("POST", `/teleharness/api/review/${item2.id}/verify`, "");
      assert.equal(closedDis.status, 409);
      assert.equal(closedDis.data.code, "closed");
      assert.equal(closedDis.data.state, "dismissed");
      assert.equal(verifierRuns, 1, "verifier must not run on dismissed review");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("BUG-431 & BUG-432: queue sorting and closed review status", () => {
  test("ReviewService.summaries sorts waiting (needsYou) above older returned and chat-deleted items", () => {
    const storeDir = mkdtempSync(path.join(tmpdir(), "th-bug4xx-431-"));
    try {
      const store = new ReviewStore({ dir: storeDir });
      const mk = (id, state, since, extra = {}) => ({
        id,
        source: { kind: "chat", sid: "s_" + id },
        dir: "/tmp/p",
        title: id,
        state,
        revision: 1,
        createdAt: since,
        updatedAt: since,
        mode: "turns",
        revisions: [{ n: 1, at: since, turns: 1, files: [] }],
        comments: [],
        sends: [],
        viewed: {},
        ...extra,
      });
      const data = store.data("u1");
      data.items.rv_ret = mk("rv_ret", "returned", 100);
      data.items.rv_del = mk("rv_del", "pending", 200, { chatDeleted: true });
      data.items.rv_w2 = mk("rv_w2", "pending", 400);
      data.items.rv_w1 = mk("rv_w1", "pending", 300);
      data.items.rv_acc = mk("rv_acc", "accepted", 50);
      data.items.rv_dis = mk("rv_dis", "dismissed", 60);
      store.save("u1");

      const svc = new ReviewService({ store, emit: () => {} });
      const list = svc.summaries("u1");
      assert.deepEqual(list.map((x) => x.id), ["rv_w1", "rv_w2", "rv_ret", "rv_del"]);

      // BUG-432: accepted/dismissed statusOf returns explicit closed status, never "waiting"
      assert.equal(statusOf(data.items.rv_acc), "accepted");
      assert.equal(statusOf(data.items.rv_dis), "dismissed");
      assert.equal(summaryOf(data.items.rv_acc).status, "accepted");
      assert.equal(summaryOf(data.items.rv_dis).status, "dismissed");
      assert.equal(summaryOf(data.items.rv_acc).needsYou, false);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });
});

describe("BUG-433: cleanFilePath and findingsToReviewComments preserve turns-mode absolute paths", () => {
  test("cleanFilePath preserves leading slash on absolute paths and still blocks traversal/bare root", () => {
    assert.equal(cleanFilePath("/tmp/proj/src/app.js"), "/tmp/proj/src/app.js");
    assert.equal(cleanFilePath("///tmp/proj/src/app.js"), "/tmp/proj/src/app.js");
    assert.equal(cleanFilePath("src/app.js"), "src/app.js");
    assert.equal(cleanFilePath("/"), null);
    assert.equal(cleanFilePath("///"), null);
    assert.equal(cleanFilePath("/tmp/../etc/passwd"), null);
    assert.equal(cleanFilePath("a\nb.js"), null);
  });

  test("parseVerifyOutput and findingsToReviewComments anchor turns-mode absolute paths to lines", () => {
    const raw = JSON.stringify({
      verdict: "fail",
      summary: "Блокер",
      criteria: [],
      findings: [
        { id: "F1", severity: "blocker", title: "Ошибка", file: "/tmp/no-git/app.js", line: 12, detail: "Bad" },
        { id: "F2", severity: "warning", title: "Legacy stripped", file: "tmp/no-git/app.js", line: 20, detail: "Warn" },
      ],
    });
    const v = parseVerifyOutput(raw, { revision: 1 });
    assert.equal(v.findings[0].file, "/tmp/no-git/app.js");

    const comments = findingsToReviewComments(v, {
      revision: 1,
      files: [{ path: "/tmp/no-git/app.js" }],
    });
    assert.equal(comments.length, 2);
    assert.equal(comments[0].body.side, "new");
    assert.equal(comments[0].body.file, "/tmp/no-git/app.js");
    assert.equal(comments[0].body.from, 12);
    // Legacy stripped finding path also resolves to the absolute review file path
    assert.equal(comments[1].body.side, "new");
    assert.equal(comments[1].body.file, "/tmp/no-git/app.js");
    assert.equal(comments[1].body.from, 20);
  });
});
