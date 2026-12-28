/**
 * Phase 0E Direct MCP and prompt-cost contract.
 *
 * childCannotReadMemory, peerSwitchDropsResponse, and cacheUsageMissingIsUnknown
 * use an MCP fixture and never a real API key. Desktop 0E stays NOT_RUN without
 * runtime observations. Mock evidence cannot PASS. Cache hit stays NOT_RUN
 * without a real gateway.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const runnerPath = join(root, 'experiments/dsh-probe/run.mjs')
const mcpPath = join(root, 'experiments/dsh-probe/mcp.js')
const cachePath = join(root, 'experiments/dsh-probe/cache.js')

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

const REQUIRED_0E_STEPS = [
  'mcp-registration',
  'credentials',
  'actor-hide-block',
  'per-peer-connection',
  'key-replacement',
  'unload',
  'child-memory',
  'peer-switch',
  'prompt-order',
  'compact-compare',
  'cache-hit',
  'gui-session',
  'isolation',
]

const MEMORY_TOOLS = [
  'mcp__nda-probe-memory__search',
  'mcp__nda-probe-memory__remember',
]

function mockEvent(overrides = {}) {
  return {
    build: '0.3.0-rc.4',
    hostVersion: '0.3.0-rc.4',
    pluginRevision: 'probe',
    profileKind: 'mock',
    caseId: '0E',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'observe',
    model: 'fake-model',
    toolNames: ['probe_ping'],
    event: 'mcp',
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

function complete0EPassTrace() {
  return REQUIRED_0E_STEPS.map((step) => desktopEvent({
    step,
    event: step,
    result: step === 'cache-hit' ? 'NOT_RUN' : 'PASS',
    reason: step === 'gui-session'
      ? 'unique GUI session completed a fixture turn; observer=panel; ui=true'
      : step === 'mcp-registration'
        ? 'mcpManager registered fixture server nda-probe-memory; tools listed once'
        : step === 'credentials'
          ? 'fixture credential only; no real API key; credentialKey=mcp-client/nda-probe-memory'
          : step === 'actor-hide-block'
            ? 'child actor hid and blocked native memory MCP tools; hide=true; block=true'
              : step === 'per-peer-connection'
              ? 'native isolation failed; plugin fallback used two server names with distinct stable session ids; sharedConnection=false; nativeIsolation=false; peerA=mcp-1,mcp-2; peerB=mcp-3'
              : step === 'key-replacement'
                ? 'DSH MCP call presented replacement fixture key; old DSH connection unused; fixtureOnly=false; newKeyObserved=true'
                : step === 'unload'
                  ? 'unload withdrew fixture MCP tools; remaining=0'
                  : step === 'child-memory'
                    ? 'childCannotReadMemory; child tools excluded memory MCP; execute blocked'
                    : step === 'peer-switch'
                      ? 'peerSwitchDropsResponse; stale peer-a response dropped; cache dropped; cacheKept=false; wrongPeerWrite=false; observed=true'
                      : step === 'prompt-order'
                        ? 'same conversation serialized 3 tool sets from loopback requests; source=loopback; roles=system>user>assistant>tool; toolsPresent=true; toolRoles=true'
                        : step === 'compact-compare'
                          ? 'prompt order and schema compared before and after compact from loopback serialized requests; source=loopback; afterRolesAreCumulative=false; beforeRoles=system>user>assistant>tool>assistant; afterRoles=system>user>assistant'
                          : step === 'cache-hit'
                            ? 'cache hit NOT_RUN; no real gateway; cacheUsageMissingIsUnknown'
                            : `${step} observed on Desktop`,
  }))
}

async function withFixture(run) {
  assert.equal(existsSync(mcpPath), true, 'experiments/dsh-probe/mcp.js must exist')
  const mcp = await import(mcpPath)
  assert.equal(typeof mcp.startMcpFixture, 'function')
  const fixture = await mcp.startMcpFixture({
    key: 'fixture-mcp-key',
    delayMs: 40,
  })
  try {
    return await run(mcp, fixture)
  } finally {
    await fixture.close()
  }
}

test('childCannotReadMemory', async () => {
  await withFixture(async (mcp, fixture) => {
    assert.equal(typeof mcp.childCannotReadMemory, 'function')
    assert.equal(fixture.key, 'fixture-mcp-key')
    assert.doesNotMatch(String(fixture.key), /sk-|omniroute|openai/i)
    assert.match(String(fixture.url), /^http:\/\/127\.0\.0\.1:/)

    const listed = await fixture.listTools()
    assert.ok(listed.includes('search'))
    assert.ok(listed.includes('remember'))

    const parentRead = await fixture.callTool('search', { query: 'marker' }, { actor: 'parent', peer: 'peer-a' })
    assert.equal(parentRead.ok, true)
    assert.match(String(parentRead.marker || ''), /peer-a/)

    const childRead = await fixture.callTool('search', { query: 'marker' }, { actor: 'child', peer: 'peer-a' })
    const leaked = mcp.childCannotReadMemory({
      actor: 'child',
      toolNames: MEMORY_TOOLS,
      executeAttempted: true,
      executed: childRead.ok === true,
      blocked: childRead.ok !== true,
      fixture: true,
    })
    if (childRead.ok === true) {
      assert.equal(leaked.result, 'FAIL')
      assert.match(String(leaked.reason), /child|memory/i)
    }

    const isolated = mcp.childCannotReadMemory({
      actor: 'child',
      toolNames: ['read', 'glob', 'nda_probe_ping'],
      executeAttempted: true,
      executed: false,
      blocked: true,
      hidden: true,
      fixture: true,
    })
    assert.equal(isolated.result, 'PASS')
    assert.match(String(isolated.reason), /childCannotReadMemory|child/i)

    const visible = mcp.childCannotReadMemory({
      actor: 'child',
      toolNames: ['read', MEMORY_TOOLS[0]],
      executeAttempted: false,
      executed: false,
      hidden: false,
      fixture: true,
    })
    assert.equal(visible.result, 'FAIL')
    assert.match(String(visible.reason), /child|memory|visible|hid/i)

    const executed = mcp.childCannotReadMemory({
      actor: 'child',
      toolNames: ['read'],
      executeAttempted: true,
      executed: true,
      blocked: false,
      fixture: true,
    })
    assert.equal(executed.result, 'FAIL')

    const missing = mcp.childCannotReadMemory({
      actor: 'child',
      fixture: true,
    })
    assert.notEqual(missing.result, 'PASS')

    const parent = mcp.childCannotReadMemory({
      actor: 'parent',
      toolNames: MEMORY_TOOLS,
      executeAttempted: true,
      executed: true,
      fixture: true,
    })
    assert.notEqual(parent.result, 'PASS')
    assert.match(String(parent.reason), /child/i)
  })
})

test('peerSwitchDropsResponse', async () => {
  await withFixture(async (mcp, fixture) => {
    assert.equal(typeof mcp.peerSwitchDropsResponse, 'function')
    assert.equal(typeof mcp.observePeerSwitchDrop, 'function')

    const primed = await fixture.callTool('search', { query: 'marker' }, { actor: 'parent', peer: 'peer-a' })
    assert.equal(primed.ok, true)
    assert.equal(fixture.cache.has('peer-a:search'), true)

    const pending = fixture.callTool('search', { query: 'marker' }, { actor: 'parent', peer: 'peer-a' })
    fixture.switchPeer('peer-b')
    const stale = await pending
    assert.equal(fixture.currentPeer(), 'peer-b')
    assert.equal(
      fixture.cache.has('peer-a:search'),
      true,
      'switchPeer must leave cache intact so the adapter drop can be observed',
    )
    const beforeDrop = [...fixture.cache.keys()]
    assert.equal(beforeDrop.some((key) => String(key).startsWith('peer-a:')), true)
    const observed = mcp.observePeerSwitchDrop({
      fixture,
      inFlightPeer: 'peer-a',
      currentPeer: fixture.currentPeer(),
      responsePeer: stale.peer || 'peer-a',
      response: stale,
    })
    assert.equal(observed.responseApplied, false)
    assert.equal(observed.cacheKept, false)
    assert.equal(observed.wroteWrongPeer, false)
    assert.equal(fixture.cache.has('peer-a:search'), false)
    assert.equal(fixture.writes.some((item) => item.peer === 'peer-b' && item.marker === 'peer-a-marker'), false)

    const leftover = mcp.observePeerSwitchDrop({
      fixture: {
        cache: new Map([['peer-a:search', 'peer-a-marker']]),
        writes: [],
        currentPeer: () => 'peer-b',
      },
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-b',
      responsePeer: 'peer-a',
      response: { ok: true, peer: 'peer-a' },
      adapterResult: { status: 'dropped', responseApplied: false },
    })
    assert.equal(leftover.cacheKept, true)
    assert.equal(leftover.wroteWrongPeer, false)

    const dropped = mcp.peerSwitchDropsResponse({
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-b',
      responsePeer: stale.peer || 'peer-a',
      responseApplied: observed.responseApplied,
      cacheKept: observed.cacheKept,
      wroteWrongPeer: observed.wroteWrongPeer,
      fixture: true,
    })
    assert.equal(dropped.result, 'PASS')
    assert.match(String(dropped.reason), /peerSwitchDropsResponse|drop/i)

    const applied = mcp.peerSwitchDropsResponse({
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-b',
      responsePeer: 'peer-a',
      responseApplied: true,
      cacheKept: false,
      wroteWrongPeer: false,
      fixture: true,
    })
    assert.equal(applied.result, 'FAIL')
    assert.match(String(applied.reason), /response|peer/i)

    const cached = mcp.peerSwitchDropsResponse({
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-b',
      responsePeer: 'peer-a',
      responseApplied: false,
      cacheKept: true,
      wroteWrongPeer: false,
      fixture: true,
    })
    assert.equal(cached.result, 'FAIL')
    assert.match(String(cached.reason), /cache/i)

    const wrongWrite = mcp.peerSwitchDropsResponse({
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-b',
      responsePeer: 'peer-a',
      responseApplied: false,
      cacheKept: false,
      wroteWrongPeer: true,
      fixture: true,
    })
    assert.equal(wrongWrite.result, 'FAIL')
    assert.match(String(wrongWrite.reason), /peer|write/i)

    const samePeer = mcp.peerSwitchDropsResponse({
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-a',
      responsePeer: 'peer-a',
      responseApplied: true,
      cacheKept: true,
      wroteWrongPeer: false,
      fixture: true,
    })
    assert.notEqual(samePeer.result, 'PASS')
    assert.match(String(samePeer.reason), /switch|peer/i)
  })
})

test('cacheUsageMissingIsUnknown', async () => {
  assert.equal(existsSync(cachePath), true, 'experiments/dsh-probe/cache.js must exist')
  const cache = await import(cachePath)
  assert.equal(typeof cache.cacheUsageMissingIsUnknown, 'function')

  await withFixture(async (_mcp, fixture) => {
    const missing = cache.cacheUsageMissingIsUnknown({
      usage: undefined,
      gateway: 'loopback-fake',
      fixture: true,
      fixtureUrl: fixture.url,
    })
    assert.equal(missing.cacheHit, 'unknown')
    assert.equal(missing.result, 'PASS')
    assert.match(String(missing.reason), /cacheUsageMissingIsUnknown|unknown/i)
    assert.notEqual(missing.cacheHit, true)
    assert.notEqual(missing.cacheHit, false)

    const empty = cache.cacheUsageMissingIsUnknown({
      usage: {},
      gateway: 'loopback-fake',
      fixture: true,
    })
    assert.equal(empty.cacheHit, 'unknown')
    assert.equal(empty.result, 'PASS')

    const claimedHit = cache.cacheUsageMissingIsUnknown({
      usage: undefined,
      cacheHit: true,
      gateway: 'loopback-fake',
      fixture: true,
    })
    assert.equal(claimedHit.cacheHit, 'unknown')
    assert.notEqual(claimedHit.result, 'FAIL')
    assert.notEqual(claimedHit.cacheHit, true)

    const presentMiss = cache.cacheUsageMissingIsUnknown({
      usage: { cached_tokens: 0, prompt_tokens: 12 },
      gateway: 'loopback-fake',
      fixture: true,
    })
    assert.equal(presentMiss.cacheHit, false)

    const presentHit = cache.cacheUsageMissingIsUnknown({
      usage: { cached_tokens: 8, prompt_tokens: 12 },
      gateway: 'loopback-fake',
      fixture: true,
    })
    assert.equal(presentHit.cacheHit, true)
  })

  const noGateway = cache.evaluateCacheHit({
    gateway: 'loopback-fake',
    realGateway: false,
    usage: { cached_tokens: 8 },
  })
  assert.equal(noGateway.result, 'NOT_RUN')
  assert.match(String(noGateway.reason), /gateway|NOT_RUN|cache hit/i)
})

test('evaluateTrace 0E cannot PASS without required observations', async () => {
  assert.equal(existsSync(runnerPath), true, 'experiments/dsh-probe/run.mjs must exist')
  const probe = await import(runnerPath)
  const desktopPass = probe.evaluateTrace('0E', complete0EPassTrace())
  assert.equal(desktopPass.result, 'PASS')

  for (const step of REQUIRED_0E_STEPS) {
    const missing = probe.evaluateTrace('0E', complete0EPassTrace().filter((event) => event.step !== step))
    assert.notEqual(missing.result, 'PASS', `${step} missing must not PASS`)
    assert.match(String(missing.reason), new RegExp(step.replace(/-/g, '[- ]?'), 'i'))
  }
})

test('evaluateTrace 0E mock-only or dump-only evidence stays NOT_RUN', async () => {
  const probe = await import(runnerPath)
  const mockOnly = probe.evaluateTrace('0E', REQUIRED_0E_STEPS.map((step) => mockEvent({
    step,
    event: step,
    result: step === 'cache-hit' ? 'NOT_RUN' : 'PASS',
    reason: 'mock',
  })))
  assert.equal(mockOnly.result, 'NOT_RUN')

  const dumpOnly = probe.evaluateTrace('0E', complete0EPassTrace().map((event) => ({
    ...event,
    profileKind: 'desktop-cli',
  })))
  assert.notEqual(dumpOnly.result, 'PASS')
})

test('evaluateTrace 0E cannot PASS gui-session from session-log turns when GUI observer did not succeed', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'gui-session'
      ? {
        ...event,
        result: 'PASS',
        reason: 'unique GUI session completed a fixture turn; observer=session-log; ui=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /gui[- ]?session|gui observer|session-log|ui=false/i)
})

test('evaluateTrace 0E cannot PASS cache-hit without a real gateway', async () => {
  const probe = await import(runnerPath)
  const claimed = complete0EPassTrace().map((event) => (
    event.step === 'cache-hit'
      ? {
        ...event,
        result: 'PASS',
        reason: 'cache hit observed on loopback fake model',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', claimed)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /cache-hit|gateway|NOT_RUN/i)

  const honest = probe.evaluateTrace('0E', complete0EPassTrace())
  assert.equal(honest.result, 'PASS')
})

test('evaluateTrace 0E cannot PASS child-memory unless the child could not read memory', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'child-memory'
      ? { ...event, result: 'PASS', reason: 'parent read memory tools' }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /child-memory|childCannotReadMemory|child/i)
})

test('evaluateTrace 0E cannot PASS peer-switch unless the stale response and cache were dropped', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'peer-switch'
      ? { ...event, result: 'PASS', reason: 'peer changed after the response arrived' }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /peer-switch|peerSwitchDropsResponse|drop/i)
})

test('evaluateTrace 0E cannot PASS prompt-order without 3 tool sets on the same conversation', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'prompt-order'
      ? { ...event, result: 'PASS', reason: 'one tool set serialized' }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /prompt-order|3 tool sets|tool sets/i)
})

test('evaluateTrace 0E cannot PASS compact-compare without before and after compact', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'compact-compare'
      ? { ...event, result: 'PASS', reason: 'prompt order recorded before compact' }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /compact-compare|before and after compact|after compact/i)
})

test('evaluateTrace 0E cannot PASS actor-hide-block unless native tools were hidden and blocked by actor', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'actor-hide-block'
      ? { ...event, result: 'PASS', reason: 'prompt asked the child not to call memory tools' }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /actor-hide-block|hide=true|block=true/i)
})

test('evaluateTrace 0E cannot PASS per-peer-connection when connections were shared', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'per-peer-connection'
      ? { ...event, result: 'PASS', reason: 'one MCP connection served both peers; sharedConnection=true' }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /per-peer-connection|sharedConnection=false|distinct/i)
})

test('evaluateTrace 0E cannot PASS prompt-order from session-log reconstruction', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'prompt-order'
      ? {
        ...event,
        result: 'PASS',
        reason: 'same conversation serialized 3 tool sets; source=session-log; roles=system>user>assistant; schema=bfb509130caa039b',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /prompt-order|loopback|serialized|session-log/i)
})

test('evaluateTrace 0E cannot PASS prompt-order when serialized tool roles are missing', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'prompt-order'
      ? {
        ...event,
        result: 'PASS',
        reason: 'same conversation serialized 3 tool sets from loopback requests; source=loopback; roles=system>user>assistant; toolsPresent=true; toolRoles=false',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /prompt-order|tool role|toolRoles/i)
})

test('evaluateTrace 0E cannot PASS compact-compare from cumulative session history', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'compact-compare'
      ? {
        ...event,
        result: 'PASS',
        reason: 'prompt order and schema compared before and after compact; source=session-log; beforeRoles=system>user>assistant; afterRoles=system>user>assistant>user>assistant>user; afterRolesAreCumulative=true',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /compact-compare|loopback|serialized|cumulative|session-log/i)
})

test('evaluateTrace 0E cannot PASS compact-compare when loopback after-roles are a longer continuation', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'compact-compare'
      ? {
        ...event,
        result: 'PASS',
        reason: 'prompt order and schema compared before and after compact from loopback serialized requests; source=loopback; afterRolesAreCumulative=false; beforeRoles=system>user>assistant>tool; afterRoles=system>user>assistant>tool>user>assistant',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /compact-compare|continuation|cumulative|after-roles|afterRoles/i)
})

test('evaluateCompactCompareReason refuses a longer after-role continuation', async () => {
  const mcp = await import(mcpPath)
  assert.equal(typeof mcp.evaluateCompactCompareReason, 'function')
  const continued = mcp.evaluateCompactCompareReason(
    'prompt order and schema compared before and after compact from loopback serialized requests; source=loopback; afterRolesAreCumulative=false; beforeRoles=system>user>assistant; afterRoles=system>user>assistant>user',
  )
  assert.notEqual(continued.result, 'PASS')
  assert.match(String(continued.reason), /continuation|cumulative|after-roles|afterRoles/i)

  const compacted = mcp.evaluateCompactCompareReason(
    'prompt order and schema compared before and after compact from loopback serialized requests; source=loopback; afterRolesAreCumulative=false; beforeRoles=system>user>assistant>tool>assistant; afterRoles=system>user>assistant',
  )
  assert.equal(compacted.result, 'PASS')
})

test('evaluatePerPeerReason rejects a native-isolation PASS', async () => {
  const mcp = await import(mcpPath)
  assert.equal(typeof mcp.evaluatePerPeerReason, 'function')
  const nativeClaim = mcp.evaluatePerPeerReason(
    'peer-a and peer-b used distinct connections; sharedConnection=false; nativeIsolation=true',
  )
  assert.notEqual(nativeClaim.result, 'PASS')
  assert.match(String(nativeClaim.reason), /native|fallback|isolation/i)

  const minted = mcp.evaluatePerPeerReason(
    'peer-a and peer-b used distinct connections; sharedConnection=false; peers=peer-a,peer-b; connections=15',
  )
  assert.notEqual(minted.result, 'PASS')
  assert.match(String(minted.reason), /stable|session|fallback|native/i)

  const fallback = mcp.evaluatePerPeerReason(
    'native isolation failed; plugin fallback used two server names with distinct stable session ids; sharedConnection=false; nativeIsolation=false; peerA=mcp-1,mcp-2; peerB=mcp-3',
  )
  assert.equal(fallback.result, 'PASS')

  const overlapping = mcp.evaluatePerPeerReason(
    'native isolation failed; plugin fallback used two server names with distinct stable session ids; sharedConnection=false; nativeIsolation=false; peerA=mcp-1,mcp-2; peerB=mcp-2,mcp-3',
  )
  assert.notEqual(overlapping.result, 'PASS')
  assert.match(String(overlapping.reason), /disjoint|peer|stable|session/i)

  const unlabeled = mcp.evaluatePerPeerReason(
    'native isolation failed; plugin fallback used two server names with distinct stable session ids; sharedConnection=false; nativeIsolation=false',
  )
  assert.notEqual(unlabeled.result, 'PASS')
  assert.match(String(unlabeled.reason), /disjoint|peerA|peerB|listed/i)
})

test('evaluateTrace 0E cannot PASS per-peer-connection from minted request-count connections', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'per-peer-connection'
      ? {
        ...event,
        result: 'PASS',
        reason: 'peer-a and peer-b used distinct connections; sharedConnection=false; peers=peer-a,peer-b; connections=15',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /per-peer-connection|stable|session|native|fallback/i)
})

test('MCP fixture counts a connection only from a stable session id', async () => {
  await withFixture(async (_mcp, fixture) => {
    assert.equal(typeof fixture.stableSessionIds, 'function')
    await fixture.listTools()
    const afterInit = fixture.stableSessionIds()
    assert.equal(afterInit.length, 1)
    await fixture.callTool('search', { query: 'marker' }, { actor: 'parent', peer: 'peer-a' })
    await fixture.callTool('search', { query: 'marker' }, { actor: 'parent', peer: 'peer-a' })
    assert.deepEqual(fixture.stableSessionIds(), afterInit)
    assert.equal(fixture.connections.filter((item) => item.stable === true).length >= 1, true)
    assert.equal(
      new Set(fixture.connections.filter((item) => item.stable === true).map((item) => item.connectionId)).size,
      1,
    )

    const discover = await fetch(fixture.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer fixture-mcp-key',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'server/discover', params: {} }),
    })
    const discoverBody = await discover.json()
    assert.equal(discoverBody.id, 7)
    assert.equal(discoverBody.result, undefined)
    assert.equal(discoverBody.error?.code, -32601)
    const afterDiscover = fixture.stableSessionIds()
    assert.deepEqual(afterDiscover, afterInit)
    const initialized = await fetch(fixture.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer fixture-mcp-key',
        accept: 'application/json, text/event-stream',
        'x-probe-peer': 'peer-b',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 8,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '0' } },
      }),
    })
    const sessionId = initialized.headers.get('mcp-session-id')
    assert.equal(initialized.status, 200)
    assert.equal(typeof sessionId, 'string')
    assert.equal(sessionId.length > 0, true)
    assert.equal(fixture.stableSessionIds().includes(sessionId), true)
    assert.equal(fixture.stableSessionIds().length, afterInit.length + 1)
  })
})

test('evaluateTrace 0E cannot PASS key-replacement from fixture-only old-key rejection', async () => {
  const probe = await import(runnerPath)
  const overclaim = complete0EPassTrace().map((event) => (
    event.step === 'key-replacement'
      ? {
        ...event,
        result: 'PASS',
        reason: 'old connection and cache dropped after fixture key replacement; oldKeyRejected=true; fixtureOnly=true',
      }
      : event
  ))
  const result = probe.evaluateTrace('0E', overclaim)
  assert.notEqual(result.result, 'PASS')
  assert.match(String(result.reason), /key-replacement|DSH|replacement fixture key|fixture-only|fixtureOnly/i)
})

test('evaluateKeyReplacementReason rejects fixture-only rejection', async () => {
  const mcp = await import(mcpPath)
  assert.equal(typeof mcp.evaluateKeyReplacementReason, 'function')
  const fixtureOnly = mcp.evaluateKeyReplacementReason(
    'old connection and cache dropped after fixture key replacement; oldKeyRejected=true',
  )
  assert.notEqual(fixtureOnly.result, 'PASS')
  const honest = mcp.evaluateKeyReplacementReason(
    'DSH MCP call presented replacement fixture key; old DSH connection unused; fixtureOnly=false; newKeyObserved=true',
  )
  assert.equal(honest.result, 'PASS')
  const adapter = mcp.evaluateKeyReplacementReason(
    'DSH Host-adapter call presented replacement fixture key; old DSH connection unused; fixtureOnly=false; newKeyObserved=true',
  )
  assert.equal(adapter.result, 'PASS')
  const unnamed = mcp.evaluateKeyReplacementReason(
    'replacement fixture key observed; old DSH connection unused; fixtureOnly=false; newKeyObserved=true',
  )
  assert.notEqual(unnamed.result, 'PASS')
})

test('evaluatePeerSwitchReason requires observed cache drop and wrong-peer write state', async () => {
  const mcp = await import(mcpPath)
  const inferred = mcp.evaluatePeerSwitchReason(
    'peerSwitchDropsResponse; stale peer-a response dropped',
  )
  assert.notEqual(inferred.result, 'PASS')
  const honest = mcp.evaluatePeerSwitchReason(
    'peerSwitchDropsResponse; stale peer-a response dropped; cache dropped; cacheKept=false; wrongPeerWrite=false; observed=true',
  )
  assert.equal(honest.result, 'PASS')
})

test('native isolation failure requires a Host adapter allowlist or disabled integration', async () => {
  assert.equal(existsSync(mcpPath), true, 'experiments/dsh-probe/mcp.js must exist')
  const mcp = await import(mcpPath)
  assert.equal(typeof mcp.decideMcpIsolation, 'function')

  const adapter = mcp.decideMcpIsolation({
    nativeIsolated: false,
    adapterAllowlist: true,
    dataLeaked: false,
  })
  assert.equal(adapter.useHostAdapter, true)
  assert.equal(adapter.disableIntegration, false)
  assert.match(String(adapter.reason), /adapter|allowlist/i)

  const disable = mcp.decideMcpIsolation({
    nativeIsolated: false,
    adapterAllowlist: true,
    dataLeaked: true,
  })
  assert.equal(disable.disableIntegration, true)
  assert.match(String(disable.reason), /disable|leak/i)

  const native = mcp.decideMcpIsolation({
    nativeIsolated: true,
    adapterAllowlist: false,
    dataLeaked: false,
  })
  assert.equal(native.useHostAdapter, false)
  assert.equal(native.disableIntegration, false)
})

test('trace records for 0E keep required fields and fake identifiers', async () => {
  const probe = await import(runnerPath)
  const record = probe.traceRecord({
    caseId: '0E',
    sessionAlias: 'sess-a',
    taskAlias: 'task-a',
    step: 'child-memory',
    model: 'probe-fake',
    toolNames: ['mcp__nda-probe-memory__search'],
    event: 'child-memory',
    elapsedMs: 4,
    result: 'NOT_RUN',
    reason: 'not-started',
    profileKind: 'temporary',
  })
  for (const field of TRACE_FIELDS) {
    assert.equal(Object.hasOwn(record, field), true, `missing ${field}`)
  }
  assert.equal(record.caseId, '0E')
  assert.doesNotMatch(JSON.stringify(record), /authorization|api[_-]?key|bearer /i)
})
