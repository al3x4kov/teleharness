"""FEAT-19.43. Durable Temporal supervisor workflow («агент-доводчик»).

Runs detached from TeleharnessPipelineV1 (ParentClosePolicy.ABANDON). Polls the active
pipeline execution cheaply without consuming model quota while steps succeed.
On FAILED / TIMED_OUT it invokes TeleharnessSupervisorHealV1 on the portal (which runs
an agentic chat turn and resumes the pipeline from the failed step), then
follows the resumed workflow until COMPLETED, ESCALATE, attempts exhausted, or
owner stop.
"""
import asyncio
from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ApplicationError


@workflow.defn(name="TeleharnessPipelineSupervisorV1")
class PipelineSupervisor:
    def __init__(self):
        self.status = "watching"
        self.root_workflow_id = ""
        self.active_workflow_id = ""
        self.attempt = 0
        self.max_attempts = 3
        self.timeout_seconds = 1800
        self.stopped = False
        self.last_summary = ""
        self.history = []

    @workflow.query
    def state(self) -> dict:
        return {
            "status": self.status,
            "rootWorkflowId": self.root_workflow_id,
            "activeWorkflowId": self.active_workflow_id,
            "attempt": self.attempt,
            "maxAttempts": self.max_attempts,
            "stopped": self.stopped,
            "lastSummary": self.last_summary,
            "history": list(self.history),
        }

    @workflow.signal
    def stop(self) -> None:
        self.stopped = True

    async def _sleep_or_stop(self, seconds: int) -> None:
        if self.stopped:
            return
        try:
            await workflow.wait_condition(lambda: self.stopped, timeout=timedelta(seconds=max(1, int(seconds))))
        except asyncio.TimeoutError:
            pass

    async def _notify(self, outcome: str, summary: str = "", session_id: str | None = None) -> None:
        payload = {
            "rootWorkflowId": self.root_workflow_id,
            "workflowId": self.active_workflow_id,
            "outcome": outcome,
            "attempt": self.attempt,
            "maxAttempts": self.max_attempts,
            "summary": str(summary or "")[:400],
        }
        if isinstance(session_id, str) and session_id:
            payload["sessionId"] = session_id[:160]
        try:
            await workflow.execute_activity(
                "TeleharnessSupervisorNotifyV1",
                payload,
                start_to_close_timeout=timedelta(seconds=30),
                retry_policy=RetryPolicy(maximum_attempts=3),
            )
        except Exception:
            pass

    @workflow.run
    async def run(self, request: dict) -> dict:
        if not isinstance(request, dict) or not isinstance(request.get("rootWorkflowId"), str) or not request["rootWorkflowId"]:
            raise ApplicationError("invalid_supervisor_request", type="invalid_supervisor_request", non_retryable=True)

        self.root_workflow_id = request["rootWorkflowId"]
        self.active_workflow_id = self.root_workflow_id
        raw_max = request.get("maxAttempts", 3)
        self.max_attempts = raw_max if type(raw_max) is int and 1 <= raw_max <= 5 else 3
        raw_timeout = request.get("timeoutSeconds", 1800)
        self.timeout_seconds = raw_timeout if type(raw_timeout) is int and 60 <= raw_timeout <= 2400 else 1800
        raw_poll = request.get("pollSeconds", 15)
        poll_seconds = raw_poll if type(raw_poll) is int and 1 <= raw_poll <= 60 else 15

        quota_waits = 0
        quota_backoff = 60

        while True:
            if self.stopped:
                self.status = "stopped"
                self.last_summary = self.last_summary or "Остановлен владельцем"
                await self._notify("stopped", self.last_summary)
                return self.state()

            inspect = await workflow.execute_activity(
                "TeleharnessSupervisorInspectV1",
                {
                    "rootWorkflowId": self.root_workflow_id,
                    "workflowId": self.active_workflow_id,
                    "attempt": self.attempt,
                    "maxAttempts": self.max_attempts,
                },
                start_to_close_timeout=timedelta(seconds=30),
                retry_policy=RetryPolicy(maximum_attempts=3),
            )

            wf_status = inspect.get("status")
            if wf_status == "RUNNING":
                self.status = "watching"
                await self._sleep_or_stop(poll_seconds)
                continue

            if wf_status == "COMPLETED":
                self.status = "completed"
                summary = self.last_summary or (
                    "Пайп прошёл штатно" if self.attempt == 0 else f"Пайп доведён до успеха за {self.attempt} попыток"
                )
                self.last_summary = summary
                await self._notify("completed", summary)
                return self.state()

            if wf_status in ("CANCELED", "TERMINATED") or bool(inspect.get("rejected")):
                self.status = "stopped"
                self.last_summary = "Запуск отменён или отклонён владельцем"
                await self._notify("stopped", self.last_summary)
                return self.state()

            if wf_status in ("FAILED", "TIMED_OUT"):
                if self.attempt >= self.max_attempts:
                    self.status = "escalated"
                    summary = self.last_summary or f"Исчерпаны все {self.max_attempts} попытки агента-доводчика"
                    self.last_summary = summary
                    await self._notify("escalated", summary)
                    return self.state()

                self.attempt += 1
                self.status = "healing"
                try:
                    heal = await workflow.execute_activity(
                        "TeleharnessSupervisorHealV1",
                        {
                            "rootWorkflowId": self.root_workflow_id,
                            "workflowId": self.active_workflow_id,
                            "attempt": self.attempt,
                            "maxAttempts": self.max_attempts,
                        },
                        start_to_close_timeout=timedelta(seconds=self.timeout_seconds + 60),
                        heartbeat_timeout=timedelta(seconds=30),
                        retry_policy=RetryPolicy(maximum_attempts=1),
                    )
                except Exception as err:
                    err_text = str(err)[:300] or "Сбой агентской сессии доводчика"
                    self.last_summary = err_text
                    self.history.append({
                        "attempt": self.attempt,
                        "workflowId": self.active_workflow_id,
                        "action": "error",
                        "summary": err_text,
                    })
                    if self.attempt >= self.max_attempts or self.stopped:
                        self.status = "stopped" if self.stopped else "escalated"
                        await self._notify(self.status, err_text)
                        return self.state()
                    self.status = "watching"
                    await self._sleep_or_stop(poll_seconds)
                    continue

                action = heal.get("action")
                summary = str(heal.get("summary") or "")[:300]
                session_id = heal.get("sessionId") if isinstance(heal.get("sessionId"), str) else None

                if action == "quota_wait":
                    self.attempt -= 1
                    quota_waits += 1
                    if quota_waits > 6:
                        self.status = "escalated"
                        self.last_summary = "Превышено ожидание квоты подписки для агента-доводчика"
                        await self._notify("escalated", self.last_summary, session_id)
                        return self.state()
                    self.status = "watching"
                    await self._sleep_or_stop(quota_backoff)
                    quota_backoff = min(quota_backoff * 2, 1800)
                    continue

                quota_waits = 0
                quota_backoff = 60
                self.last_summary = summary
                self.history.append({
                    "attempt": self.attempt,
                    "workflowId": self.active_workflow_id,
                    "action": action,
                    "summary": summary,
                    "nextWorkflowId": heal.get("nextWorkflowId"),
                    "sessionId": session_id,
                })

                if action == "done":
                    self.status = "completed"
                    await self._notify("completed", summary or "Доводчик довёл задачу до завершения", session_id)
                    return self.state()

                if action == "escalate":
                    self.status = "escalated"
                    await self._notify("escalated", summary or "Доводчик запросил участие владельца", session_id)
                    return self.state()

                next_wf = heal.get("nextWorkflowId")
                if action == "resume" and isinstance(next_wf, str) and next_wf:
                    self.active_workflow_id = next_wf
                    self.status = "watching"
                    await self._sleep_or_stop(min(poll_seconds, 5))
                    continue

                self.status = "escalated"
                self.last_summary = summary or "Неожиданный ответ агента-доводчика"
                await self._notify("escalated", self.last_summary, session_id)
                return self.state()

            # Неизвестный статус — короткая пауза и повторная проверка
            await self._sleep_or_stop(poll_seconds)
