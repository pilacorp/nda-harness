/**
 * Batch Decision: choose a sub-preset for each assigned task.
 *
 * Production Decision stays off until combo names are confirmed through a
 * local test gateway. Decision never grants permissions, combo, or tools.
 */
export const name = 'nda-harness-decision'
export const inject = []

import { PRODUCTION } from './production.js'
export { PRODUCTION }

export const VALID_PRESETS = Object.freeze([
  'explorer',
  'architect',
  'spec-author',
  'researcher',
  'developer',
  'spec-reviewer',
  'code-reviewer',
])

export const PRESET_COMBO = Object.freeze({
  explorer: 'Ask',
  architect: 'Plan',
  'spec-author': 'Plan',
  researcher: 'Research',
  developer: 'Implement',
  'spec-reviewer': 'Ask',
  'code-reviewer': 'Ask',
})

const DEFAULT_TIMEOUT_MS = 3000

function taskIdOf(task) {
  return String(task?.taskId || task?.task_id || '')
}

function assignmentIdOf(task) {
  return String(task?.assignmentId || task?.assignment_id || '')
}

function allowedPresets(batch) {
  const listed = Array.isArray(batch?.presets) ? batch.presets : VALID_PRESETS
  return listed.filter(preset => VALID_PRESETS.includes(preset))
}

function rulePreset(task, presets) {
  const stage = String(task?.stage || '')
  let preset = ''
  if (stage === 'spec_drafting') preset = 'spec-author'
  else if (stage === 'spec_review') preset = 'spec-reviewer'
  else if (stage === 'planning' || stage === 'implementing') preset = 'developer'
  else if (stage === 'implementation_review') preset = 'code-reviewer'
  else if (stage === 'intake' || task?.level === 'L0' || task?.readOnly === true) preset = 'explorer'
  if (preset && presets.includes(preset)) return preset
  return ''
}

function bindAssignment(batch, task, preset, source) {
  return {
    sessionId: batch.sessionId,
    taskId: taskIdOf(task),
    assignmentId: assignmentIdOf(task),
    revision: Number.isInteger(task?.revision) ? task.revision : batch.revision,
    preset,
    role: preset,
    source,
  }
}

function parseResponse(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function decisionPayload(batch, presets) {
  return {
    tasks: (batch.tasks || []).map(task => ({
      taskId: taskIdOf(task),
      goal: String(task?.goal || ''),
    })),
    presets: [...presets],
  }
}

function fallbackTasks(batch, presets, failedIds, reasons, sourceHint) {
  const assignments = []
  const unresolved = []
  for (const task of batch.tasks || []) {
    const id = taskIdOf(task)
    if (!failedIds.has(id)) continue
    const preset = rulePreset(task, presets)
    if (preset) {
      assignments.push(bindAssignment(batch, task, preset, 'rule'))
      reasons.push(`${id}: ${sourceHint} → rule`)
    } else {
      unresolved.push({
        sessionId: batch.sessionId,
        taskId: id,
        assignmentId: assignmentIdOf(task),
        revision: Number.isInteger(task?.revision) ? task.revision : batch.revision,
        reason: 'main',
      })
      reasons.push(`${id}: ${sourceHint} → rule → Main`)
    }
  }
  return { assignments, unresolved }
}

async function callTransport(transport, payload, signal, timeoutMs) {
  if (signal?.aborted) {
    const error = new Error('cancelled')
    error.code = 'cancelled'
    throw error
  }
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('timeout')
      error.code = 'timeout'
      reject(error)
    }, timeoutMs)
  })
  const abort = new Promise((_, reject) => {
    if (!signal) return
    const onAbort = () => {
      const error = new Error('cancelled')
      error.code = 'cancelled'
      reject(error)
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([Promise.resolve(transport(payload, signal)), timeout, abort])
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveBatch(batch, signal, options = {}) {
  const reasons = []
  const tasks = Array.isArray(batch?.tasks) ? batch.tasks : []
  const presets = allowedPresets(batch)
  const unresolvedAll = () => ({
    assignments: [],
    unresolved: tasks.map(task => ({
      sessionId: batch?.sessionId,
      taskId: taskIdOf(task),
      assignmentId: assignmentIdOf(task),
      revision: Number.isInteger(task?.revision) ? task.revision : batch?.revision,
      reason: reasons[0] || 'unresolved',
    })),
    reasons,
  })

  if (signal?.aborted) {
    reasons.push('cancelled')
    return unresolvedAll()
  }
  if (Number.isInteger(batch?.liveRevision) && batch.liveRevision !== batch.revision) {
    reasons.push('stale_revision')
    return unresolvedAll()
  }
  for (const task of tasks) {
    if (Number.isInteger(task?.revision) && Number.isInteger(batch?.revision) && task.revision !== batch.revision) {
      reasons.push('stale_revision')
      return unresolvedAll()
    }
  }

  const enableDecision = options.enableDecision === true
    || (options.enableDecision !== false && PRODUCTION.enableDecision === true && PRODUCTION.comboConfirmed === true)
  const transport = typeof options.transport === 'function' ? options.transport : null
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS

  let parsed = null
  let decisionFailed = ''
  if (enableDecision && transport) {
    try {
      const raw = await callTransport(transport, decisionPayload(batch, presets), signal, timeoutMs)
      parsed = parseResponse(raw)
      if (!parsed) decisionFailed = 'invalid_json'
    } catch (error) {
      decisionFailed = error?.code === 'timeout' ? 'timeout' : (error?.code === 'cancelled' ? 'cancelled' : 'decision_failed')
    }
  } else if (!enableDecision) {
    decisionFailed = 'decision_disabled'
  } else {
    decisionFailed = 'decision_unavailable'
  }

  if (decisionFailed === 'cancelled') {
    reasons.push('cancelled')
    return unresolvedAll()
  }

  const assignments = []
  const failed = new Set()
  const seen = new Map()
  if (parsed && Array.isArray(parsed.assignments) && !decisionFailed) {
    for (const item of parsed.assignments) {
      const id = String(item?.taskId || item?.task_id || '')
      seen.set(id, (seen.get(id) || 0) + 1)
    }
    const byId = new Map(tasks.map(task => [taskIdOf(task), task]))
    for (const task of tasks) {
      const id = taskIdOf(task)
      if (!id || !assignmentIdOf(task)) {
        failed.add(id)
        reasons.push(`${id || 'missing'}: invalid_id`)
        continue
      }
      const matches = parsed.assignments.filter(entry => String(entry?.taskId || entry?.task_id || '') === id)
      if (matches.length === 0) {
        failed.add(id)
        reasons.push(`${id}: missing`)
        continue
      }
      const valid = matches.find(entry => presets.includes(String(entry?.preset || entry?.role || '')))
      if (!valid) {
        failed.add(id)
        reasons.push(`${id}: invalid_role`)
        continue
      }
      if (matches.length > 1) reasons.push(`${id}: duplicate_id`)
      assignments.push(bindAssignment(batch, byId.get(id), String(valid.preset || valid.role), 'decision'))
    }
  } else {
    for (const task of tasks) failed.add(taskIdOf(task))
    if (decisionFailed) reasons.push(decisionFailed)
  }

  const fallback = fallbackTasks(batch, presets, failed, reasons, decisionFailed || 'invalid')
  return {
    assignments: [...assignments, ...fallback.assignments],
    unresolved: fallback.unresolved,
    reasons,
  }
}

export async function confirmComboNames(url) {
  const target = String(url || '')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?\//.test(target) && !/^http:\/\/localhost(?::\d+)?\//.test(target)) {
    return { combos: [], productionEnabled: false, reason: 'loopback_required' }
  }
  const response = await fetch(target)
  const body = await response.json()
  const combos = Array.isArray(body?.combos) ? body.combos.map(String) : []
  return {
    combos,
    productionEnabled: false,
    comboConfirmed: false,
  }
}

export function apply() {
  // Production Decision stays disabled. Host registration does not call a model.
}
