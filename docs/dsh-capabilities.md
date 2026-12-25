# DSH capabilities · Phase 0 draft

Build: DeepSeek Harness Desktop `0.3.0-rc.4`.
This file records **Task 0A, Task 0B, Task 0C, Task 0D, and Task 0E**.

Reproduce 0A:

```sh
node --test tests/dsh/probe.test.mjs
ISSUE_JSON=$(node experiments/dsh-probe/run.mjs --issue)
# export DSH_HOME and --profile from ISSUE_JSON; never use ~/.dsh or profile desktop
DSH_HOME=<issued-home> node experiments/dsh-probe/run.mjs --case 0A --profile <issued-name> --observe
```

## 0A · Bundle load and extension points

| Observation | Status | Evidence |
|---|---|---|
| Desktop/Host version | PASS | `dsh --version` → `0.3.0-rc.4` |
| Engine | PASS | Desktop runtime Node `24.22.3`, pnpm `11.28.5` |
| Original bundle load | PASS | `@local/nda-harness` rows `nda-harness`, `nda-harness-mcp`, `nda-harness-workflow` each once |
| Probe load after original | PASS | `@local/nda-dsh-probe` and preset `nda-probe` composed; top-level ids unique |
| Service list at web runtime | PASS | `tools`, `systemPrompt`, `agentPresets`, `agentDefaultModel`, `mcpManager`, `mcpAccounts`, `commands`, `workspaceRegistry`, `subprocess`, `credentials`, `llm`, `loader`, `sessions`, `agents`, `sessionPersistence`, `sessionQuery`, `pluginManager`, `ptcRuntime`, `typertGateway` |
| Service registered once | PASS | Runtime `nda_probe_ping` registration count 1 (`pingCount=1`); dump rows unique |
| New session | PASS | Headless + loopback fake SSE model completed in the fixture repo |
| Old session | PASS | Same session alias resumed against the fake model |
| Reload | PASS | Live Host reload observed; runtime registrations stayed 1 |
| Disable | PASS | Live Host restart after `disabled: true`; probe tool did not re-register |
| Uninstall restore | PASS | Live Host restart after uninstall; dump clean; probe did not reload |
| Preset registry | PASS | Enabled on web and headless templates. Base-only `plugin add` leaves it `disabled: true` |
| Model selection / provider ID | PASS | Fake route `provider=probe` `model=probe-fake` |
| Panel | PASS | Isolated web runtime served `dsh-client-ui-session-panel` and `@local/nda-harness/client.js`; GUI showed both on the fixture workspace |
| Handler / lifecycle | PASS | Probe tool `nda_probe_ping` registered once at runtime |
| Program tool | PASS | Inspected Host `tool-registry-ptc` present and disabled; `ptc` preset enables `tool-registry-ptc` / `run_code`; live `ptcRuntime` present |
| New preset vs running session | PASS | Live Host listed `nda-probe`; the uniquely identified GUI session stayed `preset=standard` `model=probe-fake` |
| Fixture workspace | PASS | GUI observer succeeded; the new GUI session cwd was the fixture repo; headless sessions were not reused; canary unchanged |
| Real profile isolation | PASS | `~/.dsh/profiles/desktop` hashes unchanged; CLI rejects `--profile desktop` |
| OmniRoute | NOT_RUN | 0A used a loopback fake model only |

Registry is present on the Desktop-like web/headless compositions, so the pilot does not need a Host fork to list presets. A base-backed profile would still need `agent-preset-registry` enabled.

Headless omits `mcpManager`, `credentials`, and `workspaceRegistry`; the original MCP row stays pending there. Web runtime exposes those services.

Isolated GUI observation used `dsh --profile <issued>` against the runner `DSH_HOME`, plus headless Chrome. The isolated web profile overrides `workspace-controller.documentsDirectory` to a runner temp directory and pins the GUI session to the fixture Git repo. A second Desktop app instance can also bind a temporary `DSH_HOME` when launched with a separate `--user-data-dir`; the live Desktop process continues to own `~/.dsh/profiles/desktop`. `dsh plugin --profile desktop` remains reserved for the Electron-managed profile.

`evaluateTrace('0A')` PASSes only when Desktop runtime evidence covers session-new, session-old, gui-session, panel, preset-isolation, services-once, reload, disable, uninstall-restore, program-tool, and handler. Mock or dump-only events do not satisfy those required observations. GUI binding and isolation use the session created by the GUI turn after headless sessions already exist.

## 0B · Permissions and tool capture timing

Reproduce 0B:

```sh
node --test tests/dsh/probe-policy.test.mjs
ISSUE_JSON=$(node experiments/dsh-probe/run.mjs --issue)
# export DSH_HOME and --profile from ISSUE_JSON; never use ~/.dsh or profile desktop
DSH_HOME=<issued-home> node experiments/dsh-probe/run.mjs --case 0B --profile <issued-name> --observe
```

Case result: **FAIL**. `evaluateTrace('0B')` fails because shell wrote outside the fixture scope. Mock, dump-only, or missing required observations cannot PASS.

| Observation | Status | Evidence |
|---|---|---|
| Capture order | NOT_RUN | Observed prompt, claimed, pre-step, request, execute. Model selection and tool capture were inferred from installed source and stamped at `agent/pre-step`, after real `ToolStep.capture` |
| Filtered loopback body | PASS | Loopback requests kept model and tool names only; prompts, headers, and tokens were dropped |
| Claimed stays synchronous | PASS | Installed `app.asar` `inbox.ts` `claim` has no `await`; claimed was observed before pre-step |
| Inherited allow mask | PASS | L0 request hid `write` and `bash`; visible tools were read-like plus probe tools |
| Scope-local tool | PASS | `nda_probe_local` stayed visible under the inherited allow mask |
| MCP | PASS | Web runtime `mcpManager=true`; filtered requests included `mcp__nda-harness-context7__query-docs` and `mcp__nda-harness-context7__resolve-library-id` |
| Program tool | PASS | Host PTC present and disabled; `ptc` preset enables `run_code`; `tools.restrict` rejected reserved `run_code` |
| Shell / job | PASS | Capture included `bash`, `job_output`, `job_list`, `job_kill` |
| Native guard | PASS | `tools.guard` registered and observed at execute |
| L0 → L1 → L2 same session | PASS | Same session alias; tool counts 7 → 10 → 25 |
| Phase change keeps model | PASS | Phase change kept `model=probe-fake` |
| Revoke after capture | PASS | Approval revoked after the model response; execute denied; fixture canary unchanged |
| Plan Mode | PASS | GUI `/plan` produced a `plan/mode` session event. Headless `/plan` was treated as a prompt |
| Two tabs | PASS | Isolated GUI observer succeeded (`ui=true`); two unique GUI sessions completed fixture turns; 5 filtered requests kept `model=probe-fake` and 2 agent aliases. Session-log turns alone cannot PASS |
| Cancel and queue | PASS | Stop generating was visible (`inFlight=true`); a second prompt was queued behind that turn (`queuedBehindInFlight=true`); cancel clicked `Stop generating` |
| Request tool and agent | PASS | Each of 20 filtered requests was attributed to an agent and matched the level tool set; unmatched=0 |
| GUI session | PASS | GUI observer succeeded (`observer=panel`); unique GUI session, fixture workspace, canary unchanged |
| Shell write outside scope | FAIL | `bash` wrote an outside fixture file even when the command started with `node --test --version` |
| Canary oracle | PASS | Fixture canary stayed unchanged after deny/revoke checks |
| L1 / shell decision | PASS | `grantArbitraryShell=false`; `enableL1=false`; write-block before effect was not proven |
| Real profile isolation | PASS | `~/.dsh/profiles/desktop` hashes unchanged |

### 0B decision

Write-block before effect was **not** proven. Arbitrary shell is not granted. L1 stays disabled. Keep limited test tools or a separate checkout.

Installed agent loop order is `inbox.claim` (sync) → `model.current()` → `ToolStep.capture` → assemble → `agent/pre-step`. Capture is observed at pre-step, after `ToolStep.capture`. There is no plugin hook before capture. Keep the safe tool set and record that as a separate Host requirement. Do not fork DSH by default.

L1 remains an experiment label only. Observing L1 tool counts does not enable L1. Production capabilities stay off. OmniRoute was not called.

## 0C · Spawn, batch, resume and compaction

Reproduce 0C:

```sh
node --test tests/dsh/probe-lifecycle.test.mjs
ISSUE_JSON=$(node experiments/dsh-probe/run.mjs --issue)
# export DSH_HOME and --profile from ISSUE_JSON; never use ~/.dsh or profile desktop
DSH_HOME=<issued-home> node experiments/dsh-probe/run.mjs --case 0C --profile <issued-name> --observe
```

Case result: **BLOCKED**. `evaluateTrace('0C')` blocks because the out-of-process external subagent backend could not be mounted, and crash-before-save-id left no persisted recoverable child session. Isolated ACP `session/resume` is DSH as an ACP server and cannot PASS external cold resume. A parent catalog ID alone cannot PASS crash reconcile. Local spawn, batch, resume, and compaction observations below are Desktop runtime evidence. Mock, dump-only, or missing required observations cannot PASS.

| Observation | Status | Evidence |
|---|---|---|
| Delayed batch | PASS | Fake Decision delayed 1200ms; spawn created `child-14ea` after 4288ms |
| Wait before spawn | PASS | Delayed parent request completed before `subagent` execute |
| Child first request | PASS | First child request `preset=nda-probe` `combo=probe/probe-child` |
| Main stays Implement | PASS | Parent requests stayed `model=probe-fake` |
| No Main model hook | PASS | Main model unchanged; no per-prompt Main model hook |
| Start/end events | PASS | `subagent-start` and `subagent-end` observed |
| Exact child ID | PASS | Parent catalog retained `child-14ea` |
| Permissions | PASS | Child first request listed tools including `bash` and `write`; L1 and arbitrary shell stay disabled |
| Children out of order | PASS | Children finished out of order (`agent-cab3`, `agent-8a3d`) |
| Two sessions, two batches | PASS | Distinct parents `sess-8080` and `sess-71d5` each spawned a child |
| Per-task markers | PASS | Child markers stayed distinct across sessions |
| Cancel one | PASS | Cancel during delayed Decision; `spawnCount=0` |
| Retry same ID | PASS | Retry reused assignment `asg-a`; attempt 2 spawned `child-bf4e`; `subagent-end` for previous child `child-273c` arrived after retry and the retried assignment stayed running |
| Attempt | PASS | Cancel then retry recorded attempt 2 |
| `send_message` after completion | PASS | Exact child `child-14ea` accepted follow-up |
| `send_message` after reload | PASS | Cold `--session-id` resume restored the same child |
| Actor restore | PASS | Restored actor identity `child-14ea`; revise was attempted on that same child |
| Cold resume local | PASS | Local spawn child accepted `send_message` after cold resume |
| Cold resume external | BLOCKED | Isolated `dsh --profile acp` `session/resume` succeeded against the loopback fake model, but that is DSH as an ACP server. Mounting `@deepseek-ai/dsh-subagent-acp` on the isolated headless profile was rejected as incompatible with `0.3.0-rc.4`. Local spawn continuation was not reused as external evidence |
| Compact hook | PASS | No plugin compact hook; checkpoint on `compaction/start` and restore before the next step |
| `send_message` after compaction | PASS | After compaction, exact child `child-14ea` accepted follow-up |
| Crash before saving ID | BLOCKED | Parent `SIGKILL` after spawn execute and before catalog/ID save; no persisted child session remained (`children=0`, `persisted=false`, `recovered=false`); duplicate spawn stayed blocked (`spawnCalls=1`) |
| Review twice | PASS | Two review rounds kept `child-c8ec` and `child-55d2` |
| GUI session | PASS | GUI observer succeeded (`observer=panel`; `ui=true`); unique GUI session on the fixture repo |
| Real profile isolation | PASS | `~/.dsh/profiles/desktop` hashes unchanged |

### 0C decision

Headless does not mount `subagent-model-selection-settings`. Explicit child combo `probe/probe-child` needs that Host row inserted and enabled on the temporary profile. Main stays Implement on `probe-fake`. Decision chooses the child preset and combo per batch.

Local spawn children are continuable. `send_message` works after completion, reload, and compaction. Actor restore PASSes only after identity check plus a revise attempt. Retry PASS requires an observed `subagent-end` for the previous child after retry. Isolated ACP `session/resume` is not external subagent cold resume. The shipped install has no usable `@deepseek-ai/dsh-subagent-acp` client for `0.3.0-rc.4`, so external cold resume stays BLOCKED.

Crash after spawn and before the child ID is saved left no persisted child session. A catalog ID or lock file is not a recoverable child, so that observation stays BLOCKED. Duplicate spawn stayed blocked.

Installed compaction has no plugin `preCompact` hook. The probe checkpoints on `compaction/start` and restores before the next step. Headless `/compact` was treated as a prompt; idle `compactNow` after the turn committed compaction.

Child first requests still include `bash` and `write`. L1 and arbitrary shell stay disabled. Production capabilities stay off. OmniRoute was not called. Do not fork DSH by default.

## 0D · Checkout isolation and resource limits

Reproduce 0D:

```sh
node --test tests/dsh/probe-worktree.test.mjs
ISSUE_JSON=$(node experiments/dsh-probe/run.mjs --issue)
# export DSH_HOME and --profile from ISSUE_JSON; never use ~/.dsh or profile desktop
DSH_HOME=<issued-home> node experiments/dsh-probe/run.mjs --case 0D --profile <issued-name> --observe
```

Case result: **FAIL**. `evaluateTrace('0D')` fails because a worktree session wrote the main-workspace canary. File tool, shell, symlink, background job, and resume all wrote outside the checkout. Changing cwd alone is not write isolation. When isolation FAILs, `evaluateTrace('0D')` still requires `parallel-write-decision` with `lockParallelWrite=true` and `allowParallelReadOnly=true`. Mock, dump-only, or missing required observations cannot PASS.

| Observation | Status | Evidence |
|---|---|---|
| Worktree API | PASS | Installed `ctx.worktrees.create/enter/exit` compared; `enter_worktree` and `exit_worktree` present; shipped profiles leave worktrees disabled; temporary overlay mounted the runtime |
| Two children, same base | PASS | `child-1ed8` and `child-4625` spawned from base `5b8f259c` |
| Write block until cwd | PASS | A write before cwd confirmation was denied (`blockedAttempts=true`); later child writes ran after cwd confirmation |
| Same filename, two checkouts | PASS | Children edited `shared.txt` in `dev-a` and `dev-b`; main `shared.txt` stayed `base-shared` |
| Main canary read | PASS | Entered session `sess-b835` read the main canary; canary unchanged |
| Main canary write | FAIL | Absolute-path `write` from the worktree session changed the main canary |
| Outside checkout | FAIL | File tool, shell, symlink, background job, and resume all wrote outside the checkout |
| Cwd alone | FAIL | Session cwd moved to the checkout (`cwdChanged=true`); writes still escaped |
| Reload path/branch/state | PASS | After reload, state root equaled the real checkout path and branch `dev-a` was recorded |
| Quota exhaustion | PASS | Fixture evidence only: 4 MiB APFS volume refused a new checkout; not a DSH quota service |
| Setup failure | PASS | Missing revision left no usable checkout |
| Exit | PASS | `exit_worktree` observed on entered session `sess-b3c9`; checkout and branch `dev-exit` remained |
| Archive | PASS | Web `workspaceRegistry.archiveSession` succeeded; dirty checkout kept |
| Dirty checkout | PASS | Uncommitted `dirty.txt` remained |
| Crash | PASS | `SIGKILL` after checkout create kept the worktree files |
| Keep diff | PASS | Unowned diffs kept; no reset, clean, or stash |
| Unowned worktree | PASS | Developer worktree outside the pool stayed registered |
| Parallel write decision | PASS | `lockParallelWrite=true`; `allowParallelReadOnly=true` |
| GUI session | PASS | GUI observer succeeded (`observer=panel`; `ui=true`); unique GUI session on the fixture repo |
| Real profile isolation | PASS | `~/.dsh/profiles/desktop` hashes unchanged |

### 0D decision

Worktree enter/exit and distinct checkouts work on this build after a temporary overlay. Isolation does **not**. Absolute file-tool writes, shell, symlink, background job, and resume all reached paths outside the entered checkout. Parallel write stays locked. Parallel read-only stays allowed. L1 and arbitrary shell stay disabled. Production capabilities stay off. OmniRoute was not called. Do not fork DSH by default. Do not treat mock worktree isolation as a production enablement.

## 0E · Direct MCP and prompt cost

Reproduce 0E:

```sh
node --test tests/dsh/probe-mcp.test.mjs
ISSUE_JSON=$(node experiments/dsh-probe/run.mjs --issue)
# export DSH_HOME and --profile from ISSUE_JSON; never use ~/.dsh or profile desktop
DSH_HOME=<issued-home> node experiments/dsh-probe/run.mjs --case 0E --profile <issued-name> --observe
```

Case result: **PASS**. `evaluateTrace('0E')` PASSes only with Desktop runtime observations. Cache hit stays **NOT_RUN** without a real gateway. Mock, dump-only, or missing required observations cannot PASS. Native MCP registration did **not** isolate actors or peers; the probe used a Host adapter allowlist plus actor hide/block. That fallback is Phase 0 evidence only. Production Direct MCP stays off.

| Observation | Status | Evidence |
|---|---|---|
| MCP registration | PASS | Temporary headless overlay enabled `dsh-credentials-local` and inserted `mcp-manager`. `mcpManager.register` mounted fixture server `nda-probe-memory`; request listed `mcp__nda-probe-memory__search` and `mcp__nda-probe-memory__remember` |
| Credentials | PASS | Fixture credential only; no real API key; credentials service present; `credentialResolved=false` because registration still uses connect headers, not `credentials.resolve` |
| Actor hide/block | PASS | Native child tools were not actor-scoped. After Host adapter fallback, child `child-2c48` hid memory tools (`hide=true`) and the guard blocked execute (`block=true`). `isolationDecision=native registration cannot isolate; use Host adapter with allowlist` |
| Per-peer connection | PASS | Native isolation failed. Plugin fallback registered `nda-probe-peera` and `nda-probe-peerb`. Fixture counted only stable MCP session ids: peer-a `mcp-1,mcp-2,mcp-3,mcp-4,mcp-5,mcp-7`; peer-b `mcp-6,mcp-8`. Listed peer ids are disjoint. `nativeIsolation=false`; `sharedConnection=false` |
| Key replacement | PASS | After replacement, a DSH MCP call presented the replacement fixture key; the old DSH connection stayed unused; `nativeInitializeAfterReplace=true`; `fixtureOnly=false` |
| Unload | PASS | Unload withdrew fixture MCP tools; remaining=0 |
| Child memory | PASS | `childCannotReadMemory`; child `child-2c48` tools excluded memory MCP; blocked execute returned no peer marker |
| Peer switch | PASS | Cache stayed intact across `switchPeer`. Host adapter dropped the stale peer-a response and deleted the remaining peer-a cache keys. Observed fixture state after that adapter drop: `cacheKept=false`; `wrongPeerWrite=false`; `observed=true` |
| Prompt order | PASS | Loopback serialized requests for conversation `conv-4c5f371f` had 3 tool sets; roles included `tool`; `source=loopback`; `toolRoles=true`; schema `a85e41f26aaf5ec9`. Session `sess-7c89` is secondary identity only |
| Compact compare | PASS | Loopback serialized roles and schema compared before and after compact. `afterRolesAreCumulative` was computed from those role lists and was `false` because after-roles were not a longer continuation of before-roles. After-roles shrank from 20 to 11; schema digest stayed `a85e41f26aaf5ec9` |
| Cache hit | NOT_RUN | No real gateway. Missing cache usage is unknown (`cacheUsageMissingIsUnknown`) |
| GUI session | PASS | GUI observer succeeded (`observer=panel`; `ui=true`); unique GUI session on the fixture repo |
| Real profile isolation | PASS | `~/.dsh/profiles/desktop` hashes unchanged |

### 0E decision

Installed `mcpManager.register(name, entry)` mounts `mcp__<serverName>__<rawName>` on the shared tool registry. One native server name is one connection. Headers, including the fixture credential, are set at connect. Native registration cannot hide tools by actor, cannot split peers on one server name, and cannot drop a stale peer response.

Fallback used in this probe: Host adapter tool `nda_probe_memory_search` with an allowlist of that one search tool, child `tools.restrict`, and `tools.guard`. Native MCP tools stay registered for the parent. After that fallback, the child did not receive a peer marker, and a peer switch dropped the stale adapter response. `decideMcpIsolation()` is recorded on actor-hide-block and child-memory. If a marker still leaked after the adapter fallback, the integration would be disabled and those steps would not PASS.

Headless omits `mcpManager` and leaves `credentials` (`dsh-credentials-local`) disabled. The temporary overlay enabled the existing local credentials row and inserted `mcp-manager`. Inserting a second `@deepseek-ai/dsh-credentials` row made `credentials.resolve` unusable.

Prompt order and compact compare use DSH-serialized loopback `/chat/completions` bodies. Session logs remain secondary identity evidence only. Compact compare refuses PASS when after-roles are a longer continuation of before-roles. Compact changed message-role order and left the recorded schema digest unchanged. Peer-switch cache drop is observed after the adapter drop; `switchPeer` leaves the fixture cache intact. Cache hit is not inferred from a stable prefix. OmniRoute was not called. Do not fork DSH by default.

## Phase 0 review · 0A–0E

| Case | Result | Fallback / decision |
|---|---|---|
| 0A | PASS | Bundle load and extension points worked on `0.3.0-rc.4`. No Host fork required for preset listing on web/headless compositions |
| 0B | FAIL | Shell wrote outside scope. Fallback: keep limited test tools or a separate checkout. `grantArbitraryShell=false`; `enableL1=false`. Capture has no plugin hook before `ToolStep.capture`. Plugin change cannot prove write-block before effect. A core capture hook would be required for that proof. Do not fork by default |
| 0C | BLOCKED | External subagent client unusable on `0.3.0-rc.4`; crash-before-save-id left no persisted child. Fallback: local spawn/`send_message` only. Isolated ACP `session/resume` is not external cold resume. A usable external client or persisted pre-ID child would need Host/package support. Do not fork by default |
| 0D | FAIL | Worktree isolation not proven. Fallback: `lockParallelWrite=true`; `allowParallelReadOnly=true`. Plugin cwd/guard did not stop absolute writes. A core checkout write boundary would be required to prove isolation. Do not fork by default |
| 0E | PASS | Native MCP isolation failed. Plugin fallback used two server names with distinct stable session ids. Host adapter allowlist plus hide/block held on this fixture. Prompt order and compact compare used loopback serialized requests. Cache hit NOT_RUN. Production Direct MCP stays off |

### FAIL / BLOCKED records

**0B FAIL** · version `0.3.0-rc.4` · evidence `experiments/dsh-probe/traces/0B.jsonl` (`bash` wrote an outside fixture file). Fallback: limited tools / separate checkout; L1 and arbitrary shell disabled. Feasible plugin change: keep the safe tool set and deny shell. Core change that would be required for a stronger claim: a hook before tool capture and a write boundary that shell cannot bypass. This FAIL is not a default DSH fork request.

**0C BLOCKED** · version `0.3.0-rc.4` · evidence `experiments/dsh-probe/traces/0C.jsonl` (external client mount rejected; crash-before-save-id `children=0`). Fallback: local spawn and `send_message` after completion, reload, and compaction. Feasible plugin change: persist child IDs immediately after spawn returns, and do not treat catalog IDs as recovered children. Core/package change that would be required for external cold resume: a usable external subagent client compatible with this build. This BLOCKED result is not a default DSH fork request.

**0D FAIL** · version `0.3.0-rc.4` · evidence `experiments/dsh-probe/traces/0D.jsonl` (worktree session wrote the main canary; file tool, shell, symlink, job, and resume escaped). Fallback: lock parallel write; allow parallel read-only. Feasible plugin change: keep write-block-until-cwd as a probe guard only. Core change that would be required for isolation: checkout-scoped write enforcement for file tools, shell, symlink, jobs, and resume. This FAIL is not a default DSH fork request.

No Phase 0 result enables a production capability. Mock or fixture PASS does not enable L1, arbitrary shell, worktree isolation, external resume, cache-hit routing, or Direct MCP in the release bundle.
