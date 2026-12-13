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
import vm from "node:vm";
import { discoverSkills } from "../lib/security/skill-mcp-firewall.js";
import { inspectProjectDir } from "../lib/workspace-registry.js";
import { DICTIONARIES, loadDict, registerDict, t as i18nT } from "../src/lib/i18n.js";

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


test("skill-mcp-firewall discoverSkills reads files via single descriptor without stat-then-read race (#108)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-sast-fw-"));
  try {
    const skillDir = path.join(dir, "demo-skill");
    mkdirSync(path.join(skillDir, "nested"), { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: Demo Skill\n---\n# Demo\n", "utf8");
    writeFileSync(path.join(skillDir, "nested", "helper.txt"), "hello\n", "utf8");
    writeFileSync(path.join(skillDir, "oversize.bin"), Buffer.alloc(2 * 1024 * 1024 + 16, 0x41));
    if (process.platform !== "win32") {
      symlinkSync(path.join(dir, "does-not-exist"), path.join(skillDir, "dangling.txt"));
    }

    const found = discoverSkills([{ source: "custom", dir }]);
    assert.equal(found.length, 1);
    const rels = found[0].files.map((f) => f.relPath);
    assert.deepEqual(rels, ["nested/helper.txt", "SKILL.md"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const fwSrc = readFileSync(path.join(repoRoot, "lib/security/skill-mcp-firewall.js"), "utf8");
  assert.match(fwSrc, /fs\.openSync\(full,\s*fs\.constants\.O_RDONLY\)/);
  assert.match(fwSrc, /fs\.fstatSync\(fd\)/);
  assert.match(fwSrc, /fs\.readFileSync\(fd\)/);
  assert.doesNotMatch(fwSrc, /fs\.statSync\(full\)/);
});

test("workspace-registry inspectProjectDir opens .git via O_NOFOLLOW handle without TOCTOU (#109)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-sast-ws-"));
  try {
    // 1. Standard .git directory
    const repo = path.join(dir, "main-repo");
    mkdirSync(path.join(repo, ".git", "worktrees", "wt1"), { recursive: true });
    writeFileSync(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    writeFileSync(path.join(repo, ".git", "worktrees", "wt1", "HEAD"), "ref: refs/heads/feat/secure\n", "utf8");

    const mainMeta = await inspectProjectDir(repo);
    assert.equal(mainMeta.isGit, true);
    assert.equal(mainMeta.isWorktree, false);
    assert.equal(mainMeta.branch, "main");

    // 2. Worktree .git file
    const wt = path.join(dir, "wt-repo");
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(wt, ".git"), `gitdir: ${path.join(repo, ".git", "worktrees", "wt1")}\n`, "utf8");

    const wtMeta = await inspectProjectDir(wt);
    assert.equal(wtMeta.isGit, true);
    assert.equal(wtMeta.isWorktree, true);
    assert.equal(wtMeta.branch, "feat/secure");

    // 3. Symlink .git rejected on POSIX via O_NOFOLLOW
    if (process.platform !== "win32") {
      const symRepo = path.join(dir, "sym-repo");
      mkdirSync(symRepo, { recursive: true });
      symlinkSync(path.join(repo, ".git"), path.join(symRepo, ".git"));
      const symMeta = await inspectProjectDir(symRepo);
      assert.equal(symMeta.isGit, false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("i18n and TurnPreloader use Map caches immune to remote property injection (#110-#113)", async () => {
  registerDict("__proto__", { polluted: "yes" });
  registerDict("constructor", { polluted: "yes" });
  assert.equal(({}).polluted, undefined);
  assert.equal("__proto__" in DICTIONARIES, false);
  assert.equal("constructor" in DICTIONARIES, false);
  assert.ok(DICTIONARIES.en && DICTIONARIES.ru);
  await assert.rejects(() => loadDict("__proto__"), /unsupported language/);
  assert.equal(i18nT("toString"), "toString");
  assert.equal(i18nT("constructor"), "constructor");

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const i18nSrc = readFileSync(path.join(repoRoot, "src/lib/i18n.js"), "utf8");
  assert.match(i18nSrc, /const DICTS = new Map\(/);
  assert.match(i18nSrc, /const pluralRules = new Map\(\)/);
  assert.doesNotMatch(i18nSrc, /DICTS\[id\]\s*=/);
  assert.doesNotMatch(i18nSrc, /pluralRules\[id\]/);

  const preloaderSrc = readFileSync(path.join(repoRoot, "src/components/chat/TurnPreloader.jsx"), "utf8");
  assert.match(preloaderSrc, /const variantCache = new Map\(\)/);
  assert.doesNotMatch(preloaderSrc, /variantCache\[/);
});
test("site/site.js inspector only assigns allowlisted static asset paths to img.src (#114)", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const siteJs = readFileSync(path.join(repoRoot, "site/site.js"), "utf8");
  const enHtml = readFileSync(path.join(repoRoot, "site/index.html"), "utf8");
  const ruHtml = readFileSync(path.join(repoRoot, "site/ru/index.html"), "utf8");

  const htmlSrcs = [];
  for (const html of [enHtml, ruHtml]) {
    for (const m of html.matchAll(/data-src="([^"]+)"/g)) {
      htmlSrcs.push(m[1]);
    }
  }
  assert.ok(htmlSrcs.length >= 14, `expected at least 14 data-src attributes, got ${htmlSrcs.length}`);

  // Extract ALLOWED_INSP_SRCS and resolveInspectorSrc from site/site.js and test them directly
  const m = siteJs.match(/(var ALLOWED_INSP_SRCS = \[[\s\S]*?\];[\s\S]*?function resolveInspectorSrc\(raw\)[\s\S]*?\})/);
  assert.ok(m, "site/site.js must define ALLOWED_INSP_SRCS and resolveInspectorSrc");
  const sandbox = {};
  vm.runInNewContext(m[1] + "\nthis.resolve = resolveInspectorSrc;", sandbox);

  for (const s of htmlSrcs) {
    assert.equal(sandbox.resolve(s), s, `HTML data-src must be allowlisted: ${s}`);
  }
  for (const bad of [
    "javascript:alert(1)",
    "data:image/svg+xml,<svg onload=alert(1)>",
    "https://evil.example/x.png",
    "//evil.example/x.png",
    "../../etc/passwd",
    "assets/../../evil.png",
    "",
    null,
  ]) {
    assert.equal(sandbox.resolve(bad), "", `malicious data-src must be rejected: ${bad}`);
  }
});

test("acp-registry acpContextLimit avoids mixed anchored/unanchored regex alternations (#117)", async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const src = readFileSync(path.join(repoRoot, "lib/acp-registry.js"), "utf8");
  assert.doesNotMatch(src, /\/\^gemini\\b\|/);
  assert.doesNotMatch(src, /\/\^\(gpt-5\|o3\|o4\)\|/);

  const { acpContextLimit } = await import("../lib/acp-registry.js");
  assert.equal(acpContextLimit("custom", { modelId: "gemini" }), 1_000_000);
  assert.equal(acpContextLimit("custom", { modelId: "google/gemini-2.5-pro" }), 1_000_000);
  assert.equal(acpContextLimit("custom", { modelId: "antigravity-preview" }), 1_000_000);
  assert.equal(acpContextLimit("custom", { modelId: "gpt-5.2" }), 258_000);
  assert.equal(acpContextLimit("custom", { modelId: "openai/codex-mini" }), 258_000);
  assert.equal(acpContextLimit("custom", { modelId: "claude-sonnet-4-6" }), 200_000);
});

test("build-guide strips HTML tags without regex reassembly and escapes raw HTML via allowlist (#118-#121)", async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const guideSrc = readFileSync(path.join(repoRoot, "scripts/build-guide.mjs"), "utf8");
  assert.doesNotMatch(guideSrc, /\.replace\(\/<\[\^>\]\+>\/g/);
  assert.doesNotMatch(guideSrc, /<script\\b/);

  const { stripHtmlTags, headingSlug, renderBodyHtml } = await import("../scripts/build-guide.mjs");

  // Nested/malformed tag payloads must not reassemble into <script>
  assert.equal(stripHtmlTags("<scr<script>ipt>alert(1)</script>"), "alert(1)");
  assert.equal(stripHtmlTags("<span class=\"ui-ref\">Settings</span> › <code>MCP</code>"), "Settings › MCP");
  assert.equal(stripHtmlTags("<<img src=x onerror=alert(1)>>safe"), "safe");
  assert.equal(headingSlug("<scr<script>ipt>Setup Guide</script>"), "setup-guide");

  // renderBodyHtml must allow <kbd>/<br> and escape raw <script>, </script >, nested tags, and event handlers
  const page = {
    lang: "en",
    slug: "security-sample",
    rel: "docs/guide/en/security-sample.md",
    body: [
      "## Heading with <scr<script>ipt>Alert</script> text",
      "",
      "Press <kbd>Ctrl</kbd>+<kbd>K</kbd>.",
      "",
      "<script>alert(1)</script>",
      "",
      "<script>alert(2)</script >",
      "",
      "Inline <scr<script>ipt>alert(3)</script> and <img src=x onerror=alert(4)>.",
    ].join("\n"),
  };
  const html = renderBodyHtml(page, { en: {}, ru: {} }, repoRoot);
  assert.ok(html.includes("<kbd>Ctrl</kbd>+<kbd>K</kbd>"), "safe <kbd> tags must be preserved");
  assert.doesNotMatch(html, /<script\b/i, "raw <script> tags must be escaped");
  assert.doesNotMatch(html, /<\/script\s*>/i, "raw </script > closing tags must be escaped");
  assert.doesNotMatch(html, /<img\b[^>]*onerror=/i, "raw <img> with event handler must be escaped");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "script block must be HTML-escaped");
  assert.ok(html.includes("&lt;script&gt;alert(2)&lt;/script &gt;"), "spaced closing script tag must be HTML-escaped");
});
