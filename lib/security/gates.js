// FEAT-20.5 (Task 4.5): Codex-for-tenants gate evaluation.
// Owner decision Q1 = a (2026-11-20): owner subscription + read-only sandbox +
// built-in shell disabled + commands via teleharness-shell MCP into sandbox.
// Windows is never enabled for tenants.
import { SELFTEST_MAX_AGE_MS } from "./selftest.js";

export function canEnableCodexForTenant({
  platform = process.platform,
  selftest = null,
  codexCheck = null,
  currentCodexVersion = null,
  now = () => Date.now(),
} = {}) {
  if (platform === "win32") {
    return {
      allowed: false,
      code: "codex_windows_unsupported",
      reason: "Codex для пользователей на Windows не поддерживается — работает только у администратора",
    };
  }
  if (!codexCheck || !codexCheck.ok) {
    return {
      allowed: false,
      code: codexCheck?.code || "codex_shell_not_disabled",
      reason: codexCheck?.reason || "Проверка Codex не пройдена — Codex работает только у администратора",
    };
  }
  if (currentCodexVersion && codexCheck.version && codexCheck.version !== currentCodexVersion) {
    return {
      allowed: false,
      code: "codex_version_changed",
      fromVersion: codexCheck.version,
      toVersion: currentCodexVersion,
      reason: `Codex обновлён (${codexCheck.version} → ${currentCodexVersion}) — ждём проверки безопасности`,
    };
  }
  if (!selftest || !selftest.ok || !selftest.ranAt) {
    return {
      allowed: false,
      code: "selftest_required",
      reason: "Сначала успешная проверка песочницы",
    };
  }
  if ((now() - selftest.ranAt) > SELFTEST_MAX_AGE_MS) {
    return {
      allowed: false,
      code: "selftest_stale",
      reason: "Сначала успешная проверка песочницы (последняя старше 24 часов)",
      lastSelftestAt: selftest.ranAt,
    };
  }
  return {
    allowed: true,
    code: "ok",
    reason: "Ворота открыты",
    codexVersion: codexCheck.version,
    lastSelftestAt: selftest.ranAt,
  };
}
