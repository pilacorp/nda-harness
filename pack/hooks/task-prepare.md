# H-03: task-prepare

## Trigger and support

Explicit task start/switch or issue/spec drafting. Scope: project and user. Phase: Codex, Cursor and Claude Code (CLI and Desktop local Code tab) on Apple Silicon macOS.
Real desktop/CLI loading remains pending in the compatibility report; all context
operations are executable through the explicit entrypoint fallback. Native event
registration is not claimed or installed in this phase.

## Implementation and registration

Requires explicit role and developer task selection. Specification drafting is allowed before approval. Feature implementation requires a local spec and independent live issue and workflow checks by the agent: reviewed merge in strict mode or verified owner sign-off in authenticated fast mode. An issue-linked task with `Type: bugfix` follows workflow.md: reproduce, diagnose, regression test, fix, then sync the related spec in the same change before completion and human review. No separate upfront spec PR is required; add a concise behavior/regression spec if none exists. New requirements or unresolved intent conflicts use the feature path.

Source: `hooks/pre-commit` plus `scripts/unit_check.py` for H-01;
`scripts/prepare-context` plus `scripts/context_runtime.py` for H-02–H-06.
`release.json` records installed asset hashes and the source revision.
H-01 uses the private per-worktree wrapper directory configured by setup.
Context fallbacks are required by the installed agent instructions; no agent
plugin files or unrelated lifecycle handlers are rewritten.

## Inputs, outputs and order

H-01 reads no `config.json`, `profile.json` or command, and `scripts/unit_check.py`
exits `0` without reading them. It runs only the repository's own executable
pre-commit with the original arguments from the Git root.
Other Git events pass through to their original executables. Python 3.9+ is
required on the actual client PATH. An original-hook failure blocks the commit;
neither staging nor stash is changed.

Context operations accept the actual project root, explicit role/task/stage when
applicable and a non-secret session identity. JSON schema 1 reports local identity,
fingerprints, task/spec/source pointers, blockers and next required checks.
Exit 0 means local metadata was collected (ready or needs_context); exit 2 means
blocked. Git metadata probes have a 10-second timeout. No remote calls occur.
Context metadata never grants approval or guarantees injected native context.

## Verification

```sh
scripts/prepare-context task-prepare --project /path/to/repository --role developer --task .nda-harness/tasks/4-cli/task.md --stage specification
```

Invoke with --role developer and a task; contrast missing task, specification drafting and --stage implementation with no local spec. Expected result: Missing local prerequisites block metadata preparation; unavailable remote evidence must pause implementation through agent compliance.
Linked specification cases: TC-22, TC-23, TC-33, TC-34, TC-35. Runtime works independently of the installer
checkout/virtual environment and from a different working directory.

## Recovery and privacy

Reconcile issue/spec/task selection and obtain the approval evidence required by workflow.md, or resume drafting. Never treat helper ready as approval.

Repair client Python/PATH locally and retry if the launcher reports a prerequisite
error. Restore only recorded files/Git settings still matching written hashes;
never overwrite subsequent user edits. Existing Superpowers/RTK handlers remain
untouched. Private context state contains hashes/selection/source identity only,
not credentials, raw transcript/Markdown bodies, approvals or test output.
