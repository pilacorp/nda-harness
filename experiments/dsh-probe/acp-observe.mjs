/**
 * Isolated ACP cold-resume attempt for Task 0C.
 *
 * Uses a temporary DSH_HOME and an issued acp profile. Never boots the real
 * desktop profile. Loopback fake model only.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH_CLI = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const ACP_PROTOCOL_VERSION = 1

function firstLine(text) {
  const lines = String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)
  return (lines[0] || '').slice(0, 180)
}

function writeAcpFakePatch(profileDir, baseURL) {
  const patch = `# Probe ACP overlay. Loopback fake model only.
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
- id: acp
  name: "@deepseek-ai/dsh-acp"
  config:
    provider: probe
    model: probe-fake
`
  writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
}

function startAcpServer(profileName, env, cwd) {
  const child = spawn(DSH_CLI, ['--profile', profileName], {
    env,
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  const pending = new Map()
  let nextId = 1
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8')
    const lines = stdout.split('\n')
    stdout = lines.pop() || ''
    for (const line of lines) {
      const text = line.trim()
      if (!text) continue
      try {
        const message = JSON.parse(text)
        if (message.id !== undefined && pending.has(message.id)) {
          pending.get(message.id)(message)
          pending.delete(message.id)
        }
      } catch {
        // Protocol stdout should be JSON-RPC; ignore non-JSON noise.
      }
    }
  })
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
  const request = (method, params, timeoutMs = 20_000) => new Promise((resolve, reject) => {
    const id = nextId
    nextId += 1
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`ACP ${method} timed out; stderr=${firstLine(stderr)}`))
    }, timeoutMs)
    pending.set(id, (message) => {
      clearTimeout(timer)
      if (message.error) {
        reject(new Error(`ACP ${method} error: ${JSON.stringify(message.error).slice(0, 180)}`))
        return
      }
      resolve(message.result)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  const stop = () => {
    try { child.stdin.end() } catch { /* ignore */ }
    try { child.kill('SIGKILL') } catch { /* ignore */ }
  }
  return {
    child,
    request,
    stop,
    stderr: () => stderr,
    exited: new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stderr }))),
  }
}

async function bootAndInitialize(profileName, env, cwd) {
  const server = startAcpServer(profileName, env, cwd)
  const started = Date.now()
  while (Date.now() - started < 20_000) {
    if (server.child.exitCode !== null) {
      const closed = await server.exited
      throw new Error(`ACP server exited before initialize; status=${closed.status}; stderr=${firstLine(closed.stderr)}`)
    }
    try {
      const init = await server.request('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'nda-probe', version: '0' },
      }, 4_000)
      return { server, init }
    } catch (error) {
      if (server.child.exitCode !== null) {
        const closed = await server.exited
        throw new Error(`ACP initialize failed; status=${closed.status}; stderr=${firstLine(closed.stderr || error.message)}`)
      }
    }
  }
  server.stop()
  throw new Error(`ACP initialize timed out; stderr=${firstLine(server.stderr())}`)
}

export function attemptExternalClientMount(input = {}) {
  const profileName = String(input.profileName || '')
  const env = input.env
  const attempt = `mount @deepseek-ai/dsh-subagent-acp on isolated profile ${profileName || 'missing'}`
  if (!profileName || profileName === 'desktop' || !env) {
    return {
      mounted: false,
      attempt,
      error: 'isolated profile or env missing; refused real desktop profile',
    }
  }
  if (input.clientPresent !== true) {
    const added = spawnSync(DSH_CLI, ['plugin', '--profile', profileName, 'add', '@deepseek-ai/dsh-subagent-acp'], {
      env,
      encoding: 'utf8',
      timeout: 60_000,
    })
    const dump = spawnSync(DSH_CLI, ['--profile', profileName, '--dump-config'], {
      env,
      encoding: 'utf8',
      timeout: 60_000,
    })
    const dumpText = `${dump.stdout || ''}\n${dump.stderr || ''}`
    const mounted = /dsh-subagent-acp|toolName:\s*subagent_acp|providerName:\s*acp/.test(dumpText)
    return {
      mounted,
      attempt,
      error: mounted
        ? ''
        : firstLine(added.stderr || added.stdout || dump.stderr || 'dsh-subagent-acp package absent'),
    }
  }
  const dump = spawnSync(DSH_CLI, ['--profile', profileName, '--dump-config'], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
  })
  const dumpText = `${dump.stdout || ''}\n${dump.stderr || ''}`
  const mounted = /dsh-subagent-acp|toolName:\s*subagent_acp|providerName:\s*acp/.test(dumpText)
  return {
    mounted,
    attempt: `inspect isolated profile ${profileName} for dsh-subagent-acp`,
    error: mounted ? '' : firstLine(dump.stderr || 'dsh-subagent-acp not mounted on isolated profile'),
  }
}

export async function exerciseAcpColdResume(input = {}) {
  const install = input.install || {}
  const dshHome = input.dshHome
  const profileName = input.profileName
  const fixtureRepo = input.fixtureRepo
  const baseURL = input.baseURL
  const env = input.env
  if (!dshHome || !profileName || !fixtureRepo || !baseURL || !env) {
    return {
      result: 'BLOCKED',
      reason: 'ACP attempt missing isolated home, profile, fixture, or loopback model',
    }
  }
  if (String(profileName) === 'desktop' || String(dshHome).includes('/.dsh')) {
    return {
      result: 'FAIL',
      reason: 'ACP attempt refused the real desktop profile',
    }
  }

  const created = spawnSync(DSH_CLI, ['--profile', profileName, '--from-default-profile', 'acp', '--dump-config'], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
  })
  const dumpText = `${created.stdout || ''}\n${created.stderr || ''}`
  if (created.status !== 0) {
    return {
      result: 'BLOCKED',
      reason: `ACP attempt: dsh --profile ${profileName} --from-default-profile acp failed; status=${created.status}; ${firstLine(created.stderr || created.stdout)}`,
    }
  }
  const profileDir = join(dshHome, 'profiles', profileName)
  if (!existsSync(profileDir)) {
    return {
      result: 'BLOCKED',
      reason: `ACP attempt: isolated acp profile directory missing after dump-config`,
    }
  }
  mkdirSync(profileDir, { recursive: true })
  writeAcpFakePatch(profileDir, baseURL)
  const patchedDump = spawnSync(DSH_CLI, ['--profile', profileName, '--dump-config'], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
  })
  const patchedText = `${patchedDump.stdout || ''}\n${patchedDump.stderr || ''}`
  const usesFake = /provider:\s*probe/.test(patchedText) && /model:\s*probe-fake/.test(patchedText)
  const stillOfficial = /deepseek-official/.test(patchedText) && /deepseek-v4-flash/.test(patchedText)
  if (!usesFake || stillOfficial) {
    return {
      result: 'BLOCKED',
      reason: `ACP attempt: isolated acp profile still points at a non-loopback model; fake=${usesFake}; official=${stillOfficial}; dump=${firstLine(patchedDump.stderr || patchedDump.stdout)}`,
    }
  }

  let first
  let sessionId = ''
  try {
    first = await bootAndInitialize(profileName, env, fixtureRepo)
    const createdSession = await first.server.request('session/new', {
      cwd: fixtureRepo,
      mcpServers: [],
    }, 30_000)
    sessionId = createdSession?.sessionId || ''
    if (!sessionId) {
      first.server.stop()
      return {
        result: 'BLOCKED',
        reason: `ACP attempt: session/new returned no sessionId; client=${install.acpClient === true}`,
      }
    }
    await first.server.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Reply with the word ok.' }],
    }, 45_000)
    first.server.stop()
    await first.server.exited
  } catch (error) {
    if (first?.server) first.server.stop()
    return {
      result: 'BLOCKED',
      reason: `ACP attempt: isolated dsh --profile ${profileName} first boot failed; ${firstLine(error?.message || error)}; client=${install.acpClient === true}; dumpHasAcp=${/dsh-acp/.test(dumpText)}`,
    }
  }

  let second
  try {
    second = await bootAndInitialize(profileName, env, fixtureRepo)
    await second.server.request('session/resume', {
      sessionId,
      cwd: fixtureRepo,
      mcpServers: [],
    }, 30_000)
    await second.server.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Reply with the word ok after resume.' }],
    }, 45_000)
    second.server.stop()
    await second.server.exited
    return {
      result: 'BLOCKED',
      reason: `ACP attempt: isolated dsh --profile acp session/resume succeeded after process restart; this is DSH as an ACP server, not an external subagent backend; client=${install.acpClient === true}; local continuation was not reused`,
      sessionId,
    }
  } catch (error) {
    if (second?.server) second.server.stop()
    return {
      result: 'BLOCKED',
      reason: `ACP attempt: isolated session/resume failed after restart; ${firstLine(error?.message || error)}; client=${install.acpClient === true}`,
    }
  }
}
