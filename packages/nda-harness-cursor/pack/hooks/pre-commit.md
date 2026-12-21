# H-01: pre-commit

## Trigger and support

Git pre-commit. Scope: project only. Phase: Codex, Cursor and Claude Code (CLI and Desktop local Code tab) on Apple Silicon macOS.
Real desktop/CLI loading remains pending in the compatibility report; all context
operations are executable through the explicit entrypoint fallback. Native event
registration is not claimed or installed in this phase.

## Implementation and registration

Runs only the original executable pre-commit with the original arguments from the worktree root, under `set -eu`. It embeds no harness command and never execs `nda-plugin unit-check` or `.nda-harness/hooks/pre-commit`. An original-hook failure still blocks the commit and staging is not modified.

Source: `hooks/pre-commit` plus `scripts/unit_check.py` for H-01;
`scripts/prepare-context` plus `scripts/context_runtime.py` for H-02–H-06.
`release.json` records installed asset hashes and the source revision.
H-01 uses the private per-worktree wrapper directory configured by setup.
Context fallbacks are required by the installed agent instructions; no agent
plugin files or unrelated lifecycle handlers are rewritten.

## Inputs, outputs and order

H-01 reads no `config.json`, `profile.json` or command, and `scripts/unit_check.py`
exits `0` without reading them. The original executable runs with the original
arguments from the Git root.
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
git commit in a disposable adopted worktree
```

Attempt disposable commits with a passing and a failing original hook; inspect unchanged HEAD and unchanged staging on failure. Expected result: the original hook runs once, its failure blocks the commit, a missing original hook lets the commit pass, and the packaged hook plus `unit_check.py` exit `0` without reading a command.
Linked specification cases: TC-09, TC-10, TC-11, TC-12, TC-13. Runtime works independently of the installer
checkout/virtual environment and from a different working directory.

## Recovery and privacy

Restore the previous core.hooksPath recorded in the private receipt after checking for subsequent edits. User-only setup never activates this hook.

Repair client Python/PATH locally and retry if the launcher reports a prerequisite
error. Restore only recorded files/Git settings still matching written hashes;
never overwrite subsequent user edits. Existing Superpowers/RTK handlers remain
untouched. Private context state contains hashes/selection/source identity only,
not credentials, raw transcript/Markdown bodies, approvals or test output.
