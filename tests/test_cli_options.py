"""Both CLIs reject test-command flags and setup never prompts for a command."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from nda_harness.cli import collect_options, main
from nda_harness.engine import install, verify
from nda_harness.plugin_build import build


class CliOptionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.project = self.base / 'project with spaces'
        self.project.mkdir()
        subprocess.run(['git', 'init', '-q', str(self.project)], check=True)
        self.env = {**os.environ, 'HOME': str(self.home), 'GIT_CONFIG_GLOBAL': '/dev/null'}

    def test_collect_options_returns_no_test_command_option(self):
        with patch('sys.stdin.isatty', return_value=False):
            options = collect_options('setup', 'codex', 'project', str(self.project))
        self.assertNotIn('test_command', options)
        self.assertEqual(options['agents'], ['codex'])
        self.assertEqual(options['project'], self.project)

    def test_noninteractive_project_setup_needs_no_command_flag(self):
        with patch('sys.stdin.isatty', return_value=False):
            for command in ('setup', 'verify'):
                with self.subTest(command=command):
                    self.assertEqual(collect_options(command, 'codex', 'project', str(self.project))['project'],
                                     self.project)

    def test_interactive_project_setup_shows_no_command_menu(self):
        with patch('sys.stdin.isatty', return_value=True), \
                patch('nda_harness.cli.select_options', return_value=[str(self.project)]) as menu, \
                patch('builtins.input', side_effect=AssertionError('unexpected command prompt')):
            options = collect_options('setup', 'codex', 'project', None)
        self.assertEqual(options['project'], self.project)
        labels = [call.args[0] for call in menu.call_args_list]
        self.assertNotIn('Non-watch unit-test command', labels)

    def test_user_scope_rejects_only_project_flags(self):
        with self.assertRaisesRegex(ValueError, 'User scope rejects'):
            collect_options('setup', 'codex', 'user', str(self.project))
        self.assertIsNone(collect_options('verify', 'codex', 'user', None)['project'])

    def test_both_clis_reject_test_command_flags_as_argument_errors(self):
        for argv in (['setup', '--agents', 'codex', '--scope', 'project',
                      '--project', str(self.project), '--test-command', 'true'],
                     ['verify', '--agents', 'codex', '--scope', 'project',
                      '--project', str(self.project), '--test-command', 'true']):
            with self.subTest(argv=argv), patch('sys.stderr'), self.assertRaises(SystemExit) as raised:
                main(argv)
            self.assertEqual(raised.exception.code, 2)
        package = build(ROOT, self.base / 'cursor', 'cursor')
        for flags in (['--test-command', 'true'], ['--skip-tests']):
            with self.subTest(flags=flags):
                run = subprocess.run([str(package / 'bin/nda-plugin'), 'setup', '--client', 'cursor',
                                      '--project', str(self.project), *flags],
                                     env=self.env, cwd=self.home, capture_output=True, text=True)
                self.assertEqual(run.returncode, 2)
                self.assertIn('unrecognized arguments', run.stderr)


class CliInstallTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.project = self.base / 'project with spaces'
        self.project.mkdir()
        subprocess.run(['git', 'init', '-q', str(self.project)], check=True)
        self.options = {'agents': ['cursor'], 'scope': 'project', 'project': self.project}

    def setup(self, **changes):
        options = {**self.options, **changes}
        with patch('nda_harness.engine.check_host'), \
                patch('nda_harness.engine.detect', return_value=[('cursor-ide', 'test')]), \
                patch('nda_harness.engine.prepare_rtk', return_value=Path('/test/rtk')):
            return install(options, ROOT, self.home)

    def test_cli_pack_profile_keeps_directories_and_omits_a_command(self):
        applied = self.setup()
        profile = json.loads((Path(applied['pack']) / 'profile.json').read_text())
        self.assertEqual(profile, {'schema_version': 1, 'spec_directory': 'specs',
                                   'task_directory': '.nda-harness/tasks'})
        self.assertNotIn('test_command', profile)

    def test_verify_runs_no_unit_tests_check_and_still_requires_an_executable_hook(self):
        applied = self.setup()
        checks = verify(self.options, self.home, live_mcp=False)
        self.assertNotIn('unit-tests', [check['check'] for check in checks])
        hook = Path(applied['pack']) / 'hooks/pre-commit'
        self.assertTrue(os.access(hook, os.X_OK))
        hook.chmod(0o644)
        checks = verify(self.options, self.home, live_mcp=False)
        self.assertEqual(checks[0]['check'], 'pack')
        self.assertEqual(checks[0]['status'], 'failed')


if __name__ == '__main__':
    unittest.main()
