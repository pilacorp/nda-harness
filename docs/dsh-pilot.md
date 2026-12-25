# DSH pilot · Phase 6

Build: DeepSeek Harness Desktop `0.3.0-rc.4`.
This file records Task 6 filtered evidence. Fixture `PASS` is not production enablement. Schema-byte reduction is a control measurement only.

Statuses: `PASS`, `FAIL`, `BLOCKED`, `NOT_RUN`.

## Focused oracles

Reproduce:

```sh
node --test tests/dsh/benchmark.test.mjs
```

| Observation | Status | Evidence |
|---|---|---|
| `missingUsageIsUnknown` | PASS | Missing input usage, missing cached usage, and a missing usage object stayed `unknown`. A claimed cache hit with missing usage stayed `unknown`. Present numeric usage reported input `18` and cached `7` in the focused fixture |
| `mixedPhysicalModelsRejected` | PASS | Two physical model ids were rejected. The same physical model on two arms was accepted. Combo or route name `implement` was not treated as a physical model id |
| `report.mjs` grouping | PASS | Rows grouped by build, task, physical model, arm, cache, and recall. Two physical models stayed in separate summary rows |
| Present-usage redaction | PASS | Observed input `21` and cached `8` remained. Prompt, code, credential, auth token, and header fields were absent |
| Missing-usage redaction | PASS | Input, cached, and cache hit stayed `unknown`. No secret was emitted. Counts were not filled with `0`, `false`, or a cache hit |

## Schema control

Reproduce, offline, from this worktree:

```sh
node /Users/nhatnp/Desktop/Projects/harness/benchmark-tools.mjs
```

`--live` was not passed. OmniRoute variables were unused.

| Arm | Schema-change count | `toolBytes` | Label |
|---|---|---|---|
| static | 0 | 20394 | schema control |
| level | 2 | 10570 | schema control |
| phase | 4 | 8885 | schema control |

These bytes are a schema control. They were not used to choose static vs level vs phase tools.

## Live Desktop and T3/OpenCode

| Observation | Status | Reproduce | Reason |
|---|---|---|---|
| Live Desktop performance | NOT_RUN | not run | team thresholds unlocked |
| T3/OpenCode comparison | BLOCKED | `command -v t3`; T3 app absent; `/Applications/OpenCode.app` present | T3 Code is not installed. OpenCode alone is not the T3/OpenCode arm |
| Current DSH vs NDA live timing | NOT_RUN | not run | team thresholds unlocked; live comparison requires the same locked commit, task, prompt, network, and physical model |
| Role-selection vs coding-speed | NOT_RUN | not run | live run not allowed while thresholds stay unlocked |
| Recall on/off and cold/warm arms | NOT_RUN | not run | live run not allowed; cache hit stays `NOT_RUN` without a permitted real gateway |
| Sample count / p50 / p95 | NOT_RUN | not run | locked protocol is absent, so p50/p95 stay uncomputed |
| Input and cached tokens on live Desktop | NOT_RUN | not run | live Desktop benchmark was not run |
| TTFT, acceptance time, human wait, pass rate, rework, retry, permission errors, peak disk | NOT_RUN | not run | live Desktop benchmark was not run |

When a live run is later allowed, each compared arm must use the same commit, task, prompt, network condition, and physical model. Role-selection results stay in a separate table from coding-speed results. Recall on/off and cold/warm stay separate arms. Human wait time is recorded apart from agent runtime. Missing usage stays `unknown`. Present numeric usage keeps the observed input and cached numbers.

## Covering tests

| Command | Status | Reason |
|---|---|---|
| `node --test tests/dsh/*.test.*` | FAIL | 261 passed, 1 failed. `tests/dsh/host-logic.test.mjs` is pre-existing: this worktree `.git` is a file, so `.git/config` is `ENOTDIR` |
| `PYTHONPATH=scripts python3 -m unittest discover -s tests` | PASS | 516 tests, OK |
| `PYTHONPATH=scripts python3 -m unittest discover -s tests -p test_dsh_runtime.py` | PASS | 7 tests, OK. Assembly/drift only; this does not close package lifecycle |

## Package lifecycle observations

Issued isolated home and profile. Never `~/.dsh` or `--profile desktop`.

```sh
ISSUE_JSON=$(node experiments/dsh-probe/run.mjs --issue)
# export DSH_HOME and --profile from ISSUE_JSON; never use ~/.dsh or profile desktop
node experiments/dsh-probe/pilot.mjs
```

Observed issued run: `DSH_HOME=/var/folders/xh/0z_70phd7m33j81g9dpqtysc0000gn/T/nda-probe-dsh-hQ4kce`, profile `probe-1520af9c`. Bundles were temporary `@local/nda-harness` revisions A and B. CLI: `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`.

Real `~/.dsh/profiles/desktop` hashes before and after:

| File | SHA-256 |
|---|---|
| `package.json` | `f9ecad799db91c3b2cbf2a6ab692ac15c24d4dc80d7060de9bd3c4555522dbf0` |
| `cordis.yml` | `c300dcf2ebc5f02062d6591268d29d3db6fe45e0cb138f5467276fe2ba06076e` |
| `cordis.patch.yml` | `d52c36fa706c45065f5bc1808bbc54024be2857dd133332042c080f29f35cbeb` |
| `pnpm-lock.yaml` | `da49b1542680e058001ae256e155b8d520e4a3483a91bc1b351853df59bf0b2b` |

Hashes stayed unchanged.

| Check | Status | Reproduce | Reason |
|---|---|---|---|
| Clean package | PASS | `DSH_HOME=/var/folders/xh/0z_70phd7m33j81g9dpqtysc0000gn/T/nda-probe-dsh-hQ4kce /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh plugin --profile probe-1520af9c add <bundle-A>` | Empty issued profile installed revision A; dump and live Host showed each NDA row once |
| Upgrade | PASS | `DSH_HOME=/var/folders/xh/0z_70phd7m33j81g9dpqtysc0000gn/T/nda-probe-dsh-hQ4kce /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh plugin --profile probe-1520af9c add <bundle-B>` | Revision B replaced A; one NDA row set remained; task artifact stayed readable |
| Uninstall | PASS | `DSH_HOME=/var/folders/xh/0z_70phd7m33j81g9dpqtysc0000gn/T/nda-probe-dsh-hQ4kce /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh plugin --profile probe-1520af9c remove @local/nda-harness` | NDA package removed; dump had no NDA rows; live Host did not reload NDA |
| Rollback | PASS | `DSH_HOME=/var/folders/xh/0z_70phd7m33j81g9dpqtysc0000gn/T/nda-probe-dsh-hQ4kce /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh plugin --profile probe-1520af9c add <bundle-A>` | Revision A reinstalled after B; recorded revision matched A; checked task artifact stayed readable |
| Already-open session | PASS | `DSH_HOME=/var/folders/xh/0z_70phd7m33j81g9dpqtysc0000gn/T/nda-probe-dsh-hQ4kce /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh --profile probe-1520af9c --no-open --port 0 --host 127.0.0.1` | GUI started session `session-83e1351f-30da-436e-9139-e88f1ab361b4` on issued profile `probe-1520af9c` and kept it open through NDA reload; NDA rows stayed unique |

`<bundle-A>` and `<bundle-B>` are the temporary assembled directories from that issued run. A later reproduce issues a new home and reassembles A and B. Phase 0A probe uninstall and `tests/test_dsh_runtime.py` do not close these checks.

## Rollout stop observations

Reproduce:

```sh
node --test tests/dsh/benchmark.test.mjs
```

Each class is a separate fixture. Closing a fixture capability does not flip a production flag.

| Stop class | Status | Reason |
|---|---|---|
| Permission breach | PASS | Out-of-scope fixture write was observed, then the stop path ran. A later capability write and a later lease were refused. Artifacts stayed. Selected bundle matched checked revision A. Production L1 and arbitrary shell stayed off |
| Lost diff/index | PASS | Fixture held an uncommitted developer diff and a staged index. A restore/apply was offered on a copy and would have dropped both. The fixture refused that restore. Diff and index remained. Later capability write and lease were refused |
| Wrong user/peer | PASS | Fixture recall named a different user and peer. The mismatched response was dropped. Stop path ran. Later capability write and lease were refused. Production Direct MCP stayed off |
| Repeated side effects | PASS | The same lease was applied, succeeded, then applied a second time. Stop ran on that duplicate. Later capability write and lease were refused. No circuit-breaker count was used |
| Broken state | PASS | Fixture store was unreadable. Stop path ran. Later capability write and lease were refused. Artifacts stayed. Selected bundle matched already-checked state |
| Restore older backup | PASS | Newer durable revision `4` stayed in place. Older backup revision `3` was refused |

## Rollout decisions

Open order: Main/SDD, then delegation, then parallel write, then recall, then capture, then Skill Hub. A capability opens only when its related evidence is `PASS`.

| Capability | Related evidence | Decision |
|---|---|---|
| Main/SDD L1 and arbitrary shell | Phase 0B `FAIL` | stay off |
| Delegation / Decision | Phase 0C `BLOCKED`; production Decision off | stay off; local spawn only |
| Parallel write | Phase 0D `FAIL` | stay locked |
| Recall / Direct MCP | Phase 0E cache hit `NOT_RUN`; production Direct MCP off; OV08 `BLOCKED` | stay off |
| Capture | Task 5B stopped | stay off |
| Skill Hub | Task 5C skipped | stay off |

Production flags remain: `enableL1=false`, `grantArbitraryShell=false`, `parallelWrite=false`, `enableDecision=false`, `directMcp=false`, `capture=false`, `skillHub=false`.

No credential, auth token, prompt, code, or header is recorded here.
