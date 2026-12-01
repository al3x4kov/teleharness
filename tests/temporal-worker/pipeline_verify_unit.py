"""FEAT-22.1: шаг кросс-модельной верификации в worker/temporal/pipeline.py и activity TeleharnessPortalVerifyV1.

Работает на системном python3 без установленного temporalio (стаб temporalio).
Проверяет:
  - verdict=pass -> шаг завершается без ожидания, метаданные в self.verifications;
  - verdict=issues_found + onFail=block -> падение verification_failed;
  - verdict=issues_found + onFail=report -> шаг завершается с сохранением вердикта;
  - verdict=issues_found + onFail=approve -> pending -> approve / reject / rework (перезапуск targetStep + повторная верификация);
  - лимит rework (rework_limit_reached);
  - quota_wait -> backoff 30s -> 60s -> повтор -> pass;
  - обратная совместимость: patched('adversarial-verify-v1') == False -> runtime_unavailable;
  - валидацию verify-полей в run() и восстановление verifications/reworks из seed;
  - activity TeleharnessPortalVerifyV1: heartbeat, фильтрация лишних полей, quota_wait, VerifyFailed.
"""
import asyncio
import datetime
import importlib.util
import pathlib
import sys
import time
import types

ROOT = pathlib.Path(__file__).resolve().parents[2]

state = {"outcomes": [], "calls": [], "sleeps": [], "patched": True, "heartbeats": 0}


class ApplicationError(Exception):
    def __init__(self, message, *, type=None, non_retryable=False):  # noqa: A002
        super().__init__(message)
        self.message = message
        self.type = type
        self.non_retryable = non_retryable


class RetryPolicy:
    def __init__(self, **kw):
        self.kw = kw


async def wait_condition(predicate):
    while not predicate():
        await asyncio.sleep(0)


async def execute_activity(name, arg, **kw):
    state["calls"].append({"name": name, "arg": arg, **kw})
    outcome = state["outcomes"].pop(0)
    if isinstance(outcome, Exception):
        raise outcome
    return outcome


async def sleep(seconds):
    state["sleeps"].append(seconds)
    await asyncio.sleep(0)


workflow = types.SimpleNamespace(
    defn=lambda name=None: (lambda cls: cls),
    query=lambda fn: fn,
    update=lambda fn: fn,
    run=lambda fn: fn,
    info=lambda: types.SimpleNamespace(run_id="run-v1"),
    patched=lambda _id: state["patched"],
    wait_condition=wait_condition,
    execute_activity=execute_activity,
    sleep=sleep,
)


def _activity_info():
    return types.SimpleNamespace(
        workflow_id="wf-verify-1",
        started_time=datetime.datetime.now(datetime.timezone.utc),
        start_to_close_timeout=datetime.timedelta(seconds=60),
        heartbeat_timeout=datetime.timedelta(seconds=0.6),
    )


def _heartbeat(*_a):
    state["heartbeats"] += 1


activity = types.SimpleNamespace(
    defn=lambda name=None: (lambda fn: fn),
    info=_activity_info,
    heartbeat=_heartbeat,
)

fake = types.ModuleType("temporalio")
fake.workflow = workflow
fake.activity = activity
common = types.ModuleType("temporalio.common")
common.RetryPolicy = RetryPolicy
exceptions = types.ModuleType("temporalio.exceptions")
exceptions.ApplicationError = ApplicationError
sys.modules.update({
    "temporalio": fake,
    "temporalio.workflow": workflow,
    "temporalio.activity": activity,
    "temporalio.common": common,
    "temporalio.exceptions": exceptions,
})

spec_p = importlib.util.spec_from_file_location("teleharness_pipeline", ROOT / "worker" / "temporal" / "pipeline.py")
pipeline = importlib.util.module_from_spec(spec_p)
spec_p.loader.exec_module(pipeline)

spec_a = importlib.util.spec_from_file_location("teleharness_model_activity", ROOT / "worker" / "temporal" / "model_activity.py")
model_activity = importlib.util.module_from_spec(spec_a)
spec_a.loader.exec_module(model_activity)

FAILED = []


def check(name, ok):
    if ok:
        print(f"PASS: {name}")
    else:
        print(f"FAIL: {name}")
        FAILED.append(name)


def make_plan(on_fail="approve", max_reworks=2, seed=None):
    plan = {
        "steps": [
            {"id": "impl", "type": "model", "dependsOn": [], "timeoutSeconds": 300, "maxAttempts": 1},
            {
                "id": "v1",
                "type": "verify",
                "dependsOn": ["impl"],
                "timeoutSeconds": 180,
                "maxAttempts": 2,
                "onFail": on_fail,
                "reworkTarget": "impl",
                "maxReworks": max_reworks,
            },
        ]
    }
    if seed is not None:
        plan["seed"] = seed
    return plan


def reset(outcomes, patched=True):
    state.update(outcomes=list(outcomes), calls=[], sleeps=[], patched=patched, heartbeats=0)
    return pipeline.Pipeline()


async def main():
    # 1. pass -> completes immediately with compact verification metadata
    wf = reset([
        make_plan("block"),
        {"state": "completed", "receipt": "r1"},
        {
            "state": "done",
            "verdict": "pass",
            "summary": "All criteria proven",
            "blockers": 0,
            "warnings": 0,
            "proven": 3,
            "engine": "codex",
            "model": "gpt-5.3-codex",
            "authorEngine": "claude",
            "crossFamily": True,
            "durationMs": 4200,
        },
    ])
    res = await wf.run({"launchRef": "wf-1"})
    check("pass completes", res["steps"] == {"impl": "completed", "v1": "completed"})
    check("pass stores compact verdict", res["verifications"]["v1"]["verdict"] == "pass" and res["verifications"]["v1"]["crossFamily"] is True)

    # 2. issues_found + onFail=block -> raises verification_failed
    wf = reset([
        make_plan("block"),
        {"state": "completed", "receipt": "r1"},
        {"state": "done", "verdict": "fail", "summary": "Bug found", "blockers": 2},
    ])
    err = None
    try:
        await wf.run({"launchRef": "wf-2"})
    except ApplicationError as exc:
        err = exc
    check("block fails with verification_failed", err is not None and err.type == "verification_failed" and wf.steps["v1"] == "failed")
    check("block still records verdict", wf.verifications["v1"]["blockers"] == 2)

    # 3. issues_found + onFail=report -> completes anyway
    wf = reset([
        make_plan("report"),
        {"state": "completed", "receipt": "r1"},
        {"state": "done", "verdict": "fail", "summary": "Advisory only", "blockers": 1},
    ])
    res = await wf.run({"launchRef": "wf-3"})
    check("report completes despite issues_found", res["steps"]["v1"] == "completed" and res["verifications"]["v1"]["verdict"] == "fail")

    # 4. issues_found + onFail=approve -> rework -> targetStep re-runs -> verify passes!
    wf = reset([
        make_plan("approve", max_reworks=2),
        {"state": "completed", "receipt": "r1"},
        {"state": "done", "verdict": "fail", "summary": "First pass failed", "blockers": 1},
        {"state": "completed", "receipt": "r2"},
        {"state": "done", "verdict": "pass", "summary": "Second pass ok", "blockers": 0},
    ])
    task = asyncio.create_task(wf.run({"launchRef": "wf-4"}))
    while "v1" not in wf.pending:
        await asyncio.sleep(0)
    check("approve policy enters pending on issues_found", wf.state()["pending"] == ["v1"])
    wf.control({"action": "rework", "stepId": "v1", "generation": "run-v1"})
    res = await task
    check("rework re-runs impl then verify and completes", res["steps"]["v1"] == "completed" and res["reworks"]["v1"] == 1)
    check("rework calls impl twice and verify twice", [c["name"] for c in state["calls"]] == [
        "prepare_run", "TeleharnessSubscriptionModelV1", "TeleharnessPortalVerifyV1", "TeleharnessSubscriptionModelV1", "TeleharnessPortalVerifyV1"
    ])
    model_args = [c["arg"] for c in state["calls"] if c["name"] == "TeleharnessSubscriptionModelV1"]
    check("BUG-341: rework passes {stepId, attempt: 1} on 2nd model run", model_args == ["impl", {"stepId": "impl", "attempt": 1}])
    check("second verdict overwrites first", res["verifications"]["v1"]["verdict"] == "pass")

    # 5. rework limit enforced (max_reworks=1 -> 2nd rework raises rework_limit_reached, then reject fails)
    wf = reset([
        make_plan("approve", max_reworks=1),
        {"state": "completed", "receipt": "r1"},
        {"state": "done", "verdict": "fail", "blockers": 1},
        {"state": "completed", "receipt": "r2"},
        {"state": "done", "verdict": "needs_human", "blockers": 0},
    ])
    task = asyncio.create_task(wf.run({"launchRef": "wf-5"}))
    while "v1" not in wf.pending:
        await asyncio.sleep(0)
    wf.control({"action": "rework", "stepId": "v1", "generation": "run-v1"})
    while "v1" not in wf.pending:
        await asyncio.sleep(0)
    limit_err = None
    try:
        wf.control({"action": "rework", "stepId": "v1", "generation": "run-v1"})
    except ApplicationError as exc:
        limit_err = exc
    check("rework_limit_reached enforced", limit_err is not None and limit_err.type == "rework_limit_reached")
    wf.control({"action": "reject", "stepId": "v1", "generation": "run-v1"})
    rej_err = None
    try:
        await task
    except ApplicationError as exc:
        rej_err = exc
    check("reject ends with approval_rejected", rej_err is not None and rej_err.type == "approval_rejected" and wf.steps["v1"] == "rejected")

    # 6. quota_wait backoff 30 -> 60 -> done
    wf = reset([
        make_plan("approve"),
        {"state": "completed", "receipt": "r1"},
        {"state": "quota_wait", "reason": "verify-limit"},
        {"state": "quota_wait", "reason": "verify-limit"},
        {"state": "done", "verdict": "pass"},
    ])
    res = await wf.run({"launchRef": "wf-6"})
    check("quota_wait backs off 30 then 60 and completes", state["sleeps"] == [30, 60] and res["steps"]["v1"] == "completed")

    # 7. patched=False -> runtime_unavailable
    wf = reset([
        make_plan("approve"),
        {"state": "completed", "receipt": "r1"},
    ], patched=False)
    patch_err = None
    try:
        await wf.run({"launchRef": "wf-7"})
    except ApplicationError as exc:
        patch_err = exc
    check("unpatched worker rejects verify step", patch_err is not None and patch_err.type == "runtime_unavailable")

    # 8. checkpoint seed restores verifications & reworks
    wf = reset([
        make_plan("approve", seed={
            "steps": {"impl": "completed", "v1": "completed"},
            "reworks": {"v1": 1},
            "verifications": {"v1": {"verdict": "pass", "blockers": 0, "crossFamily": True}},
        }),
    ])
    res = await wf.run({"launchRef": "wf-8"})
    check("seed restores verifications & skips re-execution", len(state["calls"]) == 1 and res["verifications"]["v1"]["verdict"] == "pass" and res["reworks"]["v1"] == 1)

    # 9. TeleharnessPortalVerifyV1 activity: heartbeats + field sanitization + failed/quota_wait
    orig_portal = model_activity.portal
    try:
        def slow_portal(_action, _req, _deadline=None, _cancel=None):
            time.sleep(0.35)
            return {
                "state": "done",
                "verdict": "fail",
                "summary": "Found issue",
                "blockers": 1,
                "crossFamily": True,
                "rawDiff": "MUST NOT LEAK INTO TEMPORAL HISTORY",
                "secretToken": "sk-secret",
            }
        model_activity.portal = slow_portal
        state["heartbeats"] = 0
        out = await model_activity.portal_step_verify("v1")
        check("activity sends heartbeats", state["heartbeats"] >= 1)
        check("activity sanitizes reply (no rawDiff/secretToken)", "rawDiff" not in out and "secretToken" not in out and out["verdict"] == "fail")

        model_activity.portal = lambda *_a, **_kw: {"state": "quota_wait", "reason": "rate_limit"}
        out_q = await model_activity.portal_step_verify("v1")
        check("activity forwards quota_wait", out_q == {"state": "quota_wait", "reason": "rate_limit"})

        model_activity.portal = lambda *_a, **_kw: {"state": "failed", "error": "forbidden", "nonRetryable": True}
        act_err = None
        try:
            await model_activity.portal_step_verify("v1")
        except ApplicationError as exc:
            act_err = exc
        check("activity raises non-retryable VerifyFailed", act_err is not None and act_err.type == "VerifyFailed" and act_err.non_retryable is True)
    finally:
        model_activity.portal = orig_portal

    # 10. BUG-341: perform() with attempt=0 stays idempotent, attempt=1 uses operation_key="impl#r1" and executes a 2nd turn
    class FakeCursor:
        def __init__(self, row=None, rowcount=0):
            self._row = row
            self.rowcount = rowcount
        def fetchone(self):
            return self._row

    class FakeTx:
        def __enter__(self):
            return self
        def __exit__(self, *_a):
            return False

    class FakePg:
        def __init__(self):
            self.ops = {}  # (tenant, wf, op_key) -> (token, receipt)
            self.permits = {}  # (tenant, engine, op) -> released
        def transaction(self):
            return FakeTx()
        def execute(self, sql, params=()):
            s = " ".join(sql.lower().split())
            if s.startswith("select pg_advisory_xact_lock"):
                return FakeCursor((None,))
            if s.startswith("select receipt_ref from temporal_operations"):
                row = self.ops.get(params)
                return FakeCursor((row[1],) if row else None)
            if s.startswith("select temporal_reserve"):
                self.permits[params] = False
                return FakeCursor((True,))
            if s.startswith("select temporal_claim"):
                key, tok = params[:3], params[3]
                if key in self.ops:
                    return FakeCursor(("completed" if self.ops[key][1] else "unknown",))
                self.ops[key] = (tok, None)
                return FakeCursor(("claimed",))
            if s.startswith("select temporal_finish"):
                key, tok, rcpt = params[:3], params[3], params[4]
                if key in self.ops and self.ops[key][0] == tok and self.ops[key][1] is None:
                    self.ops[key] = (tok, rcpt)
                    return FakeCursor((True,))
                return FakeCursor((False,))
            if s.startswith("select temporal_release"):
                self.permits[params] = True
                return FakeCursor((True,))
            raise AssertionError(f"unexpected SQL: {sql}")

    pg = FakePg()
    exec_calls = []
    pub_calls = []
    def fake_dispatch(action, req):
        if action == "resolve":
            return {"tenant": "admin", "engine": "acp"}
        if action == "execute":
            exec_calls.append(dict(req))
            return {"receipt": f"rcpt-{len(exec_calls)}"}
        if action == "publish":
            pub_calls.append(dict(req))
            return {}
        raise AssertionError(action)

    r0 = model_activity.perform(pg, fake_dispatch, "wf-rw", "impl")
    r0_dup = model_activity.perform(pg, fake_dispatch, "wf-rw", "impl")
    try:
        r1 = model_activity.perform(pg, fake_dispatch, "wf-rw", "impl", attempt=1)
    except TypeError as exc:
        r1 = {"error": str(exc)}
    check("BUG-341: perform attempt=0 idempotent (1 execute)", r0 == {"state": "completed", "receipt": "rcpt-1"} and r0_dup == r0)
    check("BUG-341: perform attempt=1 executes 2nd model turn with new receipt", r1 == {"state": "completed", "receipt": "rcpt-2"} and len(exec_calls) == 2)
    check("BUG-341: perform attempt=1 uses impl#r1 op_key and publishes attempt=1",
          ("admin", "wf-rw", "impl#r1") in pg.ops and pub_calls[-1].get("attempt") == 1 and "attempt" not in pub_calls[0])

    if FAILED:
        print(f"\n{len(FAILED)} FAILED: {FAILED}")
        sys.exit(1)
    print("\nALL PASS")


if __name__ == "__main__":
    asyncio.run(main())
