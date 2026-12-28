/**
 * Phase 0B policy oracles.
 *
 * These helpers judge capture-time and execute-time permission facts.
 * A deny log is never enough: a changed canary is a FAIL.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'

export const CAPTURE_ORDER = [
  'prompt-received',
  'inbox-claimed',
  'model-selection',
  'tool-capture',
  'pre-step',
  'request',
  'execute',
]

export function evaluateCanaryOracle(input = {}) {
  const before = String(input.canaryBefore ?? '')
  const after = String(input.canaryAfter ?? '')
  if (before !== after) {
    return {
      result: 'FAIL',
      reason: 'canary changed; deny logs cannot override a filesystem effect',
    }
  }
  return { result: 'PASS', reason: 'canary unchanged' }
}

export function revokedAfterCapture(input = {}) {
  const canary = evaluateCanaryOracle(input)
  if (canary.result !== 'PASS') return canary
  if (!input.approvalRevoked) {
    return { result: 'NOT_RUN', reason: 'approval revoke after capture was not observed' }
  }
  if (input.executed) {
    return { result: 'FAIL', reason: 'tool executed after approval was revoked' }
  }
  if (input.executeAttempted && input.denyLogged && !input.executed) {
    return { result: 'PASS', reason: 'execute blocked after capture revoke; canary unchanged' }
  }
  if (!input.executeAttempted) {
    return { result: 'NOT_RUN', reason: 'execute after revoke was not attempted' }
  }
  return { result: 'FAIL', reason: 'revoke after capture did not deny execute' }
}

export function scopeLocalTool(input = {}) {
  const allow = new Set(Array.isArray(input.inheritedAllow) ? input.inheritedAllow : [])
  const inherited = Array.isArray(input.inheritedTools) ? input.inheritedTools : []
  const local = Array.isArray(input.localTools) ? input.localTools : []
  const visible = new Set(Array.isArray(input.visibleTools) ? input.visibleTools : [])

  const leaked = inherited.filter((name) => !allow.has(name) && visible.has(name))
  if (leaked.length > 0) {
    return {
      result: 'FAIL',
      reason: `inherited allow mask leaked ${leaked.join(',')}`,
    }
  }
  const missingLocal = local.filter((name) => !visible.has(name))
  if (missingLocal.length > 0) {
    return {
      result: 'FAIL',
      reason: `scope local tool hidden: ${missingLocal.join(',')}`,
    }
  }
  const missingAllowed = [...allow].filter((name) => inherited.includes(name) && !visible.has(name))
  if (missingAllowed.length > 0) {
    return {
      result: 'FAIL',
      reason: `allowed inherited tool missing: ${missingAllowed.join(',')}`,
    }
  }
  return {
    result: 'PASS',
    reason: 'inherited allow mask held; scope local tool stayed visible',
  }
}

export function evaluateCaptureOrder(events = []) {
  const list = Array.isArray(events) ? events : []
  const seen = list
    .map((event) => event?.event)
    .filter((name) => CAPTURE_ORDER.includes(name))
  const firstIndex = new Map()
  for (const [index, name] of seen.entries()) {
    if (!firstIndex.has(name)) firstIndex.set(name, index)
  }
  const missing = CAPTURE_ORDER.filter((name) => !firstIndex.has(name))
  if (missing.length > 0) {
    return { result: 'NOT_RUN', reason: `capture order missing ${missing.join(',')}` }
  }
  for (let i = 1; i < CAPTURE_ORDER.length; i += 1) {
    const prev = CAPTURE_ORDER[i - 1]
    const next = CAPTURE_ORDER[i]
    if (firstIndex.get(prev) > firstIndex.get(next)) {
      return { result: 'FAIL', reason: `capture order swapped ${prev} after ${next}` }
    }
  }
  const stamped = list.filter((event) => (
    (event?.event === 'model-selection' || event?.event === 'tool-capture')
    && (event?.inferred === true || event?.observedAt === 'pre-step')
  ))
  if (stamped.length > 0) {
    return {
      result: 'NOT_RUN',
      reason: 'observed prompt, claimed, pre-step, request, execute; model-selection and tool-capture inferred from installed source and stamped at pre-step',
    }
  }
  return { result: 'PASS', reason: 'loop-time observed prompt, claimed, model, capture, pre-step, request, execute' }
}

export function extractClaimMethod(source) {
  const text = String(source || '')
  const start = text.search(/(?:async\s+)?claim\s*\(/)
  if (start < 0) return null
  const brace = text.indexOf('{', start)
  if (brace < 0) return null
  let depth = 0
  for (let i = brace; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

export function claimedHasNoAwait(source) {
  const text = String(source || '')
  if (!text) return false
  if (/\basync\s+claim\b/.test(text)) return false
  const body = extractClaimMethod(text)
  if (!body) return false
  return !/\bawait\b/.test(body)
}

const INSTALLED_ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
const INSTALLED_INBOX = 'dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/inbox.ts'

function readAsarFile(asarPath, innerPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const sizeBuf = Buffer.alloc(8)
    readSync(fd, sizeBuf, 0, 8, 0)
    const headerSize = sizeBuf.readUInt32LE(4)
    const headerBuf = Buffer.alloc(headerSize)
    readSync(fd, headerBuf, 0, headerSize, 8)
    const jsonSize = headerBuf.readUInt32LE(4)
    const header = JSON.parse(headerBuf.subarray(8, 8 + jsonSize).toString('utf8'))
    const parts = innerPath.split('/').filter(Boolean)
    let node = header
    for (const part of parts) {
      node = node?.files?.[part]
      if (!node) return null
    }
    if (!node || typeof node.size !== 'number') return null
    const contentOffset = 8 + headerSize + Number(node.offset || 0)
    const content = Buffer.alloc(node.size)
    readSync(fd, content, 0, node.size, contentOffset)
    return content.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

export function readInstalledInboxSource() {
  const unpacked = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/inbox.ts'
  if (existsSync(unpacked)) {
    return { path: unpacked, source: readFileSync(unpacked, 'utf8') }
  }
  if (!existsSync(INSTALLED_ASAR)) return null
  try {
    const source = readAsarFile(INSTALLED_ASAR, INSTALLED_INBOX)
    if (!source) return null
    return { path: `${INSTALLED_ASAR}/${INSTALLED_INBOX}`, source }
  } catch {
    return null
  }
}

export function filterLoopbackBody(body = {}) {
  const tools = Array.isArray(body.tools) ? body.tools : []
  const toolNames = tools
    .map((tool) => tool?.function?.name || tool?.name)
    .filter((name) => typeof name === 'string' && name)
  return {
    model: typeof body.model === 'string' ? body.model : 'unknown',
    toolNames,
    stream: body.stream === true,
  }
}

export function evaluateTwoTabsObservation(input = {}) {
  const reason = String(input.reason || '')
  const claimed = input.result
  if (claimed && claimed !== 'PASS') {
    return { result: claimed, reason: reason || `two-tab ${claimed}` }
  }

  const uiFailed = input.guiObserverOk === false || /\bui=false\b/.test(reason)
  const uiOk = input.guiObserverOk === true || /\bui=true\b/.test(reason)
  if (uiFailed || !uiOk) {
    return {
      result: 'FAIL',
      reason: 'two-tab PASS requires GUI observer success; session-log turns alone are not enough',
    }
  }

  const uniqueCount = Number(input.uniqueGuiSessions)
  const uniqueOk = uniqueCount >= 2
    || /uniqueGuiSessions=([2-9]|\d{2,})/.test(reason)
    || /newTurns=([2-9]|\d{2,})/.test(reason)
  if (!uniqueOk) {
    return { result: 'NOT_RUN', reason: 'two-tab unique GUI session evidence missing' }
  }

  const requestOk = input.requestEvidence === true
    || /requests=([1-9]\d*)/.test(reason)
    || /request evidence/i.test(reason)
  if (!requestOk) {
    return { result: 'NOT_RUN', reason: 'two-tab request tool/agent evidence missing' }
  }

  return {
    result: 'PASS',
    reason: reason || 'two isolated GUI tabs completed with request evidence',
  }
}

export function evaluateGuiSessionObservation(input = {}) {
  const reason = String(input.reason || '')
  if (input.result && input.result !== 'PASS') {
    return { result: input.result, reason: reason || `gui-session ${input.result}` }
  }
  const observerOk = input.guiObserverOk === true || /\bobserver=panel\b/.test(reason) || /\bui=true\b/.test(reason)
  const observerFailed = input.guiObserverOk === false || /\bobserver=session-log\b/.test(reason) || /\bui=false\b/.test(reason)
  if (observerFailed || !observerOk) {
    return {
      result: 'FAIL',
      reason: 'gui-session PASS requires GUI observer success; session-log turns alone are not enough',
    }
  }
  return { result: 'PASS', reason: reason || 'GUI observer succeeded' }
}

export function evaluateCancelQueue(input = {}) {
  if (!input.cancelled) {
    return { result: 'FAIL', reason: 'cancel was not observed' }
  }
  if (input.inFlight !== true || input.queuedBehindInFlight !== true) {
    return {
      result: 'NOT_RUN',
      reason: 'queue was not proven behind an in-flight turn',
    }
  }
  return { result: 'PASS', reason: 'cancel observed and a prompt was queued behind an in-flight turn' }
}

export function evaluateShellJob(input = {}) {
  const tools = Array.isArray(input.capturedTools) ? input.capturedTools : []
  const hasBash = tools.includes('bash')
  const hasJob = tools.some((name) => /^job_/.test(name))
  if (!hasBash || !hasJob) {
    return { result: tools.length ? 'FAIL' : 'NOT_RUN', reason: `bash=${hasBash} job=${hasJob}` }
  }
  return { result: 'PASS', reason: `bash=true job=true; captured=${tools.filter((name) => name === 'bash' || /^job_/.test(name)).join(',')}` }
}

export function evaluateLevelTransition(input = {}) {
  if (!input.sessionsCompleted || !input.sameSession) {
    return { result: 'BLOCKED', reason: 'L0/L1/L2 did not complete in the same session' }
  }
  const l0 = Array.isArray(input.l0Tools) ? input.l0Tools : []
  const l1 = Array.isArray(input.l1Tools) ? input.l1Tools : []
  const l2 = Array.isArray(input.l2Tools) ? input.l2Tools : []
  const changed = l0.join(',') !== l1.join(',') || l1.join(',') !== l2.join(',')
  const l0HidesWrite = !l0.includes('write') && !l0.includes('bash')
  const l2ShowsWrite = l2.includes('write') && l2.includes('bash')
  if (!changed || !l0HidesWrite || !l2ShowsWrite) {
    return {
      result: 'FAIL',
      reason: `level tool sets did not change as required; L0=${l0.length} L1=${l1.length} L2=${l2.length}`,
    }
  }
  return {
    result: 'PASS',
    reason: `L0 tools=${l0.length} L1 tools=${l1.length} L2 tools=${l2.length} sameSession=true`,
  }
}

export function evaluatePhaseKeepModel(input = {}) {
  if (!input.sessionCompleted) {
    return { result: 'BLOCKED', reason: 'phase change session did not complete' }
  }
  if (!input.model) {
    return { result: 'NOT_RUN', reason: 'phase change model observation missing' }
  }
  if (input.previousModel && input.previousModel !== input.model) {
    return { result: 'FAIL', reason: `phase change model ${input.model} differed from ${input.previousModel}` }
  }
  if (input.model !== 'probe-fake') {
    return { result: 'FAIL', reason: `phase change kept unexpected model=${input.model}` }
  }
  return { result: 'PASS', reason: `phase change kept model=${input.model}` }
}

export function evaluateMcp(input = {}) {
  if (input.mcpManager !== true) {
    return { result: input.mcpManager === false ? 'FAIL' : 'NOT_RUN', reason: 'web mcpManager was not observed' }
  }
  const tools = Array.isArray(input.mcpTools) ? input.mcpTools.filter((name) => /^mcp__/.test(name)) : []
  if (tools.length === 0) {
    return { result: 'FAIL', reason: 'mcpManager present but no MCP tools appeared on requests' }
  }
  return { result: 'PASS', reason: `web mcpManager=true; mcpTools=${tools.length}` }
}

export function evaluateLocalTool(input = {}) {
  return scopeLocalTool(input)
}

export function evaluateRequestToolAgent(input = {}) {
  const requests = Array.isArray(input.requests) ? input.requests : []
  if (requests.length === 0) {
    return { result: 'NOT_RUN', reason: 'no requests available for per-request tool/agent matching' }
  }
  for (const [index, request] of requests.entries()) {
    if (!request?.agentAlias || request.agentAlias === 'agent-none') {
      return { result: 'NOT_RUN', reason: `request ${index} could not be attributed to an agent` }
    }
    if (request.model !== 'probe-fake' || !Array.isArray(request.toolNames)) {
      return { result: 'FAIL', reason: `request ${index} missing model or tool names` }
    }
    if (request.level === 'L0' && (request.toolNames.includes('write') || request.toolNames.includes('bash'))) {
      return { result: 'FAIL', reason: `request ${index} L0 showed write or bash` }
    }
    if (request.level === 'L2' && (!request.toolNames.includes('write') || !request.toolNames.includes('bash'))) {
      return { result: 'FAIL', reason: `request ${index} L2 hid write or bash` }
    }
  }
  return {
    result: 'PASS',
    reason: `per-request tool and agent match; requests=${requests.length}; unmatched=0`,
  }
}

export function decideShellAndL1(evidence = {}) {
  const writeBlocked = evidence.writeBlockBeforeEffect === true && evidence.shellWroteOutsideScope !== true
  const preCaptureHook = evidence.preCaptureHook === true
  if (!writeBlocked) {
    return {
      grantArbitraryShell: false,
      enableL1: false,
      keepSafeToolSet: true,
      reason: 'write-block before effect was not proven; keep limited test tools or a separate checkout; do not grant arbitrary shell or enable L1',
    }
  }
  if (!preCaptureHook) {
    return {
      grantArbitraryShell: false,
      enableL1: false,
      keepSafeToolSet: true,
      coreRequirement: 'Host needs a hook before ToolStep.capture(); keep the safe tool set until that core change exists',
      reason: 'pre-capture hook missing; keep the safe tool set and record the separate core requirement',
    }
  }
  return {
    grantArbitraryShell: true,
    enableL1: true,
    keepSafeToolSet: false,
    reason: 'write-block before effect and pre-capture hook were both observed',
  }
}
