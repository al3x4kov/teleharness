// Stealth Browser Hub (Patchright + headful Xvfb + 20+ изолированных BrowserContext
// + CDP Page.startScreencast по требованию + интерактивный ввод + сохранение cookies storageState).
import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const DEFAULT_MAX_SESSIONS = 24;
const DEFAULT_MAX_CONTEXTS_PER_BROWSER = 12;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_ENDED_TTL_MS = 15 * 60 * 1000;
const TICKET_TTL_MS = 30 * 1000;
const MIN_FRAME_INTERVAL_MS = 90; // ~11 FPS cap (backpressure)
const MAX_RING_ENTRIES = 60;
const DEFAULT_IDLE_BROWSER_MS = 90_000; // закрываем простаивающий Chromium (SwiftShader GPU) через 90с без сессий

// Минимальные аргументы для headful Patchright под Xvfb:
// включаем ANGLE/SwiftShader WebGL (без WebGL Cloudflare Turnstile стабильно режет как бота)
// и не добавляем детектируемые флаги вроде --disable-blink-features=AutomationControlled.
const STEALTH_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--window-size=1366,860",
  "--no-first-run",
  "--no-default-browser-check",
  "--mute-audio",
];

// Кнопки мыши CDP
const VALID_BUTTONS = new Set(["left", "right", "middle", "none"]);

// Спецклавиши CDP (key -> { code, windowsVirtualKeyCode })
const SPECIAL_KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Backspace: { code: "Backspace", keyCode: 8 },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Delete: { code: "Delete", keyCode: 46 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { code: "Space", keyCode: 32, text: " " },
  " ": { code: "Space", keyCode: 32, text: " " },
};

function clamp(n, min, max) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function safeProfileName(raw) {
  const s = String(raw || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  return (s || "default").slice(0, 32);
}

export function isAllowedNavigationUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" || u.href === "about:blank";
  } catch {
    return false;
  }
}

export function findBrowserExecutable(explicitPath = "") {
  const candidates = [
    explicitPath,
    process.env.TELEHARNESS_BROWSER_EXECUTABLE,
    // Linux
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    // Windows
    process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe") : "",
    process.env["PROGRAMFILES(X86)"] ? path.join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe") : "",
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : "",
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }

  // Fallback scan in Playwright browser cache directories
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const cacheRoots = [
    home ? path.join(home, ".cache", "ms-playwright") : "",
    home && process.platform === "darwin" ? path.join(home, "Library", "Caches", "ms-playwright") : "",
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "ms-playwright") : "",
  ].filter(Boolean);

  for (const pwCache of cacheRoots) {
    try {
      const dirs = readdirSync(pwCache).filter((d) => d.startsWith("chromium-")).sort().reverse();
      for (const d of dirs) {
        const bins = process.platform === "darwin"
          ? [path.join(pwCache, d, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"), path.join(pwCache, d, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing")]
          : process.platform === "win32"
            ? [path.join(pwCache, d, "chrome-win", "chrome.exe"), path.join(pwCache, d, "chrome-win64", "chrome.exe")]
            : [path.join(pwCache, d, "chrome-linux64", "chrome"), path.join(pwCache, d, "chrome-linux", "chrome")];
        for (const bin of bins) {
          if (existsSync(bin)) return bin;
        }
      }
    } catch {}
  }
  return null;
}

function ensureSecretToken(dataDir) {
  if (!dataDir) return randomBytes(24).toString("hex");
  const tokenFile = path.join(dataDir, "browser-hub-token");
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      const existing = readFileSync(tokenFile, "utf8").trim();
      if (existing.length >= 32) return existing;
    } catch {}
    const token = randomBytes(32).toString("hex");
    const tmp = `${tokenFile}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, token + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, tokenFile);
    return token;
  } catch {
    return randomBytes(24).toString("hex");
  }
}

function timingSafeMatch(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

// Скрипт для компактного DOM-снапшота интерактивных элементов (экономит токены ИИ).
const SNAPSHOT_FN = () => {
  const MAX_ITEMS = 120;
  const sel = [
    "a[href]",
    "button",
    "input",
    "textarea",
    "select",
    "[role='button']",
    "[role='link']",
    "[role='textbox']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='tab']",
    "[contenteditable='true']",
  ].join(",");
  const nodes = Array.from(document.querySelectorAll(sel));
  const items = [];
  let refIdx = 0;
  for (const el of nodes) {
    if (items.length >= MAX_ITEMS) break;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") continue;
    refIdx += 1;
    const ref = `e${refIdx}`;
    el.setAttribute("data-th-ref", ref);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || tag;
    const label = (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.innerText ||
      el.value ||
      el.getAttribute("title") ||
      ""
    ).replace(/\s+/g, " ").trim().slice(0, 120);
    const type = el.getAttribute("type") || undefined;
    const href = tag === "a" ? (el.getAttribute("href") || "").slice(0, 160) : undefined;
    items.push({ ref, role, tag, ...(type ? { type } : {}), ...(label ? { label } : {}), ...(href ? { href } : {}) });
  }
  const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 2400);
  return {
    url: location.href,
    title: document.title || "",
    elements: items,
    textExcerpt: bodyText,
  };
};

class XvfbManager {
  #proc = null;
  #display = null;
  #starting = null;

  async ensureDisplay() {
    if (process.platform !== "linux") return null;
    if (process.env.DISPLAY) return process.env.DISPLAY;
    if (this.#display && this.#proc && !this.#proc.killed) return this.#display;
    if (this.#starting) return this.#starting;
    this.#starting = this.#start();
    try {
      return await this.#starting;
    } finally {
      this.#starting = null;
    }
  }

  async #start() {
    // Выбираем свободный X-дисплей начиная с :96 (чтобы не пересекаться с :99 marketplace chrome)
    for (let num = 96; num >= 80; num--) {
      if (existsSync(`/tmp/.X${num}-lock`)) continue;
      const disp = `:${num}`;
      const ok = await new Promise((resolve) => {
        let settled = false;
        const done = (v) => {
          if (!settled) { settled = true; resolve(v); }
        };
        let proc;
        try {
          proc = spawn("Xvfb", [disp, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"], {
            stdio: "ignore",
          });
        } catch {
          return done(false);
        }
        proc.on("error", () => done(false));
        proc.on("exit", () => {
          if (this.#proc === proc) { this.#proc = null; this.#display = null; }
          done(false);
        });
        const timer = setTimeout(() => {
          if (!proc.killed && proc.exitCode === null) {
            this.#proc = proc;
            this.#display = disp;
            done(true);
          } else {
            done(false);
          }
        }, 350);
        timer.unref?.();
      });
      if (ok) return disp;
    }
    return null;
  }

  shutdown() {
    if (this.#proc && !this.#proc.killed) {
      try { this.#proc.kill("SIGTERM"); } catch {}
    }
    this.#proc = null;
    this.#display = null;
  }
}

export function parseBrowserHeadlessEnv(env = process.env) {
  const raw = env?.TELEHARNESS_BROWSER_HEADLESS ?? "";
  const norm = String(raw).trim().toLowerCase();
  return norm === "1" || norm === "true";
}

export class BrowserHub {
  #enabled;
  #maxSessions;
  #maxContextsPerBrowser;
  #idleTimeoutMs;
  #endedTtlMs;
  #idleBrowserMs;
  #dataDir;
  #profilesDir;
  #executablePath;
  #headless;
  #driverFactory;
  #onEvent;
  #log;
  #bridgeToken;
  #xvfb = new XvfbManager();
  #browsers = []; // Array<{ browser, contexts: Set<string>, launching?: Promise, idleSince?: number|null }>
  #sessions = new Map(); // id -> SessionRecord
  #tickets = new Map(); // ticket -> { sessionId, userId, expiresAt }
  #sweepTimer = null;
  #shuttingDown = false;

  constructor({
    enabled = (process.env.TELEHARNESS_BROWSER_STREAM ?? "1") !== "0",
    maxSessions = DEFAULT_MAX_SESSIONS,
    maxContextsPerBrowser = DEFAULT_MAX_CONTEXTS_PER_BROWSER,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    endedTtlMs = DEFAULT_ENDED_TTL_MS,
    idleBrowserMs = DEFAULT_IDLE_BROWSER_MS,
    dataDir = null,
    executablePath = "",
    headless = parseBrowserHeadlessEnv(process.env),
    driver = null,
    onEvent = null,
    log = () => {},
  } = {}) {
    this.#enabled = Boolean(enabled);
    this.#maxSessions = Math.max(1, Number(maxSessions) || DEFAULT_MAX_SESSIONS);
    this.#maxContextsPerBrowser = Math.max(1, Number(maxContextsPerBrowser) || DEFAULT_MAX_CONTEXTS_PER_BROWSER);
    this.#idleTimeoutMs = Math.max(5_000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
    this.#endedTtlMs = Math.max(10_000, Number(endedTtlMs) || DEFAULT_ENDED_TTL_MS);
    this.#idleBrowserMs = Math.max(50, Number(idleBrowserMs) || DEFAULT_IDLE_BROWSER_MS);
    this.#dataDir = dataDir;
    this.#profilesDir = dataDir ? path.join(dataDir, "browser-profiles") : null;
    this.#executablePath = executablePath || findBrowserExecutable() || "";
    this.#headless = Boolean(headless);
    this.#driverFactory = driver
      ? async () => driver
      : async () => {
          const mod = await import("patchright-core");
          return mod.chromium;
        };
    this.#onEvent = typeof onEvent === "function" ? onEvent : null;
    this.#log = typeof log === "function" ? log : () => {};
    this.#bridgeToken = ensureSecretToken(dataDir);

    this.#sweepTimer = setInterval(() => this.#sweep(), 15_000);
    this.#sweepTimer.unref?.();
  }

  getBridgeToken() {
    return this.#bridgeToken;
  }

  verifyBridgeToken(token) {
    return timingSafeMatch(token, this.#bridgeToken);
  }

  status() {
    const activeCount = this.#activeSessions().length;
    const totalCount = this.#sessions.size;
    return {
      enabled: this.#enabled,
      engine: "patchright",
      headful: !this.#headless,
      executableFound: Boolean(this.#executablePath),
      maxSessions: this.#maxSessions,
      activeSessions: activeCount,
      totalSessions: totalCount,
      browsersRunning: this.#browsers.length,
      savedProfiles: this.listSavedProfiles(),
    };
  }

  listSavedProfiles() {
    if (!this.#profilesDir) return [];
    try {
      return readdirSync(this.#profilesDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.replace(/\.json$/, ""))
        .sort();
    } catch {
      return [];
    }
  }

  #activeSessions() {
    const out = [];
    for (const s of this.#sessions.values()) {
      if (s.status === "active") out.push(s);
    }
    return out;
  }

  #summary(s, { includeFrame = false } = {}) {
    return {
      id: s.id,
      chatSessionId: s.chatSessionId || null,
      label: s.label || "",
      status: s.status, // "active" | "ended"
      url: s.url || "about:blank",
      title: s.title || "",
      viewport: { ...s.viewport },
      viewerCount: s.viewers.size,
      hasFrame: Boolean(s.lastFrame),
      ...(includeFrame && s.lastFrame ? { lastFrame: s.lastFrame } : {}),
      createdAt: s.createdAt,
      lastActivityAt: s.lastActivityAt,
      endedAt: s.endedAt || null,
      endReason: s.endReason || null,
      endedReason: s.endReason || null,
      profileName: s.profileName || null,
    };
  }

  #emitHubEvent(event, session) {
    if (!this.#onEvent) return;
    try {
      this.#onEvent({
        type: "teleharness.browser.session",
        properties: {
          event,
          session: this.#summary(session),
        },
      });
    } catch {}
  }

  list({ chatSessionId = null, includeEnded = true } = {}) {
    const out = [];
    for (const s of this.#sessions.values()) {
      if (!includeEnded && s.status !== "active") continue;
      if (chatSessionId && s.chatSessionId !== chatSessionId) continue;
      out.push(this.#summary(s));
    }
    return out.sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
  }

  get(id) {
    return this.#sessions.get(String(id || "")) || null;
  }

  getSummary(id) {
    const s = this.get(id);
    return s ? this.#summary(s, { includeFrame: true }) : null;
  }

  #pendingCreates = 0;

  async #acquireBrowser(sid) {
    // Синхронно резервируем слот в существующем или уже запускающемся браузере,
    // чтобы 20 одновременных createSession() делили пул, а не плодили 20 процессов Chromium.
    for (const slot of this.#browsers) {
      if (slot.failed) continue;
      if (slot.browser && slot.browser.isConnected?.() === false) continue;
      if (slot.contexts.size < this.#maxContextsPerBrowser) {
        slot.contexts.add(sid);
        slot.idleSince = null;
        if (slot.launching) await slot.launching;
        if (slot.browser && slot.browser.isConnected?.() !== false) return slot;
        slot.contexts.delete(sid);
        if (slot.contexts.size === 0) slot.idleSince = Date.now();
      }
    }

    const slot = { browser: null, contexts: new Set([sid]), launching: null, failed: false, idleSince: null };
    this.#browsers.push(slot);

    slot.launching = (async () => {
      const chromium = await this.#driverFactory();
      let useHeadless = this.#headless;
      const launchEnv = { ...process.env };
      if (!useHeadless && process.platform === "linux" && !launchEnv.DISPLAY) {
        const disp = await this.#xvfb.ensureDisplay();
        if (disp) {
          launchEnv.DISPLAY = disp;
        } else {
          useHeadless = true;
          this.#log("[browser-hub] Xvfb unavailable, falling back to headless mode");
        }
      }

      const opts = {
        headless: useHeadless,
        args: [...STEALTH_ARGS],
        env: launchEnv,
      };
      if (this.#executablePath) opts.executablePath = this.#executablePath;

      const browser = await chromium.launch(opts);
      slot.browser = browser;
      browser.on?.("disconnected", () => {
        this.#browsers = this.#browsers.filter((b) => b !== slot);
      });
      return browser;
    })();

    try {
      await slot.launching;
      slot.launching = null;
      return slot;
    } catch (err) {
      slot.failed = true;
      slot.launching = null;
      slot.contexts.delete(sid);
      this.#browsers = this.#browsers.filter((b) => b !== slot);
      throw err;
    }
  }

  async createSession({
    id = null,
    chatSessionId = null,
    label = "",
    viewport = DEFAULT_VIEWPORT,
    useSavedCookies = true,
    profileName = "default",
    userAgent = null,
  } = {}) {
    if (!this.#enabled) {
      return { ok: false, status: 503, code: "browser_disabled", error: "Стриминг браузера отключён" };
    }
    if (this.#shuttingDown) {
      return { ok: false, status: 503, code: "shutting_down", error: "Сервер завершает работу" };
    }
    const active = this.#activeSessions();
    if (active.length + this.#pendingCreates >= this.#maxSessions) {
      return {
        ok: false,
        status: 429,
        code: "max_sessions",
        error: `Достигнут лимит параллельных сессий браузера (${this.#maxSessions})`,
        sessions: active.map((s) => this.#summary(s)),
      };
    }

    const sid = id && /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : `bs_${randomBytes(8).toString("hex")}`;
    if (this.#sessions.has(sid)) {
      return { ok: false, status: 409, code: "duplicate_session", error: "Сессия с таким ID уже существует" };
    }

    const vp = {
      width: clamp(viewport?.width ?? DEFAULT_VIEWPORT.width, 320, 1920),
      height: clamp(viewport?.height ?? DEFAULT_VIEWPORT.height, 240, 1200),
    };

    this.#pendingCreates += 1;
    let slot;
    let context;
    let page;
    let cdp;
    const safeProf = safeProfileName(profileName);
    let loadedProfile = null;
    try {
      slot = await this.#acquireBrowser(sid);
      const ctxOpts = { viewport: vp };
      if (userAgent && typeof userAgent === "string") ctxOpts.userAgent = userAgent;
      // Если пользователь ранее нажал «Сохранить cookies», подгружаем профиль по умолчанию
      // автоматически (если не передано явно useSavedCookies: false), чтобы не логиниться заново.
      if (useSavedCookies !== false && this.#profilesDir) {
        const pf = path.join(this.#profilesDir, `${safeProf}.json`);
        try {
          ctxOpts.storageState = JSON.parse(readFileSync(pf, "utf8"));
          loadedProfile = safeProf;
        } catch {}
      }
      context = await slot.browser.newContext(ctxOpts);
      page = await context.newPage();
      cdp = await context.newCDPSession(page);
    } catch (err) {
      slot?.contexts.delete(sid);
      if (slot && slot.contexts.size === 0) slot.idleSince = Date.now();
      try { await context?.close?.(); } catch {}
      return { ok: false, status: 500, code: "launch_failed", error: err?.message || "Не удалось запустить сессию браузера" };
    } finally {
      this.#pendingCreates = Math.max(0, this.#pendingCreates - 1);
    }

    const now = Date.now();
    const rec = {
      id: sid,
      chatSessionId: chatSessionId ? String(chatSessionId) : null,
      label: String(label || "").slice(0, 160),
      status: "active",
      url: "about:blank",
      title: "",
      viewport: vp,
      profileName: loadedProfile,
      slot,
      context,
      page,
      cdp,
      attachedPages: new WeakSet(),
      viewers: new Map(), // viewerId -> { send, onClose, mode }
      screencastMode: null, // null | "preview" | "fullscreen"
      lastFrame: null, // { data: base64, mime: "image/jpeg", width, height, ts }
      lastFrameSentAt: 0,
      cursor: { x: Math.round(vp.width * 0.5), y: Math.round(vp.height * 0.5) },
      inputQueue: Promise.resolve(),
      consoleLogs: [],
      networkLogs: [],
      createdAt: now,
      lastActivityAt: now,
      endedAt: null,
      endReason: null,
      ending: false,
    };

    this.#attachPageListeners(rec, page);
    this.#attachCdp(rec, cdp);

    this.#sessions.set(sid, rec);
    this.#emitHubEvent("created", rec);
    return { ok: true, session: this.#summary(rec) };
  }

  #attachPageListeners(rec, page) {
    if (!page || rec.attachedPages?.has(page)) return;
    rec.attachedPages?.add(page);
    const pushRing = (arr, item) => {
      arr.push(item);
      if (arr.length > MAX_RING_ENTRIES) arr.shift();
    };
    page.on?.("framenavigated", (frame) => {
      try {
        if (rec.page === page && frame === page.mainFrame?.()) {
          rec.url = frame.url?.() || rec.url;
          rec.lastActivityAt = Date.now();
          page.title?.().then((t) => {
            if (rec.page === page && typeof t === "string") rec.title = t;
            if (rec.page === page) this.#broadcastMeta(rec);
          }).catch(() => {
            if (rec.page === page) this.#broadcastMeta(rec);
          });
        }
      } catch {}
    });
    page.on?.("console", (msg) => {
      try {
        pushRing(rec.consoleLogs, {
          type: msg.type?.() || "log",
          text: String(msg.text?.() || "").slice(0, 500),
          ts: Date.now(),
        });
      } catch {}
    });
    page.on?.("response", (resp) => {
      try {
        pushRing(rec.networkLogs, {
          url: String(resp.url?.() || "").slice(0, 300),
          status: resp.status?.() ?? 0,
          method: resp.request?.()?.method?.() || "GET",
          ts: Date.now(),
        });
      } catch {}
    });
    page.on?.("close", () => {
      if (rec.status !== "active" || rec.ending) return;
      const remaining = rec.context?.pages?.()?.filter((p) => p !== page) || [];
      if (remaining.length === 0) {
        void this.endSession(rec.id, "page_closed");
      } else if (rec.page === page) {
        void this.#switchActivePage(rec, remaining[0]).catch(() => {});
      }
    });
  }

  #attachCdp(rec, cdp) {
    rec.cdp = cdp;
    cdp?.on?.("Page.screencastFrame", (evt) => {
      void this.#handleScreencastFrame(rec, evt, cdp);
    });
  }

  async #switchActivePage(rec, nextPage) {
    if (!rec || !nextPage || rec.status !== "active" || !rec.context) return;
    const oldCdp = rec.cdp;
    if (oldCdp) {
      if (rec.screencastMode) {
        await oldCdp.send?.("Page.stopScreencast").catch(() => {});
        rec.screencastMode = null;
      }
      await oldCdp.detach?.().catch(() => {});
    }
    rec.page = nextPage;
    this.#attachPageListeners(rec, nextPage);
    await nextPage.bringToFront?.().catch(() => {});
    const newCdp = await rec.context.newCDPSession(nextPage);
    this.#attachCdp(rec, newCdp);
    rec.url = nextPage.url?.() || rec.url;
    rec.title = (await nextPage.title?.().catch(() => "")) || "";
    this.#broadcastMeta(rec);
    await this.#syncScreencast(rec);
  }

  async #handleScreencastFrame(rec, evt, sourceCdp = null) {
    if (!evt || !evt.data) return;
    if (sourceCdp && sourceCdp !== rec.cdp) return;
    if (rec.status !== "active" || rec.viewers.size === 0) return;
    if (evt.sessionId != null) {
      rec.cdp?.send?.("Page.screencastFrameAck", { sessionId: evt.sessionId }).catch(() => {});
    }
    const now = Date.now();
    const frame = {
      data: evt.data,
      mime: "image/jpeg",
      width: evt.metadata?.deviceWidth || rec.viewport.width,
      height: evt.metadata?.deviceHeight || rec.viewport.height,
      ts: now,
    };
    rec.lastFrame = frame;
    if (now - rec.lastFrameSentAt < MIN_FRAME_INTERVAL_MS) return;
    rec.lastFrameSentAt = now;
    this.#broadcastToViewers(rec, {
      type: "frame",
      sessionId: rec.id,
      data: frame.data,
      mime: frame.mime,
      width: frame.width,
      height: frame.height,
      ts: frame.ts,
    });
  }

  #broadcastToViewers(rec, evt) {
    for (const v of rec.viewers.values()) {
      try { v.send(evt); } catch {}
    }
  }

  #broadcastMeta(rec) {
    this.#broadcastToViewers(rec, {
      type: "meta",
      session: this.#summary(rec),
    });
    this.#emitHubEvent("updated", rec);
  }

  async #syncScreencast(rec) {
    if (rec.status !== "active" || !rec.cdp) return;
    const wantMode = rec.viewers.size === 0
      ? null
      : Array.from(rec.viewers.values()).some((v) => v.mode === "fullscreen")
        ? "fullscreen"
        : "preview";

    if (wantMode === rec.screencastMode) return;

    if (rec.screencastMode) {
      await rec.cdp.send?.("Page.stopScreencast").catch(() => {});
      rec.screencastMode = null;
    }

    if (wantMode) {
      const cfg = wantMode === "fullscreen"
        ? { format: "jpeg", quality: 75, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 }
        : { format: "jpeg", quality: 60, maxWidth: 960, maxHeight: 600, everyNthFrame: 2 };
      rec.screencastMode = wantMode;
      try {
        await rec.cdp.send?.("Page.startScreencast", cfg);
      } catch {
        rec.screencastMode = null;
      }
      // Начальный кадр, чтобы при раскрытии на статичной странице сразу была картинка
      if (!rec.lastFrame) {
        void this.#captureOnce(rec);
      }
    }
  }

  async #captureOnce(rec) {
    if (!rec.cdp || rec.status !== "active") return null;
    try {
      const res = await rec.cdp.send?.("Page.captureScreenshot", { format: "jpeg", quality: 65 });
      if (res?.data) {
        const frame = {
          data: res.data,
          mime: "image/jpeg",
          width: rec.viewport.width,
          height: rec.viewport.height,
          ts: Date.now(),
        };
        rec.lastFrame = frame;
        rec.lastFrameSentAt = frame.ts;
        this.#broadcastToViewers(rec, {
          type: "frame",
          sessionId: rec.id,
          data: frame.data,
          mime: frame.mime,
          width: frame.width,
          height: frame.height,
          ts: frame.ts,
        });
        return frame;
      }
    } catch {}
    return null;
  }

  subscribe(id, { send, onClose = null, mode = "preview" } = {}) {
    const rec = this.get(id);
    if (!rec) return null;
    const viewerId = randomBytes(6).toString("hex");
    const safeMode = mode === "fullscreen" ? "fullscreen" : "preview";
    rec.viewers.set(viewerId, { send, onClose, mode: safeMode });

    // Первичные события для подключившегося зрителя
    try {
      send({ type: "meta", session: this.#summary(rec) });
      if (rec.lastFrame) {
        send({
          type: "frame",
          sessionId: rec.id,
          data: rec.lastFrame.data,
          mime: rec.lastFrame.mime,
          width: rec.lastFrame.width,
          height: rec.lastFrame.height,
          ts: rec.lastFrame.ts,
        });
      }
      if (rec.status === "ended") {
        send({
          type: "ended",
          sessionId: rec.id,
          reason: rec.endReason || "closed",
          endedAt: rec.endedAt || Date.now(),
          session: this.#summary(rec),
        });
      }
    } catch {}

    if (rec.status === "active") {
      void this.#syncScreencast(rec);
      this.#emitHubEvent("viewer", rec);
    }

    return {
      setMode: (nextMode) => {
        const entry = rec.viewers.get(viewerId);
        if (!entry) return;
        entry.mode = nextMode === "fullscreen" ? "fullscreen" : "preview";
        void this.#syncScreencast(rec);
      },
      unsubscribe: () => {
        if (!rec.viewers.delete(viewerId)) return;
        void this.#syncScreencast(rec);
        if (rec.status === "active") this.#emitHubEvent("viewer", rec);
      },
    };
  }

  issueTicket(sessionId, userId) {
    const rec = this.get(sessionId);
    if (!rec) return null;
    const ticket = randomBytes(24).toString("hex");
    const expiresAt = Date.now() + TICKET_TTL_MS;
    this.#tickets.set(ticket, { sessionId: rec.id, userId: String(userId || ""), expiresAt });
    return { ticket, expiresAt };
  }

  consumeTicket(ticket, sessionId, userId) {
    if (!ticket) return false;
    const entry = this.#tickets.get(String(ticket));
    this.#tickets.delete(String(ticket));
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) return false;
    return entry.sessionId === String(sessionId || "") && entry.userId === String(userId || "");
  }

  // Плавный подвод курсора перед кликом/нажатием — необходим для интерактивных проверок
  // вроде Cloudflare Turnstile (особенно при тапе с мобильного, где нет предварительного hover).
  async #moveMouseNaturally(rec, targetX, targetY) {
    const startX = Number.isFinite(rec.cursor?.x) ? rec.cursor.x : Math.max(10, targetX - 80);
    const startY = Number.isFinite(rec.cursor?.y) ? rec.cursor.y : Math.max(10, targetY + 30);
    const dx = targetX - startX;
    const dy = targetY - startY;
    const dist = Math.hypot(dx, dy);
    if (dist <= 4) {
      await rec.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: targetX, y: targetY, button: "none" });
      rec.cursor = { x: targetX, y: targetY };
      return;
    }
    const steps = Math.min(8, Math.max(4, Math.round(dist / 45)));
    for (let i = 1; i <= steps; i++) {
      if (rec.status !== "active" || !rec.cdp) return;
      const t = i / steps;
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const arc = Math.sin(t * Math.PI) * Math.min(14, dist * 0.06);
      const mx = Math.round(clamp(startX + dx * ease, 0, rec.viewport.width));
      const my = Math.round(clamp(startY + dy * ease + arc, 0, rec.viewport.height));
      await rec.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my, button: "none" });
      if (i < steps) await new Promise((r) => setTimeout(r, 12));
    }
    rec.cursor = { x: targetX, y: targetY };
  }

  // Интерактивный ввод пользователя (из полноэкранного режима) — без логирования!
  async dispatchInput(id, action) {
    const rec = this.get(id);
    if (!rec) return { ok: false, status: 404, code: "session_not_found", error: "Сессия браузера не найдена" };
    if (rec.status !== "active") return { ok: false, status: 409, code: "session_ended", error: "Стрим уже завершён" };
    if (!action || typeof action !== "object") return { ok: false, status: 400, error: "Некорректная команда ввода" };

    // Сериализуем ввод по сессии, чтобы плавный подвод mousedown всегда завершался до mouseup.
    const run = async () => this.#dispatchInputSerial(rec, action);
    const next = (rec.inputQueue || Promise.resolve()).then(run, run);
    rec.inputQueue = next.catch(() => {});
    return next;
  }

  async #dispatchInputSerial(rec, action) {
    if (rec.status !== "active" || !rec.cdp) {
      return { ok: false, status: 409, code: "session_ended", error: "Стрим уже завершён" };
    }

    rec.lastActivityAt = Date.now();
    const kind = String(action.kind || action.type || "").toLowerCase();
    const toPx = (nx, ny) => {
      const xNum = Number(nx);
      const yNum = Number(ny);
      const isNorm = Number.isFinite(xNum) && Number.isFinite(yNum) && xNum >= 0 && xNum <= 1 && yNum >= 0 && yNum <= 1;
      if (isNorm) {
        return {
          x: Math.round(xNum * rec.viewport.width),
          y: Math.round(yNum * rec.viewport.height),
        };
      }
      return {
        x: Math.round(clamp(Number.isFinite(xNum) ? xNum : 0, 0, rec.viewport.width)),
        y: Math.round(clamp(Number.isFinite(yNum) ? yNum : 0, 0, rec.viewport.height)),
      };
    };

    try {
      switch (kind) {
        case "click": {
          const { x, y } = toPx(action.x, action.y);
          const button = VALID_BUTTONS.has(action.button) ? action.button : "left";
          const clickCount = clamp(action.clickCount ?? 1, 1, 3);
          await this.#moveMouseNaturally(rec, x, y);
          await new Promise((r) => setTimeout(r, 35));
          await rec.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount });
          await new Promise((r) => setTimeout(r, 65));
          await rec.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount });
          rec.cursor = { x, y };
          break;
        }
        case "mousedown":
        case "mouseup":
        case "mousemove": {
          const { x, y } = toPx(action.x, action.y);
          const map = { mousedown: "mousePressed", mouseup: "mouseReleased", mousemove: "mouseMoved" };
          const button = VALID_BUTTONS.has(action.button) ? action.button : (kind === "mousemove" ? "none" : "left");
          if (kind === "mousedown") {
            await this.#moveMouseNaturally(rec, x, y);
            await new Promise((r) => setTimeout(r, 20));
          }
          await rec.cdp.send("Input.dispatchMouseEvent", {
            type: map[kind],
            x,
            y,
            button,
            clickCount: kind === "mousemove" ? 0 : 1,
          });
          rec.cursor = { x, y };
          break;
        }
        case "wheel": {
          const { x, y } = toPx(action.x ?? 0.5, action.y ?? 0.5);
          await rec.cdp.send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x,
            y,
            deltaX: clamp(action.deltaX ?? 0, -2000, 2000),
            deltaY: clamp(action.deltaY ?? 0, -2000, 2000),
          });
          rec.cursor = { x, y };
          break;
        }
        case "text":
        case "type": {
          const text = String(action.text ?? "").slice(0, 4096);
          if (text) await rec.cdp.send("Input.insertText", { text });
          break;
        }
        case "key":
        case "keydown":
        case "keyup": {
          const key = String(action.key || "");
          if (!key || key.length > 32) return { ok: false, status: 400, error: "Некорректная клавиша" };
          const spec = SPECIAL_KEYS[key];
          const modifiers = clamp(action.modifiers ?? 0, 0, 15);
          const base = {
            key: key === "Space" ? " " : key,
            code: spec?.code || String(action.code || ""),
            windowsVirtualKeyCode: spec?.keyCode || (key.length === 1 ? key.charCodeAt(0) : 0),
            modifiers,
            ...(spec?.text ? { text: spec.text } : key.length === 1 ? { text: key } : {}),
          };
          if (kind === "keydown") {
            await rec.cdp.send("Input.dispatchKeyEvent", { type: base.text ? "keyDown" : "rawKeyDown", ...base });
          } else if (kind === "keyup") {
            await rec.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
          } else {
            await rec.cdp.send("Input.dispatchKeyEvent", { type: base.text ? "keyDown" : "rawKeyDown", ...base });
            await rec.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
          }
          break;
        }
        case "navigate": {
          const url = String(action.url || "").trim();
          if (!isAllowedNavigationUrl(url)) {
            return { ok: false, status: 400, error: "Разрешены только http:// и https:// URL" };
          }
          await rec.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
          rec.url = rec.page.url?.() || url;
          rec.title = (await rec.page.title?.().catch(() => "")) || rec.title;
          this.#broadcastMeta(rec);
          break;
        }
        case "back": {
          await rec.page.goBack?.({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
          rec.url = rec.page.url?.() || rec.url;
          rec.title = (await rec.page.title?.().catch(() => "")) || rec.title;
          this.#broadcastMeta(rec);
          break;
        }
        case "forward": {
          await rec.page.goForward?.({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
          rec.url = rec.page.url?.() || rec.url;
          rec.title = (await rec.page.title?.().catch(() => "")) || rec.title;
          this.#broadcastMeta(rec);
          break;
        }
        case "reload": {
          await rec.page.reload?.({ waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
          rec.url = rec.page.url?.() || rec.url;
          rec.title = (await rec.page.title?.().catch(() => "")) || rec.title;
          this.#broadcastMeta(rec);
          break;
        }
        default:
          return { ok: false, status: 400, error: `Неизвестный тип ввода: ${kind}` };
      }

      if (rec.viewers.size > 0) {
        void this.#captureOnce(rec);
        if (kind === "click" || kind === "mouseup") {
          const t = setTimeout(() => {
            if (rec.status === "active" && rec.viewers.size > 0) {
              void this.#captureOnce(rec);
            }
          }, 400);
          t.unref?.();
        }
      }
      return { ok: true, url: rec.url, title: rec.title };
    } catch (err) {
      return { ok: false, status: 500, error: err?.message || "Ошибка ввода в браузер" };
    }
  }

  async saveCookies(id, profileName = "default") {
    const rec = this.get(id);
    if (!rec) return { ok: false, status: 404, code: "session_not_found", error: "Сессия браузера не найдена" };
    if (rec.status !== "active" || !rec.context) {
      return { ok: false, status: 409, code: "session_ended", error: "Сессия уже завершена" };
    }
    if (!this.#profilesDir) {
      return { ok: false, status: 503, error: "Хранилище профилей не настроено" };
    }
    const safeProf = safeProfileName(profileName);
    const state = await rec.context.storageState();
    mkdirSync(this.#profilesDir, { recursive: true, mode: 0o700 });
    const target = path.join(this.#profilesDir, `${safeProf}.json`);
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: "wx" });
    renameSync(tmp, target);
    rec.profileName = safeProf;
    this.#broadcastMeta(rec);
    return {
      ok: true,
      profile: safeProf,
      cookieCount: Array.isArray(state?.cookies) ? state.cookies.length : 0,
      originCount: Array.isArray(state?.origins) ? state.origins.length : 0,
    };
  }

  // Универсальный исполнитель инструментов для bin/teleharness-browser-mcp.mjs
  async execTool(id, toolName, args = {}) {
    const rec = this.get(id);
    if (!rec) return { ok: false, status: 404, code: "session_not_found", error: "Сессия браузера не найдена" };
    if (rec.status !== "active") return { ok: false, status: 409, code: "session_ended", error: "Сессия браузера завершена" };
    rec.lastActivityAt = Date.now();

    const resolveLocator = (a) => {
      if (a?.ref) return rec.page.locator(`[data-th-ref="${String(a.ref).replace(/"/g, "")}"]`).first();
      if (a?.selector) return rec.page.locator(String(a.selector)).first();
      if (a?.element) return rec.page.getByText(String(a.element)).first();
      return null;
    };

    try {
      let result;
      switch (toolName) {
        case "browser_navigate": {
          const url = String(args.url || "").trim();
          if (!isAllowedNavigationUrl(url)) {
            return { ok: false, status: 400, error: "Разрешены только http:// и https:// URL" };
          }
          await rec.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
          rec.url = rec.page.url?.() || url;
          rec.title = (await rec.page.title?.().catch(() => "")) || "";
          this.#broadcastMeta(rec);
          result = { url: rec.url, title: rec.title };
          break;
        }
        case "browser_navigate_back": {
          await rec.page.goBack?.({ waitUntil: "domcontentloaded", timeout: 15_000 });
          rec.url = rec.page.url?.() || rec.url;
          rec.title = (await rec.page.title?.().catch(() => "")) || "";
          this.#broadcastMeta(rec);
          result = { url: rec.url, title: rec.title };
          break;
        }
        case "browser_snapshot": {
          const snap = await rec.page.evaluate(SNAPSHOT_FN);
          rec.url = snap?.url || rec.url;
          rec.title = snap?.title || rec.title;
          result = snap;
          break;
        }
        case "browser_click": {
          const btn = VALID_BUTTONS.has(args.button) ? args.button : "left";
          const loc = resolveLocator(args);
          if (!loc) return { ok: false, status: 400, error: "Требуется ref, selector или element" };
          try {
            await loc.click({ timeout: 15_000, button: btn });
          } catch (clickErr) {
            // Если ref устарел после ре-рендера, но передан fallback selector/element — пробуем его.
            if (args?.ref && (args?.selector || args?.element)) {
              const fb = resolveLocator({ selector: args.selector, element: args.element });
              if (fb) {
                await fb.click({ timeout: 10_000, button: btn });
              } else {
                throw clickErr;
              }
            } else if (args?.ref) {
              return {
                ok: false,
                status: 400,
                code: "stale_ref",
                error: `Элемент ref="${args.ref}" не найден (DOM обновился). Вызовите browser_snapshot для актуальных ref. (${clickErr?.message || "timeout"})`,
              };
            } else {
              throw clickErr;
            }
          }
          rec.url = rec.page.url?.() || rec.url;
          result = { clicked: true, url: rec.url };
          break;
        }
        case "browser_hover": {
          const loc = resolveLocator(args);
          if (!loc) return { ok: false, status: 400, error: "Требуется ref, selector или element" };
          await loc.hover({ timeout: 15_000 });
          result = { hovered: true };
          break;
        }
        case "browser_type": {
          const loc = resolveLocator(args);
          const text = String(args.text ?? "");
          if (loc) {
            if (args.slowly) await loc.pressSequentially(text, { delay: 30, timeout: 15_000 });
            else await loc.fill(text, { timeout: 15_000 });
          } else {
            await rec.cdp.send("Input.insertText", { text });
          }
          if (args.submit) await rec.page.keyboard?.press?.("Enter");
          result = { typed: true };
          break;
        }
        case "browser_press_key": {
          const key = String(args.key || "");
          if (!key) return { ok: false, status: 400, error: "Требуется key" };
          await rec.page.keyboard?.press?.(key);
          result = { pressed: key };
          break;
        }
        case "browser_select_option": {
          const loc = resolveLocator(args);
          if (!loc) return { ok: false, status: 400, error: "Требуется ref или selector" };
          const values = Array.isArray(args.values) ? args.values : [String(args.value ?? "")];
          const selected = await loc.selectOption(values, { timeout: 15_000 });
          result = { selected };
          break;
        }
        case "browser_fill_form": {
          const fields = Array.isArray(args.fields) ? args.fields : [];
          for (const f of fields) {
            const loc = resolveLocator(f);
            if (!loc) continue;
            if (f.type === "checkbox") {
              if (f.value) await loc.check({ timeout: 10_000 });
              else await loc.uncheck({ timeout: 10_000 });
            } else {
              await loc.fill(String(f.value ?? ""), { timeout: 10_000 });
            }
          }
          result = { filled: fields.length };
          break;
        }
        case "browser_wait_for": {
          if (args.time) {
            await new Promise((r) => setTimeout(r, clamp(Number(args.time) * 1000, 50, 30_000)));
          } else if (args.text) {
            await rec.page.getByText(String(args.text)).first().waitFor({ state: "visible", timeout: 15_000 });
          } else if (args.textGone) {
            await rec.page.getByText(String(args.textGone)).first().waitFor({ state: "hidden", timeout: 15_000 });
          }
          result = { ok: true };
          break;
        }
        case "browser_evaluate": {
          const fnSrc = String(args.function || args.expression || "");
          if (!fnSrc) return { ok: false, status: 400, error: "Требуется function" };
          const expr = `(() => { const __r = (${fnSrc}); return typeof __r === "function" ? __r() : __r; })()`;
          const runEval = () => rec.page.evaluate(expr);
          let val;
          try {
            val = await runEval();
          } catch (evalErr) {
            const msg = String(evalErr?.message || "");
            if (/Execution context was destroyed|Cannot find context/i.test(msg)) {
              // Навигация/редирект уничтожил контекст — дожидаемся загрузки и повторяем 1 раз.
              await rec.page.waitForLoadState?.("domcontentloaded", { timeout: 3000 }).catch(() => {});
              await new Promise((r) => setTimeout(r, 150));
              val = await runEval();
            } else if (/Failed to parse URL/i.test(msg) && (rec.page.url?.() || rec.url) === "about:blank") {
              throw new Error(`${msg} (страница сейчас about:blank — сначала откройте сайт через browser_navigate)`);
            } else {
              throw evalErr;
            }
          }
          result = { value: val };
          break;
        }
        case "browser_take_screenshot": {
          const buf = await rec.page.screenshot({ type: args.type === "png" ? "png" : "jpeg", quality: args.type === "png" ? undefined : 75, fullPage: Boolean(args.fullPage) });
          const b64 = Buffer.isBuffer(buf) ? buf.toString("base64") : String(buf || "");
          result = { mime: args.type === "png" ? "image/png" : "image/jpeg", data: b64 };
          break;
        }
        case "browser_resize": {
          const width = clamp(args.width ?? DEFAULT_VIEWPORT.width, 320, 1920);
          const height = clamp(args.height ?? DEFAULT_VIEWPORT.height, 240, 1200);
          await rec.page.setViewportSize?.({ width, height });
          rec.viewport = { width, height };
          this.#broadcastMeta(rec);
          result = { viewport: rec.viewport };
          break;
        }
        case "browser_tabs": {
          const pages = rec.context.pages?.() || [rec.page];
          const action = String(args.action || "list");
          if (action === "new") {
            const p = await rec.context.newPage();
            await this.#switchActivePage(rec, p);
          } else if (action === "select" && Number.isInteger(args.index) && pages[args.index]) {
            await this.#switchActivePage(rec, pages[args.index]);
          } else if (action === "close") {
            const idx = Number.isInteger(args.index) ? args.index : pages.indexOf(rec.page);
            if (pages.length > 1 && pages[idx]) {
              const closingActive = pages[idx] === rec.page;
              await pages[idx].close();
              const rest = rec.context.pages?.() || [];
              if (closingActive && rest[0]) {
                await this.#switchActivePage(rec, rest[0]);
              }
            }
          }
          const current = rec.context.pages?.() || [rec.page];
          result = {
            tabs: await Promise.all(current.map(async (p, i) => ({
              index: i,
              active: p === rec.page,
              url: p.url?.() || "",
              title: (await p.title?.().catch(() => "")) || "",
            }))),
          };
          break;
        }
        case "browser_console_messages": {
          result = { messages: rec.consoleLogs.slice(-30) };
          break;
        }
        case "browser_network_requests": {
          result = { requests: rec.networkLogs.slice(-30) };
          break;
        }
        case "browser_close": {
          await this.endSession(id, "agent_closed");
          return { ok: true, result: { closed: true, sessionId: id }, session: this.getSummary(id) };
        }
        default:
          return { ok: false, status: 400, error: `Неизвестный инструмент браузера: ${toolName}` };
      }

      if (rec.viewers.size > 0 && rec.status === "active") {
        void this.#captureOnce(rec);
      }
      return { ok: true, result, session: this.#summary(rec) };
    } catch (err) {
      return { ok: false, status: 422, code: "tool_error", error: err?.message || `Ошибка выполнения ${toolName}` };
    }
  }

  async endSession(id, reason = "closed") {
    const rec = this.get(id);
    if (!rec) return { ok: false, status: 404, error: "Сессия браузера не найдена" };
    if (rec.status === "ended" || rec.ending) {
      return { ok: true, session: this.#summary(rec) };
    }
    rec.ending = true;
    try {
      // Финальный кадр для показа в уведомлении «Стрим завершён»
      if (rec.cdp && (!rec.lastFrame || Date.now() - rec.lastFrame.ts > 500)) {
        await this.#captureOnce(rec);
      }
      if (rec.screencastMode) {
        await rec.cdp?.send?.("Page.stopScreencast").catch(() => {});
        rec.screencastMode = null;
      }
      await rec.cdp?.detach?.().catch(() => {});
      await rec.context?.close?.().catch(() => {});
    } finally {
      rec.slot?.contexts?.delete(rec.id);
      if (rec.slot && rec.slot.contexts.size === 0) {
        rec.slot.idleSince = Date.now();
      }
      rec.cdp = null;
      rec.page = null;
      rec.context = null;
      rec.consoleLogs = [];
      rec.networkLogs = [];
      rec.inputQueue = Promise.resolve();
      rec.status = "ended";
      rec.endedAt = Date.now();
      rec.endReason = String(reason || "closed");
      rec.ending = false;
    }

    const endedSummary = { ...this.#summary(rec), viewerCount: 0 };
    this.#broadcastToViewers(rec, {
      type: "ended",
      sessionId: rec.id,
      reason: rec.endReason,
      endedAt: rec.endedAt,
      session: endedSummary,
    });
    // Закрываем и очищаем все SSE/WS подписки — иначе зомби-стримы утекают и держат rec в памяти.
    for (const v of Array.from(rec.viewers.values())) {
      try { v.onClose?.(); } catch {}
    }
    rec.viewers.clear();

    const summary = this.#summary(rec);
    this.#emitHubEvent("ended", rec);

    // Если у процесса браузера не осталось активных контекстов — освобождаем дополнительные процессы сразу,
    // а последний простаивающий процесс (со SwiftShader GPU) закроет #sweep() через idleBrowserMs.
    if (rec.slot && rec.slot.contexts.size === 0 && this.#browsers.length > 1) {
      const slot = rec.slot;
      this.#browsers = this.#browsers.filter((b) => b !== slot);
      slot.browser?.close?.().catch(() => {});
    }
    return { ok: true, session: summary };
  }

  async endChatSessions(chatSessionId, reason = "turn_ended") {
    if (!chatSessionId) return 0;
    let count = 0;
    for (const s of this.#activeSessions()) {
      if (s.chatSessionId === String(chatSessionId)) {
        await this.endSession(s.id, reason);
        count += 1;
      }
    }
    return count;
  }

  sweep() {
    this.#sweep();
  }

  #sweep() {
    const now = Date.now();
    for (const [ticket, entry] of this.#tickets) {
      if (now > entry.expiresAt) this.#tickets.delete(ticket);
    }
    for (const rec of this.#sessions.values()) {
      if (rec.status === "active") {
        if (rec.viewers.size === 0 && now - rec.lastActivityAt > this.#idleTimeoutMs) {
          void this.endSession(rec.id, "idle_timeout");
        }
      } else if (rec.status === "ended" && rec.endedAt) {
        if (rec.viewers.size === 0 && now - rec.endedAt > this.#endedTtlMs) {
          this.#sessions.delete(rec.id);
        }
      }
    }
    for (const slot of [...this.#browsers]) {
      if (!slot.launching && slot.contexts.size === 0 && slot.idleSince && now - slot.idleSince >= this.#idleBrowserMs) {
        this.#browsers = this.#browsers.filter((b) => b !== slot);
        slot.browser?.close?.().catch(() => {});
      }
    }
  }

  async shutdown() {
    this.#shuttingDown = true;
    clearInterval(this.#sweepTimer);
    this.#sweepTimer = null;
    for (const rec of Array.from(this.#sessions.values())) {
      if (rec.status === "active") {
        await this.endSession(rec.id, "server_shutdown").catch(() => {});
      }
      for (const v of rec.viewers.values()) {
        try { v.onClose?.(); } catch {}
      }
      rec.viewers.clear();
    }
    for (const slot of this.#browsers) {
      await slot.browser?.close?.().catch(() => {});
    }
    this.#browsers = [];
    this.#xvfb.shutdown();
  }
}
