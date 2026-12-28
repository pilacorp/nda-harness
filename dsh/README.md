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
A plain coding request in English or Vietnamese is classified automatically. Start a
separate task in the same session with `/develop` to reset the previous level.

The orchestrator starts child roles with the `nda_delegate` tool. Each call creates
a fresh child session, waits for its answer and returns it.

| Role | Handoff fields | Tools |
| --- | --- | --- |
| `nda-spec-author` | `intent`, `decisions` | Read, search, skills, file edits and todos. No shell. |
| `nda-explorer` | `question` | `read`, `read_image`, `glob`, `grep`, `skill` |
| `nda-developer` | `spec`, `constraints` | Coding tools. No delegation, memory or profile changes. |
| `nda-reviewer` | `intent`, `spec`, `diff`, `tests` | `read`, `read_image`, `glob`, `grep`, `skill` |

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

Without a classifier the plugin uses L2 and raises it to the local risk floor.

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
separately if you want it. NDA Harness denies memory tools to child roles and memory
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
