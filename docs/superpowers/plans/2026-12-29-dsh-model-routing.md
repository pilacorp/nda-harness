# Dynamic model routing for NDA Harness on DSH

## Scope and evidence

Implement in the DSH Cordis bundle on dev. Read [the feasibility study](../../dsh-model-routing-research.md)
and the pinned 0.4.0-rc.1 host code before editing. The study is an observed
prototype, including a reproducible busy-agent failure. This plan supersedes
its temporary technique of consuming beforeModel during insertion.

A user with the feature enabled selects omniroute/implement once. On each
eligible task the first provider request and subsequent tool continuations
use the route associated with the final NDA workflow level. DSH records
session selections. Restore the previous choice when ownership ends.
Preserve existing behavior for installations with routing off.

No changes to OpenCode, Railway, user profiles, credentials, installed DSH,
vendor files or the pinned runtime. No changes to specialist model policy.
Use temporary homes and synthetic data. Do not send real inference requests.

## 1. Define the contract and write failing tests

Start with dsh/tests/routing.test.mjs, dsh/tests/host.test.mjs and
dsh/tests/helpers/driver.mjs. Add focused files if useful. Confirm the old
plugin fails the first-request alias assertion with delayed Jev. Test the
installed archive in a disposable profile, not just standalone functions.

- Default off. Support Cordis modelRouting: true and NDA_MODEL_ROUTING=1.
  Explicit 0 wins. Read the flag only through the existing trusted process
  and user-env snapshot. Classification off disables routing. Numbered-write
  protection, role permissions and delegated child isolation remain independent.
- Default provider omniroute and source alias implement. Map L1 to ask, L2
  to implement, L3 to plan. Support optional routes with L1, L2, L3 model
  IDs under the same provider. Validate values, reject unknown level keys and
  preserve defaults for missing levels. No URLs or provider changes.
- Only route eligible root nda-orchestrator tasks under configured presets
  (standard, cordis, and nda-lite when explicitly enabled). Never replace
  manually selected models, including cursor/grok-4.7-medium. Do not hijack
  a child, title, compaction, auxiliary request or unrelated agent.
- Preserve command aliases and the existing /develop reset, held floor,
  strict, clarification and risk rules. Exclude tool output, synthetic
  context, OpenViking recall, review, verify and noncoding messages.
  Never send secrets or attachments to Jev. Skip model changes for unsupported
  modalities. Preserve the user's own classification choice.

## 2. Separate speculative work from committed policy

Refactor dsh/lib/routing.mjs and reuse the shared NDA core. Keep the existing
classification-only path when routing is disabled. Avoid two independent
classifiers for the same message.

1. On agent/inbox/inserted, normalize and gate input. Index bounded pending
   work by agent/session and message ID. Store an immutable classification
   result or failure without mutating the committed level or injection marker.
   Use existing deadlines and abort propagation. Avoid retaining prompt bodies
   after the task. No network lookup per token or tool step.
2. For idle agents reserve agent.runMaintenance synchronously inside the
   insertion callback, before the first await. Wait for the bounded result
   and any required local model metadata. Do not use a returned listener
   Promise as a barrier. Maintenance also reports idle. Handle conflicts,
   missing APIs, rejection and cancellation without losing the prompt.
3. For an already busy agent start at most one prefetch for an eligible queued
   task. Never let a future task affect the running step. At claim consume a
   ready result synchronously. If pending, use decide() with unavailable
   classification, local risk floor and previous level, then invalidate that
   pending result. Do likewise for timeout and missing credentials. Do not
   wait for late Jev during pre-step or replace the committed verdict later.
   Record a safe reason for the fallback. A risk only detectable by remote
   inference may fall back to L2. Document this tradeoff.
4. On agent/inbox/claimed, commit in actual consumption order. Keep one
   decision for both selection and workflow. Fold same-step steering and
   ordinary inputs conservatively. A later lower score must not downgrade
   a higher risk in the same batch. Distinguish a new turn from a tool
   continuation. Discarded or cancelled queued prompts must not elevate
   later tasks. Account for restored messages without an insertion event.
5. Keep agent/pre-step for NDA workflow injection once per final decision.
   Do not inject or consume it early. Preserve downstream rejection and avoid
   duplicate injection on retries. No synthetic replay, prompt duplication,
   modification of read-only selection objects or transport rewriting.

## 3. Manage selections and lifecycle

Implement a small testable coordinator in dsh/lib if needed. Register it
from dsh/index.mjs. Include every new runtime file in dsh/scripts/build.mjs
and package checks. Use supported agent, LLM and Cordis APIs.

- DSH captures model.current() immediately after synchronous claim listeners.
  Call agent.model.select() before that snapshot. agent/request is deprecated
  and rejects model changes. Preserve provider and avoid unnecessary selections.
- Validate target and baseline using the actual adapter capabilities and
  advertised aliases. Verify positive context.contextWindow, reasoning
  compatibility and input support. Never invent metadata. If unavailable,
  preserve a safe selection and inject the correct workflow. Do not silently
  reuse the preceding task's ask alias for a new high-risk task. Do not
  forward a previous model's incompatible reasoning effort.
- Track baseline (including effort), last owned selection and pending work per
  agent. Keep a tool chain on its task's route. For another queued turn before
  idle, compare against the owned route, not just the original implement.
  Restore baseline on unrelated turns and idle only while the plugin still
  owns the current selection. A user change during Jev, generation or cleanup
  takes priority. Do not repeatedly override manual changes.
- Bound and release state on discard, cancellation, session disposal, preset
  change and plugin unload. Prevent late results from changing a new session.
  A resumed session with unknown ownership must respect its recorded selection.
  Handle model-switch compaction errors visibly and safely without retrying
  writes. Never disable DSH's context pressure checks.
- Debug events may include level, alias, elapsed time and reason only.
  No keys, prompts, headers, tool bodies, memory or user identifiers.

## 4. Verification matrix

Use the actual pinned DSH loop and a scripted adapter with explicit context
metadata, a loopback Jev and controllable barriers. Observe the adapter's
provider/model and the injected workflow together. Inspect selection after
idle, classifier call count and error events. Use deterministic synchronization
for races. Keep a negative fixture for missing capacities.

| Input or condition | Required observation |
| --- | --- |
| Delayed L1, glob, tool continuation | First and second calls ask, one Jev request, one injection |
| L2 pagination, L3 auth scored L1, /develop typo in same session | implement, plan, ask in order, original baseline restored |
| Jev low confidence, timeout, unavailable | L2 implement unless elevated by risk |
| L3 payment queued during L1 | plan on queued turn, active L1 unaffected |
| Late remote-only L3 with low local risk | deterministic fallback, no later mutation or duplicate call |
| Combined steering, multiple sessions, pending cancellation | no downgrade in batch, no cross-session or cancelled state |
| Review, verify, noncoding, child, recall, manual selection | no accidental model switch or sensitive classifier input |
| Explicit override while pending or running | user choice survives idle and disposal |
| Missing model, context, unsupported effort, provider error | safe fallback or explicit host error, no replay |
| Default off, trusted opt-out, disabled classification | old workflow and guard behavior retained |
| NDA Lite parallel explorers | both starts before first end, no child rerouting |

Exercise standard and NDA Lite, plain prompts and real /develop command.
Where feasible add a loopback pi-ai HTTP probe to verify the serialized model
and isolate background calls. Label scripted, loopback and untested cases
separately. Keep real Railway and Desktop verification for a separately
authorized deployment.

## 5. Documentation and delivery

Update dsh/README.md, dsh/VERIFICATION.md and relevant DSH sections in
INSTALLATION.md. Show opt-in YAML, trusted environment precedence, model
catalog prerequisites, manual bypass, fallback, queue limitations, logs and
rollback. Distinguish classifier endpoint from model provider endpoint.
Do not promise active Desktop installation or automatic provider changes.

Run from nda-harness and report exit status, counts, skips and residual risks.

```bash
node dsh/scripts/build.mjs
node --test dsh/tests/*.test.mjs
node --test opencode/tests/*.test.mjs
python3 -m unittest opencode.tests.test_pack
git diff --check
git status --short
```

Leave changes uncommitted. List files, decisions, proof per scenario,
limitations and any deviations. Preserve existing research and plan files.
