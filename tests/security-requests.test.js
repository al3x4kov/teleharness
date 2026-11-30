import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequestStore, GRANT_TTL_MS, MAX_PENDING_PER_USER, REQUEST_TTL_MS } from "../lib/security/requests.js";

test("FEAT-20.5: request store handles dedup, max 10 limit, 7d expiry, version 409, and 24h chat grants", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "th-req-"));
  let clock = 1_700_000_000_000;
  const evs = [];
  try {
    const store = createRequestStore({ dataDir: dir, now: () => clock, onEvent: (type, req) => evs.push({ type, id: req.id }) });

    // Rejects wildcard & internal
    assert.equal(store.create({ userId: "u1", domain: "*.example.com" }).ok, false);
    assert.equal(store.create({ userId: "u1", domain: "127.0.0.1" }).ok, false);

    // Create & duplicate
    const r1 = store.create({ userId: "u1", userName: "ivan", chatId: "chat-1", domain: "API.Example.com", reason: "need API" });
    assert.equal(r1.ok, true);
    assert.equal(r1.duplicate, false);
    assert.equal(r1.request.domain, "api.example.com");
    assert.equal(r1.request.version, 1);

    const r1Dup = store.create({ userId: "u1", chatId: "chat-1", domain: "api.example.com" });
    assert.equal(r1Dup.ok, true);
    assert.equal(r1Dup.duplicate, true);
    assert.equal(r1Dup.request.id, r1.request.id);

    // Fill up to MAX_PENDING_PER_USER (10)
    for (let i = 2; i <= MAX_PENDING_PER_USER; i++) {
      const r = store.create({ userId: "u1", chatId: "chat-1", domain: `d${i}.example.com` });
      assert.equal(r.ok, true);
    }
    const r11 = store.create({ userId: "u1", domain: "d11.example.com" });
    assert.equal(r11.ok, false);
    assert.equal(r11.status, 429);

    // Wrong version → 409
    const badVer = store.decide({ id: r1.request.id, action: "allow_once", version: 99, adminId: "admin" });
    assert.equal(badVer.ok, false);
    assert.equal(badVer.status, 409);

    // Approve allow_once → 24h chat-scoped grant
    const okDec = store.decide({ id: r1.request.id, action: "allow_once", version: 1, adminId: "admin" });
    assert.equal(okDec.ok, true);
    assert.equal(okDec.request.status, "approved");
    assert.equal(okDec.grant.domain, "api.example.com");
    assert.equal(store.activeGrants("u1", "chat-1").length, 1);
    assert.equal(store.activeGrants("u1", "chat-other").length, 0);

    // Second decision on same request → 409 already_decided
    const again = store.decide({ id: r1.request.id, action: "deny", version: 2, adminId: "admin" });
    assert.equal(again.ok, false);
    assert.equal(again.status, 409);

    // Advance 25h → grant expired, other pending still alive
    clock += GRANT_TTL_MS + 60_000;
    assert.equal(store.activeGrants("u1", "chat-1").length, 0);
    assert.equal(store.pendingCount(), MAX_PENDING_PER_USER - 1);

    // Advance past 7d → all pending expire
    clock += REQUEST_TTL_MS;
    assert.equal(store.pendingCount(), 0);
    assert.ok(store.list({ userId: "u1", status: "expired" }).length === MAX_PENDING_PER_USER - 1);
    assert.ok(evs.length >= 11);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
