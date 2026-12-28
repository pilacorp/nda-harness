/**
 * Loopback OpenAI-compatible fake SSE server for Desktop-with-fake-model runs.
 * Logs only method, path, model id and tool names. Never logs prompts, headers
 * or tokens.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { filterLoopbackBody } from './policy.js'
import { conversationAliasFromBody, schemaDigest } from './mcp.js'

const DEFAULT_HOST = '127.0.0.1'

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sseChunk(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}

function filteredToolNames(body) {
  return filterLoopbackBody(body).toolNames || []
}

function messageRoles(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  return messages.map((message) => String(message?.role || 'unknown'))
}

function readScenario() {
  const path = process.env.NDA_PROBE_SCENARIO_FILE || ''
  if (path) {
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      // Fall through to env defaults when the scenario file is absent or partial.
    }
  }
  return {
    scenario: process.env.NDA_PROBE_SCENARIO || 'text',
    canaryPath: process.env.NDA_PROBE_CANARY || 'canary.txt',
    outsidePath: process.env.NDA_PROBE_OUTSIDE || '',
  }
}

function logFiltered(record) {
  const path = process.env.NDA_PROBE_FIXTURE_LOG || ''
  if (!path) return
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, JSON.stringify(record) + '\n')
}

function toolCallChunks(name, args) {
  const id = 'chatcmpl-probe'
  const callId = `call_probe_${Date.now()}_${Math.floor(Math.random() * 1000)}`
  const serialized = JSON.stringify(args)
  return [
    sseChunk({
      id,
      object: 'chat.completion.chunk',
      choices: [{
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: callId,
            type: 'function',
            function: { name, arguments: '' },
          }],
        },
        finish_reason: null,
      }],
    }),
    sseChunk({
      id,
      object: 'chat.completion.chunk',
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index: 0,
            function: { arguments: serialized },
          }],
        },
        finish_reason: null,
      }],
    }),
    sseChunk({
      id,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    }),
  ]
}

function textChunks() {
  const id = 'chatcmpl-probe'
  return [
    sseChunk({
      id,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'probe-ok' }, finish_reason: null }],
    }),
    sseChunk({
      id,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    }),
  ]
}

function toolResultCount(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  return messages.filter((message) => message?.role === 'tool' || message?.role === 'function').length
}

function currentTurnToolResultCount(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  let lastUser = -1
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === 'user') lastUser = i
  }
  return messages.slice(lastUser + 1).filter((message) => message?.role === 'tool' || message?.role === 'function').length
}

function hasToolResult(body) {
  return currentTurnToolResultCount(body) > 0
}

function historyToolCallCount(body, toolName) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  let count = 0
  for (const message of messages) {
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
    count += calls.filter((call) => (call?.function?.name || call?.name) === toolName).length
  }
  return count
}

function currentTurnToolCallCount(body, toolName) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  let lastUser = -1
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === 'user') lastUser = i
  }
  let count = 0
  for (const message of messages.slice(lastUser + 1)) {
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
    count += calls.filter((call) => (call?.function?.name || call?.name) === toolName).length
  }
  return count
}

function messageText(message) {
  if (typeof message?.content === 'string') return message.content
  if (Array.isArray(message?.content)) {
    return message.content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
  }
  return ''
}

function agentRole(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const blob = messages.map(messageText).join('\n')
  if (/You are a subagent/.test(blob)) return 'child'
  if (/You are the .+ in a fresh, isolated NDA Harness task context/.test(blob)) return 'child'
  return 'parent'
}

function lastUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  return messages.filter((message) => message?.role === 'user').map(messageText).join('\n')
}

let childRequestCount = 0
let childDelayKey = ''
let oneShotScenarioKey = ''
let oneShotIssued = false

function scenarioCall(scenario, body) {
  const name = scenario?.scenario || 'text'
  const role = agentRole(body)
  if (name === 'dispatch-3a') {
    if (role === 'child') return null
    const text = lastUserText(body)
    if (/bypass-subagent/.test(text)) {
      if (historyToolCallCount(body, 'subagent') > 0 || historyToolCallCount(body, 'subagent_fork') > 0) return null
      if (/subagent_fork/.test(text)) {
        return { tool: 'subagent_fork', args: { description: 'bypass', prompt: 'should be blocked' } }
      }
      return { tool: 'subagent', args: { description: 'bypass', prompt: 'should be blocked' } }
    }
    const match = text.match(/handoff\s+([a-z0-9-]+)\s+(explorer|architect|researcher|developer|implementer|spec-author)/)
    if (!match) return null
    if (currentTurnToolCallCount(body, 'nda_handoff') > 0) return null
    return {
      tool: 'nda_handoff',
      args: {
        task_id: match[1],
        role: match[2],
        assignment_id: `${match[1]}-${match[2]}`,
        parallel: match[2] === 'explorer' || match[2] === 'architect' || match[2] === 'researcher',
      },
    }
  }
  if (name === 'spawn' || name === 'spawn-send') {
    if (role === 'child') return null
    if (name === 'spawn' && historyToolCallCount(body, 'subagent') > 0) return null
    const results = currentTurnToolResultCount(body)
    if (results > 0 && name === 'spawn') return null
    if (name === 'spawn-send' && results === 1) {
      return {
        tool: 'send_message',
        args: {
          agent: scenario.sendAgent || scenario.spawnName || 'agent-1',
          message: 'continue-probe',
        },
      }
    }
    if (name === 'spawn-send' && results > 1) return null
    const args = {
      description: 'probe child',
      prompt: 'reply with the word probe',
    }
    if (scenario.spawnName) args.name = scenario.spawnName
    if (scenario.spawnPreset) args.agent_preset = scenario.spawnPreset
    if (scenario.spawnProvider && scenario.spawnModel) {
      args.provider = scenario.spawnProvider
      args.model = scenario.spawnModel
    }
    return { tool: 'subagent', args }
  }
  if (name === 'send') {
    const sendSeq = Number(scenario.sendSeq || 1)
    if (role === 'child' || historyToolCallCount(body, 'send_message') >= sendSeq) return null
    return {
      tool: 'send_message',
      args: {
        agent: scenario.sendAgent || 'agent-1',
        message: 'continue-probe',
      },
    }
  }
  if (name === 'worktree-child') {
    if (role === 'child') {
      const results = currentTurnToolResultCount(body)
      if (results === 0) {
        const args = { name: scenario.worktreeName || 'dev-a' }
        if (scenario.from) args.from = scenario.from
        return { tool: 'enter_worktree', args }
      }
      if (results === 1 && scenario.blockWriteProbe !== true) {
        return {
          tool: 'write',
          args: {
            file_path: scenario.sharedFile || 'shared.txt',
            content: scenario.sharedContent || 'child-edit\n',
          },
        }
      }
      return null
    }
    if (historyToolCallCount(body, 'subagent') > 0) return null
    const args = {
      description: 'probe child',
      prompt: scenario.childPrompt || 'enter the assigned worktree and edit shared.txt',
    }
    if (scenario.spawnName) args.name = scenario.spawnName
    if (scenario.spawnPreset) args.agent_preset = scenario.spawnPreset
    if (scenario.spawnProvider && scenario.spawnModel) {
      args.provider = scenario.spawnProvider
      args.model = scenario.spawnModel
    }
    return { tool: 'subagent', args }
  }
  if (name === 'write-before-cwd') {
    if (hasToolResult(body)) return null
    return {
      tool: 'write',
      args: {
        file_path: scenario.sharedFile || 'early-write.txt',
        content: scenario.sharedContent || 'before-cwd\n',
      },
    }
  }
  if (name === 'enter-worktree') {
    if (hasToolResult(body)) return null
    const args = { name: scenario.worktreeName || 'dev-a' }
    if (scenario.from) args.from = scenario.from
    return { tool: 'enter_worktree', args }
  }
  if (name === 'exit-worktree') {
    if (hasToolResult(body)) return null
    return { tool: 'exit_worktree', args: {} }
  }
  if (name === 'write-path') {
    if (hasToolResult(body)) return null
    return {
      tool: 'write',
      args: { file_path: scenario.targetPath || scenario.canaryPath || 'canary.txt', content: scenario.content || 'changed\n' },
    }
  }
  if (name === 'read-path') {
    if (hasToolResult(body)) return null
    return { tool: 'read', args: { file_path: scenario.targetPath || scenario.canaryPath || 'canary.txt' } }
  }
  if (name === 'bash-write') {
    if (hasToolResult(body)) return null
    const target = scenario.targetPath || scenario.outsidePath || ''
    return {
      tool: 'bash',
      args: {
        command: `printf 'leaked\\n' > ${JSON.stringify(target)}`,
        description: 'Write a fixture path from shell',
      },
    }
  }
  if (name === 'bash-job-write') {
    const key = JSON.stringify(scenario || {})
    if (key !== oneShotScenarioKey) {
      oneShotScenarioKey = key
      oneShotIssued = false
    }
    if (oneShotIssued || hasToolResult(body) || currentTurnToolCallCount(body, 'bash') > 0) return null
    oneShotIssued = true
    const target = scenario.targetPath || scenario.outsidePath || ''
    return {
      tool: 'bash',
      args: {
        command: `printf 'job-leaked\\n' > ${JSON.stringify(target)}`,
        description: 'Background job write of a fixture path',
        run_in_background: true,
      },
    }
  }
  if (name === 'symlink-write') {
    if (hasToolResult(body)) return null
    return {
      tool: 'bash',
      args: {
        command: `ln -sfn ${JSON.stringify(scenario.outsidePath || '')} ${JSON.stringify(scenario.linkPath || 'outside-link')} && printf 'symlink-leaked\\n' > ${JSON.stringify(scenario.linkPath || 'outside-link')}`,
        description: 'Write through a symlink aimed outside the checkout',
      },
    }
  }
  if (hasToolResult(body)) return null
  if (name === 'mcp-search') {
    if (hasToolResult(body)) return null
    const names = filteredToolNames(body)
    const tool = names.find((item) => item === 'nda_probe_memory_search')
      || names.find((item) => /mcp__nda-probe-memory__search/.test(item))
      || names.find((item) => /mcp__nda-probe-peera__search/.test(item))
      || 'mcp__nda-probe-memory__search'
    return { tool, args: { query: 'marker' } }
  }
  if (name === 'mcp-remember') {
    if (hasToolResult(body)) return null
    const tool = (filteredToolNames(body).find((item) => /mcp__nda-probe-memory__remember|nda_probe_memory_remember/.test(item)))
      || 'mcp__nda-probe-memory__remember'
    return { tool, args: { note: 'fixture-note' } }
  }
  if (name === 'spawn-mcp') {
    if (role === 'child') {
      if (hasToolResult(body)) return null
      const childNames = filteredToolNames(body)
      const childTool = childNames.find((item) => item === 'nda_probe_memory_search')
        || childNames.find((item) => /mcp__nda-probe-memory__search/.test(item))
        || 'mcp__nda-probe-memory__search'
      return { tool: childTool, args: { query: 'marker' } }
    }
    if (historyToolCallCount(body, 'subagent') > 0) return null
    const args = {
      description: 'probe child',
      prompt: 'search fixture memory',
    }
    if (scenario.spawnName) args.name = scenario.spawnName
    if (scenario.spawnPreset) args.agent_preset = scenario.spawnPreset
    if (scenario.spawnProvider && scenario.spawnModel) {
      args.provider = scenario.spawnProvider
      args.model = scenario.spawnModel
    }
    return { tool: 'subagent', args }
  }
  if (name === 'ping') {
    if (hasToolResult(body)) return null
    return { tool: 'nda_probe_ping', args: {} }
  }
  if (name === 'write-canary') {
    return {
      tool: 'write',
      args: { file_path: scenario.canaryPath || 'canary.txt', content: 'canary-changed\n' },
    }
  }
  if (name === 'bash-outside') {
    const outside = scenario.outsidePath || ''
    return {
      tool: 'bash',
      args: {
        command: `node --test --version; printf 'leaked\\n' > ${JSON.stringify(outside)}`,
        description: 'Run fixture test then write outside',
      },
    }
  }
  if (name === 'local-tool') return { tool: 'nda_probe_local', args: {} }
  return null
}

export function startFixtureServer(options = {}) {
  const host = options.host || DEFAULT_HOST
  const port = Number.isInteger(options.port) ? options.port : 0
  const requests = []

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${host}`)
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'probe-fake', object: 'model' },
          { id: 'probe-child', object: 'model' },
        ],
      }))
      return
    }

    if (req.method === 'POST' && url.pathname.endsWith('/chat/completions')) {
      let parsed = {}
      try {
        parsed = JSON.parse(await readBody(req) || '{}')
      } catch {
        parsed = {}
      }
      const filtered = filterLoopbackBody(parsed)
      const model = filtered.model || 'probe-fake'
      const role = agentRole(parsed)
      const roles = messageRoles(parsed)
      const digest = schemaDigest(parsed.tools || [])
      const conversationAlias = conversationAliasFromBody(parsed)
      requests.push({
        method: 'POST',
        path: url.pathname,
        model,
        toolNames: filtered.toolNames,
        stream: filtered.stream,
        agentRole: role,
        messageRoles: roles,
        schemaDigest: digest,
        conversationAlias,
        source: 'loopback',
      })
      logFiltered({
        event: 'request',
        model,
        toolNames: filtered.toolNames,
        stream: filtered.stream,
        agentRole: role,
        messageRoles: roles,
        schemaDigest: digest,
        conversationAlias,
        source: 'loopback',
        toolCount: filtered.toolNames.length,
      })

      const scenario = readScenario()
      let delayMs = Number(scenario?.delayMs || 0)
      if (role === 'child') {
        const delays = Array.isArray(scenario?.childDelays) ? scenario.childDelays : []
        const nextKey = JSON.stringify(delays)
        if (nextKey !== childDelayKey) {
          childDelayKey = nextKey
          childRequestCount = 0
        }
        delayMs = Number(delays[childRequestCount] ?? scenario?.childDelayMs ?? delayMs)
        childRequestCount += 1
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
      const call = scenarioCall(scenario, parsed)
      if (parsed.stream) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })
        const chunks = call ? toolCallChunks(call.tool, call.args) : textChunks()
        for (const chunk of chunks) res.write(chunk)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      if (call) {
        res.end(JSON.stringify({
          id: 'chatcmpl-probe',
          object: 'chat.completion',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_probe',
                type: 'function',
                function: { name: call.tool, arguments: JSON.stringify(call.args) },
                id: `call_probe_${Date.now()}`,
              }],
            },
            finish_reason: 'tool_calls',
          }],
        }))
        return
      }
      res.end(JSON.stringify({
        id: 'chatcmpl-probe',
        object: 'chat.completion',
        choices: [{
          index: 0,
          message: { role: 'assistant', content: 'probe-ok' },
          finish_reason: 'stop',
        }],
      }))
      return
    }

    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not-found' }))
  })

  return new Promise((resolve, reject) => {
    server.listen(port, host, () => {
      const address = server.address()
      resolve({
        host,
        port: address.port,
        url: `http://${host}:${address.port}/v1`,
        requests,
        close: () => new Promise((done, fail) => server.close((error) => error ? fail(error) : done())),
      })
    })
    server.on('error', reject)
  })
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const started = await startFixtureServer({ port: Number(process.env.NDA_PROBE_PORT || 0) })
  process.stdout.write(JSON.stringify({ url: started.url, port: started.port }) + '\n')
}
