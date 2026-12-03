// Track 3D (BUG-470/476): test runner classification & Python unit coverage contracts.
// Run: node --test tests/bug4xx-3d-test-runner-mock-qa.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifySuite } from "./run-tests.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = (p) => readFileSync(path.join(ROOT, p), "utf8");

test("BUG-470: run-tests includes tests/temporal-worker/*.test.mjs and Python unit suites", () => {
  const runner = src("tests/run-tests.mjs");
  assert.match(runner, /temporal-worker[\s\S]{0,200}\.test\.mjs/, "runner must scan tests/temporal-worker/*.test.mjs");
  for (const py of [
    "tests/temporal-worker/pipeline_resume_unit.py",
    "tests/temporal-worker/pipeline_supervisor_unit.py",
    "tests/temporal-worker/pipeline_taint_unit.py",
    "tests/temporal-worker/pipeline_verify_unit.py",
    "ops/voice/test_ru_normalize.py",
  ]) {
    assert.match(runner, new RegExp(py.replace(/\./g, "\\.")), `Python unit listed in runner: ${py}`);
    assert.ok(existsSync(path.join(ROOT, py)), `Python unit exists: ${py}`);
  }
});

test("BUG-476: classifySuite recognizes execFileSync/execFile/execSync/fork as server", () => {
  assert.equal(classifySuite('import { execFileSync } from "node:child_process";\nexecFileSync("x", []);'), "server");
  assert.equal(classifySuite('import { execFile } from "node:child_process";\nexecFile("x", []);'), "server");
  assert.equal(classifySuite('import { execSync } from "node:child_process";\nexecSync("x");'), "server");
  assert.equal(classifySuite('import { fork } from "node:child_process";\nfork("x.js");'), "server");
  assert.equal(classifySuite('// @suite: unit\nexecFileSync(process.execPath, ["-e", "1"]);'), "unit");
  assert.equal(classifySuite("const s = 'execFileSync mentioned in comment';"), "unit");
});
