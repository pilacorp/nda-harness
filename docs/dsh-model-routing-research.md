# DSH dynamic model routing feasibility

Research date 2026-12-29. Tested DSH 0.4.0-rc.1 in a disposable web profile
using NDA Lite. This is a design note. The shipped DSH plugin has no automatic
model selection yet.

## Decision

Route at a task boundary. DSH snapshots a model for each step and persists
selection in the session. Keep the route stable for tool continuations and
restore the user's choice when the agent becomes idle. Make this opt-in for
the root NDA orchestrator with an explicit OmniRoute source selection
(`implement` initially). Preserve specialist and manual selections.

## Runtime evidence

The relevant sources in the pinned @deepseek-ai packages are
`dsh-agent-loop/lib/index.js` (send, runMaintenance, wakeDriver, preStep,
prepareRequest), `dsh-agent/lib/types/runtime-types.d.ts`,
`dsh-agent/lib/index.js` (AgentModel and modelSelectionProjectionDefinition)
and `dsh-compaction-basic/lib/index.js` (model switch pressure checks).

1. send inserts the message synchronously before calling wakeDriver. The
   inbox/inserted event is an emit. Returning a Promise alone cannot delay it.
2. A synchronous call to agent.runMaintenance from this listener reserves
   an idle agent. Driver wakeup waits for the task to settle. Public status
   remains idle during maintenance, so a second reservation can throw.
3. Claim emits agent/inbox/claimed synchronously before model.current().
   A ready selection can be applied there using agent.model.select().
4. Assembly and agent/pre-step already see the selected model. The deprecated
   agent/request rejects a different provider, model or reasoning effort.
   Rewriting transport payloads would bypass model capability and context checks.
5. Model selection survives a turn in session history. Restoring the baseline
   affects subsequent requests and does not erase prior selection events.

## Proof of concept

Used temporary copies of the [host driver](../dsh/tests/helpers/driver.mjs)
and the [DSH plugin](../dsh/index.mjs), a real DSH agent loop, a scripted LLM
adapter with context.contextWindow = 128000, and loopback Jev delayed 190 ms.
The prototype reserved maintenance on insertion, cached the result of
router.beforeModel by message ID, selected synchronously on claim and injected
the cached text at pre-step. Each row describes observed adapter requests.

| Probe | Observed result |
| --- | --- |
| L1 typo then a glob tool continuation | ask, ask |
| L2 pagination in the same session | implement |
| Payment authentication with simulated Jev L1 | plan, workflow L3 |
| Fresh /develop typo after L3 | ask, workflow L1 |
| Four prompts above | Four classifier calls for five model requests |
| Separate /develop command through DSH command service | ask on first request |
| Classifier deadline 60 ms | implement, workflow L2 |
| Missing target context metadata | Switch failed during compaction |
| Queued payment change while L1 ran, idle-only prototype | Incorrect ask with workflow L3 |
| Same queue with synchronous local risk floor on claim | plan with workflow L3 |
| Restore initial model on idle | Initial fixture selection after each of four prompts |

The queue experiment verified one locally detectable risk, not all late
classifier results. Restoration was tested without concurrent manual changes.
No live Railway, Desktop UI, real provider, or OpenViking integration was tested.

## Production design

- Split [routing](../dsh/lib/routing.mjs) into speculative classification,
  synchronous policy commit at claim, and one-time instruction delivery.
  Do not call beforeModel early in production. It consumes the injection
  marker. Do not advance session risk state for an unclaimed message.
- On inserted, gate real root text prompts, sanitize, skip sensitive input
  and start at most one bounded classification per session/message ID.
  Call runMaintenance synchronously before the first await when eligible.
  Catch reservation conflicts and coalesce work. Exclude memory, attachments
  requiring unverified modalities, synthetic input and child sessions.
- On claimed, consume a ready result synchronously. If busy or queued and
  still pending, use the existing decide() fallback with the local risk floor
  and previous level, respecting /develop reset. Cancel or ignore late results.
  Freeze one decision for both model and instructions. A late L3 that only
  Jev can detect is a limitation of this fallback. For guaranteed remote
  classification require an awaited submission path such as a dedicated
  command before followup. Never reject and silently replay user input.
- For combined steering and follow-up claims, do not let a lower-risk message
  downgrade a higher one in the same step. Keep ordinary tool steps on the
  current route. Explicitly handle /review, /verify and paused tasks so they
  cannot inherit an unrelated route. Route L1 to ask, L2 to implement and
  L3 to plan. Preserve the workflow on catalog failure.
- Validate provider, aliases, actual context capacities, reasoning options and
  input modalities before selection. Check the baseline too. Skip unsupported
  switches. Never fabricate a context window or silently replay failed writes.
- Record baseline and plugin-owned selection per agent. Restore only if the
  user has not changed selection in the meantime. Track ownership across
  pending input, cancellation, disposal and resume. Avoid a new selection on
  each tool step. Clear speculative state on discard, timeout and unload.
- Keep the switch disabled by default. Log only route, reason, latency and
  anonymous correlation IDs. Verify the runtime ordering on every DSH upgrade.

## Release gates

Add reproducible host tests for the matrix above, queued low-risk prompts
with a late high Jev score, multiple steer messages, cancellation, disposal,
manual overrides, resume, compaction failure, missing aliases, unsupported
effort, isolated sessions, child models, recall and one classifier call per
eligible message. Then verify actual outbound model IDs through the pi-ai
adapter in an isolated profile before testing Desktop. Check both the model
provider URL and classifier URL independently. No gateway-side auto combo
or Desktop configuration change is required for the prototype.
