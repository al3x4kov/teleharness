#!/usr/bin/env node
// Compile and validate the bilingual Teleharness User Guide (docs/guide/{en,ru}/*.md)
// into static HTML (/docs/, /ru/docs/), clean agent Markdown (/docs/<slug>.md),
// /llms.txt, /llms-full.txt, /ru/llms.txt, /docs/index.json, and /sitemap.xml.
//
// CLI usage:
//   node scripts/build-guide.mjs --check          # validate sources, i18n keys, screenshots, links, RU freshness
//   node scripts/build-guide.mjs --stamp [slug]   # stamp RU frontmatter `source:` SHA from EN source
//   node scripts/build-guide.mjs --out _site      # build guide into output directory
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GUIDE_DIR = path.join(ROOT, "docs", "guide");
const SITE_ORIGIN = "https://al3x4kov.github.io/teleharness";
const REPO_URL = "https://github.com/al3x4kov/teleharness";
const LANGS = ["en", "ru"];
const ALLOWED_FM_KEYS = new Set(["title", "nav", "summary", "who", "where", "keywords", "related", "source"]);

const UI_STRINGS = {
  en: {
    siteName: "Teleharness",
    docsTitle: "User Guide",
    docsSubtitle: "Plain, task-focused reference for every screen, workflow, and setting in Teleharness — for humans and AI agents.",
    home: "Home",
    docs: "Docs",
    demo: "Live Demo",
    github: "GitHub",
    dark: "Dark",
    light: "Light",
    langSwitch: "RU",
    langSwitchCode: "ru",
    skip: "Skip to content",
    menuBtn: "Guide menu",
    closeMenu: "Close menu",
    searchPlaceholder: "Search guide… (press /)",
    searchLabel: "Search user guide",
    searchEmpty: "No matching guide pages.",
    onThisPage: "On this page",
    whereLabel: "Where",
    whoLabel: "Access",
    relatedLabel: "Related guides",
    prevLabel: "Previous",
    nextLabel: "Next",
    copyCode: "Copy",
    copiedCode: "Copied",
    viewMarkdown: "View Markdown",
    llmsLink: "llms.txt",
    llmsFullLink: "llms-full.txt",
    editGithub: "Edit on GitHub",
    agentBar: "For AI agents & automation:",
    allSections: "All sections",
    pagesCount: (n) => `${n} ${n === 1 ? "page" : "pages"}`,
    callouts: { TIP: "Tip", NOTE: "Note", IMPORTANT: "Important", WARNING: "Warning" },
    footerLeft: "Teleharness · User Guide",
    security: "Security",
  },
  ru: {
    siteName: "Teleharness",
    docsTitle: "Руководство пользователя",
    docsSubtitle: "Краткий справочник по каждому экрану, сценарию и настройке Teleharness — для людей и AI-агентов.",
    home: "Главная",
    docs: "Документация",
    demo: "Живое демо",
    github: "GitHub",
    dark: "Тёмная",
    light: "Светлая",
    langSwitch: "EN",
    langSwitchCode: "en",
    skip: "К содержимому",
    menuBtn: "Разделы",
    closeMenu: "Закрыть меню",
    searchPlaceholder: "Поиск по руководству… (/)",
    searchLabel: "Поиск по руководству пользователя",
    searchEmpty: "Ничего не найдено.",
    onThisPage: "На странице",
    whereLabel: "Где найти",
    whoLabel: "Доступ",
    relatedLabel: "Связанные разделы",
    prevLabel: "Назад",
    nextLabel: "Далее",
    copyCode: "Копировать",
    copiedCode: "Скопировано",
    viewMarkdown: "Открыть Markdown",
    llmsLink: "llms.txt",
    llmsFullLink: "llms-full.txt",
    editGithub: "Править на GitHub",
    agentBar: "Для AI-агентов и автоматизации:",
    allSections: "Все разделы",
    pagesCount: (n) => {
      const m10 = n % 10;
      const m100 = n % 100;
      if (m10 === 1 && m100 !== 11) return `${n} страница`;
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} страницы`;
      return `${n} страниц`;
    },
    callouts: { TIP: "Совет", NOTE: "Примечание", IMPORTANT: "Важно", WARNING: "Внимание" },
    footerLeft: "Teleharness · Руководство пользователя",
    security: "Безопасность",
  },
};

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function stripHtmlTags(input) {
  const s = String(input ?? "");
  let out = "";
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "<") {
      depth += 1;
    } else if (ch === ">") {
      if (depth > 0) depth -= 1;
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

export function headingSlug(text) {
  return stripHtmlTags(text)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function sourceSha(rawContent) {
  const normalized = String(rawContent).replace(/\r\n/g, "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 12);
}

function unquote(val) {
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  }
  return s;
}

function parseInlineArray(raw) {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let cur = "";
  let quote = null;
  let escape = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (escape) {
      cur += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote) {
      escape = true;
      cur += ch;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ",") {
      const t = cur.trim();
      if (t) items.push(unquote(t));
      cur = "";
      continue;
    }
    cur += ch;
  }
  const last = cur.trim();
  if (last) items.push(unquote(last));
  return items;
}

export function parseFrontmatter(raw, fileLabel) {
  const text = raw.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) {
    throw new Error(`${fileLabel}: missing YAML frontmatter block (must start with ---)`);
  }
  const endIdx = text.indexOf("\n---\n", 4);
  if (endIdx < 0) {
    throw new Error(`${fileLabel}: unterminated YAML frontmatter block`);
  }
  const fmBlock = text.slice(4, endIdx);
  const body = text.slice(endIdx + 5).replace(/^\n+/, "");
  const meta = {};
  for (const line of fmBlock.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) throw new Error(`${fileLabel}: invalid frontmatter line: ${line}`);
    const key = trimmed.slice(0, colon).trim();
    const val = trimmed.slice(colon + 1).trim();
    if (!ALLOWED_FM_KEYS.has(key)) {
      throw new Error(`${fileLabel}: unknown frontmatter field "${key}"`);
    }
    if (val.startsWith("[") && val.endsWith("]")) {
      meta[key] = parseInlineArray(val);
    } else {
      meta[key] = unquote(val);
    }
  }
  return { meta, body };
}

function loadLocales(rootDir) {
  const out = {};
  for (const lang of LANGS) {
    const file = path.join(rootDir, "src", "lib", "i18n", "locales", `${lang}.json`);
    out[lang] = JSON.parse(readFileSync(file, "utf8"));
  }
  return out;
}

function resolveUiExpr(expr, lang, locales, contextLabel, errors) {
  const parts = expr.split(">").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    errors.push(`${contextLabel}: empty {{ui:}} reference`);
    return [];
  }
  const resolved = [];
  const dict = locales[lang];
  for (const part of parts) {
    if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))) {
      resolved.push(unquote(part));
      continue;
    }
    const val = dict[part];
    if (typeof val !== "string") {
      errors.push(`${contextLabel}: missing i18n key "${part}" in ${lang}.json`);
      resolved.push(part);
      continue;
    }
    if (/\{[a-zA-Z0-9_]+\}/.test(val)) {
      errors.push(`${contextLabel}: i18n key "${part}" contains unexpanded template placeholder (${val})`);
    }
    resolved.push(val);
  }
  return resolved;
}

function expandUiToMarkdown(text, lang, locales, contextLabel, errors) {
  return String(text ?? "")
    .split("\n")
    .map((line) => {
      const parts = line.split("**");
      return parts
        .map((seg, idx) => {
          const inBold = idx % 2 === 1 && idx < parts.length - 1;
          return seg.replace(/\{\{ui:([^}]+)\}\}/g, (_, expr) => {
            const labels = resolveUiExpr(expr, lang, locales, contextLabel, errors);
            const inner = labels.join(" → ");
            return inBold ? inner : `**${inner}**`;
          });
        })
        .join("**");
    })
    .join("\n");
}

function expandUiToHtmlTokens(text, lang, locales, contextLabel, errors) {
  const tokens = [];
  const replaced = String(text ?? "").replace(/\{\{ui:([^}]+)\}\}/g, (_, expr) => {
    const labels = resolveUiExpr(expr, lang, locales, contextLabel, errors);
    const html = `<span class="ui-ref">${labels.map((l) => escapeHtml(l)).join('<span class="ui-sep" aria-hidden="true">›</span>')}</span>`;
    const token = `@@UI_TOKEN_${tokens.length}@@`;
    tokens.push(html);
    return token;
  });
  return { replaced, tokens };
}

function restoreTokens(html, tokens) {
  return html.replace(/@@UI_TOKEN_(\d+)@@/g, (_, idx) => tokens[Number(idx)] ?? "");
}

function resolveScreenshotFile(rootDir, name, contextLabel, errors) {
  const shotsDir = path.join(rootDir, "docs", "screenshots");
  const ruShotsDir = path.join(shotsDir, "ru");
  const candidates = /\.(png|gif|webp|svg)$/i.test(name) ? [name] : [`${name}.png`, `${name}.gif`];
  for (const cand of candidates) {
    const enPath = path.join(shotsDir, cand);
    const ruPath = path.join(ruShotsDir, cand);
    if (existsSync(enPath)) {
      if (!existsSync(ruPath)) {
        errors.push(`${contextLabel}: screenshot "${cand}" exists in EN but is missing in docs/screenshots/ru/`);
      }
      return cand;
    }
  }
  errors.push(`${contextLabel}: screenshot "${name}" not found in docs/screenshots/`);
  return `${name}.png`;
}

function extractHeadings(markdownBody, lang, locales) {
  const dummyErrors = [];
  const headings = [];
  const seen = new Map();
  let inFence = false;
  for (const line of markdownBody.split("\n")) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (!m) continue;
    const depth = m[1].length;
    const expanded = expandUiToMarkdown(m[2], lang, locales, "heading", dummyErrors).replace(/\*\*([^*]+)\*\*/g, "$1");
    let id = headingSlug(expanded);
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    if (count > 0) id = `${id}-${count}`;
    headings.push({ depth, text: expanded, id });
  }
  return headings;
}

export function loadAndValidateGuide({ rootDir = ROOT, checkFreshness = true } = {}) {
  const errors = [];
  const guideDir = path.join(rootDir, "docs", "guide");
  const manifestPath = path.join(guideDir, "sections.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing guide manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.sections) || manifest.sections.length === 0) {
    throw new Error("docs/guide/sections.json must define a non-empty sections array");
  }

  const locales = loadLocales(rootDir);
  const listedSlugs = [];
  const slugToSection = new Map();
  for (const sec of manifest.sections) {
    if (!sec.id || !sec.title?.en || !sec.title?.ru || !sec.summary?.en || !sec.summary?.ru) {
      errors.push(`sections.json: section "${sec.id || "?"}" missing id/title/summary for en/ru`);
    }
    if (!Array.isArray(sec.pages) || sec.pages.length === 0) {
      errors.push(`sections.json: section "${sec.id}" must have at least one page`);
      continue;
    }
    for (const slug of sec.pages) {
      if (slugToSection.has(slug)) {
        errors.push(`sections.json: duplicate page slug "${slug}"`);
      }
      slugToSection.set(slug, sec.id);
      listedSlugs.push(slug);
    }
  }

  // Check for unlisted .md files on disk
  for (const lang of LANGS) {
    const dir = path.join(guideDir, lang);
    if (!existsSync(dir)) {
      errors.push(`Missing guide directory: docs/guide/${lang}`);
      continue;
    }
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".md")) continue;
      const slug = file.slice(0, -3);
      if (!slugToSection.has(slug)) {
        errors.push(`docs/guide/${lang}/${file}: page exists on disk but is not listed in sections.json`);
      }
    }
  }

  const pages = { en: new Map(), ru: new Map() };
  const screenshotsUsed = new Set();

  for (const lang of LANGS) {
    for (const slug of listedSlugs) {
      const rel = `docs/guide/${lang}/${slug}.md`;
      const abs = path.join(rootDir, rel);
      if (!existsSync(abs)) {
        errors.push(`Missing guide source: ${rel}`);
        continue;
      }
      const raw = readFileSync(abs, "utf8");
      let parsed;
      try {
        parsed = parseFrontmatter(raw, rel);
      } catch (e) {
        errors.push(e.message);
        continue;
      }
      const { meta, body } = parsed;

      for (const req of ["title", "nav", "summary"]) {
        if (!meta[req] || typeof meta[req] !== "string") {
          errors.push(`${rel}: missing required frontmatter field "${req}"`);
        }
      }
      if (!body.trim()) {
        errors.push(`${rel}: body is empty`);
      }

      // Check no H1 in body (title comes from frontmatter)
      let inFence = false;
      for (const line of body.split("\n")) {
        if (/^```/.test(line.trim())) inFence = !inFence;
        if (!inFence && /^#\s+/.test(line)) {
          errors.push(`${rel}: body must not contain top-level "# " heading (use frontmatter title and "## " sections)`);
        }
      }

      // Validate UI labels in frontmatter & body
      const whereResolved = [];
      for (const entry of meta.where || []) {
        const [uiPart, routePart] = String(entry).split("|").map((s) => s.trim());
        const mdLabel = expandUiToMarkdown(uiPart || "", lang, locales, `${rel} (where)`, errors);
        const htmlPair = expandUiToHtmlTokens(uiPart || "", lang, locales, `${rel} (where)`, errors);
        whereResolved.push({
          raw: entry,
          mdLabel: mdLabel.replace(/\*\*([^*]+)\*\*/g, "$1"),
          htmlLabel: restoreTokens(escapeHtml(htmlPair.replaced), htmlPair.tokens),
          route: routePart || "",
        });
      }

      if (meta.who) {
        expandUiToMarkdown(meta.who, lang, locales, `${rel} (who)`, errors);
      }
      expandUiToMarkdown(body, lang, locales, rel, errors);

      // Validate screenshots
      for (const m of body.matchAll(/!\[([^\]]*)\]\(screenshot:([a-z0-9._-]+)\)/g)) {
        const file = resolveScreenshotFile(rootDir, m[2], rel, errors);
        screenshotsUsed.add(file);
      }

      // Validate related slugs
      for (const relSlug of meta.related || []) {
        if (!slugToSection.has(relSlug)) {
          errors.push(`${rel}: related page "${relSlug}" does not exist in sections.json`);
        }
      }

      const headings = extractHeadings(body, lang, locales);
      pages[lang].set(slug, {
        slug,
        lang,
        sectionId: slugToSection.get(slug),
        rel,
        raw,
        sha: sourceSha(raw),
        meta: {
          title: meta.title || slug,
          nav: meta.nav || meta.title || slug,
          summary: meta.summary || "",
          who: meta.who || "",
          where: whereResolved,
          keywords: Array.isArray(meta.keywords) ? meta.keywords : [],
          related: Array.isArray(meta.related) ? meta.related : [],
          source: meta.source || "",
        },
        body,
        headings,
      });
    }
  }

  // Cross-language parity & RU freshness checks
  for (const slug of listedSlugs) {
    const enPage = pages.en.get(slug);
    const ruPage = pages.ru.get(slug);
    if (!enPage || !ruPage) continue;
    if (enPage.meta.where.length !== ruPage.meta.where.length) {
      errors.push(`docs/guide/ru/${slug}.md: where count (${ruPage.meta.where.length}) differs from EN (${enPage.meta.where.length})`);
    }
    const enRel = JSON.stringify([...enPage.meta.related].sort());
    const ruRel = JSON.stringify([...ruPage.meta.related].sort());
    if (enRel !== ruRel) {
      errors.push(`docs/guide/ru/${slug}.md: related pages differ from EN`);
    }
    if (checkFreshness) {
      if (!ruPage.meta.source) {
        errors.push(`docs/guide/ru/${slug}.md: missing "source:" SHA (run "node scripts/build-guide.mjs --stamp")`);
      } else if (ruPage.meta.source !== enPage.sha) {
        errors.push(`docs/guide/ru/${slug}.md: stale translation (source ${ruPage.meta.source} != EN ${enPage.sha})`);
      }
    }
  }

  // Validate internal markdown links and anchors across all pages
  for (const lang of LANGS) {
    for (const [slug, page] of pages[lang]) {
      // Strip fenced code blocks before link check
      const stripped = page.body.replace(/```[\s\S]*?```/g, "");
      for (const m of stripped.matchAll(/(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const href = m[1];
        if (/^(https?:|mailto:|#)/.test(href)) {
          if (href.startsWith("#")) {
            const anchor = decodeURIComponent(href.slice(1));
            if (!page.headings.some((h) => h.id === anchor)) {
              errors.push(`${page.rel}: missing in-page anchor "${href}"`);
            }
          }
          continue;
        }
        const [target, hash] = href.split("#");
        if (target.startsWith("../")) {
          const resolved = path.resolve(path.dirname(path.join(rootDir, page.rel)), decodeURIComponent(target));
          if (!resolved.startsWith(path.resolve(rootDir)) || !existsSync(resolved)) {
            errors.push(`${page.rel}: broken relative link "${href}"`);
          }
          continue;
        }
        if (target.endsWith(".md")) {
          const targetSlug = target.slice(0, -3);
          const targetPage = pages[lang].get(targetSlug);
          if (!targetPage) {
            errors.push(`${page.rel}: broken guide link "${href}" (page "${targetSlug}" not found)`);
          } else if (hash) {
            const anchor = decodeURIComponent(hash);
            if (!targetPage.headings.some((h) => h.id === anchor)) {
              errors.push(`${page.rel}: broken guide anchor "${href}" (heading "#${anchor}" not in ${targetSlug})`);
            }
          }
        }
      }
    }
  }

  return {
    manifest,
    listedSlugs,
    pages,
    locales,
    screenshotsUsed: [...screenshotsUsed].sort(),
    errors,
  };
}

export function stampGuideTranslations({ rootDir = ROOT, onlySlug = null } = {}) {
  const { listedSlugs, pages } = loadAndValidateGuide({ rootDir, checkFreshness: false });
  const stamped = [];
  for (const slug of listedSlugs) {
    if (onlySlug && slug !== onlySlug) continue;
    const enPage = pages.en.get(slug);
    const ruPage = pages.ru.get(slug);
    if (!enPage || !ruPage) continue;
    const absRu = path.join(rootDir, ruPage.rel);
    const raw = ruPage.raw.replace(/\r\n/g, "\n");
    const endIdx = raw.indexOf("\n---\n", 4);
    const fm = raw.slice(4, endIdx);
    const rest = raw.slice(endIdx);
    let nextFm;
    if (/^source:\s*.+$/m.test(fm)) {
      nextFm = fm.replace(/^source:\s*.+$/m, `source: ${enPage.sha}`);
    } else {
      nextFm = `${fm}\nsource: ${enPage.sha}`;
    }
    const nextRaw = `---\n${nextFm}${rest}`;
    if (nextRaw !== raw) {
      writeFileSync(absRu, nextRaw, "utf8");
      stamped.push(slug);
    }
  }
  return stamped;
}

function renderAgentMarkdown(page, locales, rootDir) {
  const errors = [];
  const langPrefix = page.lang === "ru" ? "/ru" : "";
  const assetBase = `${SITE_ORIGIN}/assets/${page.lang === "ru" ? "ru/" : ""}`;
  let body = expandUiToMarkdown(page.body, page.lang, locales, page.rel, errors);

  // Rewrite screenshot: embeds to absolute URLs
  body = body.replace(/!\[([^\]]*)\]\(screenshot:([a-z0-9._-]+)\)/g, (_, alt, name) => {
    const file = resolveScreenshotFile(rootDir, name, page.rel, errors);
    return `![${alt}](${assetBase}${file})`;
  });

  // Rewrite internal page.md links to full agent .md URLs
  body = body.replace(/(?<!!)\[([^\]]+)\]\(([^)\s]+)\)/g, (full, text, href) => {
    if (/^(https?:|mailto:|#)/.test(href)) return full;
    const [target, hash] = href.split("#");
    if (target.startsWith("../")) {
      const resolved = path.resolve(path.dirname(path.join(rootDir, page.rel)), decodeURIComponent(target));
      const repoRel = path.relative(rootDir, resolved).split(path.sep).join("/");
      return `[${text}](${REPO_URL}/blob/main/${repoRel}${hash ? `#${hash}` : ""})`;
    }
    if (target.endsWith(".md")) {
      const slug = target.slice(0, -3);
      return `[${text}](${SITE_ORIGIN}${langPrefix}/docs/${slug}.md${hash ? `#${hash}` : ""})`;
    }
    return full;
  });

  const lines = [`# ${page.meta.title}`, "", `> ${page.meta.summary}`, ""];
  if (page.meta.where.length > 0) {
    const whereStr = page.meta.where
      .map((w) => (w.route ? `**${w.mdLabel}** (\`${w.route}\`)` : `**${w.mdLabel}**`))
      .join(" · ");
    lines.push(`- **${UI_STRINGS[page.lang].whereLabel}:** ${whereStr}`);
  }
  if (page.meta.who) {
    const whoMd = expandUiToMarkdown(page.meta.who, page.lang, locales, page.rel, errors);
    lines.push(`- **${UI_STRINGS[page.lang].whoLabel}:** ${whoMd}`);
  }
  lines.push(`- **URL:** ${SITE_ORIGIN}${langPrefix}/docs/${page.slug}/`);
  lines.push("", body.trim(), "");
  return lines.join("\n");
}

export function renderBodyHtml(page, locales, rootDir) {
  const errors = [];
  const t = UI_STRINGS[page.lang];
  const assetPrefix = page.lang === "ru" ? "../../../assets/ru/" : "../../assets/";

  // 1. Expand {{ui:...}} into placeholder tokens outside fenced code blocks
  const segments = page.body.split(/(```[\s\S]*?```)/g);
  const allTokens = [];
  const processed = segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg; // code fence untouched
      let s = seg.replace(/\{\{ui:([^}]+)\}\}/g, (_, expr) => {
        const labels = resolveUiExpr(expr, page.lang, locales, page.rel, errors);
        const html = `<span class="ui-ref">${labels.map((l) => escapeHtml(l)).join('<span class="ui-sep" aria-hidden="true">›</span>')}</span>`;
        const tok = `@@UI_TOKEN_${allTokens.length}@@`;
        allTokens.push(html);
        return tok;
      });
      // Replace screenshot lines before marked so figures sit cleanly outside <p>
      s = s.replace(/^!\[([^\]]*)\]\(screenshot:([a-z0-9._-]+)\)\s*$/gm, (_, alt, name) => {
        const file = resolveScreenshotFile(rootDir, name, page.rel, errors);
        const cls = file.startsWith("phone-") ? "doc-figure is-phone" : "doc-figure";
        const fig = `<figure class="${cls}"><img src="${assetPrefix}${encodeURIComponent(file)}" alt="${escapeHtml(alt)}"><figcaption>${escapeHtml(alt)}</figcaption></figure>`;
        const tok = `@@UI_TOKEN_${allTokens.length}@@`;
        allTokens.push(fig);
        return `\n${tok}\n`;
      });
      return s;
    })
    .join("");

  // 2. Render with marked + deterministic heading IDs
  const seenIds = new Map();
  const renderer = new marked.Renderer();
  renderer.heading = function ({ tokens, depth }) {
    const inner = this.parser.parseInline(tokens);
    const plain = stripHtmlTags(restoreTokens(inner, allTokens));
    let id = headingSlug(plain);
    const cnt = seenIds.get(id) ?? 0;
    seenIds.set(id, cnt + 1);
    if (cnt > 0) id = `${id}-${cnt}`;
    return `<h${depth} id="${escapeHtml(id)}">${inner}<a class="h-anchor" href="#${escapeHtml(id)}" aria-label="${escapeHtml(plain)}">#</a></h${depth}>\n`;
  };
  renderer.link = function ({ href, title, tokens }) {
    const inner = this.parser.parseInline(tokens);
    let outHref = String(href || "");
    let ext = false;
    if (/^https?:\/\//.test(outHref)) {
      ext = true;
    } else if (!outHref.startsWith("#") && !outHref.startsWith("mailto:")) {
      const [target, hash] = outHref.split("#");
      if (target.startsWith("../")) {
        const resolved = path.resolve(path.dirname(path.join(rootDir, page.rel)), decodeURIComponent(target));
        const repoRel = path.relative(rootDir, resolved).split(path.sep).join("/");
        outHref = `${REPO_URL}/blob/main/${repoRel}${hash ? `#${hash}` : ""}`;
        ext = true;
      } else if (target.endsWith(".md")) {
        const slug = target.slice(0, -3);
        outHref = `../${encodeURIComponent(slug)}/${hash ? `#${hash}` : ""}`;
      }
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    const extAttr = ext ? ' target="_blank" rel="noopener"' : "";
    return `<a href="${escapeHtml(outHref)}"${titleAttr}${extAttr}>${inner}</a>`;
  };
  renderer.code = function ({ text, lang }) {
    const langCls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
    const langTag = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : "";
    return `<div class="code-block"><div class="code-head">${langTag}<button class="code-copy" type="button" data-copy-code>${escapeHtml(t.copyCode)}</button></div><pre><code${langCls}>${escapeHtml(text)}</code></pre></div>\n`;
  };
  renderer.blockquote = function ({ tokens }) {
    const inner = this.parser.parse(tokens);
    const m = inner.match(/^<p>\[!(TIP|NOTE|IMPORTANT|WARNING)\]\s*(?:<br\s*\/?>|\n)?([\s\S]*)$/i);
    if (m) {
      const kind = m[1].toUpperCase();
      const label = t.callouts[kind] || kind;
      return `<aside class="callout callout-${kind.toLowerCase()}"><p class="callout-title">${escapeHtml(label)}</p><p>${m[2]}</aside>\n`;
    }
    return `<blockquote>${inner}</blockquote>\n`;
  };
  // Strict raw-HTML allowlist at parser level (only <kbd>/</kbd>/<br> are permitted in guide Markdown)
  renderer.html = function ({ text }) {
    const raw = String(text ?? "");
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === "<kbd>" || trimmed === "</kbd>") {
      return trimmed;
    }
    if (trimmed === "<br>" || trimmed === "<br/>" || trimmed === "<br />") {
      return "<br>";
    }
    return escapeHtml(raw);
  };

  let html = marked.parse(processed, { gfm: true, breaks: false, renderer });
  // Unwrap <p> around standalone figure tokens
  html = html.replace(/<p>(@@UI_TOKEN_\d+@@)<\/p>/g, "$1");
  html = restoreTokens(html, allTokens);
  return html;
}

function renderSidebar(manifest, pages, lang, activeSlug, isIndex) {
  const linkBase = isIndex ? "" : "../";
  const blocks = manifest.sections.map((sec) => {
    const items = sec.pages
      .map((slug) => {
        const p = pages[lang].get(slug);
        const active = slug === activeSlug ? ' class="is-active" aria-current="page"' : "";
        return `<li><a href="${linkBase}${encodeURIComponent(slug)}/"${active}>${escapeHtml(p.meta.nav)}</a></li>`;
      })
      .join("");
    return `<div class="docs-nav-group">
      <div class="docs-nav-title">${escapeHtml(sec.title[lang])}</div>
      <ul>${items}</ul>
    </div>`;
  });
  return blocks.join("\n");
}

function renderShell({
  lang,
  title,
  description,
  canonicalPath,
  altEnPath,
  altRuPath,
  rootPrefix,
  docsHomeHref,
  langSwitchHref,
  demoHref,
  version,
  sidebarHtml,
  mainHtml,
  tocHtml = "",
  indexJsonUrl,
}) {
  const t = UI_STRINGS[lang];
  const fullTitle =
    title === t.docsTitle
      ? `${t.docsTitle} · ${t.siteName}`
      : `${title} · ${t.docsTitle} · ${t.siteName}`;
  const ogLocale = lang === "ru" ? "ru_RU" : "en_US";
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="theme-color" content="#f7f7f6" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#111214" media="(prefers-color-scheme: dark)">
  <link rel="canonical" href="${SITE_ORIGIN}${canonicalPath}">
  <link rel="alternate" hreflang="en" href="${SITE_ORIGIN}${altEnPath}">
  <link rel="alternate" hreflang="ru" href="${SITE_ORIGIN}${altRuPath}">
  <link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}${altEnPath}">
  <link rel="icon" type="image/svg+xml" href="${rootPrefix}assets/icon.svg">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="Teleharness">
  <meta property="og:locale" content="${ogLocale}">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${SITE_ORIGIN}${canonicalPath}">
  <meta property="og:image" content="${SITE_ORIGIN}/assets/${lang === "ru" ? "ru/" : ""}social-preview.png">
  <link rel="stylesheet" href="${rootPrefix}fonts.css">
  <link rel="stylesheet" href="${rootPrefix}site.css">
  <link rel="stylesheet" href="${rootPrefix}docs.css">
  <script>
    (function () {
      try {
        if (localStorage.getItem("th_site_theme") === "dark") {
          document.documentElement.setAttribute("data-theme", "dark");
        }
      } catch (e) {}
    })();
  </script>
</head>
<body class="docs-body" data-docs-lang="${lang}" data-docs-index="${escapeHtml(indexJsonUrl)}" data-docs-base="${escapeHtml(docsHomeHref)}" data-copy-label="${escapeHtml(t.copyCode)}" data-copied-label="${escapeHtml(t.copiedCode)}" data-search-empty="${escapeHtml(t.searchEmpty)}" data-dark-label="${escapeHtml(t.dark)}" data-light-label="${escapeHtml(t.light)}">
  <a class="skip-link" href="#main">${escapeHtml(t.skip)}</a>

  <header class="topbar">
    <div class="wrap topbar-grid docs-topbar-grid">
      <div class="docs-brand-row">
        <button class="docs-menu-btn" type="button" data-docs-drawer-open aria-expanded="false" aria-controls="docs-sidebar" aria-label="${escapeHtml(t.menuBtn)}">
          <span aria-hidden="true">☰</span>
          <span>${escapeHtml(t.menuBtn)}</span>
        </button>
        <a class="brand" href="${rootPrefix}${lang === "ru" ? "ru/" : ""}" aria-label="Teleharness">
          <img src="${rootPrefix}assets/icon.svg" alt="" width="24" height="24">
          <span>Teleharness</span>
        </a>
        <span class="docs-crumb-sep" aria-hidden="true">/</span>
        <a class="docs-crumb-link" href="${docsHomeHref}">${escapeHtml(t.docs)}</a>
      </div>

      <div class="topbar-actions">
        <a class="nav-util" href="${langSwitchHref}" hreflang="${t.langSwitchCode}" lang="${t.langSwitchCode}">${t.langSwitch}</a>
        <button class="nav-util" type="button" data-theme-toggle aria-pressed="false">${escapeHtml(t.dark)}</button>
        <a class="nav-cta" href="${demoHref}">${escapeHtml(t.demo)}</a>
      </div>
    </div>
  </header>

  <div class="docs-scrim" data-docs-scrim hidden></div>

  <div class="wrap docs-shell">
    <aside id="docs-sidebar" class="docs-sidebar" aria-label="${escapeHtml(t.docsTitle)}">
      <div class="docs-sidebar-head">
        <span class="docs-sidebar-brand">${escapeHtml(t.docsTitle)}</span>
        <button class="docs-drawer-close" type="button" data-docs-drawer-close aria-label="${escapeHtml(t.closeMenu)}">✕</button>
      </div>
      <div class="docs-search-wrap">
        <label class="sr-only" for="docs-search-input">${escapeHtml(t.searchLabel)}</label>
        <input id="docs-search-input" class="docs-search-input" type="search" placeholder="${escapeHtml(t.searchPlaceholder)}" autocomplete="off" data-docs-search>
        <div class="docs-search-results" data-docs-search-results hidden role="region" aria-live="polite"></div>
      </div>
      <nav class="docs-nav">
        <a class="docs-nav-overview${!tocHtml && canonicalPath.endsWith("/docs/") ? " is-active" : ""}" href="${docsHomeHref}">${escapeHtml(t.allSections)}</a>
        ${sidebarHtml}
      </nav>
    </aside>

    <main id="main" class="docs-main">
      ${mainHtml}
    </main>

    ${tocHtml}
  </div>

  <footer class="site-footer">
    <div class="wrap footer-grid">
      <div class="footer-left">${escapeHtml(t.footerLeft)}</div>
      <nav class="footer-links" aria-label="Footer">
        <a href="${docsHomeHref}">${escapeHtml(t.docs)}</a>
        <a href="${demoHref}">${escapeHtml(t.demo)}</a>
        <a href="${rootPrefix}${lang === "ru" ? "ru/llms.txt" : "llms.txt"}">${escapeHtml(t.llmsLink)}</a>
        <a href="${REPO_URL}" target="_blank" rel="noopener">${escapeHtml(t.github)}</a>
        <a href="${langSwitchHref}" hreflang="${t.langSwitchCode}" lang="${t.langSwitchCode}">${lang === "ru" ? "English" : "Русский"}</a>
      </nav>
      <div class="footer-right">
        <span>MIT · v${escapeHtml(version)}</span>
        <a href="${REPO_URL}/blob/main/SECURITY.md" target="_blank" rel="noopener">${escapeHtml(t.security)}</a>
      </div>
    </div>
  </footer>

  <script src="${rootPrefix}docs.js" defer></script>
</body>
</html>
`;
}

function buildLlmsTxt(manifest, pages, lang, version) {
  const isRu = lang === "ru";
  const prefix = isRu ? "/ru" : "";
  const lines = [
    isRu
      ? `# Teleharness v${version} — Руководство пользователя`
      : `# Teleharness v${version} — User Guide`,
    "",
    isRu
      ? `> Teleharness — self-hosted веб-пульт и мобильная PWA с открытым исходным кодом (MIT) для локальных агентных CLI (Claude Code, OpenAI Codex, Gemini/Copilot ACP, OpenCode) на существующих подписках: мульти-репозиторные рабочие пространства, Доска внимания, Diff Review и кросс-модельная верификация, Git Worktrees, OpenSpec Workbench, Cross-CLI MCP Control Plane, 16-правильный Skill & MCP Firewall, Stealth Browser Live Stream, Web PTY Terminal, Telegram-мост и Temporal-пайплайны.`
      : `> Teleharness is an open-source (MIT) self-hosted web control room and mobile PWA for local coding CLIs (Claude Code, OpenAI Codex, Gemini/Copilot ACP, and OpenCode) on existing subscriptions: Multi-Repo Coding Workspaces, Attention Board, Diff Review & Adversarial Verification, Git Worktrees, OpenSpec Workbench, Cross-CLI MCP Control Plane, 16-rule Skill & MCP Firewall, Stealth Browser Live Stream, Web PTY Terminal, Telegram Bridge, and Temporal pipelines.`,
    "",
    isRu ? "## Быстрые ссылки" : "## Quick links",
    "",
    `- [Website](${SITE_ORIGIN}${prefix}/)`,
    `- [User Guide (HTML)](${SITE_ORIGIN}${prefix}/docs/)`,
    `- [Live Browser Demo](${SITE_ORIGIN}/demo/?lang=${lang})`,
    `- [Search Index (JSON)](${SITE_ORIGIN}${prefix}/docs/index.json)`,
    ...(isRu
      ? [`- [English llms.txt](${SITE_ORIGIN}/llms.txt)`, `- [Full English Guide (llms-full.txt)](${SITE_ORIGIN}/llms-full.txt)`]
      : [`- [Full Guide in One File (llms-full.txt)](${SITE_ORIGIN}/llms-full.txt)`, `- [Russian llms.txt](${SITE_ORIGIN}/ru/llms.txt)`]),
    `- [GitHub Repository](${REPO_URL})`,
    `- [Installation Guide](${REPO_URL}/blob/main/docs/${isRu ? "installation.ru.md" : "installation.md"})`,
    `- [Docker Guide](${REPO_URL}/blob/main/docs/${isRu ? "docker.ru.md" : "docker.md"})`,
    `- [Architecture](${REPO_URL}/blob/main/docs/architecture.md)`,
    "",
  ];

  for (const sec of manifest.sections) {
    lines.push(`## ${sec.title[lang]}`, "", sec.summary[lang], "");
    for (const slug of sec.pages) {
      const p = pages[lang].get(slug);
      lines.push(`- [${p.meta.title}](${SITE_ORIGIN}${prefix}/docs/${slug}.md): ${p.meta.summary}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function buildSitemapXml(listedSlugs) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    {
      loc: `${SITE_ORIGIN}/`,
      en: `${SITE_ORIGIN}/`,
      ru: `${SITE_ORIGIN}/ru/`,
      priority: "1.0",
    },
    {
      loc: `${SITE_ORIGIN}/ru/`,
      en: `${SITE_ORIGIN}/`,
      ru: `${SITE_ORIGIN}/ru/`,
      priority: "0.9",
    },
    {
      loc: `${SITE_ORIGIN}/demo/`,
      priority: "0.9",
    },
    {
      loc: `${SITE_ORIGIN}/docs/`,
      en: `${SITE_ORIGIN}/docs/`,
      ru: `${SITE_ORIGIN}/ru/docs/`,
      priority: "0.9",
    },
    {
      loc: `${SITE_ORIGIN}/ru/docs/`,
      en: `${SITE_ORIGIN}/docs/`,
      ru: `${SITE_ORIGIN}/ru/docs/`,
      priority: "0.8",
    },
  ];
  for (const slug of listedSlugs) {
    const enUrl = `${SITE_ORIGIN}/docs/${slug}/`;
    const ruUrl = `${SITE_ORIGIN}/ru/docs/${slug}/`;
    urls.push({ loc: enUrl, en: enUrl, ru: ruUrl, priority: "0.8" });
    urls.push({ loc: ruUrl, en: enUrl, ru: ruUrl, priority: "0.7" });
  }

  const entries = urls.map((u) => {
    const alts = u.en && u.ru
      ? `\n    <xhtml:link rel="alternate" hreflang="en" href="${u.en}" />\n    <xhtml:link rel="alternate" hreflang="ru" href="${u.ru}" />\n    <xhtml:link rel="alternate" hreflang="x-default" href="${u.en}" />`
      : "";
    return `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>${u.priority}</priority>${alts}\n  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join("\n")}\n</urlset>\n`;
}

export function buildGuide({ rootDir = ROOT, outDir, version = "2.27.10" } = {}) {
  const data = loadAndValidateGuide({ rootDir, checkFreshness: true });
  if (data.errors.length > 0) {
    const err = new Error(`User Guide validation failed (${data.errors.length} errors):\n- ${data.errors.join("\n- ")}`);
    err.validationErrors = data.errors;
    throw err;
  }

  const { manifest, listedSlugs, pages, locales, screenshotsUsed } = data;
  const llmsFullParts = [
    `# Teleharness v${version} — Complete User Guide`,
    "",
    `Source: ${SITE_ORIGIN}/docs/ · Repository: ${REPO_URL}`,
    "",
  ];

  for (const lang of LANGS) {
    const isRu = lang === "ru";
    const t = UI_STRINGS[lang];
    const docsOutDir = isRu ? path.join(outDir, "ru", "docs") : path.join(outDir, "docs");
    mkdirSync(docsOutDir, { recursive: true });

    const indexPages = [];
    const sectionCardsHtml = manifest.sections
      .map((sec) => {
        const links = sec.pages
          .map((slug) => {
            const p = pages[lang].get(slug);
            return `<li>
              <a class="docs-card-link" href="${encodeURIComponent(slug)}/">
                <span class="docs-card-link-title">${escapeHtml(p.meta.nav)}</span>
                <span class="docs-card-link-desc">${escapeHtml(p.meta.summary)}</span>
              </a>
            </li>`;
          })
          .join("");
        return `<section class="docs-index-section" id="sec-${escapeHtml(sec.id)}">
          <div class="docs-index-section-head">
            <h2>${escapeHtml(sec.title[lang])}</h2>
            <span class="docs-count">${escapeHtml(t.pagesCount(sec.pages.length))}</span>
          </div>
          <p class="docs-index-section-desc">${escapeHtml(sec.summary[lang])}</p>
          <ul class="docs-index-list">${links}</ul>
        </section>`;
      })
      .join("\n");

    const indexMainHtml = `<header class="docs-hero">
        <p class="docs-eyebrow">Teleharness v${escapeHtml(version)}</p>
        <h1>${escapeHtml(t.docsTitle)}</h1>
        <p class="docs-lead">${escapeHtml(t.docsSubtitle)}</p>
        <div class="docs-hero-actions">
          <a class="btn-primary" href="getting-started/">${escapeHtml(pages[lang].get("getting-started").meta.nav)}</a>
          <a class="btn-surface" href="${isRu ? "../../" : "../"}demo/?lang=${lang}">${escapeHtml(t.demo)}</a>
          <a class="btn-link" href="${isRu ? "../llms.txt" : "../llms.txt"}">${escapeHtml(t.llmsLink)}</a>
        </div>
      </header>
      <div class="docs-index-grid">
        ${sectionCardsHtml}
      </div>`;

    const indexHtml = renderShell({
      lang,
      title: t.docsTitle,
      description: t.docsSubtitle,
      canonicalPath: isRu ? "/ru/docs/" : "/docs/",
      altEnPath: "/docs/",
      altRuPath: "/ru/docs/",
      rootPrefix: isRu ? "../../" : "../",
      docsHomeHref: "./",
      langSwitchHref: isRu ? "../../docs/" : "../ru/docs/",
      demoHref: isRu ? "../../demo/?lang=ru" : "../demo/?lang=en",
      version,
      sidebarHtml: renderSidebar(manifest, pages, lang, null, true),
      mainHtml: indexMainHtml,
      indexJsonUrl: "index.json",
    });
    writeFileSync(path.join(docsOutDir, "index.html"), indexHtml, "utf8");

    // Per-page HTML and clean agent .md
    for (let i = 0; i < listedSlugs.length; i += 1) {
      const slug = listedSlugs[i];
      const page = pages[lang].get(slug);
      const sec = manifest.sections.find((s) => s.id === page.sectionId);
      const prevPage = i > 0 ? pages[lang].get(listedSlugs[i - 1]) : null;
      const nextPage = i + 1 < listedSlugs.length ? pages[lang].get(listedSlugs[i + 1]) : null;

      // Agent markdown
      const agentMd = renderAgentMarkdown(page, locales, rootDir);
      writeFileSync(path.join(docsOutDir, `${slug}.md`), agentMd, "utf8");
      if (lang === "en") {
        llmsFullParts.push("---", "", agentMd.trim(), "");
      }

      // Page metadata block
      const metaRows = [];
      if (page.meta.where.length > 0) {
        const wherePills = page.meta.where
          .map((w) =>
            w.route
              ? `<span class="meta-where-item">${w.htmlLabel} <code>${escapeHtml(w.route)}</code></span>`
              : `<span class="meta-where-item">${w.htmlLabel}</span>`
          )
          .join("");
        metaRows.push(`<div class="doc-meta-row"><dt>${escapeHtml(t.whereLabel)}</dt><dd>${wherePills}</dd></div>`);
      }
      if (page.meta.who) {
        const whoPair = expandUiToHtmlTokens(page.meta.who, lang, locales, `${page.rel} (who)`, []);
        const whoHtml = restoreTokens(escapeHtml(whoPair.replaced), whoPair.tokens);
        metaRows.push(`<div class="doc-meta-row"><dt>${escapeHtml(t.whoLabel)}</dt><dd>${whoHtml}</dd></div>`);
      }
      const metaHtml = metaRows.length > 0 ? `<dl class="doc-meta">${metaRows.join("")}</dl>` : "";

      const bodyHtml = renderBodyHtml(page, locales, rootDir);

      // Related pages
      const relatedHtml = page.meta.related.length > 0
        ? `<section class="doc-related">
            <h2>${escapeHtml(t.relatedLabel)}</h2>
            <div class="doc-related-grid">
              ${page.meta.related
                .map((rSlug) => {
                  const rp = pages[lang].get(rSlug);
                  return `<a class="doc-related-card" href="../${encodeURIComponent(rSlug)}/">
                    <strong>${escapeHtml(rp.meta.nav)}</strong>
                    <span>${escapeHtml(rp.meta.summary)}</span>
                  </a>`;
                })
                .join("")}
            </div>
          </section>`
        : "";

      const pagerHtml = `<nav class="doc-pager" aria-label="Pagination">
        ${prevPage ? `<a class="doc-pager-link is-prev" href="../${encodeURIComponent(prevPage.slug)}/"><span class="doc-pager-label">${escapeHtml(t.prevLabel)}</span><strong>${escapeHtml(prevPage.meta.nav)}</strong></a>` : `<span></span>`}
        ${nextPage ? `<a class="doc-pager-link is-next" href="../${encodeURIComponent(nextPage.slug)}/"><span class="doc-pager-label">${escapeHtml(t.nextLabel)}</span><strong>${escapeHtml(nextPage.meta.nav)}</strong></a>` : `<span></span>`}
      </nav>`;

      const agentBarHtml = `<div class="doc-agent-bar">
        <span>${escapeHtml(t.agentBar)}</span>
        <a href="../${encodeURIComponent(slug)}.md">${escapeHtml(t.viewMarkdown)}</a>
        <a href="${isRu ? "../../llms.txt" : "../../llms.txt"}">${escapeHtml(t.llmsLink)}</a>
        ${!isRu ? `<a href="../../llms-full.txt">${escapeHtml(t.llmsFullLink)}</a>` : ""}
        <a href="${REPO_URL}/blob/main/${page.rel}" target="_blank" rel="noopener">${escapeHtml(t.editGithub)}</a>
      </div>`;

      const h2s = page.headings.filter((h) => h.depth === 2);
      const tocHtml = h2s.length >= 2
        ? `<aside class="docs-toc" aria-label="${escapeHtml(t.onThisPage)}">
            <div class="docs-toc-title">${escapeHtml(t.onThisPage)}</div>
            <ul>${h2s.map((h) => `<li><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`).join("")}</ul>
          </aside>`
        : "";

      const articleMainHtml = `<article class="doc-article">
        <header class="doc-header">
          <p class="docs-eyebrow">${escapeHtml(sec.title[lang])}</p>
          <h1>${escapeHtml(page.meta.title)}</h1>
          <p class="docs-lead">${escapeHtml(page.meta.summary)}</p>
          ${metaHtml}
        </header>
        <div class="doc-prose">
          ${bodyHtml}
        </div>
        ${relatedHtml}
        ${pagerHtml}
        ${agentBarHtml}
      </article>`;

      const pageHtml = renderShell({
        lang,
        title: page.meta.title,
        description: page.meta.summary,
        canonicalPath: isRu ? `/ru/docs/${slug}/` : `/docs/${slug}/`,
        altEnPath: `/docs/${slug}/`,
        altRuPath: `/ru/docs/${slug}/`,
        rootPrefix: isRu ? "../../../" : "../../",
        docsHomeHref: "../",
        langSwitchHref: isRu ? `../../../docs/${encodeURIComponent(slug)}/` : `../../ru/docs/${encodeURIComponent(slug)}/`,
        demoHref: isRu ? "../../../demo/?lang=ru" : "../../demo/?lang=en",
        version,
        sidebarHtml: renderSidebar(manifest, pages, lang, slug, false),
        mainHtml: articleMainHtml,
        tocHtml,
        indexJsonUrl: "../index.json",
      });

      const pageDir = path.join(docsOutDir, slug);
      mkdirSync(pageDir, { recursive: true });
      writeFileSync(path.join(pageDir, "index.html"), pageHtml, "utf8");

      const plainExcerpt = agentMd
        .replace(/^#.*$/gm, "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*_`>#-]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 420);

      const searchText = agentMd
        .replace(/^```[^\n]*$/gm, " ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*`>#|]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 4500);

      indexPages.push({
        slug,
        section: sec.id,
        sectionTitle: sec.title[lang],
        title: page.meta.title,
        nav: page.meta.nav,
        summary: page.meta.summary,
        who: page.meta.who || undefined,
        where: page.meta.where.map((w) => ({ label: w.mdLabel, route: w.route })),
        keywords: page.meta.keywords,
        related: page.meta.related,
        headings: page.headings.map((h) => ({ depth: h.depth, text: h.text, id: h.id })),
        url: `${isRu ? "/ru" : ""}/docs/${slug}/`,
        mdUrl: `${isRu ? "/ru" : ""}/docs/${slug}.md`,
        excerpt: plainExcerpt,
        searchText,
      });
    }

    writeFileSync(
      path.join(docsOutDir, "index.json"),
      JSON.stringify(
        {
          version,
          lang,
          sections: manifest.sections.map((s) => ({
            id: s.id,
            title: s.title[lang],
            summary: s.summary[lang],
            pages: s.pages,
          })),
          pages: indexPages,
        },
        null,
        2
      ) + "\n",
      "utf8"
    );

    const llmsPath = isRu ? path.join(outDir, "ru", "llms.txt") : path.join(outDir, "llms.txt");
    mkdirSync(path.dirname(llmsPath), { recursive: true });
    writeFileSync(llmsPath, buildLlmsTxt(manifest, pages, lang, version), "utf8");
  }

  writeFileSync(path.join(outDir, "llms-full.txt"), llmsFullParts.join("\n"), "utf8");
  writeFileSync(path.join(outDir, "sitemap.xml"), buildSitemapXml(listedSlugs), "utf8");

  return {
    pageCount: listedSlugs.length,
    sectionCount: manifest.sections.length,
    screenshotsUsed,
  };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

  if (args.includes("--stamp")) {
    const idx = args.indexOf("--stamp");
    const maybeSlug = args[idx + 1] && !args[idx + 1].startsWith("--") ? args[idx + 1] : null;
    const stamped = stampGuideTranslations({ rootDir: ROOT, onlySlug: maybeSlug });
    console.log(`Stamped ${stamped.length} Russian guide page(s).`);
    process.exit(0);
  }

  if (args.includes("--check")) {
    const res = loadAndValidateGuide({ rootDir: ROOT, checkFreshness: true });
    if (res.errors.length > 0) {
      console.error(`Guide check FAILED (${res.errors.length} errors):`);
      for (const e of res.errors) console.error(`  - ${e}`);
      process.exit(1);
    }
    console.log(
      `Guide check OK: ${res.listedSlugs.length} pages × 2 languages (${res.manifest.sections.length} sections, ${res.screenshotsUsed.length} screenshots verified).`
    );
    process.exit(0);
  }

  let outDir = path.join(ROOT, "_site");
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) outDir = path.resolve(ROOT, args[i + 1]);
    else if (args[i].startsWith("--out=")) outDir = path.resolve(ROOT, args[i].slice("--out=".length));
  }
  const summary = buildGuide({ rootDir: ROOT, outDir, version: pkg.version || "2.27.10" });
  console.log(
    `Built User Guide → ${outDir}/docs/ (${summary.pageCount} pages × 2 languages, ${summary.sectionCount} sections, ${summary.screenshotsUsed.length} screenshots)`
  );
}
