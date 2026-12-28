# Verification report

Date: 2026-12-28
Scope: offline and isolated CLI checks for the opt-in pack in `opencode/`, including the local `nda-decision` plugin, Jev System One client, deterministic risk floor, workflow routing, and the numbered-write guard.
Active OpenCode profile, personal secrets, live OmniRoute, live OpenViking, live Jev, T3 model calls, uploads of real data, and publication were not used.

## Inventory

| Component | Version or revision | Source |
| --- | --- | --- |
| OpenCode | `v2.5.1` | `/opt/homebrew/bin/opencode` → `/Applications/OpenCode.app/Contents/Resources/opencode-cli`; app bundle `2.5.1` |
| T3 Code | `v0.1.18` | `~/.local/bin/t3` and `T3 Code (Beta).app` |
| Superpowers skills | `bb92a77741419a4ab5f06e711a283343f1ada0c3` | Vendored copy already in this repo; OpenCode plugin omitted |
| OpenViking plugin | `@openviking/opencode-plugin@2026.12.25` | npm `latest` on 2026-12-28; source commit `f0b6cdcd98aa08606d2037ca0ca7e2b34e75b9fe` |
| Decision plugin | local `nda-decision` | `opencode/plugins/nda-decision` |
| OpenViking target | team guide `v0.5.10`; documented server example `https://ov.pila.vn` | `openviking-team-guide.md`; `ov` CLI not installed |
| OmniRoute | gateway binary not installed | Isolated tests used a loopback fake for `/v1/systemone` and `/v1/chat/completions` |
| Python | `3.12.16` | local |
| Node | `v24.23.0` | local |

Upstream docs and source checked:

- https://opencode.ai/docs/config
- https://opencode.ai/docs/plugins/
- https://opencode.ai/docs/build/plugins
- https://opencode.ai/docs/build/plugins/server
- https://opencode.ai/docs/mcp-servers
- https://opencode.ai/config.json
- https://docs.openviking.ai/en/agents/opencode
- published package `@openviking/opencode-plugin@2026.12.25` (`lib/v2-plugin.mjs`)
- installed `@opencode/plugin` types from the OmniRoute plugin cache

Observed host contract used by this pack:

- OpenCode 2.5.1 schema uses `plugins`, not V1 `plugin`.
- Local plugin directories load from a `plugins` path. `session.hook("prompt")` is the earliest admission hook. `session.hook("context")` injects system instructions before the orchestrator model call.
- Commands that submit through `session.prompt` run the prompt hook. Synthetic, shell, compaction, and move controls do not.
- The model can disregard injected instructions. Workflow gates remain advisory.
- Official OpenViking plugin `setup()` still registers bundled MCP as `node .../servers/mcp-proxy.mjs`.

## Commands and results

Red run for decision selection and routing, after tests and before plugin implementation:

```text
node --test tests/decision.test.mjs
tests 21
pass 4
fail 17
```

Green run:

```text
node --test tests/decision.test.mjs
ℹ tests 21
ℹ pass 21
ℹ fail 0
```

Pack tests after plugin, installer, and workflow updates:

```text
python3 -m unittest opencode.tests.test_pack -v
Ran 34 tests in 7.681s
OK
```

Example tests:

```text
cd opencode && python3 -m unittest example.test_normalize -v
Ran 2 tests in 0.000s
OK
```

Clean temporary copy `/tmp/nda-oc-clean-ZoXT`:

- Pack tests: `Ran 34 tests in 7.291s` / `OK`.
- Example tests: `Ran 2 tests` / `OK`.
- Decision tests: `pass 21`.
- Preview wrote nothing and named `nda-decision`.
- `--apply` staged `nda/plugins/nda-decision` and `plugins: ["@openviking/opencode-plugin@2026.12.25", "./nda/plugins/nda-decision"]`.
- Diagnose reported the official plugin, `nda-decision`, and `coding remains usable` without printing secrets.
- Isolated `opencode models --standalone` listed only `omniroute/main`, `omniroute/small`, `omniroute/specialist`.
- `remove.sh --apply` restored the isolated home.

Isolated host run against a loopback fake gateway, synthetic credentials only:

- `opencode run --standalone --agent nda-orchestrator --model omniroute/main "Collapse whitespace in one existing label helper"` returned `fixture-ok`.
- Server logs showed `loading plugin` for `nda-decision` and `@openviking/opencode-plugin@2026.12.25`.
- The fake gateway received one `POST /v1/systemone` with Bearer auth and sanitized task text.
- The orchestrator `fixture-main` request contained `NDA workflow L1`.
- The title request did not receive the L1 workflow block.
- `opencode plugin list --standalone` still printed `No plugins found` and can exit before load logs. Load evidence came from `opencode run`.

Active profile check: `~/.config/opencode/opencode.json` mtime stayed `1798435319.6485126`. Model remained `omniroute/implement`. Plugins remained the OmniRoute plugin plus `@openviking/opencode-plugin@2026.12.25`. Existing aliases `implement` / `plan` / `ask` were not rewritten.

## Observed OpenCode 2.5.1 behavior

- Isolated `HOME` is honored.
- A local plugin path under the isolated config directory loads without `plugin add`.
- `opencode run` reads extra prompt text from stdin when stdin is not closed. Isolated fixtures must pass a closed stdin.
- Prompt admission can see `/develop`, the develop fallback prompt, and a plain coding request as `event.prompt.text`.
- Child sessions expose `parentID` through `session.get`.
- `plugin list` remains an unreliable load signal.

## Unverified live steps

See `docs/live-checklist.md` and the T3 pilot checklist in `docs/decision-plugin.md`. Still required:

1. T3 model picker shows OmniRoute aliases after Refresh provider status.
2. A tool call and a child task complete through OmniRoute, with gateway logs.
3. Forced gateway failure does not fall back to a direct provider.
4. Live Superpowers skill load in a model session.
5. OpenViking user-key auth, bundled MCP search, and shared repository search.
6. Personal memory extraction and recall across two sessions with a synthetic marker.
7. Child-session capture observation.
8. Live Jev System One classification through OmniRoute.
9. T3 plain-prompt arrival and model obedience to injected L1/L2/L3 instructions.
10. Disable/rollback on a live isolated profile after a real plugin load.

## Limitations

- No live model, gateway, Jev, or memory server was contacted.
- Reviewer timeout and workflow gates are instructions, not runtime enforcement.
- The model may disregard injected workflow text.
- OpenCode cannot give each subagent a separate OpenViking identity.
- Plugin hooks can capture child sessions even when reviewer OpenViking tools are denied.
- Known OpenCode fallback race: issue 66110.
- Rollback is independent of DSH and only removes pack-staged files from an isolated home.
- Server-side memories already committed are not deleted by pack rollback.
- Previously installed isolated packs must be removed before staging `nda-decision`.
- Live T3 pilot metrics were not collected.

## Follow-up rollback checks

Removal must not delete an unrelated project skill, and installation must not overwrite an existing agent. The installer still checks for collisions before writing and restores original configuration from a private per-file manifest. Repeated installation and removal are covered. Setup preserves unrelated plugins, MCP servers, and existing OmniRoute aliases. The decision plugin is staged only into the isolated global config tree and is removed with the pack manifest.

## Follow-up verification

A rerun exposed a fixture credential literal in this report. It was removed without changing the credential scan. Regression checks now cover skipped small talk, a review command after development, explicit new-task reset after L3, no raw task in plugin storage, and authentication changes mentioning a label.

- Node decision suite passed 22 tests.
- Python pack suite passed 34 tests, including the isolated OpenCode 2.5.1 run against a loopback gateway.
- The host test checks instruction injection before the first model response. It does not prove model compliance, live Jev credentials, or T3 behavior.

## Numbered-write guard

OpenCode 2.5.1 hook and display checks used an isolated home, a loopback fake model, and synthetic files only.

Observed native contract:

- `read` display is `Read file <path>, lines <start>-<end>` plus `<line>: <content>`.
- `write` input is `{ path, content }`. `edit` input is `{ path, oldString, newString }`.
- `execute.after` replacement of `event.result.content` is what the next model request receives.
- Throwing from `execute.before` returns a tool error to the model and leaves the original file bytes unchanged.

Red run for the numbered-write suite, after tests and before the guard implementation:

```text
node --test tests/numbered-write.test.mjs
tests 5
pass 0
fail 5
```

Green runs after implementation:

```text
node --test tests/decision.test.mjs tests/numbered-write.test.mjs
ℹ tests 38
ℹ pass 38
ℹ fail 0
```

```text
python3 -m unittest opencode.tests.test_pack -v
Ran 40 tests in 17.009s
OK
```

```text
cd opencode && python3 -m unittest example.test_normalize -v
Ran 2 tests in 0.000s
OK
```

Isolated CLI evidence with `NDA_DECISION_ENABLED=0`:

- A complete read of `sample.py` reached the model as raw source, without a `Read file` header.
- A clean write landed on disk.
- A write of the decorated read plus an insertion left `ORIGINAL_BYTES\n` unchanged and returned retry guidance.
- An edit whose `newString` was a one-line replacement of the decorated read left the original source unchanged.
- Legitimate numbered prose, nested numbered source, and CRLF writes succeeded.
- A partial truncated read stayed decorated and was not expanded to the full file.
- An unrelated file write succeeded.
- A child `nda-developer` session that wrote the decorated read was blocked and left the original bytes intact.

These checks do not verify live OmniRoute or Cursor transformations. Truncated reads stay decorated. The guard does not strip numbered text and does not persist raw source.

## Live integration follow-up

The personal OpenCode profile used an authenticated OmniRoute integration instead of an exported key. An isolated unit test checks that a stored key is paired only with the HTTPS URL from the personal provider configuration. OpenCode 2.5.1 standalone returned a live Jev L1 result in 4793 ms. Two T3 starts were interrupted while classification was on the prompt admission path. The first recorded a 5001 ms fallback and the second a 4762 ms L1 decision at 0.98 confidence. Neither reached implementation.

The prompt hook now starts classification and returns. The model context hook waits for the decision. A regression test holds the classifier response until after prompt admission. The updated Node suite passed 24 tests and the Python pack suite passed 34, including isolated host injection. These checks do not by themselves verify live T3 completion.

### Live T3 result for normalize_label

On 2026-12-28 T3 ran the same behavior change in separate disposable repositories via OpenCode 2.5.1 and omniroute/implement. Elapsed time is OpenCode creation to idle for each completed run, excluding setup and aborted attempts.

| Workflow | Elapsed | Native child sessions | Workflow documents | Final tests |
| --- | ---: | ---: | ---: | ---: |
| Original full workflow | 1238.36 s | 7 | 3 | 2 passed |
| L2 after 5005 ms classifier timeout | 311.75 s | 2 | 2 | 8 passed |
| L1 with a pilot-only 20 s timeout | 79.64 s | 0 | 0 | 7 passed |

The L1 run recorded Jev confidence 1.0 and 13113 ms latency. A transient test-file edit produced a syntax error. This did not count as Red. The next run failed four assertions on the baseline implementation. Both subsequent runs passed with test digest 1adac7c65c1b unchanged. Independent replay on the baseline reproduced four failures. Fresh final verification passed all seven tests. The original test and runner were preserved. The session had no subagent tool calls.

Only one completed run per workflow. Prompts and test coverage varied. The original review required manual verdict reconciliation. These timings do not establish a general speedup. The extended timeout and pilot-only event logging were removed from the active plugin. The pilot used a 5000 ms default. After the pilot, the default was raised to 20000 ms with the same L2 fallback.

### Numbered write guard follow-up (2026-12-28)

All 40 Node tests and 40 Python tests passed, including session isolation and partial-read coverage. OpenCode 2.5.1 with the installed plugin in an isolated profile and a local mock provider returned clean full-file content, accepted a clean write and preserved the original bytes on a decorated write. The decision classifier was disabled in this probe.

In-memory replay of four decorated write inputs and preceding reads from three earlier T3 sessions blocked all four. This replay did not contact the live OmniRoute provider or exercise shell writes.
