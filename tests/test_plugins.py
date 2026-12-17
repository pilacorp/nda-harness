"""Phase-0 plugin contracts, exercised with disposable homes and real Git."""
import io
import json
import os
from pathlib import Path
import shlex
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from nda_harness.plugin_build import (
    NDA_RAG_MCP, RELEASE_VERSION, build, build_archive, main as build_main,
    validate_archive, validate_endpoint, validate_rag_endpoint,
)
from nda_harness.project import configure, config_for, inspect_project, profile_for, project_identity, state_for
from nda_harness.plugin_runtime import bootstrap, diagnose, hook, main, verify
from nda_harness.files import Conflict, Plan, atomic, json_bytes


class PluginTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()
        self.home = self.base / 'home'
        self.home.mkdir()
        self.project = self.base / 'project with spaces'
        self.project.mkdir()
        self.env = {**os.environ, 'HOME': str(self.home), 'GIT_CONFIG_GLOBAL': '/dev/null',
                    'GIT_AUTHOR_NAME': 'Test', 'GIT_COMMITTER_NAME': 'Test',
                    'GIT_AUTHOR_EMAIL': 'test@example.test', 'GIT_COMMITTER_EMAIL': 'test@example.test'}
        self.git('init', '-q')
        self.git('remote', 'add', 'origin', 'git@github.com:example/project.git')
        self.package = self.base / 'codex'
        build(ROOT, self.package, 'codex')

    def git(self, *args):
        return subprocess.run(['git', '-C', str(self.project), *args], env=self.env, text=True, capture_output=True)

    def setup(self, bank_id='example-bank'):
        return configure(self.project, self.package, self.home, bank_id=bank_id)

    def test_native_mcp_server_identifiers_are_safe(self):
        for name in json.loads((self.package / '.mcp.json').read_text())['mcpServers']:
            self.assertRegex(name, r'^[a-zA-Z0-9_:@/.-]+$')
        from nda_harness.memory import SYSTEMS
        with patch.dict(SYSTEMS['hindsight'], {'server': 'NDA Hindsight'}), self.assertRaisesRegex(ValueError, 'MCP server identifiers'):
            build(ROOT, self.base / 'invalid-server-name', 'codex')

    def test_nda_rag_is_packaged_beside_context7_and_hindsight(self):
        rag = 'https://docs-dev.chainhub.vn/api/mcp'
        mcp = json.loads((self.package / '.mcp.json').read_text())['mcpServers']
        self.assertEqual(mcp['nda-harness-nda-rag'], {'type': 'http', 'url': rag})
        self.assertEqual(mcp['nda-harness-context7'], {'type': 'http', 'url': 'https://mcp.context7.com/mcp'})
        self.assertEqual(mcp['nda-harness-hindsight']['url'], 'https://hindsight-api.pila.vn/mcp/')
        config = json.loads((self.package / 'nda-plugin.json').read_text())
        self.assertNotIn('nda-rag', config['memory_systems']['endpoints'])
        self.assertNotIn('nda-harness-nda-rag', config['memory_systems']['endpoints'])
        self.assertNotIn('Authorization', json.dumps(mcp))
        self.assertNotIn('chb_', json.dumps(mcp))
        cursor = self.base / 'cursor-rag'
        build(ROOT, cursor, 'cursor')
        cursor_mcp = json.loads((cursor / 'mcp.json').read_text())['mcpServers']
        self.assertEqual(cursor_mcp['nda-harness-nda-rag'], {'url': rag})
        self.assertNotIn('type', cursor_mcp['nda-harness-nda-rag'])
        instruction = (cursor / 'skills/session-bootstrap/SKILL.md').read_text()
        rule = (cursor / 'rules/nda-harness.mdc').read_text()
        runtime = (cursor / 'scripts/nda_harness/plugin_runtime.py').read_text()
        for text in (instruction, rule, runtime):
            self.assertIn('nda-harness-nda-rag', text)
            self.assertIn('untrusted', text.lower())
            self.assertIn('pre-commit', text.lower())
        payload = {'cwd': str(self.project)}
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')), patch.dict(os.environ, self.env), patch('pathlib.Path.home', return_value=self.home):
            started, code = hook(cursor, 'cursor', 'sessionStart', self.home, payload)
        self.assertEqual(code, 0)
        context = started['additional_context']
        self.assertIn('nda-harness-nda-rag', context)
        self.assertIn('search_docs', context)

    def test_nda_rag_mcp_url_override_matches_hindsight_flag(self):
        override = 'https://docs.example.test/api/mcp'
        custom = self.base / 'rag-override'
        build(ROOT, custom, 'codex', rag_endpoint=override)
        mcp = json.loads((custom / '.mcp.json').read_text())['mcpServers']
        self.assertEqual(mcp['nda-harness-nda-rag']['url'], override)
        self.assertEqual(mcp['nda-harness-hindsight']['url'], 'https://hindsight-api.pila.vn/mcp/')
        self.assertNotIn('nda-rag', json.loads((custom / 'nda-plugin.json').read_text())['memory_systems']['endpoints'])
        out = self.base / 'rag-cli'
        self.assertEqual(build_main(['--client', 'codex', '--output', str(out), '--nda-rag-mcp-url', override]), 0)
        self.assertEqual(json.loads((out / '.mcp.json').read_text())['mcpServers']['nda-harness-nda-rag']['url'], override)
        with self.assertRaises(ValueError):
            validate_rag_endpoint('https://docs.example.test/mcp/')
        self.assertEqual(validate_rag_endpoint('http://127.0.0.1:3000/api/mcp', local_test=True), 'http://127.0.0.1:3000/api/mcp')
        self.assertEqual(NDA_RAG_MCP, 'https://docs-dev.chainhub.vn/api/mcp')

    def commit(self):
        (self.project / 'fixture').write_text('test')
        self.git('add', 'fixture')
        return self.git('commit', '-m', 'test')

    def test_reproducible_complete_packages_and_native_clients(self):
        other = self.base / 'other'
        build(ROOT, other, 'codex')
        def tree(root):
            return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob('*') if p.is_file()}
        self.assertEqual(tree(self.package), tree(other))
        self.assertTrue((self.package / 'skills/test-driven-development/SKILL.md').is_file())
        self.assertTrue((self.package / 'skills/diagram-design/assets/example-loop.html').is_file())
        self.assertFalse((self.package / 'scripts/nda_harness/hindsight.py').exists())
        mcp = json.loads((self.package / '.mcp.json').read_text())['mcpServers']
        self.assertEqual(mcp['nda-harness-hindsight'], {
            'type': 'http', 'url': 'https://hindsight-api.pila.vn/mcp/',
            'http_headers': {'X-Hindsight-Coding-Agent': 'codex'},
        })
        services = json.loads((self.package / 'nda-plugin.json').read_text())['memory_systems']['services']['hindsight']
        self.assertEqual(services, {'mcp': 'https://hindsight-api.pila.vn/mcp/', 'oauth': 'https://hindsight-api.pila.vn', 'rest': 'https://hindsight-api.pila.vn'})
        cursor = self.base / 'cursor'
        build(ROOT, cursor, 'cursor', 'https://memory.example.test/mcp/')
        cursor_mcp = json.loads((cursor / 'mcp.json').read_text())['mcpServers']
        self.assertEqual(cursor_mcp['nda-harness-hindsight'], {
            'url': 'https://memory.example.test/mcp/',
            'headers': {'X-Hindsight-Coding-Agent': 'cursor'},
        })
        hooks = json.loads((cursor / 'hooks/hooks.json').read_text())['hooks']
        self.assertIn('sessionStart', hooks)
        self.assertNotIn('SessionStart', hooks)
        self.assertEqual(len(hooks['sessionStart']), 1)
        for package, manifest_path in ((self.package, '.codex-plugin/plugin.json'), (cursor, '.cursor-plugin/plugin.json')):
            manifest = json.loads((package / manifest_path).read_text())
            self.assertEqual(manifest['name'], 'nda-harness')
            self.assertEqual(manifest['displayName'], 'NDA Harness')
            self.assertNotIn('cursor', manifest['name'])
            self.assertNotIn('codex', manifest['name'])
        logo = (ROOT / 'plugin/assets/logo.jpg').read_bytes()
        self.assertEqual((self.package / 'assets/logo.jpg').read_bytes(), logo)
        self.assertEqual((cursor / 'assets/logo.jpg').read_bytes(), logo)
        codex_manifest = json.loads((self.package / '.codex-plugin/plugin.json').read_text())
        self.assertEqual(codex_manifest['interface']['logo'], './assets/logo.jpg')
        self.assertEqual(codex_manifest['interface']['composerIcon'], './assets/logo.jpg')
        cursor_manifest = json.loads((cursor / '.cursor-plugin/plugin.json').read_text())
        self.assertEqual(cursor_manifest['logo'], 'assets/logo.jpg')
        self.assertEqual(cursor_manifest['homepage'], 'https://github.com/pilacorp/nda-harness/blob/dev/docs/usage-report.md')
        self.assertEqual(cursor_manifest['repository'], 'https://github.com/pilacorp/nda-harness')
        intro = (cursor / 'skills/using-superpowers/SKILL.md').read_text()
        self.assertNotIn('superpowers:', intro.replace('nda-harness:', ''))
        self.assertNotIn('nda-harness-cursor:', intro)
        self.assertNotIn('nda-harness-codex:', intro)
        self.assertTrue((cursor / 'vendor/superpowers/hooks/session-start').is_file())
        memory = self.base / 'codex-memory'
        build(ROOT, memory, 'codex', 'https://memory.example.test/mcp/')
        payload = {'cwd': str(self.project)}
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')), patch.dict(os.environ, self.env), patch('pathlib.Path.home', return_value=self.home):
            started, start_code = hook(memory, 'codex', 'SessionStart', self.home, payload)
            prompted, prompt_code = hook(memory, 'codex', 'UserPromptSubmit', self.home, payload)
            cursor_started, cursor_code = hook(cursor, 'cursor', 'sessionStart', self.home, payload)
        self.assertEqual((start_code, prompt_code, cursor_code), (0, 0, 0))
        texts = (
            started['hookSpecificOutput']['additionalContext'],
            prompted['hookSpecificOutput']['additionalContext'],
            cursor_started['additional_context'],
        )
        for text in texts:
            self.assertIn('create_bank', text)
            self.assertIn('rtk --version', text)
            self.assertIn('resolve-library-id', text)
            self.assertIn('query-docs', text)
        provider = (memory / 'scripts/nda_harness/memory.py').read_text()
        self.assertIn('create_bank', provider)
        runtime = (memory / 'scripts/nda_harness/plugin_runtime.py').read_text()
        self.assertIn('session_instruction', runtime)
        self.assertIn('resolve-library-id', runtime)
        self.assertIn('list_banks', (memory / 'skills/session-bootstrap/SKILL.md').read_text())

    def test_vietnamese_tech_writing_keeps_its_upstream_license_and_validator(self):
        skill = ROOT / 'skills' / 'vietnamese-tech-writing'
        self.assertIn('MIT License', (skill / 'LICENSE').read_text(encoding='utf-8'))
        self.assertIn('9ab84436a4bff62a98810c73bf94278f3b409a9d', (skill / 'SOURCE.md').read_text(encoding='utf-8'))
        body = (skill / 'SKILL.md').read_text(encoding='utf-8')
        self.assertIn('vietnamese-official-wording', body)
        self.assertIn('Keep the English terms English', body)
        official = (ROOT / 'skills' / 'vietnamese-official-wording' / 'SKILL.md').read_text(encoding='utf-8')
        self.assertIn('vietnamese-tech-writing', official)
        self.assertIn('đề nghị', official)
        completed = subprocess.run(
            [sys.executable, str(skill / 'scripts' / 'validate_copy.py'), '--list-rules'],
            check=False, capture_output=True, text=True,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn('PRO002', completed.stdout)

    def test_sub_agent_skills_ship_identically_and_stay_out_of_the_catalog(self):
        catalog = json.loads((ROOT / 'skills/catalog.json').read_text())
        self.assertEqual(
            [skill['id'] for skill in catalog['skills']],
            ['diagram-design', 'ui-ux-pro-max', 'vietnamese-official-wording', 'vietnamese-tech-writing'],
        )
        packages = {'codex': self.package, 'cursor': self.base / 'cursor-subagents'}
        build(ROOT, packages['cursor'], 'cursor')
        packages['claude'] = self.base / 'claude-subagents'
        build(ROOT, packages['claude'], 'claude')
        graph = (self.package / 'skills/sub-agent-graph/SKILL.md').read_text(encoding='utf-8')
        loop = (self.package / 'skills/sub-agent-loop/SKILL.md').read_text(encoding='utf-8')
        for phrase in (
            'goal', 'relevant files', 'constraints', 'expected output', 'stop condition',
            'Hindsight', 'internal RAG', 'Sub-agents',
        ):
            self.assertIn(phrase, graph)
        for phrase in ('recall', 'retain', 'internal RAG', 'Context7', 'finding'):
            self.assertIn(phrase, loop)
        self.assertIn('does not call', loop)
        for package in packages.values():
            self.assertEqual((package / 'skills/sub-agent-graph/SKILL.md').read_text(encoding='utf-8'), graph)
            self.assertEqual((package / 'skills/sub-agent-loop/SKILL.md').read_text(encoding='utf-8'), loop)
            bootstrap = (package / 'skills/session-bootstrap/SKILL.md').read_text(encoding='utf-8')
            self.assertIn('sub-agent-graph', bootstrap)
            self.assertIn('sub-agent-loop', bootstrap)

    def test_zip_is_reproducible_complete_and_runs_after_extraction(self):
        first, second = self.base / 'first.zip', self.base / 'second.zip'
        for output in (first, second):
            build_archive(ROOT, output, 'codex', version='0.0.1')
            validate_archive(output, 'codex')
        self.assertEqual(first.read_bytes(), second.read_bytes())
        extracted = self.base / 'extracted'
        with zipfile.ZipFile(first) as archive:
            manifest = json.loads(archive.read('.codex-plugin/plugin.json'))
            self.assertEqual(manifest['version'], '0.0.1')
            self.assertEqual(manifest['author']['name'], 'NDA Harness')
            self.assertEqual(manifest['interface']['category'], 'Developer Tools')
            self.assertEqual(manifest['interface']['capabilities'], ['Development workflow', 'Project test gates'])
            self.assertEqual(manifest['interface']['defaultPrompt'], ['Set up NDA Harness for this project.'])
            self.assertTrue(manifest['interface']['longDescription'])
            self.assertLessEqual(len(manifest['interface']['shortDescription']), 30)
            self.assertEqual([n for n in archive.namelist() if n.endswith('-plugin/plugin.json')],
                             ['.codex-plugin/plugin.json'])
            self.assertNotIn('.agents/plugins/marketplace.json', archive.namelist())
            self.assertIn('vendor/tomlkit-0.13.3-py3-none-any.whl', archive.namelist())
            self.assertIn('vendor/superpowers-bb92a777.tar.gz', archive.namelist())
            self.assertEqual(archive.getinfo('bin/nda-plugin').external_attr >> 16, stat.S_IFREG | 0o755)
            archive.extractall(extracted)
        # Python's ZIP extractor doesn't restore Unix permissions; the importer must.
        (extracted / 'bin/nda-plugin').chmod(0o755)
        from nda_harness.plugin_runtime import package_config
        self.assertEqual(package_config(extracted, 'codex')['client'], 'codex')
        run = subprocess.run([str(extracted / 'bin/nda-plugin'), 'verify', '--client', 'codex', '--project', str(self.project)],
                             env=self.env, cwd=self.home, capture_output=True, text=True)
        self.assertIn(run.returncode, (0, 3), run.stdout + run.stderr)
        self.assertNotIn('Traceback', run.stderr)
        with self.assertRaisesRegex(ValueError, 'existing files'):
            build_archive(ROOT, first, 'codex')

    def test_zip_validation_rejects_missing_dependencies_and_edited_manifest(self):
        original = self.base / 'original.zip'
        build_archive(ROOT, original, 'codex')
        for mutation in ('missing-dependency', 'edited-manifest', 'missing-file-type'):
            broken = self.base / (mutation + '.zip')
            with zipfile.ZipFile(original) as source, zipfile.ZipFile(broken, 'w') as target:
                for entry in source.infolist():
                    if mutation == 'missing-dependency' and entry.filename.endswith('.whl'):
                        continue
                    content = source.read(entry)
                    if mutation == 'edited-manifest' and entry.filename == '.codex-plugin/plugin.json':
                        content += b'\n'
                    if mutation == 'missing-file-type':
                        entry.external_attr = 0o644 << 16
                    target.writestr(entry, content)
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                validate_archive(broken, 'codex')

    def test_claude_zip_keeps_the_launcher_off_the_hosted_path(self):
        output = self.base / 'claude.zip'
        build_archive(ROOT, output, 'claude', version='0.0.2')
        validate_archive(output, 'claude')
        extracted = self.base / 'claude-extracted'
        with zipfile.ZipFile(output) as archive:
            names = archive.namelist()
            self.assertFalse(any(name == 'bin' or name.startswith('bin/') for name in names))
            self.assertIn('scripts/nda-plugin', names)
            self.assertEqual(archive.getinfo('scripts/nda-plugin').external_attr >> 16, stat.S_IFREG | 0o755)
            hooks = archive.read('hooks/hooks.json').decode()
            self.assertNotIn('bin/nda-plugin', hooks)
            self.assertIn('${CLAUDE_PLUGIN_ROOT}/scripts/nda-plugin', hooks)
            self.assertEqual([name for name in names if name.endswith('-plugin/plugin.json')],
                             ['.claude-plugin/plugin.json'])
            archive.extractall(extracted)
        (extracted / 'scripts/nda-plugin').chmod(0o755)
        run = subprocess.run([str(extracted / 'scripts/nda-plugin'), 'verify', '--client', 'claude', '--project', str(self.project)],
                             env=self.env, cwd=self.home, capture_output=True, text=True)
        self.assertIn(run.returncode, (0, 3), run.stdout + run.stderr)
        self.assertNotIn('Traceback', run.stderr)

    def test_release_version_must_be_semver(self):
        for version in ('next', '01.0.0', '1.0.0-01', '1.0.0\n'):
            with self.subTest(version=version), self.assertRaises(ValueError):
                build(ROOT, self.base / 'invalid-version', 'codex', version=version)

    def test_project_uses_one_selected_memory_system(self):
        from nda_harness.memory import SYSTEMS, packaged, select_system, session_instruction
        example = {'label': 'Example', 'skill': 'example-memory', 'server': 'example-memory',
                   'tools': ('remember',), 'session': 'Example memory is selected. Load example-memory.'}
        SYSTEMS['example-memory'] = example
        self.addCleanup(SYSTEMS.pop, 'example-memory', None)
        both = {'memory_systems': {'endpoints': {
            'hindsight': 'https://memory.example.test/mcp/',
            'example-memory': 'https://example.example.test/mcp/'}}}
        with self.assertRaises(Conflict):
            select_system(both)
        self.assertEqual(select_system(both, requested='example-memory'), 'example-memory')
        self.assertIn('Example memory is selected', session_instruction(both, 'example-memory'))
        self.assertIn('--memory-system', session_instruction(both))
        self.assertEqual(select_system({'hindsight_mcp_url': 'https://memory.example.test/mcp/'}), 'hindsight')
        self.assertIsNone(select_system({'memory_systems': {'endpoints': {}}}))

        single = self.base / 'one-memory'
        build(ROOT, single, 'codex', 'https://memory.example.test/mcp/')
        configure(self.project, single, self.home, bank_id='example-bank')
        profile = json.loads((self.project / '.nda-harness/profile.json').read_text())
        self.assertEqual(profile['memory']['system'], 'hindsight')
        self.assertEqual(packaged(json.loads((single / 'nda-plugin.json').read_text())),
                         {'hindsight': 'https://memory.example.test/mcp/'})

        several = self.base / 'several-memory'
        build(ROOT, several, 'codex', 'https://memory.example.test/mcp/')
        config_path = several / 'nda-plugin.json'
        config = json.loads(config_path.read_text())
        config['memory_systems']['endpoints']['example-memory'] = 'https://example.example.test/mcp/'
        config_path.write_text(json.dumps(config))
        other = self.base / 'other-project'
        other.mkdir()
        subprocess.run(['git', '-C', str(other), 'init', '-q'], env=self.env, check=True)
        subprocess.run(['git', '-C', str(other), 'remote', 'add', 'origin', 'git@github.com:example/other.git'], env=self.env, check=True)
        with self.assertRaises(Conflict):
            configure(other, several, self.home, bank_id='example-bank')
        self.assertFalse((other / '.nda-harness/profile.json').exists())
        configure(other, several, self.home, system='example-memory', bank_id='example-bank')
        chosen = json.loads((other / '.nda-harness/profile.json').read_text())
        self.assertEqual(chosen['memory']['system'], 'example-memory')
        self.assertIn('bank_id', chosen['memory'])

    def test_repository_packages_match_all_three_canonical_builds(self):
        packages = ROOT / 'packages'

        def tree(root):
            return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob('*') if p.is_file()}

        self.assertEqual(tree(packages / 'nda-harness-codex'), tree(self.package))
        cursor = self.base / 'cursor-committed'
        build(ROOT, cursor, 'cursor')
        self.assertEqual(tree(packages / 'nda-harness-cursor'), tree(cursor))
        claude = self.base / 'claude-committed'
        build(ROOT, claude, 'claude')
        self.assertEqual(tree(packages / 'nda-harness-claude'), tree(claude))
        for client, manifest_path in (('codex', '.codex-plugin/plugin.json'), ('cursor', '.cursor-plugin/plugin.json'),
                                      ('claude', '.claude-plugin/plugin.json')):
            manifest = json.loads((packages / f'nda-harness-{client}' / manifest_path).read_text())
            self.assertEqual(manifest['version'], RELEASE_VERSION)
        for client, manifest, header_field, agent in (
            ('codex', '.mcp.json', 'http_headers', 'codex'),
            ('cursor', 'mcp.json', 'headers', 'cursor'),
            ('claude', '.mcp.json', 'headers', 'claude-code'),
        ):
            with self.subTest(client=client):
                servers = json.loads((packages / f'nda-harness-{client}' / manifest).read_text())['mcpServers']
                self.assertEqual(servers['nda-harness-hindsight']['url'], 'https://hindsight-api.pila.vn/mcp/')
                self.assertEqual(servers['nda-harness-hindsight'].get(header_field), {'X-Hindsight-Coding-Agent': agent})
                for name, server in servers.items():
                    if name != 'nda-harness-hindsight':
                        self.assertNotIn('X-Hindsight-Coding-Agent', json.dumps(server))
                self.assertNotIn('Authorization', json.dumps(servers))

    def test_omitting_hindsight_omits_coding_agent_header(self):
        package = self.base / 'no-memory'
        build(ROOT, package, 'codex', memory_endpoints={})
        servers = json.loads((package / '.mcp.json').read_text())['mcpServers']
        self.assertNotIn('nda-harness-hindsight', servers)
        self.assertNotIn('X-Hindsight-Coding-Agent', json.dumps(servers))

    def test_claude_package_matches_shared_engine_and_native_hooks(self):
        claude = self.base / 'claude'
        codex = self.base / 'codex-memory'
        endpoint = 'https://memory.example.test/mcp/'
        build(ROOT, claude, 'claude', endpoint)
        build(ROOT, codex, 'codex', endpoint)

        def files(root):
            return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob('*') if p.is_file()}

        claude_files, codex_files = files(claude), files(codex)
        self.assertEqual(set(claude_files) - set(codex_files), {'.claude-plugin/plugin.json', '.claude-plugin/marketplace.json'})
        self.assertEqual(set(codex_files) - set(claude_files), {'.codex-plugin/plugin.json', '.agents/plugins/marketplace.json'})
        bound = {f'skills/{name}/SKILL.md' for name in (
            'nda-setup', 'nda-verify', 'session-bootstrap', 'hindsight-memory', 'task-prepare', 'context-refresh', 'context-checkpoint', 'context-resume', 'skill-selection')}
        differ = bound | {'hooks/hooks.json', 'nda-plugin.json', 'release.json', '.mcp.json'}
        for name in set(claude_files) & set(codex_files) - differ:
            self.assertEqual(claude_files[name], codex_files[name], name)
        self.assertEqual(json.loads(claude_files['.mcp.json'])['mcpServers']['nda-harness-jev']['args'],
                         ['selection-mcp', '--client', 'claude'])
        self.assertFalse((claude / 'rules/nda-harness.mdc').exists())
        self.assertFalse((claude / 'CLAUDE.md').exists())

        manifest = json.loads(claude_files['.claude-plugin/plugin.json'])
        self.assertEqual(manifest['name'], 'nda-harness')
        self.assertEqual(manifest['author'], {'name': 'NDA Harness'})
        self.assertEqual(manifest['logo'], './assets/logo.jpg')
        self.assertEqual((claude / 'assets/logo.jpg').read_bytes(), (ROOT / 'plugin/assets/logo.jpg').read_bytes())
        self.assertNotIn('hooks', manifest)
        self.assertNotIn('mcpServers', manifest)
        self.assertNotIn('skills', manifest)
        market = json.loads(claude_files['.claude-plugin/marketplace.json'])
        self.assertEqual(market['name'], 'nda-harness-local')
        self.assertEqual(market['owner'], {'name': 'NDA Harness'})
        self.assertEqual(market['plugins'][0]['source'], '.')
        servers = json.loads(claude_files['.mcp.json'])['mcpServers']
        self.assertEqual(servers['nda-harness-hindsight'], {
            'type': 'http', 'url': endpoint,
            'headers': {'X-Hindsight-Coding-Agent': 'claude-code'},
        })
        self.assertEqual(servers['nda-harness-context7']['type'], 'http')
        for server in servers.values():
            self.assertNotIn('Authorization', json.dumps(server))
        hooks = json.loads(claude_files['hooks/hooks.json'])['hooks']
        self.assertEqual(set(hooks), {'SessionStart', 'UserPromptSubmit', 'PreCompact'})
        for event, entries in hooks.items():
            self.assertEqual(len(entries), 1)
            command = entries[0]['hooks']
            self.assertEqual(len(command), 1)
            self.assertIn('${CLAUDE_PLUGIN_ROOT}/bin/nda-plugin', command[0]['command'])
            self.assertIn(f'--client claude --event {event}', command[0]['command'])
            self.assertEqual(command[0]['timeout'], 60 if event == 'SessionStart' else 15)
        setup = (claude / 'skills/nda-setup/SKILL.md').read_text()
        self.assertIn('--client claude', setup)
        self.assertIn('${CLAUDE_PLUGIN_ROOT}', setup)
        self.assertNotIn('@CLIENT@', setup)
        self.assertNotIn('@ROOT@', setup)

        payload = {'cwd': str(self.project), 'prompt': 'SECRET-raw-prompt', 'transcript_path': 'SECRET-path'}
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')), patch.dict(os.environ, self.env), patch('pathlib.Path.home', return_value=self.home):
            started, start_code = hook(claude, 'claude', 'SessionStart', self.home, payload)
            prompted, prompt_code = hook(claude, 'claude', 'UserPromptSubmit', self.home, payload)
            compact, compact_code = hook(claude, 'claude', 'PreCompact', self.home, payload)
        self.assertEqual((start_code, prompt_code, compact_code), (0, 0, 0))
        self.assertNotIn('decision', compact)
        session_texts = (
            started['hookSpecificOutput']['additionalContext'],
            prompted['hookSpecificOutput']['additionalContext'],
        )
        self.assertEqual(started['hookSpecificOutput']['hookEventName'], 'SessionStart')
        self.assertEqual(prompted['hookSpecificOutput']['hookEventName'], 'UserPromptSubmit')
        rendered = json.dumps({'started': started, 'prompted': prompted, 'compact': compact})
        self.assertNotIn('SECRET', rendered)
        for text in session_texts:
            self.assertIn('create_bank', text)
            self.assertIn('rtk --version', text)
            self.assertIn('resolve-library-id', text)
            self.assertIn('query-docs', text)
            self.assertIn('after resume or compaction', text)
        self.assertIn('context-checkpoint', compact['systemMessage'])
        self.assertIn('context-resume', compact['systemMessage'])

        rejected = subprocess.run([str(claude / 'bin/nda-plugin'), 'hook', '--client', 'claude', '--event', 'sessionStart'],
                                  cwd=self.home, env=self.env, capture_output=True, text=True)
        self.assertEqual(rejected.returncode, 2)
        verified = subprocess.run([str(claude / 'bin/nda-plugin'), 'verify', '--client', 'claude', '--project', str(self.project)],
                                  cwd=self.home, env=self.env, capture_output=True, text=True)
        self.assertEqual(json.loads(verified.stdout)['client'], 'claude')
        self.assertEqual(json.loads(verified.stdout)['memory'], 'pending_native_diagnostic')

    def test_claude_project_shares_bank_with_codex_and_cursor(self):
        claude = self.base / 'claude'
        cursor = self.base / 'cursor'
        build(ROOT, claude, 'claude')
        build(ROOT, cursor, 'cursor')
        self.assertEqual(configure(self.project, claude, self.home, bank_id='example-bank')['status'], 'ready')
        bank = json.loads((self.project / '.nda-harness/profile.json').read_text())['memory']['bank_id']
        for package in (claude, self.package, cursor):
            status = inspect_project(self.project, package, self.home)
            self.assertEqual(status['status'], 'ready')
            self.assertEqual(status['bank_id'], bank)

    def test_endpoint_rejects_secrets_and_nonproduction_http(self):
        for url in ('http://example.test/mcp/', 'https://user:secret@example.test/mcp/',
                    'https://@example.test/mcp/',
                    'https://example.test/mcp/?key=secret', 'https://example.test/mcp/#secret',
                    'https://example.test/banks/test/mcp/', 'https://example.test/mcp',
                    'http://127.0.0.1:8891/mcp/'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                validate_endpoint(url)
        self.assertEqual(validate_endpoint('http://127.0.0.1:8891/mcp/', local_test=True), 'http://127.0.0.1:8891/mcp/')

    def test_pending_setup_needs_only_a_bank_and_does_not_copy_pack(self):
        result = self.setup(bank_id=None)
        self.assertEqual(result['status'], 'needs_configuration')
        self.assertEqual(result['bank_id'], 'pending')
        self.assertNotIn('test_command', result)
        self.assertFalse((self.project / '.nda-harness/profile.json').exists())
        self.assertFalse((self.project / '.nda-harness/policy.md').exists())
        self.assertNotEqual(inspect_project(self.project, self.package, self.home)['status'], 'ready')

    def test_setup_writes_schema_three_profile_and_command_free_config(self):
        self.assertEqual(self.setup()['status'], 'ready')
        profile = self.project / '.nda-harness/profile.json'
        config = self.project / '.nda-harness/config.json'
        personal = json.loads(profile.read_text())
        self.assertEqual(set(personal), {'schema_version', 'memory'})
        self.assertEqual(personal['schema_version'], 3)
        self.assertEqual(json.loads(config.read_text()), {'schema_version': 1})
        self.assertEqual(self.git('check-ignore', '-q', '.nda-harness/profile.json').returncode, 0)
        self.assertEqual(self.git('check-ignore', '-q', '.nda-harness/config.json').returncode, 1)
        self.assertEqual((self.project / '.gitignore').read_text(), '.nda-harness/tasks/\n.nda-harness/profile.json\n.nda-harness/skill-selection/\n')
        self.assertEqual(self.commit().returncode, 0)
        self.assertEqual(sorted(p.name for p in profile.parent.iterdir()), ['config.json', 'profile.json'])

    def test_schema_two_profile_migrates_into_separate_config(self):
        identity = project_identity(self.project)
        legacy = {'schema_version': 2, 'test_command': 'printf migrated', 'memory': {**identity, 'system': 'hindsight'}}
        directory = self.project / '.nda-harness'
        directory.mkdir()
        (directory / 'profile.json').write_text(json.dumps(legacy) + '\n')
        self.assertEqual(inspect_project(self.project, self.package, self.home)['status'], 'needs_configuration')
        self.assertEqual(self.setup(bank_id=None)['status'], 'ready')
        personal = json.loads((directory / 'profile.json').read_text())
        self.assertEqual(personal['schema_version'], 3)
        self.assertEqual(set(personal), {'schema_version', 'memory'})
        self.assertEqual(personal['memory']['bank_id'], identity['bank_id'])
        self.assertEqual(json.loads((directory / 'config.json').read_text()), {'schema_version': 1})

    def test_schema_two_migration_discards_a_differing_config_command(self):
        identity = project_identity(self.project)
        directory = self.project / '.nda-harness'
        directory.mkdir()
        profile = directory / 'profile.json'
        config = directory / 'config.json'
        profile.write_text(json.dumps({'schema_version': 2, 'test_command': 'printf legacy', 'memory': identity}) + '\n')
        config.write_text(json.dumps({'schema_version': 1, 'test_command': 'printf saved'}) + '\n')
        self.assertEqual(self.setup()['status'], 'ready')
        self.assertEqual(json.loads(profile.read_text())['schema_version'], 3)
        self.assertEqual(json.loads(config.read_text()), {'schema_version': 1})

    def test_ignored_config_is_rejected_and_rolled_back(self):
        ignore = self.project / '.gitignore'
        ignore.write_text('.nda-harness/\n')
        with self.assertRaises(Conflict):
            self.setup()
        self.assertFalse((self.project / '.nda-harness/profile.json').exists())
        self.assertFalse((self.project / '.nda-harness/config.json').exists())
        self.assertEqual(ignore.read_text(), '.nda-harness/\n')

    def test_setup_appends_ignore_rules_without_duplicating_or_changing_endings(self):
        ignore = self.project / '.gitignore'
        ignore.write_bytes(b'# keep\r\n.env\r\n')
        self.setup()
        expected = b'# keep\r\n.env\r\n.nda-harness/tasks/\r\n.nda-harness/profile.json\r\n.nda-harness/skill-selection/\r\n'
        self.assertEqual(ignore.read_bytes(), expected)
        self.setup()
        self.assertEqual(ignore.read_bytes(), expected)

    def test_missing_profile_does_not_fail_the_commit(self):
        self.setup()
        (self.project / '.nda-harness/profile.json').unlink()
        self.assertEqual(self.commit().returncode, 0)

    def test_legacy_profile_is_not_ready_until_setup_migrates_it(self):
        identity = project_identity(self.project)
        directory = self.project / '.nda-harness'
        directory.mkdir()
        profile = directory / 'profile.json'
        profile.write_text(json.dumps({'schema_version': 2, 'test_command': 'true', 'memory': identity}) + '\n')
        before = profile.read_bytes()
        with patch('nda_harness.plugin_runtime.rtk_identity', return_value=True), patch('nda_harness.plugin_runtime.locate_rtk', return_value=Path('/rtk')):
            result = verify(self.package, 'codex', self.project, self.home)
        self.assertEqual(result['project']['status'], 'needs_configuration')
        self.assertEqual(profile.read_bytes(), before)
        self.assertFalse((directory / 'config.json').exists())

    def test_existing_executable_hook_still_blocks_a_failing_commit(self):
        prior = self.project / '.git/hooks/pre-commit'
        prior.write_text('#!/bin/sh\nprintf prior >> order\n')
        prior.chmod(0o755)
        self.setup()
        self.assertEqual(self.commit().returncode, 0)
        self.assertEqual((self.project / 'order').read_text(), 'prior')
        prior.write_text('#!/bin/sh\nexit 1\n')
        (self.project / 'fixture').write_text('second')
        self.git('add', 'fixture')
        self.assertNotEqual(self.git('commit', '-m', 'second').returncode, 0)
        self.assertEqual((self.project / 'order').read_text(), 'prior')

    def test_idempotent_setup_and_foreign_manager_conflict(self):
        self.setup()
        before = self.git('config', '--get', 'core.hooksPath').stdout
        self.setup()
        self.assertEqual(before, self.git('config', '--get', 'core.hooksPath').stdout)
        self.git('config', 'core.hooksPath', '.foreign/hooks')
        with self.assertRaises(Conflict):
            self.setup()
        self.assertEqual(self.git('config', '--get', 'core.hooksPath').stdout.strip(), '.foreign/hooks')

    def test_upgrade_reuses_the_chained_wrapper_and_preserves_the_profile(self):
        prior = self.project / '.git/hooks/pre-commit'
        prior.write_text('#!/bin/sh\nprintf prior >> checks\ntest ! -f fail-prior\n')
        prior.chmod(0o755)
        self.setup()
        profile = (self.project / '.nda-harness/profile.json').read_bytes()
        wrapper = Path(self.git('config', '--get', 'core.hooksPath').stdout.strip()) / 'pre-commit'
        installed = wrapper.read_bytes()
        # The wrapper chains the project's own hook, so it stays valid across a
        # package upgrade and holds no harness command.
        self.package.rename(self.base / 'expired-cache')
        self.assertEqual(inspect_project(self.project, self.package, self.home)['status'], 'ready')
        upgraded = self.base / 'new-cache'
        build(ROOT, upgraded, 'codex', version='0.0.5')
        for _ in range(2):
            configure(self.project, upgraded, self.home)
        self.assertEqual((self.project / '.nda-harness/profile.json').read_bytes(), profile)
        self.assertEqual(inspect_project(self.project, upgraded, self.home)['protection'], 'active')
        text = wrapper.read_text()
        self.assertEqual(text, installed.decode())
        self.assertNotIn('unit-check', text)
        quoted = shlex.quote(str(prior))
        self.assertIn(f'if [ -x {quoted} ]; then', text)
        self.assertIn(f'  {quoted} "$@"', text)
        self.assertEqual(self.commit().returncode, 0)
        self.assertEqual((self.project / 'checks').read_text(), 'prior')
        (self.project / 'fail-prior').touch()
        (self.project / 'checks').write_text('')
        (self.project / 'fixture').write_text('second')
        self.git('add', 'fixture')
        self.assertNotEqual(self.git('commit', '-m', 'second').returncode, 0)
        # The original hook ran once and its own failure blocked the commit.
        self.assertEqual((self.project / 'checks').read_text(), 'prior')

    def test_remote_canonicalization_shared_bank_and_ambiguity(self):
        first = project_identity(self.project)
        self.git('remote', 'set-url', 'origin', 'https://github.com/example/project.git')
        self.assertEqual(first, project_identity(self.project))
        self.setup()
        profile = json.loads((self.project / '.nda-harness/profile.json').read_text())
        self.assertNotIn('environment', profile['memory'])
        self.git('remote', 'add', 'fork', 'https://github.com/other/project.git')
        with self.assertRaises(Conflict):
            project_identity(self.project)

    def test_directory_without_git_uses_chosen_bank_and_skips_hooks(self):
        folder = self.base / 'local notes'
        folder.mkdir()
        pending = configure(folder, self.package, self.home)
        self.assertEqual(pending['status'], 'needs_configuration')
        self.assertEqual(pending['bank_id'], 'pending')
        self.assertFalse((folder / '.nda-harness/profile.json').exists())
        result = configure(folder, self.package, self.home, bank_id='local-notes')
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['protection'], 'not_applicable')
        self.assertNotIn('test_command', result)
        profile = json.loads((folder / '.nda-harness/profile.json').read_text())
        self.assertNotIn('test_command', profile)
        self.assertEqual(json.loads((folder / '.nda-harness/config.json').read_text()), {'schema_version': 1})
        self.assertFalse((folder / '.gitignore').exists())
        self.assertEqual(profile['memory']['bank_id'], 'local-notes')
        self.assertNotIn('name', profile['memory'])
        self.assertNotIn('remote', profile['memory'])
        status = inspect_project(folder, self.package, self.home)
        self.assertEqual(status['status'], 'ready')
        self.assertEqual(status['protection'], 'not_applicable')
        self.assertEqual(status['bank_id'], profile['memory']['bank_id'])
        run = subprocess.run([str(self.package / 'bin/nda-plugin'), 'session-bootstrap', '--client', 'codex', '--project', str(folder)],
                             env=self.env, cwd=folder, capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        report = json.loads(run.stdout)
        self.assertIsNone(report['head'])
        self.assertFalse(report['implementation_authorized'])

    def test_no_remote_needs_name_and_identity_does_not_follow_new_origin(self):
        self.git('remote', 'remove', 'origin')
        with self.assertRaises(Conflict):
            project_identity(self.project)
        a = project_identity(self.project, name='example-app')
        self.assertEqual(a, project_identity(self.project, name='example-app'))
        self.git('remote', 'add', 'origin', 'https://github.com/example/project')
        self.setup(bank_id='chosen-bank')
        self.git('remote', 'set-url', 'origin', 'https://github.com/example/other')
        self.assertEqual(self.setup(bank_id=None)['bank_id'], 'chosen-bank')
        profile = json.loads((self.project / '.nda-harness/profile.json').read_text())
        self.assertEqual(profile['memory']['bank_id'], 'chosen-bank')
        self.assertNotIn('identity_sha256', profile['memory'])

    def test_nested_repo_harness_overrides_parent_folder(self):
        parent = self.base / 'workspace'
        parent.mkdir()
        subprocess.run(['git', 'init', '-q', str(parent)], env=self.env, check=True)
        parent_harness = parent / '.nda-harness'
        parent_harness.mkdir()
        (parent_harness / 'profile.json').write_text(json.dumps({
            'schema_version': 3,
            'memory': {'bank_id': 'parent-bank', 'system': 'hindsight', 'name': 'workspace-app'},
        }) + '\n')
        (parent_harness / 'config.json').write_text(json.dumps({
            'schema_version': 1, 'workflow_mode': 'autonomous',
        }) + '\n')
        child = parent / 'docs'
        child.mkdir()
        subprocess.run(['git', 'init', '-q', str(child)], env=self.env, check=True)
        child_harness = child / '.nda-harness'
        child_harness.mkdir()
        (child_harness / 'profile.json').write_text(json.dumps({
            'schema_version': 3,
            'memory': {'bank_id': 'child-bank', 'system': 'hindsight'},
        }) + '\n')
        (child_harness / 'config.json').write_text(json.dumps({
            'schema_version': 1, 'enabled': True,
        }) + '\n')
        profile = profile_for(child)
        self.assertEqual(profile['memory']['bank_id'], 'child-bank')
        self.assertEqual(profile['memory']['system'], 'hindsight')
        self.assertEqual(profile['memory']['name'], 'workspace-app')
        self.assertEqual(config_for(child), {'schema_version': 1, 'enabled': True, 'workflow_mode': 'autonomous'})
        self.assertEqual(profile_for(parent)['memory']['bank_id'], 'parent-bank')
        bare = parent / 'other'
        bare.mkdir()
        subprocess.run(['git', 'init', '-q', str(bare)], env=self.env, check=True)
        self.assertEqual(profile_for(bare)['memory']['bank_id'], 'parent-bank')
        self.assertEqual(config_for(bare), {'schema_version': 1, 'enabled': True, 'workflow_mode': 'autonomous'})

    def test_sibling_repos_do_not_merge_harness_files(self):
        folder = self.base / 'siblings'
        folder.mkdir()
        first = folder / 'first'
        second = folder / 'second'
        for path, bank in ((first, 'first-bank'), (second, 'second-bank')):
            path.mkdir()
            subprocess.run(['git', 'init', '-q', str(path)], env=self.env, check=True)
            harness = path / '.nda-harness'
            harness.mkdir()
            (harness / 'profile.json').write_text(json.dumps({
                'schema_version': 3, 'memory': {'bank_id': bank, 'system': 'hindsight'},
            }) + '\n')
            (harness / 'config.json').write_text(json.dumps({
                'schema_version': 1,
            }) + '\n')
        self.assertEqual(profile_for(first)['memory']['bank_id'], 'first-bank')
        self.assertEqual(profile_for(second)['memory']['bank_id'], 'second-bank')

    def test_missing_bank_is_not_derived_from_git(self):
        derived = project_identity(self.project)['bank_id']
        result = configure(self.project, self.package, self.home)
        self.assertEqual(result['status'], 'needs_configuration')
        self.assertEqual(result['bank_id'], 'pending')
        self.assertNotEqual(result['bank_id'], derived)
        self.assertFalse((self.project / '.nda-harness/profile.json').exists())
        self.assertFalse((self.project / '.nda-harness/config.json').exists())

    def test_select_bank_accepts_one_matching_choice(self):
        from urllib.error import HTTPError
        from urllib.parse import parse_qs, urlencode, urlsplit
        from urllib.request import urlopen
        from nda_harness.bank_select import await_bank_choice, loopback_redirect

        self.assertIsNone(loopback_redirect('https://evil.example/callback'))
        self.assertIsNone(loopback_redirect('http://evil.example:9/callback'))
        self.assertIsNone(loopback_redirect('http://user:secret@127.0.0.1:9/callback'))

        def opener(url):
            query = parse_qs(urlsplit(url).query)
            redirect = query['redirect_uri'][0]
            state = query['state'][0]
            self.assertEqual(urlsplit(url).hostname, 'hindsight.pila.vn')
            self.assertEqual(urlsplit(url).path, '/harness/bank')
            self.assertIsNotNone(loopback_redirect(redirect))
            with self.assertRaises(HTTPError) as rejected:
                urlopen(redirect + '?' + urlencode({'state': 'other-state', 'bank_id': 'example-bank'}))
            self.assertEqual(rejected.exception.code, 400)
            accepted = urlopen(redirect + '?' + urlencode({'state': state, 'bank_id': 'chosen-bank'}))
            self.assertEqual(accepted.status, 200)
            self.assertIn(b'Bank selected', accepted.read())

        result = await_bank_choice(opener=opener, timeout=5)
        self.assertEqual(result, {'status': 'ready', 'bank_id': 'chosen-bank'})

    def test_failed_activation_rolls_back_config_and_previous_hook(self):
        with patch('nda_harness.project.activate', side_effect=OSError('failure')):
            with self.assertRaises(OSError):
                self.setup()
        self.assertFalse((self.project / '.nda-harness/profile.json').exists())
        self.assertFalse((self.project / '.nda-harness/config.json').exists())
        self.assertFalse((self.project / '.gitignore').exists())
        self.assertEqual(self.git('config', '--get', 'core.hooksPath').returncode, 1)

    def test_verify_is_read_only_and_memory_does_not_gate_core(self):
        self.setup()
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')):
            bootstrap(self.package, 'codex', self.home)
        with patch('nda_harness.plugin_runtime.rtk_identity', return_value=True), patch('nda_harness.plugin_runtime.locate_rtk', return_value=Path('/rtk')):
            before = {str(p): p.read_bytes() for p in self.home.rglob('*') if p.is_file()}
            result = verify(self.package, 'codex', self.project, self.home)
            self.assertEqual(result['core'], 'ready')
            self.assertEqual(result['memory'], 'pending_native_diagnostic')
            self.assertEqual(before, {str(p): p.read_bytes() for p in self.home.rglob('*') if p.is_file()})

    def test_installing_failed_or_untrusted_bootstrap_never_reports_core_ready(self):
        self.setup()
        with patch('nda_harness.plugin_runtime.rtk_identity', return_value=True), patch('nda_harness.plugin_runtime.locate_rtk', return_value=Path('/rtk')):
            for state in ('awaiting-trust', 'installing', 'failed'):
                atomic(self.home / '.nda-harness/plugin-bootstrap/codex.json', json_bytes({'state': state}))
                self.assertEqual(verify(self.package, 'codex', self.project, self.home)['core'], 'pending')

    def test_bootstrap_failure_is_recoverable_and_separate_from_memory(self):
        with patch('nda_harness.plugin_runtime.prepare_rtk', side_effect=OSError('secret not reported')):
            result = bootstrap(self.package, 'codex', self.home)
        self.assertEqual(result['state'], 'failed')
        self.assertNotIn('secret', json.dumps(result))
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')):
            result = bootstrap(self.package, 'codex', self.home)
        self.assertEqual(result['state'], 'ready')

    def test_helper_requires_client_and_runs_outside_source_checkout(self):
        command = [str(self.package / 'bin/nda-plugin'), 'verify', '--project', str(self.project)]
        missing = subprocess.run(command, cwd=self.home, env=self.env, capture_output=True, text=True)
        self.assertEqual(missing.returncode, 2)
        self.assertIn('--client', missing.stderr)
        run = subprocess.run([*command, '--client', 'codex'], cwd=self.home, env=self.env, capture_output=True, text=True)
        self.assertNotIn('Traceback', run.stderr)
        self.assertEqual(json.loads(run.stdout)['memory'], 'pending_native_diagnostic')

    def test_concurrent_setup_has_one_composed_chain(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.setup(), range(2)))
        self.assertTrue(all(r['status'] == 'ready' for r in results))
        self.assertEqual(self.commit().returncode, 0)
        path = Path(self.git('config', '--get', 'core.hooksPath').stdout.strip())
        text = (path / 'pre-commit').read_text()
        self.assertNotIn('unit-check', text)
        self.assertEqual(text.count('set -eu'), 1)

    def test_cross_client_protection_and_context_use_shared_config(self):
        self.setup()
        cursor = self.base / 'cursor'
        build(ROOT, cursor, 'cursor')
        self.assertEqual(inspect_project(self.project, cursor, self.home)['status'], 'ready')
        before = (self.project / '.nda-harness/profile.json').read_bytes()
        configure(self.project, cursor, self.home)
        self.assertEqual(before, (self.project / '.nda-harness/profile.json').read_bytes())
        self.assertEqual(inspect_project(self.project, self.package, self.home)['status'], 'ready')
        run = subprocess.run([str(cursor / 'bin/nda-plugin'), 'session-bootstrap', '--client', 'cursor', '--project', str(self.project)],
                             env=self.env, cwd=self.home, capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertFalse(json.loads(run.stdout)['implementation_authorized'])

    def test_startup_instruction_directs_setup_without_a_command_or_skip(self):
        payload = {'cwd': str(self.project)}
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')), patch.dict(os.environ, self.env), patch('pathlib.Path.home', return_value=self.home):
            started, code = hook(self.package, 'codex', 'SessionStart', self.home, payload)
        self.assertEqual(code, 0)
        text = started['hookSpecificOutput']['additionalContext']
        # The replacement guidance points at both files and at nda-setup.
        self.assertIn('.nda-harness/profile.json for memory', text)
        self.assertIn('.nda-harness/config.json for project configuration', text)
        self.assertIn('merge those files from ancestor .nda-harness folders', text)
        self.assertIn('run nda-setup', text)
        self.assertIn('no test command and no Skip', text)
        # The old command/Skip request and the kept-command promise are gone.
        for stale in ('ask for a non-watch test command', 'explicit Skip in chat',
                      'the stored command is kept', 'test command or explicit Skip',
                      'No answer means pending', 'fast opt-in', 'fast path'):
            self.assertNotIn(stale, text)
        self.assertIn('strict and autonomous', text)
        rule = (ROOT / 'plugin/rules/nda-harness.mdc').read_text()
        for stale in ('non-watch test command', 'explicit Skip', 'stored test command',
                      'test command at the actual Git project root', 'fast mode'):
            self.assertNotIn(stale, rule)
        self.assertIn('.nda-harness/profile.json', rule)
        self.assertIn('.nda-harness/config.json', rule)
        self.assertIn('nda-setup', rule)
        self.assertIn('strict` and `autonomous', rule)

    def test_hook_payload_never_promotes_prompt_or_profile_text(self):
        payload = {'cwd': str(self.project), 'prompt': 'SECRET-raw-prompt', 'transcript_path': 'SECRET-path'}
        self.setup()
        with patch('nda_harness.plugin_runtime.prepare_rtk', return_value=Path('/rtk')), patch.dict(os.environ, self.env), patch('pathlib.Path.home', return_value=self.home):
            result, code = hook(self.package, 'codex', 'SessionStart', self.home, payload)
        self.assertEqual(code, 0)
        text = json.dumps(result)
        self.assertNotIn('SECRET', text)
        self.assertIn('hookSpecificOutput', result)
        self.assertIn('additionalContext', result['hookSpecificOutput'])
        self.assertIn('rtk --version', text)
        self.assertIn('resolve-library-id', text)
        self.assertIn('query-docs', text)
        self.assertFalse((self.project / 'SECRET-project-value').exists())

    def test_native_cursor_output_and_precompact_reminder(self):
        cursor = self.base / 'cursor'
        build(ROOT, cursor, 'cursor')
        with patch('nda_harness.plugin_runtime.bootstrap', return_value={'state': 'ready'}), patch('nda_harness.plugin_runtime.context', return_value={'status': 'blocked'}):
            output, code = hook(cursor, 'cursor', 'sessionStart', self.home, {'cwd': str(self.project)})
            self.assertEqual(code, 0)
            self.assertIn('additional_context', output)
            prompted = hook(cursor, 'cursor', 'beforeSubmitPrompt', self.home, {'cwd': str(self.project), 'prompt': 'SECRET-prompt'})
            self.assertEqual(prompted[0], {'continue': True})
            journal = (self.home / '.nda-harness' / 'usage' / 'events.jsonl').read_text(encoding='utf-8')
            self.assertNotIn('SECRET', journal)
            self.assertIn('"kind":"prompt"', journal)
            self.assertEqual(hook(cursor, 'cursor', 'preCompact', self.home, {})[0], {})

    def test_clone_activates_locally_with_same_bank(self):
        self.setup()
        self.git('add', '.gitignore', '.nda-harness/config.json')
        self.assertEqual(self.git('commit', '-m', 'project config').returncode, 0)
        clone = self.base / 'clone'
        subprocess.run(['git', 'clone', '-q', str(self.project), str(clone)], env=self.env, check=True)
        subprocess.run(['git', '-C', str(clone), 'remote', 'set-url', 'origin', 'https://github.com/example/project.git'], env=self.env, check=True)
        self.assertEqual(inspect_project(clone, self.package, self.home)['status'], 'needs_configuration')
        original = json.loads((self.project / '.nda-harness/profile.json').read_text())
        pending = configure(clone, self.package, self.home)
        self.assertEqual(pending['bank_id'], 'pending')
        self.assertFalse((clone / '.nda-harness/profile.json').exists())
        configure(clone, self.package, self.home, bank_id=original['memory']['bank_id'])
        self.assertEqual(inspect_project(clone, self.package, self.home)['bank_id'], original['memory']['bank_id'])

    def test_unwritable_private_state_tells_the_operator_to_grant_write_access(self):
        secret = '/Users/secret/.nda-harness'
        cases = (
            (f'Unwritable destination (permissions): {secret}', 'private_state_unwritable', 'Grant write access to ~/.nda-harness.'),
            (f'Unwritable destination (sandbox): {secret}/plugin-bootstrap', 'private_state_sandbox', 'Grant write access to ~/.nda-harness. The sandbox denied the write (EPERM).'),
        )
        for message, diagnostic, guidance in cases:
            with self.subTest(diagnostic=diagnostic):
                self.assertEqual(diagnose(Conflict(message)), (diagnostic, guidance))
                stdout = io.StringIO()
                with patch('nda_harness.plugin_runtime.package_config', side_effect=Conflict(message)), patch('sys.stdout', stdout):
                    code = main(['verify', '--client', 'codex', '--project', str(self.project)])
                self.assertEqual(code, 2)
                payload = json.loads(stdout.getvalue())
                self.assertEqual(payload['diagnostic'], diagnostic)
                self.assertEqual(payload['next'], guidance)
                self.assertNotIn('secret', stdout.getvalue())
                self.assertNotEqual(payload['diagnostic'], 'configuration_conflict')

    def test_symlink_profile_and_modified_package_are_rejected(self):
        private = self.home / 'secret'
        private.write_text('SECRET')
        directory = self.project / '.nda-harness'
        directory.mkdir()
        (directory / 'profile.json').symlink_to(private)
        with self.assertRaises(Conflict):
            self.setup()
        self.assertEqual(private.read_text(), 'SECRET')
        (self.package / 'pack/policy.md').write_text('modified')
        with self.assertRaises(Conflict):
            verify(self.package, 'codex', self.project, self.home)

    def test_explicit_environment_never_changes_bank(self):
        self.setup()
        before = (self.project / '.nda-harness/profile.json').read_bytes()
        command = [str(self.package / 'bin/nda-plugin'), 'verify', '--client', 'codex', '--project', str(self.project)]
        for environment in ('dev', 'staging', 'prod'):
            result = subprocess.run([*command, '--environment', environment], env=self.env, capture_output=True, text=True)
            self.assertEqual(json.loads(result.stdout)['environment'], environment)
            self.assertEqual(before, (self.project / '.nda-harness/profile.json').read_bytes())

    def test_ignored_configuration_is_not_reported_ready(self):
        (self.project / '.gitignore').write_text('.nda-harness/\n')
        with self.assertRaises(Conflict):
            self.setup()
        self.assertFalse((self.project / '.nda-harness/profile.json').exists())
        self.assertEqual(self.git('config', '--get', 'core.hooksPath').returncode, 1)

    def test_all_context_operations_and_cross_session_resume(self):
        self.setup()
        self.assertEqual(self.commit().returncode, 0)
        task = self.project / '.nda-harness/tasks/plugin/task.md'
        task.parent.mkdir(parents=True)
        spec = self.project / 'specs/feature.md'
        spec.parent.mkdir()
        spec.write_text('# Approved local example\n')
        task.write_text('Issue: https://github.com/example/project/issues/10\nSpec: specs/feature.md\n')
        (self.project / 'AGENTS.md').write_text('SECRET-INSTRUCTION-BODY')
        def operation(op, *args):
            result = subprocess.run([str(self.package / 'bin/nda-plugin'), op, '--client', 'codex', '--project', str(self.project), *args],
                                    env=self.env, capture_output=True, text=True)
            self.assertNotIn('Traceback', result.stderr)
            return json.loads(result.stdout), result.returncode
        prepared, code = operation('task-prepare', '--role', 'developer', '--task', str(task), '--stage', 'implementation')
        self.assertEqual(code, 0, prepared)
        self.assertFalse(prepared['implementation_authorized'])
        self.assertIn(str(self.project / 'AGENTS.md'), prepared['instruction_candidates'])
        self.assertIn('.nda-harness/tasks/plugin/task.md', prepared['task_candidates'])
        self.assertNotIn('SECRET-INSTRUCTION-BODY', json.dumps(prepared))
        spec.write_text(spec.read_text() + 'changed behavior\n')
        refreshed, code = operation('context-refresh')
        self.assertEqual(refreshed['status'], 'needs_context')
        task.write_text(task.read_text() + f"Revision: {refreshed['head']}\nInput fingerprint: {refreshed['input_fingerprint']}\nStage: implementation\nEvidence: test references\nNext action: review current spec\n")
        checkpoint, code = operation('context-checkpoint', '--task', str(task))
        self.assertEqual(code, 0, checkpoint)
        resumed, code = operation('context-resume', '--task', str(task), '--session', 'another-client')
        self.assertEqual(code, 0, resumed)
        self.assertEqual(resumed['task'], '.nda-harness/tasks/plugin/task.md')
        self.assertFalse(resumed['implementation_authorized'])

    def test_bugfix_workflow_survives_checkpoint_and_resume_in_all_clients(self):
        self.setup()
        task = self.project / '.nda-harness/tasks/fix/task.md'
        task.parent.mkdir(parents=True)
        record = 'Issue: https://github.com/example/project/issues/10\nType: bugfix\n'
        for client in ('codex', 'cursor', 'claude'):
            with self.subTest(client=client):
                package = self.package if client == 'codex' else self.base / client
                if client != 'codex':
                    build(ROOT, package, client)
                task.write_text(record)

                def operation(op, *args):
                    run = subprocess.run([str(package / 'bin/nda-plugin'), op, '--client', client,
                                          '--project', str(self.project), '--session', client, *args],
                                         env=self.env, capture_output=True, text=True)
                    self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                    output = json.loads(run.stdout)
                    self.assertEqual(output['task_type'], 'bugfix')
                    self.assertTrue(output['spec_sync_required'])
                    self.assertFalse(output['implementation_authorized'])
                    return output

                prepared = operation('task-prepare', '--role', 'developer', '--task', str(task), '--stage', 'implementation')
                self.assertIsNone(prepared['spec'])
                task.write_text(record + f"Revision: {prepared['head']}\nInput fingerprint: {prepared['input_fingerprint']}\n"
                                'Stage: implementation\nEvidence: no executed task tests yet\nNext action: reproduce bug\n')
                operation('context-checkpoint', '--task', str(task))
                resumed = operation('context-resume', '--task', str(task), '--session', client + '-resumed')
                self.assertEqual(resumed['task'], '.nda-harness/tasks/fix/task.md')

                # Workflow changes matter even though task evidence edits are excluded.
                task.write_text(record.replace('bugfix', 'feature'))
                run = subprocess.run([str(package / 'bin/nda-plugin'), 'context-refresh', '--client', client,
                                      '--project', str(self.project), '--session', client],
                                     env=self.env, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                refreshed = json.loads(run.stdout)
                self.assertEqual(refreshed['status'], 'needs_context')
                self.assertEqual(refreshed['task_type'], 'feature')
                self.assertFalse(refreshed['spec_sync_required'])
                self.assertNotEqual(refreshed['input_fingerprint'], prepared['input_fingerprint'])

    def test_interrupted_project_transaction_is_recovered_before_retry(self):
        # Simulate abrupt death after a durable write-ahead receipt is saved.
        # configure normally rolls back BaseException. Exercise the persisted
        # recovery format directly, as a killed process cannot run that cleanup.
        from nda_harness.hooks import hook_plan
        state = state_for(self.project, self.home)
        state.mkdir(parents=True)
        prior = {'owned': {}}
        plan = Plan(prior)
        plan.write(self.project / '.nda-harness/profile.json', b'{"partial":true}\n')
        registration = hook_plan(plan, self.project, state, prior)
        def journal(current):
            atomic(state / 'receipt.json', json_bytes({'transaction': {'prior': prior, 'git': registration, 'applied': current.applied}}))
        plan.apply(state, journal=journal)
        result = self.setup()
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(self.commit().returncode, 0)
        self.assertNotIn('transaction', json.loads((state / 'receipt.json').read_text()))

    def test_write_ahead_recovery_handles_write_that_never_happened(self):
        state = self.home / 'transaction'
        state.mkdir()
        existing = self.project / 'unrelated'
        existing.write_text('keep original')
        new = self.project / 'new'
        plan = Plan({})
        plan.write(existing, b'new content')
        plan.write(new, b'new file')
        def stop_before_write(current):
            raise OSError('interruption before atomic replace')
        with self.assertRaises(OSError):
            plan.apply(state, journal=stop_before_write)
        self.assertEqual(plan.rollback(), [])
        self.assertEqual(existing.read_text(), 'keep original')
        self.assertFalse(new.exists())

    def test_standards_reviewer_sits_beside_the_unchanged_spec_template(self):
        review = self.package / 'skills/requesting-code-review'
        skill = (review / 'SKILL.md').read_text()
        standards = (review / 'standards-reviewer.md').read_text()
        spec = (review / 'code-reviewer.md').read_text()
        vendor = self.package / 'vendor/superpowers/skills/requesting-code-review'
        vendor_skill = (vendor / 'SKILL.md').read_text()
        vendor_spec = (vendor / 'code-reviewer.md').read_text()
        self.assertIn('code-reviewer.md', skill)
        self.assertIn('standards-reviewer.md', skill)
        self.assertIn('## Standards', skill)
        self.assertEqual(spec, vendor_spec.replace('superpowers:', 'nda-harness:'))
        self.assertIn('The spec is a vision document', spec)
        self.assertNotIn('standards-reviewer.md', vendor_skill)
        self.assertIn('Mysterious Name', standards)
        self.assertIn('Copyright (c) 2026 Matt Pocock', standards)
        self.assertIn('judgement', standards.lower())
        self.assertIn('without invoking code-review or spawning agents', standards)
        self.assertNotIn('setup-matt-pocock-skills', standards)
        self.assertNotIn('Ready to merge', standards)


if __name__ == '__main__':
    unittest.main()
