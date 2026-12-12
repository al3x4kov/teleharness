# Teleharness User Guide

This directory is the single source of truth for the Teleharness User Guide. It is written for both **people using Teleharness** and **AI agents** answering questions about what Teleharness can do and where each control lives. Contributor and architecture notes stay in [`docs/*.md`](../architecture.md).

One source per page and language — `docs/guide/<lang>/<slug>.md` — compiles into:

| Output (in `_site/`) | Reader |
| --- | --- |
| `/docs/`, `/docs/<slug>/`, `/ru/docs/`, `/ru/docs/<slug>/` | Humans on GitHub Pages |
| `/docs/<slug>.md`, `/ru/docs/<slug>.md`, `/llms.txt`, `/llms-full.txt`, `/ru/llms.txt` | AI agents and crawlers on the web |
| `/docs/index.json`, `/ru/docs/index.json` | Client-side search and programmatic / MCP integrations |
| `/sitemap.xml` | Search engines (with EN/RU `hreflang` alternates) |

## Commands

```bash
# Validate manifest, frontmatter, {{ui:...}} keys, screenshots, links, and RU freshness
node scripts/build-guide.mjs --check

# Stamp Russian pages with the SHA-256 of their current English source
node scripts/build-guide.mjs --stamp
node scripts/build-guide.mjs --stamp mcp-control-plane

# Build the complete GitHub Pages bundle (landing + live demo + user guide + llms.txt)
npm run build
node scripts/build-pages.mjs --out _site
```

## Structure and Frontmatter

Every page must be listed in [`sections.json`](sections.json) and have mirrored files in `docs/guide/en/<slug>.md` and `docs/guide/ru/<slug>.md`.

```yaml
---
title: Manage MCP servers and token budgets
nav: MCP Control Plane
summary: Inspect MCP servers across Claude Code, Codex, OpenCode, and ACP, spot drift, and tune the token budget threshold.
who: Viewing works for signed-in users; syncing configs, applying profiles, and editing the token budget threshold require admin access.
where: ["{{ui:common.settings > settings.section.mcp}} | #/settings/mcp"]
keywords: [mcp, token budget, drift, profiles, rollback, threshold]
related: [skills-and-right-panel, security-and-firewall]
---
```

Allowed frontmatter keys:

- `title` (required): task-oriented page title.
- `nav` (required): short 2–3 word label for the sidebar navigation.
- `summary` (required): one-sentence description used on the index page, in search results, and in `llms.txt`.
- `who` (optional): who can view or change the feature (admin vs non-admin tenant).
- `where` (optional): array of `"<UI path> | <hash route>"` items.
- `keywords` (optional): extra search terms for `index.json`.
- `related` (optional): slugs of related guide pages.
- `source` (required in `ru/*.md`): 12-char SHA-256 of the corresponding English page, written by `--stamp`.

## UI Labels (`{{ui:...}}`) and Screenshots

- Reference real interface labels from `src/lib/i18n/locales/{en,ru}.json` using `{{ui:key}}` or paths `{{ui:common.settings > settings.section.mcp}}`.
- Literal keys or symbols that are not in the i18n catalog use quotes: `{{ui:"⋯"}}` or `{{ui:"Esc"}}`.
- `--check` fails if any referenced key is removed, renamed, or contains `{parameters}`.
- Embed real screenshots on their own line as `![Caption](screenshot:desktop-light-mcp)`. `--check` verifies both `docs/screenshots/<name>.png` and `docs/screenshots/ru/<name>.png` exist, and `build-pages.mjs` copies them automatically.

## Style and Maintenance

- Do not use `#` headings in the body — the `<h1>` comes from frontmatter `title`. Use `##` and `###`.
- Use GitHub callouts sparingly: `> [!TIP]`, `> [!NOTE]`, `> [!IMPORTANT]`, `> [!WARNING]`.
- Keep tone plain, direct, second-person, present tense. Document what Teleharness actually ships today.
- Whenever a user-visible feature, route, default, or control changes, update the matching EN and RU pages and run `node scripts/build-guide.mjs --stamp && node scripts/build-guide.mjs --check`.
