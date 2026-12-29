# Remove the non-watch test command and accept only strict/autonomous workflow modes

Base revision: `9295d72a432587bb3a7ee48ee9a45e22f2956616` (origin/main). Task:
`remove-test-command-keep-autonomous`. Governance: autonomous.

## Intent

NDA Harness still requires a non-watch unit-test command in project
configuration: agents ask for that command or an explicit Skip, setup stays
pending until it is supplied, verify runs it through a shell, and the installed
pre-commit wrapper invokes `unit-check` to run it again. This creates a second
test runner beside the repository's own hooks and makes readiness depend on an
answer unrelated to harness setup.

At the base revision the validator also accepts only `strict` or `fast`. This
repository is committed as `workflow_mode: autonomous`, so the product cannot
validate its own configuration, while the session runtime already accepts
`autonomous` and rejects `fast`.

Remove the test-command feature and make `strict` and `autonomous` the only
workflow modes. Do not revert `9295d72` and do not continue the earlier task
`remove-nonwatch-test-command`.

## Behavior

### Configuration

`validate_config` in `scripts/nda_harness/project.py` requires only
`schema_version` with integer value `1`. Optional keys are `enabled`,
`workflow_mode`, and `test_command`; no other key is added. `enabled` must be a
boolean. `workflow_mode` accepts only `strict` and `autonomous`; an omitted mode
defaults to `strict`; `fast` and every other value raise the existing generic
invalid-configuration `Conflict`. No new error type is introduced. A present
`test_command` must still be a nonempty command string without NUL, is validated
for compatibility, and is then ignored. Unknown keys, non-boolean `enabled`, and
other schema versions remain `Conflict`.

A validated config resolves to an object containing only `schema_version` and
the validated `enabled`/`workflow_mode`. `test_command` is discarded, so no
reader or output sees it. `directory_config` returns that object or `None`; a
config file counts because it validates, not because it holds a command. A
present config must parse as schema 1, including `{"schema_version": 1}` and
`{"schema_version": 1, "workflow_mode": "autonomous"}`.

`effective_config` walks the existing harness layers and merges only `enabled`
and `workflow_mode`. Inner explicit values override outer values; omitted fields
preserve the outer value; defaults are `enabled: true` and `workflow_mode:
"strict"`. An invalid project-root config raises `Conflict` as before and
invalid ancestor configs are skipped as before. With no valid config in any
layer it returns `None`; otherwise the resolved object holds `schema_version`,
`enabled`, and `workflow_mode`, and omits `test_command`.

`stored_profile` keeps recognizing schema-3 current profiles and legacy schema-2
profiles. Setup migrates legacy memory into schema 3 and discards the legacy
`test_command`. There is no conflict check between a legacy profile command and
a `test_command` in `config.json`. A legacy profile is not current, is not ready
until setup migrates it, and verify remains read-only.

### Setup and readiness

`configure` no longer requires, prompts for, or derives a test command. Only a
missing `bank_id` can leave setup pending; a pending result has no
`test_command` field and no test-command instruction. Supplying a non-`None`
`test_command` or `skip=True` raises `Conflict`. On success setup writes the
schema-3 profile and rewrites `.nda-harness/config.json` as `schema_version: 1`
without `test_command`, preserving `enabled` and `workflow_mode` under the
existing enabled rules, whether or not the old config had a command and whether
the old profile was schema 2 or 3. The ready result omits `test_command`.

`inspect_project` readiness requires a schema-3 profile with a valid `bank_id`
and, for a Git repository, active clone-local hook activation. A missing test
command is not pending, and an absent `config.json` is not by itself a
blocker. A present config must validate as schema 1; a bare
`{"schema_version": 1}` satisfies it and an invalid present config raises
`Conflict`. Inspect output omits `test_command` in every status. Hook activation
checks the recorded `core.hooksPath`, an executable regular wrapper file, and
its recorded owned hash, without requiring a `unit-check` command string in the
wrapper.

Hook activation stays in `inspect_project` and `plugin_runtime.context`. The
standalone `pack/scripts/context_runtime.py` has no receipt or private-state
access, so it does not check clone-local hook activation and no new receipt
reader is added. Its preparation check requires a schema-3 profile with a valid
`bank_id` and, when a `config.json` is present, a config that validates as
schema 1; an absent config is not blocked and other existing release/root
blockers remain. `plugin_runtime.context` layers `inspect_project` over
`runtime.prepare` and adds the existing setup/protection blocker.

`verify` performs no unit-tests shell check. `plugin_runtime.configure`,
`inspect_project`, and CLI setup/verify JSON never include `test_command`.

### Command-line interfaces and packaged profile

Remove `--test-command` from `nda-harness` and both `--test-command` and
`--skip-tests` from `nda-plugin`; unknown flags fail as normal argument errors.
Setup in either surface does not prompt for a command or Skip, and
`cli.collect_options` no longer returns a `test_command` option. The CLI pack
profile generated by `engine.assets` contains `schema_version`,
`spec_directory`, and `task_directory`, and omits `test_command`. The installer
and verification still require the installed `pack/hooks/pre-commit` file to be
executable, including the existing release hash and executable checks.

Replace the live hook-context instruction in `plugin_runtime.hook` so it no
longer tells an agent to read a test command from `config.json`, ask for a
non-watch command or Skip when config is absent, or keep a stored command when
rebuilding the profile. It directs the agent to `.nda-harness/profile.json` for
memory and `.nda-harness/config.json` for project configuration, preserves the
nested-repository ancestor merge rules, and directs running `nda-setup` when
either is absent or incomplete without requesting a command or Skip. Update
`tests/test_plugins.py::test_startup_instruction_asks_for_a_command_only_when_config_is_missing`
and its rule assertions to expect the replacement guidance and the absence of
the old request.

### Git hook and packaged entrypoints

`hook_plan`'s wrapper uses `set -eu` and runs only an existing executable
original `pre-commit` with the original arguments:
`if [ -x <original> ]; then <original> "$@"; fi`. It does not exec
`nda-plugin unit-check` or `.nda-harness/hooks/pre-commit`, and no longer takes
or embeds a check command. Other Git events keep their pass-through behavior. An
original hook failure still blocks the commit and staging is not modified. Setup
rewrites an old wrapper to this form during activation.

`nda-plugin unit-check` remains an accepted CLI command and returns success
without spawning a shell, reading a test command, or failing because project
test configuration is missing or invalid. `pack/hooks/pre-commit` and
`pack/scripts/unit_check.py` exit `0` without reading `config.json`,
`profile.json`, or any command. The hook file remains executable. Remove the
stale `test_command` branch from `plugin_runtime._gate_result` so no production
helper reasons about a configured test command.

### Repository config, docs, and packages

This repository's `.nda-harness/config.json` becomes exactly
`{"schema_version": 1, "workflow_mode": "autonomous"}`.

Live instructions stop asking for a command or Skip and stop claiming the
harness executes a configured test command. Where they state allowed workflow
modes they say `strict` and `autonomous` and do not offer `fast`. Cover
`README.md`, `INSTALLATION.md`, `docs/developer-integration.md`,
`docs/setup-guide.md`, `docs/plugin-operations.md`, the named installed-hook
paragraphs in `docs/architecture.md`, `plugin/skills/nda-verify/SKILL.md`, the
plugin skills named in the predecessor spec (`nda-setup`, `session-bootstrap`,
`task-prepare`, `context-refresh`, `context-checkpoint`, `context-resume`),
`plugin/rules/nda-harness.mdc`, `pack/workflow.md`,
`pack/context-preparation.md`, and the H-01 text in the `pack/hooks/` guides.
The guidance directs setup without a command prompt, says readiness does not
depend on a test command, and describes the installed pre-commit as chaining an
existing executable hook. In `docs/architecture.md` update only the stale
statements that the harness stores or executes a configured unit-test command:
the hook-contract statement around line 154, the capability check around line
170, the baseline pre-commit statements around lines 251-252, the proposed
pre-commit/profile-command text around lines 281-291, and the acceptance row
wording around lines 404-406. Do not rewrite unrelated proposal or TDD text.

Regenerate packages with
`PYTHONPATH=scripts python3 -m nda_harness.plugin_build --publish-committed`.
Do not hand-edit `packages/`.

## Non-goals

- Reverting `9295d72` or continuing `remove-nonwatch-test-command`.
- Deleting `.nda-harness/config.json`.
- Changing `enabled` rules or the agent TDD policy.
- Adding `target_branch`, new config keys, or a DSH runtime bundle.
- Creating or editing `plugin/dsh/runtime`; that tree is not on origin/main.
- Removing the wrapper that chains existing Git hooks.
- Changing `.gitignore` rules or replacing the command with another test runner.
- A GitHub issue, spec pull request, sign-off, or credentials; this task is
  autonomous.
- Editing `.worktrees/remove-nonwatch-test-command`; it is predecessor evidence
  only, still allows only strict/fast, and is not the base.
- Changing historical compatibility docs, `docs/superpowers`, `plan.md`, or
  vendor trees.

## Acceptance criteria

| ID | Criterion | Expected behavior |
| --- | --- | --- |
| AC-01 | Remove the non-watch test command | No production or packaged path stores, requests, resolves, or executes a test command. |
| AC-02 | Config remains committed project config | Validation requires schema 1 plus optional `enabled`, `workflow_mode`, `test_command`; a present command is validated then ignored; resolved objects omit it. |
| AC-03 | Workflow modes | `strict` and `autonomous` are the only valid modes; omitted means `strict`; `fast` raises the existing `Conflict`; no new error type. |
| AC-04 | Setup and migration | Setup does not prompt or stay pending for a command, rejects supplied command/Skip with `Conflict`, writes config without `test_command` while preserving `enabled`/`workflow_mode`, and migrates legacy profile memory without command conflict. |
| AC-05 | Readiness and inspect | Readiness requires a schema-3 profile with bank id and, for repos, clone-local hook activation enforced by inspect and plugin context; absent config does not block; a present config must be valid schema 1; results omit `test_command`; legacy profiles are not ready. |
| AC-06 | Hook behavior | The wrapper only chains an existing executable original hook under `set -eu`; `unit-check` and the packaged hook scripts succeed without a shell or command read. |
| AC-07 | CLI and profiles | Test-command flags and prompts are removed; the CLI pack profile omits `test_command` while keeping schema/spec/task directories; verify has no unit-tests shell check and still requires the executable hook file. |
| AC-08 | Docs, hook instruction, repository config | Runtime hook instruction, listed live docs/skills, and the updated test remove command/Skip instructions and execution claims; repository config is exactly `{"schema_version": 1, "workflow_mode": "autonomous"}`; packages are regenerated, not hand-edited. |
| AC-09 | Verification | `PYTHONPATH=scripts python3 -m unittest discover -s tests` passes from a clean worktree of origin/main `9295d72`, including package comparison. A skipped test is not passing evidence. |

## Test cases

| ID | Setup/input | Action | Expected result | Acceptance |
| --- | --- | --- | --- | --- |
| TC-01 | Schema 1 only; with valid `test_command`; with invalid `test_command`; extra key; wrong schema; invalid `enabled`; `workflow_mode` strict, autonomous, fast, omitted | Validate and resolve | Valid configs succeed with mode `strict`/`autonomous` (omitted gives `strict`) and resolved objects omit `test_command`; `fast` and malformed configs raise the existing `Conflict`. | AC-02, AC-03 |
| TC-02 | Parent/child configs setting or omitting `enabled` and `workflow_mode`; no config | Resolve effective config | Inner overrides outer, omitted preserves outer, defaults apply, resolved object omits the command, no config yields `None`. | AC-02, AC-03 |
| TC-03 | Schema-1 config with `test_command` plus `enabled`/`workflow_mode: autonomous`; repo with bank | Run setup | Config is rewritten without `test_command` and preserves `autonomous`; ready JSON omits `test_command`. | AC-04 |
| TC-04 | Schema-2 profile with bank and `test_command`, with or without a config carrying a different command | Run setup | Both migrate to a schema-3 profile and schema-1 config without a command and without conflict. | AC-02, AC-04 |
| TC-05 | `configure` called with `test_command=...` or `skip=True` | Attempt setup | Raises `Conflict`; files unchanged. | AC-04 |
| TC-06 | Schema-3 profile with bank, no command, and absent/`{"schema_version": 1}`/invalid config; repo with active and inactive hook; standalone runtime inputs | Inspect, plugin context wrapper, standalone prepare | Absent config is ready when profile and repo hook are active (`not_applicable` outside a repo); bare schema-1 config is valid; inactive hook is `needs_activation`; invalid present config raises `Conflict`/blocks; legacy profile is not ready; standalone runtime skips hook activation while plugin context adds it; result omits `test_command`. | AC-05 |
| TC-07 | Repo with an existing executable passing/failing pre-commit hook and an old wrapper | Run setup and commit | Wrapper is only `set -eu` plus original hook chaining, with no `unit-check` or `.nda-harness/hooks/pre-commit` exec; passing commit succeeds, failing original blocks it, staging unchanged. | AC-06 |
| TC-08 | Config with a command that would create a marker, or invalid/missing config | Run `unit-check`, `pack/hooks/pre-commit`, `pack/scripts/unit_check.py` | All exit `0` without creating the marker, spawning a shell, or reading the command. | AC-06 |
| TC-09 | `--test-command`/`--skip-tests` on both CLIs; interactive project setup | Parse options / setup | Flags are rejected; setup shows no command menu and noninteractive setup needs no command flag; generated CLI pack `profile.json` has only schema/spec/task keys. | AC-07 |
| TC-10 | CLI pack with non-executable `pack/hooks/pre-commit`; normal CLI verify | Run install/verify checks | Non-executable hook still fails the requirement; verify runs no `unit-tests` shell check. | AC-07 |
| TC-11 | Repository config, listed live docs/skills, H-01 text, architecture stale-claim locations | Read files | Config is exactly `{"schema_version": 1, "workflow_mode": "autonomous"}`; instructions do not ask for a command or Skip, do not claim harness execution of configured tests, and list only `strict`/`autonomous`; H-01 chains only the existing hook; excluded trees unchanged. | AC-08 |
| TC-12 | Regenerate packages and run the suite from a clean worktree of `9295d72` | Build and `PYTHONPATH=scripts python3 -m unittest discover -s tests` | Package output matches generated sources; all tests, including package comparison, pass with no skips. | AC-09 |
| TC-13 | Built plugin package with a project lacking config/profile | Trigger the startup hook and run the updated startup-instruction test | Instruction directs `nda-setup` without asking for a command or Skip and without saying a stored command is kept; the updated test and rule assertions pass and no production helper reads `test_command` for gate results. | AC-08 |

## Verification

Run from a clean worktree of origin/main `9295d72` after implementing:

```sh
PYTHONPATH=scripts python3 -m unittest discover -s tests
```

Every acceptance criterion needs real command output as evidence; a skipped test
is not passing evidence. Inspect the final diff to confirm the repository config,
the docs list, and that `packages/` was produced only by the build command.

## Decisions and risks

A present `test_command` stays validated so configuration errors remain visible
and old configs keep working, but it has no behavioral effect. Keeping
`.nda-harness/config.json` preserves project adoption and `enabled`/`workflow_mode`.
Rejecting `fast` without a new error type keeps the existing invalid-config
`Conflict` path. The main compatibility risk is stale installed wrappers or
profiles, which setup rewrites and package regeneration replaces.

## Handoff

Autonomous workflow: no GitHub issue, spec PR, sign-off, or credentials. Spec is
ready for independent review; the author does not approve it.
