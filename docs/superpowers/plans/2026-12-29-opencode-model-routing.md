# OpenCode model routing from NDA workflow decisions

## Goal and scope

Implement request-level model selection in the existing OpenCode v2 nda-decision plugin. T3 and Orca users keep nda-orchestrator and omniroute/implement selected. The plugin uses the same final decision for the primary model and workflow text. Keep the selected session model, role-specific child models, provider credentials and gateway configuration intact. No DSH changes, deployment, local profile edits, new gateway combo or second classifier.

## Contract

Use an explicit opt-in (NDA_MODEL_ROUTING=1 in the server environment or plugin option modelRouting: true). An explicit environment value of 0 disables routing even when the plugin option is set. NDA_DECISION_ENABLED=0 or plugin enabled: false disables both classification and routing. Keep write protection independent. Default off preserves existing installations, direct Go profiles and endpoints with different aliases.

| Final level | Request model ID within omniroute | Example |
| --- | --- | --- |
| L1 | ask | Small typo |
| L2 | implement | Pagination or low-confidence fallback |
| L3 | plan | Authentication change even if Jev returns L1 |

Only route kind primary for the root nda-orchestrator when the original selection is omniroute/implement. Treat other explicit models as manual choices. Never rewrite a provider, global default, session selection, child request, title, compaction or generate call. Skip paused tasks, missing or invalid decisions and ambiguous identity. Preserve the original selection if the hook is unsupported or resolution fails. Verify the three aliases during setup. If the SDK provides an inexpensive local check for availability use it, otherwise document that a missing alias can cause a provider error. No extra remote discovery per request, retries or silent replay. Avoid forwarding unsupported model-specific variants on a switch.

## Implementation sequence

1. Inspect opencode/plugins/nda-decision/index.mjs, lib/{select,policy,jev,workflow}.mjs, tests, pack installer and OpenCode 2.5.1 @opencode/plugin promise/session.d.ts. Write failing hook tests with a fake host before implementation. The experimental.model.resolve hook receives sessionID, agent, kind and mutable model with providerID and id. Confirm the live shape. No model mutation in context.
2. Factor a small pure routing policy and a shared decision reader. Reuse the current prompt admission, inflight promise and final decide() output including risk floor, promotion, held level, fallback, strict and /develop reset. Prompt admission must not await network. Resolve and context may both await one bounded classification. Never classify in resolve. Keep context injection idempotent. Preserve valid continuation and storage behavior while preventing stale routing after pause, superseding prompt, rejection or reset. Recheck current state after awaits. Do not share decisions across sessions.
3. Register the optional resolve hook defensively. Keep existing hooks functional if an older host rejects registration. Dispose registrations and avoid applying pending results after teardown. Avoid work on unrelated requests. Preserve request fields where compatible. If adding a module, include it in every packaging path and update file manifests/tests. Avoid logging prompts, credentials, headers or full request bodies.
4. Verify positive paths with synthetic Jev responses and delayed classification. Assert the initial primary request uses the final level, the workflow agrees, tools and follow-up requests reuse it, and exactly one classifier call occurs per eligible prompt. Verify simultaneous sessions, late results, storage failure, timeout, low confidence, risk escalation, pause/resume, /develop reset, opt-out, manual model, other providers, child roles, auxiliary calls, unsupported hooks and guard behavior. Include a same-session change of level. Keep fixtures deterministic.
5. Run the installed OpenCode 2.5.1 CLI in disposable HOME/XDG directories with --standalone, a local loopback OmniRoute-compatible catalog (ask, implement, plan), fake /v1/systemone and chat completions, synthetic credentials only. Use the actual plugin, nda-orchestrator and explicit --model omniroute/implement. Verify the HTTP model and workflow for L1/L2/L3, isolate title requests, and show disabled mode preserves implement. Prefer a repeatable opt-in smoke script or test. No live Railway requests or personal credentials. Record limitations if blocked.
6. Update opencode/docs/decision-plugin.md, relevant README and INSTALLATION.md with enablement for the OpenCode server, restart, exact selection, manual bypass, fallback and rollback. Distinguish OmniRoute aliases from direct Go subscription models. Record actual test evidence and experimental API version. Do not claim T3 or Orca UI verification from CLI tests.

## Completion criteria

Run node --test opencode/tests/*.test.mjs, python3 -m unittest opencode.tests.test_pack and git diff --check from nda-harness. Report changed files, results for each probe, unresolved risks and any deviations. Leave all changes uncommitted on dev. Rollback by disabling NDA_MODEL_ROUTING and restarting OpenCode, leaving classification and guards operational.
