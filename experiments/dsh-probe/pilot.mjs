/**
 * Phase 6 isolated package-lifecycle observations.
 *
 * Issues a temporary DSH home and profile, installs NDA revisions A and B,
 * and records clean package, upgrade, uninstall, rollback, and already-open
 * session. Never uses ~/.dsh or --profile desktop.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { observeIsolatedGui } from './gui-observe.mjs'
import {
  assertIssuedProfile,
  issueTemporaryProfile,
  snapshotRealDesktopProfile,
} from './run.mjs'
import { readSessionSnapshotById, readSessionSnapshots, sessionUsesWorkspace } from './session-log.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '../..')
const PLUGIN = join(REPO_ROOT, 'plugin/dsh')
const DSH_CLI = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const NDA_ROWS = [
  'nda-harness',
  'nda-harness-mcp',
  'nda-harness-openviking',
  'nda-harness-workflow',
  'nda-harness-tool-policy',
  'nda-harness-preset',
  'nda-harness-decision',
  'nda-harness-delegation',
  'nda-harness-context',
  'nda-harness-scheduler',
  'nda-harness-worktree-manager',
  'nda-harness-agent-preset',
]

function isolatedEnv(dshHome) {
  const env = { ...process.env, DSH_HOME: dshHome }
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

async function startFixtureProcess() {
  const child = spawn(process.execPath, [join(HERE, 'fixture-server.mjs')], {
    env: { ...process.env, NDA_PROBE_PORT: '0' },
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
  })
  return {
    url: started.url,
    async close() {
      child.kill('SIGTERM')
    },
  }
}

function runDsh(args, env, options = {}) {
  if (args.includes('desktop') || args.includes('--profile') && args[args.indexOf('--profile') + 1] === 'desktop') {
    throw new Error('runner rejects the real desktop profile')
  }
  return spawnSync(DSH_CLI, args, {
    encoding: 'utf8',
    env,
    cwd: options.cwd || REPO_ROOT,
    timeout: options.timeout || 180_000,
    killSignal: 'SIGKILL',
  })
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

function ndaRowsOnce(dumpText) {
  return NDA_ROWS.every((id) => countNamed(dumpText, id) === 1)
}

function ndaRowsAbsent(dumpText) {
  return NDA_ROWS.every((id) => countNamed(dumpText, id) === 0) && !/nda-harness/.test(String(dumpText || ''))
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
    output: String(output).replace(/token=[^&\s]+/gi, 'token=redacted').slice(0, 240),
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

function assembleRevision(destination, revision) {
  const assembled = spawnSync('python3', ['-c', `
from pathlib import Path
import json, sys
sys.path.insert(0, ${JSON.stringify(join(REPO_ROOT, 'scripts'))})
from nda_harness.dsh_bundle import assemble_bundle
package = assemble_bundle(Path(${JSON.stringify(PLUGIN)}), Path(${JSON.stringify(destination)}))
manifest = json.loads((package / 'package.json').read_text())
manifest['ndaRevision'] = ${JSON.stringify(revision)}
manifest['version'] = '0.1.0-${revision}'
(package / 'package.json').write_text(json.dumps(manifest, indent=2) + '\\n')
(package / 'nda-revision.txt').write_text(${JSON.stringify(revision)} + '\\n')
print(package)
`], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...process.env, PYTHONPATH: join(REPO_ROOT, 'scripts') },
  })
  if (assembled.status !== 0) {
    throw new Error(`assemble revision ${revision} failed: ${assembled.stderr || assembled.stdout}`)
  }
  return destination
}

function installedRevision(dshHome, profile) {
  const candidates = [
    join(dshHome, 'profiles', profile, 'node_modules', '@local', 'nda-harness', 'nda-revision.txt'),
    join(dshHome, 'profiles', profile, 'node_modules', '@local', 'nda-harness', 'package.json'),
  ]
  for (const path of candidates) {
    if (!existsSync(path)) continue
    if (path.endsWith('.txt')) return readFileSync(path, 'utf8').trim()
    try {
      const manifest = JSON.parse(readFileSync(path, 'utf8'))
      if (manifest.ndaRevision) return String(manifest.ndaRevision)
    } catch {
      // Keep looking when the installed manifest is unreadable.
    }
  }
  return ''
}

function snapshotsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function firstLine(text) {
  return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)[0] || ''
}

async function liveHostShowsNda(runtime) {
  if (!runtime?.launchUrl) return { live: false, ndaClient: false, html: '' }
  try {
    const login = await loginIsolatedWeb(runtime.launchUrl)
    return {
      live: true,
      ndaClient: String(login.html || '').includes('@local/nda-harness/client.js'),
      html: login.html,
    }
  } catch (error) {
    return { live: Boolean(runtime.launchUrl), ndaClient: false, html: '', error: String(error?.message || error) }
  }
}

function countListenerHints(dumpText) {
  return {
    preset: countNamed(dumpText, 'nda-harness-preset') + countNamed(dumpText, 'nda-harness-agent-preset'),
    panel: countNamed(dumpText, 'nda-harness'),
    workflow: countNamed(dumpText, 'nda-harness-workflow'),
  }
}

export function evaluateAlreadyOpenSession(input = {}) {
  const gui = input.gui || {}
  const openSession = input.openSession || null
  const stillOpen = input.stillOpen || null
  const sessionId = String(openSession?.id || '')
  const started = Boolean(sessionId) && Number(openSession?.turns || 0) > 0
  const kept = Boolean(started && stillOpen && stillOpen.id === sessionId && Number(stillOpen.turns || 0) > 0)
  const guiOk = gui.ok === true
  const pass = guiOk
    && started
    && kept
    && input.sessionOnIssuedProfile === true
    && input.rowsOnce === true
    && input.liveHost === true
    && Boolean(input.launchUrl)
    && Boolean(input.issuedProfile)
    && Boolean(input.issuedHome)
  if (pass) {
    return {
      status: 'PASS',
      sessionId,
      sessionKept: true,
      reason: `open session ${sessionId.slice(-8)} stayed on issued profile ${input.issuedProfile}; NDA rows stayed unique after reload`,
    }
  }
  if (gui.blocked === true || !input.launchUrl) {
    return {
      status: 'BLOCKED',
      sessionId,
      sessionKept: kept,
      reason: gui.reason || 'already-open session could not start on the isolated Host',
    }
  }
  return {
    status: 'FAIL',
    sessionId,
    sessionKept: kept,
    reason: `already-open session missed; gui=${guiOk}; guiReason=${gui.reason || ''}; started=${started}; kept=${kept}; rowsOnce=${Boolean(input.rowsOnce)}; liveHost=${Boolean(input.liveHost)}`,
  }
}

function findStartedSession(dshHome, priorIds, workspacePath) {
  const prior = new Set(priorIds || [])
  const created = readSessionSnapshots(dshHome).filter((item) => item.id && !prior.has(item.id) && Number(item.turns || 0) > 0)
  if (!workspacePath) return created[0] || null
  const onWorkspace = created.filter((item) => sessionUsesWorkspace(item, workspacePath))
  return onWorkspace[0] || created[0] || null
}

async function waitForStartedSession(dshHome, priorIds, workspacePath, timeoutMs = 8_000) {
  const started = Date.now()
  let found = findStartedSession(dshHome, priorIds, workspacePath)
  while (Date.now() - started < timeoutMs && !(found?.id && Number(found.turns || 0) > 0)) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    found = findStartedSession(dshHome, priorIds, workspacePath)
  }
  return found
}

export async function observePackageLifecycle() {
  const before = snapshotRealDesktopProfile()
  const observations = {
    issued: null,
    bundleA: '',
    bundleB: '',
    desktopBefore: before,
    desktopAfter: null,
    desktopUnchanged: false,
    checks: {},
  }

  if (!existsSync(DSH_CLI)) {
    const blocked = { status: 'BLOCKED', reason: 'DSH CLI missing at Desktop app path' }
    for (const name of ['clean-package', 'upgrade', 'uninstall', 'rollback', 'already-open-session']) {
      observations.checks[name] = blocked
    }
    observations.desktopAfter = snapshotRealDesktopProfile()
    observations.desktopUnchanged = snapshotsEqual(before, observations.desktopAfter)
    return observations
  }

  const issued = issueTemporaryProfile()
  observations.issued = { name: issued.name, dshHome: issued.dshHome }
  assertIssuedProfile(issued.name, { dshHome: issued.dshHome })
  const env = isolatedEnv(issued.dshHome)
  const bundleRoot = mkdtempSync(join(tmpdir(), 'nda-pilot-bundles-'))
  const bundleA = join(bundleRoot, 'nda-harness-A')
  const bundleB = join(bundleRoot, 'nda-harness-B')
  const fixtureRepo = mkdtempSync(join(tmpdir(), 'nda-pilot-repo-'))
  writeFileSync(join(fixtureRepo, 'README.md'), 'pilot fixture\n')
  const artifactPath = join(issued.dshHome, 'nda-task-artifact.json')
  const profileDir = join(issued.dshHome, 'profiles', issued.name)
  const documentsDirectory = join(issued.dshHome, 'probe-documents')
  mkdirSync(documentsDirectory, { recursive: true })
  let runtime = null
  let fixture = null

  try {
    assembleRevision(bundleA, 'A')
    assembleRevision(bundleB, 'B')
    observations.bundleA = bundleA
    observations.bundleB = bundleB
    fixture = await startFixtureProcess()

    const created = runDsh(['--profile', issued.name, '--from-default-profile', 'web', '--dump-config'], env, { timeout: 60_000 })
    if (created.status !== 0) {
      const blocked = {
        status: 'BLOCKED',
        reason: `isolated web profile could not be created: ${firstLine(created.stderr || created.stdout)}`,
      }
      for (const name of ['clean-package', 'upgrade', 'uninstall', 'rollback', 'already-open-session']) {
        observations.checks[name] = blocked
      }
      return observations
    }

    const addA = runDsh(['plugin', '--profile', issued.name, 'add', bundleA], env)
    const dumpA = runDsh(['--profile', issued.name, '--dump-config'], env)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    runtime = await startWebProfile(env, issued.name, fixtureRepo)
    const liveA = await liveHostShowsNda(runtime)
    const cleanPass = addA.status === 0
      && dumpA.status === 0
      && ndaRowsOnce(dumpA.stdout)
      && liveA.live
      && liveA.ndaClient
    observations.checks['clean-package'] = {
      status: cleanPass ? 'PASS' : (liveA.live ? 'FAIL' : 'BLOCKED'),
      reason: cleanPass
        ? 'empty issued profile installed revision A; dump and live Host showed each NDA row once'
        : (liveA.live
          ? `clean package missed isolated observation; add=${addA.status}; rowsOnce=${ndaRowsOnce(dumpA.stdout)}; live=${liveA.live}; ndaClient=${liveA.ndaClient}; ${firstLine(addA.stderr || addA.stdout)}`
          : `isolated Host did not start: ${runtime.output || 'no launch URL'}`),
      reproduce: `DSH_HOME=${issued.dshHome} ${DSH_CLI} plugin --profile ${issued.name} add ${bundleA}`,
      revision: installedRevision(issued.dshHome, issued.name),
    }

    writeFileSync(artifactPath, JSON.stringify({ task: 'pilot-keep', revision: 1 }) + '\n')
    const addB = runDsh(['plugin', '--profile', issued.name, 'add', bundleB], env)
    const dumpB = runDsh(['--profile', issued.name, '--dump-config'], env)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    if (runtime) await runtime.stop()
    runtime = await startWebProfile(env, issued.name, fixtureRepo)
    const liveB = await liveHostShowsNda(runtime)
    const hintsB = countListenerHints(dumpB.stdout)
    const artifactKept = existsSync(artifactPath) && readFileSync(artifactPath, 'utf8').includes('pilot-keep')
    const upgradePass = addB.status === 0
      && ndaRowsOnce(dumpB.stdout)
      && hintsB.preset === 2
      && hintsB.panel === 1
      && hintsB.workflow === 1
      && artifactKept
      && liveB.live
      && liveB.ndaClient
      && installedRevision(issued.dshHome, issued.name) === 'B'
    observations.checks.upgrade = {
      status: upgradePass ? 'PASS' : (liveB.live ? 'FAIL' : 'BLOCKED'),
      reason: upgradePass
        ? 'revision B replaced A; one NDA row set remained; task artifact stayed readable'
        : (liveB.live
          ? `upgrade missed isolated observation; add=${addB.status}; rowsOnce=${ndaRowsOnce(dumpB.stdout)}; artifact=${artifactKept}; revision=${installedRevision(issued.dshHome, issued.name)}; ${firstLine(addB.stderr || addB.stdout)}`
          : `isolated Host did not restart after upgrade: ${runtime.output || 'no launch URL'}`),
      reproduce: `DSH_HOME=${issued.dshHome} ${DSH_CLI} plugin --profile ${issued.name} add ${bundleB}`,
      revision: installedRevision(issued.dshHome, issued.name),
    }

    const priorIds = readSessionSnapshots(issued.dshHome).map((item) => item.id).filter(Boolean)
    const gui = runtime.launchUrl
      ? await observeIsolatedGui({
        launchUrl: runtime.launchUrl,
        requirePanel: false,
        timeoutMs: 25_000,
      })
      : { ok: false, blocked: true, reason: 'isolated Host launch URL missing before already-open session' }
    const openSession = gui.ok === true
      ? await waitForStartedSession(issued.dshHome, priorIds)
      : null
    const openId = openSession?.id || ''
    const addReload = runDsh(['plugin', '--profile', issued.name, 'add', bundleB], env)
    const dumpOpen = runDsh(['--profile', issued.name, '--dump-config'], env)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    const liveOpen = await liveHostShowsNda(runtime)
    const stillOpen = openId ? readSessionSnapshotById(issued.dshHome, openId) : null
    const sessionOnIssuedProfile = Boolean(
      stillOpen
      && issued.dshHome
      && issued.name
      && issued.name !== 'desktop'
      && existsSync(join(issued.dshHome, 'profiles', issued.name)),
    )
    const sessionEval = evaluateAlreadyOpenSession({
      gui,
      openSession,
      stillOpen,
      issuedHome: issued.dshHome,
      issuedProfile: issued.name,
      sessionOnIssuedProfile,
      rowsOnce: ndaRowsOnce(dumpOpen.stdout),
      liveHost: liveOpen.live,
      launchUrl: runtime.launchUrl,
    })
    observations.checks['already-open-session'] = {
      status: sessionEval.status,
      reason: sessionEval.status === 'PASS'
        ? sessionEval.reason
        : `${sessionEval.reason}; reload=${addReload.status}`,
      reproduce: `DSH_HOME=${issued.dshHome} ${DSH_CLI} --profile ${issued.name} --no-open --port 0 --host 127.0.0.1`,
      sessionKept: sessionEval.sessionKept === true,
      sessionId: sessionEval.sessionId || '',
    }

    const addARollback = runDsh(['plugin', '--profile', issued.name, 'add', bundleA], env)
    const dumpRollback = runDsh(['--profile', issued.name, '--dump-config'], env)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    if (runtime) await runtime.stop()
    runtime = await startWebProfile(env, issued.name, fixtureRepo)
    const liveRollback = await liveHostShowsNda(runtime)
    const rollbackRevision = installedRevision(issued.dshHome, issued.name)
    const rollbackArtifact = existsSync(artifactPath) && readFileSync(artifactPath, 'utf8').includes('pilot-keep')
    const rollbackPass = addARollback.status === 0
      && rollbackRevision === 'A'
      && ndaRowsOnce(dumpRollback.stdout)
      && rollbackArtifact
      && liveRollback.live
    observations.checks.rollback = {
      status: rollbackPass ? 'PASS' : (liveRollback.live ? 'FAIL' : 'BLOCKED'),
      reason: rollbackPass
        ? 'revision A reinstalled after B; recorded revision matched A; checked task artifact stayed readable'
        : (liveRollback.live
          ? `rollback missed; add=${addARollback.status}; revision=${rollbackRevision}; rowsOnce=${ndaRowsOnce(dumpRollback.stdout)}; artifact=${rollbackArtifact}`
          : `isolated Host did not restart after rollback: ${runtime.output || 'no launch URL'}`),
      reproduce: `DSH_HOME=${issued.dshHome} ${DSH_CLI} plugin --profile ${issued.name} add ${bundleA}`,
      revision: rollbackRevision,
    }

    const remove = runDsh(['plugin', '--profile', issued.name, 'remove', '@local/nda-harness'], env)
    const dumpRemoved = runDsh(['--profile', issued.name, '--dump-config'], env)
    writeFakeModelPatch(profileDir, fixture.url, documentsDirectory)
    if (runtime) await runtime.stop()
    runtime = await startWebProfile(env, issued.name, fixtureRepo)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const liveRemoved = await liveHostShowsNda(runtime)
    const uninstallPass = remove.status === 0
      && ndaRowsAbsent(dumpRemoved.stdout)
      && liveRemoved.live
      && liveRemoved.ndaClient === false
    observations.checks.uninstall = {
      status: uninstallPass ? 'PASS' : (liveRemoved.live ? 'FAIL' : 'BLOCKED'),
      reason: uninstallPass
        ? 'NDA package removed; dump had no NDA rows; live Host did not reload NDA'
        : (liveRemoved.live
          ? `uninstall missed; remove=${remove.status}; absent=${ndaRowsAbsent(dumpRemoved.stdout)}; ndaClient=${liveRemoved.ndaClient}; ${firstLine(remove.stderr || remove.stdout)}`
          : `isolated Host did not restart after uninstall: ${runtime.output || 'no launch URL'}`),
      reproduce: `DSH_HOME=${issued.dshHome} ${DSH_CLI} plugin --profile ${issued.name} remove @local/nda-harness`,
    }
  } catch (error) {
    const reason = String(error?.message || error)
    for (const name of ['clean-package', 'upgrade', 'uninstall', 'rollback', 'already-open-session']) {
      if (!observations.checks[name]) {
        observations.checks[name] = { status: 'BLOCKED', reason }
      }
    }
  } finally {
    if (runtime) await runtime.stop()
    if (fixture) await fixture.close()
    observations.desktopAfter = snapshotRealDesktopProfile()
    observations.desktopUnchanged = snapshotsEqual(before, observations.desktopAfter)
    observations.desktopHashes = {
      before: before.files,
      after: observations.desktopAfter.files,
    }
    rmSync(bundleRoot, { recursive: true, force: true })
    rmSync(fixtureRepo, { recursive: true, force: true })
  }
  return observations
}

async function main() {
  const observations = await observePackageLifecycle()
  process.stdout.write(`${JSON.stringify(observations, null, 2)}\n`)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main().catch((error) => {
    process.stderr.write(String(error?.stack || error) + '\n')
    process.exit(1)
  })
}
