// Contract tests for npm package readiness, Docker/PaaS configs,
// focused README showcase (desktop GIF + comparison table), and repo cleanliness.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("package.json: publishable npm package with explicit compact files list", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.notEqual(pkg.private, true, "package.json must not be private for npm publishing");
  assert.ok(Array.isArray(pkg.files) && pkg.files.length >= 10, "package.json must define explicit files allowlist");
  for (const req of ["bin/", "lib/", "routes/", "shared/", "ops/", "public/", "fixtures-demo/", "server.js", "build.mjs"]) {
    assert.ok(pkg.files.includes(req), `files must include ${req}`);
  }
  for (const heavy of ["docs/", "docs/screenshots/", "tests/", "openspec/", "site/"]) {
    assert.ok(!pkg.files.includes(heavy), `files must exclude heavy directory ${heavy}`);
  }
  assert.equal(pkg.scripts?.prepublishOnly, "npm run build");
});

test("repo root has no zero-byte stub html files", () => {
  assert.equal(existsSync(path.join(ROOT, "projects.html")), false, "projects.html stub should be removed");
  assert.equal(existsSync(path.join(ROOT, "settings.html")), false, "settings.html stub should be removed");
});

test("multi-stage Dockerfile, ops/docker/*, .dockerignore, docker-compose.yml and render.yaml match full parity contracts", () => {
  const dockerfile = readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
  assert.match(dockerfile, /^FROM node:22-trixie-slim@sha256:[0-9a-f]{64} AS builder/m);
  assert.match(dockerfile, /^FROM node:22-trixie-slim@sha256:[0-9a-f]{64} AS lite/m);
  assert.match(dockerfile, /^FROM lite AS full/m);
  assert.match(dockerfile, /^FROM node:22-trixie-slim@sha256:[0-9a-f]{64} AS opencode/m);
  assert.match(dockerfile, /^FROM debian:trixie-slim@sha256:[0-9a-f]{64} AS temporal-server/m);
  assert.match(dockerfile, /^FROM python:3\.12-slim-trixie@sha256:[0-9a-f]{64} AS temporal-worker/m);
  assert.match(dockerfile, /^FROM lite AS runtime/m, "default final stage must stay lite for fast demo/Render builds");
  assert.match(dockerfile, /TELEHARNESS_DEMO=1/);
  assert.match(dockerfile, /TELEHARNESS_DATA_DIR=\/data/);
  assert.match(dockerfile, /TELEHARNESS_HOME=\/workspace/);
  assert.match(dockerfile, /TELEHARNESS_FILE_ROOTS=\/workspace/);
  assert.match(dockerfile, /HOME=\/data\/home/);
  assert.match(dockerfile, /@anthropic-ai\/claude-code/);
  assert.match(dockerfile, /@openai\/codex/);
  assert.match(dockerfile, /piper-tts/);
  assert.match(dockerfile, /sherpa-onnx/);
  assert.match(dockerfile, /VOLUME \["\/data"\]/);
  assert.match(dockerfile, /chown -R node:node \/app \/data \/workspace/);
  assert.match(dockerfile, /\/teleharness\/api\/healthz/);
  assert.match(dockerfile, /USER node/);

  for (const rel of [
    "ops/docker/entrypoint.sh",
    "ops/docker/opencode-entrypoint.sh",
    "ops/docker/opencode.json",
    "ops/docker/postgres-init.sql",
    "ops/docker/temporal-worker-entrypoint.sh",
    "ops/docker/voice-init.sh",
    "ops/docker/Caddyfile",
  ]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `${rel} must exist`);
  }

  const dockerignore = readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  assert.match(dockerignore, /^docs$/m);
  assert.match(dockerignore, /^tests$/m);
  assert.match(dockerignore, /^site$/m);

  const compose = readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8");
  assert.match(compose, /TELEHARNESS_DEMO:\s*"1"/);
  assert.match(compose, /TELEHARNESS_COOKIE_NAME:\s*"teleharness_t_demo"/);
  assert.match(compose, /profiles:\s*\["selfhosted",\s*"full"\]/);
  assert.match(compose, /PORT:\s*"4170"/);
  assert.match(compose, /TELEHARNESS_DATA_DIR:\s*"\/data"/);
  assert.match(compose, /TELEHARNESS_HOME:\s*"\/workspace"/);
  assert.match(compose, /http:\/\/opencode:4196/);
  assert.doesNotMatch(compose, /:4096/, "docker-compose.yml must not reference legacy opencode 1.x port :4096");
  assert.match(compose, /TELEHARNESS_OC_API:/);
  assert.match(compose, /TELEHARNESS_OC_PASSWORD:/);
  assert.match(compose, /TELEHARNESS_ADMIN_TOKEN:/);
  assert.match(compose, /TELEHARNESS_TEMPORAL_PIPELINES:/);
  assert.match(compose, /TELEHARNESS_TEMPORAL_MODEL_SOCKET:\s*"\/data\/temporal-private\/worker\.sock"/);
  assert.match(compose, /teleharness-data:\/data/);
  assert.match(compose, /teleharness-workspace:\/workspace/);
  assert.match(compose, /^\s+opencode:/m);
  assert.match(compose, /^\s+postgres:/m);
  assert.match(compose, /^\s+temporal:/m);
  assert.match(compose, /^\s+temporal-worker:/m);
  assert.match(compose, /^\s+voice-init:/m);
  assert.match(compose, /^\s+caddy:/m);

  const render = readFileSync(path.join(ROOT, "render.yaml"), "utf8");
  assert.match(render, /runtime:\s*docker/);
  assert.match(render, /healthCheckPath:\s*\/teleharness\//);
  assert.match(render, /TELEHARNESS_DEMO/);
});

test("CI and npm publish workflows exist with full docker E2E stack checks and npm publish steps", () => {
  const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /^\s+docker:/m);
  assert.match(ci, /bash -n ops\/docker\/\*\.sh/);
  assert.match(ci, /docker compose config --quiet/);
  assert.match(ci, /docker compose --profile selfhosted config --quiet/);
  assert.match(ci, /\/teleharness\/api\/auth\/login/);
  assert.match(ci, /\/teleharness\/api\/healthz/);
  assert.match(ci, /\/teleharness\/api\/git\/status/);
  assert.match(ci, /\/teleharness\/api\/voice\/norm/);
  assert.match(ci, /\/teleharness\/api\/temporal\/runs/);
  assert.match(ci, /cancel-in-progress:\s*\$\{\{\s*github\.ref\s*!=\s*'refs\/heads\/main'\s*\}\}/);
  assert.match(ci, /PORT=10000/);

  const pub = readFileSync(path.join(ROOT, ".github/workflows/publish-npm.yml"), "utf8");
  assert.match(pub, /npm publish --access public/);
  assert.match(pub, /secrets\.NPM_TOKEN/);
});

test("EN and RU desktop demo GIFs exist, are non-empty and under 3 MB, and READMEs stay focused", () => {
  for (const rel of ["docs/screenshots/desktop-demo.gif", "docs/screenshots/ru/desktop-demo.gif"]) {
    const abs = path.join(ROOT, rel);
    assert.ok(existsSync(abs), `${rel} must exist`);
    const size = statSync(abs).size;
    assert.ok(size > 100_000, `${rel} looks too small (${size} bytes)`);
    assert.ok(size < 3 * 1024 * 1024, `${rel} exceeds 3 MB budget (${size} bytes)`);
  }

  for (const rel of ["docs/docker.md", "docs/docker.ru.md"]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `${rel} must exist`);
  }

  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  for (const [rel, gif, tour, comp] of [
    ["README.md", "docs/screenshots/desktop-demo.gif", "docs/tour.md", "How Teleharness compares"],
    ["README.ru.md", "docs/screenshots/ru/desktop-demo.gif", "docs/tour.ru.md", "Сравнение с альтернативами"],
  ]) {
    const md = readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(md.slice(0, 3200).includes(gif), `${rel} must showcase ${gif} near the top`);
    assert.ok(md.includes(tour), `${rel} must link to ${tour}`);
    assert.ok(md.includes(comp), `${rel} must include comparison table`);
    assert.ok(md.includes("npx teleharness --demo"), `${rel} must mention npx teleharness --demo`);
    assert.ok(md.includes(`--branch v${pkg.version}`), `${rel} Quick Start must reference current v${pkg.version}`);
  }

  const sec = readFileSync(path.join(ROOT, "SECURITY.md"), "utf8");
  assert.match(sec, /Single-user on `localhost` \/ Tailscale/);
});

test("README.md and README.ru.md expose explicit H1 with Teleharness and website links", () => {
  for (const [rel, siteUrl] of [
    ["README.md", "https://al3x4kov.github.io/teleharness/"],
    ["README.ru.md", "https://al3x4kov.github.io/teleharness/ru/"],
  ]) {
    const md = readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(md.slice(0, 1200), /^# Teleharness\b/m, `${rel} must have an explicit H1 starting with Teleharness`);
    assert.ok(md.slice(0, 2500).includes(siteUrl), `${rel} must link to ${siteUrl}`);
  }
});

test("GitHub Pages static SEO site (EN/RU), sitemap, robots and workflow match contracts", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  for (const rel of [
    "site/index.html",
    "site/ru/index.html",
    "site/site.css",
    "site/site.js",
    "site/robots.txt",
    "site/sitemap.xml",
    ".github/workflows/pages.yml",
  ]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `${rel} must exist`);
  }

  const robots = readFileSync(path.join(ROOT, "site/robots.txt"), "utf8");
  assert.match(robots, /Allow:\s*\//);
  assert.match(robots, /Sitemap:\s*https:\/\/al3x4kov\.github\.io\/teleharness\/sitemap\.xml/);

  const sitemap = readFileSync(path.join(ROOT, "site/sitemap.xml"), "utf8");
  assert.ok(sitemap.includes("<loc>https://al3x4kov.github.io/teleharness/</loc>"));
  assert.ok(sitemap.includes("<loc>https://al3x4kov.github.io/teleharness/ru/</loc>"));
  assert.ok(sitemap.includes("hreflang=\"x-default\""));

  const pagesWf = readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  assert.match(pagesWf, /actions\/configure-pages@[0-9a-f]{40}/);
  assert.match(pagesWf, /actions\/upload-pages-artifact@[0-9a-f]{40}/);
  assert.match(pagesWf, /actions\/deploy-pages@[0-9a-f]{40}/);
  assert.match(pagesWf, /pages:\s*write/);
  assert.match(pagesWf, /api\.indexnow\.org\/indexnow/);
  const keyMatch = pagesWf.match(/INDEXNOW_KEY:\s*"([a-f0-9]{32})"/);
  assert.ok(keyMatch, "pages.yml must define 32-hex INDEXNOW_KEY");
  const keyFilePath = path.join(ROOT, "site", `${keyMatch[1]}.txt`);
  assert.ok(existsSync(keyFilePath), "IndexNow key file must exist in site/");
  assert.equal(readFileSync(keyFilePath, "utf8").trim(), keyMatch[1], "IndexNow key file content must match key");

  for (const [rel, canonical, lang] of [
    ["site/index.html", "https://al3x4kov.github.io/teleharness/", "en"],
    ["site/ru/index.html", "https://al3x4kov.github.io/teleharness/ru/", "ru"],
  ]) {
    const html = readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(html.includes(`<html lang="${lang}">`), `${rel} lang attribute`);
    assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`), `${rel} canonical`);
    assert.ok(html.includes("hreflang=\"en\""), `${rel} hreflang en`);
    assert.ok(html.includes("hreflang=\"ru\""), `${rel} hreflang ru`);
    assert.ok(html.includes("hreflang=\"x-default\""), `${rel} hreflang x-default`);
    assert.ok(html.includes("property=\"og:image\""), `${rel} og:image`);
    assert.ok(html.includes("name=\"twitter:card\""), `${rel} twitter:card`);

    const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
    assert.equal(h1s.length, 1, `${rel} must have exactly one <h1>`);
    assert.match(h1s[0][1], /Teleharness/, `${rel} <h1> must contain Teleharness`);

    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch, `${rel} must contain JSON-LD`);
    const ld = JSON.parse(ldMatch[1]);
    const appNode = ld["@graph"]?.find((n) => n["@type"] === "SoftwareApplication");
    assert.ok(appNode, `${rel} JSON-LD must define SoftwareApplication`);
    assert.equal(appNode.codeRepository, "https://github.com/al3x4kov/teleharness");
    assert.equal(appNode.downloadUrl, "https://www.npmjs.com/package/teleharness");
    assert.equal(appNode.softwareVersion, pkg.version);
    const faqNode = ld["@graph"]?.find((n) => n["@type"] === "FAQPage");
    assert.ok(faqNode && faqNode.mainEntity.length >= 3, `${rel} JSON-LD must define FAQPage`);

    // Every local asset referenced in HTML must exist in repo sources copied by pages.yml
    for (const m of html.matchAll(/src="(?:\.\.\/)?assets\/([^"]+)"/g)) {
      const asset = m[1];
      const srcPath = asset === "icon.svg"
        ? path.join(ROOT, "public/icons/icon.svg")
        : path.join(ROOT, "docs/screenshots", asset);
      assert.ok(existsSync(srcPath), `${rel} references missing source asset: ${asset}`);
    }
  }
});

test("GitHub Pages interactive browser demo (/demo/) builder, links, and packaging contracts", () => {
  for (const rel of [
    "scripts/build-pages.mjs",
    "site/demo/index.html",
    "site/demo/shim.js",
  ]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `${rel} must exist`);
  }

  // README EN/RU + landing pages + sitemap + pages.yml link to /demo/
  assert.ok(readFileSync(path.join(ROOT, "README.md"), "utf8").includes("https://al3x4kov.github.io/teleharness/demo/?lang=en"));
  assert.ok(readFileSync(path.join(ROOT, "README.ru.md"), "utf8").includes("https://al3x4kov.github.io/teleharness/demo/?lang=ru"));
  assert.ok(readFileSync(path.join(ROOT, "site/index.html"), "utf8").includes("href=\"demo/?lang=en\""));
  assert.ok(readFileSync(path.join(ROOT, "site/ru/index.html"), "utf8").includes("href=\"../demo/?lang=ru\""));
  assert.ok(readFileSync(path.join(ROOT, "site/sitemap.xml"), "utf8").includes("<loc>https://al3x4kov.github.io/teleharness/demo/</loc>"));
  const pagesWf = readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  assert.ok(pagesWf.includes("scripts/build-pages.mjs"));
  assert.ok(pagesWf.includes("https://al3x4kov.github.io/teleharness/demo/"));

  // site/demo/index.html loads demo-shim.js synchronously BEFORE ESM app.js and omits sw/manifest
  const demoHtml = readFileSync(path.join(ROOT, "site/demo/index.html"), "utf8");
  const shimIdx = demoHtml.indexOf("<script src=\"demo-shim.js\"></script>");
  const appIdx = demoHtml.indexOf("<script type=\"module\" src=\"app.js\"></script>");
  assert.ok(shimIdx > 0 && appIdx > shimIdx, "demo-shim.js must load synchronously before app.js");
  assert.ok(!demoHtml.includes("manifest.webmanifest"), "demo page must not register PWA manifest");
  assert.ok(demoHtml.includes("https://al3x4kov.github.io/teleharness/demo/"), "demo canonical URL");

  // npm package must NOT include site/ or scripts/build-pages.mjs
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.ok(!pkg.files.includes("site") && !pkg.files.includes("site/"), "site/ must stay excluded from npm package");
  assert.ok(!pkg.files.includes("scripts/build-pages.mjs"), "scripts/build-pages.mjs must stay excluded from npm package");

  // Build static site into a temp dir and verify assembled /demo/ artifacts
  const tmpOut = mkdtempSync(path.join(os.tmpdir(), "th-pages-test-"));
  try {
    execFileSync(process.execPath, [path.join(ROOT, "scripts/build-pages.mjs"), "--out", tmpOut], { cwd: ROOT, stdio: "pipe" });
    for (const rel of [
      ".nojekyll",
      "index.html",
      "ru/index.html",
      "sitemap.xml",
      "demo/index.html",
      "demo/demo-shim.js",
      "demo/app.js",
      "demo/app.css",
      "demo/fonts.css",
      "demo/icons/icon.svg",
      "demo/chunks",
    ]) {
      const f = path.join(tmpOut, rel);
      assert.ok(existsSync(f), `built Pages artifact missing: ${rel}`);
      if (rel !== ".nojekyll" && rel !== "demo/chunks") assert.ok(statSync(f).size > 0, `built Pages artifact empty: ${rel}`);
    }
    assert.ok(!existsSync(path.join(tmpOut, "demo/shim.js")), "raw demo shim source must not be published");
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("Docker registry publishing workflow, OCI labels, compose images, and docs stay in sync", () => {
  const wfPath = path.join(ROOT, ".github/workflows/publish-docker.yml");
  assert.ok(existsSync(wfPath), ".github/workflows/publish-docker.yml must exist");
  const wf = readFileSync(wfPath, "utf8");
  for (const needle of [
    "release:",
    "workflow_dispatch:",
    "packages: write",
    "linux/amd64,linux/arm64",
    "ghcr.io",
    "DOCKERHUB_TOKEN",
    "dockerhub-description",
    "target: lite",
    "target: full",
    "target: opencode",
    "target: temporal-server",
    "target: temporal-worker",
    "image: teleharness",
    "image: teleharness-opencode",
    "image: teleharness-temporal",
    "image: teleharness-temporal-worker",
  ]) {
    assert.ok(wf.includes(needle), `publish-docker.yml missing: ${needle}`);
  }

  const dockerfile = readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
  for (const label of [
    'org.opencontainers.image.source="https://github.com/al3x4kov/teleharness"',
    'org.opencontainers.image.licenses="MIT"',
    "FROM node:22-trixie-slim",
    "FROM debian:trixie-slim",
    "FROM python:3.12-slim-trixie",
  ]) {
    assert.ok(dockerfile.includes(label), `Dockerfile missing: ${label}`);
  }

  const compose = readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8");
  for (const img of [
    "/teleharness:${TELEHARNESS_IMAGE_TAG:-latest}",
    "/teleharness:${TELEHARNESS_FULL_TAG:-full}",
    "/teleharness-opencode:${TELEHARNESS_IMAGE_TAG:-latest}",
    "/teleharness-temporal:${TELEHARNESS_IMAGE_TAG:-latest}",
    "/teleharness-temporal-worker:${TELEHARNESS_IMAGE_TAG:-latest}",
  ]) {
    assert.ok(compose.includes(img), `docker-compose.yml missing image: ${img}`);
  }

  for (const rel of ["README.md", "README.ru.md", "docs/docker.md", "docs/docker.ru.md", "site/index.html", "site/ru/index.html"]) {
    const text = readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(text.includes("https://hub.docker.com/r/al3x4kov/teleharness"), `${rel} must link to Docker Hub`);
    assert.ok(text.includes("docker run --rm -p 4180:4180 al3x4kov/teleharness"), `${rel} must include 1-line docker run`);
  }

  for (const rel of ["docs/docker.md", "docs/docker.ru.md"]) {
    const text = readFileSync(path.join(ROOT, rel), "utf8");
    for (const needle of [
      "ghcr.io/al3x4kov",
      "TELEHARNESS_IMAGE_REGISTRY",
      "node:22-trixie-slim",
      "debian:trixie-slim",
      "python:3.12-slim-trixie",
      "teleharness-opencode",
      "teleharness-temporal",
      "teleharness-temporal-worker",
    ]) {
      assert.ok(text.includes(needle), `${rel} missing: ${needle}`);
    }
  }
});

test("Security CI (SAST, OSS, Gitleaks, Dependabot), SHA-pinned workflows, and Docker hardening contracts", () => {
  const secWf = readFileSync(path.join(ROOT, ".github/workflows/security.yml"), "utf8");
  for (const needle of [
    "github/codeql-action/init@",
    "config-file: ./.github/codeql/codeql-config.yml",
    "javascript-typescript",
    "python",
    "actions",
    "aquasecurity/trivy-action@",
    "npm audit --audit-level=high",
    "osv-scanner",
    "gitleaks git --config .gitleaks.toml",
    "actions/dependency-review-action@",
    "ossf/scorecard-action@",
    "cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}",
  ]) {
    assert.ok(secWf.includes(needle), `security.yml missing: ${needle}`);
  }

  const dep = readFileSync(path.join(ROOT, ".github/dependabot.yml"), "utf8");
  for (const eco of ['package-ecosystem: "npm"', 'package-ecosystem: "pip"', 'package-ecosystem: "docker"', 'package-ecosystem: "github-actions"']) {
    assert.ok(dep.includes(eco), `dependabot.yml missing: ${eco}`);
  }

  assert.ok(existsSync(path.join(ROOT, ".gitleaks.toml")), ".gitleaks.toml must exist");
  assert.ok(existsSync(path.join(ROOT, ".github/codeql/codeql-config.yml")), ".github/codeql/codeql-config.yml must exist");
  const cqlCfg = readFileSync(path.join(ROOT, ".github/codeql/codeql-config.yml"), "utf8");
  assert.ok(cqlCfg.includes("tests/**"), "codeql-config.yml must exclude tests/**");

  // Every GitHub Action in .github/workflows/*.yml must be pinned to a 40-hex commit SHA
  for (const wfName of ["ci.yml", "pages.yml", "publish-npm.yml", "publish-docker.yml", "security.yml"]) {
    const content = readFileSync(path.join(ROOT, ".github/workflows", wfName), "utf8");
    assert.match(content, /^permissions:\r?\n  contents: read\r?\n(?:\r?\n|[a-z])/m, `${wfName} must use least-privilege top-level permissions: contents: read`);
    for (const m of content.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
      const ref = m[1];
      assert.match(ref, /@[0-9a-f]{40}$/, `${wfName} has unpinned action: ${ref}`);
    }
  }

  // Dockerfile builder separation: lite runtime copies built public/ and pure-JS @preact only (no esbuild binary)
  const dockerfile = readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
  assert.ok(dockerfile.includes("COPY --from=builder /app/public ./public"), "lite stage must copy built public/ from builder");
  assert.ok(dockerfile.includes("COPY src ./src"), "lite stage must include src/ for lib/review.js -> src/lib/diff.js");
  assert.ok(dockerfile.includes("COPY --from=builder /app/node_modules/@preact ./node_modules/@preact"), "lite stage must copy pure-JS @preact for i18n.js");
  assert.ok(!dockerfile.includes("COPY --from=builder /app/node_modules ./node_modules"), "lite stage must not copy full node_modules (esbuild)");
  assert.ok(dockerfile.includes('SHELL ["/bin/bash", "-o", "pipefail", "-c"]'), "Dockerfile must enable pipefail before piped RUN");
  assert.ok(dockerfile.includes("--allow-scripts=@anthropic-ai/claude-code"), "full stage must allow claude-code postinstall under npm>=11");
  assert.ok(dep.includes("groups:"), "dependabot.yml must group updates to avoid flooding Actions");
  assert.ok(dep.includes('dependency-name: "node"') && dep.includes("version-update:semver-major"), "dependabot.yml must ignore major Node jumps (stay on LTS)");
  assert.ok(dep.includes('dependency-name: "python"') && dep.includes("version-update:semver-minor"), "dependabot.yml must ignore minor/major Python jumps (stay on 3.12)");
  assert.ok(dep.includes('dependency-name: "nexus-rpc"'), "dependabot.yml must ignore nexus-rpc pinned by temporalio");

  for (const rel of ["README.md", "README.ru.md"]) {
    const md = readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(md.includes("actions/workflow/status/al3x4kov/teleharness/security.yml"), `${rel} must include live SAST & OSS workflow badge`);
    assert.ok(
      md.includes("img.shields.io/endpoint?url=https%3A%2F%2Fal3x4kov.github.io%2Fteleharness%2Fbadges%2Fscorecard.json"),
      `${rel} must use resilient GitHub Pages Shields Endpoint badge for OpenSSF Scorecard`
    );
    assert.ok(
      md.includes("https://scorecard.dev/viewer/?uri=github.com/al3x4kov/teleharness"),
      `${rel} must link OpenSSF Scorecard badge to scorecard.dev viewer`
    );
    assert.ok(
      !md.includes("img.shields.io/ossf-scorecard/"),
      `${rel} must not use flaky img.shields.io/ossf-scorecard/ endpoint (cached 404 invalid repo path)`
    );
  }

  const pagesWf = readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  assert.ok(pagesWf.includes("scripts/fetch-scorecard-badge.mjs"), "pages.yml must refresh OpenSSF Scorecard badge JSON");
  assert.ok(pagesWf.includes('workflows: ["Security (SAST & OSS)"]'), "pages.yml must refresh badge after Security workflow_run");
  const seedBadge = JSON.parse(readFileSync(path.join(ROOT, "site/badges/scorecard.json"), "utf8"));
  assert.equal(seedBadge.schemaVersion, 1);
  assert.equal(seedBadge.label, "OpenSSF Scorecard");
  assert.match(seedBadge.message, /^\d+(?:\.\d)? \/ 10$/);

  const renderDf = readFileSync(path.join(ROOT, "ops/sandbox/linux/Dockerfile.render"), "utf8");
  assert.ok(!renderDf.includes(":latest"), "Dockerfile.render must not use :latest tag");
  assert.ok(renderDf.includes("HEALTHCHECK "), "Dockerfile.render must define HEALTHCHECK");
});

test("EN and RU social-preview banners are 1280x640 and generator never embeds release versions", () => {
  const gen = readFileSync(path.join(ROOT, "scripts/build-social-preview.mjs"), "utf8");
  assert.doesNotMatch(gen, /\bv\d+\.\d+(?:\.\d+)?\b/, "build-social-preview.mjs must never embed a release version badge");
  assert.doesNotMatch(gen, /package\.json|pkg\.version/, "build-social-preview.mjs must stay version-free");
  for (const rel of ["docs/screenshots/social-preview.png", "docs/screenshots/ru/social-preview.png"]) {
    const buf = readFileSync(path.join(ROOT, rel));
    assert.ok(buf.length > 50_000 && buf.length < 2_000_000, `${rel} size unexpected: ${buf.length}`);
    assert.equal(buf.readUInt32BE(16), 1280, `${rel} width must be 1280`);
    assert.equal(buf.readUInt32BE(20), 640, `${rel} height must be 640`);
  }
});

