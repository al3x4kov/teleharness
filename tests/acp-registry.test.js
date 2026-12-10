// FEAT-20.4
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpRegistry } from "../lib/acp-registry.js";

test("каталог кэширует закреплённую поставку и переживает недоступность источника", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "registry-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const agent = {id:"github-copilot-cli",name:"GitHub Copilot CLI",version:"1.0.124",distribution:{npx:{package:"@github/copilot@1.0.124"}}};
  let count=0;
  const catalog = new AcpRegistry(dir, async () => {
    if (++count > 1) throw new Error("network");
    return Response.json({agents:[agent, {id:"broken"}]});
  });
  assert.equal((await catalog.read()).skipped,1);
  assert.equal((await catalog.read()).agents[0].installable,true);
  assert.equal(count,1);
  const offline = await catalog.read(true);
  assert.equal(offline.agents.length,1);
  assert.ok(offline.error);
});

test("FEAT-20.4: binary-агент installable по платформе linux-x86_64, провайдер — «Google Antigravity»", async t => {
  const {acpProviderCatalog}=await import("../lib/acp-registry.js");
  const dir=await mkdtemp(path.join(tmpdir(),"registry-bin-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // Реестровый id — antigravity-acp, внутренний ключ — antigravity: каталог
  // транслирует его, иначе установка и статус не бьют в установленный агент.
  const agy={id:"antigravity-acp",name:"Google Antigravity",version:"1.5.2",distribution:{binary:{"linux-x86_64":{archive:"https://dl.google.com/agy.zip"}}}};
  const catalog=new AcpRegistry(dir,async()=>Response.json({agents:[
    agy,
    {...agy,version:"1.5.1"},
    {...agy,distribution:{binary:{"darwin-arm64":{}}}},
    {...agy,distribution:{binary:{"linux-x86_64":{}}},id:"github-copilot-cli",version:"1.0.124"}
  ]}));
  const list=(await catalog.read()).agents;
  assert.deepEqual(list.map(a=>[a.id,a.installable]),[
    ["antigravity",true],
    ["antigravity",false],
    ["antigravity",false],
    ["github-copilot-cli",false]
  ]);
  const base={all:[],default:{},connected:[]};
  const providers=acpProviderCatalog(base,["antigravity","github-copilot-cli"]);
  assert.equal(providers.all[0].name,"Google Antigravity");
  assert.equal(providers.all[1].name,"GitHub Copilot CLI");
  assert.equal(acpProviderCatalog(base,["gemini"]).all[0].name,"Gemini CLI");
});

test("BUG-510: AcpRegistry возвращает конкретный unavailableReason и сбрасывает кэш старой схемы", async t => {
  const { writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp(path.join(tmpdir(), "registry-reasons-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Кэш старой схемы без unavailableReason / с устаревшей версией пакета должен быть перечитан.
  await writeFile(path.join(dir, "acp-registry-cache.json"), JSON.stringify({
    version: 3,
    fetchedAt: Date.now(),
    agents: [{ id: "stale", name: "Stale", version: "0.1.0", installable: false }],
    skipped: 0,
  }));
  const catalog = new AcpRegistry(dir, async () => Response.json({
    agents: [
      { id: "antigravity-acp", name: "Google Antigravity", version: "1.5.2", distribution: { binary: { "linux-x86_64": { archive: "https://dl.google.com/agy.zip" } } } },
      { id: "github-copilot-cli", name: "GitHub Copilot", version: "1.0.124", distribution: { npx: { package: "@github/copilot@1.0.124" } } },
      { id: "github-copilot-cli", name: "GitHub Copilot (newer)", version: "1.0.199", distribution: { npx: { package: "@github/copilot@1.0.199" } } },
      { id: "antigravity-acp", name: "Google Antigravity (arm)", version: "1.5.2", distribution: { binary: { "darwin-arm64": { archive: "https://dl.google.com/agy-mac.zip" } } } },
      { id: "github-copilot-cli", name: "GitHub Copilot (wrong pkg)", version: "1.0.124", distribution: { binary: { "linux-x86_64": {} } } },
      { id: "gemini", name: "Gemini CLI", version: "0.70.0", distribution: { npx: { package: "@google/gemini-cli@0.70.0" } } },
      { id: "claude-acp", name: "Claude Code", version: "0.117.0", distribution: { npx: { package: "@anthropic/claude-acp@0.117.0" } } },
      { id: "codex-acp", name: "Codex", version: "2.13.0", distribution: { npx: { package: "@openai/codex-acp@2.13.0" } } },
      { id: "opencode", name: "opencode", version: "2.5.1", distribution: { npx: { package: "opencode@2.5.1" } } },
      { id: "agoragentic-acp", name: "Agoragentic", version: "1.3.0", distribution: { npx: { package: "agoragentic@1.3.0" } } },
    ],
  }));
  const res = await catalog.read();
  assert.equal(res.version, 5);
  const byName = Object.fromEntries(res.agents.map(a => [a.name, a]));
  assert.equal(byName["Google Antigravity"].installable, true);
  assert.equal(byName["Google Antigravity"].unavailableReason, undefined);

  assert.equal(byName["GitHub Copilot"].installable, true);
  assert.equal(byName["GitHub Copilot"].unavailableReason, undefined);

  assert.equal(byName["GitHub Copilot (newer)"].installable, false);
  assert.equal(byName["GitHub Copilot (newer)"].unavailableReason, "version_mismatch");
  assert.equal(byName["GitHub Copilot (newer)"].pinnedVersion, "1.0.124");

  assert.equal(byName["Google Antigravity (arm)"].installable, false);
  assert.equal(byName["Google Antigravity (arm)"].unavailableReason, "unsupported_platform");
  assert.equal(byName["Google Antigravity (arm)"].requiredPlatform, "linux-x86_64");

  assert.equal(byName["GitHub Copilot (wrong pkg)"].installable, false);
  assert.equal(byName["GitHub Copilot (wrong pkg)"].unavailableReason, "unsupported_distribution");
  assert.equal(byName["GitHub Copilot (wrong pkg)"].expectedPackage, "@github/copilot@1.0.124");

  assert.equal(byName["Gemini CLI"].installable, false);
  assert.equal(byName["Gemini CLI"].unavailableReason, "deprecated");

  for (const nativeName of ["Claude Code", "Codex", "opencode"]) {
    assert.equal(byName[nativeName].installable, false);
    assert.equal(byName[nativeName].unavailableReason, "native_engine");
  }

  assert.equal(byName["Agoragentic"].installable, false);
  assert.equal(byName["Agoragentic"].unavailableReason, "not_verified");
});

