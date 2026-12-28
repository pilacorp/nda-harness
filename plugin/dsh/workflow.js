/**
 * Shared strict/autonomous SDD workflow tools for DeepSeek Harness.
 *
 * The durable state machine lives in the bundled Python runtime under
 * ./runtime/nda_harness. This host half only exposes it as Tools and builds
 * role-specific, context-isolated handoffs for fresh subagents.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindSessionTask } from './tool-policy.js'
import { canSubmit, dispatch, handoffRole, liveLocalContinue, liveLocalSpawn, nextHandoffAssignmentId, presetForRole, stateRole } from './delegation.js'
import { reconcile as reconcileCheckouts } from './worktree-manager.js'

export const name = 'nda-harness-workflow'
export const inject = ['subprocess', 'subagents']
export const FULL_SDD_COMMAND = 'nda-harness-full-sdd'
export const ACCEPT_CONFLICT_COMMAND = 'nda-harness-accept-conflict'
export const REJECT_CONFLICT_COMMAND = 'nda-harness-reject-conflict'

const RUNTIME = fileURLToPath(new URL('./runtime', import.meta.url))
const SOURCE_RUNTIME = fileURLToPath(new URL('../../scripts', import.meta.url))
const BUNDLED_SKILLS = fileURLToPath(new URL('../skills', import.meta.url))
const REQUEST_DIR = join(tmpdir(), 'nda-harness-workflow-' + (process.getuid ? process.getuid() : 'user'))
const ACTIONS = [
  'resolve', 'init', 'check', 'status', 'recheck', 'submit_spec', 'review_spec',
  'submit_plan', 'submit_implementation', 'review_implementation',
  'record_verification', 'complete', 'resume', 'submit_mini_spec',
  'self_review', 'escalate', 'record_assignment', 'reconcile_assignment',
  'reopen_review',
]
const READ_ONLY_ACTIONS = new Set(['resolve', 'check', 'status'])
const MUTATING_ACTIONS = new Set([
  'init', 'recheck', 'submit_spec', 'review_spec', 'submit_plan',
  'submit_implementation', 'review_implementation', 'record_verification',
  'complete', 'resume', 'submit_mini_spec', 'self_review', 'escalate',
  'record_assignment', 'reconcile_assignment', 'reopen_review',
])

const ROLES = [
  ['spec-author', 'sdd-spec-author'],
  ['spec-reviewer', 'sdd-reviewer'],
  ['implementer', 'sdd-implementer'],
  ['implementation-reviewer', 'sdd-reviewer'],
]

const ROLE_ACTION = {
  'spec-author': 'submit_spec',
  'spec-reviewer': 'review_spec',
  implementer: 'submit_implementation',
  'implementation-reviewer': 'review_implementation',
}

function textOutput(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function rawRootOf(exec) {
  const candidates = [exec?.host?.cwd, exec?.agent?.session?.header?.cwd, process.cwd()]
  for (const value of candidates) {
    if (typeof value === 'string' && value && existsSync(value)) return resolvePath(value)
  }
  return process.cwd()
}

function nestedTaskRoot(root, taskId = '') {
  const hasTask = candidate => taskId
    ? existsSync(join(candidate, '.nda-harness', 'tasks', taskId, 'state.json'))
    : existsSync(join(candidate, '.nda-harness'))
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

function readOptional(path) {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  } catch {
    return ''
  }
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

function readState(root, taskId) {
  const raw = readJson(join(root, '.nda-harness', 'tasks', taskId, 'state.json'))
  if (!raw || (raw.schema_version !== 1 && raw.schema_version !== 2)) return null
  return raw
}

function normalizeLevel(value) {
  return value === 'L0' ? 'L0' : 'L2'
}

function taskReasons(state, levelDoc) {
  if (Array.isArray(levelDoc?.reasons) && levelDoc.reasons.length) return levelDoc.reasons
  const stored = state?.level
  const reasons = []
  if (stored == null || stored === '' || stored === 'L1' || stored !== normalizeLevel(stored)) {
    reasons.push('full_sdd')
  }
  if (stored === 'L1') reasons.push('l1_disabled')
  return reasons
}

function taskAssignments(state, assignmentDoc) {
  if (Array.isArray(assignmentDoc?.assignments)) return assignmentDoc.assignments
  const items = []
  if (state?.orchestrator) items.push({ role: 'orchestrator', actor: state.orchestrator })
  if (state?.spec_author) items.push({ role: 'spec-author', actor: state.spec_author })
  if (state?.implementer) items.push({ role: 'implementer', actor: state.implementer })
  for (const actor of state?.spec_reviewers || []) items.push({ role: 'spec-reviewer', actor })
  for (const actor of state?.implementation_reviewers || []) {
    items.push({ role: 'implementation-reviewer', actor })
  }
  return items
}

export function taskView(root, taskId) {
  const resolved = nestedTaskRoot(resolvePath(root), taskId)
  const empty = {
    revision: 0, level: 'L2', reasons: ['task_not_found'],
    stage: '', assignments: [], blockers: ['task_not_found'],
    summary: '', retry: 0, retryStatus: 'idle',
  }
  if (!safeTaskId(taskId)) {
    return { ...empty, reasons: ['invalid_task_id'], blockers: ['invalid_task_id'] }
  }
  const dir = join(resolved, '.nda-harness', 'tasks', taskId)
  const state = readState(resolved, taskId)
  if (!state) return empty
  const levelDoc = readJson(join(dir, 'level.json'))
  const assignmentDoc = readJson(join(dir, 'assignment.json'))
  const revision = Number.isInteger(state.revision) ? state.revision : 0
  const blockers = typeof state.blocker_reason === 'string' && state.blocker_reason
    ? [state.blocker_reason] : []
  const runs = readJson(join(dir, 'assignment-runs.json'))
  const records = Array.isArray(runs?.records) ? runs.records : []
  const retry = records.reduce((max, record) => Math.max(max, Number(record?.retry) || 0), 0)
  const summary = typeof state.intent_title === 'string' && state.intent_title
    ? state.intent_title
    : (typeof state.task_id === 'string' ? state.task_id : '')
  const scheduler = readJson(join(resolved, '.nda-harness', 'scheduler.json')) || {}
  return {
    revision,
    level: normalizeLevel(levelDoc?.level || state.level),
    reasons: taskReasons(state, levelDoc),
    stage: typeof state.stage === 'string' ? state.stage : '',
    assignments: taskAssignments(state, assignmentDoc),
    blockers,
    summary,
    retry,
    retryStatus: retry > 0 ? 'retrying' : 'idle',
    quota: scheduler.quota || { usedBytes: 0, remainingBytes: 0, budgetBytes: 0 },
    fallback: scheduler.fallback || { mode: 'sequential', reason: 'parallel_write_locked' },
    checkouts: Array.isArray(scheduler.checkouts) ? scheduler.checkouts : [],
  }
}

function safeTaskId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)
}

function pythonRuntime() {
  return existsSync(join(RUNTIME, 'nda_harness', 'skill_lock.py')) ? RUNTIME : SOURCE_RUNTIME
}

function skillRoots(root) {
  return [
    join(root, '.nda-harness', 'skills'),
    join(root, 'skills'),
    BUNDLED_SKILLS,
  ].filter(path => existsSync(path))
}

function activateTaskSkills(root, taskId, phase, optionalSkills) {
  const argv = [
    'python3', '-m', 'nda_harness.skill_lock', 'activate',
    '--project', root, '--task-id', taskId, '--phase', String(phase || ''),
  ]
  for (const skillRoot of skillRoots(root)) {
    argv.push('--skills-root', skillRoot)
  }
  for (const skillId of Array.isArray(optionalSkills) ? optionalSkills : []) {
    if (skillId) argv.push('--optional', String(skillId))
  }
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: pythonRuntime(), PYTHONDONTWRITEBYTECODE: '1' },
  })
  const raw = String(result.stdout || '').trim()
  if (!raw) return { status: 'blocked', reason: 'skill_lock_unavailable' }
  try {
    return JSON.parse(raw)
  } catch {
    return { status: 'blocked', reason: 'skill_lock_invalid_output' }
  }
}

export function continuePrompt(root, taskId, role) {
  role = handoffRole(role)
  const state = readState(root, taskId) || {}
  const dir = join(root, '.nda-harness', 'tasks', taskId)
  return [
    `Continue as the same ${role} for task ${taskId}.`,
    `Repository root: ${root}`,
    `Stage: ${state.stage || ''}`,
    `Revision: ${state.revision ?? ''}`,
    'Read only the slices you need. Do not dump whole files into the conversation.',
    `Durable files are under ${dir}.`,
    role === 'spec-author'
      ? 'Read spec.md and spec-review.md. Address only the blocking findings, then submit_spec with the complete revised spec.'
      : role === 'implementer'
        ? 'Read spec.md, plan.md, and implementation-review.md. Address only the blocking findings, then continue the implementation.'
        : 'Continue the same assignment from the durable task files.',
  ].join('\n')
}

export function handoffPrompt(root, taskId, role) {
  role = handoffRole(role)
  const specialist = ROLES.some(([nameValue]) => nameValue === role)
  const reader = role === 'explorer' || role === 'architect' || role === 'researcher'
  if (!specialist && !reader) return null
  if (!safeTaskId(taskId)) return null
  const state = readState(root, taskId)
  if (!state) return null
  const dir = join(root, '.nda-harness', 'tasks', taskId)
  const intent = readOptional(join(dir, 'intent.md'))
  const spec = readOptional(join(dir, 'spec.md'))
  const plan = readOptional(join(dir, 'plan.md'))
  const specReview = readOptional(join(dir, 'spec-review.md'))
  const implReview = readOptional(join(dir, 'implementation-review.md'))
  const skill = ROLES.find(([nameValue]) => nameValue === role)?.[1]
  const action = ROLE_ACTION[role]
  const header = [
    `You are the ${role} in a fresh, isolated NDA Harness task context.`,
    `Use the installed nda_workflow tool and submit through it. Do not spawn or delegate to other agents.`,
    `Do not approve another role's work. Do not use hidden conversation history; work only from this handoff and repository files.`,
    `Task: ${taskId}`,
    `Governance mode: ${state.workflow_mode}`,
    `Stage: ${state.stage}`,
    `Repository root: ${root}`,
    `Skill: ${skill}`,
    '',
  ]
  const parts = [...header]
  if (role === 'spec-author') {
    parts.push(`Original user intent:\n${intent}`)
    if (state.spec_review_verdict === 'REVISE' && specReview) {
      parts.push(`\nBlocking findings from the independent review (address only these):\n${specReview}`)
    }
    if (spec) parts.push(`\nCurrent spec (draft to revise):\n${spec}`)
    parts.push(`\nWrite the smallest sufficient human-readable engineering contract covering problem, observable behavior, scope, explicit non-goals, simplest approach, testable acceptance criteria and verification. Scale length to the task without changing the workflow. Then call nda_workflow with action "submit_spec", task_id "${taskId}", role "spec-author" and the complete content in "content". Do not implement code or review your own spec.`)
  } else if (role === 'spec-reviewer') {
    parts.push(`Original user intent:\n${intent}\n\nProposed specification:\n${spec}`)
    parts.push(`\nReview independently against the intent and repository conventions. Challenge missing required behavior, infeasible assumptions, scope creep, unnecessary abstractions/dependencies/layers and over-engineering. Keep blocking findings separate from suggestions; do not invent requirements. Read the repository yourself if needed. Call nda_workflow with action "review_spec", task_id "${taskId}", role "spec-reviewer", verdict "PASS"|"REVISE"|"ESCALATE" and the review report in "content". Never edit the spec or implementation.`)
  } else if (role === 'implementer') {
    parts.push(`Reviewed specification (your primary contract):\n${spec}`)
    if (plan) parts.push(`\nCurrent implementation plan:\n${plan}`)
    if (state.implementation_review_verdict === 'REVISE' && implReview) {
      parts.push(`\nBlocking findings from independent implementation review (address only these):\n${implReview}`)
    }
    parts.push(`\nDo not read or seek exploratory conversation. If the spec is ambiguous or unimplementable, stop and report the clarification needed through nda_workflow action "check" (or return the task for spec clarification); do not guess or change acceptance criteria. Plan the smallest sufficient change and use TDD Red → Green → Refactor. ${state.stage === 'planning' ? 'This is the planning stage: submit the plan with action "submit_plan", content and role "implementer", then implement in this same run.' : 'Continue addressing the independent review findings; you may update the plan with "submit_plan" if the approach changes, then implement.'} Implement code with ordinary tools, run the configured local tests, then call action "submit_implementation" with role "implementer". After a PASS review and fresh verification evidence, call "record_verification" with evidence {criteria:[{id,status:"passed",evidence}], tests:[{name,status:"passed",evidence}], commands:[...]}. Never claim approval.`)
  } else if (reader) {
    parts.push(`Read-only assignment. Inspect the repository and return findings. Do not edit files, submit specialist workflow actions, or spawn other agents.`)
    if (intent) parts.push(`\nOriginal user intent:\n${intent}`)
  } else {
    parts.push(`Reviewed specification and intent:\n${intent}\n\n${spec}`)
    const verification = readOptional(join(dir, 'verification.md'))
    if (verification) parts.push(`\nVerification evidence provided by implementer:\n${verification}`)
    parts.push(`\nReview the exact current implementation snapshot and repository tests against the reviewed spec and original intent. Inspect the worktree and diff yourself. Challenge scope creep, over-engineering, unrelated changes, weak or missing evidence and any mismatch with acceptance criteria. Distinguish blocking findings from suggestions. Do not edit the implementation. Call nda_workflow with action "review_implementation", task_id "${taskId}", role "implementation-reviewer", verdict "PASS"|"REVISE"|"ESCALATE" and the report in "content".`)
  }
  parts.push(`\nReport the nda_workflow result as your concise final result.`)
  return parts.join('\n')
}

function registerWorkflowCommands(ctx) {
  const commands = ctx.get?.('commands')
  if (commands && typeof commands.register === 'function') {
    const runPatchRuntime = async (root, argv, signal) => {
      const executable = await ctx.subprocess.resolveExecutable('python3', undefined, signal)
      const handle = ctx.subprocess.spawn({
        argv: [executable, '-m', 'nda_harness.patch_integration', ...argv],
        cwd: root,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 512 * 1024 },
          stderr: { maxBytes: 32 * 1024 },
        },
        graceMs: 2_000,
        signal,
        env: {
          ...process.env,
          PYTHONPATH: RUNTIME,
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONIOENCODING: 'utf-8',
        },
      })
      await handle.done
      const stdout = handle.collected.stdout?.readFrom(0)
      try {
        return JSON.parse(String(stdout?.text || ''))
      } catch {
        return { status: 'blocked', reason: 'workflow_runtime_unavailable', kept_patch: true }
      }
    }
    ctx.effect(
      () =>
        commands.register({
          name: FULL_SDD_COMMAND,
          description: 'Promote the current task to Full SDD with a reason and matching revision',
          handler: async invocation => {
            const args = Array.isArray(invocation?.args) ? invocation.args
              : Array.isArray(invocation?.arguments) ? invocation.arguments : []
            const taskId = String(args[0] || invocation?.task_id || '')
            const revision = Number(args[1] ?? invocation?.expected_revision)
            const reason = String(args[2] || invocation?.reason || '').trim()
            if (!taskId) return { kind: 'error', text: 'task_id is required' }
            if (!Number.isInteger(revision)) return { kind: 'error', text: 'expected_revision_required' }
            if (!reason) return { kind: 'error', text: 'reason_required' }
            const cwd = invocation?.agent?.session?.header?.cwd
            if (typeof cwd !== 'string' || !cwd) return { kind: 'error', text: 'No workspace is being followed yet' }
            const root = nestedTaskRoot(resolvePath(cwd), taskId)
            const view = taskView(root, taskId)
            if (view.revision !== revision) {
              return { kind: 'error', text: 'stale_state' }
            }
            const requestPath = join(tmpdir(), 'nda-full-sdd-' + Date.now() + '.json')
            writeFileSync(requestPath, JSON.stringify({
              action: 'escalate',
              actor: invocation?.agent?.id ? String(invocation.agent.id) : 'panel',
              reason,
              expected_revision: revision,
            }), { mode: 0o600 })
            try {
              const executable = await ctx.subprocess.resolveExecutable('python3', undefined, invocation.signal)
              const handle = ctx.subprocess.spawn({
                argv: [executable, '-m', 'nda_harness.task_state', 'advance', '--project', root,
                  '--task-id', taskId, '--request', requestPath],
                cwd: root,
                stdio: {
                  stdin: 'ignore',
                  stdout: { maxBytes: 128 * 1024 },
                  stderr: { maxBytes: 32 * 1024 },
                },
                graceMs: 2_000,
                signal: invocation.signal,
                env: {
                  ...process.env,
                  PYTHONPATH: RUNTIME,
                  PYTHONDONTWRITEBYTECODE: '1',
                  PYTHONIOENCODING: 'utf-8',
                },
              })
              await handle.done
              const stdout = handle.collected.stdout?.readFrom(0)
              let output
              try {
                output = JSON.parse(String(stdout?.text || ''))
              } catch {
                return { kind: 'error', text: 'workflow_runtime_unavailable' }
              }
              if (output.status !== 'ok') {
                return { kind: 'error', text: output.reason || 'escalate_blocked' }
              }
              return { kind: 'success', text: 'Promoted to Full SDD' }
            } finally {
              try { unlinkSync(requestPath) } catch { /* best-effort cleanup */ }
            }
          },
        }),
      'nda-sdd: full sdd command',
    )
    const decideConflict = (action) => async invocation => {
      const actor = invocation?.agent?.id ? String(invocation.agent.id) : ''
      const cwd = invocation?.agent?.session?.header?.cwd
      if (!actor || typeof cwd !== 'string' || !cwd) {
        return { kind: 'error', text: 'unauthenticated' }
      }
      const args = Array.isArray(invocation?.args) ? invocation.args
        : Array.isArray(invocation?.arguments) ? invocation.arguments : []
      const revision = Number(args[0] ?? invocation?.expected_revision)
      const digest = String(args[1] || invocation?.proposal_digest || '')
      if (!Number.isInteger(revision)) return { kind: 'error', text: 'expected_revision_required' }
      if (!/^[0-9a-f]{64}$/.test(digest)) return { kind: 'error', text: 'proposal_digest_required' }
      const root = resolvePath(cwd)
      const statePath = join(root, '.nda-harness', 'integration', 'state.json')
      let state
      try {
        state = JSON.parse(readFileSync(statePath, 'utf8'))
      } catch {
        return { kind: 'error', text: 'missing_proposal' }
      }
      if (Number(state?.revision) !== revision || String(state?.proposal_digest || '') !== digest) {
        return { kind: 'error', text: 'stale_revision_or_digest' }
      }
      try {
        const output = await runPatchRuntime(root, [
          action, '--project', root, '--digest', digest, '--revision', String(revision), '--actor', actor,
        ], invocation.signal)
        if (action === 'accept') {
          if (output.status !== 'accepted') {
            return { kind: 'error', text: output.reason || output.status || 'conflict_decision_blocked' }
          }
          const applied = await runPatchRuntime(root, ['apply', '--project', root], invocation.signal)
          if (applied.status !== 'applied') {
            return { kind: 'error', text: applied.reason || applied.status || 'apply_failed' }
          }
          return { kind: 'success', text: 'applied' }
        }
        if (output.status !== 'rejected') {
          return { kind: 'error', text: output.reason || output.status || 'conflict_decision_blocked' }
        }
        return { kind: 'success', text: output.status }
      } catch (error) {
        return { kind: 'error', text: String(error?.message || error) }
      }
    }
    ctx.effect(
      () =>
        commands.register({
          name: ACCEPT_CONFLICT_COMMAND,
          description: 'Accept a patch conflict bound to revision and proposal digest',
          handler: decideConflict('accept'),
        }),
      'nda-sdd: accept conflict command',
    )
    ctx.effect(
      () =>
        commands.register({
          name: REJECT_CONFLICT_COMMAND,
          description: 'Reject a patch conflict bound to revision and proposal digest',
          handler: decideConflict('reject'),
        }),
      'nda-sdd: reject conflict command',
    )
  }
}

export function apply(ctx) {
  const tools = ctx.get('tools')
  const prompts = ctx.get('systemPrompt')
  if (!tools || typeof tools.register !== 'function') {
    registerWorkflowCommands(ctx)
    return
  }
  const log = ctx.logger ? ctx.logger('nda-harness-workflow') : console

  async function run(taskRoot, operation, taskId, request, signal) {
    const python = await ctx.subprocess.resolveExecutable('python3', undefined, signal)
    mkdirSync(REQUEST_DIR, { recursive: true, mode: 0o700 })
    const requestPath = join(REQUEST_DIR, randomUUID() + '.json')
    const hasRequest = request !== undefined && request !== null
    if (hasRequest) writeFileSync(requestPath, JSON.stringify(request), { mode: 0o600 })
    const argv = [python, '-m', 'nda_harness.task_state', operation, '--project', taskRoot]
    if (taskId) argv.push('--task-id', taskId)
    if (hasRequest) argv.push('--request', requestPath)
    try {
      const handle = ctx.subprocess.spawn({
        argv,
        cwd: taskRoot,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 2 * 1024 * 1024 },
          stderr: { maxBytes: 64 * 1024 },
        },
        graceMs: 2_000,
        signal,
        env: { ...process.env, PYTHONPATH: RUNTIME, PYTHONDONTWRITEBYTECODE: '1' },
      })
      const outcome = await handle.done
      const stdout = handle.collected.stdout?.readFrom(0)
      const stderr = handle.collected.stderr?.readFrom(0)
      const raw = String(stdout?.text || '').trim()
      if (!raw) {
        return { status: 'blocked', reason: 'workflow_runtime_unavailable', detail: String(stderr?.text || '').split('\n')[0].slice(0, 240) }
      }
      try {
        return JSON.parse(raw)
      } catch {
        return { status: 'blocked', reason: 'workflow_runtime_invalid_output', exit_code: outcome.exitCode }
      }
    } finally {
      if (hasRequest) {
        try { unlinkSync(requestPath) } catch { /* request file is private and best-effort cleanup */ }
      }
    }
  }

  const workflowTool = {
    name: 'nda_workflow',
    description: 'Run the NDA Harness strict/autonomous SDD state machine. Resolve committed governance, initialize local tasks, and submit the isolated role outputs: spec, reviews, plan, implementation snapshot, verification or completion. The tool derives the actor from the current DSH agent; fresh subagents are required for specialist roles.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'State-machine operation to perform.' },
        task_id: { type: 'string', description: 'Local task slug under .nda-harness/tasks/. Required except resolve.' },
        intent: { type: 'string', description: 'Original user request, only for action init.' },
        task_type: { type: 'string', enum: ['feature', 'bugfix'], description: 'Only for init; default feature.' },
        issue_url: { type: 'string', description: 'GitHub issue URL for strict governance; optional in autonomous.' },
        spec_path: { type: 'string', description: 'Repository-relative spec path for strict governance; optional in autonomous.' },
        pr_number: { type: 'integer', description: 'Implementation PR number for strict completion.' },
        role: { type: 'string', enum: ['orchestrator', 'spec-author', 'spec-reviewer', 'implementation-reviewer', 'reviewer', 'implementer', 'developer', 'code-reviewer', 'explorer', 'architect', 'researcher'], description: 'Role submitting this output. The runtime also checks the actor against the task.' },
        assignment: { type: 'object', description: 'Durable assignment record for record_assignment or reconcile_assignment.' },
        content: { type: 'string', description: 'Specification, plan or review report content, depending on action.' },
        verdict: { type: 'string', enum: ['PASS', 'REVISE', 'ESCALATE'], description: 'Only for review actions.' },
        evidence: { type: 'object', description: 'Verification evidence, only for record_verification.' },
        expected_revision: { type: 'integer', description: 'Required task state revision for mutations; stale writes are rejected.' },
        reason: { type: 'string', description: 'Required when escalating or promoting a task to Full SDD.' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => textOutput(value),
    },
    async execute(args, exec) {
      const root = rawRootOf(exec)
      const actor = exec?.agent?.id ? String(exec.agent.id) : ''
      const action = String(args?.action || '')
      if (action === 'resolve') return run(root, 'resolve', '', undefined, exec.signal)
      if (!safeTaskId(args?.task_id)) return { status: 'blocked', reason: 'invalid_task_id' }
      const taskRoot = nestedTaskRoot(root, args.task_id)
      const role = stateRole(args.role)
      if (args.role && action !== 'record_assignment' && action !== 'reconcile_assignment'
          && action !== 'init' && !canSubmit(args.role, action) && args.role !== 'orchestrator'
          && args.role !== 'spec-author' && args.role !== 'reviewer') {
        if (['explorer', 'architect', 'researcher'].includes(args.role)) {
          return { status: 'blocked', reason: 'role_not_allowed' }
        }
      }
      const request = {
        action: action === 'check' || action === 'resume' ? action : action,
        actor,
        role,
      }
      for (const key of ['intent', 'task_type', 'issue_url', 'spec_path', 'pr_number',
        'content', 'verdict', 'evidence', 'expected_revision', 'reason', 'assignment']) {
        if (args[key] !== undefined && args[key] !== null) request[key] = args[key]
      }
      if (!ACTIONS.includes(action) && action !== 'resolve') {
        return { status: 'blocked', reason: 'unknown_action' }
      }
      if (MUTATING_ACTIONS.has(action) && action !== 'init') {
        if (!Number.isInteger(args?.expected_revision)) {
          return { status: 'blocked', reason: 'expected_revision_required', task_id: args.task_id }
        }
        const view = taskView(taskRoot, args.task_id)
        if (view.revision !== args.expected_revision) {
          return {
            status: 'blocked', reason: 'stale_state', task_id: args.task_id,
            revision: view.revision,
          }
        }
      }
      if (action === 'check' || action === 'status') {
        return run(taskRoot, action, args.task_id, undefined, exec.signal)
      }
      if (action === 'resume' || action === 'recheck') {
        return run(taskRoot, action === 'recheck' ? 'recheck' : 'advance', args.task_id, request, exec.signal)
      }
      const sessionId = exec?.agent?.session?.id || exec?.agent?.id
      if (sessionId) bindSessionTask(taskRoot, String(sessionId), args.task_id)
      if (action === 'record_assignment' || action === 'reconcile_assignment') {
        const state = readState(taskRoot, args.task_id)
        if (!state || actor !== state.orchestrator) {
          return { status: 'blocked', reason: 'assignment_host_only', task_id: args.task_id }
        }
      }
      if (action === 'reopen_review') {
        const state = readState(taskRoot, args.task_id)
        if (!state || actor !== state.orchestrator) {
          return { status: 'blocked', reason: 'orchestrator_required', task_id: args.task_id }
        }
      }
      if (action === 'init') return run(taskRoot, 'init', args.task_id, request, exec.signal)
      if (READ_ONLY_ACTIONS.has(action)) {
        return run(taskRoot, action, args.task_id, undefined, exec.signal)
      }
      const advanced = await run(taskRoot, 'advance', args.task_id, request, exec.signal)
      if (action === 'submit_implementation' && advanced && advanced.status === 'ok') {
        try {
          const host = await import('./index.js')
          const requestDoc = host.collectReadyPatches(taskRoot)
          if (Array.isArray(requestDoc?.patches) && requestDoc.patches.length) {
            await host.integrateReadyPatches({ subprocess: ctx.subprocess }, taskRoot, requestDoc, exec.signal)
          }
        } catch {
          /* integration keeps the patch when Host cannot prove a safe apply */
        }
      }
      if (action === 'complete') {
        try {
          reconcileCheckouts({
            root: taskRoot,
            storeRoot: process.env.NDA_SCHEDULER_HOME || undefined,
          }, { phase: 'task-end', taskId: args.task_id })
        } catch {
          /* task-end reconcile keeps dirty or unintegrated checkouts */
        }
      }
      return advanced
    },
  }

  const handoffTool = {
    name: 'nda_handoff',
    description: 'Build the isolated specialist prompt and spawn that child through Host dispatch. Model-driven subagent and subagent_fork cannot start NDA specialists.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string' },
        role: { type: 'string', enum: [...ROLES.map(([value]) => value), 'developer', 'code-reviewer', 'explorer', 'architect', 'researcher'] },
        assignment_id: { type: 'string' },
        expected_revision: { type: 'integer' },
        attempt: { type: 'integer' },
        revise: { type: 'boolean' },
        parallel: { type: 'boolean' },
        optional_skills: { type: 'array', items: { type: 'string' } },
      },
      required: ['task_id', 'role'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => textOutput(value),
    },
    async execute(args, exec) {
      const root = nestedTaskRoot(rawRootOf(exec), args?.task_id)
      const role = handoffRole(args?.role)
      if (!handoffPrompt(root, args?.task_id, role)) return { status: 'blocked', reason: 'handoff_unavailable' }
      const view = taskView(root, args.task_id)
      if (view.stage === 'blocked' && ROLES.some(([nameValue]) => nameValue === role)) {
        return {
          status: 'blocked',
          reason: view.blockers[0] || 'task_blocked',
          task_id: args.task_id,
          role,
          stage: view.stage,
          revision: view.revision,
        }
      }
      const activated = activateTaskSkills(root, args.task_id, view.stage, args?.optional_skills)
      if (activated.status !== 'ok') {
        return {
          status: 'blocked',
          reason: activated.reason || 'skill_lock_failed',
          task_id: args.task_id,
          role,
        }
      }
      const { buildContext, renderContext, snapshotFromProject } = await import('./context.js')
      const context = buildContext(role, snapshotFromProject(root, args.task_id, {
        skillLock: activated.skills,
        optionalSkills: Array.isArray(args?.optional_skills) ? args.optional_skills : [],
        conversation: readOptional(join(root, '.nda-harness', 'tasks', args.task_id, 'author-conversation.md')),
        authorConversation: readOptional(join(root, '.nda-harness', 'tasks', args.task_id, 'author-conversation.md')),
      }))
      const prompt = renderContext(context)
      const revision = Number.isInteger(args?.expected_revision) ? args.expected_revision : view.revision
      const spawn = liveLocalSpawn(ctx, exec, prompt)
      const send = liveLocalContinue(ctx, exec, continuePrompt(root, args.task_id, role))
      if (!spawn) {
        return {
          status: 'blocked',
          reason: 'spawn_unavailable',
          task_id: args.task_id,
          role,
          delegation: 'dispatch',
          prompt,
          context,
        }
      }
      const dispatched = await dispatch({
        taskId: args.task_id,
        assignmentId: nextHandoffAssignmentId(root, args.task_id, role, args.assignment_id),
        attempt: Number.isInteger(args?.attempt) ? args.attempt : 1,
        revision,
        preset: presetForRole(args?.role) || presetForRole(role),
        role,
        sessionId: exec?.agent?.session?.id || exec?.agent?.id,
        root,
        revise: args?.revise === true,
        parallel: args?.parallel === true,
        spawn: 'local',
      }, {
        root,
        revision: view.revision,
        sessionId: exec?.agent?.session?.id || exec?.agent?.id,
        spawnBackend: 'local',
        persist: true,
        spawn,
        send,
      })
      if (dispatched.status !== 'ok' || !dispatched.childId) {
        return {
          ...dispatched,
          status: 'blocked',
          reason: dispatched.reason || 'spawn_unavailable',
          task_id: args.task_id,
          role,
          prompt,
          context,
          delegation: 'dispatch',
        }
      }
      return {
        status: 'ok',
        task_id: args.task_id,
        role,
        delegation: 'dispatch',
        prompt,
        context,
        childId: dispatched.childId,
        runId: dispatched.runId,
        reused: dispatched.reused === true,
      }
    },
  }


  registerWorkflowCommands(ctx)
  ctx.effect(() => tools.register(workflowTool), 'nda-harness: workflow tool')
  ctx.effect(() => tools.register(handoffTool), 'nda-harness: handoff tool')
  if (prompts && typeof prompts.section === 'function') {
    ctx.effect(() => prompts.section({
      name: 'nda-harness-workflow',
      order: 600,
      text: [
        'NDA Harness SDD is installed. For any enabled project, resolve strict/autonomous governance from the committed local target baseline with nda_workflow action resolve; never use worktree edits to change governance and never use removed fast mode.',
        'Production L1 stays disabled after the Desktop permission probe. Main classifies without Decision. Guard code may hide write tools, but this client does not grant L1 writes or arbitrary shell. Every production task uses Full SDD.',
        'Use nda_workflow for the durable task state machine. Every task, regardless of size, uses an isolated spec author, a fresh independent spec reviewer, an implementer, and a fresh independent implementation reviewer in separate DSH subagents. Use nda_handoff for each role; Host dispatch is the only spawn point. Do not call subagent or subagent_fork. Do not author, implement or review a specialist role yourself; no self-review.',
        'For a REVISE round, call nda_handoff again for the same spec-author or implementer role. Host dispatch continues that existing child under the same agent identity and delivers the new handoff. Every reviewer round must be a new fresh subagent identity.',
        'After three unsuccessful review rounds the task is blocked with review_limit. Ask the user. If the user authorizes another revision, call nda_workflow action reopen_review with the user decision in reason, then hand off the same specialist. Do not call nda_handoff while the task is blocked.',
        'Rules of the contract: spec is the primary handoff and must be human-readable and minimal with explicit non-goals; implementations stay inside the reviewed spec; every acceptance criterion needs real evidence and skipped tests are not passing. Strict mode requires the verified human/PR gates; autonomous requires no GitHub issue, sign-off, spec PR or credentials. Never stage .nda-harness/tasks/.',
        'This orchestration is injected into every session, so the user does not need to repeat it. Do not implement in this parent chat. Plan mode and goal mode stay on this chat\'s model: approving a plan or continuing a goal neither selects another model nor authorizes this chat to write the implementation. Delegate every implementation worker through nda_handoff so Host dispatch starts a local child. Do not call subagent or subagent_fork. subagent_fork inherits this chat\'s model, cannot select a route, and copies the whole conversation.',
      ].join('\n'),
    }), 'nda-harness: workflow prompt')
  }
  log.info?.('NDA Harness workflow tools registered')
}
