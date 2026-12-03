// teleharness frontend bundler. Bundles src/main.jsx -> public/app.js with esbuild.
// Tolerates a missing frontend (this scaffold ships before src/ exists).
import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(root, "src", "main.jsx");
// TELEHARNESS_OUT_DIR: bundle into a staging public/ instead of the live one — the
// production server serves public/ directly, so a test build must not land
// there before the matching server.js is deployed (2026-11-02).
const outDir = process.env.TELEHARNESS_OUT_DIR ? path.resolve(process.env.TELEHARNESS_OUT_DIR) : path.join(root, "public");

// Optional guard for a server that serves public/ straight from the working
// copy: with TELEHARNESS_BUILD_GUARD=1 writing into public/ needs an explicit
// TELEHARNESS_BUILD_PROD=1 (set by the deploy script); other builds must target a
// staging dir via TELEHARNESS_OUT_DIR. Off by default — a plain `npm run build` builds.
if (process.env.TELEHARNESS_BUILD_GUARD === "1" && !process.env.TELEHARNESS_OUT_DIR && process.env.TELEHARNESS_BUILD_PROD !== "1") {
  console.error("[teleharness/build] refusing to write the live public/ — set TELEHARNESS_OUT_DIR=<dir> for a test build, or TELEHARNESS_BUILD_PROD=1 for a deploy.");
  process.exit(2);
}

if (!existsSync(entry)) {
  console.log("[teleharness/build] src/main.jsx not found yet - nothing to bundle. Skipping (frontend not scaffolded).");
  process.exit(0);
}

// FEAT-09.32: clean stale hashed chunks before every build so old versions don't accumulate.
const chunksDir = path.join(outDir, "chunks");
rmSync(chunksDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// FEAT-09.32: strip synchronous ru.js from the prod bundle (~375 KB raw saved);
// Russian loads lazily from /teleharness/locales/ru.json (with <link rel="preload">).
const stripRuBootPlugin = {
  name: "strip-ru-boot",
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]lib[\\/]i18n[\\/]ru-boot\.js$/ }, () => ({
      contents: "export default null;\n",
      loader: "js",
    }));
  },
};

// FEAT-09.32: all 26 stylesheets are imported centrally in src/main.jsx in strict
// cascade order (ending with claude-look.css). Skipping duplicate CSS imports from
// component modules eliminates 0-byte side-effect JS chunks and stray chunks/*.css.
const centralCssOnlyPlugin = {
  name: "central-css-only",
  setup(b) {
    b.onResolve({ filter: /\.css$/ }, (args) => {
      if (args.importer && !args.importer.endsWith(".css") && path.resolve(args.importer) !== entry) {
        return { path: args.path, namespace: "skip-css" };
      }
      return null;
    });
    b.onLoad({ filter: /.*/, namespace: "skip-css" }, () => ({ contents: "", loader: "js" }));
  },
};

const result = await build({
  entryPoints: { app: entry },
  bundle: true,
  minify: true,
  format: "esm",
  splitting: true,
  target: "es2020",
  outdir: outDir,
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  jsx: "automatic",
  jsxImportSource: "preact",
  // FEAT-03.19: the preloader artwork is imported as SVG text (same loader as tests/components/helpers/load.mjs).
  loader: { ".svg": "text" },
  plugins: [stripRuBootPlugin, centralCssOnlyPlugin],
  metafile: true,
});

const jsChunks = Object.keys(result.metafile.outputs).filter((f) => /[\\/]chunks[\\/]/.test(f) && f.endsWith(".js"));
console.log(`[teleharness/build] wrote ${path.relative(root, path.join(outDir, "app.js")) || "app.js"} (+ ${jsChunks.length} split chunks)`);

// Emit lazy-loaded locale dictionaries into <outDir>/locales/*.json minified so app.js stays lean.
const localesSrc = path.join(root, "src", "lib", "i18n", "locales");
if (existsSync(localesSrc)) {
  const localesOut = path.join(outDir, "locales");
  mkdirSync(localesOut, { recursive: true });
  let count = 0;
  for (const name of readdirSync(localesSrc)) {
    if (!name.endsWith(".json")) continue;
    const raw = JSON.parse(readFileSync(path.join(localesSrc, name), "utf8"));
    writeFileSync(path.join(localesOut, name), JSON.stringify(raw), "utf8");
    count++;
  }
  console.log(`[teleharness/build] wrote ${count} locale bundles → ${path.relative(root, localesOut) || "locales"}`);
}

// FEAT-07.20: the service worker is a hand-written static file in public/
// (not bundled). A staging out dir (stand, tests) gets a copy so /teleharness/sw.js
// exists wherever app.js registers it.
const swSrc = path.join(root, "public", "sw.js");
if (existsSync(swSrc) && path.resolve(outDir) !== path.join(root, "public")) {
  copyFileSync(swSrc, path.join(outDir, "sw.js"));
  console.log(`[teleharness/build] copied sw.js → ${path.relative(root, path.join(outDir, "sw.js"))}`);
}

// Components import their stylesheets from js (src/app.css first, then
// component css): esbuild emits the whole graph's css to public/app.css. The
// standalone app.css pass below would overwrite that file, so it runs only
// when the js graph produced no css output.
const cssEntry = path.join(root, "src", "app.css");
const jsEmittedCss = Object.keys(result.metafile.outputs).some((file) => file.endsWith(".css"));
if (jsEmittedCss) {
  console.log(`[teleharness/build] wrote ${path.relative(root, path.join(outDir, "app.css"))} (from js graph)`);
} else if (existsSync(cssEntry)) {
  await build({
    entryPoints: [cssEntry],
    bundle: true,
    minify: true,
    outfile: path.join(outDir, "app.css"),
  });
  console.log("[teleharness/build] wrote public/app.css");
} else {
  console.log("[teleharness/build] src/app.css not found - skipping css bundle.");
}
