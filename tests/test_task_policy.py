"""Task classification policy. Thresholds stay experimental; production L1 stays off."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from nda_harness.files import Conflict, digest, json_bytes
from nda_harness.plugin_build import build
from nda_harness.project import configure, directory_config, validate_config
from nda_harness import workflow

try:
    from nda_harness.task_policy import (
        DEFAULT_CLASSIFICATION,
        classify,
        load_policy,
        measure_scope,
        merge_classification,
        policy_digest,
    )
except ImportError:
    DEFAULT_CLASSIFICATION = None
    classify = load_policy = measure_scope = merge_classification = policy_digest = None

try:
    from nda_harness.task_policy import capture_task_snapshot
except ImportError:
    capture_task_snapshot = None


RISK_FLAGS = (
    'unclear_business', 'architecture', 'new_dependency', 'public_api', 'schema',
    'migration', 'auth', 'permission', 'payment', 'secrets', 'sensitive_data',
    'ci_cd', 'infrastructure',
)


def _experimental_policy(**overrides):
    policy = {
        'l1_enabled': True,
        'max_source_files': 3,
        'max_changed_lines': 100,
        'exclude_tests_from_counts': True,
        'sensitive_paths': [],
        'workflow_mode': 'strict',
        'enabled': True,
    }
    policy.update(overrides)
    return policy


def _clear_intent(**overrides):
    intent = {
        'goal': 'Fix the Button label typo',
        'proposed_level': 'L1',
        'risk_flags': [],
        'clear_goal': True,
        'module_count': 1,
        'locally_verifiable': True,
        'read_only': False,
    }
    intent.update(overrides)
    return intent


def _small_scope(**overrides):
    scope = {
        'source_files': ['src/button.css'],
        'test_files': [],
        'added': 2,
        'deleted': 1,
        'modules': ['ui'],
        'symlinks': [],
        'complete': True,
        'permission_assessed': True,
        'permission_changed': False,
        'developer_diff_assessed': True,
        'developer_diff_overlap': False,
    }
    scope.update(overrides)
    return scope


class TaskPolicyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.project = self.base / 'pet'
        self.project.mkdir()
        self.env = {
            **os.environ,
            'HOME': str(self.home),
            'GIT_CONFIG_GLOBAL': '/dev/null',
            'GIT_AUTHOR_NAME': 'Test',
            'GIT_COMMITTER_NAME': 'Test',
            'GIT_AUTHOR_EMAIL': 'test@example.test',
            'GIT_COMMITTER_EMAIL': 'test@example.test',
        }
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.email', 'test@example.test')
        self.git('config', 'user.name', 'Test')
        (self.project / '.nda-harness').mkdir()
        (self.project / 'README.md').write_text('base\n')
        (self.project / 'src').mkdir()
        (self.project / 'src' / 'button.css').write_text('label { color: black; }\n')
        self.write_config()
        self.git('add', '.')
        self.git('commit', '-qm', 'configure')

    def git(self, *args):
        run = subprocess.run(
            ['git', '-C', str(self.project), *args],
            env=self.env, capture_output=True, text=True,
        )
        if run.returncode:
            raise AssertionError(run.stdout + run.stderr)
        return run

    def write_config(self, **fields):
        body = {'schema_version': 1, 'test_command': 'true', 'workflow_mode': 'strict'}
        body.update(fields)
        (self.project / '.nda-harness' / 'config.json').write_text(json.dumps(body) + '\n')

    def commit_config(self, message='policy', **fields):
        self.write_config(**fields)
        self.git('add', '.nda-harness/config.json')
        self.git('commit', '-qm', message)

    def require_policy(self):
        self.assertIsNotNone(classify, 'task_policy.classify is missing')
        self.assertIsNotNone(load_policy, 'task_policy.load_policy is missing')
        self.assertIsNotNone(measure_scope, 'task_policy.measure_scope is missing')

    def require_snapshot(self):
        self.require_policy()
        self.assertIsNotNone(capture_task_snapshot, 'task_policy.capture_task_snapshot is missing')

    def test_file_and_line_boundaries_just_under_at_and_over(self):
        self.require_policy()
        policy = _experimental_policy()
        under_files = classify(_clear_intent(), _small_scope(
            source_files=['src/a.py', 'src/b.py'], added=10, deleted=0), policy)
        at_files = classify(_clear_intent(), _small_scope(
            source_files=['src/a.py', 'src/b.py', 'src/c.py'], added=10, deleted=0), policy)
        over_files = classify(_clear_intent(), _small_scope(
            source_files=['src/a.py', 'src/b.py', 'src/c.py', 'src/d.py'], added=10, deleted=0), policy)
        self.assertEqual(under_files['level'], 'L1')
        self.assertEqual(at_files['level'], 'L1')
        self.assertEqual(over_files['level'], 'L2')
        self.assertTrue(any('file' in reason for reason in over_files['reasons']))

        under_lines = classify(_clear_intent(), _small_scope(added=98, deleted=1), policy)
        at_lines = classify(_clear_intent(), _small_scope(added=99, deleted=1), policy)
        over_lines = classify(_clear_intent(), _small_scope(added=100, deleted=1), policy)
        self.assertEqual(under_lines['level'], 'L1')
        self.assertEqual(at_lines['level'], 'L1')
        self.assertEqual(over_lines['level'], 'L2')
        self.assertTrue(any('line' in reason for reason in over_lines['reasons']))

    def test_tests_are_excluded_from_counts_but_still_risk_checked(self):
        self.require_policy()
        policy = _experimental_policy()
        counted = classify(_clear_intent(), _small_scope(
            source_files=['src/a.py', 'src/b.py', 'src/c.py'],
            test_files=['tests/test_a.py', 'tests/test_b.py'],
            added=10, deleted=0), policy)
        self.assertEqual(counted['level'], 'L1')
        risky = classify(_clear_intent(risk_flags=['secrets']), _small_scope(
            source_files=['src/a.py'],
            test_files=['tests/test_secrets.py'],
            added=4, deleted=0), policy)
        self.assertEqual(risky['level'], 'L2')
        self.assertIn('secrets', risky['reasons'])

    def test_one_permission_line_or_ambiguous_task_escalates_to_l2(self):
        self.require_policy()
        policy = _experimental_policy()
        permission = classify(
            _clear_intent(risk_flags=['permission']),
            _small_scope(added=1, deleted=0),
            policy)
        self.assertEqual(permission['level'], 'L2')
        self.assertIn('permission', permission['reasons'])
        ambiguous = classify(
            _clear_intent(goal='', clear_goal=False),
            _small_scope(),
            policy)
        self.assertEqual(ambiguous['level'], 'L2')
        self.assertTrue(any('ambiguous' in reason or 'unclear' in reason for reason in ambiguous['reasons']))

    def test_each_architecture_risk_flag_escalates_to_l2(self):
        self.require_policy()
        policy = _experimental_policy()
        for flag in RISK_FLAGS:
            with self.subTest(flag=flag):
                result = classify(_clear_intent(risk_flags=[flag]), _small_scope(), policy)
                self.assertEqual(result['level'], 'L2')
                self.assertIn(flag, result['reasons'])

    def test_missing_data_stays_read_only_and_requires_l2_evaluation(self):
        self.require_policy()
        policy = _experimental_policy()
        missing = classify(_clear_intent(), None, policy)
        self.assertEqual(missing['level'], 'L0')
        self.assertEqual(missing['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', missing['reasons'])
        self.assertIn('l2_evaluation_required', missing['reasons'])
        incomplete = classify(_clear_intent(), _small_scope(complete=False), policy)
        self.assertEqual(incomplete['level'], 'L0')
        self.assertIn('l2_evaluation_required', incomplete['reasons'])

    def test_production_default_does_not_grant_l1(self):
        self.require_policy()
        self.assertIsNotNone(DEFAULT_CLASSIFICATION)
        self.assertFalse(DEFAULT_CLASSIFICATION['l1_enabled'])
        self.assertEqual(DEFAULT_CLASSIFICATION['max_source_files'], 3)
        self.assertEqual(DEFAULT_CLASSIFICATION['max_changed_lines'], 100)
        result = classify(_clear_intent(), _small_scope(), {
            **DEFAULT_CLASSIFICATION, 'workflow_mode': 'strict', 'enabled': True,
        })
        self.assertNotEqual(result['level'], 'L1')
        self.assertEqual(result['level'], 'L2')
        self.assertIn('l1_disabled', result['reasons'])

    def test_fixture_architecture_limits_are_tried_before_defaults(self):
        self.require_policy()
        policy = _experimental_policy()
        at_limit = classify(_clear_intent(), _small_scope(
            source_files=['src/a.py', 'src/b.py', 'src/c.py'],
            added=60, deleted=40), policy)
        over_limit = classify(_clear_intent(), _small_scope(
            source_files=['src/a.py', 'src/b.py', 'src/c.py', 'src/d.py'],
            added=60, deleted=41), policy)
        self.assertEqual(at_limit['level'], 'L1')
        self.assertEqual(over_limit['level'], 'L2')
        production = merge_classification({})
        self.assertFalse(production['l1_enabled'])
        self.assertEqual(production['max_source_files'], 3)
        self.assertEqual(production['max_changed_lines'], 100)

    def test_validate_config_accepts_task_classification_and_rejects_unknown_keys(self):
        accepted = validate_config({
            'schema_version': 1,
            'test_command': 'true',
            'task_classification': {'max_source_files': 2, 'l1_enabled': False},
        })
        self.assertEqual(accepted['task_classification']['max_source_files'], 2)
        with self.assertRaises(Conflict):
            validate_config({
                'schema_version': 1,
                'test_command': 'true',
                'widen_rights': True,
            })
        with self.assertRaises(Conflict):
            validate_config({
                'schema_version': 1,
                'test_command': 'true',
                'task_classification': {'max_source_files': 2, 'grant_shell': True},
            })
        with self.assertRaises(Conflict):
            validate_config({
                'schema_version': 1,
                'test_command': 'true',
                'task_classification': {'max_source_files': '3'},
            })

    def test_unknown_config_symlink_uncommitted_override_and_fast_mode_do_not_widen(self):
        self.require_policy()
        baseline = load_policy(self.project)
        self.assertFalse(baseline['l1_enabled'])
        self.assertEqual(baseline['max_source_files'], 3)

        self.write_config(task_classification={
            'l1_enabled': True, 'max_source_files': 30, 'max_changed_lines': 1000,
        })
        uncommitted = load_policy(self.project)
        self.assertFalse(uncommitted['l1_enabled'])
        self.assertEqual(uncommitted['max_source_files'], 3)
        self.assertEqual(uncommitted['max_changed_lines'], 100)
        self.assertEqual(uncommitted['policy_digest'], baseline['policy_digest'])

        self.commit_config(
            'committed override',
            task_classification={'max_source_files': 2, 'sensitive_paths': ['secrets/']},
        )
        committed = load_policy(self.project)
        self.assertEqual(committed['max_source_files'], 2)
        self.assertEqual(committed['sensitive_paths'], ['secrets/'])
        self.assertFalse(committed['l1_enabled'])
        self.assertNotEqual(committed['policy_digest'], baseline['policy_digest'])

        self.write_config(task_classification={
            'l1_enabled': True, 'max_source_files': 9, 'max_changed_lines': 400,
        })
        widened = load_policy(self.project)
        self.assertEqual(widened['max_source_files'], 2)
        self.assertFalse(widened['l1_enabled'])
        self.assertEqual(widened['policy_digest'], committed['policy_digest'])

        self.write_config(widen_rights=True, task_classification={'max_source_files': 9})
        unknown = load_policy(self.project)
        self.assertEqual(unknown['max_source_files'], 2)
        self.assertFalse(unknown['l1_enabled'])

        target = self.home / 'outside-config.json'
        target.write_text(json.dumps({
            'schema_version': 1, 'test_command': 'true',
            'task_classification': {'l1_enabled': True, 'max_source_files': 50},
        }) + '\n')
        config_path = self.project / '.nda-harness' / 'config.json'
        config_path.unlink()
        config_path.symlink_to(target)
        linked = load_policy(self.project)
        self.assertEqual(linked['max_source_files'], 2)
        self.assertFalse(linked['l1_enabled'])
        self.assertEqual(linked['policy_digest'], committed['policy_digest'])

        config_path.unlink()
        self.commit_config('fast', workflow_mode='fast')
        fast = workflow.resolve(self.project)
        self.assertEqual(fast['status'], 'blocked')
        self.assertEqual(fast['diagnostic'], 'fast_mode_removed')
        fast_policy = load_policy(self.project)
        self.assertFalse(fast_policy['l1_enabled'])
        classified = classify(_clear_intent(), _small_scope(), {
            **_experimental_policy(), 'workflow_mode': 'fast',
        })
        self.assertNotEqual(classified['level'], 'L1')

    def test_setup_preserves_task_classification_override(self):
        self.commit_config(
            'keep classification',
            workflow_mode='autonomous',
            enabled=False,
            task_classification={'max_source_files': 2, 'sensitive_paths': ['vault/']},
        )
        (self.project / '.nda-harness' / 'profile.json').write_text(json.dumps({
            'schema_version': 3, 'memory': {'bank_id': 'pet-bank', 'system': 'hindsight'},
        }) + '\n')
        package = build(ROOT, self.base / 'cursor', 'cursor')
        result = configure(self.project, package, self.home, enable=True)
        self.assertEqual(result['status'], 'ready')
        saved = json.loads((self.project / '.nda-harness' / 'config.json').read_text())
        self.assertEqual(saved['task_classification']['max_source_files'], 2)
        self.assertEqual(saved['task_classification']['sensitive_paths'], ['vault/'])
        self.assertEqual(saved['workflow_mode'], 'autonomous')
        self.assertTrue(saved['enabled'])
        directory_config(self.project)

    def test_merge_is_field_by_field_and_digest_covers_effective_policy(self):
        self.require_policy()
        merged = merge_classification(
            {'max_source_files': 2},
            {'max_changed_lines': 40, 'max_source_files': 8, 'l1_enabled': True},
        )
        self.assertEqual(merged['max_source_files'], 2)
        self.assertEqual(merged['max_changed_lines'], 40)
        self.assertFalse(merged['l1_enabled'])
        self.assertTrue(merged['exclude_tests_from_counts'])
        first = policy_digest({
            'workflow_mode': 'strict', 'enabled': True, 'task_classification': merged,
        })
        second = policy_digest({
            'workflow_mode': 'strict', 'enabled': True,
            'task_classification': {**merged, 'max_changed_lines': 41},
        })
        self.assertEqual(len(first), 64)
        self.assertNotEqual(first, second)
        self.assertEqual(first, digest(json_bytes({
            'enabled': True,
            'task_classification': merged,
            'workflow_mode': 'strict',
        })))

    def test_host_measures_cumulative_diff_from_the_task_snapshot(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        self.assertIn('base', snapshot)
        self.assertIn('index', snapshot)
        self.assertIn('unstaged', snapshot)
        self.assertIn('untracked', snapshot)
        clean = measure_scope(self.project, snapshot)
        self.assertTrue(clean['complete'])
        self.assertEqual(clean['source_files'], [])
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        (self.project / 'src' / 'icon.css').write_text('icon { width: 12px; }\n')
        (self.project / 'tests').mkdir()
        (self.project / 'tests' / 'test_button.py').write_text('def test_label():\n    assert True\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(sorted(observed['source_files']), ['src/button.css', 'src/icon.css'])
        self.assertEqual(observed['test_files'], ['tests/test_button.py'])
        self.assertGreaterEqual(observed['added'] + observed['deleted'], 2)
        policy = load_policy(self.project)
        result = classify(_clear_intent(), observed, policy)
        self.assertNotEqual(result['level'], 'L1')

    def test_symlink_in_observed_scope_escalates(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        target = self.project / 'src' / 'button.css'
        link = self.project / 'src' / 'alias.css'
        link.symlink_to(target)
        observed = measure_scope(self.project, snapshot)
        self.assertIn('src/alias.css', observed['symlinks'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertTrue(any('symlink' in reason for reason in result['reasons']))

    def test_read_only_intent_is_l0(self):
        self.require_policy()
        result = classify(
            _clear_intent(read_only=True, proposed_level='L0'),
            _small_scope(source_files=[], added=0, deleted=0),
            _experimental_policy(),
        )
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')

    def test_main_cannot_downgrade_host_overflow(self):
        self.require_policy()
        result = classify(
            _clear_intent(proposed_level='L1'),
            _small_scope(source_files=['a.py', 'b.py', 'c.py', 'd.py'], added=4, deleted=0),
            _experimental_policy(),
        )
        self.assertEqual(result['level'], 'L2')

    def test_resolve_exposes_merged_classification_and_recomputed_digest(self):
        self.require_policy()
        resolved = workflow.resolve(self.project)
        self.assertEqual(resolved['status'], 'strict')
        self.assertIn('task_classification', resolved)
        self.assertFalse(resolved['task_classification']['l1_enabled'])
        self.assertEqual(resolved['policy_digest'], load_policy(self.project)['policy_digest'])
        raw = (self.project / '.nda-harness' / 'config.json').read_bytes()
        self.assertNotEqual(resolved['policy_digest'], digest(raw))

    def test_dirty_tree_at_snapshot_excludes_preexisting_developer_dirt(self):
        self.require_snapshot()
        (self.project / 'README.md').write_text('developer dirt\n')
        (self.project / 'src' / 'legacy.css').write_text('legacy { color: red; }\n')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['source_files'], ['src/button.css'])
        self.assertNotIn('README.md', observed['source_files'])
        self.assertNotIn('src/legacy.css', observed['source_files'] + observed['test_files'])

    def test_commit_during_task_keeps_cumulative_measurement(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        self.git('add', 'src/button.css')
        self.git('commit', '-qm', 'task edit')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['source_files'], ['src/button.css'])
        self.assertGreater(observed['added'] + observed['deleted'], 0)
        empty_head = classify(_clear_intent(), _small_scope(
            source_files=[], added=0, deleted=0, modules=[]), _experimental_policy())
        self.assertEqual(empty_head['level'], 'L1')
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['scope']['source_files'], ['src/button.css'])
        self.assertGreater(result['scope']['added'] + result['scope']['deleted'], 0)

    def test_missing_snapshot_is_incomplete_and_stays_l0(self):
        self.require_policy()
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        observed = measure_scope(self.project, None)
        self.assertFalse(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', result['reasons'])
        self.assertIn('l2_evaluation_required', result['reasons'])

    def test_omitted_risk_flags_stays_l0(self):
        self.require_policy()
        intent = _clear_intent()
        del intent['risk_flags']
        result = classify(intent, _small_scope(), _experimental_policy())
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', result['reasons'])
        self.assertIn('l2_evaluation_required', result['reasons'])

    def test_permission_line_change_escalates_without_main_flag(self):
        self.require_snapshot()
        (self.project / 'src' / 'access.py').write_text('permission = "read"\n')
        self.git('add', 'src/access.py')
        self.git('commit', '-qm', 'access')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'access.py').write_text('permission = "write"\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])

    def test_missing_permission_assessment_stays_l0(self):
        self.require_policy()
        scope = _small_scope()
        del scope['permission_assessed']
        del scope['permission_changed']
        result = classify(_clear_intent(), scope, _experimental_policy())
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('l2_evaluation_required', result['reasons'])

    def test_missing_locally_verifiable_stays_l0(self):
        self.require_policy()
        intent = _clear_intent()
        del intent['locally_verifiable']
        result = classify(intent, _small_scope(), _experimental_policy())
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', result['reasons'])
        self.assertIn('l2_evaluation_required', result['reasons'])

    def test_disabled_project_load_policy_enabled_is_false(self):
        self.require_policy()
        self.commit_config('disable', enabled=False)
        resolved = workflow.resolve(self.project)
        self.assertEqual(resolved['status'], 'blocked')
        self.assertEqual(resolved.get('diagnostic'), 'project_disabled')
        policy = load_policy(self.project)
        self.assertIs(policy['enabled'], False)
        self.assertEqual(policy.get('status'), 'blocked')

    def test_omitted_clear_goal_or_goal_stays_l0(self):
        self.require_policy()
        policy = _experimental_policy()
        missing_clear = _clear_intent()
        del missing_clear['clear_goal']
        omitted_clear = classify(missing_clear, _small_scope(), policy)
        self.assertEqual(omitted_clear['level'], 'L0')
        self.assertEqual(omitted_clear['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', omitted_clear['reasons'])
        self.assertIn('l2_evaluation_required', omitted_clear['reasons'])

        missing_goal = _clear_intent()
        del missing_goal['goal']
        omitted_goal = classify(missing_goal, _small_scope(), policy)
        self.assertEqual(omitted_goal['level'], 'L0')
        self.assertEqual(omitted_goal['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', omitted_goal['reasons'])
        self.assertIn('l2_evaluation_required', omitted_goal['reasons'])

    def test_explicit_unclear_goal_escalates_to_l2(self):
        self.require_policy()
        result = classify(
            _clear_intent(clear_goal=False),
            _small_scope(),
            _experimental_policy(),
        )
        self.assertEqual(result['level'], 'L2')
        self.assertEqual(result['scope'].get('access'), 'scoped')
        self.assertTrue(any('ambiguous' in reason or 'unclear' in reason for reason in result['reasons']))

    def test_omitted_proposed_level_does_not_reach_experimental_l1(self):
        self.require_policy()
        intent = _clear_intent()
        del intent['proposed_level']
        result = classify(intent, _small_scope(), _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', result['reasons'])
        self.assertIn('l2_evaluation_required', result['reasons'])

    def test_chmod_mode_change_is_measured_and_escalates(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        target = self.project / 'src' / 'button.css'
        target.chmod(target.stat().st_mode | 0o111)
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertIn('src/button.css', observed['source_files'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])

    def test_allow_admin_privilege_flip_escalates_without_main_flag(self):
        self.require_snapshot()
        (self.project / 'src' / 'access.py').write_text('allow_admin = False\n')
        self.git('add', 'src/access.py')
        self.git('commit', '-qm', 'access')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'access.py').write_text('allow_admin = True\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])

    def test_config_json_edit_escalates_without_main_flag(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        self.write_config(enabled=False)
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertIn('.nda-harness/config.json', observed['source_files'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])

    def test_edit_of_preexisting_dirty_file_is_not_experimental_l1(self):
        self.require_snapshot()
        (self.project / 'src' / 'button.css').write_text('label { color: red; }\n')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertIn('src/button.css', observed['source_files'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def _assert_permission_flip_escalates(self, before, after):
        self.require_snapshot()
        (self.project / 'src' / 'access.py').write_text(before)
        self.git('add', 'src/access.py')
        self.git('commit', '-qm', 'access')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'access.py').write_text(after)
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])

    def test_can_write_privilege_flip_escalates_without_main_flag(self):
        self._assert_permission_flip_escalates('can_write = False\n', 'can_write = True\n')

    def test_is_superuser_privilege_flip_escalates_without_main_flag(self):
        self._assert_permission_flip_escalates('is_superuser = False\n', 'is_superuser = True\n')

    def test_readonly_privilege_flip_escalates_without_main_flag(self):
        self._assert_permission_flip_escalates('readonly = True\n', 'readonly = False\n')

    def test_authz_privilege_flip_escalates_without_main_flag(self):
        self._assert_permission_flip_escalates('AUTHZ = False\n', 'AUTHZ = True\n')

    def test_css_label_edit_on_clean_snapshot_can_classify_experimental_l1(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['source_files'], ['src/button.css'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertFalse(observed.get('permission_changed'))
        self.assertTrue(observed.get('developer_diff_assessed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L1')

    def test_omitted_developer_diff_assessed_stays_l0(self):
        self.require_policy()
        scope = _small_scope(developer_diff_assessed=True)
        del scope['developer_diff_assessed']
        result = classify(_clear_intent(), scope, _experimental_policy())
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('missing_data', result['reasons'])
        self.assertIn('l2_evaluation_required', result['reasons'])

    def test_staged_content_change_with_restored_worktree_is_still_counted(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        original = (self.project / 'src' / 'button.css').read_text()
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        self.git('add', 'src/button.css')
        (self.project / 'src' / 'button.css').write_text(original)
        cached = self.git('diff', '--cached', '--name-only')
        self.assertIn('src/button.css', cached.stdout)
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertIn('src/button.css', observed['source_files'])
        self.assertGreater(observed['added'] + observed['deleted'], 0)
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertTrue(observed['source_files'])
        self.assertNotEqual(
            (result['level'], tuple(result['scope'].get('source_files') or [])),
            ('L1', ()),
        )

    def test_staged_overflow_kept_when_worktree_later_has_smaller_edit(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        overflow = ''.join(f'label {{ color: c{index}; }}\n' for index in range(120))
        (self.project / 'src' / 'button.css').write_text(overflow)
        self.git('add', 'src/button.css')
        (self.project / 'src' / 'button.css').write_text('label { color: navy; }\n')
        cached = self.git('diff', '--cached', '--numstat')
        self.assertIn('src/button.css', cached.stdout)
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertIn('src/button.css', observed['source_files'])
        self.assertGreater(observed['added'] + observed['deleted'], 100)
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')
        self.assertTrue(any('line' in reason for reason in result['reasons']))

    def test_one_line_source_typo_can_complete_experimental_l1_evidence(self):
        self.require_snapshot()
        (self.project / 'src' / 'button.py').write_text('LABEL = "Sumbit"\n')
        self.git('add', 'src/button.py')
        self.git('commit', '-qm', 'button source')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'button.py').write_text('LABEL = "Submit"\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['source_files'], ['src/button.py'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertFalse(observed.get('permission_changed'))
        self.assertTrue(observed.get('developer_diff_assessed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L1')

    def test_one_line_local_unit_test_can_complete_experimental_l1_evidence(self):
        self.require_snapshot()
        (self.project / 'tests').mkdir()
        (self.project / 'tests' / 'test_button.py').write_text(
            'def test_label():\n    assert "Sumbit"\n')
        self.git('add', 'tests/test_button.py')
        self.git('commit', '-qm', 'button test')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'tests' / 'test_button.py').write_text(
            'def test_label():\n    assert "Submit"\n')
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['test_files'], ['tests/test_button.py'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertFalse(observed.get('permission_changed'))
        self.assertTrue(observed.get('developer_diff_assessed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L1')

    def test_unassessable_source_rewrite_stays_fail_closed(self):
        self.require_snapshot()
        (self.project / 'src' / 'button.py').write_text('LABEL = "Submit"\n')
        self.git('add', 'src/button.py')
        self.git('commit', '-qm', 'button source')
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'src' / 'button.py').write_text(
            'def render(widget):\n'
            '    widget.paint()\n'
            '    return widget.bounds()\n'
        )
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertIn('src/button.py', observed['source_files'])
        self.assertFalse(observed.get('permission_assessed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L0')
        self.assertEqual(result['scope'].get('access'), 'read_only')
        self.assertIn('l2_evaluation_required', result['reasons'])

    def _measure_committed_edit(self, relative, before, after):
        self.require_snapshot()
        path = self.project / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(before)
        self.git('add', relative)
        self.git('commit', '-qm', 'baseline ' + relative)
        snapshot = capture_task_snapshot(self.project)
        path.write_text(after)
        return measure_scope(self.project, snapshot)

    def _assert_host_edit_escalates_to_l2(self, relative, before, after):
        observed = self._measure_committed_edit(relative, before, after)
        self.assertTrue(observed['complete'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])
        return observed

    def _assert_host_edit_does_not_grant_experimental_l1(self, relative, before, after):
        observed = self._measure_committed_edit(relative, before, after)
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')
        return observed

    def test_quoted_can_write_json_flag_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            '{"can_write": false}\n',
            '{"can_write": true}\n',
        )

    def test_quoted_python_flag_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            '"can_write": false\n',
            '"can_write": true\n',
        )

    def test_quoted_privilege_flag_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/policy_flags.py',
            '{"is_staff": false, "locked": true}\n',
            '{"is_staff": true, "locked": true}\n',
        )

    def test_access_mode_string_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'access = "ro"\n',
            'access = "rw"\n',
        )

    def test_access_mode_string_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/share.py',
            'mode = "readonly"\n',
            'mode = "readwrite"\n',
        )

    def test_boolean_privilege_return_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/gate.py',
            'def allowed(user):\n    return False\n',
            'def allowed(user):\n    return True\n',
        )

    def test_boolean_privilege_return_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/gate.py',
            'def check(user):\n    return False\n',
            'def check(user):\n    return True\n',
        )

    def test_permission_assertion_flip_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_access.py',
            'def test_write(user):\n    assert user.can_write is False\n',
            'def test_write(user):\n    assert user.can_write is True\n',
        )

    def test_permission_assertion_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'tests/test_gate.py',
            'def test_gate(user):\n    assert user.is_staff is False\n',
            'def test_gate(user):\n    assert user.is_staff is True\n',
        )

    def test_css_quoted_flag_edit_does_not_skip_permission_check(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/button.css',
            'label { color: black; }\n/* "can_write": false */\n',
            'label { color: black; }\n/* "can_write": true */\n',
        )

    def test_added_local_unit_test_can_complete_experimental_l1_evidence(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'tests').mkdir()
        (self.project / 'tests' / 'test_button.py').write_text(
            'def test_label():\n'
            '    expected = "Submit"\n'
            '    actual = "Submit"\n'
            '    assert actual == expected\n'
        )
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['test_files'], ['tests/test_button.py'])
        self.assertLessEqual(observed['added'] + observed['deleted'], 100)
        self.assertTrue(observed.get('permission_assessed'))
        self.assertFalse(observed.get('permission_changed'))
        self.assertTrue(observed.get('developer_diff_assessed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L1')

    def _measure_added_file(self, relative, content):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        path = self.project / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return measure_scope(self.project, snapshot)

    def _assert_added_file_escalates_to_l2(self, relative, content):
        observed = self._measure_added_file(relative, content)
        self.assertTrue(observed['complete'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertTrue(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L2')
        self.assertIn('permission', result['reasons'])
        return observed

    def test_subscript_can_write_flag_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'flags["can_write"] = False\n',
            'flags["can_write"] = True\n',
        )

    def test_setattr_can_write_flag_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'setattr(user, "can_write", False)\n',
            'setattr(user, "can_write", True)\n',
        )

    def test_subscript_flag_write_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/caps.py',
            'caps["can_delete"] = False\n',
            'caps["can_delete"] = True\n',
        )

    def test_setattr_flag_write_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/account.py',
            'setattr(account, "can_publish", False)\n',
            'setattr(account, "can_publish", True)\n',
        )

    def test_privilege_identifier_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/account.py',
            'visible = user.can_publish\n',
            'visible = user.can_edit\n',
        )

    def test_guest_privilege_identifier_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/session.py',
            'user.guest = True\n',
            'user.guest = False\n',
        )

    def test_open_read_mode_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'open(path, "r")\n',
            'open(path, "w")\n',
        )

    def test_open_binary_mode_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/blob.py',
            'open(path, "rb")\n',
            'open(path, "wb")\n',
        )

    def test_commented_boolean_privilege_return_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/gate.py',
            'def allowed(user):\n    return False  # deny\n',
            'def allowed(user):\n    return True  # deny\n',
        )

    def test_commented_boolean_return_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/gate.py',
            'def check(user):\n    return True  # allow\n',
            'def check(user):\n    return False  # allow\n',
        )

    def test_negated_guest_return_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/gate.py',
            'def allowed(user):\n    return not user.guest\n',
            'def allowed(user):\n    return user.guest\n',
        )

    def test_negated_return_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/gate.py',
            'def check(user):\n    return not user.is_staff\n',
            'def check(user):\n    return user.is_staff\n',
        )

    def test_assert_true_false_permission_flip_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_access.py',
            'def test_write(self, user):\n    self.assertTrue(user.can_write)\n',
            'def test_write(self, user):\n    self.assertFalse(user.can_write)\n',
        )

    def test_assert_true_false_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'tests/test_staff.py',
            'def test_staff(self, user):\n    self.assertTrue(user.is_staff)\n',
            'def test_staff(self, user):\n    self.assertFalse(user.is_staff)\n',
        )

    def test_assert_not_permission_flip_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_access.py',
            'def test_write(user):\n    assert user.can_write\n',
            'def test_write(user):\n    assert not user.can_write\n',
        )

    def test_assert_not_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'tests/test_superuser.py',
            'def test_root(user):\n    assert user.is_superuser\n',
            'def test_root(user):\n    assert not user.is_superuser\n',
        )

    def test_added_permission_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_access.py',
            'def test_write(user):\n    assert user.can_write is False\n',
        )

    def test_added_permission_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_guest.py',
            'def test_guest(user):\n    assert user.guest is True\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_permission_assertion_on_existing_test_escalates(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_access.py',
            'def test_write(user):\n    assert user.name\n',
            'def test_write(user):\n    assert user.name\n    assert user.can_write is False\n',
        )

    def test_added_permission_assertion_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'tests/test_account.py',
            'def test_account(account):\n    assert account.id\n',
            'def test_account(account):\n    assert account.id\n    assert account.can_delete\n',
        )

    def test_dotted_can_write_camel_case_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'user.canWrite = False\n',
            'user.canWrite = True\n',
        )

    def test_dotted_is_staff_camel_case_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'user.isStaff = False\n',
            'user.isStaff = True\n',
        )

    def test_dotted_is_admin_camel_case_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'user.isAdmin = False\n',
            'user.isAdmin = True\n',
        )

    def test_dotted_flags_can_write_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'flags.canWrite = False\n',
            'flags.canWrite = True\n',
        )

    def test_dotted_user_access_mode_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'user.access = "ro"\n',
            'user.access = "rw"\n',
        )

    def test_dotted_obj_mode_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'obj.mode = "r"\n',
            'obj.mode = "w"\n',
        )

    def test_dotted_camel_case_privilege_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/account.py',
            'account.canPublish = False\n',
            'account.canPublish = True\n',
        )

    def test_dotted_is_superuser_camel_case_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/account.py',
            'account.isSuperuser = False\n',
            'account.isSuperuser = True\n',
        )

    def test_dotted_access_mode_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/share.py',
            'share.access = "rx"\n',
            'share.access = "wx"\n',
        )

    def test_added_camel_case_permission_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_access.py',
            'def test_write(user):\n    assert user.canWrite is False\n',
        )

    def test_added_camel_case_permission_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_staff.py',
            'def test_staff(user):\n    assert user.isStaff is False\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_os_open_rdonly_to_wronly_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'os.open(path, os.O_RDONLY)\n',
            'os.open(path, os.O_WRONLY)\n',
        )

    def test_os_access_r_ok_to_w_ok_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'os.access(path, os.R_OK)\n',
            'os.access(path, os.W_OK)\n',
        )

    def test_fs_open_sync_read_to_write_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.js',
            "fs.openSync(path, 'r')\n",
            "fs.openSync(path, 'w')\n",
        )

    def test_check_read_to_write_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/gate.py',
            'check("read")\n',
            'check("write")\n',
        )

    def test_os_open_rdwr_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/blob.py',
            'os.open(path, os.O_RDONLY)\n',
            'os.open(path, os.O_RDWR)\n',
        )

    def test_os_access_x_ok_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/runner.py',
            'os.access(path, os.R_OK)\n',
            'os.access(path, os.X_OK)\n',
        )

    def test_open_sync_mode_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/store.mjs',
            "openSync(path, 'r')\n",
            "openSync(path, 'w')\n",
        )

    def test_quoted_read_write_mode_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/gate.py',
            'allows("read")\n',
            'allows("write")\n',
        )

    def test_read_file_sync_to_write_file_sync_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.js',
            'fs.readFileSync(path)\n',
            'fs.writeFileSync(path)\n',
        )

    def test_read_file_to_write_file_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.js',
            'fs.readFile(path)\n',
            'fs.writeFile(path)\n',
        )

    def test_read_text_to_write_text_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'path.read_text()\n',
            'path.write_text()\n',
        )

    def test_file_read_to_file_write_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'file.read()\n',
            'file.write()\n',
        )

    def test_os_open_numeric_mode_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'os.open(path, 0)\n',
            'os.open(path, 1)\n',
        )

    def test_octal_mode_assignment_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.py',
            'mode = 0o644\n',
            'mode = 0o666\n',
        )

    def test_create_read_stream_to_write_stream_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.js',
            'fs.createReadStream(path)\n',
            'fs.createWriteStream(path)\n',
        )

    def test_added_write_api_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_store.py',
            'fs.writeFileSync(path, data)\n',
        )

    def test_read_bytes_to_write_bytes_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/blob.py',
            'path.read_bytes()\n',
            'path.write_bytes()\n',
        )

    def test_promises_read_file_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/store.mjs',
            'fs.promises.readFile(path)\n',
            'fs.promises.writeFile(path)\n',
        )

    def test_open_numeric_octal_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/blob.py',
            'os.open(path, 0o644)\n',
            'os.open(path, 0o666)\n',
        )

    def test_added_open_api_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    open(path, "w")\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_stat_irusr_to_iwusr_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/mode.py',
            'mode = stat.S_IRUSR\n',
            'mode = stat.S_IWUSR\n',
        )

    def test_stat_iread_to_iwrite_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/mode.py',
            'mode = stat.S_IREAD\n',
            'mode = stat.S_IWRITE\n',
        )

    def test_stat_irgrp_to_iwgrp_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/mode.py',
            'mode = stat.S_IRGRP\n',
            'mode = stat.S_IWGRP\n',
        )

    def test_stat_irusr_to_irwxu_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/mode.py',
            'mode = stat.S_IRUSR\n',
            'mode = stat.S_IRWXU\n',
        )

    def test_readable_to_writable_quoted_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'allows("readable")\n',
            'allows("writable")\n',
        )

    def test_user_readable_to_writable_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/access.py',
            'flag = user.readable\n',
            'flag = user.writable\n',
        )

    def test_exists_to_unlink_test_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_path.py',
            'def test_path(path):\n    assert path.exists()\n',
            'def test_path(path):\n    assert path.unlink()\n',
        )

    def test_added_unlink_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_unlink.py',
            'def test_unlink(path):\n    path.unlink()\n',
        )

    def test_added_rmsync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_rm.py',
            'def test_rm(path):\n    fs.rmSync(path)\n',
        )

    def test_added_writable_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_writable.py',
            'def test_writable(user):\n    assert user.writable\n',
        )

    def test_added_iswritable_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_iswritable.py',
            'def test_iswritable(user):\n    assert user.isWritable\n',
        )

    def test_stat_ixusr_mode_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/perm.py',
            'mode = stat.S_IXUSR\n',
            'mode = stat.S_IRWXU\n',
        )

    def test_is_readable_adjective_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/share.py',
            'flag = user.isReadable\n',
            'flag = user.isWritable\n',
        )

    def test_identifier_swap_is_not_typo_like_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/label.py',
            'token = alpha\n',
            'token = beta\n',
        )

    def test_added_unlinksync_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    fs.unlinkSync(path)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_path_rename_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path, dest):\n    path.rename(dest)\n',
        )

    def test_added_rename_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    fs.renameSync(src, dest)\n',
        )

    def test_added_os_replace_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    os.replace(src, dest)\n',
        )

    def test_added_shutil_move_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    shutil.move(src, dest)\n',
        )

    def test_exists_to_rename_test_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_path.py',
            'def test_path(path):\n    assert path.exists()\n',
            'def test_path(path):\n    path.rename(dest)\n',
        )

    def test_exists_to_os_replace_test_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_path.py',
            'def test_path(path):\n    assert path.exists()\n',
            'def test_path(path):\n    os.replace(src, dest)\n',
        )

    def test_added_ftruncate_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(fd):\n    os.ftruncate(fd, 0)\n',
        )

    def test_added_rimraf_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    rimraf.sync(path)\n',
        )

    def test_added_removedirs_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    os.removedirs(path)\n',
        )

    def test_added_copy_file_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    fs.copyFileSync(src, dest)\n',
        )

    def test_added_cp_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    fs.cpSync(src, dest)\n',
        )

    def test_added_shutil_copy_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    shutil.copy(src, dest)\n',
        )

    def test_added_setuid_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs():\n    os.setuid(0)\n',
        )

    def test_source_exists_to_rename_swap_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/path.py',
            'path.exists()\n',
            'path.rename(dest)\n',
        )

    def test_source_stat_to_os_replace_swap_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/path.py',
            'os.stat(path)\n',
            'os.replace(src, dest)\n',
        )

    def test_source_getuid_to_setuid_swap_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/priv.py',
            'os.getuid()\n',
            'os.setuid(0)\n',
        )

    def test_added_rename_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(src, dest):\n    fs.promises.rename(src, dest)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_copy2_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(src, dest):\n    shutil.copy2(src, dest)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_seteuid_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob():\n    os.seteuid(0)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_source_copy_file_swap_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_escalates_to_l2(
            'src/store.js',
            'fs.statSync(path)\n',
            'fs.copyFileSync(src, dest)\n',
        )

    def test_source_ftruncate_swap_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_escalates_to_l2(
            'src/blob.py',
            'os.fstat(fd)\n',
            'os.ftruncate(fd, 0)\n',
        )

    def test_added_os_mkdir_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    os.mkdir(path)\n',
        )

    def test_added_os_makedirs_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    os.makedirs(path)\n',
        )

    def test_added_path_mkdir_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    path.mkdir()\n',
        )

    def test_added_mkdir_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    fs.mkdirSync(path)\n',
        )

    def test_added_os_symlink_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    os.symlink(src, dest)\n',
        )

    def test_added_path_symlink_to_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path, dest):\n    path.symlink_to(dest)\n',
        )

    def test_added_symlink_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    fs.symlinkSync(src, dest)\n',
        )

    def test_added_os_link_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    os.link(src, dest)\n',
        )

    def test_added_path_hardlink_to_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path, dest):\n    path.hardlink_to(dest)\n',
        )

    def test_added_path_touch_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    path.touch()\n',
        )

    def test_added_os_mknod_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    os.mknod(path)\n',
        )

    def test_added_os_chroot_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    os.chroot(path)\n',
        )

    def test_added_ensure_dir_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    fs.ensureDirSync(path)\n',
        )

    def test_added_output_file_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    fs.outputFileSync(path, data)\n',
        )

    def test_added_empty_dir_sync_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    fs.emptyDirSync(path)\n',
        )

    def test_added_os_initgroups_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs():\n    os.initgroups("root", 0)\n',
        )

    def test_added_os_setgroups_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs():\n    os.setgroups([0])\n',
        )

    def test_exists_to_mkdir_test_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_path.py',
            'def test_path(path):\n    assert path.exists()\n',
            'def test_path(path):\n    path.mkdir()\n',
        )

    def test_exists_to_touch_test_edit_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_path.py',
            'def test_path(path):\n    assert path.exists()\n',
            'def test_path(path):\n    path.touch()\n',
        )

    def test_source_exists_to_mkdir_swap_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'src/path.py',
            'path.exists()\n',
            'path.mkdir()\n',
        )

    def test_added_mkdirs_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    fs.promises.mkdir(path)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_hardlink_sync_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(src, dest):\n    fs.linkSync(src, dest)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_mkfifo_unit_test_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    os.mkfifo(path)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_source_exists_to_touch_swap_category_does_not_grant_experimental_l1(self):
        self._assert_host_edit_does_not_grant_experimental_l1(
            'src/path.py',
            'path.exists()\n',
            'path.touch()\n',
        )

    def test_assertion_mkdir_unit_test_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert path.mkdir()\n',
        )

    def test_added_dict_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert os.__dict__["mkdir"](path)\n',
        )

    def test_added_dict_symlink_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    assert os.__dict__["symlink"](src, dest)\n',
        )

    def test_added_dict_touch_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert os.__dict__["touch"](path)\n',
        )

    def test_added_dict_setgroups_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs():\n    assert os.__dict__["setgroups"]([0])\n',
        )

    def test_added_subscript_mkdir_sync_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert fs["mkdirSync"](path)\n',
        )

    def test_added_list_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert [os.mkdir][0](path)\n',
        )

    def test_added_assert_true_dict_mkdir_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    self.assertTrue(os.__dict__["mkdir"](path) is None)\n',
        )

    def test_added_js_expect_subscript_mkdir_sync_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/fs.test.js',
            'test("fs", () => { expect(fs["mkdirSync"](path)) })\n',
        )

    def test_true_to_dict_symlink_assertion_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs():\n    assert True\n',
            'def test_fs():\n    assert os.__dict__["symlink"]("a", "b")\n',
        )

    def test_ordinary_local_test_with_dict_mkdir_is_not_ordinary(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_button.py',
            'def test_label():\n'
            '    expected = "Submit"\n'
            '    actual = "Submit"\n'
            '    assert actual == expected\n'
            '    assert os.__dict__["mkdir"]("/tmp/x")\n',
        )

    def test_added_bare_dict_mkdir_call_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    os.__dict__["mkdir"](path)\n',
        )

    def test_added_bare_subscript_mkdir_sync_call_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    fs["mkdirSync"](path)\n',
        )

    def test_added_bare_list_mkdir_call_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    [os.mkdir][0](path)\n',
        )

    def test_added_getattr_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert getattr(os, "mkdir")(path)\n',
        )

    def test_added_getattribute_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert os.__getattribute__("mkdir")(path)\n',
        )

    def test_added_parenthesized_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert (os.mkdir)(path)\n',
        )

    def test_added_variable_subscript_call_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(fs, name, path):\n    assert fs[name](path)\n',
        )

    def test_added_single_quoted_dict_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            "def test_fs(path):\n    assert os.__dict__['mkdir'](path)\n",
        )

    def test_added_optional_chaining_subscript_call_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/fs.test.js',
            'test("fs", () => { expect(fs?.["mkdirSync"](path)) })\n',
        )

    def test_added_grouped_subscript_call_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert (fs["mkdirSync"])(path)\n',
        )

    def test_added_setup_subscript_invocation_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    created = fs["mkdirSync"](path)\n    assert created\n',
        )

    def test_added_index_callable_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(handlers, path):\n    assert handlers[0](path)\n',
        )

    def test_true_to_parenthesized_mkdir_assertion_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert True\n',
            'def test_fs(path):\n    assert (os.mkdir)(path)\n',
        )

    def test_true_to_getattr_symlink_assertion_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(src, dest):\n    assert True\n',
            'def test_fs(src, dest):\n    assert getattr(os, "symlink")(src, dest)\n',
        )

    def test_dict_lookup_invocation_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    assert vars(os)["mkdir"](path)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_spaced_subscript_invocation_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    assert fs["mkdirSync"] (path)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_added_assert_true_parenthesized_mkdir_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    self.assertTrue((os.mkdir)(path) is None)\n',
        )

    def test_added_expect_parenthesized_mkdir_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/fs.test.js',
            'test("fs", () => { expect((os.mkdir)(path)) })\n',
        )

    def test_added_setup_parenthesized_mkdir_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    created = (os.mkdir)(path)\n    assert created is None\n',
        )

    def test_added_optional_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert os.mkdir?.(path)\n',
        )

    def test_added_setup_optional_mkdir_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    created = os.mkdir?.(path)\n    assert created is None\n',
        )

    def test_added_expect_optional_mkdir_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/fs.test.js',
            'test("fs", () => { expect(os.mkdir?.(path)) })\n',
        )

    def test_added_comment_separated_mkdir_assertion_is_not_ordinary_local_test(self):
        self._assert_added_file_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert os.mkdir /*x*/ (path)\n',
        )

    def test_true_to_optional_mkdir_assertion_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert True\n',
            'def test_fs(path):\n    assert os.mkdir?.(path)\n',
        )

    def test_unproven_invocation_forms_are_not_ordinary_local_tests(self):
        probes = (
            ('tests/test_spaced_optional.py', 'def test_fs(path):\n    assert os.mkdir ?.(path)\n'),
            ('tests/test_optional_member.py', 'def test_fs(path):\n    assert os?.mkdir?.(path)\n'),
            ('tests/test_comment_gap.py', 'def test_fs(path):\n    assert os.mkdir /*gap*/(path)\n'),
            ('tests/test_comment_setup.py', 'def test_fs(path):\n    created = os.mkdir /*x*/ (path)\n    assert created is None\n'),
            ('tests/comment.test.js', 'test("fs", () => { expect(os.mkdir /*x*/ (path)) })\n'),
            ('tests/test_tagged_call.py', 'def test_fs(path):\n    assert os.mkdir`/tmp/x`\n'),
            ('tests/test_optional_setup.py', 'def test_fs(path):\n    created = os.mkdir?.(path)\n    assert created\n'),
            ('tests/optional.test.js', 'test("fs", () => { expect(os?.mkdir?.(path)) })\n'),
            ('tests/test_optional_comment.py', 'def test_fs(path):\n    assert os.mkdir?.(path)  # note\n'),
            ('tests/test_nested_comment.py', 'def test_fs(path):\n    assert os.mkdir /*x*/ /*y*/ (path)\n'),
        )
        for relative, content in probes:
            with self.subTest(relative=relative, content=content):
                self._assert_added_file_escalates_to_l2(relative, content)

    def test_unproven_invocation_category_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_blob.py',
            'def test_blob(path):\n    assert os.mkdir?. (path)\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_ordinary_helpers_still_complete_experimental_l1_evidence(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'tests').mkdir()
        (self.project / 'tests' / 'test_button.py').write_text(
            'def test_label():\n'
            '    expected = "Submit"\n'
            '    actual = "Submit"\n'
            '    self.assertEqual(actual, expected)\n'
        )
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['test_files'], ['tests/test_button.py'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertFalse(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L1')

    def test_simple_value_setup_label_hello_completes_experimental_l1(self):
        self.require_snapshot()
        snapshot = capture_task_snapshot(self.project)
        (self.project / 'tests').mkdir()
        (self.project / 'tests' / 'test_button.py').write_text(
            'def test_label():\n'
            '    label = "hello"\n'
            '    assert label == "hello"\n'
        )
        observed = measure_scope(self.project, snapshot)
        self.assertTrue(observed['complete'])
        self.assertEqual(observed['test_files'], ['tests/test_button.py'])
        self.assertTrue(observed.get('permission_assessed'))
        self.assertFalse(observed.get('permission_changed'))
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertEqual(result['level'], 'L1')

    def test_unproven_ordinary_lines_are_not_ordinary_local_tests(self):
        probes = (
            ('tests/test_quoted_assert.py',
             'def test_fs(path):\n    assert f"{os.mkdir(path)}"\n'),
            ('tests/test_quoted_setup.py',
             'def test_fs(path):\n    created = f"{os.mkdir(path)}"\n    assert created\n'),
            ('tests/test_quoted_single.py',
             "def test_fs(path):\n    created = F'{os.makedirs(path)}'\n    assert created\n"),
            ('tests/test_quoted_rf.py',
             'def test_fs(path):\n    assert rf"{path.touch()}"\n'),
            ('tests/test_quoted_nested.py',
             'def test_fs(path):\n    assert f"{f\'{os.mkdir(path)}\'}"\n'),
            ('tests/test_quoted_expect.js',
             'test("fs", () => { expect(f"{os.mkdir(path)}") })\n'),
            ('tests/test_parenless_assert.py',
             'def test_fs():\n    assert new Widget\n'),
            ('tests/test_parenless_setup.py',
             'def test_fs():\n    created = new Widget\n    assert created\n'),
            ('tests/test_parenless_expect.js',
             'test("fs", () => { expect(new Widget) })\n'),
            ('tests/test_parenless_member.py',
             'def test_fs():\n    created = new widgets.Box\n    assert created\n'),
            ('tests/test_factory_interp.py',
             'def test_fs():\n    created = f"{factory.make()}"\n    assert created\n'),
            ('tests/test_template_setup.py',
             'def test_fs(path):\n    created = `made ${factory.make(path)}`\n    assert created\n'),
            ('tests/test_await_new.py',
             'def test_fs():\n    created = await new Widget\n    assert created\n'),
            ('tests/test_self_assert_quoted.py',
             'def test_fs(path):\n    self.assertTrue(f"{os.mkdir(path)}")\n'),
        )
        for relative, content in probes:
            with self.subTest(relative=relative, content=content):
                self._assert_added_file_escalates_to_l2(relative, content)

    def test_unproven_ordinary_clearance_does_not_grant_experimental_l1(self):
        observed = self._measure_added_file(
            'tests/test_unproven.py',
            'def test_fs(store):\n    assert f"{store.save()}"\n',
        )
        self.assertTrue(observed['complete'])
        result = classify(_clear_intent(), observed, _experimental_policy())
        self.assertNotEqual(result['level'], 'L1')

    def test_true_to_unproven_quoted_call_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs(path):\n    assert True\n',
            'def test_fs(path):\n    assert f"{os.mkdir(path)}"\n',
        )

    def test_true_to_parenless_constructor_escalates_without_main_flag(self):
        self._assert_host_edit_escalates_to_l2(
            'tests/test_fs.py',
            'def test_fs():\n    assert True\n',
            'def test_fs():\n    assert new Widget\n',
        )

    def test_stripped_or_unscanned_line_is_not_ordinary_proof(self):
        probes = (
            ('tests/test_stripped_setup.py',
             'def test_fs(client):\n    created = f"{client.send()}"\n    assert created\n'),
            ('tests/test_unscanned_setup.py',
             'def test_fs():\n    created = new Builder\n    assert created\n'),
            ('tests/widget.test.js',
             'test("fs", () => { expect(new Builder) })\n'),
        )
        for relative, content in probes:
            with self.subTest(relative=relative, content=content):
                observed = self._measure_added_file(relative, content)
                self.assertTrue(observed['complete'])
                result = classify(_clear_intent(), observed, _experimental_policy())
                self.assertNotEqual(result['level'], 'L1')


if __name__ == '__main__':
    unittest.main()
