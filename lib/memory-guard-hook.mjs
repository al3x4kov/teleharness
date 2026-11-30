#!/usr/bin/env node
// FEAT-20.5 (Task 3.2): Claude PreToolUse hook for Write|Edit|MultiEdit|NotebookEdit.
// Runs for ALL roles (admin AND tenant). Classifies target file against protected
// memory/instruction/git-hook patterns (path + realpath + hardlinks).
//   --mode ask   (when live approval bridge is active) → permissionDecision: "ask"
//   --mode defer (when no live bridge is available)    → stages pending change + "deny"
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { classifyPath, loadProtectedConfig, sha256Buffer } from "./security/memory-guard.js";
import { createPendingStore } from "./security/pending-changes.js";

function argOf(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

export function extractTargetPath(ev) {
  const inp = ev?.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {};
  return inp.file_path || inp.path || inp.notebook_path || null;
}

export function decideMemoryGuard(ev, { root, dataDir = null, userId = null, chatId = null, mode = "ask", patterns = null } = {}) {
  const tool = ev?.tool_name || "";
  if (!["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
  }
  const target = extractTargetPath(ev);
  if (!target) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
  }
  const effectiveRoot = root || ev?.cwd || process.cwd();
  const cfg = patterns ? { patterns } : loadProtectedConfig(dataDir);
  const hit = classifyPath(target, { root: effectiveRoot, patterns: cfg.patterns });
  if (!hit.protected) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
  }

  if (mode === "ask") {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: `Защищённый файл (${hit.relPath}, правило ${hit.pattern}) — требуется ваше подтверждение`,
      },
    };
  }

  // Defer mode: stage proposed content (if Write provides full content) and deny direct edit
  if (dataDir && userId) {
    try {
      const store = createPendingStore({ dataDir });
      const origSha256 = existsSync(hit.absPath) ? sha256Buffer(readFileSync(hit.absPath)) : null;
      const proposed = typeof ev?.tool_input?.content === "string"
        ? ev.tool_input.content
        : JSON.stringify(ev?.tool_input ?? {}, null, 2);
      store.stage({
        userId,
        chatId,
        root: effectiveRoot,
        relPath: hit.relPath,
        kind: tool.toLowerCase(),
        pattern: hit.pattern,
        origSha256,
        proposedContent: proposed,
      });
    } catch {}
  }

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `Изменение защищённого файла ${hit.relPath} отложено — пользователь должен подтвердить его в чате или в «Безопасность → Ждут решения»`,
    },
  };
}

const isMain = (() => {
  try {
    return path.resolve(process.argv[1] ?? "") === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  } catch {
    return false;
  }
})();

if (isMain) {
  const argv = process.argv.slice(2);
  let out;
  try {
    const ev = JSON.parse(readFileSync(0, "utf8") || "{}");
    out = decideMemoryGuard(ev, {
      root: argOf(argv, "--root") || ev.cwd || process.cwd(),
      dataDir: argOf(argv, "--data-dir") || process.env.TELEHARNESS_DATA_DIR || null,
      userId: argOf(argv, "--user") || process.env.TELEHARNESS_USER_ID || null,
      chatId: argOf(argv, "--chat") || process.env.TELEHARNESS_CHAT_ID || null,
      mode: argOf(argv, "--mode") || "ask",
    });
  } catch (e) {
    out = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `[защита памяти] ошибка проверки файла: ${e?.message ?? e}`,
      },
    };
  }
  process.stdout.write(JSON.stringify(out));
}
