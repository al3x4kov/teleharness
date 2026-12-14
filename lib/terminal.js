// FEAT-21.4: менеджер интерактивных PTY-сессий для мобильного Web-терминала.
// Безопасность:
//  - zero disk logging: stdin/stdout никогда не пишутся на диск или в console.log;
//  - при закрытии кольцевой буфер обнуляется (fill(0));
//  - макс. 4 сессии на admin, буфер 256 КБ, backpressure при флуде (512 КБ/с),
//    idle-таймаут 30 мин (настраивается TELEHARNESS_TERMINAL_IDLE_MIN, макс. 240);
//  - process-group очистка (SIGTERM -> SIGKILL) без зомби-процессов.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HELPER_PATH = path.join(__dirname, "pty-helper.py");

export const TERMINAL_DEFAULTS = Object.freeze({
  maxSessions: 4,
  ringBytes: 256 * 1024, // 256 КБ
  frameMs: 24, // батчинг вывода для плавного UI
  floodBytesPerSec: 512 * 1024, // лимит потока на подписчика при флуде (yes)
  defaultIdleMin: 30,
  maxIdleMin: 240,
  ticketTtlMs: 30_000,
});

let cachedPythonCheck = null;
function hasPython3() {
  if (cachedPythonCheck !== null) return cachedPythonCheck;
  if (process.platform === "win32") {
    cachedPythonCheck = false;
    return false;
  }
  try {
    const r = spawnSync("python3", ["-c", "import pty, termios, fcntl"], { stdio: "ignore", timeout: 3000 });
    cachedPythonCheck = r.status === 0;
  } catch {
    cachedPythonCheck = false;
  }
  return cachedPythonCheck;
}

export function isTerminalEnabled(env = process.env) {
  if (String(env.TELEHARNESS_TERMINAL ?? "").trim() === "0") {
    return { enabled: false, reason: "terminal_disabled", message: "Веб-терминал отключён администратором (TELEHARNESS_TERMINAL=0)" };
  }
  if (process.platform === "win32") {
    return { enabled: false, reason: "platform_unsupported", message: "PTY-терминал поддерживается на Linux/macOS" };
  }
  if (!hasPython3()) {
    return { enabled: false, reason: "pty_unavailable", message: "На сервере недоступен python3 с модулем pty" };
  }
  return { enabled: true, reason: null, message: null };
}

export function parseIdleTimeoutMs(env = process.env) {
  const raw = env.TELEHARNESS_TERMINAL_IDLE_MIN;
  if (raw == null || String(raw).trim() === "") return TERMINAL_DEFAULTS.defaultIdleMin * 60_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return TERMINAL_DEFAULTS.defaultIdleMin * 60_000;
  const clamped = Math.max(1, Math.min(TERMINAL_DEFAULTS.maxIdleMin, Math.round(n)));
  return clamped * 60_000;
}

class RingBuffer {
  #chunks = [];
  #size = 0;
  #cap;
  constructor(cap = TERMINAL_DEFAULTS.ringBytes) {
    this.#cap = cap;
  }
  get size() {
    return this.#size;
  }
  push(buf) {
    if (!buf || buf.length === 0) return;
    let slice = buf;
    if (slice.length > this.#cap) {
      slice = Buffer.from(slice.subarray(slice.length - this.#cap));
    } else {
      slice = Buffer.from(slice);
    }
    this.#chunks.push(slice);
    this.#size += slice.length;
    while (this.#size > this.#cap && this.#chunks.length > 0) {
      const excess = this.#size - this.#cap;
      const head = this.#chunks[0];
      if (head.length <= excess) {
        head.fill(0);
        this.#chunks.shift();
        this.#size -= head.length;
      } else {
        const kept = Buffer.from(head.subarray(excess));
        head.fill(0);
        this.#chunks[0] = kept;
        this.#size -= excess;
      }
    }
  }
  snapshot() {
    if (this.#size === 0) return Buffer.alloc(0);
    return Buffer.concat(this.#chunks, this.#size);
  }
  wipe() {
    for (const c of this.#chunks) c.fill(0);
    this.#chunks = [];
    this.#size = 0;
  }
}

export class TerminalSession {
  #id;
  #cwd;
  #shell;
  #cols;
  #rows;
  #createdAt;
  #lastActivityAt;
  #proc;
  #ring;
  #clients = new Set();
  #pendingOut = [];
  #flushTimer = null;
  #frameMs;
  #floodBudget;
  #alive = true;
  #exitCode = null;
  #foregroundProcess = null;
  #stdoutLineBuf = "";
  #onExitCallback;

  constructor({
    id,
    cwd,
    cols = 80,
    rows = 24,
    shell = "",
    ringBytes = TERMINAL_DEFAULTS.ringBytes,
    frameMs = TERMINAL_DEFAULTS.frameMs,
    floodBytesPerSec = TERMINAL_DEFAULTS.floodBytesPerSec,
    onExit = null,
    now = () => Date.now(),
  }) {
    this.#id = id;
    this.#cwd = cwd;
    this.#shell = shell || process.env.SHELL || "/bin/bash";
    this.#cols = Math.max(16, Math.min(400, Number(cols) || 80));
    this.#rows = Math.max(4, Math.min(200, Number(rows) || 24));
    this.#createdAt = now();
    this.#lastActivityAt = this.#createdAt;
    this.#ring = new RingBuffer(ringBytes);
    this.#frameMs = frameMs;
    this.#floodBudget = floodBytesPerSec;
    this.#onExitCallback = onExit;

    this.#proc = spawn(
      "python3",
      ["-u", HELPER_PATH, "--cwd", this.#cwd, "--cols", String(this.#cols), "--rows", String(this.#rows), "--shell", this.#shell],
      {
        stdio: ["pipe", "pipe", "ignore"],
        env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
      },
    );

    this.#proc.stdout.on("data", (chunk) => this.#onHelperStdout(chunk));
    this.#proc.on("exit", (code) => this.#handleExit(code ?? 0));
    this.#proc.on("error", () => this.#handleExit(1));
  }

  get id() {
    return this.#id;
  }
  get cwd() {
    return this.#cwd;
  }
  get alive() {
    return this.#alive;
  }
  get exitCode() {
    return this.#exitCode;
  }
  get lastActivityAt() {
    return this.#lastActivityAt;
  }
  get ringSize() {
    return this.#ring.size;
  }

  info(now = Date.now()) {
    return {
      id: this.#id,
      cwd: this.#cwd,
      name: path.basename(this.#cwd) || this.#cwd,
      shell: path.basename(this.#shell),
      cols: this.#cols,
      rows: this.#rows,
      alive: this.#alive,
      exitCode: this.#exitCode,
      hasForegroundChild: Boolean(this.#foregroundProcess),
      foregroundProcess: this.#foregroundProcess,
      createdAt: this.#createdAt,
      lastActivityAt: this.#lastActivityAt,
      idleSec: Math.max(0, Math.floor((now - this.#lastActivityAt) / 1000)),
      clients: this.#clients.size,
      bufferBytes: this.#ring.size,
    };
  }

  #sendHelper(msg) {
    if (!this.#alive || !this.#proc?.stdin?.writable) return false;
    try {
      this.#proc.stdin.write(JSON.stringify(msg) + "\n");
      return true;
    } catch {
      return false;
    }
  }

  write(data) {
    if (!this.#alive) return false;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ""), "utf8");
    if (buf.length === 0) return true;
    this.#lastActivityAt = Date.now();
    return this.#sendHelper({ t: "i", d: buf.toString("base64") });
  }

  resize(cols, rows) {
    if (!this.#alive) return false;
    const c = Math.max(16, Math.min(400, Number(cols) || this.#cols));
    const r = Math.max(4, Math.min(200, Number(rows) || this.#rows));
    this.#cols = c;
    this.#rows = r;
    this.#lastActivityAt = Date.now();
    return this.#sendHelper({ t: "r", c, r });
  }

  signal(sigName = "SIGINT") {
    if (!this.#alive) return false;
    const allowed = new Set(["SIGINT", "SIGTERM", "SIGKILL", "SIGHUP"]);
    const s = allowed.has(sigName) ? sigName : "SIGTERM";
    this.#lastActivityAt = Date.now();
    return this.#sendHelper({ t: "k", s });
  }

  subscribe({ send, onClose }) {
    const sub = {
      send,
      onClose,
      winStart: Date.now(),
      winBytes: 0,
      droppedBytes: 0,
    };
    this.#clients.add(sub);
    // Send current ring buffer snapshot immediately
    const snap = this.#ring.snapshot();
    try {
      sub.send({ type: "snapshot", data: snap.toString("utf8"), meta: this.info() });
    } catch {}
    return () => {
      this.#clients.delete(sub);
    };
  }

  #onHelperStdout(chunk) {
    this.#stdoutLineBuf += chunk.toString("utf8");
    let nl = this.#stdoutLineBuf.indexOf("\n");
    while (nl !== -1) {
      const line = this.#stdoutLineBuf.slice(0, nl).trim();
      this.#stdoutLineBuf = this.#stdoutLineBuf.slice(nl + 1);
      nl = this.#stdoutLineBuf.indexOf("\n");
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.t === "o" && typeof msg.d === "string") {
        const raw = Buffer.from(msg.d, "base64");
        if (raw.length > 0) {
          this.#lastActivityAt = Date.now();
          this.#ring.push(raw);
          this.#pendingOut.push(raw);
          if (!this.#flushTimer) {
            this.#flushTimer = setTimeout(() => {
              this.#flushTimer = null;
              this.#flushOutput();
            }, this.#frameMs);
            this.#flushTimer.unref?.();
          }
        }
      } else if (msg.t === "s") {
        const fg = typeof msg.fg === "string" && msg.fg ? msg.fg : null;
        if (fg !== this.#foregroundProcess) {
          this.#foregroundProcess = fg;
          this.#broadcast({ type: "meta", meta: this.info() });
        }
      } else if (msg.t === "e") {
        this.#handleExit(Number(msg.code) || 0);
      }
    }
  }

  #flushOutput() {
    if (this.#pendingOut.length === 0) return;
    const joined = Buffer.concat(this.#pendingOut);
    this.#pendingOut = [];
    const now = Date.now();

    for (const sub of this.#clients) {
      if (now - sub.winStart >= 1000) {
        if (sub.droppedBytes > 0) {
          const kb = Math.max(1, Math.round(sub.droppedBytes / 1024));
          try {
            sub.send({ type: "data", data: `\r\n[... пропущено ${kb} КБ вывода ...]\r\n` });
          } catch {}
          sub.droppedBytes = 0;
        }
        sub.winStart = now;
        sub.winBytes = 0;
      }
      if (sub.winBytes + joined.length > this.#floodBudget) {
        sub.droppedBytes += joined.length;
        continue;
      }
      sub.winBytes += joined.length;
      try {
        sub.send({ type: "data", data: joined.toString("utf8") });
      } catch {}
    }
  }

  #broadcast(evt) {
    for (const sub of this.#clients) {
      try {
        sub.send(evt);
      } catch {}
    }
  }

  #handleExit(code) {
    if (!this.#alive) return;
    this.#alive = false;
    this.#exitCode = code;
    this.#foregroundProcess = null;
    if (this.#flushTimer) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = null;
    }
    this.#flushOutput();
    this.#broadcast({ type: "exit", code, meta: this.info() });
    this.#ring.wipe();
    for (const sub of this.#clients) {
      try {
        sub.onClose?.();
      } catch {}
    }
    this.#clients.clear();
    try {
      this.#onExitCallback?.(this.#id);
    } catch {}
  }

  kill({ force = false } = {}) {
    if (!this.#alive) {
      this.#ring.wipe();
      return;
    }
    if (force) {
      this.#sendHelper({ t: "k", s: "SIGKILL" });
      try {
        this.#proc.stdin.end();
      } catch {}
      const proc = this.#proc;
      setTimeout(() => {
        try {
          if (proc.exitCode === null) proc.kill("SIGKILL");
        } catch {}
      }, 200).unref?.();
    } else {
      this.#sendHelper({ t: "k", s: "SIGTERM" });
      try {
        this.#proc.stdin.end();
      } catch {}
      const proc = this.#proc;
      setTimeout(() => {
        try {
          if (proc.exitCode === null) proc.kill("SIGKILL");
        } catch {}
      }, 1500).unref?.();
    }
    this.#handleExit(force ? 137 : 143);
  }
}

export class TerminalManager {
  #env;
  #homeDir;
  #maxSessions;
  #ringBytes;
  #idleTimeoutMs;
  #sessions = new Map();
  #tickets = new Map(); // ticket -> { sessionId, userId, expiresAt }
  #reaperTimer = null;

  constructor({
    env = process.env,
    homeDir = process.env.HOME || process.cwd(),
    maxSessions = TERMINAL_DEFAULTS.maxSessions,
    ringBytes = TERMINAL_DEFAULTS.ringBytes,
    idleTimeoutMs = null,
  } = {}) {
    this.#env = env;
    this.#homeDir = homeDir;
    this.#maxSessions = maxSessions;
    this.#ringBytes = ringBytes;
    this.#idleTimeoutMs = idleTimeoutMs ?? parseIdleTimeoutMs(env);

    this.#reaperTimer = setInterval(() => this.sweepIdle(), 30_000);
    this.#reaperTimer.unref?.();
  }

  status() {
    const check = isTerminalEnabled(this.#env);
    return {
      enabled: check.enabled,
      reason: check.reason,
      message: check.message,
      maxSessions: this.#maxSessions,
      activeCount: this.#sessions.size,
      idleMinutes: Math.round(this.#idleTimeoutMs / 60_000),
      homeDir: this.#homeDir,
    };
  }

  list() {
    const now = Date.now();
    return [...this.#sessions.values()].map((s) => s.info(now));
  }

  get(id) {
    return this.#sessions.get(String(id ?? "")) ?? null;
  }

  create({ directory = "", cols = 80, rows = 24, shell = "" } = {}) {
    const check = isTerminalEnabled(this.#env);
    if (!check.enabled) {
      return { ok: false, status: 503, code: check.reason, error: check.message };
    }
    if (this.#sessions.size >= this.#maxSessions) {
      return {
        ok: false,
        status: 429,
        code: "max_sessions",
        error: `Открыто ${this.#sessions.size} из ${this.#maxSessions} терминалов — закройте неиспользуемый`,
        sessions: this.list(),
      };
    }

    const targetDir = String(directory || "").trim() || this.#homeDir;
    let stat;
    try {
      stat = statSync(targetDir);
    } catch {
      return {
        ok: false,
        status: 400,
        code: "cwd_not_found",
        error: `Папка не найдена: ${targetDir}`,
        fallbackDir: this.#homeDir,
      };
    }
    if (!stat.isDirectory()) {
      return {
        ok: false,
        status: 400,
        code: "cwd_not_directory",
        error: `Путь не является папкой: ${targetDir}`,
        fallbackDir: this.#homeDir,
      };
    }

    const id = `term_${randomBytes(6).toString("hex")}`;
    const sess = new TerminalSession({
      id,
      cwd: targetDir,
      cols,
      rows,
      shell,
      ringBytes: this.#ringBytes,
      onExit: (sid) => {
        this.#sessions.delete(sid);
      },
    });
    this.#sessions.set(id, sess);
    return { ok: true, status: 201, session: sess.info() };
  }

  close(id, { force = false } = {}) {
    const sess = this.#sessions.get(String(id ?? ""));
    if (!sess) return { ok: false, status: 404, error: "Сессия терминала не найдена" };
    this.#sessions.delete(sess.id);
    sess.kill({ force });
    return { ok: true, status: 200 };
  }

  issueTicket(sessionId, userId) {
    const sess = this.get(sessionId);
    if (!sess || !sess.alive) return null;
    this.#pruneTickets();
    const ticket = randomBytes(24).toString("hex");
    this.#tickets.set(ticket, {
      sessionId: sess.id,
      userId: String(userId ?? ""),
      expiresAt: Date.now() + TERMINAL_DEFAULTS.ticketTtlMs,
    });
    return { ticket, expiresInSec: Math.round(TERMINAL_DEFAULTS.ticketTtlMs / 1000) };
  }

  consumeTicket(ticket, sessionId, userId) {
    this.#pruneTickets();
    const rec = this.#tickets.get(String(ticket ?? ""));
    if (!rec) return false;
    this.#tickets.delete(String(ticket));
    if (rec.expiresAt <= Date.now()) return false;
    if (rec.sessionId !== String(sessionId ?? "")) return false;
    if (rec.userId !== String(userId ?? "")) return false;
    return true;
  }

  #pruneTickets() {
    const now = Date.now();
    for (const [k, v] of this.#tickets) {
      if (v.expiresAt <= now) this.#tickets.delete(k);
    }
  }

  sweepIdle(now = Date.now()) {
    let closed = 0;
    for (const [id, sess] of this.#sessions) {
      if (now - sess.lastActivityAt >= this.#idleTimeoutMs) {
        this.#sessions.delete(id);
        sess.kill({ force: false });
        closed += 1;
      }
    }
    return closed;
  }

  shutdown() {
    if (this.#reaperTimer) {
      clearInterval(this.#reaperTimer);
      this.#reaperTimer = null;
    }
    for (const sess of this.#sessions.values()) {
      sess.kill({ force: true });
    }
    this.#sessions.clear();
    this.#tickets.clear();
  }
}
