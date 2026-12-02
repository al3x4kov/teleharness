// FEAT-23.3: Component tests for admin-only DevServicesCard & RightPanel integration.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { installFetch } from "./helpers/dom.mjs";

let ui, t$;
before(async () => {
  ui = await loadUI({
    DevServicesCard: "src/components/DevServicesCard.jsx",
    RightPanel: "src/components/chat/RightPanel.jsx",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  ui.store.sessions.value = [];
  ui.store.active.value = null;
  installFetch();
});

test("DevServicesCard renders Rust services & debuggers for admin and supports context copy", async () => {
  ui.store.me.value = { id: "admin", role: "admin" };
  let ctxCalls = 0;
  const client = {
    devServices: async () => ({
      directory: "/srv/alpha/api",
      items: [
        {
          id: "proc:4100:8081",
          status: "running",
          name: "billing-http",
          port: 8081,
          kind: "service",
          stack: "rust",
          tool: "rust-debug-bin",
          label: "Rust · target/debug",
          debuggable: true,
          cmdline: "./target/debug/billing-api TOKEN=[REDACTED]",
          sshTunnel: "ssh -N -L 8081:127.0.0.1:8081 devbox",
          attachSnippet: '{"type":"lldb","request":"attach","pid":4100}',
        },
        {
          id: "manifest:45123",
          status: "stopped",
          name: "rust-codelldb",
          port: 45123,
          kind: "debugger",
          stack: "rust",
          tool: "codelldb",
          label: "Rust · CodeLLDB",
          debuggable: true,
          description: "On-demand CodeLLDB",
          sshTunnel: "ssh -N -L 45123:127.0.0.1:45123 devbox",
          attachSnippet: '{"type":"lldb","request":"attach","debugServer":45123}',
        },
      ],
      summary: { total: 2, running: 1, stopped: 1, debuggers: 1 },
    }),
    devServicesContext: async () => {
      ctxCalls += 1;
      return { text: "Dev-сервисы и дебаггеры (api):\n- (running) billing-http :8081" };
    },
  };

  const { root } = t$.mount(ui.DevServicesCard, { directory: "/srv/alpha/api", client });
  await t$.flush();
  await t$.flush();

  const card = $(root, ".dsv-card");
  assert.ok(card);
  assert.equal($$(card, ".dsv-row").length, 2);
  assert.ok(card.textContent.includes("billing-http"));
  assert.ok(card.textContent.includes(":8081"));
  assert.ok(card.textContent.includes("Rust · CodeLLDB"));
  assert.ok(card.textContent.includes("запущен"));
  assert.ok(card.textContent.includes("остановлен"));
  assert.ok(byText(card, "button", "SSH -L"));
  assert.ok(byText(card, "button", "Attach"));

  const ctxBtn = byText(card, "button", "В контекст");
  assert.ok(ctxBtn);
  t$.click(ctxBtn);
  await t$.flush();
  assert.equal(ctxCalls, 1);
});

test("DevServicesCard returns null and makes zero API calls for tenant", async () => {
  ui.store.me.value = { id: "t1", role: "user" };
  let calls = 0;
  const client = {
    devServices: async () => { calls += 1; return { items: [] }; },
    devServicesContext: async () => { calls += 1; return { text: "" }; },
  };

  const { root } = t$.mount(ui.DevServicesCard, { directory: "/srv/alpha/api", client });
  await t$.flush();
  assert.equal($(root, ".dsv-card"), null);
  assert.equal(calls, 0);
});
