"""Local metadata-first specialist selection."""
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


if __name__ == '__main__':
    unittest.main()
