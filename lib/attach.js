// Non-image attachments cannot ride inline to the model provider (GLM API:
// "'file part media type application/…' functionality not supported", live
// 2026-10-31). CLI opencode writes such files next to the session and lets
// the agent read them with tools — we do the same server-side: decode the
// data: URL into <session dir>/.teleharness-uploads/<name> and swap the file part
// for a text part referencing it. Images stay inline (vision works).
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import path from "node:path";

export const UPLOAD_DIR = ".teleharness-uploads";
export const MAX_FILENAME_LEN = 120;
const MAX_EXT_LEN = 24;

function splitSafeExt(base, maxStemBudget) {
  const rawExt = path.extname(base);
  if (rawExt.length > 1 && rawExt.length < base.length && rawExt.length <= Math.min(MAX_EXT_LEN, maxStemBudget)) {
    return { stem: base.slice(0, base.length - rawExt.length), ext: rawExt };
  }
  return { stem: base, ext: "" };
}

function fitName(stemRaw, ext, suffix, maxLen) {
  const budget = Math.max(1, maxLen - ext.length - suffix.length);
  let stem = stemRaw.slice(0, budget).replace(/\s+$/, "");
  if (!stem || /^\.+$/.test(stem)) stem = "file".slice(0, budget);
  return `${stem}${suffix}${ext}`;
}

export function sanitizeFilename(name, maxLen = MAX_FILENAME_LEN) {
  const leaf = String(name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = leaf.replace(/[:*?"<>|\r\n\t\0]/g, "_").trim();
  const base = !cleaned || /^\.+$/.test(cleaned) ? "file" : cleaned;
  if (base.length <= maxLen) return base;
  const { stem, ext } = splitSafeExt(base, maxLen - 1);
  return fitName(stem, ext, "", maxLen);
}

function numberedName(baseName, index, maxLen = MAX_FILENAME_LEN) {
  const suffix = `-${index}`;
  const { stem, ext } = splitSafeExt(baseName, Math.max(1, maxLen - suffix.length - 1));
  return fitName(stem, ext, suffix, maxLen);
}

// First free path in dir for the given (sanitized) name: name, name-1, name-2…
export function pickUniqueName(dir, name) {
  const baseName = sanitizeFilename(name);
  let target = path.join(dir, baseName);
  for (let i = 1; existsSync(target); i += 1) {
    target = path.join(dir, numberedName(baseName, i));
  }
  return path.basename(target);
}

// BUG-218 (SRV-05, design §2): the SAME names, but the file is CREATED
// exclusively (flag "wx"): EEXIST → next name, up to maxTries. The
// pick-then-open pair above is two steps and races parallel writers; an
// exclusive open is atomic, so concurrent uploads of one name each get their
// own file. Returns the open fd — the caller writes and closes it.
export function openUnique(dir, name, { maxTries = 1000 } = {}) {
  const baseName = sanitizeFilename(name);
  let target = path.join(dir, baseName);
  for (let i = 0; i < maxTries; i += 1) {
    try {
      const fd = openSync(target, "wx");
      return { name: path.basename(target), fd, path: target };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      target = path.join(dir, numberedName(baseName, i + 1));
    }
  }
  throw new Error(`openUnique: no free name for ${baseName} in ${dir} after ${maxTries} tries`);
}

function decodeDataUrl(url) {
  const comma = url.indexOf(",");
  if (comma < 0) return null;
  const meta = url.slice(5, comma); // "mime;base64" | "mime" | ";base64"
  const payload = url.slice(comma + 1);
  try {
    if (/;base64$/i.test(meta)) return { buf: Buffer.from(payload, "base64"), mime: meta.replace(/;base64$/i, "") || null };
    return { buf: Buffer.from(decodeURIComponent(payload), "utf8"), mime: meta || null };
  } catch {
    return null;
  }
}

// The single source of truth for the reference text the model sees. The
// client renders parts matching FILE_REF_RE back into attachment chips.
export function fileRefText(storedName, bytes, mime) {
  return (
    `[Пользователь приложил файл: ${UPLOAD_DIR}/${storedName} ` +
    `(${bytes} байт, ${mime || "тип неизвестен"}). ` +
    `Файл лежит в папке сессии и доступен инструментам — прочитай его с диска, если нужен контент.]`
  );
}

// BUG-140 (FEAT-03.12): a picture for a model WITHOUT image input (GLM-5.3
// text model behind Sisyphus) is rejected by the model, and the agent has no
// path to hand to its vision helper. Such a picture is saved like any other
// attachment and referenced with its absolute path and a hint for look_at.
// Same «[Пользователь приложил файл: .teleharness-uploads/<name> (N байт, mime).»
// prefix as fileRefText, so the client shows the usual attachment chip.
export function imageRefText(storedName, bytes, mime, absPath) {
  return (
    `[Пользователь приложил файл: ${UPLOAD_DIR}/${storedName} ` +
    `(${bytes} байт, ${mime || "тип неизвестен"}). ` +
    `Это изображение; текущая модель не принимает картинки напрямую — для анализа передай полный путь ${absPath} ` +
    `инструменту look_at (субагент multimodal-looker) или другой vision-модели.]`
  );
}

// Does the model accept image input? From the upstream /provider catalog
// ({all:[{id, models:{id:{capabilities:{input:{image}}}}}]}; older shapes:
// modalities.input[] / attachment). true / false, null = unknown (the
// caller keeps the old inline behaviour).
export function modelAcceptsImages(catalog, model) {
  const pid = model?.providerID;
  const mid = model?.modelID;
  if (!pid || !mid) return null;
  const prov = (Array.isArray(catalog?.all) ? catalog.all : []).find((p) => p?.id === pid);
  const m = prov?.models?.[mid] ?? Object.values(prov?.models ?? {}).find((x) => x?.id === mid);
  if (!m) return null;
  // FEAT-11.23: opencode v2.2.6 отдаёт capabilities.input массивом ["text", "image", ...]
  if (Array.isArray(m.capabilities?.input)) return m.capabilities.input.includes("image");
  const img = m.capabilities?.input?.image;
  if (typeof img === "boolean") return img;
  if (Array.isArray(m.modalities?.input)) return m.modalities.input.includes("image");
  if (typeof m.attachment === "boolean") return m.attachment;
  return null;
}

// BUG-163: a model of the same provider that sees pictures, for one turn of a
// tenant whose chat model is text-only (the tenant has no vision subagent).
// preferred: model id tried first (TELEHARNESS_TENANT_VISION_MODEL); allowed(model) →
// false skips a model (the tenant's own catalog). null when the model already
// sees pictures, is unknown, or the provider has no vision model. Pure.
export function visionSibling(catalog, model, { preferred = "", allowed = () => true } = {}) {
  if (modelAcceptsImages(catalog, model) !== false) return null;
  const prov = (Array.isArray(catalog?.all) ? catalog.all : []).find((p) => p?.id === model.providerID);
  const ids = Object.values(prov?.models ?? {})
    .map((x) => x?.id)
    .filter((id) => typeof id === "string");
  const order = preferred && ids.includes(preferred) ? [preferred, ...ids.filter((id) => id !== preferred)] : ids;
  for (const modelID of order) {
    const cand = { providerID: model.providerID, modelID };
    if (modelAcceptsImages(catalog, cand) === true && allowed(cand)) return cand;
  }
  return null;
}

// Takes a prompt request body (Buffer), returns the body to send upstream.
// Anything that is not a JSON {parts:[...]} passes through untouched.
// inlineImages: false → pictures are materialized too (BUG-140: the model
// has no image input); default true = pictures stay inline (vision works).
export function materializeFileParts(bodyBuffer, sessionDir, { inlineImages = true } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(bodyBuffer.toString("utf8"));
  } catch {
    return bodyBuffer;
  }
  if (!Array.isArray(parsed?.parts)) return bodyBuffer;

  const out = [];
  let changed = false;
  for (const part of parsed.parts) {
    const isImage = String(part?.mime ?? "").startsWith("image/");
    const isFile =
      part?.type === "file" &&
      typeof part.url === "string" &&
      part.url.startsWith("data:") &&
      (!isImage || !inlineImages);
    if (!isFile) {
      out.push(part);
      continue;
    }
    const decoded = decodeDataUrl(part.url);
    if (!decoded || decoded.buf.length === 0) {
      out.push(part); // undecodable: pass through, the upstream will say its word
      continue;
    }
    const dirAbs = path.join(String(sessionDir ?? "."), UPLOAD_DIR);
    mkdirSync(dirAbs, { recursive: true });
    // BUG-218 (SRV-05): эксклюзивное создание вместо pick-then-write
    const opened = openUnique(dirAbs, sanitizeFilename(part.filename));
    try {
      writeFileSync(opened.fd, decoded.buf);
    } finally {
      closeSync(opened.fd);
    }
    const stored = opened.name;
    const target = opened.path;
    const mime = part.mime || decoded.mime;
    out.push({
      type: "text",
      text: isImage ? imageRefText(stored, decoded.buf.length, mime, path.resolve(target)) : fileRefText(stored, decoded.buf.length, mime),
    });
    changed = true;
  }
  if (!changed) return bodyBuffer;
  parsed.parts = out;
  return Buffer.from(JSON.stringify(parsed), "utf8");
}
