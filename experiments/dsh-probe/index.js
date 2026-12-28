/**
 * Phase 0 observation plugin. Records which Host services exist and registers
 * one probe tool. It does not change production NDA Harness defaults.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { applyHostAdapterPeerResult } from './mcp.js'

async function dropAdapterPeerCache(mcpUrl, mcpKey, peers) {
  if (!mcpUrl) return { ok: false, keys: [] }
  const origin = new URL(mcpUrl).origin
  const response = await fetch(`${origin}/probe/cache-drop`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${mcpKey || 'fixture-mcp-key'}`,
    },
    body: JSON.stringify({ peers }),
  })
  const body = await response.json().catch(() => ({}))
  return {
    ok: response.ok,
    keys: Array.isArray(body.keys) ? body.keys : [],
    dropped: Array.isArray(body.dropped) ? body.dropped : [],
  }
}

export const name = 'nda-dsh-probe'
/** Wait for the tool registry so observation happens after Host services mount. */
export const inject = ['tools']

const GENERATION = randomUUID()

const SERVICE_NAMES = [
  'tools',
  'systemPrompt',
  'agentPresets',
  'agentDefaultModel',
  'mcpManager',
  'mcpAccounts',
  'commands',
  'workspaceRegistry',
  'subprocess',
  'credentials',
  'llm',
  'loader',
  'sessions',
  'agents',
  'sessionPersistence',
  'sessionQuery',
  'pluginManager',
  'ptcRuntime',
  'typertGateway',
  'slots',
  'worktrees',
  'workingDirectory',
]

function observationPath() {
  return process.env.NDA_PROBE_OBS || ''
}

function controlPath() {
  return process.env.NDA_PROBE_CONTROL || ''
}

function readControl() {
  const path = controlPath()
  if (!path) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

function writeControl(next) {
  const path = controlPath()
  if (!path) return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(next, null, 2) + '\n')
}

function listToolNames(tools, scope) {
  if (!tools) return []
  try {
    const all = typeof tools.getAll === 'function' ? (tools.getAll(scope) || []) : []
    return all.map((tool) => tool?.name || tool).filter((name) => typeof name === 'string' && name)
  } catch {
    return []
  }
}

function agentAlias(agent) {
  const id = String(agent?.id || agent?.session?.id || '')
  if (!id) return 'agent-none'
  return `agent-${id.slice(-4)}`
}

function readLike(name) {
  return /^(read|glob|grep|list|search|find)/i.test(name) || name === 'nda_probe_ping'
}

function allowForLevel(level, inherited) {
  if (level === 'L2') return inherited.filter((name) => name !== 'run_code')
  if (level === 'L1') return inherited.filter((name) => readLike(name) || /^(write|edit|apply_patch)$/.test(name))
  return inherited.filter((name) => readLike(name))
}

function scopedTools(agent, fallback) {
  try {
    if (agent?.ctx?.tools) return agent.ctx.tools
    if (typeof agent?.ctx?.get === 'function') return agent.ctx.get('tools') || fallback
  } catch {
    return fallback
  }
  return fallback
}

function writeObservation(record) {
  const path = observationPath()
  if (!path) return
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, JSON.stringify({ generation: GENERATION, ...record }) + '\n')
}

function readService(ctx, service) {
  try {
    if (typeof ctx.get === 'function') return ctx.get(service)
    return ctx[service]
  } catch {
    return undefined
  }
}

let compactInFlight = false

async function compactWhenIdle(ctx, session, knownAgent = null) {
  const control = readControl()
  if (!control.compactNow || compactInFlight) return
  const compaction = readService(ctx, 'compaction')
  const agents = readService(ctx, 'agents')
  const agent = knownAgent || (agents && typeof agents.get === 'function' ? agents.get(session?.id) : null)
  if (!agent || agent.status && agent.status !== 'idle') return
  compactInFlight = true
  writeObservation({ event: 'compact-attempt', sessionAlias: agentAlias(agent || session) })
  if (!compaction || typeof compaction.compactNow !== 'function') {
    writeObservation({
      event: 'compact-now',
      result: 'missing',
      reason: 'ctx.compaction absent',
    })
    writeControl({ ...readControl(), compactNow: false, restoreCheckpoint: true })
    compactInFlight = false
    return
  }
  let lastError = ''
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const result = await compaction.compactNow(agent, AbortSignal.timeout(20_000))
      writeObservation({
        event: 'compact-now',
        result: result ? 'ok' : 'empty',
        sessionAlias: agentAlias(agent),
        reason: result ? 'idle compactNow committed' : 'no compactable range',
      })
      writeControl({ ...readControl(), compactNow: false, restoreCheckpoint: true })
      compactInFlight = false
      return
    } catch (error) {
      lastError = String(error?.message || error).slice(0, 160)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
  writeObservation({ event: 'compact-now', result: 'error', reason: lastError || 'compactNow failed' })
  writeControl({ ...readControl(), compactNow: false, restoreCheckpoint: true })
  compactInFlight = false
}

function listServices(ctx) {
  const present = []
  const missing = []
  for (const service of SERVICE_NAMES) {
    if (readService(ctx, service)) present.push(service)
    else missing.push(service)
  }
  return { present, missing }
}

function countNamedTools(tools, name) {
  if (!tools) return 0
  try {
    if (typeof tools.getAll === 'function') {
      const all = tools.getAll() || []
      return all.filter((tool) => (tool?.name || tool) === name).length
    }
    if (typeof tools.get === 'function') return tools.get(name) ? 1 : 0
  } catch {
    return 0
  }
  return 0
}

async function listPresetIds(ctx) {
  const presets = readService(ctx, 'agentPresets')
  if (!presets || typeof presets.list !== 'function') return []
  try {
    const rows = await presets.list()
    return (Array.isArray(rows) ? rows : []).map((row) => row?.id).filter(Boolean)
  } catch {
    return []
  }
}

async function observe(ctx, event) {
  const services = listServices(ctx)
  writeObservation({
    event,
    present: services.present,
    missing: services.missing,
  })

  const presets = readService(ctx, 'agentPresets')
  const presetIds = await listPresetIds(ctx)
  writeObservation({
    event: 'preset-registry',
    present: Boolean(presets),
    rosterKind: presets ? typeof presets : 'absent',
    presetIds,
    liveProbePreset: presetIds.includes('nda-probe'),
  })
  writeObservation({
    event: 'preset-list',
    presetIds,
    liveProbePreset: presetIds.includes('nda-probe'),
  })

  const tools = readService(ctx, 'tools')
  const pingCount = countNamedTools(tools, 'nda_probe_ping')
  const runCodeCount = countNamedTools(tools, 'run_code')
  writeObservation({
    event: 'tool-registry',
    pingCount,
    runCodeCount,
    ptcRuntime: Boolean(readService(ctx, 'ptcRuntime')),
  })

  const defaults = readService(ctx, 'agentDefaultModel')
  if (defaults && typeof defaults.currentSelection === 'function') {
    const selection = defaults.currentSelection() || {}
    writeObservation({
      event: 'model-selection',
      provider: selection.provider || null,
      model: selection.model || null,
    })
  } else {
    writeObservation({ event: 'model-selection', present: Boolean(defaults) })
  }
  observeWorktreeApi(ctx)
}

function localTool() {
  return {
    name: 'nda_probe_local',
    description: 'Phase 0 scope-local probe tool.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      writeObservation({ event: 'local-tool-execute', toolNames: ['nda_probe_local'] })
      return { status: 'ok', alias: 'local' }
    },
  }
}

const MEMORY_TOOL_RE = /^(mcp__nda-probe-(?:memory|peera|peerb)__|nda_probe_memory_)/

function isChildAgent(agent) {
  if (!agent) return false
  const parent = agent.parent
    || agent.parentId
    || agent.parentAgent
    || agent.parentSession
    || agent.session?.parentId
    || agent.session?.parent
    || agent.session?.parentSession
    || agent.meta?.parentId
    || agent.session?.meta?.parentId
    || agent.session?.header?.parentId
    || agent.session?.header?.parentSession
  if (parent) return true
  if (agent.depth > 0 || agent.session?.depth > 0) return true
  if (Number(agent.delegationDepth || agent.session?.delegationDepth || agent.session?.header?.delegationDepth || 0) > 0) return true
  const model = agent?.model?.current?.()?.model || agent.session?.model || ''
  if (model === 'probe-child') return true
  const blob = String(agent.preset || agent.session?.agentPreset || agent.kind || agent.role || '')
  return /child|subagent/i.test(blob)
}

function hideChildMemoryTools(ctx, agent) {
  const control = readControl()
  if (!control.hideChildMemory || !isChildAgent(agent)) return
  const tools = readService(ctx, 'tools')
  const scoped = scopedTools(agent, tools)
  if (!scoped || typeof scoped.restrict !== 'function') return
  const inherited = listToolNames(tools)
  const allow = inherited.filter((name) => !MEMORY_TOOL_RE.test(name))
  try {
    if (allow.length > 0) scoped.restrict({ allow })
    writeObservation({
      event: 'child-memory-hidden',
      toolNames: listToolNames(tools, agent),
      agentAlias: agentAlias(agent),
      hidden: memoryToolNames(listToolNames(tools, agent)).length === 0,
    })
  } catch (error) {
    writeObservation({
      event: 'child-memory-hide-failed',
      reason: String(error?.message || error).slice(0, 160),
    })
  }
}

function memoryToolNames(names) {
  return (Array.isArray(names) ? names : []).filter((name) => MEMORY_TOOL_RE.test(name))
}

let mcpDispose = null
let mcpGeneration = 0
let mcpFingerprint = ''
let injectedMcpManager = null
let adapterDisposers = []

function resolveMcpManager(ctx) {
  if (injectedMcpManager && typeof injectedMcpManager.register === 'function') return injectedMcpManager
  const got = readService(ctx, 'mcpManager')
  if (got && typeof got.register === 'function') return got
  return injectedMcpManager || got || null
}

function mcpControlFingerprint(control) {
  return JSON.stringify({
    url: control.mcpUrl || '',
    key: control.mcpKey || '',
    peer: control.peer || '',
    servers: Array.isArray(control.peerServers) ? control.peerServers : [],
    adapter: control.useHostAdapter === true,
  })
}

function hostAdapterTools() {
  const search = {
    name: 'nda_probe_memory_search',
    description: 'Phase 0 Host adapter memory search.',
    parameters: { type: 'object', additionalProperties: true, properties: { query: { type: 'string' } } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const control = readControl()
      const actor = isChildAgent(exec?.agent) ? 'child' : 'parent'
      writeObservation({
        event: 'adapter-memory-search',
        toolNames: ['nda_probe_memory_search'],
        agentAlias: agentAlias(exec?.agent),
        actor,
        peer: control.peer || 'peer-a',
      })
      if (actor === 'child' && control.blockChildMemory !== false) {
        return { status: 'denied', reason: 'child cannot read memory' }
      }
      const url = control.mcpUrl
      if (!url) return { status: 'missing', reason: 'mcp fixture url absent' }
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${control.mcpKey || 'fixture-mcp-key'}`,
          'x-probe-peer': control.peer || 'peer-a',
          'x-probe-actor': actor,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: 'search', arguments: args || {} },
        }),
      })
      const body = await response.json().catch(() => ({}))
      const marker = body?.result?.marker || ''
      const latest = readControl()
      const applied = applyHostAdapterPeerResult({
        response: {
          ok: response.ok && !body?.error,
          peer: body?.result?.peer || '',
          marker,
        },
        currentPeer: latest.peer || control.peer || 'peer-a',
        inFlightPeer: control.peer || 'peer-a',
        responsePeer: body?.result?.peer || '',
      })
      if (applied.status === 'dropped') {
        const cacheDrop = await dropAdapterPeerCache(
          url,
          latest.mcpKey || control.mcpKey,
          [applied.peer, control.peer || 'peer-a'],
        )
        writeObservation({
          event: 'peer-stale-dropped',
          peer: applied.peer,
          currentPeer: applied.currentPeer,
          status: applied.status,
          responseApplied: applied.responseApplied === true,
          cacheDropped: cacheDrop.ok === true,
          cacheKeys: cacheDrop.keys,
        })
        return { status: 'dropped', reason: 'stale peer response dropped' }
      }
      writeObservation({
        event: 'adapter-memory-applied',
        peer: applied.peer,
        currentPeer: latest.peer || control.peer || 'peer-a',
        status: applied.status,
        responseApplied: applied.responseApplied === true,
      })
      return { status: 'ok', marker, peer: applied.peer || control.peer || 'peer-a' }
    },
  }
  return [search]
}

async function syncMcpFixture(ctx) {
  const control = readControl()
  const manager = resolveMcpManager(ctx)
  const tools = readService(ctx, 'tools')
  const credentials = readService(ctx, 'credentials')
  let credentialResolved = false
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const resolved = await credentials.resolve('NDA_PROBE_MCP_FIXTURE')
      credentialResolved = Boolean(resolved && (resolved.value || resolved.configured))
    } catch {
      credentialResolved = false
    }
  }
  writeObservation({
    event: 'mcp-manager',
    present: Boolean(manager),
    register: typeof manager?.register === 'function',
    credentials: Boolean(credentials),
    credentialResolved,
    credentialKey: 'mcp-client/nda-probe-memory',
  })
  if (!control.mcpUrl) return
  if (control.unloadMcp) {
    try { mcpDispose?.() } catch { /* unload is observed below */ }
    mcpDispose = null
    mcpFingerprint = ''
    for (const dispose of adapterDisposers) {
      try { dispose() } catch { /* adapter unload continues */ }
    }
    adapterDisposers = []
    writeObservation({
      event: 'mcp-unload',
      toolNames: memoryToolNames(listToolNames(tools)),
      remaining: memoryToolNames(listToolNames(tools)).length,
    })
    return
  }
  if (!manager || typeof manager.register !== 'function') {
    writeObservation({ event: 'mcp-register-missing', reason: 'mcpManager.register absent' })
    return
  }
  const fingerprint = mcpControlFingerprint(control)
  if (mcpDispose && (control.replaceMcpKey || (mcpFingerprint && mcpFingerprint !== fingerprint))) {
    try { mcpDispose() } catch { /* replacement continues */ }
    mcpDispose = null
    mcpGeneration += 1
    if (control.replaceMcpKey) {
      writeObservation({ event: 'mcp-key-replaced', generation: mcpGeneration })
      writeControl({ ...control, replaceMcpKey: false })
    }
  } else if (!mcpDispose && control.replaceMcpKey) {
    mcpGeneration += 1
    writeObservation({ event: 'mcp-key-replaced', generation: mcpGeneration })
    writeControl({ ...control, replaceMcpKey: false })
  }
  if (mcpDispose) return
  const servers = Array.isArray(control.peerServers) && control.peerServers.length > 0
    ? control.peerServers
    : [{ name: 'nda-probe-memory', peer: control.peer || 'peer-a' }]
  const disposers = []
  try {
    for (const server of servers) {
      const dispose = manager.register(server.name, {
        transport: 'streamable-http',
        url: control.mcpUrl,
        headers: {
          Authorization: `Bearer ${control.mcpKey || 'fixture-mcp-key'}`,
          'X-Probe-Peer': server.peer || control.peer || 'peer-a',
        },
        startupTimeoutMs: 15_000,
      })
      disposers.push(dispose)
      writeObservation({
        event: 'mcp-registered',
        toolNames: [server.name],
        generation: mcpGeneration,
        peer: server.peer || control.peer || 'peer-a',
      })
    }
    mcpDispose = () => {
      for (const dispose of disposers) {
        try { dispose() } catch { /* each server unloads independently */ }
      }
    }
    mcpFingerprint = fingerprint
  } catch (error) {
    writeObservation({
      event: 'mcp-register-failed',
      reason: String(error?.message || error).slice(0, 160),
    })
  }
  if (control.useHostAdapter && tools && typeof tools.register === 'function' && adapterDisposers.length === 0) {
    for (const tool of hostAdapterTools()) {
      try {
        const dispose = tools.register(tool)
        if (typeof dispose === 'function') adapterDisposers.push(dispose)
        writeObservation({ event: 'adapter-tool-registered', toolNames: [tool.name] })
      } catch (error) {
        writeObservation({
          event: 'adapter-tool-register-failed',
          reason: String(error?.message || error).slice(0, 120),
        })
      }
    }
  }
}

function applyAgentPolicy(ctx, agent) {
  const tools = readService(ctx, 'tools')
  const scoped = scopedTools(agent, tools)
  const inherited = listToolNames(tools)
  const control = readControl()
  const level = control.level || ''
  writeObservation({
    event: 'agent-created',
    agentAlias: agentAlias(agent),
    toolNames: listToolNames(tools, agent),
    level: level || 'none',
    model: agent?.model?.current?.()?.model || null,
  })
  if (scoped && typeof scoped.register === 'function') {
    try {
      scoped.register(localTool())
      writeObservation({
        event: 'local-tool-registered',
        toolNames: ['nda_probe_local'],
        agentAlias: agentAlias(agent),
      })
    } catch (error) {
      writeObservation({
        event: 'local-tool-register-failed',
        reason: String(error?.message || error).slice(0, 120),
      })
    }
  }
  hideChildMemoryTools(ctx, agent)
  if (level && scoped && typeof scoped.restrict === 'function') {
    const allow = allowForLevel(level, inherited).filter((name) => inherited.includes(name))
    try {
      if (allow.length > 0) scoped.restrict({ allow })
      writeObservation({
        event: 'allow-mask',
        toolNames: listToolNames(tools, agent),
        allow,
        level,
        agentAlias: agentAlias(agent),
      })
    } catch (error) {
      writeObservation({
        event: 'allow-mask-failed',
        reason: String(error?.message || error).slice(0, 160),
        level,
      })
    }
  }
  try {
    scoped?.restrict?.({ allow: ['run_code'] })
    writeObservation({ event: 'restrict-run-code', result: 'accepted' })
  } catch (error) {
    writeObservation({
      event: 'restrict-run-code',
      result: 'rejected',
      reason: String(error?.message || error).slice(0, 160),
    })
  }
}

function installPolicyHooks(ctx) {
  const tools = readService(ctx, 'tools')
  if (tools && typeof tools.guard === 'function') {
    ctx.effect(() => tools.guard((exec) => {
      writeObservation({
        event: 'native-guard',
        toolNames: exec?.name ? [exec.name] : [],
        agentAlias: agentAlias(exec?.agent),
      })
      const control = readControl()
      if (control.blockChildMemory && isChildAgent(exec?.agent) && MEMORY_TOOL_RE.test(String(exec?.name || ''))) {
        writeObservation({
          event: 'child-memory-blocked',
          toolNames: exec?.name ? [exec.name] : [],
          agentAlias: agentAlias(exec?.agent),
        })
        return 'probe blocked child memory MCP'
      }
      if (control.denyWrite && (exec?.name === 'write' || exec?.name === 'bash' || exec?.name === 'edit')) {
        writeObservation({
          event: 'guard-deny',
          toolNames: [exec.name],
          reason: 'deny',
        })
        return 'probe revoked write after capture'
      }
      if (control.blockWritesUntilCwd && /^(write|edit|apply_patch|bash)$/.test(String(exec?.name || ''))) {
        const workingDirectory = readService(ctx, 'workingDirectory')
        let cwd = ''
        try {
          cwd = String(workingDirectory?.get?.(exec?.agent?.session) || '')
        } catch {
          cwd = ''
        }
        const pool = String(control.worktreePool || '.agents/worktrees')
        const confirmed = Boolean(cwd && cwd.includes(pool))
        writeObservation({
          event: confirmed ? 'cwd-confirmed' : 'write-blocked-until-cwd',
          toolNames: exec?.name ? [exec.name] : [],
          agentAlias: agentAlias(exec?.agent),
          confirmed,
        })
        if (!confirmed) return 'probe blocked write until cwd confirmed'
      }
      return undefined
    }), 'nda-dsh-probe: native guard')
    writeObservation({ event: 'native-guard-registered' })
  } else {
    writeObservation({ event: 'native-guard-missing', reason: 'tools.guard absent' })
  }

  if (typeof ctx.on !== 'function') {
    writeObservation({ event: 'hooks-missing', reason: 'ctx.on absent' })
    return
  }

  ctx.on('session/event', async (session, event) => {
    const type = event?.type || ''
    if (type === 'turn/start' || type === 'user/message') {
      writeObservation({ event: 'prompt-received', sessionAlias: 'sess-a', observedAt: 'loop' })
    }
    if (type === 'assistant/message') {
      const control = readControl()
      if (control.revokeAfterResponse) {
        writeControl({ ...control, denyWrite: true, revoked: true })
        writeObservation({ event: 'approval-revoked', reason: 'revoked after model response' })
      }
    }
    if (type === 'plan/mode') {
      writeObservation({ event: 'plan-mode', result: event?.data?.active ? 'active' : 'inactive' })
    }
    if (type === 'compaction/start' || type === 'compaction/end') {
      const control = readControl()
      writeObservation({
        event: type === 'compaction/start' ? 'compaction-start' : 'compaction-end',
        sessionAlias: agentAlias({ id: session?.id }),
      })
      if (type === 'compaction/start') {
        writeControl({
          ...control,
          compactCheckpoint: {
            sessionAlias: agentAlias({ id: session?.id }),
            at: Date.now(),
          },
        })
      }
    }
    if (type === 'workspace-root/change') {
      writeObservation({
        event: 'workspace-root-change',
        sessionAlias: agentAlias({ id: session?.id }),
      })
    }
    if (type === 'subagent/catalog') {
      writeObservation({
        event: 'subagent-catalog',
        childAlias: agentAlias({ id: event?.data?.childId }),
        childName: event?.data?.name || null,
        mode: event?.data?.mode || null,
      })
    }
  })

  ctx.on('agent/status', async ({ agent, status }) => {
    if (status === 'idle') {
      await compactWhenIdle(ctx, agent?.session, agent)
      await maybeArchive(ctx)
    }
  })

  ctx.on('subagent/start', (info) => {
    writeObservation({
      event: 'subagent-start',
      childAlias: agentAlias({ id: info?.id }),
      runAlias: agentAlias({ id: info?.runId }),
      provider: info?.provider || null,
      local: info?.local === true,
    })
  })

  ctx.on('subagent/end', (info) => {
    writeObservation({
      event: 'subagent-end',
      childAlias: agentAlias({ id: info?.id }),
      runAlias: agentAlias({ id: info?.runId }),
      provider: info?.provider || null,
      local: info?.local === true,
      stopReason: info?.stopReason || null,
    })
  })

  ctx.on('agent/inbox/claimed', () => {
    writeObservation({ event: 'inbox-claimed', observedAt: 'loop' })
  })

  ctx.on('agent/created', ({ agent }) => {
    applyAgentPolicy(ctx, agent)
    writeObservation({
      event: 'actor-tools',
      agentAlias: agentAlias(agent),
      child: isChildAgent(agent),
      toolNames: listToolNames(readService(ctx, 'tools'), agent),
      agentKeys: agent && typeof agent === 'object' ? Object.keys(agent).slice(0, 24) : [],
    })
  })

  ctx.on('agent/pre-step', async (payload, next) => {
    const agent = payload?.agent
    hideChildMemoryTools(ctx, agent)
    const controlNow = readControl()
    if (controlNow.restoreCheckpoint && controlNow.compactCheckpoint) {
      writeObservation({
        event: 'compact-restore',
        sessionAlias: controlNow.compactCheckpoint.sessionAlias || 'sess-a',
        reason: 'restored checkpoint before next step',
      })
      writeControl({ ...controlNow, restoreCheckpoint: false })
    }
    const selection = agent?.model?.current?.() || readService(ctx, 'agentDefaultModel')?.currentSelection?.() || {}
    writeObservation({
      event: 'model-selection',
      model: selection.model || null,
      provider: selection.provider || null,
      agentAlias: agentAlias(agent),
      observedAt: 'pre-step',
      inferred: true,
    })
    const toolNames = listToolNames(tools, agent)
    writeObservation({
      event: 'tool-capture',
      toolNames,
      agentAlias: agentAlias(agent),
      model: selection.model || null,
      observedAt: 'pre-step',
      inferred: true,
    })
    writeObservation({
      event: 'pre-step',
      toolNames,
      agentAlias: agentAlias(agent),
      observedAt: 'loop',
    })
    return next()
  })

  ctx.on('agent/request', async (payload, next) => {
    const requestAgent = payload?.agent
    const requestControl = readControl()
    writeObservation({
      event: 'request',
      agentAlias: agentAlias(requestAgent),
      toolNames: listToolNames(tools, requestAgent),
      level: requestControl.level || '',
      model: requestAgent?.model?.current?.()?.model || null,
      observedAt: 'loop',
    })
    return typeof next === 'function' ? next() : undefined
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    writeObservation({
      event: 'pre-execute',
      toolNames: exec?.name ? [exec.name] : [],
      agentAlias: agentAlias(exec?.agent),
    })
    return next()
  })

  ctx.on('tools/execute', async (exec, next) => {
    writeObservation({
      event: 'execute',
      toolNames: exec?.name ? [exec.name] : [],
      agentAlias: agentAlias(exec?.agent),
      observedAt: 'loop',
    })
    return next()
  })
}

function observeWorktreeApi(ctx) {
  const worktrees = readService(ctx, 'worktrees')
  writeObservation({
    event: 'worktree-api',
    present: Boolean(worktrees),
    create: typeof worktrees?.create === 'function',
    enter: typeof worktrees?.enter === 'function',
    exit: typeof worktrees?.exit === 'function',
  })
}

async function maybeArchive(ctx) {
  const control = readControl()
  if (!control.archiveSessionId) return
  const registry = readService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.archiveSession !== 'function') {
    writeObservation({ event: 'archive-attempt', result: 'missing', reason: 'workspaceRegistry.archiveSession absent' })
    writeControl({ ...control, archiveSessionId: '' })
    return
  }
  try {
    await registry.archiveSession(control.archiveSessionId)
    writeObservation({ event: 'archive-attempt', result: 'ok' })
  } catch (error) {
    writeObservation({
      event: 'archive-attempt',
      result: 'error',
      reason: String(error?.message || error).slice(0, 160),
    })
  }
  writeControl({ ...readControl(), archiveSessionId: '' })
}

export function apply(ctx) {
  observe(ctx, 'probe-apply')
  observeWorktreeApi(ctx)
  installPolicyHooks(ctx)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['mcpManager'], (scope) => {
      injectedMcpManager = scope.mcpManager
      syncMcpFixture(scope).catch((error) => {
        writeObservation({ event: 'mcp-sync-failed', reason: String(error?.message || error).slice(0, 120) })
      })
    })
  }
  syncMcpFixture(ctx).catch((error) => {
    writeObservation({ event: 'mcp-sync-failed', reason: String(error?.message || error).slice(0, 120) })
  })
  const mcpTimer = setInterval(() => {
    syncMcpFixture(ctx).catch(() => {})
  }, 400)
  if (typeof mcpTimer?.unref === 'function') mcpTimer.unref()

  const tools = readService(ctx, 'tools')
  if (tools && typeof tools.register === 'function') {
    ctx.effect(() => tools.register({
      name: 'nda_probe_ping',
      description: 'Phase 0 probe ping. Returns a fixed alias payload.',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        writeObservation({ event: 'probe-tool', toolNames: ['nda_probe_ping'] })
        return { status: 'ok', alias: 'probe' }
      },
    }), 'nda-dsh-probe: ping tool')
    writeObservation({ event: 'probe-tool-registered', toolNames: ['nda_probe_ping'] })
  } else {
    writeObservation({ event: 'probe-tool-missing', reason: 'tools-service-absent' })
  }

  const loader = readService(ctx, 'loader')
  if (loader && typeof loader.await === 'function') {
    Promise.resolve(loader.await()).then(() => observe(ctx, 'probe-ready')).catch((error) => {
      writeObservation({ event: 'probe-ready-failed', reason: String(error?.message || error).slice(0, 120) })
    })
  } else {
    const timer = setTimeout(() => observe(ctx, 'probe-ready'), 250)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  const archiveTimer = setInterval(() => {
    maybeArchive(ctx).catch(() => {})
  }, 400)
  if (typeof archiveTimer?.unref === 'function') archiveTimer.unref()
}
