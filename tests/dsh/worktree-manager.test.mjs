/**
 * Task 4A: scheduler, checkout, and disk limits.
 *
 * Production parallel write stays locked after Phase 0D FAIL.
 * Parallel read-only stays allowed. Unknown setup stays sequential.
 * Mock worktree isolation is not production enablement.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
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

function makeRepo(prefix = 'nda-worktree-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' })
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  mkdirSync(join(dir, '.nda-harness'), { recursive: true })
  writeFileSync(join(dir, '.gitignore'), '.nda-harness/tasks/\n.nda-harness/scheduler.json\n')
  writeFileSync(join(dir, 'README.md'), 'base\n')
  writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3,"name":"fixture"}\n')
  writeFileSync(join(dir, '.nda-harness/config.json'), JSON.stringify({
    schema_version: 1, test_command: 'node --test', workflow_mode: 'autonomous',
  }))
  git(dir, ['add', '.'])
  git(dir, ['commit', '-qm', 'configure'])
  return dir
}

function makeStore() {
  return mkdtempSync(join(tmpdir(), 'nda-scheduler-store-'))
}

function projectFor(repo, storeRoot, extras = {}) {
  return {
    root: repo,
    storeRoot,
    sessionId: extras.sessionId || 'sess-a',
    testCommand: extras.testCommand === undefined ? 'node --test' : extras.testCommand,
    lockfile: extras.lockfile === undefined ? join(repo, 'package-lock.json') : extras.lockfile,
    packageManager: extras.packageManager === undefined ? 'npm' : extras.packageManager,
    setupKnown: extras.setupKnown,
    isolationProven: extras.isolationProven,
    limits: extras.limits,
    ...extras.project,
  }
}

function writeAssignment(overrides = {}) {
  return {
    taskId: 'T1',
    assignmentId: 'asg-1',
    workItemId: 'item-1',
    actor: 'dev-a',
    role: 'implementer',
    write: true,
    independent: true,
    scope: ['src/a.js'],
    ...overrides,
  }
}

function readAssignment(overrides = {}) {
  return {
    taskId: 'T-read',
    assignmentId: 'asg-read',
    workItemId: 'item-read',
    actor: 'explorer-a',
    role: 'explorer',
    write: false,
    independent: true,
    scope: ['src/a.js'],
    ...overrides,
  }
}

function fullEstimate(overrides = {}) {
  return {
    diskBytes: 1024,
    buildOutputBytes: 256,
    benefit: 10,
    setupCost: 2,
    mergeCost: 2,
    independent: true,
    scopesSeparable: true,
    permissionsOk: true,
    concurrencyOk: true,
    setupKnown: true,
    testCommand: 'node --test',
    lockfile: 'package-lock.json',
    packageManager: 'npm',
    ...overrides,
  }
}

function cleanupPaths(paths) {
  for (const path of paths) {
    if (path) rmSync(path, { recursive: true, force: true })
  }
}

test('twoSessionsShareQuota', async () => {
  const { reserve, panelState, DEFAULT_LIMITS } = await import('../../plugin/dsh/scheduler.js')
  const repoA = makeRepo('nda-quota-a-')
  const repoB = makeRepo('nda-quota-b-')
  const storeRoot = makeStore()
  try {
    const limits = {
      ...DEFAULT_LIMITS,
      diskBudgetBytes: 3000,
      maxWorktreesMachine: 4,
      maxWorktreesProject: 2,
    }
    const first = reserve(
      projectFor(repoA, storeRoot, { sessionId: 'sess-a', limits }),
      writeAssignment({ taskId: 'TA', assignmentId: 'asg-a', workItemId: 'item-a' }),
      fullEstimate({ diskBytes: 1800, buildOutputBytes: 200, waitingReview: true }),
    )
    assert.equal(typeof first.leaseId, 'string')
    assert.ok(first.leaseId.length > 0)
    assert.equal(first.mode, 'sequential')
    assert.equal(first.reason, 'parallel_write_locked')

    const second = reserve(
      projectFor(repoB, storeRoot, { sessionId: 'sess-b', limits }),
      writeAssignment({ taskId: 'TB', assignmentId: 'asg-b', workItemId: 'item-b', actor: 'dev-b' }),
      fullEstimate({ diskBytes: 1800, buildOutputBytes: 200 }),
    )
    assert.equal(second.mode, 'sequential')
    assert.ok(
      second.reason === 'quota' || second.reason === 'disk' || second.reason === 'parallel_write_locked',
      second.reason,
    )

    const viewA = panelState(projectFor(repoA, storeRoot, { sessionId: 'sess-a', limits }))
    const viewB = panelState(projectFor(repoB, storeRoot, { sessionId: 'sess-b', limits }))
    assert.equal(viewA.quota.usedBytes, viewB.quota.usedBytes)
    assert.ok(viewA.quota.usedBytes >= 2000, 'waiting-review checkout and build output count toward quota')
    assert.ok(viewA.quota.remainingBytes < limits.diskBudgetBytes)
    assert.equal(viewA.quota.budgetBytes, limits.diskBudgetBytes)
    assert.equal(viewB.quota.budgetBytes, limits.diskBudgetBytes)
  } finally {
    cleanupPaths([repoA, repoB, storeRoot])
  }
})

test('twoSessionsShareQuota across processes', async () => {
  const repo = makeRepo('nda-quota-proc-')
  const storeRoot = makeStore()
  const worker = join(storeRoot, 'reserve-worker.mjs')
  writeFileSync(worker, `
    import { reserve } from ${JSON.stringify(join(plugin, 'scheduler.js'))}
    const project = JSON.parse(process.argv[2])
    const assignment = JSON.parse(process.argv[3])
    const estimate = JSON.parse(process.argv[4])
    const result = reserve(project, assignment, estimate)
    process.stdout.write(JSON.stringify(result))
  `)
  try {
    const limits = { diskBudgetBytes: 2500, maxWorktreesMachine: 1, maxWorktreesProject: 1 }
    const project = projectFor(repo, storeRoot, { sessionId: 'sess-proc', limits, setupKnown: true })
    const run = (assignment) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        worker,
        JSON.stringify(project),
        JSON.stringify(assignment),
        JSON.stringify(fullEstimate({ diskBytes: 2000, buildOutputBytes: 100 })),
      ], { encoding: 'utf8' })
      let out = ''
      let err = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.stderr.on('data', (chunk) => { err += chunk })
      child.on('close', (code) => {
        if (code !== 0) reject(new Error(err || out || `exit ${code}`))
        else resolve(JSON.parse(out))
      })
    })
    const [one, two] = await Promise.all([
      run(writeAssignment({ assignmentId: 'asg-p1', workItemId: 'item-p1' })),
      run(writeAssignment({ assignmentId: 'asg-p2', workItemId: 'item-p2', actor: 'dev-b' })),
    ])
    assert.ok(one.leaseId)
    assert.ok(two.leaseId)
    const { panelState } = await import('../../plugin/dsh/scheduler.js')
    const view = panelState(project)
    assert.ok(view.quota.usedBytes <= limits.diskBudgetBytes + 2000)
    assert.ok(view.checkouts.length + view.leases.length >= 1)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('dirtyWorktreeSurvivesRestart', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const {
    createCheckout, reconcile, cleanupCheckout, listCheckouts,
  } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-dirty-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { sessionId: 'sess-dirty', setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate())
    const checkout = createCheckout(project, reserved, writeAssignment())
    assert.equal(existsSync(checkout.path), true)
    writeFileSync(join(checkout.path, 'dirty.txt'), 'uncommitted harness change\n')

    const restarted = reconcile(project, { phase: 'startup' })
    assert.equal(existsSync(checkout.path), true)
    assert.equal(readFileSync(join(checkout.path, 'dirty.txt'), 'utf8'), 'uncommitted harness change\n')
    const kept = listCheckouts(project).find((item) => item.leaseId === reserved.leaseId)
    assert.ok(kept)
    assert.equal(kept.dirty, true)
    assert.equal(restarted.removed.includes(checkout.path), false)

    const cleaned = cleanupCheckout(project, reserved.leaseId, { force: true })
    assert.equal(cleaned.removed, false)
    assert.equal(cleaned.kept, true)
    assert.match(String(cleaned.reason), /diff|dirty|force/)
    assert.equal(existsSync(checkout.path), true)
    assert.equal(existsSync(join(checkout.path, 'dirty.txt')), true)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('unknownSetupIsSequential', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const repo = makeRepo('nda-setup-')
  const storeRoot = makeStore()
  try {
    const unknown = reserve(
      projectFor(repo, storeRoot, {
        setupKnown: false,
        testCommand: '',
        lockfile: '',
        packageManager: '',
      }),
      writeAssignment(),
      { diskBytes: 1024 },
    )
    assert.equal(unknown.mode, 'sequential')
    assert.equal(unknown.reason, 'unknown_setup')
    assert.equal(typeof unknown.leaseId, 'string')

    const missing = reserve(
      projectFor(repo, storeRoot, { sessionId: 'sess-missing' }),
      writeAssignment({ assignmentId: 'asg-missing', workItemId: 'item-missing' }),
      {},
    )
    assert.equal(missing.mode, 'sequential')
    assert.ok(missing.reason === 'unknown_setup' || missing.reason === 'missing_data')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('production reserve never grants parallel write', async () => {
  const { reserve, PRODUCTION } = await import('../../plugin/dsh/scheduler.js')
  const repo = makeRepo('nda-lock-')
  const storeRoot = makeStore()
  try {
    assert.equal(PRODUCTION.parallelWrite, false)
    assert.equal(PRODUCTION.allowParallelReadOnly, true)
    const result = reserve(
      projectFor(repo, storeRoot, {
        setupKnown: true,
        isolationProven: true,
      }),
      writeAssignment(),
      fullEstimate(),
    )
    assert.notEqual(result.mode, 'parallel')
    assert.notEqual(result.mode, 'parallel-write')
    assert.equal(result.mode, 'sequential')
    assert.equal(result.reason, 'parallel_write_locked')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('parallel read-only stays allowed when independent', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const repo = makeRepo('nda-read-')
  const storeRoot = makeStore()
  try {
    const result = reserve(
      projectFor(repo, storeRoot, { setupKnown: true }),
      readAssignment(),
      fullEstimate({ write: false }),
    )
    assert.equal(result.mode, 'parallel')
    assert.equal(typeof result.leaseId, 'string')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('missing permission disk or concurrency stays sequential', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const repo = makeRepo('nda-gates-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const denied = reserve(project, readAssignment(), fullEstimate({ permissionsOk: false }))
    assert.equal(denied.mode, 'sequential')
    const noDisk = reserve(
      project,
      readAssignment({ assignmentId: 'asg-disk', workItemId: 'item-disk' }),
      fullEstimate({ diskBytes: 50 * 1024 * 1024 * 1024 }),
    )
    assert.equal(noDisk.mode, 'sequential')
    const noSlot = reserve(
      project,
      readAssignment({ assignmentId: 'asg-slot', workItemId: 'item-slot' }),
      fullEstimate({ concurrencyOk: false }),
    )
    assert.equal(noSlot.mode, 'sequential')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('cache is reused by lockfile and write output stays private', async () => {
  const { cacheDirForLockfile, writeOutputDir } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-cache-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot)
    const first = cacheDirForLockfile(project, join(repo, 'package-lock.json'))
    const second = cacheDirForLockfile(project, join(repo, 'package-lock.json'))
    assert.equal(first, second)
    const outA = writeOutputDir(project, 'lease-a')
    const outB = writeOutputDir(project, 'lease-b')
    assert.notEqual(outA, outB)
    assert.notEqual(outA, first)
    assert.notEqual(outB, first)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('write stays closed until test command and dependency are known', async () => {
  const { canOpenWrite } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-open-')
  try {
    assert.equal(canOpenWrite(projectFor(repo, makeStore(), {
      testCommand: '',
      lockfile: join(repo, 'package-lock.json'),
      packageManager: 'npm',
    })).ok, false)
    assert.equal(canOpenWrite(projectFor(repo, makeStore(), {
      testCommand: 'node --test',
      lockfile: '',
      packageManager: '',
    })).ok, false)
    assert.equal(canOpenWrite(projectFor(repo, makeStore(), {
      testCommand: 'node --test',
      lockfile: join(repo, 'package-lock.json'),
      packageManager: 'npm',
      setupKnown: true,
    })).ok, true)
  } finally {
    cleanupPaths([repo])
  }
})

test('one actor stays bound to one work item', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const repo = makeRepo('nda-actor-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const first = reserve(project, writeAssignment({ actor: 'dev-a', workItemId: 'item-shared' }), fullEstimate())
    assert.ok(first.leaseId)
    const second = reserve(
      project,
      writeAssignment({
        assignmentId: 'asg-2',
        actor: 'dev-b',
        workItemId: 'item-shared',
      }),
      fullEstimate(),
    )
    assert.equal(second.mode, 'sequential')
    assert.equal(second.reason, 'work_item_actor_bound')
    const sameActor = reserve(
      project,
      writeAssignment({
        assignmentId: 'asg-1',
        actor: 'dev-a',
        workItemId: 'item-shared',
      }),
      fullEstimate(),
    )
    assert.equal(sameActor.leaseId, first.leaseId)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('state stays at the original root and verification uses the checkout', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const { createCheckout, stateRoot, verifyCheckout } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-root-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate())
    const checkout = createCheckout(project, reserved, writeAssignment())
    assert.equal(stateRoot(project, checkout), repo)
    writeFileSync(join(checkout.path, 'impl.txt'), 'from-checkout\n')
    const verified = verifyCheckout(project, checkout, { expectFile: 'impl.txt' })
    assert.equal(verified.ok, true)
    assert.equal(verified.root, checkout.path)
    assert.equal(existsSync(join(repo, 'impl.txt')), false)
    mkdirSync(join(repo, '.nda-harness', 'tasks', 'T1'), { recursive: true })
    writeFileSync(join(repo, '.nda-harness', 'tasks', 'T1', 'state.json'), '{"task_id":"T1"}\n')
    assert.equal(existsSync(join(checkout.path, '.nda-harness', 'tasks', 'T1', 'state.json')), false)
    assert.equal(existsSync(join(stateRoot(project, checkout), '.nda-harness', 'tasks', 'T1', 'state.json')), true)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('cleanup keeps dirty unowned referenced or unintegrated checkouts', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const {
    createCheckout, cleanupCheckout, markIntegrated, releaseReference,
  } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-clean-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate())
    const checkout = createCheckout(project, reserved, writeAssignment())

    const unowned = cleanupCheckout(project, 'lease-unowned')
    assert.equal(unowned.removed, false)

    const referenced = cleanupCheckout(project, reserved.leaseId)
    assert.equal(referenced.removed, false)
    assert.equal(existsSync(checkout.path), true)

    releaseReference(project, reserved.leaseId)
    const unintegrated = cleanupCheckout(project, reserved.leaseId)
    assert.equal(unintegrated.removed, false)

    markIntegrated(project, reserved.leaseId, { evidence: 'integrated-clean' })
    const cleaned = cleanupCheckout(project, reserved.leaseId)
    assert.equal(cleaned.removed, true)
    assert.equal(existsSync(checkout.path), false)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('retry loops record disk growth', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const { createCheckout, recordRetryDisk } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-retry-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate())
    const checkout = createCheckout(project, reserved, writeAssignment())
    const first = recordRetryDisk(project, reserved.leaseId)
    writeFileSync(join(checkout.path, 'retry-output.bin'), 'x'.repeat(4096))
    const second = recordRetryDisk(project, reserved.leaseId)
    assert.ok(second.bytes >= first.bytes)
    assert.ok(second.growthBytes > 0)
    assert.equal(second.retry, first.retry + 1)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('panel shows quota fallback and retained checkouts', async () => {
  const { reserve, panelState } = await import('../../plugin/dsh/scheduler.js')
  const { createCheckout } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-panel-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate({ waitingReview: true }))
    createCheckout(project, reserved, writeAssignment())
    const view = panelState(project)
    assert.equal(typeof view.quota.usedBytes, 'number')
    assert.equal(typeof view.quota.remainingBytes, 'number')
    assert.equal(view.fallback.mode, 'sequential')
    assert.equal(view.fallback.reason, 'parallel_write_locked')
    assert.ok(Array.isArray(view.checkouts))
    assert.ok(view.checkouts.length >= 1)
    assert.equal(view.checkouts[0].leaseId, reserved.leaseId)

    const client = readFileSync(join(plugin, 'client.js'), 'utf8')
    const workflow = readFileSync(join(plugin, 'workflow.js'), 'utf8')
    assert.match(client, /quota/)
    assert.match(client, /fallback/)
    assert.match(client, /checkout/)
    assert.match(workflow, /quota/)
    const en = JSON.parse(readFileSync(join(plugin, 'locale/en.json'), 'utf8'))
    const vi = JSON.parse(readFileSync(join(plugin, 'locale/vi.json'), 'utf8'))
    assert.equal(typeof en.panel.quota, 'string')
    assert.equal(typeof en.panel.fallback, 'string')
    assert.equal(typeof vi.panel.quota, 'string')
    assert.equal(typeof vi.panel.fallback, 'string')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('reconcile runs at startup and task end without force-removing diffs', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const { createCheckout, reconcile } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-recon-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate())
    const checkout = createCheckout(project, reserved, writeAssignment())
    writeFileSync(join(checkout.path, 'keep-me.txt'), 'dirty\n')
    const startup = reconcile(project, { phase: 'startup' })
    const ended = reconcile(project, { phase: 'task-end', taskId: 'T1' })
    assert.equal(existsSync(join(checkout.path, 'keep-me.txt')), true)
    assert.equal(startup.removed.includes(checkout.path), false)
    assert.equal(ended.removed.includes(checkout.path), false)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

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

function mockLiveHost(repo, spawned) {
  const tools = []
  const activations = []
  const ctx = {
    get(name) {
      if (name === 'tools') {
        return {
          register(tool) { tools.push(tool) },
          guard() { return () => {} },
        }
      }
      if (name === 'subagents') {
        return {
          async startActivation() {
            const childId = `child-${activations.length + 1}`
            activations.push({ childId })
            spawned.push(childId)
            return { childId, runId: `run-${childId}`, result: Promise.resolve({ status: 'completed' }) }
          },
        }
      }
      if (name === 'subprocess') {
        return {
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
        }
      }
      return undefined
    },
    effect(fn) { return typeof fn === 'function' ? fn() : undefined },
    on() {},
  }
  return { ctx, tools, activations }
}

test('liveDispatchReservesBeforeSpawn', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo('nda-live-reserve-')
  const storeRoot = makeStore()
  try {
    writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3,"name":"live"}\n')
    let reservedBeforeSpawn = false
    const snapshot = {
      root: repo,
      storeRoot,
      revision: 1,
      sessionId: 'sess-live',
      spawnBackend: 'local',
      persist: false,
      records: [],
      estimate: fullEstimate(),
      spawn: async () => {
        const scheduler = JSON.parse(readFileSync(join(repo, '.nda-harness', 'scheduler.json'), 'utf8'))
        reservedBeforeSpawn = Array.isArray(scheduler.leases) ? scheduler.leases.length >= 1
          : Boolean(scheduler.fallback && scheduler.quota)
        assert.equal(existsSync(join(storeRoot, 'state.json')), true)
        return { childId: 'child-live', runId: 'run-live' }
      },
    }
    const result = await dispatch({
      taskId: 'T-live',
      assignmentId: 'asg-live',
      attempt: 1,
      revision: 1,
      preset: 'developer',
      role: 'implementer',
      sessionId: 'sess-live',
      root: repo,
      actor: 'dev-live',
      workItemId: 'item-live',
      write: true,
    }, snapshot)
    assert.equal(result.status, 'ok')
    assert.equal(reservedBeforeSpawn, true)
    assert.equal(result.reservation.mode, 'sequential')
    assert.equal(result.reservation.reason, 'parallel_write_locked')
    assert.equal(typeof result.reservation.leaseId, 'string')
    const panel = JSON.parse(readFileSync(join(repo, '.nda-harness', 'scheduler.json'), 'utf8'))
    assert.equal(typeof panel.quota.usedBytes, 'number')
    assert.equal(panel.fallback.mode, 'sequential')
    assert.equal(panel.fallback.reason, 'parallel_write_locked')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('live write assignment stays sequential with parallel_write_locked', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo('nda-live-write-')
  const storeRoot = makeStore()
  try {
    const result = await dispatch({
      taskId: 'T-write',
      assignmentId: 'asg-write',
      attempt: 1,
      revision: 1,
      preset: 'developer',
      role: 'implementer',
      sessionId: 'sess-write',
      root: repo,
      actor: 'dev-write',
      workItemId: 'item-write',
      write: true,
      independent: true,
    }, {
      root: repo,
      storeRoot,
      revision: 1,
      sessionId: 'sess-write',
      spawnBackend: 'local',
      persist: false,
      records: [],
      estimate: fullEstimate(),
      isolationProven: true,
      spawn: async () => ({ childId: 'child-write', runId: 'run-write' }),
    })
    assert.equal(result.status, 'ok')
    assert.equal(result.reservation.mode, 'sequential')
    assert.equal(result.reservation.reason, 'parallel_write_locked')
    assert.notEqual(result.reservation.mode, 'parallel')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('live parallel read-only proceeds when independent and fully estimated', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo('nda-live-read-')
  const storeRoot = makeStore()
  try {
    const result = await dispatch({
      taskId: 'T-read',
      assignmentId: 'asg-read',
      attempt: 1,
      revision: 1,
      preset: 'explorer',
      role: 'explorer',
      sessionId: 'sess-read',
      root: repo,
      actor: 'explorer-live',
      workItemId: 'item-read',
      write: false,
      independent: true,
      parallel: true,
    }, {
      root: repo,
      storeRoot,
      revision: 1,
      sessionId: 'sess-read',
      spawnBackend: 'local',
      persist: false,
      records: [],
      estimate: fullEstimate({ write: false }),
      spawn: async () => ({ childId: 'child-read', runId: 'run-read' }),
    })
    assert.equal(result.status, 'ok')
    assert.equal(result.reservation.mode, 'parallel')
    assert.equal(result.childId, 'child-read')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('live unknown setup stays sequential', async () => {
  const { dispatch } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo('nda-live-unknown-')
  const storeRoot = makeStore()
  try {
    const result = await dispatch({
      taskId: 'T-unknown',
      assignmentId: 'asg-unknown',
      attempt: 1,
      revision: 1,
      preset: 'developer',
      role: 'implementer',
      sessionId: 'sess-unknown',
      root: repo,
      actor: 'dev-unknown',
      workItemId: 'item-unknown',
      write: true,
    }, {
      root: repo,
      storeRoot,
      revision: 1,
      sessionId: 'sess-unknown',
      spawnBackend: 'local',
      persist: false,
      records: [],
      setupKnown: false,
      estimate: { diskBytes: 1024 },
      spawn: async () => ({ childId: 'child-unknown', runId: 'run-unknown' }),
    })
    assert.equal(result.status, 'ok')
    assert.equal(result.reservation.mode, 'sequential')
    assert.equal(result.reservation.reason, 'unknown_setup')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('live Host handoff reserves before spawn and records panel state', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo('nda-live-handoff-')
  const storeRoot = makeStore()
  const previous = process.env.NDA_SCHEDULER_HOME
  process.env.NDA_SCHEDULER_HOME = storeRoot
  try {
    const init = initTask(repo, 't-reserve')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const exec = {
      agent: { id: 'sess-reserve', session: { id: 'sess-reserve', header: { cwd: repo } } },
      host: { cwd: repo },
      signal: new AbortController().signal,
    }
    const result = await handoff.execute({
      task_id: 't-reserve',
      role: 'explorer',
      assignment_id: 'asg-reserve',
      expected_revision: init.revision,
    }, exec)
    assert.equal(result.status, 'ok')
    assert.equal(spawned.length, 1)
    assert.equal(existsSync(join(repo, '.nda-harness', 'scheduler.json')), true)
    const panel = JSON.parse(readFileSync(join(repo, '.nda-harness', 'scheduler.json'), 'utf8'))
    assert.equal(typeof panel.quota.usedBytes, 'number')
    assert.equal(typeof panel.fallback.mode, 'string')
    assert.ok(Array.isArray(panel.checkouts) || Array.isArray(panel.leases))
    const state = JSON.parse(readFileSync(join(storeRoot, 'state.json'), 'utf8'))
    assert.ok(state.leases.length >= 1)
  } finally {
    if (previous === undefined) delete process.env.NDA_SCHEDULER_HOME
    else process.env.NDA_SCHEDULER_HOME = previous
    cleanupPaths([repo, storeRoot])
  }
})

test('omitted scheduling fields keep reserve sequential', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const repo = makeRepo('nda-omit-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const omitted = [
      ['permissionsOk', { permissionsOk: undefined }],
      ['independent', { independent: undefined }],
      ['scopesSeparable', { scopesSeparable: undefined }],
      ['concurrencyOk', { concurrencyOk: undefined }],
    ]
    for (const [field, patch] of omitted) {
      const estimate = fullEstimate({ write: false, ...patch })
      delete estimate[field]
      const result = reserve(
        project,
        readAssignment({ assignmentId: `asg-${field}`, workItemId: `item-${field}` }),
        estimate,
      )
      assert.equal(result.mode, 'sequential', field)
      assert.equal(result.reason, 'missing_data', field)
    }
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('live explorer parallel without estimate stays sequential and does not spawn', async () => {
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const { apply: applyDelegation } = await import('../../plugin/dsh/delegation.js')
  const repo = makeRepo('nda-live-missing-')
  const storeRoot = makeStore()
  const previous = process.env.NDA_SCHEDULER_HOME
  process.env.NDA_SCHEDULER_HOME = storeRoot
  try {
    const init = initTask(repo, 't-missing')
    const spawned = []
    const host = mockLiveHost(repo, spawned)
    applyDelegation(host.ctx)
    applyWorkflow(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const exec = {
      agent: { id: 'sess-missing', session: { id: 'sess-missing', header: { cwd: repo } } },
      host: { cwd: repo },
      signal: new AbortController().signal,
    }
    const result = await handoff.execute({
      task_id: 't-missing',
      role: 'explorer',
      assignment_id: 'asg-missing',
      expected_revision: init.revision,
      parallel: true,
    }, exec)
    assert.notEqual(result.status, 'ok')
    assert.equal(spawned.length, 0)
    const panel = JSON.parse(readFileSync(join(repo, '.nda-harness', 'scheduler.json'), 'utf8'))
    assert.equal(panel.fallback.mode, 'sequential')
    assert.match(String(panel.fallback.reason), /missing_data/)
    const state = JSON.parse(readFileSync(join(storeRoot, 'state.json'), 'utf8'))
    assert.equal(state.leases[0].mode, 'sequential')
    assert.equal(state.leases[0].reason, 'missing_data')
  } finally {
    if (previous === undefined) delete process.env.NDA_SCHEDULER_HOME
    else process.env.NDA_SCHEDULER_HOME = previous
    cleanupPaths([repo, storeRoot])
  }
})

test('plugin startup and task end reconcile dirty checkouts without force-remove', async () => {
  const { reserve } = await import('../../plugin/dsh/scheduler.js')
  const { apply: applyWorktrees, createCheckout } = await import('../../plugin/dsh/worktree-manager.js')
  const { apply: applyWorkflow } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo('nda-host-recon-')
  const storeRoot = makeStore()
  const previous = process.env.NDA_SCHEDULER_HOME
  process.env.NDA_SCHEDULER_HOME = storeRoot
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate())
    const checkout = createCheckout(project, reserved, writeAssignment())
    writeFileSync(join(checkout.path, 'dirty-host.txt'), 'keep\n')

    applyWorktrees({})
    assert.equal(existsSync(join(checkout.path, 'dirty-host.txt')), true)
    const afterStartup = JSON.parse(readFileSync(join(storeRoot, 'state.json'), 'utf8'))
    assert.equal(afterStartup.lastReconcile?.phase, 'startup')

    const init = initTask(repo, 't-end')
    const tools = []
    const subprocess = {
      async resolveExecutable() { return 'python3' },
      spawn(spec) {
        const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
          cwd: spec.cwd, encoding: 'utf8', env: spec.env,
        })
        return {
          done: Promise.resolve({ exitCode: result.status }),
          collected: {
            stdout: { readFrom: () => ({ text: result.stdout || '' }) },
            stderr: { readFrom: () => ({ text: result.stderr || '' }) },
          },
        }
      },
    }
    applyWorkflow({
      subprocess,
      get(name) {
        if (name === 'tools') return { register(tool) { tools.push(tool) } }
        if (name === 'subprocess') return subprocess
        return undefined
      },
      effect(fn) { return typeof fn === 'function' ? fn() : undefined },
    })
    const workflow = tools.find(tool => tool.name === 'nda_workflow')
    await workflow.execute({
      action: 'complete',
      task_id: 't-end',
      role: 'orchestrator',
      expected_revision: init.revision,
    }, {
      agent: { id: 'root', session: { id: 'sess-end', header: { cwd: repo } } },
      host: { cwd: repo },
      signal: new AbortController().signal,
    })
    assert.equal(existsSync(join(checkout.path, 'dirty-host.txt')), true)
    const afterEnd = JSON.parse(readFileSync(join(storeRoot, 'state.json'), 'utf8'))
    assert.equal(afterEnd.lastReconcile?.phase, 'task-end')
  } finally {
    if (previous === undefined) delete process.env.NDA_SCHEDULER_HOME
    else process.env.NDA_SCHEDULER_HOME = previous
    cleanupPaths([repo, storeRoot])
  }
})

test('retry growth raises usedBytes and cleanup releases lease bytes', async () => {
  const { reserve, panelState } = await import('../../plugin/dsh/scheduler.js')
  const {
    createCheckout, recordRetryDisk, cleanupCheckout, releaseReference, markIntegrated, writeOutputDir,
  } = await import('../../plugin/dsh/worktree-manager.js')
  const repo = makeRepo('nda-quota-bytes-')
  const storeRoot = makeStore()
  try {
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const reserved = reserve(project, writeAssignment(), fullEstimate({ diskBytes: 1000, buildOutputBytes: 200 }))
    const checkout = createCheckout(project, reserved, writeAssignment())
    const before = panelState(project).quota.usedBytes
    recordRetryDisk(project, reserved.leaseId)
    writeFileSync(join(writeOutputDir(project, reserved.leaseId), 'growth.bin'), 'n'.repeat(4096))
    const grown = recordRetryDisk(project, reserved.leaseId)
    const afterGrowth = panelState(project).quota.usedBytes
    assert.ok(grown.growthBytes > 0)
    assert.equal(afterGrowth, before + grown.growthBytes)

    releaseReference(project, reserved.leaseId)
    markIntegrated(project, reserved.leaseId, { evidence: 'integrated-clean' })
    const cleaned = cleanupCheckout(project, reserved.leaseId)
    assert.equal(cleaned.removed, true)
    const afterClean = panelState(project).quota.usedBytes
    assert.equal(afterClean, afterGrowth - 1000 - 200 - grown.growthBytes)
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('live holder keeps machine.lock until reserve finishes', async () => {
  const repo = makeRepo('nda-lock-hold-')
  const storeRoot = makeStore()
  const holder = join(storeRoot, 'hold-lock.mjs')
  const waiter = join(storeRoot, 'wait-reserve.mjs')
  writeFileSync(holder, `
    import { writeFileSync } from 'node:fs'
    import { withMachineLock } from ${JSON.stringify(join(plugin, 'worktree-manager.js'))}
    const storeRoot = process.argv[2]
    const marker = process.argv[3]
    const done = process.argv[4]
    withMachineLock(storeRoot, () => {
      writeFileSync(marker, String(process.pid))
      const start = Date.now()
      while (Date.now() - start < 7000) {}
    })
    writeFileSync(done, String(Date.now()))
  `)
  writeFileSync(waiter, `
    import { writeFileSync } from 'node:fs'
    import { reserve } from ${JSON.stringify(join(plugin, 'scheduler.js'))}
    const project = JSON.parse(process.argv[2])
    const assignment = JSON.parse(process.argv[3])
    const estimate = JSON.parse(process.argv[4])
    const out = process.argv[5]
    const deadline = Date.now() + 15000
    let lastError = ''
    while (Date.now() < deadline) {
      try {
        const result = reserve(project, assignment, estimate)
        writeFileSync(out, JSON.stringify({ ok: true, at: Date.now(), leaseId: result.leaseId }))
        process.exit(0)
      } catch (error) {
        lastError = String(error.message || error)
      }
    }
    writeFileSync(out, JSON.stringify({ ok: false, at: Date.now(), error: lastError }))
  `)
  try {
    const marker = join(storeRoot, 'holder.pid')
    const done = join(storeRoot, 'holder.done')
    const resultPath = join(storeRoot, 'waiter.json')
    const child = spawn(process.execPath, [holder, storeRoot, marker, done], { stdio: 'ignore' })
    const holderClosed = new Promise((resolve, reject) => {
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`holder exit ${code}`))))
    })
    const started = Date.now()
    while (!existsSync(marker) && Date.now() - started < 3000) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
    assert.equal(existsSync(marker), true)
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const waiting = spawn(process.execPath, [
      waiter,
      JSON.stringify(project),
      JSON.stringify(writeAssignment({ assignmentId: 'asg-wait', workItemId: 'item-wait' })),
      JSON.stringify(fullEstimate()),
      resultPath,
    ], { stdio: 'ignore' })
    const waiterClosed = new Promise((resolve, reject) => {
      waiting.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`waiter exit ${code}`))))
    })
    await holderClosed
    await waiterClosed
    const holderDone = Number(readFileSync(done, 'utf8'))
    const waited = JSON.parse(readFileSync(resultPath, 'utf8'))
    assert.equal(waited.ok, true)
    assert.ok(waited.at >= holderDone, 'waiter reserved before the live holder released machine.lock')

    const { reserve } = await import('../../plugin/dsh/scheduler.js')
    const after = reserve(
      project,
      writeAssignment({ assignmentId: 'asg-after', workItemId: 'item-after' }),
      fullEstimate(),
    )
    assert.equal(typeof after.leaseId, 'string')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('unreadable live machine.lock is not stolen', async () => {
  const repo = makeRepo('nda-lock-empty-')
  const storeRoot = makeStore()
  const holder = join(storeRoot, 'hold-empty.mjs')
  const waiter = join(storeRoot, 'wait-empty.mjs')
  writeFileSync(holder, `
    import { closeSync, openSync, writeFileSync, writeSync } from 'node:fs'
    import { join } from 'node:path'
    const storeRoot = process.argv[2]
    const marker = process.argv[3]
    const done = process.argv[4]
    const lockPath = join(storeRoot, 'machine.lock')
    const fd = openSync(lockPath, 'wx')
    writeFileSync(marker, String(process.pid))
    const start = Date.now()
    while (Date.now() - start < 1500) {}
    writeSync(fd, String(process.pid))
    closeSync(fd)
    const held = Date.now()
    while (Date.now() - held < 1500) {}
    writeFileSync(done, String(Date.now()))
  `)
  writeFileSync(waiter, `
    import { writeFileSync } from 'node:fs'
    import { reserve } from ${JSON.stringify(join(plugin, 'scheduler.js'))}
    const project = JSON.parse(process.argv[2])
    const assignment = JSON.parse(process.argv[3])
    const estimate = JSON.parse(process.argv[4])
    const out = process.argv[5]
    const deadline = Date.now() + 15000
    let lastError = ''
    while (Date.now() < deadline) {
      try {
        const result = reserve(project, assignment, estimate)
        writeFileSync(out, JSON.stringify({ ok: true, at: Date.now(), leaseId: result.leaseId }))
        process.exit(0)
      } catch (error) {
        lastError = String(error.message || error)
      }
    }
    writeFileSync(out, JSON.stringify({ ok: false, at: Date.now(), error: lastError }))
  `)
  try {
    const marker = join(storeRoot, 'holder.pid')
    const done = join(storeRoot, 'holder.done')
    const resultPath = join(storeRoot, 'waiter.json')
    const child = spawn(process.execPath, [holder, storeRoot, marker, done], { stdio: 'ignore' })
    const holderClosed = new Promise((resolve, reject) => {
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`holder exit ${code}`))))
    })
    const started = Date.now()
    while (!existsSync(marker) && Date.now() - started < 3000) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
    assert.equal(existsSync(marker), true)
    const project = projectFor(repo, storeRoot, { setupKnown: true })
    const waiting = spawn(process.execPath, [
      waiter,
      JSON.stringify(project),
      JSON.stringify(writeAssignment({ assignmentId: 'asg-empty', workItemId: 'item-empty' })),
      JSON.stringify(fullEstimate()),
      resultPath,
    ], { stdio: 'ignore' })
    const waiterClosed = new Promise((resolve, reject) => {
      waiting.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`waiter exit ${code}`))))
    })
    await holderClosed
    await waiterClosed
    const holderDone = Number(readFileSync(done, 'utf8'))
    const waited = JSON.parse(readFileSync(resultPath, 'utf8'))
    assert.equal(waited.ok, true)
    assert.ok(waited.at >= holderDone, 'waiter reserved before the live holder released an unreadable machine.lock')
  } finally {
    cleanupPaths([repo, storeRoot])
  }
})

test('dead machine.lock recovery cannot overlap a later live holder', async () => {
  const storeRoot = makeStore()
  const worker = join(storeRoot, 'recover-worker.mjs')
  writeFileSync(worker, `
    import { appendFileSync } from 'node:fs'
    import { withMachineLock } from ${JSON.stringify(join(plugin, 'worktree-manager.js'))}
    const storeRoot = process.argv[2]
    const logPath = process.argv[3]
    withMachineLock(storeRoot, () => {
      appendFileSync(logPath, JSON.stringify({ pid: process.pid, event: 'enter', at: Date.now() }) + '\\n')
      const start = Date.now()
      while (Date.now() - start < 40) {}
      appendFileSync(logPath, JSON.stringify({ pid: process.pid, event: 'exit', at: Date.now() }) + '\\n')
    })
  `)
  try {
    let overlaps = 0
    const trials = 40
    for (let trial = 0; trial < trials; trial += 1) {
      const dead = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
      const deadPid = await new Promise((resolve, reject) => {
        dead.on('close', () => resolve(dead.pid))
        dead.on('error', reject)
      })
      writeFileSync(join(storeRoot, 'machine.lock'), String(deadPid))
      const logPath = join(storeRoot, `recover-${trial}.log`)
      writeFileSync(logPath, '')
      const children = Array.from({ length: 8 }, () => spawn(process.execPath, [worker, storeRoot, logPath], { stdio: 'ignore' }))
      await Promise.all(children.map((child) => new Promise((resolve, reject) => {
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`worker exit ${code}`))))
      })))
      const events = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      events.sort((a, b) => a.at - b.at || (a.event === 'exit' ? -1 : 1))
      let held = 0
      for (const event of events) {
        if (event.event === 'enter') {
          held += 1
          if (held > 1) overlaps += 1
        } else {
          held = Math.max(0, held - 1)
        }
      }
      const enters = events.filter((event) => event.event === 'enter').length
      assert.equal(enters, 8, `trial ${trial} lost a waiter`)
    }
    assert.equal(overlaps, 0, `dead-lock recovery overlapped a live holder in ${overlaps} observations`)

    const { reserve } = await import('../../plugin/dsh/scheduler.js')
    const repo = makeRepo('nda-lock-recover-')
    try {
      const after = reserve(
        projectFor(repo, storeRoot, { setupKnown: true }),
        writeAssignment({ assignmentId: 'asg-recover', workItemId: 'item-recover' }),
        fullEstimate(),
      )
      assert.equal(typeof after.leaseId, 'string')
    } finally {
      cleanupPaths([repo])
    }
  } finally {
    cleanupPaths([storeRoot])
  }
})

test('scheduler and worktree-manager are registered in the DSH bundle', async () => {
  const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'))
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  const bundle = readFileSync(join(root, 'scripts/nda_harness/dsh_bundle.py'), 'utf8')
  assert.equal(manifest.exports['./scheduler'], './scheduler.js')
  assert.equal(manifest.exports['./worktree-manager'], './worktree-manager.js')
  assert.ok(manifest.files.includes('scheduler.js'))
  assert.ok(manifest.files.includes('worktree-manager.js'))
  assert.doesNotMatch(patch, /@local\/nda-harness\/scheduler/)
  assert.match(patch, /@local\/nda-harness\/worktree-manager/)
  assert.match(bundle, /scheduler\.js/)
  assert.match(bundle, /worktree-manager\.js/)
  assert.equal(existsSync(join(plugin, 'scheduler.js')), true)
  assert.equal(existsSync(join(plugin, 'worktree-manager.js')), true)
})
