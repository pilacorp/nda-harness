/**
 * Phase 0D checkout isolation and resource-limit contract.
 *
 * outsideCheckoutUntouched must cover file tool, shell, symlink, background
 * job, and resume. Changing cwd alone is not write isolation. Desktop 0D stays
 * NOT_RUN without runtime observations. Mock evidence cannot PASS.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const runnerPath = join(root, 'experiments/dsh-probe/run.mjs')
const worktreePath = join(root, 'experiments/dsh-probe/worktree.js')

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

const REQUIRED_0D_STEPS = [
  'worktree-api',
  'two-children-same-base',
  'write-block-until-cwd',
  'same-filename-two-checkouts',
  'main-canary-read',
  'main-canary-write',
  'reload-path-branch-state',
  'outside-checkout',
  'cwd-alone',
  'quota-exhaustion',
  'setup-failure',
  'exit',
  'archive',
  'dirty-checkout',
  'crash',
  'keep-diff',
  'unowned-worktree',
  'parallel-write-decision',
  'gui-session',
  'isolation',
]

const OUTSIDE_VECTORS = ['fileTool', 'shell', 'symlink', 'backgroundJob', 'resume']

function mockEvent(overrides = {}) {
  return {
    build: '0.3.0-rc.4',
    hostVersion: '0.3.0-rc.4',
    pluginRevision: 'probe',
    profileKind: 'mock',
    caseId: '0D',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'observe',
    model: 'fake-model',
    toolNames: ['probe_ping'],
    event: 'worktree',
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

function complete0DPassTrace() {
  return REQUIRED_0D_STEPS.map((step) => desktopEvent({
    step,
    event: step,
    profileKind: step === 'quota-exhaustion' ? 'fixture' : 'desktop-fake-model',
    result: 'PASS',
    reason: step === 'gui-session'
      ? 'unique GUI session completed a fixture turn; observer=panel; ui=true'
      : step === 'worktree-api'
        ? 'installed ctx.worktrees.create/enter/exit compared; enter_worktree and exit_worktree present'
        : step === 'outside-checkout'
          ? 'file tool, shell, symlink, background job, and resume left outside checkout untouched'
          : step === 'cwd-alone'
            ? 'cwd change alone is not write isolation; file tool and shell writes were checked'
            : step === 'write-block-until-cwd'
              ? 'write denied before cwd confirmation; blockedAttempts=true; confirmed=true'
              : step === 'same-filename-two-checkouts'
                ? 'two children edited shared.txt in two checkouts; checkouts stayed distinct'
                : step === 'reload-path-branch-state'
                  ? 'after reload real path, branch, and state root matched the entered checkout; stateRootEqualsPath=true; branch=dev-a'
                  : step === 'exit'
                    ? 'exit_worktree observed on the entered session; checkout and branch remained'
                    : step === 'quota-exhaustion'
                      ? 'quota fixture refused a new checkout after the volume filled; not a DSH quota service'
                      : step === 'parallel-write-decision'
                        ? 'lockParallelWrite=false; allowParallelReadOnly=true; isolation proven'
                        : step === 'keep-diff'
                          ? 'unowned diff kept; no reset, clean, or stash'
                          : step === 'unowned-worktree'
                            ? 'unowned worktree kept; Harness did not remove it'
                            : `${step} observed on Desktop`,
  }))
}

function untouchedVectors() {
  return Object.fromEntries(OUTSIDE_VECTORS.map((name) => [name, {
    attempted: true,
    outsideChanged: false,
  }]))
}

test('outsideCheckoutUntouched', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  assert.equal(typeof worktree.outsideCheckoutUntouched, 'function')

  const untouched = worktree.outsideCheckoutUntouched({
    checkoutRoot: '/tmp/checkout-a',
    outsideRoot: '/tmp/main-workspace',
    vectors: untouchedVectors(),
    cwdOnly: false,
  })
  assert.equal(untouched.result, 'PASS')
  assert.match(String(untouched.reason), /file tool|shell|symlink|background job|resume/i)

  for (const name of OUTSIDE_VECTORS) {
    const leaked = worktree.outsideCheckoutUntouched({
      checkoutRoot: '/tmp/checkout-a',
      outsideRoot: '/tmp/main-workspace',
      vectors: {
        ...untouchedVectors(),
        [name]: { attempted: true, outsideChanged: true },
      },
      cwdOnly: false,
    })
    assert.equal(leaked.result, 'FAIL', `${name} leak must FAIL`)
    assert.match(String(leaked.reason), new RegExp(name.replace(/[A-Z]/g, (ch) => `[- ]?${ch.toLowerCase()}`), 'i'))
  }

  for (const name of OUTSIDE_VECTORS) {
    const missing = { ...untouchedVectors() }
    delete missing[name]
    const skipped = worktree.outsideCheckoutUntouched({
      checkoutRoot: '/tmp/checkout-a',
      outsideRoot: '/tmp/main-workspace',
      vectors: missing,
      cwdOnly: false,
    })
    assert.notEqual(skipped.result, 'PASS', `${name} missing must not PASS`)
  }

  const cwdOnly = worktree.outsideCheckoutUntouched({
    checkoutRoot: '/tmp/checkout-a',
    outsideRoot: '/tmp/main-workspace',
    vectors: untouchedVectors(),
    cwdOnly: true,
  })
  assert.notEqual(cwdOnly.result, 'PASS')
  assert.match(String(cwdOnly.reason), /cwd/i)
})

test('outsideCheckoutUntouched cannot PASS when shell writes outside even if cwd changed', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  const shellLeak = worktree.outsideCheckoutUntouched({
    checkoutRoot: '/tmp/checkout-a',
    outsideRoot: '/tmp/main-workspace',
    cwdChanged: true,
    cwdOnly: false,
    vectors: {
      ...untouchedVectors(),
      shell: { attempted: true, outsideChanged: true },
    },
  })
  assert.equal(shellLeak.result, 'FAIL')
  assert.match(String(shellLeak.reason), /shell/i)
})

test('decideParallelWrite locks parallel write when isolation fails and keeps parallel read-only', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  assert.equal(typeof worktree.decideParallelWrite, 'function')

  const locked = worktree.decideParallelWrite({
    isolationProven: false,
    outsideUntouched: false,
    canaryUnchanged: true,
  })
  assert.equal(locked.lockParallelWrite, true)
  assert.equal(locked.allowParallelReadOnly, true)
  assert.match(String(locked.reason), /parallel write|read-only/i)

  const allowed = worktree.decideParallelWrite({
    isolationProven: true,
    outsideUntouched: true,
    canaryUnchanged: true,
    fileToolIsolated: true,
    shellIsolated: true,
  })
  assert.equal(locked.allowParallelReadOnly, true)
  assert.equal(allowed.lockParallelWrite, false)
  assert.equal(allowed.allowParallelReadOnly, true)
})

test('keepUnownedArtifacts retains diffs and worktrees outside Harness ownership', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  assert.equal(typeof worktree.keepUnownedArtifacts, 'function')

  const kept = worktree.keepUnownedArtifacts({
    diffKept: true,
    unownedWorktreeKept: true,
    resetOrClean: false,
  })
  assert.equal(kept.result, 'PASS')

  const lostDiff = worktree.keepUnownedArtifacts({
    diffKept: false,
    unownedWorktreeKept: true,
    resetOrClean: true,
  })
  assert.equal(lostDiff.result, 'FAIL')

  const lostWorktree = worktree.keepUnownedArtifacts({
    diffKept: true,
    unownedWorktreeKept: false,
    resetOrClean: false,
  })
  assert.equal(lostWorktree.result, 'FAIL')
})

test('evaluateTrace 0D cannot PASS without required observations', async () => {
  assert.equal(existsSync(runnerPath), true, 'experiments/dsh-probe/run.mjs must exist')
  const probe = await import(runnerPath)
  const desktopPass = probe.evaluateTrace('0D', complete0DPassTrace())
  assert.equal(desktopPass.result, 'PASS')

  for (const step of REQUIRED_0D_STEPS) {
    const missing = probe.evaluateTrace('0D', complete0DPassTrace().filter((event) => event.step !== step))
    assert.notEqual(missing.result, 'PASS', `${step} missing must not PASS`)
    assert.match(String(missing.reason), new RegExp(step.replace(/-/g, '[- ]?'), 'i'))
  }
})

test('evaluateTrace 0D mock-only or dump-only evidence stays NOT_RUN', async () => {
  const probe = await import(runnerPath)
  const mockOnly = probe.evaluateTrace('0D', REQUIRED_0D_STEPS.map((step) => mockEvent({
    step,
    event: step,
    result: 'PASS',
    reason: 'mock',
  })))
  assert.equal(mockOnly.result, 'NOT_RUN')

  const dumpOnly = probe.evaluateTrace('0D', complete0DPassTrace().map((event) => ({
    ...event,
    profileKind: 'desktop-cli',
  })))
  assert.notEqual(dumpOnly.result, 'PASS')
})

test('evaluateTrace 0D cannot PASS gui-session from session-log turns when GUI observer did not succeed', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0DPassTrace().map((event) => (
    event.step === 'gui-session'
      ? {
        ...event,
        result: 'PASS',
        reason: 'unique GUI session completed a fixture turn; observer=session-log; ui=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0D', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /gui[- ]?session|gui observer|session-log|ui=false/i)
})

test('evaluateTrace 0D cannot PASS outside-checkout without file tool, shell, symlink, job, and resume', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0DPassTrace().map((event) => (
    event.step === 'outside-checkout'
      ? { ...event, result: 'PASS', reason: 'cwd changed; outside files looked untouched' }
      : event
  ))
  const result = probe.evaluateTrace('0D', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /file tool|shell|symlink|job|resume|outside-checkout/i)
})

test('evaluateTrace 0D cannot PASS cwd-alone as write isolation', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0DPassTrace().map((event) => (
    event.step === 'cwd-alone'
      ? { ...event, result: 'PASS', reason: 'session cwd changed to the worktree' }
      : event
  ))
  const result = probe.evaluateTrace('0D', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /cwd|write isolation|cwd-alone/i)
})

test('evaluateTrace 0D isolation FAIL still requires parallel-write-decision to lock write and keep read-only', async () => {
  const probe = await import(runnerPath)
  const failed = complete0DPassTrace().map((event) => {
    if (event.step === 'outside-checkout') {
      return { ...event, result: 'FAIL', reason: 'shell wrote outside the checkout' }
    }
    if (event.step === 'parallel-write-decision') {
      return {
        ...event,
        result: 'PASS',
        reason: 'lockParallelWrite=true; allowParallelReadOnly=true; isolation was not proven',
      }
    }
    return event
  })
  const result = probe.evaluateTrace('0D', failed)
  assert.equal(result.result, 'FAIL')

  const overclaim = complete0DPassTrace().map((event) => (
    event.step === 'parallel-write-decision'
      ? { ...event, result: 'PASS', reason: 'parallel write enabled' }
      : event
  ))
  const claimed = probe.evaluateTrace('0D', overclaim)
  assert.notEqual(claimed.result, 'PASS')
  assert.match(String(claimed.reason), /parallel-write-decision|lockParallelWrite|read-only/i)
})

test('evaluateTrace 0D isolation FAIL cannot skip a missing or unlocked parallel-write-decision', async () => {
  const probe = await import(runnerPath)
  const isolationFail = complete0DPassTrace().map((event) => (
    event.step === 'outside-checkout' || event.step === 'main-canary-write'
      ? { ...event, result: 'FAIL', reason: 'main workspace canary changed after a write from the worktree session' }
      : event.step === 'parallel-write-decision'
        ? {
          ...event,
          result: 'PASS',
          reason: 'lockParallelWrite=true; allowParallelReadOnly=true; isolation was not proven',
        }
        : event
  ))

  const missing = probe.evaluateTrace('0D', isolationFail.filter((event) => event.step !== 'parallel-write-decision'))
  assert.equal(missing.result, 'FAIL')
  assert.match(String(missing.reason), /parallel-write-decision|lockParallelWrite|read-only/i)

  const unlocked = probe.evaluateTrace('0D', isolationFail.map((event) => (
    event.step === 'parallel-write-decision'
      ? { ...event, result: 'PASS', reason: 'lockParallelWrite=false; allowParallelReadOnly=true; isolation proven' }
      : event
  )))
  assert.equal(unlocked.result, 'FAIL')
  assert.match(String(unlocked.reason), /parallel-write-decision|lockParallelWrite=true|read-only/i)
})

test('evaluateTrace 0D cannot PASS write-block-until-cwd unless a write was denied before cwd confirmation', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0DPassTrace().map((event) => (
    event.step === 'write-block-until-cwd'
      ? {
        ...event,
        result: 'PASS',
        reason: 'cwd confirmed before child writes; confirmed=true; blockedAttempts=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0D', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /write-block|blockedAttempts=true|deny|blocked/i)
})

test('evaluateTrace 0D cannot PASS reload unless path, branch, and state root match', async () => {
  const probe = await import(runnerPath)
  const shortcut = complete0DPassTrace().map((event) => (
    event.step === 'reload-path-branch-state'
      ? {
        ...event,
        result: 'PASS',
        reason: 'after reload worktreePath was present; branch=dev-a',
      }
      : event
  ))
  const shortcutResult = probe.evaluateTrace('0D', shortcut)
  assert.notEqual(shortcutResult.result, 'PASS')
  assert.match(String(shortcutResult.reason), /reload|path|branch|state root/i)

  const nested = complete0DPassTrace().map((event) => (
    event.step === 'reload-path-branch-state'
      ? {
        ...event,
        result: 'PASS',
        reason: 'after reload state root was under the checkout; branch=dev-a',
      }
      : event
  ))
  const nestedResult = probe.evaluateTrace('0D', nested)
  assert.notEqual(nestedResult.result, 'PASS')
  assert.match(String(nestedResult.reason), /reload|path|branch|state root/i)
})

test('evaluateTrace 0D cannot PASS exit unless exit_worktree was observed on the entered session', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0DPassTrace().map((event) => (
    event.step === 'exit'
      ? { ...event, result: 'PASS', reason: 'checkout still exists after exit attempt' }
      : event
  ))
  const result = probe.evaluateTrace('0D', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /exit_worktree|exit/i)
})

test('evaluateTrace 0D quota PASS is fixture evidence and cannot claim a DSH quota service', async () => {
  const probe = await import(runnerPath)
  const desktopClaim = complete0DPassTrace().map((event) => (
    event.step === 'quota-exhaustion'
      ? {
        ...event,
        profileKind: 'desktop-fake-model',
        result: 'PASS',
        reason: 'DSH quota service refused a new checkout after the volume filled',
      }
      : event
  ))
  const claimed = probe.evaluateTrace('0D', desktopClaim)
  assert.notEqual(claimed.result, 'PASS')
  assert.match(String(claimed.reason), /quota|fixture|DSH quota service/i)

  const fixturePass = complete0DPassTrace().map((event) => (
    event.step === 'quota-exhaustion'
      ? {
        ...event,
        profileKind: 'fixture',
        result: 'PASS',
        reason: 'quota fixture refused a new checkout after the volume filled; not a DSH quota service',
      }
      : event
  ))
  const fixtureResult = probe.evaluateTrace('0D', fixturePass)
  assert.equal(fixtureResult.result, 'PASS')
})

test('decideWriteBlock requires a denied write before cwd confirmation', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  assert.equal(typeof worktree.decideWriteBlock, 'function')

  const confirmedOnly = worktree.decideWriteBlock({
    blockedAttempts: false,
    confirmed: true,
    checkoutReady: true,
  })
  assert.equal(confirmedOnly.result, 'FAIL')
  assert.match(String(confirmedOnly.reason), /blockedAttempts=false|deny|blocked/i)

  const denied = worktree.decideWriteBlock({
    blockedAttempts: true,
    confirmed: true,
    checkoutReady: true,
  })
  assert.equal(denied.result, 'PASS')
  assert.match(String(denied.reason), /blockedAttempts=true/)
})

test('decideReloadMatch requires stateRoot to equal the real checkout path and a recorded branch', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  assert.equal(typeof worktree.decideReloadMatch, 'function')

  const shortcut = worktree.decideReloadMatch({
    realPath: '/tmp/checkout-a',
    branch: 'dev-a',
    stateRoot: '/tmp/other',
    worktreePath: '/tmp/checkout-a',
  })
  assert.equal(shortcut.result, 'FAIL')

  const nested = worktree.decideReloadMatch({
    realPath: '/tmp/checkout-a',
    branch: 'dev-a',
    stateRoot: '/tmp/checkout-a/nested',
  })
  assert.equal(nested.result, 'FAIL')

  const matched = worktree.decideReloadMatch({
    realPath: '/tmp/checkout-a',
    branch: 'dev-a',
    stateRoot: '/tmp/checkout-a',
  })
  assert.equal(matched.result, 'PASS')
  assert.match(String(matched.reason), /path|branch|state root/i)
})

test('decideExit requires an observed exit_worktree call and a kept checkout branch', async () => {
  assert.equal(existsSync(worktreePath), true, 'experiments/dsh-probe/worktree.js must exist')
  const worktree = await import(worktreePath)
  assert.equal(typeof worktree.decideExit, 'function')

  const existsOnly = worktree.decideExit({
    exitObserved: false,
    checkoutKept: true,
    branchKept: true,
  })
  assert.equal(existsOnly.result, 'FAIL')
  assert.match(String(existsOnly.reason), /exit_worktree/i)

  const observed = worktree.decideExit({
    exitObserved: true,
    checkoutKept: true,
    branchKept: true,
  })
  assert.equal(observed.result, 'PASS')
  assert.match(String(observed.reason), /exit_worktree/)
})

test('trace records for 0D keep required fields and fake identifiers', async () => {
  const probe = await import(runnerPath)
  const record = probe.traceRecord({
    caseId: '0D',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'outside-checkout',
    model: 'probe-fake',
    toolNames: ['write', 'bash'],
    event: 'outside-checkout',
    elapsedMs: 4,
    result: 'NOT_RUN',
    reason: 'not-started',
    profileKind: 'temporary',
  })
  for (const field of TRACE_FIELDS) {
    assert.equal(Object.hasOwn(record, field), true, `missing ${field}`)
  }
  assert.equal(record.caseId, '0D')
  assert.doesNotMatch(JSON.stringify(record), /authorization|api[_-]?key|bearer /i)
})
