import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  formatScorecardBadge,
  resolveScorecardBadge,
  scoreToColor,
  validateBadgePayload,
} from "../scripts/fetch-scorecard-badge.mjs";

test("scoreToColor matches official Shields.io OpenSSF Scorecard color scale", () => {
  assert.equal(scoreToColor(0), "red");
  assert.equal(scoreToColor(1.9), "red");
  assert.equal(scoreToColor(2), "yellow");
  assert.equal(scoreToColor(4.9), "yellow");
  assert.equal(scoreToColor(5), "yellowgreen");
  assert.equal(scoreToColor(6.5), "yellowgreen");
  assert.equal(scoreToColor(7.9), "yellowgreen");
  assert.equal(scoreToColor(8), "green");
  assert.equal(scoreToColor(9.9), "green");
  assert.equal(scoreToColor(10), "brightgreen");
  assert.equal(scoreToColor(NaN), "lightgrey");
});

test("formatScorecardBadge produces valid Shields Endpoint Schema v1 payload", () => {
  const b1 = formatScorecardBadge(6.5);
  assert.deepEqual(b1, {
    schemaVersion: 1,
    label: "OpenSSF Scorecard",
    message: "6.5 / 10",
    color: "yellowgreen",
  });
  assert.equal(validateBadgePayload(b1), true);

  const b2 = formatScorecardBadge(10);
  assert.equal(b2.message, "10 / 10");
  assert.equal(b2.color, "brightgreen");

  assert.throws(() => formatScorecardBadge(-1), RangeError);
  assert.throws(() => formatScorecardBadge(11), RangeError);
});

test("resolveScorecardBadge queries api.scorecard.dev with Origin header", async () => {
  const calls = [];
  const res = await resolveScorecardBadge({
    repo: "github.com/al3x4kov/teleharness",
    commits: [],
    existingBadgeUrl: "",
    seedPath: "",
    fetchImpl: async (url, opts) => {
      calls.push({ url, origin: opts?.headers?.Origin });
      return {
        ok: true,
        json: async () => ({
          score: 6.5,
          repo: { commit: "105765c34a6027bb0365e0f7deb83f6ee3418faa" },
        }),
      };
    },
  });
  assert.equal(res.source, "api-latest");
  assert.equal(res.badge.message, "6.5 / 10");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].origin, "https://scorecard.dev");
});

test("resolveScorecardBadge falls back to immutable ?commit=<SHA> when latest 404s", async () => {
  const sha = "105765c34a6027bb0365e0f7deb83f6ee3418faa";
  const res = await resolveScorecardBadge({
    repo: "github.com/al3x4kov/teleharness",
    commits: [sha],
    existingBadgeUrl: "",
    seedPath: "",
    fetchImpl: async (url) => {
      if (url.includes(`commit=${sha}`)) {
        return { ok: true, json: async () => ({ score: 7.2 }) };
      }
      return { ok: false, status: 404 };
    },
  });
  assert.equal(res.source, "api-commit");
  assert.equal(res.commit, sha);
  assert.equal(res.badge.message, "7.2 / 10");
  assert.equal(res.badge.color, "yellowgreen");
});

test("resolveScorecardBadge falls back to existing Pages badge and then local seed", async () => {
  const fromPages = await resolveScorecardBadge({
    repo: "github.com/al3x4kov/teleharness",
    commits: [],
    existingBadgeUrl: "https://al3x4kov.github.io/teleharness/badges/scorecard.json",
    seedPath: "",
    fetchImpl: async (url) => {
      if (url.includes("al3x4kov.github.io")) {
        return {
          ok: true,
          json: async () => ({
            schemaVersion: 1,
            label: "OpenSSF Scorecard",
            message: "6.8 / 10",
            color: "yellowgreen",
          }),
        };
      }
      return { ok: false, status: 500 };
    },
  });
  assert.equal(fromPages.source, "pages-existing");
  assert.equal(fromPages.badge.message, "6.8 / 10");

  const tmp = mkdtempSync(path.join(os.tmpdir(), "scorecard-seed-"));
  try {
    const seedFile = path.join(tmp, "scorecard.json");
    writeFileSync(
      seedFile,
      JSON.stringify({ schemaVersion: 1, label: "OpenSSF Scorecard", message: "6.5 / 10", color: "yellowgreen" }),
      "utf8"
    );
    const fromSeed = await resolveScorecardBadge({
      repo: "github.com/al3x4kov/teleharness",
      commits: [],
      existingBadgeUrl: "https://al3x4kov.github.io/teleharness/badges/scorecard.json",
      seedPath: seedFile,
      fetchImpl: async () => ({ ok: false, status: 503 }),
    });
    assert.equal(fromSeed.source, "local-seed");
    assert.equal(fromSeed.badge.message, "6.5 / 10");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveScorecardBadge rejects malformed repository path", async () => {
  await assert.rejects(
    () => resolveScorecardBadge({ repo: "https://evil.example/a/b", commits: [], existingBadgeUrl: "", seedPath: "" }),
    /Invalid repository path/
  );
});
