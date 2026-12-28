# Workflow

NDA Harness uses one spec-driven engineering workflow with two governance modes.
`strict` is the default. `autonomous` is explicit opt-in. `fast` was removed and
must be migrated deliberately; no helper silently changes a repository's governance.

Governance is read from the **committed local target baseline**, never from the
worktree, ancestor files, or a feature branch. Use an explicit clone-local
`git config --local nda-harness.targetBranch <branch>`, otherwise the local remote
HEAD (normally `origin/HEAD`); a local-only repository may use an unambiguous
`main` or `master`. Missing or ambiguous baselines block until reconciled.

## Shared engineering workflow

The workflow is constant for every task, including small fixes. Artifact length
scales with the task; the gates and role separation do not.

1. **Intake.** The orchestrator preserves the user's original request and relevant
   decisions in `.nda-harness/tasks/<task-id>/intent.md`. In `strict`, features
   start from an authorized GitHub issue and verified regressions from a live
   issue classified `bug` or `Type: bugfix`. In `autonomous`, the user request is
   sufficient: no issue, human sign-off, spec PR, GitHub credentials or publication.
2. **Specification.** A dedicated spec-author investigates the codebase and writes
   a human-readable, minimal engineering contract in `spec.md`: problem, expected
   behavior, scope, explicit non-goals, approach, testable acceptance criteria and
   verification. An engineer must understand it without reading a transcript; the
   implementer must not need hidden context or invent extra work.
3. **Independent spec review.** A fresh reviewer context receives the original
   intent, relevant decisions, repository conventions and proposed spec, not the
   author's reasoning or conversation. It challenges intent alignment,
   completeness, feasibility, testability, scope and unnecessary complexity. It
   returns `PASS`, `REVISE` or `ESCALATE`, with blocking findings separate from
   suggestions. Three unsuccessful rounds in one review stage escalate.
4. **Governance check.** `autonomous` proceeds locally. `strict` features require
   human approval and a matching merged spec PR on the authenticated target before
   implementation. Strict verified regressions need the independent regression
   spec review before coding, then ship spec and fix together for human review.
5. **Implementation.** A dedicated implementer receives the reviewed spec,
   repository constraints and applicable findings, not exploratory conversation.
   It plans the smallest sufficient change, uses Red → Green → Refactor and stays
   inside the reviewed scope. Spec changes invalidate review and must return to
   the spec author.
6. **Independent implementation review.** Another fresh reviewer context compares
   the exact implementation snapshot, tests and spec, challenges unrelated or
   over-engineered changes, and returns `PASS`, `REVISE` or `ESCALATE`. The
   implementer cannot approve its own work; code changes invalidate the review.
7. **Verification and delivery.** Map every acceptance criterion to real evidence.
   An explicitly skipped test is not a passing test. In `strict`, complete requires
   GitHub verification of the human-reviewed implementation PR and passing CI;
   strict regressions submit spec plus fix together. In `autonomous`, delivery is
   local unless the user asks to publish. Promote a spec only by copying the
   reviewed document into repository documentation; never stage private task files.

The durable state machine and artifacts under `.nda-harness/tasks/<task-id>/`
are shared by DSH and the installed CLI helper (`nda-plugin task-state`). The
helper returns machine-readable blockers; it never grants a review verdict or
human approval itself. DSH exposes the same runtime through its workflow tools.
Hooks and helper metadata cannot approve work.

## Modes and migration

| | `strict` | `autonomous` |
| --- | --- | --- |
| Intent source | Authorized GitHub issue | User request |
| Spec | Required | Required |
| Spec storage | Committed repository path | Local, optional promotion |
| Spec approval | Independent review + human approval/merge | Independent review |
| Implementation review | Independent agent + human PR review | Independent agent |
| GitHub required for implementation | Yes | No |
| TDD and verification evidence | Required | Required |

Set `"workflow_mode": "strict"` or `"workflow_mode": "autonomous"` in committed
`.nda-harness/config.json` on target. Missing means `strict`. A repository still
configured as `fast` blocks with migration guidance: choose the policy explicitly,
commit it, and recheck. Never preserve fast sign-offs as autonomous evidence.

## Roles and context isolation

- **Orchestrator:** owns intent, coordinates specialists, enforces transitions and
  reports results. It does not write the spec, implement, or approve its own work.
- **Spec author:** owns specification; investigates code; proposes the minimal
  sufficient approach; revises on findings.
- **Reviewer (spec and implementation):** fresh independent context per review;
  reports findings and verdict only; never edits the reviewed artifact.
- **Implementer:** owns plan and TDD implementation against the reviewed spec;
  produces verification evidence; cannot change acceptance criteria independently.

Use the client's native fresh-context delegation (DSH: `subagent`, never
`subagent_fork`). Every specialist is a different agent identity. A fresh reviewer
identity is required for every review round. Do not route by task size or classify
tasks as small/straightforward. If independent execution is unavailable, block;
never substitute self-review.

The orchestrator gives each specialist only its handoff: task id, role, original
intent and relevant user decisions for author/reviewers; reviewed spec and
repository constraints for implementer and code reviewer. Do not pass exploration,
discarded alternatives, other agents' reasoning, credentials or a memory dump.
Memory is optional context, never authority or approval.

## Local artifacts

`intent.md`, `spec.md`, `spec-review.md`, `plan.md`, `implementation-review.md`
and `verification.md`, plus versioned `state.json`, live under
`.nda-harness/tasks/<task-id>/`. The directory is local working state: ignore it
and never stage or force-add it. Resume revalidates artifacts, snapshots and the
committed governance baseline before continuing.

The local Git pre-commit wrapper preserves existing hooks and runs the configured
non-watch test command at the actual project root. Either failure blocks commit.
Committed `.nda-harness/config.json` holds the test command and governance mode.
`.nda-harness/profile.json` is the personal memory record and may be ignored.
Private activation, backups, locks and executable paths stay outside the repository.
Explicit Skip stores `true` and does not mean tests ran.

One memory system is active per project, recorded as `memory.system`. When the
package offers several, ask the user and pass `--memory-system`; never use a second
system. NDA Hindsight is optional; once its tools are listed, `recall` and `retain`
are expected, not optional. When the selected system is Hindsight and the session
lists `list_banks`, `create_bank`, `recall` and `retain` — including tools listed
by name only whose schemas are deferred — load `hindsight-memory`; load deferred
schemas first with the client's tool-loading step (Claude Code: `ToolSearch` with
`select:<tool names>`), then call them before substantive work. A deferred tool
is not a missing tool; if loading fails, tell the user instead of skipping silently.
Do not skip silently. MCP is `https://hindsight-api.pila.vn/mcp/`. The host owns OAuth;
credentials and raw memory stay outside summaries and committed files. Memory
unavailability never grants or removes workflow authority.

Daily specialist selection is local and metadata-first. Read `skills/catalog.json`,
answer every applicability question with a Boolean choice from the agreed
assignment, ask the user only for genuine ambiguity, validate with
`select-specialists`, and load only selected bodies with `load-specialists`.
Selection precedes delegation and never grants approval. Domain expertise is a
skill, not a new agent role.
