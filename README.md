# NDA Harness for OpenCode 2 and T3 Code

Use the [OpenCode 2 pack](opencode/README.md) to develop, review and verify changes
from OpenCode or T3 Code. T3 manages threads and worktrees. OpenCode runs the agents.
OmniRoute supplies coding models. OpenViking provides optional shared search and
personal memory.

## Get started

- [Choose a setup path](INSTALLATION.md) for OpenCode Go with the OpenViking
  plugin or manual connections to OmniRoute and OpenViking.
- [Stage the NDA workflow pack](opencode/README.md#setup-diagnose-remove) in an
  isolated home for OmniRoute-only agents. For new and existing profiles, apply the
  [OpenViking memory defaults](INSTALLATION.md#memory-defaults) to enable
  recall and capture while excluding tool results.
- [Install the DSH plugin](dsh/README.md) to use the same workflow in DeepSeek
  Harness 0.4.0-rc.1 with your existing model provider.
- [Fetch live OmniRoute models](INSTALLATION.md#fetch-omniroute-models) for OpenCode 2 and DSH.
- [Connect to Railway staging](docs/railway-staging.md) to configure an existing
  OmniRoute v2 plugin **or** the pack provider, verify credentials and roll back.
- [Understand the architecture](docs/architecture.md) to see which checks run in code
  and which depend on agent instructions.

## Daily workflow

Select `nda-orchestrator` and use [develop](opencode/commands/develop.md),
[review](opencode/commands/review.md) or [verify](opencode/commands/verify.md).
Each command file includes a prompt for clients without slash commands.

| Level | Development and review |
| --- | --- |
| L1 | Record intent, acceptance criteria and a short plan inline. Implement and verify directly. |
| L2 | Write a short spec and checklist. Run one independent code review. |
| L3 | Write a detailed spec and plan. Obtain independent spec and code reviews. |

Autonomous mode is the default. Strict mode retains explicit approvals at every level.
The [decision plugin](opencode/docs/decision-plugin.md) chooses a level for new coding
tasks. Review the [scenario matrix](opencode/docs/scenario-matrix.md) for coverage.

## Verification

Run from the repository root with Python 3, Node.js and OpenCode 2 installed.
The full suite uses isolated homes and may download the pinned OpenViking plugin.

```sh
python3 -m unittest opencode.tests.test_pack -v
```

For a local check without starting OpenCode, run the following command.

```sh
python3 -m unittest opencode.tests.test_pack.PackLayoutTests opencode.tests.test_pack.ExampleTests
```

See the [verification report](opencode/VERIFICATION.md) for observed behavior and the
[live checklist](opencode/docs/live-checklist.md) for checks that need a real session.

Build and test the DSH plugin with the following commands. The tests install the
pinned DSH CLI into a temporary directory.

```sh
node dsh/scripts/build.mjs
node --test dsh/tests/*.test.mjs
```

See the [DSH verification report](dsh/VERIFICATION.md) for results and gaps.
