// FEAT-21.3: admin-only маршруты Telegram-моста (/teleharness/api/telegram/*).
// Все маршруты имеют scope: "admin" — тенанты получают 403 до входа в обработчик.

export function telegramRoutes({ sendJson, readJsonBody, errLog, bridge }) {
  const getBridge = () => (typeof bridge === "function" ? bridge() : bridge);

  return [
    {
      method: "GET",
      path: "/teleharness/api/telegram/status",
      scope: "admin",
      handler: ({ res }) => {
        const b = getBridge();
        if (!b) return sendJson(res, 503, { error: "Telegram bridge unavailable" });
        return sendJson(res, 200, b.getStatus());
      },
    },
    {
      method: "PUT",
      path: "/teleharness/api/telegram/config",
      scope: "admin",
      handler: async ({ req, res }) => {
        const b = getBridge();
        if (!b) return sendJson(res, 503, { error: "Telegram bridge unavailable" });
        const body = await readJsonBody(req, 64 * 1024);
        if (body === null) return sendJson(res, 400, { error: "Некорректный JSON" });
        try {
          const r = await b.updateConfig(body);
          if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code ?? null });
          return sendJson(res, 200, r.state);
        } catch (err) {
          errLog?.("telegram.config", err);
          return sendJson(res, 500, { error: "Не удалось сохранить настройки Telegram" });
        }
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/telegram/pair-code",
      scope: "admin",
      handler: ({ res }) => {
        const b = getBridge();
        if (!b) return sendJson(res, 503, { error: "Telegram bridge unavailable" });
        const r = b.generatePairCode();
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error, code: r.code ?? null, cooldownUntil: r.cooldownUntil ?? null });
        return sendJson(res, 200, { code: r.code, expiresAt: r.expiresAt, ttlSec: r.ttlSec });
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/telegram/test",
      scope: "admin",
      handler: async ({ res }) => {
        const b = getBridge();
        if (!b) return sendJson(res, 503, { error: "Telegram bridge unavailable" });
        try {
          const r = await b.sendTestMessage();
          return sendJson(res, r.status || (r.ok ? 200 : 502), r);
        } catch (err) {
          errLog?.("telegram.test", err);
          return sendJson(res, 502, { ok: false, error: "Не удалось отправить тестовое сообщение" });
        }
      },
    },
    {
      method: "DELETE",
      path: /^\/teleharness\/api\/telegram\/chats\/([^/]+)$/,
      scope: "admin",
      handler: ({ res, match }) => {
        const b = getBridge();
        if (!b) return sendJson(res, 503, { error: "Telegram bridge unavailable" });
        let chatId = match[1];
        try {
          chatId = decodeURIComponent(chatId);
        } catch {}
        const r = b.removeChat(chatId);
        if (!r.ok) return sendJson(res, r.status || 404, { error: r.error });
        return sendJson(res, 200, r.state);
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/telegram/emergency-revoke",
      scope: "admin",
      handler: ({ res }) => {
        const b = getBridge();
        if (!b) return sendJson(res, 503, { error: "Telegram bridge unavailable" });
        const r = b.emergencyRevoke();
        return sendJson(res, 200, r.state);
      },
    },
  ];
}
