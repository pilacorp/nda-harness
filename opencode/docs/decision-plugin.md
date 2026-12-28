# NDA decision plugin

Local OpenCode 2.5.1 plugin `nda-decision`. It routes a new NDA coding task to L1, L2, or L3 before implementation. It is the only custom plugin in this pack. The same plugin also runs the numbered-write guard in `docs/numbered-write-guard.md`. OpenViking stays on the official plugin. There is no extra model agent, scheduler, worktree manager, dashboard, memory client, or task database.

## Host boundary

Inspected OpenCode `v2.5.1` plugin types and the official `@openviking/opencode-plugin@2026.12.25`.

- Earliest useful hook: `session.hook("prompt")`. It starts classification asynchronously at user-prompt admission, including commands that submit through `session.prompt`. Waiting for the network at this stage caused T3 provider startup interruptions during live testing. Synthetic messages, shell messages, compaction, and move controls do not run it.
- Workflow injection: `session.hook("context")` waits for the in-flight decision immediately before the model call and can append local instruction text to `event.system`.
- `/develop` and plain T3 prompts both arrive as prompt text. The plugin accepts `/develop …`, `Load skill nda-develop. Develop: …`, and a plain coding request.
- The model can disregard injected instructions. Timing, verdicts, and TDD are not host-enforced.
- Child sessions are skipped through `session.get().parentID`. A new `messageID` in the same session is classified again. Duplicate prompt retries with the same message ID are not classified twice.

Start a separate task with `/develop` or the documented skill prompt to reset the previous complexity floor. Plain follow-ups conservatively keep the higher level during the same session. Only routing metadata is saved by this plugin.

Supported explicit entry points: `/develop`, the develop command fallback prompt, and a plain coding request to `nda-orchestrator`.

Skipped: non-coding questions, `/review`, `/verify`, unrelated agents, child sessions, compaction, tool results, and injected memory.

## Classifier

Configured OmniRoute gateway, `POST {base}/v1/systemone`, default model `openrouter/typesafe/jev-1.16`. Bases with or without `/v1` are normalized. An explicit `OMNIROUTE_API_KEY` takes precedence. Otherwise the plugin can resolve the active OpenCode OmniRoute connection using only the HTTPS endpoint of the personal OmniRoute v2 plugin configuration in `~/.config/opencode/opencode.json`. No OpenRouter key. No credential export through the CLI. HTTPS only, except loopback fixtures with `NDA_DECISION_ALLOW_LOOPBACK=1`. Redirects are rejected. The default timeout is 20 seconds (`NDA_DECISION_TIMEOUT_MS=20000`). No retries. For the staging gateway, see [Decision plugin precedence](../../docs/railway-staging.md#decision-plugin-precedence).

The request contains a short sanitized task and typed `level` / `clarify` questions. No transcript, source files, tool output, personal memory, or credentials. Sensitive input skips remote inference. Logs omit raw requests, responses, and auth.

Missing credential, unavailable service, invalid answer, confidence below 0.80, or timeout falls back to L2, then the local risk floor. Unavailable confidence is distinct from a numeric score.

## Risk floor

Authentication, authorization, payment, destructive migration, and breaking public-contract changes require L3 even if Jev says L1 or fails. English and Vietnamese are covered. Harmless text or whitespace fixes are not upgraded by a nearby keyword alone. Scope expansion can promote. A model cannot lower a known floor.

## Enable, disable, rollback

- Enable: apply the pack into an isolated home. The plugin is staged at `nda/plugins/nda-decision` and listed in `plugins`.
- Disable without removal: `NDA_DECISION_ENABLED=0`, or plugin options `{ "enabled": false }`, then restart OpenCode. Classification stops. The numbered-write guard stays active unless the plugin itself is unloaded.
- Previously installed pack: `remove.sh --apply` on the same isolated home and project, then `setup.sh --apply`. Repeated setup refuses to overwrite a staged tree.
- Rollback restores original configuration and removes staged plugin files. Unrelated plugins, OmniRoute aliases, OpenViking, and user edits are preserved. Active profiles are refused.

## T3 pilot checklist

Record duration, classifier calls, subagent count, artifacts, Red/Green evidence, and verdict provenance. Live rollout is separate. Never mark a scenario passed from a prompt alone.

| Case | Request | Expected |
| --- | --- | --- |
| P-01 | Collapse whitespace in one existing label helper | L1, zero mandatory children |
| P-02 | Thu gọn khoảng trắng trong helper nhãn hiện có | L1 |
| P-03 | Add pagination to the public list API | L2 |
| P-04 | Migrate payment capture across billing and ledger services | L3 |
| P-05 | Grant the support role access to refund endpoints | L3 |
| P-06 | login failed | Investigate locally, clarify only if needed |
| P-07 | Strict L1 whitespace fix | L1 workflow plus explicit approvals |
| P-08 | Local fix that expands into shared authentication | Promote to L3 without repeating completed work |

## Verification limits

Unit tests use a loopback fake System One endpoint. Isolated CLI checks prove plugin staging, hook registration, one classifier call, and L1 instruction injection into the orchestrator model request.

Limited live checks did run: one standalone classification returned L1 in 4793 ms, and one live T3 pass per workflow completed on a single behavior change (see `../VERIFICATION.md`). They do not establish general model obedience, prompt arrival for every command shape, or gateway-failure handling. Those stay open on the live checklist, and a prompt assertion is still not a passed scenario.
