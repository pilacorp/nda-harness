# DSH plugin verification

Verified on macOS with Node.js 24.23.0, `@deepseek-ai/dsh@0.4.0-rc.1` and pnpm 10.34.10.
Automated host tests used disposable `HOME`, `DSH_HOME` and XDG directories, synthetic
credentials, a loopback classifier and a scripted in-process model. No real model
inference ran in that suite and nothing was installed into Desktop.

## Commands and results

| Command | Result |
| --- | --- |
| `node dsh/scripts/build.mjs` | Wrote `dsh/dist/nda-harness-dsh-0.1.0.tgz` |
| `node --test dsh/tests/*.test.mjs` | 106 passed, 0 failed, 0 skipped |
| `node --test opencode/tests/*.test.mjs` | 58 passed, 0 failed, 0 skipped |
| `python3 -m unittest opencode.tests.test_pack` | 43 passed, 0 failed |
| `git diff --check` | exit 0 |

## Host contract

Observed in `dsh/tests/host.test.mjs` and checked against the installed types.

| Event | Shape used |
| --- | --- |
| `agent/created` | `{ agent, source, signal }`. Serial. The listener returns `undefined`. |
| `agent/inbox/inserted` | `{ agent, message }` |
| `agent/inbox/inserted` | `{ agent, message }`. With routing on, eligible prompts start speculative classification here and idle agents reserve `runMaintenance` synchronously. |
| `agent/inbox/claimed` | `{ agent, message, turn }`. Classification-only mode starts here. Routing mode commits one decision and may call `agent.model.select()` before `model.current()`. |
| `agent/inbox/discarded` | `{ agent, message }`. Dropped queued prompts cannot elevate a later task. |
| `system-prompt/assemble` | Runs before `agent/pre-step`, so role text is a registered section. |
| `agent/pre-step` | `{ agent, messages, turn, step, signal, modelSelection }` returns `{ kind: 'enter', messages }` or `{ kind: 'reject' }`. |
| `tools/pre-execute` | `(exec, next)` returns `allow`, `deny`, `cancel` or `ask`. |
| `tools/post-execute` | `(exec, result, next)` returns `accept` or `block`. |
| `subagent/start`, `subagent/end` | `{ id, parentSessionId, provider }` and `stopReason`. |
| `agent/status` | `{ agent, status }`. Routing restores the baseline on idle only while the plugin still owns the selection. |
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
| S-06 | Conflicting writers | Sequential fallback text and declared-file locks | Overlapping `shared.js` developers ran start/end/start/end | Not run |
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
| Route | Delayed L1 + glob continuation | Loopback Jev 190 ms | First and second requests `ask`, one classifier call, idle restore `implement` | Not run |
| Route | L2, L3 auth floor, `/develop` reset | Loopback Jev | `implement`, `plan`, `ask`, then baseline restored | Not run |
| Route | Low confidence, timeout, missing classifier | Loopback Jev | Fallback `implement` with L2 workflow | Not run |
| Route | Queued review during L1 | Scripted hold and glob | Both L1 requests used `ask`, then review used `implement` | Not run |
| Route | Manual effort change on routed alias | Scripted hold | Explicit `ask` with low effort survived idle | Not run |
| Route | Queued L3 during L1 | Scripted hold barrier | Active turn stayed `ask`; queued turn used `plan` | Not run |
| Route | Late remote-only L3 | Delayed second Jev call | Claim fallback `implement` / L2; no later mutation | Not run |
| Route | Steering, cancel, resume, manual override | Scripted host | Higher risk kept; discarded queue isolated; grok override survived | Not run |
| Route | Missing context, unsupported effort | Negative catalog fixture | Switch skipped or effort dropped; workflow still injected | Not run |
| Route | Default off, env `0`, classification off | Host profile | `implement` retained; guards unchanged | Not run |
| Route | NDA Lite explorers | Lite patch + routing on | Both children started before either ended; children not rerouted to `plan` | Not run |
| Delegate | Build / Develop classification | Fake Jev and host prompt | CSV `Build …` reached the classifier; questions, logs and recall stayed out | Not run |
| Delegate | Disjoint developers | Barrier, start/end order, real files | Two same-parent developers overlapped; `pagination.js` and `csv.js` updated; import check passed | Not run |
| Delegate | Review budget | Unit scheduler | Two logical reviews per phase per turn; technical retry kept; budget reset on the next turn | Not run |
| Route | pi-ai serialized model | Loopback OpenAI-compatible HTTP | First chat completion model `ask` | Not run |

## Verified behavior

- The archive installs into `web` and `headless`, loads, reloads without duplicate
  registrations and unloads cleanly.
- `/develop`, `/review` and `/verify` are registered and start turns. Only develop
  requests reach the classifier.
- Injected recall and child output never reached the classifier payload.
- A project `.env` cannot configure the classifier. `$DSH_HOME/.env` can.
- `NDA_DECISION_ENABLED=0` leaves write protection active.
- Removal keeps the user's patch file, model selection and other plugins.
- Imperative Build/Develop requests, including Vietnamese, reach the classifier when only classification is enabled.
- Two developers with disjoint declared files overlapped on the real host and wrote separate files.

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
- Model routing is opt-in and was verified with a scripted adapter, loopback Jev and a loopback pi-ai probe in disposable homes. The automated suite excludes Desktop and live inference. See the separate Railway routing run below.
- A remote-only L3 that Jev would detect can fall back to L2 when the queued claim cannot wait. Local payment and auth floors still raise L3.
- Image or file attachments skip a switch when the target alias does not declare that modality. That skip was not exercised with a real attachment fixture.
- Compaction failure after a model switch surfaces the host error. The plugin does not retry writes.
- A stalled reviewer has no plugin timeout. Cancellation follows the parent turn.
- Superpowers skills keep their upstream wording and tool names.
- Declared-file locks serialize `nda_delegate` writers. They do not intercept arbitrary shell writes, and DSH children share the parent workspace.
- Parallel developer execution on the host is proven with a scripted model. Whether a live model chooses to emit two disjoint `nda_delegate` calls in one response is a separate observation and was not part of this implementation run.
- Locks and review budgets live in memory and are isolated per parent session. A different parent is not blocked by another parent's declared files.
- If a developer omits `files`, or a path cannot be canonicalized, that writer runs exclusively.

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

## Live routing on Railway (2026-12-29)

A disposable DSH 0.4.0-rc.1 web profile loaded the built bundle and NDA Lite
with routing enabled. A temporary driver submitted four synthetic prompts
in one session. Jev used OmniRoute Railway directly. A local relay observed
the pi-ai chat request and forwarded its body unchanged to the same Railway
gateway. Each request returned HTTP 200, a completed SSE stream and
`ROUTE_OK`. All four idle snapshots showed `omniroute/implement`.

| Prompt | Jev confidence | Jev ms | Final workflow | Outbound alias | Chat stream ms |
| --- | ---: | ---: | --- | --- | ---: |
| README typo | 1.00 | 977 | L1 | ask | 2332 |
| Pagination | 0.34 | 399 | L2 fallback | implement | 2652 |
| Payment authorization | 0.91 | 435 | L3 | plan | 6484 |
| Fresh typo with /develop prefix | 1.00 | 462 | L1 | ask | 1765 |

One classification per turn, zero agent errors and zero tool calls. Chat
time excludes Jev. The last prompt used a literal command prefix. This run
did not exercise the Desktop command UI, queued input, memory, delegation
or edits. The aliases identify requests to OmniRoute, not upstream models.

## Manual Desktop checklist

Use a scratch repository and synthetic prompts. No uploads are required.

1. Install with the bundled launcher and confirm **NDA Harness** on the Plugins page.
2. Open a standard-preset session in the scratch repository.
3. Send `/develop Fix a typo in README.md` and check that the NDA workflow appears.
4. Send `/review` and check that an `nda-reviewer` child starts.
5. Send `/verify` and check that fresh commands are run.
6. Confirm the selected model is unchanged.
7. Remove the plugin and confirm the session list and settings remain.
