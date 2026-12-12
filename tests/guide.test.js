// Unit & contract tests for the bilingual Sillage-style User Guide
// (docs/guide/{en,ru}/*.md -> HTML /docs/, agent Markdown, llms.txt, llms-full.txt, index.json, sitemap.xml).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGuide, loadAndValidateGuide, parseFrontmatter } from "../scripts/build-guide.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("docs/guide sources pass strict validation (manifest, frontmatter, {{ui:}}, screenshots, links, RU freshness)", () => {
  const res = loadAndValidateGuide({ rootDir: ROOT, checkFreshness: true });
  assert.deepEqual(res.errors, [], `Guide validation errors:\n${res.errors.join("\n")}`);
  assert.ok(res.manifest.sections.length >= 6, "expected at least 6 guide sections");
  assert.ok(res.listedSlugs.length >= 24, "expected at least 24 guide pages per language");
  assert.ok(res.screenshotsUsed.length >= 15, "expected real localized screenshots embedded across guide");
  assert.ok(existsSync(path.join(ROOT, "docs/guide/README.md")), "docs/guide/README.md must exist");
});

test("buildGuide emits complete bilingual HTML, clean agent Markdown, llms.txt, llms-full.txt, index.json, and sitemap.xml", () => {
  const tmpOut = mkdtempSync(path.join(os.tmpdir(), "th-guide-test-"));
  try {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const summary = buildGuide({ rootDir: ROOT, outDir: tmpOut, version: pkg.version });
    assert.ok(summary.pageCount >= 24);

    // Core index & agent files
    for (const rel of [
      "docs/index.html",
      "docs/index.json",
      "ru/docs/index.html",
      "ru/docs/index.json",
      "llms.txt",
      "llms-full.txt",
      "ru/llms.txt",
      "sitemap.xml",
    ]) {
      const abs = path.join(tmpOut, rel);
      assert.ok(existsSync(abs), `missing guide output: ${rel}`);
      const content = readFileSync(abs, "utf8");
      assert.ok(content.length > 100, `empty guide output: ${rel}`);
      assert.ok(!content.includes("{{ui:"), `unresolved {{ui:}} token in ${rel}`);
      assert.ok(!content.includes("screenshot:"), `unresolved screenshot: token in ${rel}`);
    }

    const enIndex = JSON.parse(readFileSync(path.join(tmpOut, "docs/index.json"), "utf8"));
    const ruIndex = JSON.parse(readFileSync(path.join(tmpOut, "ru/docs/index.json"), "utf8"));
    assert.equal(enIndex.lang, "en");
    assert.equal(ruIndex.lang, "ru");
    assert.equal(enIndex.pages.length, summary.pageCount);
    assert.equal(ruIndex.pages.length, summary.pageCount);

    const llmsTxt = readFileSync(path.join(tmpOut, "llms.txt"), "utf8");
    const llmsFull = readFileSync(path.join(tmpOut, "llms-full.txt"), "utf8");
    const ruLlmsTxt = readFileSync(path.join(tmpOut, "ru/llms.txt"), "utf8");
    const sitemap = readFileSync(path.join(tmpOut, "sitemap.xml"), "utf8");

    for (const p of enIndex.pages) {
      const enHtmlPath = path.join(tmpOut, "docs", p.slug, "index.html");
      const enMdPath = path.join(tmpOut, "docs", `${p.slug}.md`);
      const ruHtmlPath = path.join(tmpOut, "ru/docs", p.slug, "index.html");
      const ruMdPath = path.join(tmpOut, "ru/docs", `${p.slug}.md`);
      for (const f of [enHtmlPath, enMdPath, ruHtmlPath, ruMdPath]) {
        assert.ok(existsSync(f), `missing built page artifact: ${f}`);
        const text = readFileSync(f, "utf8");
        assert.ok(!text.includes("{{ui:"), `unresolved {{ui:}} in ${f}`);
        assert.ok(!text.includes("screenshot:"), `unresolved screenshot: in ${f}`);
        if (f.endsWith(".md")) {
          assert.ok(!text.includes("****"), `doubled bold **** marker in ${f}`);
        }
      }
      assert.ok(llmsTxt.includes(`/docs/${p.slug}.md`), `llms.txt missing ${p.slug}`);
      assert.ok(ruLlmsTxt.includes(`/ru/docs/${p.slug}.md`), `ru/llms.txt missing ${p.slug}`);
      assert.ok(llmsFull.includes(`# ${p.title}`), `llms-full.txt missing heading for ${p.slug}`);
      assert.ok(sitemap.includes(`<loc>https://al3x4kov.github.io/teleharness/docs/${p.slug}/</loc>`), `sitemap missing EN ${p.slug}`);
      assert.ok(sitemap.includes(`<loc>https://al3x4kov.github.io/teleharness/ru/docs/${p.slug}/</loc>`), `sitemap missing RU ${p.slug}`);
    }

    // Verify real locale-specific {{ui:...}} resolution on EN vs RU
    const mcpEn = readFileSync(path.join(tmpOut, "docs/mcp-control-plane/index.html"), "utf8");
    const mcpRu = readFileSync(path.join(tmpOut, "ru/docs/mcp-control-plane/index.html"), "utf8");
    assert.ok(mcpEn.includes("Settings") && mcpEn.includes("MCP servers"), "EN page must render English UI labels");
    assert.ok(mcpRu.includes("Настройки") && mcpRu.includes("MCP-серверы"), "RU page must render Russian UI labels");
    assert.ok(mcpEn.includes("15,000"), "EN MCP guide should document default 15,000 token threshold");
    assert.ok(mcpRu.includes("15 000"), "RU MCP guide should document default 15 000 token threshold");

    // Verify full-body searchText includes code block terms for EN and RU search
    const enTemporal = enIndex.pages.find((p) => p.slug === "temporal-pipelines");
    const ruStealth = ruIndex.pages.find((p) => p.slug === "stealth-browser");
    assert.ok(enTemporal?.searchText?.includes("TELEHARNESS_TEMPORAL_LEDGER"), "EN searchText must index code-block env vars");
    assert.ok(ruStealth?.searchText?.includes("patchright"), "RU searchText must index code-block commands");
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("guide validator catches broken {{ui:}}, missing screenshot, stale RU hash, broken link, and H1 in body", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "th-guide-neg-"));
  try {
    mkdirSync(path.join(tmpRoot, "docs/guide/en"), { recursive: true });
    mkdirSync(path.join(tmpRoot, "docs/guide/ru"), { recursive: true });
    mkdirSync(path.join(tmpRoot, "docs/screenshots/ru"), { recursive: true });
    mkdirSync(path.join(tmpRoot, "src/lib/i18n/locales"), { recursive: true });

    cpSync(path.join(ROOT, "src/lib/i18n/locales/en.json"), path.join(tmpRoot, "src/lib/i18n/locales/en.json"));
    cpSync(path.join(ROOT, "src/lib/i18n/locales/ru.json"), path.join(tmpRoot, "src/lib/i18n/locales/ru.json"));

    writeFileSync(
      path.join(tmpRoot, "docs/guide/sections.json"),
      JSON.stringify({
        sections: [{ id: "s", title: { en: "Start", ru: "Старт" }, summary: { en: "Sum", ru: "Сум" }, pages: ["sample"] }],
      }),
      "utf8"
    );
    writeFileSync(
      path.join(tmpRoot, "docs/guide/en/sample.md"),
      [
        "---",
        "title: Sample",
        "nav: Sample",
        "summary: Test page.",
        "---",
        "",
        "# Forbidden H1",
        "",
        "Broken key {{ui:does.not.exist}} and [dead](missing.md).",
        "",
        "![Missing](screenshot:no-such-shot)",
        "",
      ].join("\n"),
      "utf8"
    );
    writeFileSync(
      path.join(tmpRoot, "docs/guide/ru/sample.md"),
      [
        "---",
        "title: Пример",
        "nav: Пример",
        "summary: Тест.",
        "source: 000000000000",
        "---",
        "",
        "Текст без ошибок.",
        "",
      ].join("\n"),
      "utf8"
    );

    const res = loadAndValidateGuide({ rootDir: tmpRoot, checkFreshness: true });
    const joined = res.errors.join("\n");
    assert.match(joined, /must not contain top-level "# " heading/);
    assert.match(joined, /missing i18n key "does\.not\.exist"/);
    assert.match(joined, /screenshot "no-such-shot" not found/);
    assert.match(joined, /broken guide link "missing\.md"/);
    assert.match(joined, /stale translation/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("parseFrontmatter rejects unknown keys cleanly", () => {
  assert.throws(
    () => parseFrontmatter("---\ntitle: A\nunknownField: 1\n---\n\nBody\n", "test.md"),
    /unknown frontmatter field "unknownField"/
  );
});

test("site landing pages, READMEs, pages.yml, and npm files allowlist stay integrated with User Guide", () => {
  assert.ok(readFileSync(path.join(ROOT, "site/index.html"), "utf8").includes('href="docs/"'));
  assert.ok(readFileSync(path.join(ROOT, "site/ru/index.html"), "utf8").includes('href="docs/"'));
  assert.ok(readFileSync(path.join(ROOT, "README.md"), "utf8").includes("https://al3x4kov.github.io/teleharness/docs/"));
  assert.ok(readFileSync(path.join(ROOT, "README.ru.md"), "utf8").includes("https://al3x4kov.github.io/teleharness/ru/docs/"));

  const pagesWf = readFileSync(path.join(ROOT, ".github/workflows/pages.yml"), "utf8");
  assert.ok(pagesWf.includes("docs/guide/**"));
  assert.ok(pagesWf.includes("scripts/build-guide.mjs --check"));
  assert.ok(pagesWf.includes("https://al3x4kov.github.io/teleharness/docs/"));

  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.ok(!pkg.files.includes("docs/") && !pkg.files.includes("docs/guide/"));
  assert.ok(!pkg.files.includes("scripts/build-guide.mjs"));
});
