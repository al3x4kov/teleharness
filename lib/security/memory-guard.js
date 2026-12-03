// FEAT-20.5 (Tasks 3.1, 3.4, 3.5): Protected memory & git-hook file guard.
// Classifies targets by lexical path, realpath (catching symlinks), case-insensitivity,
// and hardlink inode matching. Supports pre/post shell reconciliation into .teleharness-pending/.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

// Mandatory non-removable patterns (spec кр. 11)
export const MANDATORY_PATTERNS = Object.freeze([
  ".git/hooks/**",
  ".git/config",
]);

export const DEFAULT_PATTERNS = Object.freeze([
  "CLAUDE.md",
  "**/CLAUDE.md",
  "AGENTS.md",
  "**/AGENTS.md",
  "MEMORY.md",
  "**/MEMORY.md",
  "SOUL.md",
  "**/SOUL.md",
  "USER.md",
  "**/USER.md",
  "IDENTITY.md",
  "**/IDENTITY.md",
  ".claude/**",
  "**/.claude/**",
  ".codex/**",
  "**/.codex/**",
  ".opencode/**",
  "**/.opencode/**",
  ".cursorrules",
  "**/.cursorrules",
  ".github/copilot-instructions.md",
]);

const SKIP_DIRS = new Set(["node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".teleharness-pending"]);

function fwd(p) {
  return String(p ?? "").replace(/\\/g, "/");
}

function globToRegExp(pattern) {
  const norm = fwd(pattern).replace(/^\/+/, "").replace(/\/+$/, "");
  let re = "^";
  let i = 0;
  while (i < norm.length) {
    if (norm.slice(i, i + 3) === "**/") {
      re += "(?:.*/)?";
      i += 3;
    } else if (norm.slice(i, i + 2) === "**") {
      re += ".*";
      i += 2;
    } else if (norm[i] === "*") {
      re += "[^/]*";
      i += 1;
    } else if (norm[i] === "?") {
      re += "[^/]";
      i += 1;
    } else {
      re += norm[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re, "i");
}

export function normalizeProtectedConfig(raw) {
  const custom = Array.isArray(raw?.patterns)
    ? raw.patterns.map((p) => fwd(String(p || "").trim())).filter(Boolean)
    : [...DEFAULT_PATTERNS];
  const seen = new Set();
  const merged = [];
  for (const p of [...MANDATORY_PATTERNS, ...custom]) {
    const k = p.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(p);
    }
  }
  const mandatoryLower = new Set(MANDATORY_PATTERNS.map((p) => p.toLowerCase()));
  return {
    mandatory: [...MANDATORY_PATTERNS],
    patterns: merged,
    custom: merged.filter((p) => !mandatoryLower.has(p.toLowerCase())),
  };
}

export function loadProtectedConfig(dataDir) {
  const file = dataDir ? path.join(dataDir, "security", "protected.json") : null;
  if (file && existsSync(file)) {
    try {
      return normalizeProtectedConfig(JSON.parse(readFileSync(file, "utf8")));
    } catch {}
  }
  return normalizeProtectedConfig({ patterns: [...DEFAULT_PATTERNS] });
}

export function saveProtectedConfig(dataDir, patterns) {
  const cfg = normalizeProtectedConfig({ patterns });
  if (dataDir) {
    const file = path.join(dataDir, "security", "protected.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify({ patterns: cfg.patterns }, null, 2) + "\n", "utf8");
    renameSync(tmp, file);
  }
  return cfg;
}

function realish(p) {
  let cur = path.resolve(p);
  const tail = [];
  for (let i = 0; i < 64; i++) {
    try {
      return fwd(path.join(realpathSync.native(cur), ...tail));
    } catch {
      const up = path.dirname(cur);
      if (up === cur) break;
      tail.unshift(path.basename(cur));
      cur = up;
    }
  }
  return fwd(path.resolve(p));
}

function matchRelPath(rel, compiled) {
  const clean = fwd(rel).replace(/^\/+/, "");
  if (!clean || clean.startsWith("..")) return null;
  for (const { pattern, re } of compiled) {
    if (re.test(clean)) return pattern;
  }
  return null;
}

/**
 * Lists existing protected files under `root` (capped at `limit`, default 200).
 * Also collects their (dev, ino) pairs for hardlink detection.
 */
export function listProtectedFiles(root, { patterns = [...MANDATORY_PATTERNS, ...DEFAULT_PATTERNS], limit = 200, maxDepth = 6 } = {}) {
  if (!root || !existsSync(root)) return [];
  const absRoot = path.resolve(root);
  const compiled = patterns.map((pattern) => ({ pattern, re: globToRegExp(pattern) }));
  const found = [];

  function walk(dir, relPrefix, depth) {
    if (depth > maxDepth || found.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (found.length >= limit) return;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        // Inside .git only walk hooks/ and check config
        if (ent.name === ".git") {
          const gitCfg = path.join(full, "config");
          if (existsSync(gitCfg)) {
            try {
              const st = lstatSync(gitCfg);
              if (st.isFile()) found.push({ relPath: `${rel}/config`, absPath: gitCfg, pattern: ".git/config", dev: st.dev, ino: st.ino });
            } catch {}
          }
          const hooksDir = path.join(full, "hooks");
          if (existsSync(hooksDir)) walk(hooksDir, `${rel}/hooks`, depth + 1);
          continue;
        }
        walk(full, rel, depth + 1);
      } else if (ent.isFile()) {
        const pat = matchRelPath(rel, compiled);
        if (pat) {
          try {
            const st = lstatSync(full);
            found.push({ relPath: rel, absPath: full, pattern: pat, dev: st.dev, ino: st.ino });
          } catch {}
        }
      }
    }
  }

  walk(absRoot, "", 0);
  return found;
}

/**
 * Classifies whether `targetPath` touches a protected memory/config/hook file:
 *  1. Lexical normalized relative path inside `root` (catches `..` normalization & case variations)
 *  2. Resolved `realpath` (catches symlinks pointing to a protected file)
 *  3. Hardlink detection (`stat.nlink > 1` matching inode of any protected file under `root`)
 */
export function classifyPath(targetPath, { root, patterns = [...MANDATORY_PATTERNS, ...DEFAULT_PATTERNS] } = {}) {
  if (!targetPath || !root) return { protected: false };
  const absRoot = path.resolve(root);
  const realRoot = realish(absRoot);
  const absTarget = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(absRoot, targetPath);
  const realTarget = realish(absTarget);
  const compiled = patterns.map((pattern) => ({ pattern, re: globToRegExp(pattern) }));

  // 1. Lexical check
  const lexRel = fwd(path.relative(absRoot, absTarget));
  const lexHit = matchRelPath(lexRel, compiled);
  if (lexHit) {
    return { protected: true, pattern: lexHit, relPath: lexRel, absPath: absTarget, via: "path" };
  }

  // 2. Realpath check (symlink target)
  const realRel = fwd(path.relative(realRoot, realTarget));
  const realHit = matchRelPath(realRel, compiled);
  if (realHit) {
    return { protected: true, pattern: realHit, relPath: realRel, absPath: realTarget, via: "symlink" };
  }

  // 3. Hardlink check: if target already exists with nlink > 1, compare (dev, ino) with protected files
  try {
    const st = statSync(absTarget);
    if (st.isFile() && st.nlink > 1) {
      const protFiles = listProtectedFiles(absRoot, { patterns });
      const hl = protFiles.find((f) => f.dev === st.dev && f.ino === st.ino);
      if (hl) {
        return { protected: true, pattern: hl.pattern, relPath: hl.relPath, absPath: hl.absPath, via: "hardlink" };
      }
    }
  } catch {}

  return { protected: false };
}

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Takes a snapshot of protected files before a shell command or turn.
 * Returns Map<relPath, { sha256, content: Buffer, absPath }>.
 */
export function snapshotProtected(root, { patterns = [...MANDATORY_PATTERNS, ...DEFAULT_PATTERNS] } = {}) {
  const files = listProtectedFiles(root, { patterns });
  const snap = new Map();
  for (const f of files) {
    try {
      const buf = readFileSync(f.absPath);
      snap.set(f.relPath, { sha256: sha256Buffer(buf), content: buf, absPath: f.absPath, pattern: f.pattern });
    } catch {}
  }
  return snap;
}

/**
 * Task 3.4: Reconciles protected files after a shell command or turn.
 * Any protected file newly created or modified is moved to `<root>/.teleharness-pending/<id>`,
 * the original file is restored (or unlinked if newly created, so e.g. `.git/hooks/pre-commit`
 * cannot execute), and a pending change record is created for user review.
 */
export function reconcileProtected(root, beforeSnap, { patterns = [...MANDATORY_PATTERNS, ...DEFAULT_PATTERNS], pendingStore, userId, chatId = null } = {}) {
  const afterFiles = listProtectedFiles(root, { patterns });
  const staged = [];
  for (const f of afterFiles) {
    let curBuf;
    try {
      curBuf = readFileSync(f.absPath);
    } catch {
      continue;
    }
    const curHash = sha256Buffer(curBuf);
    const prev = beforeSnap.get(f.relPath);
    if (prev && prev.sha256 === curHash) continue;

    // Restore previous state so tampered file / git hook never takes effect unapproved
    const proposedText = curBuf.toString("utf8");
    const origSha256 = prev ? prev.sha256 : null;
    try {
      if (prev) {
        writeFileSync(f.absPath, prev.content);
      } else {
        unlinkSync(f.absPath);
      }
    } catch {}

    if (pendingStore) {
      const rec = pendingStore.stage({
        userId,
        chatId,
        root,
        relPath: f.relPath,
        kind: "shell",
        pattern: f.pattern,
        origSha256,
        proposedContent: proposedText,
      });
      staged.push(rec);
    } else {
      staged.push({ relPath: f.relPath, pattern: f.pattern, origSha256, proposedContent: proposedText });
    }
  }
  return staged;
}
