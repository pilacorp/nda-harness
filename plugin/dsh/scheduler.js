/**
 * Machine-wide scheduler for checkout reservation.
 *
 * Production parallel write stays locked after Phase 0D FAIL.
 * Parallel read-only stays allowed. Unknown or incomplete setup stays sequential.
 * Mock isolation is not production enablement.
 */
import {
  allocateLeaseId,
  canOpenWrite,
  loadState,
  originalRoot,
  persistProjectPanel,
  quotaUsage,
  saveState,
  storeRootOf,
  withMachineLock,
} from './worktree-manager.js'

export const name = 'nda-harness-scheduler'
export const inject = []

import { PRODUCTION } from './production.js'
export { PRODUCTION }

export const DEFAULT_LIMITS = Object.freeze({
  maxConcurrentAgents: 4,
  maxParallelDevelopers: 2,
  maxWorktreesProject: 2,
  maxWorktreesMachine: 4,
  diskBudgetBytes: 10 * 1024 * 1024 * 1024,
  keepFreeBytes: 20 * 1024 * 1024 * 1024,
  staleAfterMs: 24 * 60 * 60 * 1000,
  setupTimeoutMs: 120_000,
})

const WRITE_ROLES = new Set(['implementer', 'developer'])

function limitsOf(project) {
  return { ...DEFAULT_LIMITS, ...(project?.limits || {}) }
}

function isWriteAssignment(assignment) {
  if (assignment?.write === false) return false
  if (assignment?.write === true) return true
  return WRITE_ROLES.has(assignment?.role)
}

function missingData(estimate, assignment = {}) {
  if (!estimate || typeof estimate !== 'object') return true
  const requiredNumbers = ['diskBytes', 'benefit', 'setupCost', 'mergeCost']
  if (requiredNumbers.some((key) => !Number.isFinite(Number(estimate[key])))) return true
  if (estimate.permissionsOk !== true && estimate.permissionsOk !== false) return true
  if (estimate.concurrencyOk !== true && estimate.concurrencyOk !== false) return true
  if (estimate.scopesSeparable !== true && estimate.scopesSeparable !== false) return true
  if (estimate.independent !== true && estimate.independent !== false) return true
  return false
}

function setupUnknown(project, assignment, estimate) {
  if (project?.setupKnown === false || estimate?.setupKnown === false) return true
  if (!isWriteAssignment(assignment)) return false
  if (estimate?.setupKnown !== true && project?.setupKnown !== true) return true
  const opened = canOpenWrite({
    testCommand: project?.testCommand || estimate?.testCommand,
    lockfile: project?.lockfile || estimate?.lockfile,
    packageManager: project?.packageManager || estimate?.packageManager,
    setupKnown: project?.setupKnown ?? estimate?.setupKnown,
  })
  return !opened.ok
}

function benefitEnough(estimate) {
  const benefit = Number(estimate.benefit)
  const cost = Number(estimate.setupCost) + Number(estimate.mergeCost)
  return Number.isFinite(benefit) && Number.isFinite(cost) && benefit > cost
}

function workItemKey(assignment) {
  return String(assignment?.workItemId || assignment?.assignmentId || '')
}

function findExistingLease(state, assignment) {
  return state.leases.find((item) => item.assignmentId === assignment.assignmentId
    && item.taskId === assignment.taskId
    && item.actor === assignment.actor)
}

export function panelState(project) {
  const storeRoot = storeRootOf(project)
  const state = loadState(storeRoot)
  const limits = limitsOf(project)
  const usedBytes = quotaUsage(state)
  persistProjectPanel(project, limits)
  return {
    quota: {
      usedBytes,
      remainingBytes: Math.max(0, limits.diskBudgetBytes - usedBytes),
      budgetBytes: limits.diskBudgetBytes,
    },
    fallback: state.fallback,
    checkouts: state.checkouts,
    leases: state.leases,
  }
}

export function reserve(project, assignment = {}, estimate = {}) {
  const storeRoot = storeRootOf(project)
  const limits = limitsOf(project)
  return withMachineLock(storeRoot, () => {
    const state = loadState(storeRoot)
    const write = isWriteAssignment(assignment)
    const existing = findExistingLease(state, assignment)
    if (existing) {
      return { mode: existing.mode, leaseId: existing.leaseId, reason: existing.reason }
    }

    const itemKey = workItemKey(assignment)
    const bound = itemKey ? state.actors[itemKey] : null
    if (bound && assignment.actor && bound !== assignment.actor) {
      const leaseId = allocateLeaseId()
      state.fallback = { mode: 'sequential', reason: 'work_item_actor_bound' }
      saveState(storeRoot, state)
      persistProjectPanel(project, limits)
      return { mode: 'sequential', leaseId, reason: 'work_item_actor_bound' }
    }

    let mode = 'sequential'
    let reason = 'sequential'

    if (missingData(estimate, assignment) && setupUnknown(project, assignment, estimate)) {
      reason = write ? 'unknown_setup' : 'missing_data'
    } else if (write && setupUnknown(project, assignment, estimate)) {
      reason = 'unknown_setup'
    } else if (missingData(estimate, assignment)) {
      reason = 'missing_data'
    } else if (estimate.permissionsOk === false) {
      reason = 'permissions'
    } else if (estimate.concurrencyOk === false) {
      reason = 'concurrency'
    } else if (estimate.independent === false || assignment.independent === false) {
      reason = 'not_independent'
    } else if (estimate.scopesSeparable === false) {
      reason = 'scope_overlap'
    } else if (!benefitEnough(estimate)) {
      reason = 'benefit_below_cost'
    } else {
      const usedBytes = quotaUsage(state)
      const need = (Number(estimate.diskBytes) || 0) + (Number(estimate.buildOutputBytes) || 0)
      const machineCheckouts = state.checkouts.length
      const projectCheckouts = state.checkouts.filter((item) => item.root === originalRoot(project)).length
      if (need > 0 && usedBytes + need > limits.diskBudgetBytes) {
        reason = 'quota'
      } else if (machineCheckouts >= limits.maxWorktreesMachine
          || projectCheckouts >= limits.maxWorktreesProject) {
        reason = write ? 'quota' : 'concurrency'
      } else if (write && PRODUCTION.parallelWrite !== true) {
        reason = 'parallel_write_locked'
        mode = 'sequential'
      } else if (!write && PRODUCTION.allowParallelReadOnly === true) {
        mode = 'parallel'
        reason = 'parallel_read_only'
      } else {
        reason = 'sequential'
      }
    }

    if (write && reason !== 'unknown_setup' && reason !== 'missing_data'
        && reason !== 'work_item_actor_bound' && PRODUCTION.parallelWrite !== true
        && mode !== 'parallel') {
      if (reason === 'sequential') reason = 'parallel_write_locked'
    }

    const usedBytes = quotaUsage(state)
    const need = (Number(estimate.diskBytes) || 0) + (Number(estimate.buildOutputBytes) || 0)
    const overQuota = need > 0 && usedBytes + need > limits.diskBudgetBytes
    if (overQuota) {
      mode = 'sequential'
      reason = 'quota'
    }

    const leaseId = allocateLeaseId()
    const counted = !overQuota
    const lease = {
      leaseId,
      taskId: assignment.taskId || '',
      assignmentId: assignment.assignmentId || '',
      workItemId: assignment.workItemId || '',
      actor: assignment.actor || '',
      sessionId: project?.sessionId || '',
      root: originalRoot(project),
      mode,
      reason,
      write,
      diskBytes: counted ? (Number(estimate.diskBytes) || 0) : 0,
      buildOutputBytes: counted ? (Number(estimate.buildOutputBytes) || 0) : 0,
      waitingReview: Boolean(estimate.waitingReview || assignment.waitingReview),
      references: 1,
      createdAt: Date.now(),
    }
    state.leases.push(lease)
    if (itemKey && assignment.actor && !state.actors[itemKey]) {
      state.actors[itemKey] = assignment.actor
    }
    if (counted && lease.waitingReview) {
      state.checkouts.push({
        leaseId,
        path: '',
        owner: 'harness',
        taskId: lease.taskId,
        workItemId: lease.workItemId,
        actor: lease.actor,
        references: 1,
        waitingReview: true,
        integrated: false,
        dirty: false,
        diskBytes: lease.diskBytes,
        buildOutputBytes: lease.buildOutputBytes,
        root: lease.root,
      })
    }
    state.fallback = { mode, reason }
    saveState(storeRoot, state)
    persistProjectPanel(project, limits)
    return { mode, leaseId, reason }
  })
}

export function apply() {
  /* Host reservation stays on the exported reserve() API. */
}
