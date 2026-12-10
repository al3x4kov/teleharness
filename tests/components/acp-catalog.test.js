// FEAT-20.4
import test from "node:test";
import assert from "node:assert/strict";
import { byText, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

test("каталог запрашивает подтверждение выбранной версии до установки", async t=>{
  const ui=await loadUI({AcpCatalog:"src/components/views/AcpCatalog.jsx"});
  const h=createHarness(ui);
  t.after(()=>h.cleanup());
  let installs=0;
  installFetch([
    {method:"GET",path:"/teleharness/api/acp/registry",reply:()=>({agents:[{id:"github-copilot-cli",name:"GitHub Copilot",version:"1.0.124",installable:true,status:installs?"installed":"absent"}]})},
    {method:"GET",path:"/teleharness/api/acp/github-copilot-cli/login",reply:()=>({status:"idle"})},
    {method:"POST",path:"/teleharness/api/acp/agents/install",reply:()=>{installs++;return {status:"installed"};}}
  ]);
  const {root}=h.mount(ui.AcpCatalog);
  await h.waitFor(()=>root.textContent.includes("Агенты не установлены"));
  h.click(byText(root,"button","Каталог агентов"));
  h.click(byText(root,"button","Установить"));
  assert.equal(installs,0);
  assert.match(root.textContent,/Установить GitHub Copilot версии 1.0.124/);
  h.click(byText(root,"button","Подтвердить установку"));
  await h.waitFor(()=>root.textContent.includes("Войти через GitHub"));
  assert.equal(installs,1);
});

test("BUG-510: каталог объясняет политику 1-click установки и причину + действие для каждого недоступного агента", async t => {
  const ui = await loadUI({ AcpCatalog: "src/components/views/AcpCatalog.jsx" });
  const h = createHarness(ui);
  t.after(() => h.cleanup());
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/acp/registry",
      reply: () => ({
        fetchedAt: "2026-12-10T10:00:00.000Z",
        agents: [
          { id: "agoragentic-acp", name: "Agoragentic", version: "1.3.0", installable: false, unavailableReason: "not_verified", status: "absent" },
          { id: "claude-acp", name: "Claude Code", version: "0.117.0", installable: false, unavailableReason: "native_engine", status: "absent" },
          { id: "github-copilot-cli", name: "GitHub Copilot", version: "1.0.124", installable: false, unavailableReason: "version_mismatch", pinnedVersion: "1.0.114", status: "absent" },
          { id: "antigravity", name: "Google Antigravity", version: "1.5.2", installable: false, unavailableReason: "unsupported_platform", requiredPlatform: "linux-x86_64", status: "absent" },
          { id: "custom-pkg", name: "Custom Pkg", version: "1.0.0", installable: false, unavailableReason: "unsupported_distribution", expectedPackage: "@foo/bar@1.0.0", status: "absent" },
          { id: "legacy-agent", name: "Legacy Agent", version: "0.5.0", installable: false, status: "absent" },
        ],
      }),
    },
  ]);
  const { root } = h.mount(ui.AcpCatalog);
  await h.waitFor(() => root.textContent.includes("Агенты не установлены"));
  h.click(byText(root, "button", "Каталог агентов"));
  await h.waitFor(() => root.querySelector(".acp-catalog-note"));

  const note = root.querySelector(".acp-catalog-note")?.textContent ?? "";
  assert.match(note, /проверенные ACP-агенты/i);

  const hints = [...root.querySelectorAll(".acp-catalog-row")].map((row) => ({
    name: row.querySelector(".acp-agent-name")?.textContent?.trim(),
    hint: row.querySelector(".acp-unavail-hint")?.textContent?.trim() ?? "",
  }));
  const byName = Object.fromEntries(hints.map((x) => [x.name, x.hint]));

  assert.match(byName["Agoragentic"], /мастера входа|проверенного установщика/i);
  assert.match(byName["Claude Code"], /встроен в Teleharness/i);
  assert.match(byName["GitHub Copilot"], /1\.0\.124.*1\.0\.114/);
  assert.match(byName["GitHub Copilot"], /Обновите Teleharness/i);
  assert.match(byName["Google Antigravity"], /linux-x86_64/);
  assert.match(byName["Custom Pkg"], /@foo\/bar@1\.0\.0/);
  assert.ok(byName["Legacy Agent"].length > 10, "fallback-пояснение показывается даже без unavailableReason");
});

test("BUG-510 QA: .btn.btn-primary в claude-look.css сохраняет заливку --ink-pill и не перебивается .btn", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../../src/claude-look.css", import.meta.url), "utf8");
  const btnIdx = css.indexOf(".btn {");
  const primaryIdx = css.indexOf(".btn.btn-primary {");
  assert.ok(btnIdx !== -1 && primaryIdx !== -1, "должны существовать правила .btn и .btn.btn-primary");
  assert.ok(primaryIdx > btnIdx, ".btn.btn-primary должен идти после .btn, чтобы не терять фон");
  const block = css.slice(primaryIdx, css.indexOf("}", primaryIdx) + 1);
  assert.match(block, /background:\s*var\(--ink-pill\)/);
  assert.match(block, /color:\s*var\(--ink-pill-text\)/);
});

