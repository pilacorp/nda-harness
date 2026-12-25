import { handoffRole } from './roles.js'
/**
 * Prompt layers and compaction recovery.
 *
 * Static core and role instructions stay stable. Dynamic context is rebuilt
 * from Git and durable task state. Reviewer prompts never include another
 * role's conversation. Production L1, Decision, Direct MCP, and parallel
 * write stay disabled.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { handoffPrompt } from './workflow.js'

export const name = 'nda-harness-context'
export const inject = []

import { PRODUCTION } from './production.js'
export { PRODUCTION }

const CORE = [
  'NDA Harness SDD is installed.',
  'Resolve strict or autonomous governance from the committed local target baseline.',
  'Production L1, Decision, Direct MCP, arbitrary shell, and parallel write stay disabled.',
  'Use isolated specialist roles. Do not approve another role\'s work.',
  'Never use hidden conversation history.',
].join('\n')

const ROLE_INSTRUCTIONS = Object.freeze({
  orchestrator: 'You are the orchestrator. Classify without Decision. Delegate specialist work through Host dispatch.',
  'spec-author': 'You are the isolated spec author. Write the smallest sufficient human-readable contract. Do not implement or approve your own spec.',
  'spec-reviewer': 'You are a fresh independent spec reviewer. Review the intent and proposed specification only. Do not edit the spec.',
  implementer: 'You are the isolated implementer. The reviewed specification is your primary contract. Use TDD. Do not seek exploratory conversation.',
  developer: 'You are the isolated implementer. The reviewed specification is your primary contract. Use TDD. Do not seek exploratory conversation.',
  'implementation-reviewer': 'You are a fresh independent implementation reviewer. Review the exact snapshot against the reviewed spec. Do not edit the implementation.',
  'code-reviewer': 'You are a fresh independent implementation reviewer. Review the exact snapshot against the reviewed spec. Do not edit the implementation.',
  explorer: 'Read-only assignment. Inspect the repository and return findings. Do not edit files.',
  architect: 'Read-only assignment. Inspect the repository and return findings. Do not edit files.',
  researcher: 'Read-only assignment. Inspect the repository and return findings. Do not edit files.',
})

const REVIEW_ROLES = new Set([
  'spec-reviewer', 'implementation-reviewer', 'code-reviewer', 'reviewer',
])

const REQUIRED_BY_PHASE = Object.freeze({
  intake: ['sdd-workflow'],
  understand: ['sdd-workflow'],
  spec_drafting: ['sdd-workflow', 'sdd-spec-author'],
  specification: ['sdd-workflow', 'sdd-spec-author'],
  spec_review: ['sdd-workflow', 'sdd-reviewer'],
  planning: ['sdd-workflow', 'sdd-implementer'],
  implementing: ['sdd-workflow', 'sdd-implementer'],
  implementation: ['sdd-workflow', 'sdd-implementer'],
  implementation_review: ['sdd-workflow', 'sdd-reviewer'],
  review: ['sdd-workflow', 'sdd-reviewer'],
  verifying: ['sdd-workflow', 'sdd-implementer'],
  completed: ['sdd-workflow'],
})

const checkpoints = new Map()
const restoredBySession = new Map()
const sessionBindings = new Map()

function normalizeRole(role) {
  return handoffRole(role) || String(role || '')
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

function liveGitHead(root) {
  if (!root) return ''
  const result = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  return result.status === 0 ? String(result.stdout || '').trim() : ''
}

function liveState(root, taskId) {
  if (!root || !taskId) return null
  return readJson(join(root, '.nda-harness', 'tasks', taskId, 'state.json'))
}

function lockedSkills(snapshot) {
  const lock = snapshot?.skillLock || snapshot?.skill_lock || {}
  const skills = lock.skills && typeof lock.skills === 'object' ? lock.skills : lock
  return skills && typeof skills === 'object' ? skills : {}
}

function skillLockLines(snapshot) {
  const skills = lockedSkills(snapshot)
  return Object.keys(skills).sort().map(id => {
    const entry = skills[id] || {}
    return `Locked skill ${id}: revision ${entry.revision || ''} digest ${entry.digest || ''} source ${entry.source || ''}`
  })
}

export function requiredSkills(phase) {
  return [...(REQUIRED_BY_PHASE[String(phase || '')] || ['sdd-workflow'])]
}

export function lastCheckpoint(sessionId) {
  return checkpoints.get(String(sessionId || 'default')) || null
}

export function lastRestored(sessionId) {
  return restoredBySession.get(String(sessionId || 'default')) || null
}

function workspaceOf(session) {
  const cwd = session?.header?.cwd || session?.cwd || ''
  return typeof cwd === 'string' && cwd ? resolvePath(cwd) : ''
}

function hasTaskState(root, taskId) {
  return Boolean(root && taskId && existsSync(join(root, '.nda-harness', 'tasks', taskId, 'state.json')))
}

function nestedTaskRoot(root, taskId = '') {
  if (!root) return ''
  if (hasTaskState(root, taskId)) return root
  let children
  try {
    children = readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => join(root, entry.name))
      .filter(child => taskId ? hasTaskState(child, taskId) : existsSync(join(child, '.nda-harness')))
  } catch {
    return root
  }
  return children.length === 1 ? children[0] : root
}

function sessionTaskId(root, sessionId) {
  const bound = readJson(join(root, '.nda-harness', 'session-tasks.json'))
  if (bound && sessionId && typeof bound[sessionId] === 'string') return bound[sessionId]
  const tasksDir = join(root, '.nda-harness', 'tasks')
  if (!existsSync(tasksDir)) return ''
  const open = []
  try {
    for (const name of readdirSync(tasksDir)) {
      const state = readJson(join(tasksDir, name, 'state.json'))
      if (state && state.stage !== 'completed') open.push(state.task_id || name)
    }
  } catch {
    return ''
  }
  return open.length === 1 ? open[0] : ''
}

function resolveSessionTask(session) {
  const cwd = workspaceOf(session)
  const sessionId = String(session?.id || '')
  if (!cwd || !sessionId) return { root: '', taskId: '' }
  let taskId = sessionTaskId(cwd, sessionId)
  let root = nestedTaskRoot(cwd, taskId)
  if (!taskId) {
    root = nestedTaskRoot(cwd)
    taskId = sessionTaskId(root, sessionId)
  }
  if (taskId && !hasTaskState(root, taskId)) root = nestedTaskRoot(cwd, taskId)
  return { root, taskId }
}

function checkpointSession(session) {
  const sessionId = String(session?.id || '')
  const { root, taskId } = resolveSessionTask(session)
  if (!sessionId || !root || !taskId) return null
  const snapshot = snapshotFromProject(root, taskId)
  const checkpoint = {
    ...checkpointOnCompactionStart(snapshot),
    sessionId,
    root,
    role: 'orchestrator',
  }
  checkpoints.set(sessionId, checkpoint)
  sessionBindings.set(sessionId, { root, taskId, role: 'orchestrator' })
  return checkpoint
}

function refreshLiveDynamic(sessionId) {
  const binding = sessionBindings.get(String(sessionId || ''))
  if (!binding?.root || !binding?.taskId) return null
  const snapshot = snapshotFromProject(binding.root, binding.taskId)
  const rebuilt = buildContext(binding.role || 'orchestrator', snapshot)
  const restored = {
    ...rebuilt,
    status: 'ok',
    checked: { git: true, state: true },
  }
  restoredBySession.set(String(sessionId), restored)
  return restored
}

function restoreLiveSession(sessionId, agent) {
  const checkpoint = checkpoints.get(String(sessionId || ''))
  if (!checkpoint) return null
  const root = checkpoint.root || workspaceOf(agent?.session)
  const liveHead = liveGitHead(root)
  const state = liveState(root, checkpoint.taskId)
  const liveRevision = Number.isInteger(state?.revision) ? state.revision : null
  const gitOk = Boolean(liveHead) && liveHead === checkpoint.gitHead
  const stateOk = liveRevision !== null && liveRevision === checkpoint.revision
  if (!gitOk || !stateOk) {
    const blocked = {
      status: 'blocked',
      reason: !gitOk ? 'git_mismatch' : 'state_mismatch',
      checked: { git: gitOk, state: stateOk },
    }
    restoredBySession.set(String(sessionId), blocked)
    return blocked
  }
  const snapshot = snapshotFromProject(root, checkpoint.taskId, {
    skillLock: checkpoint.skillLock,
  })
  const rebuilt = buildContext(checkpoint.role || 'orchestrator', {
    ...snapshot,
    revision: liveRevision,
    stage: state.stage || snapshot.stage,
    gitHead: liveHead,
    skillLock: snapshot.skillLock || checkpoint.skillLock,
  })
  const restored = {
    ...rebuilt,
    status: 'ok',
    checked: { git: true, state: true },
  }
  restoredBySession.set(String(sessionId), restored)
  return restored
}

function stripConversation(text) {
  return String(text || '')
    .replace(/AUTHOR_SECRET_REASONING[\s\S]*?(?=\n|$)/g, '')
    .replace(/IMPLEMENTER_SECRET[\s\S]*?(?=\n|$)/g, '')
}

export function renderContext(built) {
  return [built?.core || '', built?.instructions || '', built?.dynamic || ''].join('\n\n')
}

export function snapshotFromProject(root, taskId, extra = {}) {
  const state = liveState(root, taskId) || {}
  const viewLock = readJson(join(root, '.nda-harness', 'tasks', taskId, 'skills-lock.json'))
  const runs = readJson(join(root, '.nda-harness', 'tasks', taskId, 'assignment-runs.json'))
  const records = Array.isArray(runs?.records) ? runs.records : []
  const retry = records.reduce((max, record) => Math.max(max, Number(record?.retry) || 0), 0)
  return {
    root,
    taskId,
    revision: Number.isInteger(state.revision) ? state.revision : 0,
    stage: typeof state.stage === 'string' ? state.stage : '',
    gitHead: liveGitHead(root),
    summary: typeof state.intent_title === 'string' ? state.intent_title : taskId,
    blockers: typeof state.blocker_reason === 'string' && state.blocker_reason ? [state.blocker_reason] : [],
    retry,
    skillLock: viewLock || extra.skillLock || {},
    optionalSkills: extra.optionalSkills || [],
    ...extra,
    skillLock: extra.skillLock || viewLock || {},
  }
}

export function buildContext(role, snapshot = {}) {
  const normalized = normalizeRole(role)
  const instructions = ROLE_INSTRUCTIONS[normalized] || ROLE_INSTRUCTIONS[role] || ROLE_INSTRUCTIONS.orchestrator
  const reviewer = REVIEW_ROLES.has(normalized) || REVIEW_ROLES.has(role)
  const root = snapshot.root || ''
  const taskId = snapshot.taskId || snapshot.task_id || ''
  const handoff = root && taskId ? handoffPrompt(root, taskId, normalized) : ''
  const dynamicParts = [
    `Task: ${taskId}`,
    `Stage: ${snapshot.stage || ''}`,
    `Revision: ${snapshot.revision ?? ''}`,
    `Git: ${snapshot.gitHead || snapshot.git_head || ''}`,
    snapshot.summary ? `Summary: ${snapshot.summary}` : '',
    Array.isArray(snapshot.blockers) && snapshot.blockers.length ? `Blockers: ${snapshot.blockers.join(', ')}` : '',
    snapshot.retry != null ? `Retry: ${snapshot.retry}` : '',
    `Required skills: ${requiredSkills(snapshot.stage).join(', ')}`,
    Array.isArray(snapshot.optionalSkills) && snapshot.optionalSkills.length
      ? `Optional skills: ${snapshot.optionalSkills.join(', ')}` : '',
    ...skillLockLines(snapshot),
    handoff || '',
  ].filter(Boolean)
  let dynamic = dynamicParts.join('\n')
  if (reviewer) {
    dynamic = stripConversation(dynamic)
    dynamic = dynamic
      .replace(String(snapshot.authorConversation || ''), '')
      .replace(String(snapshot.implementerConversation || ''), '')
      .replace(String(snapshot.conversation || ''), '')
  }
  return {
    core: CORE,
    instructions,
    dynamic,
    skillLock: lockedSkills(snapshot),
  }
}

export function reloadContext(role, snapshot = {}) {
  return buildContext(role, snapshot)
}

export function checkpointOnCompactionStart(snapshot = {}) {
  return {
    event: 'compaction/start',
    taskId: snapshot.taskId || snapshot.task_id || '',
    revision: snapshot.revision ?? 0,
    gitHead: snapshot.gitHead || snapshot.git_head || '',
    stage: snapshot.stage || '',
    skillLock: lockedSkills(snapshot),
  }
}

export function restoreAfterCompaction(role, snapshot = {}, checkpoint = {}) {
  const root = snapshot.root || ''
  const taskId = snapshot.taskId || snapshot.task_id || checkpoint.taskId || ''
  const liveHead = liveGitHead(root)
  const state = liveState(root, taskId)
  const liveRevision = Number.isInteger(state?.revision) ? state.revision : null
  const claimedHead = snapshot.gitHead || snapshot.git_head || ''
  const claimedRevision = snapshot.revision
  const gitOk = Boolean(liveHead) && claimedHead === liveHead
  const stateOk = liveRevision !== null && claimedRevision === liveRevision
  if (!gitOk || !stateOk) {
    return {
      status: 'blocked',
      reason: !gitOk ? 'git_mismatch' : 'state_mismatch',
      checked: { git: gitOk, state: stateOk },
    }
  }
  const rebuilt = buildContext(role, {
    ...snapshot,
    revision: liveRevision,
    stage: state.stage || snapshot.stage,
    gitHead: liveHead,
    skillLock: snapshot.skillLock || checkpoint.skillLock,
  })
  return {
    ...rebuilt,
    status: 'ok',
    checked: { git: true, state: true },
  }
}

export function apply(ctx) {
  if (!ctx || typeof ctx.on !== 'function') return
  const prompts = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : ctx.systemPrompt
  if (prompts && typeof prompts.context === 'function') {
    const register = () => prompts.context({
      name: 'nda-harness-dynamic',
      order: 700,
      required: true,
      interpolate: false,
      text: (assembleContext) => {
        const sessionId = String(assembleContext?.session?.id || '')
        const restored = restoredBySession.get(sessionId)
        return restored?.status === 'ok' ? String(restored.dynamic || '') : ''
      },
    })
    if (typeof ctx.effect === 'function') ctx.effect(register, 'nda-harness: restored dynamic context')
    else register()
  }
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'compaction/start') checkpointSession(session)
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    const sessionId = String(payload?.agent?.session?.id || payload?.agent?.id || payload?.sessionId || '')
    const decision = typeof next === 'function' ? await next() : undefined
    if (decision?.kind === 'reject') return decision
    if (sessionId && checkpoints.has(sessionId)) {
      const restored = restoreLiveSession(sessionId, payload?.agent)
      checkpoints.delete(sessionId)
      if (restored?.status === 'blocked') return { kind: 'reject' }
    } else if (sessionId && sessionBindings.has(sessionId)) {
      refreshLiveDynamic(sessionId)
    }
    return decision
  })
}
