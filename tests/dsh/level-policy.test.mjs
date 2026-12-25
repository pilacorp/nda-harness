/**
 * Task 2B: Main, guard, and level promotion.
 *
 * Production L1 stays disabled after Phase 0B FAIL. Arbitrary shell stays
 * disabled. Fixture L1 is experimental and is not an enablement signal.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const plugin = join(root, 'plugin/dsh')

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'nda-level-policy-'))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' })
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  mkdirSync(join(dir, '.nda-harness'), { recursive: true })
  writeFileSync(join(dir, '.gitignore'), '.nda-harness/tasks/\n')
  writeFileSync(join(dir, 'README.md'), 'base\n')
  writeFileSync(join(dir, '.nda-harness/config.json'), JSON.stringify({
    schema_version: 1, test_command: 'true', workflow_mode: 'autonomous',
  }))
  git(dir, ['add', '.'])
  git(dir, ['commit', '-qm', 'configure'])
  return dir
}

test('simpleStrictNoDelegation', async () => {
  const { planDirectTask } = await import('../../plugin/dsh/preset.js')
  const repo = makeRepo()
  try {
    const plan = planDirectTask({
      root: repo,
      workflow_mode: 'strict',
      proposed_level: 'L1',
      clear_goal: true,
      goal: 'Fix a README typo',
      locally_verifiable: true,
      risk_flags: [],
      guard: true,
      experimental_l1: true,
    })
    assert.equal(plan.decisionCalls, 0)
    assert.equal(plan.spawnCalls, 0)
    assert.equal(plan.githubCalls, 0)
    assert.equal(plan.delegate, false)
    assert.equal(plan.productionL1, false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('simpleStrictNoDelegation production stays Full SDD', async () => {
  const { planDirectTask } = await import('../../plugin/dsh/preset.js')
  const plan = planDirectTask({
    workflow_mode: 'strict',
    proposed_level: 'L1',
    clear_goal: true,
    goal: 'Fix a README typo',
    locally_verifiable: true,
    risk_flags: [],
    guard: true,
  })
  assert.equal(plan.level, 'L2')
  assert.equal(plan.productionL1, false)
  assert.ok(plan.reasons.includes('l1_disabled') || plan.reasons.includes('full_sdd'))
})

function pythonEnv() {
  return { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' }
}

function runTask(repo, args, input) {
  const result = spawnSync('python3', ['-m', 'nda_harness.task_state', ...args], {
    cwd: repo,
    encoding: 'utf8',
    input,
    env: pythonEnv(),
  })
  let parsed
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    assert.fail(result.stderr || result.stdout || 'task_state produced no JSON')
  }
  assert.equal(parsed.status, 'ok', result.stderr || result.stdout)
  return parsed
}

function readState(repo, taskId) {
  return JSON.parse(readFileSync(join(repo, '.nda-harness/tasks', taskId, 'state.json'), 'utf8'))
}

function advanceTask(repo, taskId, request) {
  const state = readState(repo, taskId)
  return runTask(repo, ['advance', '--project', repo, '--task-id', taskId, '--request', '-'], JSON.stringify({
    expected_revision: state.revision,
    ...request,
  }))
}

function openL2Write(repo, taskId = 't-promote') {
  runTask(repo, ['init', '--project', repo, '--task-id', taskId, '--request', '-'], JSON.stringify({
    actor: 'root', intent: 'Add one setting', task_type: 'feature',
  }))
  advanceTask(repo, taskId, {
    action: 'submit_spec', actor: 'author', role: 'spec-author',
    content: '# Spec\n\n## Intent\nAdd one setting.\n\n## Scope\nREADME.md\n\n## Non-goals\nEverything else.\n\n## Acceptance criteria\n- AC-1 toggle works\n\n## Verification\nUnit test AC-1.',
  })
  advanceTask(repo, taskId, {
    action: 'review_spec', actor: 'spec-reviewer-1', role: 'reviewer',
    verdict: 'PASS', content: 'Verdict: PASS\nNo blocking findings.',
  })
  const planned = advanceTask(repo, taskId, {
    action: 'submit_plan', actor: 'impl', role: 'implementer',
    content: '1. Change setting.\n2. Add regression unit test.',
  })
  assert.equal(planned.stage, 'implementing')
  return readState(repo, taskId)
}

function bindSession(repo, sessionId, taskId) {
  mkdirSync(join(repo, '.nda-harness'), { recursive: true })
  writeFileSync(join(repo, '.nda-harness/session-tasks.json'), JSON.stringify({ [sessionId]: taskId }))
}

function mockPolicyCtx(repo) {
  const guards = []
  const restricts = []
  const listeners = new Map()
  const catalog = [
    'read', 'glob', 'grep', 'write', 'edit', 'apply_patch', 'bash',
    'job_output', 'job_list', 'job_kill', 'nda_workflow', 'nda_handoff',
  ].map(name => ({ name }))
  const scoped = {
    getAll() { return catalog },
    restrict(spec) { restricts.push({ scope: 'agent', spec }) },
  }
  const tools = {
    getAll() { return catalog },
    restrict(spec) { restricts.push({ scope: 'process', spec }) },
    guard(fn) { guards.push(fn); return () => {} },
  }
  const ctx = {
    effect(fn) { return fn() },
    get(name) { return name === 'tools' ? tools : undefined },
    on(event, handler) {
      listeners.set(event, handler)
      return () => listeners.delete(event)
    },
  }
  const agent = {
    id: 'impl',
    session: { id: 'sess-1', header: { cwd: repo } },
    ctx: { tools: scoped, get(name) { return name === 'tools' ? scoped : undefined } },
  }
  return { ctx, agent, guards, restricts, listeners, tools, scoped }
}

test('promoteMidWrite', async () => {
  const { promoteMidWrite } = await import('../../plugin/dsh/tool-policy.js')
  const repo = makeRepo()
  try {
    const opened = openL2Write(repo)
    assert.equal(opened.write_open, true)
    writeFileSync(join(repo, 'README.md'), 'base\nchanged during L1\n')
    const result = promoteMidWrite({
      root: repo,
      task_id: 't-promote',
      actor: 'root',
      revision: opened.revision,
      reason: 'scope grew past L1',
    })
    assert.equal(result.write_open, false)
    assert.equal(result.level, 'L2')
    assert.equal(result.kept_progress, true)
    assert.ok(result.diff)
    assert.match(String(result.diff), /changed during L1/)
    assert.equal(result.auto_demote, false)
    const closed = readState(repo, 't-promote')
    assert.equal(closed.write_open, false)
    assert.equal(closed.level, 'L2')
    assert.equal(result.authorizeWrite.allowed, false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('allowedTools returns a stable sorted list', async () => {
  const { allowedTools } = await import('../../plugin/dsh/tool-policy.js')
  const snapshot = {
    level: 'L2',
    role: 'implementer',
    stage: 'implementing',
    guard: true,
    l1_enabled: false,
    write_scope_known: true,
    write_open: true,
  }
  const first = allowedTools(snapshot, 'implementer')
  const second = allowedTools(snapshot, 'implementer')
  assert.deepEqual(first, second)
  assert.deepEqual(first, [...first].sort())
  assert.equal(first.includes('bash'), false)
  assert.equal(first.includes('job_output'), false)
})

test('unknown write scope cannot run with L1 permissions', async () => {
  const { allowedTools, authorizeCall } = await import('../../plugin/dsh/tool-policy.js')
  const snapshot = {
    level: 'L1',
    role: 'main',
    stage: 'implementing',
    guard: true,
    l1_enabled: true,
    experimental_l1: true,
    write_scope_known: false,
    write_open: true,
  }
  const tools = allowedTools(snapshot, 'main')
  assert.equal(tools.includes('write'), false)
  assert.equal(tools.includes('edit'), false)
  const decision = authorizeCall('main-1', {
    ...snapshot,
    actor: 'main-1',
    revision: 1,
    task_id: 't1',
  }, 1, 'write', 'README.md')
  assert.equal(decision.allowed, false)
  assert.match(String(decision.reason), /scope|l1|unknown/i)
})

test('authorizeCall checks live revision before effect', async () => {
  const { authorizeCall } = await import('../../plugin/dsh/tool-policy.js')
  const live = {
    actor: 'main-1',
    task_id: 't1',
    revision: 4,
    level: 'L2',
    role: 'implementer',
    stage: 'implementing',
    guard: true,
    l1_enabled: false,
    write_scope_known: true,
    write_open: true,
    scope_files: ['README.md'],
  }
  const stale = authorizeCall('main-1', live, 3, 'write', 'README.md')
  assert.equal(stale.allowed, false)
  assert.equal(stale.reason, 'stale_state')
  const revoked = authorizeCall('main-1', { ...live, write_open: false }, 4, 'write', 'README.md')
  assert.equal(revoked.allowed, false)
  const shell = authorizeCall('main-1', live, 4, 'bash', 'README.md')
  assert.equal(shell.allowed, false)
})

test('tool mask is chosen before capture and revoked on step change', async () => {
  const policy = await import('../../plugin/dsh/tool-policy.js')
  const before = policy.selectToolsBeforeCapture({
    level: 'L2', role: 'implementer', stage: 'planning',
    guard: true, l1_enabled: false, write_scope_known: true, write_open: false,
  }, 'implementer')
  assert.equal(before.includes('write'), false)
  const after = policy.revokeMaskOnStepChange(before, {
    level: 'L2', role: 'implementer', stage: 'implementing',
    guard: true, l1_enabled: false, write_scope_known: true, write_open: true,
  }, 'implementer')
  assert.deepEqual(after, policy.allowedTools({
    level: 'L2', role: 'implementer', stage: 'implementing',
    guard: true, l1_enabled: false, write_scope_known: true, write_open: true,
  }, 'implementer'))
  const closed = policy.revokeMaskOnStepChange(after, {
    level: 'L2', role: 'implementer', stage: 'implementing',
    guard: true, l1_enabled: false, write_scope_known: true, write_open: false,
  }, 'implementer')
  assert.equal(closed.includes('write'), false)
})

test('production policy never grants L1 or arbitrary shell', async () => {
  const { PRODUCTION, allowedTools } = await import('../../plugin/dsh/tool-policy.js')
  assert.equal(PRODUCTION.enableL1, false)
  assert.equal(PRODUCTION.grantArbitraryShell, false)
  assert.equal(PRODUCTION.parallelWrite, false)
  const tools = allowedTools({
    level: 'L1', role: 'main', stage: 'implementing',
    guard: true, l1_enabled: true, write_scope_known: true, write_open: true,
  }, 'main')
  assert.equal(tools.includes('bash'), false)
  assert.equal(tools.includes('write'), false)
})

test('preset and tool-policy are registered in the DSH bundle', async () => {
  const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'))
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  assert.equal(manifest.exports['./preset'], './preset.js')
  assert.equal(manifest.exports['./tool-policy'], './tool-policy.js')
  assert.ok(manifest.files.includes('preset.js'))
  assert.ok(manifest.files.includes('tool-policy.js'))
  assert.match(patch, /@local\/nda-harness\/preset/)
  assert.match(patch, /@local\/nda-harness\/tool-policy/)
  assert.equal(existsSync(join(plugin, 'preset.js')), true)
  assert.equal(existsSync(join(plugin, 'tool-policy.js')), true)
})

test('workflow schema includes L1 actions and keeps L2 role checks', async () => {
  const source = readFileSync(join(plugin, 'workflow.js'), 'utf8')
  assert.match(source, /submit_mini_spec/)
  assert.match(source, /self_review/)
  assert.match(source, /escalate/)
  assert.match(source, /fresh independent spec reviewer/)
  const runtime = readFileSync(join(plugin, 'runtime/nda_harness/task_state.py'), 'utf8')
  assert.match(runtime, /submit_mini_spec/)
  assert.match(runtime, /self_review/)
  assert.match(runtime, /escalate/)
  assert.match(runtime, /def _check_role/)
})

test('persisted task snapshot is passed into measure_scope', async () => {
  const repo = makeRepo()
  try {
    const request = JSON.stringify({ actor: 'root', intent: 'Persist snapshot', task_type: 'feature' })
    const init = spawnSync('python3', [
      '-m', 'nda_harness.task_state', 'init', '--project', repo, '--task-id', 'snap1',
      '--request', '-',
    ], {
      cwd: repo,
      encoding: 'utf8',
      input: request,
      env: { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
    })
    assert.equal(init.status, 0, init.stderr || init.stdout)
    const snapshotPath = join(repo, '.nda-harness/tasks/snap1/snapshot.json')
    assert.equal(existsSync(snapshotPath), true)
    const measured = spawnSync('python3', ['-c', `
from pathlib import Path
from nda_harness.task_policy import load_task_snapshot, measure_scope
root = Path(${JSON.stringify(repo)})
snapshot = load_task_snapshot(root / '.nda-harness/tasks/snap1')
assert snapshot and snapshot.get('base')
observed = measure_scope(root, snapshot)
assert observed.get('complete') is True
print('ok')
`], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
    })
    assert.equal(measured.status, 0, measured.stderr || measured.stdout)
    assert.match(measured.stdout, /ok/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('panel Full SDD promotion uses a revisioned Host command', async () => {
  const client = readFileSync(join(plugin, 'client.js'), 'utf8')
  const host = readFileSync(join(plugin, 'workflow.js'), 'utf8')
  const en = JSON.parse(readFileSync(join(plugin, 'locale/en.json'), 'utf8'))
  assert.match(client, /nda-harness-full-sdd/)
  assert.match(client, /expected_revision|expectedRevision/)
  assert.match(host, /nda-harness-full-sdd/)
  assert.equal(typeof en.panel.promoteFullSdd, 'string')
  assert.equal(typeof en.panel.promoteReason, 'string')
})

test('authorizeCall denies actor mismatch, missing scope, and reviewer writes', async () => {
  const { authorizeCall } = await import('../../plugin/dsh/tool-policy.js')
  const live = {
    actor: 'impl',
    implementer: undefined,
    orchestrator: 'root',
    task_id: 't1',
    revision: 4,
    level: 'L2',
    role: 'implementer',
    stage: 'implementing',
    guard: true,
    l1_enabled: false,
    write_scope_known: true,
    write_open: true,
    scope_files: ['README.md'],
  }
  const mismatch = authorizeCall('intruder', live, 4, 'write', 'README.md')
  assert.equal(mismatch.allowed, false)
  assert.match(String(mismatch.reason), /actor/)
  const missingScope = authorizeCall('impl', { ...live, implementer: 'impl', scope_files: undefined }, 4, 'write', 'README.md')
  assert.equal(missingScope.allowed, false)
  assert.match(String(missingScope.reason), /scope/)
  const reviewer = authorizeCall('spec-reviewer-1', {
    ...live,
    implementer: 'impl',
    spec_reviewers: ['spec-reviewer-1'],
    role: 'reviewer',
  }, 4, 'write', 'README.md')
  assert.equal(reviewer.allowed, false)
})

test('live tools.guard loads durable task from DSH exec', async () => {
  const policy = await import('../../plugin/dsh/tool-policy.js')
  const repo = makeRepo()
  try {
    const opened = openL2Write(repo, 't-live')
    bindSession(repo, 'sess-1', 't-live')
    const harness = mockPolicyCtx(repo)
    policy.apply(harness.ctx)
    assert.equal(harness.guards.length, 1)
    const guard = harness.guards[0]
    const readExec = {
      name: 'read',
      agent: harness.agent,
      arguments: { path: 'README.md' },
    }
    assert.equal(guard(readExec), undefined)
    const staleWrite = guard({
      name: 'write',
      agent: harness.agent,
      arguments: { path: 'README.md', expected_revision: opened.revision - 1 },
    })
    assert.ok(staleWrite)
    const shell = guard({ name: 'bash', agent: harness.agent, arguments: { command: 'true' } })
    assert.ok(shell)
    const promoted = advanceTask(repo, 't-live', {
      action: 'escalate', actor: 'root', reason: 'promote mid write',
    })
    assert.equal(promoted.status, 'ok')
    assert.equal(readState(repo, 't-live').write_open, false)
    const denied = guard({ name: 'write', agent: harness.agent })
    assert.ok(denied)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live client applies per-session tool mask before capture', async () => {
  const policy = await import('../../plugin/dsh/tool-policy.js')
  const repo = makeRepo()
  try {
    openL2Write(repo, 't-mask')
    bindSession(repo, 'sess-1', 't-mask')
    const harness = mockPolicyCtx(repo)
    policy.apply(harness.ctx)
    const created = harness.listeners.get('agent/created')
    assert.equal(typeof created, 'function')
    created({ agent: harness.agent })
    assert.ok(harness.restricts.length >= 1)
    assert.equal(harness.restricts.some(item => item.scope === 'process'), false)
    const firstAllow = harness.restricts.at(-1).spec.allow
    assert.equal(firstAllow.includes('bash'), false)
    assert.equal(firstAllow.includes('job_output'), false)
    assert.equal(firstAllow.includes('write'), true)
    const before = readState(repo, 't-mask')
    advanceTask(repo, 't-mask', { action: 'escalate', actor: 'root', reason: 'close write' })
    const after = readState(repo, 't-mask')
    assert.notEqual(after.revision, before.revision)
    const preStep = harness.listeners.get('agent/pre-step')
    assert.equal(typeof preStep, 'function')
    await preStep({ agent: harness.agent }, async () => {})
    const closedAllow = harness.restricts.at(-1).spec.allow
    assert.equal(closedAllow.includes('write'), false)
    assert.equal(closedAllow.includes('bash'), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('Host Full SDD promotion uses the invocation workspace', async () => {
  const { apply, FULL_SDD_COMMAND } = await import('../../plugin/dsh/workflow.js')
  const first = makeRepo()
  const second = makeRepo()
  try {
    const firstState = openL2Write(first, 't-host')
    const secondState = openL2Write(second, 't-host')
    advanceTask(second, 't-host', { action: 'escalate', actor: 'root', reason: 'already promoted' })
    const liveSecond = readState(second, 't-host')
    const commands = []
    const ctx = {
      effect(fn) { return fn() },
      logger() { return { warn() {}, info() {} } },
      get(name) {
        if (name === 'commands') {
          return { register(command) { commands.push(command); return () => {} } }
        }
        if (name === 'workspaceRegistry') {
          return { list() { return [{ path: first }, { path: second }] } }
        }
        return undefined
      },
      subprocess: {
        async resolveExecutable() { return 'python3' },
        spawn(spec) {
          const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
            cwd: spec.cwd,
            encoding: 'utf8',
            env: { ...spec.env, PYTHONPATH: join(root, 'plugin/dsh/runtime') },
          })
          return {
            done: Promise.resolve({ exitCode: result.status }),
            collected: {
              stdout: { readFrom: () => ({ text: result.stdout }) },
              stderr: { readFrom: () => ({ text: result.stderr }) },
            },
          }
        },
      },
    }
    apply(ctx)
    const command = commands.find(item => item.name === FULL_SDD_COMMAND)
    assert.ok(command)
    const staleOnFirst = await command.handler({
      args: ['t-host', String(firstState.revision), 'promote session workspace'],
      agent: { id: 'panel', session: { header: { cwd: second } } },
    })
    assert.equal(staleOnFirst.kind, 'error')
    assert.match(String(staleOnFirst.text), /stale_state/)
    const promoted = await command.handler({
      args: ['t-host', String(liveSecond.revision), 'promote session workspace'],
      agent: { id: 'root', session: { header: { cwd: second } } },
    })
    assert.equal(promoted.kind, 'success', promoted.text)
    assert.equal(readState(first, 't-host').revision, firstState.revision)
    assert.equal(readState(second, 't-host').write_open, false)
    assert.notEqual(secondState.revision, readState(second, 't-host').revision)
  } finally {
    rmSync(first, { recursive: true, force: true })
    rmSync(second, { recursive: true, force: true })
  }
})
