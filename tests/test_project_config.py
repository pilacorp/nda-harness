"""Committed project configuration: schema 1 with strict or autonomous workflow modes."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from nda_harness.files import Conflict
from nda_harness.plugin_build import build
from nda_harness.project import (
    configure, config_for, directory_config, inspect_project, stored_profile, validate_config,
)


class ConfigValidationTests(unittest.TestCase):
    def test_schema_one_alone_and_with_each_optional_key_validates(self):
        self.assertEqual(validate_config({'schema_version': 1}), {'schema_version': 1})
        self.assertEqual(validate_config({'schema_version': 1, 'enabled': False}),
                         {'schema_version': 1, 'enabled': False})
        self.assertEqual(validate_config({'schema_version': 1, 'workflow_mode': 'autonomous'}),
                         {'schema_version': 1, 'workflow_mode': 'autonomous'})
        self.assertEqual(validate_config({'schema_version': 1, 'workflow_mode': 'strict'}),
                         {'schema_version': 1, 'workflow_mode': 'strict'})

    def test_present_test_command_is_validated_then_discarded(self):
        for command in ('true', 'python3 -m unittest', ' printf ok '):
            with self.subTest(command=command):
                resolved = validate_config({'schema_version': 1, 'test_command': command})
                self.assertEqual(resolved, {'schema_version': 1})
                self.assertNotIn('test_command', resolved)

    def test_invalid_test_command_keeps_configuration_errors_visible(self):
        for command in ('', '   ', 'true\x00rm -rf', 1, None, ['true']):
            with self.subTest(command=command), self.assertRaises(Conflict):
                validate_config({'schema_version': 1, 'test_command': command})

    def test_only_strict_and_autonomous_are_accepted_and_fast_uses_the_generic_conflict(self):
        for mode in ('fast', 'FAST', '', 'autonomy', None, True):
            with self.subTest(mode=mode), self.assertRaises(Conflict) as raised:
                validate_config({'schema_version': 1, 'workflow_mode': mode})
            self.assertIs(type(raised.exception), Conflict)

    def test_unknown_keys_wrong_schema_and_non_boolean_enabled_are_conflicts(self):
        for config in (
            {'schema_version': 1, 'target_branch': 'main'},
            {'schema_version': 1, 'unknown': True},
            {'schema_version': 2},
            {'schema_version': True},
            {'schema_version': '1'},
            {},
            {'enabled': True},
            {'schema_version': 1, 'enabled': 'false'},
            {'schema_version': 1, 'enabled': 1},
            [],
            None,
        ):
            with self.subTest(config=config), self.assertRaises(Conflict):
                validate_config(config)


class DirectoryAndEffectiveConfigTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.env = {**os.environ, 'GIT_CONFIG_GLOBAL': '/dev/null'}

    def repo(self, name):
        path = self.base / name
        path.mkdir()
        subprocess.run(['git', 'init', '-q', str(path)], env=self.env, check=True)
        return path

    def write(self, project, body):
        directory = project / '.nda-harness'
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'config.json').write_text(json.dumps(body) + '\n')

    def test_absent_config_resolves_to_none_and_a_bare_schema_one_file_counts(self):
        project = self.repo('bare')
        self.assertIsNone(directory_config(project))
        self.assertIsNone(config_for(project))
        self.write(project, {'schema_version': 1})
        self.assertEqual(directory_config(project), {'schema_version': 1})
        self.assertEqual(config_for(project), {'schema_version': 1, 'enabled': True, 'workflow_mode': 'strict'})

    def test_resolved_objects_never_expose_a_test_command(self):
        project = self.repo('command')
        self.write(project, {'schema_version': 1, 'test_command': 'printf saved'})
        self.assertNotIn('test_command', directory_config(project))
        self.assertNotIn('test_command', config_for(project))

    def test_inner_explicit_values_override_outer_and_omitted_fields_preserve_them(self):
        parent = self.repo('workspace')
        self.write(parent, {'schema_version': 1, 'enabled': False, 'workflow_mode': 'autonomous'})
        child = parent / 'app'
        child.mkdir()
        subprocess.run(['git', 'init', '-q', str(child)], env=self.env, check=True)
        self.write(child, {'schema_version': 1})
        self.assertEqual(config_for(child),
                         {'schema_version': 1, 'enabled': False, 'workflow_mode': 'autonomous'})
        self.write(child, {'schema_version': 1, 'enabled': True, 'workflow_mode': 'strict'})
        self.assertEqual(config_for(child),
                         {'schema_version': 1, 'enabled': True, 'workflow_mode': 'strict'})

    def test_invalid_project_root_config_raises_while_invalid_ancestors_are_skipped(self):
        parent = self.repo('outer')
        self.write(parent, {'schema_version': 2})
        child = parent / 'inner'
        child.mkdir()
        subprocess.run(['git', 'init', '-q', str(child)], env=self.env, check=True)
        self.write(child, {'schema_version': 1, 'workflow_mode': 'autonomous'})
        self.assertEqual(config_for(child),
                         {'schema_version': 1, 'enabled': True, 'workflow_mode': 'autonomous'})
        self.write(child, {'schema_version': 1, 'workflow_mode': 'fast'})
        with self.assertRaises(Conflict):
            config_for(child)

    def test_legacy_profile_command_never_becomes_configuration(self):
        project = self.repo('legacy')
        directory = project / '.nda-harness'
        directory.mkdir()
        (directory / 'profile.json').write_text(json.dumps({
            'schema_version': 2, 'test_command': 'printf legacy',
            'memory': {'bank_id': 'legacy-bank'},
        }) + '\n')
        self.assertEqual(stored_profile(project)[0], 'legacy')
        self.assertIsNone(config_for(project))


class SetupTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.env = {**os.environ, 'HOME': str(self.home), 'GIT_CONFIG_GLOBAL': '/dev/null',
                    'GIT_AUTHOR_NAME': 'Test', 'GIT_COMMITTER_NAME': 'Test',
                    'GIT_AUTHOR_EMAIL': 'test@example.test', 'GIT_COMMITTER_EMAIL': 'test@example.test'}
        self.project = self.base / 'project with spaces'
        self.project.mkdir()
        subprocess.run(['git', 'init', '-q', str(self.project)], env=self.env, check=True)
        subprocess.run(['git', '-C', str(self.project), 'remote', 'add', 'origin',
                        'git@github.com:example/project.git'], env=self.env, check=True)
        self.package = build(ROOT, self.base / 'codex', 'codex')

    def write(self, project, body):
        directory = project / '.nda-harness'
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'config.json').write_text(json.dumps(body) + '\n')

    def profile(self, memory=None):
        path = self.project / '.nda-harness/profile.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({'schema_version': 3, 'memory': memory or {'bank_id': 'example-bank'}}) + '\n')
        return path

    def test_setup_rewrites_config_without_a_command_and_preserves_mode_and_enabled(self):
        self.write(self.project, {'schema_version': 1, 'test_command': 'printf saved',
                                  'workflow_mode': 'autonomous', 'enabled': False})
        self.profile()
        result = configure(self.project, self.package, self.home)
        self.assertEqual(result['status'], 'ready')
        self.assertNotIn('test_command', result)
        self.assertEqual(json.loads((self.project / '.nda-harness/config.json').read_text()),
                         {'schema_version': 1, 'workflow_mode': 'autonomous', 'enabled': False})

    def test_setup_migrates_a_legacy_profile_without_a_command_conflict(self):
        directory = self.project / '.nda-harness'
        directory.mkdir()
        (directory / 'profile.json').write_text(json.dumps({
            'schema_version': 2, 'test_command': 'printf legacy',
            'memory': {'bank_id': 'example-bank', 'system': 'hindsight'},
        }) + '\n')
        self.write(self.project, {'schema_version': 1, 'test_command': 'printf saved'})
        self.assertEqual(configure(self.project, self.package, self.home)['status'], 'ready')
        personal = json.loads((directory / 'profile.json').read_text())
        self.assertEqual(personal['schema_version'], 3)
        self.assertEqual(set(personal), {'schema_version', 'memory'})
        self.assertEqual(personal['memory']['bank_id'], 'example-bank')
        self.assertEqual(json.loads((directory / 'config.json').read_text()), {'schema_version': 1})

    def test_supplied_command_or_skip_is_rejected_without_touching_files(self):
        self.profile()
        before = (self.project / '.nda-harness/profile.json').read_bytes()
        for options in ({'test_command': 'printf replacement'}, {'test_command': ''}, {'skip': True}):
            with self.subTest(options=options), self.assertRaises(Conflict):
                configure(self.project, self.package, self.home, **options)
            self.assertEqual((self.project / '.nda-harness/profile.json').read_bytes(), before)
            self.assertFalse((self.project / '.nda-harness/config.json').exists())
        # skip=False supplies nothing, so setup proceeds normally.
        self.assertEqual(configure(self.project, self.package, self.home, skip=False)['status'], 'ready')

    def test_pending_setup_names_only_the_missing_bank_and_has_no_command_instruction(self):
        pending = configure(self.project, self.package, self.home)
        self.assertEqual(pending['status'], 'needs_configuration')
        self.assertEqual(pending['bank_id'], 'pending')
        self.assertNotIn('test_command', pending)
        self.assertNotIn('test command', json.dumps(pending).lower())
        self.assertIn('select-bank', pending['next'])

    def test_inspect_is_ready_from_a_valid_profile_and_repo_hook_activation(self):
        self.profile()
        self.assertEqual(inspect_project(self.project, self.package, self.home)['status'], 'needs_activation')
        configure(self.project, self.package, self.home)
        status = inspect_project(self.project, self.package, self.home)
        self.assertEqual(status['status'], 'ready')
        self.assertNotIn('test_command', status)

    def test_inspect_treats_an_absent_config_as_ready_and_an_invalid_one_as_a_conflict(self):
        self.profile()
        configure(self.project, self.package, self.home)
        config = self.project / '.nda-harness/config.json'
        config.unlink()
        self.assertEqual(inspect_project(self.project, self.package, self.home)['status'], 'ready')
        config.write_text(json.dumps({'schema_version': 1}) + '\n')
        self.assertEqual(inspect_project(self.project, self.package, self.home)['status'], 'ready')
        config.write_text(json.dumps({'schema_version': 1, 'workflow_mode': 'fast'}) + '\n')
        with self.assertRaises(Conflict):
            inspect_project(self.project, self.package, self.home)


if __name__ == '__main__':
    unittest.main()
