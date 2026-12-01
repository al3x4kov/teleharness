import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPendingStore } from "../lib/security/pending-changes.js";
import { MAX_CONFIG_BYTES, safeReadTextFile } from "../lib/mcp-adapters/common.js";
import { generatePairCode } from "../lib/telegram-bridge.js";
import { encrypt, decrypt } from "../lib/github/secrets.js";
import { validateDuration } from "../lib/temporal/external-workflows.js";
import { buildUpstreamOptions } from "../lib/proxy.js";
import { parseQuery } from "../src/lib/router.js";
import { cleanForSpeech } from "../src/lib/voice-text.js";
import { newId } from "../lib/review.js";

test("github/secrets enforces 16-byte GCM auth tag and 12-byte IV", () => {
  const key = randomBytes(32);
  const box = encrypt(key, "secret-token-value");
  assert.equal(decrypt(key, box), "secret-token-value");

  const [v, iv, ct, tag] = box.split(":");
  const shortTag = Buffer.from(tag, "base64").subarray(0, 8).toString("base64");
  assert.throws(() => decrypt(key, [v, iv, ct, shortTag].join(":")), /неизвестном формате/i);

  const shortIv = Buffer.from(iv, "base64").subarray(0, 8).toString("base64");
  assert.throws(() => decrypt(key, [v, shortIv, ct, tag].join(":")), /неизвестном формате/i);
});

test("validateDuration parses compound durations and resists ReDoS input in linear time", () => {
  assert.equal(validateDuration("30s", "timeout"), "30s");
  assert.equal(validateDuration("1h30m500ms", "timeout"), "1h30m500ms");
  assert.equal(validateDuration(60, "timeout"), "60s");
  assert.equal(validateDuration("", "timeout"), "");

  assert.throws(() => validateDuration("10d", "timeout"), /Некорректная длительность/);

  const t0 = performance.now();
  assert.throws(() => validateDuration("1".repeat(50000) + "x", "timeout"), /Некорректная длительность/);
  assert.throws(() => validateDuration("1s".repeat(20), "timeout"), /Некорректная длительность/);
  const dt = performance.now() - t0;
  assert.ok(dt < 100, `validateDuration took too long (${dt.toFixed(1)}ms) — possible ReDoS`);
});

test("buildUpstreamOptions binds requests strictly to trusted upstream origin", () => {
  const ok = buildUpstreamOptions("http://127.0.0.1:4196", "/session/abc?limit=10", "GET", {});
  assert.equal(ok.hostname, "127.0.0.1");
  assert.equal(ok.port, "4196");
  assert.equal(ok.path, "/session/abc?limit=10");

  for (const bad of [
    "//evil.example/steal",
    "http://evil.example/steal",
    "/\\evil.example/steal",
    "/ok\r\nX-Injected: 1",
    "/ok\0null",
    "relative/path",
  ]) {
    assert.throws(() => buildUpstreamOptions("http://127.0.0.1:4196", bad, "GET", {}), /invalid upstream path|upstream origin mismatch/);
  }
});

test("parseQuery drops prototype-pollution keys and returns a plain object", () => {
  const q = parseQuery("?__proto__=polluted&constructor=bad&prototype=bad&mid=msg_1");
  assert.deepStrictEqual(q, { mid: "msg_1" });
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.hasOwn(q, "__proto__"), false);
  assert.equal(Object.hasOwn(q, "constructor"), false);
  assert.equal(Object.hasOwn(q, "prototype"), false);
});

test("cleanForSpeech strips nested/split HTML tags iteratively without leftover angle brackets", () => {
  const cleaned = cleanForSpeech("Привет <scr<script>ipt>alert(1)</scr</script>ipt> мир <b>тест</b>!");
  assert.ok(!cleaned.includes("<"), `unexpected < in: ${cleaned}`);
  assert.ok(!cleaned.includes(">"), `unexpected > in: ${cleaned}`);
  assert.ok(!cleaned.includes("<script"), `unexpected <script in: ${cleaned}`);
  assert.ok(cleaned.includes("Привет") && cleaned.includes("мир") && cleaned.includes("тест"));
});

test("review newId generates unbiased 12-char base62 identifiers", () => {
  const seen = new Set();
  for (let i = 0; i < 100; i++) {
    const id = newId("rev");
    assert.match(id, /^rev_[0-9A-Za-z]{12}$/);
    seen.add(id);
  }
  assert.equal(seen.size, 100);
});

test("pending-changes applies files race-free via O_NOFOLLOW fd and rejects symlinks, dirs, and missing stages", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-sast-pending-"));
  try {
    const root = path.join(dir, "work");
    const dataDir = path.join(dir, "data");
    mkdirSync(root, { recursive: true });
    const store = createPendingStore({ dataDir });

    // 1. Creating a nested new file succeeds (creates parent dirs safely)
    const cNew = store.stage({ userId: "u1", root, relPath: "nested/dir/NOTES.md", origSha256: null, proposedContent: "hello\n" });
    const resNew = store.apply(cNew.id, { userId: "u1" });
    assert.equal(resNew.ok, true);
    assert.equal(readFileSync(path.join(root, "nested/dir/NOTES.md"), "utf8"), "hello\n");

    // 2. Missing stage file returns 410 stage_missing
    const cMissing = store.stage({ userId: "u1", root, relPath: "other.md", origSha256: null, proposedContent: "x" });
    unlinkSync(cMissing.stageFile);
    const resMissing = store.apply(cMissing.id, { userId: "u1" });
    assert.equal(resMissing.ok, false);
    assert.equal(resMissing.status, 410);
    assert.equal(resMissing.code, "stage_missing");

    // 3. Target is a directory -> 409 is_directory
    mkdirSync(path.join(root, "adir"), { recursive: true });
    const cDir = store.stage({ userId: "u1", root, relPath: "adir", origSha256: null, proposedContent: "x" });
    const resDir = store.apply(cDir.id, { userId: "u1" });
    assert.equal(resDir.ok, false);
    assert.equal(resDir.status, 409);
    assert.equal(resDir.code, "is_directory");

    // 4. Symlink target (live & dangling) and symlink parent denied on POSIX
    if (process.platform !== "win32") {
      const outside = path.join(dir, "outside.txt");
      writeFileSync(outside, "secret\n");
      symlinkSync(outside, path.join(root, "live-link.md"));
      const cLive = store.stage({ userId: "u1", root, relPath: "live-link.md", origSha256: null, proposedContent: "pwn" });
      const resLive = store.apply(cLive.id, { userId: "u1" });
      assert.equal(resLive.ok, false);
      assert.equal(resLive.status, 409);
      assert.equal(resLive.code, "symlink_denied");

      symlinkSync(path.join(dir, "nonexistent-target.txt"), path.join(root, "dangling-link.md"));
      const cDangling = store.stage({ userId: "u1", root, relPath: "dangling-link.md", origSha256: null, proposedContent: "pwn" });
      const resDangling = store.apply(cDangling.id, { userId: "u1" });
      assert.equal(resDangling.ok, false);
      assert.equal(resDangling.status, 409);
      assert.equal(resDangling.code, "symlink_denied");

      const outsideDir = path.join(dir, "outside-dir");
      mkdirSync(outsideDir, { recursive: true });
      symlinkSync(outsideDir, path.join(root, "linked-dir"));
      const cParent = store.stage({ userId: "u1", root, relPath: "linked-dir/file.md", origSha256: null, proposedContent: "pwn" });
      const resParent = store.apply(cParent.id, { userId: "u1" });
      assert.equal(resParent.ok, false);
      assert.equal(resParent.status, 409);
      assert.equal(resParent.code, "symlink_denied");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("safeReadTextFile reads via single O_NOFOLLOW descriptor, enforces size limit, and rejects dirs/symlinks", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-sast-mcp-read-"));
  try {
    const okPath = path.join(dir, "config.json");
    writeFileSync(okPath, "{\"ok\":true}", "utf8");
    const ok = safeReadTextFile(okPath);
    assert.equal(ok.status, "ok");
    assert.equal(ok.rawText, "{\"ok\":true}");
    assert.equal(ok.size, 11);
    assert.match(ok.sha256, /^[0-9a-f]{64}$/);

    const missing = safeReadTextFile(path.join(dir, "nope.json"));
    assert.equal(missing.status, "missing");

    const asDir = safeReadTextFile(dir);
    assert.equal(asDir.status, "read_error");

    const bigPath = path.join(dir, "too-big.json");
    writeFileSync(bigPath, Buffer.alloc(MAX_CONFIG_BYTES + 1, 0x20));
    const big = safeReadTextFile(bigPath);
    assert.equal(big.status, "read_error");
    assert.match(big.message, /слишком большой/i);

    if (process.platform !== "win32") {
      const linkPath = path.join(dir, "link.json");
      symlinkSync(okPath, linkPath);
      const linked = safeReadTextFile(linkPath);
      assert.equal(linked.status, "read_error");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("telegram-bridge generatePairCode uses unbiased crypto.randomInt over PAIR_ALPHABET", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const code = generatePairCode(6);
    assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    seen.add(code);
  }
  assert.ok(seen.size >= 195, `expected near-unique pair codes, got ${seen.size}/200`);
});

test("ops/sandbox/linux/Dockerfile.sandbox pins base image by sha256 digest and declares HEALTHCHECK", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const df = readFileSync(path.join(repoRoot, "ops/sandbox/linux/Dockerfile.sandbox"), "utf8");
  assert.match(df, /^FROM debian:bookworm-slim@sha256:[0-9a-f]{64}$/m);
  assert.match(df, /^HEALTHCHECK\s+/m);
  assert.match(df, /^USER 65534:65534$/m);
});
