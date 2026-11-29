import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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
