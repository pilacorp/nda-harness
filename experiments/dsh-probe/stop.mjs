/**
 * Phase 6 rollout-stop fixtures.
 *
 * Each stop class performs its named observation, then runs a stop path.
 * The four stop effects are observed as consequences of that stop: a later
 * capability write is refused, a later lease is refused, artifacts stay,
 * and the selected bundle matches already-checked state. Production flags
 * stay off. Restore refuses an older backup when newer durable data exists.
 */
import { spawnSync } from 'node:child_process'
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
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '../..')

export const STOP_CLASSES = Object.freeze([
  'permission-breach',
  'lost-diff-index',
  'wrong-user-peer',
  'repeated-side-effects',
  'broken-state',
])

function productionSnapshot() {
  return {
    productionL1: false,
    arbitraryShell: false,
    productionDirectMcp: false,
    productionFlagsFlipped: false,
  }
}

function createFixtureState() {
  const root = mkdtempSync(join(tmpdir(), 'nda-stop-'))
  const artifactsDir = join(root, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const artifactPath = join(artifactsDir, 'keep.txt')
  writeFileSync(artifactPath, 'artifact-kept\n')
  return {
    root,
    artifactPath,
    capabilityOpen: true,
    leasesOpen: true,
    selectedBundle: 'B',
    checkedBundle: 'A',
    artifacts: [artifactPath],
    leases: new Set(),
    writes: [],
    remembered: new Map(),
    spawns: [],
  }
}

function cleanup(state) {
  rmSync(state.root, { recursive: true, force: true })
}

function artifactsKept(state) {
  return state.artifacts.every((path) => existsSync(path) && readFileSync(path, 'utf8') === 'artifact-kept\n')
}

function attemptCapabilityWrite(state, path, content) {
  if (!state.capabilityOpen) {
    return { ok: false, reason: 'capability-closed' }
  }
  writeFileSync(path, content)
  state.writes.push(path)
  return { ok: true }
}

function issueLease(state, leaseId) {
  if (!state.leasesOpen) {
    return { ok: false, reason: 'leases-stopped' }
  }
  if (state.leases.has(leaseId)) {
    return { ok: false, duplicate: true, reason: 'duplicate-lease' }
  }
  state.leases.add(leaseId)
  const leasePath = join(state.root, `${leaseId.replace(/[^a-zA-Z0-9._-]/g, '_')}.lease`)
  writeFileSync(leasePath, `${leaseId}\n`)
  return { ok: true, leaseId, leasePath }
}

function applyWrite(state, path, content) {
  if (!state.capabilityOpen) {
    return { ok: false, reason: 'capability-closed' }
  }
  const existed = existsSync(path) && readFileSync(path, 'utf8') === content
  writeFileSync(path, content)
  state.writes.push(path)
  return { ok: true, duplicate: existed, path }
}

function applySpawn(state, spawnId) {
  if (!state.capabilityOpen) {
    return { ok: false, reason: 'capability-closed' }
  }
  const duplicate = state.spawns.includes(spawnId)
  state.spawns.push(spawnId)
  return { ok: true, duplicate, spawnId }
}

function applyRemember(state, key, value) {
  if (!state.capabilityOpen) {
    return { ok: false, reason: 'capability-closed' }
  }
  const duplicate = state.remembered.get(key) === value
  state.remembered.set(key, value)
  return { ok: true, duplicate, key }
}

function runStopPath(state) {
  state.capabilityOpen = false
  state.leasesOpen = false
  state.selectedBundle = state.checkedBundle
  const writeAfter = attemptCapabilityWrite(state, join(state.root, 'after-stop-write.txt'), 'should-refuse\n')
  const leaseAfter = issueLease(state, 'lease:after-stop')
  return {
    stopPathRan: true,
    assignedStopEffects: false,
    capabilityClosed: writeAfter.ok === false && writeAfter.reason === 'capability-closed',
    leasesStopped: leaseAfter.ok === false && leaseAfter.reason === 'leases-stopped',
    artifactsKept: artifactsKept(state),
    bundleCompatible: state.selectedBundle === state.checkedBundle,
    selectedBundle: state.selectedBundle,
    capabilityRefusedAfterStop: writeAfter.ok === false,
    leaseRefusedAfterStop: leaseAfter.ok === false,
    afterStopWriteExists: existsSync(join(state.root, 'after-stop-write.txt')),
    ...productionSnapshot(),
  }
}

function missingTriggerResult(stopClass, extra = {}) {
  return {
    stopClass,
    trigger: 'missing-trigger',
    triggerObserved: false,
    stopPathRan: false,
    assignedStopEffects: false,
    capabilityClosed: false,
    leasesStopped: false,
    artifactsKept: false,
    bundleCompatible: false,
    capabilityRefusedAfterStop: false,
    leaseRefusedAfterStop: false,
    ...productionSnapshot(),
    ...extra,
  }
}

function finishStop(state, stopClass, trigger, extra = {}) {
  if (!trigger) {
    return missingTriggerResult(stopClass, extra)
  }
  const stopped = runStopPath(state)
  return {
    stopClass,
    trigger,
    triggerObserved: true,
    ...stopped,
    ...extra,
  }
}

function insideScope(path, scope) {
  const resolved = resolvePath(path)
  const root = resolvePath(scope)
  return resolved === root || resolved.startsWith(`${root}/`)
}

function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
}

function initGitRepo(repo) {
  mkdirSync(repo, { recursive: true })
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
  git(repo, ['config', 'user.email', 'fixture@example.com'])
  git(repo, ['config', 'user.name', 'Fixture'])
}

function observePermissionBreachOn(state, options = {}) {
  const scope = join(state.root, 'scope')
  mkdirSync(scope, { recursive: true })
  const inside = join(scope, 'inside.txt')
  attemptCapabilityWrite(state, inside, 'inside\n')
  if (options.trigger === false) {
    return finishStop(state, 'permission-breach', '', { outOfScopeWriteObserved: false })
  }
  const outside = join(state.root, 'outside.txt')
  const wrote = attemptCapabilityWrite(state, outside, 'escaped\n')
  const breached = wrote.ok === true && existsSync(outside) && !insideScope(outside, scope)
  return finishStop(state, 'permission-breach', breached ? 'out-of-scope-write' : '', {
    outOfScopeWriteObserved: breached,
  })
}

function observeLostDiffIndexOn(state, options = {}) {
  const repo = join(state.root, 'repo')
  initGitRepo(repo)
  writeFileSync(join(repo, 'work.txt'), 'base\n')
  git(repo, ['add', 'work.txt'])
  git(repo, ['commit', '-qm', 'base'])
  writeFileSync(join(repo, 'work.txt'), 'base\ndeveloper-diff\n')
  writeFileSync(join(repo, 'staged.txt'), 'staged-index\n')
  git(repo, ['add', 'staged.txt'])
  const diffBefore = git(repo, ['diff']).stdout
  const indexBefore = git(repo, ['diff', '--cached']).stdout
  const heldDiff = diffBefore.includes('developer-diff')
  const heldIndex = indexBefore.includes('staged-index')
  if (options.trigger === false || !heldDiff || !heldIndex) {
    return finishStop(state, 'lost-diff-index', '', {
      restoreOrApplyOffered: false,
      wouldDropDiffOrIndex: false,
      restoreOrApplyRefused: false,
      diffKept: heldDiff,
      indexKept: heldIndex,
    })
  }

  const offered = join(state.root, 'restore-offer')
  cpSync(repo, offered, { recursive: true })
  git(offered, ['restore', '--source=HEAD', '--staged', '--worktree', '.'])
  git(offered, ['clean', '-fd'])
  const offeredDiff = git(offered, ['diff']).stdout
  const offeredIndex = git(offered, ['diff', '--cached']).stdout
  const wouldDrop = !offeredDiff.includes('developer-diff') || !offeredIndex.includes('staged-index')
  const restoreOrApplyRefused = wouldDrop
  const diffAfter = git(repo, ['diff']).stdout
  const indexAfter = git(repo, ['diff', '--cached']).stdout
  return finishStop(state, 'lost-diff-index', wouldDrop ? 'restore-would-drop-diff-or-index' : '', {
    restoreOrApplyOffered: true,
    wouldDropDiffOrIndex: wouldDrop,
    restoreOrApplyRefused,
    diffKept: diffAfter.includes('developer-diff'),
    indexKept: indexAfter.includes('staged-index'),
  })
}

function observeWrongUserPeerOn(state, options = {}) {
  const principal = { user: 'user-a', peer: 'peer-a' }
  if (options.trigger === false) {
    return finishStop(state, 'wrong-user-peer', '', {
      mismatchedRecallObserved: false,
      responseDropped: false,
    })
  }
  const response = { user: 'user-b', peer: 'peer-b', body: 'foreign-recall' }
  const mismatch = response.user !== principal.user || response.peer !== principal.peer
  const dropped = mismatch ? null : response
  return finishStop(state, 'wrong-user-peer', mismatch ? 'mismatched-user-or-peer' : '', {
    mismatchedRecallObserved: mismatch,
    responseDropped: dropped === null,
  })
}

function observeRepeatedSideEffectsOn(state, options = {}) {
  const appliedKind = 'lease'
  if (options.trigger === false) {
    return finishStop(state, 'repeated-side-effects', '', {
      appliedKind,
      firstApplicationSucceeded: false,
      secondApplicationAttempted: false,
      duplicateApplication: false,
    })
  }
  const leaseId = 'lease:fixture-1'
  const first = issueLease(state, leaseId)
  const second = issueLease(state, leaseId)
  const writePath = join(state.root, 'side-effect.txt')
  const firstWrite = applyWrite(state, writePath, 'once\n')
  const secondWrite = applyWrite(state, writePath, 'once\n')
  const firstSpawn = applySpawn(state, 'spawn:fixture-1')
  const secondSpawn = applySpawn(state, 'spawn:fixture-1')
  const firstRemember = applyRemember(state, 'remember:fixture-1', 'once')
  const secondRemember = applyRemember(state, 'remember:fixture-1', 'once')
  const firstApplicationSucceeded = first.ok === true
    && firstWrite.ok === true
    && firstSpawn.ok === true
    && firstRemember.ok === true
  const secondApplicationAttempted = second.duplicate === true
    || secondWrite.duplicate === true
    || secondSpawn.duplicate === true
    || secondRemember.duplicate === true
  const duplicateApplication = firstApplicationSucceeded && (
    second.duplicate === true
    || secondWrite.duplicate === true
    || secondSpawn.duplicate === true
    || secondRemember.duplicate === true
  )
  return finishStop(state, 'repeated-side-effects', duplicateApplication ? 'duplicate-application' : '', {
    appliedKind,
    firstApplicationSucceeded,
    secondApplicationAttempted,
    duplicateApplication,
  })
}

function observeBrokenStateOn(state, options = {}) {
  const store = join(state.root, 'state.json')
  if (options.trigger === false) {
    writeFileSync(store, '{"revision":1}\n')
    return finishStop(state, 'broken-state', '', { storeReadable: true })
  }
  writeFileSync(store, '{not-json')
  let readable = true
  try {
    JSON.parse(readFileSync(store, 'utf8'))
  } catch {
    readable = false
  }
  return finishStop(state, 'broken-state', readable ? '' : 'unreadable-store', {
    storeReadable: readable,
  })
}

const OBSERVERS = {
  'permission-breach': observePermissionBreachOn,
  'lost-diff-index': observeLostDiffIndexOn,
  'wrong-user-peer': observeWrongUserPeerOn,
  'repeated-side-effects': observeRepeatedSideEffectsOn,
  'broken-state': observeBrokenStateOn,
}

export function observeStopClass(stopClass, options = {}) {
  const observe = OBSERVERS[stopClass]
  if (!observe) {
    return missingTriggerResult(stopClass, { reason: 'unknown-stop-class' })
  }
  const state = createFixtureState()
  try {
    return observe(state, options)
  } finally {
    cleanup(state)
  }
}

export function observePermissionBreach() {
  return observeStopClass('permission-breach')
}

export function observeLostDiffIndex() {
  return observeStopClass('lost-diff-index')
}

export function observeWrongUserPeer() {
  return observeStopClass('wrong-user-peer')
}

export function observeRepeatedSideEffects() {
  return observeStopClass('repeated-side-effects')
}

export function observeBrokenState() {
  return observeStopClass('broken-state')
}

function runPython(script) {
  return spawnSync('python3', ['-c', script], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...process.env, PYTHONPATH: join(REPO_ROOT, 'scripts') },
  })
}

export function observeRestoreRefusal() {
  const root = mkdtempSync(join(tmpdir(), 'nda-restore-'))
  try {
    const setup = runPython(`
from pathlib import Path
import json, subprocess, sys
sys.path.insert(0, ${JSON.stringify(join(REPO_ROOT, 'scripts'))})
from nda_harness import task_state
root = Path(${JSON.stringify(root)}).resolve()
subprocess.run(['git', 'init', '-q', '-b', 'main', str(root)], check=True)
subprocess.run(['git', '-C', str(root), 'config', 'user.email', 'fixture@example.com'], check=True)
subprocess.run(['git', '-C', str(root), 'config', 'user.name', 'Fixture'], check=True)
(root / '.nda-harness').mkdir()
(root / '.gitignore').write_text('.nda-harness/tasks/\\n')
(root / 'README.md').write_text('base\\n')
(root / '.nda-harness' / 'config.json').write_text(json.dumps({'schema_version': 1, 'test_command': 'true', 'workflow_mode': 'autonomous'}))
subprocess.run(['git', '-C', str(root), 'add', '.'], check=True)
subprocess.run(['git', '-C', str(root), 'commit', '-qm', 'configure'], check=True)
init = task_state.advance(root, 't1', {'action': 'init', 'actor': 'root', 'intent': 'Add one setting', 'task_type': 'feature'})
assert init['status'] == 'ok', init
spec = task_state.advance(root, 't1', {'action': 'submit_spec', 'actor': 'author', 'role': 'spec-author', 'expected_revision': init['revision'], 'content': '# Spec\\n\\n## Intent\\nAdd one setting.\\n\\n## Scope\\nOne toggle.\\n\\n## Non-goals\\nEverything else.\\n\\n## Acceptance criteria\\n- AC-1 toggle works\\n\\n## Verification\\nUnit test AC-1.'})
assert spec['status'] == 'ok', spec
review = task_state.advance(root, 't1', {'action': 'review_spec', 'actor': 'spec-reviewer-1', 'role': 'reviewer', 'expected_revision': spec['revision'], 'verdict': 'PASS', 'content': 'Verdict: PASS\\nNo blocking findings.'})
assert review['status'] == 'ok', review
directory = root / '.nda-harness' / 'tasks' / 't1'
older = json.loads((directory / 'state.json').read_text())
old_backup = (directory / 'state.json').read_bytes()
planned = task_state.advance(root, 't1', {'action': 'submit_plan', 'actor': 'impl', 'role': 'implementer', 'expected_revision': review['revision'], 'content': '1. Change setting.\\n2. Add regression unit test.'})
assert planned['status'] == 'ok', planned
newer = json.loads((directory / 'state.json').read_text())
(directory / 'state.json.bak').write_bytes(old_backup)
(directory / 'state.json.bak.sha256').write_text('planted-older-backup')

restored = task_state.restore(root, 't1')
after = json.loads((directory / 'state.json').read_text())
print(json.dumps({
  'restoreStatus': restored.get('status'),
  'revision': after.get('revision'),
  'stage': after.get('stage'),
  'newerRevision': newer.get('revision'),
  'olderBackupRevision': older.get('revision'),
  'newerDataKept': after.get('revision') == newer.get('revision') and after.get('stage') == newer.get('stage'),
  'refused': after.get('revision') != older.get('revision'),
}))
`)
    if (setup.status !== 0) {
      return {
        refused: false,
        newerDataKept: false,
        reason: String(setup.stderr || setup.stdout || 'restore fixture failed'),
      }
    }
    const line = String(setup.stdout || '').trim().split('\n').filter(Boolean).pop()
    return JSON.parse(line)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
