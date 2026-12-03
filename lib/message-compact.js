// FEAT-09.32 (v2.24.8): opt-in compact representation of chat history
// (`GET /api/session/:id/message?compact=1`).
// Truncates oversized `input`, `output`, and `metadata` of `completed` tool
// calls while preserving:
// - all non-tool parts (`text`, `reasoning`, `file`, `step-*`, etc.)
// - non-completed tools (`running`, `pending`, `error`)
// - security-firewall / sandbox / memory outputs parsed by ToolCard
// - file paths, descriptions, question arrays, and subagent identifiers
// Never mutates the caller's message array or nested objects.

export const COMPACT_OUTPUT_LIMIT = 400;
export const COMPACT_COMMAND_LIMIT = 600;
export const COMPACT_INPUT_STR_LIMIT = 320;
export const COMPACT_INPUT_OBJ_LIMIT = 320;
export const COMPACT_META_STR_LIMIT = 400;

const PRESERVE_INPUT_KEYS = new Set([
  "filePath",
  "file_path",
  "path",
  "file",
  "pattern",
  "description",
  "subagent_type",
  "url",
  "query",
  "name",
  "tool",
  "session_id",
  "sessionId",
  "questions",
]);

const SECURITY_MARKER_RE =
  /\b(?:egress_blocked|memory_pending|sandbox_failed|codex_builtin_shell)\b|\[egress-proxy\]|\[teleharness-security\]/i;

function truncateString(str, limit) {
  if (typeof str !== "string" || str.length <= limit) return { value: str, trimmed: false };
  const omitted = str.length - limit;
  return {
    value: `${str.slice(0, limit)}\n… [truncated ${omitted} chars]`,
    trimmed: true,
  };
}

function safeJson(val) {
  try {
    return JSON.stringify(val);
  } catch {
    return null;
  }
}

function hasSecurityMarker(state) {
  if (typeof state?.output === "string" && SECURITY_MARKER_RE.test(state.output)) return true;
  if (typeof state?.error === "string" && SECURITY_MARKER_RE.test(state.error)) return true;
  return false;
}

function compactInput(input) {
  if (input == null) return { value: input, trimmed: false };
  if (typeof input === "string") return truncateString(input, COMPACT_INPUT_STR_LIMIT);
  if (typeof input !== "object" || Array.isArray(input)) {
    const raw = safeJson(input);
    if (raw && raw.length > COMPACT_INPUT_OBJ_LIMIT) return truncateString(raw, COMPACT_INPUT_OBJ_LIMIT);
    return { value: input, trimmed: false };
  }
  let trimmed = false;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (PRESERVE_INPUT_KEYS.has(k)) {
      out[k] = v;
      continue;
    }
    if (k === "command" && typeof v === "string") {
      const r = truncateString(v, COMPACT_COMMAND_LIMIT);
      out[k] = r.value;
      if (r.trimmed) trimmed = true;
      continue;
    }
    if (typeof v === "string") {
      const r = truncateString(v, COMPACT_INPUT_STR_LIMIT);
      out[k] = r.value;
      if (r.trimmed) trimmed = true;
      continue;
    }
    if (v && typeof v === "object") {
      const raw = safeJson(v);
      if (raw && raw.length > COMPACT_INPUT_OBJ_LIMIT) {
        const r = truncateString(raw, COMPACT_INPUT_OBJ_LIMIT);
        out[k] = r.value;
        trimmed = true;
        continue;
      }
    }
    out[k] = v;
  }
  return { value: trimmed ? out : input, trimmed };
}

function compactMetadata(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return { value: meta, trimmed: false };
  let trimmed = false;
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v === "string" && v.length > COMPACT_META_STR_LIMIT) {
      const r = truncateString(v, COMPACT_META_STR_LIMIT);
      out[k] = r.value;
      trimmed = true;
      continue;
    }
    if (v && typeof v === "object") {
      const raw = safeJson(v);
      if (raw && raw.length > COMPACT_META_STR_LIMIT) {
        const r = truncateString(raw, COMPACT_META_STR_LIMIT);
        out[k] = r.value;
        trimmed = true;
        continue;
      }
    }
    out[k] = v;
  }
  return { value: trimmed ? out : meta, trimmed };
}

function compactOutput(output) {
  if (output == null) return { value: output, trimmed: false };
  if (typeof output === "string") return truncateString(output, COMPACT_OUTPUT_LIMIT);
  const raw = safeJson(output);
  if (raw && raw.length > COMPACT_OUTPUT_LIMIT) return truncateString(raw, COMPACT_OUTPUT_LIMIT);
  return { value: output, trimmed: false };
}

export function compactToolPart(part) {
  if (!part || typeof part !== "object" || part.type !== "tool") return part;
  const st = part.state;
  if (!st || typeof st !== "object") return part;
  if (st.status !== "completed") return part;
  if (hasSecurityMarker(st)) return part;

  const outRes = compactOutput(st.output);
  const inRes = compactInput(st.input);
  const metaRes = compactMetadata(st.metadata);
  if (!outRes.trimmed && !inRes.trimmed && !metaRes.trimmed) return part;

  return {
    ...part,
    state: {
      ...st,
      ...(inRes.trimmed ? { input: inRes.value } : {}),
      ...(outRes.trimmed ? { output: outRes.value } : {}),
      ...(metaRes.trimmed ? { metadata: metaRes.value } : {}),
      _compacted: true,
    },
  };
}

export function compactMessages(list) {
  if (!Array.isArray(list)) return list;
  let listChanged = false;
  const next = list.map((msg) => {
    if (!msg || typeof msg !== "object" || !Array.isArray(msg.parts)) return msg;
    let partsChanged = false;
    const parts = msg.parts.map((p) => {
      const c = compactToolPart(p);
      if (c !== p) partsChanged = true;
      return c;
    });
    if (!partsChanged) return msg;
    listChanged = true;
    return { ...msg, parts };
  });
  return listChanged ? next : list;
}
