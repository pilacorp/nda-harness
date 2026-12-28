/**
 * Read fake-model session identity fields from an isolated DSH home.
 * Returns aliases and preset/model ids only. Prompt text is ignored.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

function canonicalize(value) {
  try {
    return realpathSync(value)
  } catch {
    return String(value || '')
  }
}

function walk(dir, acc = []) {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return acc
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, acc)
    else acc.push(path)
  }
  return acc
}

function decodeLog(path) {
  const raw = readFileSync(path)
  if (path.endsWith('.zstd')) return zstdDecompressSync(raw).toString('utf8')
  return raw.toString('utf8')
}

function snapshotFromFile(path) {
  const lines = decodeLog(path).split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
  const header = lines.find((event) => event.type === 'session') || {}
  const selected = [...lines].reverse().find((event) => event.type === 'agent-preset/selected')
  const request = [...lines].reverse().find((event) => event.type === 'request/header')
  const context = [...lines].reverse().find((event) => event.type === 'request/context')
  const projectDir = path.split('/').reverse().find((part) => part.startsWith('--') && part.endsWith('--')) || ''
  const planEvents = lines.filter((event) => event.type === 'plan/mode')
  let turnOpen = false
  let queuedBehindInFlight = false
  for (const event of lines) {
    if (event.type === 'turn/start') turnOpen = true
    if (event.type === 'turn/end') turnOpen = false
    const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted.length : 0
    if (turnOpen && event.type === 'agent/inbox/spliced' && event.data?.target === 'next-turn' && inserted > 0) {
      queuedBehindInFlight = true
    }
  }
  const catalog = lines.filter((event) => event.type === 'subagent/catalog').map((event) => ({
    childId: event.data?.childId || null,
    name: event.data?.name || null,
    mode: event.data?.mode || null,
  }))
  const descriptor = lines.find((event) => event.type === 'subagent/descriptor') || null
  const firstRequest = lines.find((event) => event.type === 'request/header' || event.type === 'request/context')
  const lastToolError = [...lines].reverse().find((event) => event.type === 'tool/result' && event.data?.error)
  const sendCalls = lines.filter((event) => event.type === 'tool/call' && (event.data?.name === 'send_message' || event.data?.toolName === 'send_message')).length
  const spawnCalls = lines.filter((event) => event.type === 'tool/call' && (event.data?.name === 'subagent' || event.data?.toolName === 'subagent')).length
  const rootChange = [...lines].reverse().find((event) => event.type === 'workspace-root/change')
  const enterCalls = lines.filter((event) => event.type === 'tool/call' && (event.data?.name === 'enter_worktree' || event.data?.toolName === 'enter_worktree')).length
  const exitCalls = lines.filter((event) => event.type === 'tool/call' && (event.data?.name === 'exit_worktree' || event.data?.toolName === 'exit_worktree')).length
  const createdWorktree = [...lines].reverse().find((event) => event.type === 'plugin:worktree/created' || event.type === 'plugin:worktree/entered')
  return {
    sessionAlias: 'sess-a',
    id: header.id || null,
    preset: selected?.data?.agentPreset || header.agentPreset || null,
    provider: request?.data?.header?.config?.provider || context?.data?.provider || null,
    model: request?.data?.header?.config?.model || context?.data?.model || null,
    firstProvider: firstRequest?.data?.header?.config?.provider || firstRequest?.data?.provider || null,
    firstModel: firstRequest?.data?.header?.config?.model || firstRequest?.data?.model || null,
    cwd: rootChange?.data?.cwd || header.cwd || header.workingDirectory || header.data?.cwd || null,
    originCwd: header.cwd || header.workingDirectory || header.data?.cwd || null,
    worktreePath: createdWorktree?.data?.path || null,
    worktreeBranch: createdWorktree?.data?.branch || null,
    worktreeRoot: createdWorktree?.data?.repositoryRoot || null,
    enterCalls,
    exitCalls,
    projectDir,
    turns: lines.filter((event) => event.type === 'turn/start').length,
    planMode: planEvents.some((event) => event.data?.active === true),
    cancelled: lines.some((event) => /cancel|abort|interrupt/i.test(String(event.type || ''))),
    queuedBehindInFlight,
    catalog,
    childIds: catalog.map((entry) => entry.childId).filter(Boolean),
    isChild: Boolean(descriptor),
    childProvider: descriptor?.data?.provider || null,
    childModel: descriptor?.data?.agentModel || null,
    compactionStarts: lines.filter((event) => event.type === 'compaction/start').length,
    compactionEnds: lines.filter((event) => event.type === 'compaction/end').length,
    lastToolErrorCode: lastToolError?.data?.error?.code || null,
    sendCalls,
    spawnCalls,
    toolCalls: lines.filter((event) => event.type === 'tool/call').map((event) => event.data?.name || event.data?.toolName).filter(Boolean),
    memoryMarkerRead: lines.some((event) => event.type === 'tool/result' && /peer-[ab]-marker/.test(JSON.stringify(event.data || {}))),
    mtimeMs: statSync(path).mtimeMs,
  }
}

function toolNamesFromHeader(header) {
  const tools = Array.isArray(header?.tools) ? header.tools : []
  return tools.map((tool) => {
    if (typeof tool === 'string') return tool
    return tool?.name || tool?.function?.name || ''
  }).filter(Boolean)
}

function schemaDigestFromHeader(header) {
  const tools = Array.isArray(header?.tools) ? header.tools : []
  const payload = tools.map((tool) => ({
    name: typeof tool === 'string' ? tool : (tool?.function?.name || tool?.name || ''),
    parameters: typeof tool === 'string' ? null : (tool?.function?.parameters || tool?.parameters || tool?.inputSchema || null),
  }))
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
}

function messageRolesFromEvents(lines) {
  const roles = []
  for (const event of lines) {
    if (event.type === 'system/message') roles.push('system')
    else if (event.type === 'developer/message') roles.push('developer')
    else if (event.type === 'user/message') roles.push('user')
    else if (event.type === 'assistant/message') roles.push('assistant')
  }
  return roles
}

export function readSessionRequests(dshHome) {
  const root = join(dshHome, 'sessions')
  const files = walk(root).filter((path) => path.endsWith('session.v4.jsonl.zstd') || path.endsWith('session.v4.jsonl'))
  const requests = []
  for (const path of files) {
    const lines = decodeLog(path).split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
    const header = lines.find((event) => event.type === 'session') || {}
    const descriptor = lines.find((event) => event.type === 'subagent/descriptor') || null
    const roles = messageRolesFromEvents(lines)
    for (const event of lines) {
      if (event.type !== 'request/header') continue
      const requestHeader = event.data?.header || {}
      requests.push({
        event: 'request',
        sessionId: header.id || null,
        agentRole: descriptor ? 'child' : 'parent',
        toolNames: toolNamesFromHeader(requestHeader),
        messageRoles: roles,
        schemaDigest: schemaDigestFromHeader(requestHeader),
        mtimeMs: statSync(path).mtimeMs,
      })
    }
  }
  return requests.sort((a, b) => a.mtimeMs - b.mtimeMs)
}

export function readSessionSnapshots(dshHome) {
  const root = join(dshHome, 'sessions')
  const files = walk(root).filter((path) => path.endsWith('session.v4.jsonl.zstd') || path.endsWith('session.v4.jsonl'))
  return files.map(snapshotFromFile).sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export function readLatestSessionSnapshot(dshHome) {
  return readSessionSnapshots(dshHome)[0] || null
}

export function readWorkspaceSessionSnapshot(dshHome, workspacePath) {
  const matches = readSessionSnapshots(dshHome).filter((snapshot) => sessionUsesWorkspace(snapshot, workspacePath))
  return matches.find((snapshot) => snapshot.turns && snapshot.preset)
    || matches.find((snapshot) => snapshot.turns)
    || matches[0]
    || null
}

export function encodeProjectKey(cwd) {
  const text = String(cwd || '')
  if (!text) return ''
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

export function sessionUsesWorkspace(snapshot, workspacePath) {
  if (!snapshot || !workspacePath) return false
  const needle = canonicalize(workspacePath)
  const cwd = snapshot.cwd ? canonicalize(snapshot.cwd) : ''
  if (cwd && (cwd === needle || cwd.startsWith(`${needle}/`))) return true
  const keys = new Set([encodeProjectKey(workspacePath), encodeProjectKey(needle)])
  return keys.has(String(snapshot.projectDir || ''))
}

export function readSessionSnapshotById(dshHome, sessionId) {
  if (!sessionId) return null
  return readSessionSnapshots(dshHome).find((snapshot) => snapshot.id === sessionId) || null
}
