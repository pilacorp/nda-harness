"""Shared strict/autonomous governance and durable SDD task state."""
import json
from multiprocessing import Barrier, Event, Process, Queue
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from nda_harness import task_state, workflow
from nda_harness.files import Conflict, digest
from nda_harness.project import root_for, validate_config

MUTATING_ACTIONS = {
    'submit_spec', 'review_spec', 'submit_plan', 'submit_implementation',
    'review_implementation', 'record_verification', 'complete', 'resume',
    'recheck', 'submit_mini_spec', 'self_review', 'escalate',
    'record_assignment', 'reconcile_assignment', 'reopen_review',
}


def _writer_attempt(root, task, revision, content, barrier, queue):
    barrier.wait(timeout=10)
    queue.put(task_state.advance(root, task, {
        'action': 'submit_spec',
        'actor': 'author',
        'role': 'spec-author',
        'content': content,
        'expected_revision': revision,
    }))


def _hold_task_lock(root, task, ready, release):
    with task_state._task_lock(root, task):
        ready.set()
        release.wait(timeout=10)


def _restore_attempt(root, task, queue):
    queue.put(task_state.restore(root, task))


def _task_view_attempt(root, task, queue):
    queue.put(task_state.task_view(root, task))


def _status_attempt(root, task, queue):
    queue.put(task_state.advance(root, task, {'action': 'status'}))


class TaskStateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        subprocess.run(['git', 'init', '-q', '-b', 'main', str(self.root)], check=True)
        subprocess.run(['git', '-C', str(self.root), 'config', 'user.email', 'test@example.com'], check=True)
        subprocess.run(['git', '-C', str(self.root), 'config', 'user.name', 'Test'], check=True)
        (self.root / '.nda-harness').mkdir()
        (self.root / '.gitignore').write_text('.nda-harness/tasks/\n')
        (self.root / 'README.md').write_text('base\n')
        self.configure('autonomous')

    def configure(self, mode):
        path = self.root / '.nda-harness/config.json'
        path.write_text(json.dumps({'schema_version': 1, 'test_command': 'true', 'workflow_mode': mode}))
        subprocess.run(['git', '-C', str(self.root), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(self.root), 'commit', '-qm', 'configure'], check=True)

    def act(self, task, **request):
        action = request.get('action')
        if action in MUTATING_ACTIONS and 'expected_revision' not in request:
            try:
                request['expected_revision'] = task_state._load(self.root, task).get('revision')
            except Exception:
                pass
        return task_state.advance(self.root, task, request)

    def init(self, task='t1'):
        out = self.act(task, action='init', actor='root', intent='Add one setting', task_type='feature')
        self.assertEqual(out['status'], 'ok')
        return out

    def spec_pass(self, task='t1'):
        self.init(task)
        out = self.act(task, action='submit_spec', actor='author', role='spec-author',
                       content='# Spec\n\n## Intent\nAdd one setting.\n\n## Scope\nOne toggle.\n\n'
                               '## Non-goals\nEverything else.\n\n## Acceptance criteria\n- AC-1 toggle works\n\n'
                               '## Verification\nUnit test AC-1.')
        self.assertEqual(out['stage'], 'spec_review')
        out = self.act(task, action='review_spec', actor='spec-reviewer-1', role='reviewer',
                       verdict='PASS', content='Verdict: PASS\nNo blocking findings.')
        self.assertEqual(out['stage'], 'planning')

    def implementing(self, task='t1'):
        self.spec_pass(task)
        out = self.act(task, action='submit_plan', actor='impl', role='implementer',
                       content='1. Change setting.\n2. Add regression unit test.')
        self.assertEqual(out['stage'], 'implementing')
        (self.root / 'README.md').write_text('base\nchanged\n')
        out = self.act(task, action='submit_implementation', actor='impl', role='implementer')
        self.assertEqual(out['stage'], 'implementation_review')
        return out

    def test_governance_is_committed_baseline_and_fast_is_removed(self):
        resolved = workflow.resolve(self.root)
        self.assertEqual(resolved['status'], 'autonomous')
        self.assertEqual(resolved['workflow_mode'], 'autonomous')
        self.assertNotIn('diagnostic', resolved)
        subprocess.run(['git', '-C', str(self.root), 'checkout', '-qb', 'feature'], check=True)
        (self.root / '.nda-harness/config.json').write_text(json.dumps(
            {'schema_version': 1, 'test_command': 'true', 'workflow_mode': 'strict'}))
        self.assertEqual(workflow.resolve(self.root)['workflow_mode'], 'autonomous')
        with self.assertRaises(Conflict):
            validate_config({'schema_version': 1, 'test_command': 'true', 'workflow_mode': 'fast'})

    def test_fast_baseline_requires_explicit_migration(self):
        (self.root / '.nda-harness/config.json').write_text(json.dumps(
            {'schema_version': 1, 'test_command': 'true', 'workflow_mode': 'fast'}))
        subprocess.run(['git', '-C', str(self.root), 'add', '.nda-harness/config.json'], check=True)
        subprocess.run(['git', '-C', str(self.root), 'commit', '-qm', 'legacy fast'], check=True)
        result = workflow.resolve(self.root)
        self.assertEqual(result['status'], 'blocked')
        self.assertEqual(result['diagnostic'], 'fast_mode_removed')

    def test_autonomous_task_runs_all_isolated_roles_to_completion(self):
        self.implementing()
        out = self.act('t1', action='review_implementation', actor='impl-reviewer', role='reviewer',
                       verdict='PASS', content='Verdict: PASS\nAll criteria met.')
        self.assertEqual(out['stage'], 'verifying')
        out = self.act('t1', action='record_verification', actor='impl', role='implementer',
                       evidence={'criteria': [{'id': 'AC-1', 'status': 'passed', 'evidence': 'unit test'}],
                                 'tests': [{'name': 'unit', 'status': 'passed', 'evidence': 'green'}]})
        self.assertEqual(out['status'], 'ok')
        out = self.act('t1', action='complete', actor='root')
        self.assertEqual(out['status'], 'ok')
        self.assertEqual(out['stage'], 'completed')
        state = json.loads((self.root / '.nda-harness/tasks/t1/state.json').read_text())
        self.assertEqual(state['workflow_mode'], 'autonomous')
        self.assertTrue((self.root / '.nda-harness/tasks/t1/verification.md').is_file())

    def test_roles_are_separate_and_reviewers_are_fresh(self):
        self.init()
        self.assertEqual(self.act('t1', action='submit_spec', actor='root', role='spec-author',
                                  content='spec')['reason'], 'specialist_required')
        self.assertEqual(self.act('t1', action='submit_spec', actor='author', role='spec-author',
                                  content='# Spec\nAcceptance criteria: AC-1 works.\nVerification: unit.')['status'], 'ok')
        self.assertEqual(self.act('t1', action='review_spec', actor='author', role='reviewer',
                                  verdict='PASS', content='no')['reason'], 'fresh_reviewer_required')
        self.assertEqual(self.act('t1', action='review_spec', actor='root', role='reviewer',
                                  verdict='PASS', content='no')['reason'], 'specialist_required')
        self.assertEqual(self.act('t1', action='review_spec', actor='rev1', role='reviewer',
                                  verdict='REVISE', content='missing non-goals')['stage'], 'spec_drafting')
        self.assertEqual(self.act('t1', action='submit_spec', actor='author', role='spec-author',
                                  content='spec revised')['status'], 'ok')
        out = self.act('t1', action='review_spec', actor='rev1', role='reviewer',
                       verdict='PASS', content='ok')
        self.assertEqual(out['reason'], 'fresh_reviewer_required')
        out = self.act('t1', action='review_spec', actor='rev2', role='reviewer',
                       verdict='PASS', content='Verdict: PASS')
        self.assertEqual(out['stage'], 'planning')

    def test_spec_and_implementation_changes_invalidate_review_and_skipped_test_fails(self):
        self.spec_pass()
        spec = self.root / '.nda-harness/tasks/t1/spec.md'
        spec.write_text(spec.read_text() + '\nextra scope\n')
        self.assertEqual(self.act('t1', action='submit_plan', actor='impl', role='implementer',
                                  content='plan')['reason'], 'spec_changed')
        # Restore the reviewed bytes and continue.
        original = '# Spec\n\n## Intent\nAdd one setting.\n\n## Scope\nOne toggle.\n\n' \
                   '## Non-goals\nEverything else.\n\n## Acceptance criteria\n- AC-1 toggle works\n\n' \
                   '## Verification\nUnit test AC-1.'
        spec.write_text(original)
        self.assertEqual(self.act('t1', action='submit_plan', actor='impl', role='implementer',
                                  content='plan')['status'], 'ok')
        (self.root / 'README.md').write_text('changed\n')
        self.assertEqual(self.act('t1', action='submit_implementation', actor='impl', role='implementer')['status'], 'ok')
        self.assertEqual(self.act('t1', action='review_implementation', actor='rev2', role='reviewer',
                                  verdict='PASS', content='ok')['stage'], 'verifying')
        skipped = self.act('t1', action='record_verification', actor='impl', role='implementer',
                           evidence={'criteria': [{'id': 'AC-1', 'status': 'passed', 'evidence': 'x'}],
                                     'tests': [{'name': 'unit', 'status': 'skipped'}]})
        self.assertEqual(skipped['reason'], 'verification_evidence_invalid')
        (self.root / 'README.md').write_text('changed again\n')
        self.assertEqual(self.act('t1', action='check')['reason'], 'implementation_changed')


class StrictWorkflowTests(unittest.TestCase):
    repo = 'repos/team/project'
    target, head = 'a' * 40, 'b' * 40
    spec_path = 'specs/feature.md'
    spec = b'# Feature\n\nAcceptance criteria: works.\n'

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        subprocess.run(['git', 'init', '-q', '-b', 'main', str(self.root)], check=True)
        subprocess.run(['git', '-C', str(self.root), 'config', 'user.email', 'test@example.com'], check=True)
        subprocess.run(['git', '-C', str(self.root), 'config', 'user.name', 'Test'], check=True)
        subprocess.run(['git', '-C', str(self.root), 'remote', 'add', 'origin',
                        'git@github.com:team/project.git'], check=True)
        (self.root / 'specs').mkdir()
        (self.root / self.spec_path).write_bytes(self.spec)
        (self.root / '.nda-harness').mkdir()
        (self.root / '.nda-harness/config.json').write_text(json.dumps(
            {'schema_version': 1, 'test_command': 'true'}))
        subprocess.run(['git', '-C', str(self.root), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(self.root), 'commit', '-qm', 'baseline'], check=True)
        self.issue = {'number': 42, 'state': 'open', 'title': 'Feature',
                      'body': 'Type: feature\nNew behavior', 'labels': []}
        self.config = {'schema_version': 1, 'test_command': 'true'}
        self.merged = {'number': 7, 'state': 'closed', 'merged_at': '2026-01-01T00:00:00Z',
                       'base': {'ref': 'main'}, 'user': {'id': 10, 'type': 'User', 'login': 'author'}}
        self.approvals = [[{'state': 'APPROVED', 'user': {'id': 11, 'type': 'User', 'login': 'reviewer'}}]]
        self.human_approved = True

    def api(self, path, *, paginate=False):
        path = path.removeprefix(self.repo)
        if path.startswith('/git/commits/'):
            return {'sha': self.target, 'tree': {'sha': 'c' * 40}}
        if path.startswith('/git/trees/'):
            oid = path.rsplit('/', 1)[-1]
            if oid == 'c' * 40:
                return {'sha': oid, 'truncated': False, 'tree': [
                    {'path': '.nda-harness', 'mode': '040000', 'sha': 'd' * 40},
                    {'path': 'specs', 'mode': '040000', 'sha': 'e' * 40}]}
            if oid == 'd' * 40:
                return {'sha': oid, 'truncated': False, 'tree': [
                    {'path': 'config.json', 'mode': '100644', 'sha': 'f' * 40}]}
            if oid == 'e' * 40:
                return {'sha': oid, 'truncated': False, 'tree': [
                    {'path': 'feature.md', 'mode': '100644', 'sha': '1' * 40}]}
        if path.startswith('/git/blobs/'):
            oid = path.rsplit('/', 1)[-1]
            raw = json.dumps(self.config).encode() if oid == 'f' * 40 else self.spec
            return {'sha': oid, 'encoding': 'base64',
                    'content': __import__('base64').b64encode(raw).decode()}
        if path.startswith('/commits?path='):
            return [{'sha': '9' * 40}]
        if path == '/commits/' + '9' * 40 + '/pulls':
            return [self.merged]
        if path == '/pulls/7/files':
            return [[{'filename': self.spec_path}]] if paginate else []
        if path == '/pulls/7/reviews':
            return self.approvals
        mapping = {
            '': {'id': 77, 'full_name': 'team/project', 'default_branch': 'main',
                 'owner': {'login': 'team', 'id': 8, 'type': 'Organization'}},
            '/git/ref/heads/main': {'ref': 'refs/heads/main', 'object': {'type': 'commit', 'sha': self.target}},
            '/issues/42': self.issue,
        }
        return mapping[path]

    def test_strict_feature_requires_approved_merged_spec_matching_local_bytes(self):
        result = workflow.verify(self.api, self.root, 'https://github.com/team/project/issues/42',
                                 self.spec_path, task_type='feature')
        self.assertEqual(result['status'], 'verified')
        self.assertTrue(result['implementation_authorized'])
        self.assertEqual(result['spec_pr'], 7)
        self.approvals = [[{'state': 'COMMENTED', 'user': {'id': 11, 'type': 'User', 'login': 'reviewer'}}]]
        blocked = workflow.verify(self.api, self.root, 'https://github.com/team/project/issues/42',
                                  self.spec_path, task_type='feature')
        self.assertEqual(blocked['diagnostic'], 'approved_merged_spec_required')
        (self.root / self.spec_path).write_bytes(b'changed locally\n')
        self.approvals = [[{'state': 'APPROVED', 'user': {'id': 11, 'type': 'User', 'login': 'reviewer'}}]]
        mismatch = workflow.verify(self.api, self.root, 'https://github.com/team/project/issues/42',
                                   self.spec_path, task_type='feature')
        # The local spec differs from the approved merged target bytes.
        self.assertEqual(mismatch['diagnostic'], 'approved_spec_mismatch')

    def test_strict_verified_regression_needs_live_bug_classification_not_merged_spec(self):
        local_bug_spec = self.root / 'specs/bug.md'
        local_bug_spec.write_text('# Regression\n\nRestore intended behavior.\n')
        self.issue['body'] = 'Type: bugfix\nRestore it'
        ok = workflow.verify(self.api, self.root, 'https://github.com/team/project/issues/42',
                             'specs/bug.md', task_type='bugfix')
        # The bug spec is independently reviewed in task state before coding; no merged spec is required.
        self.assertEqual(ok['status'], 'verified')
        self.issue['labels'] = [{'name': 'bug'}]
        self.issue['body'] = 'Restore it'
        ok = workflow.verify(self.api, self.root, 'https://github.com/team/project/issues/42',
                             'specs/bug.md', task_type='bugfix')
        self.assertEqual(ok['status'], 'verified')
        self.issue['labels'] = []
        self.issue['body'] = 'Type: feature'
        bad = workflow.verify(self.api, self.root, 'https://github.com/team/project/issues/42',
                              'specs/bug.md', task_type='bugfix')
        self.assertEqual(bad['diagnostic'], 'bugfix_classification_required')


class NestedProjectDiscoveryTests(unittest.TestCase):
    """A session rooted at a non-repository workspace folder still resolves
    governance when exactly one immediate child is both a Git repository and
    carries its own ``.nda-harness`` directory."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.workspace = Path(temp.name).resolve()

    def _init_repo(self, path, mode='autonomous'):
        path.mkdir(parents=True, exist_ok=True)
        subprocess.run(['git', 'init', '-q', '-b', 'main', str(path)], check=True)
        subprocess.run(['git', '-C', str(path), 'config', 'user.email', 'test@example.com'], check=True)
        subprocess.run(['git', '-C', str(path), 'config', 'user.name', 'Test'], check=True)
        (path / '.nda-harness').mkdir()
        (path / '.nda-harness/config.json').write_text(
            json.dumps({'schema_version': 1, 'test_command': 'true', 'workflow_mode': mode}))
        (path / 'README.md').write_text('base\n')
        subprocess.run(['git', '-C', str(path), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(path), 'commit', '-qm', 'configure'], check=True)

    def test_workspace_root_is_not_a_repository_but_has_one_project_child(self):
        project = self.workspace / 'nda-harness'
        self._init_repo(project)
        self.assertEqual(root_for(self.workspace), project)
        # workflow.resolve() takes an already-resolved root, exactly like the
        # CLI's main() and task_state.advance() call root_for() first.
        resolved = workflow.resolve(root_for(self.workspace))
        self.assertEqual(resolved['status'], 'autonomous')
        self.assertEqual(resolved['workflow_mode'], 'autonomous')

    def test_ambiguous_multiple_project_children_block_instead_of_guessing(self):
        self._init_repo(self.workspace / 'first')
        self._init_repo(self.workspace / 'second')
        self.assertEqual(root_for(self.workspace), self.workspace)
        resolved = workflow.resolve(self.workspace)
        self.assertEqual(resolved['status'], 'blocked')
        self.assertEqual(resolved['diagnostic'], 'target_branch_required')

    def test_sibling_without_nda_harness_directory_is_not_a_candidate(self):
        project = self.workspace / 'nda-harness'
        self._init_repo(project)
        plain = self.workspace / 'other-repo'
        subprocess.run(['git', 'init', '-q', str(plain)], check=True)
        self.assertEqual(root_for(self.workspace), project)

    def test_task_lifecycle_works_from_the_non_repository_workspace_root(self):
        project = self.workspace / 'nda-harness'
        self._init_repo(project)
        out = task_state.advance(self.workspace, 't1', {
            'action': 'init', 'actor': 'root', 'intent': 'Add one setting', 'task_type': 'feature',
        })
        self.assertEqual(out['status'], 'ok')
        self.assertTrue((project / '.nda-harness/tasks/t1/state.json').is_file())
        self.assertFalse((self.workspace / '.nda-harness').exists())


class TaskStoreTests(unittest.TestCase):
    def setUp(self):
        TaskStateTests.setUp(self)

    def configure(self, mode):
        TaskStateTests.configure(self, mode)

    def act(self, task, **request):
        return TaskStateTests.act(self, task, **request)

    def init(self, task='t1'):
        return TaskStateTests.init(self, task)

    def spec_pass(self, task='t1'):
        TaskStateTests.spec_pass(self, task)

    def implementing(self, task='t1'):
        return TaskStateTests.implementing(self, task)

    def state_path(self, task='t1'):
        return self.root / '.nda-harness/tasks' / task / 'state.json'

    def read_state(self, task='t1'):
        return json.loads(self.state_path(task).read_text())

    def write_v1(self, task, **fields):
        resolved = workflow.resolve(self.root)
        directory = self.root / '.nda-harness/tasks' / task
        directory.mkdir(parents=True, exist_ok=True)
        state = {
            'schema_version': 1, 'task_id': task, 'revision': 4,
            'created_at': 1, 'updated_at': 1, 'workflow_mode': resolved['workflow_mode'],
            'target_branch': resolved['target_branch'],
            'target_ref': resolved.get('target_ref'),
            'target_revision': resolved['target_revision'],
            'policy_digest': resolved['policy_digest'],
            'stage': 'planning', 'task_type': 'feature',
            'intent_title': 'Legacy task', 'issue_url': '', 'spec_path': '',
            'orchestrator': 'root', 'spec_reviewers': [],
            'implementation_reviewers': [], 'reviewers_used': [],
            'attempts': {'spec': 0, 'implementation': 0},
        }
        state.update(fields)
        raw = json.dumps(state).encode()
        (directory / 'state.json').write_bytes(raw)
        return directory, raw, state

    def test_two_writers_one_revision(self):
        self.init()
        revision = self.read_state()['revision']
        queue = Queue()
        barrier = Barrier(2)
        writers = [
            Process(target=_writer_attempt, args=(
                str(self.root), 't1', revision, '# Spec from writer A\n', barrier, queue)),
            Process(target=_writer_attempt, args=(
                str(self.root), 't1', revision, '# Spec from writer B\n', barrier, queue)),
        ]
        for writer in writers:
            writer.start()
        for writer in writers:
            writer.join(timeout=15)
            self.assertFalse(writer.is_alive())
        results = [queue.get(timeout=5), queue.get(timeout=5)]
        winners = [item for item in results if item.get('status') == 'ok']
        losers = [item for item in results if item.get('status') != 'ok']
        self.assertEqual(len(winners), 1, results)
        self.assertEqual(len(losers), 1, results)
        self.assertEqual(losers[0].get('reason'), 'stale_state')
        self.assertEqual(self.read_state()['revision'], revision + 1)
        self.assertEqual(winners[0]['revision'], revision + 1)

    def test_v1_task_readable_after_upgrade(self):
        directory, _, _ = self.write_v1(
            'legacy', spec_author='author', spec_digest=digest(b'# Spec\n'),
            spec_reviewed_digest=digest(b'# Spec\n'), spec_review_verdict='PASS',
            spec_reviewers=['rev1'], reviewers_used=['rev1'],
            attempts={'spec': 1, 'implementation': 0})
        (directory / 'intent.md').write_text('Legacy task\n')
        (directory / 'spec.md').write_text('# Spec\n')
        out = self.act('legacy', action='status')
        self.assertEqual(out['status'], 'ok')
        self.assertEqual(out['stage'], 'planning')
        self.assertEqual(out['revision'], 4)
        loaded = task_state._load(self.root, 'legacy')
        self.assertEqual(loaded['spec_review_verdict'], 'PASS')
        view = task_state.task_view(self.root, 'legacy')
        self.assertEqual(view['revision'], 4)
        self.assertEqual(view['stage'], 'planning')
        self.assertEqual(view['level'], 'L2')
        self.assertNotEqual(view['level'], 'L1')

    def test_v1_missing_level_keeps_full_sdd_and_does_not_grant_l1(self):
        self.test_v1_task_readable_after_upgrade()
        view = task_state.task_view(self.root, 'legacy')
        self.assertEqual(view['level'], 'L2')
        self.assertNotEqual(view['level'], 'L1')
        self.assertIn('full_sdd', view['reasons'])

    def test_resume_after_crash_does_not_lose_approval(self):
        self.spec_pass()
        before = self.read_state()
        self.assertEqual(before['spec_review_verdict'], 'PASS')
        self.assertEqual(before['stage'], 'planning')
        approved = before['spec_reviewed_digest']
        self.state_path().write_text('{truncated')
        recovered = task_state.advance(self.root, 't1', {'action': 'status'})
        self.assertEqual(recovered['status'], 'blocked')
        self.assertIn(recovered['reason'], ('task_state_invalid', 'backup_missing', 'task_not_found'))
        self.state_path().write_text(json.dumps(before) + '\n')
        resumed = self.act('t1', action='resume')
        self.assertEqual(resumed['status'], 'ok')
        self.assertEqual(self.read_state()['spec_review_verdict'], 'PASS')
        self.assertEqual(self.read_state()['spec_reviewed_digest'], approved)

    def test_expected_revision_required_for_new_mutations(self):
        self.init()
        blocked = task_state.advance(self.root, 't1', {
            'action': 'submit_spec', 'actor': 'author', 'role': 'spec-author',
            'content': '# Spec\n',
        })
        self.assertEqual(blocked['status'], 'blocked')
        self.assertEqual(blocked['reason'], 'expected_revision_required')
        self.assertEqual(self.read_state()['stage'], 'spec_drafting')

    def test_status_is_read_only_and_recheck_is_explicit(self):
        self.implementing()
        before = self.read_state()
        (self.root / 'README.md').write_text('changed again\n')
        status = self.act('t1', action='status')
        self.assertEqual(status['reason'], 'implementation_changed')
        after_status = self.read_state()
        self.assertEqual(after_status['revision'], before['revision'])
        self.assertEqual(after_status['stage'], before['stage'])
        check = self.act('t1', action='check')
        self.assertEqual(check['reason'], 'implementation_changed')
        self.assertEqual(self.read_state()['revision'], before['revision'])
        recheck = self.act('t1', action='recheck')
        self.assertEqual(recheck['reason'], 'implementation_changed')
        after_recheck = self.read_state()
        self.assertEqual(after_recheck['revision'], before['revision'] + 1)
        self.assertEqual(after_recheck['stage'], 'implementing')

    def test_revision_policy_level_scope_evidence_and_assignment_are_separate(self):
        self.init()
        directory = self.root / '.nda-harness/tasks/t1'
        for name in ('revision.json', 'policy.json', 'level.json', 'scope.json',
                     'evidence.json', 'assignment.json'):
            self.assertTrue((directory / name).is_file(), name)
        revision = json.loads((directory / 'revision.json').read_text())
        policy = json.loads((directory / 'policy.json').read_text())
        level = json.loads((directory / 'level.json').read_text())
        self.assertEqual(revision['revision'], self.read_state()['revision'])
        self.assertEqual(policy['policy_digest'], self.read_state()['policy_digest'])
        self.assertEqual(level['level'], 'L2')
        self.assertNotEqual(level['level'], 'L1')

    def test_backup_before_migration_and_digest_checked_before_restore(self):
        directory, raw, _ = self.write_v1('legacy', revision=2, stage='spec_drafting',
                                          intent_title='Legacy')
        migrated = self.act('legacy', action='recheck')
        self.assertEqual(migrated['status'], 'ok')
        backup = directory / 'state.v1.bak'
        self.assertTrue(backup.is_file())
        self.assertEqual(backup.read_bytes(), raw)
        recorded = (directory / 'state.v1.bak.sha256').read_text().strip()
        self.assertEqual(recorded, digest(raw))
        (directory / 'state.json').write_text('{broken')
        restored = task_state.restore(self.root, 'legacy')
        self.assertEqual(restored['status'], 'ok')
        self.assertEqual(json.loads((directory / 'state.json').read_text())['task_id'], 'legacy')
        self.assertFalse((directory / 'state.json.bak').exists())
        self.assertFalse((directory / 'state.json.bak.sha256').exists())
        (directory / 'state.json').write_text('{broken')
        restored_again = task_state.restore(self.root, 'legacy')
        self.assertEqual(restored_again['status'], 'ok')
        backup.write_bytes(raw + b'\n')
        (directory / 'state.json').write_text('{broken')
        refused_v1 = task_state.restore(self.root, 'legacy')
        self.assertEqual(refused_v1['status'], 'blocked')
        self.assertEqual(refused_v1['reason'], 'backup_digest_mismatch')

    def test_stale_expected_revision_does_not_overwrite(self):
        self.init()
        revision = self.read_state()['revision']
        first = self.act('t1', action='submit_spec', actor='author', role='spec-author',
                         content='# Spec\n', expected_revision=revision)
        self.assertEqual(first['status'], 'ok')
        stale = task_state.advance(self.root, 't1', {
            'action': 'submit_spec', 'actor': 'author', 'role': 'spec-author',
            'content': '# Overwrite\n', 'expected_revision': revision,
        })
        self.assertEqual(stale['reason'], 'stale_state')
        self.assertEqual((self.root / '.nda-harness/tasks/t1/spec.md').read_text(), '# Spec\n')

    def _assert_blocked_until_unlock(self, starter):
        ready = Event()
        release = Event()
        holder = Process(target=_hold_task_lock, args=(str(self.root), 't1', ready, release))
        holder.start()
        self.addCleanup(lambda: holder.is_alive() and holder.terminate())
        self.assertTrue(ready.wait(timeout=5))
        queue = Queue()
        worker = Process(target=starter, args=(str(self.root), 't1', queue))
        worker.start()
        self.addCleanup(lambda: worker.is_alive() and worker.terminate())
        time.sleep(0.4)
        self.assertTrue(worker.is_alive())
        release.set()
        worker.join(timeout=10)
        holder.join(timeout=10)
        self.assertFalse(worker.is_alive())
        self.assertFalse(holder.is_alive())
        return queue.get(timeout=5)

    def test_restore_writes_under_task_lock(self):
        self.spec_pass()
        restored = self._assert_blocked_until_unlock(_restore_attempt)
        self.assertEqual(restored['status'], 'ok')
        self.assertEqual(self.read_state()['spec_review_verdict'], 'PASS')

    def test_task_view_recovery_writes_under_task_lock(self):
        self.spec_pass()
        view = self._assert_blocked_until_unlock(_task_view_attempt)
        self.assertEqual(view['stage'], 'planning')
        self.assertEqual(self.read_state()['spec_review_verdict'], 'PASS')

    def test_status_recovery_writes_under_task_lock(self):
        self.spec_pass()
        recovered = self._assert_blocked_until_unlock(_status_attempt)
        self.assertEqual(recovered['status'], 'ok')
        self.assertEqual(self.read_state()['spec_review_verdict'], 'PASS')

    def test_invalid_live_state_fails_closed_without_live_bak(self):
        self.spec_pass()
        directory = self.root / '.nda-harness/tasks/t1'
        self.state_path().write_text('{truncated')
        restored = task_state.restore(self.root, 't1')
        self.assertEqual(restored['status'], 'blocked')
        self.assertFalse((directory / 'state.json.bak').exists())
        self.assertFalse((directory / 'state.json.bak.sha256').exists())

    def test_invalid_task_id_does_not_create_lock_outside_locks_dir(self):
        self.init()
        escaped = self.root / '.nda-harness' / 'pwned.lock'
        nested = self.root / 'pwned.lock'
        for task_id in ('../pwned', '..', 't1/../../pwned', '/tmp/pwned'):
            out = task_state.advance(self.root, task_id, {'action': 'status'})
            self.assertEqual(out['status'], 'blocked', task_id)
            self.assertEqual(out['reason'], 'invalid_task_id', task_id)
            restored = task_state.restore(self.root, task_id)
            self.assertEqual(restored['status'], 'blocked', task_id)
            self.assertEqual(restored['reason'], 'invalid_task_id', task_id)
        self.assertFalse(escaped.exists())
        self.assertFalse(nested.exists())
        locks = self.root / '.nda-harness' / 'locks'
        if locks.is_dir():
            names = {path.name for path in locks.iterdir()}
            self.assertTrue(names <= {'t1.lock'}, names)

    def test_restore_refreshes_sidecars_from_durable_state(self):
        self.spec_pass()
        directory = self.root / '.nda-harness/tasks/t1'
        durable = self.read_state()
        (directory / 'revision.json').write_text(json.dumps({'revision': 0}) + '\n')
        (directory / 'level.json').write_text(json.dumps({'level': 'L1', 'reasons': []}) + '\n')
        restored = task_state.restore(self.root, 't1')
        self.assertEqual(restored['status'], 'ok')
        after = self.read_state()
        self.assertEqual(after['revision'], durable['revision'])
        self.assertEqual(json.loads((directory / 'revision.json').read_text())['revision'], after['revision'])
        self.assertEqual(json.loads((directory / 'level.json').read_text())['level'], 'L2')
        self.assertFalse((directory / 'state.json.bak').exists())

    def test_restore_does_not_clobber_newer_revision(self):
        self.spec_pass()
        directory = self.root / '.nda-harness/tasks/t1'
        planned = self.act('t1', action='submit_plan', actor='impl', role='implementer',
                           content='1. Change setting.\n2. Add regression unit test.')
        self.assertEqual(planned['status'], 'ok')
        newer = self.read_state()
        self.assertEqual(newer['stage'], 'implementing')
        (directory / 'state.json.bak').write_text('{stale')
        (directory / 'state.json.bak.sha256').write_text('deadbeef\n')
        restored = task_state.restore(self.root, 't1')
        self.assertEqual(restored['status'], 'ok')
        after = self.read_state()
        self.assertEqual(after['revision'], newer['revision'])
        self.assertEqual(after['stage'], 'implementing')
        self.assertEqual(json.loads((directory / 'revision.json').read_text())['revision'], newer['revision'])

    def test_v1_stored_l1_stays_full_sdd_and_does_not_grant_l1(self):
        directory, _, _ = self.write_v1(
            'legacy-l1', level='L1', spec_author='author', spec_digest=digest(b'# Spec\n'),
            spec_reviewed_digest=digest(b'# Spec\n'), spec_review_verdict='PASS',
            spec_reviewers=['rev1'], reviewers_used=['rev1'],
            attempts={'spec': 1, 'implementation': 0})
        (directory / 'intent.md').write_text('Legacy L1 task\n')
        (directory / 'spec.md').write_text('# Spec\n')
        view = task_state.task_view(self.root, 'legacy-l1')
        self.assertEqual(view['level'], 'L2')
        self.assertNotEqual(view['level'], 'L1')
        self.assertIn('full_sdd', view['reasons'])
        self.assertIn('l1_disabled', view['reasons'])
        status = self.act('legacy-l1', action='status')
        self.assertEqual(status['status'], 'ok')
        self.assertEqual(self.read_state('legacy-l1').get('level'), 'L1')

    def test_init_persists_task_snapshot_for_measure_scope(self):
        from nda_harness.task_policy import load_task_snapshot, measure_scope
        self.init()
        snapshot = load_task_snapshot(self.root / '.nda-harness/tasks/t1')
        self.assertIsNotNone(snapshot)
        self.assertTrue(snapshot.get('base'))
        observed = measure_scope(self.root, snapshot)
        self.assertTrue(observed.get('complete'))
        self.assertEqual(observed.get('source_files'), [])

    def test_production_l1_actions_stay_disabled(self):
        self.init()
        blocked = self.act('t1', action='submit_mini_spec', actor='root',
                           content='Goal: one setting\nAcceptance: AC-1\nScope: README.md\n')
        self.assertEqual(blocked['status'], 'blocked')
        self.assertEqual(blocked['reason'], 'l1_disabled')
        self.assertEqual(task_state.task_view(self.root, 't1')['level'], 'L2')

    def test_escalate_requires_revision_reason_and_does_not_demote(self):
        self.init()
        missing = task_state.advance(self.root, 't1', {
            'action': 'escalate', 'actor': 'root', 'reason': 'dev asked for Full SDD',
        })
        self.assertEqual(missing['reason'], 'expected_revision_required')
        no_reason = self.act('t1', action='escalate', actor='root', reason='')
        self.assertEqual(no_reason['status'], 'blocked')
        promoted = self.act('t1', action='escalate', actor='root', reason='dev asked for Full SDD')
        self.assertEqual(promoted['status'], 'ok')
        view = task_state.task_view(self.root, 't1')
        self.assertEqual(view['level'], 'L2')
        again = self.act('t1', action='escalate', actor='root', reason='still Full SDD')
        self.assertEqual(again['status'], 'ok')
        self.assertEqual(task_state.task_view(self.root, 't1')['level'], 'L2')

    def test_escalate_mid_write_closes_write_and_keeps_diff(self):
        self.spec_pass()
        out = self.act('t1', action='submit_plan', actor='impl', role='implementer',
                       content='1. Change setting.\n2. Add regression unit test.')
        self.assertEqual(out['stage'], 'implementing')
        opened = self.read_state()
        self.assertTrue(opened.get('write_open'))
        self.assertTrue(opened.get('write_scope_known'))
        self.assertTrue(opened.get('scope_files'))
        self.assertTrue(out.get('implementation_authorized'))
        (self.root / 'README.md').write_text('base\nchanged during write\n')
        before = (self.root / 'README.md').read_text()
        out = self.act('t1', action='escalate', actor='root', reason='promote mid write')
        self.assertEqual(out['status'], 'ok')
        self.assertEqual((self.root / 'README.md').read_text(), before)
        diff_path = self.root / '.nda-harness/tasks/t1/promote.diff'
        self.assertTrue(diff_path.is_file())
        self.assertIn('changed during write', diff_path.read_text())
        state = self.read_state()
        self.assertEqual(state.get('level'), 'L2')
        self.assertFalse(state.get('write_open'))
        self.assertFalse(out.get('implementation_authorized'))
        self.assertEqual(state.get('stage') in ('spec_drafting', 'planning', 'implementing', 'blocked'), True)

    def test_l1_complete_requires_main_snapshot_evidence_and_self_review(self):
        from unittest.mock import patch
        resolved = workflow.resolve(self.root)
        experimental = {
            'l1_enabled': True, 'workflow_mode': resolved['workflow_mode'], 'enabled': True,
            'max_source_files': 3, 'max_changed_lines': 100,
            'exclude_tests_from_counts': True, 'sensitive_paths': [],
            'policy_digest': resolved['policy_digest'],
        }
        with patch('nda_harness.task_state.load_policy', return_value=experimental):
            out = self.act('l1t', action='init', actor='main', intent='Fix README typo',
                           task_type='bugfix')
            self.assertEqual(out['status'], 'ok')
            self.assertEqual(task_state._load(self.root, 'l1t').get('level'), 'L1')
            denied = self.act('l1t', action='complete', actor='main')
            self.assertEqual(denied['status'], 'blocked')
            mini = self.act('l1t', action='submit_mini_spec', actor='main',
                            content='Goal: fix typo\nAcceptance: README reads base\nScope: README.md\n')
            self.assertEqual(mini['status'], 'ok')
            (self.root / 'README.md').write_text('base fixed\n')
            missing_review = self.act('l1t', action='complete', actor='main')
            self.assertEqual(missing_review['status'], 'blocked')
            review = self.act('l1t', action='self_review', actor='main',
                              content='Self-review: typo fixed.',
                              evidence={'criteria': [{'id': 'AC-1', 'status': 'passed',
                                                      'evidence': 'readme updated'}],
                                        'tests': [{'name': 'unit', 'status': 'passed',
                                                   'evidence': 'green'}]})
            self.assertEqual(review['status'], 'ok')
            other = self.act('l1t', action='complete', actor='someone-else')
            self.assertEqual(other['status'], 'blocked')
            done = self.act('l1t', action='complete', actor='main')
            self.assertEqual(done['status'], 'ok')
            self.assertEqual(done['stage'], 'completed')
            self.assertEqual(task_state._check_role(
                task_state._load(self.root, 'l1t'), 'main', 'implementer'), 'specialist_required')

    def test_assignment_run_persists_pending_child_retry_and_cancel(self):
        self.init()
        pending = self.act('t1', action='record_assignment', actor='root', assignment={
            'assignmentId': 'asg-1', 'taskId': 't1', 'attempt': 1, 'status': 'pending',
            'role': 'developer', 'preset': 'developer', 'dependencies': ['asg-0'],
            'retry': 0, 'cancelled': False,
        })
        self.assertEqual(pending['status'], 'ok')
        runs = json.loads((self.root / '.nda-harness/tasks/t1/assignment-runs.json').read_text())
        record = runs['records'][0]
        self.assertEqual(record['status'], 'pending')
        self.assertEqual(record['role'], 'implementer')
        self.assertEqual(record['dependencies'], ['asg-0'])
        saved = self.act('t1', action='record_assignment', actor='root', assignment={
            'assignmentId': 'asg-1', 'taskId': 't1', 'attempt': 1, 'status': 'running',
            'role': 'developer', 'childId': 'child-1', 'runId': 'run-1',
            'testSummary': '1 passed', 'artifacts': ['out.md'], 'retry': 1,
        })
        self.assertEqual(saved['status'], 'ok')
        runs = json.loads((self.root / '.nda-harness/tasks/t1/assignment-runs.json').read_text())
        record = runs['records'][0]
        self.assertEqual(record['childId'], 'child-1')
        self.assertEqual(record['runId'], 'run-1')
        self.assertEqual(record['testSummary'], '1 passed')
        self.assertEqual(record['artifacts'], ['out.md'])
        self.assertEqual(record['retry'], 1)
        cancelled = self.act('t1', action='record_assignment', actor='root', assignment={
            'assignmentId': 'asg-1', 'taskId': 't1', 'attempt': 1, 'status': 'cancelled',
            'cancelled': True,
        })
        self.assertEqual(cancelled['status'], 'ok')
        runs = json.loads((self.root / '.nda-harness/tasks/t1/assignment-runs.json').read_text())
        self.assertEqual(runs['records'][0]['cancelled'], True)
        self.assertEqual(runs['records'][0]['status'], 'cancelled')

    def test_reconcile_missing_child_after_crash_blocks_duplicate_spawn(self):
        self.init()
        pending = self.act('t1', action='record_assignment', actor='root', assignment={
            'assignmentId': 'asg-c', 'taskId': 't1', 'attempt': 1, 'status': 'pending',
            'role': 'explorer', 'preset': 'explorer',
        })
        self.assertEqual(pending['status'], 'ok')
        blocked = self.act('t1', action='reconcile_assignment', actor='root', assignment={
            'assignmentId': 'asg-c', 'taskId': 't1', 'attempt': 1, 'foundChild': False,
        })
        self.assertEqual(blocked['status'], 'blocked')
        self.assertIn(blocked['reason'], ('child_missing_after_crash', 'child_not_found'))
        runs = json.loads((self.root / '.nda-harness/tasks/t1/assignment-runs.json').read_text())
        self.assertEqual(runs['records'][0]['status'], 'blocked')
        duplicate = self.act('t1', action='record_assignment', actor='root', assignment={
            'assignmentId': 'asg-c', 'taskId': 't1', 'attempt': 1, 'status': 'pending',
            'role': 'explorer', 'spawn': True,
        })
        self.assertEqual(duplicate['status'], 'blocked')

    def test_role_aliases_and_readonly_presets_cannot_submit(self):
        self.init()
        self.assertIsNone(task_state._check_role(
            {'orchestrator': 'root'}, 'impl', 'developer'))
        self.assertIsNone(task_state._check_role(
            {'orchestrator': 'root', 'implementer': 'impl'}, 'rev', 'code-reviewer'))
        for role in ('explorer', 'architect', 'researcher'):
            self.assertEqual(
                task_state._check_role({'orchestrator': 'root'}, 'reader', role),
                'role_not_allowed')
        denied = self.act('t1', action='submit_spec', actor='reader', role='explorer',
                          content='# Spec\n')
        self.assertEqual(denied['status'], 'blocked')
        self.assertEqual(denied['reason'], 'role_not_allowed')
        authored = self.act('t1', action='submit_spec', actor='author', role='spec-author',
                            content='# Spec\n\n## Intent\nAdd one setting.\n')
        self.assertEqual(authored['status'], 'ok')
        reviewed = self.act('t1', action='review_spec', actor='spec-reviewer-1', role='reviewer',
                            verdict='PASS', content='Verdict: PASS\nNo blocking findings.')
        self.assertEqual(reviewed['status'], 'ok')
        planned = self.act('t1', action='submit_plan', actor='impl', role='developer',
                           content='1. Change setting.')
        self.assertEqual(planned['status'], 'ok')
        self.assertEqual(self.read_state()['implementer'], 'impl')

    def test_child_cannot_record_or_rewrite_assignment(self):
        self.init()
        pending = self.act('t1', action='record_assignment', actor='root', assignment={
            'assignmentId': 'asg-child', 'taskId': 't1', 'attempt': 1, 'status': 'pending',
            'role': 'implementer', 'preset': 'developer',
        })
        self.assertEqual(pending['status'], 'ok')
        forged = self.act('t1', action='record_assignment', actor='child-forger', assignment={
            'assignmentId': 'asg-child', 'taskId': 't1', 'attempt': 1, 'status': 'running',
            'role': 'implementer', 'childId': 'forged-child', 'runId': 'forged-run',
        })
        self.assertEqual(forged['status'], 'blocked')
        runs = json.loads((self.root / '.nda-harness/tasks/t1/assignment-runs.json').read_text())
        self.assertIsNone(runs['records'][0].get('childId'))
        state = self.read_state()
        self.assertIsNone((state.get('assignment_records') or [{}])[0].get('childId'))

    def spec_text(self, suffix=''):
        return ('# Spec\n\n## Intent\nAdd one setting.\n\n## Scope\nOne toggle.\n\n'
                '## Non-goals\nEverything else.\n\n## Acceptance criteria\n- AC-1 toggle works\n\n'
                '## Verification\nUnit test AC-1.' + suffix)

    def reach_spec_review_limit(self):
        self.init()
        self.assertEqual(self.act('t1', action='submit_spec', actor='author', role='spec-author',
                                  content=self.spec_text())['stage'], 'spec_review')
        for index, reviewer in enumerate(('rev1', 'rev2', 'rev3'), start=1):
            out = self.act('t1', action='review_spec', actor=reviewer, role='reviewer',
                           verdict='REVISE', content=f'missing non-goals {index}')
            if index < 3:
                self.assertEqual(out['stage'], 'spec_drafting')
                self.assertEqual(self.act('t1', action='submit_spec', actor='author', role='spec-author',
                                          content=self.spec_text(f'\nrevision {index}'))['stage'], 'spec_review')
            else:
                self.assertEqual(out['status'], 'blocked')
                self.assertEqual(out['reason'], 'review_limit')
                self.assertEqual(out['stage'], 'blocked')

    def test_spec_review_limit_blocks_submit_and_resume(self):
        self.reach_spec_review_limit()
        blocked = self.act('t1', action='submit_spec', actor='author', role='spec-author',
                           content=self.spec_text('\nblocked revision'))
        self.assertEqual(blocked['status'], 'blocked')
        self.assertEqual(blocked['reason'], 'invalid_transition')
        self.assertEqual(self.read_state()['stage'], 'blocked')
        resumed = self.act('t1', action='resume', actor='root')
        self.assertEqual(resumed['status'], 'blocked')
        self.assertEqual(resumed['reason'], 'review_limit')
        self.assertEqual(self.read_state()['blocker_reason'], 'review_limit')

    def test_user_authorized_reopen_returns_spec_drafting_after_review_limit(self):
        self.reach_spec_review_limit()
        denied = self.act('t1', action='reopen_review', actor='author',
                          reason='Try another spec-author revision')
        self.assertEqual(denied['reason'], 'orchestrator_required')
        missing = self.act('t1', action='reopen_review', actor='root')
        self.assertEqual(missing['reason'], 'reason_required')
        reopened = self.act('t1', action='reopen_review', actor='root',
                            reason='Try another spec-author revision for those three findings')
        self.assertEqual(reopened['status'], 'ok')
        self.assertEqual(reopened['stage'], 'spec_drafting')
        state = self.read_state()
        self.assertEqual(state['stage'], 'spec_drafting')
        self.assertIsNone(state.get('blocker_reason'))
        self.assertEqual(state['attempts']['spec'], 0)
        self.assertEqual(state['spec_author'], 'author')
        self.assertEqual(state['spec_review_verdict'], 'REVISE')
        submitted = self.act('t1', action='submit_spec', actor='author', role='spec-author',
                             content=self.spec_text('\nuser-authorized revision'))
        self.assertEqual(submitted['status'], 'ok')
        self.assertEqual(submitted['stage'], 'spec_review')
        stale = self.act('t1', action='review_spec', actor='rev3', role='reviewer',
                         verdict='PASS', content='Verdict: PASS')
        self.assertEqual(stale['reason'], 'fresh_reviewer_required')
        passed = self.act('t1', action='review_spec', actor='rev4', role='reviewer',
                          verdict='PASS', content='Verdict: PASS')
        self.assertEqual(passed['stage'], 'planning')

    def test_user_authorized_reopen_returns_implementing_after_review_limit(self):
        self.implementing()
        for index, reviewer in enumerate(('impl-rev1', 'impl-rev2', 'impl-rev3'), start=1):
            out = self.act('t1', action='review_implementation', actor=reviewer, role='reviewer',
                           verdict='REVISE', content=f'missing evidence {index}')
            if index < 3:
                self.assertEqual(out['stage'], 'implementing')
                (self.root / 'README.md').write_text(f'base\nchanged {index}\n')
                self.assertEqual(self.act('t1', action='submit_implementation', actor='impl',
                                          role='implementer')['stage'], 'implementation_review')
            else:
                self.assertEqual(out['reason'], 'review_limit')
                self.assertEqual(out['stage'], 'blocked')
        blocked = self.act('t1', action='submit_implementation', actor='impl', role='implementer')
        self.assertEqual(blocked['reason'], 'invalid_transition')
        reopened = self.act('t1', action='reopen_review', actor='root',
                            reason='Continue implementation after the review limit')
        self.assertEqual(reopened['status'], 'ok')
        self.assertEqual(reopened['stage'], 'implementing')
        state = self.read_state()
        self.assertEqual(state['attempts']['implementation'], 0)
        self.assertTrue(state.get('write_open'))
        (self.root / 'README.md').write_text('base\nchanged after reopen\n')
        submitted = self.act('t1', action='submit_implementation', actor='impl', role='implementer')
        self.assertEqual(submitted['status'], 'ok')
        self.assertEqual(submitted['stage'], 'implementation_review')

if __name__ == '__main__':
    unittest.main()
