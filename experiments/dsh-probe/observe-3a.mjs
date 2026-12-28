/**
 * Task 3A Desktop schedule: two parallel read-only tasks and one sequential
 * Developer. Isolated issued profile only. Does not rewrite the 0C GUI FAIL.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertIssuedProfile,
  issueTemporaryProfile,
  snapshotRealDesktopProfile,
} from './run.mjs'
import { readSessionSnapshots } from './session-log.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolvePath(HERE, '../..')
const RELEASE_BUNDLE = join(REPO_ROOT, 'plugin/dsh')
const DSH_CLI = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const REAL_DESKTOP_PROFILE = join(homedir(), '.dsh', 'profiles', 'desktop')
const TRACE_PATH = join(HERE, 'traces', '0C-3A.jsonl')

function hashTree(dir) {
  if (!existsSync(dir)) return { hash: null, files: 0 }
  const files = []
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name)
      const st = statSync(path)
      if (st.isDirectory()) walk(path)
      else files.push(path)
    }
  }
  walk(dir)
  const hash = createHash('sha256')
  for (const path of files) {
    hash.update(path.slice(dir.length))
    hash.update(readFileSync(path))
  }
  return { hash: hash.digest('hex'), files: files.length }
}

function isolatedEnv(dshHome, extra = {}) {
  const env = {
    ...process.env,
    DSH_HOME: dshHome,
    HOME: process.env.HOME,
    ...extra,
  }
  delete env.OMNIROUTE_API_KEY
  delete env.OPENAI_API_KEY
  delete env.DEEPSEEK_API_KEY
  env.PROBE_FAKE_API_KEY = 'probe-fake-key'
  return env
}

function runDsh(args, env, options = {}) {
  return spawnSync(DSH_CLI, args, {
    encoding: 'utf8',
    env,
    cwd: options.cwd || REPO_ROOT,
    timeout: options.timeout || 120_000,
    killSignal: 'SIGKILL',
  })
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
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already exited */ }
    }, options.timeout || 90_000)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('close', (status) => {
      clearTimeout(timer)
      resolve({ status: status ?? 1, stdout, stderr })
    })
  })
}

async function startFixture(extraEnv) {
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
      clearTimeout(timer)
      resolve(JSON.parse(line))
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`fixture exited ${code}`))
    })
  })
  return {
    ...started,
    stop() { child.kill('SIGTERM') },
  }
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'nda-3a-repo-'))
  mkdirSync(join(root, '.nda-harness'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.nda-harness/tasks/\n')
  writeFileSync(join(root, 'README.md'), '3a fixture\n')
  writeFileSync(join(root, '.nda-harness/config.json'), JSON.stringify({
    schema_version: 1, test_command: 'true', workflow_mode: 'autonomous',
  }))
  spawnSync('git', ['init', '-q', '-b', 'main', root], { encoding: 'utf8' })
  spawnSync('git', ['-C', root, 'config', 'user.email', 'probe@example.test'], { encoding: 'utf8' })
  spawnSync('git', ['-C', root, 'config', 'user.name', 'probe'], { encoding: 'utf8' })
  spawnSync('git', ['-C', root, 'config', 'nda-harness.targetBranch', 'main'], { encoding: 'utf8' })
  spawnSync('git', ['-C', root, 'add', '.'], { encoding: 'utf8' })
  spawnSync('git', ['-C', root, 'commit', '-qm', 'configure'], { encoding: 'utf8' })
  return realpathSync(root)
}

function initTask(repo, taskId, intent) {
  const result = spawnSync('python3', [
    '-m', 'nda_harness.task_state', 'init', '--project', repo, '--task-id', taskId, '--request', '-',
  ], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({ actor: 'root', intent, task_type: 'feature' }),
    env: { ...process.env, PYTHONPATH: join(REPO_ROOT, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
  })
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `init ${taskId} failed`)
  }
  return JSON.parse(result.stdout)
}

function writePatch(profileDir, baseURL) {
  writeFileSync(join(profileDir, 'cordis.patch.yml'), `# 3A fake-model overlay. Loopback only.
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
`)
}

function readRuns(repo, taskId) {
  const path = join(repo, '.nda-harness', 'tasks', taskId, 'assignment-runs.json')
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8'))
}

function childIds(runs) {
  return (runs?.records || []).map((item) => item.childId).filter(Boolean)
}

function event(partial) {
  return {
    build: '0.3.0-rc.4',
    hostVersion: '0.3.0-rc.4',
    pluginRevision: 'worktree-plugin-dsh',
    caseId: '0C-3A',
    profileKind: 'desktop-fake-model',
    ...partial,
  }
}

async function main() {
  const started = Date.now()
  const events = []
  const beforeSnap = snapshotRealDesktopProfile()
  const beforeTree = hashTree(REAL_DESKTOP_PROFILE)
  const profilesBefore = existsSync(join(homedir(), '.dsh', 'profiles'))
    ? readdirSync(join(homedir(), '.dsh', 'profiles')).sort()
    : []

  if (!existsSync(DSH_CLI)) {
    events.push(event({ step: 'desktop-version', result: 'BLOCKED', reason: 'dsh cli missing' }))
    writeFileSync(TRACE_PATH, events.map((item) => JSON.stringify(item)).join('\n') + '\n')
    process.stdout.write(JSON.stringify({ result: 'BLOCKED', reason: 'dsh cli missing', events }, null, 2) + '\n')
    return
  }

  const issued = issueTemporaryProfile()
  assertIssuedProfile(issued.name, { dshHome: issued.dshHome })
  if (issued.dshHome.includes(`${homedir()}/.dsh`) || issued.name === 'desktop') {
    throw new Error('refusing real desktop profile')
  }

  const repo = makeRepo()
  initTask(repo, 't-read-a', 'Read module A')
  initTask(repo, 't-read-b', 'Read module B')
  initTask(repo, 't-dev', 'Implement one setting')

  const scenarioFile = join(issued.dshHome, 'probe-scenario.json')
  const fixtureLog = join(issued.dshHome, 'fixture-requests.jsonl')
  writeFileSync(scenarioFile, JSON.stringify({ scenario: 'dispatch-3a' }))
  const fixture = await startFixture({
    NDA_PROBE_FIXTURE_LOG: fixtureLog,
    NDA_PROBE_SCENARIO_FILE: scenarioFile,
  })

  const env = isolatedEnv(issued.dshHome, {
    NDA_PROBE_SCENARIO_FILE: scenarioFile,
    NDA_PROBE_FIXTURE_LOG: fixtureLog,
  })
  const headlessName = `${issued.name}-hl`
  const created = runDsh(['--profile', headlessName, '--from-default-profile', 'headless', '--dump-config'], env, { timeout: 60_000 })
  const profileDir = join(issued.dshHome, 'profiles', headlessName)
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, '.nda-probe-issued.json'), JSON.stringify({
    issuer: 'nda-dsh-probe', name: headlessName, dshHome: issued.dshHome, issuedAt: Date.now(),
  }, null, 2) + '\n')
  const added = runDsh(['plugin', '--profile', headlessName, 'add', RELEASE_BUNDLE], env, { timeout: 180_000 })
  writePatch(profileDir, fixture.url)

  const dump = runDsh(['--profile', headlessName, '--dump-config'], env)
  const dumpText = `${dump.stdout || ''}\n${dump.stderr || ''}`
  events.push(event({
    step: 'plugin-load',
    result: /nda-harness-workflow/.test(dumpText) && /nda-harness-delegation/.test(dumpText) ? 'PASS' : 'FAIL',
    reason: `create=${created.status}; add=${added.status}; workflow=${/nda-harness-workflow/.test(dumpText)}; delegation=${/nda-harness-delegation/.test(dumpText)}`,
    elapsedMs: Date.now() - started,
  }))

  const headlessArgs = (prompt) => [
    '--profile', headlessName, '--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never', prompt,
  ]

  const parallelStarted = Date.now()
  const [readA, readB] = await Promise.all([
    runDshAsync(headlessArgs('handoff t-read-a explorer'), env, { cwd: repo, timeout: 90_000 }),
    runDshAsync(headlessArgs('handoff t-read-b architect'), env, { cwd: repo, timeout: 90_000 }),
  ])
  const parallelElapsed = Date.now() - parallelStarted
  const runsA = readRuns(repo, 't-read-a')
  const runsB = readRuns(repo, 't-read-b')
  const childrenA = childIds(runsA)
  const childrenB = childIds(runsB)
  const parallelOk = childrenA.length === 1 && childrenB.length === 1 && childrenA[0] !== childrenB[0]
  events.push(event({
    step: 'parallel-readonly',
    result: parallelOk ? 'PASS' : 'FAIL',
    reason: `elapsedMs=${parallelElapsed}; t-read-a=${childrenA.join(',') || 'none'} statusA=${readA.status}; t-read-b=${childrenB.join(',') || 'none'} statusB=${readB.status}; errA=${String(readA.stderr || readA.stdout).split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 240)}; errB=${String(readB.stderr || readB.stdout).split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 240)}`,
    elapsedMs: Date.now() - started,
  }))

  const sequentialStarted = Date.now()
  const developer = await runDshAsync(headlessArgs('handoff t-dev developer'), env, { cwd: repo, timeout: 90_000 })
  const runsDev = readRuns(repo, 't-dev')
  const childrenDev = childIds(runsDev)
  const sequentialOk = childrenDev.length === 1
  events.push(event({
    step: 'sequential-developer',
    result: sequentialOk ? 'PASS' : 'FAIL',
    reason: `elapsedMs=${Date.now() - sequentialStarted}; t-dev=${childrenDev.join(',') || 'none'} status=${developer.status}; err=${String(developer.stderr || developer.stdout).split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 240)}`,
    elapsedMs: Date.now() - started,
  }))

  const beforeBypass = readSessionSnapshots(issued.dshHome)
  const beforeBypassChildren = beforeBypass.filter((item) => item.isChild).length
  const bypass = await runDshAsync(headlessArgs('bypass-subagent'), env, { cwd: repo, timeout: 90_000 })
  const afterBypass = readSessionSnapshots(issued.dshHome)
  const afterBypassChildren = afterBypass.filter((item) => item.isChild).length
  const bypassCalls = afterBypass.flatMap((item) => item.toolCalls || []).filter((name) => name === 'subagent' || name === 'subagent_fork')
  const bypassDenied = /dispatch_required/.test(`${bypass.stdout || ''}\n${bypass.stderr || ''}`)
    || afterBypass.some((item) => item.lastToolErrorCode)
  const bypassBlocked = bypassCalls.length > 0 && afterBypassChildren === beforeBypassChildren
  events.push(event({
    step: 'model-subagent-bypass',
    result: bypassBlocked ? 'PASS' : (bypassCalls.length ? 'FAIL' : 'BLOCKED'),
    reason: `childrenBefore=${beforeBypassChildren}; childrenAfter=${afterBypassChildren}; subagentCalls=${bypassCalls.length}; denied=${bypassDenied}; status=${bypass.status}; err=${String(bypass.stderr || bypass.stdout).split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 240)}`,
    elapsedMs: Date.now() - started,
  }))

  const snapshots = readSessionSnapshots(issued.dshHome)
  const childSessions = snapshots.filter((item) => item.isChild)
  events.push(event({
    step: 'desktop-children',
    result: childSessions.length >= 3 ? 'PASS' : 'FAIL',
    reason: `childSessions=${childSessions.length}; parents=${snapshots.filter((item) => !item.isChild).length}`,
    elapsedMs: Date.now() - started,
  }))

  fixture.stop()

  const afterSnap = snapshotRealDesktopProfile()
  const afterTree = hashTree(REAL_DESKTOP_PROFILE)
  const profilesAfter = existsSync(join(homedir(), '.dsh', 'profiles'))
    ? readdirSync(join(homedir(), '.dsh', 'profiles')).sort()
    : []
  const isolationOk = JSON.stringify(beforeSnap) === JSON.stringify(afterSnap)
    && beforeTree.hash === afterTree.hash
    && JSON.stringify(profilesBefore) === JSON.stringify(profilesAfter)
    && !profilesAfter.includes(issued.name)
  events.push(event({
    step: 'isolation',
    event: 'real-profile-unchanged',
    result: isolationOk ? 'PASS' : 'FAIL',
    reason: `profiles=${profilesAfter.join(',')}; treeHash=${afterTree.hash}; files=${afterTree.files}; issued=${issued.name}; dshHome=${issued.dshHome}`,
    elapsedMs: Date.now() - started,
  }))

  mkdirSync(dirname(TRACE_PATH), { recursive: true })
  writeFileSync(TRACE_PATH, events.map((item) => JSON.stringify(item)).join('\n') + '\n')

  const failed = events.filter((item) => item.result === 'FAIL')
  const blocked = events.filter((item) => item.result === 'BLOCKED')
  const result = failed.length ? 'FAIL' : (blocked.length ? 'BLOCKED' : 'PASS')
  process.stdout.write(JSON.stringify({
    result,
    profile: issued.name,
    dshHome: issued.dshHome,
    repo,
    tracePath: TRACE_PATH,
    isolation: events.find((item) => item.step === 'isolation'),
    events,
  }, null, 2) + '\n')
}

main().catch((error) => {
  process.stderr.write(String(error?.stack || error) + '\n')
  process.exit(1)
})
