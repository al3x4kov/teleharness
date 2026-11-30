// FEAT-21.5: admin-only маршруты Systemd + Timers + Journald Lite UI (/teleharness/api/host/systemd/*).
// Все маршруты имеют scope: "admin" — тенанты получают 403 до входа в обработчик.

export function systemdRoutes({ sendJson, errLog, manager }) {
  const getMgr = () => (typeof manager === "function" ? manager() : manager);

  return [
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/status",
      scope: "admin",
      handler: ({ res }) => {
        const m = getMgr();
        if (!m) return sendJson(res, 503, { available: false, reason: "unavailable" });
        return sendJson(res, 200, m.getStatus());
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/units",
      scope: "admin",
      handler: async ({ res, url }) => {
        const m = getMgr();
        if (!m) return sendJson(res, 503, { available: false, reason: "unavailable" });
        try {
          const all = url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true";
          const data = await m.listUnits({ all });
          return sendJson(res, 200, data);
        } catch (err) {
          errLog?.("systemd.units", err);
          return sendJson(res, 500, { error: "Не удалось получить список служб" });
        }
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/timers",
      scope: "admin",
      handler: async ({ res }) => {
        const m = getMgr();
        if (!m) return sendJson(res, 503, { available: false, reason: "unavailable" });
        try {
          const data = await m.listTimers();
          return sendJson(res, 200, data);
        } catch (err) {
          errLog?.("systemd.timers", err);
          return sendJson(res, 500, { error: "Не удалось получить список таймеров" });
        }
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/journal",
      scope: "admin",
      handler: async ({ res, url }) => {
        const m = getMgr();
        if (!m) return sendJson(res, 503, { error: "Systemd unavailable" });
        try {
          const unit = url.searchParams.get("unit") ?? "";
          const since = url.searchParams.get("since") ?? "1h";
          const priority = url.searchParams.get("priority") ?? "all";
          const lines = Number(url.searchParams.get("lines") || 200);
          const q = url.searchParams.get("q") ?? "";
          const r = await m.readJournal({ unit, since, priority, lines, q });
          if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code ?? null });
          return sendJson(res, 200, r);
        } catch (err) {
          errLog?.("systemd.journal", err);
          return sendJson(res, 500, { error: "Не удалось прочитать журнал" });
        }
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/host/systemd/journal/stream",
      scope: "admin",
      handler: ({ req, res, url }) => {
        const m = getMgr();
        if (!m) return sendJson(res, 503, { error: "Systemd unavailable" });
        const unit = url.searchParams.get("unit") ?? "";
        const priority = url.searchParams.get("priority") ?? "all";
        m.streamJournal({ unit, priority }, req, res);
      },
    },
    {
      method: "POST",
      path: /^\/teleharness\/api\/host\/systemd\/units\/([^/]+)\/(restart|start|stop)$/,
      scope: "admin",
      handler: async ({ res, match }) => {
        const m = getMgr();
        if (!m) return sendJson(res, 503, { error: "Systemd unavailable" });
        let unit = match[1];
        try {
          unit = decodeURIComponent(unit);
        } catch {
          return sendJson(res, 400, { error: "Некорректное имя юнита", code: "invalid_unit" });
        }
        const action = match[2];
        try {
          const r = await m.runUnitAction(unit, action);
          if (!r.ok) {
            return sendJson(res, r.status || 400, {
              error: r.error,
              code: r.code ?? null,
              exitCode: r.exitCode ?? null,
              tail: r.tail ?? undefined,
            });
          }
          return sendJson(res, 200, r);
        } catch (err) {
          errLog?.("systemd.action", err);
          return sendJson(res, 500, { error: "Не удалось выполнить действие над службой" });
        }
      },
    },
  ];
}
