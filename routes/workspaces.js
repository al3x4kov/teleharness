// FEAT-23.1: Маршруты серверного Workspace Registry (/teleharness/api/workspaces*).
//   GET    /teleharness/api/workspaces[?refresh=1]        — объединённый каталог проектов (scope: user)
//   GET    /teleharness/api/workspaces/config             — корни сканирования (scope: admin)
//   PUT    /teleharness/api/workspaces/config             — сохранить корни + перескан (scope: admin)
//   POST   /teleharness/api/workspaces/pins               — закрепить папку (scope: user)
//   DELETE /teleharness/api/workspaces/pins?directory=    — открепить папку (scope: user)
//   GET    /teleharness/api/workspaces/browse[?path=]     — браузер директорий сервера (scope: admin)
import path from "node:path";
import { browseDirectory, expandHomeDir, workspaceDirAllowed } from "../lib/workspace-registry.js";

export function workspaceRoutes(deps) {
  const {
    sendJson,
    readJsonBody,
    errLog = () => {},
    registry,
    dirAllowed = () => false,
    dirProblem,
    extraDirsFor = async () => ({ dirs: [], counts: null, recentDir: null }),
    defaultBrowseDir,
  } = deps;

  return [
    {
      method: "GET",
      path: "/teleharness/api/workspaces",
      scope: "user",
      handler: async ({ res, url, user, admin }) => {
        try {
          const force = url.searchParams.get("refresh") === "1";
          const extra = await extraDirsFor(user, admin);
          const data = await registry.listForUser(user, {
            admin: Boolean(admin),
            dirAllowed,
            extraDirs: extra?.dirs ?? [],
            recentDir: extra?.recentDir ?? null,
            sessionCounts: extra?.counts ?? null,
            force,
          });
          sendJson(res, 200, { ...data, admin: Boolean(admin) });
        } catch (err) {
          errLog("workspaces.list", err);
          sendJson(res, 500, { error: "Не удалось загрузить реестр проектов." });
        }
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/workspaces/config",
      scope: "admin",
      handler: async ({ res }) => {
        try {
          sendJson(res, 200, registry.getConfig());
        } catch (err) {
          errLog("workspaces.config.get", err);
          sendJson(res, 500, { error: "Не удалось прочитать настройки проектов." });
        }
      },
    },
    {
      method: "PUT",
      path: "/teleharness/api/workspaces/config",
      scope: "admin",
      handler: async ({ req, res }) => {
        let body;
        try {
          body = await readJsonBody(req, 64 * 1024);
        } catch (err) {
          return sendJson(res, err?.status || 400, { error: err?.message || "Некорректный JSON" });
        }
        try {
          const r = await registry.setConfig({ roots: body?.roots });
          if (!r.ok) return sendJson(res, r.status || 400, { error: r.error });
          sendJson(res, 200, r);
        } catch (err) {
          errLog("workspaces.config.put", err);
          sendJson(res, 500, { error: "Не удалось сохранить корни проектов." });
        }
      },
    },
    {
      method: "POST",
      path: "/teleharness/api/workspaces/pins",
      scope: "user",
      handler: async ({ req, res, user, admin }) => {
        let body;
        try {
          body = await readJsonBody(req, 16 * 1024);
        } catch (err) {
          return sendJson(res, err?.status || 400, { error: err?.message || "Некорректный JSON" });
        }
        const rawDir = String(body?.directory ?? "").trim();
        if (!rawDir) {
          return sendJson(res, 400, { error: "Нужен абсолютный путь к папке." });
        }
        if (/(^|[\\/])\.\.([\\/]|$)/.test(rawDir)) {
          return sendJson(res, 400, { error: "Путь не должен содержать «..»." });
        }
        const isAdminUser = Boolean(admin ?? (user?.role === "admin"));
        const dir = isAdminUser ? expandHomeDir(rawDir) : rawDir;
        if (!dir || !path.isAbsolute(dir)) {
          return sendJson(res, 400, { error: "Нужен абсолютный путь к папке." });
        }
        if (!workspaceDirAllowed(user, dir, { admin: isAdminUser, dirAllowed, dirProblem })) {
          return sendJson(res, 403, { error: "Папка вне вашей области доступа." });
        }
        const r = registry.addPin(user.id, dir, { expandTilde: isAdminUser });
        if (!r.ok) return sendJson(res, r.status || 400, { error: r.error });
        sendJson(res, 200, r);
      },
    },
    {
      method: "DELETE",
      path: "/teleharness/api/workspaces/pins",
      scope: "user",
      handler: async ({ res, url, user }) => {
        const dir = String(url.searchParams.get("directory") ?? "").trim();
        if (!dir) return sendJson(res, 400, { error: "directory required" });
        const r = registry.removePin(user.id, dir);
        sendJson(res, 200, r);
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/workspaces/browse",
      scope: "admin",
      handler: async ({ res, url }) => {
        try {
          const target = url.searchParams.get("path") ?? "";
          const showHidden = url.searchParams.get("hidden") === "1";
          const r = await browseDirectory(target, {
            fallbackDir: defaultBrowseDir,
            showHidden,
            dirProblem,
          });
          if (!r.ok) return sendJson(res, r.status || 400, { error: r.error });
          sendJson(res, 200, r);
        } catch (err) {
          errLog("workspaces.browse", err);
          sendJson(res, 500, { error: "Не удалось прочитать каталог." });
        }
      },
    },
  ];
}
