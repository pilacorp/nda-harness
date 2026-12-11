"""Local specialist selection validation. No model, network, credentials, or cache."""
import json
from pathlib import Path
import re

from nda_harness.files import digest, json_bytes


STAGES = frozenset({'understand', 'specification', 'implementation', 'review'})
FACT_KEYS = frozenset({'stack', 'deliverables', 'constraints'})
SKILL_FIELDS = frozenset({'id', 'entrypoint', 'question', 'select_when', 'exclude_when', 'required_context', 'output'})
ID_PATTERN = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
MAX_INPUT = 32 * 1024


class SelectionError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def validate_task_input(data):
    if not isinstance(data, dict) or set(data) != {'schema_version', 'request', 'stage', 'project_facts'}:
        raise SelectionError('invalid_task_input')
    if data.get('schema_version') != 1 or data.get('stage') not in STAGES:
        raise SelectionError('invalid_task_input')
    if not isinstance(data.get('request'), str) or not data['request'].strip():
        raise SelectionError('invalid_task_input')
    facts = data.get('project_facts')
    if not isinstance(facts, dict) or set(facts) != FACT_KEYS:
        raise SelectionError('invalid_task_input')
    if any(not isinstance(values, list) or any(not isinstance(value, str) for value in values) for values in facts.values()):
        raise SelectionError('invalid_task_input')
    if len(json.dumps(data, ensure_ascii=False).encode()) > MAX_INPUT:
        raise SelectionError('invalid_task_input')
    return data


def _entrypoint(root, relative):
    if not isinstance(relative, str) or not relative or '\\' in relative:
        raise SelectionError('invalid_catalog')
    path = Path(relative)
    if path.is_absolute() or '..' in path.parts:
        raise SelectionError('invalid_catalog')
    current = Path(root)
    for part in path.parts:
        current = current / part
        if current.is_symlink():
            raise SelectionError('invalid_catalog')
    if not current.is_file():
        raise SelectionError('invalid_catalog')
    return path.as_posix()


def load_catalog(root):
    try:
        data = json.loads((Path(root) / 'catalog.json').read_text(encoding='utf-8'))
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SelectionError('invalid_catalog') from None
    if not isinstance(data, dict) or data.get('schema_version') != 2 or not isinstance(data.get('skills'), list):
        raise SelectionError('invalid_catalog')
    skills, seen = [], set()
    for item in data['skills']:
        if not isinstance(item, dict) or set(item) != SKILL_FIELDS or not ID_PATTERN.fullmatch(str(item.get('id', ''))) or item['id'] in seen:
            raise SelectionError('invalid_catalog')
        seen.add(item['id'])
        skill = dict(item)
        skill['entrypoint'] = _entrypoint(root, item['entrypoint'])
        if any(not isinstance(skill[key], str) or not skill[key].strip() for key in ('question', 'select_when', 'exclude_when', 'output')):
            raise SelectionError('invalid_catalog')
        if not isinstance(skill['required_context'], list) or any(not isinstance(value, str) or not value for value in skill['required_context']):
            raise SelectionError('invalid_catalog')
        skills.append(skill)
    skills.sort(key=lambda item: item['id'])
    return {'schema_version': 2, 'skills': skills}


def catalog_revision(catalog):
    return 'sha256:' + digest(json_bytes(catalog))


def selection_guidance(_client=None):
    return ('Before loading specialist bodies, read only skills/catalog.json metadata. '
            'Answer every catalog question from the agreed assignment with true or false; do not invent optional deliverables. '
            'Ask the user only when the assignment is genuinely ambiguous. '
            'Pass the unchanged task and complete Boolean choices to select-specialists, then use load-specialists. '
            'Zero selections are valid. Selection never authorizes implementation.')


def read_request(path, stream, *, choices=False):
    piped = not stream.isatty()
    if (path is not None) == piped:
        raise SelectionError('invalid_task_input')
    try:
        raw = Path(path).read_text(encoding='utf-8') if path else stream.read(MAX_INPUT + 1)
        data = json.loads(raw)
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SelectionError('invalid_task_input') from None
    if len(raw.encode()) > MAX_INPUT:
        raise SelectionError('invalid_task_input')
    if choices:
        if not isinstance(data, dict) or set(data) != {'task', 'choices'}:
            raise SelectionError('invalid_task_input')
        return validate_task_input(data['task']), data['choices']
    return validate_task_input(data)


def select_specialists(task, choices, catalog_root):
    validate_task_input(task)
    catalog = load_catalog(catalog_root)
    ids = [item['id'] for item in catalog['skills']]
    if not isinstance(choices, dict) or set(choices) != set(ids) or any(type(value) is not bool for value in choices.values()):
        raise SelectionError('invalid_selection')
    selected = [{'id': item['id'], 'entrypoint': item['entrypoint']}
                for item in catalog['skills'] if choices[item['id']]]
    return {'schema_version': 1, 'status': 'ready', 'source': 'local-agent',
            'catalog_revision': catalog_revision(catalog), 'selected': selected,
            'implementation_authorized': False}


def load_specialists(task, choices, catalog_root):
    report = select_specialists(task, choices, catalog_root)
    skills = []
    for item in report['selected']:
        path = Path(catalog_root) / item['entrypoint']
        skills.append({**item, 'body': path.read_text(encoding='utf-8')})
    return {**report, 'skills': skills}
