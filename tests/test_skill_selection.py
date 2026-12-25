"""Local metadata-first specialist selection and task skill lock."""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from nda_harness.skill_selection import SelectionError, load_catalog, load_specialists, select_specialists


TASK = {'schema_version': 1, 'request': 'Create an account settings interface.',
        'stage': 'implementation', 'project_facts': {'stack': ['React'], 'deliverables': ['UI'], 'constraints': []}}


class SelectionTests(unittest.TestCase):
    def test_catalog_and_zero_one_many_selection(self):
        catalog = load_catalog(ROOT / 'skills')
        ids = [item['id'] for item in catalog['skills']]
        self.assertEqual(ids, ['diagram-design', 'ui-ux-pro-max', 'vietnamese-official-wording', 'vietnamese-tech-writing'])
        none = select_specialists(TASK, {item: False for item in ids}, ROOT / 'skills')
        self.assertEqual(none['selected'], [])
        choices = {item: item in ('diagram-design', 'ui-ux-pro-max') for item in ids}
        selected = select_specialists(TASK, choices, ROOT / 'skills')
        self.assertEqual([item['id'] for item in selected['selected']], ['diagram-design', 'ui-ux-pro-max'])
        self.assertEqual(selected['source'], 'local-agent')
        self.assertFalse(selected['implementation_authorized'])

    def test_complete_boolean_choices_are_required(self):
        with self.assertRaises(SelectionError) as caught:
            select_specialists(TASK, {'diagram-design': True}, ROOT / 'skills')
        self.assertEqual(caught.exception.code, 'invalid_selection')

    def test_loader_returns_only_selected_bodies(self):
        ids = [item['id'] for item in load_catalog(ROOT / 'skills')['skills']]
        choices = {item: item == 'ui-ux-pro-max' for item in ids}
        loaded = load_specialists(TASK, choices, ROOT / 'skills')
        self.assertEqual([item['id'] for item in loaded['skills']], ['ui-ux-pro-max'])
        self.assertIn('UI/UX', loaded['skills'][0]['body'])

    def test_catalog_rejects_escaping_entrypoint(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'catalog.json').write_text(json.dumps({'schema_version': 2, 'skills': [{
                'id': 'bad', 'entrypoint': '../bad.md', 'question': 'Bad?', 'select_when': 'Bad',
                'exclude_when': 'No', 'required_context': ['x'], 'output': 'x'}]}))
            with self.assertRaises(SelectionError):
                load_catalog(root)


def _lock_api():
    from nda_harness.skill_lock import (
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock,
    )
    return SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock


def _write_skill(root, skill_id, body, extra=None):
    folder = Path(root) / skill_id
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'SKILL.md').write_text(body, encoding='utf-8')
    if extra:
        for name, content in extra.items():
            path = folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding='utf-8')
    return folder


def _entry(skill_id, folder, revision, *, source_type='local', revoked=False):
    digest = _lock_api()[2](folder)
    return {
        'id': skill_id,
        'source': str(folder),
        'sourceType': source_type,
        'revision': revision,
        'digest': digest,
        'path': str(folder),
        'revoked': revoked,
        'approved': True,
    }


class SkillLockTests(unittest.TestCase):
    def test_task_lock_wins_over_project_pin_and_latest_approved(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            locked = _write_skill(root, 'locked', '# locked v1\n', {'notes.md': 'keep\n'})
            pinned = _write_skill(root, 'pinned', '# pinned v2\n')
            latest = _write_skill(root, 'latest', '# latest v3\n')
            resolved = resolve_skill(
                'sdd-implementer',
                {'sdd-implementer': _entry('sdd-implementer', locked, 'rev-1')},
                {'sdd-implementer': _entry('sdd-implementer', pinned, 'rev-2')},
                {'sdd-implementer': [
                    _entry('sdd-implementer', latest, 'rev-3'),
                    _entry('sdd-implementer', pinned, 'rev-2'),
                ]},
            )
            self.assertEqual(resolved['revision'], 'rev-1')
            self.assertEqual(resolved['digest'], package_digest(locked))
            self.assertEqual(resolved['sourceType'], 'local')

    def test_new_approved_version_mid_task_keeps_lock(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first = _write_skill(root, 'v1', '# skill v1\n')
            second = _write_skill(root, 'v2', '# skill v2\n')
            lock = {'ui-ux-pro-max': _entry('ui-ux-pro-max', first, 'rev-1')}
            resolved = resolve_skill(
                'ui-ux-pro-max', lock, {},
                {'ui-ux-pro-max': [_entry('ui-ux-pro-max', second, 'rev-2')]},
            )
            self.assertEqual(resolved['revision'], 'rev-1')
            self.assertEqual(resolved['digest'], package_digest(first))

    def test_wrong_auxiliary_file_hash_is_rejected(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = _write_skill(root, 'skill', '# skill\n', {'extra.md': 'original\n'})
            entry = _entry('diagram-design', folder, 'rev-1')
            (folder / 'extra.md').write_text('tampered\n', encoding='utf-8')
            with self.assertRaises(SkillLockError) as caught:
                resolve_skill('diagram-design', {'diagram-design': entry}, {}, {})
            self.assertEqual(caught.exception.code, 'digest_mismatch')

    def test_revocation_is_checked_before_cache(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = _write_skill(root, 'skill', '# skill\n')
            entry = _entry('sdd-reviewer', folder, 'rev-1', revoked=True)
            cache = {'sdd-reviewer': {**entry, 'revoked': False, 'cached': True}}
            with self.assertRaises(SkillLockError) as caught:
                resolve_skill(
                    'sdd-reviewer',
                    {'sdd-reviewer': entry},
                    {},
                    {'sdd-reviewer': [entry], 'cache': cache, 'revoked': ['sdd-reviewer@rev-1']},
                )
            self.assertEqual(caught.exception.code, 'revoked')

    def test_offline_uses_matching_cache_and_blocks_when_missing(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = _write_skill(root, 'skill', '# skill\n', {'aux.txt': 'ok\n'})
            entry = _entry('sdd-implementer', folder, 'rev-1')
            cached = resolve_skill(
                'sdd-implementer',
                {'sdd-implementer': entry},
                {},
                {'offline': True, 'cache': {'sdd-implementer': entry}},
            )
            self.assertEqual(cached['revision'], 'rev-1')
            self.assertEqual(cached['digest'], package_digest(folder))
            with self.assertRaises(SkillLockError) as caught:
                resolve_skill(
                    'sdd-implementer',
                    {'sdd-implementer': {**entry, 'path': str(root / 'missing')}},
                    {},
                    {'offline': True, 'cache': {}},
                )
            self.assertEqual(caught.exception.code, 'offline_missing')

    def test_host_activates_required_skills_and_agent_selects_optional(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        required = activate_required('implementing')
        self.assertIn('sdd-implementer', required)
        self.assertNotIn('ui-ux-pro-max', required)
        review = activate_required('spec_review')
        self.assertIn('sdd-reviewer', review)

    def test_task_lock_is_written_atomically_and_original_skills_schema_is_untouched(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            original = root / 'skills-lock.json'
            original.write_text(json.dumps({
                'version': 2,
                'skills': {'demo': {'source': 'local', 'sourceType': 'local', 'computedHash': 'abc'}},
            }) + '\n', encoding='utf-8')
            before = original.read_bytes()
            folder = _write_skill(root, 'skill', '# skill\n', {'aux.md': 'x\n'})
            entry = _entry('sdd-implementer', folder, 'rev-1')
            task_dir = root / '.nda-harness' / 'tasks' / 't1'
            task_dir.mkdir(parents=True)
            written = write_task_lock(task_dir, {'sdd-implementer': entry})
            self.assertEqual(written['skills']['sdd-implementer']['revision'], 'rev-1')
            self.assertEqual(written['skills']['sdd-implementer']['digest'], package_digest(folder))
            self.assertEqual(written['skills']['sdd-implementer']['source'], str(folder))
            self.assertTrue((task_dir / 'skills-lock.json').is_file())
            self.assertEqual(original.read_bytes(), before)
            self.assertEqual(json.loads(original.read_text())['version'], 2)

    def test_baseline_skill_resources_are_packaged(self):
        SkillLockError, activate_required, package_digest, resolve_skill, write_task_lock = _lock_api()
        catalog = load_catalog(ROOT / 'skills')
        self.assertTrue(catalog['skills'])
        for skill_id in ('sdd-implementer', 'sdd-reviewer', 'sdd-spec-author', 'sdd-workflow'):
            skill_dir = ROOT / 'plugin' / 'skills' / skill_id
            self.assertTrue((skill_dir / 'SKILL.md').is_file(), skill_id)
            digest = package_digest(skill_dir)
            self.assertTrue(digest.startswith('sha256:'))
            self.assertEqual(len(digest), len('sha256:') + 64)
        runtime = ROOT / 'plugin' / 'dsh' / 'runtime' / 'nda_harness' / 'skill_lock.py'
        source = ROOT / 'scripts' / 'nda_harness' / 'skill_lock.py'
        self.assertTrue(source.is_file())
        self.assertTrue(runtime.is_file())
        self.assertEqual(runtime.read_bytes(), source.read_bytes())


if __name__ == '__main__':
    unittest.main()
