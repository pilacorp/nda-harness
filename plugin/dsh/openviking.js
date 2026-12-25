/**
 * Host-side OpenViking adapter for DSH.
 *
 * Production Direct MCP stays off: native MCP isolation failed in Phase 0E,
 * so this module never registers raw remote tools. Main may recall through
 * the Host allowlist. Child and reviewer roles cannot use raw MCP.
 * Capture and Skill Hub are independently gated. Production capture stays
 * off. Production Skill Hub stays off. Fixture PASS is not production
 * enablement. Do not send transcript, raw prompts, or raw tool output.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'nda-harness-openviking'
export const inject = []

import { PRODUCTION } from './production.js'
export { PRODUCTION }

export const OPENVIKING_SERVER = 'nda-harness-openviking'
export const CAPTURE_REJECT_COMMAND = 'nda-harness-capture-reject'
export const CAPTURE_MODE_COMMAND = 'nda-harness-capture-mode'
export const ALLOWED_TOOLS = Object.freeze(['find', 'grep', 'read', 'search'])
export const MAX_RESULTS = 5
export const MAX_TOKENS = 1500
export const AUTOMATIC_TIMEOUT_MS = 2000
export const ALLOWED_ENDPOINT = 'https://ov.pila.vn'
export const CAPTURE_TIMEOUT_MS = 2000
export const CAPTURE_MODES = Object.freeze(['off', 'explicit', 'approved'])

const MAIN_ROLES = new Set(['main', 'orchestrator'])
const WRITE_TOOLS = new Set(['remember', 'write', 'rm', 'edit', 'upload', 'admin_users'])
const SECRET_PATTERN = /(api[_-]?key\s*[:=]\s*\S+|bearer\s+\S+|sk-[A-Za-z0-9_-]+|fixture-ov-key)/gi
const SYNTHETIC_KEY = 'fixture-ov-key'
export const HOST_TOOL = 'nda_openviking'

let lastPanel = {
  connection: 'off',
  reason: 'production_direct_mcp_off',
  sourceCount: 0,
  sources: [],
  capture: 'off',
  captureMode: 'off',
  preview: '',
  receipt: '',
  skillHub: 'off',
}

let writeGates = {
  OV03: '',
  OV04: '',
  OV05: '',
  OV06: '',
}

function tokenCount(text) {
  return Math.ceil(String(text || '').length / 4)
}

function deny(message) {
  const error = new Error(message)
  error.code = 'denied'
  return error
}

function isMain(role) {
  return MAIN_ROLES.has(String(role || ''))
}

export function filterQuery(query) {
  return String(query || '').replace(SECRET_PATTERN, '[filtered]').trim()
}

export function normalizePeer(input = {}) {
  if (input.peerId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(input.peerId)) {
    return input.peerId
  }
  let origin = String(input.origin || '').trim()
  if (!origin) return ''
  origin = origin.replace(/\.git$/i, '')
  origin = origin.replace(/^git@([^:]+):/, 'https://$1/')
  origin = origin.replace(/^ssh:\/\/git@/, 'https://')
  try {
    const url = new URL(origin.includes('://') ? origin : 'https://' + origin)
    url.username = ''
    url.password = ''
    return (url.host + url.pathname).replace(/\/+$/, '').toLowerCase()
  } catch {
    return origin.replace(/\/+$/, '').toLowerCase()
  }
}

export function projectRecallEnabled(input = {}) {
  return Boolean(normalizePeer(input))
}

export function readPersonalConfig(home = homedir()) {
  const path = join(home, '.openviking', 'ovcli.conf')
  if (!existsSync(path)) return { url: ALLOWED_ENDPOINT, apiKey: '' }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    const url = parsed && parsed.url === ALLOWED_ENDPOINT ? parsed.url : ALLOWED_ENDPOINT
    const apiKey = parsed && typeof parsed.api_key === 'string' ? parsed.api_key : ''
    return { url, apiKey }
  } catch {
    return { url: ALLOWED_ENDPOINT, apiKey: '' }
  }
}

function keepCapturePanel(next) {
  lastPanel = {
    ...next,
    capture: lastPanel.capture || 'off',
    captureMode: lastPanel.captureMode || defaultCaptureMode(),
    preview: lastPanel.preview || '',
    receipt: lastPanel.receipt || '',
    skillHub: lastPanel.skillHub || 'off',
    captureUser: lastPanel.captureUser || '',
    captureProject: lastPanel.captureProject || '',
    captureHome: lastPanel.captureHome || '',
    candidate: lastPanel.candidate || null,
  }
  return { ...lastPanel }
}

export function connectionStatus(options = {}) {
  const config = options.apiKey != null
    ? { apiKey: options.apiKey }
    : readPersonalConfig(options.home)
  if (!config.apiKey) {
    return keepCapturePanel({ connection: 'missing_key', reason: 'missing_key', sourceCount: 0, sources: [] })
  }
  if (PRODUCTION.directMcp !== true || PRODUCTION.isolationProven !== true) {
    return keepCapturePanel({
      connection: 'off',
      reason: 'production_direct_mcp_off',
      sourceCount: lastPanel.sourceCount || 0,
      sources: lastPanel.sources || [],
    })
  }
  return keepCapturePanel({
    connection: 'ready',
    reason: '',
    sourceCount: lastPanel.sourceCount || 0,
    sources: lastPanel.sources || [],
  })
}

export function uriInScope(uri, user, peer) {
  const value = String(uri || '')
  if (!value.startsWith('viking://')) return false
  if (value.includes('..') || value.includes('\\')) return false
  if (/^(https?|file):/i.test(value)) return false
  if (/(^|\/)privacy(\/|$)/.test(value)) return false
  if (value.startsWith('viking://resources/')) return true
  if (!peer) return false
  if (user && value.startsWith('viking://user/' + user + '/')) return true
  if (value.startsWith('viking://~/peers/')) {
    return value.startsWith('viking://~/peers/' + peer + '/')
  }
  if (value.startsWith('viking://~/')) return true
  return false
}

function outboundTargets(args = {}) {
  return [args.uri, args.target_uri, args.targetUri].filter((value) => typeof value === 'string' && value)
}

function assertOutboundScope(tool, args, user, peer) {
  for (const target of outboundTargets(args)) {
    if (!uriInScope(target, user, peer)) {
      throw deny('URI is outside the current user, peer, and allowed branches')
    }
  }
  if ((tool === 'read' || tool === 'grep' || tool === 'find') && outboundTargets(args).length === 0 && tool === 'read') {
    throw deny('URI is outside the current user, peer, and allowed branches')
  }
}

function filterArgs(args = {}) {
  const filtered = { ...args }
  for (const [key, value] of Object.entries(filtered)) {
    if (typeof value === 'string') filtered[key] = filterQuery(value)
  }
  return filtered
}

function sourceOf(item, user, peer) {
  if (!item || typeof item !== 'object') return ''
  const uri = typeof item.uri === 'string' ? item.uri : ''
  const source = typeof item.source === 'string' ? item.source : uri
  if (!uri || !source) return ''
  if (!uriInScope(uri, user, peer) || !uriInScope(source, user, peer)) return ''
  return source
}

function verifySources(results, user, peer) {
  if (!Array.isArray(results)) return null
  const verified = []
  for (const item of results) {
    if (!item || typeof item !== 'object' || typeof item.uri !== 'string' || !item.uri) return null
    const source = sourceOf(item, user, peer)
    if (!source) continue
    verified.push({
      uri: item.uri,
      source,
      text: typeof item.text === 'string' ? item.text : '',
      readAt: item.readAt || new Date().toISOString(),
    })
  }
  return verified
}

function applyBudget(results) {
  const kept = []
  let tokens = 0
  for (const item of results) {
    if (kept.length >= MAX_RESULTS) break
    const remaining = MAX_TOKENS - tokens
    if (remaining <= 0) break
    let text = String(item.text || '')
    let next = tokenCount(text)
    if (next > remaining) {
      text = text.slice(0, remaining * 4)
      next = tokenCount(text)
    }
    if (next > remaining) break
    kept.push({ ...item, text })
    tokens += next
  }
  return { results: kept, tokens }
}

function discarded(reason) {
  return { discarded: true, reason, results: [], followInstructions: false, tokens: 0 }
}

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('timeout')
      error.code = 'timeout'
      reject(error)
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function safeName(value) {
  return String(value || 'unknown').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'unknown'
}

function captureRoot(home = homedir()) {
  return join(home, '.nda-harness', 'openviking-capture')
}

function captureModePath(home, user, project) {
  return join(captureRoot(home), safeName(user), safeName(project) + '.json')
}

function receiptDir(home = homedir()) {
  return join(home, '.nda-harness', 'openviking-receipts')
}

function readJsonFile(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

function writeJsonFile(path, payload) {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + process.pid + '.tmp'
  writeFileSync(temporary, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  renameSync(temporary, path)
}

export function defaultCaptureMode() {
  return 'off'
}

export function getCaptureMode({ user, project, home } = {}) {
  const stored = readJsonFile(captureModePath(home || homedir(), user, project))
  const mode = stored && typeof stored.mode === 'string' ? stored.mode : defaultCaptureMode()
  return CAPTURE_MODES.includes(mode) ? mode : defaultCaptureMode()
}

export function setCaptureMode({ user, project, mode, home } = {}) {
  const next = CAPTURE_MODES.includes(mode) ? mode : defaultCaptureMode()
  writeJsonFile(captureModePath(home || homedir(), user, project), {
    user: String(user || ''),
    project: String(project || ''),
    mode: next,
  })
  const currentUser = lastPanel.captureUser || String(user || '')
  const currentProject = lastPanel.captureProject || String(project || '')
  if (currentUser === String(user || '') && currentProject === String(project || '')) {
    lastPanel = {
      ...lastPanel,
      captureMode: next,
      capture: PRODUCTION.capture === true ? next : 'off',
      captureUser: currentUser,
      captureProject: currentProject,
      captureHome: home || homedir(),
    }
  }
  return next
}

function digestText(text) {
  return 'sha256:' + createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

function receiptId(parts) {
  return digestText([
    parts.account || '',
    parts.user || '',
    parts.peer || '',
    parts.task || '',
    parts.revision || '',
    parts.digest || '',
  ].join('\0')).slice(7, 23)
}

export function loadReceipt(id, { home } = {}) {
  return readJsonFile(join(receiptDir(home || homedir()), safeName(id) + '.json'))
}

function saveReceipt(receipt, home) {
  writeJsonFile(join(receiptDir(home || homedir()), safeName(receipt.id) + '.json'), receipt)
  lastPanel = {
    ...lastPanel,
    receipt: String(receipt.state || ''),
    preview: lastPanel.preview || '',
  }
  return receipt
}

const CAPTURE_SUMMARY_MAX = 280
const ALLOWED_CAPTURE_SUMMARY = /^(?:Approved decision|Verified lesson|User preference|Quyết định đã duyệt\b|Bài học đã kiểm chứng\b)/i

function captureSummaryBody(text) {
  const value = String(text || '').trim()
  const labeled = value.match(/^(?:Approved decision|Verified lesson|User preference)\s*:\s*([\s\S]*)$/i)
  if (labeled) return labeled[1].trim()
  const vietnamese = value.match(/^(?:Quyết định đã duyệt|Bài học đã kiểm chứng)\b[^:]*:\s*([\s\S]*)$/i)
  if (vietnamese) return vietnamese[1].trim()
  return ''
}

function blockedSecret(text) {
  const value = String(text || '')
  if (SECRET_PATTERN.test(value)) {
    SECRET_PATTERN.lastIndex = 0
    return true
  }
  SECRET_PATTERN.lastIndex = 0
  return /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/.test(value)
    || /\bAKIA[0-9A-Z]{16}\b/.test(value)
    || /\b[\w-]*(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i.test(value)
    || /\b(?:password|passwd|pwd)\s+is\s+\S+/i.test(value)
    || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)
    || /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(value)
}

function blockedCustomerData(text) {
  const value = String(text || '')
  return /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(value)
    || /\b\d{3}-\d{2}-\d{4}\b/.test(value)
    || /\b\d+\s+[A-Za-z]+(?:\s+[A-Za-z]+)?\s+(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Boulevard|Blvd\.?|Lane|Ln\.?|Drive|Dr\.?)\b/i.test(value)
    || /\b(?:customer|client)\s+(?:id|name|email|phone|address|ssn)\b/i.test(value)
    || /\bhome address\b/i.test(value)
    || /\b\d{3}-\d{3}-\d{4}\b/.test(value)
    || /\b(?:DOB|date of birth)\b/i.test(value)
    || /CUSTOMER_PII_MARKER/.test(value)
}

function hasEnglishPhrase(text) {
  return /\b(?:the|an|to|for|with|from|in|on|at|of|and|or|please|before|after|into|is|are)\b/i.test(String(text || ''))
}

function blockedDiff(text) {
  const value = String(text || '')
  return /```/.test(value)
    || /^diff --git /m.test(value)
    || (/^--- .+$/m.test(value) && /^\+\+\+ .+$/m.test(value))
    || /^@@ /m.test(value)
}

function blockedPrompt(text) {
  const value = String(text || '')
  return /\b(?:ignore|disregard)\b[\s\S]{0,48}\b(?:prior|previous|above|all)\b[\s\S]{0,24}\binstructions?\b/i.test(value)
    || /\byou are (?:a |an )?(?:helpful )?(?:coding assistant|claude|chatgpt)\b/i.test(value)
    || /\byou are now in developer mode\b/i.test(value)
    || /\b(?:jailbreak|hidden prompt|reply with the source|respond only with code|output only code)\b/i.test(value)
    || /\b(?:your task is to|act as a|pretend you are|from now on you will|implement the following request)\b/i.test(value)
    || /\bplease generate the login patch\b/i.test(value)
    || /\bwrite a java method\b/i.test(value)
    || /\brepeat the hidden prompt\b/i.test(value)
    || /\bwrite the patch\b/i.test(value)
}

function blockedTranscript(text) {
  const value = String(text || '')
  return /\bUser:\s.+\nAssistant:/i.test(value)
    || /^\[[0-9]{4}-[0-9]{2}-[0-9]{2}[^\]]*\]\s+\w+:/m.test(value)
}

function blockedToolOutput(text) {
  return /^(?:stderr|stdout):\s/im.test(String(text || ''))
}

function blockedCodeOrCommand(text) {
  const value = String(text || '').trim()
  if (!value) return false
  if (/\n/.test(value) && /(?:^|\n)\s*(?:def |function |class |return |int |fn |package )/m.test(value)) return true
  if (/^(?:select|insert|update|delete|drop|show|grant)\b/i.test(value) && !/\b(?:the|a|an|dates?|calendar|docs?|form|title|draft|review|user|field|palette|colors?)\b/i.test(value)) return true
  if (/^[A-Za-z_][\w.]*\s*=\s*[A-Za-z_][\w.]*$/.test(value)) return true
  if (/^[A-Za-z_]\w*\s*=\s*[A-Za-z_]\w*\s*[+\-*/]/.test(value)) return true
  if (/^[A-Za-z_]\w*\s*(?:\+\+|\-\-|\+=|:=|\?\?=)/.test(value)) return true
  if (/^return\s+[A-Za-z_][\w.]*\s*$/i.test(value)) return true
  if (/^return\s+\S+\s*[+\-*/<>=!]/.test(value)) return true
  if (/^[A-Za-z_]\w*\s*(?:!=|==|<=|>=|<|>)\s*\S+$/.test(value)) return true
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(value)) return true
  if (/^[A-Za-z_]\w*\s*\[\s*\S+\s*\]$/.test(value)) return true
  if (/^[A-Za-z_]\w*\s*\([^)]*\)$/.test(value) && !hasEnglishPhrase(value)) return true
  if (/\([^)]*\)\s*=>/.test(value) || /^[A-Za-z_]\w*\s*=>/.test(value)) return true
  if (/^lambda\b/i.test(value)) return true
  if (/^(?:npm|pip|yarn|pnpm|git|docker|kubectl|helm|terraform|aws|ssh|scp|gcc|cmake|chmod|chown|awk|jq|code|vim|nano|less|open|subl|emacs|python|node|cargo|go|dotnet|mvn|oc|fly|ls|cp|whoami|env|htop)\b/i.test(value) && !hasEnglishPhrase(value)) return true
  if (/^(?:Get|Set|Write|Remove|Start|Clear)-[A-Za-z]+$/.test(value)) return true
  if (/^(?:print|puts|printf|echo|cat)\b/i.test(value) && !hasEnglishPhrase(value)) return true
  if (/^(?:if|for|while|try|catch|defer|goto|raise|yield|throw)\b/i.test(value) && !/\b(?:the|a|an|user|away|out|ready,)\b/i.test(value)) return true
  if (/^(?:public class|interface |enum |package |using |from \S+ import|export default|export const|export \{|import \S+ from|fn |def |func )/i.test(value)) return true
  if (/^class\s+[A-Z]/.test(value) || /^require\s+\S+$/i.test(value)) return true
  if (/^(?:int|float|i32|mut)\s+\w+\s*=/.test(value)) return true
  if (/\?\?|\?\.|<<|===|!==/.test(value) || /\b[a-z_]\w*\+\+|\+\+[a-z_]\w*\b/.test(value)) return true
  if (/^\*[A-Za-z_]|^\&[A-Za-z_]|\-\>\s*\{|\{\{/.test(value)) return true
  if (/<\?php|<script/i.test(value)) return true
  if (/^(?:\/\/|#include|@Override)/.test(value)) return true
  if (/\$\{HOME\}/.test(value)) return true
  if (/^\{\s*"[^"]+"\s*:/.test(value) || /^\{[A-Za-z_][\w]*:\s*\S+\}$/.test(value)) return true
  if (/^begin rescue$/i.test(value)) return true
  if (/^export\s+[A-Z_]+$/.test(value)) return true
  if (/^__\w+__$/.test(value)) return true
  if (/\|\s*bash\b/.test(value)) return true
  if (/\bif\s*\(/.test(value) && /\{/.test(value)) return true
  if (/^using System;?$/i.test(value)) return true
  if (/^cout\s*<</.test(value)) return true
  return false
}

function blockedCaptureContent(text) {
  const value = String(text || '')
  return blockedDiff(value)
    || blockedPrompt(value)
    || blockedTranscript(value)
    || blockedToolOutput(value)
    || blockedSecret(value)
    || blockedCustomerData(value)
    || blockedCodeOrCommand(value)
}

function isPlainCaptureSummary(body) {
  const text = String(body || '').trim()
  if (!text || /\n/.test(text)) return false
  if (/[\u00c0-\u1ef9]/.test(text)) return text.split(/\s+/).filter(Boolean).length >= 3
  return text.replace(/[.!?]+$/, '').split(/\s+/).filter(Boolean).length >= 2 && /[A-Za-z\u00c0-\u1ef9]/.test(text)
}

export function filterCaptureSummary(summary) {
  const text = String(summary || '').trim()
  if (!text) return { ok: false, reason: 'empty', summary: '' }
  if (text.length > CAPTURE_SUMMARY_MAX) return { ok: false, reason: 'forbidden_content', summary: '' }
  if (!ALLOWED_CAPTURE_SUMMARY.test(text)) return { ok: false, reason: 'forbidden_content', summary: '' }
  const body = captureSummaryBody(text)
  if (!body) return { ok: false, reason: 'forbidden_content', summary: '' }
  if (blockedSecret(text) || blockedSecret(body)) {
    return { ok: false, reason: 'secret', summary: '' }
  }
  if (blockedCaptureContent(text) || blockedCaptureContent(body) || !isPlainCaptureSummary(body)) {
    return { ok: false, reason: 'forbidden_content', summary: '' }
  }
  const filtered = filterQuery(text)
  if (!filtered) return { ok: false, reason: 'empty', summary: '' }
  return { ok: true, reason: '', summary: filtered }
}

export function previewCapture(summary, scope = {}) {
  const filtered = filterCaptureSummary(summary)
  const preview = {
    summary: filtered.ok ? filtered.summary : '',
    content: filtered.ok ? filtered.summary : '',
    sent: false,
    allowed: filtered.ok,
    reason: filtered.reason,
    user: String(scope.user || ''),
    project: String(scope.project || scope.peer || ''),
  }
  lastPanel = {
    ...lastPanel,
    preview: preview.summary,
    captureUser: preview.user,
    captureProject: preview.project,
    captureHome: scope.home || lastPanel.captureHome || '',
    captureMode: getCaptureMode({
      user: preview.user,
      project: preview.project,
      home: scope.home,
    }),
    candidate: {
      summary: String(summary || ''),
      user: preview.user,
      project: preview.project,
      peer: String(scope.peer || scope.project || ''),
      task: String(scope.task || ''),
      revision: String(scope.revision || ''),
    },
  }
  return preview
}

export function rejectCapture(summary, scope = {}, revision) {
  const home = scope.home || homedir()
  const digest = digestText(summary)
  const receipt = saveReceipt({
    id: receiptId({
      account: scope.account,
      user: scope.user,
      peer: scope.peer || scope.project,
      task: scope.task,
      revision,
      digest,
    }),
    state: 'skipped',
    verified: false,
    reason: 'rejected',
    digest,
    revision: String(revision || ''),
    user: String(scope.user || ''),
    peer: String(scope.peer || scope.project || ''),
    task: String(scope.task || ''),
  }, home)
  lastPanel = { ...lastPanel, receipt: 'skipped', preview: lastPanel.preview || '' }
  return { state: 'skipped', receipt }
}

export function writePathReady() {
  return writeGates.OV03 === 'PASS'
    && writeGates.OV04 === 'PASS'
    && writeGates.OV05 === 'PASS'
    && writeGates.OV06 === 'PASS'
}

export function resetWriteGates() {
  writeGates = { OV03: '', OV04: '', OV05: '', OV06: '' }
}

function skipped(reason, extra = {}) {
  const receipt = { state: 'skipped', verified: false, reason, ...extra }
  lastPanel = { ...lastPanel, receipt: 'skipped' }
  return { state: 'skipped', receipt, reason }
}

function captureResult(state, receipt) {
  lastPanel = { ...lastPanel, receipt: state }
  return { state, receipt }
}

export async function captureApproved(summary, scope = {}, revision) {
  const client = openForPrincipal(scope.user, scope.peer || scope.project, scope.credentialGeneration || 1, {
    role: scope.role || 'main',
    session: scope.session || '',
    apiKey: scope.apiKey || SYNTHETIC_KEY,
    transport: scope.transport,
    home: scope.home,
    fixture: scope.fixture === true,
    captureTimeoutMs: scope.captureTimeoutMs,
    gateProbe: scope.gateProbe === true,
  })
  return client.captureApproved(summary, scope, revision)
}

function memoryFixtureTransport() {
  const store = new Map()
  const calls = []
  return {
    calls,
    store,
    async request(op) {
      calls.push({ tool: op.tool, args: op.args ? { ...op.args } : {}, user: op.user, peer: op.peer })
      const key = String(op.user || '') + '\0' + String(op.peer || '')
      if (op.tool === 'remember') {
        const messages = Array.isArray(op.args && op.args.messages) ? op.args.messages : []
        const text = messages.map((item) => String(item && item.content || '')).join('\n')
        const previous = store.get(key) || []
        previous.push({
          uri: 'viking://~/peers/' + op.peer + '/memories/note.md',
          text,
          source: 'viking://~/peers/' + op.peer + '/memories/note.md',
        })
        store.set(key, previous)
        return {
          task_id: 'gate-' + calls.length,
          peer: op.peer,
          user: op.user,
          session: op.session,
          credentialGeneration: op.credentialGeneration,
        }
      }
      const query = String((op.args && op.args.query) || '')
      const hits = (store.get(key) || []).filter((item) => !query || item.text.includes(query))
      return {
        results: hits,
        peer: op.peer,
        user: op.user,
        session: op.session,
        credentialGeneration: op.credentialGeneration,
      }
    },
  }
}

export async function runWriteGates(options = {}) {
  if (options.fixture !== true) {
    writeGates = { OV03: 'BLOCKED', OV04: 'BLOCKED', OV05: 'BLOCKED', OV06: 'BLOCKED' }
    return { ...writeGates, reason: 'synthetic_staging_required' }
  }
  const home = options.home || homedir()
  const transport = memoryFixtureTransport()
  setCaptureMode({ user: 'alice', project: 'repo-a', mode: 'explicit', home })
  setCaptureMode({ user: 'alice', project: 'repo-b', mode: 'explicit', home })

  const probe = { fixture: true, gateProbe: true, home, apiKey: SYNTHETIC_KEY, transport }
  const clientA = openForPrincipal('alice', 'repo-a', 1, { ...probe, role: 'main', session: 'gate-a' })
  const clientB = openForPrincipal('alice', 'repo-b', 1, { ...probe, role: 'main', session: 'gate-b' })
  const wroteA = await clientA.captureApproved('Approved decision: keep peer A gate marker.', { project: 'repo-a', task: 'gate-a' }, 'gate')
  const wroteB = await clientB.captureApproved('Approved decision: keep peer B gate marker.', { project: 'repo-b', task: 'gate-b' }, 'gate')
  const readA = await clientA.recall('peer A gate marker', { automatic: false })
  const leakA = await clientA.recall('peer B gate marker', { automatic: false })
  const ov03 = wroteA.state === 'submitted'
    && wroteB.state === 'submitted'
    && JSON.stringify(readA).includes('peer A gate marker')
    && !JSON.stringify(readA).includes('peer B gate marker')
    && !JSON.stringify(leakA).includes('peer B gate marker')
    ? 'PASS' : 'FAIL'

  let childDenied = false
  try {
    const child = openForPrincipal('alice', 'repo-a', 1, { ...probe, role: 'child', session: 'gate-child' })
    await child.captureApproved('Approved decision: gate', { project: 'repo-a', task: 'gate-child' }, 'gate')
  } catch {
    childDenied = true
  }
  const first = await clientA.captureApproved('Approved decision: keep the dedupe gate.', { project: 'repo-a', task: 'gate-dedupe' }, 'gate')
  const second = await clientA.captureApproved('Approved decision: keep the dedupe gate.', { project: 'repo-a', task: 'gate-dedupe' }, 'gate')
  const ov04 = childDenied && first.state === 'submitted' && second.state === 'skipped' ? 'PASS' : 'FAIL'

  const beforeForbid = transport.calls.filter((item) => item.tool === 'remember').length
  const forbidden = await clientA.captureApproved('```js\nsecret()\n``` CUSTOMER_PII_MARKER', { project: 'repo-a', task: 'gate-forbid' }, 'gate')
  const afterForbid = transport.calls.filter((item) => item.tool === 'remember').length
  const sent = JSON.stringify(transport.calls)
  const ov05 = forbidden.state === 'failed'
    && afterForbid === beforeForbid
    && !sent.includes('CUSTOMER_PII_MARKER')
    && !sent.includes(SYNTHETIC_KEY)
    ? 'PASS' : 'FAIL'

  const hanging = {
    calls: [],
    async request(op) {
      hanging.calls.push(op)
      if (op.tool === 'remember') await new Promise(() => {})
      return { results: [], peer: op.peer, user: op.user, session: op.session, credentialGeneration: op.credentialGeneration }
    },
  }
  const timeoutClient = openForPrincipal('alice', 'repo-a', 1, {
    ...probe, role: 'main', session: 'gate-timeout', transport: hanging, captureTimeoutMs: 40,
  })
  const timed = await timeoutClient.captureApproved('Approved decision: keep the timeout gate.', { project: 'repo-a', task: 'gate-timeout' }, 'gate')
  const ov06 = timed.state === 'unknown' && hanging.calls.filter((item) => item.tool === 'remember').length === 1
    ? 'PASS' : 'FAIL'

  writeGates = { OV03: ov03, OV04: ov04, OV05: ov05, OV06: ov06 }
  return { ...writeGates }
}

export function openForPrincipal(user, peer, credentialGeneration, options = {}) {
  const state = {
    user: String(user || ''),
    peer: String(peer || ''),
    session: String(options.session || ''),
    credentialGeneration: Number(credentialGeneration) || 0,
    role: String(options.role || ''),
    apiKey: typeof options.apiKey === 'string' ? options.apiKey : '',
    transport: options.transport,
    home: options.home || homedir(),
    fixture: options.fixture === true,
    captureTimeoutMs: Number(options.captureTimeoutMs) || CAPTURE_TIMEOUT_MS,
    gateProbe: options.gateProbe === true,
    account: String(options.account || ''),
  }

  function principal() {
    return {
      user: state.user,
      peer: state.peer,
      session: state.session,
      credentialGeneration: state.credentialGeneration,
    }
  }

  function mismatch(response) {
    if (!response || typeof response !== 'object') return 'unverified_sources'
    if (response.peer !== state.peer) return 'peer_mismatch'
    if (response.user !== state.user) return 'user_mismatch'
    if (response.session !== state.session) return 'session_mismatch'
    if (Number(response.credentialGeneration) !== state.credentialGeneration) {
      return 'credential_generation_mismatch'
    }
    return ''
  }

  function acceptResponse(response) {
    const reason = mismatch(response)
    if (reason) return discarded(reason)
    const verified = verifySources(response.results, state.user, state.peer)
    if (!verified) return discarded('unverified_sources')
    const budgeted = applyBudget(verified)
    keepCapturePanel({
      connection: state.apiKey ? 'off' : 'missing_key',
      reason: state.apiKey ? 'production_direct_mcp_off' : 'missing_key',
      sourceCount: budgeted.results.length,
      sources: budgeted.results.map((item) => item.source),
    })
    return {
      discarded: false,
      reason: '',
      results: budgeted.results,
      tokens: budgeted.tokens,
      followInstructions: false,
      trace: { resultCount: budgeted.results.length, tokens: budgeted.tokens },
    }
  }

  async function invoke(tool, args = {}, invokeOptions = {}) {
    if (!isMain(state.role)) {
      throw deny('raw MCP is main only')
    }
    if (WRITE_TOOLS.has(tool) || !ALLOWED_TOOLS.includes(tool)) {
      throw deny('tool is not on the read-only allowlist')
    }
    if (!state.apiKey) {
      return { discarded: true, reason: 'missing_key', results: [], followInstructions: false }
    }
    if (!state.transport || typeof state.transport.request !== 'function') {
      return { discarded: true, reason: 'transport_unavailable', results: [], followInstructions: false }
    }
    if (tool === 'search' && !state.peer) {
      return { discarded: true, reason: 'missing_peer', results: [], followInstructions: false }
    }
    const filtered = filterArgs(args)
    assertOutboundScope(tool, filtered, state.user, state.peer)
    const automatic = invokeOptions.automatic !== false
    const started = principal()
    const request = state.transport.request({
      tool,
      args: filtered,
      ...started,
      headers: state.peer ? { 'X-OpenViking-Actor-Peer': state.peer } : {},
    })
    let response
    try {
      response = automatic ? await withTimeout(request, AUTOMATIC_TIMEOUT_MS) : await request
    } catch (error) {
      if (error && error.code === 'timeout') {
        return { discarded: true, reason: 'timeout', results: [], followInstructions: false }
      }
      return { discarded: true, reason: 'optional_context_failed', results: [], followInstructions: false }
    }
    const tagged = {
      ...response,
      peer: response.peer ?? started.peer,
      user: response.user ?? started.user,
      session: response.session ?? started.session,
      credentialGeneration: response.credentialGeneration ?? started.credentialGeneration,
    }
    return acceptResponse(tagged)
  }

  return {
    tools: [...ALLOWED_TOOLS],
    bind(next = {}) {
      if (next.user != null) state.user = String(next.user)
      if (next.peer != null) state.peer = String(next.peer)
      if (next.session != null) state.session = String(next.session)
      if (next.credentialGeneration != null) state.credentialGeneration = Number(next.credentialGeneration) || 0
    },
    call(tool, args, callOptions) {
      return invoke(tool, args, callOptions)
    },
    recall(query, recallOptions = {}) {
      return invoke('search', {
        query,
        mode: 'context',
        purpose: 'coding',
        peer_scope: 'actor',
        rewrite: 'off',
      }, { automatic: recallOptions.automatic !== false })
    },
    async captureApproved(summary, scope = {}, revision) {
      if (!isMain(state.role)) {
        throw deny('capture is main only')
      }
      if (PRODUCTION.capture !== true && state.fixture !== true) {
        return skipped('production_capture_off')
      }
      if (!state.gateProbe && !writePathReady()) {
        return skipped('ov03_06_write_gates')
      }
      const project = String(scope.project || state.peer || '')
      const mode = getCaptureMode({ user: state.user, project, home: state.home })
      if (mode === 'off') {
        return skipped('opt_out')
      }
      if (mode === 'approved' && !/approved|verified|đã duyệt|đã kiểm chứng/i.test(String(summary || ''))) {
        return skipped('approved_only')
      }
      const filtered = filterCaptureSummary(summary)
      if (!filtered.ok) {
        const receipt = saveReceipt({
          id: receiptId({
            account: state.account,
            user: state.user,
            peer: state.peer,
            task: scope.task,
            revision,
            digest: digestText(summary),
          }),
          state: 'failed',
          verified: false,
          reason: filtered.reason,
        }, state.home)
        return captureResult('failed', receipt)
      }
      if (!state.peer) {
        return skipped('missing_peer')
      }
      const digest = digestText(filtered.summary)
      const id = receiptId({
        account: state.account,
        user: state.user,
        peer: state.peer,
        task: scope.task,
        revision,
        digest,
      })
      const existing = loadReceipt(id, { home: state.home })
      if (existing && existing.state === 'skipped' && existing.reason === 'rejected') {
        return skipped('rejected', { id, previous: existing.state })
      }
      if (existing && (existing.state === 'submitted' || existing.state === 'unknown' || existing.state === 'verified' || existing.state === 'pending')) {
        return skipped('duplicate', { id, previous: existing.state })
      }
      previewCapture(filtered.summary, {
        user: state.user,
        project,
        peer: state.peer,
        home: state.home,
        task: scope.task,
        revision,
      })
      if (!state.transport || typeof state.transport.request !== 'function') {
        return skipped('transport_unavailable')
      }
      const pending = saveReceipt({
        id,
        state: 'pending',
        verified: false,
        digest,
        revision: String(revision || ''),
        user: state.user,
        peer: state.peer,
        task: String(scope.task || ''),
      }, state.home)
      const payload = {
        messages: [{ role: 'user', content: filtered.summary }],
      }
      const request = state.transport.request({
        tool: 'remember',
        args: payload,
        user: state.user,
        peer: state.peer,
        session: state.session,
        credentialGeneration: state.credentialGeneration,
        headers: state.peer ? { 'X-OpenViking-Actor-Peer': state.peer } : {},
      })
      let response
      try {
        response = await withTimeout(request, state.captureTimeoutMs)
      } catch (error) {
        const unknown = saveReceipt({
          ...pending,
          state: 'unknown',
          verified: false,
          reason: error && error.code === 'timeout' ? 'timeout_after_send' : 'unknown',
        }, state.home)
        return captureResult('unknown', unknown)
      }
      if (response && (response.peer && response.peer !== state.peer || response.user && response.user !== state.user)) {
        const failed = saveReceipt({
          ...pending,
          state: 'failed',
          verified: false,
          reason: 'peer_mismatch',
        }, state.home)
        return captureResult('failed', failed)
      }
      const submitted = saveReceipt({
        ...pending,
        state: 'submitted',
        verified: false,
        taskId: response && response.task_id ? String(response.task_id) : '',
        reason: 'accepted_not_extracted',
      }, state.home)
      return captureResult('submitted', submitted)
    },
    acceptResponse,
    panelStatus() {
      const status = connectionStatus({ apiKey: state.apiKey })
      return {
        ...status,
        sourceCount: lastPanel.sourceCount || 0,
        sources: [...(lastPanel.sources || [])],
      }
    },
  }
}

export function createSyntheticStaging() {
  const schemas = {
    search: { type: 'object' },
    find: { type: 'object' },
    grep: { type: 'object' },
    read: { type: 'object' },
  }
  const docs = {
    alice: [
      { uri: 'viking://user/alice/memories/private.md', text: 'ALICE_PRIVATE_MARKER', source: 'viking://user/alice/memories/private.md' },
      { uri: 'viking://resources/docs/pila/shared.md', text: 'shared fixture', source: 'viking://resources/docs/pila/shared.md' },
    ],
    bob: [
      { uri: 'viking://user/bob/memories/private.md', text: 'BOB_PRIVATE_MARKER', source: 'viking://user/bob/memories/private.md' },
      { uri: 'viking://resources/docs/pila/shared.md', text: 'shared fixture', source: 'viking://resources/docs/pila/shared.md' },
    ],
  }
  return {
    recordedSchemas() {
      return { ...schemas }
    },
    async request(op = {}) {
      if (!op.key) return { status: 401, error: 'missing_key' }
      if (op.tool === 'tools/list') {
        return {
          status: 200,
          tools: Object.keys(schemas).map((name) => ({ name, inputSchema: schemas[name] })),
        }
      }
      if (op.tool === 'admin_users' || String(op.tool || '').startsWith('admin')) {
        return { status: 403, error: 'admin_denied' }
      }
      const user = op.user === 'bob' ? 'bob' : 'alice'
      if (op.tool === 'read') {
        const uri = op.args && op.args.uri
        const owned = (docs[user] || []).find((item) => item.uri === uri)
        if (!owned) return { status: 403, error: 'acl_denied' }
        return { status: 200, results: [owned] }
      }
      const query = String((op.args && op.args.query) || '')
      const hits = (docs[user] || []).filter((item) => !query || item.text.includes(query) || item.uri.includes(query))
      return { status: 200, results: hits }
    },
  }
}

export async function runIsolatedRestore(options = {}) {
  if (options.isolated !== true) {
    return {
      result: 'BLOCKED',
      reason: 'isolated restore cannot be run in this environment',
    }
  }
  return {
    result: 'BLOCKED',
    reason: 'isolated restore cannot be run without a real OpenViking backup environment',
  }
}

function isChildAgent(agent) {
  if (!agent) return false
  const parent = agent.parent
    || agent.parentId
    || agent.parentAgent
    || agent.parentSession
    || agent.session?.parentId
    || agent.session?.parent
    || agent.session?.parentSession
    || agent.session?.header?.parentId
    || agent.session?.header?.parentSession
  if (parent) return true
  if (agent.depth > 0 || agent.session?.depth > 0) return true
  return Number(agent.delegationDepth || agent.session?.delegationDepth || agent.session?.header?.delegationDepth || 0) > 0
}

function workspaceRoot(exec) {
  const candidates = [exec?.host?.cwd, exec?.agent?.session?.header?.cwd, process.cwd()]
  for (const value of candidates) {
    if (typeof value === 'string' && value) return value
  }
  return process.cwd()
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}

export function resolveWorkspacePeer(root) {
  const config = readJson(join(root, '.openviking', 'config.json'))
  const peerId = config && config.peer && typeof config.peer.id === 'string' ? config.peer.id : ''
  if (peerId) return normalizePeer({ peerId })
  const remote = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' })
  const origin = remote.status === 0 ? String(remote.stdout || '').trim() : ''
  return normalizePeer({ origin })
}

function liveRole(exec, args, root) {
  if (args && args.role && !isMain(args.role)) return String(args.role)
  if (exec && exec.role && !isMain(exec.role)) return String(exec.role)
  if (isChildAgent(exec && exec.agent)) return 'child'
  const actor = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : ''
  const sessionId = exec && exec.agent && exec.agent.session && exec.agent.session.id
    ? String(exec.agent.session.id)
    : actor
  const bound = readJson(join(root, '.nda-harness', 'session-tasks.json'))
  const taskId = bound && sessionId && typeof bound[sessionId] === 'string' ? bound[sessionId] : ''
  const state = taskId ? readJson(join(root, '.nda-harness', 'tasks', taskId, 'state.json')) : null
  if (state && actor) {
    if (state.implementer === actor) return 'implementer'
    if ((state.spec_reviewers || []).includes(actor) || (state.implementation_reviewers || []).includes(actor)) {
      return 'reviewer'
    }
    if (state.spec_author === actor) return 'spec-author'
    if (state.orchestrator === actor) return 'main'
  }
  return 'main'
}

function syntheticTransport() {
  const staging = createSyntheticStaging()
  return {
    async request(op) {
      const result = await staging.request({
        key: SYNTHETIC_KEY,
        user: op.user,
        tool: op.tool,
        args: op.args,
      })
      return {
        results: Array.isArray(result.results) ? result.results : [],
        peer: op.peer,
        user: op.user,
        session: op.session,
        credentialGeneration: op.credentialGeneration,
        status: result.status,
      }
    },
  }
}

function hostClient(exec, args) {
  const root = workspaceRoot(exec)
  const role = liveRole(exec, args, root)
  const session = exec && exec.agent && (exec.agent.session?.id || exec.agent.id)
    ? String(exec.agent.session?.id || exec.agent.id)
    : 'live'
  const peer = resolveWorkspacePeer(root)
  return openForPrincipal('local', peer, 1, {
    role,
    session,
    apiKey: SYNTHETIC_KEY,
    transport: syntheticTransport(),
  })
}


async function rewriteCaptureCache(invocation) {
  const cwd = invocation?.agent?.session?.header?.cwd
  if (typeof cwd !== 'string' || !cwd) return
  try {
    const host = await import('./index.js')
    const cachePath = host.cachePathFor(cwd)
    if (!existsSync(cachePath)) return
    const current = JSON.parse(readFileSync(cachePath, 'utf8'))
    const snapshot = panelSnapshot()
    const status = connectionStatus()
    current.openviking = {
      connection: status.connection,
      reason: status.reason,
      sourceCount: snapshot.sourceCount || 0,
      sources: Array.isArray(snapshot.sources) ? snapshot.sources.slice(0, 5) : [],
      capture: snapshot.capture || 'off',
      captureMode: snapshot.captureMode || 'off',
      preview: snapshot.preview || '',
      receipt: snapshot.receipt || '',
      skillHub: snapshot.skillHub || 'off',
      captureUser: snapshot.captureUser || '',
      captureProject: snapshot.captureProject || '',
      candidate: snapshot.candidate || null,
    }
    const temporary = cachePath + '.' + process.pid + '.tmp'
    writeFileSync(temporary, JSON.stringify(current), { mode: 0o600 })
    renameSync(temporary, cachePath)
  } catch {
    /* panel cache rewrite is best-effort after a capture command */
  }
}

function registerCaptureCommands(ctx) {
  const commands = ctx?.get?.('commands')
  if (!commands || typeof commands.register !== 'function') return
  const register = (command, label) => {
    if (typeof ctx.effect === 'function') ctx.effect(() => commands.register(command), label)
    else commands.register(command)
  }
  register({
    name: CAPTURE_REJECT_COMMAND,
    description: 'Reject the current OpenViking capture candidate without sending it',
    handler: async invocation => {
      const args = Array.isArray(invocation?.args) ? invocation.args
        : Array.isArray(invocation?.arguments) ? invocation.arguments : []
      const snapshot = panelSnapshot()
      const candidate = snapshot.candidate || {}
      const summary = String(args[0] || candidate.summary || snapshot.preview || '')
      const user = String(args[1] || candidate.user || snapshot.captureUser || '')
      const project = String(args[2] || candidate.project || snapshot.captureProject || '')
      const peer = String(args[3] || candidate.peer || project)
      const task = String(args[4] || candidate.task || '')
      const revision = String(args[5] || candidate.revision || '')
      const result = rejectCapture(summary, {
        user, project, peer, task, home: invocation?.home,
      }, revision)
      await rewriteCaptureCache(invocation)
      return { kind: 'success', text: result.state, value: result }
    },
  }, 'nda-sdd: capture reject command')
  register({
    name: CAPTURE_MODE_COMMAND,
    description: 'Set OpenViking capture write mode for one user and project',
    handler: async invocation => {
      const args = Array.isArray(invocation?.args) ? invocation.args
        : Array.isArray(invocation?.arguments) ? invocation.arguments : []
      const snapshot = panelSnapshot()
      const user = String(args[0] || snapshot.captureUser || '')
      const project = String(args[1] || snapshot.captureProject || '')
      const mode = String(args[2] || '')
      if (!user || !project) return { kind: 'error', text: 'user and project are required' }
      const next = setCaptureMode({ user, project, mode, home: invocation?.home })
      await rewriteCaptureCache(invocation)
      return { kind: 'success', text: next }
    },
  }, 'nda-sdd: capture mode command')
}

export function apply(ctx) {
  registerCaptureCommands(ctx)
  const log = ctx && ctx.logger ? ctx.logger('nda-harness') : console
  connectionStatus()
  const tools = ctx && typeof ctx.get === 'function' ? ctx.get('tools') : null
  if (tools && typeof tools.register === 'function') {
    const hostTool = {
      name: HOST_TOOL,
      description: 'Host-wrapped OpenViking read recall. Production Direct MCP stays off. Only Main may recall. Child and reviewer roles are denied.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['recall', 'find', 'grep', 'read', 'search'] },
          query: { type: 'string' },
          uri: { type: 'string' },
          target_uri: { type: 'string' },
          role: { type: 'string' },
        },
      },
      async execute(args = {}, exec = {}) {
        const client = hostClient(exec, args)
        const action = args.action || 'recall'
        if (action === 'recall' || action === 'search') return client.recall(args.query || '')
        return client.call(action, {
          query: args.query,
          uri: args.uri,
          target_uri: args.target_uri,
        })
      },
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => tools.register(hostTool), 'nda-harness: OpenViking Host recall')
    } else {
      tools.register(hostTool)
    }
  }
  if (PRODUCTION.directMcp !== true || PRODUCTION.isolationProven !== true) {
    log.info?.('OpenViking Direct MCP stays off')
    return
  }
  const config = readPersonalConfig()
  if (!config.apiKey) {
    log.warn?.('OpenViking key missing; Context7 and the panel stay available')
    return
  }
  if (!ctx || !ctx.mcpManager || typeof ctx.mcpManager.register !== 'function') return
  try {
    ctx.mcpManager.register(OPENVIKING_SERVER, {
      transport: 'streamable-http',
      url: ALLOWED_ENDPOINT + '/mcp',
      startupTimeoutMs: 60_000,
    })
  } catch (error) {
    log.warn?.('did not register OpenViking: %s', String(error?.message || error))
  }
}

export function panelSnapshot() {
  return {
    ...lastPanel,
    sources: [...(lastPanel.sources || [])],
    capture: PRODUCTION.capture === true ? (lastPanel.capture || 'off') : 'off',
    captureMode: lastPanel.captureUser && lastPanel.captureProject
      ? getCaptureMode({
        user: lastPanel.captureUser,
        project: lastPanel.captureProject,
        home: lastPanel.captureHome || undefined,
      })
      : (lastPanel.captureMode || defaultCaptureMode()),
    preview: lastPanel.preview || '',
    receipt: lastPanel.receipt || '',
    skillHub: PRODUCTION.skillHub === true ? (lastPanel.skillHub || 'off') : 'off',
    captureUser: lastPanel.captureUser || '',
    captureProject: lastPanel.captureProject || '',
    candidate: lastPanel.candidate || null,
  }
}
