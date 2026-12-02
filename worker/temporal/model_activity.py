"""FEAT-19.5. Durable subscription Activity using the private portal socket."""
import asyncio
import http.client
import json
import os
import socket
import time
import threading
from typing import Any
from uuid import uuid4

from temporalio import activity
from temporalio.exceptions import ApplicationError


def _import_psycopg():
    try:
        import psycopg
    except ImportError as err:
        raise ApplicationError(
            "Model steps require the PostgreSQL ledger (install psycopg and set TELEHARNESS_TEMPORAL_LEDGER=postgres)",
            type="ledger_unavailable",
            non_retryable=True,
        ) from err
    return psycopg


class CancelSignal:
    """Thread-safe socket cancellation handle for blocking Unix-socket calls."""

    def __init__(self):
        self._lock = threading.Lock()
        self._cancelled = False
        self._sock = None

    @property
    def cancelled(self):
        return self._cancelled

    def attach(self, sock):
        with self._lock:
            if self._cancelled:
                _close_socket(sock)
                raise InterruptedError("Portal call cancelled")
            self._sock = sock

    def detach(self):
        with self._lock:
            self._sock = None

    def cancel(self):
        with self._lock:
            self._cancelled = True
            sock = self._sock
            self._sock = None
        if sock is not None:
            _close_socket(sock)


def _close_socket(sock):
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
    try:
        sock.close()
    except OSError:
        pass


class PortalConnection(http.client.HTTPConnection):
    def __init__(self, *args, cancel_signal=None, **kwargs):
        super().__init__(*args, **kwargs)
        self._cancel_signal = cancel_signal

    def connect(self):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock_path = os.environ.get("TELEHARNESS_TEMPORAL_MODEL_SOCKET")
        if not sock_path:
            sock.close()
            raise KeyError("TELEHARNESS_TEMPORAL_MODEL_SOCKET")
        if self._cancel_signal is not None:
            self._cancel_signal.attach(sock)
        self.sock = sock
        self.sock.connect(sock_path)


def portal(action, request, deadline_ms=None, cancel_signal=None):
    remaining = (deadline_ms / 1000 - time.time()) if deadline_ms else 30
    if remaining <= 0:
        raise TimeoutError("Activity deadline elapsed")
    max_timeout = 86400 if action == "step" else 3600
    conn = PortalConnection("localhost", timeout=min(max_timeout, remaining), cancel_signal=cancel_signal)
    headers = {"Content-Type": "application/json"}
    if deadline_ms:
        headers["X-Teleharness-Deadline-Ms"] = str(deadline_ms)
    try:
        conn.request("POST", "/" + action, json.dumps(request),
                     headers)
        response = conn.getresponse()
        if response.status != 200:
            # FEAT-20.3: текст ошибки портала («правила GitHub», «ветка обновлена
            # человеком») доезжает до шага пайпа — неповторяемая ошибка с текстом.
            detail = ""
            try:
                raw = response.read(2049)
                if raw:
                    detail = str(json.loads(raw).get("error") or "")[:300]
            except Exception:
                detail = ""
            raise ApplicationError("Portal model dispatch unavailable" + (f": {detail}" if detail else ""),
                                   type="ModelUnavailable",
                                   non_retryable=(400 <= response.status < 500 and response.status != 408))
        limit = 256 * 1024 if action == 'prepare' else (16 * 1024 if action == 'step' else 2048)
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError('Oversized portal response')
        return json.loads(data)
    finally:
        if cancel_signal is not None:
            cancel_signal.detach()
        conn.close()


def uncertain():
    return ApplicationError("External outcome requires reconciliation",
                            type="UnknownModelResult", non_retryable=True)


def perform(connection, dispatch, workflow_id, step_id, attempt=0):
    attempt = int(attempt) if attempt else 0
    if attempt < 0 or attempt > 10:
        raise ApplicationError("Invalid model rework attempt", type="InvalidModelAttempt", non_retryable=True)
    request = {"workflowId": workflow_id, "stepId": step_id}
    allowed = dispatch("resolve", request)
    tenant, engine = allowed["tenant"], allowed["engine"]
    op_key = step_id if attempt <= 0 else f"{step_id}#r{attempt}"
    key = (tenant, workflow_id, op_key)
    operation = json.dumps([workflow_id, op_key], separators=(",", ":"))
    token = uuid4()
    def acquire():
        # A stable operation serializes acquisition and receipt inspection.
        connection.execute("select pg_advisory_xact_lock(hashtextextended(%s,0))",
                           (json.dumps(key),))
        existing = connection.execute(
            "select receipt_ref from temporal_operations "
            "where tenant_id=%s and logical_run_id=%s and operation_key=%s", key
        ).fetchone()
        if existing:
            if existing[0] is None:
                raise uncertain()
            return {"state":"completed", "receipt":existing[0]}
        if allowed.get("state") == "quota_wait":
            return {"state":"quota_wait","reason":allowed.get("reason","quota_wait")}
        reserved, = connection.execute("select temporal_reserve(%s,%s,%s)",
                                       (tenant, engine, operation)).fetchone()
        if not reserved:
            return {"state":"quota_wait"}
        state, = connection.execute("select temporal_claim(%s,%s,%s,%s)",
                                    (*key, token)).fetchone()
        if state != "claimed":
            raise uncertain()
    def publish(receipt):
        payload = {**request, "receipt": receipt}
        if attempt > 0:
            payload["attempt"] = attempt
        dispatch("publish", payload)
        return {"state":"completed", "receipt":receipt}

    with connection.transaction():
        previous = acquire()
    if previous:
        return publish(previous["receipt"]) if previous["state"] == "completed" else previous
    try:
        outcome = dispatch("execute", request)
    except Exception:
        raise uncertain() from None
    with connection.transaction():
        if outcome.get("state") == "quota_wait":
            # Only the trusted subscription transport may return an authoritative
            # rejection before generating output. An ambiguous transport failure
            # keeps both the claim and the permit for reconciliation.
            cleared = connection.execute(
                "delete from temporal_operations where tenant_id=%s and logical_run_id=%s "
                "and operation_key=%s and claim_token=%s and receipt_ref is null", (*key, token)
            ).rowcount
            freed = connection.execute(
                "delete from temporal_permits where tenant_id=%s and provider=%s "
                "and operation_id=%s and not released", (tenant, engine, operation)
            ).rowcount
            if cleared != 1 or freed != 1:
                raise uncertain()
            return {"state":"quota_wait"}
        receipt = outcome["receipt"]
        confirmed, = connection.execute("select temporal_finish(%s,%s,%s,%s,%s)",
                                        (*key, token, receipt)).fetchone()
        released, = connection.execute("select temporal_release(%s,%s,%s)",
                                       (tenant, engine, operation)).fetchone()
        if not confirmed or not released:
            raise uncertain()
    return publish(receipt)


def release_abandoned(connection, closed_at, now=None, grace_s=3600):
    """BUG-266: free the slots of runs that can no longer hold an effect.

    An uncertain effect holds its slot (TASK-19.8), but a run cancelled or timed
    out during a model step never comes back to settle it — its tenant lost the
    slot forever. A permit is released once its workflow is closed and the grace
    period (longer than any model turn) has passed. closed_at(workflow_id) →
    close time in epoch seconds, 0 when the history is gone, None while running
    or unknown (kept). The claim without a receipt stays: a closed run cannot
    repeat the operation. Returns the released (tenant, provider, operation).
    """
    now = time.time() if now is None else now
    freed = []
    rows = connection.execute(
        "select tenant_id, provider, operation_id from temporal_permits where not released").fetchall()
    for tenant, engine, operation in rows:
        try:
            workflow_id, _step = json.loads(operation)
        except (ValueError, TypeError):
            continue
        if not isinstance(workflow_id, str):
            continue
        closed = closed_at(workflow_id)
        if closed is None or now - closed < grace_s:
            continue
        released, = connection.execute("select temporal_release(%s,%s,%s)",
                                       (tenant, engine, operation)).fetchone()
        if released:
            freed.append((tenant, engine, operation))
    return freed


async def closed_times(client, workflow_ids):
    """BUG-266: {workflow_id: close time (epoch s)} for closed runs; 0 when the
    history is gone (retention); running or unreachable runs are absent (kept)."""
    from temporalio.client import WorkflowExecutionStatus as S
    from temporalio.service import RPCError, RPCStatusCode
    closed_states = {S.COMPLETED, S.FAILED, S.CANCELED, S.TERMINATED, S.TIMED_OUT, S.CONTINUED_AS_NEW}
    out = {}
    for workflow_id in workflow_ids:
        try:
            info = await client.get_workflow_handle(workflow_id).describe()
        except RPCError as err:
            if err.status == RPCStatusCode.NOT_FOUND:
                out[workflow_id] = 0.0
            continue
        except Exception:  # one unreadable run keeps its slot, the pass goes on
            continue
        if info.status in closed_states and info.close_time is not None:
            out[workflow_id] = info.close_time.timestamp()
    return out


async def sweep_abandoned_permits(client, every_s=300, grace_s=3600, connect=None, log=print):
    """BUG-266: the worker's background pass over unreleased permits."""
    connect = connect or _import_psycopg().connect
    while True:
        try:
            def pending():
                with connect() as connection:
                    ids = set()
                    for operation, in connection.execute(
                            "select operation_id from temporal_permits where not released"):
                        try:
                            workflow_id = json.loads(operation)[0]
                        except (ValueError, TypeError, IndexError, KeyError):
                            continue
                        if isinstance(workflow_id, str):
                            ids.add(workflow_id)
                    return ids
            ids = await asyncio.to_thread(pending)
            if ids:
                closed = await closed_times(client, ids)
                def apply():
                    with connect() as connection:
                        with connection.transaction():
                            return release_abandoned(connection, closed.get, grace_s=grace_s)
                freed = await asyncio.to_thread(apply)
                if freed:
                    log(f"[teleharness-temporal] released {len(freed)} abandoned permit(s): "
                        + ", ".join(f"{t}/{e}" for t, e, _ in freed))
        except Exception as err:  # the sweep never takes the worker down
            log(f"[teleharness-temporal] permit sweep failed: {type(err).__name__}")
        await asyncio.sleep(every_s)


@activity.defn(name="TeleharnessSubscriptionModelV1")
async def subscription_model(arg: Any) -> dict:
    if isinstance(arg, str) and arg:
        step_id, attempt = arg, 0
    elif isinstance(arg, dict) and isinstance(arg.get("stepId"), str) and arg["stepId"]:
        step_id = arg["stepId"]
        raw_attempt = arg.get("attempt", 0)
        if type(raw_attempt) is not int or not 0 <= raw_attempt <= 10:
            raise ApplicationError("Invalid model rework attempt", type="InvalidModelAttempt", non_retryable=True)
        attempt = raw_attempt
    else:
        raise ApplicationError("Invalid model step argument", type="InvalidModelStep", non_retryable=True)
    if (os.environ.get("TELEHARNESS_TEMPORAL_LEDGER", "postgres") or "postgres").strip().lower() == "none":
        raise ApplicationError(
            "Model steps require the PostgreSQL ledger (TELEHARNESS_TEMPORAL_LEDGER=postgres)",
            type="ledger_unavailable",
            non_retryable=True,
        )
    psycopg = _import_psycopg()
    info = activity.info()
    workflow_id = info.workflow_id
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    cancelled = threading.Event()
    def dispatch(action, request):
        if cancelled.is_set() and action != "publish":
            raise RuntimeError("Activity cancelled")
        return portal(action, request, deadline_ms)
    def execute():
        with psycopg.connect() as connection:
            return perform(connection, dispatch, workflow_id, step_id, attempt=attempt)
    task = asyncio.create_task(asyncio.to_thread(execute))
    try:
        while not task.done():
            activity.heartbeat()
            await asyncio.wait({task}, timeout=min(2,info.heartbeat_timeout.total_seconds()/3) if info.heartbeat_timeout else 2)
        return task.result()
    finally:
        cancelled.set()


@activity.defn(name="TeleharnessPortalStepV1")
async def portal_step(step_id: str) -> dict:
    """FEAT-19.16. «Условие»/«Артефакт»: the portal evaluates or writes; no model, no ledger."""
    info = activity.info()
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    reply = await asyncio.to_thread(portal, "step", {"workflowId": info.workflow_id, "stepId": step_id}, deadline_ms)
    if not isinstance(reply, dict) or not isinstance(reply.get("value"), bool):
        raise ApplicationError("Invalid portal step reply", type="InvalidPortalStep", non_retryable=True)
    return {"value": reply["value"], "file": reply.get("file") if isinstance(reply.get("file"), str) else None}


@activity.defn(name="TeleharnessPortalPrV1")
async def portal_step_pr(arg: dict) -> dict:
    """FEAT-20.3 (1.12/1.13). «Открыть PR»: git-flow and PR in the portal; no model, no token in the workflow history.

    The reply is {state: done|no_changes|github_wait|needs_approval, url?, reason?};
    403/422 arrive as ApplicationError from portal() (non-retryable)."""
    info = activity.info()
    if not isinstance(arg, dict) or not isinstance(arg.get("stepId"), str) or "approved" not in arg:
        raise ApplicationError("Invalid portal pr request", type="InvalidPortalPr", non_retryable=True)
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    request = {"workflowId": info.workflow_id, "stepId": arg["stepId"], "approved": bool(arg["approved"])}
    reply = await asyncio.to_thread(portal, "step", request, deadline_ms)
    if not isinstance(reply, dict) or reply.get("state") not in ("done", "no_changes", "github_wait", "needs_approval"):
        raise ApplicationError("Invalid portal pr reply", type="InvalidPortalPr", non_retryable=True)
    out = {"state": reply["state"]}
    if isinstance(reply.get("url"), str):
        out["url"] = reply["url"]
    if isinstance(reply.get("reason"), str):
        out["reason"] = reply["reason"]
    # FEAT-20.3 (2.5): how the step ended (created|updated|pushed), the branch and the
    # commit — the run screen shows them (T-14, T-16, D-4). Strings only, nothing secret.
    for key in ("outcome", "branch", "base", "sha"):
        if isinstance(reply.get(key), str):
            out[key] = reply[key][:200]
    return out


@activity.defn(name="TeleharnessPortalCommandV1")
async def portal_step_command(step_arg) -> dict:
    """Execute a pipeline command step (exec / temporal-workflow) via the portal Unix socket.

    Does not require PostgreSQL. Sends heartbeats every 10s (or heartbeat_timeout / 3),
    supports taint approval (needs_approval) and accepts either str (legacy) or {"stepId", "approved"}.
    """
    info = activity.info()
    approved = None
    if isinstance(step_arg, dict):
        step_id = step_arg.get("stepId")
        if isinstance(step_arg.get("approved"), bool):
            approved = step_arg.get("approved")
    else:
        step_id = step_arg
    if not isinstance(step_id, str) or not step_id:
        raise ApplicationError("Invalid command step id", type="InvalidPortalCommand", non_retryable=True)
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    hb_interval = min(2.0, info.heartbeat_timeout.total_seconds() / 3.0) if info.heartbeat_timeout else 2.0
    hb_interval = max(0.2, hb_interval)
    request = {"workflowId": info.workflow_id, "stepId": step_id}
    if approved is not None:
        request["approved"] = approved
    cancel_signal = CancelSignal()
    task = asyncio.create_task(asyncio.to_thread(portal, "step", request, deadline_ms, cancel_signal))
    try:
        while not task.done():
            activity.heartbeat()
            await asyncio.wait({task}, timeout=hb_interval)
        reply = task.result()
    except asyncio.CancelledError:
        cancel_signal.cancel()
        task.cancel()
        raise
    if not isinstance(reply, dict):
        raise ApplicationError("Invalid portal command reply", type="InvalidPortalCommand", non_retryable=True)
    state = reply.get("state")
    if state == "failed":
        detail = str(reply.get("error") or reply.get("reason") or "Command step failed")[:500]
        raise ApplicationError(detail, type="CommandFailed", non_retryable=bool(reply.get("nonRetryable")))
    if state == "needs_approval":
        return {"state": "needs_approval", "reason": str(reply.get("reason") or "tainted_run")[:120]}
    if state == "slot_wait":
        return {"state": "slot_wait", "reason": str(reply.get("reason") or "command_slots_busy")[:120]}
    if state != "done":
        raise ApplicationError("Invalid portal command reply", type="InvalidPortalCommand", non_retryable=True)
    out = {"state": "done"}
    for key in ("exitCode", "durationMs", "filesCount"):
        val = reply.get(key)
        if isinstance(val, int) and not isinstance(val, bool):
            out[key] = val
    for key in ("childWorkflowId", "childStatus", "uiUrl", "kind"):
        val = reply.get(key)
        if isinstance(val, str):
            out[key] = val[:300]
    return out


@activity.defn(name="TeleharnessPortalVerifyV1")
async def portal_step_verify(step_id: str) -> dict:
    """FEAT-22.1: cross-model adversarial verification step via the private portal Unix socket.

    Does not require PostgreSQL. Sends heartbeats (<= 2s), supports cascading cancellation,
    and returns only a compact verdict and counters (full report stays in portal artifacts).
    """
    info = activity.info()
    if not isinstance(step_id, str) or not step_id:
        raise ApplicationError("Invalid verify step id", type="InvalidPortalVerify", non_retryable=True)
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    hb_interval = min(2.0, info.heartbeat_timeout.total_seconds() / 3.0) if info.heartbeat_timeout else 2.0
    hb_interval = max(0.2, hb_interval)
    request = {"workflowId": info.workflow_id, "stepId": step_id}
    cancel_signal = CancelSignal()
    task = asyncio.create_task(asyncio.to_thread(portal, "step", request, deadline_ms, cancel_signal))
    try:
        while not task.done():
            activity.heartbeat()
            await asyncio.wait({task}, timeout=hb_interval)
        reply = task.result()
    except asyncio.CancelledError:
        cancel_signal.cancel()
        task.cancel()
        raise
    if not isinstance(reply, dict):
        raise ApplicationError("Invalid portal verify reply", type="InvalidPortalVerify", non_retryable=True)
    state = reply.get("state")
    if state == "failed":
        detail = str(reply.get("error") or reply.get("reason") or "Verification failed")[:500]
        raise ApplicationError(detail, type="VerifyFailed", non_retryable=bool(reply.get("nonRetryable")))
    if state == "quota_wait":
        return {"state": "quota_wait", "reason": str(reply.get("reason") or "quota_wait")[:120]}
    verdict = reply.get("verdict")
    if state != "done" or verdict not in ("pass", "fail", "needs_human"):
        raise ApplicationError("Invalid portal verify reply", type="InvalidPortalVerify", non_retryable=True)
    out = {"state": "done", "verdict": verdict}
    for key in ("summary", "engine", "model", "authorEngine", "openspecChange"):
        val = reply.get(key)
        if isinstance(val, str):
            out[key] = val[:300]
    for key in ("blockers", "warnings", "info", "proven", "unproven", "disputed", "durationMs"):
        val = reply.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
            out[key] = val
    for key in ("crossFamily", "parseFallback"):
        val = reply.get(key)
        if isinstance(val, bool):
            out[key] = val
    return out


@activity.defn(name="TeleharnessSupervisorInspectV1")
async def supervisor_inspect(arg: dict) -> dict:
    """Inspect active pipeline run status via the portal Unix socket."""
    if not isinstance(arg, dict) or not isinstance(arg.get("rootWorkflowId"), str) or not isinstance(arg.get("workflowId"), str):
        raise ApplicationError("Invalid supervisor inspect request", type="InvalidSupervisorRequest", non_retryable=True)
    info = activity.info()
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    payload = {
        "op": "inspect",
        "rootWorkflowId": arg["rootWorkflowId"],
        "workflowId": arg["workflowId"],
        "attempt": int(arg.get("attempt", 0)),
        "maxAttempts": int(arg.get("maxAttempts", 3)),
    }
    reply = await asyncio.to_thread(portal, "supervisor", payload, deadline_ms)
    if not isinstance(reply, dict) or not isinstance(reply.get("status"), str):
        raise ApplicationError("Invalid supervisor inspect reply", type="InvalidSupervisorReply", non_retryable=True)
    return {
        "status": reply["status"],
        "rejected": bool(reply.get("rejected")),
        "failedStepId": reply.get("failedStepId") if isinstance(reply.get("failedStepId"), str) else None,
        "activeWorkflowId": reply.get("activeWorkflowId") if isinstance(reply.get("activeWorkflowId"), str) else arg["workflowId"],
    }


@activity.defn(name="TeleharnessSupervisorHealV1")
async def supervisor_heal(arg: dict) -> dict:
    """Run an agentic healing turn in the portal and resume the pipeline if resolved."""
    if not isinstance(arg, dict) or not isinstance(arg.get("rootWorkflowId"), str) or not isinstance(arg.get("workflowId"), str):
        raise ApplicationError("Invalid supervisor heal request", type="InvalidSupervisorRequest", non_retryable=True)
    info = activity.info()
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    hb_interval = min(2.0, info.heartbeat_timeout.total_seconds() / 3.0) if info.heartbeat_timeout else 2.0
    hb_interval = max(0.2, hb_interval)
    payload = {
        "op": "heal",
        "rootWorkflowId": arg["rootWorkflowId"],
        "workflowId": arg["workflowId"],
        "attempt": int(arg.get("attempt", 1)),
        "maxAttempts": int(arg.get("maxAttempts", 3)),
    }
    cancel_signal = CancelSignal()
    task = asyncio.create_task(asyncio.to_thread(portal, "supervisor", payload, deadline_ms, cancel_signal))
    try:
        while not task.done():
            activity.heartbeat()
            await asyncio.wait({task}, timeout=hb_interval)
        reply = task.result()
    except asyncio.CancelledError:
        cancel_signal.cancel()
        task.cancel()
        raise
    if not isinstance(reply, dict) or reply.get("action") not in ("resume", "escalate", "done", "quota_wait"):
        raise ApplicationError("Invalid supervisor heal reply", type="InvalidSupervisorReply", non_retryable=True)
    out = {"action": reply["action"]}
    if isinstance(reply.get("nextWorkflowId"), str):
        out["nextWorkflowId"] = reply["nextWorkflowId"][:150]
    if isinstance(reply.get("fromStepId"), str):
        out["fromStepId"] = reply["fromStepId"][:64]
    if isinstance(reply.get("summary"), str):
        out["summary"] = reply["summary"][:400]
    if isinstance(reply.get("sessionId"), str):
        out["sessionId"] = reply["sessionId"][:160]
    return out


@activity.defn(name="TeleharnessSupervisorNotifyV1")
async def supervisor_notify(arg: dict) -> dict:
    """Persist supervisor final status and dispatch owner notifications."""
    if not isinstance(arg, dict) or not isinstance(arg.get("rootWorkflowId"), str) or not isinstance(arg.get("workflowId"), str):
        raise ApplicationError("Invalid supervisor notify request", type="InvalidSupervisorRequest", non_retryable=True)
    info = activity.info()
    deadline_ms = int((info.started_time + info.start_to_close_timeout).timestamp() * 1000)
    payload = {
        "op": "notify",
        "rootWorkflowId": arg["rootWorkflowId"],
        "workflowId": arg["workflowId"],
        "outcome": str(arg.get("outcome") or "escalated")[:32],
        "attempt": int(arg.get("attempt", 0)),
        "maxAttempts": int(arg.get("maxAttempts", 3)),
        "summary": str(arg.get("summary") or "")[:400],
    }
    if isinstance(arg.get("sessionId"), str) and arg["sessionId"]:
        payload["sessionId"] = arg["sessionId"][:160]
    reply = await asyncio.to_thread(portal, "supervisor", payload, deadline_ms)
    return reply if isinstance(reply, dict) else {"ok": True}

