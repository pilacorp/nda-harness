"""The installed pre-commit wrapper chains only an existing executable original hook."""
import hashlib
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
from nda_harness.engine import install
from nda_harness.project import configure


class HookChainTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.project = self.base / 'project with spaces'
        self.project.mkdir()
        self.env = {**os.environ, 'HOME': str(self.home), 'PATH': os.environ['PATH'],
                    'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_AUTHOR_NAME': 'Trial',
                    'GIT_AUTHOR_EMAIL': 'trial@example.test', 'GIT_COMMITTER_NAME': 'Trial',
                    'GIT_COMMITTER_EMAIL': 'trial@example.test'}
        self.git('init', '-q')

    def git(self, *args):
        return subprocess.run(['git', '-C', str(self.project), *args], env=self.env,
                              capture_output=True, text=True)

    def install(self):
        options = {'agents': ['cursor'], 'scope': 'project', 'project': self.project}
        with patch('nda_harness.engine.check_host'), \
                patch('nda_harness.engine.detect', return_value=[('cursor-ide', 'test')]), \
                patch('nda_harness.engine.prepare_rtk', return_value=Path('/test/rtk')):
            return install(options, ROOT, self.home)

    def wrapper(self):
        return Path(self.git('config', '--get', 'core.hooksPath').stdout.strip()) / 'pre-commit'

    def commit(self):
        (self.project / 'fixture.txt').write_text('fixture')
        self.git('add', 'fixture.txt')
        return self.git('commit', '-m', 'trial')

    def test_wrapper_only_chains_an_existing_executable_original_hook(self):
        self.install()
        text = self.wrapper().read_text()
        self.assertIn('set -eu', text)
        self.assertIn('if [ -x ', text)
        self.assertIn('"$@"', text)
        for stale in ('unit-check', '.nda-harness/hooks/pre-commit', 'unit_check',
                      'test_command', 'nda-plugin'):
            self.assertNotIn(stale, text)
        self.assertTrue(os.access(self.wrapper(), os.X_OK))

    def test_setup_rewrites_an_old_unit_check_wrapper_to_the_chained_form(self):
        applied = self.install()
        wrapper = self.wrapper()
        # Simulate an installed wrapper from the version that exec'd unit-check:
        # the private receipt owns exactly these bytes, as a real upgrade would.
        legacy = '#!/bin/sh\nset -eu\nexec nda-plugin unit-check --project /old "$@"\n'
        wrapper.write_text(legacy)
        receipt_path = Path(applied['receipt'])
        receipt = json.loads(receipt_path.read_text())
        receipt['owned'][str(wrapper) + '::file'] = hashlib.sha256(legacy.encode()).hexdigest()
        receipt_path.write_text(json.dumps(receipt))
        original = self.project / '.git/hooks/pre-commit'
        original.write_text('#!/bin/sh\nprintf original >> order.txt\n')
        original.chmod(0o755)
        self.install()
        text = self.wrapper().read_text()
        self.assertNotIn('unit-check', text)
        self.assertIn(str(original), text)
        self.assertEqual(self.commit().returncode, 0)
        self.assertEqual((self.project / 'order.txt').read_text(), 'original')

    def test_passing_commit_succeeds_and_a_failing_original_hook_blocks_it(self):
        original = self.project / '.git/hooks/pre-commit'
        original.write_text('#!/bin/sh\nexit 0\n')
        original.chmod(0o755)
        self.install()
        self.assertEqual(self.commit().returncode, 0)
        (self.project / 'blocked.txt').write_text('blocked')
        self.git('add', 'blocked.txt')
        original.write_text('#!/bin/sh\nexit 1\n')
        self.assertNotEqual(self.git('commit', '-m', 'blocked').returncode, 0)
        self.assertIn('blocked.txt', self.git('diff', '--cached', '--name-only').stdout)

    def test_a_non_executable_original_hook_is_not_chained(self):
        original = self.project / '.git/hooks/pre-commit'
        original.write_text('#!/bin/sh\ntouch must-not-run\n')
        original.chmod(0o644)
        self.install()
        self.assertEqual(self.commit().returncode, 0)
        self.assertFalse((self.project / 'must-not-run').exists())

    def test_other_git_events_keep_their_pass_through_behavior(self):
        original = self.project / '.git/hooks/post-commit'
        original.write_text('#!/bin/sh\ntouch post-commit-ran\n')
        original.chmod(0o755)
        self.install()
        self.assertEqual(self.commit().returncode, 0)
        self.assertTrue((self.project / 'post-commit-ran').exists())


class PackagedEntrypointTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.project = self.base / 'project'
        self.project.mkdir()
        self.env = {**os.environ, 'HOME': str(self.home), 'GIT_CONFIG_GLOBAL': '/dev/null'}
        subprocess.run(['git', 'init', '-q', str(self.project)], env=self.env, check=True)

    def config(self, body):
        directory = self.project / '.nda-harness'
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'config.json').write_text(body)

    def test_packaged_hook_and_unit_check_exit_zero_without_reading_a_command(self):
        marker = self.project / 'ran-tests'
        self.config('{"schema_version": 1, "test_command": "touch %s"}\n' % marker)
        (self.project / '.nda-harness/scripts').mkdir(parents=True, exist_ok=True)
        for name in ('hooks/pre-commit', 'scripts/unit_check.py'):
            source = ROOT / 'pack' / name
            target = self.project / '.nda-harness' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())
            target.chmod(source.stat().st_mode & 0o777)
        hook = subprocess.run([str(self.project / '.nda-harness/hooks/pre-commit')],
                              env=self.env, cwd=self.project, capture_output=True, text=True)
        self.assertEqual(hook.returncode, 0, hook.stderr)
        unit = subprocess.run([sys.executable, str(self.project / '.nda-harness/scripts/unit_check.py'),
                               str(self.project)],
                              env=self.env, cwd=self.project, capture_output=True, text=True)
        self.assertEqual(unit.returncode, 0, unit.stderr)
        self.assertFalse(marker.exists())
        self.assertTrue(os.access(self.project / '.nda-harness/hooks/pre-commit', os.X_OK))

    def test_packaged_hook_and_unit_check_succeed_without_any_project_configuration(self):
        (self.project / '.nda-harness/scripts').mkdir(parents=True)
        for name in ('hooks/pre-commit', 'scripts/unit_check.py'):
            source = ROOT / 'pack' / name
            target = self.project / '.nda-harness' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())
            target.chmod(source.stat().st_mode & 0o777)
        hook = subprocess.run([str(self.project / '.nda-harness/hooks/pre-commit')],
                              env=self.env, cwd=self.project, capture_output=True, text=True)
        self.assertEqual(hook.returncode, 0, hook.stderr)
        unit = subprocess.run([sys.executable, str(self.project / '.nda-harness/scripts/unit_check.py'),
                               str(self.project)],
                              env=self.env, cwd=self.project, capture_output=True, text=True)
        self.assertEqual(unit.returncode, 0, unit.stderr)
        self.assertFalse((self.project / '.nda-harness/config.json').exists())


if __name__ == '__main__':
    unittest.main()
