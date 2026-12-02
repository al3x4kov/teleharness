// FEAT-22.2: Оценка taint-режима для внешних триггеров (GitHub issues/PR/comments/CI).
import { scanTriggerPayload } from "./skill-mcp-scanner.js";

const EXTERNAL_SOURCES = new Set(["github", "webhook", "external"]);

/**
 * Определяет, должен ли запуск получить пометку tainted.
 * При policyEnabled=true любые внешние события (github/webhook/external) считаются tainted;
 * дополнительно сканируются title/body/comment/ciLog на prompt injection / скрытый Unicode.
 */
export function evaluateTriggerTaint(ev = {}, trigger = {}, { enabled = true, source = "github" } = {}) {
  if (!enabled) {
    return { tainted: false, taintReason: null, taintFindings: [] };
  }
  const src = String(source || "github").toLowerCase();
  const scan = scanTriggerPayload({
    title: ev?.title || "",
    body: ev?.body || "",
    comment: ev?.comment || (ev?.kind === "comment_command" ? ev?.body || "" : ""),
    ciLog: ev?.ciLog || ev?.ci_log || "",
  });

  if (!EXTERNAL_SOURCES.has(src)) {
    // Для внутренних запусков taint выставляется только при явной критической/высокой инъекции.
    if (scan.riskLevel === "critical" || scan.riskLevel === "high") {
      return {
        tainted: true,
        taintReason: "prompt_injection_detected",
        taintFindings: scan.findings.slice(0, 10),
      };
    }
    return { tainted: false, taintReason: null, taintFindings: [] };
  }

  const hasDanger = scan.riskLevel === "critical" || scan.riskLevel === "high";
  const taintReason = hasDanger
    ? "external_trigger_prompt_injection"
    : `external_${src}_trigger`;

  return {
    tainted: true,
    taintReason,
    taintFindings: scan.findings.slice(0, 10),
  };
}
