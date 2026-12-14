// Партийный прогон тестов (TASK-14.3, tests.md §1.1, §3.1-4/9; BUG-222: QA-04, QA-05).
//
//   node tests/run-tests.mjs all      # unit+components (параллельно) → server (последовательно)
//   node tests/run-tests.mjs unit     # L1 + L2: без спавна процессов и сетевых серверов
//   node tests/run-tests.mjs server   # L3/L3e: server.js / edge / hub с фейковым upstream
//   node tests/run-tests.mjs server --batch=3   # партиями по 3 файла
//   node tests/run-tests.mjs files <путь…>      # только названные файлы, по одному —
//                                               # для разбора зависшего набора (строка ТАЙМАУТ)
//
// Зачем: `node --test tests/` на Node 24 падает (каталог трактуется как файл);
// параллельный прогон 6 серверов исторически вешался. Здесь: явные glob-ы,
// server-e2e — --test-concurrency=1, у всех --test-timeout; партии печатают
// итог каждая, так что после обрыва видно, что уже прошло, а что нет.
//
// Таймаут набора (QA-04): --test-timeout ограничивает тесты, но не top-level
// after-хуки — зависший after вешал npm test навсегда. Теперь у каждой партии
// свой дедлайн: unit 10 мин, server-файл или server-партия 5 мин
// (TELEHARNESS_TEST_TIMEOUT_UNIT_MS / TELEHARNESS_TEST_TIMEOUT_SERVER_MS переопределяют).
// При срабатывании печатается «ТАЙМАУТ: набор/партия — файлы» с подсказкой
// запустить файлы по одному, дерево процесса добивается (Windows: taskkill /T /F
// по pid дочернего — spawnSync/kill убивают только прямой процесс, а внуки —
// server.js, CLI-фикстуры — остались бы сиротами), код возврата 1.
//
// Классификация файла (QA-05): server, если файл спавнит процесс (spawn(
// / spawnPortal( / spawnEdge( / spawnSync( / execFileSync( / execFile( /
// execSync( / fork() или поднимает свой http-сервер, или импортирует хаб.
// Метка в первых 5 строках решает явно:
// `// @suite: server` — server; `// @suite: unit` — исключение для файла,
// который spawnSync-ит быстрый чистый скрипт. Классификатор экспортируется
// для tests/run-tests-runner.test.js; при импорте модуль ничего не запускает.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TESTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(TESTS);
const THIS_FILE = fileURLToPath(import.meta.url);

// Первый явный маркер @suite в первых 5 строках решает; без метки — содержимое.
export function classifySuite(source) {
  for (const line of source.split(/\r?\n/).slice(0, 5)) {
    const m = /@suite:\s*(server|unit)/.exec(line);
    if (m) return m[1];
  }
  // BUG-476: execFileSync/execFile/execSync/fork — такие же примитивы
  // child_process, как spawn: процессные файлы не должны бежать параллельно
  // в unit вопреки openspec/specs/qa-process/spec.md («Раннер тестов»).
  if (/\bspawn(Portal|Edge|Sync)?\(|\bexecFileSync\(|\bexecFile\(|\bexecSync\(|\bfork\(|http\.createServer\(|from "\.\.?\/(lib\/)?hub\.js"|\/lib\/hub\.js/.test(source)) return "server";
  return "unit";
}

const envMs = (name, def, env = process.env) => {
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? n : def;
};

// Serial server/git-heavy suites (e.g. tests/worktrees.test.js) routinely take
// 50-65s on Windows CI runners; a flat 60s --test-timeout flakes them even when
// all assertions pass. Keep 60s for unit suites, widen serial suites (180s on
// win32, 120s on POSIX; overridable via TELEHARNESS_TEST_FILE_TIMEOUT_MS).
export function fileTimeoutMs({ serial = false, platform = process.platform, env = process.env } = {}) {
  const def = serial ? (platform === "win32" ? 180_000 : 120_000) : 60_000;
  return envMs("TELEHARNESS_TEST_FILE_TIMEOUT_MS", def, env);
}

const SANDBOX_OPS_TESTS = new Set(["sandbox-core.test.mjs", "vault-cache-jail.test.mjs", "vault-cache-sandbox.test.mjs", "vault-cache-chatdir.test.mjs"]);

// BUG-222: spawn + дедлайн вместо spawnSync без timeout; при срабатывании —
// печатаем набор/партию и файлы, добиваем дерево, возвращаем 1.
function run(files, { serial, timeoutMs, label }) {
  if (files.length === 0) return Promise.resolve(0);
  const perFileTimeout = fileTimeoutMs({ serial });
  const args = ["--test", `--test-timeout=${perFileTimeout}`, ...(serial ? ["--test-concurrency=1"] : []), ...files];
  return new Promise((resolve) => {
    // POSIX: the suite runs as its own process group, so a timeout kills the whole tree with one signal
    const posix = process.platform !== "win32";
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: "inherit", windowsHide: true, detached: posix });
    let done = false;
    let timedOut = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (posix) for (const s of ["SIGINT", "SIGTERM"]) process.removeListener(s, onSignal);
      resolve(timedOut ? 1 : code ?? 1);
    };
    const killTree = () => {
      // по pid дочернего, никогда по имени: по имени убили бы и прод-процессы
      if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
      else {
        try {
          process.kill(-child.pid, "SIGKILL"); // the group: node --test, its test processes and their children
        } catch {
          child.kill("SIGKILL");
        }
      }
    };
    // a detached group does not get the terminal's Ctrl+C — pass it on
    const onSignal = () => {
      killTree();
      process.exit(130);
    };
    if (posix) for (const s of ["SIGINT", "SIGTERM"]) process.once(s, onSignal);
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`\n[run-tests] ТАЙМАУТ: ${label} — ${files.join(", ")}`);
      console.error(`[run-tests] подсказка: запустите файлы по одному — node --test --test-timeout=${perFileTimeout} <файл> (или node tests/run-tests.mjs files <файл…>)`);
      killTree();
    }, timeoutMs);
    child.on("exit", (code) => finish(code));
    child.on("error", () => finish(1));
  });
}

async function runBatched(files, opts, label, BATCH = 0) {
  // без партий весь набор — один запуск: дедлайн растёт с числом файлов (база — на 4 файла)
  if (!BATCH) return run(files, { ...opts, timeoutMs: opts.timeoutMs * Math.max(1, Math.ceil(files.length / 4)), label });
  let worst = 0;
  for (let i = 0; i < files.length; i += BATCH) {
    const part = files.slice(i, i + BATCH);
    const name = `${label}: партия ${i / BATCH + 1}`;
    console.log(`\n[run-tests] ${name} — ${part.join(", ")}`);
    const code = await run(part, { ...opts, label: name });
    console.log(`[run-tests] ${name} → ${code === 0 ? "OK" : "FAIL (" + code + ")"}`);
    worst = worst || code;
  }
  return worst;
}

// BUG-470: юнит-тесты python-воркера Temporal и соседних скриптов раньше были
// осиротевшими — npm test их никогда не запускал (~60+ проверок: taint,
// verify/rework, supervisor, resume, контракт портала, ru-нормализация).
// Каждый файл — самостоятельный скрипт: код 0 = все проверки зелёные.
// (pipeline_command_unit.py / pipeline_command_replay.py уже покрыты
// tests/temporal-pipeline-command.test.js — здесь их не дублируем.)
const PY_UNIT_TESTS = [
  "tests/temporal-worker/pipeline_resume_unit.py",
  "tests/temporal-worker/pipeline_supervisor_unit.py",
  "tests/temporal-worker/pipeline_taint_unit.py",
  "tests/temporal-worker/pipeline_verify_unit.py",
  "ops/voice/test_ru_normalize.py",
];

function findPythonBin() {
  for (const bin of [process.env.TELEHARNESS_TEMPORAL_PYTHON, "python3", "python"].filter(Boolean)) {
    const probe = spawnSync(bin, ["--version"], { stdio: "ignore", windowsHide: true });
    if (!probe.error && probe.status === 0) return bin;
  }
  return null;
}

function runPythonUnitTests(files, timeoutMs) {
  const pyBin = findPythonBin();
  if (!pyBin) {
    console.log("[run-tests] python3/python не найден — python-юниты пропущены");
    return 0;
  }
  let worst = 0;
  const pyEnv = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  for (const f of files) {
    if (!existsSync(path.join(ROOT, f))) {
      console.error(`[run-tests] python: файл пропал из репозитория — ${f}`);
      worst = 1;
      continue;
    }
    console.log(`[run-tests] python — ${f}`);
    const r = spawnSync(pyBin, [f], { cwd: ROOT, encoding: "utf8", timeout: timeoutMs, windowsHide: true, env: pyEnv });
    if (r.error || r.status !== 0) {
      worst = 1;
      const tail = ((r.stderr ?? "") + (r.stdout ?? "")).trim().slice(-800);
      console.error(`[run-tests] python FAIL (${f}, status ${r.status ?? "?"}): ${r.error?.message ?? (tail || "нет вывода")}`);
    }
  }
  return worst;
}

async function main() {
  const mode = process.argv[2] ?? "all";
  const batchArg = process.argv.find((a) => a.startsWith("--batch="));
  // BUG-476: --batch=abc раньше давал Number("abc") → NaN и тихо сбрасывал батчинг.
  let BATCH = 0;
  if (batchArg) {
    const n = Number(batchArg.slice("--batch=".length));
    if (!Number.isInteger(n) || n < 1) {
      console.error(`[run-tests] --batch: нужно целое ≥ 1, получено «${batchArg.slice("--batch=".length)}»`);
      process.exit(2);
    }
    BATCH = n;
  }
  const UNIT_MS = envMs("TELEHARNESS_TEST_TIMEOUT_UNIT_MS", 600_000);
  const SERVER_MS = envMs("TELEHARNESS_TEST_TIMEOUT_SERVER_MS", 300_000);

  const list = (dir) =>
    readdirSync(path.join(TESTS, dir))
      .filter((f) => f.endsWith(".test.js"))
      .map((f) => path.join("tests", dir, f));

  // BUG-470: тесты Temporal-воркера (tests/temporal-worker/*.test.mjs) раньше
  // были осиротевшими — плоский list() их не видел, npm test не запускал.
  const workerJsTests = readdirSync(path.join(TESTS, "temporal-worker"))
    .filter((f) => f.endsWith(".test.mjs"))
    .map((f) => path.join("tests", "temporal-worker", f));

  // TASK-16.7: тесты плагина v2, песочницы и конфигов opencode (ops/opencode/tests/*.test.mjs)
  // раньше в npm test не входили — регрессии плагина ловились только живьём (BUG-193/194).
  const opsTests = readdirSync(path.join(ROOT, "ops", "opencode", "tests"))
    .filter((f) => f.endsWith(".test.mjs"))
    // the tenant sandbox tests pin the launcher platform (win32 teleharness-jail / linux teleharness-tenant-run) and run
    // on Windows and Linux; macOS has no tenant sandbox (its temp paths are symlinked) — skipped there
    .filter((f) => process.platform !== "darwin" || !SANDBOX_OPS_TESTS.has(f))
    .map((f) => path.join("ops", "opencode", "tests", f));
  const all = [...list(""), ...list("components"), ...workerJsTests, ...opsTests];
  const isServer = (f) => classifySuite(readFileSync(path.join(ROOT, f), "utf8")) === "server";
  const server = all.filter(isServer);
  const unit = all.filter((f) => !server.includes(f));

  let code = 0;
  if (mode === "files") {
    const files = process.argv.slice(3);
    if (files.length === 0) {
      console.error("режим files: укажите хотя бы один путь к тест-файлу");
      code = 2;
    }
    for (const f of files) {
      console.log(`\n[run-tests] files — ${f}`);
      code = (await run([f], { serial: true, timeoutMs: SERVER_MS, label: `files: ${f}` })) || code;
    }
  }
  if (mode === "unit" || mode === "all") {
    console.log(`[run-tests] unit/components: ${unit.length} файлов (дедлайн партии ${UNIT_MS} мс)`);
    code = (await runBatched(unit, { serial: false, timeoutMs: UNIT_MS }, "unit", BATCH)) || code;
    // BUG-470: python-юниты Temporal-воркера — часть unit/all-прогона, дедлайн на файл.
    code = runPythonUnitTests(PY_UNIT_TESTS, envMs("TELEHARNESS_TEST_TIMEOUT_PY_MS", 120_000)) || code;
  }
  if (mode === "server" || mode === "all") {
    console.log(`[run-tests] server-e2e: ${server.length} файлов (последовательно, дедлайн ${SERVER_MS} мс)`);
    code = (await runBatched(server, { serial: true, timeoutMs: SERVER_MS }, "server", BATCH)) || code;
  }
  if (!["unit", "server", "all", "files"].includes(mode)) {
    console.error(`неизвестный режим ${mode}: unit | server | all | files`);
    code = 2;
  }
  process.exit(code);
}

// Защита «запущен как скрипт» (BUG-222): при импорте (тест раннера импортирует
// classifySuite) ничего не выполняется.
const arg1 = process.argv[1] ? path.resolve(process.argv[1]) : null;
const isMain = arg1 !== null && (process.platform === "win32" ? arg1.toLowerCase() === THIS_FILE.toLowerCase() : arg1 === THIS_FILE);
if (isMain) main();
