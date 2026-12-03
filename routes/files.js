// TASK-12.18 / ADR-001 step 3: workspace-file routes (moved out of
// server.js handleApi without behaviour change). The directory gate lives in
// routes/router.js (scope "dirQuery"); handlers get ctx.dir already allowed.
//
// deps: { sendJson, homeDir, fileRoots, serveWorkspaceFile,
//         workspaceFileExists, turnFiles, parseWindows, errLog,
//         dirProblem, driveProblem, dirProblemText, dirAllowed }
import { statSync } from "node:fs";
import path from "node:path";
import { canonicalDir, checkDirProblem } from "../lib/workspace-registry.js";

export function fileRoutes(deps) {
  const { sendJson } = deps;
  const inFlightBytes = new Map(); // userId -> reserved bytes for concurrent uploads (BUG-302)
  const reserve = (uid, n) => {
    if (!uid || !n) return () => {};
    inFlightBytes.set(uid, (inFlightBytes.get(uid) ?? 0) + n);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = (inFlightBytes.get(uid) ?? 0) - n;
      if (cur > 0) inFlightBytes.set(uid, cur);
      else inFlightBytes.delete(uid);
    };
  };
  const fallbackDir = ({ user }) => (typeof deps.defaultDir === "function" ? deps.defaultDir(user, deps.chatDir) : deps.homeDir);

  return [
    // Binary attachment upload: streamed to the session folder. Tenants may
    // only land files inside their own scope, within their per-file limit and
    // total quota (BUG-12.10). Scope "user": the directory rules differ from
    // dirQuery (admin shape check, body drained on refusal, defaultDir) and
    // stay in the handler verbatim.
    {
      method: "POST",
      path: "/teleharness/api/upload",
      scope: "user",
      handler: ({ req, res, url, user, admin }) => {
        const { config } = deps;
        let dir = url.searchParams.get("directory");
        if (dir) {
          if (admin) {
            const problem = deps.dirProblem(dir);
            if (problem) {
              req.resume();
              return sendJson(res, 400, { error: deps.dirProblemText(problem), code: problem });
            }
          }
          if (!deps.dirAllowed(user, dir)) {
            req.resume();
            return sendJson(res, 403, { error: "outside your scope" });
          }
        } else {
          dir = deps.defaultDir(user, deps.chatDir);
        }
        if (admin) return deps.handleUpload(req, res, url, dir);
        const quota = config.TELEHARNESS_TENANT_UPLOAD_QUOTA;
        const uid = user?.id ?? "";
        const inFlight = quota ? (inFlightBytes.get(uid) ?? 0) : 0;
        const used = (quota ? deps.tenantUploadBytes(user) : 0) + inFlight;
        const rawLen = Number(req.headers["content-length"]);
        const declared = Number.isFinite(rawLen) && rawLen > 0 ? rawLen : 0;
        if (quota && used + declared > quota) {
          req.resume();
          return sendJson(res, 413, { error: "upload quota exceeded" });
        }
        const perFile = config.TELEHARNESS_TENANT_UPLOAD_LIMIT || deps.uploadLimit;
        const left = quota ? Math.max(0, quota - used) : Infinity;
        const maxBytes = Math.min(perFile, left, deps.uploadLimit);
        const reserved = quota ? (declared > 0 ? declared : maxBytes) : 0;
        const release = reserve(uid, reserved);
        res.once?.("finish", release);
        res.once?.("close", release);
        try {
          const ret = deps.handleUpload(req, res, url, dir, maxBytes);
          if (ret && typeof ret.finally === "function") return ret.finally(release);
          return ret;
        } catch (err) {
          release();
          throw err;
        }
      },
    },
    // ISSUE-009: a chip removed before sending takes its uploaded file with it
    // (no orphans in .teleharness-uploads). Only a plain stored name inside the
    // folder's .teleharness-uploads is accepted; scope rules = the upload's.
    {
      method: "DELETE",
      path: "/teleharness/api/upload",
      scope: "user",
      handler: ({ res, url, user, admin }) => {
        const { path } = deps;
        const dir = url.searchParams.get("directory") || deps.defaultDir(user, deps.chatDir);
        const name = String(url.searchParams.get("name") ?? "");
        if (admin && deps.dirProblem(dir)) return sendJson(res, 400, { error: deps.dirProblemText(deps.dirProblem(dir)) });
        if (!deps.dirAllowed(user, dir)) return sendJson(res, 403, { error: "outside your scope" });
        if (!name || name !== path.basename(name) || name !== deps.sanitizeFilename(name) || name === "." || name === "..")
          return sendJson(res, 400, { error: "bad name" });
        const base = path.join(dir, deps.uploadDir);
        const target = path.join(base, name);
        if (path.dirname(target) !== base) return sendJson(res, 400, { error: "bad name" });
        try {
          deps.unlinkSync(target);
        } catch (err) {
          if (err?.code !== "ENOENT") {
            deps.errLog("upload.delete", err);
            return sendJson(res, 500, { error: "delete failed" });
          }
        }
        return sendJson(res, 200, { ok: true });
      },
    },
    // Folder check for the «new project» modal (shape, scope, existing drive);
    // nothing is created. Its own order: shape → scope (400 before 403).
    {
      method: "GET",
      path: "/teleharness/api/dircheck",
      scope: "user",
      handler: ({ res, url, user }) => {
        const dir = url.searchParams.get("directory") ?? "";
        const problem = checkDirProblem(dir, deps.dirProblem) ?? deps.driveProblem(dir);
        if (problem) return sendJson(res, 400, { error: deps.dirProblemText(problem), code: problem });
        if (!deps.dirAllowed(user, dir)) return sendJson(res, 403, { error: "outside your scope" });
        // BUG-438: reject existing non-directory paths (regular files, etc.)
        let exists = false;
        let isDir = false;
        try {
          const st = statSync(dir);
          exists = true;
          isDir = st.isDirectory();
          if (!isDir) {
            return sendJson(res, 400, {
              ok: false,
              exists: true,
              isDir: false,
              code: "not-directory",
              error: "указанный путь является файлом, а не папкой",
            });
          }
        } catch (err) {
          let notDir = err?.code === "ENOTDIR";
          if (!notDir && err?.code === "ENOENT") {
            let cur = path.dirname(dir);
            for (let i = 0; i < 64 && cur && cur !== path.dirname(cur); i++) {
              try {
                if (!statSync(cur).isDirectory()) {
                  notDir = true;
                  break;
                }
                break;
              } catch (e2) {
                if (e2?.code === "ENOTDIR") {
                  notDir = true;
                  break;
                }
                if (e2?.code !== "ENOENT") break;
                cur = path.dirname(cur);
              }
            }
          }
          if (notDir) {
            return sendJson(res, 400, {
              ok: false,
              exists: false,
              isDir: false,
              code: "not-directory",
              error: "указанный путь не может быть папкой",
            });
          }
        }
        const canonical = exists ? canonicalDir(dir) : dir;
        return sendJson(res, 200, { ok: true, exists, isDir, canonical });
      },
    },
    // Workspace file for chat artifact preview/download (lib/file.js: lexical
    // AND realpath containment, CSP sandbox for active documents).
    {
      method: ["GET", "HEAD"],
      path: "/teleharness/api/file",
      scope: "dirQuery",
      dirDefault: fallbackDir,
      handler: ({ req, res, url, user, dir }) =>
        deps.serveWorkspaceFile(req, res, {
          directory: dir,
          target: url.searchParams.get("path"),
          download: url.searchParams.get("download") === "1",
          extraRoots: deps.fileRoots(user), // undefined for admin → module default
        }),
    },
    // BUG-090 (BUG-05.16): batch existence check for GUESSED pictures —
    // ?directory=<dir>&path=a&path=b… → {exists:[bool…]} in the same order.
    {
      method: "GET",
      path: "/teleharness/api/file/exists",
      scope: "dirQuery",
      dirDefault: fallbackDir,
      handler: ({ res, url, user, dir }) => {
        const paths = url.searchParams.getAll("path");
        if (paths.length === 0 || paths.length > 100) return sendJson(res, 400, { error: "1..100 path params required" });
        const roots = deps.fileRoots(user);
        return sendJson(res, 200, { exists: paths.map((t) => deps.workspaceFileExists(dir, t, roots)) });
      },
    },
    // BUG-092: files the agent made/changed in the chat folder per turn window
    // (lib/turn-files.js) — file cards for script-made files in both engines.
    {
      method: "GET",
      path: "/teleharness/api/turn-files",
      scope: "dirQuery", // no default: an absolute ?directory= is required
      handler: ({ res, url, dir }) => {
        try {
          return sendJson(res, 200, { files: deps.turnFiles(dir, deps.parseWindows(url.searchParams.get("w"))) });
        } catch (err) {
          deps.errLog("turn-files", err);
          return sendJson(res, 500, { error: "scan failed" });
        }
      },
    },
  ];
}
