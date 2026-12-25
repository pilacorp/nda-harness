/**
 * Host tool mask and live authorization for NDA Harness.
 *
 * Phase 0B FAIL: production L1 and arbitrary shell stay disabled.
 * Guard checks still run so a later enablement cannot skip live revision.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, watch as watchPath, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'nda-harness-tool-policy'
export const inject = []

import { PRODUCTION } from './production.js'
export { PRODUCTION }

const READ_TOOLS = ['glob', 'grep', 'nda_handoff', 'nda_openviking', 'nda_workflow', 'read']
const MAIN_RECALL_ROLES = new Set(['main', 'orchestrator'])
const WRITE_TOOLS = ['apply_patch', 'edit', 'write']
const SHELL_TOOLS = ['bash', 'job_kill', 'job_list', 'job_output']
const SPAWN_TOOLS = ['subagent', 'subagent_fork']
const RUNTIME = fileURLToPath(new URL('./runtime', import.meta.url))
const SOURCE_RUNTIME = fileURLToPath(new URL('../../scripts', import.meta.url))

function uniqueSorted(names) {
  return [...new Set(names.filter(Boolean))].sort()
}

function liveLevel(snapshot) {
  if (!snapshot || snapshot.level === 'L0') return snapshot?.level === 'L0' ? 'L0' : 'L2'
  if (snapshot.level === 'L1' && experimentalL1(snapshot)) return 'L1'
  return 'L2'
}

function experimentalL1(snapshot) {
  return Boolean(
    snapshot
    && snapshot.experimental_l1 === true
    && snapshot.guard === true
    && snapshot.l1_enabled === true
    && PRODUCTION.enableL1 === true,
  )
}

function actorRole(snapshot, actor) {
  if (!snapshot || !actor) return ''
  if (snapshot.implementer && snapshot.implementer === actor) return 'implementer'
  if (snapshot.orchestrator && snapshot.orchestrator === actor) return 'orchestrator'
  if (snapshot.spec_author && snapshot.spec_author === actor) return 'spec-author'
  if ((snapshot.spec_reviewers || []).includes(actor)) return 'reviewer'
  if ((snapshot.implementation_reviewers || []).includes(actor)) return 'reviewer'
  if (snapshot.role && snapshot.actor === actor) return snapshot.role
  return ''
}

function writeAllowed(snapshot, role) {
  if (!snapshot || snapshot.write_open !== true) return false
  if (snapshot.write_scope_known !== true) return false
  if (!Array.isArray(snapshot.scope_files) || snapshot.scope_files.length === 0) return false
  if (snapshot.level === 'L1' && !experimentalL1(snapshot)) return false
  const level = liveLevel(snapshot)
  if (level === 'L0') return false
  if (level === 'L1') {
    return experimentalL1(snapshot) && (role === 'main' || snapshot.role === 'main')
  }
  return role === 'implementer'
}

export function allowedTools(snapshot, role) {
  const tools = READ_TOOLS.filter((name) => name !== 'nda_openviking' || MAIN_RECALL_ROLES.has(role) || snapshot?.role === 'main')
  if (writeAllowed(snapshot, role)) tools.push(...WRITE_TOOLS)
  if (PRODUCTION.grantArbitraryShell) tools.push(...SHELL_TOOLS)
  return uniqueSorted(tools)
}

export function selectToolsBeforeCapture(snapshot, role) {
  return allowedTools(snapshot, role)
}

export function revokeMaskOnStepChange(_previous, snapshot, role) {
  return allowedTools(snapshot, role)
}

function deny(reason) {
  return { allowed: false, reason }
}

function knownActors(task) {
  return [
    task.actor,
    task.orchestrator,
    task.implementer,
    task.spec_author,
    ...(task.spec_reviewers || []),
    ...(task.implementation_reviewers || []),
  ].filter(Boolean)
}

export function authorizeCall(actor, task, revision, tool, target) {
  const live = task && typeof task === 'object' ? task : {}
  if (!actor || typeof actor !== 'string') return deny('actor_required')
  if (!Number.isInteger(revision) || revision !== live.revision) return deny('stale_state')
  if (SHELL_TOOLS.includes(tool) || tool === 'bash') return deny('arbitrary_shell_disabled')
  if (SPAWN_TOOLS.includes(tool)) return deny('dispatch_required')
  const assigned = knownActors(live)
  if (assigned.length && !assigned.includes(actor)) return deny('actor_mismatch')
  const role = actorRole(live, actor) || live.role || ''
  if ((tool === 'write' || tool === 'edit' || tool === 'apply_patch')) {
    if (live.write_scope_known !== true || !Array.isArray(live.scope_files) || live.scope_files.length === 0) {
      return deny('unknown_write_scope')
    }
    if (live.level === 'L1' && !experimentalL1(live)) return deny('l1_disabled')
    const writer = live.level === 'L1' ? (live.orchestrator || live.actor) : live.implementer
    if (!writer || writer !== actor) return deny('actor_mismatch')
    if (live.write_open !== true) return deny('write_closed')
    if (target && !live.scope_files.includes(target) && !live.scope_files.includes(String(target).replace(/^\.\//, ''))) {
      return deny('outside_scope')
    }
  }
  const allowed = allowedTools(live, role)
  if (!allowed.includes(tool) && READ_TOOLS.includes(tool) === false && WRITE_TOOLS.includes(tool) === false) {
    return { allowed: true, reason: null }
  }
  if (!allowed.includes(tool)) {
    if ((tool === 'write' || tool === 'edit' || tool === 'apply_patch') && live.write_open !== true) {
      return deny('write_closed')
    }
    return deny('tool_not_allowed')
  }
  return { allowed: true, reason: null }
}

function gitDiff(root) {
  if (!root || !existsSync(root)) return ''
  const unstaged = spawnSync('git', ['-C', root, 'diff', '--binary', 'HEAD', '--'], { encoding: 'utf8' })
  const staged = spawnSync('git', ['-C', root, 'diff', '--cached', '--binary', '--'], { encoding: 'utf8' })
  const untracked = spawnSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' })
  return String(unstaged.stdout || '') + String(staged.stdout || '') + String(untracked.stdout || '')
}

function runtimePath() {
  return existsSync(join(RUNTIME, 'nda_harness', 'task_state.py')) ? RUNTIME : SOURCE_RUNTIME
}

function runEscalate(root, taskId, actor, revision, reason) {
  const requestPath = join(root, '.nda-harness', 'tasks', taskId, 'promote-request.json')
  mkdirSync(dirname(requestPath), { recursive: true })
  writeFileSync(requestPath, JSON.stringify({
    action: 'escalate',
    actor,
    reason,
    expected_revision: revision,
  }))
  const result = spawnSync('python3', [
    '-m', 'nda_harness.task_state', 'advance', '--project', root,
    '--task-id', taskId, '--request', requestPath,
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: runtimePath(), PYTHONDONTWRITEBYTECODE: '1' },
  })
  try {
    return JSON.parse(String(result.stdout || ''))
  } catch {
    return { status: 'blocked', reason: 'workflow_runtime_unavailable' }
  }
}

export function promoteMidWrite(input) {
  const root = input?.root
  const taskId = input?.task_id
  const diff = gitDiff(root)
  let live = root && taskId ? liveTaskSnapshot(root, taskId) : null
  if (root && taskId && live) {
    const revision = Number.isInteger(input?.revision) ? input.revision : live.revision
    runEscalate(root, taskId, input?.actor || live.orchestrator || 'root', revision, input?.reason || 'promote')
    live = liveTaskSnapshot(root, taskId)
  }
  if (root && taskId) {
    const dir = join(root, '.nda-harness', 'tasks', taskId)
    try {
      mkdirSync(dir, { recursive: true })
      if (!existsSync(join(dir, 'promote.diff'))) writeFileSync(join(dir, 'promote.diff'), diff)
    } catch {
      /* fixture promotion still returns the captured diff */
    }
  }
  const closed = live || {
    ...(input || {}),
    level: 'L2',
    write_open: false,
    write_scope_known: input?.write_scope_known === true,
    revision: Number.isInteger(input?.revision) ? input.revision : 0,
    role: input?.role || 'implementer',
    stage: input?.stage || 'implementing',
    guard: true,
    l1_enabled: false,
  }
  const authorizeWrite = authorizeCall(
    input?.actor || closed.implementer || 'main-1',
    closed,
    closed.revision,
    'write',
    'README.md',
  )
  return {
    status: live && live.write_open === false ? 'ok' : (live ? 'blocked' : 'ok'),
    level: 'L2',
    write_open: false,
    kept_progress: true,
    auto_demote: false,
    diff,
    authorizeWrite,
    reason: input?.reason || '',
  }
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

function nestedTaskRoot(root, taskId = '') {
  const hasTask = candidate => taskId
    ? existsSync(join(candidate, '.nda-harness', 'tasks', taskId, 'state.json'))
    : existsSync(join(candidate, '.nda-harness'))
  if (!root) return ''
  if (hasTask(root)) return root
  let children
  try {
    children = readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => join(root, entry.name))
      .filter(hasTask)
  } catch {
    return root
  }
  return children.length === 1 ? children[0] : root
}

export function bindSessionTask(root, sessionId, taskId) {
  if (!root || !sessionId || !taskId) return
  const path = join(root, '.nda-harness', 'session-tasks.json')
  const current = readJson(path) || {}
  current[sessionId] = taskId
  mkdirSync(join(root, '.nda-harness'), { recursive: true })
  writeFileSync(path, JSON.stringify(current, null, 2) + '\n')
}

function sessionTaskId(root, sessionId) {
  const bound = readJson(join(root, '.nda-harness', 'session-tasks.json'))
  if (bound && sessionId && typeof bound[sessionId] === 'string') return bound[sessionId]
  const tasksDir = join(root, '.nda-harness', 'tasks')
  if (!existsSync(tasksDir)) return ''
  const open = []
  for (const name of readdirSync(tasksDir)) {
    const state = readJson(join(tasksDir, name, 'state.json'))
    if (state && state.stage !== 'completed') open.push(state.task_id || name)
  }
  return open.length === 1 ? open[0] : ''
}

export function liveTaskSnapshot(root, taskId) {
  const resolved = nestedTaskRoot(root, taskId)
  const state = readJson(join(resolved, '.nda-harness', 'tasks', taskId, 'state.json'))
  if (!state) return null
  return {
    root: resolved,
    task_id: taskId,
    actor: state.orchestrator,
    orchestrator: state.orchestrator,
    implementer: state.implementer,
    spec_author: state.spec_author,
    spec_reviewers: state.spec_reviewers || [],
    implementation_reviewers: state.implementation_reviewers || [],
    revision: Number.isInteger(state.revision) ? state.revision : 0,
    level: state.level === 'L0' ? 'L0' : (state.level === 'L1' && PRODUCTION.enableL1 ? 'L1' : 'L2'),
    stage: state.stage,
    write_open: state.write_open === true && state.stage === 'implementing',
    write_scope_known: state.write_scope_known === true,
    scope_files: Array.isArray(state.scope_files) ? state.scope_files : [],
    guard: true,
    l1_enabled: false,
    role: state.stage === 'implementing' ? 'implementer' : 'orchestrator',
  }
}

function workspaceOf(agent) {
  const cwd = agent?.session?.header?.cwd || agent?.session?.cwd || ''
  return typeof cwd === 'string' && cwd ? resolvePath(cwd) : ''
}

function sessionIdOf(agent) {
  return String(agent?.session?.id || agent?.id || '')
}

function targetOf(exec) {
  const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
  return String(args.path || args.file_path || args.target || exec?.target || exec?.path || '')
}

function revisionOf(exec, live) {
  const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
  if (Number.isInteger(args.expected_revision)) return args.expected_revision
  if (Number.isInteger(exec?.revision)) return exec.revision
  return live?.revision
}

function loadLiveTask(agent) {
  const root = nestedTaskRoot(workspaceOf(agent))
  if (!root) return null
  const taskId = sessionTaskId(root, sessionIdOf(agent))
  if (!taskId) return null
  return liveTaskSnapshot(root, taskId)
}

function scopedTools(agent) {
  try {
    if (agent?.ctx?.tools) return agent.ctx.tools
    if (typeof agent?.ctx?.get === 'function') return agent.ctx.get('tools') || null
  } catch {
    return null
  }
  return null
}

function inheritedNames(tools, agent) {
  try {
    const all = typeof tools?.getAll === 'function' ? (tools.getAll(agent) || tools.getAll() || []) : []
    return all.map(tool => tool?.name || tool).filter(name => typeof name === 'string' && name)
  } catch {
    return []
  }
}

export function sessionToolList(snapshot, role, inherited) {
  const allowed = new Set(allowedTools(snapshot, role))
  const names = inherited.length ? inherited : [...allowed]
  return uniqueSorted(names.filter(name => {
    if (SHELL_TOOLS.includes(name)) return PRODUCTION.grantArbitraryShell
    if (SPAWN_TOOLS.includes(name)) return false
    if (WRITE_TOOLS.includes(name)) return allowed.has(name)
    if (name === 'nda_openviking') return allowed.has(name)
    return true
  }))
}

export function apply(ctx) {
  const tools = ctx.get?.('tools')
  if (!tools) return
  const agents = new Map()
  const watchers = []

  function applyMask(agent) {
    if (!agent) return
    const scoped = scopedTools(agent)
    if (!scoped || typeof scoped.restrict !== 'function') return
    const live = loadLiveTask(agent)
    const role = actorRole(live, String(agent.id || '')) || (live?.stage === 'implementing' ? '' : 'orchestrator')
    const inherited = inheritedNames(scoped, agent).concat(inheritedNames(tools, agent))
    const allow = sessionToolList(live, role, inherited)
    if (allow.length) scoped.restrict({ allow })
  }

  function refreshMasks() {
    for (const agent of agents.values()) applyMask(agent)
  }

  function watchRoot(root) {
    const tasks = join(root, '.nda-harness', 'tasks')
    if (!existsSync(tasks)) return
    try {
      const watcher = watchPath(tasks, { persistent: false, recursive: true }, () => refreshMasks())
      watchers.push(watcher)
    } catch {
      /* a missing watch still leaves execute-time guard in force */
    }
  }

  if (typeof tools.guard === 'function') {
    ctx.effect?.(() => tools.guard((exec) => {
      const tool = exec?.name || exec?.tool
      const actor = exec?.agent?.id ? String(exec.agent.id) : ''
      const live = loadLiveTask(exec?.agent)
      if (!live) {
        if (WRITE_TOOLS.includes(tool) || SHELL_TOOLS.includes(tool) || tool === 'bash') {
          return 'task_required'
        }
        return undefined
      }
      const decision = authorizeCall(actor, live, revisionOf(exec, live), tool, targetOf(exec))
      return decision.allowed ? undefined : (decision.reason || 'denied')
    }), 'nda-harness: live tool guard')
  }

  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', ({ agent }) => {
      if (agent?.id) agents.set(String(agent.id), agent)
      const root = nestedTaskRoot(workspaceOf(agent))
      if (root) watchRoot(root)
      applyMask(agent)
    })
    ctx.on('agent/pre-step', async (payload, next) => {
      const agent = payload?.agent
      if (agent?.id) agents.set(String(agent.id), agent)
      applyMask(agent)
      if (typeof next === 'function') return next()
      return undefined
    })
  }

  ctx.effect?.(() => () => {
    for (const watcher of watchers) {
      try { watcher.close() } catch { /* already closed */ }
    }
  }, 'nda-harness: tool mask watchers')
}
