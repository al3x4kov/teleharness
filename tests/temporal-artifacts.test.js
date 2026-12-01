import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {existsSync} from "node:fs";
import {pipelineArtifacts} from "../lib/temporal/artifacts.js";

test("результат связан с запуском и шагом, повтор сохраняет ссылку",async t=>{
 const root=await mkdtemp(path.join(tmpdir(),"temporal-result-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=pipelineArtifacts(new DatabaseSync(":memory:"),root);
 await writeFile(path.join(root,"qa-receipt"),"Результат");
 store.remember("run-one","step","qa-receipt");
 store.remember("run-one","step","qa-receipt");
 assert.deepEqual(store.steps("run-one"),["step"]);
 assert.equal(await store.read("run-one","step"),"Результат");
 await assert.rejects(store.read("run-two","step"),e=>e.status===404);
 assert.throws(()=>store.remember("run-one","step","other"));
 assert.throws(()=>store.remember("run-one","step","../result"));
});

test("BUG-341: rememberReplace удаляет устаревший артефакт без ссылок и сохраняет разделяемый",async t=>{
 const root=await mkdtemp(path.join(tmpdir(),"temporal-replace-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=pipelineArtifacts(new DatabaseSync(":memory:"),root);
 await writeFile(path.join(root,"r-old"),"Старый");
 await writeFile(path.join(root,"r-new"),"Новый");
 store.remember("run-a","impl","r-old");
 store.rememberReplace("run-a","impl","r-new");
 assert.equal(await store.read("run-a","impl"),"Новый");
 assert.equal(existsSync(path.join(root,"r-old")),false,"устаревший файл без ссылок должен быть удалён");
 assert.equal(existsSync(path.join(root,"r-new")),true);

 await writeFile(path.join(root,"r-shared"),"Общий");
 await writeFile(path.join(root,"r-v2"),"Обновлённый");
 store.remember("run-parent","impl","r-shared");
 store.inheritFrom("run-parent","run-child",["impl"]);
 store.rememberReplace("run-parent","impl","r-v2");
 assert.equal(existsSync(path.join(root,"r-shared")),true,"файл со ссылкой в run-child удалять нельзя");
});
