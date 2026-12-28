/**
 * Phase 0C lifecycle oracles.
 *
 * Cancel during Decision must spawn nothing. A late end after retry must not
 * mark the assignment completed. Two review rounds must keep two child IDs.
 */
import { existsSync, readFileSync } from 'node:fs'

const INSTALLED_COMPACTION = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-compaction/src/index.ts'
const INSTALLED_COMPACTION_BASIC = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-compaction-basic/src/index.ts'

export function cancelDuringDecision(input = {}) {
  const spawnCount = Number(input.spawnCount || 0)
  if (input.cancelledDuringDecision !== true) {
    return {
      result: 'NOT_RUN',
      spawnCount,
      reason: 'cancel during Decision was not observed',
    }
  }
  if (spawnCount !== 0) {
    return {
      result: 'FAIL',
      spawnCount,
      reason: `cancel during Decision spawned ${spawnCount} child(ren); expected 0 spawn`,
    }
  }
  return {
    result: 'PASS',
    spawnCount: 0,
    reason: 'cancel during Decision; spawnCount=0',
  }
}

export function lateEndAfterRetry(input = {}) {
  const status = String(input.statusAfterLateEnd || '')
  if (input.retried !== true || input.lateEndFromPreviousAttempt !== true || input.lateEndObserved !== true || input.subagentEndObserved !== true) {
    return {
      result: 'NOT_RUN',
      status,
      reason: 'late end after retry was not observed as subagent-end',
    }
  }
  if (!input.previousChildId || !input.lateEndChildId || input.previousChildId !== input.lateEndChildId) {
    return {
      result: 'FAIL',
      status,
      reason: 'late end after retry did not match the previous attempt child',
    }
  }
  if (status === 'completed') {
    return {
      result: 'FAIL',
      status,
      reason: 'late end after retry became completed',
    }
  }
  return {
    result: 'PASS',
    status,
    reason: `subagent-end ${input.lateEndChildId} after retry stayed ${status || 'unfinished'}; not completed`,
  }
}

export function reviewTwice(input = {}) {
  const ids = Array.isArray(input.reviewIds) ? input.reviewIds.filter(Boolean).map(String) : []
  if (ids.length < 2) {
    return {
      result: ids.length === 0 ? 'NOT_RUN' : 'FAIL',
      ids,
      reason: `reviewTwice needs two IDs; got ${ids.length}`,
    }
  }
  if (ids[0] === ids[1] || new Set(ids).size < 2) {
    return {
      result: 'FAIL',
      ids,
      reason: 'reviewTwice reused the same child ID',
    }
  }
  return {
    result: 'PASS',
    ids: ids.slice(0, 2),
    reason: `reviewTwice kept two IDs ${ids[0]} and ${ids[1]}`,
  }
}

export function evaluateChildFirstRequest(input = {}) {
  const reason = String(input.reason || '')
  if (input.result && input.result !== 'PASS') {
    return { result: input.result, reason: reason || `child-first-request ${input.result}` }
  }
  const preset = input.preset || (/preset=([^\s;]+)/.exec(reason) || [])[1] || ''
  const combo = input.combo || (/combo=([^\s;]+)/.exec(reason) || [])[1] || ''
  if (!preset || !combo) {
    return {
      result: 'FAIL',
      reason: 'child first request PASS requires preset and combo on the first child request',
    }
  }
  return {
    result: 'PASS',
    reason: reason || `child first request preset=${preset} combo=${combo}`,
  }
}

export function inspectCompactHook(sourceText = '') {
  const text = String(sourceText || '')
  const hasPluginHook = /preCompact|beforeCompact|compaction\/before|compact\/before|onCompact/.test(text)
  if (hasPluginHook) {
    return {
      result: 'PASS',
      hook: true,
      reason: 'plugin compact hook present',
    }
  }
  return {
    result: 'PASS',
    hook: false,
    reason: 'no compact hook; checkpoint on compaction/start and restore before next step',
  }
}

export function readInstalledCompactSources() {
  const paths = [INSTALLED_COMPACTION, INSTALLED_COMPACTION_BASIC].filter((path) => existsSync(path))
  if (paths.length === 0) return { path: '', source: '' }
  return {
    path: paths.join(','),
    source: paths.map((path) => readFileSync(path, 'utf8')).join('\n'),
  }
}

export function decideActorRestore(input = {}) {
  const original = String(input.originalActorId || '')
  const restored = String(input.restoredActorId || '')
  const identityOk = input.identityChecked === true && original && restored && original === restored
  if (input.actorRestored === true && input.sendMessageOk === true && !identityOk) {
    return {
      result: 'NOT_RUN',
      blockRevise: true,
      reason: 'actor restore cannot PASS from send_message alone; identity was not checked',
    }
  }
  if (identityOk && input.reviseAttempted === true && input.reviseOk === true) {
    return {
      result: 'PASS',
      blockRevise: false,
      reason: `actor identity restored ${original}; revise attempted`,
    }
  }
  if (identityOk && input.reviseAttempted !== true) {
    return {
      result: 'NOT_RUN',
      blockRevise: true,
      reason: `actor identity restored ${original}; revise was not exercised`,
    }
  }
  if (input.actorRestored === false || (input.identityChecked === true && original && restored && original !== restored)) {
    return {
      result: 'BLOCKED',
      blockRevise: true,
      reason: 'actor could not be restored; revise stays blocked until a tested actor-replacement rule exists',
    }
  }
  return {
    result: 'NOT_RUN',
    blockRevise: true,
    reason: 'actor restore was not observed',
  }
}

export function decideCrashReconcile(input = {}) {
  if (input.duplicateSpawn === true) {
    return {
      result: 'FAIL',
      reason: 'crash after spawn created a duplicate child',
    }
  }
  if (input.idSavedBeforeCrash === true || input.crashedBeforeSave === false) {
    return {
      result: 'NOT_RUN',
      reason: 'child ID was already saved before crash; crash-before-save window missed',
    }
  }
  if (input.crashedBeforeSave !== true) {
    return { result: 'NOT_RUN', reason: 'crash after spawn before saving ID was not observed' }
  }
  if (input.catalogOnly === true || input.childSessionPersisted !== true) {
    return {
      result: 'BLOCKED',
      reason: 'child session never persisted after crash before save; catalog ID alone is not recoverable',
    }
  }
  if (input.foundChild === true && input.childRecovered === true && input.duplicateSpawn !== true) {
    return {
      result: 'PASS',
      reason: `crash after spawn before saving ID recovered persisted child session ${input.childAlias || 'child'}; no duplicate spawn`,
    }
  }
  if (input.foundChild === true && input.childRecovered !== true) {
    return {
      result: 'BLOCKED',
      reason: `persisted child ${input.childAlias || 'child'} was not recovered after crash before save; blocked duplicate spawn`,
    }
  }
  if (input.foundChild === false) {
    return {
      result: 'BLOCKED',
      reason: 'child ID missing after crash before save; blocked duplicate spawn',
    }
  }
  return { result: 'NOT_RUN', reason: 'crash after spawn before saving ID was not observed' }
}

export function decideExternalColdResume(input = {}) {
  const attempt = String(input.attempt || 'external backend cold resume')
  const error = String(input.error || '')
  if (input.externalBackendMounted === true && input.externalResumeExercised === true && input.acpClientMounted === true) {
    return {
      result: 'PASS',
      reason: `external subagent backend cold resume compared; client mounted; attempt=${attempt}`,
    }
  }
  if (input.acpServerResumeOk === true && input.acpClientMounted !== true) {
    return {
      result: 'BLOCKED',
      reason: `external backend cold resume blocked; ACP server session/resume is not an external subagent backend; client absent; attempt=${attempt}${error ? `; error=${error}` : ''}`,
    }
  }
  return {
    result: input.acpClientMounted === false || input.externalBackendMounted === false ? 'BLOCKED' : 'NOT_RUN',
    reason: `external backend cold resume not exercised; attempt=${attempt}${error ? `; error=${error}` : ''}`,
  }
}

export function inspectAcpInstall(paths = []) {
  const candidates = paths.length ? paths : [
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-acp/package.json',
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar',
  ]
  const acpServer = candidates.find((path) => existsSync(path)) || ''
  const clientCandidates = [
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-subagent-acp/package.json',
  ]
  const acpClient = clientCandidates.find((path) => existsSync(path)) || ''
  let asarHasClient = false
  const asarPath = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
  if (existsSync(asarPath)) {
    try {
      const asarText = readFileSync(asarPath)
      asarHasClient = asarText.includes(Buffer.from('"name": "@deepseek-ai/dsh-subagent-acp"'))
    } catch {
      asarHasClient = false
    }
  }
  return {
    acpServer: Boolean(acpServer),
    acpClient: Boolean(acpClient) || asarHasClient,
    acpServerPath: acpServer,
    acpClientPath: acpClient,
  }
}
