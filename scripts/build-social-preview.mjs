#!/usr/bin/env node
// Generates evergreen (version-free) EN and RU social-preview banners (1280x640)
// for README.md, README.ru.md, GitHub Pages og:image, and GitHub Social Preview.
// Policy: NEVER render release version numbers on banners so previews never go stale.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadChromium() {
  try {
    return (await import("playwright")).chromium;
  } catch {
    if (process.env.PLAYWRIGHT_CORE_PATH && existsSync(process.env.PLAYWRIGHT_CORE_PATH)) {
      return (await import(pathToFileURL(process.env.PLAYWRIGHT_CORE_PATH).href)).chromium;
    }
    throw new Error("Playwright not found (install playwright or set PLAYWRIGHT_CORE_PATH)");
  }
}

function findChrome() {
  const dirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), ".cache", "ms-playwright"),
  ].filter(Boolean);
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir).filter((e) => e.startsWith("chromium-")).sort().reverse()) {
      for (const rel of ["chrome-linux/chrome", "chrome-linux64/chrome"]) {
        const candidate = path.join(dir, entry, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

function toDataUri(absPath, mime) {
  return `data:${mime};base64,${readFileSync(absPath).toString("base64")}`;
}

const iconSvgUri = toDataUri(path.join(ROOT, "public/icons/icon.svg"), "image/svg+xml");

const VARIANTS = [
  {
    lang: "en",
    out: path.join(ROOT, "docs/screenshots/social-preview.png"),
    title: "One web control room<br>for AI coding agents",
    subtitle:
      "Claude Code, Codex, Gemini (ACP) &amp; opencode on your subscriptions &mdash; Multi-Repo Coding Workspaces, 11 Languages (+RTL), Skill &amp; MCP Firewall, Adversarial Verify &amp; Temporal pipelines.",
    backTitle: "teleharness &middot; #/settings/security &middot; Skill &amp; MCP Firewall",
    frontTitle: "teleharness &middot; Claude Code &middot; OpenSpec &middot; MCP &middot; Plan",
    backImg: path.join(ROOT, "docs/screenshots/desktop-light-firewall.png"),
    frontImg: path.join(ROOT, "docs/screenshots/desktop-dark-claude.png"),
    phoneImg: path.join(ROOT, "docs/screenshots/phone-light-board.png"),
    chips: [
      { text: "Claude Code", cls: "chip-claude" },
      { text: "Codex", cls: "chip-codex" },
      { text: "Gemini &middot; Copilot (ACP)", cls: "chip-acp" },
      { text: "opencode", cls: "chip-oc" },
      { text: "Coding Workspaces", cls: "chip-muted" },
      { text: "11 Languages + RTL", cls: "chip-muted" },
      { text: "Skill &amp; MCP Firewall", cls: "chip-muted" },
      { text: "Adversarial Verify", cls: "chip-muted" },
      { text: "Web PTY &amp; Temporal", cls: "chip-muted" },
      { text: "MIT &middot; Zero Telemetry", cls: "chip-muted" },
    ],
  },
  {
    lang: "ru",
    out: path.join(ROOT, "docs/screenshots/ru/social-preview.png"),
    title: "Единый веб-пульт<br>для CLI-агентов кода",
    subtitle:
      "Claude Code, Codex, Gemini (ACP) и opencode на ваших подписках &mdash; Мульти-репо рабочие пространства, 11 языков (+RTL), фаервол навыков и MCP, кросс-модельная проверка и пайпы Temporal.",
    backTitle: "teleharness &middot; #/settings/security &middot; Фаервол навыков и MCP",
    frontTitle: "teleharness &middot; Claude Code &middot; OpenSpec &middot; MCP &middot; Plan",
    backImg: path.join(ROOT, "docs/screenshots/ru/desktop-light-firewall.png"),
    frontImg: path.join(ROOT, "docs/screenshots/ru/desktop-dark-claude.png"),
    phoneImg: path.join(ROOT, "docs/screenshots/ru/phone-light-board.png"),
    chips: [
      { text: "Claude Code", cls: "chip-claude" },
      { text: "Codex", cls: "chip-codex" },
      { text: "Gemini &middot; Copilot (ACP)", cls: "chip-acp" },
      { text: "opencode", cls: "chip-oc" },
      { text: "Мульти-репо проекты", cls: "chip-muted" },
      { text: "11 языков + RTL", cls: "chip-muted" },
      { text: "Фаервол навыков и MCP", cls: "chip-muted" },
      { text: "Кросс-проверка", cls: "chip-muted" },
      { text: "Web PTY и Temporal", cls: "chip-muted" },
      { text: "MIT &middot; 0 телеметрии", cls: "chip-muted" },
    ],
  },
];

function renderHtml(v) {
  const backUri = toDataUri(v.backImg, "image/png");
  const frontUri = toDataUri(v.frontImg, "image/png");
  const phoneUri = toDataUri(v.phoneImg, "image/png");
  const chipsHtml = v.chips.map((c) => `<span class="chip ${c.cls}">${c.text}</span>`).join("");

  return `<!doctype html>
<html lang="${v.lang}">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 640px;
    overflow: hidden;
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background:
      radial-gradient(680px 440px at 14% 20%, rgba(124, 131, 255, 0.24), transparent 72%),
      radial-gradient(560px 420px at 82% 80%, rgba(79, 70, 229, 0.22), transparent 70%),
      linear-gradient(135deg, #10152b 0%, #131b36 52%, #181a32 100%);
    color: #f8fafc;
    position: relative;
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(255,255,255,0.032) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255,255,255,0.032) 1px, transparent 1px);
    background-size: 36px 36px;
    pointer-events: none;
  }
  .left {
    position: absolute;
    left: 52px;
    top: 128px;
    width: 506px;
    z-index: 3;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 14px;
    margin-bottom: 24px;
  }
  .brand-icon {
    width: 46px;
    height: 46px;
    border-radius: 13px;
    box-shadow: 0 10px 26px rgba(124, 131, 255, 0.28), 0 0 0 1px rgba(165, 180, 252, 0.28);
  }
  .brand-name {
    font-size: 27px;
    font-weight: 750;
    letter-spacing: -0.02em;
    color: #f8fafc;
  }
  h1 {
    font-size: 46px;
    line-height: 1.09;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #ffffff;
    margin-bottom: 20px;
  }
  .subtitle {
    font-size: 16.5px;
    line-height: 1.52;
    color: rgba(203, 213, 225, 0.88);
    margin-bottom: 26px;
    max-width: 478px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 9px 10px;
    max-width: 496px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    padding: 6px 13px;
    border-radius: 999px;
    font-size: 13.5px;
    font-weight: 600;
    letter-spacing: -0.005em;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(30, 41, 59, 0.56);
    color: #e2e8f0;
  }
  .chip-claude { background: rgba(180, 83, 9, 0.26); border-color: rgba(245, 158, 11, 0.48); color: #fcd34d; }
  .chip-codex  { background: rgba(13, 148, 136, 0.24); border-color: rgba(45, 212, 191, 0.44); color: #99f6e4; }
  .chip-acp    { background: rgba(37, 99, 235, 0.26); border-color: rgba(96, 165, 250, 0.45); color: #bfdbfe; }
  .chip-oc     { background: rgba(99, 102, 241, 0.26); border-color: rgba(165, 180, 252, 0.45); color: #c7d2fe; }
  .chip-muted  { background: rgba(30, 41, 66, 0.62); border-color: rgba(148, 163, 184, 0.26); color: #cbd5e1; }

  .win {
    position: absolute;
    border-radius: 14px;
    overflow: hidden;
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.12);
  }
  .win-bar {
    height: 30px;
    display: flex;
    align-items: center;
    padding: 0 12px;
    gap: 6px;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .dot { width: 9px; height: 9px; border-radius: 50%; flex: none; }
  .dot-r { background: #ff5f57; }
  .dot-y { background: #febc2e; }
  .dot-g { background: #28c840; }
  .win-title { margin-left: 8px; opacity: 0.86; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .win-back {
    top: 34px;
    right: 76px;
    width: 598px;
    height: 368px;
    background: #f8f7f4;
    z-index: 2;
  }
  .win-back .win-bar {
    background: #eceae4;
    color: #334155;
    border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  }
  .win-back img {
    width: 100%;
    height: calc(100% - 30px);
    object-fit: cover;
    object-position: top left;
    display: block;
  }

  .win-front {
    top: 148px;
    right: 92px;
    width: 606px;
    height: 410px;
    background: #171717;
    z-index: 4;
  }
  .win-front .win-bar {
    background: #1f1f23;
    color: #cbd5e1;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  }
  .win-front img {
    width: 100%;
    height: calc(100% - 30px);
    object-fit: cover;
    object-position: top left;
    display: block;
  }

  .phone {
    position: absolute;
    right: 36px;
    bottom: 22px;
    width: 178px;
    height: 372px;
    border-radius: 28px;
    background: #0f1117;
    padding: 7px;
    box-shadow: 0 28px 60px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(255, 255, 255, 0.18);
    z-index: 6;
  }
  .phone-screen {
    width: 100%;
    height: 100%;
    border-radius: 21px;
    overflow: hidden;
    background: #faf9f5;
    display: flex;
    flex-direction: column;
  }
  .phone-status {
    height: 18px;
    flex: none;
    background: #faf9f5;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .phone-notch {
    width: 50px;
    height: 10px;
    border-radius: 999px;
    background: #0f1117;
  }
  .phone img {
    width: 100%;
    height: calc(100% - 18px);
    object-fit: cover;
    object-position: top center;
    display: block;
  }
</style>
</head>
<body>
  <div class="grid"></div>
  <section class="left">
    <div class="brand">
      <img class="brand-icon" src="${iconSvgUri}" alt="Teleharness icon">
      <span class="brand-name">Teleharness</span>
    </div>
    <h1>${v.title}</h1>
    <p class="subtitle">${v.subtitle}</p>
    <div class="chips">${chipsHtml}</div>
  </section>

  <div class="win win-back">
    <div class="win-bar">
      <span class="dot dot-r"></span><span class="dot dot-y"></span><span class="dot dot-g"></span>
      <span class="win-title">${v.backTitle}</span>
    </div>
    <img src="${backUri}" alt="OpenSpec Workbench">
  </div>

  <div class="win win-front">
    <div class="win-bar">
      <span class="dot dot-r"></span><span class="dot dot-y"></span><span class="dot dot-g"></span>
      <span class="win-title">${v.frontTitle}</span>
    </div>
    <img src="${frontUri}" alt="Teleharness Multi-CLI Chat">
  </div>

  <div class="phone">
    <div class="phone-screen">
      <div class="phone-status"><div class="phone-notch"></div></div>
      <img src="${phoneUri}" alt="Teleharness Mobile PWA">
    </div>
  </div>
</body>
</html>`;
}

const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
  for (const v of VARIANTS) {
    await page.setContent(renderHtml(v), { waitUntil: "load" });
    await page.screenshot({ path: v.out, type: "png" });
    const bytes = readFileSync(v.out);
    console.log(`wrote ${path.relative(ROOT, v.out)} (${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}, ${bytes.length} bytes)`);
  }
} finally {
  await browser.close();
}
