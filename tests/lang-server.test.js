// FEAT-03.30: server-e2e test for GET|PUT /teleharness/api/me/lang,
// user.lang in GET /teleharness/api/auth/me, RBAC/isolation (admin + tenant + 401 + 400),
// and static serving of /teleharness/locales/*.json.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnPortal } from "./helpers/spawn-server.mjs";
import { startFakeOpencode } from "./helpers/fake-opencode.mjs";

const ADMIN = "a".repeat(20) + "-lang-srv-" + "7".repeat(24);
const TMP = mkdtempSync(path.join(tmpdir(), "teleharness-lang-srv-"));
const PUB = path.join(TMP, "public");
let up, srv, tenant;

const api = (p, { method = "GET", body, token = ADMIN } = {}) =>
  fetch(srv.base + p, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      origin: srv.base,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

before(async () => {
  mkdirSync(path.join(PUB, "locales"), { recursive: true });
  writeFileSync(path.join(PUB, "index.html"), "<!doctype html><html></html>", "utf8");
  writeFileSync(path.join(PUB, "locales", "ja.json"), JSON.stringify({ "common.settings": "設定" }), "utf8");
  up = await startFakeOpencode();
  srv = await spawnPortal({
    upstream: up.url,
    env: {
      TELEHARNESS_ADMIN_TOKEN: ADMIN,
      TELEHARNESS_PUBLIC_DIR: PUB,
    },
  });
  tenant = await (await api("/teleharness/api/admin/users", { method: "POST", body: { name: "lang-tenant", engines: ["opencode"] } })).json();
});

after(async () => {
  await srv?.stop();
  await up?.close();
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

test("unauthenticated GET/PUT /api/me/lang returns 401", async () => {
  assert.equal((await api("/teleharness/api/me/lang", { token: null })).status, 401);
  assert.equal((await api("/teleharness/api/me/lang", { method: "PUT", body: { lang: "en" }, token: null })).status, 401);
});

test("default lang is en in /auth/me and /me/lang; PUT updates per-user cleanly for admin and tenant", async () => {
  const meAdmin0 = await (await api("/teleharness/api/auth/me")).json();
  assert.equal(meAdmin0.user.lang, "en");

  const r1 = await api("/teleharness/api/me/lang", { method: "PUT", body: { lang: "ja" } });
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { lang: "ja" });

  const meAdmin1 = await (await api("/teleharness/api/auth/me")).json();
  assert.equal(meAdmin1.user.lang, "ja");

  // Tenant stays isolated at en, then sets ar
  const meTenant0 = await (await api("/teleharness/api/auth/me", { token: tenant.token })).json();
  assert.equal(meTenant0.user.lang, "en");

  const rt = await api("/teleharness/api/me/lang", { method: "PUT", body: { lang: "ar" }, token: tenant.token });
  assert.equal(rt.status, 200);
  assert.deepEqual(await rt.json(), { lang: "ar" });

  const gt = await (await api("/teleharness/api/me/lang", { token: tenant.token })).json();
  assert.equal(gt.lang, "ar");

  // Admin still ja
  const ga = await (await api("/teleharness/api/me/lang")).json();
  assert.equal(ga.lang, "ja");

  // Invalid language rejected with 400
  const rBad = await api("/teleharness/api/me/lang", { method: "PUT", body: { lang: "xx-invalid" } });
  assert.equal(rBad.status, 400);
});

test("static locale bundle /teleharness/locales/ja.json served with 200 and application/json", async () => {
  const res = await fetch(`${srv.base}/teleharness/locales/ja.json`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /application\/json/);
  assert.deepEqual(await res.json(), { "common.settings": "設定" });
});
