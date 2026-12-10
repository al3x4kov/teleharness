// FEAT-23.3: Admin-only Dev Services & Debugger Radar API routes.
// Strictly scope: "admin" — tenants always get 403 before the handler runs.
import path from "node:path";
import { createDevServicesRadar, formatServicesContext } from "../lib/dev-services.js";

export function devServicesRoutes(deps) {
  const {
    sendJson,
    errLog = () => {},
    radar = createDevServicesRadar(),
    projectsForAdmin = async () => [],
  } = deps;

  async function resolveProjects(user) {
    try {
      const list = await projectsForAdmin(user);
      return Array.isArray(list) ? list : [];
    } catch (err) {
      errLog("dev-services.projects", err);
      return [];
    }
  }

  return [
    {
      method: "GET",
      path: "/teleharness/api/dev-services",
      scope: "admin",
      handler: async ({ res, url, user }) => {
        const rawDir = (url.searchParams.get("directory") ?? "").trim();
        if (rawDir && !path.isAbsolute(rawDir)) {
          return sendJson(res, 400, { error: "directory must be an absolute path" });
        }
        const refresh = url.searchParams.get("refresh") === "1";
        try {
          const projects = await resolveProjects(user);
          const snap = await radar.scan({
            projects,
            directory: rawDir || null,
            refresh,
          });
          return sendJson(res, 200, snap);
        } catch (err) {
          errLog("dev-services.list", err);
          return sendJson(res, 500, { error: "Не удалось собрать список локальных сервисов и дебаггеров." });
        }
      },
    },
    {
      method: "GET",
      path: "/teleharness/api/dev-services/context",
      scope: "admin",
      handler: async ({ res, url, user }) => {
        const rawDir = (url.searchParams.get("directory") ?? "").trim();
        if (rawDir && !path.isAbsolute(rawDir)) {
          return sendJson(res, 400, { error: "directory must be an absolute path" });
        }
        const refresh = url.searchParams.get("refresh") === "1";
        try {
          const projects = await resolveProjects(user);
          const snap = await radar.scan({
            projects,
            directory: rawDir || null,
            refresh,
          });
          return sendJson(res, 200, {
            directory: snap.directory,
            text: formatServicesContext(snap.directory, snap.items, { portsDiscovery: snap.portsDiscovery }),
            count: snap.items.length,
            portsDiscovery: snap.portsDiscovery,
            scannedAt: snap.scannedAt,
          });
        } catch (err) {
          errLog("dev-services.context", err);
          return sendJson(res, 500, { error: "Не удалось сформировать контекст сервисов." });
        }
      },
    },
  ];
}
