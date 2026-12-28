/**
 * Harness-owned checkout lifecycle and machine-wide disk accounting.
 *
 * Cache is reused by lockfile. Write output stays private to each lease.
 * Dirty, referenced, unowned, or unintegrated checkouts are kept.
 * Force-remove is refused while a diff remains.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'

export const name = 'nda-harness-worktree-manager'
export const inject = []

const LOCK_WAIT_MS = 5_000
const LOCK_STALE_MS = 5_000

export function defaultStoreRoot() {
  if (process.env.NDA_SCHEDULER_HOME) return resolvePath(process.env.NDA_SCHEDULER_HOME)
  if (process.env.NODE_TEST_CONTEXT) return join(tmpdir(), `nda-scheduler-test-${process.pid}`)
  return join(homedir(), '.nda-harness', 'scheduler')
}

export function storeRootOf(project) {
  return resolvePath(project?.storeRoot || defaultStoreRoot())
}

export function originalRoot(project) {
  return resolvePath(project?.root || project?.originalRoot || '')
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}

export function emptyState() {
  return {
    leases: [],
    checkouts: [],
    actors: {},
    fallback: { mode: 'sequential', reason: 'parallel_write_locked' },
    retries: {},
    lastReconcile: null,
  }
}

export function statePath(storeRoot) {
  return join(storeRoot, 'state.json')
}

export function loadState(storeRoot) {
  const loaded = readJson(statePath(storeRoot))
  if (!loaded || typeof loaded !== 'object') return emptyState()
  return {
    leases: Array.isArray(loaded.leases) ? loaded.leases : [],
    checkouts: Array.isArray(loaded.checkouts) ? loaded.checkouts : [],
    actors: loaded.actors && typeof loaded.actors === 'object' ? loaded.actors : {},
    fallback: loaded.fallback && typeof loaded.fallback === 'object'
      ? loaded.fallback
      : { mode: 'sequential', reason: 'parallel_write_locked' },
    retries: loaded.retries && typeof loaded.retries === 'object' ? loaded.retries : {},
    lastReconcile: loaded.lastReconcile && typeof loaded.lastReconcile === 'object'
      ? loaded.lastReconcile
      : null,
  }
}

export function saveState(storeRoot, state) {
  mkdirSync(storeRoot, { recursive: true })
  writeJson(statePath(storeRoot), state)
}

function lockHolderAlive(lockPath) {
  try {
    const raw = String(readFileSync(lockPath, 'utf8')).trim()
    if (!raw) return true
    const pid = Number(raw)
    if (!Number.isInteger(pid) || pid <= 0) return true
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    if (error?.code === 'EPERM') return true
    return false
  }
}

function tryAcquireLock(lockPath) {
  const tmp = `${lockPath}.${process.pid}.${randomUUID()}`
  writeFileSync(tmp, String(process.pid))
  try {
    linkSync(tmp, lockPath)
    return true
  } catch (error) {
    if (error?.code === 'EEXIST') return false
    throw error
  } finally {
    try {
      unlinkSync(tmp)
    } catch {
      /* temp lock name already gone */
    }
  }
}

function releaseLock(lockPath) {
  try {
    const pid = Number(String(readFileSync(lockPath, 'utf8')).trim())
    if (pid === process.pid) unlinkSync(lockPath)
  } catch {
    /* already released or unreadable */
  }
}

function recoverDeadLock(lockPath) {
  try {
    const seen = String(readFileSync(lockPath, 'utf8')).trim()
    const pid = Number(seen)
    if (!seen || !Number.isInteger(pid) || pid <= 0) return
    if (lockHolderAlive(lockPath)) return
    const again = String(readFileSync(lockPath, 'utf8')).trim()
    if (again !== seen) return
    unlinkSync(lockPath)
  } catch {
    /* lock disappeared or changed */
  }
}

function withStoreExclusive(storeRoot, fn) {
  mkdirSync(storeRoot, { recursive: true })
  const db = new DatabaseSync(join(storeRoot, 'machine.sqlite'))
  try {
    db.exec('PRAGMA busy_timeout = 30000')
    db.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    try { db.close() } catch { /* open failed or busy */ }
    throw new Error(error?.message === 'scheduler_lock_timeout' ? error.message : 'scheduler_lock_timeout')
  }
  try {
    return fn()
  } finally {
    try { db.exec('COMMIT') } catch { /* already closed */ }
    try { db.close() } catch { /* already closed */ }
  }
}

export function withMachineLock(storeRoot, fn) {
  return withStoreExclusive(storeRoot, () => {
    const lockPath = join(storeRoot, 'machine.lock')
    const started = Date.now()
    while (true) {
      if (tryAcquireLock(lockPath)) break
      if (!lockHolderAlive(lockPath)) {
        recoverDeadLock(lockPath)
        continue
      }
      if (Date.now() - started > 30_000) {
        throw new Error('scheduler_lock_timeout')
      }
      sleep(10)
    }
    try {
      return fn()
    } finally {
      releaseLock(lockPath)
    }
  })
}

export function lockfileDigest(lockfile) {
  if (!lockfile || !existsSync(lockfile)) return ''
  return createHash('sha256').update(readFileSync(lockfile)).digest('hex')
}

export function cacheDirForLockfile(project, lockfile) {
  const digest = lockfileDigest(lockfile) || 'unknown'
  return join(storeRootOf(project), 'cache', digest)
}

export function writeOutputDir(project, leaseId) {
  return join(storeRootOf(project), 'output', String(leaseId || 'unknown'))
}

export function canOpenWrite(project) {
  const testCommand = String(project?.testCommand || '').trim()
  const lockfile = String(project?.lockfile || '').trim()
  const packageManager = String(project?.packageManager || '').trim()
  if (!testCommand) return { ok: false, reason: 'missing_test_command' }
  if (!lockfile || !packageManager) return { ok: false, reason: 'missing_dependency' }
  if (project?.setupKnown === false) return { ok: false, reason: 'unknown_setup' }
  return { ok: true, reason: '' }
}

function git(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}

export function checkoutDirty(path) {
  if (!path || !existsSync(path)) return false
  const status = git(path, ['status', '--porcelain'])
  if (status.status !== 0) return true
  return Boolean(String(status.stdout || '').trim())
}

export function checkoutSnapshot(path) {
  if (!path || !existsSync(path)) return ''
  const hash = createHash('sha256')
  const head = git(path, ['rev-parse', 'HEAD'])
  hash.update(String(head.stdout || ''))
  const cached = git(path, ['diff', '--cached', '--binary'])
  hash.update(String(cached.stdout || ''))
  const unstaged = git(path, ['diff', '--binary'])
  hash.update(String(unstaged.stdout || ''))
  const untracked = git(path, ['ls-files', '--others', '--exclude-standard', '-z'])
  hash.update(String(untracked.stdout || ''))
  for (const name of String(untracked.stdout || '').split('\0').filter(Boolean).sort()) {
    const file = join(path, name)
    if (!existsSync(file)) continue
    try {
      hash.update(name)
      hash.update(readFileSync(file))
    } catch {
      hash.update('unreadable')
    }
  }
  return hash.digest('hex')
}

function workspaceMatchesCheckout(project, checkout) {
  const root = originalRoot(project)
  if (!root || !checkout?.path) return false
  const names = new Set()
  const changed = git(checkout.path, ['diff', '--name-only', 'HEAD'])
  for (const name of String(changed.stdout || '').split('\n').filter(Boolean)) names.add(name)
  const untracked = git(checkout.path, ['ls-files', '--others', '--exclude-standard'])
  for (const name of String(untracked.stdout || '').split('\n').filter(Boolean)) names.add(name)
  if (!names.size) return false
  for (const name of names) {
    const checkoutFile = join(checkout.path, name)
    const workspaceFile = join(root, name)
    if (!existsSync(checkoutFile) || !existsSync(workspaceFile)) return false
    try {
      if (readFileSync(checkoutFile).compare(readFileSync(workspaceFile)) !== 0) return false
    } catch {
      return false
    }
  }
  return true
}

function integrationProven(project, checkout) {
  if (!checkout?.integrated || !checkout.integrationEvidence) return false
  if (checkout.integrationEvidence === 'claimed-without-proof') return false
  if (!checkout.patchPreserved || !checkout.checkoutDigest || !checkout.workspaceDigest) return false
  if (checkoutSnapshot(checkout.path) !== checkout.checkoutDigest) return false
  const root = originalRoot(project)
  if (!root || checkoutSnapshot(root) !== checkout.workspaceDigest) return false
  if (!workspaceMatchesCheckout(project, checkout)) return false
  return true
}

function removeHarnessWorktree(root, checkout, { force = false } = {}) {
  const args = force ? ['worktree', 'remove', '--force', checkout.path] : ['worktree', 'remove', checkout.path]
  const removed = git(root, args)
  return removed.status === 0
}

export function measurePathBytes(path) {
  if (!path || !existsSync(path)) return 0
  const info = statSync(path)
  if (info.isFile()) return info.size
  if (!info.isDirectory()) return 0
  let total = 0
  for (const name of readdirSync(path)) {
    total += measurePathBytes(join(path, name))
  }
  return total
}

export function quotaUsage(state) {
  let usedBytes = 0
  const counted = new Set()
  for (const lease of state.leases) {
    if (lease.released) continue
    usedBytes += Number(lease.diskBytes) || 0
    usedBytes += Number(lease.buildOutputBytes) || 0
    usedBytes += Number(lease.retryGrowthBytes) || 0
    counted.add(lease.leaseId)
  }
  for (const checkout of state.checkouts) {
    if (counted.has(checkout.leaseId)) continue
    usedBytes += Number(checkout.diskBytes) || 0
    usedBytes += Number(checkout.buildOutputBytes) || 0
  }
  return usedBytes
}

const DEFAULT_DISK_BUDGET_BYTES = 10 * 1024 * 1024 * 1024

function persistPanel(project, state, limits) {
  const root = originalRoot(project)
  if (!root) return
  const usedBytes = quotaUsage(state)
  const budgetBytes = Number(limits?.diskBudgetBytes)
    || Number(project?.limits?.diskBudgetBytes)
    || DEFAULT_DISK_BUDGET_BYTES
  const snapshot = {
    quota: {
      usedBytes,
      remainingBytes: Math.max(0, budgetBytes - usedBytes),
      budgetBytes,
    },
    fallback: state.fallback,
    checkouts: state.checkouts.map((item) => ({
      leaseId: item.leaseId,
      path: item.path,
      dirty: Boolean(item.dirty || checkoutDirty(item.path)),
      waitingReview: Boolean(item.waitingReview),
      owner: item.owner,
      report: item.report || '',
    })),
    leases: state.leases.map((item) => item.leaseId),
  }
  const dir = join(root, '.nda-harness')
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, 'scheduler.json'), snapshot)
}

export function persistProjectPanel(project, limits) {
  const storeRoot = storeRootOf(project)
  const state = loadState(storeRoot)
  persistPanel(project, state, limits || project?.limits || {})
  return state
}

export function listCheckouts(project) {
  const state = loadState(storeRootOf(project))
  return state.checkouts.map((item) => ({
    ...item,
    dirty: Boolean(item.dirty || checkoutDirty(item.path)),
  }))
}

export function stateRoot(project) {
  return originalRoot(project)
}

export function verifyCheckout(project, checkout, expectation = {}) {
  const path = checkout?.path
  if (!path || !existsSync(path)) return { ok: false, root: path || '', reason: 'checkout_missing' }
  if (expectation.expectFile && !existsSync(join(path, expectation.expectFile))) {
    return { ok: false, root: path, reason: 'missing_file' }
  }
  return { ok: true, root: path, stateRoot: originalRoot(project) }
}

function nextLeaseId() {
  return 'lease-' + randomUUID().slice(0, 8)
}

export function createCheckout(project, reserved, assignment = {}) {
  const storeRoot = storeRootOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const leaseId = reserved?.leaseId
    const existing = state.checkouts.find((item) => item.leaseId === leaseId)
    if (existing?.path && existsSync(existing.path)) {
      existing.dirty = checkoutDirty(existing.path)
      saveState(storeRoot, state)
      persistPanel(project, state, project?.limits || {})
      return existing
    }
    const root = originalRoot(project)
    const path = join(storeRoot, 'checkouts', leaseId)
    mkdirSync(dirname(path), { recursive: true })
    const branch = 'nda-' + String(leaseId).replace(/[^A-Za-z0-9._-]/g, '')
    const added = git(root, ['worktree', 'add', '-b', branch, path, 'HEAD'])
    if (added.status !== 0) {
      throw new Error(added.stderr || added.stdout || 'worktree_add_failed')
    }
    const record = {
      leaseId,
      path,
      branch,
      owner: 'harness',
      root,
      taskId: assignment.taskId || '',
      workItemId: assignment.workItemId || '',
      actor: assignment.actor || '',
      scope: Array.isArray(assignment.scope) ? assignment.scope : [],
      references: 1,
      waitingReview: Boolean(assignment.waitingReview),
      integrated: false,
      dirty: checkoutDirty(path),
      diskBytes: 0,
      buildOutputBytes: 0,
      createdAt: Date.now(),
    }
    state.checkouts.push(record)
    const lease = state.leases.find((item) => item.leaseId === leaseId)
    if (lease) lease.checkoutPath = path
    saveState(storeRoot, state)
    persistPanel(project, state, project?.limits || {})
    mkdirSync(writeOutputDir(project, leaseId), { recursive: true })
    const cache = project?.lockfile ? cacheDirForLockfile(project, project.lockfile) : ''
    if (cache) mkdirSync(cache, { recursive: true })
    return record
  })
}

export function releaseReference(project, leaseId) {
  const storeRoot = storeRootOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const checkout = state.checkouts.find((item) => item.leaseId === leaseId)
    if (checkout) checkout.references = Math.max(0, Number(checkout.references || 0) - 1)
    const lease = state.leases.find((item) => item.leaseId === leaseId)
    if (lease) lease.references = Math.max(0, Number(lease.references || 0) - 1)
    saveState(storeRoot, state)
    persistPanel(project, state, project?.limits || {})
    return checkout || null
  })
}

export function markIntegrated(project, leaseId, evidence = {}) {
  const storeRoot = storeRootOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const checkout = state.checkouts.find((item) => item.leaseId === leaseId)
    if (checkout) {
      checkout.integrated = Boolean(evidence?.evidence)
      checkout.integrationEvidence = evidence?.evidence || ''
      checkout.patchPreserved = Boolean(evidence?.patchPreserved)
      checkout.checkoutDigest = evidence?.checkoutDigest || ''
      checkout.workspaceDigest = evidence?.workspaceDigest || ''
      checkout.report = ''
    }
    saveState(storeRoot, state)
    persistPanel(project, state, project?.limits || {})
    return checkout || null
  })
}

function removeCleanWorktree(root, checkout) {
  return removeHarnessWorktree(root, checkout, { force: false })
}

export function cleanupCheckout(project, leaseId, options = {}) {
  const storeRoot = storeRootOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const checkout = state.checkouts.find((item) => item.leaseId === leaseId)
    if (!checkout) {
      return { removed: false, kept: true, reason: 'unowned_or_unknown' }
    }
    const dirty = checkoutDirty(checkout.path)
    checkout.dirty = dirty
    if (options.force) {
      saveState(storeRoot, state)
      return { removed: false, kept: true, reason: 'force_remove_refused' }
    }
    const proven = dirty && integrationProven(project, checkout)
    if (dirty && !proven) {
      checkout.report = 'dirty_checkout_kept'
      saveState(storeRoot, state)
      persistPanel(project, state, project?.limits || {})
      return { removed: false, kept: true, reason: 'remaining_diff', report: 'dirty_checkout_kept' }
    }
    if (checkout.owner !== 'harness') {
      return { removed: false, kept: true, reason: 'unowned' }
    }
    if (Number(checkout.references || 0) > 0) {
      return { removed: false, kept: true, reason: 'still_referenced' }
    }
    if (!checkout.integrated || !checkout.integrationEvidence) {
      return { removed: false, kept: true, reason: 'missing_integration_evidence' }
    }
    const root = originalRoot(project)
    if (!removeHarnessWorktree(root, checkout, { force: dirty })) {
      return { removed: false, kept: true, reason: 'remove_failed' }
    }
    state.checkouts = state.checkouts.filter((item) => item.leaseId !== leaseId)
    state.leases = state.leases.filter((item) => item.leaseId !== leaseId)
    delete state.retries[leaseId]
    saveState(storeRoot, state)
    persistPanel(project, state, project?.limits || {})
    return { removed: true, kept: false, reason: 'cleaned' }
  })
}

export function recordRetryDisk(project, leaseId) {
  const storeRoot = storeRootOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const checkout = state.checkouts.find((item) => item.leaseId === leaseId)
    const path = checkout?.path
    const bytes = measurePathBytes(path) + measurePathBytes(writeOutputDir(project, leaseId))
    const previous = state.retries[leaseId] || { retry: 0, bytes: 0 }
    const next = {
      retry: Number(previous.retry || 0) + 1,
      bytes,
      growthBytes: Math.max(0, bytes - Number(previous.bytes || 0)),
    }
    if (previous.retry === 0 && previous.bytes === 0) {
      next.retry = 1
      next.growthBytes = 0
    }
    state.retries[leaseId] = next
    const lease = state.leases.find((item) => item.leaseId === leaseId)
    if (lease) lease.retryGrowthBytes = (Number(lease.retryGrowthBytes) || 0) + next.growthBytes
    if (checkout) checkout.buildOutputBytes = Math.max(Number(checkout.buildOutputBytes) || 0, next.growthBytes)
    saveState(storeRoot, state)
    persistPanel(project, state, project?.limits || {})
    return next
  })
}

export function reconcile(project, options = {}) {
  const storeRoot = storeRootOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const removed = []
    const kept = []
    for (const checkout of [...state.checkouts]) {
      if (options.taskId && checkout.taskId && checkout.taskId !== options.taskId) {
        kept.push(checkout.path)
        continue
      }
      checkout.dirty = checkoutDirty(checkout.path)
      if (!existsSync(checkout.path)) {
        kept.push(checkout.path)
        continue
      }
      if (checkout.dirty || checkout.owner !== 'harness' || Number(checkout.references || 0) > 0
          || !checkout.integrated) {
        kept.push(checkout.path)
        continue
      }
      const result = (() => {
        const root = originalRoot(project)
        if (checkoutDirty(checkout.path)) return false
        return removeCleanWorktree(root, checkout)
      })()
      if (result) {
        removed.push(checkout.path)
        state.checkouts = state.checkouts.filter((item) => item.leaseId !== checkout.leaseId)
        state.leases = state.leases.filter((item) => item.leaseId !== checkout.leaseId)
        delete state.retries[checkout.leaseId]
      } else {
        kept.push(checkout.path)
      }
    }
    state.lastReconcile = { phase: options.phase || 'reconcile', at: Date.now(), taskId: options.taskId || '' }
    saveState(storeRoot, state)
    persistPanel(project, state, project?.limits || {})
    return { phase: options.phase || 'reconcile', removed, kept, checkouts: state.checkouts }
  })
}

export function allocateLeaseId() {
  return nextLeaseId()
}

export function apply(ctx) {
  const storeRoot = defaultStoreRoot()
  try {
    mkdirSync(storeRoot, { recursive: true })
    const state = loadState(storeRoot)
    const roots = [...new Set([
      ...state.checkouts.map((item) => item.root),
      ...state.leases.map((item) => item.root),
    ].filter(Boolean))]
    if (!roots.length) {
      reconcile({ storeRoot }, { phase: 'startup' })
    } else {
      for (const root of roots) reconcile({ root, storeRoot }, { phase: 'startup' })
    }
  } catch {
    /* startup reconcile stays best-effort and never force-removes */
  }
  void ctx
}

export { reserve } from './scheduler.js'
