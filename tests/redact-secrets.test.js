import { test } from "node:test";
import assert from "node:assert/strict";
import { redactSecrets, hasSecret, maskToken, escapeHtml, truncateForTelegram, REDACTED } from "../lib/redact-secrets.js";

test("redactSecrets: GitHub, OpenAI/Anthropic, Slack, Telegram bot tokens, Bearer, PEM, URL creds, KV", () => {
  const samples = [
    ["TOKEN=ghp_1234567890abcdef123456 rm -rf /tmp/foo", "ghp_1234567890abcdef123456"],
    ["github_pat_11ABCDEF0123456789_abcdef0123456789", "github_pat_11ABCDEF0123456789_abcdef0123456789"],
    ["OPENAI_API_KEY=sk-proj-abcDEF1234567890xyz", "sk-proj-abcDEF1234567890xyz"],
    ["Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig1234567890", "eyJhbGciOiJIUzI1NiJ9"],
    ["curl https://api.telegram.org/bot" + "123456789" + ":" + "AAH_" + "abcdefghijklmnopqrstuvwxyz1234/getMe", "AAH_" + "abcdefghijklmnopqrstuvwxyz1234"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef123456\n-----END OPENSSH PRIVATE KEY-----", "abcdef123456"],
    ["https://admin:SuperSecretPass@proxy.local:8080", "SuperSecretPass"],
    ["DB_PASSWORD='my-secret-password-99'", "my-secret-password-99"],
    ["xoxb-1234567890-abcdefghijk", "xoxb-1234567890-abcdefghijk"],
  ];
  for (const [raw, secret] of samples) {
    const out = redactSecrets(raw);
    assert.equal(out.includes(secret), false, `secret leaked in: ${out}`);
    assert.equal(out.includes(REDACTED), true, `expected REDACTED in: ${out}`);
    assert.equal(hasSecret(raw), true);
  }
});

test("redactSecrets: extraValues scrubs explicit secret strings, normal text untouched", () => {
  assert.equal(redactSecrets("обычный текст git status --short"), "обычный текст git status --short");
  assert.equal(hasSecret("npm run test:unit"), false);
  const out = redactSecrets("bot key is customSecretVal99 here", ["customSecretVal99"]);
  assert.equal(out, `bot key is ${REDACTED} here`);
});

test("maskToken, escapeHtml, truncateForTelegram", () => {
  assert.equal(maskToken(""), "");
  assert.equal(maskToken("short"), "••••");
  assert.equal(maskToken("123456:ABCDEFGH9876"), "••••9876");

  assert.equal(escapeHtml('<b>a & "b" > c</b>'), "&lt;b&gt;a &amp; &quot;b&quot; &gt; c&lt;/b&gt;");

  const long = "x".repeat(5000);
  const t = truncateForTelegram(long, { maxLen: 3800 });
  assert.equal(t.truncated, true);
  assert.ok(t.text.length <= 3800);
  assert.ok(t.text.includes("в портале"));
  assert.ok(t.omitted > 1000);
});
