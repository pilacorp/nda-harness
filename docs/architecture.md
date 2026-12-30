# NDA Harness architecture

The [pack](../opencode/README.md) runs in OpenCode 2. T3 Code can launch or connect to
the OpenCode server. T3 owns top-level threads and worktrees. OpenCode owns the
orchestrator, child sessions, tools and model calls.

## From prompt to verification

1. A developer submits a coding request to `nda-orchestrator`. The local
   [decision plugin](../opencode/docs/decision-plugin.md) starts classification on
   prompt admission. It skips reviews, verification requests and child sessions.
2. The classifier sends a short sanitized request to OmniRoute at `/v1/systemone`
   when eligible. Sensitive input stays out of that request. A timeout, missing
   credential or unreliable result falls back to L2. Local risk rules raise
   authentication, authorization, payment, destructive migrations and breaking
   contract changes to L3.
3. The context hook injects workflow instructions before the orchestrator calls the
   coding model. The [development skill](../opencode/skills/nda-develop/SKILL.md)
   defines the spec, implementation and independent review steps for each level.
   Strict mode retains approval steps regardless of level.
4. The [verification skill](../opencode/skills/nda-verify/SKILL.md) maps acceptance
   criteria to fresh evidence. L1 can keep evidence in the session. L2 and L3 use the
   [task report](../opencode/templates/task-report.md).

## Enforcement boundaries

Workflow instructions guide the model. CI remains authoritative for mandatory checks.
Reviewers and explorers have read-only roles. Concurrent writers need separate
worktrees and disjoint scopes.

The [numbered-write guard](../opencode/docs/numbered-write-guard.md) uses tool hooks
to prevent copied display headers and line numbers from reaching source files. It
checks complete reads against the current file and rejects contaminated writes or
edits. Disabling classification alone leaves the guard active.

## Models and memory

The [pack configuration](../opencode/templates/opencode.jsonc) maps main, small and
specialist aliases to gateway model IDs. The live OmniRoute v2 plugin profile uses a
different registration mechanism. Choose [one configuration](railway-staging.md#choose-one-omniroute-configuration)
per profile. Both send coding prompts and relevant source context to OmniRoute.

The official OpenViking plugin handles recall and capture. The
[memory defaults](../INSTALLATION.md#memory-defaults) capture user prompts in
OpenCode 2 and both prompts and replies in DSH. Child sessions can also be captured. Agent tool
permissions alone cannot disable lifecycle capture. Keep credentials outside Git and
use a personal user key. See [memory controls](../opencode/README.md#memory) before
sending sensitive content. Coding can continue if OpenViking is unavailable.

## DeepSeek Harness adapter

The [DSH plugin](../dsh/README.md) is a Cordis bundle. `dsh/scripts/build.mjs` copies
the decision modules and workflow assets from `opencode/` into a self-contained
archive, so the OpenCode pack remains the single source and still works on its own.

- `dsh/lib/routing.mjs` maps DSH user messages onto the shared classifier and
  injects the chosen workflow once through `agent/pre-step`.
- `dsh/lib/workflow.mjs` maps the lead session to `nda-orchestrator` and starts
  child roles through the `nda_delegate` tool. A DSH tool guard enforces each
  role's tool limits.
- `dsh/lib/tools.mjs` applies the numbered-write guard to DSH file tools.

The adapter leaves the coding model unchanged and adds no memory client.

## Deployment and rollback

[Railway staging](railway-staging.md) hosts OmniRoute and OpenViking over HTTPS and
keeps Redis private. Its data is a point-in-time copy. Restoring a client profile
does not move or erase remote writes. See [pack installation](../opencode/README.md#setup-diagnose-remove) for
isolated setup and [rollback](railway-staging.md#rollback) for endpoint changes.
