// Regression tests for BUG-351 (dark theme primary button & badge contrast)
// and BUG-362 (light theme inline code, attention link, ACP ok badge contrast & MCP status font size).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

function parseHex(hex) {
  const s = hex.trim().replace(/^#/, "");
  const full = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function mixRgb(a, b, pctA) {
  const t = pctA / 100;
  return [
    Math.round(a[0] * t + b[0] * (1 - t)),
    Math.round(a[1] * t + b[1] * (1 - t)),
    Math.round(a[2] * t + b[2] * (1 - t)),
  ];
}

function relLuminance([r, g, b]) {
  const f = (c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(rgb1, rgb2) {
  const l1 = relLuminance(rgb1);
  const l2 = relLuminance(rgb2);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function extractBlock(css, marker) {
  const idx = css.indexOf(marker);
  assert.ok(idx >= 0, `CSS block not found: ${marker}`);
  const start = css.indexOf("{", idx);
  let depth = 0;
  for (let i = start; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(start + 1, i);
    }
  }
  throw new Error(`Unclosed block: ${marker}`);
}

function readVars(block) {
  const vars = {};
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

const claudeLook = fs.readFileSync("src/claude-look.css", "utf8");
const darkVars = readVars(extractBlock(claudeLook, ':root[data-theme="dark"]'));
const lightVars = readVars(extractBlock(claudeLook, ':root[data-theme="light"]'));

test("BUG-351: dark theme --on-accent and semantic badges meet WCAG AA (>= 4.5:1)", () => {
  const accent = parseHex(darkVars["--accent"]);
  const onAccent = parseHex(darkVars["--on-accent"]);
  const ratio = contrast(onAccent, accent);
  assert.ok(ratio >= 4.5, `dark --on-accent (${darkVars["--on-accent"]}) on --accent (${darkVars["--accent"]}) = ${ratio.toFixed(2)}:1 < 4.5:1`);

  // Semantic aliases must exist so security/systemd/terminal badges do not fall back to light-theme colors
  assert.ok(darkVars["--ok"], "dark theme must define --ok alias");
  assert.ok(darkVars["--warn"], "dark theme must define --warn alias");
  assert.ok(darkVars["--danger"], "dark theme must define --danger alias");

  // No primary accent buttons using hardcoded #fff text on var(--accent)
  for (const file of ["src/components/views/systemd.css", "src/components/views/terminal.css"]) {
    const css = fs.readFileSync(file, "utf8");
    assert.ok(!/background:\s*var\(--accent\)[^}]*color:\s*#fff/s.test(css), `${file} must use var(--on-accent) instead of #fff on var(--accent)`);
  }
});

test("BUG-362: light theme inline code, attention link, and ACP ok badge meet WCAG AA (>= 4.5:1) and MCP status >= 12.5px", () => {
  const accent = parseHex(lightVars["--accent"]);
  const inputBg = parseHex(lightVars["--input"]);
  const surface = parseHex(lightVars["--surface"]);
  const warning = parseHex(lightVars["--warning"]);
  const success = parseHex(lightVars["--success"]);

  // Inline code: --accent on --input
  const codeRatio = contrast(accent, inputBg);
  assert.ok(codeRatio >= 4.5, `light inline code (--accent on --input) = ${codeRatio.toFixed(2)}:1 < 4.5:1`);

  // Attention strip link: --accent on 10% warning tinted surface
  const stripBg = mixRgb(warning, surface, 10);
  const stripRatio = contrast(accent, stripBg);
  assert.ok(stripRatio >= 4.5, `light .bd-strip-go (--accent on strip bg) = ${stripRatio.toFixed(2)}:1 < 4.5:1`);

  // ACP ok badge: --success on 12% success tinted surface
  const acpOkBg = mixRgb(success, surface, 12);
  const acpOkRatio = contrast(success, acpOkBg);
  assert.ok(acpOkRatio >= 4.5, `light .acp-pill.is-ok (--success on 12% tint) = ${acpOkRatio.toFixed(2)}:1 < 4.5:1`);

  // RightPanel MCP status word font-size >= 12.5px
  const rpCss = fs.readFileSync("src/components/right-panel.css", "utf8");
  const m = rpCss.match(/\.rp-mcp\s+\.rp-word\s*\{[^}]*font-size:\s*([\d.]+)px/s);
  assert.ok(m, ".rp-mcp .rp-word font-size rule must exist");
  assert.ok(Number(m[1]) >= 12.5, `.rp-mcp .rp-word font-size is ${m[1]}px, expected >= 12.5px`);
});
