"""FEAT-19.43: unit tests for TeleharnessPipelineSupervisorV1 and child workflow launch in TeleharnessPipelineV1."""
import asyncio
import importlib.util
import pathlib
import sys
import types

ROOT = pathlib.Path(__file__).resolve().parents[2]
state = {
    "prepare": {},
    "inspects": [],
    "heals": [],
    "notifies": [],
    "children": [],
    "patched": True,
    "calls": [],
}


class ApplicationError(Exception):
    def __init__(self, message, *, type=None, non_retryable=False):  # noqa: A002
        super().__init__(message)
        self.type = type
        self.non_retryable = non_retryable


class RetryPolicy:
    def __init__(self, **kw):
        self.kw = kw


class WorkflowIDReusePolicy:
    REJECT_DUPLICATE = 3


class ParentClosePolicy:
    ABANDON = 2


async def wait_condition(predicate, timeout=None):
    if predicate():
        return
    if timeout is not None:
        raise asyncio.TimeoutError()
    while not predicate():
        await asyncio.sleep(0)


async def execute_activity(name, arg, **kw):
    state["calls"].append({"name": name, "arg": arg})
    if name == "prepare_run":
        return state["prepare"]
    if name == "TeleharnessSupervisorInspectV1":
        return state["inspects"].pop(0)
    if name == "TeleharnessSupervisorHealV1":
        nxt = state["heals"].pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt
    if name == "TeleharnessSupervisorNotifyV1":
        state["notifies"].append(arg)
        return {"ok": True}
    if name == "TeleharnessSubscriptionModelV1":
        return {"state": "completed", "receipt": "r-1"}
    raise AssertionError(f"unexpected activity {name}")


async def start_child_workflow(name, arg, **kw):
    state["children"].append({"name": name, "arg": arg, "kw": kw})
    return types.SimpleNamespace(id=kw.get("id"))


async def sleep(seconds):
    state["calls"].append({"name": "sleep", "arg": seconds})
    await asyncio.sleep(0)


workflow = types.SimpleNamespace(
    defn=lambda name=None: (lambda cls: cls),
    query=lambda fn: fn,
    update=lambda fn: fn,
    signal=lambda fn: fn,
    run=lambda fn: fn,
    info=lambda: types.SimpleNamespace(run_id="run-sup-1", workflow_id="wf-root-1"),
    patched=lambda _id: state["patched"],
    wait_condition=wait_condition,
    execute_activity=execute_activity,
    start_child_workflow=start_child_workflow,
    sleep=sleep,
    ParentClosePolicy=ParentClosePolicy,
)
fake = types.ModuleType("temporalio")
fake.workflow = workflow
common = types.ModuleType("temporalio.common")
common.RetryPolicy = RetryPolicy
common.WorkflowIDReusePolicy = WorkflowIDReusePolicy
exceptions = types.ModuleType("temporalio.exceptions")
exceptions.ApplicationError = ApplicationError
sys.modules.update({
    "temporalio": fake,
    "temporalio.workflow": workflow,
    "temporalio.common": common,
    "temporalio.exceptions": exceptions,
})

p_spec = importlib.util.spec_from_file_location("teleharness_pipeline", ROOT / "worker" / "temporal" / "pipeline.py")
pipeline = importlib.util.module_from_spec(p_spec)
p_spec.loader.exec_module(pipeline)

s_spec = importlib.util.spec_from_file_location("teleharness_supervisor", ROOT / "worker" / "temporal" / "supervisor.py")
supervisor = importlib.util.module_from_spec(s_spec)
s_spec.loader.exec_module(supervisor)

FAILED = []


def check(name, ok):
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        FAILED.append(name)


def reset():
    state["inspects"].clear()
    state["heals"].clear()
    state["notifies"].clear()
    state["children"].clear()
    state["calls"].clear()
    state["patched"] = True


async def main():
    # 1. Pipeline launches detached child supervisor when projection.supervisor.enabled is True.
    reset()
    state["prepare"] = {
        "steps": [{"id": "t1", "type": "timer", "dependsOn": [], "seconds": 1}],
        "supervisor": {"enabled": True, "maxAttempts": 3, "timeoutSeconds": 1800},
    }
    p1 = pipeline.Pipeline()
    await p1.run({"launchRef": "wf-root-1"})
    check(
        "1. TeleharnessPipelineV1 starts detached TeleharnessPipelineSupervisorV1",
        len(state["children"]) == 1
        and state["children"][0]["name"] == "TeleharnessPipelineSupervisorV1"
        and state["children"][0]["kw"]["id"] == "sup-wf-root-1"
        and state["children"][0]["kw"]["parent_close_policy"] == ParentClosePolicy.ABANDON,
    )

    # 2. Old history replay (patched=False) or missing supervisor does NOT launch child workflow.
    reset()
    state["patched"] = False
    state["prepare"] = {
        "steps": [{"id": "t1", "type": "timer", "dependsOn": [], "seconds": 1}],
        "supervisor": {"enabled": True, "maxAttempts": 3, "timeoutSeconds": 1800},
    }
    p2 = pipeline.Pipeline()
    await p2.run({"launchRef": "wf-root-1"})
    check("2. old history replay (patched=False) does not spawn supervisor", len(state["children"]) == 0)

    # 3. Supervisor normal completion: 0 heal calls, status=completed.
    reset()
    state["inspects"] = [
        {"status": "RUNNING", "rejected": False},
        {"status": "COMPLETED", "rejected": False},
    ]
    sup3 = supervisor.PipelineSupervisor()
    res3 = await sup3.run({"rootWorkflowId": "wf-1", "maxAttempts": 3, "timeoutSeconds": 600, "pollSeconds": 1})
    heal_calls3 = [c for c in state["calls"] if c["name"] == "TeleharnessSupervisorHealV1"]
    check("3. normal run finishes completed with 0 heal calls", res3["status"] == "completed" and res3["attempt"] == 0 and len(heal_calls3) == 0)

    # 4. Supervisor heals FAILED -> RESUME -> nextWorkflowId -> COMPLETED.
    reset()
    state["inspects"] = [
        {"status": "FAILED", "rejected": False, "failedStepId": "s2"},
        {"status": "RUNNING", "rejected": False},
        {"status": "COMPLETED", "rejected": False},
    ]
    state["heals"] = [
        {"action": "resume", "nextWorkflowId": "wf-2", "fromStepId": "s2", "summary": "Починил s2", "sessionId": "ses_1"},
    ]
    sup4 = supervisor.PipelineSupervisor()
    res4 = await sup4.run({"rootWorkflowId": "wf-1", "maxAttempts": 3, "timeoutSeconds": 600, "pollSeconds": 1})
    check(
        "4. FAILED -> heal(resume) -> follows wf-2 -> COMPLETED",
        res4["status"] == "completed"
        and res4["activeWorkflowId"] == "wf-2"
        and res4["attempt"] == 1
        and len(state["notifies"]) == 1
        and state["notifies"][0]["outcome"] == "completed",
    )

    # 5. Immediate ESCALATE stops without burning remaining attempts.
    reset()
    state["inspects"] = [{"status": "FAILED", "rejected": False}]
    state["heals"] = [{"action": "escalate", "summary": "Утечка секрета", "sessionId": "ses_esc"}]
    sup5 = supervisor.PipelineSupervisor()
    res5 = await sup5.run({"rootWorkflowId": "wf-1", "maxAttempts": 3, "timeoutSeconds": 600, "pollSeconds": 1})
    check(
        "5. ESCALATE stops immediately and notifies owner",
        res5["status"] == "escalated"
        and res5["attempt"] == 1
        and len(state["notifies"]) == 1
        and state["notifies"][0]["outcome"] == "escalated",
    )

    # 6. Attempts exhausted (maxAttempts=2) escalates after 2 heals.
    reset()
    state["inspects"] = [
        {"status": "FAILED", "rejected": False},
        {"status": "FAILED", "rejected": False},
        {"status": "FAILED", "rejected": False},
    ]
    state["heals"] = [
        {"action": "resume", "nextWorkflowId": "wf-2", "summary": "попытка 1"},
        {"action": "resume", "nextWorkflowId": "wf-3", "summary": "попытка 2"},
    ]
    sup6 = supervisor.PipelineSupervisor()
    res6 = await sup6.run({"rootWorkflowId": "wf-1", "maxAttempts": 2, "timeoutSeconds": 600, "pollSeconds": 1})
    check(
        "6. attempts exhausted escalates after maxAttempts",
        res6["status"] == "escalated" and res6["attempt"] == 2 and state["notifies"][-1]["outcome"] == "escalated",
    )

    # 7. Owner cancel or approval_rejected -> stopped without heal.
    reset()
    state["inspects"] = [{"status": "FAILED", "rejected": True}]
    sup7 = supervisor.PipelineSupervisor()
    res7 = await sup7.run({"rootWorkflowId": "wf-1", "maxAttempts": 3, "timeoutSeconds": 600, "pollSeconds": 1})
    heal_calls7 = [c for c in state["calls"] if c["name"] == "TeleharnessSupervisorHealV1"]
    check("7. rejected approval stops without healing", res7["status"] == "stopped" and len(heal_calls7) == 0)

    # 8. quota_wait does not burn attempt counter.
    reset()
    state["inspects"] = [
        {"status": "FAILED", "rejected": False},
        {"status": "FAILED", "rejected": False},
        {"status": "COMPLETED", "rejected": False},
    ]
    state["heals"] = [
        {"action": "quota_wait", "summary": "Ждём квоту"},
        {"action": "resume", "nextWorkflowId": "wf-2", "summary": "Продолжили после квоты"},
    ]
    sup8 = supervisor.PipelineSupervisor()
    res8 = await sup8.run({"rootWorkflowId": "wf-1", "maxAttempts": 1, "timeoutSeconds": 600, "pollSeconds": 1})
    check("8. quota_wait does not burn attempt counter", res8["status"] == "completed" and res8["attempt"] == 1)

    # 9. stop() signal cleanly stops supervisor.
    reset()
    sup9 = supervisor.PipelineSupervisor()
    sup9.stop()
    res9 = await sup9.run({"rootWorkflowId": "wf-1", "maxAttempts": 3, "timeoutSeconds": 600, "pollSeconds": 1})
    check("9. stop() signal halts supervisor as stopped", res9["status"] == "stopped")

    if FAILED:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
