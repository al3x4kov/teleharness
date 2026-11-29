import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encrypt, decrypt } from "../lib/github/secrets.js";
import { validateDuration } from "../lib/temporal/external-workflows.js";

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
