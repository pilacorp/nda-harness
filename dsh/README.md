# NDA Harness for DeepSeek Harness

`nda-harness-dsh` is a Cordis bundle that brings the NDA engineering workflow to
DeepSeek Harness (DSH) 0.4.0-rc.1. It keeps your coding model provider and does not
install or enable any memory plugin.

## Build

From the repository root, with Node.js 24.22.3 or newer for DSH 0.4.0-rc.1:

```sh
node dsh/scripts/build.mjs
```

The command prints the path of `dsh/dist/nda-harness-dsh-0.1.0.tgz`. The archive is
self-contained. It holds copies of the shared decision modules from
`opencode/plugins/nda-decision/lib/` and the NDA roles, commands, skills, templates
and Superpowers skills from `opencode/`.

## Install

### npm CLI

Install the CLI and pnpm if they are missing, then add the archive to the profile
you run. The examples use `web`.

```sh
npm install -g @deepseek-ai/dsh@0.4.0-rc.1 pnpm@10
dsh --version
pnpm --version
node dsh/scripts/profile.mjs install --profile web
node dsh/scripts/profile.mjs diagnose --profile web
dsh web
```

The equivalent DSH command is `dsh plugin --profile web add ./dsh/dist/nda-harness-dsh-0.1.0.tgz`.
The `headless` profile also loads the bundle.

### Desktop

Desktop uses the reserved `desktop` profile, which the npm CLI cannot manage. Quit
Desktop, then use the launcher bundled with the app on macOS:

```sh
DSH_DESKTOP="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
"$DSH_DESKTOP" --version
node dsh/scripts/profile.mjs install --profile desktop --dsh "$DSH_DESKTOP"
node dsh/scripts/profile.mjs diagnose --profile desktop --dsh "$DSH_DESKTOP"
```

Reopen Desktop and check that **NDA Harness** appears and is enabled on the
**Plugins** page. Desktop installation has not been exercised; see
`dsh/VERIFICATION.md` in the repository.

## Use

Start a session with the **standard** or **cordis** agent preset. That session acts
as `nda-orchestrator`.

| Workflow | Slash command | Prompt for clients without slash commands |
| --- | --- | --- |
| Develop | `/develop <task>` | `Load skill nda-develop. Develop: <task>` |
| Review | `/review [scope]` | `Load skill nda-review. Review the current intent, spec, diff, and test results.` |
| Verify | `/verify [scope]` | `Load skill nda-verify. Verify every AC with fresh command output.` |

The skill gestures `/nda-develop <task>`, `/nda-review` and `/nda-verify` also work.
A plain coding request in English or Vietnamese is classified automatically,
including imperative `Build …`, `Develop …`, `Xây dựng …` and `Phát triển …`.
Explanation questions, logs, child sessions, tool results and injected memory stay
unclassified. Start a separate task in the same session with `/develop` to reset
the previous level.

The orchestrator starts child roles with the `nda_delegate` tool. Each call creates
a fresh child session, waits for its answer and returns it. Independent readers may
run in the same turn. Developers may also run in the same turn when each call lists
disjoint `files`. DSH has no worktree isolation. Missing, overlapping, dependent or
unverified write scopes run one at a time. A parent keeps at most three children
running. Declared-file locks do not sandbox arbitrary shell writes.

| Role | Handoff fields | Tools |
| --- | --- | --- |
| `nda-spec-author` | `intent`, `decisions` | Read, search, skills, file edits and todos. No shell. |
| `nda-explorer` | `question` | `read`, `read_image`, `glob`, `grep`, `skill` |
| `nda-developer` | `spec`, `constraints`, optional `files` | Coding tools. No delegation, memory or profile changes. |
| `nda-reviewer` | `intent`, `spec`, `diff`, `tests`, optional `phase` | `read`, `read_image`, `glob`, `grep`, `skill` |

`phase` is `spec` or `code`. Each phase allows two logical reviews in one user turn,
including one recheck after a fix. Repeating the same evidence is rejected. A
technical retry when a reviewer is unavailable does not consume a second logical
review. Older reviewer calls may omit `phase`. If subagents are unavailable, the
orchestrator works directly and reports that independent review is missing.

Tool limits are enforced by a DSH tool guard. Workflow steps, TDD, approvals and
verdicts are instructions to the model. The spec, plan and task report templates are
in the `templates/` folder of the `nda-develop` skill.

## Classifier

Set these variables in the environment that launches DSH, or in `$DSH_HOME/.env`.
Values from a project's `.env` are ignored.

```sh
export OMNIROUTE_BASE_URL=https://omniroute-staging-7fc631a7.up.railway.app/v1
export OMNIROUTE_API_KEY=...   # from your secret store
```

| Variable | Default | Effect |
| --- | --- | --- |
| `NDA_DECISION_ENABLED` | `1` | `0` turns off classification only |
| `NDA_DECISION_MODEL` | `openrouter/typesafe/jev-1.16` | Classifier model |
| `NDA_DECISION_TIMEOUT_MS` | `20000` | Request timeout |
| `NDA_DECISION_MIN_CONFIDENCE` | `0.80` | Lower confidence falls back to L2 |
| `NDA_STRICT` | unset | `1` enables strict mode for every task |
| `NDA_DECISION_DEBUG` | unset | `1` logs routing outcomes without prompts or keys |
| `NDA_MODEL_ROUTING` | unset | `1` routes eligible OmniRoute tasks; `0` forces routing off |

Without a classifier the plugin uses L2 and raises it to the local risk floor.

The classifier URL (`OMNIROUTE_BASE_URL` + `/v1/systemone`) is independent of the
coding-model provider endpoint. Routing never changes provider URLs or credentials.

## Model routing

Default off. Existing sessions keep the selected coding model. Classification and
the numbered-write guard stay independent of this switch.

Opt in with `modelRouting: true` on the `nda-harness` row, or `NDA_MODEL_ROUTING=1`
in the launch environment or `$DSH_HOME/.env`. An explicit `NDA_MODEL_ROUTING=0`
wins over the plugin option. `NDA_DECISION_ENABLED=0` or `classify: false` disables
classification and routing together. Project `.env` values are ignored.

### Sync OmniRoute models

[Fetch the live OmniRoute catalog](../INSTALLATION.md#fetch-omniroute-models)
using the coding provider's key. For profiles with an explicit list, the
picker shows the configured subset. Repeat this sync when the gateway changes.

1. Back up the active profile's `cordis.patch.yml` outside Git. Locate
   `config.providers.omniroute.models` in the existing provider configuration.
2. Merge the selected gateway IDs into that list by exact `id`. Keep slashes
   in each raw ID. Use `display_name` for the label when available. Verify
   `context_length` and `max_output_tokens` before mapping them to
   `contextWindow` and `maxTokens`. If missing, check the provider's limits
   before enabling routing. Avoid copying limits from a different model.
3. Preserve existing provider settings and `allowedModels` restrictions.
   Restart the target profile, then confirm the chosen ID is available in
   the picker. A refresh alone cannot add entries to an explicit list.

### Check optional routes

The table below describes the default routing rules. Verify every target in
the active profile before enabling routing. For the default rules, keep a root
`nda-orchestrator` session on `omniroute/implement`. Eligible tasks then
use the same final NDA level for the first provider request and later tool steps:

| Final level | Model |
| --- | --- |
| L1 | `omniroute/ask` |
| L2 | `omniroute/implement` |
| L3 | `omniroute/plan` |

The catalog must advertise those aliases with a positive `contextWindow`. Optional
`routes.L1` / `L2` / `L3` rename the aliases under the same provider. Any other
selected model, including `cursor/grok-4.7-medium`, is left unchanged. Children,
titles, compaction and auxiliary requests are not rerouted.

Idle agents reserve maintenance while classification finishes, so the first request
already uses the routed alias. A queued task that is still unclassified at claim
falls back with `decide()`: local risk can still raise payment or auth work to L3,
but a remote-only L3 score that arrives late does not rewrite the committed route.
`/review`, `/verify` and non-coding turns restore the previous selection when the
plugin still owns it. A manual change during classification, generation or cleanup
wins. Missing aliases, context capacity or compatible reasoning skip the switch and
still inject the workflow. The plugin does not invent metadata or replay a failed
write.

Rollback for routing alone: set `NDA_MODEL_ROUTING=0` or remove `modelRouting: true`,
then restart DSH. Classification and write protection stay available.

## Plugin settings

Override the `nda-harness` row in the profile's `cordis.patch.yml`:

```yaml
- id: nda-harness
  config:
    classify: true
    strict: false
    writeGuard: true
    commands: true
    skills: true
    restrictDelegation: true
    presets: [standard, cordis]
    modelRouting: false
```

`restrictDelegation` hides DSH's generic `subagent` and `subagent_fork` tools from the
orchestrator so that children always get an NDA role. Set `disabled: true` on the row
to turn the whole plugin off.

## Write protection

When a `write`, `edit`, `apply_patch` or `str_replace_editor` call would store the
line-numbered display of the same file, the plugin rejects it before execution and
asks the model to retry with raw content. Read output is left unchanged.

## Memory

OpenViking stays optional. Install the official `@openviking/dsh-memory-plugin`
separately. For new and existing profiles, use the
[DSH memory defaults](../INSTALLATION.md#memory-defaults). Set
`plugin.dsh.autoRecall` and `plugin.dsh.autoCapture` to `true` and
`plugin.dsh.captureToolResults` to `false` in `ovcli.conf`. Restart DSH and
[verify capture and recall](../INSTALLATION.md#verify-memory-across-sessions).
Railway receives prompts and replies. Preserve explicit retrieval-only choices.

NDA Harness denies memory tools to child roles and memory
writes to the orchestrator. To keep child sessions out of OpenViking, set
`OPENVIKING_SKIP_SUBAGENT_SESSIONS=1` for that plugin.

## Recover and uninstall

1. Run `node dsh/scripts/profile.mjs diagnose --profile web`.
2. If `enabled` is false, remove `disabled: true` from the `nda-harness` row or
   enable the plugin on the **Plugins** page.
3. To upgrade, remove the bundle and install the new archive.
4. To uninstall, run `node dsh/scripts/profile.mjs remove --profile web` or
   `dsh plugin --profile web remove nda-harness-dsh`. Delete any `nda-harness`
   override you added to `cordis.patch.yml`.

## Tests

```sh
node --test dsh/tests/*.test.mjs
```

The host tests install `@deepseek-ai/dsh@0.4.0-rc.1` into a temporary cache and use
disposable homes. Set `NDA_DSH_HOST_DIR` to reuse an existing install directory.

## Attribution

Superpowers skills are bundled unchanged under the MIT license in
`assets/vendor/superpowers/LICENSE`.
