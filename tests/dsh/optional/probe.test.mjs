/**
 * Phase 0 probe harness contract.
 *
 * Desktop cases stay NOT_RUN when the trace is missing or only mock evidence
 * exists. The runner issues temporary profiles and rejects every other name.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const runnerPath = join(root, 'experiments/dsh-probe/run.mjs')
const guiObservePath = join(root, 'experiments/dsh-probe/gui-observe.mjs')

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

function mockEvent(overrides = {}) {
  return {
    build: '0.3.0-rc.4',
    hostVersion: '0.3.0-rc.4',
    pluginRevision: 'probe',
    profileKind: 'mock',
    caseId: '0A',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'load',
    model: 'fake-model',
    toolNames: ['probe_ping'],
    event: 'bundle-load',
    elapsedMs: 1,
    result: 'PASS',
    reason: 'mock',
    ...overrides,
  }
}

test('rejectMissingTrace', async () => {
  assert.equal(existsSync(runnerPath), true, 'experiments/dsh-probe/run.mjs must exist')
  const probe = await import(runnerPath)
  assert.equal(typeof probe.evaluateTrace, 'function')
  assert.equal(typeof probe.rejectMissingTrace, 'function')

  const missing = probe.rejectMissingTrace('0A', [])
  assert.equal(missing.result, 'NOT_RUN')
  assert.match(String(missing.reason), /missing|absent|empty|no event/i)

  const mockOnly = probe.rejectMissingTrace('0A', [mockEvent()])
  assert.equal(mockOnly.result, 'NOT_RUN')
  assert.match(String(mockOnly.reason), /mock/i)

  const oracleMissing = probe.evaluateTrace('0A', [])
  assert.equal(oracleMissing.result, 'NOT_RUN')
  const oracleMock = probe.evaluateTrace('0A', [mockEvent({ profileKind: 'logic-mock' })])
  assert.equal(oracleMock.result, 'NOT_RUN')
})

function desktopEvent(overrides = {}) {
  return mockEvent({
    profileKind: 'desktop-fake-model',
    ...overrides,
  })
}

function complete0APassTrace(overrides = []) {
  const events = [
    desktopEvent({
      step: 'session-new',
      event: 'session-new',
      result: 'PASS',
      reason: 'new session completed against fake model',
    }),
    desktopEvent({
      step: 'session-old',
      event: 'session-old',
      result: 'PASS',
      reason: 'old session resumed against fake model',
    }),
    desktopEvent({
      step: 'gui-session',
      event: 'gui-session',
      result: 'PASS',
      reason: 'GUI observer succeeded on the uniquely identified GUI session',
    }),
    desktopEvent({
      step: 'panel',
      event: 'panel',
      result: 'PASS',
      reason: 'nda session panel registered in isolated web runtime',
    }),
    desktopEvent({
      step: 'preset-isolation',
      event: 'preset-isolation',
      result: 'PASS',
      reason: 'live preset visible; running session preset and model unchanged',
    }),
    desktopEvent({
      step: 'services-once',
      event: 'services-once',
      result: 'PASS',
      reason: 'runtime services registered once',
    }),
    desktopEvent({
      step: 'reload',
      event: 'reload',
      result: 'PASS',
      reason: 'live reload kept runtime registrations unique',
    }),
    desktopEvent({
      step: 'disable',
      event: 'disable',
      result: 'PASS',
      reason: 'live disable withdrew the probe handler',
    }),
    desktopEvent({
      step: 'uninstall-restore',
      event: 'uninstall-restore',
      result: 'PASS',
      reason: 'uninstall restored the temporary profile',
    }),
    desktopEvent({
      step: 'program-tool',
      event: 'program-tool',
      result: 'PASS',
      reason: 'inspected Host PTC and ptc preset run_code',
    }),
    desktopEvent({
      step: 'handler',
      event: 'handler',
      result: 'PASS',
      reason: 'probe tool registered once at runtime',
    }),
  ]
  return events.map((event, index) => ({ ...event, ...(overrides[index] || {}) }))
}

function withoutStep(step) {
  return complete0APassTrace().filter((event) => event.step !== step)
}

test('evaluateTrace keeps Desktop PASS only with Desktop evidence', async () => {
  const probe = await import(runnerPath)
  const desktopPass = probe.evaluateTrace('0A', complete0APassTrace())
  assert.equal(desktopPass.result, 'PASS')

  const desktopFail = probe.evaluateTrace('0A', [
    desktopEvent({
      event: 'services-listed',
      result: 'FAIL',
      reason: 'duplicate-service',
    }),
  ])
  assert.equal(desktopFail.result, 'FAIL')
})

test('evaluateTrace 0A cannot PASS without panel observation', async () => {
  const probe = await import(runnerPath)
  const missingPanel = probe.evaluateTrace('0A', withoutStep('panel'))
  assert.notEqual(missingPanel.result, 'PASS')
  assert.match(String(missingPanel.reason), /panel/i)

  const panelNotRun = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
    event.step === 'panel' ? { ...event, result: 'NOT_RUN', reason: 'panel not observed' } : event
  )))
  assert.notEqual(panelNotRun.result, 'PASS')
  assert.match(String(panelNotRun.reason), /panel/i)

  const panelBlocked = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
    event.step === 'panel' ? { ...event, result: 'BLOCKED', reason: 'isolated GUI panel blocked' } : event
  )))
  assert.equal(panelBlocked.result, 'BLOCKED')
})

test('evaluateTrace 0A cannot PASS without running-session isolation', async () => {
  const probe = await import(runnerPath)
  const missingIsolation = probe.evaluateTrace('0A', withoutStep('preset-isolation'))
  assert.notEqual(missingIsolation.result, 'PASS')
  assert.match(String(missingIsolation.reason), /preset|session|isolation/i)

  const isolationNotRun = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
    event.step === 'preset-isolation' ? { ...event, result: 'NOT_RUN', reason: 'running session isolation not observed' } : event
  )))
  assert.notEqual(isolationNotRun.result, 'PASS')
  assert.match(String(isolationNotRun.reason), /preset|session|isolation/i)

  const isolationBlocked = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
    event.step === 'preset-isolation' ? { ...event, result: 'BLOCKED', reason: 'running session isolation blocked' } : event
  )))
  assert.equal(isolationBlocked.result, 'BLOCKED')
})

test('evaluateTrace 0A cannot PASS without finish-criteria observations', async () => {
  const probe = await import(runnerPath)
  for (const step of ['session-new', 'session-old', 'reload', 'disable', 'uninstall-restore', 'services-once', 'program-tool', 'handler']) {
    const missing = probe.evaluateTrace('0A', withoutStep(step))
    assert.notEqual(missing.result, 'PASS', `${step} missing must not PASS`)
    assert.match(String(missing.reason), new RegExp(step.replace('-', '[- ]?'), 'i'))

    const notRun = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
      event.step === step ? { ...event, result: 'NOT_RUN', reason: `${step} not observed` } : event
    )))
    assert.notEqual(notRun.result, 'PASS', `${step} NOT_RUN must not PASS`)
  }
})

test('evaluateTrace 0A ignores mock required observations', async () => {
  const probe = await import(runnerPath)
  const mixed = [
    desktopEvent({
      step: 'session-new',
      event: 'session-new',
      result: 'PASS',
      reason: 'boot',
    }),
    mockEvent({
      profileKind: 'logic-mock',
      step: 'panel',
      event: 'panel',
      result: 'PASS',
      reason: 'mock panel',
    }),
    mockEvent({
      profileKind: 'mock',
      step: 'preset-isolation',
      event: 'preset-isolation',
      result: 'PASS',
      reason: 'mock isolation',
    }),
    ...complete0APassTrace().filter((event) => !['session-new', 'panel', 'preset-isolation'].includes(event.step)),
  ]
  const result = probe.evaluateTrace('0A', mixed)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /panel|preset|isolation|mock|desktop/i)
})

test('evaluateTrace 0A dump-only reload or disable cannot satisfy runtime criteria', async () => {
  const probe = await import(runnerPath)
  const dumpReload = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
    event.step === 'reload'
      ? { ...event, profileKind: 'desktop-cli', reason: 'composed config re-read; dups=0' }
      : event
  )))
  assert.notEqual(dumpReload.result, 'PASS')
  assert.match(String(dumpReload.reason), /reload/i)

  const dumpDisable = probe.evaluateTrace('0A', complete0APassTrace().map((event) => (
    event.step === 'disable'
      ? { ...event, profileKind: 'desktop-cli', reason: 'probe row disabled in dump' }
      : event
  )))
  assert.notEqual(dumpDisable.result, 'PASS')
  assert.match(String(dumpDisable.reason), /disable/i)
})

test('inspectProgramTool fails when PTC configuration is absent', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.inspectProgramTool, 'function')
  const absent = probe.inspectProgramTool('- id: tools\n  name: tools\n')
  assert.notEqual(absent.result, 'PASS')
  assert.match(String(absent.reason), /absent|missing|ptc/i)

  const present = probe.inspectProgramTool(`
- id: tool-registry-ptc
  name: '@deepseek-ai/dsh-tool-registry-ptc'
  disabled: true
- id: preset-ptc
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: ptc
    plugins:
      - id: tool-registry-ptc
        name: '@deepseek-ai/dsh-tool-registry-ptc'
        disabled: false
      - id: tool-ptc
        name: '@deepseek-ai/dsh-tool-ptc'
`)
  assert.equal(present.result, 'PASS')
  assert.match(String(present.reason), /run_code|ptc/i)
})

test('countRuntimeRegistrations requires a single live registration', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.countRuntimeRegistrations, 'function')
  const once = probe.countRuntimeRegistrations([
    { event: 'probe-tool-registered', toolNames: ['nda_probe_ping'] },
    { event: 'probe-ready', present: ['tools', 'loader'] },
  ])
  assert.equal(once.result, 'PASS')
  assert.equal(once.count, 1)

  const twice = probe.countRuntimeRegistrations([
    { event: 'probe-tool-registered', toolNames: ['nda_probe_ping'] },
    { event: 'probe-tool-registered', toolNames: ['nda_probe_ping'] },
  ])
  assert.equal(twice.result, 'FAIL')
  assert.equal(twice.count, 2)
})

test('identifyGuiSession ignores earlier headless fixture sessions', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.identifyGuiSession, 'function')
  const headless = {
    id: 'session-headless',
    preset: 'standard',
    model: 'probe-fake',
    turns: 2,
    cwd: '/tmp/fixture',
  }
  const gui = {
    id: 'session-gui',
    preset: 'standard',
    model: 'probe-fake',
    turns: 1,
    cwd: '/tmp/fixture',
  }
  const identified = probe.identifyGuiSession([headless, gui], ['session-headless'])
  assert.equal(identified?.id, 'session-gui')

  const onlyHeadless = probe.identifyGuiSession([headless], ['session-headless'])
  assert.equal(onlyHeadless, null)
})

test('evaluateGuiSessionObservation requires the GUI observer to succeed', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.evaluateGuiSessionObservation, 'function')
  const guiSession = {
    id: 'session-gui',
    preset: 'standard',
    model: 'probe-fake',
    turns: 1,
  }
  const failedGui = probe.evaluateGuiSessionObservation({
    guiOk: false,
    guiSession,
    fixtureBound: true,
    documents: false,
    canaryOk: true,
  })
  assert.notEqual(failedGui.result, 'PASS')
  assert.match(String(failedGui.reason), /gui|observer/i)

  const headlessOnly = probe.evaluateGuiSessionObservation({
    guiOk: true,
    guiSession: null,
    fixtureBound: true,
    documents: false,
    canaryOk: true,
  })
  assert.notEqual(headlessOnly.result, 'PASS')
  assert.match(String(headlessOnly.reason), /gui session|unique|missing/i)

  const ok = probe.evaluateGuiSessionObservation({
    guiOk: true,
    guiSession,
    fixtureBound: true,
    documents: false,
    canaryOk: true,
  })
  assert.equal(ok.result, 'PASS')
})

test('evaluateRunningSessionIsolation compares the same GUI session id', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.evaluateRunningSessionIsolation, 'function')
  const before = { id: 'session-gui', preset: 'standard', model: 'probe-fake', provider: 'probe', turns: 1 }
  const afterSame = { id: 'session-gui', preset: 'standard', model: 'probe-fake', provider: 'probe', turns: 1 }
  const afterOther = { id: 'session-headless', preset: 'standard', model: 'probe-fake', provider: 'probe', turns: 2 }

  const same = probe.evaluateRunningSessionIsolation({
    liveProbePreset: true,
    before,
    after: afterSame,
  })
  assert.equal(same.result, 'PASS')

  const wrong = probe.evaluateRunningSessionIsolation({
    liveProbePreset: true,
    before,
    after: afterOther,
  })
  assert.notEqual(wrong.result, 'PASS')
  assert.match(String(wrong.reason), /session|same|gui/i)
})

test('evaluateServicesOnce fails when pingCount is missing', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.evaluateServicesOnce, 'function')
  const missing = probe.evaluateServicesOnce({
    dumpOnce: true,
    handlerResult: 'PASS',
    pingCount: undefined,
  })
  assert.notEqual(missing.result, 'PASS')
  assert.match(String(missing.reason), /pingCount|missing|unknown/i)

  const once = probe.evaluateServicesOnce({
    dumpOnce: true,
    handlerResult: 'PASS',
    pingCount: 1,
  })
  assert.equal(once.result, 'PASS')
})

test('confirmWorkspacePin requires a confirmed workspace switch', async () => {
  const gui = await import(guiObservePath)
  assert.equal(typeof gui.confirmWorkspacePin, 'function')
  assert.equal(gui.confirmWorkspacePin({ clicked: false, selected: false, visible: true }), false)
  assert.equal(gui.confirmWorkspacePin({ clicked: true, selected: false, visible: true }), false)
  assert.equal(gui.confirmWorkspacePin({ clicked: true, selected: true, visible: true }), true)
})

test('evaluateTrace 0A cannot PASS without gui-session observation', async () => {
  const probe = await import(runnerPath)
  const missing = probe.evaluateTrace('0A', withoutStep('gui-session'))
  assert.notEqual(missing.result, 'PASS')
  assert.match(String(missing.reason), /gui[- ]?session/i)
})

test('runner rejects profiles it did not issue', async () => {
  assert.equal(existsSync(runnerPath), true, 'experiments/dsh-probe/run.mjs must exist')
  const home = mkdtempSync(join(tmpdir(), 'nda-probe-home-'))
  try {
    const rejected = spawnSync(
      process.execPath,
      [runnerPath, '--case', '0A', '--profile', 'desktop'],
      {
        encoding: 'utf8',
        env: { ...process.env, DSH_HOME: home, HOME: home },
      },
    )
    assert.notEqual(rejected.status, 0)
    assert.match(`${rejected.stdout}\n${rejected.stderr}`, /profile|issued|reject/i)

    const unknown = spawnSync(
      process.execPath,
      [runnerPath, '--case', '0A', '--profile', 'not-issued-by-runner'],
      {
        encoding: 'utf8',
        env: { ...process.env, DSH_HOME: home, HOME: home },
      },
    )
    assert.notEqual(unknown.status, 0)
    assert.match(`${unknown.stdout}\n${unknown.stderr}`, /profile|issued|reject/i)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('trace records use the required JSONL fields and fake identifiers', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.traceRecord, 'function')
  const record = probe.traceRecord({
    caseId: '0A',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'load',
    model: 'fake-model',
    toolNames: ['probe_ping'],
    event: 'bundle-load',
    elapsedMs: 3,
    result: 'NOT_RUN',
    reason: 'not-started',
    profileKind: 'temporary',
  })
  for (const field of TRACE_FIELDS) {
    assert.equal(Object.hasOwn(record, field), true, `missing ${field}`)
  }
  const serialized = JSON.stringify(record)
  assert.doesNotMatch(serialized, /authorization|api[_-]?key|bearer /i)
  assert.equal(record.result, 'NOT_RUN')
})

test('issued temporary profile is accepted by name check', async () => {
  const probe = await import(runnerPath)
  assert.equal(typeof probe.issueTemporaryProfile, 'function')
  assert.equal(typeof probe.assertIssuedProfile, 'function')
  const issued = probe.issueTemporaryProfile()
  try {
    assert.equal(probe.assertIssuedProfile(issued.name), issued.name)
    assert.throws(() => probe.assertIssuedProfile('desktop'), /profile|issued|reject/i)
    assert.throws(
      () => probe.assertIssuedProfile(join(process.env.HOME || '', '.dsh/profiles/desktop')),
      /profile|issued|reject/i,
    )
  } finally {
    issued.dispose?.()
  }
})
