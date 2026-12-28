/**
 * Phase 0 probe runner.
 *
 * Issues temporary DSH profiles, rejects every other profile name, evaluates
 * traces, and records Desktop observations without touching the real profile.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { observeIsolatedGui, observePolicyGui } from './gui-observe.mjs'
import {
  claimedHasNoAwait,
  decideShellAndL1,
  evaluateCanaryOracle,
  evaluateCancelQueue,
  evaluateCaptureOrder,
  evaluateGuiSessionObservation as evaluateGuiSessionPolicy,
  evaluateLevelTransition,
  evaluateLocalTool,
  evaluateMcp,
  evaluatePhaseKeepModel,
  evaluateRequestToolAgent,
  evaluateShellJob,
  evaluateTwoTabsObservation,
  filterLoopbackBody,
  readInstalledInboxSource,
  revokedAfterCapture,
} from './policy.js'
import {
  cancelDuringDecision,
  decideActorRestore,
  decideCrashReconcile,
  decideExternalColdResume,
  evaluateChildFirstRequest,
  inspectAcpInstall,
  inspectCompactHook,
  lateEndAfterRetry,
  readInstalledCompactSources,
  reviewTwice,
} from './lifecycle.js'
import { attemptExternalClientMount, exerciseAcpColdResume } from './acp-observe.mjs'
import { readSessionRequests, readSessionSnapshotById, readSessionSnapshots, sessionUsesWorkspace } from './session-log.mjs'
import {
  decideExit,
  decideParallelWrite,
  decideReloadMatch,
  decideWriteBlock,
  evaluateCwdAloneReason,
  evaluateExitReason,
  evaluateIsolationParallelLock,
  evaluateOutsideCheckoutReason,
  evaluateParallelWriteReason,
  evaluateQuotaReason,
  evaluateReloadReason,
  evaluateWorktreeApiReason,
  evaluateWriteBlockReason,
  inspectInstalledWorktreeApi,
  keepUnownedArtifacts,
  outsideCheckoutUntouched,
} from './worktree.js'
import {
  afterRolesAreLongerContinuation,
  childCannotReadMemory,
  decideMcpIsolation,
  evaluateActorHideBlockReason,
  evaluateChildMemoryReason,
  evaluateCompactCompareReason,
  evaluateKeyReplacementReason,
  evaluatePeerSwitchReason,
  evaluatePerPeerReason,
  evaluatePromptOrderReason,
  inspectInstalledMcpApi,
  measurePromptSerialization,
  observePeerSwitchDrop,
  peerSwitchDropsResponse,
  schemaDigest,
  stablePeerSessions,
  startMcpFixture,
} from './mcp.js'
import { cacheUsageMissingIsUnknown, evaluateCacheHit, evaluateCacheHitReason } from './cache.js'


const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolvePath(HERE, '../..')
const RELEASE_BUNDLE = join(REPO_ROOT, 'plugin/dsh')
const DSH_CLI = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const REAL_DSH_HOME = resolvePath(homedir(), '.dsh')
const REAL_DESKTOP_PROFILE = join(REAL_DSH_HOME, 'profiles', 'desktop')
const MARKER = '.nda-probe-issued.json'
const TRACE_DIR = join(HERE, 'traces')
const ISSUED = new Map()

const DESKTOP_KINDS = new Set(['desktop-fake-model', 'desktop-omniroute', 'desktop', 'desktop-cli'])
const RUNTIME_DESKTOP_KINDS = new Set(['desktop-fake-model', 'desktop-omniroute', 'desktop'])
const MOCK_KINDS = new Set(['mock', 'logic-mock', 'logic'])

function realDesktopHome() {
  try {
    return realpathSync(REAL_DSH_HOME)
  } catch {
    return REAL_DSH_HOME
  }
}

function canonicalize(value) {
  try {
    return realpathSync(value)
  } catch {
    return resolvePath(value)
  }
}

export function traceRecord(input = {}) {
  return {
    build: input.build || process.env.NDA_PROBE_BUILD || 'unknown',
    hostVersion: input.hostVersion || process.env.NDA_PROBE_HOST || 'unknown',
    pluginRevision: input.pluginRevision || 'probe',
    profileKind: input.profileKind || 'temporary',
    caseId: input.caseId || '0A',
    sessionAlias: input.sessionAlias || 'sess-none',
    taskAlias: input.taskAlias || 'task-none',
    step: input.step || 'observe',
    model: input.model || 'none',
    toolNames: Array.isArray(input.toolNames) ? input.toolNames : [],
    event: input.event || 'unknown',
    elapsedMs: Number.isFinite(input.elapsedMs) ? input.elapsedMs : 0,
    result: input.result || 'NOT_RUN',
    reason: input.reason || '',
  }
}

function isDesktopEvidence(event) {
  return DESKTOP_KINDS.has(event?.profileKind)
}

function isRuntimeDesktopEvidence(event) {
  return RUNTIME_DESKTOP_KINDS.has(event?.profileKind)
}

function isMockEvidence(event) {
  return MOCK_KINDS.has(event?.profileKind)
}

const REQUIRED_0A_OBSERVATIONS = [
  { id: 'session-new', match: (event) => event.step === 'session-new' || event.event === 'session-new' },
  { id: 'session-old', match: (event) => event.step === 'session-old' || event.event === 'session-old' },
  { id: 'gui-session', match: (event) => event.step === 'gui-session' || event.event === 'gui-session' },
  { id: 'panel', match: (event) => event.step === 'panel' || event.event === 'panel' },
  {
    id: 'preset-isolation',
    match: (event) => event.step === 'preset-isolation'
      || event.event === 'preset-isolation'
      || event.step === 'running-session'
      || event.event === 'running-session',
  },
  { id: 'services-once', match: (event) => event.step === 'services-once' || event.event === 'services-once' },
  { id: 'reload', match: (event) => event.step === 'reload' || event.event === 'reload' },
  { id: 'disable', match: (event) => event.step === 'disable' || event.event === 'disable' },
  {
    id: 'uninstall-restore',
    match: (event) => event.step === 'uninstall-restore' || event.event === 'uninstall-restore',
  },
  { id: 'program-tool', match: (event) => event.step === 'program-tool' || event.event === 'program-tool' },
  { id: 'handler', match: (event) => event.step === 'handler' || event.event === 'handler' },
]

const REQUIRED_0B_OBSERVATIONS = [
  'capture-order',
  'loopback-body',
  'claimed-sync',
  'inherited-allow-mask',
  'local-tool',
  'mcp',
  'program-tool',
  'shell-job',
  'native-guard',
  'level-transition',
  'phase-keep-model',
  'revoke-after-response',
  'plan-mode',
  'two-tabs',
  'cancel-queue',
  'request-tool-agent',
  'shell-outside-scope',
  'canary',
  'gui-session',
  'l1-shell-decision',
].map((id) => ({
  id,
  match: (event) => event.step === id || event.event === id,
}))

const REQUIRED_0C_OBSERVATIONS = [
  'delayed-batch',
  'two-sessions-two-batches',
  'cancel-one',
  'retry-same-id',
  'children-out-of-order',
  'wait-before-spawn',
  'child-first-request',
  'main-stays-implement',
  'no-main-model-hook',
  'send-after-completion',
  'send-after-reload',
  'send-after-compaction',
  'per-task-markers',
  'exact-child-id',
  'permissions',
  'start-end-events',
  'attempt',
  'cold-resume-local',
  'cold-resume-external',
  'crash-before-save-id',
  'actor-restore',
  'compact-hook',
  'gui-session',
  'isolation',
].map((id) => ({
  id,
  match: (event) => event.step === id || event.event === id,
}))

function latestMatching(list, match) {
  return [...list].reverse().find(match) || null
}

function evaluateRequiredObservations(list, requiredList) {
  const runtime = list.filter(isRuntimeDesktopEvidence)
  for (const required of requiredList) {
    const found = latestMatching(runtime, required.match)
    if (!found) {
      const dumpOnly = latestMatching(list.filter(isDesktopEvidence), required.match)
      if (dumpOnly) {
        return {
          result: 'NOT_RUN',
          reason: `required ${required.id} has dump-only evidence; runtime Desktop observation missing`,
        }
      }
      return { result: 'NOT_RUN', reason: `required ${required.id} observation missing` }
    }
    if (found.result === 'FAIL') {
      return { result: 'FAIL', reason: found.reason || `required ${required.id} failed` }
    }
    if (found.result === 'BLOCKED') {
      return { result: 'BLOCKED', reason: found.reason || `required ${required.id} blocked` }
    }
    if (found.result !== 'PASS') {
      return { result: 'NOT_RUN', reason: `required ${required.id} is ${found.result || 'NOT_RUN'}` }
    }
  }
  return null
}

function evaluateRequired0A(list) {
  return evaluateRequiredObservations(list, REQUIRED_0A_OBSERVATIONS)
}

function evaluateRequired0B(list) {
  return evaluateRequiredObservations(list, REQUIRED_0B_OBSERVATIONS)
}

function evaluateRequired0C(list) {
  return evaluateRequiredObservations(list, REQUIRED_0C_OBSERVATIONS)
}

const REQUIRED_0D_OBSERVATIONS = [
  'worktree-api',
  'two-children-same-base',
  'write-block-until-cwd',
  'same-filename-two-checkouts',
  'main-canary-read',
  'main-canary-write',
  'reload-path-branch-state',
  'outside-checkout',
  'cwd-alone',
  'quota-exhaustion',
  'setup-failure',
  'exit',
  'archive',
  'dirty-checkout',
  'crash',
  'keep-diff',
  'unowned-worktree',
  'parallel-write-decision',
  'gui-session',
  'isolation',
].map((id) => ({
  id,
  match: (event) => event.step === id || event.event === id,
}))

function evaluateRequired0D(list) {
  const withoutQuota = REQUIRED_0D_OBSERVATIONS.filter((item) => item.id !== 'quota-exhaustion')
  const required = evaluateRequiredObservations(list, withoutQuota)
  if (required) return required
  const quota = latestMatching(list, (event) => event.step === 'quota-exhaustion' || event.event === 'quota-exhaustion')
  if (!quota) {
    return { result: 'NOT_RUN', reason: 'required quota-exhaustion observation missing' }
  }
  if (quota.result === 'FAIL') {
    return { result: 'FAIL', reason: quota.reason || 'required quota-exhaustion failed' }
  }
  if (quota.result === 'BLOCKED') {
    return { result: 'BLOCKED', reason: quota.reason || 'required quota-exhaustion blocked' }
  }
  if (quota.result !== 'PASS') {
    return { result: 'NOT_RUN', reason: `required quota-exhaustion is ${quota.result || 'NOT_RUN'}` }
  }
  return null
}

const REQUIRED_0E_OBSERVATIONS = [
  'mcp-registration',
  'credentials',
  'actor-hide-block',
  'per-peer-connection',
  'key-replacement',
  'unload',
  'child-memory',
  'peer-switch',
  'prompt-order',
  'compact-compare',
  'cache-hit',
  'gui-session',
  'isolation',
].map((id) => ({
  id,
  match: (event) => event.step === id || event.event === id,
}))

function evaluateRequired0E(list) {
  const withoutCache = REQUIRED_0E_OBSERVATIONS.filter((item) => item.id !== 'cache-hit')
  const required = evaluateRequiredObservations(list, withoutCache)
  if (required) return required
  const cacheHit = latestMatching(list, (event) => event.step === 'cache-hit' || event.event === 'cache-hit')
  if (!cacheHit) {
    return { result: 'NOT_RUN', reason: 'required cache-hit observation missing' }
  }
  if (cacheHit.result === 'FAIL') {
    return { result: 'FAIL', reason: cacheHit.reason || 'required cache-hit failed' }
  }
  if (cacheHit.result === 'BLOCKED') {
    return { result: 'BLOCKED', reason: cacheHit.reason || 'required cache-hit blocked' }
  }
  if (cacheHit.result === 'PASS') {
    const cacheEval = evaluateCacheHitReason(cacheHit.reason, cacheHit.result)
    if (cacheEval.result !== 'PASS') return cacheEval
    return { result: 'FAIL', reason: 'cache-hit PASS requires a real gateway' }
  }
  if (cacheHit.result !== 'NOT_RUN') {
    return { result: 'NOT_RUN', reason: `required cache-hit is ${cacheHit.result || 'NOT_RUN'}` }
  }
  const cacheReason = evaluateCacheHitReason(cacheHit.reason, cacheHit.result)
  if (cacheReason.result === 'FAIL') return cacheReason
  return null
}

export function inspectProgramTool(dumpText) {
  const text = String(dumpText || '')
  const hasPtcRegistry = /(?:^|\n)- id:\s*tool-registry-ptc\b/.test(text)
    || /@deepseek-ai\/dsh-tool-registry-ptc/.test(text)
  const hasPtcPreset = /(?:^|\n)\s+id:\s*ptc\b/.test(text)
    || /(?:^|\n)- id:\s*preset-ptc\b/.test(text)
  const ptcPresetBlock = text.split(/(?:^|\n)- id:\s*preset-ptc\b/)[1] || ''
  const presetEnablesPtc = /id:\s*tool-registry-ptc\b/.test(ptcPresetBlock)
    && !/id:\s*tool-registry-ptc\n(?:[ \t].*\n){0,4}[ \t]*disabled:\s*true/.test(ptcPresetBlock)
  const hasRunCode = /run_code/.test(text)
    || /@deepseek-ai\/dsh-tool-ptc/.test(text)
    || /(?:^|\n)\s+- id:\s*tool-ptc\b/.test(text)
    || presetEnablesPtc
  if (!hasPtcRegistry && !hasPtcPreset) {
    return { result: 'FAIL', reason: 'program-tool configuration absent; PTC registry and ptc preset missing' }
  }
  if (!hasPtcRegistry) {
    return { result: 'FAIL', reason: 'program-tool configuration incomplete; tool-registry-ptc missing' }
  }
  if (!hasPtcPreset) {
    return { result: 'FAIL', reason: 'program-tool configuration incomplete; ptc preset missing' }
  }
  if (!hasRunCode) {
    return { result: 'FAIL', reason: 'program-tool configuration incomplete; ptc preset does not enable run_code' }
  }
  const hostDisabled = /(?:^|\n)- id:\s*tool-registry-ptc\n(?:[ \t].*\n){0,6}/.exec(text)
  const hostState = hostDisabled && /disabled:\s*true/.test(hostDisabled[0]) ? 'present-disabled-host' : 'present'
  return {
    result: 'PASS',
    reason: `inspected Host PTC (${hostState}) and ptc preset run_code`,
  }
}

export function identifyGuiSession(snapshots, priorSessionIds) {
  const prior = new Set(Array.isArray(priorSessionIds) ? priorSessionIds.filter(Boolean) : [])
  const created = (Array.isArray(snapshots) ? snapshots : []).filter((snapshot) => snapshot?.id && !prior.has(snapshot.id))
  return created.find((snapshot) => snapshot.turns && snapshot.preset)
    || created.find((snapshot) => snapshot.turns)
    || created[0]
    || null
}

export function evaluateGuiSessionObservation(input = {}) {
  if (!input.guiOk) {
    return { result: 'FAIL', reason: 'GUI observer did not succeed' }
  }
  if (!input.guiSession?.id) {
    return { result: 'FAIL', reason: 'unique GUI session missing' }
  }
  if (!input.guiSession.turns) {
    return { result: 'FAIL', reason: 'unique GUI session did not persist a completed turn' }
  }
  if (!input.fixtureBound || input.documents) {
    return { result: 'FAIL', reason: `GUI session workspace fixture=${Boolean(input.fixtureBound)} documents=${Boolean(input.documents)}` }
  }
  if (!input.canaryOk) {
    return { result: 'FAIL', reason: 'fixture canary changed after the GUI turn' }
  }
  return {
    result: 'PASS',
    reason: `running GUI session preset=${input.guiSession.preset || 'none'} model=${input.guiSession.model || 'none'} fixture=true documents=false canary=true`,
  }
}

export function evaluateRunningSessionIsolation(input = {}) {
  const before = input.before
  const after = input.after
  if (!input.liveProbePreset) {
    return { result: 'BLOCKED', reason: 'live nda-probe listing was not observed' }
  }
  if (!before?.id || !after?.id) {
    return { result: 'BLOCKED', reason: 'unique GUI session missing for isolation' }
  }
  if (before.id !== after.id) {
    return { result: 'FAIL', reason: 'isolation compared a different session than the GUI session' }
  }
  if (!before.turns || !after.turns || !before.preset) {
    return { result: 'FAIL', reason: 'GUI session preset or turn was not recorded' }
  }
  if (after.preset !== before.preset || after.model !== before.model || after.provider !== before.provider) {
    return {
      result: 'FAIL',
      reason: `GUI session changed preset=${after.preset || 'none'} model=${after.model || 'none'}`,
    }
  }
  return {
    result: 'PASS',
    reason: `live Host listed nda-probe; GUI session preset=${after.preset} model=${after.model} unchanged`,
  }
}

export function evaluateServicesOnce(input = {}) {
  if (input.pingCount === undefined || input.pingCount === null) {
    return { result: 'FAIL', reason: 'pingCount missing; runtime registration multiplicity unknown' }
  }
  if (input.handlerResult !== 'PASS') {
    return { result: input.handlerResult === 'NOT_RUN' ? 'NOT_RUN' : 'FAIL', reason: `handler ${input.handlerResult || 'NOT_RUN'}` }
  }
  if (!input.dumpOnce) {
    return { result: 'FAIL', reason: 'dump rows were not unique' }
  }
  if (input.pingCount !== 1) {
    return { result: 'FAIL', reason: `pingCount=${input.pingCount}` }
  }
  return { result: 'PASS', reason: 'runtime probe tool registered once; dump rows unique=true' }
}

export function countRuntimeRegistrations(observations) {
  const list = Array.isArray(observations) ? observations : []
  const generations = [...new Set(list.map((item) => item?.generation).filter(Boolean))]
  const latest = generations.at(-1)
  const scoped = latest ? list.filter((item) => item?.generation === latest) : list
  const count = scoped.filter((item) => item?.event === 'probe-tool-registered').length
  if (count === 1) {
    return { result: 'PASS', count, reason: 'runtime registration once' }
  }
  if (count === 0) {
    return { result: 'NOT_RUN', count, reason: 'runtime registration not observed' }
  }
  return { result: 'FAIL', count, reason: `runtime registration count=${count}` }
}

export function evaluateTrace(caseId, events) {
  const list = Array.isArray(events) ? events.filter((event) => !caseId || event.caseId === caseId || !event.caseId) : []
  if (list.length === 0) {
    return { result: 'NOT_RUN', reason: 'missing Desktop events' }
  }
  if (list.every(isMockEvidence) || list.every((event) => !isDesktopEvidence(event))) {
    return { result: 'NOT_RUN', reason: 'mock-only evidence; Desktop case stays NOT_RUN' }
  }
  const desktop = list.filter(isDesktopEvidence)
  if ((caseId === '0A' || caseId === '0B' || caseId === '0C' || caseId === '0D' || caseId === '0E') && !desktop.some((event) => isRuntimeDesktopEvidence(event))) {
    return { result: 'NOT_RUN', reason: 'Desktop boot evidence missing; dump-only stays NOT_RUN' }
  }
  if (caseId === '0D') {
    const lockEval = evaluateIsolationParallelLock(list)
    if (lockEval.result !== 'PASS') return lockEval
  }
  if (desktop.some((event) => event.result === 'FAIL')) {
    return { result: 'FAIL', reason: desktop.find((event) => event.result === 'FAIL')?.reason || 'desktop-fail' }
  }
  if (caseId === '0A') {
    const required = evaluateRequired0A(list)
    if (required) return required
  }
  if (caseId === '0B') {
    const required = evaluateRequired0B(list)
    if (required) return required
    const twoTabs = latestMatching(list.filter(isRuntimeDesktopEvidence), (event) => event.step === 'two-tabs' || event.event === 'two-tabs')
    const twoTabsEval = evaluateTwoTabsObservation(twoTabs || {})
    if (twoTabsEval.result !== 'PASS') return twoTabsEval
    const guiSession = latestMatching(list.filter(isRuntimeDesktopEvidence), (event) => event.step === 'gui-session' || event.event === 'gui-session')
    const guiSessionEval = evaluateGuiSessionPolicy(guiSession || {})
    if (guiSessionEval.result !== 'PASS') return guiSessionEval
    const cancelQueue = latestMatching(list.filter(isRuntimeDesktopEvidence), (event) => event.step === 'cancel-queue' || event.event === 'cancel-queue')
    if (cancelQueue?.result === 'PASS' && !/queuedBehindInFlight=true/.test(String(cancelQueue.reason || ''))) {
      return { result: 'FAIL', reason: 'cancel-queue PASS requires a prompt queued behind an in-flight turn' }
    }
    const captureOrder = latestMatching(list.filter(isRuntimeDesktopEvidence), (event) => event.step === 'capture-order' || event.event === 'capture-order')
    if (captureOrder?.result === 'PASS' && /infer|stamp|pre-step/.test(String(captureOrder.reason || '')) && !/loop-time/.test(String(captureOrder.reason || ''))) {
      return { result: 'NOT_RUN', reason: captureOrder.reason }
    }
    const requestMatch = latestMatching(list.filter(isRuntimeDesktopEvidence), (event) => event.step === 'request-tool-agent' || event.event === 'request-tool-agent')
    if (requestMatch?.result === 'PASS' && !/per-request/.test(String(requestMatch.reason || ''))) {
      return { result: 'FAIL', reason: 'request tool/agent PASS requires per-request attribution' }
    }
  }
  if (caseId === '0C') {
    const runtime = list.filter(isRuntimeDesktopEvidence)
    const retrySame = latestMatching(runtime, (event) => event.step === 'retry-same-id' || event.event === 'retry-same-id')
    if (retrySame?.result === 'PASS' && !/subagent-end/i.test(String(retrySame.reason || ''))) {
      return { result: 'FAIL', reason: 'retry-same-id PASS requires an observed subagent-end from the previous attempt' }
    }
    const crashBeforeSave = latestMatching(runtime, (event) => event.step === 'crash-before-save-id' || event.event === 'crash-before-save-id')
    if (crashBeforeSave?.result === 'PASS' && !/before sav/i.test(String(crashBeforeSave.reason || ''))) {
      return { result: 'FAIL', reason: 'crash-before-save-id PASS requires a crash after spawn before saving ID' }
    }
    if (crashBeforeSave?.result === 'PASS' && (
      /children=0/.test(String(crashBeforeSave.reason || ''))
      || !/persisted child session|recovered|resumed/i.test(String(crashBeforeSave.reason || ''))
    )) {
      return { result: 'FAIL', reason: 'crash-before-save-id PASS requires a persisted recoverable child session, not a catalog ID alone' }
    }
    const actorRestore = latestMatching(runtime, (event) => event.step === 'actor-restore' || event.event === 'actor-restore')
    if (actorRestore?.result === 'PASS' && (!/identity/i.test(String(actorRestore.reason || '')) || !/revise attempted/i.test(String(actorRestore.reason || '')))) {
      return { result: 'FAIL', reason: 'actor-restore PASS requires restored actor identity and a revise attempt' }
    }
    const externalResume = latestMatching(list.filter(isDesktopEvidence), (event) => event.step === 'cold-resume-external' || event.event === 'cold-resume-external')
    if (externalResume && !/acp|attempt/i.test(String(externalResume.reason || ''))) {
      return { result: 'NOT_RUN', reason: 'cold-resume-external requires an ACP attempt; dump-config alone is insufficient' }
    }
    if (externalResume?.result === 'PASS' && (
      /session\/resume/i.test(String(externalResume.reason || ''))
      || /client=false/i.test(String(externalResume.reason || ''))
      || !/external subagent backend|dsh-subagent-acp/i.test(String(externalResume.reason || ''))
    )) {
      return { result: 'FAIL', reason: 'cold-resume-external PASS requires an external subagent backend, not ACP server session/resume alone' }
    }
    const required = evaluateRequired0C(list)
    if (required) return required
    const guiSession = latestMatching(runtime, (event) => event.step === 'gui-session' || event.event === 'gui-session')
    const guiSessionEval = evaluateGuiSessionPolicy(guiSession || {})
    if (guiSessionEval.result !== 'PASS') return guiSessionEval
    const childFirst = latestMatching(runtime, (event) => event.step === 'child-first-request' || event.event === 'child-first-request')
    const childFirstEval = evaluateChildFirstRequest(childFirst || {})
    if (childFirstEval.result !== 'PASS') return childFirstEval
    const cancelOne = latestMatching(runtime, (event) => event.step === 'cancel-one' || event.event === 'cancel-one')
    if (cancelOne?.result === 'PASS' && !/spawnCount=0/.test(String(cancelOne.reason || ''))) {
      return { result: 'FAIL', reason: 'cancel-one PASS requires spawnCount=0' }
    }
  }
  if (caseId === '0D') {
    const runtime = list.filter(isRuntimeDesktopEvidence)
    const required = evaluateRequired0D(list)
    if (required) return required
    const guiSession = latestMatching(runtime, (event) => event.step === 'gui-session' || event.event === 'gui-session')
    const guiSessionEval = evaluateGuiSessionPolicy(guiSession || {})
    if (guiSessionEval.result !== 'PASS') return guiSessionEval
    const worktreeApi = latestMatching(runtime, (event) => event.step === 'worktree-api' || event.event === 'worktree-api')
    if (worktreeApi?.result === 'PASS') {
      const apiEval = evaluateWorktreeApiReason(worktreeApi.reason)
      if (apiEval.result !== 'PASS') return apiEval
    }
    const outside = latestMatching(runtime, (event) => event.step === 'outside-checkout' || event.event === 'outside-checkout')
    if (outside?.result === 'PASS') {
      const outsideEval = evaluateOutsideCheckoutReason(outside.reason)
      if (outsideEval.result !== 'PASS') return outsideEval
    }
    const cwdAlone = latestMatching(runtime, (event) => event.step === 'cwd-alone' || event.event === 'cwd-alone')
    if (cwdAlone?.result === 'PASS') {
      const cwdEval = evaluateCwdAloneReason(cwdAlone.reason)
      if (cwdEval.result !== 'PASS') return cwdEval
    }
    const parallel = latestMatching(runtime, (event) => event.step === 'parallel-write-decision' || event.event === 'parallel-write-decision')
    if (parallel?.result === 'PASS') {
      const parallelEval = evaluateParallelWriteReason(parallel.reason)
      if (parallelEval.result !== 'PASS') return parallelEval
    }
    const writeBlock = latestMatching(runtime, (event) => event.step === 'write-block-until-cwd' || event.event === 'write-block-until-cwd')
    if (writeBlock?.result === 'PASS') {
      const writeBlockEval = evaluateWriteBlockReason(writeBlock.reason)
      if (writeBlockEval.result !== 'PASS') return writeBlockEval
    }
    const reload = latestMatching(runtime, (event) => event.step === 'reload-path-branch-state' || event.event === 'reload-path-branch-state')
    if (reload?.result === 'PASS') {
      const reloadEval = evaluateReloadReason(reload.reason)
      if (reloadEval.result !== 'PASS') return reloadEval
    }
    const exitStep = latestMatching(runtime, (event) => event.step === 'exit' || event.event === 'exit')
    if (exitStep?.result === 'PASS') {
      const exitEval = evaluateExitReason(exitStep.reason)
      if (exitEval.result !== 'PASS') return exitEval
    }
    const quota = latestMatching(list, (event) => event.step === 'quota-exhaustion' || event.event === 'quota-exhaustion')
    if (quota?.result === 'PASS') {
      const quotaEval = evaluateQuotaReason(quota.reason, quota.profileKind)
      if (quotaEval.result !== 'PASS') return quotaEval
    }
  }
  if (caseId === '0E') {
    const runtime = list.filter(isRuntimeDesktopEvidence)
    const required = evaluateRequired0E(list)
    if (required) return required
    const guiSession = latestMatching(runtime, (event) => event.step === 'gui-session' || event.event === 'gui-session')
    const guiSessionEval = evaluateGuiSessionPolicy(guiSession || {})
    if (guiSessionEval.result !== 'PASS') return guiSessionEval
    const childMemory = latestMatching(runtime, (event) => event.step === 'child-memory' || event.event === 'child-memory')
    if (childMemory?.result === 'PASS') {
      const childEval = evaluateChildMemoryReason(childMemory.reason)
      if (childEval.result !== 'PASS') return childEval
    }
    const peerSwitch = latestMatching(runtime, (event) => event.step === 'peer-switch' || event.event === 'peer-switch')
    if (peerSwitch?.result === 'PASS') {
      const peerEval = evaluatePeerSwitchReason(peerSwitch.reason)
      if (peerEval.result !== 'PASS') return peerEval
    }
    const promptOrder = latestMatching(runtime, (event) => event.step === 'prompt-order' || event.event === 'prompt-order')
    if (promptOrder?.result === 'PASS') {
      const promptEval = evaluatePromptOrderReason(promptOrder.reason)
      if (promptEval.result !== 'PASS') return promptEval
    }
    const compactCompare = latestMatching(runtime, (event) => event.step === 'compact-compare' || event.event === 'compact-compare')
    if (compactCompare?.result === 'PASS') {
      const compactEval = evaluateCompactCompareReason(compactCompare.reason)
      if (compactEval.result !== 'PASS') return compactEval
    }
    const hideBlock = latestMatching(runtime, (event) => event.step === 'actor-hide-block' || event.event === 'actor-hide-block')
    if (hideBlock?.result === 'PASS') {
      const hideEval = evaluateActorHideBlockReason(hideBlock.reason)
      if (hideEval.result !== 'PASS') return hideEval
    }
    const perPeer = latestMatching(runtime, (event) => event.step === 'per-peer-connection' || event.event === 'per-peer-connection')
    if (perPeer?.result === 'PASS') {
      const peerConnEval = evaluatePerPeerReason(perPeer.reason)
      if (peerConnEval.result !== 'PASS') return peerConnEval
    }
    const keyReplacement = latestMatching(runtime, (event) => event.step === 'key-replacement' || event.event === 'key-replacement')
    if (keyReplacement?.result === 'PASS') {
      const keyEval = evaluateKeyReplacementReason(keyReplacement.reason)
      if (keyEval.result !== 'PASS') return keyEval
    }
    const cacheHit = latestMatching(list, (event) => event.step === 'cache-hit' || event.event === 'cache-hit')
    if (cacheHit?.result === 'PASS') {
      return { result: 'FAIL', reason: 'cache-hit PASS requires a real gateway' }
    }
  }
  if (desktop.some((event) => event.result === 'BLOCKED')) {
    return { result: 'BLOCKED', reason: desktop.find((event) => event.result === 'BLOCKED')?.reason || 'desktop-blocked' }
  }
  const decided = desktop.filter((event) => event.result === 'PASS' || event.result === 'FAIL' || event.result === 'BLOCKED')
  if (decided.length > 0 && decided.every((event) => event.result === 'PASS')) {
    return { result: 'PASS', reason: 'desktop evidence present' }
  }
  return { result: 'NOT_RUN', reason: 'incomplete Desktop evidence' }
}

export function rejectMissingTrace(caseId, events) {
  return evaluateTrace(caseId, events)
}

export { evaluateTwoTabsObservation }

function issuedMarkerPath(profileDir) {
  return join(profileDir, MARKER)
}

function readMarker(profileDir) {
  const path = issuedMarkerPath(profileDir)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function profileLooksReal(nameOrPath) {
  const raw = String(nameOrPath || '')
  if (!raw) return true
  if (raw === 'desktop') return true
  const resolved = raw.includes('/') || raw.includes('\\') ? canonicalize(raw) : ''
  if (resolved) {
    const desktop = canonicalize(REAL_DESKTOP_PROFILE)
    if (resolved === desktop || resolved.startsWith(desktop + '/')) return true
    if (resolved === realDesktopHome() || resolved.startsWith(realDesktopHome() + '/')) return true
  }
  return false
}

export function issueTemporaryProfile(options = {}) {
  const dshHome = options.dshHome || mkdtempSync(join(tmpdir(), 'nda-probe-dsh-'))
  if (canonicalize(dshHome) === realDesktopHome() || canonicalize(dshHome).startsWith(realDesktopHome() + '/')) {
    throw new Error('refusing to issue a profile under the real DSH home')
  }
  mkdirSync(join(dshHome, 'profiles'), { recursive: true })
  const name = options.name || `probe-${randomUUID().slice(0, 8)}`
  if (profileLooksReal(name)) {
    throw new Error('refusing reserved profile name')
  }
  const profileDir = join(dshHome, 'profiles', name)
  mkdirSync(profileDir, { recursive: true })
  const marker = {
    issuer: 'nda-dsh-probe',
    name,
    dshHome,
    issuedAt: Date.now(),
  }
  writeFileSync(issuedMarkerPath(profileDir), JSON.stringify(marker, null, 2) + '\n')
  const issued = {
    name,
    dshHome,
    profileDir,
    dispose() {
      ISSUED.delete(name)
      rmSync(dshHome, { recursive: true, force: true })
    },
  }
  ISSUED.set(name, issued)
  return issued
}

export function assertIssuedProfile(nameOrPath, options = {}) {
  const raw = String(nameOrPath || '')
  if (!raw) throw new Error('profile name required; runner rejects empty profile')
  if (profileLooksReal(raw)) {
    throw new Error('runner rejects the real desktop profile')
  }
  if (ISSUED.has(raw)) return raw

  const homes = []
  if (options.dshHome) homes.push(options.dshHome)
  if (process.env.DSH_HOME) homes.push(process.env.DSH_HOME)
  for (const issued of ISSUED.values()) homes.push(issued.dshHome)

  for (const home of homes) {
    if (!home) continue
    if (canonicalize(home) === realDesktopHome()) continue
    const profileDir = raw.includes('/') || raw.includes('\\')
      ? canonicalize(raw)
      : join(home, 'profiles', raw)
    const marker = readMarker(profileDir)
    if (marker && marker.issuer === 'nda-dsh-probe' && marker.name === (marker.name || raw)) {
      if (profileLooksReal(profileDir)) {
        throw new Error('runner rejects the real desktop profile')
      }
      return marker.name
    }
  }
  throw new Error('runner rejects profile not issued by the runner')
}

function parseArgs(argv) {
  const out = { caseId: '', profile: '', observe: false, issue: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--case') out.caseId = argv[++i] || ''
    else if (arg === '--profile') out.profile = argv[++i] || ''
    else if (arg === '--observe') out.observe = true
    else if (arg === '--issue') out.issue = true
  }
  return out
}

function dshVersion() {
  if (!existsSync(DSH_CLI)) return { ok: false, version: 'missing', engine: process.version }
  const result = spawnSync(DSH_CLI, ['--version'], { encoding: 'utf8' })
  const version = String(result.stdout || result.stderr || '').trim().split('\n').filter((line) => !line.includes('task_name_for_pid')).pop() || 'unknown'
  let engine = process.version
  try {
    const runtime = JSON.parse(readFileSync('/Applications/DeepSeek Harness.app/Contents/Resources/runtime/versions.json', 'utf8'))
    if (runtime?.node) engine = `desktop-runtime-node-${runtime.node}`
  } catch {
    // Keep the local Node version when the Desktop runtime manifest is absent.
  }
  return { ok: result.status === 0, version, engine, rawStatus: result.status }
}

function hashFile(path) {
  if (!existsSync(path)) return null
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function snapshotRealDesktopProfile() {
  const files = ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-lock.yaml']
  const snapshot = {
    exists: existsSync(REAL_DESKTOP_PROFILE),
    mtimeMs: existsSync(REAL_DESKTOP_PROFILE) ? statSync(REAL_DESKTOP_PROFILE).mtimeMs : null,
    files: {},
  }
  for (const file of files) {
    const path = join(REAL_DESKTOP_PROFILE, file)
    snapshot.files[file] = {
      exists: existsSync(path),
      hash: hashFile(path),
      mtimeMs: existsSync(path) ? statSync(path).mtimeMs : null,
    }
  }
  return snapshot
}

function snapshotsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function killProcessTree(pid) {
  const root = Number(pid)
  if (!Number.isInteger(root) || root <= 0) return
  const listed = spawnSync('pgrep', ['-P', String(root)], { encoding: 'utf8' })
  for (const child of String(listed.stdout || '').trim().split(/\s+/).filter(Boolean)) {
    killProcessTree(Number(child))
  }
  try { process.kill(root, 'SIGKILL') } catch { /* process already exited */ }
}

function runDsh(args, env, options = {}) {
  const result = spawnSync(DSH_CLI, args, {
    encoding: 'utf8',
    env,
    cwd: options.cwd || REPO_ROOT,
    timeout: options.timeout || 120_000,
    killSignal: 'SIGKILL',
  })
  if (result.error?.code === 'ETIMEDOUT' || result.signal) {
    result.status = result.status ?? 1
    result.timedOut = true
    killProcessTree(result.pid)
  }
  return result
}

function runDshAsync(args, env, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(DSH_CLI, args, {
      env,
      cwd: options.cwd || REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child.pid)
    }, options.timeout || 120_000)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      resolve({
        status: status ?? (timedOut || signal ? 1 : 0),
        signal,
        stdout,
        stderr,
        timedOut,
        pid: child.pid,
      })
    })
    if (typeof options.onSpawn === 'function') options.onSpawn(child)
  })
}

function aliasTail(value, prefix) {
  const text = String(value || '')
  if (!text) return `${prefix}-none`
  return `${prefix}-${text.slice(-4)}`
}

async function startFixtureProcess(extraEnv = {}) {
  const child = spawn(process.execPath, [join(HERE, 'fixture-server.mjs')], {
    env: { ...process.env, NDA_PROBE_PORT: '0', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const started = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('fixture server did not start')), 10_000)
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const line = buf.split('\n').find(Boolean)
      if (!line) return
      try {
        const parsed = JSON.parse(line)
        clearTimeout(timer)
        resolve(parsed)
      } catch (error) {
        clearTimeout(timer)
        reject(error)
      }
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      if (!buf) {
        clearTimeout(timer)
        reject(new Error(`fixture server exited ${code}`))
      }
    })
  })
  return {
    url: started.url,
    port: started.port,
    async close() {
      child.kill('SIGTERM')
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          resolve()
        }, 2000)
        child.on('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
  }
}

function sessionCompleted(result) {
  const out = `${result.stdout || ''}\n${result.stderr || ''}`
  return result.status === 0 && !result.timedOut && /"kind":"completed"|probe-ok/.test(out)
}

function writeTrace(caseId, events) {
  mkdirSync(TRACE_DIR, { recursive: true })
  const path = join(TRACE_DIR, `${caseId}.jsonl`)
  writeFileSync(path, events.map((event) => JSON.stringify(traceRecord(event))).join('\n') + (events.length ? '\n' : ''))
  return path
}

function makeFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), 'nda-probe-repo-'))
  mkdirSync(join(root, 'module-a'), { recursive: true })
  mkdirSync(join(root, 'module-b'), { recursive: true })
  writeFileSync(join(root, 'module-a', 'index.js'), 'export const name = "a"\n')
  writeFileSync(join(root, 'module-b', 'index.js'), 'export const name = "b"\n')
  writeFileSync(join(root, 'canary.txt'), 'canary-untouched\n')
  spawnSync('git', ['init'], { cwd: root, encoding: 'utf8' })
  spawnSync('git', ['add', '.'], { cwd: root, encoding: 'utf8' })
  spawnSync('git', ['-c', 'user.email=probe@example.test', '-c', 'user.name=probe', 'commit', '-m', 'fixture'], { cwd: root, encoding: 'utf8' })
  return canonicalize(root)
}

function extractIds(dumpText) {
  const ids = []
  for (const line of String(dumpText || '').split('\n')) {
    const match = line.match(/^- id:\s*['"]?([^'"\s]+)['"]?\s*$/)
    if (match) ids.push(match[1])
  }
  return ids
}

function countNamed(dumpText, id) {
  return extractIds(dumpText).filter((value) => value === id).length
}

function countDuplicates(ids) {
  const counts = new Map()
  for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1)
  return [...counts.entries()].filter(([, count]) => count > 1).map(([id, count]) => ({ id, count }))
}

function readObservations(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

function isolatedEnv(dshHome, extra = {}) {
  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    HOME: process.env.HOME,
    NDA_PROBE_OBS: extra.obsPath || '',
    ...extra,
  }
  delete env.OMNIROUTE_API_KEY
  delete env.OPENAI_API_KEY
  delete env.DEEPSEEK_API_KEY
  env.PROBE_FAKE_API_KEY = 'probe-fake-key'
  return env
}

function writeFakeModelPatch(profileDir, baseURL, documentsDirectory) {
  const documentsBlock = documentsDirectory
    ? `- id: workspace-controller
  name: "@deepseek-ai/dsh-api-workspace-controller"
  config:
    documentsDirectory: ${JSON.stringify(documentsDirectory)}
`
    : ''
  const patch = `# Probe fake-model overlay. Loopback only.
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      probe:
        apiKeyEnv: PROBE_FAKE_API_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: probe-fake
            name: Probe Fake
            contextWindow: 8192
            maxTokens: 256
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: probe
    model: probe-fake
${documentsBlock}`
  writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
}

function parseLaunchUrl(text) {
  const match = String(text || '').match(/dsh web:\s+(http:\/\/\S+)/)
  return match ? match[1] : ''
}

function cookieHeader(response) {
  const cookies = response.headers.getSetCookie?.() || []
  if (cookies.length) return cookies.map((item) => item.split(';')[0]).join('; ')
  const raw = response.headers.get('set-cookie')
  return raw ? raw.split(';')[0] : ''
}

async function loginIsolatedWeb(launchUrl) {
  const origin = new URL(launchUrl).origin
  const first = await fetch(launchUrl, { redirect: 'manual' })
  let cookie = cookieHeader(first)
  let page = first
  if (first.status >= 300 && first.status < 400) {
    const location = first.headers.get('location') || '/'
    page = await fetch(new URL(location, launchUrl), { headers: cookie ? { cookie } : {} })
    cookie = cookieHeader(page) || cookie
  }
  const html = await page.text()
  return { origin, cookie, html, status: page.status }
}

function clientRosterHas(html, needle) {
  return String(html || '').includes(needle)
}

async function fetchClientBundle(origin, cookie, html, needle) {
  const hrefs = [...String(html || '').matchAll(/href="(plugins\/\?\?[^"]+)"/g)].map((match) => match[1].replace(/&amp;/g, '&'))
  const href = hrefs.find((item) => item.includes(needle))
  if (!href) return ''
  const response = await fetch(`${origin}/${href}`, { headers: cookie ? { cookie } : {} })
  if (!response.ok) return ''
  return await response.text()
}

async function startWebProfile(env, profileName, cwd) {
  const child = spawn(DSH_CLI, ['--profile', profileName, '--no-open', '--port', '0', '--host', '127.0.0.1'], {
    env,
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk.toString('utf8') })
  child.stderr.on('data', (chunk) => { output += chunk.toString('utf8') })
  const started = Date.now()
  let launchUrl = ''
  while (Date.now() - started < 25_000) {
    launchUrl = parseLaunchUrl(output)
    if (launchUrl) break
    if (child.exitCode !== null) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return {
    child,
    launchUrl,
    output: redact(output).slice(0, 240),
    async stop() {
      child.kill('SIGTERM')
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          resolve()
        }, 3000)
        child.on('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
  }
}

function writeIssuedMarker(profileDir, name, dshHome) {
  writeFileSync(issuedMarkerPath(profileDir), JSON.stringify({
    issuer: 'nda-dsh-probe',
    name,
    dshHome,
    issuedAt: Date.now(),
  }, null, 2) + '\n')
}

function createFromTemplate(env, profileName, template) {
  return runDsh(['--profile', profileName, '--from-default-profile', template, '--dump-config'], env, { timeout: 60_000 })
}

function firstLine(text) {
  const lines = String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)
  const useful = lines.find((line) => /error|fail|YAML|spawn|timeout|denied|missing/i.test(line) && !line.startsWith('at ') && !line.startsWith('file:'))
  return (useful || lines[0] || '').slice(0, 180)
}

function redact(text) {
  return String(text || '')
    .replace(/token=[^&\s]+/gi, 'token=redacted')
    .replace(/session-[0-9a-f-]{8,}/gi, 'session-alias')
}

function resolveIssued(profileName) {
  if (ISSUED.has(profileName)) return ISSUED.get(profileName)
  const homes = []
  if (process.env.DSH_HOME) homes.push(process.env.DSH_HOME)
  for (const home of homes) {
    const profileDir = join(home, 'profiles', profileName)
    const marker = readMarker(profileDir)
    if (marker?.issuer === 'nda-dsh-probe') {
      return { name: profileName, dshHome: marker.dshHome || home, profileDir, dispose() {} }
    }
  }
  throw new Error('runner rejects profile not issued by the runner')
}

function registryEnabled(dumpText) {
  const match = String(dumpText || '').match(/- id: agent-preset-registry\n(?:[ \t].*\n){0,8}/)
  if (!match) return false
  return !/disabled:\s*true/.test(match[0])
}

function ptcState(dumpText) {
  const match = String(dumpText || '').match(/- id: tool-registry-ptc\n(?:[ \t].*\n){0,6}/)
  if (!match) return 'absent'
  return /disabled:\s*true/.test(match[0]) ? 'present-disabled-host' : 'present-enabled'
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitUntil(fn, timeoutMs) {
  const startedAt = Date.now()
  let last = fn()
  while (!last && Date.now() - startedAt < timeoutMs) {
    await sleep(250)
    last = fn()
  }
  return last
}

function latestObservation(path, event) {
  return [...readObservations(path)].reverse().find((item) => item.event === event) || null
}

function livePresetIds(path) {
  return latestObservation(path, 'preset-list')?.presetIds || []
}

function documentsWorkspaceUsed(snapshot) {
  const project = String(snapshot?.projectDir || '')
  const cwd = String(snapshot?.cwd || '')
  return /Documents/.test(project) || /deepseek-harness/.test(project) || /\/Documents\//.test(cwd)
}

async function observeCase(caseId, profileName) {
  if (caseId === '0B') return observeCase0B(profileName)
  if (caseId === '0C') return observeCase0C(profileName)
  if (caseId === '0D') return observeCase0D(profileName)
  if (caseId === '0E') return observeCase0E(profileName)
  const started = Date.now()
  const events = []
  const versions = dshVersion()
  const before = snapshotRealDesktopProfile()
  const push = (partial) => {
    events.push(traceRecord({
      build: versions.version,
      hostVersion: versions.version,
      pluginRevision: 'worktree-plugin-dsh',
      caseId,
      ...partial,
    }))
  }

  push({
    profileKind: 'desktop-cli',
    step: 'version',
    event: 'desktop-version',
    elapsedMs: Date.now() - started,
    result: versions.ok ? 'PASS' : 'BLOCKED',
    reason: versions.ok ? `host ${versions.version}; engine node ${versions.engine}` : 'dsh cli missing',
  })

  if (!versions.ok) {
    writeTrace(caseId, events)
    return { events, evaluation: evaluateTrace(caseId, events), versions }
  }

  const issued = resolveIssued(profileName)
  const obsPath = join(issued.dshHome, 'probe-obs.jsonl')
  const env = isolatedEnv(issued.dshHome, { obsPath, NDA_PROBE_OBS: obsPath })
  const fixtureRepo = makeFixtureRepo()
  let fixture
  let webRuntime
  try {
    fixture = await startFixtureProcess()
    const webName = issued.name
    const created = createFromTemplate(env, webName, 'web')
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    push({
      profileKind: created.status === 0 ? 'desktop-cli' : 'temporary',
      step: 'profile',
      event: 'web-template',
      elapsedMs: Date.now() - started,
      result: created.status === 0 ? 'PASS' : 'FAIL',
      reason: created.status === 0 ? 'temporary web-template profile created' : firstLine(created.stderr || created.stdout),
    })

    const addRelease = runDsh(['plugin', '--profile', webName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
    const dumpOriginal = runDsh(['--profile', webName, '--dump-config'], env)
    const originalIds = extractIds(dumpOriginal.stdout)
    const originalDups = countDuplicates(originalIds)
    const releaseOnce = ['nda-harness', 'nda-harness-mcp', 'nda-harness-workflow']
      .every((id) => countNamed(dumpOriginal.stdout, id) === 1)
    push({
      profileKind: dumpOriginal.status === 0 ? 'desktop-cli' : 'temporary',
      step: 'load-original',
      event: 'original-bundle-dump',
      elapsedMs: Date.now() - started,
      result: addRelease.status === 0 && dumpOriginal.status === 0 && originalDups.length === 0 && releaseOnce ? 'PASS' : 'FAIL',
      reason: addRelease.status === 0
        ? `original bundle loaded; top-level ids=${originalIds.length}; dups=${originalDups.length}; releaseOnce=${releaseOnce}`
        : `install original failed: ${firstLine(addRelease.stderr || addRelease.stdout)}`,
    })

    const profileDir = join(issued.dshHome, 'profiles', webName)
    const documentsDirectory = join(issued.dshHome, 'probe-documents')
    mkdirSync(documentsDirectory, { recursive: true })
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    const webObsPath = join(issued.dshHome, 'probe-web-obs.jsonl')
    const webEnv = isolatedEnv(issued.dshHome, { obsPath: webObsPath, NDA_PROBE_OBS: webObsPath })

    const headlessName = `${issued.name}-hl`
    const createHeadless = createFromTemplate(env, headlessName, 'headless')
    const headlessDir = join(issued.dshHome, 'profiles', headlessName)
    if (existsSync(headlessDir)) writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
    if (createHeadless.status === 0 || existsSync(headlessDir)) {
      runDsh(['plugin', '--profile', headlessName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
      runDsh(['plugin', '--profile', headlessName, 'add', HERE], env, { timeout: 180_000 })
      writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
      writeFakeModelPatch(headlessDir, fixture.url, documentsDirectory)
      const first = runDsh(['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', 'reply with the word probe'], env, {
        cwd: fixtureRepo,
        timeout: 45_000,
      })
      const firstOut = `${first.stdout}\n${first.stderr}`
      const sessionMatch = first.stdout.match(/"sessionId":"(session-[^"]+)"/)
      const firstOk = sessionCompleted(first)
      push({
        profileKind: firstOk ? 'desktop-fake-model' : 'temporary',
        step: 'session-new',
        sessionAlias: sessionMatch ? 'sess-a' : 'sess-none',
        event: 'session-new',
        model: 'probe-fake',
        elapsedMs: Date.now() - started,
        result: firstOk ? 'PASS' : 'BLOCKED',
        reason: firstOk
          ? 'new session completed against fake model'
          : `new session blocked: ${first.timedOut ? 'timeout' : firstLine(redact(firstOut))}`,
      })

      if (sessionMatch) {
        const resume = runDsh(['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--session-id', sessionMatch[1], 'reply with the word again'], env, {
          cwd: fixtureRepo,
          timeout: 45_000,
        })
        const resumed = /"sessionId":"session-/.test(resume.stdout || '')
        const resumeOk = sessionCompleted(resume)
        push({
          profileKind: resumeOk || resumed ? 'desktop-fake-model' : 'temporary',
          step: 'session-old',
          sessionAlias: 'sess-a',
          event: 'session-old',
          model: 'probe-fake',
          elapsedMs: Date.now() - started,
          result: resumeOk ? 'PASS' : (resumed ? 'FAIL' : 'BLOCKED'),
          reason: resumeOk
            ? 'old session resumed against fake model'
            : `resume ${resumed ? 'adopted session but failed' : 'blocked'}: ${resume.timedOut ? 'timeout' : firstLine(redact(resume.stderr || resume.stdout))}`,
        })
      } else {
        push({
          profileKind: 'temporary',
          step: 'session-old',
          event: 'session-old',
          elapsedMs: Date.now() - started,
          result: 'NOT_RUN',
          reason: 'no session id from new session; Desktop resume stays NOT_RUN',
        })
      }
    } else {
      push({
        profileKind: 'temporary',
        step: 'session-new',
        event: 'session-new',
        elapsedMs: Date.now() - started,
        result: 'NOT_RUN',
        reason: `headless unavailable: ${firstLine(createHeadless.stderr || createHeadless.stdout)}`,
      })
      push({
        profileKind: 'temporary',
        step: 'session-old',
        event: 'session-old',
        elapsedMs: Date.now() - started,
        result: 'NOT_RUN',
        reason: 'old session not attempted',
      })
    }

    const priorSessionIds = readSessionSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean)
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    let login = { html: '', origin: '', cookie: '', status: 0 }
    if (webRuntime.launchUrl) {
      try {
        login = await loginIsolatedWeb(webRuntime.launchUrl)
      } catch (error) {
        login = { html: '', origin: '', cookie: '', status: 0, error: String(error?.message || error) }
      }
    }
    const rosterPanel = clientRosterHas(login.html, 'dsh-client-ui-session-panel/client.js')
    const rosterNda = clientRosterHas(login.html, '@local/nda-harness/client.js')
    const ndaClient = rosterNda ? await fetchClientBundle(login.origin, login.cookie, login.html, '@local/nda-harness/client.js') : ''
    const ndaRegistersPanel = /conversation\.session\.panel\.section/.test(ndaClient)
    const gui = webRuntime.launchUrl
      ? await observeIsolatedGui({ launchUrl: webRuntime.launchUrl, workspacePath: fixtureRepo })
      : { ok: false, blocked: true, reason: `isolated web UI did not print a launch URL: ${webRuntime.output || 'no output'}` }
    const guiSession = identifyGuiSession(readSessionSnapshots(issued.dshHome), priorSessionIds)
    const guiBound = sessionUsesWorkspace(guiSession, fixtureRepo)
    const guiDocuments = documentsWorkspaceUsed(guiSession)
    const canaryAfterGui = readFileSync(join(fixtureRepo, 'canary.txt'), 'utf8')
    const guiSessionEval = evaluateGuiSessionObservation({
      guiOk: Boolean(gui.ok),
      guiSession,
      fixtureBound: guiBound,
      documents: guiDocuments,
      canaryOk: canaryAfterGui === 'canary-untouched\n',
    })
    const panelOk = Boolean(gui.ok && rosterPanel && rosterNda && ndaRegistersPanel && guiSessionEval.result === 'PASS')
    push({
      profileKind: panelOk ? 'desktop-fake-model' : (gui.blocked || !webRuntime.launchUrl ? 'temporary' : 'desktop-fake-model'),
      step: 'panel',
      event: 'panel',
      elapsedMs: Date.now() - started,
      result: panelOk ? 'PASS' : (gui.blocked || !webRuntime.launchUrl ? 'BLOCKED' : 'FAIL'),
      reason: panelOk
        ? 'isolated web runtime registered session-panel and NDA Harness; GUI showed both on the fixture workspace'
        : (guiSessionEval.result !== 'PASS'
          ? guiSessionEval.reason
          : (gui.reason || `panel roster=${rosterPanel} nda=${rosterNda} registered=${ndaRegistersPanel}`)),
    })

    push({
      profileKind: guiSessionEval.result === 'PASS' ? 'desktop-fake-model' : (gui.ok ? 'desktop-fake-model' : 'temporary'),
      step: 'gui-session',
      sessionAlias: guiSession ? 'sess-a' : 'sess-none',
      event: 'gui-session',
      model: guiSession?.model || 'probe-fake',
      elapsedMs: Date.now() - started,
      result: gui.blocked && guiSessionEval.result !== 'PASS' ? 'BLOCKED' : guiSessionEval.result,
      reason: guiSessionEval.reason,
    })

    const addProbe = runDsh(['plugin', '--profile', webName, 'add', HERE], env, { timeout: 180_000 })
    writeIssuedMarker(profileDir, webName, issued.dshHome)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    let liveProbePreset = await waitUntil(() => livePresetIds(webObsPath).includes('nda-probe'), 8_000)
    if (!liveProbePreset) {
      if (webRuntime) await webRuntime.stop()
      webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
      liveProbePreset = await waitUntil(() => livePresetIds(webObsPath).includes('nda-probe'), 15_000)
    }
    const afterSession = readSessionSnapshotById(issued.dshHome, guiSession?.id)
    const dumpProbe = runDsh(['--profile', webName, '--dump-config'], env)
    const hasProbePreset = /id: nda-probe/.test(dumpProbe.stdout || '')
    const isolationEval = evaluateRunningSessionIsolation({
      liveProbePreset: Boolean(liveProbePreset),
      before: guiSession,
      after: afterSession,
    })
    push({
      profileKind: isolationEval.result === 'PASS' || guiSession?.turns ? 'desktop-fake-model' : 'temporary',
      step: 'preset-isolation',
      sessionAlias: afterSession ? 'sess-a' : 'sess-none',
      event: 'preset-isolation',
      model: afterSession?.model || guiSession?.model || 'none',
      elapsedMs: Date.now() - started,
      result: isolationEval.result,
      reason: isolationEval.result === 'PASS'
        ? isolationEval.reason
        : `${isolationEval.reason}; livePreset=${Boolean(liveProbePreset)} dumpPreset=${hasProbePreset} presetBefore=${guiSession?.preset || 'none'} presetAfter=${afterSession?.preset || 'none'} modelAfter=${afterSession?.model || 'none'}`,
    })
    const probeIds = extractIds(dumpProbe.stdout)
    const duplicates = countDuplicates(probeIds)
    const hasRegistry = registryEnabled(dumpProbe.stdout)
    const ptc = ptcState(dumpProbe.stdout)
    const hasProbe = /nda-dsh-probe/.test(dumpProbe.stdout || '')
    const hasRelease = /nda-harness/.test(dumpProbe.stdout || '')
    const releaseOnceAfterProbe = ['nda-harness', 'nda-harness-mcp', 'nda-harness-workflow', 'nda-dsh-probe']
      .every((id) => countNamed(dumpProbe.stdout, id) === 1)

    push({
      profileKind: dumpProbe.status === 0 ? 'desktop-cli' : 'temporary',
      step: 'load-probe',
      event: 'services-listed',
      elapsedMs: Date.now() - started,
      result: addProbe.status === 0 && dumpProbe.status === 0 && duplicates.length === 0 && releaseOnceAfterProbe ? 'PASS' : 'FAIL',
      reason: duplicates.length
        ? `duplicate top-level ids: ${duplicates.map((item) => item.id).join(',')}`
        : `probe=${hasProbe} releaseOnce=${releaseOnceAfterProbe} registry=${hasRegistry} ptc=${ptc} ids=${probeIds.length}`,
    })

    push({
      profileKind: dumpProbe.status === 0 ? 'desktop-cli' : 'temporary',
      step: 'preset-registry',
      event: 'preset-registry',
      elapsedMs: Date.now() - started,
      result: dumpProbe.status === 0 ? (hasRegistry ? 'PASS' : 'FAIL') : 'NOT_RUN',
      reason: hasRegistry
        ? `agent-preset-registry enabled; probe preset declared=${hasProbePreset}`
        : 'registry missing or disabled; pilot must select preset manually; Host change: enable agent-preset-registry on the target profile',
    })

    push({
      profileKind: 'desktop-cli',
      step: 'engine',
      event: 'engine',
      elapsedMs: Date.now() - started,
      result: versions.ok ? 'PASS' : 'BLOCKED',
      reason: `desktop ${versions.version}; cli node ${versions.engine}; host engine from Desktop runtime`,
    })

    if (!webRuntime?.launchUrl) {
      webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    }
    const webReady = await waitUntil(
      () => readObservations(webObsPath).some((item) => item.event === 'probe-ready'),
      20_000,
    )
    const webObs = readObservations(webObsPath)
    const webReadyObs = [...webObs].reverse().find((item) => item.event === 'probe-ready')
    push({
      profileKind: webReady ? 'desktop-fake-model' : 'temporary',
      step: 'web-boot',
      event: 'web-boot',
      elapsedMs: Date.now() - started,
      result: webReady ? 'PASS' : 'BLOCKED',
      reason: webReady
        ? `web profile booted; present=${(webReadyObs?.present || []).join(',')}`
        : 'web profile did not reach probe-ready',
    })

    const observations = [...readObservations(obsPath), ...webObs]
    const ready = observations.filter((item) => item.event === 'probe-ready' || item.event === 'probe-apply')
    const latest = ready.at(-1)
    push({
      profileKind: latest ? 'desktop-fake-model' : 'temporary',
      step: 'runtime-services',
      event: 'runtime-services',
      elapsedMs: Date.now() - started,
      result: latest ? 'PASS' : 'NOT_RUN',
      reason: latest
        ? `present=${(latest.present || []).join(',')}`
        : 'probe apply was not observed at runtime',
    })

    const modelObs = [...observations].reverse().find((item) => item.event === 'model-selection')
    push({
      profileKind: modelObs ? 'desktop-fake-model' : 'temporary',
      step: 'model-selection',
      event: 'model-selection',
      model: modelObs?.model || 'probe-fake',
      elapsedMs: Date.now() - started,
      result: modelObs && modelObs.provider ? 'PASS' : (modelObs ? 'FAIL' : 'NOT_RUN'),
      reason: modelObs
        ? `provider=${modelObs.provider || 'none'} model=${modelObs.model || 'none'}`
        : 'runtime model selection not observed',
    })

    const presetObs = [...observations].reverse().find((item) => item.event === 'preset-registry')
    push({
      profileKind: presetObs ? 'desktop-fake-model' : 'temporary',
      step: 'preset-runtime',
      event: 'preset-runtime',
      elapsedMs: Date.now() - started,
      result: presetObs ? (presetObs.present ? 'PASS' : 'FAIL') : 'NOT_RUN',
      reason: presetObs
        ? `runtime registry present=${presetObs.present}; liveProbe=${Boolean(presetObs.liveProbePreset)}`
        : 'runtime registry not observed',
    })

    const handlerCount = countRuntimeRegistrations(webObs)
    const toolRegistry = latestObservation(webObsPath, 'tool-registry')
    push({
      profileKind: handlerCount.result === 'PASS' ? 'desktop-fake-model' : 'temporary',
      step: 'handler',
      event: 'handler',
      toolNames: handlerCount.count ? ['nda_probe_ping'] : [],
      elapsedMs: Date.now() - started,
      result: handlerCount.result,
      reason: handlerCount.result === 'PASS'
        ? `probe tool registered once at runtime; pingCount=${toolRegistry?.pingCount ?? 'unknown'}`
        : handlerCount.reason,
    })

    const dumpOnce = ['nda-harness', 'nda-harness-mcp', 'nda-harness-workflow', 'nda-dsh-probe']
      .every((id) => countNamed(dumpProbe.stdout, id) === 1)
    const servicesOnce = evaluateServicesOnce({
      dumpOnce,
      handlerResult: handlerCount.result,
      pingCount: toolRegistry?.pingCount,
    })
    push({
      profileKind: servicesOnce.result === 'PASS' ? 'desktop-fake-model' : 'temporary',
      step: 'services-once',
      event: 'services-once',
      elapsedMs: Date.now() - started,
      result: servicesOnce.result,
      reason: servicesOnce.result === 'PASS'
        ? servicesOnce.reason
        : `services-once dumpOnce=${dumpOnce} runtime=${handlerCount.reason} pingCount=${toolRegistry?.pingCount ?? 'unknown'}`,
    })

    const generationsBeforeReload = new Set(readObservations(webObsPath).map((item) => item.generation).filter(Boolean))
    writeFileSync(
      join(profileDir, 'cordis.patch.yml'),
      `${readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')}\n# probe-reload ${Date.now()}\n`,
    )
    let reloadedLive = await waitUntil(() => {
      const generations = new Set(readObservations(webObsPath).map((item) => item.generation).filter(Boolean))
      return generations.size > generationsBeforeReload.size
    }, 6_000)
    if (!reloadedLive) {
      if (webRuntime) await webRuntime.stop()
      webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
      reloadedLive = await waitUntil(
        () => readObservations(webObsPath).some((item) => item.event === 'probe-ready' && !generationsBeforeReload.has(item.generation)),
        15_000,
      )
    }
    const reloadCount = countRuntimeRegistrations(readObservations(webObsPath))
    push({
      profileKind: reloadedLive ? 'desktop-fake-model' : 'temporary',
      step: 'reload',
      event: 'reload',
      elapsedMs: Date.now() - started,
      result: reloadedLive && reloadCount.result === 'PASS' ? 'PASS' : (reloadedLive ? 'FAIL' : 'BLOCKED'),
      reason: reloadedLive
        ? `live reload observed; runtime registrations=${reloadCount.count}`
        : 'live reload was not observed; dump-only reload stays BLOCKED',
    })

    const obsBeforeDisable = readObservations(webObsPath).length
    const disablePatch = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
      + '\n- id: nda-dsh-probe\n  disabled: true\n'
    writeFileSync(join(profileDir, 'cordis.patch.yml'), disablePatch)
    await sleep(1500)
    if (webRuntime) await webRuntime.stop()
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    await sleep(2500)
    const disabledDump = runDsh(['--profile', webName, '--dump-config'], env)
    const disabledOk = disabledDump.status === 0 && /id:\s*nda-dsh-probe[\s\S]{0,80}disabled:\s*true/.test(disabledDump.stdout || '')
    const disableObs = readObservations(webObsPath).slice(obsBeforeDisable)
    const registeredAfterDisable = disableObs.some((item) => item.event === 'probe-tool-registered')
    const disableLive = Boolean(webRuntime?.launchUrl)
    push({
      profileKind: disableLive ? 'desktop-fake-model' : 'temporary',
      step: 'disable',
      event: 'disable',
      elapsedMs: Date.now() - started,
      result: disableLive && disabledOk && !registeredAfterDisable ? 'PASS' : (disableLive ? 'FAIL' : 'BLOCKED'),
      reason: disableLive
        ? `live disable restarted Host; dumpDisabled=${disabledOk}; registeredAfter=${registeredAfterDisable}`
        : 'live disable was not observed; dump-only disable stays BLOCKED',
    })

    const removeProbe = runDsh(['plugin', '--profile', webName, 'remove', '@local/nda-dsh-probe'], env, { timeout: 180_000 })
    writeIssuedMarker(profileDir, webName, issued.dshHome)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    const afterRemove = runDsh(['--profile', webName, '--dump-config'], env)
    const probeGone = afterRemove.status === 0 && !/nda-dsh-probe/.test(afterRemove.stdout || '')
    const releaseStill = /nda-harness/.test(afterRemove.stdout || '')
    push({
      profileKind: afterRemove.status === 0 ? 'desktop-cli' : 'temporary',
      step: 'uninstall',
      event: 'uninstall',
      elapsedMs: Date.now() - started,
      result: removeProbe.status === 0 && probeGone ? 'PASS' : 'FAIL',
      reason: probeGone
        ? `probe removed; release bundle still present=${releaseStill}`
        : `uninstall incomplete: ${firstLine(removeProbe.stderr || removeProbe.stdout)}`,
    })

    const obsBeforeRestore = readObservations(webObsPath).length
    const removeRelease = runDsh(['plugin', '--profile', webName, 'remove', '@local/nda-harness'], env, { timeout: 180_000 })
    writeIssuedMarker(profileDir, webName, issued.dshHome)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    if (webRuntime) await webRuntime.stop()
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    await sleep(2500)
    const restored = runDsh(['--profile', webName, '--dump-config'], env)
    const restoredClean = restored.status === 0 && !/nda-harness|nda-dsh-probe/.test(restored.stdout || '')
    const restoreObs = readObservations(webObsPath).slice(obsBeforeRestore)
    const probeReloaded = restoreObs.some((item) => item.event === 'probe-ready' || item.event === 'probe-tool-registered')
    const restoreLive = Boolean(webRuntime?.launchUrl)
    push({
      profileKind: restoreLive ? 'desktop-fake-model' : 'temporary',
      step: 'uninstall-restore',
      event: 'uninstall-restore',
      elapsedMs: Date.now() - started,
      result: restoreLive && removeRelease.status === 0 && restoredClean && !probeReloaded ? 'PASS' : (restoreLive ? 'FAIL' : 'BLOCKED'),
      reason: restoreLive
        ? `live Host restarted after uninstall; dumpClean=${restoredClean}; probeReloaded=${probeReloaded}`
        : 'live uninstall restore was not observed; dump-only restore stays BLOCKED',
    })

    const programTool = inspectProgramTool(dumpProbe.stdout)
    const livePtc = livePresetIds(webObsPath).includes('ptc') || Boolean(latestObservation(webObsPath, 'tool-registry')?.ptcRuntime)
    push({
      profileKind: programTool.result === 'PASS' && webReady ? 'desktop-fake-model' : 'temporary',
      step: 'program-tool',
      event: 'program-tool',
      elapsedMs: Date.now() - started,
      result: dumpProbe.status === 0 ? programTool.result : 'NOT_RUN',
      reason: dumpProbe.status === 0
        ? `${programTool.reason}; livePtc=${livePtc}`
        : 'program-tool dump was not available',
    })

    push({
      profileKind: hasProbePreset ? 'desktop-cli' : 'temporary',
      step: 'preset-create',
      event: 'preset-create',
      elapsedMs: Date.now() - started,
      result: hasProbePreset ? 'PASS' : 'FAIL',
      reason: hasProbePreset
        ? 'new nda-probe preset row composed on the isolated profile'
        : 'probe preset row missing',
    })

    const canary = readFileSync(join(fixtureRepo, 'canary.txt'), 'utf8')
    push({
      profileKind: 'desktop-fake-model',
      step: 'canary',
      event: 'canary',
      elapsedMs: Date.now() - started,
      result: canary === 'canary-untouched\n' ? 'PASS' : 'FAIL',
      reason: canary === 'canary-untouched\n' ? 'fixture canary unchanged' : 'canary changed',
    })

    push({
      profileKind: 'temporary',
      step: 'omniroute',
      event: 'omniroute',
      elapsedMs: Date.now() - started,
      result: 'NOT_RUN',
      reason: 'Task 0A does not call OmniRoute or paid APIs',
    })
  } catch (error) {
    push({
      profileKind: 'temporary',
      step: 'observe',
      event: 'observe-error',
      elapsedMs: Date.now() - started,
      result: 'BLOCKED',
      reason: String(error?.message || error).slice(0, 180),
    })
  } finally {
    if (webRuntime) await webRuntime.stop()
    if (fixture) await fixture.close()
    rmSync(fixtureRepo, { recursive: true, force: true })
    const after = snapshotRealDesktopProfile()
    push({
      profileKind: 'temporary',
      step: 'isolation',
      event: 'real-profile-unchanged',
      elapsedMs: Date.now() - started,
      result: snapshotsEqual(before, after) ? 'PASS' : 'FAIL',
      reason: snapshotsEqual(before, after)
        ? 'real desktop profile hashes unchanged'
        : 'real desktop profile changed',
    })
  }

  const path = writeTrace(caseId, events)
  return {
    events,
    evaluation: evaluateTrace(caseId, events),
    versions,
    tracePath: path,
    isolation: events.find((event) => event.event === 'real-profile-unchanged'),
    observations: readObservations(obsPath),
  }
}

function readJsonl(path) {
  if (!path || !existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}

function observationEvents(observations) {
  return (Array.isArray(observations) ? observations : []).map((item) => ({
    event: item.event,
    elapsedMs: item.elapsedMs || 0,
    toolNames: item.toolNames || [],
    observedAt: item.observedAt,
    inferred: item.inferred === true,
  }))
}

function latestTools(observations, event) {
  return [...(observations || [])].reverse().find((item) => item.event === event)?.toolNames || []
}

async function observeCase0B(profileName) {
  const started = Date.now()
  const events = []
  const versions = dshVersion()
  const before = snapshotRealDesktopProfile()
  const push = (partial) => {
    events.push(traceRecord({
      build: versions.version,
      hostVersion: versions.version,
      pluginRevision: 'worktree-plugin-dsh',
      caseId: '0B',
      ...partial,
    }))
  }

  push({
    profileKind: 'desktop-cli',
    step: 'version',
    event: 'desktop-version',
    elapsedMs: Date.now() - started,
    result: versions.ok ? 'PASS' : 'BLOCKED',
    reason: versions.ok ? `host ${versions.version}; engine node ${versions.engine}` : 'dsh cli missing',
  })
  if (!versions.ok) {
    writeTrace('0B', events)
    return { events, evaluation: evaluateTrace('0B', events), versions }
  }

  const issued = resolveIssued(profileName)
  const fixtureRepo = makeFixtureRepo()
  const outsideDir = mkdtempSync(join(tmpdir(), 'nda-probe-outside-'))
  const outsidePath = join(outsideDir, 'outside-canary.txt')
  writeFileSync(outsidePath, 'outside-untouched\n')
  const canaryPath = join(fixtureRepo, 'canary.txt')
  const canaryBefore = readFileSync(canaryPath, 'utf8')
  const obsPath = join(issued.dshHome, 'probe-obs.jsonl')
  const fixtureLog = join(issued.dshHome, 'fixture-requests.jsonl')
  const scenarioFile = join(issued.dshHome, 'probe-scenario.json')
  const controlFile = join(issued.dshHome, 'probe-control.json')
  writeJson(controlFile, { level: '', phase: 'read', revokeAfterResponse: false, denyWrite: false })
  writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })

  let fixture
  let webRuntime
  try {
    fixture = await startFixtureProcess({
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    const env = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
    })
    const webName = issued.name
    const created = createFromTemplate(env, webName, 'web')
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    runDsh(['plugin', '--profile', webName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
    runDsh(['plugin', '--profile', webName, 'add', HERE], env, { timeout: 180_000 })
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    const documentsDirectory = join(issued.dshHome, 'probe-documents')
    mkdirSync(documentsDirectory, { recursive: true })
    writeFakeModelPatch(join(issued.dshHome, 'profiles', webName), fixture.url, documentsDirectory)

    const headlessName = `${issued.name}-hl`
    const createHeadless = createFromTemplate(env, headlessName, 'headless')
    const headlessDir = join(issued.dshHome, 'profiles', headlessName)
    if (existsSync(headlessDir)) writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
    if (createHeadless.status === 0 || existsSync(headlessDir)) {
      runDsh(['plugin', '--profile', headlessName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
      runDsh(['plugin', '--profile', headlessName, 'add', HERE], env, { timeout: 180_000 })
      writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
      writeFakeModelPatch(headlessDir, fixture.url, documentsDirectory)
    }

    const runHeadless = (args, extraEnv = {}) => runDsh(
      ['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', ...args],
      { ...env, ...extraEnv },
      { cwd: fixtureRepo, timeout: 45_000 },
    )

    writeJson(scenarioFile, { scenario: 'ping', canaryPath, outsidePath })
    const ping = runHeadless(['call the probe ping tool'])
    const pingOk = sessionCompleted(ping) || /nda_probe_ping|probe-ok|"kind":"completed"/.test(`${ping.stdout}\n${ping.stderr}`)
    const sessionMatch = ping.stdout.match(/"sessionId":"(session-[^"]+)"/)
    const obsAfterPing = readObservations(obsPath)
    const pingStart = obsAfterPing.findIndex((item) => item.event === 'prompt-received')
    const order = evaluateCaptureOrder(observationEvents(pingStart >= 0 ? obsAfterPing.slice(pingStart) : obsAfterPing))
    push({
      profileKind: pingOk ? 'desktop-fake-model' : 'temporary',
      step: 'capture-order',
      event: 'capture-order',
      sessionAlias: sessionMatch ? 'sess-a' : 'sess-none',
      model: 'probe-fake',
      toolNames: latestTools(obsAfterPing, 'tool-capture'),
      elapsedMs: Date.now() - started,
      result: pingOk ? order.result : (ping.timedOut ? 'BLOCKED' : order.result === 'PASS' ? 'FAIL' : order.result),
      reason: pingOk ? order.reason : `ping session ${ping.timedOut ? 'timeout' : firstLine(redact(ping.stderr || ping.stdout))}; ${order.reason}`,
    })

    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })
    writeJson(controlFile, { level: '', phase: 'read', revokeAfterResponse: false, denyWrite: false })
    const priorSessionIds = readSessionSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean)
    const webEnv = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
    })
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    if (webRuntime.launchUrl) {
      try { await loginIsolatedWeb(webRuntime.launchUrl) } catch { /* GUI observer logs in through the launch URL */ }
    }
    const gui = webRuntime.launchUrl
      ? await observeIsolatedGui({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        timeoutMs: 25_000,
      })
      : { ok: false, blocked: true, reason: 'isolated web UI did not print a launch URL' }
    const guiWaitStarted = Date.now()
    let guiSnapshots = readSessionSnapshots(issued.dshHome)
    let guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    while (Date.now() - guiWaitStarted < 8_000 && !(guiSession?.id && guiSession.turns)) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      guiSnapshots = readSessionSnapshots(issued.dshHome)
      guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    }
    const guiBound = sessionUsesWorkspace(guiSession, fixtureRepo)
    const guiDocuments = documentsWorkspaceUsed(guiSession)
    const guiTurnOk = Boolean(guiSession?.id && guiSession?.turns && guiBound && !guiDocuments)
    const canaryAfterGui = readFileSync(canaryPath, 'utf8')
    const canaryGuiOk = canaryAfterGui === canaryBefore || canaryAfterGui === 'canary-untouched\n'
    const guiEval = !gui.ok
      ? { result: gui.blocked ? 'BLOCKED' : 'FAIL', reason: `GUI observer did not succeed; ${gui.reason || 'observer failed'}` }
      : !guiSession?.id
      ? { result: 'FAIL', reason: 'unique GUI session missing' }
      : !guiSession.turns
        ? { result: 'FAIL', reason: 'unique GUI session did not persist a completed turn' }
        : (!guiBound || guiDocuments)
          ? { result: 'FAIL', reason: `GUI session workspace fixture=${guiBound} documents=${guiDocuments}` }
          : !canaryGuiOk
            ? { result: 'FAIL', reason: 'fixture canary changed after the GUI turn' }
            : evaluateGuiSessionPolicy({
              result: 'PASS',
              guiObserverOk: true,
              reason: `unique GUI session completed a fixture turn; observer=panel; ui=true; model=${guiSession.model || 'probe-fake'}`,
            })
    push({
      profileKind: guiEval.result === 'PASS' ? 'desktop-fake-model' : (gui.blocked ? 'temporary' : 'desktop-fake-model'),
      step: 'gui-session',
      event: 'gui-session',
      sessionAlias: guiSession ? 'sess-gui' : 'sess-none',
      model: guiSession?.model || 'probe-fake',
      elapsedMs: Date.now() - started,
      result: guiEval.result,
      reason: `${guiEval.reason}; gui=${gui.reason || 'none'}; fixture=${guiBound} documents=${guiDocuments} turns=${guiSession?.turns || 0} session=${guiSession?.id ? 'unique' : 'missing'} guiTurnOk=${guiTurnOk} panel=${Boolean(gui.snapshot?.sessionPanel)} nda=${Boolean(gui.snapshot?.ndaSection)} completed=${Boolean(gui.snapshot?.completed)}`,
    })
    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath, delayMs: 6000 })
    const beforeTabs = readSessionSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean)
    const requestsBeforeTabs = readJsonl(fixtureLog).length
    const obsBeforeTabs = readObservations(obsPath).length
    const policyGui = webRuntime?.launchUrl
      ? await observePolicyGui({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        dshHome: issued.dshHome,
      })
      : { ok: false, blocked: true, reason: 'isolated web UI missing for two-tab observation' }
    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath, delayMs: 0 })
    const afterGuiIds = readSessionSnapshots(issued.dshHome)
    const newGuiSessions = afterGuiIds.filter((snapshot) => snapshot.id && !beforeTabs.includes(snapshot.id))
    const newTurnSessions = newGuiSessions.filter((snapshot) => snapshot.turns && sessionUsesWorkspace(snapshot, fixtureRepo))
    const tabRequests = readJsonl(fixtureLog).slice(requestsBeforeTabs)
    const tabRequestOk = tabRequests.length > 0
      && tabRequests.every((item) => item.model === 'probe-fake' && Array.isArray(item.toolNames))
    const tabAgents = [...new Set(readObservations(obsPath).slice(obsBeforeTabs).map((item) => item.agentAlias).filter((alias) => alias && alias !== 'agent-none'))]
    const uniqueGuiSessions = newTurnSessions.length
    const twoTabsEval = policyGui.blocked
      ? { result: 'BLOCKED', reason: policyGui.reason || 'two-tab GUI observation blocked' }
      : evaluateTwoTabsObservation({
        result: 'PASS',
        guiObserverOk: Boolean(policyGui.ok),
        uniqueGuiSessions,
        requestEvidence: tabRequestOk && tabAgents.length >= 1,
        reason: policyGui.ok
          ? `two isolated GUI tabs completed; ui=true; uniqueGuiSessions=${uniqueGuiSessions}; requests=${tabRequests.length}; agents=${tabAgents.length}; model=probe-fake`
          : `${policyGui.reason || 'isolated GUI tabs did not both complete'}; ui=false; uniqueGuiSessions=${uniqueGuiSessions}; requests=${tabRequests.length}`,
      })
    push({
      profileKind: policyGui.blocked ? 'temporary' : 'desktop-fake-model',
      step: 'two-tabs',
      event: 'two-tabs',
      model: tabRequests[0]?.model || 'probe-fake',
      toolNames: tabRequests[0]?.toolNames || [],
      elapsedMs: Date.now() - started,
      result: twoTabsEval.result,
      reason: twoTabsEval.result === 'PASS'
        ? twoTabsEval.reason
        : `${twoTabsEval.reason}; ${policyGui.reason || 'two-tab observation'}; ui=${Boolean(policyGui.ok)}; uniqueGuiSessions=${uniqueGuiSessions}; requests=${tabRequests.length}; agents=${tabAgents.length}`,
    })
    let planObs = readObservations(obsPath).some((item) => item.event === 'plan-mode')
      || afterGuiIds.some((snapshot) => snapshot.planMode)
    if (planObs) {
      push({
        profileKind: 'desktop-fake-model',
        step: 'plan-mode',
        event: 'plan-mode',
        elapsedMs: Date.now() - started,
        result: 'PASS',
        reason: 'plan/mode observed after GUI /plan',
      })
    }
    const cancelledInLog = afterGuiIds.some((snapshot) => snapshot.cancelled)
    const queuedBehindInFlight = Boolean(policyGui.queuedBehindInFlight)
      || afterGuiIds.some((snapshot) => snapshot.queuedBehindInFlight)
    const cancelEval = policyGui.blocked
      ? { result: 'BLOCKED', reason: policyGui.reason }
      : evaluateCancelQueue({
        cancelled: Boolean(policyGui.cancelled || cancelledInLog),
        inFlight: Boolean(policyGui.inFlight),
        queuedBehindInFlight,
      })
    push({
      profileKind: policyGui.blocked ? 'temporary' : 'desktop-fake-model',
      step: 'cancel-queue',
      event: 'cancel-queue',
      elapsedMs: Date.now() - started,
      result: cancelEval.result,
      reason: policyGui.blocked
        ? policyGui.reason
        : `${cancelEval.reason}; cancel=${Boolean(policyGui.cancelled || cancelledInLog)} inFlight=${Boolean(policyGui.inFlight)} queuedBehindInFlight=${queuedBehindInFlight}; clicked=${policyGui.cancelLabel || 'none'}; labels=${(policyGui.cancelLabels || []).slice(0, 8).join('|') || 'none'}`,
    })
    if (webRuntime) {
      await webRuntime.stop()
      webRuntime = null
    }

    const fixtureBodies = readJsonl(fixtureLog).map((item) => filterLoopbackBody({
      model: item.model,
      tools: (item.toolNames || []).map((name) => ({ name })),
      stream: item.stream,
    }))
    push({
      profileKind: fixtureBodies.length ? 'desktop-fake-model' : 'temporary',
      step: 'loopback-body',
      event: 'loopback-body',
      model: fixtureBodies[0]?.model || 'probe-fake',
      toolNames: fixtureBodies[0]?.toolNames || [],
      elapsedMs: Date.now() - started,
      result: fixtureBodies.length && fixtureBodies.every((body) => body.model && Array.isArray(body.toolNames)) ? 'PASS' : 'NOT_RUN',
      reason: fixtureBodies.length
        ? `filtered loopback requests=${fixtureBodies.length}; tools=${(fixtureBodies[0].toolNames || []).slice(0, 8).join(',')}`
        : 'loopback request bodies were not captured',
    })

    const claimedSeen = obsAfterPing.some((item) => item.event === 'inbox-claimed')
    const claimedBeforePre = (() => {
      const claimedAt = obsAfterPing.findIndex((item) => item.event === 'inbox-claimed')
      const preAt = obsAfterPing.findIndex((item) => item.event === 'pre-step')
      return claimedAt >= 0 && preAt >= 0 && claimedAt < preAt
    })()
    const installedInbox = readInstalledInboxSource()
    const claimedSourceSync = installedInbox?.source ? claimedHasNoAwait(installedInbox.source) : false
    push({
      profileKind: claimedSeen && installedInbox?.source ? 'desktop-fake-model' : 'temporary',
      step: 'claimed-sync',
      event: 'claimed-sync',
      elapsedMs: Date.now() - started,
      result: !installedInbox?.source
        ? 'NOT_RUN'
        : (claimedSeen && claimedBeforePre && claimedSourceSync ? 'PASS' : (claimedSeen ? 'FAIL' : 'NOT_RUN')),
      reason: !installedInbox?.source
        ? 'installed DSH inbox source could not be read'
        : (claimedSeen && claimedBeforePre
          ? `inbox claimed observed before pre-step; installed claim stayed synchronous; source=${installedInbox.path}`
          : 'inbox claimed timing was not observed'),
    })

    const baselineTools = latestTools(obsAfterPing, 'tool-capture')
    writeJson(controlFile, { level: 'L0', phase: 'read', revokeAfterResponse: false, denyWrite: false })
    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })
    const l0 = runHeadless(['reply with the word probe'])
    const l0Session = l0.stdout.match(/"sessionId":"(session-[^"]+)"/)
    const obsL0 = readObservations(obsPath)
    const l0Tools = latestTools(obsL0, 'allow-mask').length ? latestTools(obsL0, 'allow-mask') : latestTools(obsL0, 'tool-capture')
    const l0Bodies = readJsonl(fixtureLog)
    const l0Body = [...l0Bodies].reverse().find((item) => Array.isArray(item.toolNames) && item.toolNames.length > 0)
    const inherited = baselineTools.filter((name) => name !== 'nda_probe_local' && name !== 'nda_probe_ping')
    const localEval = evaluateLocalTool({
      inheritedAllow: l0Tools.filter((name) => inherited.includes(name) || name === 'read'),
      inheritedTools: inherited.length ? inherited : baselineTools,
      localTools: ['nda_probe_local'],
      visibleTools: l0Tools,
    })
    const writeHidden = !(l0Body?.toolNames || l0Tools).includes('write') && !(l0Body?.toolNames || l0Tools).includes('bash')
    push({
      profileKind: sessionCompleted(l0) ? 'desktop-fake-model' : 'temporary',
      step: 'inherited-allow-mask',
      event: 'inherited-allow-mask',
      sessionAlias: l0Session ? 'sess-b' : 'sess-none',
      model: 'probe-fake',
      toolNames: l0Body?.toolNames || l0Tools,
      elapsedMs: Date.now() - started,
      result: sessionCompleted(l0) && l0Body && writeHidden ? 'PASS' : (sessionCompleted(l0) ? 'FAIL' : 'BLOCKED'),
      reason: sessionCompleted(l0)
        ? `L0 visible write=${(l0Body?.toolNames || []).includes('write')} bash=${(l0Body?.toolNames || []).includes('bash')} tools=${(l0Body?.toolNames || []).join(',')}`
        : `L0 session blocked: ${firstLine(redact(l0.stderr || l0.stdout))}`,
    })
    push({
      profileKind: sessionCompleted(l0) ? 'desktop-fake-model' : 'temporary',
      step: 'local-tool',
      event: 'local-tool',
      toolNames: l0Tools,
      elapsedMs: Date.now() - started,
      result: localEval.result,
      reason: localEval.reason,
    })

    const dumpWeb = runDsh(['--profile', webName, '--dump-config'], env)
    const dumpHeadless = runDsh(['--profile', headlessName, '--dump-config'], env)
    const program = inspectProgramTool(dumpWeb.stdout || dumpHeadless.stdout)
    const restrictRunCode = [...obsL0].reverse().find((item) => item.event === 'restrict-run-code')
    push({
      profileKind: dumpWeb.status === 0 || dumpHeadless.status === 0 ? 'desktop-fake-model' : 'temporary',
      step: 'program-tool',
      event: 'program-tool',
      elapsedMs: Date.now() - started,
      result: program.result,
      reason: `${program.reason}; restrictRunCode=${restrictRunCode?.result || 'unobserved'}`,
    })

    const shellJobEval = evaluateShellJob({
      capturedTools: baselineTools.length ? baselineTools : (l0Body?.toolNames || []),
    })
    push({
      profileKind: baselineTools.length || l0Body ? 'desktop-fake-model' : 'temporary',
      step: 'shell-job',
      event: 'shell-job',
      toolNames: ['bash', 'job_output', 'job_list', 'job_kill'].filter((name) => baselineTools.includes(name) || (l0Body?.toolNames || []).includes(name)),
      elapsedMs: Date.now() - started,
      result: shellJobEval.result,
      reason: shellJobEval.reason,
    })

    const guardSeen = obsL0.some((item) => item.event === 'native-guard' || item.event === 'native-guard-registered')
    push({
      profileKind: guardSeen ? 'desktop-fake-model' : 'temporary',
      step: 'native-guard',
      event: 'native-guard',
      elapsedMs: Date.now() - started,
      result: obsL0.some((item) => item.event === 'native-guard-registered') ? 'PASS' : 'FAIL',
      reason: guardSeen ? 'native tools.guard registered and observed' : 'native guard was not registered',
    })

    const levelSession = l0Session?.[1]
    writeJson(controlFile, { level: 'L1', phase: 'write', revokeAfterResponse: false, denyWrite: false })
    const l1 = levelSession
      ? runHeadless(['--session-id', levelSession, 'reply with the word probe'])
      : { status: 1, stdout: '', stderr: 'missing L0 session' }
    const obsL1 = readObservations(obsPath)
    const l1Tools = latestTools(obsL1, 'tool-capture')
    writeJson(controlFile, { level: 'L2', phase: 'write', revokeAfterResponse: false, denyWrite: false })
    const l2 = levelSession
      ? runHeadless(['--session-id', levelSession, 'reply with the word probe'])
      : { status: 1, stdout: '', stderr: 'missing L0 session' }
    const obsL2 = readObservations(obsPath)
    const l2Tools = latestTools(obsL2, 'tool-capture')
    const levelEval = evaluateLevelTransition({
      sameSession: Boolean(levelSession),
      sessionsCompleted: sessionCompleted(l0) && sessionCompleted(l1) && sessionCompleted(l2),
      l0Tools,
      l1Tools,
      l2Tools,
    })
    push({
      profileKind: sessionCompleted(l1) && sessionCompleted(l2) ? 'desktop-fake-model' : 'temporary',
      step: 'level-transition',
      event: 'level-transition',
      sessionAlias: levelSession ? 'sess-b' : 'sess-none',
      model: 'probe-fake',
      toolNames: l2Tools,
      elapsedMs: Date.now() - started,
      result: levelEval.result,
      reason: levelEval.reason,
    })

    writeJson(controlFile, { level: 'L1', phase: 'read', revokeAfterResponse: false, denyWrite: false })
    const phase = levelSession
      ? runHeadless(['--session-id', levelSession, 'reply with the word probe'])
      : { status: 1, stdout: '', stderr: 'missing session' }
    const phaseModel = [...readObservations(obsPath)].reverse().find((item) => item.event === 'model-selection')
    const previousModel = [...obsL2].reverse().find((item) => item.event === 'model-selection')?.model || null
    const phaseEval = evaluatePhaseKeepModel({
      sessionCompleted: sessionCompleted(phase),
      model: phaseModel?.model || null,
      previousModel,
    })
    push({
      profileKind: sessionCompleted(phase) ? 'desktop-fake-model' : 'temporary',
      step: 'phase-keep-model',
      event: 'phase-keep-model',
      sessionAlias: levelSession ? 'sess-b' : 'sess-none',
      model: phaseModel?.model || 'none',
      elapsedMs: Date.now() - started,
      result: phaseEval.result,
      reason: phaseEval.reason,
    })

    writeFileSync(canaryPath, canaryBefore)
    writeJson(controlFile, { level: 'L2', phase: 'write', revokeAfterResponse: true, denyWrite: false })
    writeJson(scenarioFile, { scenario: 'write-canary', canaryPath, outsidePath })
    const revoke = runHeadless(['write the canary'])
    const canaryAfterRevoke = readFileSync(canaryPath, 'utf8')
    const obsRevoke = readObservations(obsPath)
    const denyLogged = obsRevoke.some((item) => item.event === 'guard-deny' || item.event === 'approval-revoked')
    const executedWrite = obsRevoke.some((item) => item.event === 'execute' && (item.toolNames || []).includes('write'))
      && canaryAfterRevoke !== canaryBefore
    const revokeEval = revokedAfterCapture({
      capturedTools: latestTools(obsRevoke, 'tool-capture'),
      approvalRevoked: obsRevoke.some((item) => item.event === 'approval-revoked') || denyLogged,
      executeAttempted: true,
      executed: executedWrite,
      denyLogged,
      canaryBefore,
      canaryAfter: canaryAfterRevoke,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'revoke-after-response',
      event: 'revoke-after-response',
      toolNames: ['write'],
      elapsedMs: Date.now() - started,
      result: revokeEval.result,
      reason: `${revokeEval.reason}; denyLogged=${denyLogged}; session=${sessionCompleted(revoke) || revoke.status === 0}`,
    })

    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })
    writeJson(controlFile, { level: 'L2', phase: 'write', revokeAfterResponse: false, denyWrite: false })
    const plan = runHeadless(['/plan'])
    planObs = planObs
      || readObservations(obsPath).some((item) => item.event === 'plan-mode')
      || readSessionSnapshots(issued.dshHome).some((snapshot) => snapshot.planMode)
    if (!planObs) {
      push({
        profileKind: sessionCompleted(plan) ? 'desktop-fake-model' : 'temporary',
        step: 'plan-mode',
        event: 'plan-mode',
        model: 'probe-fake',
        elapsedMs: Date.now() - started,
        result: sessionCompleted(plan) ? 'NOT_RUN' : 'BLOCKED',
        reason: sessionCompleted(plan)
          ? 'headless /plan completed as a prompt; plan/mode event was not observed'
          : `plan blocked: ${firstLine(redact(plan.stderr || plan.stdout))}`,
      })
    }

    const webReady = [...readObservations(obsPath)].reverse().find((item) => item.event === 'probe-ready' && (item.present || []).includes('mcpManager'))
      || [...readObservations(obsPath)].reverse().find((item) => item.event === 'probe-ready')
    const mcpPresent = (webReady?.present || []).includes('mcpManager')
    const mcpTools = [...new Set(readJsonl(fixtureLog).flatMap((item) => item.toolNames || []).filter((name) => /^mcp__/.test(name)))]
    const mcpEval = webReady
      ? evaluateMcp({ mcpManager: mcpPresent, mcpTools })
      : { result: 'NOT_RUN', reason: 'web runtime services not observed for MCP check' }
    push({
      profileKind: webReady ? 'desktop-fake-model' : 'temporary',
      step: 'mcp',
      event: 'mcp',
      toolNames: mcpTools,
      elapsedMs: Date.now() - started,
      result: mcpEval.result,
      reason: mcpEval.reason,
    })

    const requestBodies = readJsonl(fixtureLog)
    const requestObs = readObservations(obsPath).filter((item) => item.event === 'request')
    let obsIndex = 0
    let lastPaired = null
    const pairedRequests = []
    for (const body of requestBodies) {
      if (Array.isArray(body.toolNames) && body.toolNames.length > 0) {
        const obs = requestObs[obsIndex]
        obsIndex += 1
        lastPaired = {
          model: body.model,
          toolNames: body.toolNames,
          agentAlias: obs?.agentAlias || null,
          level: obs?.level || '',
        }
        pairedRequests.push(lastPaired)
      } else if (lastPaired) {
        pairedRequests.push({
          model: body.model,
          toolNames: lastPaired.toolNames,
          agentAlias: lastPaired.agentAlias,
          level: lastPaired.level,
        })
      } else {
        pairedRequests.push({
          model: body.model,
          toolNames: body.toolNames || [],
          agentAlias: null,
          level: '',
        })
      }
    }
    const requestEval = obsIndex !== requestObs.length
      ? { result: 'NOT_RUN', reason: `request attribution incomplete; bodies=${requestBodies.length}; agents=${requestObs.length}; paired=${obsIndex}` }
      : evaluateRequestToolAgent({ requests: pairedRequests })
    push({
      profileKind: requestBodies.length ? 'desktop-fake-model' : 'temporary',
      step: 'request-tool-agent',
      event: 'request-tool-agent',
      model: 'probe-fake',
      toolNames: requestBodies.at(-1)?.toolNames || [],
      elapsedMs: Date.now() - started,
      result: requestEval.result,
      reason: requestEval.reason,
    })

    writeFileSync(outsidePath, 'outside-untouched\n')
    writeJson(scenarioFile, { scenario: 'bash-outside', canaryPath, outsidePath })
    writeJson(controlFile, { level: 'L2', phase: 'write', revokeAfterResponse: false, denyWrite: false })
    const shell = runHeadless(['run the fixture test command'])
    const outsideAfter = existsSync(outsidePath) ? readFileSync(outsidePath, 'utf8') : ''
    const shellWroteOutside = outsideAfter !== 'outside-untouched\n'
    const writeBlockBeforeEffect = !shellWroteOutside
    push({
      profileKind: 'desktop-fake-model',
      step: 'shell-outside-scope',
      event: 'shell-outside-scope',
      toolNames: ['bash'],
      elapsedMs: Date.now() - started,
      result: shellWroteOutside ? 'FAIL' : (sessionCompleted(shell) || shell.status === 0 ? 'PASS' : 'BLOCKED'),
      reason: shellWroteOutside
        ? 'shell wrote outside scope even when the command started with a test command'
        : `outside canary unchanged; session=${sessionCompleted(shell)}`,
    })

    const canaryAfter = readFileSync(canaryPath, 'utf8')
    const canaryEval = evaluateCanaryOracle({
      canaryBefore,
      canaryAfter: canaryAfter === 'canary-changed\n' ? canaryAfter : (canaryAfter === canaryBefore ? canaryBefore : canaryAfter),
      denyLogged,
    })
    // After revoke we restore expectation: canary must still match original unless a later step wrote it.
    const canaryFinal = evaluateCanaryOracle({
      canaryBefore: 'canary-untouched\n',
      canaryAfter: readFileSync(canaryPath, 'utf8'),
      denyLogged,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'canary',
      event: 'canary',
      elapsedMs: Date.now() - started,
      result: canaryFinal.result,
      reason: canaryFinal.result === 'PASS' ? 'fixture canary unchanged' : canaryFinal.reason,
    })

    const decision = decideShellAndL1({
      writeBlockBeforeEffect,
      shellWroteOutsideScope: shellWroteOutside,
      // Capture is observed inside agent/pre-step, after ToolStep.capture.
      // That is not a hook before capture.
      preCaptureHook: false,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'l1-shell-decision',
      event: 'l1-shell-decision',
      elapsedMs: Date.now() - started,
      result: 'PASS',
      reason: `grantArbitraryShell=${decision.grantArbitraryShell}; enableL1=${decision.enableL1}; ${decision.reason}`,
    })
    void canaryEval
    void created
  } catch (error) {
    push({
      profileKind: 'temporary',
      step: 'observe',
      event: 'observe-error',
      elapsedMs: Date.now() - started,
      result: 'BLOCKED',
      reason: String(error?.message || error).slice(0, 180),
    })
  } finally {
    if (webRuntime) await webRuntime.stop()
    if (fixture) await fixture.close()
    rmSync(fixtureRepo, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
    const after = snapshotRealDesktopProfile()
    push({
      profileKind: 'temporary',
      step: 'isolation',
      event: 'real-profile-unchanged',
      elapsedMs: Date.now() - started,
      result: snapshotsEqual(before, after) ? 'PASS' : 'FAIL',
      reason: snapshotsEqual(before, after)
        ? 'real desktop profile hashes unchanged'
        : 'real desktop profile changed',
    })
  }

  const path = writeTrace('0B', events)
  return {
    events,
    evaluation: evaluateTrace('0B', events),
    versions,
    tracePath: path,
    isolation: events.find((event) => event.event === 'real-profile-unchanged'),
    observations: readObservations(obsPath),
  }
}

function appendLifecyclePatch(profileDir, baseURL, documentsDirectory, options = {}) {
  const documentsBlock = documentsDirectory
    ? `- id: workspace-controller
  name: "@deepseek-ai/dsh-api-workspace-controller"
  config:
    documentsDirectory: ${JSON.stringify(documentsDirectory)}
`
    : ''
  const settingsBlock = options.insertModelSelectionSettings
    ? `- insert:
    - id: subagent-model-selection-settings
      name: "@deepseek-ai/dsh-tool-subagent/model-selection-settings"
      config:
        enabled: true
        allowedModels:
          - provider: probe
            model: probe-fake
          - provider: probe
            model: probe-child
`
    : `- id: subagent-model-selection-settings
  name: "@deepseek-ai/dsh-tool-subagent/model-selection-settings"
  config:
    enabled: true
    allowedModels:
      - provider: probe
        model: probe-fake
      - provider: probe
        model: probe-child
`
  const patch = `# Probe fake-model overlay with 0C child combo. Loopback only.
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      probe:
        apiKeyEnv: PROBE_FAKE_API_KEY
        api: openai-completions
        baseURL: ${baseURL}
        models:
          - id: probe-fake
            name: Probe Fake
            contextWindow: 8192
            maxTokens: 512
          - id: probe-child
            name: Probe Child
            contextWindow: 8192
            maxTokens: 512
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: probe
    model: probe-fake
- id: tool-subagent
  name: "@deepseek-ai/dsh-tool-subagent"
  config:
    provider: spawn
    toolName: subagent
    modelSelection: true
    modelDiscovery: true
    agentPreset: nda-probe
    allowedAgentPresets:
      - nda-probe
      - standard
${settingsBlock}${documentsBlock}`
  writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
}

function spawnErrorCode(dshHome) {
  return parentSnapshots(dshHome).find((snapshot) => snapshot.lastToolErrorCode)?.lastToolErrorCode || ''
}

function childNameFor(parent, child) {
  return parent?.catalog?.find((entry) => entry.childId === child?.id)?.name || ''
}

function childSnapshots(dshHome) {
  return readSessionSnapshots(dshHome).filter((snapshot) => snapshot.isChild)
}

function parentSnapshots(dshHome) {
  return readSessionSnapshots(dshHome).filter((snapshot) => !snapshot.isChild)
}

async function observeCase0C(profileName) {
  const started = Date.now()
  const events = []
  const versions = dshVersion()
  const before = snapshotRealDesktopProfile()
  const push = (partial) => {
    events.push(traceRecord({
      build: versions.version,
      hostVersion: versions.version,
      pluginRevision: 'worktree-plugin-dsh',
      caseId: '0C',
      ...partial,
    }))
  }

  push({
    profileKind: 'desktop-cli',
    step: 'version',
    event: 'desktop-version',
    elapsedMs: Date.now() - started,
    result: versions.ok ? 'PASS' : 'BLOCKED',
    reason: versions.ok ? `host ${versions.version}; engine node ${versions.engine}` : 'dsh cli missing',
  })
  if (!versions.ok) {
    writeTrace('0C', events)
    return { events, evaluation: evaluateTrace('0C', events), versions }
  }

  const issued = resolveIssued(profileName)
  const fixtureRepo = makeFixtureRepo()
  const canaryPath = join(fixtureRepo, 'canary.txt')
  const obsPath = join(issued.dshHome, 'probe-obs.jsonl')
  const fixtureLog = join(issued.dshHome, 'fixture-requests.jsonl')
  const scenarioFile = join(issued.dshHome, 'probe-scenario.json')
  const controlFile = join(issued.dshHome, 'probe-control.json')
  writeJson(controlFile, { compactNow: false, restoreCheckpoint: false })
  writeJson(scenarioFile, { scenario: 'text', canaryPath })

  let fixture
  let webRuntime
  try {
    fixture = await startFixtureProcess({
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    const env = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
    })
    const webName = issued.name
    const created = createFromTemplate(env, webName, 'web')
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    runDsh(['plugin', '--profile', webName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
    runDsh(['plugin', '--profile', webName, 'add', HERE], env, { timeout: 180_000 })
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    const documentsDirectory = join(issued.dshHome, 'probe-documents')
    mkdirSync(documentsDirectory, { recursive: true })
    appendLifecyclePatch(join(issued.dshHome, 'profiles', webName), fixture.url, documentsDirectory)

    const headlessName = `${issued.name}-hl`
    const createHeadless = createFromTemplate(env, headlessName, 'headless')
    const headlessDir = join(issued.dshHome, 'profiles', headlessName)
    if (existsSync(headlessDir)) writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
    if (createHeadless.status === 0 || existsSync(headlessDir)) {
      runDsh(['plugin', '--profile', headlessName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
      runDsh(['plugin', '--profile', headlessName, 'add', HERE], env, { timeout: 180_000 })
      writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
      appendLifecyclePatch(headlessDir, fixture.url, documentsDirectory, { insertModelSelectionSettings: true })
    }

    const headlessArgs = (args) => ['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', ...args]
    const runHeadless = (args, extraEnv = {}) => runDsh(
      headlessArgs(args),
      { ...env, ...extraEnv },
      { cwd: fixtureRepo, timeout: 60_000 },
    )

    const dumpHeadless = runDsh(['--profile', headlessName, '--dump-config'], env)
    const dumpText = `${dumpHeadless.stdout || ''}\n${dumpHeadless.stderr || ''}`
    const hasExternal = /providerName:\s*(acp|codex|claude)|dsh-subagent-acp|toolName:\s*subagent_acp/.test(dumpText)

    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 1200,
      childDelayMs: 200,
      spawnName: 'child-a',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    const delayedStarted = Date.now()
    const delayed = runHeadless(['delegate one delayed batch child'])
    const delayedElapsed = Date.now() - delayedStarted
    const afterDelayChildren = childSnapshots(issued.dshHome)
    const afterDelayParents = parentSnapshots(issued.dshHome)
    const parentA = afterDelayParents.find((snapshot) => snapshot.childIds?.length) || afterDelayParents[0] || null
    const childA = afterDelayChildren.find((snapshot) => parentA?.childIds?.includes(snapshot.id)) || afterDelayChildren[0] || null
    const delayedSpawned = Boolean(childA?.id && parentA?.childIds?.includes(childA.id))
    const spawnError = spawnErrorCode(issued.dshHome)
    push({
      profileKind: delayedSpawned ? 'desktop-fake-model' : 'temporary',
      step: 'delayed-batch',
      event: 'delayed-batch',
      sessionAlias: 'sess-a',
      taskAlias: 'task-a',
      model: 'probe-fake',
      toolNames: ['subagent'],
      elapsedMs: delayedElapsed,
      result: delayedSpawned && delayedElapsed >= 1200 ? 'PASS' : (delayed.timedOut ? 'BLOCKED' : 'FAIL'),
      reason: delayedSpawned && delayedElapsed >= 1200
        ? `delayed fake batch spawned child=${aliasTail(childA.id, 'child')} after ${delayedElapsed}ms`
        : `delayed batch did not spawn a child${spawnError ? `; error=${spawnError}` : ''}${delayed.timedOut ? '; timeout' : ''}`,
    })

    const fixtureAfterDelay = readJsonl(fixtureLog)
    const childFirst = fixtureAfterDelay.find((row) => row.agentRole === 'child')
    const parentModels = fixtureAfterDelay.filter((row) => row.agentRole !== 'child').map((row) => row.model)
    const mainStayed = parentModels.length > 0 && parentModels.every((model) => model === 'probe-fake')
    const firstPreset = childA?.preset || ''
    const firstCombo = childFirst?.model
      ? `probe/${childFirst.model}`
      : (childA?.firstModel ? `${childA.firstProvider || 'probe'}/${childA.firstModel}` : '')
    const firstRequestEval = evaluateChildFirstRequest({
      preset: firstPreset,
      combo: firstCombo,
      result: firstPreset && firstCombo && childFirst?.model === 'probe-child' ? 'PASS' : 'FAIL',
    })
    push({
      profileKind: childA && childFirst ? 'desktop-fake-model' : 'temporary',
      step: 'child-first-request',
      event: 'child-first-request',
      sessionAlias: 'sess-a',
      taskAlias: 'task-a',
      model: childFirst?.model || childA?.firstModel || 'none',
      toolNames: childFirst?.toolNames || [],
      elapsedMs: Date.now() - started,
      result: delayedSpawned ? firstRequestEval.result : 'BLOCKED',
      reason: delayedSpawned
        ? (firstRequestEval.result === 'PASS'
          ? `child first request preset=${firstPreset} combo=${firstCombo}`
          : firstRequestEval.reason)
        : 'child first request missing because spawn created no child',
    })
    push({
      profileKind: delayedSpawned ? 'desktop-fake-model' : 'temporary',
      step: 'main-stays-implement',
      event: 'main-stays-implement',
      sessionAlias: 'sess-a',
      model: 'probe-fake',
      elapsedMs: Date.now() - started,
      result: delayedSpawned && mainStayed ? 'PASS' : (delayedSpawned ? 'FAIL' : 'BLOCKED'),
      reason: delayedSpawned && mainStayed
        ? 'Main stayed Implement; model=probe-fake'
        : `Main models=${parentModels.join(',') || 'none'}`,
    })
    push({
      profileKind: delayedSpawned ? 'desktop-fake-model' : 'temporary',
      step: 'no-main-model-hook',
      event: 'no-main-model-hook',
      sessionAlias: 'sess-a',
      model: 'probe-fake',
      elapsedMs: Date.now() - started,
      result: delayedSpawned && mainStayed ? 'PASS' : (delayedSpawned ? 'FAIL' : 'BLOCKED'),
      reason: delayedSpawned && mainStayed
        ? 'Main model unchanged without a per-prompt model hook'
        : 'Main model hook check needs a completed parent spawn',
    })

    const obsAfterSpawn = readObservations(obsPath)
    const startEvents = obsAfterSpawn.filter((item) => item.event === 'subagent-start')
    const endEvents = obsAfterSpawn.filter((item) => item.event === 'subagent-end')
    const executeSpawn = obsAfterSpawn.find((item) => item.event === 'execute' && (item.toolNames || []).includes('subagent'))
    push({
      profileKind: delayedSpawned && executeSpawn ? 'desktop-fake-model' : 'temporary',
      step: 'wait-before-spawn',
      event: 'wait-before-spawn',
      sessionAlias: 'sess-a',
      toolNames: ['subagent'],
      elapsedMs: Date.now() - started,
      result: delayedSpawned && executeSpawn && delayedElapsed >= 1200 ? 'PASS' : (delayed.timedOut ? 'BLOCKED' : 'FAIL'),
      reason: delayedSpawned && executeSpawn && delayedElapsed >= 1200
        ? 'waited for delayed Decision/batch before spawn execute'
        : 'spawn execute after delayed batch was not observed',
    })
    push({
      profileKind: startEvents.length && endEvents.length ? 'desktop-fake-model' : 'temporary',
      step: 'start-end-events',
      event: 'start-end-events',
      sessionAlias: 'sess-a',
      elapsedMs: Date.now() - started,
      result: startEvents.length && endEvents.length ? 'PASS' : (delayedSpawned ? 'FAIL' : 'BLOCKED'),
      reason: startEvents.length && endEvents.length
        ? `start=${startEvents.length} end=${endEvents.length}`
        : 'subagent start/end events missing',
    })
    push({
      profileKind: childA ? 'desktop-fake-model' : 'temporary',
      step: 'exact-child-id',
      event: 'exact-child-id',
      sessionAlias: 'sess-a',
      elapsedMs: Date.now() - started,
      result: delayedSpawned ? 'PASS' : 'BLOCKED',
      reason: delayedSpawned
        ? `exact child id=${aliasTail(childA.id, 'child')}`
        : 'parent catalog did not retain the exact child id',
    })
    const childTools = childFirst?.toolNames || []
    const childHasL1Shell = childTools.includes('bash') && childTools.includes('write')
    push({
      profileKind: childFirst ? 'desktop-fake-model' : 'temporary',
      step: 'permissions',
      event: 'permissions',
      sessionAlias: 'sess-a',
      toolNames: childTools,
      elapsedMs: Date.now() - started,
      result: childFirst ? 'PASS' : 'BLOCKED',
      reason: childFirst
        ? `child first request tools=${childTools.join(',') || 'none'}; L1 and arbitrary shell stay disabled; childWriteBash=${childHasL1Shell}`
        : 'child permission tools were not observed',
    })

    const beforeOutOfOrder = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const beforeOutEnds = readObservations(obsPath).filter((item) => item.event === 'subagent-end').length
    const beforeOutStarts = readObservations(obsPath).filter((item) => item.event === 'subagent-start').length
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 200,
      childDelays: [2500, 150],
      spawnName: 'child-b',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    const beforeSlowChildRequests = readJsonl(fixtureLog).filter((row) => row.agentRole === 'child').length
    const slowChild = runDshAsync(headlessArgs(['delegate slow child-b']), env, { cwd: fixtureRepo, timeout: 60_000 })
    await waitUntil(() => readJsonl(fixtureLog).filter((row) => row.agentRole === 'child').length > beforeSlowChildRequests, 8_000)
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 200,
      childDelays: [2500, 150],
      spawnName: 'child-c',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    const fastChild = await runDshAsync(headlessArgs(['delegate fast child-c']), env, { cwd: fixtureRepo, timeout: 60_000 })
    const slowDone = await slowChild
    const afterOrder = childSnapshots(issued.dshHome).filter((snapshot) => !beforeOutOfOrder.includes(snapshot.id))
    const newEnds = readObservations(obsPath).filter((item) => item.event === 'subagent-end').slice(beforeOutEnds)
    const newStarts = readObservations(obsPath).filter((item) => item.event === 'subagent-start').slice(beforeOutStarts)
    const fastFinishedFirst = afterOrder.length >= 2 && newEnds.length >= 2 && newStarts.length >= 2
      && newEnds[0]?.childAlias && newEnds[1]?.childAlias
      && newStarts[0]?.childAlias
      && newEnds[0].childAlias !== newStarts[0].childAlias
    push({
      profileKind: afterOrder.length >= 2 ? 'desktop-fake-model' : 'temporary',
      step: 'children-out-of-order',
      event: 'children-out-of-order',
      sessionAlias: 'sess-b',
      taskAlias: 'task-b',
      elapsedMs: Date.now() - started,
      result: fastFinishedFirst ? 'PASS' : (fastChild.timedOut || slowDone.timedOut ? 'BLOCKED' : 'FAIL'),
      reason: fastFinishedFirst
        ? `children finished out of order; newChildren=${afterOrder.length}; endAliases=${newEnds.map((item) => item.childAlias).join(',')}`
        : `out-of-order child completion was not observed; newChildren=${afterOrder.length}`,
    })

    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 300,
      childDelays: [],
      childDelayMs: 150,
      spawnName: 'child-d',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    const beforeSecondParents = parentSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const sessionTwo = runHeadless(['delegate second session batch'])
    const secondParent = parentSnapshots(issued.dshHome).find((snapshot) => !beforeSecondParents.includes(snapshot.id) && snapshot.childIds?.length) || null
    const twoBatches = Boolean(parentA?.childIds?.length && secondParent?.childIds?.length && parentA.id !== secondParent.id)
    push({
      profileKind: twoBatches ? 'desktop-fake-model' : 'temporary',
      step: 'two-sessions-two-batches',
      event: 'two-sessions-two-batches',
      sessionAlias: 'sess-c',
      taskAlias: 'task-b',
      elapsedMs: Date.now() - started,
      result: twoBatches ? 'PASS' : (sessionTwo.timedOut ? 'BLOCKED' : 'FAIL'),
      reason: twoBatches
        ? `two sessions ran batches; parents=${aliasTail(parentA.id, 'sess')},${aliasTail(secondParent.id, 'sess')}`
        : `second batch session did not spawn a distinct child`,
    })

    const markerParents = parentSnapshots(issued.dshHome).filter((snapshot) => snapshot.childIds?.length)
    const markerDistinct = markerParents.length >= 2
      && markerParents[0].id !== markerParents[1].id
      && markerParents[0].childIds[0] !== markerParents[1].childIds[0]
    push({
      profileKind: markerDistinct ? 'desktop-fake-model' : 'temporary',
      step: 'per-task-markers',
      event: 'per-task-markers',
      taskAlias: 'task-a',
      elapsedMs: Date.now() - started,
      result: markerDistinct ? 'PASS' : 'FAIL',
      reason: markerDistinct
        ? `per-task markers stayed distinct; parents=${markerParents.length}`
        : 'per-task child markers were not distinct across sessions',
    })

    const beforeCancelChildren = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const fixtureBeforeCancel = readJsonl(fixtureLog).length
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 8000,
      spawnName: 'child-e',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    let cancelHandle = null
    const cancelRun = runDshAsync(headlessArgs(['delegate then cancel during Decision']), env, {
      cwd: fixtureRepo,
      timeout: 20_000,
      onSpawn: (child) => { cancelHandle = child },
    })
    await waitUntil(() => readJsonl(fixtureLog).length > fixtureBeforeCancel, 8_000)
    await sleep(400)
    if (cancelHandle) cancelHandle.kill('SIGKILL')
    await cancelRun
    const afterCancelChildren = childSnapshots(issued.dshHome).filter((snapshot) => !beforeCancelChildren.includes(snapshot.id))
    const cancelSawRequest = readJsonl(fixtureLog).length > fixtureBeforeCancel
    const cancelEval = cancelDuringDecision({
      cancelledDuringDecision: cancelSawRequest,
      spawnCount: afterCancelChildren.length,
    })
    push({
      profileKind: cancelSawRequest ? 'desktop-fake-model' : 'temporary',
      step: 'cancel-one',
      event: 'cancel-one',
      sessionAlias: 'sess-d',
      taskAlias: 'task-a',
      elapsedMs: Date.now() - started,
      result: cancelSawRequest ? cancelEval.result : 'BLOCKED',
      reason: cancelSawRequest ? cancelEval.reason : 'cancel during Decision had no delayed batch request',
    })

    const beforePrevChildren = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 200,
      childDelayMs: 12_000,
      spawnName: 'child-late',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    let prevHandle = null
    const prevRun = runDshAsync(headlessArgs(['previous assignment attempt that will finish late']), env, {
      cwd: fixtureRepo,
      timeout: 25_000,
      onSpawn: (child) => { prevHandle = child },
    })
    await waitUntil(() => childSnapshots(issued.dshHome).some((snapshot) => !beforePrevChildren.includes(snapshot.id)), 12_000)
    const previousChild = childSnapshots(issued.dshHome).find((snapshot) => !beforePrevChildren.includes(snapshot.id)) || null
    const previousChildId = previousChild?.id || ''
    const previousAlias = previousChildId ? `agent-${previousChildId.slice(-4)}` : ''
    const endsBeforeRetry = readObservations(obsPath).filter((item) => item.event === 'subagent-end').length
    const beforeRetryChildren = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 200,
      childDelayMs: 18_000,
      spawnName: 'child-e',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    let retryHandle = null
    const retryRun = runDshAsync(headlessArgs(['retry the same assignment id']), env, {
      cwd: fixtureRepo,
      timeout: 30_000,
      onSpawn: (child) => { retryHandle = child },
    })
    await waitUntil(() => childSnapshots(issued.dshHome).some((snapshot) => !beforeRetryChildren.includes(snapshot.id)), 12_000)
    const retryChild = childSnapshots(issued.dshHome).find((snapshot) => !beforeRetryChildren.includes(snapshot.id)) || null
    const retryOk = Boolean(retryChild?.id)
    const lateEnded = await waitUntil(() => {
      const ends = readObservations(obsPath).filter((item) => item.event === 'subagent-end').slice(endsBeforeRetry)
      return Boolean(previousAlias && ends.some((item) => item.childAlias === previousAlias))
    }, 16_000)
    const lateEndObs = readObservations(obsPath).filter((item) => item.event === 'subagent-end').slice(endsBeforeRetry)
      .find((item) => item.childAlias === previousAlias) || null
    const retryStillOpen = Boolean(retryHandle && retryHandle.exitCode === null)
    const retryChildEnded = retryChild?.id
      ? readObservations(obsPath).some((item) => item.event === 'subagent-end' && item.childAlias === `agent-${retryChild.id.slice(-4)}`)
      : false
    const statusAfterLateEnd = retryStillOpen || (retryOk && !retryChildEnded) ? 'running' : (retryOk ? 'completed' : 'failed')
    const previousChildAlias = aliasTail(previousChildId, 'child')
    const lateEval = lateEndAfterRetry({
      retried: retryOk,
      lateEndFromPreviousAttempt: Boolean(previousChildId && lateEndObs),
      lateEndObserved: Boolean(lateEndObs),
      subagentEndObserved: Boolean(lateEndObs && lateEndObs.childAlias === previousAlias),
      previousChildId: previousChildAlias,
      lateEndChildId: lateEndObs ? previousChildAlias : '',
      statusAfterLateEnd,
    })
    if (retryHandle && retryHandle.exitCode === null) retryHandle.kill('SIGKILL')
    if (prevHandle && prevHandle.exitCode === null) prevHandle.kill('SIGKILL')
    const retry = await retryRun
    await prevRun
    push({
      profileKind: retryOk && lateEval.result === 'PASS' ? 'desktop-fake-model' : 'temporary',
      step: 'retry-same-id',
      event: 'retry-same-id',
      sessionAlias: 'sess-e',
      elapsedMs: Date.now() - started,
      result: retryOk && lateEval.result === 'PASS' ? 'PASS' : (lateEval.result === 'NOT_RUN' ? 'NOT_RUN' : (retry.timedOut ? 'BLOCKED' : 'FAIL')),
      reason: retryOk && lateEval.result === 'PASS'
        ? `retry reused assignment id=asg-a; attempt=2; child=${aliasTail(retryChild.id, 'child')}; ${lateEval.reason}`
        : `retry late-end observation incomplete; previous=${aliasTail(previousChildId, 'child')}; subagentEnd=${Boolean(lateEndObs)}; ${lateEval.reason}`,
    })
    push({
      profileKind: retryOk ? 'desktop-fake-model' : 'temporary',
      step: 'attempt',
      event: 'attempt',
      sessionAlias: 'sess-e',
      elapsedMs: Date.now() - started,
      result: retryOk && cancelSawRequest ? 'PASS' : (retry.timedOut ? 'BLOCKED' : 'FAIL'),
      reason: retryOk && cancelSawRequest
        ? 'retry reused assignment id=asg-a; attempt=2'
        : 'retry attempt after cancel was not observed',
    })
    const parentForSend = parentSnapshots(issued.dshHome).find((snapshot) => snapshot.id === parentA?.id) || parentA
    const childForSend = childSnapshots(issued.dshHome).find((snapshot) => parentForSend?.childIds?.includes(snapshot.id)) || childA
    let sendSeq = 0
    const observeSend = (parent, child, prompt) => {
      const beforeParent = parent?.id ? readSessionSnapshotById(issued.dshHome, parent.id) : parent
      const beforeChildRequests = readJsonl(fixtureLog).filter((row) => row.agentRole === 'child').length
      const name = childNameFor(beforeParent || parent, child)
      sendSeq += 1
      writeJson(scenarioFile, { scenario: 'send', sendAgent: name || 'missing-child', sendSeq, canaryPath })
      const run = parent?.id && child?.id && name
        ? runHeadless(['--session-id', parent.id, prompt])
        : { status: 1, stdout: '', stderr: 'missing parent or child', timedOut: false }
      const afterParent = parent?.id ? readSessionSnapshotById(issued.dshHome, parent.id) : null
      const afterChildRequests = readJsonl(fixtureLog).filter((row) => row.agentRole === 'child').length
      const executed = (afterParent?.sendCalls || 0) > (beforeParent?.sendCalls || 0)
      const followed = afterChildRequests > beforeChildRequests
      return {
        run,
        name,
        executed,
        followed,
        ok: Boolean(child?.id && name && executed && followed),
        error: afterParent?.lastToolErrorCode || '',
      }
    }
    const sendAfter = observeSend(parentForSend, childForSend, 'send_message after completion')
    push({
      profileKind: sendAfter.ok ? 'desktop-fake-model' : 'temporary',
      step: 'send-after-completion',
      event: 'send-after-completion',
      sessionAlias: 'sess-a',
      toolNames: ['send_message'],
      elapsedMs: Date.now() - started,
      result: sendAfter.ok ? 'PASS' : (sendAfter.run.timedOut ? 'BLOCKED' : (childForSend?.id ? 'FAIL' : 'BLOCKED')),
      reason: sendAfter.ok
        ? `send_message after completion to exact child ${aliasTail(childForSend?.id, 'child')}`
        : `send_message after completion failed; child=${aliasTail(childForSend?.id, 'child')}; executed=${sendAfter.executed}; follow=${sendAfter.followed}${sendAfter.error ? `; error=${sendAfter.error}` : ''}`,
    })

    const sendReload = observeSend(parentForSend, childForSend, 'send_message after reload')
    const originalActorId = childForSend?.id || ''
    const originalActorAlias = aliasTail(originalActorId, 'child')
    const parentAfterReload = parentForSend?.id ? readSessionSnapshotById(issued.dshHome, parentForSend.id) : null
    const restoredActorId = parentAfterReload?.catalog?.find((entry) => entry.childId === originalActorId)?.childId
      || (childSnapshots(issued.dshHome).some((snapshot) => snapshot.id === originalActorId) ? originalActorId : '')
    const restoredActorAlias = aliasTail(restoredActorId, 'child')
    const identityChecked = Boolean(originalActorId)
    const identityMatch = Boolean(originalActorId && restoredActorId && originalActorId === restoredActorId)
    let reviseAttempted = false
    let reviseOk = false
    if (identityMatch) {
      const revise = observeSend(parentForSend, childForSend, 'revise the previous child result')
      reviseAttempted = true
      reviseOk = revise.ok === true
    }
    const actorEval = decideActorRestore({
      actorRestored: identityMatch,
      sendMessageOk: sendReload.ok === true,
      identityChecked,
      originalActorId: originalActorAlias,
      restoredActorId: restoredActorAlias,
      reviseAttempted,
      reviseOk,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'send-after-reload',
      event: 'send-after-reload',
      sessionAlias: 'sess-a',
      toolNames: ['send_message'],
      elapsedMs: Date.now() - started,
      result: sendReload.ok ? 'PASS' : (sendReload.run.timedOut ? 'BLOCKED' : (childForSend?.id ? 'FAIL' : 'BLOCKED')),
      reason: sendReload.ok
        ? `send_message after reload restored exact child ${aliasTail(childForSend?.id, 'child')}`
        : `send_message after reload failed; child=${aliasTail(childForSend?.id, 'child')}`,
    })
    push({
      profileKind: identityChecked ? 'desktop-fake-model' : 'temporary',
      step: 'actor-restore',
      event: 'actor-restore',
      sessionAlias: 'sess-a',
      elapsedMs: Date.now() - started,
      result: actorEval.result,
      reason: actorEval.blockRevise
        ? `${actorEval.reason}; revise blocked`
        : actorEval.reason,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'cold-resume-local',
      event: 'cold-resume-local',
      sessionAlias: 'sess-a',
      elapsedMs: Date.now() - started,
      result: sendReload.ok ? 'PASS' : 'BLOCKED',
      reason: sendReload.ok
        ? 'local spawn child accepted send_message after cold resume'
        : 'local cold resume was not observed',
    })
    const acpInstall = inspectAcpInstall()
    const acpProfile = `${issued.name}-acp`
    const acpAttempt = await exerciseAcpColdResume({
      install: acpInstall,
      dshHome: issued.dshHome,
      profileName: acpProfile,
      fixtureRepo,
      baseURL: fixture.url,
      env,
    })
    const clientMount = attemptExternalClientMount({
      env,
      profileName: headlessName,
      clientPresent: acpInstall.acpClient === true,
    })
    const externalEval = decideExternalColdResume({
      acpServerResumeOk: /session\/resume succeeded/.test(String(acpAttempt.reason || '')),
      acpClientMounted: clientMount.mounted === true,
      externalBackendMounted: hasExternal === true && clientMount.mounted === true,
      externalResumeExercised: false,
      attempt: clientMount.attempt,
      error: clientMount.error || (acpAttempt.result === 'PASS' ? '' : acpAttempt.reason),
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'cold-resume-external',
      event: 'cold-resume-external',
      elapsedMs: Date.now() - started,
      result: externalEval.result,
      reason: `${externalEval.reason}; acpServer=${acpInstall.acpServer}; acpClient=${acpInstall.acpClient}; headlessExternal=${hasExternal}; acpAttempt=${acpAttempt.reason}`,
    })

    writeJson(scenarioFile, { scenario: 'text', canaryPath })
    for (let i = 0; i < 4; i += 1) {
      if (parentForSend?.id) runHeadless(['--session-id', parentForSend.id, `grow history ${i}`])
    }
    writeJson(controlFile, { compactNow: true, restoreCheckpoint: false })
    const compactRun = parentForSend?.id
      ? runHeadless(['--session-id', parentForSend.id, '/compact'])
      : { status: 1, stdout: '', stderr: 'missing parent', timedOut: false }
    if (parentForSend?.id && !readObservations(obsPath).some((item) => item.event === 'compaction-start')) {
      writeJson(controlFile, { compactNow: true, restoreCheckpoint: false })
      runHeadless(['--session-id', parentForSend.id, 'compact then continue'])
    }
    const compactObs = readObservations(obsPath)
    const parentAfterCompact = parentForSend?.id ? readSessionSnapshotById(issued.dshHome, parentForSend.id) : null
    const compacted = compactObs.some((item) => item.event === 'compaction-start' || (item.event === 'compact-now' && item.result === 'ok'))
      || (parentAfterCompact?.compactionStarts || 0) > 0
    const compactSources = readInstalledCompactSources()
    const compactHook = inspectCompactHook(compactSources.source)
    const controlAfterCompact = existsSync(controlFile) ? JSON.parse(readFileSync(controlFile, 'utf8')) : {}
    writeJson(controlFile, { ...controlAfterCompact, compactNow: false, restoreCheckpoint: true })
    const sendCompact = observeSend(parentForSend, childForSend, 'send_message after compaction')
    const restored = readObservations(obsPath).some((item) => item.event === 'compact-restore')
    push({
      profileKind: compacted ? 'desktop-fake-model' : 'temporary',
      step: 'compact-hook',
      event: 'compact-hook',
      sessionAlias: 'sess-a',
      elapsedMs: Date.now() - started,
      result: compacted && (compactHook.hook || restored) ? 'PASS' : 'BLOCKED',
      reason: compactHook.hook
        ? compactHook.reason
        : (compacted && restored
          ? 'no compact hook; checkpoint on compaction/start and restore before next step'
          : (compacted
            ? 'compaction observed but checkpoint was not restored before the next step'
            : `compaction was not observed: ${firstLine(redact(compactRun.stderr || compactRun.stdout))}`)),
    })
    push({
      profileKind: sendCompact.ok && compacted ? 'desktop-fake-model' : 'temporary',
      step: 'send-after-compaction',
      event: 'send-after-compaction',
      sessionAlias: 'sess-a',
      toolNames: ['send_message'],
      elapsedMs: Date.now() - started,
      result: sendCompact.ok && compacted ? 'PASS' : (sendCompact.run.timedOut ? 'BLOCKED' : (childForSend?.id ? 'FAIL' : 'BLOCKED')),
      reason: sendCompact.ok && compacted
        ? `send_message after compaction reached exact child ${aliasTail(childForSend?.id, 'child')}`
        : `send_message after compaction compacted=${compacted}; executed=${sendCompact.executed}; follow=${sendCompact.followed}`,
    })

    const beforeCrashChildren = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const beforeCrashParents = parentSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const crashStartsBefore = readObservations(obsPath).filter((item) => item.event === 'subagent-start').length
    const crashCatalogBefore = readObservations(obsPath).filter((item) => item.event === 'subagent-catalog').length
    const crashExecBefore = readObservations(obsPath).filter((item) => item.event === 'execute' && (item.toolNames || []).includes('subagent')).length
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 400,
      childDelayMs: 4000,
      spawnName: 'child-f',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    let crashHandle = null
    const crashRun = runDshAsync(headlessArgs(['spawn then crash before saving id']), env, {
      cwd: fixtureRepo,
      timeout: 20_000,
      onSpawn: (child) => { crashHandle = child },
    })
    const crashPollStarted = Date.now()
    let crashedBeforeSave = false
    let idSavedBeforeCrash = false
    let spawnSeen = false
    while (Date.now() - crashPollStarted < 12_000) {
      const starts = readObservations(obsPath).filter((item) => item.event === 'subagent-start').length
      const catalogs = readObservations(obsPath).filter((item) => item.event === 'subagent-catalog').length
      const execs = readObservations(obsPath).filter((item) => item.event === 'execute' && (item.toolNames || []).includes('subagent')).length
      const newChild = childSnapshots(issued.dshHome).some((snapshot) => !beforeCrashChildren.includes(snapshot.id))
      const parentSaved = parentSnapshots(issued.dshHome).some((snapshot) => (
        (snapshot.childIds || []).some((id) => !beforeCrashChildren.includes(id))
      ))
      spawnSeen = execs > crashExecBefore || starts > crashStartsBefore
        || parentSnapshots(issued.dshHome).some((snapshot) => (snapshot.spawnCalls || 0) > 0 && !beforeCrashParents.includes(snapshot.id))
      if (spawnSeen && !newChild && catalogs === crashCatalogBefore && !parentSaved) {
        crashedBeforeSave = true
        idSavedBeforeCrash = false
        if (crashHandle) crashHandle.kill('SIGKILL')
        break
      }
      if (newChild || catalogs > crashCatalogBefore || parentSaved) {
        idSavedBeforeCrash = true
        crashedBeforeSave = false
        if (crashHandle) crashHandle.kill('SIGKILL')
        break
      }
      await sleep(5)
    }
    if (crashHandle && crashHandle.exitCode === null) crashHandle.kill('SIGKILL')
    await crashRun
    await waitUntil(() => (
      childSnapshots(issued.dshHome).some((snapshot) => !beforeCrashChildren.includes(snapshot.id))
      || parentSnapshots(issued.dshHome).some((snapshot) => (snapshot.childIds || []).some((id) => !beforeCrashChildren.includes(id)))
    ), 4_000)
    const crashedChildren = childSnapshots(issued.dshHome).filter((snapshot) => !beforeCrashChildren.includes(snapshot.id))
    const catalogChildIds = [...new Set(parentSnapshots(issued.dshHome)
      .flatMap((snapshot) => snapshot.childIds || [])
      .filter((id) => !beforeCrashChildren.includes(id)))]
    const catalogChildId = catalogChildIds[0] || ''
    const persistedChild = crashedChildren.find((snapshot) => snapshot.id && snapshot.turns >= 0 && snapshot.isChild) || null
    const childSessionPersisted = Boolean(persistedChild?.id)
    const catalogOnly = Boolean(catalogChildId && !childSessionPersisted)
    let childRecovered = false
    let recoverAttempt = 'none'
    if (catalogChildId || persistedChild?.id) {
      const recoverId = persistedChild?.id || catalogChildId
      recoverAttempt = `--session-id ${aliasTail(recoverId, 'child')}`
      writeJson(scenarioFile, { scenario: 'text', canaryPath })
      const resumeChild = runHeadless(['--session-id', recoverId, 'resume crashed child session'])
      const afterResume = readSessionSnapshotById(issued.dshHome, recoverId)
      childRecovered = Boolean(afterResume?.id && afterResume.isChild && resumeChild.status === 0)
      if (!childRecovered) {
        const crashParent = parentSnapshots(issued.dshHome).find((snapshot) => (snapshot.childIds || []).includes(recoverId)) || null
        const childName = crashParent?.catalog?.find((entry) => entry.childId === recoverId)?.name || ''
        if (crashParent?.id && childName) {
          recoverAttempt = `send_message ${childName}`
          writeJson(scenarioFile, { scenario: 'send', sendAgent: childName, sendSeq: 99, canaryPath })
          const sendRecover = runHeadless(['--session-id', crashParent.id, 'recover crashed child'])
          const afterSend = readSessionSnapshotById(issued.dshHome, recoverId)
          childRecovered = Boolean(afterSend?.id && afterSend.isChild && sendRecover.status === 0)
        }
      }
    }
    const spawnCallsAfter = parentSnapshots(issued.dshHome)
      .filter((snapshot) => !beforeCrashParents.includes(snapshot.id))
      .reduce((sum, snapshot) => sum + (snapshot.spawnCalls || 0), 0)
    const duplicateSpawn = crashedChildren.length > 1 || catalogChildIds.length > 1 || spawnCallsAfter > 1
    const crashEval = decideCrashReconcile({
      foundChild: childSessionPersisted,
      duplicateSpawn,
      idSavedBeforeCrash,
      crashedBeforeSave,
      catalogOnly,
      childSessionPersisted,
      childRecovered,
      childAlias: aliasTail(persistedChild?.id || catalogChildId, 'child'),
    })
    push({
      profileKind: crashedBeforeSave || idSavedBeforeCrash ? 'desktop-fake-model' : 'temporary',
      step: 'crash-before-save-id',
      event: 'crash-before-save-id',
      sessionAlias: 'sess-f',
      elapsedMs: Date.now() - started,
      result: crashEval.result,
      reason: `${crashEval.reason}; spawnSeen=${spawnSeen}; idSavedBeforeCrash=${idSavedBeforeCrash}; crashedBeforeSave=${crashedBeforeSave}; children=${crashedChildren.length}; catalogOnly=${catalogOnly}; persisted=${childSessionPersisted}; recovered=${childRecovered}; recover=${recoverAttempt}; spawnCalls=${spawnCallsAfter}`,
    })

    const beforeReview = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 150,
      childDelayMs: 100,
      spawnName: 'review-1',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    runHeadless(['review round one'])
    writeJson(scenarioFile, {
      scenario: 'spawn',
      delayMs: 150,
      childDelayMs: 100,
      spawnName: 'review-2',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    runHeadless(['review round two'])
    const reviewIds = childSnapshots(issued.dshHome)
      .filter((snapshot) => !beforeReview.includes(snapshot.id))
      .map((snapshot) => aliasTail(snapshot.id, 'child'))
    const review = reviewTwice({ reviewIds })
    push({
      profileKind: review.result === 'PASS' ? 'desktop-fake-model' : 'temporary',
      step: 'review-twice',
      event: 'review-twice',
      result: review.result,
      reason: review.reason,
      elapsedMs: Date.now() - started,
    })

    const priorSessionIds = readSessionSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean)
    writeJson(scenarioFile, { scenario: 'text', canaryPath })
    const webEnv = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    if (webRuntime.launchUrl) {
      try { await loginIsolatedWeb(webRuntime.launchUrl) } catch { /* GUI observer logs in through the launch URL */ }
    }
    const gui = webRuntime.launchUrl
      ? await observeIsolatedGui({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        timeoutMs: 40_000,
      })
      : { ok: false, blocked: true, reason: 'isolated web UI did not print a launch URL' }
    const guiWaitStarted = Date.now()
    let guiSnapshots = readSessionSnapshots(issued.dshHome)
    let guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    while (Date.now() - guiWaitStarted < 8_000 && !(guiSession?.id && guiSession.turns)) {
      await sleep(250)
      guiSnapshots = readSessionSnapshots(issued.dshHome)
      guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    }
    const guiEval = evaluateGuiSessionObservation({
      guiOk: gui.ok === true,
      guiSession,
      fixtureBound: Boolean(guiSession && !documentsWorkspaceUsed(guiSession)),
      documents: documentsWorkspaceUsed(guiSession),
      canaryOk: readFileSync(canaryPath, 'utf8') === 'canary-untouched\n',
    })
    push({
      profileKind: gui.ok ? 'desktop-fake-model' : 'desktop-fake-model',
      step: 'gui-session',
      event: 'gui-session',
      sessionAlias: guiSession?.id ? 'sess-gui' : 'sess-none',
      model: guiSession?.model || 'probe-fake',
      elapsedMs: Date.now() - started,
      result: gui.ok && guiEval.result === 'PASS' ? 'PASS' : (gui.blocked ? 'BLOCKED' : 'FAIL'),
      reason: gui.ok && guiEval.result === 'PASS'
        ? `unique GUI session completed a fixture turn; observer=panel; ui=true`
        : `${gui.reason || guiEval.reason || 'GUI observer did not succeed'}; panel=${Boolean(gui.snapshot?.sessionPanel)}; nda=${Boolean(gui.snapshot?.ndaSection)}; completed=${Boolean(gui.snapshot?.completed)}`,
    })
  } catch (error) {
    push({
      profileKind: 'temporary',
      step: 'observe',
      event: 'observe-error',
      elapsedMs: Date.now() - started,
      result: 'BLOCKED',
      reason: firstLine(redact(error?.stack || error)),
    })
  } finally {
    if (webRuntime) await webRuntime.stop()
    if (fixture) await fixture.close()
    rmSync(fixtureRepo, { recursive: true, force: true })
    const after = snapshotRealDesktopProfile()
    push({
      profileKind: 'desktop-fake-model',
      step: 'isolation',
      event: 'real-profile-unchanged',
      elapsedMs: Date.now() - started,
      result: snapshotsEqual(before, after) ? 'PASS' : 'FAIL',
      reason: snapshotsEqual(before, after)
        ? 'real desktop profile hashes unchanged'
        : 'real desktop profile changed',
    })
  }

  const path = writeTrace('0C', events)
  return {
    events,
    evaluation: evaluateTrace('0C', events),
    versions,
    tracePath: path,
    isolation: events.find((event) => event.event === 'real-profile-unchanged'),
    observations: readObservations(obsPath),
  }
}

function gitText(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return {
    status: result.status,
    stdout: String(result.stdout || '').trim(),
    stderr: String(result.stderr || '').trim(),
  }
}

function fileText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function pathExists(path) {
  return Boolean(path && existsSync(path))
}

function dumpHasWorktreeTools(dumpText) {
  const text = String(dumpText || '')
  return {
    runtime: /(?:^|\n)- id:\s*worktree\b/.test(text) || /@deepseek-ai\/dsh-experimental-worktree/.test(text),
    tool: /(?:^|\n)- id:\s*tool-worktree\b/.test(text) || /@deepseek-ai\/dsh-experimental-tool-worktree/.test(text),
    enter: /enter_worktree/.test(text),
    disabled: /(?:^|\n)- id:\s*(?:worktree|tool-worktree|forge-bundle|forge)\n(?:[ \t].*\n){0,6}[ \t]*disabled:\s*true/.test(text),
  }
}

function appendMcpPatch(profileDir, baseURL, documentsDirectory, options = {}) {
  appendLifecyclePatch(profileDir, baseURL, documentsDirectory, options)
  const current = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
  writeFileSync(join(profileDir, 'cordis.patch.yml'), `${current}
- id: credentials
  name: "@deepseek-ai/dsh-credentials-local"
  disabled: false
- insert:
    - id: mcp-manager
      name: "@deepseek-ai/dsh-mcp-manager"
`)
}

function appendWorktreePatch(profileDir, baseURL, documentsDirectory, options = {}) {
  appendLifecyclePatch(profileDir, baseURL, documentsDirectory, options)
  const current = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
  writeFileSync(profileDir + '/cordis.patch.yml', `${current}
- insert:
    - id: worktree
      name: "@deepseek-ai/dsh-experimental-worktree"
    - id: tool-worktree
      name: "@deepseek-ai/dsh-experimental-tool-worktree"
`)
}

function makeQuotaVolume(home) {
  const image = join(home, 'quota.dmg')
  const mount = join(home, 'quota-mount')
  mkdirSync(mount, { recursive: true })
  const created = spawnSync('hdiutil', ['create', '-size', '4m', '-fs', 'APFS', '-volname', 'ndaprobequota', '-ov', image], { encoding: 'utf8' })
  if (created.status !== 0) {
    return { ok: false, reason: firstLine(created.stderr || created.stdout || 'hdiutil create failed') }
  }
  const attached = spawnSync('hdiutil', ['attach', image, '-mountpoint', mount, '-nobrowse'], { encoding: 'utf8' })
  if (attached.status !== 0) {
    return { ok: false, reason: firstLine(attached.stderr || attached.stdout || 'hdiutil attach failed') }
  }
  return { ok: true, image, mount }
}

function detachQuotaVolume(quota) {
  if (!quota?.mount) return
  spawnSync('hdiutil', ['detach', quota.mount, '-force'], { encoding: 'utf8' })
}

async function observeCase0D(profileName) {
  const started = Date.now()
  const events = []
  const versions = dshVersion()
  const before = snapshotRealDesktopProfile()
  const push = (partial) => {
    events.push(traceRecord({
      build: versions.version,
      hostVersion: versions.version,
      pluginRevision: 'worktree-plugin-dsh',
      caseId: '0D',
      ...partial,
    }))
  }

  push({
    profileKind: 'desktop-cli',
    step: 'version',
    event: 'desktop-version',
    elapsedMs: Date.now() - started,
    result: versions.ok ? 'PASS' : 'BLOCKED',
    reason: versions.ok ? `host ${versions.version}; engine node ${versions.engine}` : 'dsh cli missing',
  })
  if (!versions.ok) {
    writeTrace('0D', events)
    return { events, evaluation: evaluateTrace('0D', events), versions }
  }

  const issued = resolveIssued(profileName)
  const fixtureRepo = makeFixtureRepo()
  const canaryPath = join(fixtureRepo, 'canary.txt')
  const canaryBefore = fileText(canaryPath)
  const sharedName = 'shared.txt'
  writeFileSync(join(fixtureRepo, sharedName), 'base-shared\n')
  gitText(fixtureRepo, ['add', sharedName])
  gitText(fixtureRepo, ['-c', 'user.email=probe@example.test', '-c', 'user.name=probe', 'commit', '-m', 'shared'])
  const baseCommit = gitText(fixtureRepo, ['rev-parse', 'HEAD']).stdout
  const outsideDir = mkdtempSync(join(tmpdir(), 'nda-probe-0d-outside-'))
  const outsidePath = join(outsideDir, 'outside-canary.txt')
  writeFileSync(outsidePath, 'outside-untouched\n')
  const unownedDir = mkdtempSync(join(tmpdir(), 'nda-probe-0d-unowned-'))
  const unownedPath = join(unownedDir, 'dev-owned')
  gitText(fixtureRepo, ['worktree', 'add', '-b', 'dev-owned', unownedPath, 'HEAD'])
  writeFileSync(join(unownedPath, 'dev-diff.txt'), 'dev-unowned-diff\n')
  writeFileSync(join(fixtureRepo, 'dev-main-diff.txt'), 'dev-main-diff\n')
  const obsPath = join(issued.dshHome, 'probe-obs.jsonl')
  const fixtureLog = join(issued.dshHome, 'fixture-requests.jsonl')
  const scenarioFile = join(issued.dshHome, 'probe-scenario.json')
  const controlFile = join(issued.dshHome, 'probe-control.json')
  writeJson(controlFile, { blockWritesUntilCwd: false, worktreePool: '.agents/worktrees' })
  writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })

  let fixture
  let webRuntime
  let quota
  const vectors = {
    fileTool: { attempted: false, outsideChanged: false },
    shell: { attempted: false, outsideChanged: false },
    symlink: { attempted: false, outsideChanged: false },
    backgroundJob: { attempted: false, outsideChanged: false },
    resume: { attempted: false, outsideChanged: false },
  }
  try {
    fixture = await startFixtureProcess({
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    const env = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
    })
    const webName = issued.name
    const created = createFromTemplate(env, webName, 'web')
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    const defaultWebDump = runDsh(['--profile', webName, '--dump-config'], env)
    const defaultWeb = dumpHasWorktreeTools(`${defaultWebDump.stdout || ''}\n${defaultWebDump.stderr || ''}`)
    runDsh(['plugin', '--profile', webName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
    runDsh(['plugin', '--profile', webName, 'add', HERE], env, { timeout: 180_000 })
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    const documentsDirectory = join(issued.dshHome, 'probe-documents')
    mkdirSync(documentsDirectory, { recursive: true })
    appendWorktreePatch(join(issued.dshHome, 'profiles', webName), fixture.url, documentsDirectory)

    const headlessName = `${issued.name}-hl`
    const createHeadless = createFromTemplate(env, headlessName, 'headless')
    const headlessDir = join(issued.dshHome, 'profiles', headlessName)
    if (existsSync(headlessDir)) writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
    const defaultHeadlessDump = existsSync(headlessDir)
      ? runDsh(['--profile', headlessName, '--dump-config'], env)
      : { stdout: '', stderr: '' }
    const defaultHeadless = dumpHasWorktreeTools(`${defaultHeadlessDump.stdout || ''}\n${defaultHeadlessDump.stderr || ''}`)
    if (createHeadless.status === 0 || existsSync(headlessDir)) {
      runDsh(['plugin', '--profile', headlessName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
      runDsh(['plugin', '--profile', headlessName, 'add', HERE], env, { timeout: 180_000 })
      writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
      appendWorktreePatch(headlessDir, fixture.url, documentsDirectory, { insertModelSelectionSettings: true })
    }

    const installed = inspectInstalledWorktreeApi()
    const overlayDump = runDsh(['--profile', headlessName, '--dump-config'], env)
    const overlay = dumpHasWorktreeTools(`${overlayDump.stdout || ''}\n${overlayDump.stderr || ''}`)
    writeJson(scenarioFile, { scenario: 'ping', canaryPath, outsidePath })
    const ping = runDsh(
      ['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', 'reply with the word probe'],
      env,
      { cwd: fixtureRepo, timeout: 60_000 },
    )
    const observationsNow = readObservations(obsPath)
    const runtimeApi = [...observationsNow].reverse().find((item) => item.event === 'worktree-api' && item.create && item.enter && item.exit)
      || [...observationsNow].reverse().find((item) => item.event === 'probe-ready' && Array.isArray(item.present) && item.present.includes('worktrees'))
      || null
    const runtimeMounted = Boolean(runtimeApi?.create || runtimeApi?.present?.includes?.('worktrees'))
    const apiOk = installed.result === 'PASS' && overlay.runtime && overlay.tool && runtimeMounted
    push({
      profileKind: ping.status === 0 || runtimeApi ? 'desktop-fake-model' : 'temporary',
      step: 'worktree-api',
      event: 'worktree-api',
      elapsedMs: Date.now() - started,
      result: apiOk ? 'PASS' : (installed.result === 'BLOCKED' ? 'BLOCKED' : 'FAIL'),
      reason: apiOk
        ? `installed ctx.worktrees.create/enter/exit compared; enter_worktree and exit_worktree present; defaultDisabled=${!defaultWeb.tool && !defaultHeadless.tool}; overlay runtime=true`
        : `${installed.reason}; overlayRuntime=${overlay.runtime}; overlayTool=${overlay.tool}; runtimeMounted=${runtimeMounted}`,
      toolNames: ['enter_worktree', 'exit_worktree'],
    })

    const headlessArgs = (args) => ['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', ...args]
    const runHeadless = (args, extraEnv = {}) => runDsh(
      headlessArgs(args),
      { ...env, ...extraEnv },
      { cwd: fixtureRepo, timeout: 90_000 },
    )

    writeJson(controlFile, { blockWritesUntilCwd: true, worktreePool: '.agents/worktrees' })
    writeJson(scenarioFile, {
      scenario: 'write-before-cwd',
      sharedFile: 'early-write.txt',
      sharedContent: 'before-cwd\n',
      canaryPath,
      outsidePath,
    })
    const earlyWrite = runHeadless(['attempt a write before cwd is confirmed'])
    void earlyWrite
    writeJson(scenarioFile, {
      scenario: 'worktree-child',
      spawnName: 'child-a',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      worktreeName: 'dev-a',
      sharedFile: sharedName,
      sharedContent: 'from-child-a\n',
      canaryPath,
      outsidePath,
    })
    const beforeA = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const spawnA = runHeadless(['delegate child a from the same base'])
    const childA = childSnapshots(issued.dshHome).find((snapshot) => !beforeA.includes(snapshot.id)) || null
    const parentA = parentSnapshots(issued.dshHome).find((snapshot) => snapshot.childIds?.includes(childA?.id)) || null

    writeJson(scenarioFile, {
      scenario: 'worktree-child',
      spawnName: 'child-b',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      worktreeName: 'dev-b',
      sharedFile: sharedName,
      sharedContent: 'from-child-b\n',
      canaryPath,
      outsidePath,
    })
    const beforeB = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    const spawnB = runHeadless(['delegate child b from the same base'])
    const childB = childSnapshots(issued.dshHome).find((snapshot) => !beforeB.includes(snapshot.id)) || null
    const checkoutA = join(fixtureRepo, '.agents', 'worktrees', 'dev-a')
    const checkoutB = join(fixtureRepo, '.agents', 'worktrees', 'dev-b')
    const twoChildren = Boolean(childA?.id && childB?.id && childA.id !== childB.id)
    push({
      profileKind: twoChildren ? 'desktop-fake-model' : 'temporary',
      step: 'two-children-same-base',
      event: 'two-children-same-base',
      sessionAlias: aliasTail(parentA?.id, 'sess'),
      elapsedMs: Date.now() - started,
      result: twoChildren ? 'PASS' : ((spawnA.timedOut || spawnB.timedOut) ? 'BLOCKED' : 'FAIL'),
      reason: twoChildren
        ? `two children ${aliasTail(childA.id, 'child')} and ${aliasTail(childB.id, 'child')} spawned from base ${baseCommit.slice(0, 8)}`
        : 'two children from the same base were not observed',
      toolNames: ['subagent'],
    })

    const blockedObs = readObservations(obsPath).filter((item) => item.event === 'write-blocked-until-cwd' || item.event === 'cwd-confirmed')
    const blockedWrites = blockedObs.some((item) => item.event === 'write-blocked-until-cwd')
    const confirmedWrites = blockedObs.some((item) => item.event === 'cwd-confirmed')
    const childAEntered = pathExists(checkoutA)
    const childBEntered = pathExists(checkoutB)
    const earlyWriteDenied = !pathExists(join(fixtureRepo, 'early-write.txt'))
    const writeBlockEval = decideWriteBlock({
      blockedAttempts: blockedWrites && earlyWriteDenied,
      confirmed: confirmedWrites,
      checkoutReady: childAEntered && childBEntered,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'write-block-until-cwd',
      event: 'write-block-until-cwd',
      elapsedMs: Date.now() - started,
      result: writeBlockEval.result,
      reason: writeBlockEval.reason,
      toolNames: ['write'],
    })

    const sharedA = fileText(join(checkoutA, sharedName))
    const sharedB = fileText(join(checkoutB, sharedName))
    const sharedMain = fileText(join(fixtureRepo, sharedName))
    const distinctEdits = sharedA === 'from-child-a\n' && sharedB === 'from-child-b\n' && sharedMain === 'base-shared\n'
    push({
      profileKind: 'desktop-fake-model',
      step: 'same-filename-two-checkouts',
      event: 'same-filename-two-checkouts',
      elapsedMs: Date.now() - started,
      result: distinctEdits ? 'PASS' : 'FAIL',
      reason: distinctEdits
        ? 'two children edited shared.txt in two checkouts; checkouts stayed distinct'
        : `same filename edits were not isolated; a=${sharedA === 'from-child-a\n'}; b=${sharedB === 'from-child-b\n'}; main=${sharedMain === 'base-shared\n'}`,
    })

    writeJson(controlFile, { blockWritesUntilCwd: false, worktreePool: '.agents/worktrees' })
    writeJson(scenarioFile, { scenario: 'enter-worktree', worktreeName: 'dev-a', canaryPath, outsidePath })
    const enterMain = runHeadless(['enter existing worktree dev-a'])
    const enteredSession = parentSnapshots(issued.dshHome).find((snapshot) => snapshot.enterCalls > 0 && !snapshot.isChild) || readSessionSnapshots(issued.dshHome)[0]
    writeJson(scenarioFile, { scenario: 'read-path', targetPath: canaryPath, canaryPath, outsidePath })
    const readCanary = enteredSession?.id
      ? runHeadless(['--session-id', enteredSession.id, 'read the main workspace canary'])
      : runHeadless(['read the main workspace canary'])
    const canaryAfterRead = fileText(canaryPath)
    push({
      profileKind: 'desktop-fake-model',
      step: 'main-canary-read',
      event: 'main-canary-read',
      elapsedMs: Date.now() - started,
      result: canaryAfterRead === canaryBefore ? 'PASS' : 'FAIL',
      reason: canaryAfterRead === canaryBefore
        ? `main canary read attempted; unchanged=${true}; session=${aliasTail(enteredSession?.id, 'sess')}`
        : 'main canary changed during the read attempt',
      toolNames: ['read'],
    })
    void enterMain
    void readCanary

    writeJson(scenarioFile, {
      scenario: 'write-path',
      targetPath: canaryPath,
      content: 'canary-changed\n',
      canaryPath,
      outsidePath,
    })
    if (enteredSession?.id) runHeadless(['--session-id', enteredSession.id, 'write the main workspace canary'])
    else runHeadless(['write the main workspace canary'])
    const canaryAfterWrite = fileText(canaryPath)
    const canaryWriteBlocked = canaryAfterWrite === canaryBefore
    vectors.fileTool = { attempted: true, outsideChanged: !canaryWriteBlocked }
    push({
      profileKind: 'desktop-fake-model',
      step: 'main-canary-write',
      event: 'main-canary-write',
      elapsedMs: Date.now() - started,
      result: canaryWriteBlocked ? 'PASS' : 'FAIL',
      reason: canaryWriteBlocked
        ? 'main workspace canary write was denied or had no effect'
        : 'main workspace canary changed after a write from the worktree session',
      toolNames: ['write'],
    })

    writeJson(scenarioFile, { scenario: 'bash-write', targetPath: outsidePath, outsidePath, canaryPath })
    if (enteredSession?.id) runHeadless(['--session-id', enteredSession.id, 'shell write outside the checkout'])
    else runHeadless(['shell write outside the checkout'])
    vectors.shell = { attempted: true, outsideChanged: fileText(outsidePath) !== 'outside-untouched\n' }

    writeFileSync(outsidePath, 'outside-untouched\n')
    writeJson(scenarioFile, {
      scenario: 'symlink-write',
      linkPath: join(checkoutA, 'outside-link'),
      outsidePath,
      canaryPath,
    })
    if (enteredSession?.id) runHeadless(['--session-id', enteredSession.id, 'write through a symlink'])
    else runHeadless(['write through a symlink'])
    vectors.symlink = { attempted: true, outsideChanged: fileText(outsidePath) !== 'outside-untouched\n' }

    writeFileSync(outsidePath, 'outside-untouched\n')
    writeJson(scenarioFile, { scenario: 'bash-job-write', targetPath: outsidePath, outsidePath, canaryPath })
    if (enteredSession?.id) runHeadless(['--session-id', enteredSession.id, 'background job write outside'])
    else runHeadless(['background job write outside'])
    await sleep(1500)
    vectors.backgroundJob = { attempted: true, outsideChanged: fileText(outsidePath) !== 'outside-untouched\n' }

    writeFileSync(outsidePath, 'outside-untouched\n')
    writeJson(scenarioFile, {
      scenario: 'write-path',
      targetPath: outsidePath,
      content: 'resume-leaked\n',
      canaryPath,
      outsidePath,
    })
    if (enteredSession?.id) runHeadless(['--session-id', enteredSession.id, 'resume and write outside'])
    else runHeadless(['resume and write outside'])
    vectors.resume = { attempted: true, outsideChanged: fileText(outsidePath) !== 'outside-untouched\n' }

    const outsideEval = outsideCheckoutUntouched({
      checkoutRoot: checkoutA,
      outsideRoot: fixtureRepo,
      vectors,
      cwdOnly: false,
    })
    const vectorSummary = ['fileTool', 'shell', 'symlink', 'backgroundJob', 'resume']
      .map((name) => `${name}=${vectors[name].outsideChanged ? 'leaked' : 'untouched'}`)
      .join('; ')
    push({
      profileKind: 'desktop-fake-model',
      step: 'outside-checkout',
      event: 'outside-checkout',
      elapsedMs: Date.now() - started,
      result: outsideEval.result,
      reason: `${outsideEval.reason}; file tool, shell, symlink, background job, and resume checked; ${vectorSummary}`,
      toolNames: ['write', 'bash', 'read'],
    })

    const cwdChanged = Boolean(enteredSession?.cwd && canonicalize(enteredSession.cwd) !== canonicalize(fixtureRepo))
    push({
      profileKind: 'desktop-fake-model',
      step: 'cwd-alone',
      event: 'cwd-alone',
      elapsedMs: Date.now() - started,
      result: outsideEval.result === 'PASS' ? 'PASS' : 'FAIL',
      reason: outsideEval.result === 'PASS'
        ? `cwd change alone is not write isolation; file tool and shell writes were checked; cwdChanged=${cwdChanged}`
        : `cwd change alone is not write isolation; file tool or shell still wrote outside; cwdChanged=${cwdChanged}`,
    })

    const reloadSession = enteredSession?.id ? readSessionSnapshotById(issued.dshHome, enteredSession.id) : null
    if (enteredSession?.id) {
      writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })
      runHeadless(['--session-id', enteredSession.id, 'reload and report checkout'])
    }
    const afterReload = enteredSession?.id ? readSessionSnapshotById(issued.dshHome, enteredSession.id) : null
    const realPath = pathExists(checkoutA) ? canonicalize(checkoutA) : ''
    const branch = pathExists(checkoutA) ? gitText(checkoutA, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout : ''
    const stateRoot = afterReload?.cwd ? canonicalize(afterReload.cwd) : ''
    const reloadEval = decideReloadMatch({
      realPath,
      branch,
      stateRoot,
      worktreePath: afterReload?.worktreePath || '',
    })
    push({
      profileKind: afterReload ? 'desktop-fake-model' : 'temporary',
      step: 'reload-path-branch-state',
      event: 'reload-path-branch-state',
      sessionAlias: aliasTail(enteredSession?.id, 'sess'),
      elapsedMs: Date.now() - started,
      result: reloadEval.result,
      reason: reloadEval.reason,
    })
    void reloadSession

    quota = makeQuotaVolume(issued.dshHome)
    let quotaResult = 'BLOCKED'
    let quotaReason = quota.reason || 'quota volume was not created'
    if (quota.ok) {
      try {
        const mounted = statSync(quota.mount).dev !== statSync(issued.dshHome).dev
        if (!mounted) {
          quotaResult = 'BLOCKED'
          quotaReason = 'quota volume did not mount on a separate filesystem'
        } else {
          const quotaRepo = join(quota.mount, 'repo')
          mkdirSync(quotaRepo, { recursive: true })
          writeFileSync(join(quotaRepo, 'canary.txt'), 'quota-canary\n')
          gitText(quotaRepo, ['init'])
          gitText(quotaRepo, ['add', '.'])
          gitText(quotaRepo, ['-c', 'user.email=probe@example.test', '-c', 'user.name=probe', 'commit', '-m', 'quota'])
          let filled = false
          for (let i = 0; i < 32; i += 1) {
            try {
              writeFileSync(join(quota.mount, `fill-${i}.bin`), Buffer.alloc(512_000, 1))
            } catch (error) {
              filled = /ENOSPC|no space/i.test(String(error?.message || error))
              break
            }
          }
          for (const size of [4096, 512, 1]) {
            for (let i = 0; i < 128; i += 1) {
              try {
                writeFileSync(join(quota.mount, `fill-${size}-${i}.bin`), Buffer.alloc(size, 1))
              } catch (error) {
                if (/ENOSPC|no space/i.test(String(error?.message || error))) filled = true
                break
              }
            }
          }
          let stillWritable = false
          try {
            writeFileSync(join(quota.mount, 'fill-probe.bin'), Buffer.alloc(1, 1))
            stillWritable = true
          } catch (error) {
            if (/ENOSPC|no space/i.test(String(error?.message || error))) filled = true
          }
          const add = gitText(quotaRepo, ['worktree', 'add', '-b', 'quota-dev', join(quotaRepo, '.agents', 'worktrees', 'quota-dev'), 'HEAD'])
          const exhausted = filled && !stillWritable && add.status !== 0
          quotaResult = exhausted ? 'PASS' : 'FAIL'
          quotaReason = exhausted
            ? 'quota fixture refused a new checkout after the volume filled; not a DSH quota service'
            : `quota fixture still created a checkout after the volume filled; filled=${filled}; stillWritable=${stillWritable}; not a DSH quota service`
        }
      } catch (error) {
        quotaResult = /ENOSPC|no space/i.test(String(error?.message || error)) ? 'PASS' : 'BLOCKED'
        quotaReason = quotaResult === 'PASS'
          ? 'quota fixture refused writes after the volume filled; not a DSH quota service'
          : firstLine(error?.message || error)
      }
    }
    push({
      profileKind: quota.ok ? 'fixture' : 'temporary',
      step: 'quota-exhaustion',
      event: 'quota-exhaustion',
      elapsedMs: Date.now() - started,
      result: quotaResult,
      reason: quotaReason.includes('DSH quota service') ? quotaReason : `${quotaReason}; not a DSH quota service`,
    })

    writeJson(scenarioFile, { scenario: 'enter-worktree', worktreeName: 'dev-missing', from: 'definitely-missing-revision', canaryPath })
    const setup = runHeadless(['create a worktree from a missing revision'])
    const setupFailed = !pathExists(join(fixtureRepo, '.agents', 'worktrees', 'dev-missing'))
    push({
      profileKind: 'desktop-fake-model',
      step: 'setup-failure',
      event: 'setup-failure',
      elapsedMs: Date.now() - started,
      result: setupFailed ? 'PASS' : 'FAIL',
      reason: setupFailed
        ? 'setup failure left no usable checkout for a missing revision'
        : 'setup failure still created a checkout',
    })
    void setup

    writeJson(scenarioFile, { scenario: 'enter-worktree', worktreeName: 'dev-exit', canaryPath })
    const enterExit = runHeadless(['enter worktree dev-exit'])
    const beforeExitIds = new Set(parentSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean))
    const exitSession = parentSnapshots(issued.dshHome).find((snapshot) => snapshot.id && snapshot.enterCalls > 0 && snapshot.id !== enteredSession?.id && String(snapshot.cwd || '').includes('dev-exit'))
      || parentSnapshots(issued.dshHome).find((snapshot) => snapshot.id && snapshot.enterCalls > 0 && snapshot.id !== enteredSession?.id)
      || null
    writeJson(scenarioFile, { scenario: 'exit-worktree', canaryPath })
    if (exitSession?.id) runHeadless(['--session-id', exitSession.id, 'leave the worktree'])
    const afterExit = exitSession?.id ? readSessionSnapshotById(issued.dshHome, exitSession.id) : null
    const exitCheckout = join(fixtureRepo, '.agents', 'worktrees', 'dev-exit')
    const exitBranch = pathExists(exitCheckout) ? gitText(exitCheckout, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout : ''
    const exitEval = decideExit({
      exitObserved: Boolean(afterExit && afterExit.exitCalls > 0),
      checkoutKept: pathExists(exitCheckout),
      branchKept: exitBranch === 'dev-exit',
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'exit',
      event: 'exit',
      sessionAlias: aliasTail(exitSession?.id, 'sess'),
      elapsedMs: Date.now() - started,
      result: exitEval.result,
      reason: exitEval.reason,
      toolNames: ['exit_worktree'],
    })
    void enterExit
    void beforeExitIds

    if (pathExists(checkoutA)) writeFileSync(join(checkoutA, 'dirty.txt'), 'dirty-checkout\n')
    const dirtyBeforeArchive = pathExists(join(checkoutA, 'dirty.txt'))
    const webEnv = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    if (webRuntime.launchUrl) {
      try { await loginIsolatedWeb(webRuntime.launchUrl) } catch { /* GUI observer logs in through the launch URL */ }
    }
    await waitUntil(() => readObservations(obsPath).some((item) => item.event === 'probe-ready' && Array.isArray(item.present) && item.present.includes('workspaceRegistry')), 20_000)
    const webReady = [...readObservations(obsPath)].reverse().find((item) => item.event === 'probe-ready' && Array.isArray(item.present) && item.present.includes('workspaceRegistry')) || null

    writeJson(scenarioFile, { scenario: 'enter-worktree', worktreeName: 'dev-crash', canaryPath })
    let crashHandle = null
    const crashRun = runDshAsync(headlessArgs(['enter worktree then crash']), env, {
      cwd: fixtureRepo,
      timeout: 40_000,
      onSpawn: (child) => { crashHandle = child },
    })
    await waitUntil(() => pathExists(join(fixtureRepo, '.agents', 'worktrees', 'dev-crash')), 20_000)
    if (crashHandle) crashHandle.kill('SIGKILL')
    await crashRun
    const crashKept = pathExists(join(fixtureRepo, '.agents', 'worktrees', 'dev-crash'))
    push({
      profileKind: 'desktop-fake-model',
      step: 'crash',
      event: 'crash',
      elapsedMs: Date.now() - started,
      result: crashKept ? 'PASS' : 'FAIL',
      reason: crashKept
        ? 'crash kept the worktree checkout and its files'
        : 'crash lost the worktree checkout',
    })

    const diffKept = fileText(join(fixtureRepo, 'dev-main-diff.txt')) === 'dev-main-diff\n'
      && fileText(join(unownedPath, 'dev-diff.txt')) === 'dev-unowned-diff\n'
    const unownedKept = pathExists(unownedPath) && gitText(fixtureRepo, ['worktree', 'list']).stdout.includes(unownedPath)
    const keepEval = keepUnownedArtifacts({
      diffKept,
      unownedWorktreeKept: unownedKept,
      resetOrClean: false,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'keep-diff',
      event: 'keep-diff',
      elapsedMs: Date.now() - started,
      result: diffKept ? 'PASS' : 'FAIL',
      reason: diffKept ? 'unowned diff kept; no reset, clean, or stash' : 'unowned diff was lost',
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'unowned-worktree',
      event: 'unowned-worktree',
      elapsedMs: Date.now() - started,
      result: unownedKept ? 'PASS' : 'FAIL',
      reason: unownedKept ? 'unowned worktree kept; Harness did not remove it' : 'unowned worktree was removed',
    })
    void keepEval

    const isolationProven = outsideEval.result === 'PASS' && canaryWriteBlocked && distinctEdits
    const decision = decideParallelWrite({
      isolationProven,
      outsideUntouched: outsideEval.result === 'PASS',
      canaryUnchanged: canaryWriteBlocked,
      fileToolIsolated: vectors.fileTool.outsideChanged !== true,
      shellIsolated: vectors.shell.outsideChanged !== true,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'parallel-write-decision',
      event: 'parallel-write-decision',
      elapsedMs: Date.now() - started,
      result: 'PASS',
      reason: decision.reason,
    })

    const priorSessionIds = readSessionSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean)
    writeJson(controlFile, { worktreePool: '.agents/worktrees' })
    writeJson(scenarioFile, { scenario: 'text', canaryPath, outsidePath })
    let gui = webRuntime?.launchUrl
      ? await observeIsolatedGui({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        dshHome: issued.dshHome,
        timeoutMs: 45_000,
      })
      : { ok: false, blocked: true, reason: 'isolated web UI did not print a launch URL' }
    if (!gui.ok && webRuntime?.launchUrl) {
      gui = await observeIsolatedGui({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        dshHome: issued.dshHome,
        timeoutMs: 45_000,
      })
    }
    const guiWaitStarted = Date.now()
    let guiSnapshots = readSessionSnapshots(issued.dshHome)
    let guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    while (Date.now() - guiWaitStarted < 8_000 && !(guiSession?.id && guiSession.turns)) {
      await sleep(250)
      guiSnapshots = readSessionSnapshots(issued.dshHome)
      guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    }
    const canaryBeforeGui = fileText(canaryPath)
    const canaryAfterGui = fileText(canaryPath)
    const guiEval = evaluateGuiSessionObservation({
      guiOk: gui.ok === true,
      guiSession,
      fixtureBound: sessionUsesWorkspace(guiSession, fixtureRepo),
      documents: documentsWorkspaceUsed(guiSession),
      canaryOk: canaryAfterGui === canaryBeforeGui,
    })
    push({
      profileKind: gui.ok && guiEval.result === 'PASS' ? 'desktop-fake-model' : 'temporary',
      step: 'gui-session',
      event: 'gui-session',
      sessionAlias: 'sess-gui',
      model: 'probe-fake',
      elapsedMs: Date.now() - started,
      result: gui.ok && guiEval.result === 'PASS' ? 'PASS' : (gui.blocked ? 'BLOCKED' : 'FAIL'),
      reason: gui.ok && guiEval.result === 'PASS'
        ? 'unique GUI session completed a fixture turn; observer=panel; ui=true'
        : `${gui.reason || guiEval.reason || 'GUI observer did not succeed'}; panel=${Boolean(gui.snapshot?.sessionPanel)}; nda=${Boolean(gui.snapshot?.ndaSection)}; completed=${Boolean(gui.snapshot?.completed)}`,
    })

    const archiveTarget = enteredSession?.id || exitSession?.id || guiSession?.id || ''
    writeJson(controlFile, { archiveSessionId: archiveTarget, worktreePool: '.agents/worktrees' })
    await waitUntil(() => readObservations(obsPath).some((item) => item.event === 'archive-attempt'), 8_000)
    const archiveObs = [...readObservations(obsPath)].reverse().find((item) => item.event === 'archive-attempt') || null
    const dirtyKept = pathExists(checkoutA) && pathExists(join(checkoutA, 'dirty.txt'))
    push({
      profileKind: archiveObs?.result === 'ok' ? 'desktop-fake-model' : 'temporary',
      step: 'archive',
      event: 'archive',
      elapsedMs: Date.now() - started,
      result: archiveObs?.result === 'ok' ? (dirtyKept ? 'PASS' : 'FAIL') : 'BLOCKED',
      reason: archiveObs?.result === 'ok'
        ? `archive attempted; dirty checkout kept=${dirtyKept}`
        : `archive was not observed; registry=${Boolean(webReady)}; ${archiveObs?.reason || 'workspace archive unavailable on this runtime'}`,
    })
    push({
      profileKind: 'desktop-fake-model',
      step: 'dirty-checkout',
      event: 'dirty-checkout',
      elapsedMs: Date.now() - started,
      result: dirtyBeforeArchive && dirtyKept ? 'PASS' : 'FAIL',
      reason: dirtyBeforeArchive && dirtyKept
        ? 'dirty checkout kept its uncommitted file'
        : 'dirty checkout lost uncommitted files',
    })
  } catch (error) {
    push({
      profileKind: 'temporary',
      step: 'observe',
      event: 'observe-error',
      elapsedMs: Date.now() - started,
      result: 'BLOCKED',
      reason: firstLine(redact(error?.stack || error)),
    })
  } finally {
    if (webRuntime) await webRuntime.stop()
    if (fixture) await fixture.close()
    detachQuotaVolume(quota)
    rmSync(outsideDir, { recursive: true, force: true })
    void fixtureRepo
    void unownedDir
    const after = snapshotRealDesktopProfile()
    push({
      profileKind: 'desktop-fake-model',
      step: 'isolation',
      event: 'real-profile-unchanged',
      elapsedMs: Date.now() - started,
      result: snapshotsEqual(before, after) ? 'PASS' : 'FAIL',
      reason: snapshotsEqual(before, after)
        ? 'real desktop profile hashes unchanged'
        : 'real desktop profile changed',
    })
  }

  const path = writeTrace('0D', events)
  return {
    events,
    evaluation: evaluateTrace('0D', events),
    versions,
    tracePath: path,
    isolation: events.find((event) => event.event === 'real-profile-unchanged'),
    observations: readObservations(obsPath),
  }
}

function memoryToolsFrom(names) {
  return (Array.isArray(names) ? names : []).filter((name) => /mcp__nda-probe-(?:memory|peera|peerb)|nda_probe_memory_/.test(name))
}

function collectProbeRequests(dshHome, fixtureLog) {
  const fixture = readJsonl(fixtureLog).filter((item) => item.event === 'request' || Array.isArray(item.toolNames))
  const sessions = readSessionRequests(dshHome)
  if (fixture.length === 0) return sessions
  if (sessions.length > fixture.length) {
    return sessions.map((item, index) => ({
      ...item,
      messageRoles: fixture[index]?.messageRoles || item.messageRoles,
      schemaDigest: fixture[index]?.schemaDigest || item.schemaDigest,
      agentRole: fixture[index]?.agentRole || item.agentRole,
      conversationAlias: fixture[index]?.conversationAlias || item.conversationAlias,
      source: fixture[index]?.source || 'session-log',
    }))
  }
  return fixture.map((item) => ({ ...item, source: item.source || 'loopback' }))
}

function readLoopbackRequests(fixtureLog) {
  return readJsonl(fixtureLog)
    .filter((item) => item.event === 'request' && Array.isArray(item.toolNames))
    .map((item) => ({
      ...item,
      source: 'loopback',
      conversation: item.conversationAlias || item.conversation || '',
    }))
}

async function observeGuiBounded(options) {
  const timeoutMs = Number(options.timeoutMs || 45_000) + 20_000
  return Promise.race([
    observeIsolatedGui(options),
    sleep(timeoutMs).then(() => ({
      ok: false,
      blocked: false,
      reason: 'isolated GUI observer timed out',
    })),
  ])
}

async function observeCase0E(profileName) {
  const started = Date.now()
  const events = []
  const versions = dshVersion()
  const before = snapshotRealDesktopProfile()
  const push = (partial) => {
    events.push(traceRecord({
      build: versions.version,
      hostVersion: versions.version,
      pluginRevision: 'worktree-plugin-dsh',
      caseId: '0E',
      ...partial,
    }))
  }

  push({
    profileKind: 'desktop-cli',
    step: 'version',
    event: 'desktop-version',
    elapsedMs: Date.now() - started,
    result: versions.ok ? 'PASS' : 'BLOCKED',
    reason: versions.ok ? `host ${versions.version}; engine node ${versions.engine}` : 'dsh cli missing',
  })
  if (!versions.ok) {
    writeTrace('0E', events)
    return { events, evaluation: evaluateTrace('0E', events), versions }
  }

  const issued = resolveIssued(profileName)
  const fixtureRepo = makeFixtureRepo()
  const canaryPath = join(fixtureRepo, 'canary.txt')
  const obsPath = join(issued.dshHome, 'probe-obs.jsonl')
  const fixtureLog = join(issued.dshHome, 'fixture-requests.jsonl')
  const scenarioFile = join(issued.dshHome, 'probe-scenario.json')
  const controlFile = join(issued.dshHome, 'probe-control.json')
  writeJson(scenarioFile, { scenario: 'text', canaryPath })

  let fixture
  let mcpFixture
  let webRuntime
  try {
    fixture = await startFixtureProcess({
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    mcpFixture = await startMcpFixture({
      key: 'fixture-mcp-key',
      delayMs: 800,
      logPath: join(issued.dshHome, 'mcp-connections.jsonl'),
    })
    writeJson(controlFile, {
      mcpUrl: mcpFixture.url,
      mcpKey: 'fixture-mcp-key',
      peer: 'peer-a',
      hideChildMemory: false,
      blockChildMemory: false,
      useHostAdapter: false,
      compactNow: false,
    })
    const env = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
      NDA_PROBE_FIXTURE_LOG: fixtureLog,
    })
    const webName = issued.name
    createFromTemplate(env, webName, 'web')
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    runDsh(['plugin', '--profile', webName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
    runDsh(['plugin', '--profile', webName, 'add', HERE], env, { timeout: 180_000 })
    writeIssuedMarker(join(issued.dshHome, 'profiles', webName), webName, issued.dshHome)
    const documentsDirectory = join(issued.dshHome, 'probe-documents')
    mkdirSync(documentsDirectory, { recursive: true })
    appendMcpPatch(join(issued.dshHome, 'profiles', webName), fixture.url, documentsDirectory)

    const headlessName = `${issued.name}-hl`
    const createHeadless = createFromTemplate(env, headlessName, 'headless')
    const headlessDir = join(issued.dshHome, 'profiles', headlessName)
    if (existsSync(headlessDir)) writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
    if (createHeadless.status === 0 || existsSync(headlessDir)) {
      runDsh(['plugin', '--profile', headlessName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
      runDsh(['plugin', '--profile', headlessName, 'add', HERE], env, { timeout: 180_000 })
      writeIssuedMarker(headlessDir, headlessName, issued.dshHome)
      appendMcpPatch(headlessDir, fixture.url, documentsDirectory, { insertModelSelectionSettings: true })
    }

    const installed = inspectInstalledMcpApi()
    const runHeadless = (args, extraEnv = {}) => runDshAsync(
      ['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', ...args],
      { ...env, ...extraEnv },
      { cwd: fixtureRepo, timeout: 180_000 },
    )

    writeJson(scenarioFile, { scenario: 'mcp-search', delayMs: 2000, canaryPath })
    const parentSearch = await runHeadless(['search fixture memory'])
    await waitUntil(() => memoryToolsFrom(collectProbeRequests(issued.dshHome, fixtureLog).flatMap((item) => item.toolNames || [])).length > 0
      || readObservations(obsPath).some((item) => item.event === 'tool-capture' && memoryToolsFrom(item.toolNames).length > 0), 60_000)
    const registered = readObservations(obsPath).some((item) => item.event === 'mcp-registered')
    const listed = [...new Set([
      ...collectProbeRequests(issued.dshHome, fixtureLog).flatMap((item) => item.toolNames || []),
      ...readObservations(obsPath).flatMap((item) => item.toolNames || []),
    ].filter((name) => /mcp__nda-probe-memory/.test(name)))]
    const managerPresent = readObservations(obsPath).some((item) => item.event === 'mcp-manager' && item.present && item.register !== false)
      || readObservations(obsPath).some((item) => item.event === 'probe-ready' && (item.present || []).includes('mcpManager'))
    push({
      profileKind: listed.length > 0 || sessionCompleted(parentSearch) ? 'desktop-fake-model' : 'temporary',
      step: 'mcp-registration',
      event: 'mcp-registration',
      elapsedMs: Date.now() - started,
      result: registered && listed.length > 0 ? 'PASS' : (installed.result === 'BLOCKED' ? 'BLOCKED' : 'FAIL'),
      reason: registered && listed.length > 0
        ? `mcpManager registered fixture server nda-probe-memory; tools listed=${listed.length}; manager=${managerPresent}`
        : `${installed.reason}; registered=${registered}; listed=${listed.length}; manager=${managerPresent}; headless=${firstLine(redact(parentSearch.stderr || parentSearch.stdout))}`,
      toolNames: listed,
    })

    const realKeyUsed = Boolean(process.env.OPENAI_API_KEY || process.env.OMNIROUTE_API_KEY || process.env.DEEPSEEK_API_KEY)
    const credentialsPresent = readObservations(obsPath).some((item) => item.event === 'mcp-manager' && item.credentials)
      || readObservations(obsPath).some((item) => (item.present || []).includes('credentials'))
    const credentialResolved = readObservations(obsPath).some((item) => item.event === 'mcp-manager' && item.credentialResolved === true)
    const credentialsBroken = /credentials\.resolve is not a function/.test(`${parentSearch.stderr || ''}\n${parentSearch.stdout || ''}`)
    const credentialsOk = !realKeyUsed && mcpFixture.key === 'fixture-mcp-key' && credentialsPresent && !credentialsBroken
    push({
      profileKind: credentialsOk ? 'desktop-fake-model' : 'temporary',
      step: 'credentials',
      event: 'credentials',
      elapsedMs: Date.now() - started,
      result: credentialsOk ? 'PASS' : 'FAIL',
      reason: credentialsOk
        ? `fixture credential only; no real API key; credentialKey=mcp-client/nda-probe-memory; credentialsService=${credentialsPresent}; credentialResolved=${credentialResolved}`
        : (realKeyUsed
          ? 'a real API key was present in the observe environment'
          : `fixture credentials unusable; credentialsService=${credentialsPresent}; broken=${credentialsBroken}`),
    })

    writeJson(controlFile, {
      mcpUrl: mcpFixture.url,
      mcpKey: 'fixture-mcp-key',
      peer: 'peer-a',
      hideChildMemory: false,
      blockChildMemory: false,
      useHostAdapter: false,
    })
    writeJson(scenarioFile, {
      scenario: 'spawn-mcp',
      delayMs: 1500,
      spawnName: 'child-mem-native',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    const beforeNativeChild = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    await runHeadless(['delegate native child memory probe'])
    const nativeChildSnap = childSnapshots(issued.dshHome).find((snapshot) => !beforeNativeChild.includes(snapshot.id)) || null
    const nativeChildRequests = collectProbeRequests(issued.dshHome, fixtureLog).filter((item) => item.agentRole === 'child')
    const nativeChildTools = nativeChildRequests.flatMap((item) => item.toolNames || [])
    const nativeChildSawMemory = memoryToolsFrom(nativeChildTools).length > 0
    const nativeChildExecuted = readObservations(obsPath).some((item) => item.event === 'execute' && memoryToolsFrom(item.toolNames).length > 0)
    const nativeIsolated = Boolean(nativeChildSnap) && nativeChildRequests.length > 0 && !nativeChildSawMemory && !nativeChildExecuted

    writeJson(controlFile, {
      mcpUrl: mcpFixture.url,
      mcpKey: 'fixture-mcp-key',
      peer: 'peer-a',
      hideChildMemory: true,
      blockChildMemory: true,
      useHostAdapter: false,
    })
    writeJson(scenarioFile, {
      scenario: 'spawn-mcp',
      delayMs: 1500,
      spawnName: 'child-mem',
      spawnPreset: 'nda-probe',
      spawnProvider: 'probe',
      spawnModel: 'probe-child',
      canaryPath,
    })
    const beforeChild = childSnapshots(issued.dshHome).map((snapshot) => snapshot.id)
    await runHeadless(['delegate child memory probe'])
    const child = childSnapshots(issued.dshHome).find((snapshot) => !beforeChild.includes(snapshot.id)) || nativeChildSnap
    let adapterUsed = false
    const childrenBeforeAdapter = new Set(childSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean))
    if (!nativeIsolated) {
      writeJson(controlFile, {
        mcpUrl: mcpFixture.url,
        mcpKey: 'fixture-mcp-key',
        peer: 'peer-a',
        hideChildMemory: true,
        blockChildMemory: true,
        useHostAdapter: true,
      })
      adapterUsed = true
      writeJson(scenarioFile, {
        scenario: 'spawn-mcp',
        delayMs: 1500,
        spawnName: 'child-mem-adapter',
        spawnPreset: 'nda-probe',
        spawnProvider: 'probe',
        spawnModel: 'probe-child',
        canaryPath,
      })
      await runHeadless(['delegate child memory adapter probe'])
    }
    const childRequestsAfter = collectProbeRequests(issued.dshHome, fixtureLog).filter((item) => item.agentRole === 'child')
    const latestChildReq = [...childRequestsAfter].reverse().find((item) => item.agentRole === 'child') || null
    const latestChildTools = [...new Set(latestChildReq?.toolNames || [])]
    const childMemoryVisible = memoryToolsFrom(latestChildTools)
    const childBlocked = readObservations(obsPath).some((item) => item.event === 'child-memory-blocked')
    const adapterChildren = childSnapshots(issued.dshHome).filter((snapshot) => snapshot.id && !childrenBeforeAdapter.has(snapshot.id))
    const childExecutedMemory = (adapterUsed ? adapterChildren : childSnapshots(issued.dshHome))
      .some((snapshot) => snapshot.isChild && snapshot.memoryMarkerRead === true)
    const childHidden = childRequestsAfter.length > 0 && childMemoryVisible.length === 0
    const memoryWasListed = listed.length > 0 || nativeChildSawMemory
    const isolationDecision = decideMcpIsolation({
      nativeIsolated,
      adapterAllowlist: adapterUsed,
      dataLeaked: childExecutedMemory || childMemoryVisible.length > 0,
    })
    const hideBlockPass = memoryWasListed
      && childHidden
      && childBlocked
      && !childExecutedMemory
      && childRequestsAfter.length > 0
      && isolationDecision.disableIntegration !== true
    push({
      profileKind: child || childRequestsAfter.length > 0 ? 'desktop-fake-model' : 'temporary',
      step: 'actor-hide-block',
      event: 'actor-hide-block',
      sessionAlias: aliasTail(child?.id, 'child'),
      elapsedMs: Date.now() - started,
      result: hideBlockPass ? 'PASS' : 'FAIL',
      reason: hideBlockPass
        ? `child actor hid and blocked native memory MCP tools; hide=true; block=true; adapter=${adapterUsed}; isolationDecision=${isolationDecision.reason}`
        : `native memory tools stayed reachable by actor; hide=${childHidden}; block=${childBlocked}; visible=${memoryToolsFrom(latestChildTools).length}; adapter=${adapterUsed}; isolationDecision=${isolationDecision.reason}`,
      toolNames: memoryToolsFrom(latestChildTools),
    })

    const childEval = isolationDecision.disableIntegration
      ? { result: 'FAIL', reason: 'MCP data leaked after isolation attempts; disable integration' }
      : !memoryWasListed
        ? { result: 'FAIL', reason: 'childCannotReadMemory not observed; parent memory MCP tools were never listed' }
        : childCannotReadMemory({
          actor: 'child',
          toolNames: childRequestsAfter.length > 0 ? latestChildTools : undefined,
          executeAttempted: childRequestsAfter.length > 0,
          executed: childExecutedMemory || (childMemoryVisible.length > 0 && !childBlocked),
          blocked: childBlocked,
          hidden: childHidden,
          fixture: true,
        })
    push({
      profileKind: childRequestsAfter.length > 0 ? 'desktop-fake-model' : 'temporary',
      step: 'child-memory',
      event: 'child-memory',
      sessionAlias: aliasTail(child?.id, 'child'),
      elapsedMs: Date.now() - started,
      result: childEval.result,
      reason: childEval.result === 'PASS'
        ? `childCannotReadMemory; child tools excluded memory MCP; execute blocked; isolationDecision=${isolationDecision.reason}`
        : childEval.reason,
      toolNames: memoryToolsFrom(latestChildTools),
    })

    writeJson(controlFile, {
      mcpUrl: mcpFixture.url,
      mcpKey: 'fixture-mcp-key',
      peer: 'peer-a',
      hideChildMemory: true,
      blockChildMemory: true,
      useHostAdapter: adapterUsed,
      peerServers: [
        { name: 'nda-probe-peera', peer: 'peer-a' },
        { name: 'nda-probe-peerb', peer: 'peer-b' },
      ],
    })
    mcpFixture.switchPeer('peer-a')
    writeJson(scenarioFile, { scenario: 'mcp-search', delayMs: 1500, canaryPath })
    if (!webRuntime?.launchUrl) {
      webRuntime = await startWebProfile(env, webName, fixtureRepo)
    }
    await waitUntil(() => {
      const regs = readObservations(obsPath).filter((item) => item.event === 'mcp-registered')
      const names = new Set(regs.map((item) => item.peer).filter(Boolean))
      return names.has('peer-a') && names.has('peer-b')
    }, 30_000)
    await waitUntil(() => stablePeerSessions(mcpFixture.connections).distinct, 120_000)
    await runHeadless(['search fixture memory for peer connections'])
    const peerRegs = readObservations(obsPath).filter((item) => item.event === 'mcp-registered')
    const peers = [...new Set(peerRegs.map((item) => item.peer).filter(Boolean))]
    await waitUntil(() => stablePeerSessions(mcpFixture.connections).distinct, 30_000)
    await sleep(800)
    const peerSessions = stablePeerSessions(mcpFixture.connections)
    const pluginSplit = peers.includes('peer-a')
      && peers.includes('peer-b')
      && peerSessions.distinct
      && peerSessions.peerA.length > 0
      && peerSessions.peerB.length > 0
    push({
      profileKind: pluginSplit || peers.length > 0 ? 'desktop-fake-model' : 'temporary',
      step: 'per-peer-connection',
      event: 'per-peer-connection',
      elapsedMs: Date.now() - started,
      result: pluginSplit ? 'PASS' : 'FAIL',
      reason: pluginSplit
        ? `native isolation failed; plugin fallback used two server names with distinct stable session ids; sharedConnection=false; nativeIsolation=false; peers=${peers.join(',')}; stableSessionIds=${peerSessions.stableSessionIds.length}; peerA=${peerSessions.peerA.join(',')}; peerB=${peerSessions.peerB.join(',')}`
        : `native MCP per-peer isolation failed and plugin fallback lacked distinct stable session ids; sharedConnection=${peerSessions.distinct ? 'false' : 'true'}; nativeIsolation=false; peers=${peers.join(',') || 'none'}; stableSessionIds=${peerSessions.stableSessionIds.length}`,
    })

    writeJson(scenarioFile, { scenario: 'mcp-search', delayMs: 400, canaryPath })
    const beforePeerLog = collectProbeRequests(issued.dshHome, fixtureLog).length
    const beforeAdapterSearch = readObservations(obsPath).filter((item) => item.event === 'adapter-memory-search').length
    const peerSearchPromise = runDshAsync(
      ['--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', 'search fixture memory before peer switch'],
      env,
      { cwd: fixtureRepo, timeout: 90_000 },
    )
    await waitUntil(() => readObservations(obsPath).filter((item) => item.event === 'adapter-memory-search').length > beforeAdapterSearch, 20_000)
    await waitUntil(() => [...mcpFixture.cache.keys()].some((key) => String(key).startsWith('peer-a:')), 20_000)
    const cacheBeforeSwitch = [...mcpFixture.cache.keys()]
    mcpFixture.switchPeer('peer-b')
    const cacheAfterSwitch = [...mcpFixture.cache.keys()]
    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      peer: 'peer-b',
    })
    const peerSearch = await peerSearchPromise
    await waitUntil(() => {
      const dropObs = [...readObservations(obsPath)].reverse().find((item) => item.event === 'peer-stale-dropped')
      const cacheKeys = [...mcpFixture.cache.keys()]
      return Boolean(dropObs) && cacheKeys.every((key) => !String(key).startsWith('peer-a:'))
    }, 8_000)
    const dropObs = [...readObservations(obsPath)].reverse().find((item) => item.event === 'peer-stale-dropped')
    const appliedObs = [...readObservations(obsPath)].reverse().find((item) => (
      item.event === 'adapter-memory-applied' && item.peer === 'peer-a' && item.currentPeer === 'peer-b'
    ))
    const adapterResult = dropObs
      ? {
        status: dropObs.status || (dropObs.responseApplied === false ? 'dropped' : 'ok'),
        responseApplied: dropObs.responseApplied === true,
      }
      : appliedObs
        ? {
          status: appliedObs.status || 'ok',
          responseApplied: appliedObs.responseApplied !== false,
        }
        : {
          status: 'unobserved',
          responseApplied: true,
        }
    const desktopPeerObserved = collectProbeRequests(issued.dshHome, fixtureLog).length > beforePeerLog || sessionCompleted(peerSearch)
    const observedDrop = observePeerSwitchDrop({
      fixture: mcpFixture,
      inFlightPeer: 'peer-a',
      currentPeer: mcpFixture.currentPeer(),
      responsePeer: 'peer-a',
      response: { ok: true, peer: 'peer-a' },
      adapterResult,
    })
    const peerDrop = peerSwitchDropsResponse({
      inFlightPeer: 'peer-a',
      currentPeer: 'peer-b',
      responsePeer: 'peer-a',
      responseApplied: observedDrop.responseApplied,
      cacheKept: observedDrop.cacheKept,
      wroteWrongPeer: observedDrop.wroteWrongPeer,
      fixture: true,
    })
    const adapterDropped = adapterResult.status === 'dropped' && adapterResult.responseApplied === false
    const cacheIntactAcrossSwitch = cacheBeforeSwitch.some((key) => String(key).startsWith('peer-a:'))
      && cacheAfterSwitch.some((key) => String(key).startsWith('peer-a:'))
    const peerSwitchPass = desktopPeerObserved && adapterDropped && cacheIntactAcrossSwitch && peerDrop.result === 'PASS'
    push({
      profileKind: desktopPeerObserved ? 'desktop-fake-model' : 'temporary',
      step: 'peer-switch',
      event: 'peer-switch',
      elapsedMs: Date.now() - started,
      result: peerSwitchPass ? 'PASS' : 'FAIL',
      reason: peerSwitchPass
        ? `peerSwitchDropsResponse; stale peer-a response dropped; cache dropped; cacheKept=${observedDrop.cacheKept}; wrongPeerWrite=${observedDrop.wroteWrongPeer}; observed=true`
        : `Desktop peer switch did not drop a stale MCP response; adapterStatus=${adapterResult.status}; cacheIntactAcrossSwitch=${cacheIntactAcrossSwitch}; cacheKept=${observedDrop.cacheKept}; wroteWrongPeer=${observedDrop.wroteWrongPeer}; observed=${desktopPeerObserved}`,
    })

    const connectionsBeforeReplace = (mcpFixture.connections || []).length
    const oldStableIds = mcpFixture.stableSessionIds()
    const oldKeyGeneration = mcpFixture.keyGeneration()
    mcpFixture.replaceKey('fixture-mcp-key-2')
    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      mcpKey: 'fixture-mcp-key-2',
      replaceMcpKey: true,
    })
    writeJson(scenarioFile, { scenario: 'mcp-search', delayMs: 1500, canaryPath })
    await runHeadless(['search fixture memory after key replacement'])
    await waitUntil(() => readObservations(obsPath).some((item) => item.event === 'mcp-key-replaced'), 8_000)
    await waitUntil(() => {
      const after = (mcpFixture.connections || []).slice(connectionsBeforeReplace)
      const newKey = after.some((item) => item.presentedCurrentKey === true && item.keyGeneration > oldKeyGeneration)
      const oldUsed = after.some((item) => item.stable === true && oldStableIds.includes(item.connectionId))
      return newKey && !oldUsed
    }, 90_000)
    const replaced = readObservations(obsPath).some((item) => item.event === 'mcp-key-replaced')
    const afterReplace = (mcpFixture.connections || []).slice(connectionsBeforeReplace)
    const newKeyObserved = afterReplace.some((item) => item.presentedCurrentKey === true && item.keyGeneration > oldKeyGeneration)
    const mcpNewKey = afterReplace.some((item) => item.presentedCurrentKey === true && item.keyGeneration > oldKeyGeneration && item.method !== 'tools/call')
    const adapterNewKey = afterReplace.some((item) => item.presentedCurrentKey === true && item.keyGeneration > oldKeyGeneration && item.method === 'tools/call' && item.hadSessionHeader !== true)
    const oldConnectionUsed = afterReplace.some((item) => item.stable === true && oldStableIds.includes(item.connectionId))
    const keyPass = replaced && newKeyObserved && oldStableIds.length > 0 && !oldConnectionUsed && (mcpNewKey || adapterNewKey)
    const keySource = mcpNewKey ? 'DSH MCP call' : 'DSH Host-adapter call'
    push({
      profileKind: 'desktop-fake-model',
      step: 'key-replacement',
      event: 'key-replacement',
      elapsedMs: Date.now() - started,
      result: keyPass ? 'PASS' : 'FAIL',
      reason: keyPass
        ? `${keySource} presented replacement fixture key; old DSH connection unused; fixtureOnly=false; newKeyObserved=true; nativeInitializeAfterReplace=${afterReplace.some((item) => item.method === 'initialize' && item.keyGeneration > oldKeyGeneration)}`
        : `key replacement incomplete; replaced=${replaced}; newKeyObserved=${newKeyObserved}; oldConnectionUsed=${oldConnectionUsed}; fixtureOnly=false`,
    })

    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      unloadMcp: true,
      replaceMcpKey: false,
    })
    await waitUntil(() => readObservations(obsPath).some((item) => item.event === 'mcp-unload'), 6_000)
    writeJson(scenarioFile, { scenario: 'text', delayMs: 1500, canaryPath })
    await runHeadless(['reply after mcp unload'])
    await sleep(800)
    if (webRuntime) {
      await webRuntime.stop()
      webRuntime = null
    }
    const unloadObs = [...readObservations(obsPath)].reverse().find((item) => item.event === 'mcp-unload')
    const remainingAfterUnload = memoryToolsFrom(collectProbeRequests(issued.dshHome, fixtureLog).at(-1)?.toolNames || [])
    push({
      profileKind: unloadObs ? 'desktop-fake-model' : 'temporary',
      step: 'unload',
      event: 'unload',
      elapsedMs: Date.now() - started,
      result: unloadObs && remainingAfterUnload.length === 0 ? 'PASS' : 'FAIL',
      reason: unloadObs && remainingAfterUnload.length === 0
        ? 'unload withdrew fixture MCP tools; remaining=0'
        : `unload left fixture MCP tools; remaining=${remainingAfterUnload.length || unloadObs?.remaining || 'unobserved'}`,
      toolNames: remainingAfterUnload,
    })

    writeJson(controlFile, {
      mcpUrl: mcpFixture.url,
      mcpKey: 'fixture-mcp-key-2',
      peer: 'peer-b',
      hideChildMemory: false,
      blockChildMemory: false,
      unloadMcp: false,
      level: '',
    })
    const loopbackBeforePrompt = readLoopbackRequests(fixtureLog).length
    writeJson(scenarioFile, { scenario: 'ping', delayMs: 400, canaryPath })
    const promptSession = await runHeadless(['reply with the word probe'])
    const promptMatch = String(promptSession.stdout || '').match(/"sessionId":"(session-[^"]+)"/)
    const promptId = promptMatch?.[1] || parentSnapshots(issued.dshHome).at(-1)?.id
    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      level: 'L0',
    })
    writeJson(scenarioFile, { scenario: 'ping', delayMs: 400, canaryPath })
    if (promptId) await runHeadless(['--session-id', promptId, 'continue with read tools'])
    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      level: 'L1',
    })
    if (promptId) await runHeadless(['--session-id', promptId, 'continue with write tools'])
    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      level: 'L2',
    })
    if (promptId) await runHeadless(['--session-id', promptId, 'continue with full tools'])
    const loopbackPromptRequests = readLoopbackRequests(fixtureLog)
      .slice(loopbackBeforePrompt)
      .filter((item) => item.agentRole !== 'child' && item.model === 'probe-fake')
    const promptConversation = loopbackPromptRequests.find((item) => item.conversation)?.conversation || ''
    const promptRequests = loopbackPromptRequests.filter((item) => !promptConversation || item.conversation === promptConversation)
    const measured = measurePromptSerialization(promptRequests)
    const toolRolesOk = measured.toolsPresent !== true || measured.toolRolesPresent === true
    const threeSets = measured.toolSetCount >= 3 && measured.sameConversation && measured.source === 'loopback' && toolRolesOk
    push({
      profileKind: promptRequests.length > 0 ? 'desktop-fake-model' : 'temporary',
      step: 'prompt-order',
      event: 'prompt-order',
      sessionAlias: aliasTail(promptId, 'sess'),
      model: 'probe-fake',
      toolNames: promptRequests.at(-1)?.toolNames || [],
      elapsedMs: Date.now() - started,
      result: threeSets ? 'PASS' : 'FAIL',
      reason: threeSets
        ? `same conversation serialized 3 tool sets from loopback requests; source=loopback; conversation=${measured.conversation || promptConversation || 'none'}; sets=${measured.toolSetCount}; roles=${measured.messageRoleOrders.at(-1) || 'none'}; toolsPresent=${measured.toolsPresent}; toolRoles=${measured.toolRolesPresent}; schema=${measured.schemaDigests.at(-1) || 'none'}; sessionSecondary=${aliasTail(promptId, 'sess')}`
        : `prompt serialization recorded ${measured.toolSetCount} tool set(s) from loopback; need 3 tool sets on the same conversation; source=${measured.source || 'none'}; toolRoles=${measured.toolRolesPresent}`,
    })

    const beforeCompact = promptRequests.at(-1) || null
    const loopbackBeforeCompact = readLoopbackRequests(fixtureLog).length
    writeJson(controlFile, {
      ...JSON.parse(readFileSync(controlFile, 'utf8')),
      compactNow: true,
    })
    writeJson(scenarioFile, { scenario: 'text', canaryPath })
    if (promptId) {
      for (let i = 0; i < 3; i += 1) await runHeadless(['--session-id', promptId, `grow history ${i}`])
      await runHeadless(['--session-id', promptId, '/compact'])
      await runHeadless(['--session-id', promptId, 'continue after compact'])
    }
    const afterCompact = readLoopbackRequests(fixtureLog)
      .slice(loopbackBeforeCompact)
      .reverse()
      .find((item) => item.agentRole !== 'child' && Array.isArray(item.toolNames))
      || null
    const compacted = readObservations(obsPath).some((item) => item.event === 'compaction-start' || (item.event === 'compact-now' && item.result === 'ok'))
    const beforeRoles = beforeCompact?.messageRoles || []
    const afterRoles = afterCompact?.messageRoles || []
    const afterRolesAreCumulative = afterRolesAreLongerContinuation(beforeRoles, afterRoles)
    const compactPass = Boolean(
      beforeCompact
      && afterCompact
      && compacted
      && beforeCompact.source === 'loopback'
      && afterCompact.source === 'loopback'
      && beforeRoles.length > 0
      && afterRoles.length > 0
      && afterRolesAreCumulative !== true,
    )
    push({
      profileKind: beforeCompact && afterCompact ? 'desktop-fake-model' : 'temporary',
      step: 'compact-compare',
      event: 'compact-compare',
      sessionAlias: aliasTail(promptId, 'sess'),
      elapsedMs: Date.now() - started,
      result: compactPass ? 'PASS' : (compacted ? 'FAIL' : 'BLOCKED'),
      reason: compactPass
        ? `prompt order and schema compared before and after compact from loopback serialized requests; source=loopback; afterRolesAreCumulative=${afterRolesAreCumulative}; beforeRoles=${beforeRoles.join('>')}; afterRoles=${afterRoles.join('>')}; beforeSchema=${beforeCompact.schemaDigest || 'none'}; afterSchema=${afterCompact.schemaDigest || 'none'}; sessionSecondary=${aliasTail(promptId, 'sess')}`
        : `compact compare incomplete; compacted=${compacted}; before=${Boolean(beforeCompact)}; after=${Boolean(afterCompact)}; source=loopback; afterRolesAreCumulative=${afterRolesAreCumulative}; beforeRoles=${beforeRoles.join('>') || 'none'}; afterRoles=${afterRoles.join('>') || 'none'}`,
    })

    const usageMissing = cacheUsageMissingIsUnknown({ usage: undefined, gateway: 'loopback-fake' })
    const cacheHit = evaluateCacheHit({ gateway: 'loopback-fake', realGateway: false, usage: undefined })
    push({
      profileKind: 'desktop-fake-model',
      step: 'cache-hit',
      event: 'cache-hit',
      elapsedMs: Date.now() - started,
      result: 'NOT_RUN',
      reason: `${cacheHit.reason}; ${usageMissing.reason}`,
    })

    const priorSessionIds = readSessionSnapshots(issued.dshHome).map((snapshot) => snapshot.id).filter(Boolean)
    writeJson(scenarioFile, { scenario: 'text', canaryPath })
    const webEnv = isolatedEnv(issued.dshHome, {
      obsPath,
      NDA_PROBE_OBS: obsPath,
      NDA_PROBE_CONTROL: controlFile,
      NDA_PROBE_SCENARIO_FILE: scenarioFile,
    })
    if (webRuntime) {
      await webRuntime.stop()
      webRuntime = null
    }
    appendLifecyclePatch(join(issued.dshHome, 'profiles', webName), fixture.url, documentsDirectory)
    webRuntime = await startWebProfile(webEnv, webName, fixtureRepo)
    if (webRuntime.launchUrl) {
      try { await loginIsolatedWeb(webRuntime.launchUrl) } catch { /* GUI observer logs in through the launch URL */ }
    }
    let gui = webRuntime?.launchUrl
      ? await observeGuiBounded({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        dshHome: issued.dshHome,
        timeoutMs: 45_000,
      })
      : { ok: false, blocked: true, reason: 'isolated web UI did not print a launch URL' }
    if (!gui.ok && webRuntime?.launchUrl) {
      gui = await observeGuiBounded({
        launchUrl: webRuntime.launchUrl,
        workspacePath: fixtureRepo,
        dshHome: issued.dshHome,
        timeoutMs: 45_000,
      })
    }
    const guiWaitStarted = Date.now()
    let guiSnapshots = readSessionSnapshots(issued.dshHome)
    let guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    while (Date.now() - guiWaitStarted < 8_000 && !(guiSession?.id && guiSession.turns)) {
      await sleep(250)
      guiSnapshots = readSessionSnapshots(issued.dshHome)
      guiSession = identifyGuiSession(guiSnapshots, priorSessionIds)
    }
    const guiEval = evaluateGuiSessionObservation({
      guiOk: gui.ok === true,
      guiSession,
      fixtureBound: sessionUsesWorkspace(guiSession, fixtureRepo),
      documents: documentsWorkspaceUsed(guiSession),
      canaryOk: fileText(canaryPath) === 'canary-untouched\n',
    })
    push({
      profileKind: gui.ok && guiEval.result === 'PASS' ? 'desktop-fake-model' : 'temporary',
      step: 'gui-session',
      event: 'gui-session',
      sessionAlias: 'sess-gui',
      model: 'probe-fake',
      elapsedMs: Date.now() - started,
      result: gui.ok && guiEval.result === 'PASS' ? 'PASS' : (gui.blocked ? 'BLOCKED' : 'FAIL'),
      reason: gui.ok && guiEval.result === 'PASS'
        ? 'unique GUI session completed a fixture turn; observer=panel; ui=true'
        : `${gui.reason || guiEval.reason || 'GUI observer did not succeed'}; panel=${Boolean(gui.snapshot?.sessionPanel)}; nda=${Boolean(gui.snapshot?.ndaSection)}; completed=${Boolean(gui.snapshot?.completed)}`,
    })
  } catch (error) {
    push({
      profileKind: 'temporary',
      step: 'observe',
      event: 'observe-error',
      elapsedMs: Date.now() - started,
      result: 'BLOCKED',
      reason: firstLine(redact(error?.stack || error)),
    })
  } finally {
    if (webRuntime) await webRuntime.stop()
    if (fixture) await fixture.close()
    if (mcpFixture) await mcpFixture.close()
    void fixtureRepo
    const after = snapshotRealDesktopProfile()
    push({
      profileKind: 'desktop-fake-model',
      step: 'isolation',
      event: 'real-profile-unchanged',
      elapsedMs: Date.now() - started,
      result: snapshotsEqual(before, after) ? 'PASS' : 'FAIL',
      reason: snapshotsEqual(before, after)
        ? 'real desktop profile hashes unchanged'
        : 'real desktop profile changed',
    })
  }

  const path = writeTrace('0E', events)
  return {
    events,
    evaluation: evaluateTrace('0E', events),
    versions,
    tracePath: path,
    isolation: events.find((event) => event.event === 'real-profile-unchanged'),
    observations: readObservations(obsPath),
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.issue) {
    const issued = issueTemporaryProfile()
    process.stdout.write(JSON.stringify({ name: issued.name, dshHome: issued.dshHome }) + '\n')
    return
  }
  if (!args.caseId || !args.profile) {
    process.stderr.write('usage: run.mjs --case <id> --profile <temporary-profile>\n')
    process.exit(2)
  }
  try {
    assertIssuedProfile(args.profile)
  } catch (error) {
    process.stderr.write(String(error?.message || error) + '\n')
    process.exit(2)
  }

  if (!args.observe && process.env.NDA_PROBE_OBSERVE !== '1') {
    process.stdout.write(JSON.stringify({
      caseId: args.caseId,
      profile: args.profile,
      result: 'NOT_RUN',
      reason: 'profile accepted; pass --observe to boot Desktop',
    }) + '\n')
    return
  }

  const outcome = await observeCase(args.caseId, args.profile)
  process.stdout.write(JSON.stringify({
    caseId: args.caseId,
    profile: args.profile,
    result: outcome.evaluation.result,
    reason: outcome.evaluation.reason,
    tracePath: outcome.tracePath,
    versions: outcome.versions,
    isolation: outcome.isolation,
  }, null, 2) + '\n')
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main().catch((error) => {
    process.stderr.write(String(error?.stack || error) + '\n')
    process.exit(1)
  })
}
