// FEAT-20.1: /teleharness/api/review/* и /teleharness/api/plan/* — экран ревью, комментарии,
// «Вернуть агенту», «Принять», решения по плану (openspec phone-review, design «API»).
//   GET    /teleharness/api/review?filter=all|chats|runs|returned&cursor=&accepted=1
//   GET    /teleharness/api/review/chat/:sid            → {review: summary|null, plans:[…]} (плашка и карточки плана в чате)
//   GET    /teleharness/api/review/:id                  → пункт целиком (+ stale, busy)
//   GET    /teleharness/api/review/:id/diff?file=&rev=&since=&full=1&raw=1
//   POST   /teleharness/api/review/:id/preview  {general, lang}  → текст сообщения агенту
//   POST   /teleharness/api/review/:id/refresh
//   PUT    /teleharness/api/review/:id/comments/:cid {…, version} | DELETE …?version=
//   POST   /teleharness/api/review/:id/viewed   {file, viewed}
//   POST   /teleharness/api/review/:id/send     {key, revision, general, lang}
//   POST   /teleharness/api/review/:id/accept   {key, revision}
//   POST   /teleharness/api/review/:id/dismiss  {key}
//   POST   /teleharness/api/plan/:id/(approve|revise|reject) {key, text?, comment?}
// Пункты лежат в хранилище владельца: чужой и несуществующий id — один и тот же
// 404 «Ревью недоступно» (без названия чата); admin пунктов тенантов не видит.
import { OPEN, ReviewError, isPlanId, isReviewId } from "../lib/review.js";
import { GitError } from "../lib/git.js";
import { VERIFY_LIMITS, listProjectOpenSpecChanges, loadOpenSpecCriteria } from "../lib/verify.js";
import { ENGINE_FAMILIES } from "../shared/verify-common.js";

const NOT_FOUND = { error: "Ревью недоступно", code: "not-found" };
const SID_RE = /^[A-Za-z0-9_.-]{1,200}$/;

// deps: sendJson, readJsonBody, reviews (ReviewService), untrusted(admin, dir) → bool,
//   planRun({user, admin, plan, action, text, edited, comment}) → {ok, status, error, engine, model},
//   verifier?: createVerifyRunner(...), dirAllowed?: (user, dir) => bool.
export function reviewRoutes(deps) {
  const { sendJson, reviews } = deps;
  const runningVerify = new Map();
  const fail = (res, err) => {
    if (err instanceof ReviewError) return sendJson(res, err.status, { error: err.message, code: err.code, ...err.extra });
    if (err instanceof GitError) return sendJson(res, err.status, { error: err.message });
    if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
      return sendJson(res, err.status, {
        error: err.message || "Ошибка верификации",
        code: err.code || "verify-failed",
        ...(err.detail ? { detail: err.detail } : {}),
        ...(err.failureKind ? { kind: err.failureKind } : {}),
      });
    }
    deps.errLog?.("review", err);
    return sendJson(res, 500, { error: "Ошибка сервера ревью" });
  };
  const body = async (req) => {
    const b = await deps.readJsonBody(req, 256 * 1024);
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  };
  // BUG-430: empty body is allowed ({}), but non-empty malformed/non-object JSON must return 400.
  const optionalBody = async (req) => {
    if (req && typeof req[Symbol.asyncIterator] === "function") {
      const chunks = [];
      let total = 0;
      const limit = 256 * 1024;
      for await (const ch of req) {
        const buf = Buffer.isBuffer(ch) ? ch : Buffer.from(ch);
        total += buf.length;
        if (total > limit) return null;
        chunks.push(buf);
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return {};
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    const b = await deps.readJsonBody(req, 256 * 1024);
    if (b === undefined) return {};
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  };
  const untrustedOf = (user, admin, id) => deps.untrusted(admin, reviews.store.item(user.id, id)?.dir ?? null);
  const projectDirOfItem = (user, id) => {
    const it = reviews.store.item(user.id, id);
    if (!it) return null;
    const sum = reviews.summary(it);
    return sum?.project?.dir || it.dir || null;
  };
  const idRoute = (suffix, method, fn) => ({
    method,
    path: new RegExp(`^/teleharness/api/review/(rv_[A-Za-z0-9]{12})${suffix}$`),
    scope: "user",
    handler: async (ctx) => {
      const id = ctx.match[1];
      if (!isReviewId(id) || !reviews.store.item(ctx.user.id, id)) return sendJson(ctx.res, 404, NOT_FOUND);
      try {
        return await fn(ctx, id);
      } catch (err) {
        return fail(ctx.res, err);
      }
    },
  });

  return [
    {
      method: "GET",
      path: "/teleharness/api/review",
      scope: "user",
      handler: ({ res, url, user }) => {
        const filter = ["all", "chats", "runs", "returned"].includes(url.searchParams.get("filter")) ? url.searchParams.get("filter") : "all";
        return sendJson(res, 200, reviews.list(user.id, { filter, cursor: url.searchParams.get("cursor"), accepted: url.searchParams.get("accepted") === "1" }));
      },
    },
    {
      method: "GET",
      path: /^\/teleharness\/api\/review\/chat\/([^/]+)$/,
      scope: "user",
      handler: ({ res, user, match }) => {
        let sid;
        try {
          sid = decodeURIComponent(match[1]);
        } catch {
          return sendJson(res, 400, { error: "bad sid" });
        }
        if (!SID_RE.test(sid)) return sendJson(res, 400, { error: "bad sid" });
        const all = reviews.summaries(user.id, { all: true }).filter((s) => s.sid === sid);
        const open = reviews.store.openFor(user.id, sid);
        return sendJson(res, 200, {
          review: open ? all.find((s) => s.id === open.id) ?? null : null,
          sends: open ? open.sends.filter((s) => s.state === "sent").map((s) => ({ revision: s.revision, at: s.at, count: s.count })) : [],
          plans: reviews.plansOf(user.id, sid),
        });
      },
    },
    idRoute("", "GET", async ({ res, user, admin }, id) => {
      const detail = await reviews.detail(user.id, id, { untrusted: untrustedOf(user, admin, id), admin });
      const active = runningVerify.get(`${user.id}:${id}`) ?? null;
      return sendJson(res, 200, {
        ...detail,
        verifying: active ? { startedAt: active.startedAt, engine: active.engine, model: active.model } : null,
      });
    }),
    idRoute("/diff", "GET", async ({ res, url, user, admin }, id) => {
      const q = url.searchParams;
      const raw = q.get("raw") === "1";
      const d = await reviews.diff(user.id, id, { file: q.get("file"), rev: q.get("rev"), since: q.get("since"), full: q.get("full") === "1", raw, untrusted: untrustedOf(user, admin, id) });
      if (raw) {
        res.writeHead(200, { "content-type": "text/x-diff; charset=utf-8", "content-disposition": `attachment; filename="${String(d.file ?? "patch").split("/").pop().replace(/[^A-Za-z0-9._-]/g, "_")}.patch"`, "cache-control": "no-store" });
        return res.end(d.patch ?? "");
      }
      return sendJson(res, 200, d);
    }),
    // FEAT-22.1: доступные движки (с кросс-семейственной рекомендацией) и OpenSpec-изменения проекта
    idRoute("/verify/options", "GET", async ({ res, user }, id) => {
      const it = reviews.store.item(user.id, id);
      const opts = deps.verifier
        ? deps.verifier.listEnginesFor(user, it?.engine ?? null)
        : { authorEngine: it?.engine ?? null, engines: [], recommended: null };
      const projectDir = projectDirOfItem(user, id);
      const allowedDir = projectDir && (!deps.dirAllowed || deps.dirAllowed(user, projectDir));
      const openspecChanges = allowedDir ? await listProjectOpenSpecChanges(projectDir) : [];
      const active = runningVerify.get(`${user.id}:${id}`) ?? null;
      return sendJson(res, 200, {
        ...opts,
        openspecChanges,
        busy: Boolean(active),
        running: active ? { startedAt: active.startedAt, engine: active.engine, model: active.model } : null,
      });
    }),
    // BUG-398: отмена активной верификации и освобождение слота runningVerify
    idRoute("/verify/cancel", "POST", async ({ res, user }, id) => {
      const runKey = `${user.id}:${id}`;
      const active = runningVerify.get(runKey);
      if (!active) return sendJson(res, 200, { ok: true, cancelled: false });
      runningVerify.delete(runKey);
      try {
        active.controller?.abort();
      } catch {}
      return sendJson(res, 200, { ok: true, cancelled: true });
    }),
    // FEAT-22.1: запуск независимой кросс-модельной верификации текущей ревизии
    idRoute("/verify", "POST", async ({ req, res, user, admin }, id) => {
      if (!deps.verifier) return sendJson(res, 503, { error: "Верификатор не настроен на сервере", code: "verifier-unavailable" });
      const b = await optionalBody(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      const it = reviews.store.item(user.id, id);
      if (!OPEN.has(it.state)) {
        return sendJson(res, 409, { error: "Ревью уже закрыто", code: "closed", state: it.state });
      }
      if (b.revision != null && Number(b.revision) !== it.revision) {
        return sendJson(res, 409, { error: "Файлы изменились — обновите ревью перед проверкой", code: "stale-revision", revision: it.revision });
      }
      const runKey = `${user.id}:${id}`;
      if (runningVerify.has(runKey)) {
        return sendJson(res, 409, { error: "Проверка этого ревью уже выполняется", code: "verify-busy" });
      }
      const engine = typeof b.engine === "string" && b.engine.trim() ? b.engine.trim() : null;
      if (engine && !Object.hasOwn(ENGINE_FAMILIES, engine)) {
        return sendJson(res, 400, { error: `Неизвестный движок верификатора: ${engine}`, code: "bad-engine" });
      }
      const model = typeof b.model === "string" && b.model.trim() ? b.model.trim() : null;
      const openspecChange = typeof b.openspecChange === "string" && b.openspecChange.trim() ? b.openspecChange.trim() : null;
      const criteria = typeof b.criteria === "string" ? b.criteria.slice(0, VERIFY_LIMITS.criteriaMax) : "";
      const lang = b.lang === "en" ? "en" : "ru";

      const projectDir = projectDirOfItem(user, id);
      let specText = "";
      if (openspecChange) {
        if (!projectDir || (deps.dirAllowed && !deps.dirAllowed(user, projectDir))) {
          return sendJson(res, 403, { error: "Нет доступа к каталогу проекта", code: "dir-forbidden" });
        }
        const loaded = await loadOpenSpecCriteria(projectDir, openspecChange);
        if (!loaded.ok) {
          const status = loaded.error === "bad-change-id" ? 400 : loaded.error === "symlink_escape" ? 403 : 404;
          return sendJson(res, status, { error: loaded.message, code: loaded.error });
        }
        specText = loaded.text;
      }

      const controller = new AbortController();
      const entry = { startedAt: Date.now(), controller, engine, model };
      runningVerify.set(runKey, entry);
      try {
        const diffData = await reviews.collectDiffText(user.id, id, { untrusted: untrustedOf(user, admin, id) });
        if (controller.signal.aborted) {
          return sendJson(res, 499, { error: "Проверка отменена", code: "verify-cancelled", cancelled: true });
        }
        const verdict = await deps.verifier.run({
          user,
          admin,
          sid: it.source?.sid ?? null,
          authorEngine: diffData.authorEngine,
          engine,
          model,
          diff: diffData.diff,
          files: diffData.files,
          specText,
          criteria,
          openspecChange,
          revision: diffData.revision,
          truncated: diffData.truncated,
          lang,
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          return sendJson(res, 499, { error: "Проверка отменена", code: "verify-cancelled", cancelled: true });
        }
        const saved = await reviews.recordVerification(user.id, id, verdict);
        return sendJson(res, 200, saved);
      } catch (err) {
        if (controller.signal.aborted) {
          return sendJson(res, 499, { error: "Проверка отменена", code: "verify-cancelled", cancelled: true });
        }
        throw err;
      } finally {
        if (runningVerify.get(runKey) === entry) runningVerify.delete(runKey);
      }
    }),
    // FEAT-22.1: идемпотентный перенос находок верификатора в черновики комментариев ревью
    idRoute("/verify/drafts", "POST", async ({ req, res, user }, id) => {
      const b = await optionalBody(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      const verificationId = typeof b.verificationId === "string" && b.verificationId.trim() ? b.verificationId.trim() : null;
      const findingIds = Array.isArray(b.findingIds) ? b.findingIds.filter((x) => typeof x === "string").slice(0, 50) : null;
      const severities = Array.isArray(b.severities) ? b.severities.filter((x) => ["blocker", "warning", "info"].includes(x)) : ["blocker", "warning"];
      return sendJson(res, 200, await reviews.importVerificationDrafts(user.id, id, { verificationId, findingIds, severities }));
    }),
    idRoute("/preview", "POST", async ({ req, res, user }, id) => {
      const b = await optionalBody(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      const m = reviews.message(user.id, id, { general: typeof b.general === "string" ? b.general.slice(0, 4000) : "", lang: b.lang });
      return sendJson(res, 200, m);
    }),
    idRoute("/refresh", "POST", async ({ res, user, admin }, id) => sendJson(res, 200, await reviews.refresh(user.id, id, { untrusted: untrustedOf(user, admin, id) }))),
    {
      method: ["PUT", "DELETE"],
      path: /^\/teleharness\/api\/review\/(rv_[A-Za-z0-9]{12})\/comments\/([A-Za-z0-9_-]{1,60})$/,
      scope: "user",
      handler: async ({ req, res, url, user, match }) => {
        const [id, cid] = [match[1], match[2]];
        if (!reviews.store.item(user.id, id)) return sendJson(res, 404, NOT_FOUND);
        try {
          if (req.method === "DELETE") return sendJson(res, 200, reviews.deleteComment(user.id, id, cid, url.searchParams.get("version")));
          const b = await body(req);
          if (!b) return sendJson(res, 400, { error: "bad json body" });
          return sendJson(res, 200, reviews.putComment(user.id, id, cid, b));
        } catch (err) {
          return fail(res, err);
        }
      },
    },
    idRoute("/viewed", "POST", async ({ req, res, user }, id) => {
      const b = await body(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      return sendJson(res, 200, reviews.setViewed(user.id, id, { file: b.file, viewed: b.viewed !== false }));
    }),
    idRoute("/send", "POST", async ({ req, res, user }, id) => {
      const b = await body(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      return sendJson(res, 200, await reviews.send(user.id, id, { key: b.key, revision: b.revision, general: typeof b.general === "string" ? b.general : "", lang: b.lang }));
    }),
    idRoute("/accept", "POST", async ({ req, res, user, admin }, id) => {
      const b = await body(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      return sendJson(res, 200, await reviews.accept(user.id, id, { key: b.key, revision: b.revision, untrusted: untrustedOf(user, admin, id) }));
    }),
    idRoute("/dismiss", "POST", async ({ req, res, user }, id) => {
      const b = await body(req);
      if (!b) return sendJson(res, 400, { error: "bad json body" });
      return sendJson(res, 200, await reviews.dismiss(user.id, id, { key: b.key }));
    }),
    {
      method: "POST",
      path: /^\/teleharness\/api\/plan\/(pl_[A-Za-z0-9]{12})\/(approve|revise|reject)$/,
      scope: "user",
      handler: async ({ req, res, user, admin, match }) => {
        const [id, action] = [match[1], match[2]];
        if (!isPlanId(id)) return sendJson(res, 404, NOT_FOUND);
        const b = await body(req);
        if (!b) return sendJson(res, 400, { error: "bad json body" });
        try {
          const out = await reviews.decide(user.id, id, { action, key: b.key, text: typeof b.text === "string" ? b.text : null, comment: typeof b.comment === "string" ? b.comment : null }, (x) => deps.planRun({ user, admin, action, ...x }));
          return sendJson(res, 200, { already: out.already, plan: out.plan });
        } catch (err) {
          if (err instanceof ReviewError && err.status === 404) return sendJson(res, 404, NOT_FOUND);
          return fail(res, err);
        }
      },
    },
  ];
}
