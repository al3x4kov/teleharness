// FEAT-20.5: Sandbox engine abstraction (linux-docker, macos-docker/seatbelt, win32-appcontainer),
// canonical fail-closed error codes, failure parser, and limitation explanations.
// Zero external dependencies.
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LINUX_RUNNER, linuxJailLine } from "../../ops/opencode/sandbox-core/linux-jail.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_ROOT = path.resolve(__dirname, "../..");
export const MACOS_SEATBELT_PROFILE = path.join(PORTAL_ROOT, "ops", "sandbox", "macos", "tenant.sb");

export const USER_FAIL_CLOSED_TEXT = "Песочница не запустилась — команда не выполнена";

export const SANDBOX_ERRORS = Object.freeze({
  docker_down: {
    code: "docker_down",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Демон Docker недоступен. Проверьте службу docker на сервере.",
  },
  image_missing: {
    code: "image_missing",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Образ песочницы из /etc/teleharness/tenant-runner.json отсутствует в Docker.",
  },
  network_missing: {
    code: "network_missing",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Внутренняя Docker-сеть teleharness-sbx не найдена. Выполните setup-egress-host.sh.",
  },
  egress_not_configured: {
    code: "egress_not_configured",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "В /etc/teleharness/tenant-runner.json не задан egress_proxy.",
  },
  sudo_denied: {
    code: "sudo_denied",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Отказано в запуске раннера через sudo -n. Проверьте /etc/sudoers.d/teleharness-tenant-runner.",
  },
  runner_missing: {
    code: "runner_missing",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Не найден /usr/local/libexec/teleharness-tenant-run.",
  },
  runner_rejected: {
    code: "runner_rejected",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Раннер песочницы отклонил запуск команды.",
  },
  config_missing: {
    code: "config_missing",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Отсутствует /etc/teleharness/tenant-runner.json.",
  },
  config_untrusted: {
    code: "config_untrusted",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "/etc/teleharness/tenant-runner.json должен принадлежать root и иметь права 0600.",
  },
  config_invalid: {
    code: "config_invalid",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Ошибка формата /etc/teleharness/tenant-runner.json.",
  },
  userns_denied: {
    code: "userns_denied",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Ядро запретило user namespace / контейнерный запуск.",
  },
  no_engine: {
    code: "no_engine",
    userText: "Песочница команд не настроена на этом сервере — выполнение команд отключено",
    adminHint: "На платформе нет доступного движка изоляции (Docker / Seatbelt / AppContainer).",
  },
  engine_broken: {
    code: "engine_broken",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Движок песочницы установлен, но пробный запуск команды завершился сбоем.",
  },
  timeout: {
    code: "timeout",
    userText: "Команда прервана: превышено время ожидания песочницы",
    adminHint: "Команда превысила лимит времени песочницы.",
  },
  path_denied: {
    code: "path_denied",
    userText: "Команда отклонена: рабочая папка вне вашей зоны",
    adminHint: "Путь команды вне разрешённой папки пользователя.",
  },
  owner_mismatch: {
    code: "owner_mismatch",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Владелец папки пользователя не совпадает с uid из tenant-runner.json.",
  },
  ro_mount_limit: {
    code: "ro_mount_limit",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Превышен лимит защищённых read-only монтирований (200).",
  },
  ro_mount_denied: {
    code: "ro_mount_denied",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Защищённый файл не прошёл проверку пути/симлинка.",
  },
  invalid_command: {
    code: "invalid_command",
    userText: "Пустая или недопустимая команда",
    adminHint: "Команда пуста, содержит NUL-байт или превышает 64 КБ.",
  },
  invalid_request: {
    code: "invalid_request",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: "Некорректные параметры запроса к раннеру песочницы.",
  },
});

export function sandboxErrorInfo(code) {
  return SANDBOX_ERRORS[code] || {
    code: code || "runner_rejected",
    userText: USER_FAIL_CLOSED_TEXT,
    adminHint: `Сбой песочницы (${code || "unknown"}).`,
  };
}

/**
 * Parses stderr + exitCode of a sandbox runner invocation.
 * Returns null if the command ran inside the sandbox normally (even with non-zero user exit code),
 * or `{ code, userText, adminHint }` when the sandbox infrastructure itself failed or timed out.
 */
export function parseSandboxFailure(exitCode, stderr = "") {
  const s = String(stderr ?? "");
  const m = /teleharness-sandbox:\s*([a-z0-9_]+)/i.exec(s);
  if (m) return sandboxErrorInfo(m[1].toLowerCase());
  if (exitCode === 124 || /sandbox command timed out/i.test(s)) return sandboxErrorInfo("timeout");
  const low = s.toLowerCase();
  if (/sudo:\s*(a password is required|no tty present|you are not allowed|not allowed)/i.test(s)) {
    return sandboxErrorInfo("sudo_denied");
  }
  if (/command not found|no such file or directory/.test(low) && /tenant-run/.test(low)) {
    return sandboxErrorInfo("runner_missing");
  }
  if (exitCode === 125 || exitCode === 126) {
    if (/no such image|unable to find image/.test(low)) return sandboxErrorInfo("image_missing");
    if (/cannot connect to the docker daemon|is the docker daemon running/.test(low)) return sandboxErrorInfo("docker_down");
    if (/network .* not found|no such network/.test(low)) return sandboxErrorInfo("network_missing");
    if (/user namespace|userns/.test(low)) return sandboxErrorInfo("userns_denied");
    if (/sandbox refused:/i.test(s)) return sandboxErrorInfo("runner_rejected");
  }
  return null;
}

/**
 * Task 1.7: Recognizes known sandbox limitations so the UI and agent get
 * a human-readable explanation of what is unavailable in the sandbox and why.
 */
export function explainSandboxLimitation(command = "", stderr = "", exitCode = 0) {
  const cmd = String(command ?? "");
  const err = String(stderr ?? "");
  const lowCmd = cmd.toLowerCase();
  const lowErr = err.toLowerCase();

  // Egress proxy block
  const egressMatch = /teleharness-egress:\s*blocked\s+([a-z-]+)\s+(\S+)/i.exec(err);
  if (egressMatch) {
    const reason = egressMatch[1].toLowerCase();
    const host = egressMatch[2];
    if (reason === "internal" || reason === "ip-literal") {
      return {
        kind: "network_internal",
        host,
        reasonCode: reason,
        title: "Доступ к внутренним адресам запрещён",
        reason: `Адрес ${host} относится к локальной или внутренней сети и всегда заблокирован в песочнице.`,
        canRequest: false,
      };
    }
    return {
      kind: "network_blocked",
      host,
      reasonCode: reason,
      title: `Домен ${host} не разрешён`,
      reason: reason === "network-off"
        ? "Сеть в песочнице отключена администратором."
        : `Домен ${host} не входит в разрешённый список сети.`,
      canRequest: true,
    };
  }

  // Timeout
  if (exitCode === 124 || /teleharness-sandbox:\s*timeout/i.test(err)) {
    return {
      kind: "timeout",
      title: "Превышено время выполнения команды",
      reason: "Команда работала дольше лимита песочницы и была остановлена. Разбейте задачу на более короткие шаги.",
      canRequest: false,
    };
  }

  // Docker inside sandbox
  if (/\bdocker\b|\bdocker-compose\b|\bpodman\b/.test(lowCmd) && exitCode !== 0) {
    return {
      kind: "docker",
      title: "Docker недоступен в песочнице",
      reason: "Запуск контейнеров внутри изолированной песочницы отключён ради безопасности сервера.",
      canRequest: false,
    };
  }

  // sudo / system package managers
  if (/\b(?:sudo|su|apt|apt-get|dpkg|yum|dnf|apk|pacman)\b/.test(lowCmd) && exitCode !== 0) {
    return {
      kind: "system_packages",
      title: "Системные пакеты и sudo недоступны в песочнице",
      reason: "Корневая файловая система песочницы открыта только для чтения и без прав root. Устанавливайте пакеты локально в свой проект (pip --user / venv, npm install).",
      canRequest: false,
    };
  }

  // systemctl / service
  if (/\b(?:systemctl|service|journalctl)\b/.test(lowCmd) && exitCode !== 0) {
    return {
      kind: "systemctl",
      title: "Управление системными службами недоступно в песочнице",
      reason: "Песочница не имеет доступа к systemd и службам хоста.",
      canRequest: false,
    };
  }

  // Headless browser / Playwright
  if (/\b(?:playwright|chromium|google-chrome|chrome|puppeteer)\b/.test(lowCmd) && exitCode !== 0 &&
      (/executable doesn't exist|not found|failed to launch|sandbox|no usable sandbox|cannot open shared object/i.test(lowErr) || exitCode === 127)) {
    return {
      kind: "browser",
      title: "Браузер недоступен в песочнице команд",
      reason: "В контейнере песочницы нет браузера Chromium/Playwright. Используйте обычные HTTP-запросы к разрешённым доменам или встроенные инструменты портала.",
      canRequest: false,
    };
  }

  // Direct non-proxy connection blocked by --network=teleharness-sbx --internal / --dns=127.0.0.1
  if (exitCode !== 0 && /(network is unreachable|temporary failure in name resolution|could not resolve host|eai_again|ehostunreach|enetunreach)/i.test(lowErr)) {
    return {
      kind: "direct_network",
      title: "Прямое подключение вне прокси недоступно",
      reason: "Вся разрешённая сеть в песочнице работает только через HTTP(S)_PROXY. Прямые TCP/UDP и DNS-запросы заблокированы.",
      canRequest: false,
    };
  }

  return null;
}

const MAX_RO_MOUNTS = 200;
const SAFE_SEATBELT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";

function shQuote(s) {
  return "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
}

function realish(p) {
  let cur = path.resolve(p);
  const tail = [];
  for (let i = 0; i < 64; i++) {
    try {
      return path.join(realpathSync.native(cur), ...tail);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) break;
      tail.unshift(path.basename(cur));
      cur = up;
    }
  }
  return path.resolve(p);
}

function seatbeltEnv(home, tmpDir, extra = {}) {
  return {
    PATH: SAFE_SEATBELT_PATH,
    HOME: home,
    TMPDIR: tmpDir,
    LANG: "C.UTF-8",
    ...extra,
  };
}

function sbplString(s) {
  return String(s).replace(/[\r\n\0]/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function isUnderRoot(root, p) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return p.startsWith(prefix);
}

function resolveMacRoPaths(root, roPaths) {
  if (roPaths == null || (Array.isArray(roPaths) && roPaths.length === 0)) {
    return { ok: true, items: [] };
  }
  if (!Array.isArray(roPaths)) return { ok: false, code: "ro_mount_denied" };
  if (roPaths.length > MAX_RO_MOUNTS) return { ok: false, code: "ro_mount_limit" };
  const items = [];
  for (const raw of roPaths) {
    if (typeof raw !== "string" || !raw.trim() || /[\0\r\n\\]/.test(raw) || raw.startsWith("/") || raw.startsWith("~")) {
      return { ok: false, code: "ro_mount_denied" };
    }
    const segs = raw.split("/").filter(Boolean);
    if (segs.length === 0 || segs.some((s) => s === "." || s === "..")) {
      return { ok: false, code: "ro_mount_denied" };
    }
    const abs = path.resolve(root, ...segs);
    if (!isUnderRoot(root, abs)) return { ok: false, code: "ro_mount_denied" };
    let cur = root;
    let existsOnDisk = true;
    let isFile = false;
    for (let i = 0; i < segs.length; i++) {
      cur = path.join(cur, segs[i]);
      try {
        const st = lstatSync(cur);
        if (st.isSymbolicLink()) return { ok: false, code: "ro_mount_denied" };
        if (i === segs.length - 1) isFile = st.isFile();
      } catch (err) {
        if (err && err.code === "ENOENT") {
          existsOnDisk = false;
          break;
        }
        return { ok: false, code: "ro_mount_denied" };
      }
    }
    const realTarget = realish(abs);
    if (!isUnderRoot(root, realTarget)) return { ok: false, code: "ro_mount_denied" };
    items.push({ abs: realTarget, exists: existsOnDisk, isFile });
  }
  return { ok: true, items };
}

function parseLoopbackProxyUrl(raw) {
  const val = typeof raw === "function" ? raw() : raw;
  if (typeof val !== "string" || !val.trim()) return null;
  try {
    const u = new URL(val.trim());
    if (u.protocol !== "http:") return null;
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return null;
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { port, origin: `http://127.0.0.1:${port}` };
  } catch {
    return null;
  }
}

function proxyEnvVars(proxyInfo, egressToken) {
  const url = `http://u:${encodeURIComponent(String(egressToken))}@127.0.0.1:${proxyInfo.port}`;
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: "",
    no_proxy: "",
  };
}

function compileSeatbeltProfile(baseProfilePath, { roItems = [], proxyPort = null } = {}) {
  const base = readFileSync(baseProfilePath, "utf8");
  const blocks = [base.trimEnd()];
  if (roItems.length > 0) {
    const rules = [];
    for (const item of roItems) {
      const lit = sbplString(item.abs);
      rules.push(`  (literal "${lit}")`);
      rules.push(`  (subpath "${lit}")`);
    }
    blocks.push(
      ";; BUG-507: Memory Guard protected paths (last-match-wins after tenant allow)",
      `(deny file-write*\n${rules.join("\n")})`,
    );
  }
  if (proxyPort) {
    blocks.push(
      ";; BUG-507: Allow outbound TCP ONLY to Teleharness local egress proxy",
      `(allow network-outbound (remote tcp "localhost:${proxyPort}"))`,
    );
  }
  return blocks.join("\n\n") + "\n";
}

function execCapture(cmd, args, { timeoutMs = 20_000, env = process.env, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = "";
    let stderr = "";
    let settled = false;
    let child;
    try {
      const spawnOpts = { env, stdio: ["ignore", "pipe", "pipe"] };
      if (cwd) spawnOpts.cwd = cwd;
      child = spawn(cmd, args, spawnOpts);
    } catch (err) {
      resolve({ ok: false, exitCode: 127, stdout: "", stderr: String(err?.message || err), durationMs: 0 });
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill("SIGTERM"); } catch {}
        resolve({ ok: false, exitCode: 124, stdout, stderr: stderr + "\nteleharness-sandbox: timeout\n", durationMs: Date.now() - startedAt });
      }
    }, timeoutMs);
    child.stdout.on("data", (d) => { if (stdout.length < 256_000) stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { if (stderr.length < 64_000) stderr += d.toString("utf8"); });
    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, exitCode: 127, stdout, stderr: String(err?.message || err), durationMs: Date.now() - startedAt });
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, exitCode: code ?? 1, stdout, stderr, durationMs: Date.now() - startedAt });
      }
    });
  });
}

/**
 * Creates a platform-appropriate fail-closed sandbox engine.
 * Engines:
 *  - linux-docker: /usr/bin/sudo -n /usr/local/libexec/teleharness-tenant-run --b64 <payload>
 *  - macos-seatbelt: /usr/bin/sandbox-exec -f ops/sandbox/macos/tenant.sb (when docker unavailable)
 *  - macos-docker: docker run --rm --network=none ... (when docker available on macOS)
 *  - win32-appcontainer: existing jail executable
 *  - none: always fails closed with `no_engine`
 */
export function createSandboxEngine({
  platform = process.platform,
  linuxRunner = process.env.TELEHARNESS_TENANT_RUNNER || DEFAULT_LINUX_RUNNER,
  seatbeltProfile = MACOS_SEATBELT_PROFILE,
  exists = existsSync,
  exec = execCapture,
  macosDockerImage = process.env.TELEHARNESS_SANDBOX_IMAGE || "teleharness-sandbox:v1",
  egressProxyUrl = () => process.env.TELEHARNESS_MACOS_EGRESS_PROXY || null,
  macosEgressNetwork = process.env.TELEHARNESS_MACOS_EGRESS_NETWORK || "",
} = {}) {
  if (platform === "linux") {
    return {
      name: "linux-docker",
      describe() {
        return { engine: "linux-docker", platform: "linux", runner: linuxRunner };
      },
      buildCommand(command, opts) {
        if (!exists(linuxRunner)) {
          return { error: sandboxErrorInfo("runner_missing").userText, code: "runner_missing" };
        }
        return linuxJailLine(command, { ...opts, runner: linuxRunner });
      },
      async run(command, opts = {}) {
        if (!exists(linuxRunner)) {
          const info = sandboxErrorInfo("runner_missing");
          return { ok: false, exitCode: 127, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
        }
        const built = linuxJailLine(command, { ...opts, runner: linuxRunner });
        if (built.error) {
          const info = sandboxErrorInfo(built.code || "invalid_request");
          return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
        }
        const timeoutMs = ((opts.timeout ?? 180) + 10) * 1000;
        const r = await exec("/usr/bin/sudo", ["-n", linuxRunner, "--b64", built.payload], { timeoutMs });
        const failure = parseSandboxFailure(r.exitCode, r.stderr);
        return { ...r, failure };
      },
      async cleanupOrphans() {
        if (!exists(linuxRunner)) return { ok: false, removed: 0, code: "runner_missing" };
        const r = await exec("/usr/bin/sudo", ["-n", linuxRunner, "--cleanup-orphans"], { timeoutMs: 20_000 });
        if (!r.ok) return { ok: false, removed: 0, failure: parseSandboxFailure(r.exitCode, r.stderr) };
        try {
          return JSON.parse(r.stdout.trim());
        } catch {
          return { ok: true, removed: 0 };
        }
      },
      async probe({ home, name } = {}) {
        if (!exists(linuxRunner)) {
          return { ok: false, engine: "linux-docker", ...sandboxErrorInfo("runner_missing") };
        }
        if (!home || !name) {
          return { ok: true, engine: "linux-docker", runnerPresent: true };
        }
        const r = await this.run("true", { name, home, cwd: home, network: "none", timeout: 15 });
        if (r.failure || !r.ok) {
          const info = r.failure || sandboxErrorInfo("runner_rejected");
          return { ok: false, engine: "linux-docker", latencyMs: r.durationMs, ...info };
        }
        return { ok: true, engine: "linux-docker", latencyMs: r.durationMs };
      },
    };
  }

  if (platform === "darwin") {
    const hasDocker = exists("/usr/local/bin/docker") || exists("/opt/homebrew/bin/docker");
    const dockerBin = exists("/opt/homebrew/bin/docker") ? "/opt/homebrew/bin/docker" : "/usr/local/bin/docker";
    const hasSeatbelt = exists("/usr/bin/sandbox-exec") && exists(seatbeltProfile);

    if (hasDocker) {
      function buildMacDockerArgs(command, { home, cwd = home, network = "none", egressToken = null, roPaths = null, egressProxyUrl: optProxy = null } = {}) {
        if (typeof command !== "string" || !command.trim() || command.includes("\0")) {
          return { error: sandboxErrorInfo("invalid_command").userText, code: "invalid_command" };
        }
        if (!home) return { error: sandboxErrorInfo("path_denied").userText, code: "path_denied" };
        const root = realish(home);
        const wd = realish(cwd || home);
        if (wd !== root && !isUnderRoot(root, wd)) {
          return { error: sandboxErrorInfo("path_denied").userText, code: "path_denied" };
        }
        const ro = resolveMacRoPaths(root, roPaths);
        if (!ro.ok) {
          return { error: sandboxErrorInfo(ro.code).userText, code: ro.code };
        }
        const proxyInfo = network === "proxy" && egressToken && macosEgressNetwork
          ? parseLoopbackProxyUrl(optProxy || egressProxyUrl)
          : null;
        const args = [
          "run", "--rm", "--pull=never",
          proxyInfo ? `--network=${macosEgressNetwork}` : "--network=none",
          "--cap-drop=ALL", "--security-opt=no-new-privileges:true", "--read-only",
          "--pids-limit=128", "--memory=512m", "--cpus=1",
          "--tmpfs=/tmp:rw,nosuid,nodev,size=128m",
          "-v", `${root}:${root}`,
        ];
        for (const item of ro.items) {
          if (item.exists && item.isFile) {
            args.push("-v", `${item.abs}:${item.abs}:ro`);
          }
        }
        if (proxyInfo) {
          for (const [k, v] of Object.entries(proxyEnvVars(proxyInfo, egressToken))) {
            args.push("-e", `${k}=${v}`);
          }
        }
        args.push("-w", wd, "--entrypoint=/bin/sh", macosDockerImage, "-c", command);
        return { args };
      }

      return {
        name: "macos-docker",
        describe() {
          return { engine: "macos-docker", platform: "darwin", image: macosDockerImage };
        },
        buildCommand(command, opts = {}) {
          const built = buildMacDockerArgs(command, opts);
          if (built.error) return built;
          return { command: [shQuote(dockerBin), ...built.args.map(shQuote)].join(" ") };
        },
        async run(command, opts = {}) {
          const built = buildMacDockerArgs(command, opts);
          if (built.error) {
            const info = sandboxErrorInfo(built.code || "invalid_request");
            return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
          }
          const r = await exec(dockerBin, built.args, { timeoutMs: ((opts.timeout ?? 180) + 10) * 1000 });
          return { ...r, failure: parseSandboxFailure(r.exitCode, r.stderr) };
        },
        async probe() {
          const r = await exec(dockerBin, ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 8000 });
          if (!r.ok) return { ok: false, engine: "macos-docker", ...sandboxErrorInfo("docker_down") };
          return { ok: true, engine: "macos-docker", latencyMs: r.durationMs };
        },
      };
    }

    if (hasSeatbelt) {
      return {
        name: "macos-seatbelt",
        describe() {
          return { engine: "macos-seatbelt", platform: "darwin", profile: seatbeltProfile };
        },
        buildCommand(command, { home, cwd = home, network = "none", egressToken = null, roPaths = null, egressProxyUrl: optProxy = null } = {}) {
          if (typeof command !== "string" || !command.trim() || command.includes("\0")) {
            return { error: sandboxErrorInfo("invalid_command").userText, code: "invalid_command" };
          }
          if (!home) return { error: sandboxErrorInfo("path_denied").userText, code: "path_denied" };
          const root = realish(home);
          const wd = realish(cwd || home);
          if (wd !== root && !isUnderRoot(root, wd)) {
            return { error: sandboxErrorInfo("path_denied").userText, code: "path_denied" };
          }
          const ro = resolveMacRoPaths(root, roPaths);
          if (!ro.ok) {
            return { error: sandboxErrorInfo(ro.code).userText, code: ro.code };
          }
          const proxyInfo = network === "proxy" && egressToken
            ? parseLoopbackProxyUrl(optProxy || egressProxyUrl)
            : null;
          const tmpDir = realish(path.join(os.tmpdir(), `teleharness-sb-${process.pid}`));
          const envObj = seatbeltEnv(root, tmpDir, proxyInfo ? proxyEnvVars(proxyInfo, egressToken) : {});
          const envPrefix = `/usr/bin/env -i ${Object.entries(envObj).map(([k, v]) => `${k}=${shQuote(v)}`).join(" ")}`;
          const inner = `cd ${shQuote(wd)} && ${command}`;
          let profileFlag;
          if (ro.items.length > 0 || proxyInfo) {
            let compiled;
            try {
              compiled = compileSeatbeltProfile(seatbeltProfile, { roItems: ro.items, proxyPort: proxyInfo?.port || null });
            } catch {
              const info = sandboxErrorInfo("engine_broken");
              return { error: info.userText, code: info.code };
            }
            profileFlag = `-p ${shQuote(compiled)}`;
          } else {
            profileFlag = `-f ${shQuote(seatbeltProfile)}`;
          }
          const line = `${envPrefix} /usr/bin/sandbox-exec ${profileFlag} -D TENANT_HOME=${shQuote(root)} -D TMP_DIR=${shQuote(tmpDir)} /bin/sh -c ${shQuote(inner)}`;
          return { command: line };
        },
        async run(command, opts = {}) {
          if (typeof command !== "string" || !command.trim() || command.includes("\0")) {
            const info = sandboxErrorInfo("invalid_command");
            return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
          }
          if (!opts.home) {
            const info = sandboxErrorInfo("path_denied");
            return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
          }
          const root = realish(opts.home);
          const wd = realish(opts.cwd || root);
          if (wd !== root && !isUnderRoot(root, wd)) {
            const info = sandboxErrorInfo("path_denied");
            return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
          }
          const ro = resolveMacRoPaths(root, opts.roPaths);
          if (!ro.ok) {
            const info = sandboxErrorInfo(ro.code);
            return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
          }
          const proxyInfo = opts.network === "proxy" && opts.egressToken
            ? parseLoopbackProxyUrl(opts.egressProxyUrl || egressProxyUrl)
            : null;
          let profileArgs;
          if (ro.items.length > 0 || proxyInfo) {
            try {
              const compiled = compileSeatbeltProfile(seatbeltProfile, { roItems: ro.items, proxyPort: proxyInfo?.port || null });
              profileArgs = ["-p", compiled];
            } catch {
              const info = sandboxErrorInfo("engine_broken");
              return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
            }
          } else {
            profileArgs = ["-f", seatbeltProfile];
          }
          const tmpDir = realish(path.join(os.tmpdir(), `teleharness-sb-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`));
          mkdirSync(tmpDir, { recursive: true });
          try {
            const env = seatbeltEnv(root, tmpDir, proxyInfo ? proxyEnvVars(proxyInfo, opts.egressToken) : {});
            const inner = `cd ${shQuote(wd)} && ${command}`;
            const r = await exec(
              "/usr/bin/sandbox-exec",
              [...profileArgs, "-D", `TENANT_HOME=${root}`, "-D", `TMP_DIR=${tmpDir}`, "/bin/sh", "-c", inner],
              { timeoutMs: ((opts.timeout ?? 180) + 10) * 1000, cwd: root, env },
            );
            return { ...r, failure: parseSandboxFailure(r.exitCode, r.stderr) };
          } finally {
            rmSync(tmpDir, { recursive: true, force: true });
          }
        },
        async probe({ home } = {}) {
          let tempHome = null;
          const targetHome = home ? realish(home) : (tempHome = realish(mkdtempSync(path.join(os.tmpdir(), "teleharness-sb-probe-"))));
          try {
            const r = await this.run("echo TELEHARNESS_OK", { home: targetHome, cwd: targetHome, network: "none", timeout: 10 });
            if (r.ok && !r.failure && r.stdout.includes("TELEHARNESS_OK")) {
              return { ok: true, engine: "macos-seatbelt", profile: seatbeltProfile, latencyMs: r.durationMs };
            }
            const info = r.failure || sandboxErrorInfo("engine_broken");
            return {
              ok: false,
              engine: "macos-seatbelt",
              profile: seatbeltProfile,
              latencyMs: r.durationMs,
              ...info,
              detail: (r.stderr || "").trim() || `exit ${r.exitCode}`,
            };
          } finally {
            if (tempHome) rmSync(tempHome, { recursive: true, force: true });
          }
        },
      };
    }

    // macOS without Docker and without sandbox-exec → fail-closed no_engine
    return {
      name: "none",
      describe() {
        return { engine: "none", platform: "darwin", reason: "no_engine" };
      },
      buildCommand() {
        const info = sandboxErrorInfo("no_engine");
        return { error: info.userText, code: info.code };
      },
      async run() {
        const info = sandboxErrorInfo("no_engine");
        return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
      },
      async probe() {
        return { ok: false, engine: "none", ...sandboxErrorInfo("no_engine") };
      },
    };
  }

  // Unsupported platform or missing engine → strictly fail-closed
  return {
    name: "none",
    describe() {
      return { engine: "none", platform, reason: "no_engine" };
    },
    buildCommand() {
      const info = sandboxErrorInfo("no_engine");
      return { error: info.userText, code: info.code };
    },
    async run() {
      const info = sandboxErrorInfo("no_engine");
      return { ok: false, exitCode: 126, stdout: "", stderr: `teleharness-sandbox: ${info.code}\n`, failure: info, durationMs: 0 };
    },
    async probe() {
      return { ok: false, engine: "none", ...sandboxErrorInfo("no_engine") };
    },
  };
}
