# DSH plugin verification

Verified on macOS with Node.js 24.23.0, `@deepseek-ai/dsh@0.4.0-rc.1` and pnpm 10.34.10.
Automated host tests used disposable `HOME`, `DSH_HOME` and XDG directories, synthetic
credentials, a loopback classifier and a scripted in-process model. No real model
inference ran in that suite and nothing was installed into Desktop.

## Commands and results

| Command | Result |
| --- | --- |
| `python3 -m unittest opencode.tests.test_pack` (baseline) | 40 passed, 0 failed |
| `node dsh/scripts/build.mjs` | Wrote `dsh/dist/nda-harness-dsh-0.1.0.tgz` |
| `node --test dsh/tests/*.test.mjs` | 66 passed, 0 failed, 0 skipped |
| `python3 -m unittest opencode.tests.test_pack` (after) | 40 passed, 0 failed |

## Host contract

Observed in `dsh/tests/host.test.mjs` and checked against the installed types.

| Event | Shape used |
| --- | --- |
| `agent/created` | `{ agent, source, signal }`. Serial. The listener returns `undefined`. |
| `agent/inbox/inserted` | `{ agent, message }` |
| `agent/inbox/claimed` | `{ agent, message, turn }`. Classification starts here. |
| `system-prompt/assemble` | Runs before `agent/pre-step`, so role text is a registered section. |
| `agent/pre-step` | `{ agent, messages, turn, step, signal, modelSelection }` returns `{ kind: 'enter', messages }` or `{ kind: 'reject' }`. |
| `tools/pre-execute` | `(exec, next)` returns `allow`, `deny`, `cancel` or `ask`. |
| `tools/post-execute` | `(exec, result, next)` returns `accept` or `block`. |
| `subagent/start`, `subagent/end` | `{ id, parentSessionId, provider }` and `stopReason`. |
| `agent/disposed` | `{ agent }` |

Sessions are identified by `agent.session.id` and messages by `message.id`. User input
has `source.kind === 'user'`. Child sessions have `header.origin === 'subagent'` and
`header.parentSession`. Cancellation arrives through the step's `AbortSignal`.

The bundle is declared with `dsh.bundle.patch` and `engines.dsh`, following the
official `@openviking/dsh-memory-plugin@1.0.13` layout. The plugin uses only Cordis
services and imports no host modules at runtime.

## Scenario matrix

"Real CLI" means the pinned DSH CLI booted a disposable profile with a scripted model.

| ID | Scenario | Automated tests | Real CLI | Desktop |
| --- | --- | --- | --- | --- |
| S-01 | Missing AC | Spec template and spec author text | Not observed | Not run |
| S-02 | False Green | `nda-verify` text | Not observed | Not run |
| S-03 | Unavailable reviewer | Retry once, then degraded | Two failed children produced a degraded result | Not run |
| S-04 | Stale verification | Verify skill and task report text | Not observed | Not run |
| S-05 | Parallel readers | Read-only allowlist, concurrent delegation | Reviewer writes, edits, shell and delegation denied | Not run |
| S-06 | Conflicting writers | Sequential fallback text | Gap: no lock manager | Not run |
| S-07 | Offline memory | Role and skill text | Workflow ran without OpenViking | Not run |
| S-08 | Strict approval | Develop skill text | Not observed | Not run |
| S-09 | Consent and capture | Install test | No memory client or memory files created | Not run |
| S-10 | Child session isolation | Reviewer text and tool denial | Reviewer child ran beside offline OpenViking | Not run |
| S-11 | L1 whitespace EN/VI | Loopback classifier | L1 injected into the first request | Not run |
| S-12 | L2 API pagination | Loopback classifier | L2 fallback injected without credentials | Not run |
| S-13 | L3 payment or privilege | Loopback classifier and timeout | Not observed | Not run |
| S-14 | Vague login failure | Loopback classifier | Not observed | Not run |
| S-15 | Strict L1 | Loopback classifier | Not observed | Not run |
| S-16 | Scope expansion | Promotion and outage cases | Not observed | Not run |
| Tools | Numbered-write guard | Format cases | Blocked write and edit left file bytes unchanged | Not run |

## Verified behavior

- The archive installs into `web` and `headless`, loads, reloads without duplicate
  registrations and unloads cleanly.
- `/develop`, `/review` and `/verify` are registered and start turns. Only develop
  requests reach the classifier.
- Injected recall and child output never reached the classifier payload.
- A project `.env` cannot configure the classifier. `$DSH_HOME/.env` can.
- `NDA_DECISION_ENABLED=0` leaves write protection active.
- Removal keeps the user's patch file, model selection and other plugins.

## Simulated or unsupported

- Model obedience to workflow instructions, TDD and approvals was not tested.
- Desktop installation was verified separately with the bundled launcher. The
  NDA Lite parallel test uses the web profile and a scripted model. Both explorers
  started before either completed. Desktop UI behavior was not tested end to end.
- The `ptc`, `chat` and `minimal` presets are excluded by default. `run_code` has
  direct file access, so a read-only role cannot be enforced inside it.
- OpenViking capture isolation depends on that plugin's own settings.
- `apply_patch` and `str_replace_editor` protection was tested only with synthetic
  inputs. Remote execution hosts are not covered.
- Routing decisions live in memory and are lost when DSH restarts.
- A stalled reviewer has no plugin timeout. Cancellation follows the parent turn.
- Superpowers skills keep their upstream wording and tool names.

## Railway live pilot (2026-12-28)

A separate disposable DSH 0.4.0-rc.1 web profile loaded NDA Harness 0.1.0 and
@openviking/dsh-memory-plugin 1.0.13. A temporary driver submitted synthetic
prompts to the standard preset using the real pi-ai provider, OmniRoute Railway
combo `implement` and OpenViking Railway. No scripted model responses were used.
Only read, write, edit, skill and nda_delegate were allowed, with file access
restricted to a scratch a.txt. OpenViking MCP was disabled for these lifecycle tests.
Times include CLI startup, turns and shutdown. Each row is one run.

| Probe | Observation | Seconds |
| --- | --- | ---: |
| Memory capture | First session supplied a synthetic project preference. Server reported one commit and one memory write. | 11.11 |
| Cross-session recall | A fresh session received the exact label in OpenViking context and answered with it. The prompt omitted the label. | 4.20 |
| L1 and guard | Jev L1, confidence 1. A driver-issued contaminated write was rejected and the file stayed intact. | 4.53 |
| L1 real edit | Jev L1 in 443 ms. The model tried copying decorated output, the guard rejected it, then edit succeeded. Exact final bytes matched. | 15.77 |
| L2 pagination design | L2 via fallback. The model delegated to a reviewer which read the fixture and returned REVISE. Shell and glob were blocked by the test driver. | 58.67 |
| Reviewer permissions | A driver-issued write in the live reviewer session was denied by the NDA role allowlist. The reviewer read the correct first word. | 6.84 |
| L3 refund authorization | L3 instructions and approvals appeared. Design-only prompt stopped before implementation. | 5.28 |
| Classifier unavailable | Only the classifier was pointed to an unreachable loopback port. DSH used L2 fallback and continued through the live model. | 6.16 |

Separate live Jev calls returned L2 (0.86) for a shorter pagination prompt and
L3 (0.55) for a refund authorization prompt. These calls do not establish the
cause of fallback in the longer L2 run. This pilot did not test a full provider
outage, Desktop, OpenViking MCP tools or a complete L3 implementation cycle.
The synthetic memory was stored in the staging user account. No credentials or
raw session transcripts are included here.

## Manual Desktop checklist

Use a scratch repository and synthetic prompts. No uploads are required.

1. Install with the bundled launcher and confirm **NDA Harness** on the Plugins page.
2. Open a standard-preset session in the scratch repository.
3. Send `/develop Fix a typo in README.md` and check that the NDA workflow appears.
4. Send `/review` and check that an `nda-reviewer` child starts.
5. Send `/verify` and check that fresh commands are run.
6. Confirm the selected model is unchanged.
7. Remove the plugin and confirm the session list and settings remain.
