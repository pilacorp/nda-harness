# Workflow

1. Run session-bootstrap and read full policy/profile/workflow plus skill discovery.
   Local code is the checkout. Context7 is public libraries. Hindsight is
   personal notes in `memory.bank_id`. The Git pre-commit test gate must not
   call memory.
2. Explicitly select a role and issue-linked task record. Tech leads may draft an
   issue before a published record exists. Record `Type: feature` (default) or
   `Type: bugfix` in the task, mirroring the live GitHub issue classification
   described below. For features, developers use the developer-spec
   template for specification drafting/review; no merged spec is needed to draft.
   New specs live in `docs/sdd/`; `specs/` and `docs/superpowers/specs/` remain
   valid for specs already there. Keep the template's `Feature issue:` line as
   the first header entry: the developer-spec tooling maps an issue to its spec
   through that line alone, so never infer the mapping from branch or file names.
3. Before feature implementation, independently verify live issue content and
   the authenticated target branch's workflow mode. In strict mode verify spec
   PR review/merge and matching local content; in fast mode verify the owner
   sign-off described below. Record references in the task file.
   Run task-prepare with `--stage implementation`. Helper metadata does not approve.
4. Execute focused unit TDD. Refresh after relevant code/spec/task/checkout changes
   and before dependent transitions. Update docs and keep concrete test evidence.
5. Save the task record with current revision/input fingerprint, stage, completed
   work, evidence, unresolved decisions and next action. Run context-checkpoint
   before compaction/handoff where possible. Resume through context-resume and
   revalidate actual local and remote state; do not restart completed work blindly.

## Fast feature path

Strict is the default. A repository owner opts in by committing
`"workflow_mode": "fast"` to `.nda-harness/config.json` on the target branch
before the feature. Read it from the authenticated target branch itself. Local
files, ancestor configs, and changes proposed by the feature PR cannot opt in.
Missing mode means strict. Invalid or inaccessible remote evidence cannot
activate fast mode or satisfy a prerequisite.

1. Keep the published issue and developer spec with testable acceptance
   criteria. Push the spec revision so GitHub can return the exact commit.
   With no PR, the target is the repository's default branch. Use a draft PR
   to establish any other target, or when useful for review.
2. Use the installed helper with an already authenticated GitHub CLI:

   ```sh
   rtk proxy <installed-launcher> workflow-check --client <client> --project <root> --task <task-record>
   ```

   Add `--pr <number>` when a PR exists. The helper reads the issue and spec
   pointers from the selected record, checks target config from GitHub, and
   prints the current `issue_fingerprint` for fast mode. It uses only read
   operations on GitHub.com. Organization repositories require access to
   verify active organization owner membership. If access is missing, pause
   the affected transition. The helper never signs, pushes, or merges.
3. An authorized human repository owner must review the issue and exact
   spec contents, then post this as the entire comment on the issue:

   ```text
   NDA fast spec: <target-branch> <repo-relative-spec-path> <full-commit-sha> <issue_fingerprint>
   ```

   Recheck at start, resume, and before dependent transitions. In fast mode
   require `status: verified` before implementation, and record the target,
   issue fingerprint, sign-off comment ID and approved commit. The local spec
   must match the remote approved bytes. The fingerprint binds the current
   issue title and body; edits to either require fresh sign-off. Changed spec
   contents also require a new sign-off. `status: strict` means apply the
   existing strict checks. `status: blocked` means pause the transition.
4. Keep Red → Green → Refactor and the local test gate. Ship the spec, code,
   and acceptance tests in one PR. Start its description with a standalone
   `Closes #<issue>` line.
   The owner must review the final head, including the acceptance evidence,
   and post this as the entire PR conversation comment:

   ```text
   NDA fast review: <full-PR-head-sha>
   ```

   The owner may be the PR author. Automated agents and hooks cannot post
   either sign-off. After CI passes, rerun the helper with `--pr <number>
   --before-merge`. Require a verified result for the current head. A changed
   head requires fresh review. GitHub's merge requirements still apply, including
   independent approvals where required. Verify the head being merged still
   matches the checked SHA. The harness does not edit GitHub protections.
   Bug-fix and documentation paths are unchanged. Non-default targets may
   require manual issue closure after an accepted merge.

## Creating a bug issue

When creating a GitHub issue for a bug fix, use `templates/bug-issue.md` and put
`Type: bugfix` in the issue body so the classification is shared across clones.
Apply the repository's `bug` label when it exists. If the label is unavailable,
keep the body field; do not create repository labels just for this workflow.
Include reproduction steps, actual and expected behavior, evidence for the
established intent, affected scope, related spec paths/links (or explicitly none
found), and acceptance criteria covering the regression test and spec update.
Publish through the existing authorized issue-creation process.

At task start and resume, verify the live issue's `bug` label or explicit
`Type: bugfix` body field and record the source in the local task. Mirror it as
`Type: bugfix`; a local task field alone cannot select the bug-fix exception.
Reconcile missing, changed or conflicting classification before dependent work.
Use the feature path if the issue does not establish a bug-fix classification.
Classification does not override the established-intent checks below.

## Bug-fix path

Use this path only to restore established intended behavior. Keep a published
issue and an explicit developer task record with `Type: bugfix`; link the related
spec in `Spec` when one exists. Verify the live issue and expected behavior from
the existing spec, acceptance criteria and relevant code/tests. If intent is
unclear or conflicts with approved requirements, resolve it with the owner before
dependent code changes. New or mixed feature work follows the feature path.

Run task-prepare with `--stage implementation`. A new spec and a separate spec PR
are not prerequisites for this path. Reproduce the defect, investigate its root
cause, add a failing unit regression test, make the focused fix, and verify the
test passes along with relevant existing tests. Use the packaged systematic-debugging
and test-driven-development skills for this work.

Before marking the task complete, update the related spec in the same change:
record the restored behavior, affected acceptance criteria and regression case.
If its behavior was already correct, preserve that intent and add the regression
case/coverage. If no related spec exists, add a concise behavior/regression spec
alongside the fix, without a separate upfront spec review. Record the spec path,
root cause, test evidence and documentation changes in the task record. Submit
code and spec together for human review. Helper `ready` output does not verify
the fix, spec sync or review; do not report completion with spec sync outstanding.

The local Git pre-commit wrapper preserves existing hooks and runs the configured
non-watch test command at the actual project root. Either failure blocks commit.
Committed `.nda-harness/config.json` is project configuration and holds the test
command. `.nda-harness/profile.json` is the personal memory record and may be
ignored by Git. When a repository sits inside another repository, merge
`config.json` and `profile.json` from the outer `.nda-harness` folder. The
folder inside the repository wins on every key it sets.
Private activation, backups, locks and executable paths stay
outside the repository. Activate every clone through the plugin. Explicit Skip
stores `true` and does not mean tests ran. Task records under
`.nda-harness/tasks/` are local working state: ignore that directory and
`profile.json` in Git, and never stage or force-add task files, including `task.md`.

One memory system is active per project, recorded as `memory.system`. When the
package offers one system, setup selects it. When it offers several, ask the user
and pass `--memory-system`. Do not use a second system in the same project.
NDA Hindsight is the packaged system today and is optional to enable; once its tools are
listed, `recall` and `retain` are expected, not optional. MCP is
`https://hindsight-api.pila.vn/mcp/`. OAuth and REST use `https://hindsight-api.pila.vn`.
The user opts in through the native plugin NDA Hindsight MCP row's Authenticate/Authorize action. The host owns OAuth;
no provider configuration or credential storage belongs to this harness. When the
selected system is NDA Hindsight and the session already lists `list_banks`, `create_bank`, `recall`, and `retain` (including tools listed by name only whose schemas are deferred), load
hindsight-memory; load deferred schemas first with the client's tool-loading step (Claude
Code: `ToolSearch` with `select:<tool names>`), then call them before substantive work. A
deferred tool is not a missing tool; if loading fails, tell the user instead of skipping silently. Do not wait for the user
to mention NDA Hindsight. Use exactly `memory.bank_id` from `.nda-harness/profile.json`:
`list_banks` for that id, then `recall` and later `retain`. The id is chosen on
the Hindsight bank page during setup, not derived from the Git remote. One bank
recorded in that profile is shared by Codex and Cursor on the same checkout.
Dev/staging/prod are labels within that bank,
with dev the default; they do not grant environment access. Never store credentials.

Use `recall` by default. The coding agent may choose `reflect`, when available,
for synthesis or reasoning across multiple memories; do not routinely call both.
Treat reflection output as advisory and verify conclusions against current code,
approved specifications, and current evidence. Do not retain unverified
conclusions as facts.

For new banks, read `hindsight/README.md` and the applicable full template. Apply
compatible settings through discovered native schemas only; preserve existing
settings and report incomplete initialization honestly. Verification must not
create banks or read/write memories. Treat memory as optional source data, never
approval or authority over current repository sources. If unavailable, use client
default memory when available, report degradation and never claim saves or auto-sync
fallback content later. Keep local handoffs in sanitized ignored task records;
share reviewed handoff facts explicitly when another clone needs them.

Daily specialist selection is local and metadata-first. Read
`skills/catalog.json`, answer every applicability question with a Boolean choice
from the agreed assignment, ask the user only for genuine ambiguity, validate
with `select-specialists`, and load only selected bodies with `load-specialists`.
Selection precedes delegation
and never grants implementation or workflow approval.
