// FEAT-20.5: Linux tenant command launcher builder.
// The privileged runner (/usr/local/libexec/teleharness-tenant-run) repeats all checks.
import path from "node:path";
import { realpathSync, statSync } from "node:fs";

export const TENANT_SANDBOX_NAME_RE = /^teleharness-t-[A-Za-z0-9_-]{1,40}$/;
export const DEFAULT_LINUX_RUNNER = "/usr/local/libexec/teleharness-tenant-run";

export function linuxJailLine(
  command,
  {
    name,
    home,
    cwd = home,
    network = "none",
    egressToken = null,
    timeout = null,
    roPaths = null,
    runner = process.env.TELEHARNESS_TENANT_RUNNER || DEFAULT_LINUX_RUNNER,
  } = {},
) {
  if (typeof command !== "string" || !command.trim() || command.includes("\0") || Buffer.byteLength(command) > 65536) {
    return { error: "пустая или недопустимая команда", code: "invalid_command" };
  }
  if (!TENANT_SANDBOX_NAME_RE.test(name ?? "")) {
    return { error: "нет или неверное имени песочницы", code: "path_denied" };
  }
  if (!home || !cwd) {
    return { error: "нет папки пользователя", code: "path_denied" };
  }
  if (network !== "none" && network !== "proxy") {
    return { error: "Недопустимый сетевой режим песочницы", code: "invalid_request" };
  }
  if (network === "proxy" && (typeof egressToken !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(egressToken))) {
    return { error: "Не выдан сетевой токен команды", code: "invalid_request" };
  }
  try {
    const root = path.resolve(home);
    const wd = path.resolve(cwd);
    const inside = (p, r) => p === r || p.startsWith(r + "/");
    if (
      !statSync(root).isDirectory() ||
      !statSync(wd).isDirectory() ||
      !inside(wd, root) ||
      !inside(realpathSync(wd), realpathSync(root))
    ) {
      return { error: "Рабочая папка команды вне вашей папки", code: "path_denied" };
    }
    const body = { name, home: root, cwd: wd, command };
    if (network === "proxy") {
      body.network = "proxy";
      body.egress_token = egressToken;
    }
    if (Number.isInteger(timeout) && timeout >= 1 && timeout <= 900) {
      body.timeout = timeout;
    }
    if (Array.isArray(roPaths) && roPaths.length > 0) {
      body.ro_paths = roPaths.slice(0, 200);
    }
    const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
    const line = `/usr/bin/sudo -n ${runner} --b64 ${payload}`;
    // JSON escaping + base64 inflate the command up to ~8x; the line is one exec
    // argument (sh -c), capped by the kernel at MAX_ARG_STRLEN = 128 KiB.
    if (line.length >= 131072) {
      return { error: "пустая или недопустимая команда: слишком длинная", code: "invalid_command" };
    }
    return { command: line, payload };
  } catch {
    return { error: "Папка песочницы недоступна", code: "path_denied" };
  }
}
