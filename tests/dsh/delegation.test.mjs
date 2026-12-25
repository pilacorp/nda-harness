/**
 * Task 3A: batch Decision and durable assignment.
 *
 * Production Decision stays off until combo names are confirmed through a
 * local test gateway. Parallel write stays locked. Local spawn only.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const plugin = join(root, 'plugin/dsh')

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'nda-delegation-'))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' })
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  mkdirSync(join(dir, '.nda-harness'), { recursive: true })
  writeFileSync(join(dir, '.gitignore'), '.nda-harness/tasks/\n')
  writeFileSync(join(dir, 'README.md'), 'base\n')
  writeFileSync(join(dir, '.nda-harness/config.json'), JSON.stringify({
    schema_version: 1, test_command: 'true', workflow_mode: 'autonomous',
  }))
  git(dir, ['add', '.'])
  git(dir, ['commit', '-qm', 'configure'])
  return dir
}

function initTask(repo, taskId, intent = 'Add one setting') {
  const result = spawnSync('python3', [
    '-m', 'nda_harness.task_state', 'init', '--project', repo, '--task-id', taskId,
    '--request', '-',
  ], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({ actor: 'root', intent, task_type: 'feature' }),
    env: { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout)
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function batchFixture(overrides = {}) {
  return {
    sessionId: 'sess-1',
    workspace: '/tmp/ws',
    revision: 3,
    tasks: [
      { taskId: 'T1', assignmentId: 'asg-1', goal: 'Read module A', revision: 3, stage: 'intake' },
      { taskId: 'T2', assignmentId: 'asg-2', goal: 'Read module B', revision: 3, stage: 'intake' },
      { taskId: 'T3', assignmentId: 'asg-3', goal: 'Implement setting', revision: 3, stage: 'implementing' },
      { taskId: 'T4', assignmentId: 'asg-4', goal: 'Unknown work', revision: 3 },
    ],
    presets: ['explorer', 'architect', 'spec-author', 'researcher', 'developer', 'spec-reviewer', 'code-reviewer'],
    ...overrides,
  }
}

test('partialBatchFallback', async () => {
  const { resolveBatch } = await import('../../plugin/dsh/decision.js')
  let calls = 0
  const result = await resolveBatch(batchFixture(), undefined, {
    enableDecision: true,
    transport: async (payload) => {
      calls += 1
      assert.equal(payload.tasks.length, 4)
      assert.deepEqual(Object.keys(payload).sort(), ['presets', 'tasks'])
      for (const task of payload.tasks) {
        assert.deepEqual(Object.keys(task).sort(), ['goal', 'taskId'])
      }
      return {
        assignments: [
          { taskId: 'T1', preset: 'explorer' },
          { taskId: 'T2', preset: 'explorer' },
          { taskId: 'T1', preset: 'developer' },
        ],
      }
    },
  })
  assert.equal(calls, 1)
  const assigned = Object.fromEntries(result.assignments.map(item => [item.taskId, item]))
  assert.equal(assigned.T1.preset, 'explorer')
  assert.equal(assigned.T2.preset, 'explorer')
  assert.equal(assigned.T1.source, 'decision')
  assert.equal(assigned.T2.source, 'decision')
  assert.equal(assigned.T3.preset, 'developer')
  assert.equal(assigned.T3.source, 'rule')
  assert.equal(result.unresolved.some(item => item.taskId === 'T4'), true)
  assert.equal(result.assignments.some(item => item.taskId === 'T4'), false)
  assert.equal(result.assignments.filter(item => item.taskId === 'T1').length, 1)
})

test('timeout falls back to rule then Main and does not retry the model', async () => {
  const { resolveBatch } = await import('../../plugin/dsh/decision.js')
  let calls = 0
  const result = await resolveBatch({
    sessionId: 'sess-1',
    revision: 1,
    tasks: [
      { taskId: 'T-rule', assignmentId: 'asg-r', goal: 'Implement setting', revision: 1, stage: 'implementing' },
      { taskId: 'T-main', assignmentId: 'asg-m', goal: 'Ambiguous request', revision: 1 },
    ],
    presets: ['explorer', 'developer', 'code-reviewer'],
  }, undefined, {
    enableDecision: true,
    timeoutMs: 20,
    transport: async () => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 80))
      return { assignments: [{ taskId: 'T-rule', preset: 'explorer' }] }
    },
  })
  assert.equal(calls, 1)
  const assigned = Object.fromEntries(result.assignments.map(item => [item.taskId, item]))
  assert.equal(assigned['T-rule'].preset, 'developer')
  assert.equal(assigned['T-rule'].source, 'rule')
  assert.equal(result.unresolved.some(item => item.taskId === 'T-main'), true)
  assert.ok(result.reasons.some(reason => /timeout|rule|main/i.test(String(reason))))
})

test('staleBatchNoSpawn', async () => {
  const { resolveBatch } = await import('../../plugin/dsh/decision.js')
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  let spawnCalls = 0
  const resolved = await resolveBatch({
    sessionId: 'sess-1',
    revision: 2,
    liveRevision: 4,
    tasks: [{ taskId: 'T1', assignmentId: 'asg-1', goal: 'Read module A', revision: 2, stage: 'intake' }],
    presets: ['explorer'],
  }, undefined, {
    enableDecision: true,
    transport: async () => ({ assignments: [{ taskId: 'T1', preset: 'explorer' }] }),
  })
  assert.equal(resolved.assignments.length, 0)
  assert.equal(resolved.unresolved.some(item => item.taskId === 'T1'), true)
  const dispatched = await dispatch({
    taskId: 'T1',
    assignmentId: 'asg-1',
    attempt: 1,
    revision: 2,
    preset: 'explorer',
    role: 'explorer',
    sessionId: 'sess-1',
  }, {
    revision: 4,
    sessionId: 'sess-1',
    spawnBackend: 'local',
    spawn: async () => {
      spawnCalls += 1
      return { childId: 'child-1', runId: 'run-1' }
    },
  })
  assert.equal(spawnCalls, 0)
  assert.equal(dispatched.status, 'blocked')
  assert.match(String(dispatched.reason), /stale/)
})

test('resolveBatch binds session task revision and assignment id', async () => {
  const { resolveBatch } = await import('../../plugin/dsh/decision.js')
  const result = await resolveBatch({
    sessionId: 'sess-9',
    revision: 7,
    tasks: [{ taskId: 'T9', assignmentId: 'asg-9', goal: 'Read docs', revision: 7, stage: 'intake' }],
    presets: ['explorer'],
  }, undefined, {
    enableDecision: true,
    transport: async () => ({ assignments: [{ taskId: 'T9', preset: 'explorer' }] }),
  })
  assert.equal(result.assignments[0].sessionId, 'sess-9')
  assert.equal(result.assignments[0].taskId, 'T9')
  assert.equal(result.assignments[0].assignmentId, 'asg-9')
  assert.equal(result.assignments[0].revision, 7)
})

test('resolveBatch rejects invalid JSON, id, role, cancel, and foreign permissions', async () => {
  const { resolveBatch } = await import('../../plugin/dsh/decision.js')
  const invalidJson = await resolveBatch(batchFixture({
    tasks: [{ taskId: 'T1', assignmentId: 'asg-1', goal: 'Read A', revision: 3, stage: 'intake' }],
  }), undefined, {
    enableDecision: true,
    transport: async () => 'not-json{',
  })
  assert.equal(invalidJson.assignments.some(item => item.source === 'decision'), false)
  assert.equal(invalidJson.assignments[0].preset, 'explorer')
  assert.equal(invalidJson.assignments[0].source, 'rule')

  const badRole = await resolveBatch({
    sessionId: 'sess-1',
    revision: 3,
    tasks: [{ taskId: 'T1', assignmentId: 'asg-1', goal: 'Read A', revision: 3, stage: 'intake' }],
    presets: ['explorer', 'developer'],
  }, undefined, {
    enableDecision: true,
    transport: async () => ({
      assignments: [{
        taskId: 'T1',
        preset: 'root',
        combo: 'Implement',
        tools: ['write', 'bash'],
        permissions: { write: true },
      }],
    }),
  })
  assert.equal(badRole.assignments.some(item => item.source === 'decision'), false)
  assert.equal(badRole.assignments[0].preset, 'explorer')
  assert.equal(badRole.assignments[0].combo, undefined)
  assert.equal(badRole.assignments[0].tools, undefined)
  assert.equal(badRole.assignments[0].permissions, undefined)

  const controller = new AbortController()
  controller.abort()
  let cancelledCalls = 0
  const cancelled = await resolveBatch(batchFixture({
    tasks: [{ taskId: 'T1', assignmentId: 'asg-1', goal: 'Read A', revision: 3, stage: 'intake' }],
  }), controller.signal, {
    enableDecision: true,
    transport: async () => {
      cancelledCalls += 1
      return { assignments: [{ taskId: 'T1', preset: 'explorer' }] }
    },
  })
  assert.equal(cancelledCalls, 0)
  assert.equal(cancelled.assignments.length, 0)
  assert.equal(cancelled.unresolved[0].taskId, 'T1')
})

test('production Decision stays disabled until combo names are confirmed', async () => {
  const decision = await import('../../plugin/dsh/decision.js')
  assert.equal(decision.PRODUCTION.enableDecision, false)
  assert.equal(decision.PRODUCTION.comboConfirmed, false)
  let calls = 0
  const result = await decision.resolveBatch({
    sessionId: 'sess-1',
    revision: 1,
    tasks: [{ taskId: 'T1', assignmentId: 'asg-1', goal: 'Implement setting', revision: 1, stage: 'implementing' }],
    presets: ['developer'],
  }, undefined, {
    transport: async () => {
      calls += 1
      return { assignments: [{ taskId: 'T1', preset: 'developer' }] }
    },
  })
  assert.equal(calls, 0)
  assert.equal(result.assignments[0].source, 'rule')
  assert.equal(result.assignments[0].preset, 'developer')
})

test('loopback fake model can list combo names without enabling production Decision', async () => {
  const decision = await import('../../plugin/dsh/decision.js')
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ combos: ['Ask', 'Plan', 'Research', 'Implement'] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const confirmed = await decision.confirmComboNames(`http://127.0.0.1:${port}/combos`)
    assert.deepEqual(confirmed.combos, ['Ask', 'Plan', 'Research', 'Implement'])
    assert.equal(confirmed.productionEnabled, false)
    assert.equal(decision.PRODUCTION.enableDecision, false)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('dispatch is the single spawn point and dedupes task assignment attempt', async () => {
  const { dispatch, spawnCount } = await import('../../plugin/dsh/delegation.js')
  const spawned = []
  const snapshot = {
    revision: 2,
    sessionId: 'sess-1',
    spawnBackend: 'local',
    records: [],
    spawn: async (request) => {
      spawned.push(request)
      return { childId: `child-${spawned.length}`, runId: `run-${spawned.length}` }
    },
  }
  const assignment = {
    taskId: 'T1', assignmentId: 'asg-1', attempt: 1, revision: 2,
    preset: 'explorer', role: 'explorer', sessionId: 'sess-1',
  }
  const first = await dispatch(assignment, snapshot)
  const second = await dispatch(assignment, { ...snapshot, records: first.records })
  assert.equal(first.status, 'ok')
  assert.equal(second.status, 'ok')
  assert.equal(first.childId, second.childId)
  assert.equal(spawned.length, 1)
  assert.equal(typeof spawnCount, 'function')
})

test('developer and code-reviewer normalize in handoff and reviewer state', async () => {
  const { normalizeRole, handoffRole, stateRole } = await import('../../plugin/dsh/delegation.js')
  const { apply } = await import('../../plugin/dsh/workflow.js')
  assert.equal(normalizeRole('developer'), 'implementer')
  assert.equal(normalizeRole('code-reviewer'), 'implementation-reviewer')
  assert.equal(handoffRole('developer'), 'implementer')
  assert.equal(handoffRole('code-reviewer'), 'implementation-reviewer')
  assert.equal(stateRole('code-reviewer'), 'reviewer')
  assert.equal(stateRole('implementation-reviewer'), 'reviewer')

  const repo = makeRepo()
  try {
    initTask(repo, 't-role')
    const tools = []
    apply({
      effect(fn) { fn(); return () => {} },
      get(name) {
        if (name === 'tools') return { register(tool) { tools.push(tool); return () => {} } }
        return undefined
      },
      subprocess: { async resolveExecutable() { return 'python3' }, spawn() { throw new Error('unused') } },
    })
    const handoff = tools.find(tool => tool.name === 'nda_handoff')
    const exec = { agent: { id: 'child-1' }, host: { cwd: repo }, signal: new AbortController().signal }
    const developer = await handoff.execute({ task_id: 't-role', role: 'developer' }, exec)
    assert.equal(developer.status, 'blocked')
    assert.equal(developer.reason, 'spawn_unavailable')
    assert.equal(developer.role, 'implementer')
    assert.match(developer.prompt, /You are the implementer/)
    const reviewer = await handoff.execute({ task_id: 't-role', role: 'code-reviewer' }, exec)
    assert.equal(reviewer.status, 'blocked')
    assert.equal(reviewer.reason, 'spawn_unavailable')
    assert.equal(reviewer.role, 'implementation-reviewer')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('explorer architect and researcher cannot submit as specialist', async () => {
  const { canSubmit } = await import('../../plugin/dsh/delegation.js')
  for (const role of ['explorer', 'architect', 'researcher']) {
    assert.equal(canSubmit(role, 'submit_spec'), false)
    assert.equal(canSubmit(role, 'submit_implementation'), false)
    assert.equal(canSubmit(role, 'review_implementation'), false)
  }
  assert.equal(canSubmit('implementer', 'submit_implementation'), true)
  assert.equal(canSubmit('developer', 'submit_implementation'), true)
  assert.equal(canSubmit('implementation-reviewer', 'review_implementation'), true)
})

test('Host resolves a fixed preset and blocks alternate spawn', async () => {
  const { dispatch, resolvePreset } = await import('../../plugin/dsh/delegation.js')
  const preset = resolvePreset('developer')
  assert.equal(preset.preset, 'developer')
  assert.equal(preset.role, 'implementer')
  assert.equal(preset.combo, 'Implement')
  assert.equal(preset.tools, undefined)
  let spawnCalls = 0
  const blocked = await dispatch({
    taskId: 'T1', assignmentId: 'asg-1', attempt: 1, revision: 1,
    preset: 'developer', role: 'implementer', sessionId: 'sess-1',
    spawn: 'subagent_fork',
  }, {
    revision: 1,
    sessionId: 'sess-1',
    spawnBackend: 'local',
    spawn: async () => {
      spawnCalls += 1
      return { childId: 'child-x', runId: 'run-x' }
    },
  })
  assert.equal(spawnCalls, 0)
  assert.equal(blocked.status, 'blocked')
  assert.match(String(blocked.reason), /alternate|fork|spawn/)
})

test('pending is written before spawn and resume reconciles child and run id', async () => {
  const { dispatch, reconcile } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-pend')
    let sawPending = false
    const first = await dispatch({
      taskId: 't-pend', assignmentId: 'asg-p', attempt: 1, revision: 1,
      preset: 'explorer', role: 'explorer', sessionId: 'sess-1', root: repo,
    }, {
      root: repo,
      revision: 1,
      sessionId: 'sess-1',
      spawnBackend: 'local',
      persist: true,
      spawn: async () => {
        const runs = readJson(join(repo, '.nda-harness/tasks/t-pend/assignment-runs.json'))
        const record = runs.records.find(item => item.assignmentId === 'asg-p')
        assert.equal(record.status, 'pending')
        assert.equal(record.childId, undefined)
        sawPending = true
        return { childId: 'child-p', runId: 'run-p' }
      },
    })
    assert.equal(sawPending, true)
    assert.equal(first.childId, 'child-p')
    const resumed = await reconcile({
      taskId: 't-pend', assignmentId: 'asg-p', attempt: 1, root: repo,
    }, {
      root: repo,
      persist: true,
      findChild: async (childId) => childId === 'child-p' ? { childId, runId: 'run-p' } : null,
    })
    assert.equal(resumed.status, 'ok')
    assert.equal(resumed.childId, 'child-p')
    assert.equal(resumed.runId, 'run-p')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('revise reuses the same child and each review round spawns a new reviewer', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  const spawned = []
  const snapshot = {
    revision: 5,
    sessionId: 'sess-1',
    spawnBackend: 'local',
    records: [{
      taskId: 'T1', assignmentId: 'asg-dev', attempt: 1, revision: 5,
      role: 'implementer', preset: 'developer', status: 'running',
      childId: 'child-dev', runId: 'run-dev',
    }],
    spawn: async (request) => {
      spawned.push(request)
      return { childId: `child-${spawned.length}`, runId: `run-${spawned.length}` }
    },
    send: async (childId) => ({ childId, runId: 'run-dev' }),
  }
  const revised = await dispatch({
    taskId: 'T1', assignmentId: 'asg-dev', attempt: 2, revision: 5,
    preset: 'developer', role: 'implementer', sessionId: 'sess-1', revise: true,
  }, snapshot)
  assert.equal(revised.childId, 'child-dev')
  assert.equal(spawned.length, 0)
  assert.equal(revised.reused, true)

  const review1 = await dispatch({
    taskId: 'T1', assignmentId: 'asg-rev-1', attempt: 1, revision: 5,
    preset: 'code-reviewer', role: 'implementation-reviewer', sessionId: 'sess-1',
  }, { ...snapshot, records: revised.records })
  const review2 = await dispatch({
    taskId: 'T1', assignmentId: 'asg-rev-2', attempt: 1, revision: 5,
    preset: 'code-reviewer', role: 'implementation-reviewer', sessionId: 'sess-1',
  }, { ...snapshot, records: review1.records })
  assert.notEqual(review1.childId, review2.childId)
  assert.equal(spawned.length, 2)
})

test('assignment records persist dependency, test summary, artifact, retry, and cancel', async () => {
  const { persistAssignment } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-mem')
    const saved = persistAssignment(repo, 't-mem', {
      assignmentId: 'asg-m',
      taskId: 't-mem',
      attempt: 2,
      status: 'cancelled',
      dependencies: ['asg-a'],
      testSummary: '2 passed',
      artifacts: ['notes.md'],
      retry: 1,
      cancelled: true,
    })
    assert.equal(saved.status, 'ok')
    const runs = readJson(join(repo, '.nda-harness/tasks/t-mem/assignment-runs.json'))
    const record = runs.records.find(item => item.assignmentId === 'asg-m')
    assert.deepEqual(record.dependencies, ['asg-a'])
    assert.equal(record.testSummary, '2 passed')
    assert.deepEqual(record.artifacts, ['notes.md'])
    assert.equal(record.retry, 1)
    assert.equal(record.cancelled, true)
    assert.equal(record.status, 'cancelled')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('missing child after crash is blocked and does not spawn a duplicate', async () => {
  const { dispatch, reconcile } = await import('../../plugin/dsh/delegation.js')
  let spawnCalls = 0
  const snapshot = {
    revision: 3,
    sessionId: 'sess-1',
    spawnBackend: 'local',
    persist: false,
    records: [{
      taskId: 'T1', assignmentId: 'asg-c', attempt: 1, revision: 3,
      role: 'explorer', preset: 'explorer', status: 'pending',
    }],
    spawn: async () => {
      spawnCalls += 1
      return { childId: 'child-dup', runId: 'run-dup' }
    },
    findChild: async () => null,
  }
  const recovered = await reconcile({
    taskId: 'T1', assignmentId: 'asg-c', attempt: 1,
  }, snapshot)
  assert.equal(recovered.status, 'blocked')
  assert.match(String(recovered.reason), /child|crash|missing/)
  const again = await dispatch({
    taskId: 'T1', assignmentId: 'asg-c', attempt: 1, revision: 3,
    preset: 'explorer', role: 'explorer', sessionId: 'sess-1',
  }, { ...snapshot, records: recovered.records || snapshot.records })
  assert.equal(spawnCalls, 0)
  assert.equal(again.status, 'blocked')
})

test('parallel write stays locked and parallel read-only stays allowed', async () => {
  const { dispatch, PRODUCTION } = await import('../../plugin/dsh/delegation.js')
  assert.equal(PRODUCTION.parallelWrite, false)
  assert.equal(PRODUCTION.parallelReadOnly, true)
  const running = []
  const snapshot = {
    revision: 1,
    sessionId: 'sess-1',
    spawnBackend: 'local',
    records: [],
    spawn: async (request) => {
      running.push(request.role)
      return { childId: `child-${running.length}`, runId: `run-${running.length}` }
    },
  }
  const readA = await dispatch({
    taskId: 'R1', assignmentId: 'asg-r1', attempt: 1, revision: 1,
    preset: 'explorer', role: 'explorer', sessionId: 'sess-1', parallel: true,
  }, snapshot)
  const readB = await dispatch({
    taskId: 'R2', assignmentId: 'asg-r2', attempt: 1, revision: 1,
    preset: 'explorer', role: 'explorer', sessionId: 'sess-1', parallel: true,
  }, { ...snapshot, records: readA.records })
  assert.equal(readA.status, 'ok')
  assert.equal(readB.status, 'ok')
  const writeA = await dispatch({
    taskId: 'W1', assignmentId: 'asg-w1', attempt: 1, revision: 1,
    preset: 'developer', role: 'implementer', sessionId: 'sess-1', parallel: true,
  }, { ...snapshot, records: readB.records, activeWriters: 1 })
  assert.equal(writeA.status, 'blocked')
  assert.match(String(writeA.reason), /parallel.?write|sequential/)
})

test('external subagent backend stays unsupported', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  let spawnCalls = 0
  const result = await dispatch({
    taskId: 'T1', assignmentId: 'asg-1', attempt: 1, revision: 1,
    preset: 'explorer', role: 'explorer', sessionId: 'sess-1',
  }, {
    revision: 1,
    sessionId: 'sess-1',
    spawnBackend: 'external',
    spawn: async () => {
      spawnCalls += 1
      return { childId: 'ext-1', runId: 'run-ext' }
    },
  })
  assert.equal(spawnCalls, 0)
  assert.equal(result.status, 'blocked')
  assert.match(String(result.reason), /local|external|unsupported/)
})

function mockLiveHost(repo, spawned, options = {}) {
  const tools = []
  const guards = []
  const activations = []
  const messages = []
  const compactions = []
  const hostWaiters = []
  const existingChildren = new Set()
  const ctx = {
    effect(fn) { fn(); return () => {} },
    get(name) {
      if (name === 'tools') {
        return {
          register(tool) { tools.push(tool); return () => {} },
          guard(fn) { guards.push(fn); return () => {} },
        }
      }
      if (name === 'agents' && options.compact !== false) {
        return {
          async resume({ resumeSessionId }) {
            return { agent: { id: resumeSessionId }, async dispose() {} }
          },
        }
      }
      if (name === 'compaction' && options.compact !== false) {
        return {
          async compactNow(agent) {
            compactions.push({ childId: agent?.id, beforeSend: messages.length })
          },
        }
      }
      if (name === 'subagents') {
        if (options.subagents === false) return undefined
        return {
          async startActivation(spec) {
            const continuing = Boolean(spec.childId)
            if (continuing && existingChildren.has(spec.childId)) {
              throw new Error(`subagent "${spec.childId}" already exists`)
            }
            const taskId = String(spec.label || '').split(':')[0]
            if (taskId && !continuing) {
              const runsPath = join(repo, '.nda-harness/tasks', taskId, 'assignment-runs.json')
              assert.equal(existsSync(runsPath), true, 'pending must be written before live spawn')
              const runs = readJson(runsPath)
              const pending = (runs.records || []).find(item => item.status === 'pending' && !item.childId)
              assert.ok(pending, 'live spawn must see a pending assignment without a child id')
            }
            activations.push(spec)
            spawned.push(spec)
            if (options.emptyChildId) return { name: spec.name || 'agent-empty' }
            const spawnedCount = activations.filter(item => !item.childId).length
            const childId = spec.childId || `child-${spawnedCount}`
            existingChildren.add(childId)
            const runId = continuing ? `run-continue-${activations.length}` : `run-${spawnedCount}`
            if (options.holdChildren) {
              let finish
              const result = new Promise((resolve, reject) => {
                finish = { resolve, reject }
              })
              hostWaiters.push({ childId, finish, result })
              return { childId, runId, name: spec.name || childId, result }
            }
            return {
              childId,
              runId,
              name: spec.name || `agent-${activations.length}`,
            }
          },
          async sendMessage(sender, targetId, content, sendOptions) {
            messages.push({ sender, targetId, content, options: sendOptions })
            existingChildren.add(targetId)
            if (options.holdChildren) {
              let finish
              const result = new Promise((resolve, reject) => {
                finish = { resolve, reject }
              })
              hostWaiters.push({ childId: targetId, finish, result })
            }
            return `msg-${messages.length}`
          },
          async waitForTreeWork() {
            const waiter = hostWaiters.at(-1)
            if (waiter?.result) await waiter.result
            return true
          },
        }
      }
      return undefined
    },
    subprocess: {
      async resolveExecutable() { return 'python3' },
      spawn(spec) {
        const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
          cwd: spec.cwd,
          encoding: 'utf8',
          env: spec.env,
        })
        return {
          done: Promise.resolve({ exitCode: result.status }),
          collected: {
            stdout: { readFrom: () => ({ text: result.stdout || '' }) },
            stderr: { readFrom: () => ({ text: result.stderr || '' }) },
          },
        }
      },
    },
  }
  return { ctx, tools, guards, activations, messages, compactions, waiters: hostWaiters }
}

test('liveHostHandoffSpawnsThroughDispatch', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    const init = initTask(repo, 't-live')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    assert.ok(handoff)
    const exec = {
      agent: { id: 'sess-live', session: { id: 'sess-live', header: { cwd: repo } } },
      host: { cwd: repo },
      signal: new AbortController().signal,
    }
    const result = await handoff.execute({
      task_id: 't-live',
      role: 'spec-author',
      assignment_id: 'asg-live',
      expected_revision: init.revision,
    }, exec)
    assert.equal(result.status, 'ok')
    assert.equal(result.delegation, 'dispatch')
    assert.equal(host.activations.length, 1)
    assert.equal(host.activations[0].provider, 'spawn')
    assert.equal(result.childId, 'child-1')
    assert.equal(spawned.length, 1)
    const liveRevision = readJson(join(repo, '.nda-harness/tasks/t-live/state.json')).revision
    const again = await handoff.execute({
      task_id: 't-live',
      role: 'spec-author',
      assignment_id: 'asg-live',
      expected_revision: liveRevision,
    }, exec)
    assert.equal(again.childId, 'child-1')
    assert.equal(host.activations.length, 1, 'dedupe must not spawn a second child')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live handoff spawn uses parent delivery so child completion wakes the orchestrator', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    const init = initTask(repo, 't-parent-delivery')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    assert.ok(handoff)
    const result = await handoff.execute({
      task_id: 't-parent-delivery',
      role: 'spec-author',
      expected_revision: init.revision,
    }, {
      agent: { id: 'sess-parent-delivery', session: { id: 'sess-parent-delivery', header: { cwd: repo } } },
      host: { cwd: repo },
      signal: new AbortController().signal,
    })
    assert.equal(result.status, 'ok')
    assert.equal(host.activations.length, 1)
    assert.equal(host.activations[0].delivery, 'parent')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('modelSubagentCannotBypassDispatch', async () => {
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const { authorizeCall } = await import('../../plugin/dsh/tool-policy.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-guard')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    assert.ok(host.guards.length >= 1)
    const guard = host.guards[0]
    const denied = guard({
      name: 'subagent',
      agent: { id: 'sess-live', session: { id: 'sess-live', header: { cwd: repo } } },
      arguments: { prompt: 'spawn a specialist' },
    })
    assert.ok(denied)
    assert.match(String(denied), /dispatch|spawn|bypass/)
    const fork = guard({
      name: 'subagent_fork',
      agent: { id: 'sess-live', session: { id: 'sess-live', header: { cwd: repo } } },
      arguments: { prompt: 'fork a specialist' },
    })
    assert.ok(fork)
    const live = {
      actor: 'root', orchestrator: 'root', revision: 1, level: 'L2',
      role: 'orchestrator', stage: 'spec_drafting',
    }
    assert.equal(authorizeCall('root', live, 1, 'subagent', '').allowed, false)
    assert.equal(authorizeCall('root', live, 1, 'subagent_fork', '').allowed, false)
    const source = readFileSync(join(plugin, 'workflow.js'), 'utf8')
    assert.match(source, /dispatch/)
    assert.doesNotMatch(source, /delegate with fresh subagent/)
    assert.doesNotMatch(source, /plain subagent tool/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live workflow injects subagents so dispatch can spawn', async () => {
  const { inject } = await import('../../plugin/dsh/workflow.js')
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  assert.deepEqual(inject, ['subprocess', 'subagents'])
  assert.ok(inject.includes('subagents'), 'live Host cannot get subagents without inject')
  assert.equal(inject.includes('agents'), false, 'agents stays optional through ctx.get')
  assert.equal(inject.includes('compaction'), false, 'compaction stays optional through ctx.get')
  assert.match(patch, /id: nda-harness-workflow\n      name: '@local\/nda-harness\/workflow'\n      inject: \[subprocess, subagents\]/)
})

test('live dispatch registers the nda-harness agent preset', async () => {
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /@deepseek-ai\/dsh-agent-preset/)
  assert.match(patch, /id: nda-harness/)
})

test('nda-harness preset mounts compaction because the desktop host disables it', async () => {
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  const preset = patch.split('id: nda-harness-agent-preset')[1] || ''
  assert.match(preset, /id: nda-harness/)
  assert.doesNotMatch(preset, /plugins: \[\]/)
  assert.match(preset, /name: cordis:group/)
  assert.match(preset, /compaction: true/)
  assert.match(preset, /toolResultPruner: true/)
  assert.match(preset, /@deepseek-ai\/dsh-compaction-basic/)
  assert.match(preset, /@deepseek-ai\/dsh-command-compact/)
  assert.match(preset, /@deepseek-ai\/dsh-compaction-tool-result-pruner/)
  assert.match(preset, /thresholdChars: 8192/)
})

function liveExec(repo, actor = 'sess-live') {
  return {
    agent: { id: actor, session: { id: actor, header: { cwd: repo } } },
    host: { cwd: repo },
    signal: new AbortController().signal,
  }
}

function currentRevision(repo, taskId) {
  return readJson(join(repo, '.nda-harness/tasks', taskId, 'state.json')).revision
}

test('live parallel write lock does not need parallel true', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-dev-a', 'Implement setting A')
    initTask(repo, 't-dev-b', 'Implement setting B')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-dev-a',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-dev-a'),
    }, liveExec(repo, 'sess-dev-a'))
    assert.equal(first.status, 'ok')
    assert.equal(first.childId, 'child-1')
    const second = await handoff.execute({
      task_id: 't-dev-b',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-dev-b'),
    }, liveExec(repo, 'sess-dev-b'))
    assert.equal(second.status, 'blocked')
    assert.match(String(second.reason), /parallel.?write/)
    assert.equal(host.activations.length, 1, 'durable running writer must deny the next writer spawn')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live reviewer handoff uses a fresh child each round', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-review')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-review',
      role: 'implementation-reviewer',
      expected_revision: currentRevision(repo, 't-review'),
    }, liveExec(repo, 'sess-review'))
    const second = await handoff.execute({
      task_id: 't-review',
      role: 'implementation-reviewer',
      expected_revision: currentRevision(repo, 't-review'),
    }, liveExec(repo, 'sess-review'))
    assert.equal(first.status, 'ok')
    assert.equal(second.status, 'ok')
    assert.ok(first.childId)
    assert.ok(second.childId)
    assert.notEqual(first.childId, second.childId)
    assert.equal(host.activations.length, 2)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('persistAssignment returns runtime status and does not bypass a crash block', async () => {
  const { persistAssignment } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-auth')
    const pending = persistAssignment(repo, 't-auth', {
      assignmentId: 'asg-auth', taskId: 't-auth', attempt: 1, status: 'pending',
      role: 'explorer', preset: 'explorer',
    })
    assert.equal(pending.status, 'ok')
    const blocked = spawnSync('python3', [
      '-m', 'nda_harness.task_state', 'advance', '--project', repo, '--task-id', 't-auth', '--request', '-',
    ], {
      cwd: repo,
      encoding: 'utf8',
      input: JSON.stringify({
        action: 'reconcile_assignment',
        actor: 'root',
        expected_revision: currentRevision(repo, 't-auth'),
        assignment: { assignmentId: 'asg-auth', taskId: 't-auth', attempt: 1, foundChild: false },
      }),
      env: { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
    })
    assert.equal(JSON.parse(blocked.stdout).status, 'blocked')
    const rewrite = persistAssignment(repo, 't-auth', {
      assignmentId: 'asg-auth', taskId: 't-auth', attempt: 1, status: 'running',
      role: 'explorer', childId: 'forged-child', runId: 'forged-run', spawn: true,
    })
    assert.equal(rewrite.status, 'blocked')
    const runs = readJson(join(repo, '.nda-harness/tasks/t-auth/assignment-runs.json'))
    const state = readJson(join(repo, '.nda-harness/tasks/t-auth/state.json'))
    assert.equal(runs.records[0].status, 'blocked')
    assert.equal(runs.records[0].childId, undefined)
    assert.equal(state.assignment_records[0].status, 'blocked')
    assert.equal(state.assignment_records[0].childId, undefined)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('dispatch does not spawn unless pending persist succeeded', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    let spawnCalls = 0
    const result = await dispatch({
      taskId: 'missing-task', assignmentId: 'asg-miss', attempt: 1, revision: 1,
      preset: 'explorer', role: 'explorer', sessionId: 'sess-1', root: repo, spawn: 'local',
    }, {
      root: repo,
      revision: 1,
      sessionId: 'sess-1',
      spawnBackend: 'local',
      persist: true,
      spawn: async () => {
        spawnCalls += 1
        return { childId: 'child-miss', runId: 'run-miss' }
      },
    })
    assert.equal(spawnCalls, 0)
    assert.notEqual(result.status, 'ok')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('child nda_workflow record_assignment cannot forge assignment records', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    const init = initTask(repo, 't-forge')
    persistAssignmentSetup(repo, 't-forge')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyWorkflow(host.ctx)
    const workflow = host.tools.find(tool => tool.name === 'nda_workflow')
    const denied = await workflow.execute({
      action: 'record_assignment',
      task_id: 't-forge',
      expected_revision: currentRevision(repo, 't-forge'),
      assignment: {
        assignmentId: 'asg-forge', taskId: 't-forge', attempt: 1, status: 'running',
        role: 'implementer', childId: 'forged-child', runId: 'forged-run',
      },
    }, liveExec(repo, 'child-forger'))
    assert.equal(denied.status, 'blocked')
    const runs = readJson(join(repo, '.nda-harness/tasks/t-forge/assignment-runs.json'))
    const forged = (runs.records || []).find(item => item.assignmentId === 'asg-forge')
    assert.equal(forged?.childId, undefined)
    assert.equal(init.status, 'ok')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

function persistAssignmentSetup(repo, taskId) {
  const result = spawnSync('python3', [
    '-m', 'nda_harness.task_state', 'advance', '--project', repo, '--task-id', taskId, '--request', '-',
  ], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({
      action: 'record_assignment',
      actor: 'root',
      expected_revision: currentRevision(repo, taskId),
      assignment: {
        assignmentId: 'asg-forge', taskId, attempt: 1, status: 'pending',
        role: 'implementer', preset: 'developer',
      },
    }),
    env: { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

test('live handoff is blocked when subagents cannot spawn', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { spawnCount } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-nospawn')
    const before = spawnCount()
    const spawned = []
    const host = mockLiveHost(repo, spawned, { subagents: false })
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const result = await handoff.execute({
      task_id: 't-nospawn',
      role: 'spec-author',
      expected_revision: currentRevision(repo, 't-nospawn'),
    }, liveExec(repo, 'sess-nospawn'))
    assert.equal(result.status, 'blocked')
    assert.equal(spawnCount(), before)
    assert.equal(spawned.length, 0)
    assert.equal(result.childId, undefined)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live handoff success requires a child id from dispatch', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-empty-child')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { emptyChildId: true })
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const result = await handoff.execute({
      task_id: 't-empty-child',
      role: 'spec-author',
      expected_revision: currentRevision(repo, 't-empty-child'),
    }, liveExec(repo, 'sess-empty'))
    assert.notEqual(result.status, 'ok')
    assert.equal(result.childId, undefined)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live revise reuses implementer child and persists the new attempt', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-revise', 'Implement one setting')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-revise',
      role: 'developer',
      assignment_id: 'asg-revise',
      attempt: 1,
      expected_revision: currentRevision(repo, 't-revise'),
    }, liveExec(repo, 'sess-revise'))
    assert.equal(first.status, 'ok')
    assert.equal(first.childId, 'child-1')
    const revised = await handoff.execute({
      task_id: 't-revise',
      role: 'developer',
      assignment_id: 'asg-revise',
      attempt: 2,
      revise: true,
      expected_revision: currentRevision(repo, 't-revise'),
    }, liveExec(repo, 'sess-revise'))
    assert.equal(revised.status, 'ok')
    assert.equal(revised.childId, 'child-1')
    assert.equal(host.activations.length, 1)
    assert.equal(host.messages.length, 1)
    assert.equal(host.messages[0].targetId, 'child-1')
    const runs = readJson(join(repo, '.nda-harness/tasks/t-revise/assignment-runs.json'))
    const attempt2 = (runs.records || []).find(item => item.assignmentId === 'asg-revise' && item.attempt === 2)
    assert.ok(attempt2, 'revise must persist the new attempt')
    assert.equal(attempt2.childId, 'child-1')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

async function waitForAssignmentStatus(repo, taskId, role, status, timeoutMs = 1000, attempt) {
  const started = Date.now()
  const match = (item) => (item.role === role || item.preset === role)
    && (attempt == null || Number(item.attempt) === Number(attempt))
  while (Date.now() - started < timeoutMs) {
    const runs = readJson(join(repo, '.nda-harness/tasks', taskId, 'assignment-runs.json'))
    const record = (runs.records || []).find(match)
    if (record?.status === status) return record
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const records = readJson(join(repo, '.nda-harness/tasks', taskId, 'assignment-runs.json')).records || []
  return records.find(match) || records[0] || null
}

async function waitForWriterStatus(repo, taskId, status, timeoutMs = 1000, attempt) {
  const started = Date.now()
  const match = (item) => (item.role === 'implementer' || item.preset === 'developer')
    && (attempt == null || Number(item.attempt) === Number(attempt))
  while (Date.now() - started < timeoutMs) {
    const runs = readJson(join(repo, '.nda-harness/tasks', taskId, 'assignment-runs.json'))
    const writer = (runs.records || []).find(match)
    if (writer?.status === status) return writer
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const records = readJson(join(repo, '.nda-harness/tasks', taskId, 'assignment-runs.json')).records || []
  return records.find(match) || records[0] || null
}

test('live sequential developer may spawn after the first writer finishes', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-seq-a', 'Implement setting A')
    initTask(repo, 't-seq-b', 'Implement setting B')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { holdChildren: true })
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-seq-a',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-seq-a'),
    }, liveExec(repo, 'sess-seq-a'))
    assert.equal(first.status, 'ok')
    const blocked = await handoff.execute({
      task_id: 't-seq-b',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-seq-b'),
    }, liveExec(repo, 'sess-seq-b'))
    assert.equal(blocked.status, 'blocked')
    assert.match(String(blocked.reason), /parallel.?write/)
    host.waiters[0].finish.resolve({ status: 'completed' })
    const released = await waitForWriterStatus(repo, 't-seq-a', 'completed')
    assert.equal(released?.status, 'completed', 'Host must persist writer completion without a manual sidecar rewrite')
    const second = await handoff.execute({
      task_id: 't-seq-b',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-seq-b'),
    }, liveExec(repo, 'sess-seq-b'))
    assert.equal(second.status, 'ok')
    assert.equal(second.childId, 'child-2')
    assert.notEqual(second.reason, 'parallel_write_locked')
    assert.equal(host.activations.length, 2)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live sequential developer may spawn after writer completed cancelled or blocked', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const { persistAssignment } = await import('../../plugin/dsh/delegation.js')
  for (const status of ['completed', 'cancelled', 'blocked']) {
    const repo = makeRepo()
    try {
      initTask(repo, 't-rel-a', 'Implement setting A')
      initTask(repo, 't-rel-b', 'Implement setting B')
      const spawned = []
      const host = mockLiveHost(repo, spawned)
      applyDelegation(host.ctx)
      applyWorkflow(host.ctx)
      const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
      const first = await handoff.execute({
        task_id: 't-rel-a',
        role: 'developer',
        expected_revision: currentRevision(repo, 't-rel-a'),
      }, liveExec(repo, 'sess-rel-a'))
      assert.equal(first.status, 'ok')
      const runs = readJson(join(repo, '.nda-harness/tasks/t-rel-a/assignment-runs.json'))
      const writer = runs.records[0]
      const released = persistAssignment(repo, 't-rel-a', {
        assignmentId: writer.assignmentId,
        taskId: 't-rel-a',
        attempt: writer.attempt,
        status,
        cancelled: status === 'cancelled',
        childId: writer.childId,
        runId: writer.runId,
        role: 'implementer',
        preset: 'developer',
      })
      assert.equal(released.status, 'ok', `runtime ${status} release must succeed`)
      const second = await handoff.execute({
        task_id: 't-rel-b',
        role: 'developer',
        expected_revision: currentRevision(repo, 't-rel-b'),
      }, liveExec(repo, 'sess-rel-b'))
      assert.equal(second.status, 'ok', `${status} writer must release the workspace lock`)
      assert.equal(host.activations.length, 2)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  }
})

test('live sequential developer may spawn after a revise writer is no longer running', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-rev-a', 'Implement setting A')
    initTask(repo, 't-rev-b', 'Implement setting B')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { holdChildren: true })
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-rev-a',
      role: 'developer',
      assignment_id: 'asg-rev-a',
      attempt: 1,
      expected_revision: currentRevision(repo, 't-rev-a'),
    }, liveExec(repo, 'sess-rev-a'))
    assert.equal(first.status, 'ok')
    host.waiters[0].finish.resolve({ status: 'completed' })
    const finished = await waitForWriterStatus(repo, 't-rev-a', 'completed', 1000, 1)
    assert.equal(finished?.status, 'completed')
    const revised = await handoff.execute({
      task_id: 't-rev-a',
      role: 'developer',
      assignment_id: 'asg-rev-a',
      attempt: 2,
      revise: true,
      expected_revision: currentRevision(repo, 't-rev-a'),
    }, liveExec(repo, 'sess-rev-a'))
    assert.equal(revised.status, 'ok')
    assert.equal(revised.childId, 'child-1')
    assert.equal(host.activations.length, 1, 'revise must continue the original child')
    assert.equal(host.messages.length, 1)
    assert.equal(host.messages[0].targetId, 'child-1')
    host.waiters[1].finish.resolve({ status: 'completed' })
    const released = await waitForWriterStatus(repo, 't-rev-a', 'completed', 1000, 2)
    assert.equal(released?.status, 'completed', 'Host must persist revise writer completion without a manual sidecar rewrite')
    const second = await handoff.execute({
      task_id: 't-rev-b',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-rev-b'),
    }, liveExec(repo, 'sess-rev-b'))
    assert.equal(second.status, 'ok')
    assert.notEqual(second.reason, 'parallel_write_locked')
    assert.equal(host.activations.length, 2)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live revise keeps the write lock until the reused writer finishes', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-hold-a', 'Implement setting A')
    initTask(repo, 't-hold-b', 'Implement setting B')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { holdChildren: true })
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-hold-a',
      role: 'developer',
      assignment_id: 'asg-hold-a',
      attempt: 1,
      expected_revision: currentRevision(repo, 't-hold-a'),
    }, liveExec(repo, 'sess-hold-a'))
    assert.equal(first.status, 'ok')
    const revised = await handoff.execute({
      task_id: 't-hold-a',
      role: 'developer',
      assignment_id: 'asg-hold-a',
      attempt: 2,
      revise: true,
      expected_revision: currentRevision(repo, 't-hold-a'),
    }, liveExec(repo, 'sess-hold-a'))
    assert.equal(revised.status, 'ok')
    assert.equal(revised.childId, 'child-1')
    assert.equal(host.activations.length, 1)
    assert.equal(host.messages.length, 1)
    assert.equal(host.messages[0].targetId, 'child-1')
    const blocked = await handoff.execute({
      task_id: 't-hold-b',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-hold-b'),
    }, liveExec(repo, 'sess-hold-b'))
    assert.equal(blocked.status, 'blocked')
    assert.match(String(blocked.reason), /parallel.?write/)
    host.waiters[1].finish.resolve({ status: 'completed' })
    const released = await waitForWriterStatus(repo, 't-hold-a', 'completed', 1000, 2)
    assert.equal(released?.status, 'completed', 'Host must persist the revise writer completion without a manual sidecar rewrite')
    const second = await handoff.execute({
      task_id: 't-hold-b',
      role: 'developer',
      expected_revision: currentRevision(repo, 't-hold-b'),
    }, liveExec(repo, 'sess-hold-b'))
    assert.equal(second.status, 'ok')
    assert.notEqual(second.reason, 'parallel_write_locked')
    assert.equal(host.activations.length, 2)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live revise continues the completed spec-author child with the new handoff', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-author-revise', 'Revise one setting spec')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { holdChildren: true })
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-author-revise',
      role: 'spec-author',
      expected_revision: currentRevision(repo, 't-author-revise'),
    }, liveExec(repo, 'sess-author-revise'))
    assert.equal(first.status, 'ok')
    assert.equal(first.childId, 'child-1')
    host.waiters[0].finish.resolve({ status: 'completed' })
    const finished = await waitForAssignmentStatus(repo, 't-author-revise', 'spec-author', 'completed', 1000, 1)
    assert.equal(finished?.status, 'completed')
    const revised = await handoff.execute({
      task_id: 't-author-revise',
      role: 'spec-author',
      attempt: 2,
      revise: true,
      expected_revision: currentRevision(repo, 't-author-revise'),
    }, liveExec(repo, 'sess-author-revise'))
    assert.equal(revised.status, 'ok')
    assert.equal(revised.childId, 'child-1')
    assert.equal(revised.reused, true)
    assert.equal(host.activations.length, 1, 'revise must continue the original child')
    assert.equal(host.messages.length, 1)
    assert.equal(host.messages[0].targetId, 'child-1')
    assert.equal(host.compactions.length, 1, 'revise must compact the existing child before the next turn')
    assert.equal(host.compactions[0].childId, 'child-1')
    assert.equal(host.compactions[0].beforeSend, 0)
    const continuedPrompt = (host.messages[0].content || []).map(part => part.text || '').join('\n')
    assert.match(continuedPrompt, /t-author-revise/)
    assert.doesNotMatch(continuedPrompt, /Current spec \(draft to revise\)/)
    assert.match(continuedPrompt, /Do not dump whole files/)
    const runs = readJson(join(repo, '.nda-harness/tasks/t-author-revise/assignment-runs.json'))
    const attempt2 = (runs.records || []).find(item => item.attempt === 2 && item.role === 'spec-author')
    assert.equal(attempt2?.childId, 'child-1')
    assert.equal(attempt2?.status, 'running', 'revise must wait for the continued child, not the previous result')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('later spec-author handoff keeps the original child identity', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-author-keep', 'Keep one author identity')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { holdChildren: true })
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-author-keep',
      role: 'spec-author',
      expected_revision: currentRevision(repo, 't-author-keep'),
    }, liveExec(repo, 'sess-author-keep'))
    assert.equal(first.status, 'ok')
    host.waiters[0].finish.resolve({ status: 'completed' })
    await waitForAssignmentStatus(repo, 't-author-keep', 'spec-author', 'completed', 1000, 1)
    const again = await handoff.execute({
      task_id: 't-author-keep',
      role: 'spec-author',
      attempt: 3,
      expected_revision: currentRevision(repo, 't-author-keep'),
    }, liveExec(repo, 'sess-author-keep'))
    assert.equal(again.status, 'ok')
    assert.equal(again.childId, first.childId)
    assert.equal(host.activations.length, 1)
    assert.equal(host.messages.at(-1).targetId, first.childId)
    assert.notEqual(again.childId, 'child-2')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('revise continues durable spec-author after a later duplicate child', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-author-durable', 'Keep the durable author')
    const spawned = []
    const host = mockLiveHost(repo, spawned, { holdChildren: true })
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-author-durable',
      role: 'spec-author',
      expected_revision: currentRevision(repo, 't-author-durable'),
    }, liveExec(repo, 'sess-author-durable'))
    assert.equal(first.status, 'ok')
    assert.equal(first.childId, 'child-1')
    host.waiters[0].finish.resolve({ status: 'completed' })
    await waitForAssignmentStatus(repo, 't-author-durable', 'spec-author', 'completed', 1000, 1)

    const statePath = join(repo, '.nda-harness/tasks/t-author-durable/state.json')
    const state = readJson(statePath)
    state.spec_author = 'child-1'
    writeFileSync(statePath, JSON.stringify(state, null, 2))

    const runsPath = join(repo, '.nda-harness/tasks/t-author-durable/assignment-runs.json')
    const runs = readJson(runsPath)
    runs.records.push({
      artifacts: [],
      assignmentId: 't-author-durable-spec-author',
      attempt: 3,
      cancelled: false,
      childId: 'child-2',
      dependencies: [],
      preset: 'spec-author',
      retry: 0,
      revision: state.revision,
      role: 'spec-author',
      runId: 'run-duplicate',
      sessionId: 'sess-author-durable',
      status: 'completed',
      taskId: 't-author-durable',
    })
    writeFileSync(runsPath, JSON.stringify(runs, null, 2))

    const revised = await handoff.execute({
      task_id: 't-author-durable',
      role: 'spec-author',
      attempt: 4,
      revise: true,
      expected_revision: currentRevision(repo, 't-author-durable'),
    }, liveExec(repo, 'sess-author-durable'))
    assert.equal(revised.status, 'ok', revised.reason)
    assert.equal(revised.childId, 'child-1')
    assert.equal(revised.reused, true)
    assert.equal(host.activations.length, 1, 'duplicate child must not be started again')
    assert.equal(host.messages.length, 1)
    assert.equal(host.messages[0].targetId, 'child-1')
    const attempt4 = (readJson(runsPath).records || []).find(item => item.attempt === 4 && item.role === 'spec-author')
    assert.equal(attempt4?.childId, 'child-1')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('decision and delegation are registered in the DSH bundle', async () => {
  const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'))
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  const bundle = readFileSync(join(root, 'scripts/nda_harness/dsh_bundle.py'), 'utf8')
  assert.equal(manifest.exports['./decision'], './decision.js')
  assert.equal(manifest.exports['./delegation'], './delegation.js')
  assert.ok(manifest.files.includes('decision.js'))
  assert.ok(manifest.files.includes('delegation.js'))
  assert.doesNotMatch(patch, /@local\/nda-harness\/decision/)
  assert.match(patch, /@local\/nda-harness\/delegation/)
  assert.match(bundle, /decision\.js/)
  assert.match(bundle, /delegation\.js/)
  assert.equal(existsSync(join(plugin, 'decision.js')), true)
  assert.equal(existsSync(join(plugin, 'delegation.js')), true)
})
