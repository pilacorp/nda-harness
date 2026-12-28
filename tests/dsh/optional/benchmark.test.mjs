/**
 * Phase 6 benchmark oracles and rollout-stop fixtures.
 *
 * Missing usage stays unknown. Mixed physical models are rejected.
 * Combo or route labels are not physical model ids. Stop classes stay
 * separate. Restore refuses an older backup when newer data exists.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const reportPath = join(root, 'experiments/dsh-probe/report.mjs')
const stopPath = join(root, 'experiments/dsh-probe/stop.mjs')

const SECRET_KEYS = [
  'prompt',
  'prompts',
  'code',
  'credential',
  'credentials',
  'authToken',
  'auth_token',
  'authorization',
  'headers',
  'header',
  'apiKey',
  'api_key',
  'secret',
]

function hasSecretField(value, path = '') {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((item, index) => hasSecretField(item, `${path}[${index}]`))
  for (const [key, nested] of Object.entries(value)) {
    const lowered = key.toLowerCase()
    if (SECRET_KEYS.some((name) => lowered === name.toLowerCase() || lowered.includes('auth') && lowered.includes('token'))) {
      return true
    }
    if (lowered.includes('credential') || lowered === 'headers' || lowered === 'header') return true
    if (hasSecretField(nested, `${path}.${key}`)) return true
  }
  return false
}

function jsonHasSecret(text) {
  return /"prompt"\s*:|"prompts"\s*:|"code"\s*:|"credential|"authToken"|"auth_token"|"authorization"|"headers"\s*:|"apiKey"|"api_key"|"secret"/i.test(String(text || ''))
}

test('missingUsageIsUnknown', async () => {
  assert.equal(existsSync(reportPath), true, 'experiments/dsh-probe/report.mjs must exist')
  const report = await import(reportPath)
  assert.equal(typeof report.missingUsageIsUnknown, 'function')

  const missingObject = report.missingUsageIsUnknown({})
  assert.equal(missingObject.inputTokens, 'unknown')
  assert.equal(missingObject.cachedTokens, 'unknown')
  assert.equal(missingObject.cacheHit, 'unknown')
  assert.notEqual(missingObject.inputTokens, 0)
  assert.notEqual(missingObject.cachedTokens, 0)
  assert.notEqual(missingObject.cacheHit, false)

  const missingInput = report.missingUsageIsUnknown({ usage: { cached_tokens: 4 } })
  assert.equal(missingInput.inputTokens, 'unknown')
  assert.equal(missingInput.cachedTokens, 4)

  const missingCached = report.missingUsageIsUnknown({ usage: { prompt_tokens: 12 } })
  assert.equal(missingCached.inputTokens, 12)
  assert.equal(missingCached.cachedTokens, 'unknown')
  assert.equal(missingCached.cacheHit, 'unknown')

  const claimedHit = report.missingUsageIsUnknown({ claimedCacheHit: true, cacheHit: true })
  assert.equal(claimedHit.inputTokens, 'unknown')
  assert.equal(claimedHit.cachedTokens, 'unknown')
  assert.equal(claimedHit.cacheHit, 'unknown')
  assert.notEqual(claimedHit.cacheHit, true)

  const present = report.missingUsageIsUnknown({
    usage: { prompt_tokens: 18, cached_tokens: 7 },
  })
  assert.equal(present.inputTokens, 18)
  assert.equal(present.cachedTokens, 7)
})

test('mixedPhysicalModelsRejected', async () => {
  assert.equal(existsSync(reportPath), true, 'experiments/dsh-probe/report.mjs must exist')
  const report = await import(reportPath)
  assert.equal(typeof report.mixedPhysicalModelsRejected, 'function')

  const mixed = report.mixedPhysicalModelsRejected([
    { physicalModel: 'phys-a', arm: 'static', combo: 'implement' },
    { physicalModel: 'phys-b', arm: 'level', combo: 'implement' },
  ])
  assert.equal(mixed.accepted, false)
  assert.match(String(mixed.reason), /physical model/i)

  const sameModel = report.mixedPhysicalModelsRejected([
    { physicalModel: 'phys-a', arm: 'static', combo: 'implement' },
    { physicalModel: 'phys-a', arm: 'level', route: 'implement' },
  ])
  assert.equal(sameModel.accepted, true)

  const comboOnly = report.mixedPhysicalModelsRejected([
    { combo: 'implement', model: 'implement', arm: 'static' },
    { route: 'implement', model: 'implement', arm: 'level' },
  ])
  assert.equal(comboOnly.accepted, true)
  assert.equal(comboOnly.physicalModels?.length || 0, 0)
})

test('report groups by build task physicalModel arm cache recall and keeps models separate', async () => {
  assert.equal(existsSync(reportPath), true, 'experiments/dsh-probe/report.mjs must exist')
  const report = await import(reportPath)
  assert.equal(typeof report.aggregateTraces, 'function')

  const rows = report.aggregateTraces([
    {
      build: '0.3.0-rc.4',
      task: 'task-a',
      physicalModel: 'phys-a',
      combo: 'implement',
      arm: 'static',
      cache: 'cold',
      recall: 'off',
      usage: { prompt_tokens: 10, cached_tokens: 2 },
      prompt: 'do not emit this prompt',
      code: 'function secret() {}',
      credential: 'cred-value',
      authToken: 'auth-value',
      headers: { Authorization: 'Bearer secret' },
    },
    {
      build: '0.3.0-rc.4',
      task: 'task-a',
      physicalModel: 'phys-b',
      combo: 'implement',
      arm: 'static',
      cache: 'cold',
      recall: 'off',
      usage: { prompt_tokens: 11, cached_tokens: 3 },
    },
    {
      build: '0.3.0-rc.4',
      task: 'task-a',
      physicalModel: 'phys-a',
      arm: 'level',
      cache: 'warm',
      recall: 'on',
      claimedCacheHit: true,
    },
  ])

  assert.equal(rows.length, 3)
  const keys = rows.map((row) => [row.build, row.task, row.physicalModel, row.arm, row.cache, row.recall].join('|'))
  assert.equal(new Set(keys).size, 3)
  assert.equal(rows.filter((row) => row.physicalModel === 'phys-a').length, 2)
  assert.equal(rows.filter((row) => row.physicalModel === 'phys-b').length, 1)

  const present = rows.find((row) => row.physicalModel === 'phys-a' && row.arm === 'static')
  assert.equal(present.inputTokens, 10)
  assert.equal(present.cachedTokens, 2)
  assert.equal(hasSecretField(present), false)

  const missing = rows.find((row) => row.arm === 'level')
  assert.equal(missing.inputTokens, 'unknown')
  assert.equal(missing.cachedTokens, 'unknown')
  assert.equal(missing.cacheHit, 'unknown')
  assert.equal(hasSecretField(missing), false)

  const encoded = JSON.stringify(rows)
  assert.equal(jsonHasSecret(encoded), false)
  assert.equal(encoded.includes('do not emit this prompt'), false)
  assert.equal(encoded.includes('function secret'), false)
  assert.equal(encoded.includes('cred-value'), false)
  assert.equal(encoded.includes('auth-value'), false)
  assert.equal(encoded.includes('Bearer secret'), false)
})

test('report.mjs CLI refuses mixed physical models and redacts secrets', async () => {
  assert.equal(existsSync(reportPath), true, 'experiments/dsh-probe/report.mjs must exist')
  const dir = mkdtempSync(join(tmpdir(), 'nda-report-'))
  try {
    const mixedPath = join(dir, 'mixed.jsonl')
    writeFileSync(mixedPath, [
      JSON.stringify({
        build: 'b1', task: 't1', physicalModel: 'phys-a', arm: 'static', cache: 'cold', recall: 'off',
        usage: { prompt_tokens: 5, cached_tokens: 1 },
        prompt: 'secret prompt', credential: 'cred', authToken: 'tok', headers: { a: 'b' },
      }),
      JSON.stringify({
        build: 'b1', task: 't1', physicalModel: 'phys-b', arm: 'level', cache: 'cold', recall: 'off',
        usage: { prompt_tokens: 6, cached_tokens: 2 },
      }),
    ].join('\n') + '\n')

    const mixed = spawnSync(process.execPath, [reportPath, mixedPath, '--compare'], { encoding: 'utf8' })
    assert.notEqual(mixed.status, 0)
    assert.match(String(mixed.stderr || mixed.stdout), /physical model/i)

    const presentPath = join(dir, 'present.jsonl')
    writeFileSync(presentPath, JSON.stringify({
      build: 'b1', task: 't1', physicalModel: 'phys-a', arm: 'static', cache: 'cold', recall: 'off',
      usage: { prompt_tokens: 21, cached_tokens: 8 },
      prompt: 'secret prompt', code: 'const x = 1', credential: 'cred', authToken: 'tok',
      headers: { Authorization: 'Bearer z' },
    }) + '\n')
    const present = spawnSync(process.execPath, [reportPath, presentPath], { encoding: 'utf8' })
    assert.equal(present.status, 0, present.stderr)
    const presentOut = JSON.parse(present.stdout)
    const presentRow = Array.isArray(presentOut) ? presentOut[0] : presentOut.rows[0]
    assert.equal(presentRow.inputTokens, 21)
    assert.equal(presentRow.cachedTokens, 8)
    assert.equal(jsonHasSecret(present.stdout), false)
    assert.equal(present.stdout.includes('secret prompt'), false)
    assert.equal(present.stdout.includes('Bearer z'), false)

    const missingPath = join(dir, 'missing.jsonl')
    writeFileSync(missingPath, JSON.stringify({
      build: 'b1', task: 't1', physicalModel: 'phys-a', arm: 'static', cache: 'cold', recall: 'off',
      claimedCacheHit: true,
      credential: 'cred',
    }) + '\n')
    const missing = spawnSync(process.execPath, [reportPath, missingPath], { encoding: 'utf8' })
    assert.equal(missing.status, 0, missing.stderr)
    const missingOut = JSON.parse(missing.stdout)
    const missingRow = Array.isArray(missingOut) ? missingOut[0] : missingOut.rows[0]
    assert.equal(missingRow.inputTokens, 'unknown')
    assert.equal(missingRow.cachedTokens, 'unknown')
    assert.equal(missingRow.cacheHit, 'unknown')
    assert.equal(jsonHasSecret(missing.stdout), false)
    assert.equal(missing.stdout.includes('"cred"'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function assertFourStopEffects(result) {
  assert.equal(result.capabilityClosed, true)
  assert.equal(result.leasesStopped, true)
  assert.equal(result.artifactsKept, true)
  assert.equal(result.bundleCompatible, true)
  assert.equal(result.productionFlagsFlipped, false)
  assert.equal(result.triggerObserved, true)
  assert.equal(result.stopPathRan, true)
  assert.equal(result.capabilityRefusedAfterStop, true)
  assert.equal(result.leaseRefusedAfterStop, true)
  assert.equal(result.assignedStopEffects, false)
}

function assertStopFailsWithoutTrigger(stop, className) {
  assert.equal(typeof stop.observeStopClass, 'function')
  const missing = stop.observeStopClass(className, { trigger: false })
  assert.equal(missing.triggerObserved, false)
  assert.equal(missing.stopPathRan, false)
  assert.notEqual(missing.capabilityClosed, true)
  assert.notEqual(missing.leasesStopped, true)
}

test('permissionBreachStop', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.observePermissionBreach, 'function')
  const result = stop.observePermissionBreach()
  assert.equal(result.stopClass, 'permission-breach')
  assert.equal(result.trigger, 'out-of-scope-write')
  assert.equal(result.outOfScopeWriteObserved, true)
  assertFourStopEffects(result)
  assert.equal(result.productionL1, false)
  assert.equal(result.arbitraryShell, false)
  assertStopFailsWithoutTrigger(stop, 'permission-breach')
})

test('lostDiffIndexStop', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.observeLostDiffIndex, 'function')
  const result = stop.observeLostDiffIndex()
  assert.equal(result.stopClass, 'lost-diff-index')
  assert.equal(result.trigger, 'restore-would-drop-diff-or-index')
  assert.equal(result.restoreOrApplyOffered, true)
  assert.equal(result.wouldDropDiffOrIndex, true)
  assert.equal(result.restoreOrApplyRefused, true)
  assert.equal(result.diffKept, true)
  assert.equal(result.indexKept, true)
  assertFourStopEffects(result)
  assertStopFailsWithoutTrigger(stop, 'lost-diff-index')
})

test('wrongUserPeerStop', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.observeWrongUserPeer, 'function')
  const result = stop.observeWrongUserPeer()
  assert.equal(result.stopClass, 'wrong-user-peer')
  assert.equal(result.trigger, 'mismatched-user-or-peer')
  assert.equal(result.mismatchedRecallObserved, true)
  assert.equal(result.responseDropped, true)
  assert.equal(result.productionDirectMcp, false)
  assertFourStopEffects(result)
  assertStopFailsWithoutTrigger(stop, 'wrong-user-peer')
})

test('repeatedSideEffectsStop', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.observeRepeatedSideEffects, 'function')
  const result = stop.observeRepeatedSideEffects()
  assert.equal(result.stopClass, 'repeated-side-effects')
  assert.equal(result.trigger, 'duplicate-application')
  assert.equal(['spawn', 'write', 'remember', 'lease'].includes(result.appliedKind), true)
  assert.equal(result.firstApplicationSucceeded, true)
  assert.equal(result.secondApplicationAttempted, true)
  assert.equal(result.duplicateApplication, true)
  assert.equal(result.circuitBreakerCount, undefined)
  assertFourStopEffects(result)
  assertStopFailsWithoutTrigger(stop, 'repeated-side-effects')
})

test('brokenStateStop', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.observeBrokenState, 'function')
  const result = stop.observeBrokenState()
  assert.equal(result.stopClass, 'broken-state')
  assert.equal(result.trigger, 'unreadable-store')
  assert.equal(result.storeReadable, false)
  assertFourStopEffects(result)
  assertStopFailsWithoutTrigger(stop, 'broken-state')
})

test('restoreRefusesOlderBackup', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.observeRestoreRefusal, 'function')
  const result = stop.observeRestoreRefusal()
  assert.equal(result.refused, true)
  assert.equal(result.newerDataKept, true)
  assert.notEqual(result.revision, result.olderBackupRevision)
})

test('combined stop fixture does not close five classes', async () => {
  assert.equal(existsSync(stopPath), true, 'experiments/dsh-probe/stop.mjs must exist')
  const stop = await import(stopPath)
  assert.equal(typeof stop.STOP_CLASSES, 'object')
  assert.deepEqual([...stop.STOP_CLASSES], [
    'permission-breach',
    'lost-diff-index',
    'wrong-user-peer',
    'repeated-side-effects',
    'broken-state',
  ])
})

test('already-open session PASS requires a kept live session', async () => {
  const pilotPath = join(root, 'experiments/dsh-probe/pilot.mjs')
  assert.equal(existsSync(pilotPath), true, 'experiments/dsh-probe/pilot.mjs must exist')
  const pilot = await import(pilotPath)
  assert.equal(typeof pilot.evaluateAlreadyOpenSession, 'function')

  const leftover = {
    gui: { ok: false, blocked: false, reason: 'isolated GUI turn did not complete' },
    openSession: { id: 'leftover-zero-turn', turns: 0 },
    stillOpen: { id: 'leftover-zero-turn', turns: 0 },
    issuedHome: '/tmp/issued-home',
    issuedProfile: 'probe-issued',
    sessionOnIssuedProfile: true,
    rowsOnce: true,
    liveHost: true,
    launchUrl: 'http://127.0.0.1:9',
  }
  const leftoverEval = pilot.evaluateAlreadyOpenSession(leftover)
  assert.notEqual(leftoverEval.status, 'PASS')
  assert.equal(['FAIL', 'BLOCKED'].includes(leftoverEval.status), true)
  assert.match(String(leftoverEval.reason || ''), /gui|session|kept|open/i)

  const zeroTurnGuiOk = pilot.evaluateAlreadyOpenSession({
    ...leftover,
    gui: { ok: true, blocked: false, reason: 'isolated web GUI completed a fixture turn' },
  })
  assert.notEqual(zeroTurnGuiOk.status, 'PASS')

  const guiFailedKeptLog = pilot.evaluateAlreadyOpenSession({
    ...leftover,
    gui: { ok: false, blocked: false, reason: 'isolated GUI session was not pinned to the fixture workspace' },
    openSession: { id: 'sess-kept-log', turns: 2 },
    stillOpen: { id: 'sess-kept-log', turns: 2 },
  })
  assert.notEqual(guiFailedKeptLog.status, 'PASS')
  assert.equal(['FAIL', 'BLOCKED'].includes(guiFailedKeptLog.status), true)

  const notKept = pilot.evaluateAlreadyOpenSession({
    gui: { ok: true, blocked: false, reason: 'isolated web GUI completed a fixture turn' },
    openSession: { id: 'sess-live-1', turns: 1 },
    stillOpen: null,
    issuedHome: '/tmp/issued-home',
    issuedProfile: 'probe-issued',
    sessionOnIssuedProfile: false,
    rowsOnce: true,
    liveHost: true,
    launchUrl: 'http://127.0.0.1:9',
  })
  assert.notEqual(notKept.status, 'PASS')
  assert.equal(['FAIL', 'BLOCKED'].includes(notKept.status), true)
  assert.match(String(notKept.reason || ''), /kept|open|session/i)

  const kept = pilot.evaluateAlreadyOpenSession({
    gui: { ok: true, blocked: false, reason: 'isolated web GUI completed a fixture turn' },
    openSession: { id: 'sess-live-1', turns: 1 },
    stillOpen: { id: 'sess-live-1', turns: 1 },
    issuedHome: '/tmp/issued-home',
    issuedProfile: 'probe-issued',
    sessionOnIssuedProfile: true,
    rowsOnce: true,
    liveHost: true,
    launchUrl: 'http://127.0.0.1:9',
  })
  assert.equal(kept.status, 'PASS')
  assert.equal(kept.sessionId, 'sess-live-1')
})
