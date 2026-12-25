/**
 * Phase 0E cache-usage oracles.
 *
 * Missing cache usage is unknown, never a hit. Cache hit stays NOT_RUN
 * without a real gateway. Loopback fake-model usage cannot PASS a Desktop
 * cache-hit observation.
 */

function cachedTokens(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  if (Number.isFinite(usage.cached_tokens)) return usage.cached_tokens
  if (Number.isFinite(usage.cache_read_input_tokens)) return usage.cache_read_input_tokens
  if (Number.isFinite(usage.prompt_cache_hit_tokens)) return usage.prompt_cache_hit_tokens
  const details = usage.prompt_tokens_details
  if (details && Number.isFinite(details.cached_tokens)) return details.cached_tokens
  return undefined
}

export function cacheUsageMissingIsUnknown(input = {}) {
  const tokens = cachedTokens(input.usage)
  if (tokens === undefined) {
    return {
      result: 'PASS',
      cacheHit: 'unknown',
      reason: 'cacheUsageMissingIsUnknown; missing cache usage is unknown',
    }
  }
  if (tokens > 0) {
    return {
      result: 'PASS',
      cacheHit: true,
      reason: `cache usage present; cached_tokens=${tokens}`,
    }
  }
  return {
    result: 'PASS',
    cacheHit: false,
    reason: 'cache usage present; cached_tokens=0',
  }
}

export function evaluateCacheHit(input = {}) {
  if (input.realGateway !== true) {
    return {
      result: 'NOT_RUN',
      cacheHit: 'unknown',
      reason: 'cache hit NOT_RUN; no real gateway',
    }
  }
  const usage = cacheUsageMissingIsUnknown(input)
  if (usage.cacheHit === 'unknown') {
    return {
      result: 'NOT_RUN',
      cacheHit: 'unknown',
      reason: 'cache hit NOT_RUN; real gateway usage missing',
    }
  }
  return {
    result: 'PASS',
    cacheHit: usage.cacheHit,
    reason: usage.reason,
  }
}

export function evaluateCacheHitReason(reason, result) {
  const text = String(reason || '')
  if (result === 'PASS' && !/real gateway/i.test(text)) {
    return { result: 'FAIL', reason: 'cache-hit PASS requires a real gateway' }
  }
  if (result === 'PASS' && /loopback|fake model|no real gateway/i.test(text)) {
    return { result: 'FAIL', reason: 'cache-hit PASS cannot use a loopback fake model' }
  }
  if (result === 'NOT_RUN' && !/gateway|NOT_RUN|cache hit/i.test(text)) {
    return { result: 'NOT_RUN', reason: 'cache-hit NOT_RUN requires a no-real-gateway reason' }
  }
  return { result: result || 'NOT_RUN', reason: text }
}
