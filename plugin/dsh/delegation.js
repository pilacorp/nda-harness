import { handoffRole as mapHandoffRole } from './roles.js'
/**
 * Durable local assignment dispatch.
 *
 * One spawn point, local spawn only. Parallel write stays locked.
 * A missing child after crash is blocked and is not spawned again.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRESET_COMBO, VALID_PRESETS } from './decision.js'
import { reserve } from './scheduler.js'

export const name = 'nda-harness-delegation'
export const inject = ['tools']
export const SPAWN_TOOLS = Object.freeze(['subagent', 'subagent_fork'])
export const LOCAL_SPAWN_PROVIDER = 'spawn'

import { PRODUCTION } from './production.js'
export { PRODUCTION }

const RUNTIME = fileURLToPath(new URL('./runtime', import.meta.url))
const SOURCE_RUNTIME = fileURLToPath(new URL('../../scripts', import.meta.url))
const WRITE_ROLES = new Set(['implementer', 'developer'])
const REVIEW_ROLES = new Set(['spec-reviewer', 'implementation-reviewer', 'code-reviewer', 'reviewer'])
const READ_ROLES = new Set(['explorer', 'architect', 'researcher'])
const SPECIALIST_ACTIONS = {
  'spec-author': new Set(['submit_spec']),
  implementer: new Set(['submit_plan', 'submit_implementation', 'record_verification', 'complete']),
  'implementation-reviewer': new Set(['review_implementation']),
  'spec-reviewer': new Set(['review_spec']),
  reviewer: new Set(['review_spec', 'review_implementation']),
}

let localSpawnCount = 0
const liveWriters = new Map()

function liveWriterKey(root, childId) {
  return `${root || ''}::${childId || ''}`
}

function rememberLiveWriter(root, spawned) {
  if (!spawned?.childId) return null
  const key = liveWriterKey(root, spawned.childId)
  const entry = liveWriters.get(key) || { childId: spawned.childId, runId: spawned.runId, settled: false }
  if (spawned.runId) entry.runId = spawned.runId
  if (spawned.result && typeof spawned.result.then === 'function') {
    entry.result = spawned.result
    entry.settled = false
    entry.value = undefined
    entry.error = undefined
    entry.outcome = undefined
  }
  liveWriters.set(key, entry)
  return entry
}

function liveWriter(root, childId) {
  return childId ? liveWriters.get(liveWriterKey(root, childId)) || null : null
}

function pythonPath() {
  return existsSync(join(RUNTIME, 'nda_harness', 'task_state.py')) ? RUNTIME : SOURCE_RUNTIME
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

function runsPath(root, taskId) {
  return join(root, '.nda-harness', 'tasks', taskId, 'assignment-runs.json')
}

export function spawnCount() {
  return localSpawnCount
}

export function normalizeRole(role) {
  return mapHandoffRole(role)
}

export function handoffRole(role) {
  return mapHandoffRole(role)
}

export function stateRole(role) {
  const normalized = normalizeRole(role)
  if (normalized === 'spec-reviewer' || normalized === 'implementation-reviewer') return 'reviewer'
  return normalized
}

export function canSubmit(role, action) {
  if (READ_ROLES.has(role)) return false
  const normalized = normalizeRole(role)
  const allowed = SPECIALIST_ACTIONS[normalized] || SPECIALIST_ACTIONS[stateRole(role)]
  return Boolean(allowed && allowed.has(action))
}

export function resolvePreset(preset) {
  const id = VALID_PRESETS.includes(preset) ? preset : ''
  if (!id) return { preset: '', role: '', combo: '', reason: 'unknown_preset' }
  return {
    preset: id,
    role: normalizeRole(id),
    combo: PRESET_COMBO[id],
  }
}

export function presetForRole(role) {
  if (role === 'implementer' || role === 'developer') return 'developer'
  if (role === 'implementation-reviewer' || role === 'code-reviewer') return 'code-reviewer'
  if (VALID_PRESETS.includes(role)) return role
  return ''
}

export function denyModelSpawn(tool) {
  if (SPAWN_TOOLS.includes(tool)) return 'dispatch_required'
  return undefined
}

function localSubagents(ctx) {
  try {
    return ctx?.get?.('subagents') || ctx?.subagents || null
  } catch {
    return null
  }
}

function activationSpawn(activation, fallbackChildId) {
  return {
    childId: activation?.childId || activation?.id || fallbackChildId,
    runId: activation?.runId || activation?.messageId || activation?.childId || fallbackChildId,
    result: activation?.result,
  }
}

async function startLocalChild(subagents, exec, prompt, request) {
  const spec = {
    provider: LOCAL_SPAWN_PROVIDER,
    label: `${request.taskId}:${request.assignmentId}`,
    prompt: [{ type: 'text', text: String(prompt || '') }],
    parent: exec?.agent,
    signal: exec?.signal || new AbortController().signal,
    delivery: 'parent',
    agentPreset: 'nda-harness',
    cwd: exec?.host?.cwd || exec?.agent?.session?.header?.cwd,
  }
  const activation = await subagents.startActivation(spec)
  const spawned = activationSpawn(activation)
  rememberLiveWriter(exec?.host?.cwd || exec?.agent?.session?.header?.cwd, spawned)
  return spawned
}

export function liveLocalSpawn(ctx, exec, prompt) {
  const subagents = localSubagents(ctx)
  if (!subagents || typeof subagents.startActivation !== 'function') return null
  return async (request) => startLocalChild(subagents, exec, prompt, request)
}

async function compactExistingChild(ctx, exec, childId) {
  const compaction = ctx?.get?.('compaction')
  const agents = ctx?.get?.('agents')
  if (!childId || typeof compaction?.compactNow !== 'function' || typeof agents?.resume !== 'function') return
  const signal = exec?.signal || new AbortController().signal
  const handle = await agents.resume({ resumeSessionId: childId, signal })
  await compaction.compactNow(handle?.agent, signal)
}

export function liveLocalContinue(ctx, exec, prompt) {
  const subagents = localSubagents(ctx)
  if (!subagents || typeof subagents.sendMessage !== 'function') return null
  return async (childId) => {
    if (!childId) return null
    try {
      await compactExistingChild(ctx, exec, childId)
    } catch {
      /* an uncompactable child still receives the follow-up */
    }
    const sender = exec?.agent
    const signal = exec?.signal || new AbortController().signal
    const messageId = await subagents.sendMessage(
      sender,
      childId,
      [{ type: 'text', text: String(prompt || '') }],
      { signal },
    )
    const rootAgent = typeof subagents.rootOf === 'function' && sender
      ? subagents.rootOf(sender)
      : sender
    const result = typeof subagents.waitForTreeWork === 'function' && rootAgent
      ? Promise.resolve(subagents.waitForTreeWork(rootAgent)).then(() => ({ status: 'completed' }))
      : undefined
    const spawned = {
      childId,
      runId: messageId || childId,
      result,
    }
    rememberLiveWriter(exec?.host?.cwd || exec?.agent?.session?.header?.cwd, spawned)
    return spawned
  }
}

function loadRecords(root, taskId, snapshot) {
  if (Array.isArray(snapshot?.records)) return snapshot.records.map(item => ({ ...item }))
  if (root && taskId) {
    const doc = readJson(runsPath(root, taskId))
    if (Array.isArray(doc?.records)) return doc.records.map(item => ({ ...item }))
  }
  return []
}

function saveRecords(root, taskId, records) {
  if (!root || !taskId) return
  const dir = join(root, '.nda-harness', 'tasks', taskId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(runsPath(root, taskId), JSON.stringify({ records }, null, 2) + '\n')
}

function currentRevision(root, taskId) {
  const state = readJson(join(root, '.nda-harness', 'tasks', taskId, 'state.json'))
  return Number.isInteger(state?.revision) ? state.revision : 0
}

function persistActor(root, taskId) {
  const state = readJson(join(root, '.nda-harness', 'tasks', taskId, 'state.json'))
  return state?.orchestrator || 'root'
}

function persistViaRuntime(root, taskId, action, assignment) {
  const revision = currentRevision(root, taskId)
  const request = {
    action,
    actor: persistActor(root, taskId),
    expected_revision: revision,
    assignment,
  }
  const result = spawnSync('python3', [
    '-m', 'nda_harness.task_state', 'advance', '--project', root, '--task-id', taskId, '--request', '-',
  ], {
    cwd: root,
    encoding: 'utf8',
    input: JSON.stringify(request),
    env: { ...process.env, PYTHONPATH: pythonPath(), PYTHONDONTWRITEBYTECODE: '1' },
  })
  try {
    return JSON.parse(result.stdout || '{}')
  } catch {
    return { status: 'blocked', reason: 'assignment_persist_failed' }
  }
}

export function persistAssignment(root, taskId, assignment) {
  const record = {
    ...assignment,
    role: normalizeRole(assignment.role || assignment.preset),
  }
  return persistViaRuntime(root, taskId, 'record_assignment', record)
}

function persistOrBlock(root, taskId, assignment, records, persist) {
  if (persist && root) {
    const persisted = persistAssignment(root, taskId, assignment)
    if (persisted.status !== 'ok') {
      return blocked(persisted.reason || 'assignment_persist_failed', records)
    }
    return null
  }
  saveRecords(root, taskId, records)
  return null
}

export function nextHandoffAssignmentId(root, taskId, role, requested) {
  if (requested) return requested
  const normalized = normalizeRole(role)
  if (REVIEW_ROLES.has(normalized) || REVIEW_ROLES.has(role)) {
    const records = loadRecords(root, taskId, {})
    const rounds = records.filter((item) => {
      const itemRole = normalizeRole(item.role || item.preset)
      if (normalized === 'implementation-reviewer') {
        return itemRole === 'implementation-reviewer' || itemRole === 'reviewer' || item.preset === 'code-reviewer'
      }
      if (normalized === 'spec-reviewer') {
        return itemRole === 'spec-reviewer' || item.preset === 'spec-reviewer'
      }
      return itemRole === normalized || item.preset === role
    }).length
    return `${taskId}-${normalized}-${rounds + 1}`
  }
  return `${taskId}-${normalized}`
}

function writerOutcome(result, error) {
  if (error) return { status: 'blocked', cancelled: false }
  const reason = result?.stopReason || result?.status || 'completed'
  if (reason === 'aborted' || reason === 'cancelled') return { status: 'cancelled', cancelled: true }
  if (reason === 'error' || reason === 'refusal' || reason === 'max-tokens' || reason === 'blocked') {
    return { status: 'blocked', cancelled: false }
  }
  return { status: 'completed', cancelled: false }
}

function persistWriterRecord(root, taskId, record, persist) {
  if (persist && root) {
    persistAssignment(root, taskId, record)
    return
  }
  const records = loadRecords(root, taskId, {})
  const index = records.findIndex(item => item.assignmentId === record.assignmentId
    && Number(item.attempt) === Number(record.attempt || 1))
  if (index >= 0) records[index] = { ...records[index], ...record }
  else records.push(record)
  saveRecords(root, taskId, records)
}

function releaseWriter(root, assignment, persist, spawned, outcome) {
  const childId = spawned?.childId || assignment.childId
  const runId = spawned?.runId || assignment.runId
  const next = {
    ...assignment,
    status: outcome.status,
    cancelled: outcome.cancelled,
    childId,
    runId,
  }
  persistWriterRecord(root, assignment.taskId, next, persist)
  if (!root || !childId) return
  const tasksDir = join(root, '.nda-harness', 'tasks')
  if (!existsSync(tasksDir)) return
  for (const taskId of readdirSync(tasksDir)) {
    const records = loadRecords(root, taskId, {})
    for (const record of records) {
      if (record.childId !== childId) continue
      if (record.cancelled || record.status === 'cancelled' || record.status === 'blocked' || record.status === 'completed') continue
      if (record.status !== 'running' && record.status !== 'pending') continue
      persistWriterRecord(root, taskId, {
        ...record,
        status: outcome.status,
        cancelled: outcome.cancelled,
        childId,
        runId: record.runId || runId,
      }, persist)
    }
  }
}

function watchChildResult(root, assignment, persist, spawned) {
  const live = rememberLiveWriter(root, spawned) || liveWriter(root, spawned?.childId || assignment.childId)
  const watchedRun = spawned?.runId || live?.runId
  const result = spawned?.result || live?.result
  const stale = () => {
    const current = liveWriter(root, spawned?.childId || assignment.childId)
    return Boolean(watchedRun && current?.runId && current.runId !== watchedRun)
  }
  if (live?.settled) {
    if (stale()) return
    releaseWriter(root, assignment, persist, spawned || live, live.outcome || writerOutcome(live.value, live.error))
    return
  }
  if (!result || typeof result.then !== 'function') return
  result.then(
    (value) => {
      if (stale()) return
      if (live) {
        live.settled = true
        live.value = value
        live.outcome = writerOutcome(value)
      }
      releaseWriter(root, assignment, persist, spawned || live, writerOutcome(value))
    },
    (error) => {
      if (stale()) return
      if (live) {
        live.settled = true
        live.error = error
        live.outcome = writerOutcome(null, error)
      }
      releaseWriter(root, assignment, persist, spawned || live, writerOutcome(null, error))
    },
  )
}

function writerBusy(root, assignment) {
  if (!root) return false
  const tasksDir = join(root, '.nda-harness', 'tasks')
  if (!existsSync(tasksDir)) return false
  for (const taskId of readdirSync(tasksDir)) {
    const records = loadRecords(root, taskId, {})
    for (const record of records) {
      const role = normalizeRole(record.role || record.preset)
      if (!WRITE_ROLES.has(role) && record.preset !== 'developer') continue
      if (record.cancelled || record.status === 'cancelled' || record.status === 'blocked' || record.status === 'completed') continue
      if (record.status !== 'running' && record.status !== 'pending') continue
      if (taskId === assignment.taskId
          && record.assignmentId === assignment.assignmentId
          && Number(record.attempt) === Number(assignment.attempt || 1)) {
        continue
      }
      if (assignment.revise && taskId === assignment.taskId
          && normalizeRole(record.role || record.preset) === 'implementer') {
        continue
      }
      return true
    }
  }
  return false
}

function findRecord(records, assignment) {
  return records.find(item => item.taskId === assignment.taskId
    && item.assignmentId === assignment.assignmentId
    && Number(item.attempt) === Number(assignment.attempt))
}

function durableRoleActor(root, taskId, role) {
  if (!root || !taskId) return ''
  const state = readJson(join(root, '.nda-harness', 'tasks', taskId, 'state.json'))
  if (!state) return ''
  if (role === 'spec-author') return state.spec_author || ''
  if (role === 'implementer') return state.implementer || ''
  return ''
}

function reusableChild(records, assignment, root) {
  const role = normalizeRole(assignment.role || assignment.preset)
  if (REVIEW_ROLES.has(role) || REVIEW_ROLES.has(assignment.preset)) return null
  const matches = records.filter(item => item.taskId === assignment.taskId
    && normalizeRole(item.role || item.preset) === role
    && item.childId
    && item.status !== 'cancelled'
    && item.status !== 'blocked')
  const durable = durableRoleActor(root || assignment.root, assignment.taskId, role)
  if (durable) {
    return matches.find(item => item.childId === durable)
      || { childId: durable, status: 'completed', role, taskId: assignment.taskId }
  }
  return matches[0] || null
}

function blocked(reason, records) {
  return { status: 'blocked', reason, records: records || [] }
}

function readProjectConfig(root) {
  try {
    const path = join(root, '.nda-harness', 'config.json')
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  } catch {
    return {}
  }
}

function detectLockfile(root) {
  const candidates = [
    ['package-lock.json', 'npm'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
  ]
  for (const [name, manager] of candidates) {
    const path = join(root, name)
    if (existsSync(path)) return { lockfile: path, packageManager: manager }
  }
  return { lockfile: '', packageManager: '' }
}

function reservationInputs(assignment, snapshot, role) {
  const root = assignment.root || snapshot.root || ''
  const storeRoot = assignment.storeRoot || snapshot.storeRoot || ''
  if (!root && !storeRoot) return null
  const config = root ? readProjectConfig(root) : {}
  const detected = root ? detectLockfile(root) : { lockfile: '', packageManager: '' }
  const setupKnown = snapshot.setupKnown ?? assignment.setupKnown
    ?? Boolean(config.test_command && detected.lockfile)
  const write = assignment.write ?? WRITE_ROLES.has(role)
  const project = {
    root,
    storeRoot: storeRoot || undefined,
    sessionId: assignment.sessionId || snapshot.sessionId || '',
    testCommand: snapshot.testCommand || assignment.testCommand || config.test_command || '',
    lockfile: snapshot.lockfile || assignment.lockfile || detected.lockfile,
    packageManager: snapshot.packageManager || assignment.packageManager || detected.packageManager,
    setupKnown,
    isolationProven: false,
    limits: snapshot.limits || assignment.limits,
  }
  const estimate = snapshot.estimate || assignment.estimate || {}
  return {
    project,
    assignment: {
      ...assignment,
      role,
      write,
      actor: assignment.actor || assignment.childId || role,
      workItemId: assignment.workItemId || assignment.assignmentId,
      independent: assignment.independent !== false,
    },
    estimate: {
      ...estimate,
      setupKnown: estimate.setupKnown ?? setupKnown,
    },
  }
}

function reserveAssignment(assignment, snapshot, role) {
  const inputs = reservationInputs(assignment, snapshot, role)
  if (!inputs) return null
  return reserve(inputs.project, inputs.assignment, inputs.estimate)
}

export async function reconcile(assignment, snapshot = {}) {
  const root = assignment.root || snapshot.root
  const records = loadRecords(root, assignment.taskId, snapshot)
  const record = findRecord(records, assignment)
  if (!record) return blocked('assignment_not_found', records)
  const finder = snapshot.findChild
  const found = typeof finder === 'function'
    ? await finder(record.childId)
    : (record.childId ? { childId: record.childId, runId: record.runId } : null)
  if (!found || !found.childId) {
    record.status = 'blocked'
    record.blocker = 'child_missing_after_crash'
    if (snapshot.persist && root) {
      persistViaRuntime(root, assignment.taskId, 'reconcile_assignment', {
        assignmentId: assignment.assignmentId,
        taskId: assignment.taskId,
        attempt: assignment.attempt,
        foundChild: false,
      })
    } else {
      saveRecords(root, assignment.taskId, records)
    }
    return { status: 'blocked', reason: 'child_missing_after_crash', records, assignment: record }
  }
  record.childId = found.childId
  record.runId = found.runId || record.runId
  record.status = record.status === 'pending' ? 'running' : record.status
  if (snapshot.persist && root) {
    persistViaRuntime(root, assignment.taskId, 'reconcile_assignment', {
      assignmentId: assignment.assignmentId,
      taskId: assignment.taskId,
      attempt: assignment.attempt,
      foundChild: true,
      childId: record.childId,
      runId: record.runId,
    })
  } else {
    saveRecords(root, assignment.taskId, records)
  }
  return {
    status: 'ok',
    childId: record.childId,
    runId: record.runId,
    records,
    assignment: record,
  }
}

export async function dispatch(assignment, snapshot = {}) {
  const records = loadRecords(assignment.root || snapshot.root, assignment.taskId, snapshot)
  if (snapshot.spawnBackend && snapshot.spawnBackend !== 'local') {
    return blocked('external_backend_unsupported', records)
  }
  if (assignment.spawn && assignment.spawn !== 'subagent' && assignment.spawn !== 'local') {
    return blocked('alternate_spawn_blocked', records)
  }
  if (assignment.sessionId && snapshot.sessionId && assignment.sessionId !== snapshot.sessionId) {
    return blocked('session_mismatch', records)
  }
  if (Number.isInteger(assignment.revision) && Number.isInteger(snapshot.revision)
      && assignment.revision !== snapshot.revision) {
    return blocked('stale_revision', records)
  }

  const resolved = resolvePreset(assignment.preset || assignment.role)
  if (!resolved.preset) return blocked('unknown_preset', records)
  const role = normalizeRole(assignment.role || resolved.role)
  const root = assignment.root || snapshot.root

  const existing = findRecord(records, assignment)
  if (existing?.status === 'blocked' || (existing?.status === 'pending' && !existing.childId && snapshot.findChild)) {
    return blocked('child_missing_after_crash', records)
  }
  if (existing?.status === 'pending' && !existing.childId && !assignment.revise) {
    const recovered = await reconcile(assignment, { ...snapshot, records })
    if (recovered.status !== 'ok') return recovered
  }
  if (existing?.childId && existing.status !== 'cancelled'
      && (existing.status === 'running' || existing.status === 'pending')) {
    let reservation = null
    try {
      reservation = reserveAssignment(assignment, snapshot, role)
    } catch (error) {
      return blocked(String(error?.message || error || 'reserve_failed'), records)
    }
    return {
      status: 'ok',
      childId: existing.childId,
      runId: existing.runId,
      reused: true,
      records,
      assignment: existing,
      reservation,
    }
  }

  const prior = reusableChild(records, { ...assignment, role }, root)
  if (prior?.childId && (assignment.revise || existing?.status === 'completed' || prior.status === 'completed' || prior.status === 'running')) {
    if (typeof snapshot.send !== 'function') return blocked('revise_continue_unavailable', records)
    let continued
    try {
      continued = await snapshot.send(prior.childId, { ...assignment, role, prompt: assignment.prompt })
    } catch (error) {
      return blocked(String(error?.message || error || 'revise_continue_failed'), records)
    }
    if (!continued?.childId) return blocked('revise_continue_failed', records)
    const next = {
      ...assignment,
      role,
      preset: resolved.preset,
      status: 'running',
      childId: continued.childId,
      runId: continued.runId || prior.runId,
    }
    const index = records.findIndex(item => item.assignmentId === assignment.assignmentId && Number(item.attempt) === Number(assignment.attempt || 1))
    if (index >= 0) records[index] = { ...records[index], ...next }
    else records.push(next)
    const persistFailed = persistOrBlock(root, assignment.taskId, next, records, snapshot.persist)
    if (persistFailed) return persistFailed
    watchChildResult(root, next, snapshot.persist, continued)
    return { status: 'ok', childId: next.childId, runId: next.runId, reused: true, records, assignment: next }
  }

  let reservation = null
  try {
    reservation = reserveAssignment(assignment, snapshot, role)
  } catch (error) {
    return blocked(String(error?.message || error || 'reserve_failed'), records)
  }

  const writer = WRITE_ROLES.has(role) || WRITE_ROLES.has(resolved.preset)
  if (writer && PRODUCTION.parallelWrite !== true && (assignment.parallel === true || Number(snapshot.activeWriters || 0) > 0 || writerBusy(root, assignment))) {
    return { ...blocked('parallel_write_locked', records), reservation }
  }
  if (!writer && assignment.parallel === true && PRODUCTION.parallelReadOnly !== true) {
    return { ...blocked('parallel_read_locked', records), reservation }
  }
  if (!writer && assignment.parallel === true && reservation && reservation.mode !== 'parallel') {
    return { ...blocked(reservation.reason || 'parallel_read_locked', records), reservation }
  }

  const pending = {
    taskId: assignment.taskId,
    assignmentId: assignment.assignmentId,
    attempt: assignment.attempt || 1,
    revision: assignment.revision,
    sessionId: assignment.sessionId,
    role,
    preset: resolved.preset,
    status: 'pending',
    dependencies: assignment.dependencies || [],
    retry: assignment.retry || 0,
    cancelled: false,
  }
  records.push(pending)
  const pendingFailed = persistOrBlock(root, assignment.taskId, pending, records, snapshot.persist)
  if (pendingFailed) return pendingFailed

  if (typeof snapshot.spawn !== 'function') return blocked('spawn_unavailable', records)
  localSpawnCount += 1
  const spawned = await snapshot.spawn({
    preset: resolved.preset,
    combo: resolved.combo,
    role,
    taskId: assignment.taskId,
    assignmentId: assignment.assignmentId,
    attempt: pending.attempt,
  })
  if (!spawned?.childId) return blocked('spawn_unavailable', records)
  pending.childId = spawned.childId
  pending.runId = spawned.runId
  pending.status = 'running'
  const runningFailed = persistOrBlock(root, assignment.taskId, pending, records, snapshot.persist)
  if (runningFailed) return runningFailed
  watchChildResult(root, pending, snapshot.persist, spawned)
  return {
    status: 'ok',
    childId: pending.childId,
    runId: pending.runId,
    reused: false,
    records,
    assignment: pending,
    reservation,
  }
}

export function apply(ctx) {
  const tools = ctx?.get?.('tools')
  if (tools && typeof tools.guard === 'function') {
    ctx.effect?.(() => tools.guard((exec) => denyModelSpawn(exec?.name || exec?.tool)), 'nda-harness: dispatch spawn guard')
  }
}
