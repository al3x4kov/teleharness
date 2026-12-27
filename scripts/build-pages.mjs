#!/usr/bin/env node
// Assemble the static GitHub Pages bundle (_site/), including the bilingual
// landing site (/, /ru/) AND the browser-only interactive Teleharness SPA demo
// (/demo/) backed by fixtures-demo/*.json + lib/mock-249.js + lib/mock-temporal.js.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildGuide } from "./build-guide.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function parseOutDir(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out" && argv[i + 1]) return path.resolve(ROOT, argv[i + 1]);
    if (argv[i].startsWith("--out=")) return path.resolve(ROOT, argv[i].slice("--out=".length));
  }
  return path.join(ROOT, "_site");
}

function loadDemoFixtures() {
  const dir = path.join(ROOT, "fixtures-demo");
  const out = {};
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    out[name] = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
  }
  return out;
}

const SCREENSHOTS = [
  "social-preview.png",
  "desktop-demo.gif",
  "desktop-dark-claude.png",
  "desktop-light-board.png",
  "desktop-light-review.png",
  "desktop-light-worktrees.png",
  "desktop-light-relay.png",
  "desktop-light-temporal-runs.png",
  "desktop-light-specs.png",
  "desktop-light-mcp.png",
  "desktop-light-terminal.png",
  "desktop-light-telegram.png",
  "desktop-light-systemd.png",
  "desktop-light-security.png",
  "desktop-light-workspaces.png",
  "desktop-light-dev-services.png",
  "desktop-light-firewall.png",
  "desktop-light-language.png",
  "desktop-light-rtl-ar.png",
  "phone-dark-home.png",
];

async function main() {
  const outDir = parseOutDir(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

  // Ensure built frontend exists
  for (const reqFile of ["public/app.js", "public/app.css", "public/fonts.css"]) {
    if (!existsSync(path.join(ROOT, reqFile))) {
      throw new Error(`Missing ${reqFile} — run "npm run build" first.`);
    }
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(path.join(outDir, "assets", "ru"), { recursive: true });
  mkdirSync(path.join(outDir, "demo"), { recursive: true });

  // 1. Copy static site files (exclude raw demo shim source)
  cpSync(path.join(ROOT, "site"), outDir, {
    recursive: true,
    filter: (src) => path.resolve(src) !== path.join(ROOT, "site", "demo", "shim.js"),
  });
  writeFileSync(path.join(outDir, ".nojekyll"), "", "utf8");

  // 2. Copy landing assets & self-hosted brand fonts (Golos Text + JetBrains Mono)
  cpSync(path.join(ROOT, "public", "icons", "icon.svg"), path.join(outDir, "assets", "icon.svg"));
  cpSync(path.join(ROOT, "public", "fonts.css"), path.join(outDir, "fonts.css"));
  cpSync(path.join(ROOT, "public", "fonts"), path.join(outDir, "fonts"), { recursive: true });
  for (const file of SCREENSHOTS) {
    cpSync(path.join(ROOT, "docs", "screenshots", file), path.join(outDir, "assets", file));
    cpSync(path.join(ROOT, "docs", "screenshots", "ru", file), path.join(outDir, "assets", "ru", file));
  }

  // 3. Copy real Teleharness SPA static assets into /demo/
  const demoDir = path.join(outDir, "demo");
  for (const f of ["app.js", "app.css", "fonts.css"]) {
    cpSync(path.join(ROOT, "public", f), path.join(demoDir, f));
  }
  if (existsSync(path.join(ROOT, "public", "chunks"))) {
    cpSync(path.join(ROOT, "public", "chunks"), path.join(demoDir, "chunks"), { recursive: true });
  }
  cpSync(path.join(ROOT, "public", "fonts"), path.join(demoDir, "fonts"), { recursive: true });
  cpSync(path.join(ROOT, "public", "icons"), path.join(demoDir, "icons"), { recursive: true });
  if (existsSync(path.join(ROOT, "public", "locales"))) {
    cpSync(path.join(ROOT, "public", "locales"), path.join(outDir, "locales"), { recursive: true });
    cpSync(path.join(ROOT, "public", "locales"), path.join(demoDir, "locales"), { recursive: true });
  }

  // 4. Bundle site/demo/shim.js + virtual:demo-fixtures + lib/mock-249.js + lib/mock-temporal.js
  const fixtures = loadDemoFixtures();
  const fixturesPlugin = {
    name: "teleharness-demo-fixtures",
    setup(b) {
      b.onResolve({ filter: /^virtual:demo-fixtures$/ }, () => ({
        path: "virtual:demo-fixtures",
        namespace: "teleharness-demo",
      }));
      b.onResolve({ filter: /^\.\/definitions\.js$/ }, (args) => {
        if (args.importer.endsWith(path.join("lib", "temporal", "resume-plan.js"))) {
          return { path: "virtual:definition-error", namespace: "teleharness-demo-err" };
        }
        return null;
      });
      b.onLoad({ filter: /.*/, namespace: "teleharness-demo-err" }, () => ({
        contents: "export class DefinitionError extends Error { constructor(status, message, errors) { super(message); this.status = status; this.errors = errors; } }",
        loader: "js",
      }));
      b.onLoad({ filter: /.*/, namespace: "teleharness-demo" }, () => ({
        contents: `export default ${JSON.stringify(fixtures)};`,
        loader: "js",
      }));
    },
  };

  const shimOut = path.join(demoDir, "demo-shim.js");
  await build({
    entryPoints: [path.join(ROOT, "site", "demo", "shim.js")],
    outfile: shimOut,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    define: {
      __TELEHARNESS_DEMO_VERSION__: JSON.stringify(pkg.version || "2.27.11"),
    },
    plugins: [fixturesPlugin],
  });

  const guideSummary = buildGuide({
    rootDir: ROOT,
    outDir,
    version: pkg.version || "2.27.11",
  });
  for (const file of guideSummary.screenshotsUsed) {
    const enDest = path.join(outDir, "assets", file);
    const ruDest = path.join(outDir, "assets", "ru", file);
    if (!existsSync(enDest)) cpSync(path.join(ROOT, "docs", "screenshots", file), enDest);
    if (!existsSync(ruDest)) cpSync(path.join(ROOT, "docs", "screenshots", "ru", file), ruDest);
  }

  const shimKb = (statSync(shimOut).size / 1024).toFixed(1);
  console.log(
    `Built GitHub Pages site → ${outDir} (demo-shim.js: ${shimKb} KB, fixtures: ${Object.keys(fixtures).length} files, guide: ${guideSummary.pageCount} pages × 2 langs)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
