/**
 * Task 3B: prompt layers, skill lock after reload, and compaction recovery.
 *
 * Reviewer context never includes the spec-author conversation. After native
 * compaction only the dynamic part is rebuilt, checked against Git and state.
 * Production L1, Decision, Direct MCP, and parallel write stay disabled.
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
  const dir = mkdtempSync(join(tmpdir(), 'nda-context-'))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' })
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  mkdirSync(join(dir, '.nda-harness', 'tasks', 't1'), { recursive: true })
  writeFileSync(join(dir, '.gitignore'), '.nda-harness/tasks/\n')
  writeFileSync(join(dir, 'README.md'), 'base\n')
  writeFileSync(join(dir, '.nda-harness/config.json'), JSON.stringify({
    schema_version: 1, test_command: 'true', workflow_mode: 'autonomous',
  }))
  writeFileSync(join(dir, '.nda-harness/tasks/t1/state.json'), JSON.stringify({
    schema_version: 2, task_id: 't1', workflow_mode: 'autonomous',
    stage: 'spec_review', revision: 4, level: 'L2',
    intent_title: 'Add one setting',
    blocker_reason: 'waiting_review',
    target_branch: 'main',
    target_revision: 'a'.repeat(40),
    policy_digest: 'b'.repeat(64),
    spec_digest: 'c'.repeat(64),
  }))
  writeFileSync(join(dir, '.nda-harness/tasks/t1/intent.md'), 'User wants one small setting.\n')
  writeFileSync(join(dir, '.nda-harness/tasks/t1/spec.md'), '# Setting\n\nOne small setting.\n')
  writeFileSync(join(dir, '.nda-harness/tasks/t1/assignment-runs.json'), JSON.stringify({
    schema_version: 1,
    records: [{
      assignmentId: 'asg-1', taskId: 't1', attempt: 1, status: 'running',
      role: 'spec-reviewer', retry: 2, testSummary: 'spec drafted',
    }],
  }))
  git(dir, ['add', '.'])
  git(dir, ['commit', '-qm', 'configure'])
  return dir
}

function initTask(repo, taskId, intent = 'Add one setting') {
  const result = spawnSync('python3', [
    '-m', 'nda_harness.task_state', 'init', '--project', repo, '--task-id', taskId,
    '--request', '-',
  ], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({ actor: 'root', intent, task_type: 'feature' }),
    env: { ...process.env, PYTHONPATH: join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' },
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout)
}

function snapshotFor(repo, extra = {}) {
  const head = git(repo, ['rev-parse', 'HEAD']).stdout.trim()
  return {
    root: repo,
    taskId: 't1',
    revision: 4,
    stage: 'spec_review',
    gitHead: head,
    intent: 'User wants one small setting.\n',
    spec: '# Setting\n\nOne small setting.\n',
    authorConversation: 'AUTHOR_SECRET_REASONING: I considered a factory and a plugin bus.',
    implementerConversation: 'IMPLEMENTER_SECRET: I skipped the failing test.',
    skillLock: {
      'sdd-reviewer': {
        source: 'plugin/skills/sdd-reviewer',
        sourceType: 'local',
        revision: 'rev-locked-1',
        digest: 'sha256:locked-digest-1',
      },
    },
    summary: 'Add one setting',
    blockers: ['waiting_review'],
    retry: 2,
    ...extra,
  }
}

test('lockedSkillAfterReload', async () => {
  const { buildContext, reloadContext } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const snapshot = snapshotFor(repo)
    const first = buildContext('spec-reviewer', snapshot)
    const reloaded = reloadContext('spec-reviewer', {
      ...snapshot,
      approvedCatalog: {
        'sdd-reviewer': {
          source: 'plugin/skills/sdd-reviewer',
          sourceType: 'local',
          revision: 'rev-new-2',
          digest: 'sha256:new-digest-2',
        },
      },
    })
    assert.match(String(first.dynamic), /rev-locked-1/)
    assert.match(String(reloaded.dynamic), /rev-locked-1/)
    assert.doesNotMatch(String(reloaded.dynamic), /rev-new-2/)
    assert.equal(reloaded.skillLock['sdd-reviewer'].revision, 'rev-locked-1')
    assert.equal(reloaded.skillLock['sdd-reviewer'].digest, 'sha256:locked-digest-1')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('reviewerNeverGetsAuthorConversation', async () => {
  const { buildContext } = await import('../../plugin/dsh/context.js')
  const { handoffPrompt } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    const snapshot = snapshotFor(repo)
    for (const role of ['spec-reviewer', 'implementation-reviewer']) {
      const built = buildContext(role, snapshot)
      const blob = [built.core, built.instructions, built.dynamic].join('\n')
      assert.doesNotMatch(blob, /AUTHOR_SECRET_REASONING/)
      assert.doesNotMatch(blob, /IMPLEMENTER_SECRET/)
      assert.doesNotMatch(blob, /authorConversation/)
      assert.match(blob, /One small setting/)
    }
    const prompt = handoffPrompt(repo, 't1', 'spec-reviewer')
    assert.equal(typeof prompt, 'string')
    assert.match(prompt, /One small setting/)
    assert.doesNotMatch(prompt, /AUTHOR_SECRET_REASONING/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('sameStaticPrefix', async () => {
  const { buildContext } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const first = buildContext('implementer', snapshotFor(repo, {
      taskId: 't1', revision: 4, stage: 'implementing',
    }))
    const second = buildContext('implementer', snapshotFor(repo, {
      taskId: 't-other', revision: 9, stage: 'planning',
      intent: 'Different intent', spec: '# Other\n',
    }))
    assert.equal(typeof first.core, 'string')
    assert.equal(typeof first.instructions, 'string')
    assert.equal(typeof first.dynamic, 'string')
    assert.equal(first.core, second.core)
    assert.equal(first.instructions, second.instructions)
    assert.notEqual(first.dynamic, second.dynamic)
    assert.doesNotMatch(first.core, /t1|t-other|timestamp|Date\.now/)
    assert.doesNotMatch(first.instructions, /t1|revision: 4/)
    const reviewer = buildContext('spec-reviewer', snapshotFor(repo))
    assert.notEqual(reviewer.instructions, first.instructions)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('after native compaction only dynamic context is rebuilt from Git and state', async () => {
  const {
    buildContext, checkpointOnCompactionStart, restoreAfterCompaction,
  } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const snapshot = snapshotFor(repo)
    const before = buildContext('implementer', snapshot)
    const checkpoint = checkpointOnCompactionStart(snapshot)
    assert.equal(checkpoint.event, 'compaction/start')
    assert.equal(checkpoint.revision, 4)
    assert.equal(checkpoint.gitHead, snapshot.gitHead)

    writeFileSync(join(repo, 'README.md'), 'changed after compact\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['commit', '-qm', 'progress'])
    writeFileSync(join(repo, '.nda-harness/tasks/t1/state.json'), JSON.stringify({
      schema_version: 2, task_id: 't1', workflow_mode: 'autonomous',
      stage: 'implementing', revision: 5, level: 'L2',
      intent_title: 'Add one setting',
      target_branch: 'main',
      target_revision: 'a'.repeat(40),
      policy_digest: 'b'.repeat(64),
      spec_digest: 'c'.repeat(64),
    }))
    const nextHead = git(repo, ['rev-parse', 'HEAD']).stdout.trim()
    const restored = restoreAfterCompaction('implementer', {
      ...snapshot,
      revision: 5,
      stage: 'implementing',
      gitHead: nextHead,
    }, checkpoint)
    assert.equal(restored.core, before.core)
    assert.equal(restored.instructions, before.instructions)
    assert.notEqual(restored.dynamic, before.dynamic)
    assert.match(String(restored.dynamic), /Revision:\s*5/)
    assert.match(String(restored.dynamic), new RegExp(nextHead.slice(0, 12)))
    assert.equal(restored.checked.git, true)
    assert.equal(restored.checked.state, true)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('compaction restore rejects a Git or state mismatch', async () => {
  const { checkpointOnCompactionStart, restoreAfterCompaction } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const snapshot = snapshotFor(repo)
    const checkpoint = checkpointOnCompactionStart(snapshot)
    const staleGit = restoreAfterCompaction('implementer', {
      ...snapshot,
      gitHead: '0'.repeat(40),
    }, checkpoint)
    assert.equal(staleGit.status, 'blocked')
    assert.match(String(staleGit.reason), /git|state|mismatch|stale/)
    const staleState = restoreAfterCompaction('implementer', {
      ...snapshot,
      revision: 99,
    }, checkpoint)
    assert.equal(staleState.status, 'blocked')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('panel task view exposes summary, blockers, and retry status', async () => {
  const { taskView } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    const view = taskView(repo, 't1')
    assert.equal(view.summary, 'Add one setting')
    assert.deepEqual(view.blockers, ['waiting_review'])
    assert.equal(view.retry, 2)
    assert.equal(view.retryStatus, 'retrying')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('context module is registered in the DSH bundle', async () => {
  const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'))
  const patch = readFileSync(join(plugin, 'cordis.patch.yml'), 'utf8')
  const bundle = readFileSync(join(root, 'scripts/nda_harness/dsh_bundle.py'), 'utf8')
  assert.equal(manifest.exports['./context'], './context.js')
  assert.ok(manifest.files.includes('context.js'))
  assert.match(patch, /@local\/nda-harness\/context/)
  assert.match(bundle, /context\.js/)
  assert.equal(existsSync(join(plugin, 'context.js')), true)
})

test('host activates required skills by phase and keeps optional skills selectable', async () => {
  const { buildContext, requiredSkills } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    assert.deepEqual(requiredSkills('implementing'), ['sdd-workflow', 'sdd-implementer'])
    assert.deepEqual(requiredSkills('spec_review'), ['sdd-workflow', 'sdd-reviewer'])
    const built = buildContext('implementer', snapshotFor(repo, {
      stage: 'implementing',
      optionalSkills: ['ui-ux-pro-max'],
    }))
    assert.match(String(built.dynamic), /sdd-implementer/)
    assert.match(String(built.dynamic), /ui-ux-pro-max/)
    assert.doesNotMatch(String(built.core), /ui-ux-pro-max/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

function liveHost(repo) {
  const tools = []
  const activations = []
  const ctx = {
    effect(fn) { fn(); return () => {} },
    get(name) {
      if (name === 'tools') return { register(tool) { tools.push(tool); return () => {} } }
      if (name === 'subagents') {
        return {
          async startActivation(spec) {
            activations.push(spec)
            return {
              childId: `child-${activations.length}`,
              runId: `run-${activations.length}`,
              result: Promise.resolve({ status: 'completed' }),
            }
          },
          async sendMessage(sender, childId, spec) {
            activations.push(spec)
            return { childId, runId: `run-send-${activations.length}`, result: Promise.resolve({ status: 'completed' }) }
          },
          async send(childId, spec) {
            activations.push(spec)
            return {
              childId,
              runId: `run-send-${activations.length}`,
              result: Promise.resolve({ status: 'completed' }),
            }
          },
        }
      }
      return undefined
    },
    subprocess: {
      async resolveExecutable() { return 'python3' },
      spawn(spec) {
        const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
          cwd: spec.cwd, encoding: 'utf8', env: spec.env,
        })
        return {
          done: Promise.resolve({ exitCode: result.status }),
          collected: {
            stdout: { readFrom: () => ({ text: result.stdout || '' }) },
            stderr: { readFrom: () => ({ text: result.stderr || '' }) },
          },
        }
      },
    },
  }
  return { ctx, tools, activations }
}

function liveExec(repo) {
  return {
    agent: { id: 'sess-live', session: { id: 'sess-live', header: { cwd: repo } } },
    host: { cwd: repo },
    signal: new AbortController().signal,
  }
}

test('live nda_handoff sends layered buildContext and spawn receives that prompt', async () => {
  const { apply } = await import('../../plugin/dsh/workflow.js')
  const { buildContext, renderContext } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const init = initTask(repo, 't-live', 'User wants one small setting.')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/spec.md'), '# Setting\n\nOne small setting.\n')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/author-conversation.md'),
      'AUTHOR_SECRET_REASONING: I considered a factory and a plugin bus.\n')
    const host = liveHost(repo)
    apply(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const result = await handoff.execute({
      task_id: 't-live', role: 'implementer', expected_revision: init.revision,
    }, liveExec(repo))
    assert.equal(result.status, 'ok', result.reason)
    assert.equal(typeof result.context?.core, 'string')
    assert.equal(typeof result.context?.instructions, 'string')
    assert.equal(typeof result.context?.dynamic, 'string')
    assert.equal(result.prompt, renderContext(result.context))
    assert.match(result.prompt, /NDA Harness SDD is installed/)
    assert.match(result.prompt, /You are the isolated implementer/)
    assert.match(result.prompt, /One small setting/)
    assert.equal(host.activations.length, 1)
    assert.equal(host.activations[0].prompt[0].text, result.prompt)
    const rebuilt = buildContext('implementer', {
      root: repo, taskId: 't-live', revision: init.revision, stage: init.stage || 'spec_drafting',
      gitHead: git(repo, ['rev-parse', 'HEAD']).stdout.trim(),
    })
    assert.equal(result.context.core, rebuilt.core)
    assert.equal(result.context.instructions, rebuilt.instructions)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live reviewer handoff never includes the spec-author conversation', async () => {
  const { apply } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    initTask(repo, 't-live', 'User wants one small setting.')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/spec.md'), '# Setting\n\nOne small setting.\n')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/author-conversation.md'),
      'AUTHOR_SECRET_REASONING: I considered a factory and a plugin bus.\n')
    const host = liveHost(repo)
    apply(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    for (const role of ['spec-reviewer', 'implementation-reviewer']) {
      const revision = JSON.parse(readFileSync(join(repo, '.nda-harness/tasks/t-live/state.json'), 'utf8')).revision
      const result = await handoff.execute({
        task_id: 't-live', role, assignment_id: `asg-${role}`, expected_revision: revision,
      }, liveExec(repo))
      assert.equal(typeof result.context?.dynamic, 'string')
      const blob = [result.prompt, result.context?.core, result.context?.instructions, result.context?.dynamic].join('\n')
      assert.doesNotMatch(blob, /AUTHOR_SECRET_REASONING/)
      assert.match(blob, /One small setting/)
      assert.equal(host.activations.at(-1).prompt[0].text, result.prompt)
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live sameStaticPrefix holds across tasks for the same role', async () => {
  const { apply } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    const firstInit = initTask(repo, 't-live-a', 'User wants one small setting.')
    const secondInit = initTask(repo, 't-live-b', 'Different intent')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live-a/spec.md'), '# Setting\n\nOne small setting.\n')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live-b/spec.md'), '# Other\n')
    const host = liveHost(repo)
    apply(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-live-a', role: 'implementer', assignment_id: 'asg-t1', expected_revision: firstInit.revision,
    }, liveExec(repo))
    const second = await handoff.execute({
      task_id: 't-live-b', role: 'implementer', assignment_id: 'asg-t2', expected_revision: secondInit.revision,
    }, liveExec(repo))
    assert.equal(first.context.core, second.context.core)
    assert.equal(first.context.instructions, second.context.instructions)
    assert.notEqual(first.context.dynamic, second.context.dynamic)
    assert.equal(first.prompt.startsWith(first.context.core + '\n\n' + first.context.instructions), true)
    assert.equal(second.prompt.startsWith(second.context.core + '\n\n' + second.context.instructions), true)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live Host activates required skills and persists the task lock', async () => {
  const { apply } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    const original = join(repo, 'skills-lock.json')
    writeFileSync(original, JSON.stringify({
      version: 2,
      skills: { demo: { source: 'local', sourceType: 'local', computedHash: 'abc' } },
    }) + '\n')
    const before = readFileSync(original)
    const init = initTask(repo, 't-live', 'User wants one small setting.')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/spec.md'), '# Setting\n\nOne small setting.\n')
    const statePath = join(repo, '.nda-harness/tasks/t-live/state.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    state.stage = 'spec_review'
    writeFileSync(statePath, JSON.stringify(state))
    const host = liveHost(repo)
    apply(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const result = await handoff.execute({
      task_id: 't-live', role: 'spec-reviewer', expected_revision: init.revision,
    }, liveExec(repo))
    assert.equal(result.status, 'ok', result.reason)
    const lockPath = join(repo, '.nda-harness/tasks/t-live/skills-lock.json')
    assert.equal(existsSync(lockPath), true, 'Host must persist the task skill lock on first activation')
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.equal(lock.schema_version, 1)
    for (const skillId of ['sdd-workflow', 'sdd-reviewer']) {
      const entry = lock.skills[skillId]
      assert.equal(typeof entry.source, 'string')
      assert.equal(typeof entry.revision, 'string')
      assert.match(String(entry.digest), /^sha256:[0-9a-f]{64}$/)
      assert.equal(entry.sourceType, 'local')
    }
    assert.equal(lock.skills['ui-ux-pro-max'], undefined)
    assert.equal(readFileSync(original).equals(before), true)
    assert.match(result.prompt, /sdd-reviewer/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live Host keeps the task lock when a newer local revision appears', async () => {
  const { apply } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    const init = initTask(repo, 't-live', 'User wants one small setting.')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/spec.md'), '# Setting\n\nOne small setting.\n')
    const statePath = join(repo, '.nda-harness/tasks/t-live/state.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    state.stage = 'spec_review'
    writeFileSync(statePath, JSON.stringify(state))
    const host = liveHost(repo)
    apply(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const first = await handoff.execute({
      task_id: 't-live', role: 'spec-reviewer', assignment_id: 'asg-lock', expected_revision: init.revision,
    }, liveExec(repo))
    assert.equal(first.status, 'ok', first.reason)
    const lockPath = join(repo, '.nda-harness/tasks/t-live/skills-lock.json')
    const locked = JSON.parse(readFileSync(lockPath, 'utf8'))
    const revision = locked.skills['sdd-reviewer'].revision
    const digest = locked.skills['sdd-reviewer'].digest
    mkdirSync(join(repo, '.nda-harness/skills/sdd-reviewer'), { recursive: true })
    writeFileSync(join(repo, '.nda-harness/skills/sdd-reviewer/SKILL.md'), '# newer reviewer skill\n')
    writeFileSync(join(repo, '.nda-harness/skills-lock.json'), JSON.stringify({
      schema_version: 1,
      skills: {
        'sdd-reviewer': {
          source: join(repo, '.nda-harness/skills/sdd-reviewer'),
          sourceType: 'local',
          revision: 'rev-new-2',
          digest: 'sha256:' + 'ab'.repeat(32),
          path: join(repo, '.nda-harness/skills/sdd-reviewer'),
        },
      },
    }))
    const liveRevision = JSON.parse(readFileSync(statePath, 'utf8')).revision
    const second = await handoff.execute({
      task_id: 't-live', role: 'spec-reviewer', assignment_id: 'asg-lock-2', expected_revision: liveRevision,
    }, liveExec(repo))
    assert.equal(second.status, 'ok')
    const again = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.equal(again.skills['sdd-reviewer'].revision, revision)
    assert.equal(again.skills['sdd-reviewer'].digest, digest)
    assert.match(second.prompt, new RegExp(revision.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.doesNotMatch(second.prompt, /rev-new-2/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live Host records an optional skill only when the agent selects it', async () => {
  const { apply } = await import('../../plugin/dsh/workflow.js')
  const repo = makeRepo()
  try {
    mkdirSync(join(repo, '.nda-harness/skills/ui-ux-pro-max'), { recursive: true })
    writeFileSync(join(repo, '.nda-harness/skills/ui-ux-pro-max/SKILL.md'), '# UI skill\n')
    const init = initTask(repo, 't-live', 'User wants one small setting.')
    writeFileSync(join(repo, '.nda-harness/tasks/t-live/spec.md'), '# Setting\n\nOne small setting.\n')
    const host = liveHost(repo)
    apply(host.ctx)
    const handoff = host.tools.find(tool => tool.name === 'nda_handoff')
    const skipped = await handoff.execute({
      task_id: 't-live', role: 'implementer', assignment_id: 'asg-opt-0', expected_revision: init.revision,
    }, liveExec(repo))
    assert.equal(skipped.status, 'ok', skipped.reason)
    let lock = JSON.parse(readFileSync(join(repo, '.nda-harness/tasks/t-live/skills-lock.json'), 'utf8'))
    assert.equal(lock.skills['ui-ux-pro-max'], undefined)
    const liveRevision = JSON.parse(readFileSync(join(repo, '.nda-harness/tasks/t-live/state.json'), 'utf8')).revision
    const selected = await handoff.execute({
      task_id: 't-live', role: 'implementer', assignment_id: 'asg-opt-1', expected_revision: liveRevision,
      optional_skills: ['ui-ux-pro-max'],
    }, liveExec(repo))
    assert.equal(selected.status, 'ok', selected.reason)
    lock = JSON.parse(readFileSync(join(repo, '.nda-harness/tasks/t-live/skills-lock.json'), 'utf8'))
    assert.equal(lock.skills['ui-ux-pro-max'].sourceType, 'local')
    assert.match(selected.prompt, /ui-ux-pro-max/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

function liveContextHost(repo) {
  const handlers = {}
  const contexts = []
  const ctx = {
    on(event, handler) { handlers[event] = handler; return () => {} },
    get(name) {
      if (name === 'systemPrompt') {
        return {
          context(entry) { contexts.push(entry); return () => {} },
        }
      }
      return undefined
    },
    effect(fn) { fn(); return () => {} },
  }
  const session = { id: 'sess-live', header: { cwd: repo } }
  const agent = { id: 'sess-live', session }
  return { ctx, handlers, contexts, session, agent }
}

function livePreStep(agent) {
  return {
    agent,
    messages: [],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
    modelSelection: { provider: 'probe', model: 'probe-fake' },
  }
}

test('live session/event compaction/start checkpoints task, revision, Git HEAD, and skill lock', async () => {
  const { apply, lastCheckpoint } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    writeFileSync(join(repo, '.nda-harness/tasks/t1/skills-lock.json'), JSON.stringify({
      schema_version: 1,
      skills: {
        'sdd-reviewer': {
          source: join(repo, 'plugin-skills-sdd-reviewer'),
          sourceType: 'local',
          revision: 'rev-locked-1',
          digest: 'sha256:' + 'cd'.repeat(32),
        },
      },
    }))
    const host = liveContextHost(repo)
    apply(host.ctx)
    assert.equal(typeof host.handlers['session/event'], 'function')
    host.handlers['session/event'](host.session, { type: 'compaction/start' })
    const checkpoint = lastCheckpoint('sess-live')
    assert.equal(checkpoint?.event, 'compaction/start')
    assert.equal(checkpoint.taskId, 't1')
    assert.equal(checkpoint.revision, 4)
    assert.equal(checkpoint.gitHead, git(repo, ['rev-parse', 'HEAD']).stdout.trim())
    assert.equal(checkpoint.skillLock['sdd-reviewer'].revision, 'rev-locked-1')
    assert.equal(checkpoint.skillLock['sdd-reviewer'].digest, 'sha256:' + 'cd'.repeat(32))
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live agent/pre-step restores only dynamic context for the next step', async () => {
  const { apply, lastCheckpoint, lastRestored } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    writeFileSync(join(repo, '.nda-harness/tasks/t1/skills-lock.json'), JSON.stringify({
      schema_version: 1,
      skills: {
        'sdd-reviewer': {
          source: 'plugin/skills/sdd-reviewer',
          sourceType: 'local',
          revision: 'rev-locked-1',
          digest: 'sha256:' + 'cd'.repeat(32),
        },
      },
    }))
    const host = liveContextHost(repo)
    apply(host.ctx)
    const before = (await import('../../plugin/dsh/context.js')).buildContext('orchestrator', snapshotFor(repo))
    host.handlers['session/event'](host.session, { type: 'compaction/start' })
    assert.equal(lastCheckpoint('sess-live')?.taskId, 't1')
    let nextCalled = false
    const decision = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      nextCalled = true
      return { kind: 'enter', messages: [] }
    })
    assert.equal(nextCalled, true)
    assert.equal(decision.kind, 'enter')
    const restored = lastRestored('sess-live')
    assert.equal(restored.status, 'ok')
    assert.equal(restored.core, before.core)
    assert.equal(restored.instructions, before.instructions)
    assert.match(restored.dynamic, /Task: t1/)
    assert.match(restored.dynamic, /Revision: 4/)
    assert.match(restored.dynamic, /rev-locked-1/)
    assert.equal(host.contexts.length >= 1, true)
    const nextStepText = host.contexts[0].text({ session: host.session })
    assert.equal(nextStepText, restored.dynamic)
    assert.doesNotMatch(nextStepText, /NDA Harness SDD is installed/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live agent/pre-step blocks restore when Git or state no longer match the checkpoint', async () => {
  const { apply, lastRestored } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const host = liveContextHost(repo)
    apply(host.ctx)
    host.handlers['session/event'](host.session, { type: 'compaction/start' })
    writeFileSync(join(repo, 'README.md'), 'changed after compact\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['commit', '-qm', 'progress'])
    const gitDecision = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      return { kind: 'enter', messages: [] }
    })
    assert.equal(gitDecision.kind, 'reject')
    assert.equal(lastRestored('sess-live')?.status, 'blocked')

    const repo2 = makeRepo()
    try {
      const host2 = liveContextHost(repo2)
      apply(host2.ctx)
      host2.handlers['session/event'](host2.session, { type: 'compaction/start' })
      const state = JSON.parse(readFileSync(join(repo2, '.nda-harness/tasks/t1/state.json'), 'utf8'))
      state.revision = 9
      writeFileSync(join(repo2, '.nda-harness/tasks/t1/state.json'), JSON.stringify(state))
      const stateDecision = await host2.handlers['agent/pre-step'](livePreStep(host2.agent), async () => {
        return { kind: 'enter', messages: [] }
      })
      assert.equal(stateDecision.kind, 'reject')
      assert.equal(lastRestored('sess-live')?.status, 'blocked')
    } finally {
      rmSync(repo2, { recursive: true, force: true })
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live later pre-step proceeds after restore even if Git or state then change', async () => {
  const { apply, lastCheckpoint, lastRestored } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const host = liveContextHost(repo)
    apply(host.ctx)
    host.handlers['session/event'](host.session, { type: 'compaction/start' })
    const first = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      return { kind: 'enter', messages: [] }
    })
    assert.equal(first.kind, 'enter')
    assert.equal(lastRestored('sess-live')?.status, 'ok')
    assert.equal(lastCheckpoint('sess-live'), null)

    writeFileSync(join(repo, 'README.md'), 'work continued after restore\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['commit', '-qm', 'continue'])
    const state = JSON.parse(readFileSync(join(repo, '.nda-harness/tasks/t1/state.json'), 'utf8'))
    state.revision = 5
    writeFileSync(join(repo, '.nda-harness/tasks/t1/state.json'), JSON.stringify(state))

    let nextCalled = false
    const later = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      nextCalled = true
      return { kind: 'enter', messages: [] }
    })
    assert.equal(later.kind, 'enter')
    assert.equal(nextCalled, true)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live blocked restore consumes the checkpoint so the session is not bricked', async () => {
  const { apply, lastCheckpoint } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const host = liveContextHost(repo)
    apply(host.ctx)
    host.handlers['session/event'](host.session, { type: 'compaction/start' })
    writeFileSync(join(repo, 'README.md'), 'changed before restore\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['commit', '-qm', 'mismatch'])
    const blocked = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      return { kind: 'enter', messages: [] }
    })
    assert.equal(blocked.kind, 'reject')
    assert.equal(lastCheckpoint('sess-live'), null)

    let nextCalled = false
    const later = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      nextCalled = true
      return { kind: 'enter', messages: [] }
    })
    assert.equal(later.kind, 'enter')
    assert.equal(nextCalled, true)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('live post-compaction restore finds a nested repo when the session cwd is the parent workspace', async () => {
  const { apply, lastCheckpoint, lastRestored } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  const workspace = mkdtempSync(join(tmpdir(), 'nda-context-workspace-'))
  try {
    const nested = join(workspace, 'project')
    spawnSync('cp', ['-R', repo, nested], { encoding: 'utf8' })
    mkdirSync(join(workspace, '.nda-harness'), { recursive: true })
    writeFileSync(join(workspace, '.nda-harness/session-tasks.json'), JSON.stringify({
      'sess-live': 't1',
    }))
    const host = liveContextHost(workspace)
    apply(host.ctx)
    host.handlers['session/event'](host.session, { type: 'compaction/start' })
    const checkpoint = lastCheckpoint('sess-live')
    assert.equal(checkpoint?.taskId, 't1')
    assert.equal(checkpoint.root, nested)
    assert.equal(checkpoint.revision, 4)
    assert.equal(checkpoint.gitHead, git(nested, ['rev-parse', 'HEAD']).stdout.trim())
    let nextCalled = false
    const decision = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      nextCalled = true
      return { kind: 'enter', messages: [] }
    })
    assert.equal(decision.kind, 'enter')
    assert.equal(nextCalled, true)
    assert.equal(lastRestored('sess-live')?.status, 'ok')
    assert.match(String(lastRestored('sess-live')?.dynamic || ''), /Revision: 4/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('live pre-step restores on the same step when compaction checkpoints inside next()', async () => {
  const { apply, lastRestored } = await import('../../plugin/dsh/context.js')
  const repo = makeRepo()
  try {
    const host = liveContextHost(repo)
    apply(host.ctx)
    let nextCalled = false
    const decision = await host.handlers['agent/pre-step'](livePreStep(host.agent), async () => {
      nextCalled = true
      host.handlers['session/event'](host.session, { type: 'compaction/start' })
      return { kind: 'enter', messages: [] }
    })
    assert.equal(nextCalled, true)
    assert.equal(decision.kind, 'enter')
    assert.equal(lastRestored('sess-live')?.status, 'ok')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('production L1 Decision Direct MCP and parallel write stay disabled', async () => {
  const context = await import('../../plugin/dsh/context.js')
  const decision = await import('../../plugin/dsh/decision.js')
  const delegation = await import('../../plugin/dsh/delegation.js')
  assert.equal(context.PRODUCTION.l1, false)
  assert.equal(context.PRODUCTION.decision, false)
  assert.equal(context.PRODUCTION.directMcp, false)
  assert.equal(context.PRODUCTION.parallelWrite, false)
  assert.equal(decision.PRODUCTION.enableDecision, false)
  assert.equal(delegation.PRODUCTION.parallelWrite, false)
})
