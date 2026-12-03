import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanInputs } from "../lib/temporal/inputs.js";
const decl = [{ name: "task", type: "string", required: true }, { name: "n", type: "number", required: false }, { name: "ok", type: "boolean", required: false }, { name: "list", type: "array", required: false }];
test("FEAT-19.16: входы проверяются по схеме версии", () => {
  assert.deepEqual(cleanInputs(decl, { task: "X", n: "2,5", ok: true, list: "a\n\nb" }), { task: "X", n: 2.5, ok: true, list: ["a", "b"] });
  assert.throws(() => cleanInputs(decl, {}), /Заполните вход «task»/);
  assert.throws(() => cleanInputs(decl, { task: "X", extra: 1 }), /Неизвестный вход/);
  assert.throws(() => cleanInputs(decl, { task: "X", n: "abc" }), /нужно число/);
  assert.throws(() => cleanInputs(decl, { task: "X", ok: "да" }), /да или нет/);
  assert.deepEqual(cleanInputs([], undefined), {});
});

test("BUG-420: пробельные строки отклоняются для обязательных string/number/array и не превращаются в 0 или []", () => {
  const reqAll = [
    { name: "s", type: "string", required: true },
    { name: "n", type: "number", required: true },
    { name: "a", type: "array", required: true },
  ];
  assert.throws(() => cleanInputs(reqAll, { s: "   \t\n ", n: 1, a: ["x"] }), (e) => e.status === 400 && /Заполните вход «s»/.test(e.message));
  assert.throws(() => cleanInputs(reqAll, { s: "ok", n: "   ", a: ["x"] }), (e) => e.status === 400 && /Заполните вход «n»/.test(e.message));
  assert.throws(() => cleanInputs(reqAll, { s: "ok", n: 1, a: "  \n \t " }), (e) => e.status === 400 && /Заполните вход «a»/.test(e.message));
  assert.throws(() => cleanInputs(reqAll, { s: "ok", n: 1, a: ["   ", "\t"] }), (e) => e.status === 400 && /Заполните вход «a»/.test(e.message));

  // Optional whitespace-only values are omitted rather than coerced to 0 / []
  assert.deepEqual(cleanInputs(decl, { task: "ok", n: "   ", list: "  \n  " }), { task: "ok" });
  // Valid padded number string still parses
  assert.deepEqual(cleanInputs(decl, { task: "ok", n: " 3,5 " }), { task: "ok", n: 3.5 });
});
