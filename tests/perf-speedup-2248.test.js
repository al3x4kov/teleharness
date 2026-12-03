// FEAT-09.32 (v2.24.8): тесты на все 3 столпа ускорения портала и чатов:
//   1) lib/message-compact.js + GET /api/session/:id/message?compact=1;
//   2) build.mjs (ESM code-splitting, immutable /chunks/*, вынесенный ru.json и hljs, единый app.css);
//   3) GET /api/session без поля permissions + ETag / 304 Not Modified.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  compactMessages,
  compactToolPart,
  COMPACT_OUTPUT_LIMIT,
  COMPACT_COMMAND_LIMIT,
  COMPACT_INPUT_STR_LIMIT,
  COMPACT_META_STR_LIMIT,
} from "../lib/message-compact.js";
import { serveStatic } from "../lib/static.js";
import { startFakeOpencodeV2 } from "./helpers/fake-opencode-v2.mjs";
import { spawnPortal } from "./helpers/spawn-server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cleanups = [];
after(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});

// ---------------------------------------------------------------------------
// 1. lib/message-compact.js
// ---------------------------------------------------------------------------
test("FEAT-09.32: compactMessages обрезает крупные completed tool parts без мутации входа", () => {
  const bigOutput = "O".repeat(COMPACT_OUTPUT_LIMIT + 500);
  const bigCommand = "echo " + "c".repeat(COMPACT_COMMAND_LIMIT + 300);
  const bigContent = "W".repeat(COMPACT_INPUT_STR_LIMIT + 400);
  const bigMeta = "M".repeat(COMPACT_META_STR_LIMIT + 400);
  const fullText = "Полный текст ответа ассистента ".repeat(100);
  const fullReasoning = "Подробное размышление ".repeat(100);

  const raw = [
    {
      info: { id: "m1", role: "assistant" },
      parts: [
        { id: "p_text", type: "text", text: fullText },
        { id: "p_reason", type: "reasoning", text: fullReasoning },
        { id: "p_file", type: "file", filename: "report.pdf", url: "data:text/plain;base64,AAA" },
        {
          id: "p_done",
          type: "tool",
          tool: "write",
          state: {
            status: "completed",
            input: {
              filePath: "/srv/project/very-long-path-preserved.js",
              description: "Сохранить большой файл",
              command: bigCommand,
              content: bigContent,
              questions: [{ header: "Q1", question: "Confirm?", options: [{ label: "Yes" }] }],
            },
            output: bigOutput,
            metadata: { diff: bigMeta, exit: 0 },
          },
        },
        {
          id: "p_err",
          type: "tool",
          tool: "bash",
          state: { status: "error", input: { command: bigCommand }, output: bigOutput, error: "boom" },
        },
        {
          id: "p_run",
          type: "tool",
          tool: "bash",
          state: { status: "running", input: { command: bigCommand }, output: bigOutput },
        },
      ],
    },
  ];

  const snapshot = JSON.stringify(raw);
  const out = compactMessages(raw);

  // Исходные объекты не мутируются
  assert.equal(JSON.stringify(raw), snapshot);
  assert.notEqual(out, raw);

  const parts = out[0].parts;
  // text / reasoning / file не трогаются
  assert.equal(parts[0].text, fullText);
  assert.equal(parts[1].text, fullReasoning);
  assert.equal(parts[2].url, "data:text/plain;base64,AAA");

  // completed tool — сжат, но PRESERVE_INPUT_KEYS сохранены
  const done = parts[3].state;
  assert.equal(done._compacted, true);
  assert.equal(done.input.filePath, "/srv/project/very-long-path-preserved.js");
  assert.equal(done.input.description, "Сохранить большой файл");
  assert.deepEqual(done.input.questions, raw[0].parts[3].state.input.questions);
  assert.ok(done.input.command.length < bigCommand.length);
  assert.match(done.input.command, /\[truncated \d+ chars\]$/);
  assert.ok(done.input.content.length < bigContent.length);
  assert.ok(done.output.length < bigOutput.length);
  assert.match(done.output, /\[truncated 500 chars\]$/);
  assert.ok(done.metadata.diff.length < bigMeta.length);
  assert.equal(done.metadata.exit, 0);

  // error и running tools не сжимаются
  assert.equal(parts[4].state.output, bigOutput);
  assert.equal(parts[4].state._compacted, undefined);
  assert.equal(parts[5].state.output, bigOutput);
  assert.equal(parts[5].state._compacted, undefined);
});

test("FEAT-09.32: compactToolPart не обрезает маркеры безопасности/песочницы/памяти", () => {
  for (const marker of ["egress_blocked", "memory_pending", "sandbox_failed", "codex_builtin_shell", "[egress-proxy]"]) {
    const output = `${marker}: ${"x".repeat(COMPACT_OUTPUT_LIMIT + 300)}`;
    const part = {
      id: "p_sec",
      type: "tool",
      tool: "bash",
      state: { status: "completed", input: { command: "curl https://evil.test" }, output },
    };
    const compacted = compactToolPart(part);
    assert.equal(compacted, part, `маркер ${marker} должен сохраняться целиком`);
  }
});

// ---------------------------------------------------------------------------
// 2. Server HTTP: ?compact=1 и /api/session без permissions + ETag/304
// ---------------------------------------------------------------------------
test("FEAT-09.32: server.js отдаёт ?compact=1 на истории и /api/session без permissions + ETag/304", async () => {
  const ADMIN = "a".repeat(20) + "-perf-token-" + "7".repeat(24);
  const OC_PWD = "oc2-secret";
  const bigOut = "L".repeat(COMPACT_OUTPUT_LIMIT + 1200);
  const now = Date.now();
  const up = await startFakeOpencodeV2({
    password: OC_PWD,
    sessions: [
      {
        id: "ses_perf_1",
        title: "Perf Session",
        location: { directory: "/tmp/proj" },
        time: { created: now - 5000, updated: now },
        permissions: [{ permission: "bash", pattern: "*", action: "allow" }],
        permission: [{ permission: "read", pattern: "*", action: "allow" }],
      },
    ],
    messages: {
      ses_perf_1: [
        {
          id: "msg_1",
          sessionID: "ses_perf_1",
          type: "assistant",
          time: { created: now - 1000, completed: now },
          content: [
            { id: "p1", type: "text", text: "Итоговый ответ." },
            {
              id: "p2",
              type: "tool",
              tool: "bash",
              state: { status: "completed", input: { command: "cat huge.log" }, output: bigOut },
            },
          ],
        },
      ],
    },
  });
  cleanups.push(() => up.close());

  const srv = await spawnPortal({
    upstream: up.url,
    env: {
      TELEHARNESS_ADMIN_TOKEN: ADMIN,
      TELEHARNESS_OC_API: "v2",
      TELEHARNESS_OC_PASSWORD: OC_PWD,
    },
  });
  cleanups.push(() => srv.stop());

  const authHeaders = (extra = {}) => ({ authorization: `Bearer ${ADMIN}`, ...extra });

  // 2a. /api/session: нет permissions/permission, есть ETag, повторный запрос → 304
  const r1 = await fetch(`${srv.base}/teleharness/api/session`, { headers: authHeaders() });
  assert.equal(r1.status, 200);
  const etag = r1.headers.get("etag");
  assert.ok(etag && etag.startsWith('W/"'), `ожидался weak ETag, получили ${etag}`);
  assert.equal(r1.headers.get("cache-control"), "no-cache");
  assert.match(r1.headers.get("vary") ?? "", /Accept-Encoding/i);
  const list = await r1.json();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "ses_perf_1");
  assert.equal("permissions" in list[0], false, "поле permissions должно вырезаться");
  assert.equal("permission" in list[0], false, "поле permission должно вырезаться");

  const r2 = await fetch(`${srv.base}/teleharness/api/session`, {
    headers: authHeaders({ "if-none-match": etag }),
  });
  assert.equal(r2.status, 304, "повторный GET /api/session с тем же ETag должен вернуть 304");

  // 2b. /api/session/:id/message?limit=30&compact=1 vs без compact
  const rCompact = await fetch(`${srv.base}/teleharness/api/session/ses_perf_1/message?limit=30&compact=1`, { headers: authHeaders() });
  assert.equal(rCompact.status, 200);
  const compactMsgs = await rCompact.json();
  assert.equal(compactMsgs.length, 1);
  const compactTool = compactMsgs[0].parts.find((p) => p.type === "tool");
  assert.equal(compactTool.state._compacted, true);
  assert.ok(compactTool.state.output.length < bigOut.length);
  assert.equal(compactMsgs[0].parts.find((p) => p.type === "text").text, "Итоговый ответ.");

  const rFull = await fetch(`${srv.base}/teleharness/api/session/ses_perf_1/message?limit=30`, { headers: authHeaders() });
  assert.equal(rFull.status, 200);
  const fullMsgs = await rFull.json();
  const fullTool = fullMsgs[0].parts.find((p) => p.type === "tool");
  assert.equal(fullTool.state.output.length, bigOut.length);
  assert.equal(fullTool.state._compacted, undefined);
});

// ---------------------------------------------------------------------------
// 3. lib/static.js: immutable Cache-Control для /chunks/* и no-cache для app.js
// ---------------------------------------------------------------------------
test("FEAT-09.32: /chunks/*.js отдаётся с immutable, а app.js — с no-cache + ETag", async () => {
  const chunksDir = path.join(ROOT, "public", "chunks");
  const testChunk = path.join(chunksDir, `_perf_test_${process.pid}-A1B2C3D4.js`);
  const testApp = path.join(ROOT, "public", `_perf_app_${process.pid}.js`);
  const hadChunksDir = (() => {
    try { return statSync(chunksDir).isDirectory(); } catch { return false; }
  })();
  mkdirSync(chunksDir, { recursive: true });
  writeFileSync(testChunk, "export const ok = 1;\n");
  writeFileSync(testApp, "export const entry = 1;\n");

  const server = http.createServer((req, res) => serveStatic(req, res, req.url));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  cleanups.push(async () => {
    await new Promise((r) => server.close(r));
    rmSync(testChunk, { force: true });
    rmSync(testApp, { force: true });
    if (!hadChunksDir) {
      try { rmSync(chunksDir, { recursive: true, force: true }); } catch {}
    }
  });

  const rc = await fetch(`${base}/teleharness/chunks/${path.basename(testChunk)}`);
  assert.equal(rc.status, 200);
  assert.equal(rc.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.ok(rc.headers.get("etag"));

  const ra = await fetch(`${base}/teleharness/${path.basename(testApp)}`);
  assert.equal(ra.status, 200);
  assert.equal(ra.headers.get("cache-control"), "no-cache");
  assert.ok(ra.headers.get("etag"));
});

// ---------------------------------------------------------------------------
// 4. build.mjs: ESM code-splitting, вырезанный ru.js и hljs, единый app.css
// ---------------------------------------------------------------------------
test("FEAT-09.32: сборка build.mjs даёт ESM-чанки без пустых/CSS-чанков, без ru.js и hljs в app.js", () => {
  const outDir = mkdtempSync(path.join(tmpdir(), "th-perf-build-"));
  cleanups.push(() => rmSync(outDir, { recursive: true, force: true }));

  execFileSync(process.execPath, [path.join(ROOT, "build.mjs")], {
    cwd: ROOT,
    env: { ...process.env, TELEHARNESS_OUT_DIR: outDir },
    stdio: "pipe",
  });

  const appJsPath = path.join(outDir, "app.js");
  const appCssPath = path.join(outDir, "app.css");
  const chunksDir = path.join(outDir, "chunks");

  const appJs = readFileSync(appJsPath, "utf8");
  const appCss = readFileSync(appCssPath, "utf8");
  const chunkFiles = readdirSync(chunksDir);

  // Entry app.js компактный (< 300 KB raw) и ESM
  assert.ok(Buffer.byteLength(appJs) < 300 * 1024, `app.js слишком велик: ${Buffer.byteLength(appJs)} B`);
  assert.ok(chunkFiles.length >= 10, `ожидались ESM-чанки, найдено ${chunkFiles.length}`);

  // Ни одного CSS-чанка и ни одного 0-байтного JS-чанка
  const cssChunks = chunkFiles.filter((f) => f.endsWith(".css"));
  assert.deepEqual(cssChunks, [], `не должно быть раздробленных CSS-чанков: ${cssChunks.join(", ")}`);
  const emptyChunks = chunkFiles.filter((f) => statSync(path.join(chunksDir, f)).size === 0);
  assert.deepEqual(emptyChunks, [], `не должно быть пустых JS-чанков: ${emptyChunks.join(", ")}`);

  // Отдельные ленивые чанки для hljs и тяжёлых экранов
  assert.ok(chunkFiles.some((f) => f.startsWith("hljs-loader-")), "hljs-loader должен быть отдельным чанком");
  assert.ok(chunkFiles.some((f) => f.startsWith("SettingsView-")), "SettingsView должен быть отдельным чанком");
  assert.ok(chunkFiles.some((f) => f.startsWith("TemporalView-")), "TemporalView должен быть отдельным чанком");

  // В entry app.js нет русских строк из ru.js и нет грамматик highlight.js
  assert.equal(appJs.includes("Настройки портала"), false, "ru.js не должен попадать в app.js");
  assert.equal(appJs.includes("Подтвердите удаление"), false, "ru.js не должен попадать в app.js");
  assert.equal(appJs.includes("hljs-keyword"), false, "highlight.js не должен попадать в app.js");

  // Единый app.css содержит и базовые стили, и claude-look.css в конце
  assert.ok(Buffer.byteLength(appCss) > 150 * 1024, "единый app.css должен включать все стили");
  const indexHtml = readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
  assert.match(indexHtml, /<script\s+type="module"\s+src="app\.js"><\/script>/);
  assert.match(indexHtml, /\.rel\s*=\s*"preload"/);
  assert.match(indexHtml, /locales\/"\s*\+\s*lang\s*\+\s*"\.json/);
});
