# NDA decision plugin

Local OpenCode 2.5.1 plugin `nda-decision`. It routes a new NDA coding task to L1, L2, or L3 before implementation. When request-level model routing is opted in, the same final decision also selects the primary OmniRoute alias for that request. It is the only custom plugin in this pack. The same plugin also runs the numbered-write guard in `docs/numbered-write-guard.md`. OpenViking stays on the official plugin. There is no extra model agent, scheduler, worktree manager, dashboard, memory client, or task database.

## Host boundary

Inspected OpenCode `v2.5.1` plugin types and the official `@openviking/opencode-plugin@2026.12.25`.

- Earliest useful hook: `session.hook("prompt")`. It starts classification asynchronously at user-prompt admission, including commands that submit through `session.prompt`. Waiting for the network at this stage caused T3 provider startup interruptions during live testing. Synthetic messages, shell messages, compaction, and move controls do not run it.
- Workflow injection: `session.hook("context")` waits for the in-flight decision immediately before the model call and can append local instruction text to `event.system`. Context leaves the request model unchanged.
- Request model selection: OpenCode `v2.5.1` exposes experimental `session.hook("experimental.model.resolve")`. The live event contains `sessionID`, `agent`, `kind` (`primary`, `title`, `compaction`, `generate`) and a mutable `model` with `providerID`, `id`, and optional `variant`. The hook runs before the request is built. Replacing `event.model` changes the HTTP model for that request. In-place mutation of `model.id` left the HTTP model unchanged. The session picker selection stays unchanged.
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

## Request model routing

Default off. Existing installations, the pack aliases `main` / `small` / `specialist`, and direct Go profiles keep their selected model.

Opt in with `NDA_MODEL_ROUTING=1` in the OpenCode server environment, or plugin options `{ "modelRouting": true }`. An explicit `NDA_MODEL_ROUTING=0` disables routing even when the plugin option is set. `NDA_DECISION_ENABLED=0` or `{ "enabled": false }` disables classification and routing together. Restart OpenCode after changing the server environment. T3 and Orca inherit that process environment.

Keep `nda-orchestrator` and `omniroute/implement` selected. For an eligible root primary request, the plugin maps the same final decision used for workflow text:

| Final level | Request model |
| --- | --- |
| L1 | `omniroute/ask` |
| L2 | `omniroute/implement` |
| L3 | `omniroute/plan` |

These OmniRoute combo aliases are distinct from direct OpenCode Go subscription models such as `opencode-go/...`, and from the pack provider aliases `omniroute/main`, `omniroute/small`, and `omniroute/specialist`. Routing leaves the provider, global default, session selection, child request, title, compaction, and generate call unchanged. Any other explicit model is treated as a manual choice. Paused review or verify turns, missing or invalid decisions, and ambiguous session identity keep the original selection. A local `model.transform` catalog check skips a switch when `ask` or `plan` is absent. If that check is unavailable, a missing alias can surface as a provider error. Each request uses the already loaded catalog. A switch drops the previous model `variant`.

Classification still starts on prompt admission and returns immediately. Resolve and context may both wait for that one in-flight result. Resolve reads the stored decision.

Rollback for routing alone: unset `NDA_MODEL_ROUTING` or set it to `0`, then restart OpenCode. Classification and the numbered-write guard stay available.

## Risk floor

Authentication, authorization, payment, destructive migration, and breaking public-contract changes require L3 even if Jev says L1 or fails. English and Vietnamese are covered. Harmless text or whitespace fixes are not upgraded by a nearby keyword alone. Scope expansion can promote. A model cannot lower a known floor.

## Enable, disable, rollback

- Enable: apply the pack into an isolated home. The plugin is staged at `nda/plugins/nda-decision` and listed in `plugins`.
- Enable request routing: set `NDA_MODEL_ROUTING=1` in the OpenCode server environment, keep `nda-orchestrator` and `omniroute/implement` selected, then restart OpenCode.
- Disable routing without removal: `NDA_MODEL_ROUTING=0`, then restart OpenCode. Classification and the numbered-write guard stay active.
- Disable without removal: `NDA_DECISION_ENABLED=0`, or plugin options `{ "enabled": false }`, then restart OpenCode. Classification and routing stop. The numbered-write guard stays active unless the plugin itself is unloaded.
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

On 2026-12-29, OpenCode `v2.5.1` isolated CLI probes used disposable `HOME` / XDG directories, `--standalone`, the local `@omniroute/opencode-plugin-v2` package, a loopback catalog of `ask` / `implement` / `plan`, fake `/v1/systemone` and chat completions, and synthetic credentials only. With `NDA_MODEL_ROUTING=1`, `nda-orchestrator`, and `--model omniroute/implement`:

- L1 whitespace request: primary HTTP model `ask`, workflow L1, one classifier call
- L2 pagination request: primary HTTP model `implement`, workflow L2
- L3 authentication request: primary HTTP model `plan`, workflow L3, even though the fake classifier returned L1
- Title requests stayed on `ask` and did not receive the workflow block
- `NDA_MODEL_ROUTING=0` kept the primary HTTP model on `implement` while still injecting L1 workflow text

T3 and Orca model pickers, live OmniRoute, and live Jev remain unverified by these CLI checks. Limited earlier live checks did run: one standalone classification returned L1 in 4793 ms, and one live T3 pass per workflow completed on a single behavior change (see `../VERIFICATION.md`). General model obedience, prompt arrival for every command shape, and gateway-failure handling stay open on the live checklist, and a prompt assertion is still not a passed scenario.
