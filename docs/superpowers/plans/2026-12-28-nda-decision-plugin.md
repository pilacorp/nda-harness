# NDA Decision Plugin for OpenCode 2

## Goal and baseline

Route each new NDA development task to the smallest safe SDD/TDD workflow. The T3 pilot used seven child sessions and three spec review rounds for a one-line whitespace fix. Its parent closed pending despite an independent verdict. Target zero child sessions and zero workflow documents for that fix, while retaining real Red and Green runs. This plan supersedes the V0/V1 exclusion of custom plugins only for this classifier.

Work in the existing opencode/ pack. Keep OpenViking upstream, Superpowers, OmniRoute coding models and native OpenCode agents. No extra model agent, scheduler, worktree manager, dashboard, memory client or task database. Do not modify DSH or active profiles.

## 1. Establish the OpenCode contract

- Inspect installed 2.5.1 plugin interfaces and the working official plugin. Prove the earliest supported hook that can supply workflow instructions to the primary NDA orchestrator before implementation. Verify how commands and plain T3 prompts arrive. Document the actual boundary and whether the model can disregard it.
- Cover /develop and new coding requests in nda-orchestrator, including the plain prompt fallback. Skip non-coding questions, /review, /verify, unrelated agents, child sessions, compaction and internal retries. Use a stable task or message identity to avoid duplicate calls. A new task in the same session must be classified again. If the host cannot reliably distinguish a new task, document the supported explicit entry point. Never classify a tool result or injected memory as a user request.
- Write failing tests for selection and routing before implementing. Keep the plugin small and use built-in APIs where possible.

## 2. Jev client and policy

Use the configured OmniRoute gateway. The validated endpoint is POST https://omniroute.ndachain.vn/v1/systemone with model openrouter/typesafe/jev-1.16. The Decision combo, chat completions and native OpenAI decisions endpoint failed the pilot. Make the model configurable. Normalize a gateway base with or without /v1. Use a host-supported credential mechanism or explicitly configured OMNIROUTE_API_KEY. Do not export credentials via CLI at runtime. No direct OpenRouter key. Keep secrets and endpoint selection outside untrusted project and prompt data. No redirects. Use HTTPS except explicit loopback test fixtures.

Send a single request with a short, sanitized user task and typed questions. No transcript, source files, tool outputs, personal memory or credentials. Skip remote inference on sensitive or unsuitable input. Do not log raw requests, responses or auth. Example request:

```json
{
  "model": "openrouter/typesafe/jev-1.16",
  "state": {"request": "Collapse whitespace in one existing label helper"},
  "questions": {
    "level": {
      "type": "choice",
      "instructions": "Choose the minimum safe engineering workflow.",
      "criteria": {
        "L1": "Localized, clear and directly testable, no sensitive changes",
        "L2": "Standard feature or coordinated changes in related components",
        "L3": "High risk, breaking contract, risky migration or cross-service change"
      }
    },
    "clarify": {
      "type": "choice",
      "instructions": "Is a material decision missing that cannot be resolved by inspection?",
      "criteria": {"yes": "Missing required intent or authority", "no": "Safe to proceed"}
    }
  }
}
```

Validate answers.level.choice and answers.clarify.choice plus finite confidence in [0,1]. Build instructions from local constants only. Never forward generated prose. Treat 0.80 confidence and 5 seconds total timeout as tunable pilot defaults. Observed median was 4.33 s and maximum 13.22 s across six samples. Abort slow requests, no retries. Missing credential, unavailable service, invalid answer, low level confidence or timeout falls back to L2 subject to the risk floor. Distinguish unavailable confidence from an actual score.

Apply local rules before and after classification. Authentication, authorization, payment, destructive migration and breaking public contract changes require L3 even if Jev says L1 or fails. Cover English and Vietnamese, including short requests that hide serious impact. Avoid upgrading harmless text fixes solely by keyword. When scope expands, require reassessment and allow promotion without repeating completed work. Clarification is an independent signal. Investigate locally first and ask only for consequential missing information. Never let a model lower a known risk floor or waive repository governance.

## 3. Make the selected workflow executable

Update the orchestrator, develop command, skills and role handoffs together. Remove unconditional instructions forcing every task through spec-author, developer and reviewer. Verify effective permissions for direct implementation. Preserve restrictions on independent reviewers.

| Level | Default autonomous workflow |
| --- | --- |
| L1 | Main writes inline intent, AC and short plan. Test first, minimal change, self-review, fresh targeted verification. No mandatory child, spec file or report file. |
| L2 | Main writes a short spec and checklist. Implement directly or delegate once. One independent code review, targeted and regression checks. |
| L3 | Detailed spec and plan, independent spec and code reviews. Parallel independent reads, isolated writers only when safe. Integrate and verify. |

For testable behavior changes require an observed failing assertion before implementation, Green with unchanged tests, then fresh verification. State limitations for non-testable changes. Strict approval rules remain independent of level. Autonomous review must use actual verdicts. Reconcile available child results before finalizing. On an unavailable reviewer, retry once then disclose degraded review and remaining risks. No invented PASS. A known critical or major issue cannot be ignored. Do not claim host enforcement of timing or verdicts if only instructions are available.

## 4. Installation and acceptance

- Integrate with preview, isolated setup, diagnosis, upgrade and safe removal. Preserve unrelated settings, OmniRoute aliases, OpenViking and user edits. Document explicit enable/disable and rollback for a previously installed pack. Do not require a fresh developer profile. Update the old no-custom-plugin test narrowly to allow this plugin while continuing to forbid duplicate OpenViking adapters.
- Use a deterministic local fake endpoint to inspect payload, Bearer auth, latency, call count, duplicate hooks, session isolation, malformed responses, 401/429/500, redirects and timeout. Verify missing-key behavior and no secrets in logs. Use synthetic credentials only.
- Run the installed OpenCode CLI in an isolated home. Verify actual plugin loading and effective workflow injection, ideally with a loopback model fixture. Distinguish host integration from unit tests, prompt assertions and live behavior. Rerun existing pack tests and the example from a clean copy.
- Cover the six pilot cases. Whitespace fixes in English and Vietnamese select L1, API pagination L2, cross-service payment migration and one-line privilege expansion L3. Vague login failure requires investigation and possible clarification. Include strict L1 and escalation from local fix to a shared auth component.
- Record actual commands and outcomes, remaining gaps and a T3 pilot checklist in the pack docs. Measure duration, classifier calls, subagent count, artifacts, Red/Green evidence and verdict provenance. Live rollout is separate. Never mark a scenario passed from a prompt alone.
