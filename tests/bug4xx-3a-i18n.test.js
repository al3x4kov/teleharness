// Волна 3A (BUG-462/BUG-477/BUG-496): серверные строки не уезжают в UI как есть —
// либо заменены на нейтральные EN/структурные, либо accompany ключом словаря
// (labelKey / detailCode / reasonCode / finding code), по которому клиент
// локализует сам. Плюс: ledger не пишет локализованный note, «Домашняя папка» и
// безымянные чаты приходят с флагами, voice-текст следует языку UI, noscript — EN.
// Run: node --test tests/bug4xx-3a-i18n.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import en from "../src/lib/i18n/en.js";
import { eventFace } from "../lib/github/dispatch.js";
import { disambiguateProjects } from "../lib/workspace-registry.js";
import { summaryOf } from "../lib/review.js";
import { CostLedger } from "../lib/cost/ledger.js";
import { PROBE_CATALOG } from "../lib/security/selftest.js";
import { lang as uiLang } from "../src/lib/i18n.js";
import { voiceHint, voiceMark, VOICE_HINT, VOICE_MARK_RU, VOICE_MARK_EN } from "../src/lib/voice-text.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CYR = /[А-Яа-яЁё]/;
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

// ---- BUG-462: eventFace — нейтральные EN-рефы без кириллицы ------------------

test("BUG-462 github dispatch eventFace: neutral EN refs, no Cyrillic in any ref", () => {
  assert.equal(eventFace(null).ref, "event");

  const pr = eventFace({ kind: "pr_opened", repo: "acme/app", number: 7, url: "https://github.com/acme/app/commit/x" });
  assert.equal(pr.ref, "acme/app#7 · new PR");
  assert.equal(pr.url, "https://github.com/acme/app/commit/x", "pr_opened keeps the original url");

  const issue = eventFace({ kind: "issue_opened", repo: "acme/app", number: 9, url: "https://github.com/acme/app/issue/x" });
  assert.equal(issue.ref, "acme/app#9 · new issue");

  const labeled = eventFace({ kind: "issue_labeled", repo: "acme/app", number: 12, label: "bug" });
  assert.equal(labeled.ref, "acme/app#12 · label bug");

  const command = eventFace({ kind: "comment_command", repo: "acme/app", number: 13, command: "fix" });
  assert.equal(command.ref, "acme/app#13 · /fix");

  const ci = eventFace({ kind: "ci_failed", repo: "acme/app", branch: "main", workflow: "CI" });
  assert.match(ci.ref, /acme\/app · main · CI «CI»/);

  for (const face of [pr, issue, labeled, command, ci]) {
    assert.equal(CYR.test(face.ref), false, `Cyrillic in eventFace ref: ${face.ref}`);
  }
});

// ---- BUG-462: findings сканера → firewall.finding.<code> в словаре ----------

test("BUG-462 scanner findings carry code (default ruleId) and every code has a firewall.finding.* key", () => {
  const src = read("lib/security/skill-mcp-scanner.js");
  const ruleIds = [...new Set([...src.matchAll(/ruleId:\s*"([a-z0-9-]+)"/g)].map((m) => m[1]))];
  assert.ok(ruleIds.length >= 15, `unexpectedly few ruleIds in scanner: ${ruleIds.length}`);

  const missing = ruleIds.filter((id) => !(`firewall.finding.${id}` in en));
  assert.deepEqual(missing, [], `ruleIds without firewall.finding.<id> in en.js: ${missing.join(", ")}`);

  // отдельный код для аргументного варианта (сообщение без плейсхолдера)
  assert.ok(/code:\s*"mcp-insecure-tls-arg"/.test(src), "scanner must emit dedicated -arg finding code");
  assert.ok("firewall.finding.mcp-insecure-tls-arg" in en, "firewall.finding.mcp-insecure-tls-arg missing in en.js");
  assert.ok(!CYR.test(en["firewall.finding.mcp-insecure-tls-arg"]), "EN finding text must not contain Cyrillic");

  // makeFinding проставляет code || ruleId
  assert.ok(/code:\s*code\s*\|\|\s*ruleId/.test(src), "makeFinding must default code to ruleId");

  // клиент локализует по code с фолбэком на серверный message
  const panel = read("src/components/settings/FirewallPanel.jsx");
  assert.match(panel, /msgKey = `firewall\.finding\.\$\{f\.code \|\| f\.ruleId\}`/);
  assert.match(panel, /hasKey\(msgKey\)/);
});

// ---- BUG-462: selftest — labelKey у проб, detailCode у результатов ----------

test("BUG-462 selftest probes carry labelKey and detail codes backed by en.js", () => {
  assert.ok(PROBE_CATALOG.length >= 10, `unexpectedly few probes: ${PROBE_CATALOG.length}`);
  const badLabels = PROBE_CATALOG.filter((p) => p.labelKey !== `sec.selftest.probe.${p.id}` || !(p.labelKey in en));
  assert.deepEqual(badLabels.map((p) => p.id), [], "probes must carry sec.selftest.probe.<id> labelKey present in en.js");

  const src = read("lib/security/selftest.js");
  assert.match(src, /detailCode = null, detailParams = null/, "record() must accept detailCode/detailParams");

  // 5-й аргумент record() — detailCode (все вызовы однострочные); сплит аргументов
  // с учётом вложенности скобок и кавычек.
  const splitArgs = (line) => {
    const open = line.indexOf("record(") + "record(".length;
    const args = [];
    let cur = "";
    let depth = 1;
    let inStr = null;
    for (let i = open; i < line.length; i++) {
      const ch = line[i];
      if (inStr) {
        if (ch === "\\") { cur += ch + (line[i + 1] ?? ""); i++; continue; }
        if (ch === inStr) inStr = null;
        cur += ch;
      } else if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; cur += ch; }
      else if (ch === "(" || ch === "{" || ch === "[") { depth++; cur += ch; }
      else if (ch === ")" || ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) { args.push(cur); break; }
        cur += ch;
      }
      else if (ch === "," && depth === 1) { args.push(cur); cur = ""; }
      else cur += ch;
    }
    return args;
  };

  const codes = new Set();
  for (const line of src.split("\n")) {
    if (!line.includes("record(")) continue;
    const args = splitArgs(line);
    if (args.length < 5) continue;
    // 5-й аргумент — detailCode, часто тернарный ("ok" : "fail"); берём все литералы
    for (const lit of args[4].matchAll(/["'`]([A-Za-z]\w*)["'`]/g)) codes.add(lit[1]);
  }
  assert.ok(codes.size >= 15, `expected >=15 detail codes in selftest, got ${codes.size}: ${[...codes].join(", ")}`);
  const missing = [...codes].filter((c) => !(`sec.selftest.detail.${c}` in en));
  assert.deepEqual(missing, [], `detail codes without sec.selftest.detail.<code> in en.js: ${missing.join(", ")}`);

  // клиент локализует probe и detail по ключам с фолбэком
  const section = read("src/components/views/SecuritySection.jsx");
  assert.match(section, /hasKey\(p\.labelKey\)/);
  assert.match(section, /sec\.selftest\.detail\.\$\{p\.detailCode\}/);
});

// ---- BUG-462: журнал — reasonCode рядом с reason, ключи sec.j.* в словаре ----

test("BUG-462 journal entries carry reasonCode and every code has a sec.j.* key in en.js", () => {
  const codes = new Set();
  for (const rel of ["lib/security/skill-mcp-firewall.js", "routes/security.js"]) {
    const src = read(rel);
    for (const raw of src.split("\n")) {
      const line = raw.split("//")[0];
      if (!line.includes("reasonCode")) continue;
      for (const m of line.matchAll(/(?:\?|:)\s*"([A-Za-z]\w*)"/g)) codes.add(m[1]);
    }
    assert.ok(/reasonCode/.test(src), `${rel} must annotate journal reasons with reasonCode`);
  }
  assert.ok(codes.size >= 13, `expected >=13 journal codes, got ${codes.size}: ${[...codes].join(", ")}`);
  const missing = [...codes].filter((c) => !(`sec.j.${c}` in en));
  assert.deepEqual(missing, [], `journal codes without sec.j.<code> in en.js: ${missing.join(", ")}`);

  const section = read("src/components/views/SecuritySection.jsx");
  assert.match(section, /hasKey\(`sec\.j\.\$\{it\.reasonCode\}`\)/);
});

// ---- BUG-462: ledger не пишет локализованный note для builtin-снапшота ------

test("BUG-462 builtin price snapshot: created_by=builtin, note stays NULL", () => {
  const ledger = new CostLedger({ file: ":memory:", log: () => {} });
  try {
    const rows = ledger.db.prepare("SELECT version, created_by, note FROM price_versions ORDER BY version").all();
    assert.ok(rows.length >= 1, "ledger must seed the builtin price snapshot on open");
    assert.equal(rows[0].created_by, "builtin");
    assert.equal(rows[0].note, null, "note must stay NULL — client localizes costs.prices.builtin");
  } finally {
    try { ledger.close(); } catch {}
  }
});

// ---- BUG-462: «Домашняя папка» — name=basename, флаг isHome, label только при дублях

test("BUG-462 disambiguateProjects: home dir keeps raw basename, displayLabel null unless duplicated", () => {
  const [home, apiA, apiB] = disambiguateProjects([
    { directory: "/home/alice" },
    { directory: "/srv/work/alpha/api" },
    { directory: "/srv/work/beta/api" },
  ]);

  assert.equal(home.isHome, true, "…/home/<user> must be flagged isHome");
  assert.equal(home.name, "alice", "home name must stay the raw basename");
  assert.equal(home.displayLabel, null, "unique home must not carry a server-side label");
  assert.equal(home.duplicateName, false);

  assert.equal(apiA.name, "api");
  assert.equal(apiA.duplicateName, true);
  assert.match(apiA.displayLabel, /^alpha \/ api$/);
  assert.match(apiB.displayLabel, /^beta \/ api$/);

  const [dup1, dup2] = disambiguateProjects([
    { directory: "/home/alice" },
    { directory: "/users/alice" },
  ]);
  assert.equal(dup1.isHome, true);
  assert.equal(dup2.isHome, true);
  assert.equal(dup1.duplicateName, true);
  assert.equal(dup2.duplicateName, true);
  assert.ok(dup1.displayLabel, "duplicated homes still need a disambiguating label");
  assert.ok(dup2.displayLabel);
  assert.notEqual(dup1.displayLabel, dup2.displayLabel);
});

// ---- BUG-462: безымянные чаты — title "" + untitled-флаг ---------------------

test("BUG-462 review summaryOf: untitled chat exposes empty title plus untitled flag", () => {
  const item = (over = {}) => ({
    id: "rv_3ATEST000001", source: { kind: "chat", sid: "ses_1" }, title: "Токен", dir: "/p/app",
    project: { name: "app" }, engine: "claude", model: "claude-opus-5-5", state: "pending",
    mode: "snapshot", revision: 1, since: 1000, updatedAt: 1000,
    revisions: [], comments: [], sends: [], reviewed: {}, ...over,
  });

  const untitled = summaryOf(item({ title: null }));
  assert.equal(untitled.title, "");
  assert.equal(untitled.untitled, true);

  const named = summaryOf(item({ title: "Real title" }));
  assert.equal(named.title, "Real title");
  assert.equal(named.untitled, false);

  // осмысленный фолбэк — имя папки проекта, не локализованная строка
  const byDir = summaryOf(item({ title: null }), { projectDir: "/srv/work/alpha" });
  assert.equal(byDir.title, "alpha");
  assert.equal(byDir.untitled, false);
});

// ---- BUG-462: voice-текст следует языку UI -----------------------------------

test("BUG-462 voice-text follows UI language: EN default, RU when ru", () => {
  const prev = uiLang.value;
  try {
    uiLang.value = "en";
    assert.equal(voiceMark(), VOICE_MARK_EN);
    assert.equal(voiceMark(), "[Voice mode]");
    assert.match(voiceHint(), /\[Voice mode\]/);
    assert.doesNotMatch(voiceHint(), CYR);

    uiLang.value = "ru";
    assert.equal(voiceMark(), VOICE_MARK_RU);
    assert.equal(voiceMark(), "[Голосовой режим]");
    assert.match(voiceHint(), /Голосовой режим/);

    // легаси-экспорт остаётся RU-константой
    assert.equal(typeof VOICE_HINT, "string");
    assert.ok(VOICE_HINT.startsWith(VOICE_MARK_RU));
  } finally {
    uiLang.value = prev;
  }
});

// ---- BUG-496: noscript-фолбэк в public/index.html — EN -----------------------

test("BUG-496 noscript fallback in public/index.html is locale-neutral English", () => {
  const html = read("public/index.html");
  const m = html.match(/<noscript[^>]*>([\s\S]*?)<\/noscript>/);
  assert.ok(m, "public/index.html must contain a <noscript> fallback");
  assert.equal(m[1].trim(), "Teleharness requires JavaScript to run.");
  assert.equal(CYR.test(m[1]), false, "noscript text must not contain Cyrillic");
});

test("BUG-462 (v2.24.6): legacy cached selftest, historical journal, legacy GitHub eventRef, and review.status keys localize cleanly", async () => {
  // 1) SecuritySection: fallback by p.id + formatSelftestDetail + historical journal matchers
  const secSrc = read("src/components/views/SecuritySection.jsx");
  assert.match(secSrc, /`sec\.selftest\.probe\.\$\{p\.id\}`/, "cached selftest probes without labelKey must fall back to p.id");
  assert.match(secSrc, /function formatSelftestDetail\(/, "cached selftest details without detailCode must localize legacy RU strings");
  assert.match(secSrc, /sec\.j\.codexGateShellOff/, "historical codex_gate audit reason must localize");
  assert.match(secSrc, /sec\.j\.selftestSummary/, "historical selftest summary audit reason must localize");

  // 2) lib/security/index.js emits structured reasonCode for selftest, codex_gate, memory_file
  const secIdx = read("lib/security/index.js");
  assert.match(secIdx, /reasonCode:\s*"selftestSummary"/);
  assert.match(secIdx, /codexGateShellOff/);
  assert.match(secIdx, /memoryRule/);

  // 3) temporal/ui.jsx localizes legacy Russian GitHub eventRef fragments
  const uiSrc = read("src/components/temporal/ui.jsx");
  assert.match(uiSrc, /function localizeEventRef\(/);
  assert.match(uiSrc, /temporal\.gh\.labelWord/);
  assert.match(uiSrc, /temporal\.gh\.newPr/);
  assert.match(uiSrc, /temporal\.gh\.newIssue/);

  // 4) review-client.js STATUS.accepted / STATUS.dismissed localize in EN/AR/DE/RU with zero Cyrillic in non-RU
  const { STATUS } = await import("../src/lib/review-client.js");
  const { registerDict } = await import("../src/lib/i18n.js");
  const prev = uiLang.value;
  try {
    uiLang.value = "en";
    assert.equal(STATUS.accepted.word, "Accepted");
    assert.equal(STATUS.dismissed.word, "Closed");
    assert.equal(CYR.test(STATUS.dismissed.word), false);

    const ar = JSON.parse(read("src/lib/i18n/locales/ar.json"));
    registerDict("ar", ar);
    uiLang.value = "ar";
    assert.equal(CYR.test(STATUS.accepted.word), false, `AR accepted leaked Cyrillic: ${STATUS.accepted.word}`);
    assert.equal(CYR.test(STATUS.dismissed.word), false, `AR dismissed leaked Cyrillic: ${STATUS.dismissed.word}`);

    const de = JSON.parse(read("src/lib/i18n/locales/de.json"));
    registerDict("de", de);
    uiLang.value = "de";
    assert.equal(STATUS.dismissed.word, "Geschlossen");
    assert.equal(CYR.test(STATUS.dismissed.word), false);
  } finally {
    uiLang.value = prev;
  }
});
