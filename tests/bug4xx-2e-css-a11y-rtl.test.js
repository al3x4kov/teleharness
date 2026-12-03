// Track 2E (BUG-442, BUG-443, BUG-455..BUG-461, BUG-463, BUG-496):
// WCAG-контраст, тач-таргеты, мобильный автозум, RTL и PWA.
// Паттерн расчёта контраста — как в tests/contrast-tokens.test.js:
// токены разбираются из src/claude-look.css (действующая тема).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(path.join(root, f), "utf8").split("\r\n").join("\n");

const look = read("src/claude-look.css");
const app = read("src/app.css");
const views = read("src/components/views.css");
const review = read("src/components/review.css");
const rightPanel = read("src/components/right-panel.css");
const board = read("src/components/board.css");
const git = read("src/components/git/git.css");
const systemd = read("src/components/views/systemd.css");
const terminal = read("src/components/views/terminal.css");
const security = read("src/components/views/security.css");

// Тело правила с балансом скобок (устойчиво к вложенным media).
function body(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, "нет фрагмента " + JSON.stringify(head));
  const open = src.indexOf("{", at + head.length - 1);
  let depth = 0, end = open;
  for (; end < src.length; end++) {
    if (src[end] === "{") depth++;
    else if (src[end] === "}") { depth--; if (depth === 0) break; }
  }
  return src.slice(open + 1, end);
}
// Тело media-блока по его заголовку.
const media = (src, header) => body(src, header);

function vars(b) {
  const out = {};
  for (const m of b.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const THEMES = {
  dark: vars(body(look, ':root,\n:root[data-theme="dark"] {')),
  light: vars(body(look, ':root[data-theme="light"] {')),
  "light (системная)": vars(body(look, "  :root:not([data-theme]) {")),
};

// Цвет → [r, g, b, a]; #rrggbb, rgba(), color-mix(in srgb, A p%, B|transparent), var().
function color(v, t) {
  v = v.trim();
  const ref = v.match(/^var\(--([\w-]+)(?:,\s*([^)]+))?\)$/);
  if (ref) return t[ref[1]] ? color(t[ref[1]], t) : color(ref[2], t);
  if (v === "transparent") return [0, 0, 0, 0];
  if (v.startsWith("#")) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)).concat(1);
  const rgba = v.match(/^rgba?\(([^)]+)\)$/);
  if (rgba) { const n = rgba[1].split(",").map(Number); return [n[0], n[1], n[2], n[3] ?? 1]; }
  const mix = v.match(/^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:.\d+)?)%,\s*(.+)\)$/);
  if (mix) {
    const p = Number(mix[2]) / 100, a = color(mix[1], t), b = color(mix[3], t);
    const alpha = a[3] * p + b[3] * (1 - p);
    if (!alpha) return [0, 0, 0, 0];
    const ch = [0, 1, 2].map((i) => (a[i] * a[3] * p + b[i] * b[3] * (1 - p)) / alpha);
    return [...ch, alpha];
  }
  throw new Error("не разобрал цвет " + v);
}
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = (c) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
function contrast(fgExpr, bgExprs, t) {
  let bg = [255, 255, 255, 1];
  for (const e of bgExprs) bg = over(color(e, t), bg);
  const fg = over(color(fgExpr, t), bg);
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const prop = (b, name) => {
  const m = b.match(new RegExp(name + ":\\s*([^;]+);"));
  assert.ok(m, `нет свойства ${name}`);
  return m[1].trim();
};

/* == BUG-442: .btn.btn-danger:hover/:active не белеет (контраст ≥ 4.5:1 в обеих темах) == */
test("BUG-442: hover/active .btn не перекрывает .btn-danger; контраст danger-hover ≥ 4.5:1 в обеих темах", () => {
  // Общие правила .btn в app.css исключают .btn-danger (и .btn-primary).
  assert.match(app, /\.btn:not\(\.btn-danger\):not\(\.btn-primary\):hover:not\(:disabled\)/,
    "общий .btn:hover больше не бьёт .btn-danger");
  assert.match(app, /\.btn:not\(\.btn-danger\):not\(\.btn-primary\):active:not\(:disabled\)/,
    "общий .btn:active больше не бьёт .btn-danger");
  // claude-look.css: опасная кнопка держит красную заливку на hover и active.
  const dangerActive = body(look, "\n.btn-danger:active:not(:disabled),\n.btn.btn-danger:active:not(:disabled) {");
  assert.equal(prop(dangerActive, "background"), "var(--danger-press, #872320)");
  assert.equal(prop(dangerActive, "color"), "#fff");
  const hoverMedia = media(look, "@media (hover: hover) and (pointer: fine) {\n  .btn-danger:hover:not(:disabled),\n  .btn.btn-danger:hover:not(:disabled) {");
  assert.equal(prop(hoverMedia, "background"), "var(--danger-hover, #9e2a26)");
  assert.equal(prop(hoverMedia, "color"), "#fff");
  // views.css дублирует hover-оверрайд для своих .btn-danger (внутри hover-media).
  assert.match(views, /\.btn-danger:hover:not\(:disabled\),\s*\.btn\.btn-danger:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--danger-hover, #9e2a26\)[^}]*color:\s*#fff/);
  // Расчётный контраст в обеих темах: белый текст на #9e2a26 ≈ 7.5:1.
  for (const [theme, t] of Object.entries(THEMES)) {
    const cr = contrast("#ffffff", ["var(--danger-hover, #9e2a26)"], t);
    assert.ok(cr >= 4.5, `${theme}: .btn.btn-danger:hover contrast ${cr.toFixed(2)} < 4.5`);
  }
});

/* == BUG-443: независимый скролл Settings-колонок + сброс скролла панели == */
test("BUG-443: на десктопе .settings-root/.settings-pane скроллятся независимо, панель сбрасывается при смене раздела", () => {
  const split = media(views, "@media (min-width: 1180px)");
  const rootBody = body(split, "\n  .settings-root {");
  const paneBody = body(split, "\n  .settings-pane {");
  assert.match(rootBody, /overflow-y:\s*auto/, "навигация .settings-root скроллится сама");
  assert.match(rootBody, /height:\s*100%/);
  assert.match(paneBody, /overflow-y:\s*auto/, "правая панель .settings-pane скроллится сама");
  assert.match(paneBody, /height:\s*100%/);
  // SettingsView.jsx: сброс scrollTop панели при смене раздела (без F5 и без пустой панели).
  const sv = read("src/components/views/SettingsView.jsx");
  assert.match(sv, /paneRef/, "есть ref на .settings-pane");
  assert.match(sv, /class="settings-pane" ref=\{paneRef\}/);
  assert.match(sv, /paneRef\.current\?\.scrollTo\?\.\(0,\s*0\)/, "скролл панели сбрасывается на смене раздела");
});

/* == BUG-455: контраст интерактивных элементов «Компьютер» и «Терминал» == */
test("BUG-455: .sd-tab-badge и .sd-tag-stack (Dark) ≥ 4.5:1; .term-send-btn ≥ 4.5:1 в обеих темах", () => {
  const badge = body(systemd, "\n.sd-tab-badge {");
  assert.equal(prop(badge, "color"), "var(--on-danger, #fff)",
    "бейдж берёт тёмные чернила --on-danger (в Dark белый на пастельной --danger давал 2.38:1)");
  const tag = body(systemd, "\n.sd-tag-stack {");
  assert.equal(prop(tag, "color"), "var(--accent)");
  for (const [theme, t] of Object.entries(THEMES)) {
    const badgeCr = contrast("var(--on-danger, #fff)", ["var(--danger, #c62828)"], t);
    assert.ok(badgeCr >= 4.5, `${theme}: .sd-tab-badge contrast ${badgeCr.toFixed(2)} < 4.5`);
    // Тег на подложке rgba(99,102,241,0.14) поверх --surface.
    const tagCr = contrast("var(--accent)", ["var(--surface)", "rgba(99, 102, 241, 0.14)"], t);
    assert.ok(tagCr >= 4.5, `${theme}: .sd-tag-stack contrast ${tagCr.toFixed(2)} < 4.5`);
  }
  const send = body(terminal, "\n.term-send-btn {");
  assert.equal(prop(send, "background"), "#d97757");
  assert.equal(prop(send, "color"), "#1f1e1d",
    "тёмные чернила на терракоте (белый давал 3.12:1 в обеих темах)");
  for (const [theme] of Object.entries(THEMES)) {
    const cr = contrast("#1f1e1d", ["#d97757"], THEMES.dark); // терминал всегда тёмный
    assert.ok(cr >= 4.5, `${theme}: .term-send-btn contrast ${cr.toFixed(2)} < 4.5`);
  }
});

/* == BUG-456: системный WCAG AA: --text-3, инлайн-код, wt-тег, тач-таргеты Review == */
test("BUG-456: --text-3 ≥ 4.5:1 на всех поверхностях в обеих темах; Dark <code> и Light .git-br-tag.is-wt ≥ 4.5:1; Review-таргеты ≥ 44px", () => {
  for (const [theme, t] of Object.entries(THEMES)) {
    for (const surface of ["var(--bg)", "var(--surface)", "var(--input)"]) {
      const cr = contrast("var(--text-3)", [surface], t);
      assert.ok(cr >= 4.5, `${theme}: --text-3 on ${surface} contrast ${cr.toFixed(2)} < 4.5`);
    }
    // Инлайн-код чата: var(--accent) на var(--input) (Dark-аналог BUG-362).
    const codeCr = contrast("var(--accent)", ["var(--input)"], t);
    assert.ok(codeCr >= 4.5, `${theme}: inline <code> contrast ${codeCr.toFixed(2)} < 4.5`);
    // Хинт настроек 12px — var(--text-2), не --text-3.
    const hintBody = body(views, "\n.set-hint {");
    assert.equal(prop(hintBody, "color"), "var(--text-2)");
    const hintCr = contrast("var(--text-2)", ["var(--bg)"], t);
    assert.ok(hintCr >= 4.5, `${theme}: .set-hint contrast ${hintCr.toFixed(2)} < 4.5`);
  }
  // Light-тег «Ветка открыта в другом worktree» (em.git-br-tag.is-wt): --mod на белом.
  // --mod определён в git.css поверх тем claude-look — мержим токены.
  const gitTheme = { ...THEMES.light, ...vars(body(git, ':root[data-theme="light"] {')) };
  const modCr = contrast("var(--mod)", ["#ffffff"], gitTheme);
  assert.ok(modCr >= 4.5, `light: --mod contrast ${modCr.toFixed(2)} < 4.5`);
  // Тач-таргеты верификации Review ≥ 44px.
  assert.match(review, /\.rv-vfile \{[^}]*min-height:\s*44px/, ".rv-vfile ≥ 44px");
  assert.match(review, /\.rv-vfind-actions \.rv-link \{ min-height:\s*44px/, ".rv-link ≥ 44px");
  assert.match(review, /\.rv-vraw summary \{ min-height:\s*44px/, ".rv-vraw summary ≥ 44px");
});

/* == BUG-457: планшет 1024×768 — сплит настроек начинается с 1180px == */
test("BUG-457: сплит Settings включается с 1180px (не 1024px); в узкой полосе 1180–1359 CLI-сетки 2 колонки и вкладки переносятся", () => {
  const split = media(views, "@media (min-width: 1180px)");
  assert.match(split, /\.settings-cols\s*\{[^}]*grid-template-columns:\s*minmax\(320px, 380px\) minmax\(0, 1fr\)/,
    "двухколоночный макет (без третьей колонки) только от 1180px");
  // Ни один media-блок не включает .settings-cols на 1024–1179px.
  const early = views.match(/@media \(min-width: 1024px\)(?: and \(max-width: \d+px\))?\s*\{[\s\S]*?\n\}/g) || [];
  for (const m of early) assert.doesNotMatch(m, /\.settings-cols\s*\{/, "нет сплита до 1180px");
  const band = media(views, "@media (min-width: 1180px) and (max-width: 1359px)");
  assert.match(band, /\.mcpc-cli-grid\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/, "CLI-переключатели в 2 колонки");
  assert.match(band, /\.cost-tabs\s*\{[^}]*flex-wrap:\s*wrap/, "вкладки Costs переносятся");
});

/* == BUG-458: терминал — кнопки не сжимаются на 320px, тач-таргеты ≥ 36px == */
test("BUG-458: .term-btn не сжимается; на pointer: coarse .term-tab-close и .term-tab ≥ 36×36px", () => {
  const btn = body(terminal, "\n.term-btn {");
  assert.match(btn, /flex-shrink:\s*0/, "«+ Новая»/«+ В проекте…» не сжимаются ниже ширины текста");
  const coarse = media(terminal, "@media (pointer: coarse)");
  const closeBody = body(coarse, "\n  .term-tab-close {");
  assert.equal(prop(closeBody, "width"), "36px");
  assert.equal(prop(closeBody, "height"), "36px");
  assert.match(coarse, /\.term-tab\s*\{[^}]*min-height:\s*36px/, "вкладка ≥ 36px высотой на таче");
  assert.match(coarse, /\.term-tab-btn\s*\{[^}]*min-height:\s*36px/);
});

/* == BUG-459: WebKit/Safari — пути без сырого direction: rtl == */
test("BUG-459: .fn-sub и .rv-path используют безопасный LTR-ellipsis вместо direction: rtl", () => {
  const fnSub = body(git, "\n.fn-sub {");
  assert.ok(!/direction:\s*rtl/.test(fnSub), ".fn-sub не должен использовать direction: rtl");
  assert.match(fnSub, /direction:\s*ltr/);
  assert.match(fnSub, /text-overflow:\s*ellipsis/);
  const rvPath = body(review, "\n.rv-path {");
  assert.ok(!/direction:\s*rtl/.test(rvPath), ".rv-path не должен использовать direction: rtl");
  assert.match(rvPath, /direction:\s*ltr/);
  assert.match(rvPath, /text-overflow:\s*ellipsis/);
});

/* == BUG-460: мобильные поля Terminal/Security/Board ≥ 16px (без автозума iOS) == */
test("BUG-460: .term-input/.sec-*/.bd-select на мобильных (≤767px) имеют font-size 16px", () => {
  const termMobile = media(terminal, "@media (max-width: 767px)");
  assert.match(termMobile, /\.term-input\s*\{[^}]*font-size:\s*16px/);
  const secMobile = media(security, "@media (max-width: 767px)");
  for (const sel of [".sec-input", ".sec-select", ".sec-textarea"]) {
    assert.match(secMobile, new RegExp(sel.replace(/\./g, "\\.") + "[^}]*font-size:\\s*16px"), `${sel} ≥ 16px`);
  }
  const bdMobile = media(board, "@media (max-width: 767px)");
  assert.match(bdMobile, /\.bd-select\s*\{[^}]*font-size:\s*16px/);
});

/* == BUG-461: .model-pills переносятся с читаемым min-width (390/320 и 1024+панель) == */
test("BUG-461: .model-pills переносятся (flex-wrap: wrap) на ≤480px и на 1024–1279px с правой панелью", () => {
  const narrow = media(views, "@media (max-width: 480px)");
  assert.match(narrow, /\.model-pills\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(narrow, /\.model-pill\.is-model\s*\{[^}]*min-width:\s*120px/);
  assert.match(narrow, /\.model-pill\.is-agent\s*\{[^}]*min-width:\s*112px/);
  const tablet = media(views, "@media (min-width: 1024px) and (max-width: 1279px)");
  assert.match(tablet, /\.shell\.has-right-panel \.model-pills\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(tablet, /\.shell\.has-right-panel \.model-pill\.is-model\s*\{[^}]*min-width:\s*120px/);
});

/* == BUG-463: RTL — зеркала, логическое выравнивание, BiDi-изоляция, ar.json == */
test("BUG-463: RTL — мёртвых селекторов нет, двойного зеркала в ar.json нет, text-align логический, .right-panel зеркалится, пути/диффы изолированы", () => {
  // 1) Мёртвые RTL-селекторы удалены (с защитой от подстрок вроде .set-chevron).
  for (const dead of ["set-chev", "settings-back", "settings-fwd", "back-btn", "drawer-panel"]) {
    assert.ok(!new RegExp(`\\.${dead}(?![\\w-])`).test(app), `мёртвый селектор .${dead} должен быть удалён из app.css`);
  }
  // 2) Зеркальные селекторы ссылаются на существующие классы.
  for (const real of ["html[dir=\"rtl\"] .set-chevron", "html[dir=\"rtl\"] .set-crumb-sep", "html[dir=\"rtl\"] .t-back", "html[dir=\"rtl\"] .chev"]) {
    assert.ok(app.includes(real), `в app.css нет зеркала ${real}`);
  }
  assert.ok(read("src/components/views.css").includes(".set-chevron"), "класс .set-chevron существует");
  assert.ok(read("src/components/views/SettingsView.jsx").includes("set-crumb-sep"), "класс .set-crumb-sep существует");
  assert.ok(read("src/components/views/TemporalView.jsx").includes("t-back"), "класс .t-back существует");
  // 3) Пути/диффы/статы изолированы LTR в RTL-режиме.
  const iso = body(app, 'html[dir="rtl"] .rv-file-stat,');
  assert.match(iso, /direction:\s*ltr/);
  assert.match(iso, /unicode-bidi:\s*isolate/);
  assert.match(app, /html\[dir="rtl"\] \.fn-sub:not\(\.is-label\)/);
  // 4) Логическое выравнивание вместо физического left.
  const bdMenu = body(board, "\n.bd-menu a, .bd-menu button {");
  assert.ok(!/text-align:\s*left/.test(bdMenu), ".bd-menu не должен форсировать text-align: left");
  assert.match(bdMenu, /text-align:\s*start/);
  const rvFile = body(review, "\n.rv-file {");
  assert.ok(!/text-align:\s*left/.test(rvFile), ".rv-file не должен форсировать text-align: left");
  assert.match(rvFile, /text-align:\s*start/);
  const settingsH1 = body(views, "\n  .settings-section-title-h {");
  assert.match(settingsH1, /text-align:\s*start/, "заголовок Settings выровнен по inline-start");
  // 5) Десктопная .right-panel зеркалится в RTL и сохраняет отступ под правый nav.drawer (var(--drawer-w)).
  const rpRtl = body(rightPanel, 'html[dir="rtl"] .right-panel {');
  assert.match(rpRtl, /left:\s*0/);
  const rpShellRtl = body(rightPanel, 'html[dir="rtl"] .shell.has-right-panel {');
  assert.match(rpShellRtl, /padding-left:\s*var\(--right-panel-w\)/);
  assert.match(rpShellRtl, /padding-right:\s*var\(--drawer-w\)/, "в RTL правый отступ под nav.drawer не должен обнуляться");
  // 5b) POSIX-пути монтирования (.host-label) и команды DevServices (.dsv-sub) изолированы LTR в RTL.
  const sv = read("src/components/views/SettingsView.jsx");
  assert.match(sv, /dir=\{r\.ltr \? "ltr" : undefined\}/, "диски в ComputerSection помечаются dir='ltr'");
  const hostLtr = body(views, '\n.host-label[dir="ltr"] {');
  assert.match(hostLtr, /direction:\s*ltr/);
  assert.match(hostLtr, /unicode-bidi:\s*isolate/);
  const dsvCss = read("src/components/dev-services.css");
  const dsvSub = body(dsvCss, "\n.dsv-sub {");
  assert.match(dsvSub, /direction:\s*ltr/);
  assert.match(dsvSub, /unicode-bidi:\s*isolate/);
  // 6) ar.json: U+2039 заменён на U+203A (BiDi отзеркалит его влево, вперёд по RTL).
  const ar = JSON.parse(read("public/locales/ar.json"));
  for (const k of ["costs.overview.moreNoData", "costs.chat.allCosts", "review.nextFile"]) {
    assert.ok(!ar[k].includes("\u2039"), `${k} не должен содержать U+2039 (двойное зеркалирование)`);
    assert.ok(ar[k].includes("\u203a"), `${k} должен указывать вперёд по RTL (U+203A)`);
  }
  for (const [k, v] of Object.entries(ar)) {
    if (typeof v === "string") assert.ok(!v.includes("\u2039"), `${k}: остался U+2039`);
  }
});

/* == BUG-496: PWA — PNG apple-touch-icon 180×180 и meta статус-бара == */
test("BUG-496: index.html подключает PNG apple-touch-icon 180×180 и status-bar-style; файл — валидный PNG 180×180", () => {
  const html = read("public/index.html");
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="[^"]*apple-touch-icon\.png"/);
  assert.match(html, /<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"\s*\/?>/);
  const p = path.join(root, "public/apple-touch-icon.png");
  assert.ok(existsSync(p), "public/apple-touch-icon.png существует");
  const data = readFileSync(p);
  assert.ok(data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "PNG-сигнатура");
  // IHDR: 180×180, 8 бит, RGBA.
  assert.equal(data.readUInt32BE(16), 180, "ширина 180");
  assert.equal(data.readUInt32BE(20), 180, "высота 180");
  assert.equal(data[24], 8, "bit depth 8");
  assert.equal(data[25], 6, "color type RGBA");
  // CRC чанков и распаковка IDAT.
  let off = 8, idat = [];
  while (off < data.length) {
    const len = data.readUInt32BE(off);
    const type = data.subarray(off + 4, off + 8).toString("ascii");
    const bodyBuf = data.subarray(off + 8, off + 8 + len);
    let c = 0xffffffff;
    for (const byte of data.subarray(off + 4, off + 8 + len)) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      c >>>= 0;
    }
    const crc = ((c ^ 0xffffffff) >>> 0) >>> 0;
    assert.equal(crc, data.readUInt32BE(off + 8 + len), `CRC чанка ${type}`);
    if (type === "IDAT") idat.push(bodyBuf);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, 180 * (180 * 4 + 1), "сырые данные декодируются полностью");
  // Брендовый цвет присутствует в палитре иконки (терракота #d97757).
  let hasBrand = false;
  for (let i = 1; i < raw.length - 3; i += 4) {
    if (raw[i] === 217 && raw[i + 1] === 119 && raw[i + 2] === 87 && raw[i + 3] === 255) { hasBrand = true; break; }
  }
  assert.ok(hasBrand, "в иконке есть брендовый #d97757");
});
