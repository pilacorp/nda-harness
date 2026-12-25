"""DSH Desktop bundle runtime sync, drift checks, and temporary package assembly."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))

PLUGIN = ROOT / 'plugin' / 'dsh'
SOURCE = ROOT / 'scripts' / 'nda_harness'
RUNTIME = PLUGIN / 'runtime' / 'nda_harness'
UNTRACKED_RELEASE = (
    'mcp.js',
    'workflow.js',
    'runtime/nda_harness/__init__.py',
    'runtime/nda_harness/bank_select.py',
    'runtime/nda_harness/files.py',
    'runtime/nda_harness/hooks.py',
    'runtime/nda_harness/project.py',
    'runtime/nda_harness/task_policy.py',
    'runtime/nda_harness/task_state.py',
    'runtime/nda_harness/workflow.py',
)
EXPORT_FILES = {
    '.': 'index.js',
    './mcp': 'mcp.js',
    './workflow': 'workflow.js',
    './client': 'client.js',
    './icon': 'icon.svg',
}


def _copy_runtime(destination):
    destination.mkdir(parents=True, exist_ok=True)
    for path in RUNTIME.glob('*.py'):
        shutil.copy2(path, destination / path.name)
    return destination


class DshRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()

    def test_clean_bundle_imports(self):
        from nda_harness.dsh_bundle import assemble_bundle, check_bundle, check_runtime

        package = assemble_bundle(PLUGIN, self.base / 'dsh-package')
        problems = check_bundle(package)
        self.assertEqual(problems, [], problems)
        runtime = package / 'runtime' / 'nda_harness'
        self.assertEqual(check_runtime(SOURCE, runtime), [])
        env = {**os.environ, 'PYTHONPATH': str(package / 'runtime'), 'PYTHONDONTWRITEBYTECODE': '1'}
        imported = subprocess.run(
            [sys.executable, '-c',
             'import nda_harness, nda_harness.task_state, nda_harness.workflow; '
             'print(nda_harness.__file__)'],
            cwd=self.base, env=env, capture_output=True, text=True)
        self.assertEqual(imported.returncode, 0, imported.stderr)
        self.assertTrue(imported.stdout.strip().startswith(str(runtime)))
        help_run = subprocess.run(
            [sys.executable, '-m', 'nda_harness.task_state', '--help'],
            cwd=self.base, env=env, capture_output=True, text=True)
        self.assertEqual(help_run.returncode, 0, help_run.stderr)
        self.assertIn('resolve', help_run.stdout)
        self.assertFalse((package / 'runtime' / 'nda_harness' / 'dsh_bundle.py').exists())
        self.assertFalse((package / 'runtime' / 'nda_harness' / '__pycache__').exists())

    def test_runtime_drift(self):
        from nda_harness.dsh_bundle import check_runtime, sync_runtime

        destination = self.base / 'runtime' / 'nda_harness'
        sync_runtime(SOURCE, destination)
        self.assertEqual(check_runtime(SOURCE, destination), [])

        omitted = self.base / 'omitted' / 'nda_harness'
        _copy_runtime(omitted)
        (omitted / 'task_state.py').unlink()
        missing = check_runtime(SOURCE, omitted)
        self.assertTrue(missing, 'omitting task_state.py must fail the runtime check')
        self.assertTrue(any('task_state.py' in item and 'missing' in item for item in missing), missing)

        changed = self.base / 'changed' / 'nda_harness'
        _copy_runtime(changed)
        (changed / 'task_state.py').write_text('tampered runtime module\n', encoding='utf-8')
        drifted = check_runtime(SOURCE, changed)
        self.assertTrue(drifted, 'changing task_state.py content must fail the runtime check')
        self.assertTrue(any('task_state.py' in item and 'content' in item for item in drifted), drifted)

        extra = self.base / 'extra' / 'nda_harness'
        _copy_runtime(extra)
        (extra / 'cli.py').write_text('# leftover installer module\n', encoding='utf-8')
        extras = check_runtime(SOURCE, extra)
        self.assertTrue(any('cli.py' in item and 'extra' in item for item in extras), extras)

    def test_nested_extra_with_manifest_basename_is_reported(self):
        from nda_harness.dsh_bundle import check_runtime, sync_runtime

        destination = self.base / 'nested' / 'nda_harness'
        sync_runtime(SOURCE, destination)
        nested = destination / 'shadow' / 'task_state.py'
        nested.parent.mkdir()
        nested.write_text('# leftover nested module\n', encoding='utf-8')
        problems = check_runtime(SOURCE, destination)
        self.assertTrue(problems, 'nested extra with a manifest basename must fail the runtime check')
        self.assertTrue(
            any('shadow/task_state.py' in item and 'extra' in item for item in problems),
            problems)

    def test_destination_profile_tree_is_reported(self):
        from nda_harness.dsh_bundle import check_runtime, sync_runtime

        destination = self.base / 'profiled' / 'nda_harness'
        sync_runtime(SOURCE, destination)
        (destination / 'profile').mkdir()
        (destination / 'profile' / 'token.json').write_text('{"token":"secret"}\n', encoding='utf-8')
        (destination / 'profiles').mkdir()
        (destination / 'profiles' / 'user.json').write_text('{"name":"local"}\n', encoding='utf-8')
        problems = check_runtime(SOURCE, destination)
        self.assertTrue(problems, 'destination profile trees must fail the runtime check')
        self.assertTrue(any('profile/token.json' in item for item in problems), problems)
        self.assertTrue(any('profiles/user.json' in item for item in problems), problems)

    def test_destination_pycache_is_reported(self):
        from nda_harness.dsh_bundle import check_runtime, sync_runtime

        destination = self.base / 'cached' / 'nda_harness'
        sync_runtime(SOURCE, destination)
        cache = destination / '__pycache__'
        cache.mkdir()
        (cache / 'task_state.cpython-312.pyc').write_bytes(b'cache')
        problems = check_runtime(SOURCE, destination)
        self.assertTrue(problems, 'destination __pycache__ extras must fail the runtime check')
        self.assertTrue(
            any('__pycache__/task_state.cpython-312.pyc' in item for item in problems),
            problems)

    def test_sync_skips_cache_profile_and_credentials(self):
        from nda_harness.dsh_bundle import check_runtime, sync_runtime

        dirty_source = self.base / 'dirty-source'
        shutil.copytree(SOURCE, dirty_source, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        (dirty_source / '__pycache__').mkdir()
        (dirty_source / '__pycache__' / 'task_state.cpython-312.pyc').write_bytes(b'cache')
        (dirty_source / 'profile.json').write_text('{"token":"secret"}\n', encoding='utf-8')
        (dirty_source / 'credentials.json').write_text('{"key":"secret"}\n', encoding='utf-8')
        destination = self.base / 'synced' / 'nda_harness'
        sync_runtime(dirty_source, destination)
        self.assertEqual(check_runtime(dirty_source, destination), [])
        self.assertFalse((destination / '__pycache__').exists())
        self.assertFalse((destination / 'profile.json').exists())
        self.assertFalse((destination / 'credentials.json').exists())
        self.assertFalse((destination / 'dsh_bundle.py').exists())
        self.assertFalse((destination / 'cli.py').exists())
        self.assertTrue((destination / 'task_state.py').is_file())
        self.assertEqual(
            (destination / 'task_state.py').read_bytes(),
            (SOURCE / 'task_state.py').read_bytes())
        self.assertNotEqual(
            (destination / '__init__.py').read_bytes(),
            (SOURCE / '__init__.py').read_bytes())

    def test_temp_package_includes_untracked_release_files(self):
        from nda_harness.dsh_bundle import assemble_bundle, check_bundle
        from nda_harness.plugin_build import CLIENTS

        package = assemble_bundle(PLUGIN, self.base / 'release-package')
        self.assertEqual(check_bundle(package), [])
        manifest = json.loads((package / 'package.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['name'], '@local/nda-harness')
        self.assertEqual(manifest['dsh']['bundle']['patch'], './cordis.patch.yml')
        for export, relative in EXPORT_FILES.items():
            self.assertEqual(manifest['exports'][export], './' + relative)
            self.assertTrue((package / relative).is_file(), relative)
        self.assertTrue((package / 'locale' / 'en.json').is_file())
        self.assertTrue((package / 'locale' / 'vi.json').is_file())
        self.assertTrue((package / 'cordis.patch.yml').is_file())
        self.assertTrue((package / 'icon.svg').is_file())
        # Working-tree release files must ship even while they remain untracked.
        for relative in UNTRACKED_RELEASE:
            self.assertTrue((PLUGIN / relative).is_file(), relative)
            self.assertTrue((package / relative).is_file(), relative)
        self.assertNotIn('dsh', CLIENTS)
        self.assertFalse((package / 'scripts' / 'nda_harness' / 'plugin_build.py').exists())


if __name__ == '__main__':
    unittest.main()
