// FEAT-21.4: L2 component tests for TerminalView, ANSI parser, WS→SSE fallback, and admin-only guards.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { $, $$, byText, createHarness, loadUI } from "./helpers/load.mjs";
import { fetchCalls, installFetch } from "./helpers/dom.mjs";

let ui, t$;
const origWS = globalThis.WebSocket;
const origES = globalThis.EventSource;

before(async () => {
  ui = await loadUI({
    TerminalView: "src/components/views/TerminalView.jsx",
    ctrlChar: "src/components/views/TerminalView.jsx#ctrlChar",
    parseAnsi: "src/lib/ansi.js#parseAnsi",
    splitUrls: "src/lib/ansi.js#splitUrls",
    ProjectView: "src/components/views/ProjectView.jsx",
    menuItems: "src/components/ChatMenu.jsx#menuItems",
  });
  t$ = createHarness(ui);
});

afterEach(() => {
  t$.cleanup();
  ui.store.me.value = null;
  globalThis.WebSocket = origWS;
  globalThis.EventSource = origES;
  installFetch();
});

const ADMIN = { id: "admin", name: "admin", role: "admin" };
const USER = { id: "u_qa", name: "qa", role: "user" };

test("ansi: SGR цвета, возврат каретки \\r и кликабельные https URL", () => {
  const lines = ui.parseAnsi("\x1b[32mOK\x1b[0m https://claude.ai/login?code=123.\r\nhello\rhi");
  assert.equal(lines.length, 2);
  assert.equal(lines[0][0].text, "OK");
  assert.match(lines[0][0].style, /color:#7ec699/);
  const parts = ui.splitUrls("visit https://claude.ai/login?code=123.");
  assert.equal(parts.find((p) => p.type === "url")?.href, "https://claude.ai/login?code=123");
  assert.equal(lines[1].map((s) => s.text).join(""), "hillo");
  assert.equal(ui.ctrlChar("c"), "\x03");
  assert.equal(ui.ctrlChar("d"), "\x04");
});

test("TerminalView: тенант редиректится на #/ без единого API-запроса и не видит кнопку Терминал в ProjectView", async () => {
  ui.store.me.value = USER;
  location.hash = "#/terminal"; window.dispatchEvent(new Event("hashchange"));
  installFetch([]);
  const h = t$.mount(ui.TerminalView);
  await t$.flush(5);
  assert.equal(h.root.innerHTML, "", "для тенанта ничего не рендерится");
  assert.equal(location.hash, "#/");
  assert.equal(fetchCalls.length, 0, "тенант не дергает API терминала");
  h.unmount();

  const p = t$.mount(ui.ProjectView, { id: "/srv/proj" });
  await t$.flush(3);
  assert.equal(p.root.textContent.includes("Терминал"), false, "у тенанта нет кнопки Терминал в проекте");
  p.unmount();

  assert.equal(ui.menuItems({ terminal: false }).some((x) => x.id === "terminal"), false);
  assert.equal(ui.menuItems({ terminal: true }).some((x) => x.id === "terminal"), true);
});

test("TerminalView: отключение TELEHARNESS_TERMINAL=0 (503) показывает понятное состояние", async () => {
  ui.store.me.value = ADMIN;
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/terminal/sessions",
      reply: () => ({ enabled: false, reason: "terminal_disabled", message: "Терминал отключён на сервере (TELEHARNESS_TERMINAL=0)", sessions: [] }),
    },
  ]);

  const { root } = t$.mount(ui.TerminalView);
  await t$.waitFor(() => /Терминал отключён на сервере/.test(root.textContent));
  assert.match(root.textContent, /TELEHARNESS_TERMINAL=0/);
});

test("TerminalView: авто-фоллбэк WS → SSE+POST, ANSI-вывод, кликабельный URL, sticky Ctrl и модалка закрытия активного процесса", async () => {
  ui.store.me.value = ADMIN;
  const sentInputs = [];
  let closedForce = null;
  let lastEs = null;

  class FailingWS {
    constructor() {
      this.readyState = 0;
      queueMicrotask(() => {
        this.readyState = 3;
        this.onerror?.();
        this.onclose?.();
      });
    }
    close() {
      this.readyState = 3;
    }
  }

  class FakeES {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      lastEs = this;
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({
          data: JSON.stringify({
            type: "snapshot",
            data: "\x1b[32mready\x1b[0m https://example.com/auth\r\n",
            meta: { id: "term_1", cwd: "/srv/repo", name: "repo", alive: true, hasForegroundChild: true, foregroundProcess: "sleep" },
          }),
        });
      });
    }
    close() {
      this.readyState = 2;
    }
  }

  globalThis.WebSocket = FailingWS;
  globalThis.EventSource = FakeES;

  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/terminal/sessions",
      reply: () => ({
        enabled: true,
        maxSessions: 4,
        defaultDir: "/srv/repo",
        sessions: [
          { id: "term_1", cwd: "/srv/repo", name: "repo", alive: true, hasForegroundChild: true, foregroundProcess: "sleep" },
        ],
      }),
    },
    { method: "POST", path: "/teleharness/api/terminal/sessions/term_1/ticket", reply: () => ({ ticket: "tk_1" }) },
    {
      method: "POST",
      path: "/teleharness/api/terminal/sessions/term_1/input",
      reply: ({ body }) => {
        sentInputs.push(body);
        return { ok: true };
      },
    },
    { method: "POST", path: "/teleharness/api/terminal/sessions/term_1/resize", reply: () => ({ ok: true }) },
    {
      method: "DELETE",
      path: "/teleharness/api/terminal/sessions/term_1",
      reply: ({ query }) => {
        closedForce = query?.force === "1";
        return { ok: true };
      },
    },
  ]);

  const { root } = t$.mount(ui.TerminalView, { wsTimeoutMs: 50 });

  // Wait for SSE fallback & snapshot render
  const pill = await t$.waitFor(() => $(root, '[data-transport="sse"]'));
  assert.equal(pill.textContent, "SSE");
  assert.ok(lastEs?.url.includes("/teleharness/api/terminal/sessions/term_1/stream"));
  const link = await t$.waitFor(() => $(root, "a.term-link"));
  assert.equal(link.getAttribute("href"), "https://example.com/auth");

  // Mobile toolbar: sticky Ctrl + character → sends \x03 and releases sticky
  const ctrlBtn = byText(root, "button", "Ctrl");
  assert.ok(ctrlBtn);
  t$.click(ctrlBtn);
  await t$.waitFor(() => ctrlBtn.getAttribute("aria-pressed") === "true");
  assert.equal(ctrlBtn.textContent, "Ctrl (вкл)");

  const input = $(root, ".term-input");
  t$.typeInto(input, "c");
  await t$.waitFor(() => sentInputs.some((x) => x.data === "\x03"));
  assert.equal(ctrlBtn.getAttribute("aria-pressed"), "false", "sticky Ctrl сбрасывается после одного символа");

  // Ctrl+C button directly
  const ctrlCBtn = byText(root, "button", "Ctrl+C");
  t$.click(ctrlCBtn);
  await t$.waitFor(() => sentInputs.filter((x) => x.data === "\x03").length >= 2);

  // Closing tab with active foreground child asks confirmation
  const closeBtn = $(root, ".term-tab-close");
  t$.click(closeBtn);
  const confirmModal = await t$.waitFor(() => document.querySelector(".modal"));
  assert.match(confirmModal.textContent, /sleep/);
  assert.equal(closedForce, null, "до подтверждения сессия не закрыта");
  t$.click(byText(confirmModal, "button", "Закрыть и завершить"));
  await t$.waitFor(() => closedForce === true);
});

test("TerminalView: кнопка «Назад» возвращает в чат (?sid=), в проект (?directory=) или в настройки компьютера", async () => {
  ui.store.me.value = ADMIN;
  installFetch([
    {
      method: "GET",
      path: "/teleharness/api/terminal/sessions",
      reply: () => ({ enabled: false, reason: "terminal_disabled", message: "off", sessions: [] }),
    },
  ]);

  // 1. From chat (?sid=...)
  location.hash = "#/terminal?directory=%2Fsrv%2Fproj&sid=ses_demo_1"; window.dispatchEvent(new Event("hashchange"));
  let h = t$.mount(ui.TerminalView);
  await t$.waitFor(() => Boolean($(h.root, 'button[aria-label="Назад"]')));
  $(h.root, 'button[aria-label="Назад"]').click();
  assert.equal(location.hash, "#/chat/ses_demo_1");
  h.unmount();

  // 2. From project (?directory=...)
  location.hash = "#/terminal?directory=%2Fsrv%2Fproj"; window.dispatchEvent(new Event("hashchange"));
  h = t$.mount(ui.TerminalView);
  await t$.waitFor(() => Boolean($(h.root, 'button[aria-label="Назад"]')));
  $(h.root, 'button[aria-label="Назад"]').click();
  assert.equal(location.hash, "#/project/%2Fsrv%2Fproj");
  h.unmount();

  // 3. Standalone (from Settings -> Computer)
  location.hash = "#/terminal"; window.dispatchEvent(new Event("hashchange"));
  h = t$.mount(ui.TerminalView);
  await t$.waitFor(() => Boolean($(h.root, 'button[aria-label="Назад"]')));
  $(h.root, 'button[aria-label="Назад"]').click();
  assert.equal(location.hash, "#/settings/computer");
  h.unmount();
});
