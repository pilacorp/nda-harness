const L1 = `NDA workflow L1.
Write inline intent, acceptance criteria, and a short plan in this session.
For testable behavior, observe a failing assertion before the change, then make it pass with unchanged tests, then run a fresh targeted verification.
Implement the minimal change yourself. Self-review. No mandatory child session, spec file, or report file.
These are instructions, not host enforcement.`;

const L2 = `NDA workflow L2.
Write a short spec and checklist with stable AC IDs.
Implement directly or delegate once to nda-developer.
Run one independent code review with nda-reviewer using intent, spec, diff, and test results only.
For testable behavior, observe a failing assertion before the change, then Green with unchanged tests, then targeted and regression checks.
These are instructions, not host enforcement.`;

const L3 = `NDA workflow L3.
Write a detailed spec and plan. Require independent spec and code reviews.
Use parallel independent reads. Isolate writers only when scopes are disjoint and T3 worktrees exist; otherwise write sequentially.
For testable behavior, observe a failing assertion before the change, then Green with unchanged tests, then integrate and verify.
These are instructions, not host enforcement.`;

const STRICT = `Strict mode is independent of level. Keep explicit approvals and independent review.`;

const INVESTIGATE = `Investigate locally first. Ask only for consequential missing information.`;

const CLARIFY = `A material decision may be missing. Inspect the repository before asking.`;

const GOVERNANCE = `Never invent a PASS. A known critical or major issue cannot be ignored.
If a reviewer is unavailable, retry once, then disclose degraded review and remaining risks.
Reconcile available child results before finalizing.
A model cannot lower a known risk floor or waive repository governance.
If scope expands, reassess and allow promotion without repeating completed work.
Do not claim host enforcement of timing or verdicts.`;

export function workflowInstructions(decision = {}) {
  const level = decision.level === "L3" ? L3 : decision.level === "L2" ? L2 : L1;
  const parts = [level];
  if (decision.source === "jev" && Number.isFinite(decision.confidence)) {
    parts.push(`NDA classifier: jev, confidence=${decision.confidence}, durationMs=${Number(decision.durationMs) || 0}.`);
  } else if (decision.source === "fallback") {
    parts.push("NDA classifier: fallback.");
  }
  if (decision.investigate) parts.push(INVESTIGATE);
  if (decision.clarify) parts.push(CLARIFY);
  if (decision.strict) parts.push(STRICT);
  parts.push(GOVERNANCE);
  parts.push(
    "The model may disregard these instructions; they are advisory workflow routing, not a sandbox.",
  );
  return parts.join("\n");
}
