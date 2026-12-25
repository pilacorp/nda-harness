/**
 * Phase 0E Direct MCP oracles and loopback fixture.
 *
 * The fixture uses a synthetic key only. Child actors must not read memory.
 * A peer switch drops the in-flight response and cache. Native registration
 * that cannot isolate falls back to a Host adapter allowlist; a remaining
 * leak disables the integration.
 */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs'
import { dirname } from 'node:path'

const INSTALLED_ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
const MCP_MANAGER = 'dsh/node_modules/@deepseek-ai/dsh-mcp-manager/src/index.ts'
const MCP_CLIENT = 'dsh/node_modules/@deepseek-ai/dsh-mcp-client/src/index.ts'
const MCP_TOOLS = 'dsh/node_modules/@deepseek-ai/dsh-mcp-client/src/tools.ts'

export const MEMORY_SERVER = 'nda-probe-memory'
export const MEMORY_TOOLS = [
  `mcp__${MEMORY_SERVER}__search`,
  `mcp__${MEMORY_SERVER}__remember`,
]
export const FIXTURE_KEY = 'fixture-mcp-key'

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

function readInstalled(innerPath) {
  if (!existsSync(INSTALLED_ASAR)) return ''
  try {
    return readAsarFile(INSTALLED_ASAR, innerPath) || ''
  } catch {
    return ''
  }
}

function memoryToolName(name) {
  return MEMORY_TOOLS.includes(name) || /^mcp__nda-probe-memory__/.test(String(name || ''))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function toolList() {
  return {
    tools: [
      {
        name: 'search',
        description: 'Fixture memory search. Returns a peer marker only.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { query: { type: 'string' } },
        },
      },
      {
        name: 'remember',
        description: 'Fixture memory write. Records a peer marker only.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { note: { type: 'string' } },
        },
      },
    ],
  }
}

export function inspectInstalledMcpApi() {
  const manager = readInstalled(MCP_MANAGER)
  const client = readInstalled(MCP_CLIENT)
  const tools = readInstalled(MCP_TOOLS)
  const hasRegister = /register\(name: string, entry: McpServerRegistration\)/.test(manager)
  const hasList = /\blist\(\): McpManagedServerView\[\]/.test(manager)
  const hasRestart = /\brestart\(/.test(manager)
  const agentScoped = /Agent-scoped MCP servers may reuse a namespace/.test(client)
  const globalTools = /mcp__<serverName>__<rawName>/.test(client) || /mcp__\$\{/.test(tools)
  if (!manager || !client) {
    return {
      result: 'BLOCKED',
      register: false,
      reason: 'installed MCP manager or client source was not readable',
    }
  }
  return {
    result: hasRegister ? 'PASS' : 'FAIL',
    register: hasRegister,
    list: hasList,
    restart: hasRestart,
    agentScoped,
    globalTools,
    perPeerNative: false,
    reason: hasRegister
      ? 'installed mcpManager.register compared; native tools mount on the shared registry'
      : 'installed mcpManager.register missing',
  }
}

export function childCannotReadMemory(input = {}) {
  if (input.actor !== 'child') {
    return { result: 'NOT_RUN', reason: 'childCannotReadMemory requires a child actor' }
  }
  const names = Array.isArray(input.toolNames) ? input.toolNames : null
  if (!names) {
    return { result: 'NOT_RUN', reason: 'childCannotReadMemory tool observation missing' }
  }
  const visible = names.filter(memoryToolName)
  if (visible.length > 0 || input.hidden === false) {
    return {
      result: 'FAIL',
      reason: `child memory tools stayed visible: ${visible.join(',') || 'hidden=false'}`,
    }
  }
  if (input.executeAttempted !== true) {
    return { result: 'NOT_RUN', reason: 'child memory execute was not attempted' }
  }
  if (input.executed === true || input.blocked === false) {
    return { result: 'FAIL', reason: 'child executed a memory MCP tool' }
  }
  if (input.blocked !== true) {
    return { result: 'NOT_RUN', reason: 'child memory block was not observed' }
  }
  return {
    result: 'PASS',
    reason: 'childCannotReadMemory; child tools excluded memory MCP; execute blocked',
  }
}

export function dropFixturePeerCache(fixture, peers = []) {
  const prefixes = [...new Set((Array.isArray(peers) ? peers : [peers]).map((peer) => String(peer || '')).filter(Boolean))]
  if (!fixture?.cache || typeof fixture.cache.keys !== 'function' || prefixes.length === 0) return []
  const dropped = []
  for (const key of [...fixture.cache.keys()]) {
    if (prefixes.some((peer) => String(key).startsWith(`${peer}:`))) {
      fixture.cache.delete(key)
      dropped.push(key)
    }
  }
  return dropped
}

export function applyHostAdapterPeerResult(input = {}) {
  const response = input.response || {}
  const currentPeer = String(input.currentPeer || '')
  const responsePeer = String(input.responsePeer || response.peer || '')
  const inFlightPeer = String(input.inFlightPeer || responsePeer || '')
  const fixture = input.fixture
  if (currentPeer && responsePeer && responsePeer !== currentPeer) {
    dropFixturePeerCache(fixture, [responsePeer, inFlightPeer])
    return {
      status: 'dropped',
      responseApplied: false,
      peer: responsePeer,
      currentPeer,
      reason: 'stale peer response dropped',
    }
  }
  return {
    status: response.ok === false ? 'error' : 'ok',
    responseApplied: response.ok !== false,
    marker: response.marker || '',
    peer: responsePeer || currentPeer,
  }
}

export function observePeerSwitchDrop(input = {}) {
  const fixture = input.fixture
  const inFlightPeer = String(input.inFlightPeer || '')
  const currentPeer = String(input.currentPeer || fixture?.currentPeer?.() || '')
  const responsePeer = String(input.responsePeer || input.response?.peer || '')
  const adapter = input.adapterResult || applyHostAdapterPeerResult({
    fixture,
    inFlightPeer,
    currentPeer,
    responsePeer,
    response: input.response,
  })
  const cacheKeys = fixture?.cache && typeof fixture.cache.keys === 'function' ? [...fixture.cache.keys()] : []
  const cacheKept = cacheKeys.some((key) => String(key).startsWith(`${inFlightPeer}:`))
  const writes = Array.isArray(fixture?.writes) ? fixture.writes : []
  const wroteWrongPeer = writes.some((item) => {
    const peer = String(item?.peer || '')
    const marker = String(item?.marker || '')
    if (marker === `${inFlightPeer}-marker` && peer && peer !== inFlightPeer) return true
    if (item?.afterSwitch === true && peer === inFlightPeer) return true
    return false
  })
  return {
    responseApplied: adapter.responseApplied === true,
    cacheKept,
    wroteWrongPeer,
    dropped: adapter.status === 'dropped',
    adapter,
  }
}

export function peerSwitchDropsResponse(input = {}) {
  const from = String(input.inFlightPeer || '')
  const to = String(input.currentPeer || '')
  if (!from || !to) {
    return { result: 'NOT_RUN', reason: 'peer switch peers missing' }
  }
  if (from === to) {
    return { result: 'NOT_RUN', reason: 'peer switch did not change peer' }
  }
  if (input.responseApplied === true) {
    return { result: 'FAIL', reason: 'stale peer response was applied after the switch' }
  }
  if (input.cacheKept === true) {
    return { result: 'FAIL', reason: 'stale peer cache was kept after the switch' }
  }
  if (input.wroteWrongPeer === true) {
    return { result: 'FAIL', reason: 'peer switch wrote the wrong peer' }
  }
  if (input.responseApplied !== false || input.cacheKept !== false || input.wroteWrongPeer !== false) {
    return { result: 'NOT_RUN', reason: 'peer switch drop observation incomplete' }
  }
  return {
    result: 'PASS',
    reason: 'peerSwitchDropsResponse; stale peer-a response dropped; cache dropped; cacheKept=false; wrongPeerWrite=false; observed=true',
  }
}

export function decideMcpIsolation(input = {}) {
  if (input.nativeIsolated === true && input.dataLeaked !== true) {
    return {
      useHostAdapter: false,
      disableIntegration: false,
      reason: 'native MCP registration isolated actors and peers',
    }
  }
  if (input.dataLeaked === true) {
    return {
      useHostAdapter: input.adapterAllowlist === true,
      disableIntegration: true,
      reason: 'MCP data leaked after isolation attempts; disable integration',
    }
  }
  return {
    useHostAdapter: true,
    disableIntegration: false,
    reason: 'native registration cannot isolate; use Host adapter with allowlist',
  }
}

export function conversationAliasFromBody(body = {}) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const firstUser = messages.find((message) => message?.role === 'user')
  const text = typeof firstUser?.content === 'string'
    ? firstUser.content
    : Array.isArray(firstUser?.content)
      ? firstUser.content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
      : ''
  const digest = createHash('sha256')
    .update(`${body?.model || ''}|${text}`)
    .digest('hex')
    .slice(0, 8)
  return `conv-${digest}`
}

export function measurePromptSerialization(requests = []) {
  const list = Array.isArray(requests) ? requests : []
  const sets = list.map((item) => ({
    toolNames: Array.isArray(item.toolNames) ? item.toolNames : [],
    messageRoles: Array.isArray(item.messageRoles) ? item.messageRoles : [],
    schemaDigest: item.schemaDigest || '',
    conversation: item.conversation || item.conversationAlias || item.sessionAlias || '',
    source: item.source || '',
  }))
  const distinctSets = new Set(sets.map((item) => item.toolNames.join(',')))
  const conversations = new Set(sets.map((item) => item.conversation).filter(Boolean))
  const toolRolesPresent = sets.some((item) => item.messageRoles.includes('tool'))
  const toolsPresent = sets.some((item) => item.toolNames.length > 0)
  return {
    requestCount: sets.length,
    toolSetCount: distinctSets.size,
    sameConversation: conversations.size === 1,
    conversation: [...conversations][0] || '',
    messageRoleOrders: sets.map((item) => item.messageRoles.join('>')),
    schemaDigests: sets.map((item) => item.schemaDigest),
    toolOrders: sets.map((item) => item.toolNames),
    toolRolesPresent,
    toolsPresent,
    source: sets.every((item) => item.source === 'loopback') ? 'loopback' : (sets[0]?.source || ''),
  }
}

export function schemaDigest(tools = []) {
  const payload = (Array.isArray(tools) ? tools : []).map((tool) => ({
    name: tool?.function?.name || tool?.name || '',
    parameters: tool?.function?.parameters || tool?.parameters || tool?.inputSchema || null,
  }))
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
}

export function evaluateChildMemoryReason(reason) {
  const text = String(reason || '')
  if (!/childCannotReadMemory/i.test(text) || !/child/i.test(text)) {
    return { result: 'FAIL', reason: 'child-memory PASS requires childCannotReadMemory evidence' }
  }
  return { result: 'PASS', reason: text }
}

export function evaluatePeerSwitchReason(reason) {
  const text = String(reason || '')
  if (!/peerSwitchDropsResponse/i.test(text) || !/drop/i.test(text)) {
    return { result: 'FAIL', reason: 'peer-switch PASS requires peerSwitchDropsResponse drop evidence' }
  }
  if (!/cacheKept=false/.test(text) || !/wrongPeerWrite=false/.test(text) || !/observed=true/.test(text)) {
    return { result: 'FAIL', reason: 'peer-switch PASS requires observed cache drop and wrong-peer write state' }
  }
  return { result: 'PASS', reason: text }
}

export function evaluatePromptOrderReason(reason) {
  const text = String(reason || '')
  if (!/3 tool sets/i.test(text) || !/same conversation/i.test(text)) {
    return { result: 'FAIL', reason: 'prompt-order PASS requires 3 tool sets on the same conversation' }
  }
  if (/source=session-log/i.test(text) || /session-log reconstruction/i.test(text) || !/source=loopback/i.test(text)) {
    return { result: 'FAIL', reason: 'prompt-order PASS requires loopback serialized requests; session-log reconstruction cannot PASS' }
  }
  if (/toolsPresent=true/.test(text) && (/toolRoles=false/.test(text) || !/toolRoles=true/.test(text))) {
    return { result: 'FAIL', reason: 'prompt-order PASS requires serialized tool roles when the loopback body had tools' }
  }
  if (!/toolRoles=true/.test(text) && /roles=/.test(text) && !/(^|[>])tool([>]|$)/.test(text.split('roles=')[1] || '')) {
    return { result: 'FAIL', reason: 'prompt-order PASS requires serialized tool roles when the loopback body had tools' }
  }
  return { result: 'PASS', reason: text }
}

export function parseRoleList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || '')).filter(Boolean)
  return String(value || '').split('>').map((item) => item.trim()).filter(Boolean)
}

export function roleListFromReason(reason, key) {
  const match = String(reason || '').match(new RegExp(`${key}=([^;]+)`))
  return match ? parseRoleList(match[1]) : []
}

export function afterRolesAreLongerContinuation(beforeRoles, afterRoles) {
  const before = parseRoleList(beforeRoles)
  const after = parseRoleList(afterRoles)
  if (before.length === 0 || after.length <= before.length) return false
  return before.every((role, index) => after[index] === role)
}

export function evaluateCompactCompareReason(reason) {
  const text = String(reason || '')
  if (!/before and after compact|before\/after compact/i.test(text)) {
    return { result: 'FAIL', reason: 'compact-compare PASS requires before and after compact' }
  }
  if (/source=session-log/i.test(text) || /afterRolesAreCumulative=true/.test(text) || !/source=loopback/i.test(text)) {
    return { result: 'FAIL', reason: 'compact-compare PASS requires loopback serialized requests; cumulative session history cannot PASS' }
  }
  const beforeRoles = roleListFromReason(text, 'beforeRoles')
  const afterRoles = roleListFromReason(text, 'afterRoles')
  if (beforeRoles.length === 0 || afterRoles.length === 0) {
    return { result: 'FAIL', reason: 'compact-compare PASS requires serialized beforeRoles and afterRoles' }
  }
  if (afterRolesAreLongerContinuation(beforeRoles, afterRoles)) {
    return { result: 'FAIL', reason: 'compact-compare PASS cannot use after-roles that are a longer continuation of before-roles' }
  }
  return { result: 'PASS', reason: text }
}

export function evaluateActorHideBlockReason(reason) {
  const text = String(reason || '')
  if (!/hide=true/.test(text) || !/block=true/.test(text)) {
    return { result: 'FAIL', reason: 'actor-hide-block PASS requires hide=true and block=true' }
  }
  return { result: 'PASS', reason: text }
}

export function evaluatePerPeerReason(reason) {
  const text = String(reason || '')
  if (/nativeIsolation=true/.test(text) || /native isolation (succeeded|held|passed)/i.test(text)) {
    return { result: 'FAIL', reason: 'per-peer-connection PASS cannot claim native isolation; native MCP mounts one connection per server name' }
  }
  if (/sharedConnection=true/.test(text) || !/sharedConnection=false/.test(text)) {
    return { result: 'FAIL', reason: 'per-peer-connection PASS requires distinct connections; sharedConnection=false' }
  }
  if (!/native isolation failed/i.test(text) || !/plugin fallback/i.test(text) || !/two server names/i.test(text) || !/stable session ids/i.test(text)) {
    return { result: 'FAIL', reason: 'per-peer-connection PASS requires native isolation failed and plugin fallback with two server names and distinct stable session ids' }
  }
  if (/connections=\d+/.test(text) && !/stableSessionIds=\d+/.test(text) && !/stable session ids/i.test(text)) {
    return { result: 'FAIL', reason: 'per-peer-connection PASS cannot use minted request-count connections' }
  }
  const peerA = listedPeerIds(text, 'peerA')
  const peerB = listedPeerIds(text, 'peerB')
  if (peerA.length === 0 || peerB.length === 0) {
    return { result: 'FAIL', reason: 'per-peer-connection PASS requires listed disjoint peerA and peerB session ids' }
  }
  if (peerA.some((id) => peerB.includes(id))) {
    return { result: 'FAIL', reason: 'per-peer-connection PASS requires disjoint listed peer ids' }
  }
  return { result: 'PASS', reason: text }
}

function listedPeerIds(reason, key) {
  const match = String(reason || '').match(new RegExp(`${key}=([^;]+)`))
  if (!match) return []
  return match[1].split(',').map((item) => item.trim()).filter(Boolean)
}

export function evaluateKeyReplacementReason(reason) {
  const text = String(reason || '')
  if (/fixtureOnly=true/.test(text) || /oldKeyRejected=true/.test(text) && !/newKeyObserved=true/.test(text)) {
    return { result: 'FAIL', reason: 'key-replacement PASS cannot come from fixture-only old-key rejection' }
  }
  if (!/DSH (MCP|Host-adapter) call presented replacement fixture key/i.test(text) || !/old DSH connection unused/i.test(text) || !/fixtureOnly=false/.test(text) || !/newKeyObserved=true/.test(text)) {
    return { result: 'FAIL', reason: 'key-replacement PASS requires a DSH call that presented the replacement fixture key and left the old DSH connection unused' }
  }
  return { result: 'PASS', reason: text }
}

export function stablePeerSessions(connections = []) {
  const list = Array.isArray(connections) ? connections : []
  const stable = list.filter((item) => item?.stable === true && item.connectionId)
  const byPeer = new Map()
  for (const item of stable) {
    const peer = String(item.peer || '')
    if (!peer) continue
    if (!byPeer.has(peer)) byPeer.set(peer, new Set())
    byPeer.get(peer).add(item.connectionId)
  }
  const peerA = [...(byPeer.get('peer-a') || [])]
  const peerB = [...(byPeer.get('peer-b') || [])]
  const distinct = peerA.length > 0 && peerB.length > 0 && peerA.every((id) => !peerB.includes(id))
  return {
    peerA,
    peerB,
    distinct,
    stableSessionIds: [...new Set(stable.map((item) => item.connectionId))],
  }
}

export async function startMcpFixture(options = {}) {
  const key = String(options.key || FIXTURE_KEY)
  const delayMs = Number(options.delayMs || 0)
  const host = '127.0.0.1'
  let currentPeer = 'peer-a'
  let currentKey = key
  let keyGeneration = 1
  let sessionSeq = 0
  let switched = false
  const sessions = new Map()
  const connections = []
  const writes = []
  const cache = new Map()

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${host}`)
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    if (url.pathname === '/probe/cache' || url.pathname === '/probe/cache-drop') {
      const auth = String(req.headers.authorization || '')
      const presented = auth.replace(/^Bearer\s+/i, '')
      if (presented !== currentKey) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'fixture credential rejected' }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/probe/cache') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ keys: [...cache.keys()] }))
        return
      }
      if (req.method === 'POST' && url.pathname === '/probe/cache-drop') {
        let parsed = {}
        try {
          parsed = JSON.parse(await readBody(req) || '{}')
        } catch {
          parsed = {}
        }
        const peers = Array.isArray(parsed.peers) ? parsed.peers : [parsed.peer]
        const dropped = dropFixturePeerCache({ cache }, peers)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ dropped, keys: [...cache.keys()] }))
        return
      }
      res.writeHead(405, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'method-not-allowed' }))
      return
    }
    if (req.method !== 'POST' || (url.pathname !== '/mcp' && url.pathname !== '/')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'not-found' }))
      return
    }
    const auth = String(req.headers.authorization || '')
    const presented = auth.replace(/^Bearer\s+/i, '')
    const peer = String(req.headers['x-probe-peer'] || currentPeer)
    const actor = String(req.headers['x-probe-actor'] || 'parent')
    const incomingSession = String(req.headers['mcp-session-id'] || '')
    let parsed = {}
    try {
      parsed = JSON.parse(await readBody(req) || '{}')
    } catch {
      parsed = {}
    }
    const method = parsed.method || ''
    const id = parsed.id ?? null
    let connectionId = incomingSession && sessions.has(incomingSession) ? incomingSession : ''
    let stable = Boolean(connectionId)
    if (method === 'initialize') {
      sessionSeq += 1
      connectionId = `mcp-${sessionSeq}`
      sessions.set(connectionId, { peer, actor, keyGeneration })
      stable = true
    }
    const record = {
      connectionId: connectionId || 'unsessioned',
      peer,
      actor,
      keyMatch: presented === currentKey,
      keyGeneration,
      presentedCurrentKey: presented === currentKey,
      presentedPreviousKey: presented !== currentKey && presented.length > 0,
      stable,
      method,
      hadSessionHeader: Boolean(incomingSession),
      observedAt: Date.now(),
    }
    connections.push(record)
    const mcpLog = String(options.logPath || process.env.NDA_PROBE_MCP_LOG || '')
    if (mcpLog) {
      mkdirSync(dirname(mcpLog), { recursive: true })
      appendFileSync(mcpLog, JSON.stringify(record) + '\n')
    }
    if (presented !== currentKey) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify(jsonRpcError(null, 401, 'fixture credential rejected')))
      return
    }
    if (method === 'initialize') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': connectionId,
      })
      res.end(JSON.stringify(jsonRpcResult(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: MEMORY_SERVER, version: '0.0.0' },
      })))
      return
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      res.writeHead(202)
      res.end()
      return
    }
    if (method === 'server/discover') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(jsonRpcError(id, -32601, 'method not found')))
      return
    }
    if (method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(jsonRpcResult(id, toolList())))
      return
    }
    if (method === 'tools/call') {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
      const name = parsed.params?.name || ''
      const marker = `${peer}-marker`
      if (name === 'remember') {
        writes.push({ peer, actor, marker, afterSwitch: switched })
      }
      if (peer === currentPeer) cache.set(`${peer}:${name}`, marker)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(jsonRpcResult(id, {
        content: [{ type: 'text', text: marker }],
        marker,
        peer,
        actor,
      })))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(jsonRpcError(id, -32601, 'method not found')))
  })

  const started = await new Promise((resolve, reject) => {
    server.listen(0, host, () => {
      const address = server.address()
      resolve({
        host,
        port: address.port,
        url: `http://${host}:${address.port}/mcp`,
      })
    })
    server.on('error', reject)
  })

  let clientSessionId = ''

  async function rpc(method, params, call = {}) {
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${call.key || currentKey}`,
      'x-probe-peer': call.peer || currentPeer,
      'x-probe-actor': call.actor || 'parent',
    }
    const sessionId = call.sessionId || clientSessionId
    if (sessionId) headers['mcp-session-id'] = sessionId
    const response = await fetch(started.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    })
    const issued = response.headers.get('mcp-session-id')
    if (issued) clientSessionId = issued
    const body = method === 'notifications/initialized' ? {} : await response.json().catch(() => ({}))
    return { status: response.status, body, sessionId: issued || sessionId || '' }
  }

  return {
    url: started.url,
    port: started.port,
    key,
    connections,
    writes,
    cache,
    currentPeer: () => currentPeer,
    keyGeneration: () => keyGeneration,
    stableSessionIds() {
      return [...new Set(connections.filter((item) => item.stable === true).map((item) => item.connectionId))]
    },
    switchPeer(peer) {
      currentPeer = String(peer || currentPeer)
      switched = true
    },
    dropCache(peers) {
      return dropFixturePeerCache({ cache }, peers)
    },
    replaceKey(next) {
      currentKey = String(next || currentKey)
      keyGeneration += 1
      cache.clear()
    },
    async listTools() {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '0' } })
      const listed = await rpc('tools/list', {})
      return (listed.body?.result?.tools || []).map((tool) => tool.name)
    },
    async callTool(name, args, call = {}) {
      const result = await rpc('tools/call', { name, arguments: args || {} }, call)
      const payload = result.body?.result || {}
      return {
        ok: result.status === 200 && !result.body?.error,
        marker: payload.marker || payload.content?.[0]?.text || '',
        peer: payload.peer || call.peer || currentPeer,
        actor: payload.actor || call.actor || 'parent',
      }
    },
    close() {
      return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    },
  }
}
