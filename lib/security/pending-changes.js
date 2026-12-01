// FEAT-20.5 (Tasks 3.3, 3.4): Pending protected-file changes store.
// Stages proposed contents under <root>/.teleharness-pending/<id>.
// Atomic apply verifies O_NOFOLLOW path safety inside root + sha256 match (409 on conflict)
// and invokes optional turn-undo backup hook before swapping.
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { sha256Buffer } from "./memory-guard.js";

function atomicWriteJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

/**
 * Walks `relPath` inside `root` verifying no path component is a symlink (O_NOFOLLOW)
 * and no traversal escapes `root`. Creates missing parent dirs safely if `createParents`.
 */
function verifyNoSymlinkPath(root, relPath, { createParents = false } = {}) {
  const absRoot = path.resolve(root);
  const parts = String(relPath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) {
    return { ok: false, code: "invalid_path", error: "Недопустимый относительный путь" };
  }
  let cur = absRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = path.join(cur, parts[i]);
    if (createParents) {
      try {
        mkdirSync(next);
        cur = next;
        continue;
      } catch (err) {
        if (err?.code !== "EEXIST") {
          return { ok: false, code: "stat_failed", error: "Не удалось создать промежуточную папку" };
        }
      }
    }
    let st;
    try {
      st = lstatSync(next);
    } catch (err) {
      if (err?.code === "ENOENT") {
        return { ok: true, absPath: path.join(absRoot, ...parts), exists: false, content: null };
      }
      return { ok: false, code: "stat_failed", error: "Не удалось проверить путь" };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, code: "symlink_denied", error: "Путь содержит символическую ссылку" };
    }
    if (!st.isDirectory()) {
      return { ok: false, code: "not_directory", error: "Промежуточный путь не является папкой" };
    }
    cur = next;
  }
  // Single-open O_NOFOLLOW check + read on target to eliminate TOCTOU race
  const target = path.join(absRoot, ...parts);
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = openSync(target, flags);
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { ok: true, absPath: target, exists: false, content: null };
    }
    if (err?.code === "EISDIR") {
      return { ok: false, code: "is_directory", error: "Целевой путь является папкой" };
    }
    return { ok: false, code: "symlink_denied", error: "Не удалось безопасно открыть файл (O_NOFOLLOW)" };
  }
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) {
      return { ok: false, code: "is_directory", error: "Целевой путь является папкой" };
    }
    const content = readFileSync(fd);
    return { ok: true, absPath: target, exists: true, content };
  } finally {
    closeSync(fd);
  }
}

export function createPendingStore({ dataDir, now = () => Date.now(), onEvent = null } = {}) {
  const file = dataDir ? path.join(dataDir, "security", "pending.json") : null;
  let items = [];

  if (file) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = [];
    }
  }

  function save() {
    if (!file) return;
    atomicWriteJson(file, items);
  }

  function stage({ userId, chatId = null, root, relPath, kind = "write", pattern = null, origSha256 = null, proposedContent = "" } = {}) {
    const id = `chg_${randomUUID().slice(0, 12)}`;
    const absRoot = path.resolve(root);
    const pendingDir = path.join(absRoot, ".teleharness-pending");
    mkdirSync(pendingDir, { recursive: true });
    const stageFile = path.join(pendingDir, `${id}.txt`);
    writeFileSync(stageFile, String(proposedContent), "utf8");

    const rec = {
      id,
      userId: String(userId ?? ""),
      chatId: chatId ? String(chatId) : null,
      root: absRoot,
      relPath: String(relPath).replace(/\\/g, "/"),
      stageFile,
      kind,
      pattern,
      origSha256: origSha256 ?? null,
      proposedSha256: sha256Buffer(Buffer.from(String(proposedContent), "utf8")),
      preview: String(proposedContent).slice(0, 1000),
      status: "pending",
      version: 1,
      createdAt: now(),
      decidedAt: null,
    };
    items.unshift(rec);
    if (items.length > 500) items.length = 500;
    save();
    onEvent?.("staged", { ...rec });
    return { ...rec };
  }

  function list({ userId = null, status = null } = {}) {
    let out = items;
    if (userId) out = out.filter((i) => i.userId === String(userId));
    if (status) out = out.filter((i) => i.status === status);
    return out.map((i) => ({ ...i }));
  }

  function get(id) {
    const it = items.find((i) => i.id === id);
    return it ? { ...it } : null;
  }

  function apply(id, { userId = null, isAdmin = false, onBackup = null } = {}) {
    const rec = items.find((i) => i.id === id);
    if (!rec) return { ok: false, status: 404, code: "not_found", error: "Отложенное изменение не найдено" };
    if (!isAdmin && userId && rec.userId !== String(userId)) {
      return { ok: false, status: 403, code: "forbidden", error: "Нет доступа к чужому изменению" };
    }
    if (rec.status !== "pending") {
      return { ok: false, status: 409, code: "already_decided", error: "По этому изменению уже принято решение", current: { ...rec } };
    }
    let proposed;
    try {
      proposed = readFileSync(rec.stageFile);
    } catch (err) {
      if (err?.code === "ENOENT") {
        return { ok: false, status: 410, code: "stage_missing", error: "Файл отложенного изменения отсутствует" };
      }
      throw err;
    }

    const check = verifyNoSymlinkPath(rec.root, rec.relPath, { createParents: true });
    if (!check.ok) {
      return { ok: false, status: 409, code: check.code, error: check.error };
    }

    // Verify current file sha256 matches snapshot taken at staging time (409 on conflict!)
    let currentSha = null;
    let currentBuf = null;
    if (check.exists) {
      currentBuf = check.content;
      currentSha = sha256Buffer(currentBuf);
    }
    if (currentSha !== rec.origSha256) {
      rec.status = "conflict";
      rec.version = (rec.version || 1) + 1;
      rec.decidedAt = now();
      save();
      return {
        ok: false,
        status: 409,
        code: "file_changed_conflict",
        error: "Файл был изменён с момента создания предложения — применить автоматически нельзя",
        current: { ...rec },
      };
    }

    // Turn-undo backup hook
    try {
      onBackup?.({ absPath: check.absPath, relPath: rec.relPath, existed: check.exists, content: currentBuf, chatId: rec.chatId });
    } catch {}

    // Atomic write via temp file in same directory
    const tmpTarget = path.join(path.dirname(check.absPath), `.teleharness-apply-${process.pid}-${Date.now()}`);
    writeFileSync(tmpTarget, proposed);
    renameSync(tmpTarget, check.absPath);
    try { unlinkSync(rec.stageFile); } catch {}

    rec.status = "applied";
    rec.version = (rec.version || 1) + 1;
    rec.decidedAt = now();
    save();
    onEvent?.("applied", { ...rec });
    return { ok: true, status: 200, change: { ...rec } };
  }

  function reject(id, { userId = null, isAdmin = false } = {}) {
    const rec = items.find((i) => i.id === id);
    if (!rec) return { ok: false, status: 404, code: "not_found", error: "Отложенное изменение не найдено" };
    if (!isAdmin && userId && rec.userId !== String(userId)) {
      return { ok: false, status: 403, code: "forbidden", error: "Нет доступа к чужому изменению" };
    }
    if (rec.status !== "pending") {
      return { ok: false, status: 409, code: "already_decided", error: "По этому изменению уже принято решение", current: { ...rec } };
    }
    try { rmSync(rec.stageFile, { force: true }); } catch {}
    rec.status = "rejected";
    rec.version = (rec.version || 1) + 1;
    rec.decidedAt = now();
    save();
    onEvent?.("rejected", { ...rec });
    return { ok: true, status: 200, change: { ...rec } };
  }

  return { stage, list, get, apply, reject };
}
