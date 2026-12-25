"""Task 4B: patch integration, developer-change protection, and conflicts."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))

PLUGIN = ROOT / 'plugin' / 'dsh'


def _git(repo, *args, check=True, input_text=None):
    result = subprocess.run(
        ['git', '-C', str(repo), *args],
        capture_output=True,
        text=True,
        input=input_text,
    )
    if check and result.returncode != 0:
        raise AssertionError(result.stderr or result.stdout or f'git {args} failed')
    return result


class PatchIntegrationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name).resolve() / 'repo'
        self.repo.mkdir()
        _git(self.repo, 'init', '-q', '-b', 'main')
        _git(self.repo, 'config', 'user.email', 'test@example.com')
        _git(self.repo, 'config', 'user.name', 'Test')
        (self.repo / '.nda-harness').mkdir()
        (self.repo / '.gitignore').write_text('.nda-harness/\n')
        (self.repo / 'README.md').write_text('base\n')
        (self.repo / 'shared.txt').write_text('one\ntwo\nthree\n')
        (self.repo / 'keep.txt').write_text('keep\n')
        _git(self.repo, 'add', '.')
        _git(self.repo, 'commit', '-qm', 'base')
        self.base = _git(self.repo, 'rev-parse', 'HEAD').stdout.strip()

    def patch_from(self, mutate):
        copy = Path(tempfile.mkdtemp(prefix='nda-patch-src-'))
        self.addCleanup(lambda: shutil.rmtree(copy, ignore_errors=True))
        shutil.copytree(self.repo, copy, dirs_exist_ok=True, symlinks=True)
        _git(copy, 'reset', '--hard', 'HEAD')
        _git(copy, 'clean', '-fd')
        mutate(copy)
        _git(copy, 'add', '-A')
        diff = _git(copy, 'diff', '--cached', '--binary', 'HEAD').stdout
        self.assertTrue(diff.strip(), 'fixture patch must not be empty')
        return diff

    def agent_patch(self, diff, *, patch_id='p1', source='agent', agent_id='impl-a', scope=None):
        return {
            'id': patch_id,
            'source': source,
            'agent_id': agent_id,
            'scope': list(scope or []),
            'diff': diff,
        }

    def index_blob(self):
        return _git(self.repo, 'diff', '--cached', '--binary').stdout

    def staged_names(self):
        return _git(self.repo, 'diff', '--cached', '--name-only').stdout

    def porcelain(self):
        return _git(self.repo, 'status', '--porcelain').stdout

    def test_prepare_returns_digest_paths_and_conflicts(self):
        from nda_harness.patch_integration import capture, prepare

        diff = self.patch_from(lambda copy: (copy / 'README.md').write_text('agent\n'))
        current = capture(self.repo)
        result = prepare(self.base, [self.agent_patch(diff, scope=['README.md'])], current)
        self.assertTrue(result['proposal_digest'])
        self.assertIn('README.md', result['paths'])
        self.assertEqual(result['conflicts'], [])
        self.assertEqual(result['status'], 'ready')

    def test_partial_index_unchanged(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        (self.repo / 'shared.txt').write_text('ONE\ntwo\nthree\n')
        _git(self.repo, 'add', 'shared.txt')
        (self.repo / 'shared.txt').write_text('ONE\ntwo\nTHREE\n')
        staged_before = self.index_blob()
        unstaged_before = _git(self.repo, 'diff', '--binary', '--', 'shared.txt').stdout
        self.assertTrue(staged_before.strip())
        self.assertTrue(unstaged_before.strip())

        diff = self.patch_from(lambda copy: (copy / 'README.md').write_text('integrated\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['README.md'])], snapshot)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        self.assertEqual((self.repo / 'README.md').read_text(), 'integrated\n')
        self.assertEqual((self.repo / 'shared.txt').read_text(), 'ONE\ntwo\nTHREE\n')
        self.assertEqual(self.index_blob(), staged_before)
        self.assertEqual(_git(self.repo, 'diff', '--binary', '--', 'shared.txt').stdout, unstaged_before)
        self.assertEqual(self.staged_names().strip(), 'shared.txt')
        self.assertNotIn('README.md', self.staged_names())

    def test_concurrent_edit_invalidates_acceptance(self):
        from nda_harness.patch_integration import (
            accept, apply_checked, capture, prepare,
        )

        (self.repo / 'shared.txt').write_text('one\nDEV\nthree\n')
        diff = self.patch_from(lambda copy: (copy / 'shared.txt').write_text('one\ntwo\nAGENT\n'))
        snapshot = capture(self.repo)
        prepared = prepare(
            self.base,
            [self.agent_patch(diff, scope=['shared.txt'])],
            snapshot,
        )
        self.assertTrue(prepared['conflicts'])
        self.assertTrue(any(item.get('requires_accept') for item in prepared['conflicts']))
        accepted = accept(
            self.repo,
            prepared['proposal_digest'],
            prepared['revision'],
            actor='developer',
        )
        self.assertEqual(accepted['status'], 'accepted', accepted)

        (self.repo / 'shared.txt').write_text('developer edited after accept\n')
        applied = apply_checked(prepared, snapshot)
        self.assertIn(applied['status'], ('invalidated', 'blocked'))
        self.assertTrue(applied.get('kept_patch'))
        self.assertEqual((self.repo / 'shared.txt').read_text(), 'developer edited after accept\n')
        stored = json.loads((self.repo / '.nda-harness' / 'integration' / 'state.json').read_text())
        self.assertNotEqual(stored.get('acceptance', {}).get('status'), 'accepted')

    def test_new_file_colliding_with_untracked(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        (self.repo / 'notes.txt').write_text('developer untracked\n')
        diff = self.patch_from(lambda copy: (copy / 'notes.txt').write_text('agent new file\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['notes.txt'])], snapshot)
        self.assertTrue(prepared['conflicts'])
        applied = apply_checked(prepared, snapshot)
        self.assertNotEqual(applied['status'], 'applied')
        self.assertTrue(applied.get('kept_patch'))
        self.assertEqual((self.repo / 'notes.txt').read_text(), 'developer untracked\n')
        self.assertTrue((self.repo / '.nda-harness' / 'integration' / 'patches').exists())

    def test_rename_applies_without_staging(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        def mutate(copy):
            _git(copy, 'mv', 'keep.txt', 'renamed.txt')

        diff = self.patch_from(mutate)
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['keep.txt', 'renamed.txt'])], snapshot)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        self.assertFalse((self.repo / 'keep.txt').exists())
        self.assertEqual((self.repo / 'renamed.txt').read_text(), 'keep\n')
        self.assertEqual(self.staged_names().strip(), '')
        self.assertIn('renamed.txt', self.porcelain())

    def test_symlink_patch_preserves_mode(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        os.symlink('README.md', self.repo / 'link.txt')
        _git(self.repo, 'add', 'link.txt')
        _git(self.repo, 'commit', '-qm', 'symlink')
        self.base = _git(self.repo, 'rev-parse', 'HEAD').stdout.strip()

        def mutate(copy):
            (copy / 'link.txt').unlink()
            os.symlink('shared.txt', copy / 'link.txt')

        diff = self.patch_from(mutate)
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['link.txt'])], snapshot)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        self.assertTrue((self.repo / 'link.txt').is_symlink())
        self.assertEqual(os.readlink(self.repo / 'link.txt'), 'shared.txt')
        self.assertEqual(self.staged_names().strip(), '')

    def test_binary_patch_applies_uncommitted(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        (self.repo / 'blob.bin').write_bytes(b'\x00\x01\x02binary')
        _git(self.repo, 'add', 'blob.bin')
        _git(self.repo, 'commit', '-qm', 'binary')
        self.base = _git(self.repo, 'rev-parse', 'HEAD').stdout.strip()

        diff = self.patch_from(lambda copy: (copy / 'blob.bin').write_bytes(b'\x00\xff\xfebinary-changed'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['blob.bin'])], snapshot)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        self.assertEqual((self.repo / 'blob.bin').read_bytes(), b'\x00\xff\xfebinary-changed')
        self.assertEqual(self.staged_names().strip(), '')

    def test_mid_apply_failure_across_multiple_files(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        def mutate(copy):
            (copy / 'README.md').write_text('first\n')
            (copy / 'keep.txt').write_text('second\n')

        diff = self.patch_from(mutate)
        snapshot = capture(self.repo)
        prepared = prepare(
            self.base,
            [self.agent_patch(diff, scope=['README.md', 'keep.txt'])],
            snapshot,
        )
        import nda_harness.patch_integration as integration

        original = integration._write_entry

        def fail_second(repo, entry, expected):
            if entry.get('path') == 'keep.txt':
                raise OSError('injected mid-apply failure')
            return original(repo, entry, expected)

        integration._write_entry = fail_second
        try:
            applied = apply_checked(prepared, snapshot)
        finally:
            integration._write_entry = original
        self.assertNotEqual(applied['status'], 'applied')
        self.assertTrue(applied.get('kept_patch'))
        self.assertEqual((self.repo / 'README.md').read_text(), 'base\n')
        self.assertEqual((self.repo / 'keep.txt').read_text(), 'keep\n')
        patch_dir = self.repo / '.nda-harness' / 'integration' / 'patches'
        self.assertTrue(any(patch_dir.glob('*')))

    def test_integrity_failure_exports_patch_without_apply(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        diff = self.patch_from(lambda copy: (copy / 'README.md').write_text('agent\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['README.md'])], snapshot)
        (self.repo / 'README.md').write_text('changed after prepare\n')
        applied = apply_checked(prepared, snapshot)
        self.assertNotEqual(applied['status'], 'applied')
        self.assertTrue(applied.get('exported_patch') or applied.get('kept_patch'))
        self.assertEqual((self.repo / 'README.md').read_text(), 'changed after prepare\n')

    def test_reject_keeps_patch(self):
        from nda_harness.patch_integration import capture, prepare, reject

        (self.repo / 'shared.txt').write_text('developer\n')
        diff = self.patch_from(lambda copy: (copy / 'shared.txt').write_text('agent\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['shared.txt'])], snapshot)
        rejected = reject(
            self.repo,
            prepared['proposal_digest'],
            prepared['revision'],
            actor='developer',
        )
        self.assertEqual(rejected['status'], 'rejected', rejected)
        self.assertTrue(rejected.get('kept_patch'))
        self.assertEqual((self.repo / 'shared.txt').read_text(), 'developer\n')
        patch_dir = self.repo / '.nda-harness' / 'integration' / 'patches'
        self.assertTrue(any(patch_dir.glob('*')))

    def test_agent_conflict_in_scope_can_auto_resolve(self):
        from nda_harness.patch_integration import capture, prepare

        first = self.patch_from(lambda copy: (copy / 'README.md').write_text('from-a\n'))
        second = self.patch_from(lambda copy: (copy / 'keep.txt').write_text('from-b\n'))
        snapshot = capture(self.repo)
        prepared = prepare(
            self.base,
            [
                self.agent_patch(first, patch_id='a', agent_id='impl-a', scope=['README.md']),
                self.agent_patch(second, patch_id='b', agent_id='impl-b', scope=['keep.txt']),
            ],
            snapshot,
        )
        self.assertEqual(prepared['conflicts'], [])
        self.assertEqual(prepared['status'], 'ready')

    def test_unknown_source_conflict_requires_accept(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        (self.repo / 'README.md').write_text('mystery\n')
        diff = self.patch_from(lambda copy: (copy / 'README.md').write_text('agent\n'))
        snapshot = capture(self.repo)
        prepared = prepare(
            self.base,
            [self.agent_patch(diff, source='unknown', scope=['README.md'])],
            snapshot,
        )
        self.assertTrue(any(item.get('requires_accept') for item in prepared['conflicts']))
        applied = apply_checked(prepared, snapshot)
        self.assertNotEqual(applied['status'], 'applied')
        self.assertEqual((self.repo / 'README.md').read_text(), 'mystery\n')

    def test_does_not_stage_commit_or_destroy_developer_state(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        (self.repo / 'keep.txt').write_text('staged keep\n')
        _git(self.repo, 'add', 'keep.txt')
        (self.repo / 'notes-dev.txt').write_text('untracked developer\n')
        head_before = _git(self.repo, 'rev-parse', 'HEAD').stdout.strip()
        staged_before = self.index_blob()
        diff = self.patch_from(lambda copy: (copy / 'README.md').write_text('agent\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['README.md'])], snapshot)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        self.assertEqual(_git(self.repo, 'rev-parse', 'HEAD').stdout.strip(), head_before)
        self.assertEqual(self.index_blob(), staged_before)
        self.assertEqual((self.repo / 'notes-dev.txt').read_text(), 'untracked developer\n')
        self.assertEqual((self.repo / 'keep.txt').read_text(), 'staged keep\n')

    def test_dirty_checkout_cleanup_requires_integration_proof(self):
        script = r'''
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { reserve } from %s
import { createCheckout, cleanupCheckout, markIntegrated, releaseReference, checkoutSnapshot } from %s

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}
const repo = mkdtempSync(join(tmpdir(), 'nda-4b-clean-'))
const storeRoot = mkdtempSync(join(tmpdir(), 'nda-4b-store-'))
spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
git(repo, ['config', 'user.email', 'test@example.com'])
git(repo, ['config', 'user.name', 'Test'])
mkdirSync(join(repo, '.nda-harness'), { recursive: true })
writeFileSync(join(repo, '.gitignore'), '.nda-harness/\n')
writeFileSync(join(repo, 'README.md'), 'base\n')
writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n')
writeFileSync(join(repo, '.nda-harness/config.json'), JSON.stringify({schema_version:1,test_command:'true',workflow_mode:'autonomous'}))
git(repo, ['add', '.'])
git(repo, ['commit', '-qm', 'configure'])
const project = {
  root: repo, storeRoot, sessionId: 'sess-4b', testCommand: 'true',
  lockfile: join(repo, 'package-lock.json'), packageManager: 'npm', setupKnown: true,
}
const assignment = {
  taskId: 'T4B', assignmentId: 'asg-4b', workItemId: 'item-4b', actor: 'dev-a',
  role: 'implementer', write: true, independent: true, scope: ['README.md'],
}
const estimate = {
  independent: true, scopesSeparable: true, benefitExceedsSetup: true,
  permissionsOk: true, diskOk: true, concurrencyOk: true, diskBytes: 1000, setupKnown: true,
}
const reserved = reserve(project, assignment, estimate)
const checkout = createCheckout(project, reserved, assignment)
writeFileSync(join(checkout.path, 'README.md'), 'integrated harness change\n')
releaseReference(project, reserved.leaseId)
const dirty = cleanupCheckout(project, reserved.leaseId)
assert.equal(dirty.removed, false)
assert.equal(dirty.kept, true)
assert.equal(existsSync(checkout.path), true)

markIntegrated(project, reserved.leaseId, { evidence: 'claimed-without-proof' })
const unproven = cleanupCheckout(project, reserved.leaseId)
assert.equal(unproven.removed, false)
assert.equal(existsSync(join(checkout.path, 'README.md')), true)

writeFileSync(join(repo, 'README.md'), 'integrated harness change\n')
const proven = markIntegrated(project, reserved.leaseId, {
  evidence: 'patch-integrated',
  patchPreserved: true,
  checkoutDigest: checkoutSnapshot(checkout.path),
  workspaceDigest: checkoutSnapshot(repo),
})
assert.ok(proven)
const cleaned = cleanupCheckout(project, reserved.leaseId)
assert.equal(cleaned.removed, true, JSON.stringify(cleaned))
assert.equal(existsSync(checkout.path), false)
''' % (
            json.dumps(str(PLUGIN / 'scheduler.js')),
            json.dumps(str(PLUGIN / 'worktree-manager.js')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_host_accept_reject_commands_are_authenticated(self):
        host = (PLUGIN / 'workflow.js').read_text(encoding='utf-8')
        client = (PLUGIN / 'client.js').read_text(encoding='utf-8')
        en = json.loads((PLUGIN / 'locale' / 'en.json').read_text(encoding='utf-8'))
        vi = json.loads((PLUGIN / 'locale' / 'vi.json').read_text(encoding='utf-8'))
        self.assertIn('nda-harness-accept-conflict', host)
        self.assertIn('nda-harness-reject-conflict', host)
        self.assertIn('nda-harness-accept-conflict', client)
        self.assertIn('nda-harness-reject-conflict', client)
        self.assertTrue(en.get('panel', {}).get('acceptConflict'))
        self.assertTrue(vi.get('panel', {}).get('acceptConflict'))
        self.assertIn('proposal_digest', host)
        self.assertRegex(host, r'agent\?\.id|invocation\?\.agent')

        script = r'''
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply, ACCEPT_CONFLICT_COMMAND, REJECT_CONFLICT_COMMAND } from %s

const repo = mkdtempSync(join(tmpdir(), 'nda-4b-host-'))
spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
mkdirSync(join(repo, '.nda-harness', 'integration'), { recursive: true })
writeFileSync(join(repo, '.nda-harness', 'integration', 'state.json'), JSON.stringify({
  revision: 3,
  proposal_digest: 'a'.repeat(64),
  status: 'needs_accept',
  patch_kept: true,
}))
const commands = []
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
      subprocess: {
        async resolveExecutable() { return 'python3' },
        spawn() {
          return {
            done: Promise.resolve({ exitCode: 0 }),
            collected: {
              stdout: { readFrom: () => ({ text: '{}' }) },
              stderr: { readFrom: () => ({ text: '' }) },
            },
          }
        },
      },
}
apply(ctx)
const accept = commands.find(item => item.name === ACCEPT_CONFLICT_COMMAND)
const reject = commands.find(item => item.name === REJECT_CONFLICT_COMMAND)
assert.ok(accept)
assert.ok(reject)
const unauthenticated = await accept.handler({
  args: ['3', 'a'.repeat(64)],
})
assert.equal(unauthenticated.kind, 'error')
assert.match(String(unauthenticated.text), /auth|unauthenticated|session|agent/i)
const stale = await accept.handler({
  args: ['2', 'a'.repeat(64)],
  agent: { id: 'developer', session: { header: { cwd: repo } } },
})
assert.equal(stale.kind, 'error')
assert.match(String(stale.text), /stale|revision|digest/i)
''' % json.dumps(str(PLUGIN / 'workflow.js'))
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_empty_scope_agent_patch_is_not_ready(self):
        from nda_harness.patch_integration import apply_checked, capture, prepare

        diff = self.patch_from(lambda copy: (copy / 'README.md').write_text('agent\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=[])], snapshot)
        self.assertNotEqual(prepared['status'], 'ready')
        self.assertTrue(prepared['conflicts'])
        applied = apply_checked(prepared, snapshot)
        self.assertNotEqual(applied['status'], 'applied')
        self.assertTrue(applied.get('kept_patch'))
        self.assertEqual((self.repo / 'README.md').read_text(), 'base\n')
        patch_dir = self.repo / '.nda-harness' / 'integration' / 'patches'
        self.assertTrue(any(patch_dir.glob('*')))

    def test_developer_conflict_proposes_merge_not_overwrite(self):
        from nda_harness.patch_integration import accept, apply_checked, capture, prepare

        (self.repo / 'shared.txt').write_text('one\nDEV\nthree\n')
        diff = self.patch_from(lambda copy: (copy / 'shared.txt').write_text('one\ntwo\nAGENT\n'))
        snapshot = capture(self.repo)
        prepared = prepare(self.base, [self.agent_patch(diff, scope=['shared.txt'])], snapshot)
        self.assertTrue(any(item.get('requires_accept') for item in prepared['conflicts']))
        proposed = prepared.get('proposed_merge') or prepared.get('proposed_diff') or ''
        self.assertIn('DEV', proposed)
        self.assertIn('AGENT', proposed)
        self.assertNotEqual(prepared.get('proposed_diff'), prepared.get('original_diff'))
        self.assertIn('AGENT', prepared.get('original_diff') or '')
        client = (PLUGIN / 'client.js').read_text(encoding='utf-8')
        self.assertIn('proposed_merge', client)
        accepted = accept(
            self.repo,
            prepared['proposal_digest'],
            prepared['revision'],
            actor='developer',
        )
        self.assertEqual(accepted['status'], 'accepted', accepted)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        merged = (self.repo / 'shared.txt').read_text()
        self.assertIn('DEV', merged)
        self.assertIn('AGENT', merged)
        self.assertEqual(self.staged_names().strip(), '')

    def test_dirty_cleanup_requires_workspace_digest(self):
        script = r'''
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { reserve } from %s
import { createCheckout, cleanupCheckout, markIntegrated, releaseReference, checkoutSnapshot } from %s

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}
const repo = mkdtempSync(join(tmpdir(), 'nda-4b-ws-'))
const storeRoot = mkdtempSync(join(tmpdir(), 'nda-4b-ws-store-'))
spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
git(repo, ['config', 'user.email', 'test@example.com'])
git(repo, ['config', 'user.name', 'Test'])
mkdirSync(join(repo, '.nda-harness'), { recursive: true })
writeFileSync(join(repo, '.gitignore'), '.nda-harness/\n')
writeFileSync(join(repo, 'README.md'), 'base\n')
writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n')
writeFileSync(join(repo, '.nda-harness/config.json'), JSON.stringify({schema_version:1,test_command:'true',workflow_mode:'autonomous'}))
git(repo, ['add', '.'])
git(repo, ['commit', '-qm', 'configure'])
const project = {
  root: repo, storeRoot, sessionId: 'sess-4b-ws', testCommand: 'true',
  lockfile: join(repo, 'package-lock.json'), packageManager: 'npm', setupKnown: true,
}
const assignment = {
  taskId: 'T4B', assignmentId: 'asg-4b-ws', workItemId: 'item-4b-ws', actor: 'dev-a',
  role: 'implementer', write: true, independent: true, scope: ['README.md'],
}
const estimate = {
  independent: true, scopesSeparable: true, benefitExceedsSetup: true,
  permissionsOk: true, diskOk: true, concurrencyOk: true, diskBytes: 1000, setupKnown: true,
}
const reserved = reserve(project, assignment, estimate)
const checkout = createCheckout(project, reserved, assignment)
writeFileSync(join(checkout.path, 'README.md'), 'integrated harness change\n')
releaseReference(project, reserved.leaseId)
markIntegrated(project, reserved.leaseId, {
  evidence: 'patch-integrated',
  patchPreserved: true,
  checkoutDigest: checkoutSnapshot(checkout.path),
})
const missingWorkspace = cleanupCheckout(project, reserved.leaseId)
assert.equal(missingWorkspace.removed, false)
assert.equal(missingWorkspace.kept, true)
assert.equal(existsSync(checkout.path), true)
assert.equal(existsSync(join(checkout.path, 'README.md')), true)

writeFileSync(join(repo, 'README.md'), 'integrated harness change\n')
markIntegrated(project, reserved.leaseId, {
  evidence: 'patch-integrated',
  patchPreserved: true,
  checkoutDigest: checkoutSnapshot(checkout.path),
  workspaceDigest: checkoutSnapshot(repo),
})
const cleaned = cleanupCheckout(project, reserved.leaseId)
assert.equal(cleaned.removed, true, JSON.stringify(cleaned))
assert.equal(existsSync(checkout.path), false)
''' % (
            json.dumps(str(PLUGIN / 'scheduler.js')),
            json.dumps(str(PLUGIN / 'worktree-manager.js')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_host_prepares_applies_and_accepts_live_proposals(self):
        host = (PLUGIN / 'index.js').read_text(encoding='utf-8')
        self.assertIn('prepare', host)
        self.assertIn("['apply', '--project', resolved]", host)
        script = r'''
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply as applyWorkflow, ACCEPT_CONFLICT_COMMAND, REJECT_CONFLICT_COMMAND } from %s
import { integrateReadyPatches } from %s

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}
function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'nda-4b-live-'))
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'Test'])
  mkdirSync(join(repo, '.nda-harness'), { recursive: true })
  writeFileSync(join(repo, '.gitignore'), '.nda-harness/\n')
  writeFileSync(join(repo, 'README.md'), 'base\n')
  writeFileSync(join(repo, 'shared.txt'), 'one\ntwo\nthree\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'base'])
  return repo
}
function patchFor(repo, mutate) {
  const copy = mkdtempSync(join(tmpdir(), 'nda-4b-live-src-'))
  spawnSync('cp', ['-R', repo + '/.', copy], { encoding: 'utf8' })
  git(copy, ['reset', '--hard', 'HEAD'])
  git(copy, ['clean', '-fd'])
  mutate(copy)
  git(copy, ['add', '-A'])
  return git(copy, ['diff', '--cached', '--binary', 'HEAD']).stdout
}

const commands = []
const runtime = %s
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
  subprocess: {
    async resolveExecutable() { return 'python3' },
    spawn(spec) {
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        encoding: 'utf8',
        env: { ...spec.env, PYTHONPATH: runtime },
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
applyWorkflow(ctx)
assert.equal(typeof integrateReadyPatches, 'function')

const independent = makeRepo()
const independentPatch = patchFor(independent, copy => writeFileSync(join(copy, 'README.md'), 'agent\n'))
const ready = await integrateReadyPatches(ctx, independent, {
  base: git(independent, ['rev-parse', 'HEAD']).stdout.trim(),
  patches: [{ id: 'p1', source: 'agent', agent_id: 'impl-a', scope: ['README.md'], diff: independentPatch }],
})
assert.equal(existsSync(join(independent, '.nda-harness', 'integration', 'state.json')), true)
assert.equal(ready.status, 'applied', JSON.stringify(ready))
assert.equal(readFileSync(join(independent, 'README.md'), 'utf8'), 'agent\n')
assert.equal(git(independent, ['diff', '--cached', '--name-only']).stdout.trim(), '')

const conflicted = makeRepo()
writeFileSync(join(conflicted, 'shared.txt'), 'one\nDEV\nthree\n')
const conflictPatch = patchFor(conflicted, copy => writeFileSync(join(copy, 'shared.txt'), 'one\ntwo\nAGENT\n'))
const pending = await integrateReadyPatches(ctx, conflicted, {
  base: git(conflicted, ['rev-parse', 'HEAD']).stdout.trim(),
  patches: [{ id: 'p2', source: 'agent', agent_id: 'impl-a', scope: ['shared.txt'], diff: conflictPatch }],
})
assert.equal(pending.status, 'needs_accept', JSON.stringify(pending))
assert.equal(readFileSync(join(conflicted, 'shared.txt'), 'utf8'), 'one\nDEV\nthree\n')
const state = JSON.parse(readFileSync(join(conflicted, '.nda-harness', 'integration', 'state.json'), 'utf8'))
assert.equal(state.requires_accept, true)
assert.match(String(state.proposed_merge || state.proposed_diff || ''), /DEV/)
assert.match(String(state.proposed_merge || state.proposed_diff || ''), /AGENT/)

const accept = commands.find(item => item.name === ACCEPT_CONFLICT_COMMAND)
const accepted = await accept.handler({
  args: [String(state.revision), state.proposal_digest],
  agent: { id: 'developer', session: { header: { cwd: conflicted } } },
})
assert.equal(accepted.kind, 'success', accepted.text)
const merged = readFileSync(join(conflicted, 'shared.txt'), 'utf8')
assert.match(merged, /DEV/)
assert.match(merged, /AGENT/)
assert.equal(git(conflicted, ['diff', '--cached', '--name-only']).stdout.trim(), '')

const stale = makeRepo()
writeFileSync(join(stale, 'shared.txt'), 'developer\n')
const stalePatch = patchFor(stale, copy => writeFileSync(join(copy, 'shared.txt'), 'agent\n'))
const stalePending = await integrateReadyPatches(ctx, stale, {
  base: git(stale, ['rev-parse', 'HEAD']).stdout.trim(),
  patches: [{ id: 'p3', source: 'agent', agent_id: 'impl-a', scope: ['shared.txt'], diff: stalePatch }],
})
const staleState = JSON.parse(readFileSync(join(stale, '.nda-harness', 'integration', 'state.json'), 'utf8'))
const recorded = spawnSync('python3', ['-m', 'nda_harness.patch_integration', 'accept',
  '--project', stale, '--digest', staleState.proposal_digest, '--revision', String(staleState.revision),
  '--actor', 'developer'], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: runtime } })
assert.equal(recorded.status, 0, recorded.stderr || recorded.stdout)
writeFileSync(join(stale, 'shared.txt'), 'developer edited after accept\n')
const staleApply = await accept.handler({
  args: [String(staleState.revision), staleState.proposal_digest],
  agent: { id: 'developer', session: { header: { cwd: stale } } },
})
assert.equal(staleApply.kind, 'error')
assert.equal(readFileSync(join(stale, 'shared.txt'), 'utf8'), 'developer edited after accept\n')
''' % (
            json.dumps(str(PLUGIN / 'workflow.js')),
            json.dumps(str(PLUGIN / 'index.js')),
            json.dumps(str(PLUGIN / 'runtime')),
        )
        script += r'''

const rejected = makeRepo()
writeFileSync(join(rejected, 'shared.txt'), 'developer\n')
const rejectPatch = patchFor(rejected, copy => writeFileSync(join(copy, 'shared.txt'), 'agent\n'))
await integrateReadyPatches(ctx, rejected, {
  base: git(rejected, ['rev-parse', 'HEAD']).stdout.trim(),
  patches: [{ id: 'p4', source: 'agent', agent_id: 'impl-a', scope: ['shared.txt'], diff: rejectPatch }],
})
const rejectState = JSON.parse(readFileSync(join(rejected, '.nda-harness', 'integration', 'state.json'), 'utf8'))
const reject = commands.find(item => item.name === REJECT_CONFLICT_COMMAND)
const rejectResult = await reject.handler({
  args: [String(rejectState.revision), rejectState.proposal_digest],
  agent: { id: 'developer', session: { header: { cwd: rejected } } },
})
assert.equal(rejectResult.kind, 'success', rejectResult.text)
assert.equal(readFileSync(join(rejected, 'shared.txt'), 'utf8'), 'developer\n')
assert.equal(existsSync(join(rejected, '.nda-harness', 'integration', 'patches')), true)
'''
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_host_collects_checkout_patches_without_incoming_file(self):
        host = (PLUGIN / 'index.js').read_text(encoding='utf-8')
        workflow = (PLUGIN / 'workflow.js').read_text(encoding='utf-8')
        self.assertIn('collectReadyPatches', host)
        self.assertNotIn("if (existsSync(incoming))", workflow)
        script = r'''
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { reserve } from %s
import { createCheckout, releaseReference } from %s
import { apply, collectReadyPatches, integrateReadyPatches } from %s

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}
const repo = mkdtempSync(join(tmpdir(), 'nda-4b-collect-'))
const storeRoot = mkdtempSync(join(tmpdir(), 'nda-4b-collect-store-'))
spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
git(repo, ['config', 'user.email', 'test@example.com'])
git(repo, ['config', 'user.name', 'Test'])
mkdirSync(join(repo, '.nda-harness'), { recursive: true })
writeFileSync(join(repo, '.gitignore'), '.nda-harness/\n')
writeFileSync(join(repo, 'README.md'), 'base\n')
writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n')
writeFileSync(join(repo, '.nda-harness/config.json'), JSON.stringify({schema_version:1,test_command:'true',workflow_mode:'autonomous'}))
git(repo, ['add', '.'])
git(repo, ['commit', '-qm', 'configure'])
const project = {
  root: repo, storeRoot, sessionId: 'sess-4b-collect', testCommand: 'true',
  lockfile: join(repo, 'package-lock.json'), packageManager: 'npm', setupKnown: true,
}
const assignment = {
  taskId: 'T4B', assignmentId: 'asg-4b-collect', workItemId: 'item-4b-collect', actor: 'impl-a',
  role: 'implementer', write: true, independent: true, scope: ['README.md'],
}
const estimate = {
  independent: true, scopesSeparable: true, benefitExceedsSetup: true,
  permissionsOk: true, diskOk: true, concurrencyOk: true, diskBytes: 1000, setupKnown: true,
}
const reserved = reserve(project, assignment, estimate)
const checkout = createCheckout(project, reserved, assignment)
writeFileSync(join(checkout.path, 'README.md'), 'agent\n')
releaseReference(project, reserved.leaseId)
assert.equal(existsSync(join(repo, '.nda-harness', 'integration', 'incoming.json')), false)
const collected = collectReadyPatches(repo, { storeRoot })
assert.equal(collected.patches.length, 1, JSON.stringify(collected))
assert.equal(collected.patches[0].source, 'agent')
assert.deepEqual(collected.patches[0].scope, ['README.md'])
assert.match(collected.patches[0].diff, /agent/)

const commands = []
const runtime = %s
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
  subprocess: {
    async resolveExecutable() { return 'python3' },
    spawn(spec) {
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        encoding: 'utf8',
        env: { ...spec.env, PYTHONPATH: runtime },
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
const ready = await integrateReadyPatches(ctx, repo, collected)
assert.equal(existsSync(join(repo, '.nda-harness', 'integration', 'state.json')), true)
assert.equal(ready.status, 'applied', JSON.stringify(ready))
assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'agent\n')
assert.equal(git(repo, ['diff', '--cached', '--name-only']).stdout.trim(), '')
''' % (
            json.dumps(str(PLUGIN / 'scheduler.js')),
            json.dumps(str(PLUGIN / 'worktree-manager.js')),
            json.dumps(str(PLUGIN / 'index.js')),
            json.dumps(str(PLUGIN / 'runtime')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            env={**os.environ, 'NDA_SCHEDULER_HOME': ''},
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_host_collects_shared_workspace_implementation_without_checkout(self):
        from nda_harness.patch_integration import capture_baseline

        workflow = (PLUGIN / 'workflow.js').read_text(encoding='utf-8')
        self.assertIn('collectReadyPatches', (PLUGIN / 'index.js').read_text(encoding='utf-8'))
        (self.repo / 'keep.txt').write_text('developer keep\n')
        capture_baseline(self.repo, scope=['README.md', 'keep.txt', 'shared.txt'], agent_id='impl-a')
        (self.repo / 'README.md').write_text('agent\n')
        self.assertFalse((self.repo / '.nda-harness' / 'integration' / 'incoming.json').exists())
        script = r'''
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply, collectReadyPatches, integrateReadyPatches } from %s

const repo = %s
const runtime = %s
const collected = collectReadyPatches(repo)
assert.equal(collected.patches.length, 1, JSON.stringify(collected))
assert.equal(collected.patches[0].source, 'agent')
assert.match(collected.patches[0].diff, /README\.md/)
assert.match(collected.patches[0].diff, /agent/)
assert.doesNotMatch(collected.patches[0].diff, /developer keep/)
assert.deepEqual(collected.patches[0].scope, ['README.md', 'keep.txt', 'shared.txt'])

const commands = []
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
  subprocess: {
    async resolveExecutable() { return 'python3' },
    spawn(spec) {
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        encoding: 'utf8',
        env: { ...spec.env, PYTHONPATH: runtime },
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
const ready = await integrateReadyPatches(ctx, repo, collected)
assert.equal(existsSync(join(repo, '.nda-harness', 'integration', 'state.json')), true)
assert.equal(ready.status, 'applied', JSON.stringify(ready))
assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'agent\n')
assert.equal(readFileSync(join(repo, 'keep.txt'), 'utf8'), 'developer keep\n')
assert.equal(spawnSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).stdout.trim(), '')
''' % (
            json.dumps(str(PLUGIN / 'index.js')),
            json.dumps(str(self.repo)),
            json.dumps(str(PLUGIN / 'runtime')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_shared_workspace_developer_overlap_requires_accept(self):
        from nda_harness.patch_integration import capture_baseline

        (self.repo / 'shared.txt').write_text('one\nDEV\nthree\n')
        capture_baseline(self.repo, scope=['shared.txt'], agent_id='impl-a')
        (self.repo / 'shared.txt').write_text('one\ntwo\nAGENT\n')
        script = r'''
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply as applyWorkflow, ACCEPT_CONFLICT_COMMAND, REJECT_CONFLICT_COMMAND } from %s
import { apply, collectReadyPatches, integrateReadyPatches } from %s

const repo = %s
const runtime = %s
const collected = collectReadyPatches(repo)
assert.equal(collected.patches.length, 1, JSON.stringify(collected))
assert.match(collected.patches[0].diff, /shared\.txt/)
assert.match(collected.patches[0].diff, /AGENT/)
assert.match(collected.patches[0].diff, /DEV/)

const commands = []
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
  subprocess: {
    async resolveExecutable() { return 'python3' },
    spawn(spec) {
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        encoding: 'utf8',
        env: { ...spec.env, PYTHONPATH: runtime },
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
applyWorkflow(ctx)
const pending = await integrateReadyPatches(ctx, repo, collected)
assert.equal(pending.status, 'needs_accept', JSON.stringify(pending))
const state = JSON.parse(readFileSync(join(repo, '.nda-harness', 'integration', 'state.json'), 'utf8'))
assert.equal(state.requires_accept, true)
assert.match(String(state.proposed_merge || ''), /DEV/)
assert.match(String(state.proposed_merge || ''), /AGENT/)
assert.match(String(state.original_diff || ''), /AGENT/)

const accept = commands.find(item => item.name === ACCEPT_CONFLICT_COMMAND)
const accepted = await accept.handler({
  args: [String(state.revision), state.proposal_digest],
  agent: { id: 'developer', session: { header: { cwd: repo } } },
})
assert.equal(accepted.kind, 'success', accepted.text)
const merged = readFileSync(join(repo, 'shared.txt'), 'utf8')
assert.match(merged, /DEV/)
assert.match(merged, /AGENT/)
''' % (
            json.dumps(str(PLUGIN / 'workflow.js')),
            json.dumps(str(PLUGIN / 'index.js')),
            json.dumps(str(self.repo)),
            json.dumps(str(PLUGIN / 'runtime')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_shared_workspace_reject_restores_developer_file(self):
        from nda_harness.patch_integration import capture_baseline

        (self.repo / 'shared.txt').write_text('one\nDEV\nthree\n')
        capture_baseline(self.repo, scope=['shared.txt'], agent_id='impl-a')
        (self.repo / 'shared.txt').write_text('one\ntwo\nAGENT\n')
        script = r'''
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply as applyWorkflow, REJECT_CONFLICT_COMMAND } from %s
import { apply, collectReadyPatches, integrateReadyPatches } from %s

const repo = %s
const runtime = %s
const collected = collectReadyPatches(repo)
const commands = []
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
  subprocess: {
    async resolveExecutable() { return 'python3' },
    spawn(spec) {
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        encoding: 'utf8',
        env: { ...spec.env, PYTHONPATH: runtime },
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
applyWorkflow(ctx)
await integrateReadyPatches(ctx, repo, collected)
const state = JSON.parse(readFileSync(join(repo, '.nda-harness', 'integration', 'state.json'), 'utf8'))
const reject = commands.find(item => item.name === REJECT_CONFLICT_COMMAND)
const rejected = await reject.handler({
  args: [String(state.revision), state.proposal_digest],
  agent: { id: 'developer', session: { header: { cwd: repo } } },
})
assert.equal(rejected.kind, 'success', rejected.text)
assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'one\nDEV\nthree\n')
assert.equal(existsSync(join(repo, '.nda-harness', 'integration', 'patches')), true)
''' % (
            json.dumps(str(PLUGIN / 'workflow.js')),
            json.dumps(str(PLUGIN / 'index.js')),
            json.dumps(str(self.repo)),
            json.dumps(str(PLUGIN / 'runtime')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_collect_ready_patches_ignores_stale_incoming_inbox(self):
        script = r'''
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { reserve } from %s
import { createCheckout, releaseReference } from %s
import { collectReadyPatches } from %s

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}
const repo = mkdtempSync(join(tmpdir(), 'nda-4b-stale-'))
const storeRoot = mkdtempSync(join(tmpdir(), 'nda-4b-stale-store-'))
spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' })
git(repo, ['config', 'user.email', 'test@example.com'])
git(repo, ['config', 'user.name', 'Test'])
mkdirSync(join(repo, '.nda-harness'), { recursive: true })
writeFileSync(join(repo, '.gitignore'), '.nda-harness/\n')
writeFileSync(join(repo, 'README.md'), 'base\n')
writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n')
writeFileSync(join(repo, '.nda-harness/config.json'), JSON.stringify({schema_version:1,test_command:'true',workflow_mode:'autonomous'}))
git(repo, ['add', '.'])
git(repo, ['commit', '-qm', 'configure'])
const project = {
  root: repo, storeRoot, sessionId: 'sess-4b-stale', testCommand: 'true',
  lockfile: join(repo, 'package-lock.json'), packageManager: 'npm', setupKnown: true,
}
const assignment = {
  taskId: 'T4B', assignmentId: 'asg-4b-stale', workItemId: 'item-4b-stale', actor: 'impl-a',
  role: 'implementer', write: true, independent: true, scope: ['README.md'],
}
const estimate = {
  independent: true, scopesSeparable: true, benefitExceedsSetup: true,
  permissionsOk: true, diskOk: true, concurrencyOk: true, diskBytes: 1000, setupKnown: true,
}
const reserved = reserve(project, assignment, estimate)
const checkout = createCheckout(project, reserved, assignment)
writeFileSync(join(checkout.path, 'README.md'), 'first\n')
releaseReference(project, reserved.leaseId)
const first = collectReadyPatches(repo, { storeRoot })
assert.match(first.patches[0].diff, /first/)
mkdirSync(join(repo, '.nda-harness', 'integration'), { recursive: true })
writeFileSync(join(repo, '.nda-harness', 'integration', 'incoming.json'), JSON.stringify(first))
writeFileSync(join(checkout.path, 'README.md'), 'second\n')
const second = collectReadyPatches(repo, { storeRoot })
assert.equal(second.patches.length, 1, JSON.stringify(second))
assert.match(second.patches[0].diff, /second/)
assert.doesNotMatch(second.patches[0].diff, /\n\+first\n/)
''' % (
            json.dumps(str(PLUGIN / 'scheduler.js')),
            json.dumps(str(PLUGIN / 'worktree-manager.js')),
            json.dumps(str(PLUGIN / 'index.js')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            env={**os.environ, 'NDA_SCHEDULER_HOME': ''},
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_tdd_submit_collects_new_tests_and_ignores_pycache(self):
        from nda_harness.patch_integration import capture_baseline

        (self.repo / '.gitignore').write_text('.nda-harness/\n__pycache__/\n*.py[cod]\n')
        _git(self.repo, 'add', '.gitignore')
        _git(self.repo, 'commit', '-qm', 'ignore caches')
        (self.repo / 'mod.py').write_text('VALUE = 1\n')
        _git(self.repo, 'add', 'mod.py')
        _git(self.repo, 'commit', '-qm', 'mod')
        capture_baseline(
            self.repo,
            scope=['README.md', 'shared.txt', 'keep.txt', 'mod.py', '.gitignore'],
            agent_id='impl-a',
        )
        (self.repo / 'mod.py').write_text('VALUE = 2\n')
        (self.repo / 'test_mod.py').write_text('import unittest\nfrom mod import VALUE\n\nclass ModTest(unittest.TestCase):\n    def test_value(self):\n        self.assertEqual(VALUE, 2)\n')
        cache = self.repo / '__pycache__'
        cache.mkdir()
        (cache / 'mod.cpython-312.pyc').write_bytes(b'\0pyc-mod')
        (cache / 'test_mod.cpython-312.pyc').write_bytes(b'\0pyc-test')
        script = r'''
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply, collectReadyPatches, integrateReadyPatches } from %s

const repo = %s
const runtime = %s
const collected = collectReadyPatches(repo)
assert.equal(collected.patches.length, 1, JSON.stringify(collected))
assert.match(collected.patches[0].diff, /mod\.py/)
assert.match(collected.patches[0].diff, /test_mod\.py/)
assert.doesNotMatch(collected.patches[0].diff, /__pycache__/)
assert.doesNotMatch(collected.patches[0].diff, /\.pyc/)
assert.ok(collected.patches[0].scope.includes('test_mod.py'), JSON.stringify(collected.patches[0].scope))

const commands = []
const ctx = {
  effect(fn) { return fn() },
  logger() { return { warn() {}, info() {} } },
  get(name) {
    if (name === 'commands') return { register(command) { commands.push(command); return () => {} } }
    return undefined
  },
  subprocess: {
    async resolveExecutable() { return 'python3' },
    spawn(spec) {
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        encoding: 'utf8',
        env: { ...spec.env, PYTHONPATH: runtime },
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
const ready = await integrateReadyPatches(ctx, repo, collected)
assert.equal(existsSync(join(repo, '.nda-harness', 'integration', 'state.json')), true)
assert.equal(ready.status, 'applied', JSON.stringify(ready))
assert.equal(readFileSync(join(repo, 'mod.py'), 'utf8'), 'VALUE = 2\n')
assert.equal(existsSync(join(repo, 'test_mod.py')), true)
assert.equal(spawnSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).stdout.trim(), '')
''' % (
            json.dumps(str(PLUGIN / 'index.js')),
            json.dumps(str(self.repo)),
            json.dumps(str(PLUGIN / 'runtime')),
        )
        result = subprocess.run(
            ['node', '--input-type=module', '-e', script],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_already_applied_accept_does_not_fail_missing_operations(self):
        from nda_harness.patch_integration import accept, apply_checked, capture, capture_baseline, collect_workspace_patches, prepare

        capture_baseline(self.repo, scope=['README.md'], agent_id='impl-a')
        (self.repo / 'README.md').write_text('agent\n')
        (self.repo / 'notes.txt').write_text('outside assigned scope\n')
        collected = collect_workspace_patches(self.repo)
        snapshot = capture(self.repo)
        prepared = prepare(collected['base'], collected['patches'], snapshot)
        self.assertEqual(prepared['status'], 'needs_accept', prepared)
        self.assertTrue(prepared.get('already_applied'))
        accepted = accept(self.repo, prepared['proposal_digest'], prepared['revision'], actor='developer')
        self.assertEqual(accepted['status'], 'accepted', accepted)
        applied = apply_checked(prepared, snapshot)
        self.assertEqual(applied['status'], 'applied', applied)
        self.assertNotEqual(applied.get('reason'), 'missing_operations')
        self.assertEqual((self.repo / 'README.md').read_text(), 'agent\n')
        self.assertEqual((self.repo / 'notes.txt').read_text(), 'outside assigned scope\n')
        self.assertTrue(applied.get('kept_patch'))
        self.assertEqual(self.staged_names().strip(), '')

    def test_failed_developer_merge_cannot_accept_as_applied(self):
        from nda_harness.patch_integration import (
            accept, apply_checked, capture, capture_baseline, collect_workspace_patches, prepare,
        )

        (self.repo / 'shared.txt').write_text('one\nDEV\nthree\n')
        capture_baseline(self.repo, scope=['shared.txt'], agent_id='impl-a')
        (self.repo / 'shared.txt').write_text('one\nAGENT\nthree\n')
        collected = collect_workspace_patches(self.repo)
        snapshot = capture(self.repo)
        prepared = prepare(collected['base'], collected['patches'], snapshot)
        self.assertTrue(any(item.get('source') == 'developer' for item in prepared['conflicts']))
        self.assertNotEqual(prepared.get('proposed_merge'), prepared.get('original_diff'))
        if prepared['status'] == 'needs_accept':
            proposed = prepared.get('proposed_merge') or ''
            self.assertIn('DEV', proposed)
            accepted = accept(self.repo, prepared['proposal_digest'], prepared['revision'], actor='developer')
            self.assertEqual(accepted['status'], 'accepted', accepted)
            applied = apply_checked(prepared, snapshot)
            self.assertEqual(applied['status'], 'applied', applied)
            merged = (self.repo / 'shared.txt').read_text()
            self.assertIn('DEV', merged)
            self.assertNotEqual(merged, 'one\nAGENT\nthree\n')
        else:
            self.assertEqual(prepared['status'], 'blocked', prepared)
            accepted = accept(self.repo, prepared['proposal_digest'], prepared['revision'], actor='developer')
            applied = apply_checked(prepared, snapshot)
            self.assertNotEqual(applied['status'], 'applied', applied)
            self.assertTrue(applied.get('kept_patch'))
            self.assertNotEqual(
                applied['status'] == 'applied' and (self.repo / 'shared.txt').read_text() == 'one\nAGENT\nthree\n',
                True,
            )
        patch_dir = self.repo / '.nda-harness' / 'integration' / 'patches'
        self.assertTrue(any(patch_dir.glob('*')))
        self.assertEqual(self.staged_names().strip(), '')
        stored = (self.repo / '.nda-harness' / 'integration' / 'state.json').read_text(encoding='utf-8')
        current = (self.repo / 'shared.txt').read_text()
        if current == 'one\nAGENT\nthree\n':
            self.assertNotEqual(__import__('json').loads(stored).get('status'), 'applied')

    def test_capture_baseline_checks_ignore_once_for_snapshot_files(self):
        from nda_harness import patch_integration

        for index in range(40):
            (self.repo / f'file-{index}.txt').write_text(f'{index}\n')
        _git(self.repo, 'add', '.')
        _git(self.repo, 'commit', '-qm', 'many files')
        calls = []
        real_run = subprocess.run

        def wrapped(cmd, *args, **kwargs):
            if isinstance(cmd, (list, tuple)) and 'check-ignore' in cmd:
                calls.append(list(cmd))
            return real_run(cmd, *args, **kwargs)

        with mock.patch.object(patch_integration.subprocess, 'run', side_effect=wrapped):
            meta = patch_integration.capture_baseline(
                self.repo, scope=['README.md'], agent_id='impl-a')
        self.assertEqual(meta.get('agent_id'), 'impl-a')
        self.assertLessEqual(
            len(calls), 4,
            f'capture_baseline invoked git check-ignore {len(calls)} times',
        )

    def test_runtime_module_is_shipped(self):
        from nda_harness.dsh_bundle import RUNTIME_MODULES

        self.assertIn('patch_integration.py', RUNTIME_MODULES)
        shipped = PLUGIN / 'runtime' / 'nda_harness' / 'patch_integration.py'
        source = ROOT / 'scripts' / 'nda_harness' / 'patch_integration.py'
        self.assertTrue(source.is_file())
        self.assertTrue(shipped.is_file())
        self.assertEqual(source.read_bytes(), shipped.read_bytes())


if __name__ == '__main__':
    unittest.main()
