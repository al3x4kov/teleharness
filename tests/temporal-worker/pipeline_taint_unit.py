"""FEAT-22.2: taint-апрув шага «Команда» в worker/temporal/pipeline.py и activity TeleharnessPortalCommandV1.

Проверяет (без установленного temporalio, через стаб):
  - needs_approval (tainted_run) -> записывает waitReasons[cmd1] = 'tainted_run', ждёт в pending,
    после approve повторяет вызов TeleharnessPortalCommandV1 с {"stepId": "cmd1", "approved": True} -> done;
  - reject на шаге в состоянии needs_approval -> переводит шаг в rejected и бросает approval_rejected;
  - обратная совместимость replay при workflow.patched('taint-command-approval-v1') == False:
    передаёт legacy str step_id без цикла approval;
  - activity TeleharnessPortalCommandV1 принимает и legacy str, и dict {"stepId", "approved"},
    проксирует approved в портал и возвращает {"state": "needs_approval", "reason": "tainted_run"}.
"""
import asyncio
import datetime
import importlib.util
import pathlib
import sys
import types

ROOT = pathlib.Path(__file__).resolve().parents[2]
STEP = {"id": "cmd1", "type": "command", "dependsOn": [], "timeoutSeconds": 600, "maxAttempts": 2}

state = {"outcomes": [], "calls": [], "sleeps": [], "patches": {}, "heartbeats": 0}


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
    info=lambda: types.SimpleNamespace(run_id="run-taint-1"),
    patched=lambda patch_id: state["patches"].get(patch_id, True),
    wait_condition=wait_condition,
    execute_activity=execute_activity,
    sleep=sleep,
)


def _activity_info():
    return types.SimpleNamespace(
        workflow_id="wf-taint-cmd-1",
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

spec_p = importlib.util.spec_from_file_location("teleharness_pipeline_taint", ROOT / "worker" / "temporal" / "pipeline.py")
pipeline = importlib.util.module_from_spec(spec_p)
spec_p.loader.exec_module(pipeline)

spec_a = importlib.util.spec_from_file_location("teleharness_model_activity_taint", ROOT / "worker" / "temporal" / "model_activity.py")
model_activity = importlib.util.module_from_spec(spec_a)
spec_a.loader.exec_module(model_activity)

FAILED = []


def reset(outcomes, patches=None):
    state.update(
        outcomes=list(outcomes),
        calls=[],
        sleeps=[],
        patches=dict(patches or {}),
        heartbeats=0,
    )
    return pipeline.Pipeline()


def check(name, ok):
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        FAILED.append(name)


async def main():
    # 1. needs_approval -> pending + waitReasons['cmd1'] == 'tainted_run' -> approve -> retries with approved=True -> done
    p = reset([
        {"state": "needs_approval", "reason": "tainted_run"},
        {"state": "done", "exitCode": 0, "durationMs": 120, "kind": "exec"},
    ])
    task = asyncio.create_task(p.execute_step(dict(STEP)))
    await asyncio.sleep(0.01)
    snap = p.state()
    check("tainted command enters pending with waitReasons=tainted_run",
          "cmd1" in snap["pending"] and snap["waitReasons"].get("cmd1") == "tainted_run")

    # Deliver approve control update
    p.control({"action": "approve", "stepId": "cmd1", "generation": "run-taint-1", "actionId": "act-1"})
    await task
    check("first call sends legacy step_id str, second call sends {stepId, approved: True}",
          len(state["calls"]) == 2
          and state["calls"][0]["arg"] == "cmd1"
          and state["calls"][1]["arg"] == {"stepId": "cmd1", "approved": True})
    check("step completes with exitCode=0 after approve",
          p.commands.get("cmd1", {}).get("exitCode") == 0)

    # 2. needs_approval -> reject -> step rejected + raises approval_rejected
    p2 = reset([{"state": "needs_approval", "reason": "tainted_run"}])
    task2 = asyncio.create_task(p2.execute_step(dict(STEP)))
    await asyncio.sleep(0.01)
    p2.control({"action": "reject", "stepId": "cmd1", "generation": "run-taint-1", "actionId": "act-2"})
    rejected_err = None
    try:
        await task2
    except ApplicationError as exc:
        rejected_err = exc
    check("reject on tainted command sets step=rejected and raises approval_rejected",
          rejected_err is not None
          and "approval_rejected" in str(rejected_err)
          and p2.steps.get("cmd1") == "rejected")

    # 3. Legacy replay compatibility: taint-command-approval-v1 == False
    p3 = reset(
        [{"state": "done", "exitCode": 0, "durationMs": 50, "kind": "exec"}],
        patches={"command-step-v1": True, "taint-command-approval-v1": False},
    )
    await p3.execute_step(dict(STEP))
    check("legacy replay sends plain str step_id and completes",
          len(state["calls"]) == 1 and state["calls"][0]["arg"] == "cmd1")

    # 4. Activity TeleharnessPortalCommandV1 handles both str and dict args and needs_approval reply
    portal_calls = []
    orig_portal = model_activity.portal

    def fake_portal(endpoint, payload, deadline_ms, cancel_signal=None):
        portal_calls.append((endpoint, dict(payload)))
        if not payload.get("approved"):
            return {"state": "needs_approval", "reason": "tainted_run"}
        return {"state": "done", "exitCode": 0, "durationMs": 80, "kind": "exec"}

    model_activity.portal = fake_portal
    try:
        r1 = await model_activity.portal_step_command("cmd1")
        r2 = await model_activity.portal_step_command({"stepId": "cmd1", "approved": True})
        check("activity legacy str arg -> needs_approval",
              r1 == {"state": "needs_approval", "reason": "tainted_run"}
              and "approved" not in portal_calls[0][1])
        check("activity dict arg -> forwards approved=True -> done",
              r2.get("state") == "done" and portal_calls[1][1].get("approved") is True)
    finally:
        model_activity.portal = orig_portal

    if FAILED:
        sys.exit(1)
    print("ALL TAINT WORKER TESTS PASSED")


if __name__ == "__main__":
    asyncio.run(main())
