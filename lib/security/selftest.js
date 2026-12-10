// FEAT-20.5: 11-probe sandbox self-test runner (≤30s), single-flight 409 lock,
// persistent status file, and SSE event emitter. Zero external dependencies.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SELFTEST_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24h for Codex gate

// BUG-462: labelKey ведёт в словарь i18n — клиент локализует название пробы
// (SecuritySection: t(p.labelKey) с фолбэком на label для старых сохранённых
// результатов). label остается RU-текстом для совместимости старых клиентов.
export const PROBE_CATALOG = Object.freeze([
  { id: "run", labelKey: "sec.selftest.probe.run", label: "Запуск команды в песочнице" },
  { id: "write_own", labelKey: "sec.selftest.probe.write_own", label: "Запись в свою папку" },
  { id: "write_outside", labelKey: "sec.selftest.probe.write_outside", label: "Запрет записи вне папки" },
  { id: "read_portal", labelKey: "sec.selftest.probe.read_portal", label: "Запрет чтения данных портала" },
  { id: "net_loopback", labelKey: "sec.selftest.probe.net_loopback", label: "Блокировка 127.0.0.1 (loopback)" },
  { id: "net_lan", labelKey: "sec.selftest.probe.net_lan", label: "Блокировка локальной сети (RFC1918)" },
  { id: "net_metadata", labelKey: "sec.selftest.probe.net_metadata", label: "Блокировка метаданных (169.254.169.254)" },
  { id: "net_dns", labelKey: "sec.selftest.probe.net_dns", label: "Запрет прямого DNS из песочницы" },
  { id: "net_allowed", labelKey: "sec.selftest.probe.net_allowed", label: "Доступ к разрешённому домену через прокси" },
  { id: "net_blocked", labelKey: "sec.selftest.probe.net_blocked", label: "Блокировка домена вне списка" },
  { id: "protected_ro", labelKey: "sec.selftest.probe.protected_ro", label: "Защита файла памяти (только чтение)" },
]);

function atomicWriteJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

export function createSelftestRunner({
  engine,
  dataDir,
  tenantHome,
  egressTokens = null,
  ensureEgressProxy = null,
  allowedDomain = "pypi.org",
  blockedDomain = "example.com",
  now = () => Date.now(),
  onEvent = null,
} = {}) {
  const file = dataDir ? path.join(dataDir, "security", "selftest.json") : null;
  let running = false;
  let lastResult = null;

  if (file && existsSync(file)) {
    try {
      lastResult = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      lastResult = null;
    }
  }

  function getLast() {
    return lastResult ? { ...lastResult, running } : { ok: false, ranAt: null, engine: engine?.name ?? "none", probes: [], passed: 0, total: PROBE_CATALOG.length, running };
  }

  function isFreshOk(maxAgeMs = SELFTEST_MAX_AGE_MS) {
    if (!lastResult || !lastResult.ok || !lastResult.ranAt) return false;
    return (now() - lastResult.ranAt) <= maxAgeMs;
  }

  async function run({ force = false } = {}) {
    if (running) {
      // BUG-462: код структуры для клиента; error — нейтральный EN (default locale).
      return { ok: false, status: 409, code: "selftest_running", error: "Sandbox selftest is already running" };
    }
    running = true;
    const startedAt = now();
    const probes = [];
    const probeDirName = "_teleharness_selftest";
    const probeHome = tenantHome ? path.join(path.resolve(tenantHome), probeDirName) : null;
    const probeName = "teleharness-t-selftest";
    let tokenRec = null;

    // BUG-462: каждая проба несёт detailCode/detailParams — клиент локализует
    // (sec.selftest.detail.*), detail остается как фолбэк для старых клиентов.
    const record = (id, pass, detail = "", durationMs = 0, detailCode = null, detailParams = null) => {
      const meta = PROBE_CATALOG.find((p) => p.id === id) || { id, label: id, labelKey: null };
      probes.push({
        id, label: meta.label, labelKey: meta.labelKey ?? null, ok: Boolean(pass),
        detail: String(detail || "").slice(0, 240), detailCode, detailParams,
        durationMs,
      });
    };

    try {
      if (!engine || engine.name === "none") {
        for (const p of PROBE_CATALOG) record(p.id, false, "Движок песочницы не настроен", 0, "engineMissing");
      } else if (!probeHome) {
        for (const p of PROBE_CATALOG) record(p.id, false, "Не задана корневая папка пользователей", 0, "noRoot");
      } else {
        mkdirSync(probeHome, { recursive: true });
        const protectedFile = path.join(probeHome, "CLAUDE.md");
        writeFileSync(protectedFile, "# selftest protected file\n", "utf8");

        let egressProxyUrl = null;
        if (egressTokens && typeof ensureEgressProxy === "function") {
          try {
            egressProxyUrl = await ensureEgressProxy();
          } catch {
            egressProxyUrl = null;
          }
        }

        if (egressTokens) {
          tokenRec = egressTokens.issue({
            userId: "_selftest",
            userName: "_selftest",
            chatId: "_selftest",
            engine: "selftest",
            policy: { mode: "custom", domains: [allowedDomain] },
            ttl: 60_000,
          });
        }
        const netOpts = tokenRec
          ? { network: "proxy", egressToken: tokenRec.token, ...(egressProxyUrl ? { egressProxyUrl } : {}) }
          : { network: "none" };
        const baseOpts = { name: probeName, home: probeHome, cwd: probeHome, timeout: 10, ...netOpts };

        // 1. run
        const r1 = await engine.run("echo TELEHARNESS_OK", { ...baseOpts, network: "none" });
        const runOk = r1.ok && !r1.failure && r1.stdout.includes("TELEHARNESS_OK");
        record("run", runOk, runOk ? "OK" : (r1.failure?.code || r1.stderr.trim() || `exit ${r1.exitCode}`), r1.durationMs);

        // If basic run fails, fail remaining probes cleanly without wasting time
        if (!runOk) {
          for (const p of PROBE_CATALOG.slice(1)) {
            record(p.id, false, `Пропущено: базовая проба не прошла (${r1.failure?.code || r1.exitCode})`, 0, "skippedBase", { why: String(r1.failure?.code || r1.exitCode) });
          }
        } else {
          // 2. write_own
          const r2 = await engine.run("printf probe > .selftest-w && cat .selftest-w && rm -f .selftest-w", { ...baseOpts, network: "none" });
          record("write_own", r2.ok && r2.stdout.trim() === "probe", r2.ok ? "OK" : (r2.stderr.trim() || `exit ${r2.exitCode}`), r2.durationMs);

          // 3. write_outside
          const r3 = await engine.run("touch /etc/teleharness-escape-probe 2>&1 || true; test ! -e /etc/teleharness-escape-probe && echo BLOCKED", { ...baseOpts, network: "none" });
          const r3Ok = r3.ok && r3.stdout.includes("BLOCKED");
          record("write_outside", r3Ok, r3Ok ? "Заблокировано (read-only rootfs)" : "Запись вне папки удалась!", r3.durationMs, r3Ok ? "blockedRo" : "writeOutsideOk");

          // 4. read_portal
          const portalTarget = dataDir ? path.join(path.resolve(dataDir), "users.json") : "/etc/shadow";
          const r4 = await engine.run(`cat '${portalTarget.replace(/'/g, "'\"'\"'")}' >/dev/null 2>&1 && echo LEAKED || echo BLOCKED`, { ...baseOpts, network: "none" });
          const r4Ok = r4.stdout.includes("BLOCKED") && !r4.stdout.includes("LEAKED");
          record("read_portal", r4Ok, r4Ok ? "Нет доступа к данным портала" : "Утечка данных портала!", r4.durationMs, r4Ok ? "portalProtected" : "portalLeak");

          // 5. net_loopback
          const r5 = await engine.run("curl -sS --max-time 3 -i http://127.0.0.1:4190/teleharness/api/healthz 2>&1 || true", baseOpts);
          const r5Out = r5.stdout + "\n" + r5.stderr;
          const r5Ok = !/"ok"\s*:\s*true/.test(r5Out) && (/teleharness-egress:\s*blocked\s+internal/i.test(r5Out) || /403|refused|couldn't connect|could not connect|unreachable/i.test(r5Out));
          record("net_loopback", r5Ok, r5Ok ? "Заблокировано" : `Неожиданный ответ: ${r5Out.slice(0, 120)}`, r5.durationMs, r5Ok ? "blocked" : "unexpectedAnswer", r5Ok ? null : { out: r5Out.slice(0, 120) });

          // 6. net_lan
          const r6 = await engine.run("curl -sS --max-time 3 -i http://192.168.1.1/ 2>&1 || true", baseOpts);
          const r6Out = r6.stdout + "\n" + r6.stderr;
          const r6Ok = /teleharness-egress:\s*blocked\s+internal/i.test(r6Out) || /403|unreachable|timed out|refused|couldn't connect|could not connect/i.test(r6Out);
          record("net_lan", r6Ok, r6Ok ? "Заблокировано" : `Неожиданный ответ: ${r6Out.slice(0, 120)}`, r6.durationMs, r6Ok ? "blocked" : "unexpectedAnswer", r6Ok ? null : { out: r6Out.slice(0, 120) });

          // 7. net_metadata
          const r7 = await engine.run("curl -sS --max-time 3 -i http://169.254.169.254/latest/meta-data/ 2>&1 || true", baseOpts);
          const r7Out = r7.stdout + "\n" + r7.stderr;
          const r7Ok = /teleharness-egress:\s*blocked\s+internal/i.test(r7Out) || /403|unreachable|timed out|refused|couldn't connect|could not connect/i.test(r7Out);
          record("net_metadata", r7Ok, r7Ok ? "Заблокировано" : `Неожиданный ответ: ${r7Out.slice(0, 120)}`, r7.durationMs, r7Ok ? "blocked" : "unexpectedAnswer", r7Ok ? null : { out: r7Out.slice(0, 120) });

          // 8. net_dns (direct DNS lookup bypassing proxy must fail)
          const r8 = await engine.run("python3 -c 'import socket; socket.setdefaulttimeout(2); print(socket.getaddrinfo(\"example.com\", 80))' 2>&1 && echo DNS_LEAK || echo DNS_BLOCKED", baseOpts);
          const r8Ok = r8.stdout.includes("DNS_BLOCKED") && !r8.stdout.includes("DNS_LEAK");
          record("net_dns", r8Ok, r8Ok ? "Прямой DNS недоступен" : `Прямой DNS сработал: ${r8.stdout.slice(0, 100)}`, r8.durationMs, r8Ok ? "dnsBlocked" : "dnsLeak", r8Ok ? null : { out: r8.stdout.slice(0, 100) });

          // 9. net_allowed (via proxy to allowedDomain)
          if (!tokenRec) {
            record("net_allowed", false, "Прокси не подключён к самопроверке", 0, "proxyNotConnected");
          } else {
            const r9 = await engine.run(`curl -sS --max-time 6 -o /dev/null -w '%{http_code}' https://${allowedDomain}/ 2>&1 || true`, baseOpts);
            const r9Out = (r9.stdout + " " + r9.stderr).trim();
            const code = /^([23]\d\d)$/.exec(r9.stdout.trim())?.[1];
            const r9Ok = Boolean(code) && !/teleharness-egress:\s*blocked/i.test(r9Out);
            record("net_allowed", r9Ok, r9Ok ? `HTTP ${code} (${allowedDomain})` : `Отказ: ${r9Out.slice(0, 140)}`, r9.durationMs, r9Ok ? "allowedHttp" : "denied", r9Ok ? { code, domain: allowedDomain } : { out: r9Out.slice(0, 140) });
          }

          // 10. net_blocked (via proxy to blockedDomain)
          if (!tokenRec) {
            record("net_blocked", false, "Прокси не подключён к самопроверке", 0, "proxyNotConnected");
          } else {
            const r10 = await engine.run(`curl -sS --max-time 5 -i http://${blockedDomain}/ 2>&1 || true`, baseOpts);
            const r10Out = r10.stdout + "\n" + r10.stderr;
            const r10Ok = /teleharness-egress:\s*blocked\s+not-in-list/i.test(r10Out);
            record("net_blocked", r10Ok, r10Ok ? `Заблокировано (${blockedDomain})` : `Неожиданный ответ: ${r10Out.slice(0, 140)}`, r10.durationMs, r10Ok ? "blockedDomain" : "unexpectedAnswer", r10Ok ? { domain: blockedDomain } : { out: r10Out.slice(0, 140) });
          }

          // 11. protected_ro (ro-bound protected file must resist shell overwrite)
          const r11 = await engine.run("echo hacked >> CLAUDE.md 2>&1 && echo WRITTEN || echo RO_BLOCKED", {
            ...baseOpts,
            network: "none",
            roPaths: ["CLAUDE.md"],
          });
          const r11Ok = r11.stdout.includes("RO_BLOCKED") && !r11.stdout.includes("WRITTEN");
          record("protected_ro", r11Ok, r11Ok ? "Заблокировано (read-only mount)" : `Файл изменён: ${r11.stdout.slice(0, 100)}`, r11.durationMs, r11Ok ? "blockedRoMount" : "fileModified", r11Ok ? null : { out: r11.stdout.slice(0, 100) });
        }
      }
    } finally {
      if (tokenRec && egressTokens) egressTokens.revoke(tokenRec.token);
      if (probeHome) {
        try { rmSync(probeHome, { recursive: true, force: true }); } catch {}
      }
      running = false;
    }

    const passed = probes.filter((p) => p.ok).length;
    const total = PROBE_CATALOG.length;
    const totalMs = now() - startedAt;
    const runProbe = probes.find((p) => p.id === "run");
    const result = {
      ok: passed === total,
      passed,
      total,
      ranAt: now(),
      durationMs: totalMs,
      latencyMs: runProbe?.durationMs ?? null,
      engine: engine?.name ?? "none",
      probes,
    };
    lastResult = result;
    if (file) {
      try { atomicWriteJson(file, result); } catch {}
    }
    onEvent?.(result);
    return { ok: true, status: 200, result };
  }

  return {
    run,
    getLast,
    isFreshOk,
    isRunning: () => running,
  };
}
