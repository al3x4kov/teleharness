// FEAT-21.2: HTTP-маршруты Cross-CLI MCP Control Plane (/teleharness/api/mcp/control/*).
// Все маршруты имеют scope: "admin" — тенанты получают 403 до входа в обработчик (N-10 / N2.11).
import {
  applySync,
  deleteProfile,
  inspectAll,
  isValidBackupId,
  listBackups,
  listProfiles,
  planSync,
  probeServer,
  restoreBackup,
  sanitizePlanForClient,
  saveProfile,
  saveTokenBudgetSettings,
} from "../lib/mcp-control.js";

function safeDecode(raw) {
  try {
    return decodeURIComponent(String(raw ?? ""));
  } catch {
    return null;
  }
}

export function mcpControlRoutes(deps) {
  const {
    sendJson,
    readJsonBody,
    errLog = () => {},
    controlOpts = () => ({}),
    firewall = null,
  } = deps;
  const fw = () => (typeof firewall === "function" ? firewall() : firewall);
  const optsWithFirewall = () => {
    const base = controlOpts();
    const f = fw();
    return f ? { ...base, firewall: f } : base;
  };

  return [
    // GET /teleharness/api/mcp/control/state
    {
      method: "GET",
      path: "/teleharness/api/mcp/control/state",
      scope: "admin",
      handler: async ({ res }) => {
        try {
          const state = inspectAll(controlOpts());
          const f = fw();
          if (f && typeof f.scan === "function") {
            try {
              const snap = f.scan();
              state.firewall = {
                counts: snap.counts,
                mcpByName: snap.mcpByName,
                taintPolicy: snap.taintPolicy,
              };
            } catch {}
          }
          sendJson(res, 200, state);
        } catch (err) {
          errLog("mcpControl.state", err);
          sendJson(res, 500, { error: "Не удалось прочитать MCP-конфиги CLI." });
        }
      },
    },

    // PUT /teleharness/api/mcp/control/budget (FEAT-21.20)
    {
      method: "PUT",
      path: "/teleharness/api/mcp/control/budget",
      scope: "admin",
      handler: async ({ req, res }) => {
        try {
          const body = await readJsonBody(req, 65_536);
          if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
          const result = saveTokenBudgetSettings(controlOpts(), body || {});
          if (!result.ok) {
            return sendJson(res, result.status || 422, { error: result.error });
          }
          const f = fw();
          if (f && typeof f.scan === "function" && result.state) {
            try {
              const snap = f.scan();
              result.state.firewall = {
                counts: snap.counts,
                mcpByName: snap.mcpByName,
                taintPolicy: snap.taintPolicy,
              };
            } catch {}
          }
          sendJson(res, 200, result);
        } catch (err) {
          errLog("mcpControl.budget.save", err);
          sendJson(res, 400, { error: err?.message || "Не удалось сохранить порог бюджета токенов MCP." });
        }
      },
    },

    // POST /teleharness/api/mcp/control/plan
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/plan",
      scope: "admin",
      handler: async ({ req, res }) => {
        try {
          const body = await readJsonBody(req, 65_536);
          if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
          const plan = planSync(optsWithFirewall(), body || {});
          if (!plan.ok) {
            return sendJson(res, plan.status || 422, { error: plan.error, code: plan.code });
          }
          sendJson(res, 200, sanitizePlanForClient(plan));
        } catch (err) {
          errLog("mcpControl.plan", err);
          sendJson(res, 400, { error: err?.message || "Некорректный запрос плана синка." });
        }
      },
    },

    // POST /teleharness/api/mcp/control/apply
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/apply",
      scope: "admin",
      handler: async ({ req, res, user }) => {
        try {
          const body = await readJsonBody(req, 65_536);
          if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
          const result = applySync(optsWithFirewall(), { ...(body || {}), _actor: user || null });
          if (!result.ok) {
            return sendJson(res, result.status || 500, result);
          }
          const f = fw();
          if (f && typeof f.scan === "function") {
            try {
              const snap = f.scan({ force: true });
              if (result.state) {
                result.state.firewall = {
                  counts: snap.counts,
                  mcpByName: snap.mcpByName,
                  taintPolicy: snap.taintPolicy,
                };
              }
            } catch {}
          }
          sendJson(res, 200, result);
        } catch (err) {
          errLog("mcpControl.apply", err);
          sendJson(res, 500, { error: err?.message || "Ошибка применения MCP-конфигурации." });
        }
      },
    },

    // POST /teleharness/api/mcp/control/probe
    {
      method: "POST",
      path: "/teleharness/api/mcp/control/probe",
      scope: "admin",
      handler: async ({ req, res }) => {
        try {
          const body = await readJsonBody(req, 65_536);
          if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
          const result = await probeServer(optsWithFirewall(), body || {});
          if (result && result.status && result.status >= 400) {
            return sendJson(res, result.status, result);
          }
          sendJson(res, 200, result);
        } catch (err) {
          errLog("mcpControl.probe", err);
          sendJson(res, 500, { error: "Не удалось выполнить проверку MCP-сервера." });
        }
      },
    },

    // GET /teleharness/api/mcp/control/profiles
    {
      method: "GET",
      path: "/teleharness/api/mcp/control/profiles",
      scope: "admin",
      handler: async ({ res }) => {
        try {
          const state = inspectAll(controlOpts());
          sendJson(res, 200, {
            profiles: listProfiles(controlOpts(), state.servers.map((s) => s.name)),
            activeProfileId: state.activeProfileId,
          });
        } catch (err) {
          errLog("mcpControl.profiles.list", err);
          sendJson(res, 500, { error: "Не удалось загрузить профили MCP." });
        }
      },
    },

    // PUT /teleharness/api/mcp/control/profiles/:id
    {
      method: "PUT",
      path: /^\/teleharness\/api\/mcp\/control\/profiles\/([^/]+)$/,
      scope: "admin",
      handler: async ({ req, res, match }) => {
        const id = safeDecode(match[1]);
        if (!id) return sendJson(res, 400, { error: "Некорректный идентификатор профиля." });
        try {
          const body = await readJsonBody(req, 65_536);
          if (req._bodyTooLarge) return sendJson(res, 413, { error: "Слишком большое тело запроса." });
          const r = saveProfile(controlOpts(), { ...(body || {}), id });
          if (!r.ok) return sendJson(res, r.status || 400, { error: r.error });
          sendJson(res, 200, r);
        } catch (err) {
          errLog("mcpControl.profiles.save", err);
          sendJson(res, 400, { error: err?.message || "Не удалось сохранить профиль." });
        }
      },
    },

    // DELETE /teleharness/api/mcp/control/profiles/:id
    {
      method: "DELETE",
      path: /^\/teleharness\/api\/mcp\/control\/profiles\/([^/]+)$/,
      scope: "admin",
      handler: async ({ res, match }) => {
        const id = safeDecode(match[1]);
        if (!id) return sendJson(res, 400, { error: "Некорректный идентификатор профиля." });
        const r = deleteProfile(controlOpts(), id);
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error });
        sendJson(res, 200, r);
      },
    },

    // GET /teleharness/api/mcp/control/backups
    {
      method: "GET",
      path: "/teleharness/api/mcp/control/backups",
      scope: "admin",
      handler: async ({ res }) => {
        try {
          sendJson(res, 200, { backups: listBackups(controlOpts()) });
        } catch (err) {
          errLog("mcpControl.backups.list", err);
          sendJson(res, 500, { error: "Не удалось загрузить список снимков." });
        }
      },
    },

    // POST /teleharness/api/mcp/control/backups/:id/restore
    {
      method: "POST",
      path: /^\/teleharness\/api\/mcp\/control\/backups\/([^/]+)\/restore$/,
      scope: "admin",
      handler: async ({ res, match }) => {
        const id = safeDecode(match[1]);
        if (!id || !isValidBackupId(id)) {
          return sendJson(res, 400, { error: "Некорректный идентификатор снимка." });
        }
        try {
          const r = restoreBackup(controlOpts(), id);
          if (!r.ok) return sendJson(res, r.status || 400, r);
          sendJson(res, 200, r);
        } catch (err) {
          errLog("mcpControl.backups.restore", err);
          sendJson(res, 500, { error: "Не удалось восстановить снимок." });
        }
      },
    },
  ];
}
