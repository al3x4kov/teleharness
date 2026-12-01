#!/usr/bin/env node
// Fetch the live OpenSSF Scorecard result for al3x4kov/teleharness and emit a
// Shields.io Endpoint Schema v1 JSON file (badges/scorecard.json) for GitHub Pages.
//
// Why: img.shields.io/ossf-scorecard calls api.scorecard.dev without an Origin
// header, which occasionally caches a transient 404 in Fastly for up to a year
// ("invalid repo path"). Querying api.scorecard.dev with Origin: https://scorecard.dev
// (plus immutable ?commit=<SHA> and last-known-good fallbacks) keeps the badge
// accurate and resilient without modifying the restricted Scorecard job.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_REPO = "github.com/al3x4kov/teleharness";
const DEFAULT_EXISTING_URL = "https://al3x4kov.github.io/teleharness/badges/scorecard.json";
const DEFAULT_SEED_PATH = path.join(ROOT, "site", "badges", "scorecard.json");
const REPO_RE = /^[a-z0-9.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const SCORECARD_API_BASE = "https://api.scorecard.dev/projects/";
const SCORECARD_ORIGIN = "https://scorecard.dev";

export function scoreToColor(score) {
  const n = Number(score);
  if (!Number.isFinite(n) || n < 0) return "lightgrey";
  if (n < 2) return "red";
  if (n < 5) return "yellow";
  if (n < 8) return "yellowgreen";
  if (n < 10) return "green";
  return "brightgreen";
}

export function formatScorecardBadge(score) {
  const n = Number(score);
  if (!Number.isFinite(n) || n < 0 || n > 10) {
    throw new RangeError(`Invalid OpenSSF Scorecard score: ${score}`);
  }
  const rounded = Math.round(n * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return {
    schemaVersion: 1,
    label: "OpenSSF Scorecard",
    message: `${text} / 10`,
    color: scoreToColor(rounded),
  };
}

export function validateBadgePayload(obj) {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      obj.schemaVersion === 1 &&
      typeof obj.label === "string" &&
      obj.label.trim().length > 0 &&
      typeof obj.message === "string" &&
      obj.message.trim().length > 0 &&
      typeof obj.color === "string" &&
      obj.color.trim().length > 0
  );
}

async function fetchJsonWithTimeout(fetchImpl, url, headers = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: "application/json", ...headers },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getRecentCommits(cwd = ROOT, limit = 8) {
  try {
    const out = execFileSync("git", ["log", "-n", String(limit), "--format=%H"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => SHA_RE.test(s));
  } catch {
    return [];
  }
}

export async function resolveScorecardBadge({
  repo = DEFAULT_REPO,
  commits = null,
  existingBadgeUrl = DEFAULT_EXISTING_URL,
  seedPath = DEFAULT_SEED_PATH,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  if (!REPO_RE.test(repo)) {
    throw new Error(`Invalid repository path: ${repo}`);
  }

  const latestUrl = `${SCORECARD_API_BASE}${repo}`;
  const apiHeaders = { Origin: SCORECARD_ORIGIN };

  // 1. Live latest result (with Origin header to bypass poisoned no-Origin 404 cache).
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const data = await fetchJsonWithTimeout(fetchImpl, latestUrl, apiHeaders, timeoutMs);
    if (data && typeof data.score === "number" && Number.isFinite(data.score)) {
      return { badge: formatScorecardBadge(data.score), source: "api-latest", commit: data.repo?.commit || null };
    }
  }

  // 2. Immutable commit-pinned results from recent main commits.
  const shaList = Array.isArray(commits) ? commits.filter((s) => SHA_RE.test(s)) : getRecentCommits(ROOT, 8);
  for (const sha of shaList) {
    const data = await fetchJsonWithTimeout(fetchImpl, `${latestUrl}?commit=${sha}`, apiHeaders, timeoutMs);
    if (data && typeof data.score === "number" && Number.isFinite(data.score)) {
      return { badge: formatScorecardBadge(data.score), source: "api-commit", commit: sha };
    }
  }

  // 3. Last-known-good published badge on GitHub Pages.
  if (existingBadgeUrl) {
    const prev = await fetchJsonWithTimeout(fetchImpl, existingBadgeUrl, {}, timeoutMs);
    if (validateBadgePayload(prev)) {
      return { badge: prev, source: "pages-existing", commit: null };
    }
  }

  // 4. Local seed fallback inside repository.
  if (seedPath && existsSync(seedPath)) {
    const seed = JSON.parse(readFileSync(seedPath, "utf8"));
    if (validateBadgePayload(seed)) {
      return { badge: seed, source: "local-seed", commit: null };
    }
  }

  throw new Error("Unable to resolve OpenSSF Scorecard badge from API, Pages, or local seed");
}

function parseArgs(argv) {
  let outPath = path.join(ROOT, "_site", "badges", "scorecard.json");
  let repo = DEFAULT_REPO;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out" && argv[i + 1]) outPath = path.resolve(ROOT, argv[++i]);
    else if (argv[i].startsWith("--out=")) outPath = path.resolve(ROOT, argv[i].slice("--out=".length));
    else if (argv[i] === "--repo" && argv[i + 1]) repo = argv[++i];
    else if (argv[i].startsWith("--repo=")) repo = argv[i].slice("--repo=".length);
  }
  return { outPath, repo };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { outPath, repo } = parseArgs(process.argv.slice(2));
  const result = await resolveScorecardBadge({ repo });
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result.badge, null, 2)}\n`, "utf8");
  console.log(
    `Scorecard badge written to ${path.relative(ROOT, outPath)}: ${result.badge.message} (${result.badge.color}, source=${result.source}${result.commit ? `, commit=${result.commit.slice(0, 7)}` : ""})`
  );
}
