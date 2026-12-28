/**
 * Phase 6 trace aggregation.
 *
 * Groups by build, task, physical model, arm, cache, and recall.
 * Missing usage stays unknown. Combo or route labels are not physical
 * model ids. Usage token counts stay. Prompts, code, credentials, auth
 * tokens, and headers are dropped.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const COMBO_OR_ROUTE = new Set(['implement', 'review', 'explore', 'plan'])
const DROP_KEYS = new Set([
  'prompt',
  'prompts',
  'code',
  'credential',
  'credentials',
  'authToken',
  'auth_token',
  'authorization',
  'headers',
  'header',
  'apiKey',
  'api_key',
  'secret',
  'secrets',
  'password',
  'token',
])

function finiteNumber(value) {
  return Number.isFinite(value) ? value : undefined
}

function inputTokens(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  if (finiteNumber(usage.prompt_tokens) !== undefined) return usage.prompt_tokens
  if (finiteNumber(usage.input_tokens) !== undefined) return usage.input_tokens
  if (finiteNumber(usage.inputTokens) !== undefined) return usage.inputTokens
  return undefined
}

function cachedTokens(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  if (finiteNumber(usage.cached_tokens) !== undefined) return usage.cached_tokens
  if (finiteNumber(usage.cache_read_input_tokens) !== undefined) return usage.cache_read_input_tokens
  if (finiteNumber(usage.prompt_cache_hit_tokens) !== undefined) return usage.prompt_cache_hit_tokens
  if (finiteNumber(usage.cachedTokens) !== undefined) return usage.cachedTokens
  const details = usage.prompt_tokens_details
  if (details && finiteNumber(details.cached_tokens) !== undefined) return details.cached_tokens
  return undefined
}

export function missingUsageIsUnknown(input = {}) {
  const usage = input.usage
  const inputCount = inputTokens(usage)
  const cachedCount = cachedTokens(usage)
  const missingUsage = !usage || typeof usage !== 'object'
  const claimedHit = input.claimedCacheHit === true || input.cacheHit === true
  const result = {
    inputTokens: inputCount === undefined ? 'unknown' : inputCount,
    cachedTokens: cachedCount === undefined ? 'unknown' : cachedCount,
    cacheHit: 'unknown',
  }
  if (missingUsage || cachedCount === undefined || (claimedHit && cachedCount === undefined)) {
    result.cacheHit = 'unknown'
    return result
  }
  result.cacheHit = cachedCount > 0
  return result
}

function comboOrRoute(row = {}) {
  return String(row.combo || row.route || '')
}

export function physicalModelId(row = {}) {
  const explicit = String(row.physicalModel || row.physical_model || '').trim()
  if (explicit) return explicit
  const model = String(row.model || '').trim()
  if (!model) return ''
  const combo = comboOrRoute(row)
  if (COMBO_OR_ROUTE.has(model) || (combo && model === combo)) return ''
  return model
}

export function mixedPhysicalModelsRejected(rows = []) {
  const physicalModels = [...new Set(
    (Array.isArray(rows) ? rows : []).map((row) => physicalModelId(row)).filter(Boolean),
  )]
  if (physicalModels.length > 1) {
    return {
      accepted: false,
      physicalModels,
      reason: `mixed physical models rejected: ${physicalModels.join(', ')}`,
    }
  }
  return {
    accepted: true,
    physicalModels,
    reason: physicalModels.length === 1
      ? `same physical model ${physicalModels[0]}`
      : 'no physical model id; combo or route labels are not physical models',
  }
}

function shouldDropKey(key) {
  const lowered = String(key || '')
  if (DROP_KEYS.has(lowered) || DROP_KEYS.has(lowered.toLowerCase())) return true
  const compact = lowered.toLowerCase().replace(/[^a-z]/g, '')
  if (compact.includes('credential') || compact.includes('secret') || compact.includes('password')) return true
  if (compact.includes('header')) return true
  if (compact.includes('prompt') || compact === 'code') return true
  if (compact.includes('authtoken') || compact === 'authorization') return true
  return false
}

export function redactRecord(value) {
  if (Array.isArray(value)) return value.map((item) => redactRecord(item))
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, nested] of Object.entries(value)) {
    if (shouldDropKey(key)) continue
    out[key] = redactRecord(nested)
  }
  return out
}

function groupKey(row) {
  const task = row.task || row.taskAlias || row.task_alias || 'task-none'
  const cache = row.cache || row.cacheStatus || 'unknown'
  const recall = row.recall || row.recallStatus || 'unknown'
  return [
    row.build || 'unknown',
    task,
    physicalModelId(row) || 'unknown',
    row.arm || 'unknown',
    cache,
    recall,
  ].join('\u0001')
}

function mergeUsage(events) {
  const present = events.map((event) => missingUsageIsUnknown(event))
  const withInput = present.filter((item) => item.inputTokens !== 'unknown')
  const withCached = present.filter((item) => item.cachedTokens !== 'unknown')
  const last = present[present.length - 1] || missingUsageIsUnknown({})
  return {
    inputTokens: withInput.length ? withInput[withInput.length - 1].inputTokens : 'unknown',
    cachedTokens: withCached.length ? withCached[withCached.length - 1].cachedTokens : 'unknown',
    cacheHit: (withCached.length ? withCached[withCached.length - 1].cacheHit : last.cacheHit),
  }
}

export function aggregateTraces(events = []) {
  const groups = new Map()
  for (const event of Array.isArray(events) ? events : []) {
    const key = groupKey(event)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(event)
  }
  const rows = []
  for (const group of groups.values()) {
    const first = group[0]
    const usage = mergeUsage(group)
    const claimedMissing = group.some((event) => (event.claimedCacheHit === true || event.cacheHit === true)
      && cachedTokens(event.usage) === undefined)
    rows.push(redactRecord({
      build: first.build || 'unknown',
      task: first.task || first.taskAlias || first.task_alias || 'task-none',
      physicalModel: physicalModelId(first) || 'unknown',
      combo: first.combo || '',
      route: first.route || '',
      arm: first.arm || 'unknown',
      cache: first.cache || first.cacheStatus || 'unknown',
      recall: first.recall || first.recallStatus || 'unknown',
      sampleCount: group.length,
      inputTokens: usage.inputTokens,
      cachedTokens: usage.cachedTokens,
      cacheHit: claimedMissing ? 'unknown' : usage.cacheHit,
      p50: null,
      p95: null,
      p50p95: 'uncomputed',
    }))
  }
  return rows
}

export function readJsonl(path) {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function main(argv) {
  const compare = argv.includes('--compare')
  const path = argv.find((arg) => arg !== '--compare')
  if (!path) {
    process.stderr.write('usage: report.mjs <trace.jsonl> [--compare]\n')
    process.exit(2)
  }
  const events = readJsonl(path)
  if (compare) {
    const mixed = mixedPhysicalModelsRejected(events)
    if (!mixed.accepted) {
      process.stderr.write(`${mixed.reason}\n`)
      process.exit(1)
    }
  }
  const rows = aggregateTraces(events)
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) main(process.argv.slice(2))
