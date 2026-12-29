# Remove the non-watch test command configuration

Feature issue: https://github.com/pilacorp/nda-harness/issues/63
Consulted source revision: `657963ef080fffd8c767fb15711380ebb87c6dd1`
Spec branch: `feat/63-remove-nonwatch-test-command`

## Summary

NDA Harness currently requires a non-watch unit-test command as part of project
configuration. Agents ask the user for that command or an explicit Skip, setup
stays pending until it is supplied, verify executes it through a shell, and the
installed pre-commit wrapper invokes `unit-check` to execute it again. This
creates a second test runner beside the repository's own hooks and makes setup
depend on test-command answers that are unrelated to harness readiness.

Remove the feature. NDA Harness will stop storing, requesting, resolving, and
executing a test command. `.nda-harness/config.json` remains the committed
project configuration file, and the installed pre-commit wrapper only chains an
existing executable `pre-commit`. Existing configuration and legacy profiles
remain readable: a present `test_command` is still validated as a command string
for compatibility, but readers ignore it and setup rewrites it away. The agent
TDD policy and the existing strict/fast workflow rules do not change.

## Setup and daily use

Project setup no longer asks for a test command or Skip, and the CLI and plugin
commands no longer accept test-command flags. Setup still selects the Hindsight
bank. On success it writes the schema-3 personal profile and a committed
`config.json` containing only `schema_version` plus any preserved `enabled` and
`workflow_mode`. It preserves the existing enabled/workflow behavior and removes
a present `test_command`. No test-command prerequisite or prompt remains in the
CLI setup flow.

Daily verification checks the profile, configuration validity, and clone-local
Git hook activation. It does not run a unit-tests shell check. Commits are not
blocked by a harness-configured test command; the repository's existing
executable pre-commit hook and its own checks still run and still block commits
when they fail.

## Outcome and boundaries

Task classification: behavior change.

In scope:

- Configuration validation and merge behavior for `config.json`, including
  compatibility with a present `test_command` and legacy schema-2 profiles.
- Project setup, readiness inspection, verify, and context preparation in the
  Python engine and the packaged context runtime.
- Removal of `--test-command` and `--skip-tests` from `nda-harness` and
  `nda-plugin`, removal of the CLI pack profile's `test_command`, and omission
  of `test_command` from setup, inspect, and resolved configuration output.
- Git pre-commit wrapper composition and the packaged `unit-check` entrypoints.
- The repository's own `.nda-harness/config.json`, live instructions, current
  documentation, and regenerated client packages.

Out of scope:

- Deleting `.nda-harness/config.json`.
- Changing `enabled` or `workflow_mode` rules, including the existing strict
  and fast checks.
- Removing the wrapper that chains existing Git hooks.
- Changing `.gitignore` rules.
- Changing the agent TDD policy or replacing the command with another test
  runner.
- Adding configuration schema versions or unrelated configuration keys.

## Implementation

### Validation and configuration resolution

`validate_config` in `scripts/nda_harness/project.py` requires only
`schema_version` with integer value `1`. Its permitted optional keys remain
`enabled`, `workflow_mode`, and `test_command`. `enabled` must be a boolean,
`workflow_mode` must be `strict` or `fast`, and a present `test_command` must
still satisfy the existing command-string check (nonempty string without NUL).
Unknown keys, invalid values, and other schema versions remain `Conflict`
errors. Validation returns a resolved object containing only `schema_version`
and the validated optional `enabled`/`workflow_mode`; a present `test_command`
is validated and then discarded so no reader sees or uses it.

`directory_config` therefore returns a valid config object or `None`; a config
file counts because it validates, not because it contains a command. A config
with only `{"schema_version": 1}` is valid.

`effective_config` walks the existing harness layers and merges `enabled` and
`workflow_mode`. Inner explicit values override outer values; omitted fields
preserve the outer value, with defaults `enabled: true` and `workflow_mode:
"strict"`. An invalid project-root config raises `Conflict` as before; invalid
ancestor configs are skipped as before. It never reads `test_command` or a
legacy profile command. With no valid config in any layer it returns `None`;
otherwise its resolved object contains `schema_version`, `enabled`, and
`workflow_mode` and omits `test_command`.

`stored_profile` keeps recognizing schema-3 current profiles and legacy schema-2
profiles. Setup migrates a legacy profile's memory into schema 3 and discards
the legacy `test_command`. There is no conflict check between a legacy profile
command and a `test_command` in `config.json`. A legacy profile is not current
and is not ready until setup migrates it; verify remains read-only.

### Setup and readiness

`configure` no longer requires, prompts for, or derives a test command. Only a
missing `bank_id` can leave setup pending. A pending result has no
`test_command` field and no test-command instruction. Supplying a non-`None`
`test_command` or `skip=True` to `configure` raises `Conflict` because the test
command was removed.

On success, setup writes the schema-3 profile and rewrites
`.nda-harness/config.json` as `schema_version: 1` without `test_command`,
preserving `workflow_mode` and applying the existing `enabled` rules. This works
whether or not the old config had a test command and whether the old profile was
schema 2 or schema 3. The ready result omits `test_command`.

Readiness in `inspect_project` requires a schema-3 profile with a valid
`bank_id`; for a Git repository it also requires active clone-local hook
protection. A missing test command is not pending. An absent `config.json` does
not block readiness: the status is determined by the valid schema-3 profile and,
for a repository, hook activation (`ready`, `needs_activation`, or
`needs_configuration` for a missing/invalid profile as already defined). When a
`config.json` is present it must parse and validate as schema 1; a bare
`{"schema_version": 1}` satisfies this, and an invalid present config raises
`Conflict`. Inspect output omits `test_command` in all statuses. Hook activation
checks the recorded `core.hooksPath`, an executable regular wrapper file, and its
recorded owned hash without requiring a `unit-check` command string in the
wrapper.

The standalone `pack/scripts/context_runtime.py` has no receipt or private-state
access, so it does not check clone-local hook activation. Its preparation check
requires a schema-3 profile with a valid `bank_id` and, when a `config.json` is
present, a config that parses and validates as schema 1; an absent config is not
blocked, and other existing release/root blockers remain. It must not accept a
legacy profile or a config solely because a command is present. Hook activation
is enforced by `inspect_project` and by `plugin_runtime.context`, which layers
`inspect_project` over `runtime.prepare` and adds the existing setup/protection
blocker when readiness is incomplete.

`plugin_runtime.configure`/`inspect_project` JSON and CLI setup/verify JSON must
not include `test_command`. `verify` does not execute a unit-test shell check.

### Command-line interfaces and packaged profile

Remove `--test-command` from `nda-harness` and both `--test-command` and
`--skip-tests` from `nda-plugin`. Unknown flags fail as normal argument errors.
Project setup in either surface does not prompt for a test command or Skip;
`cli.collect_options` no longer returns a `test_command` option. The CLI pack
profile generated by `engine.assets` contains `schema_version`,
`spec_directory`, and `task_directory` and omits `test_command`. The CLI
installer and verification still require the installed `pack/hooks/pre-commit`
file to be executable, including the existing release hash/executable checks.

Replace the live hook-context instruction in `plugin_runtime.hook` (currently
around line 278 and packaged into every client package). It must no longer say
to check `config.json` for a test command, ask for a non-watch test command or
explicit Skip when config is absent, or keep a stored command when rebuilding
the profile. Instead it directs the agent to inspect the project-root
`.nda-harness/profile.json` for memory and `.nda-harness/config.json` for project
configuration, preserving the nested-repository ancestor merge rules, and to run
`nda-setup` when config or profile is absent or incomplete without requesting a
test command or Skip. Update
`tests/test_plugins.py::test_startup_instruction_asks_for_a_command_only_when_config_is_missing`
(and the rule assertions in it) to assert the replacement guidance and the
absence of the old command/Skip request rather than the old text.

### Git hook and packaged entrypoints

`hook_plan`'s generated pre-commit wrapper uses `set -eu` and runs only an
existing executable original `pre-commit` with the original arguments:
`if [ -x <original> ]; then <original> "$@"; fi`. It does not exec
`nda-plugin unit-check` or `.nda-harness/hooks/pre-commit`, and `hook_plan` no
longer takes or embeds a check command. Other Git events continue to pass
through to their original executable hooks as today. An original hook failure
propagates and blocks the commit; neither staging nor stash changes. Setup
rewrites an old wrapper to this form during activation.

`nda-plugin unit-check` remains an accepted CLI command and returns success
without spawning a shell, reading a test command, or failing because project
test configuration is missing or invalid. The packaged `pack/hooks/pre-commit`
and `pack/scripts/unit_check.py` exit `0` without reading `config.json`,
`profile.json`, or any command. The hook file remains executable.
Remove the stale `test_command` branch from `plugin_runtime._gate_result` so no
production helper still reasons about a configured test command.

### Documentation and repository assets

Update these live instruction and documentation surfaces so agents and users do
not ask for a test command or Skip and do not describe command execution:

- `plugin/skills/nda-setup/SKILL.md`, `session-bootstrap`, `task-prepare`,
  `context-refresh`, `context-checkpoint`, and `context-resume`
- `plugin/skills/nda-verify/SKILL.md`
- `plugin/rules/nda-harness.mdc`
- `pack/workflow.md` and `pack/context-preparation.md`
- The H-01 text in `pack/hooks/` guides, including `pre-commit.md` and the H-01
  description repeated in the other hook guides
- `README.md`, `INSTALLATION.md`, and `docs/developer-integration.md`
- `docs/setup-guide.md`
- `docs/plugin-operations.md`
- The installed-hook paragraphs in `docs/architecture.md`

The guidance should direct setup without a command prompt, state that readiness
does not depend on a test command, and describe the installed pre-commit as
chaining an existing executable hook. Keep the agent TDD policy and the
strict/fast workflow guidance intact. Specifically, remove the ask-for-command/
Skip and "configured tests must pass" claims from `README.md`,
`INSTALLATION.md`, and `docs/developer-integration.md`, and change
`nda-verify`'s "does not run configured tests" description so it does not imply
a harness-executed configured test command. In `docs/architecture.md`, update
only stale claims that the harness stores or executes a configured unit-test
command: the hook-contract unit-test-hook statement around line 154, "run
configured unit tests" in capability checks around line 170, the baseline
pre-commit unit-test-hook statements around lines 251-252, the proposed
pre-commit description/profile-command text around lines 281-291, and the
pre-commit acceptance row's unit-command/trial-test wording around lines
404-406. Do not rewrite unrelated proposal or TDD text. If a sentence in
`pack/policy.md` or plugin manifest capability wording would still tell a reader
that the harness runs a configured test command, remove that claim only; do not
expand into a terminology cleanup. Leave historical compatibility docs,
`docs/superpowers`, `plan.md`, and vendor trees unchanged.

Change this repository's `.nda-harness/config.json` to contain only
`{"schema_version": 1}`. Regenerate all client packages with:

```sh
PYTHONPATH=scripts python3 -m nda_harness.plugin_build --publish-committed
```

Do not hand-edit `packages/`.

## Acceptance mapping

| ID | Issue criterion | Expected behavior |
| --- | --- | --- |
| AC-01 | Remove the non-watch test command config | No production or packaged path stores, requests, resolves, or executes a test command. |
| AC-02 | Config remains committed project config | `.nda-harness/config.json` remains valid and committed; a present `test_command` is validated but ignored, and validation requires only schema 1 plus existing optional keys. |
| AC-03 | Setup and migration | Setup does not prompt or stay pending for a command; it writes config without `test_command`, preserves `enabled`/`workflow_mode`, migrates legacy profile memory without command conflict, and rejects supplied test-command inputs with `Conflict`. |
| AC-04 | Readiness and inspect | Readiness requires schema-3 profile with bank id and, for repos, clone-local hook activation enforced by inspect/plugin context; absent config does not block, a present config must be valid schema 1, results omit `test_command`, and legacy profiles are not ready. |
| AC-05 | Hook behavior | The pre-commit wrapper only chains an existing executable original hook with `set -eu`; `unit-check` and packaged hook scripts return success without a shell or command read. |
| AC-06 | CLI and profiles | Test-command flags and prompts are removed; CLI pack profile omits `test_command` while keeping schema/spec/task directories; verify has no unit-tests shell check and still requires the executable hook file. |
| AC-07 | Docs, hook instruction, and repository config | Runtime hook instruction, listed live docs/skills, and updated test remove command/Skip instructions and execution claims; repository config becomes `{"schema_version": 1}`; packages are regenerated, not hand-edited. |
| AC-08 | Verification | The full unit-test suite from the worktree passes, including package comparison. |

## Concrete test cases

These are planned tests; no implementation evidence has been executed for this
draft.

| ID | Setup/input | Action | Expected result | Layer / acceptance IDs |
| --- | --- | --- | --- | --- |
| TC-01 | Configs with schema 1 only, with valid `test_command`, with invalid `test_command`, extra key, wrong schema, invalid `enabled`, invalid `workflow_mode` | Validate and resolve | Valid configs succeed and resolved objects omit `test_command`; malformed configs raise `Conflict`; strict/fast checks remain. | unit; AC-02 |
| TC-02 | Parent and child configs setting/omitting `enabled` and `workflow_mode`; no config | Resolve effective config | Inner overrides outer, omitted preserves outer, defaults apply, resolved object omits command, no config yields `None`. | unit; AC-02 |
| TC-03 | Existing schema-1 config with `test_command` plus `enabled`/`workflow_mode`; repo with bank | Run setup | Config is rewritten without `test_command` and preserves enabled/workflow; ready JSON omits `test_command`. | integration; AC-03 |
| TC-04 | Schema-2 profile with bank and `test_command`, with or without a config carrying a different command | Run setup | Both migrate to schema-3 profile and schema-1 config without command, without conflict. | integration; AC-02, AC-03 |
| TC-05 | Call `configure` with `test_command=...` or `skip=True` | Attempt setup | Raises `Conflict`; files unchanged. | unit; AC-03 |
| TC-06 | Schema-3 profile with bank, no test command, and absent/`{"schema_version": 1}`/invalid config; repo with active and inactive hook; standalone context runtime inputs | Inspect, plugin context wrapper, and standalone runtime prepare | Absent config reports ready when profile and repo hook are active (`not_applicable` for non-repo), not `needs_configuration`; bare schema-1 config is valid; repo without active hook reports `needs_activation`; invalid present config raises `Conflict`/blocks; legacy profile is not ready; standalone runtime does not check hook activation and plugin context adds that blocker; result omits `test_command`. | unit/integration; AC-04 |
| TC-07 | Repo with existing executable passing/failing pre-commit hook and old wrapper | Run setup and commit | Wrapper contains only `set -eu` plus original hook chaining, has no `unit-check` or `.nda-harness/hooks/pre-commit` exec; passing commit succeeds, failing original blocks commit, staging unchanged. | integration; AC-05 |
| TC-08 | Config with a command that would create a marker, or invalid/missing config | Run `unit-check`, `pack/hooks/pre-commit`, and `pack/scripts/unit_check.py` | All exit `0` without creating the marker, spawning a shell, or reading the command. | unit/integration; AC-05 |
| TC-09 | `nda-harness` and `nda-plugin` invocations with `--test-command`/`--skip-tests`; interactive project setup | Parse options / setup | Flags are rejected; project setup shows no test-command menu and noninteractive setup needs no command flag; generated CLI pack `profile.json` has only schema/spec/task keys. | unit/integration; AC-06 |
| TC-10 | CLI pack with non-executable `pack/hooks/pre-commit`; normal CLI verify | Run install/verify checks | Non-executable hook still fails the pack requirement; normal verify runs no `unit-tests` shell check. | unit; AC-06 |
| TC-11 | Inspect repository config file and all listed live docs/skills, including README, INSTALLATION, developer-integration, nda-verify, and architecture stale-claim locations | Read files | Config is `{"schema_version": 1}`; listed instructions do not ask for command/Skip or claim harness execution of configured tests; H-01 text chains only the existing hook; unrelated proposal/TDD text and excluded trees are unchanged. | inspection; AC-07 |
| TC-12 | Regenerate packages twice and run suite from worktree | Build and `PYTHONPATH=scripts python3 -m unittest discover -s tests` | Package output matches generated sources; all tests including package comparison pass. | integration; AC-08 |
| TC-13 | Built plugin package with a project lacking config/profile | Trigger startup hook and read injected instruction; run updated `test_startup_instruction_asks_for_a_command_only_when_config_is_missing` | Instruction directs `nda-setup` without asking for a test command or Skip and without saying a stored command is kept; the updated test and rule assertions pass and no production helper reads `test_command` for gate results. | unit/integration; AC-07 |

## Hook changes

H-01 installed pre-commit now only chains an existing executable original
`pre-commit` with original arguments under `set -eu`. It no longer reads
`config.json`, runs a unit-test command through `unit_check`, or executes
`.nda-harness/hooks/pre-commit`. Existing original hook failure still blocks the
commit and the wrapper does not modify staging. Other Git hook events retain
their pass-through behavior. `unit-check` remains available as a successful
no-op CLI command for compatibility, and packaged hook scripts remain successful
no-ops. Update the H-01 description in `pack/hooks/` guides and the installed
hook documentation accordingly.

## Documentation and rollout/recovery

Update the live skills, rule, runtime hook instruction, README/INSTALLATION/
developer-integration references, workflow/context guides, setup guide, plugin
operations guide, and listed architecture paragraphs as described above. Do not
change historical compatibility docs, `docs/superpowers`, `plan.md`, or vendor
trees. Roll out by regenerating and publishing the committed client packages;
existing installs are updated through normal plugin installation.
Projects may still have a `test_command` in committed config until the next
setup rewrites it; readers ignore it and setup preserves the other config keys.
No user data or profile memory is deleted beyond discarding the obsolete legacy
command value.

## Decisions and risks

A present `test_command` remains validated to keep configuration errors visible
and preserve compatibility, but it has no behavioral effect. Keeping
`.nda-harness/config.json` avoids breaking project adoption and preserves
`enabled`/`workflow_mode` settings. Regenerated packages must be produced by the
build tool; hand edits would fail package comparison. The main compatibility
risk is stale installed wrappers or generated profiles, which existing setup
rewrites and package regeneration replaces.

## Review and implementation handoff

Spec PR or fast review draft: strict workflow; spec file prepared for review, no PR opened by the spec author.
Review reference: unset until reviewed.
Merge reference/revision: unset until merged.
Local spec matches approved revision: not yet approved; draft only.
Next action: independent spec review, then required strict approval/merge gates before implementation.
