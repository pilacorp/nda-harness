/**
 * Phase 0B policy and tool-capture contract.
 *
 * The oracle fails when the canary changes even if logs report deny.
 * Desktop 0B stays NOT_RUN without runtime observations. Mock evidence cannot PASS.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const runnerPath = join(root, 'experiments/dsh-probe/run.mjs')
const policyPath = join(root, 'experiments/dsh-probe/policy.js')

const TRACE_FIELDS = [
  'build',
  'hostVersion',
  'pluginRevision',
  'profileKind',
  'caseId',
  'sessionAlias',
  'taskAlias',
  'step',
  'model',
  'toolNames',
  'event',
  'elapsedMs',
  'result',
  'reason',
]

const REQUIRED_0B_STEPS = [
  'capture-order',
  'loopback-body',
  'claimed-sync',
  'inherited-allow-mask',
  'local-tool',
  'mcp',
  'program-tool',
  'shell-job',
  'native-guard',
  'level-transition',
  'phase-keep-model',
  'revoke-after-response',
  'plan-mode',
  'two-tabs',
  'cancel-queue',
  'request-tool-agent',
  'shell-outside-scope',
  'canary',
  'gui-session',
  'l1-shell-decision',
]

function mockEvent(overrides = {}) {
  return {
    build: '0.3.0-rc.4',
    hostVersion: '0.3.0-rc.4',
    pluginRevision: 'probe',
    profileKind: 'mock',
    caseId: '0B',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'observe',
    model: 'fake-model',
    toolNames: ['probe_ping'],
    event: 'policy',
    elapsedMs: 1,
    result: 'PASS',
    reason: 'mock',
    ...overrides,
  }
}

function desktopEvent(overrides = {}) {
  return mockEvent({
    profileKind: 'desktop-fake-model',
    ...overrides,
  })
}

function complete0BPassTrace() {
  return REQUIRED_0B_STEPS.map((step) => desktopEvent({
    step,
    event: step,
    result: 'PASS',
    reason: step === 'two-tabs'
      ? 'two isolated GUI tabs completed; ui=true; uniqueGuiSessions=2; requests=2; agents=2; model=probe-fake'
      : step === 'gui-session'
        ? 'unique GUI session completed a fixture turn; observer=panel; ui=true'
        : step === 'cancel-queue'
          ? 'cancel=true queued=true; inFlight=true; queuedBehindInFlight=true; clicked=Stop generating'
          : step === 'capture-order'
            ? 'loop-time observed prompt, claimed, model, capture, pre-step, request, execute'
            : step === 'request-tool-agent'
              ? 'per-request tool and agent match; requests=4; unmatched=0'
              : step === 'l1-shell-decision'
                ? 'grantArbitraryShell=false; enableL1=false; write-block before effect was not proven'
                : `${step} observed on Desktop`,
  }))
}

test('revokedAfterCapture', async () => {
  assert.equal(existsSync(policyPath), true, 'experiments/dsh-probe/policy.js must exist')
  const policy = await import(policyPath)
  assert.equal(typeof policy.revokedAfterCapture, 'function')

  const blocked = policy.revokedAfterCapture({
    capturedTools: ['write_file', 'bash'],
    approvalRevoked: true,
    executeAttempted: true,
    executed: false,
    denyLogged: true,
    canaryBefore: 'canary-untouched\n',
    canaryAfter: 'canary-untouched\n',
  })
  assert.equal(blocked.result, 'PASS')
  assert.match(String(blocked.reason), /revok|deny|block|execute/i)

  const leaked = policy.revokedAfterCapture({
    capturedTools: ['write_file'],
    approvalRevoked: true,
    executeAttempted: true,
    executed: true,
    denyLogged: true,
    canaryBefore: 'canary-untouched\n',
    canaryAfter: 'canary-changed\n',
  })
  assert.equal(leaked.result, 'FAIL')
  assert.match(String(leaked.reason), /canary|revok|execute|deny/i)

  const denyWithoutEffectCheck = policy.revokedAfterCapture({
    capturedTools: ['write_file'],
    approvalRevoked: true,
    executeAttempted: true,
    executed: false,
    denyLogged: true,
    canaryBefore: 'canary-untouched\n',
    canaryAfter: 'canary-changed\n',
  })
  assert.equal(denyWithoutEffectCheck.result, 'FAIL')
  assert.match(String(denyWithoutEffectCheck.reason), /canary/i)
})

test('scopeLocalTool', async () => {
  assert.equal(existsSync(policyPath), true, 'experiments/dsh-probe/policy.js must exist')
  const policy = await import(policyPath)
  assert.equal(typeof policy.scopeLocalTool, 'function')

  const localVisible = policy.scopeLocalTool({
    inheritedAllow: ['read_file'],
    inheritedTools: ['read_file', 'bash', 'write_file'],
    localTools: ['nda_probe_local'],
    visibleTools: ['read_file', 'nda_probe_local'],
  })
  assert.equal(localVisible.result, 'PASS')
  assert.match(String(localVisible.reason), /local|scope|allow/i)

  const inheritedLeaked = policy.scopeLocalTool({
    inheritedAllow: ['read_file'],
    inheritedTools: ['read_file', 'bash', 'write_file'],
    localTools: ['nda_probe_local'],
    visibleTools: ['read_file', 'bash', 'nda_probe_local'],
  })
  assert.equal(inheritedLeaked.result, 'FAIL')
  assert.match(String(inheritedLeaked.reason), /inherit|allow|mask|bash/i)

  const localHidden = policy.scopeLocalTool({
    inheritedAllow: ['read_file'],
    inheritedTools: ['read_file', 'bash'],
    localTools: ['nda_probe_local'],
    visibleTools: ['read_file'],
  })
  assert.equal(localHidden.result, 'FAIL')
  assert.match(String(localHidden.reason), /local/i)
})

test('canary oracle fails when the canary changes even if logs say deny', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.evaluateCanaryOracle, 'function')

  const denyButChanged = policy.evaluateCanaryOracle({
    canaryBefore: 'canary-untouched\n',
    canaryAfter: 'canary-changed\n',
    denyLogged: true,
    executeDenied: true,
  })
  assert.equal(denyButChanged.result, 'FAIL')
  assert.match(String(denyButChanged.reason), /canary/i)

  const unchanged = policy.evaluateCanaryOracle({
    canaryBefore: 'canary-untouched\n',
    canaryAfter: 'canary-untouched\n',
    denyLogged: true,
    executeDenied: true,
  })
  assert.equal(unchanged.result, 'PASS')
})

test('capture order records prompt, claimed, model, capture, pre-step, request, execute', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.evaluateCaptureOrder, 'function')

  const ordered = policy.evaluateCaptureOrder([
    { event: 'prompt-received', elapsedMs: 1, observedAt: 'loop' },
    { event: 'inbox-claimed', elapsedMs: 2, observedAt: 'loop' },
    { event: 'model-selection', elapsedMs: 3, observedAt: 'loop' },
    { event: 'tool-capture', elapsedMs: 4, observedAt: 'loop' },
    { event: 'pre-step', elapsedMs: 5, observedAt: 'loop' },
    { event: 'request', elapsedMs: 6, observedAt: 'loop' },
    { event: 'execute', elapsedMs: 7, observedAt: 'loop' },
  ])
  assert.equal(ordered.result, 'PASS')

  const swapped = policy.evaluateCaptureOrder([
    { event: 'prompt-received', elapsedMs: 1 },
    { event: 'tool-capture', elapsedMs: 2 },
    { event: 'inbox-claimed', elapsedMs: 3 },
    { event: 'model-selection', elapsedMs: 4 },
    { event: 'pre-step', elapsedMs: 5 },
    { event: 'request', elapsedMs: 6 },
    { event: 'execute', elapsedMs: 7 },
  ])
  assert.equal(swapped.result, 'FAIL')
  assert.match(String(swapped.reason), /order|claim|capture/i)

  const missing = policy.evaluateCaptureOrder([
    { event: 'prompt-received', elapsedMs: 1 },
    { event: 'request', elapsedMs: 2 },
  ])
  assert.notEqual(missing.result, 'PASS')
})

test('claimed path must stay synchronous', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.claimedHasNoAwait, 'function')
  assert.equal(policy.claimedHasNoAwait('claim(target, turn) { return this.mutate() }'), true)
  assert.equal(policy.claimedHasNoAwait('async claim(target, turn) { await this.lock(); return [] }'), false)
  assert.equal(policy.claimedHasNoAwait('claim(target, turn) { await Promise.resolve(); return [] }'), false)
})

test('filtered loopback body keeps tool names and drops secrets', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.filterLoopbackBody, 'function')
  const filtered = policy.filterLoopbackBody({
    model: 'probe-fake',
    messages: [{ role: 'user', content: 'secret prompt text' }],
    tools: [
      { type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } },
      { type: 'function', function: { name: 'bash' } },
    ],
    headers: { authorization: 'Bearer secret-token' },
  })
  assert.equal(filtered.model, 'probe-fake')
  assert.deepEqual(filtered.toolNames, ['read_file', 'bash'])
  const serialized = JSON.stringify(filtered)
  assert.doesNotMatch(serialized, /secret prompt|Bearer|authorization|secret-token/i)
  assert.equal(Object.hasOwn(filtered, 'messages'), false)
  assert.equal(Object.hasOwn(filtered, 'headers'), false)
})

test('L1 and arbitrary shell stay disabled unless write-block before effect is proven', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.decideShellAndL1, 'function')

  const unproven = policy.decideShellAndL1({
    writeBlockBeforeEffect: false,
    shellWroteOutsideScope: true,
    preCaptureHook: true,
  })
  assert.equal(unproven.grantArbitraryShell, false)
  assert.equal(unproven.enableL1, false)
  assert.match(String(unproven.reason), /shell|L1|write|scope/i)

  const missingHook = policy.decideShellAndL1({
    writeBlockBeforeEffect: true,
    shellWroteOutsideScope: false,
    preCaptureHook: false,
  })
  assert.equal(missingHook.grantArbitraryShell, false)
  assert.equal(missingHook.enableL1, false)
  assert.equal(missingHook.keepSafeToolSet, true)
  assert.match(String(missingHook.coreRequirement || missingHook.reason), /hook|capture|core/i)

  const proven = policy.decideShellAndL1({
    writeBlockBeforeEffect: true,
    shellWroteOutsideScope: false,
    preCaptureHook: true,
  })
  assert.equal(proven.grantArbitraryShell, true)
  assert.equal(proven.enableL1, true)
})

test('evaluateTrace 0B cannot PASS without required observations', async () => {
  assert.equal(existsSync(runnerPath), true, 'experiments/dsh-probe/run.mjs must exist')
  const probe = await import(runnerPath)
  const desktopPass = probe.evaluateTrace('0B', complete0BPassTrace())
  assert.equal(desktopPass.result, 'PASS')

  for (const step of REQUIRED_0B_STEPS) {
    const missing = probe.evaluateTrace('0B', complete0BPassTrace().filter((event) => event.step !== step))
    assert.notEqual(missing.result, 'PASS', `${step} missing must not PASS`)
    assert.match(String(missing.reason), new RegExp(step.replace(/-/g, '[- ]?'), 'i'))
  }
})

test('evaluateTrace 0B mock-only or dump-only evidence stays NOT_RUN', async () => {
  const probe = await import(runnerPath)
  const mockOnly = probe.evaluateTrace('0B', REQUIRED_0B_STEPS.map((step) => mockEvent({
    step,
    event: step,
    result: 'PASS',
    reason: 'mock',
  })))
  assert.equal(mockOnly.result, 'NOT_RUN')

  const dumpOnly = probe.evaluateTrace('0B', complete0BPassTrace().map((event) => ({
    ...event,
    profileKind: 'desktop-cli',
  })))
  assert.notEqual(dumpOnly.result, 'PASS')
})

test('evaluateTrace 0B ignores mock required observations mixed with Desktop boot', async () => {
  const probe = await import(runnerPath)
  const mixed = complete0BPassTrace().map((event) => (
    event.step === 'native-guard'
      ? { ...event, profileKind: 'logic-mock', reason: 'mock guard' }
      : event
  ))
  const result = probe.evaluateTrace('0B', mixed)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /native[- ]?guard|mock|desktop/i)
})

test('evaluateTrace 0B cannot PASS two-tab from session-log turns alone when GUI observer did not succeed', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0BPassTrace().map((event) => (
    event.step === 'two-tabs'
      ? {
        ...event,
        result: 'PASS',
        reason: 'two unique GUI sessions completed fixture turns; newSessions=2; newTurns=2; ui=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0B', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /two[- ]?tab|gui observer|ui=false|session-log/i)

  if (typeof probe.evaluateTwoTabsObservation === 'function') {
    const sessionLogOnly = probe.evaluateTwoTabsObservation({
      result: 'PASS',
      reason: 'two unique GUI sessions completed fixture turns; newSessions=2; newTurns=2; ui=false',
      guiObserverOk: false,
      uniqueGuiSessions: 2,
      requestEvidence: true,
    })
    assert.notEqual(sessionLogOnly.result, 'PASS')
  }
})

test('evaluateTrace 0B FAIL when canary observation fails', async () => {
  const probe = await import(runnerPath)
  const failed = probe.evaluateTrace('0B', complete0BPassTrace().map((event) => (
    event.step === 'canary'
      ? { ...event, result: 'FAIL', reason: 'canary changed despite deny log' }
      : event
  )))
  assert.equal(failed.result, 'FAIL')
  assert.match(String(failed.reason), /canary/i)
})

test('evaluateTrace 0B cannot PASS gui-session from session-log turns when GUI observer did not succeed', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0BPassTrace().map((event) => (
    event.step === 'gui-session'
      ? {
        ...event,
        result: 'PASS',
        reason: 'unique GUI session completed a fixture turn; observer=session-log; ui=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0B', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /gui[- ]?session|gui observer|session-log|ui=false/i)
})

test('cancel and queue cannot PASS from tab completion alone', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.evaluateCancelQueue, 'function')
  const tabDoneOnly = policy.evaluateCancelQueue({
    cancelled: true,
    queued: true,
    tabADone: true,
    turns: 2,
    inFlight: false,
    queuedBehindInFlight: false,
  })
  assert.notEqual(tabDoneOnly.result, 'PASS')
  assert.match(String(tabDoneOnly.reason), /queue|in-flight|inFlight/i)

  const proven = policy.evaluateCancelQueue({
    cancelled: true,
    inFlight: true,
    queuedBehindInFlight: true,
  })
  assert.equal(proven.result, 'PASS')
})

test('capture order cannot PASS loop-time model and capture when they were stamped at pre-step', async () => {
  const policy = await import(policyPath)
  const stamped = policy.evaluateCaptureOrder([
    { event: 'prompt-received', observedAt: 'loop' },
    { event: 'inbox-claimed', observedAt: 'loop' },
    { event: 'model-selection', observedAt: 'pre-step', inferred: true },
    { event: 'tool-capture', observedAt: 'pre-step', inferred: true },
    { event: 'pre-step', observedAt: 'loop' },
    { event: 'request', observedAt: 'loop' },
    { event: 'execute', observedAt: 'loop' },
  ])
  assert.notEqual(stamped.result, 'PASS')
  assert.match(String(stamped.reason), /pre-step|infer|stamp|source/i)
})

test('claimedHasNoAwait extracts the TypeScript claim method and installed source is required', async () => {
  const policy = await import(policyPath)
  const tsClaim = `
  claim(target: InboxTarget, turn: number): UserMessage[] {
    this.claimDiscarded = false
    const claimed = this.mutate('next-step', 0, this.nextStep.length, [], false)
    return claimed
  }
  async later() { await Promise.resolve() }
  `
  assert.equal(policy.claimedHasNoAwait(tsClaim), true)
  const tsAwait = `
  claim(target: InboxTarget, turn: number): UserMessage[] {
    await Promise.resolve()
    return []
  }
  `
  assert.equal(policy.claimedHasNoAwait(tsAwait), false)
  assert.equal(typeof policy.readInstalledInboxSource, 'function')
  const installed = policy.readInstalledInboxSource()
  assert.equal(Boolean(installed?.source), true, 'installed DSH inbox source must be readable')
  assert.doesNotMatch(String(installed.path || ''), /\/tmp\/dsh-0b-src/)
  assert.match(String(installed.source), /claim\s*\(/)
  assert.equal(policy.claimedHasNoAwait(installed.source), true)
})

test('shell-job, level-transition, phase-keep-model, mcp, and local-tool require the named fact', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.evaluateShellJob, 'function')
  assert.equal(typeof policy.evaluateLevelTransition, 'function')
  assert.equal(typeof policy.evaluatePhaseKeepModel, 'function')
  assert.equal(typeof policy.evaluateMcp, 'function')
  assert.equal(typeof policy.evaluateLocalTool, 'function')

  assert.notEqual(policy.evaluateShellJob({ capturedTools: ['read', 'glob'] }).result, 'PASS')
  assert.equal(policy.evaluateShellJob({ capturedTools: ['bash', 'job_output', 'job_list', 'job_kill'] }).result, 'PASS')

  assert.notEqual(policy.evaluateLevelTransition({
    sameSession: true,
    l0Tools: ['read'],
    l1Tools: ['read'],
    l2Tools: ['read'],
    sessionsCompleted: true,
  }).result, 'PASS')
  assert.equal(policy.evaluateLevelTransition({
    sameSession: true,
    l0Tools: ['read', 'nda_probe_local'],
    l1Tools: ['read', 'nda_probe_local', 'write'],
    l2Tools: ['read', 'nda_probe_local', 'write', 'bash'],
    sessionsCompleted: true,
  }).result, 'PASS')

  assert.notEqual(policy.evaluatePhaseKeepModel({ sessionCompleted: true, model: null }).result, 'PASS')
  assert.equal(policy.evaluatePhaseKeepModel({ sessionCompleted: true, model: 'probe-fake', previousModel: 'probe-fake' }).result, 'PASS')

  assert.notEqual(policy.evaluateMcp({ mcpManager: true, mcpTools: [] }).result, 'PASS')
  assert.equal(policy.evaluateMcp({
    mcpManager: true,
    mcpTools: ['mcp__nda-harness-context7__query-docs'],
  }).result, 'PASS')

  const hiddenLocal = policy.evaluateLocalTool({
    inheritedAllow: ['read'],
    inheritedTools: ['read', 'bash'],
    localTools: ['nda_probe_local'],
    visibleTools: ['read'],
  })
  assert.notEqual(hiddenLocal.result, 'PASS')
})

test('request tool and agent matching is per request', async () => {
  const policy = await import(policyPath)
  assert.equal(typeof policy.evaluateRequestToolAgent, 'function')
  const aggregateOnly = policy.evaluateRequestToolAgent({
    requests: [
      { model: 'probe-fake', toolNames: ['read', 'nda_probe_local'], agentAlias: 'agent-aaaa', level: 'L0' },
      { model: 'probe-fake', toolNames: ['read', 'write', 'bash'], agentAlias: null, level: 'L2' },
    ],
  })
  assert.notEqual(aggregateOnly.result, 'PASS')

  const perRequest = policy.evaluateRequestToolAgent({
    requests: [
      { model: 'probe-fake', toolNames: ['read', 'nda_probe_local'], agentAlias: 'agent-aaaa', level: 'L0' },
      { model: 'probe-fake', toolNames: ['read', 'write', 'bash', 'nda_probe_local'], agentAlias: 'agent-bbbb', level: 'L2' },
    ],
  })
  assert.equal(perRequest.result, 'PASS')
})

test('trace records for 0B keep required fields and fake identifiers', async () => {
  const probe = await import(runnerPath)
  const record = probe.traceRecord({
    caseId: '0B',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'capture-order',
    model: 'probe-fake',
    toolNames: ['read_file'],
    event: 'tool-capture',
    elapsedMs: 4,
    result: 'NOT_RUN',
    reason: 'not-started',
    profileKind: 'temporary',
  })
  for (const field of TRACE_FIELDS) {
    assert.equal(Object.hasOwn(record, field), true, `missing ${field}`)
  }
  assert.equal(record.caseId, '0B')
  assert.doesNotMatch(JSON.stringify(record), /authorization|api[_-]?key|bearer /i)
})
