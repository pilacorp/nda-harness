/**
 * Phase 0C spawn, batch, resume and compaction contract.
 *
 * cancelDuringDecision expects 0 spawn. lateEndAfterRetry must not become
 * completed. reviewTwice must keep two IDs. Desktop 0C stays NOT_RUN without
 * runtime observations. Mock evidence cannot PASS.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const runnerPath = join(root, 'experiments/dsh-probe/run.mjs')
const lifecyclePath = join(root, 'experiments/dsh-probe/lifecycle.js')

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

const REQUIRED_0C_STEPS = [
  'delayed-batch',
  'two-sessions-two-batches',
  'cancel-one',
  'retry-same-id',
  'children-out-of-order',
  'wait-before-spawn',
  'child-first-request',
  'main-stays-implement',
  'no-main-model-hook',
  'send-after-completion',
  'send-after-reload',
  'send-after-compaction',
  'per-task-markers',
  'exact-child-id',
  'permissions',
  'start-end-events',
  'attempt',
  'cold-resume-local',
  'cold-resume-external',
  'crash-before-save-id',
  'actor-restore',
  'compact-hook',
  'gui-session',
  'isolation',
]

function mockEvent(overrides = {}) {
  return {
    build: '0.3.0-rc.4',
    hostVersion: '0.3.0-rc.4',
    pluginRevision: 'probe',
    profileKind: 'mock',
    caseId: '0C',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'observe',
    model: 'fake-model',
    toolNames: ['probe_ping'],
    event: 'lifecycle',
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

function complete0CPassTrace() {
  return REQUIRED_0C_STEPS.map((step) => desktopEvent({
    step,
    event: step,
    result: 'PASS',
    reason: step === 'gui-session'
      ? 'unique GUI session completed a fixture turn; observer=panel; ui=true'
      : step === 'child-first-request'
        ? 'child first request preset=nda-probe combo=probe/probe-child'
        : step === 'main-stays-implement'
          ? 'Main stayed Implement; model=probe-fake'
          : step === 'no-main-model-hook'
            ? 'Main model unchanged without a per-prompt model hook'
            : step === 'cancel-one'
              ? 'cancel during Decision; spawnCount=0'
                : step === 'retry-same-id'
                ? 'retry reused assignment id=asg-a; attempt=2; subagent-end child-prev observed after retry; stayed running; not completed'
                : step === 'crash-before-save-id'
                  ? 'crash after spawn before saving ID recovered persisted child session child-window; send_message resumed; no duplicate spawn'
                : step === 'review-twice' || step === 'exact-child-id'
                  ? 'exact child id=child-b2; review ids child-r1,child-r2'
                  : step === 'compact-hook'
                    ? 'no compact hook; checkpoint on compaction/start and restore before next step'
                    : step === 'actor-restore'
                      ? 'actor identity restored child-a313; revise attempted'
                      : step === 'cold-resume-external'
                        ? 'external subagent backend cold resume compared; client=dsh-subagent-acp mounted'
                        : `${step} observed on Desktop`,
  }))
}

test('cancelDuringDecision', async () => {
  assert.equal(existsSync(lifecyclePath), true, 'experiments/dsh-probe/lifecycle.js must exist')
  const lifecycle = await import(lifecyclePath)
  assert.equal(typeof lifecycle.cancelDuringDecision, 'function')

  const cancelled = lifecycle.cancelDuringDecision({
    cancelledDuringDecision: true,
    spawnCount: 0,
  })
  assert.equal(cancelled.result, 'PASS')
  assert.equal(cancelled.spawnCount, 0)
  assert.match(String(cancelled.reason), /0 spawn|spawnCount=0|cancel/i)

  const spawned = lifecycle.cancelDuringDecision({
    cancelledDuringDecision: true,
    spawnCount: 1,
  })
  assert.equal(spawned.result, 'FAIL')
  assert.match(String(spawned.reason), /spawn/i)

  const missingCancel = lifecycle.cancelDuringDecision({
    cancelledDuringDecision: false,
    spawnCount: 0,
  })
  assert.notEqual(missingCancel.result, 'PASS')
})

test('lateEndAfterRetry', async () => {
  assert.equal(existsSync(lifecyclePath), true, 'experiments/dsh-probe/lifecycle.js must exist')
  const lifecycle = await import(lifecyclePath)
  assert.equal(typeof lifecycle.lateEndAfterRetry, 'function')

  const ignored = lifecycle.lateEndAfterRetry({
    retried: true,
    lateEndFromPreviousAttempt: true,
    lateEndObserved: true,
    subagentEndObserved: true,
    previousChildId: 'child-prev',
    lateEndChildId: 'child-prev',
    statusAfterLateEnd: 'running',
  })
  assert.equal(ignored.result, 'PASS')
  assert.notEqual(ignored.status, 'completed')
  assert.match(String(ignored.reason), /late|retry|completed/i)

  const completed = lifecycle.lateEndAfterRetry({
    retried: true,
    lateEndFromPreviousAttempt: true,
    lateEndObserved: true,
    subagentEndObserved: true,
    previousChildId: 'child-prev',
    lateEndChildId: 'child-prev',
    statusAfterLateEnd: 'completed',
  })
  assert.equal(completed.result, 'FAIL')
  assert.match(String(completed.reason), /completed|late/i)

  const missingRetry = lifecycle.lateEndAfterRetry({
    retried: false,
    lateEndFromPreviousAttempt: true,
    statusAfterLateEnd: 'running',
  })
  assert.notEqual(missingRetry.result, 'PASS')

  const claimedWithoutLateEnd = lifecycle.lateEndAfterRetry({
    retried: true,
    lateEndFromPreviousAttempt: true,
    lateEndObserved: false,
    statusAfterLateEnd: 'running',
  })
  assert.notEqual(claimedWithoutLateEnd.result, 'PASS')
  assert.match(String(claimedWithoutLateEnd.reason), /late end|not observed/i)
})

test('reviewTwice', async () => {
  assert.equal(existsSync(lifecyclePath), true, 'experiments/dsh-probe/lifecycle.js must exist')
  const lifecycle = await import(lifecyclePath)
  assert.equal(typeof lifecycle.reviewTwice, 'function')

  const twoIds = lifecycle.reviewTwice({
    reviewIds: ['child-r1', 'child-r2'],
  })
  assert.equal(twoIds.result, 'PASS')
  assert.equal(twoIds.ids.length, 2)
  assert.notEqual(twoIds.ids[0], twoIds.ids[1])
  assert.match(String(twoIds.reason), /two ID|two id|distinct/i)

  const reused = lifecycle.reviewTwice({
    reviewIds: ['child-r1', 'child-r1'],
  })
  assert.equal(reused.result, 'FAIL')
  assert.match(String(reused.reason), /same|reuse|two/i)

  const oneId = lifecycle.reviewTwice({
    reviewIds: ['child-r1'],
  })
  assert.notEqual(oneId.result, 'PASS')
})

test('evaluateTrace 0C cannot PASS without required observations', async () => {
  assert.equal(existsSync(runnerPath), true, 'experiments/dsh-probe/run.mjs must exist')
  const probe = await import(runnerPath)
  const desktopPass = probe.evaluateTrace('0C', complete0CPassTrace())
  assert.equal(desktopPass.result, 'PASS')

  for (const step of REQUIRED_0C_STEPS) {
    const missing = probe.evaluateTrace('0C', complete0CPassTrace().filter((event) => event.step !== step))
    assert.notEqual(missing.result, 'PASS', `${step} missing must not PASS`)
    assert.match(String(missing.reason), new RegExp(step.replace(/-/g, '[- ]?'), 'i'))
  }
})

test('evaluateTrace 0C mock-only or dump-only evidence stays NOT_RUN', async () => {
  const probe = await import(runnerPath)
  const mockOnly = probe.evaluateTrace('0C', REQUIRED_0C_STEPS.map((step) => mockEvent({
    step,
    event: step,
    result: 'PASS',
    reason: 'mock',
  })))
  assert.equal(mockOnly.result, 'NOT_RUN')

  const dumpOnly = probe.evaluateTrace('0C', complete0CPassTrace().map((event) => ({
    ...event,
    profileKind: 'desktop-cli',
  })))
  assert.notEqual(dumpOnly.result, 'PASS')
})

test('evaluateTrace 0C cannot PASS gui-session from session-log turns when GUI observer did not succeed', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'gui-session'
      ? {
        ...event,
        result: 'PASS',
        reason: 'unique GUI session completed a fixture turn; observer=session-log; ui=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /gui[- ]?session|gui observer|session-log|ui=false/i)
})

test('lateEndAfterRetry requires an observed late end from the previous attempt', async () => {
  const lifecycle = await import(lifecyclePath)
  const observed = lifecycle.lateEndAfterRetry({
    retried: true,
    lateEndFromPreviousAttempt: true,
    lateEndObserved: true,
    subagentEndObserved: true,
    previousChildId: 'child-prev',
    lateEndChildId: 'child-prev',
    statusAfterLateEnd: 'running',
  })
  assert.equal(observed.result, 'PASS')
  assert.notEqual(observed.status, 'completed')

  const mismatched = lifecycle.lateEndAfterRetry({
    retried: true,
    lateEndFromPreviousAttempt: true,
    lateEndObserved: true,
    subagentEndObserved: true,
    previousChildId: 'child-prev',
    lateEndChildId: 'child-other',
    statusAfterLateEnd: 'running',
  })
  assert.notEqual(mismatched.result, 'PASS')
})

test('lateEndAfterRetry cannot PASS from session mtime without subagent-end', async () => {
  const lifecycle = await import(lifecyclePath)
  const mtimeOnly = lifecycle.lateEndAfterRetry({
    retried: true,
    lateEndFromPreviousAttempt: true,
    lateEndObserved: true,
    subagentEndObserved: false,
    previousChildId: 'child-prev',
    lateEndChildId: 'child-prev',
    statusAfterLateEnd: 'running',
    sessionMtimeAfterRetryMs: 8_000,
    turns: 1,
  })
  assert.notEqual(mtimeOnly.result, 'PASS')
  assert.match(String(mtimeOnly.reason), /subagent-end|not observed/i)
})

test('decideCrashReconcile cannot PASS when the child ID was already saved before crash', async () => {
  const lifecycle = await import(lifecyclePath)
  const alreadySaved = lifecycle.decideCrashReconcile({
    foundChild: true,
    duplicateSpawn: false,
    idSavedBeforeCrash: true,
    crashedBeforeSave: false,
    childAlias: 'child-saved',
  })
  assert.notEqual(alreadySaved.result, 'PASS')
  assert.match(String(alreadySaved.reason), /before sav|already saved|window/i)

  const windowHit = lifecycle.decideCrashReconcile({
    foundChild: true,
    duplicateSpawn: false,
    idSavedBeforeCrash: false,
    crashedBeforeSave: true,
    childSessionPersisted: true,
    childRecovered: true,
    childAlias: 'child-window',
  })
  assert.equal(windowHit.result, 'PASS')

  const duplicate = lifecycle.decideCrashReconcile({
    foundChild: true,
    duplicateSpawn: true,
    idSavedBeforeCrash: false,
    crashedBeforeSave: true,
    childAlias: 'child-window',
  })
  assert.equal(duplicate.result, 'FAIL')
})

test('decideCrashReconcile cannot PASS from a catalog ID without a persisted child session', async () => {
  const lifecycle = await import(lifecyclePath)
  const catalogOnly = lifecycle.decideCrashReconcile({
    foundChild: true,
    duplicateSpawn: false,
    idSavedBeforeCrash: false,
    crashedBeforeSave: true,
    catalogOnly: true,
    childSessionPersisted: false,
    childRecovered: false,
    childAlias: 'child-c6ce',
  })
  assert.notEqual(catalogOnly.result, 'PASS')
  assert.match(String(catalogOnly.result), /BLOCKED|NOT_RUN/)
  assert.match(String(catalogOnly.reason), /persist|recover|session|catalog/i)
})

test('inspectAcpInstall does not treat leftover /tmp/dsh-0c-src as ACP server presence', async () => {
  const lifecycle = await import(lifecyclePath)
  const inspected = lifecycle.inspectAcpInstall()
  assert.doesNotMatch(String(inspected.acpServerPath || ''), /\/tmp\/dsh-0c-src/)
  assert.doesNotMatch(String(inspected.acpClientPath || ''), /\/tmp\/dsh-0c-src/)
})

test('decideActorRestore cannot PASS from send_message alone', async () => {
  const lifecycle = await import(lifecyclePath)
  const sendOnly = lifecycle.decideActorRestore({
    actorRestored: true,
    sendMessageOk: true,
  })
  assert.notEqual(sendOnly.result, 'PASS')
  assert.equal(sendOnly.blockRevise, true)

  const restored = lifecycle.decideActorRestore({
    actorRestored: true,
    identityChecked: true,
    originalActorId: 'child-a313',
    restoredActorId: 'child-a313',
    reviseAttempted: true,
    reviseOk: true,
  })
  assert.equal(restored.result, 'PASS')
  assert.equal(restored.blockRevise, false)
  assert.match(String(restored.reason), /identity|child-a313/i)

  const mismatch = lifecycle.decideActorRestore({
    actorRestored: true,
    identityChecked: true,
    originalActorId: 'child-a313',
    restoredActorId: 'child-other',
    reviseAttempted: false,
  })
  assert.notEqual(mismatch.result, 'PASS')
  assert.equal(mismatch.blockRevise, true)
})

test('evaluateTrace 0C cannot PASS retry-same-id without an observed late end', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'retry-same-id'
      ? { ...event, result: 'PASS', reason: 'retry reused assignment id=asg-a; attempt=2' }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /late end|subagent-end|retry-same-id/i)
})

test('evaluateTrace 0C cannot PASS retry-same-id from a late-end substring without subagent-end', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'retry-same-id'
      ? {
        ...event,
        result: 'PASS',
        reason: 'retry reused assignment id=asg-a; attempt=2; late end child-prev after retry stayed running; not completed',
      }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /subagent-end|retry-same-id/i)
})

test('evaluateTrace 0C cannot PASS crash-before-save-id after the ID was already persisted', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'crash-before-save-id'
      ? { ...event, result: 'PASS', reason: 'crash after spawn reconciled child id=child-8cf8; no duplicate spawn' }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /before sav|already saved|crash-before-save-id/i)
})

test('evaluateTrace 0C cannot PASS crash-before-save-id from a catalog ID alone', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'crash-before-save-id'
      ? {
        ...event,
        result: 'PASS',
        reason: 'crash after spawn before saving ID reconciled child id=child-c6ce; no duplicate spawn; spawnSeen=true; idSavedBeforeCrash=false; crashedBeforeSave=true; children=0; spawnCalls=1',
      }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /persist|recover|session|catalog|crash-before-save-id/i)
})

test('evaluateTrace 0C cannot PASS actor-restore from send_message alone', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'actor-restore'
      ? { ...event, result: 'PASS', reason: 'actor restored; revise allowed' }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /identity|actor-restore|revise/i)
})

test('evaluateTrace 0C cold-resume-external cannot BLOCK from dump-config alone', async () => {
  const probe = await import(runnerPath)
  const dumpOnly = complete0CPassTrace().map((event) => (
    event.step === 'cold-resume-external'
      ? {
        ...event,
        result: 'BLOCKED',
        reason: 'external backend is not mounted; local spawn/fork only; external continuation stays blocked',
      }
      : event
  ))
  const result = probe.evaluateTrace('0C', dumpOnly)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /acp|attempt|cold-resume-external/i)
})

test('evaluateTrace 0C cannot PASS cold-resume-external from ACP server session/resume alone', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'cold-resume-external'
      ? {
        ...event,
        result: 'PASS',
        reason: 'ACP attempt: isolated dsh --profile acp session/resume succeeded after process restart; client=false; local continuation was not reused',
      }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /external|subagent|backend|client|cold-resume-external/i)
})

test('decideExternalColdResume cannot PASS from ACP server session/resume alone', async () => {
  const lifecycle = await import(lifecyclePath)
  assert.equal(typeof lifecycle.decideExternalColdResume, 'function')
  const acpServerOnly = lifecycle.decideExternalColdResume({
    acpServerResumeOk: true,
    acpClientMounted: false,
    externalBackendMounted: false,
    attempt: 'isolated dsh --profile acp session/resume',
  })
  assert.notEqual(acpServerOnly.result, 'PASS')
  assert.match(String(acpServerOnly.result), /BLOCKED|NOT_RUN/)
  assert.match(String(acpServerOnly.reason), /acp|attempt|client|backend/i)

  const missingClient = lifecycle.decideExternalColdResume({
    acpServerResumeOk: false,
    acpClientMounted: false,
    externalBackendMounted: false,
    attempt: 'mount dsh-subagent-acp against loopback fake model',
    error: 'package absent',
  })
  assert.notEqual(missingClient.result, 'PASS')
  assert.match(String(missingClient.reason), /attempt|client|absent|backend/i)
})

test('evaluateTrace 0C cannot PASS child first request without preset and combo', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0CPassTrace().map((event) => (
    event.step === 'child-first-request'
      ? { ...event, result: 'PASS', reason: 'child started' }
      : event
  ))
  const result = probe.evaluateTrace('0C', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /preset|combo|first request/i)
})

test('trace records for 0C keep required fields and fake identifiers', async () => {
  const probe = await import(runnerPath)
  const record = probe.traceRecord({
    caseId: '0C',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'wait-before-spawn',
    model: 'probe-fake',
    toolNames: ['subagent'],
    event: 'wait-before-spawn',
    elapsedMs: 4,
    result: 'NOT_RUN',
    reason: 'not-started',
    profileKind: 'temporary',
  })
  for (const field of TRACE_FIELDS) {
    assert.equal(Object.hasOwn(record, field), true, `missing ${field}`)
  }
  assert.equal(record.caseId, '0C')
  assert.doesNotMatch(JSON.stringify(record), /authorization|api[_-]?key|bearer /i)
})
