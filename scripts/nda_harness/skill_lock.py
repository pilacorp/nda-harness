"""Resolve and lock skill versions for one task.

Task lock wins over project pin and latest local skill. Revocation is checked
before cache. Production Skill Hub stays off. The original skills.sh lock schema
is not modified.
"""
import argparse
import json
from pathlib import Path
import sys

from nda_harness.files import atomic, digest, json_bytes


LOCAL_SOURCE_TYPES = frozenset({'local', 'path', 'file'})
SKIP_NAMES = frozenset({'metadata.json', '.git', '__pycache__', '__pypackages__'})
REQUIRED_BY_PHASE = {
    'intake': ('sdd-workflow',),
    'understand': ('sdd-workflow',),
    'spec_drafting': ('sdd-workflow', 'sdd-spec-author'),
    'specification': ('sdd-workflow', 'sdd-spec-author'),
    'spec_review': ('sdd-workflow', 'sdd-reviewer'),
    'planning': ('sdd-workflow', 'sdd-implementer'),
    'implementing': ('sdd-workflow', 'sdd-implementer'),
    'implementation': ('sdd-workflow', 'sdd-implementer'),
    'implementation_review': ('sdd-workflow', 'sdd-reviewer'),
    'review': ('sdd-workflow', 'sdd-reviewer'),
    'verifying': ('sdd-workflow', 'sdd-implementer'),
    'completed': ('sdd-workflow',),
}


class SkillLockError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def package_digest(skill_dir):
    root = Path(skill_dir)
    if not root.is_dir() or root.is_symlink():
        raise SkillLockError('invalid_local_source')
    files = []
    for path in sorted(root.rglob('*')):
        if any(part in SKIP_NAMES or part.startswith('.') for part in path.relative_to(root).parts):
            continue
        if path.is_symlink() or not path.is_file():
            continue
        files.append(path)
    hasher_parts = []
    for path in files:
        relative = path.relative_to(root).as_posix()
        content = path.read_bytes()
        if b'\x00' not in content:
            content = content.replace(b'\r\n', b'\n')
        hasher_parts.append(relative.encode('utf-8') + b'\0' + str(len(content)).encode('ascii') + b'\0' + content)
    return 'sha256:' + digest(b''.join(hasher_parts))


def activate_required(phase):
    return list(REQUIRED_BY_PHASE.get(str(phase or ''), ('sdd-workflow',)))


def _catalog_map(approved_catalog):
    catalog = approved_catalog if isinstance(approved_catalog, dict) else {}
    skills = {}
    for key, value in catalog.items():
        if key in {'offline', 'cache', 'revoked', 'hub', 'releases'}:
            continue
        if isinstance(value, list):
            skills[key] = [item for item in value if isinstance(item, dict)]
        elif isinstance(value, dict):
            skills[key] = [value]
    return catalog, skills


def _entry_key(skill_id, entry):
    revision = str((entry or {}).get('revision') or '')
    return f'{skill_id}@{revision}' if revision else skill_id


def _is_revoked(skill_id, entry, catalog):
    if not isinstance(entry, dict):
        return False
    if entry.get('revoked') is True:
        return True
    revoked = catalog.get('revoked') if isinstance(catalog, dict) else None
    if not isinstance(revoked, (list, tuple, set)):
        return False
    keys = {skill_id, _entry_key(skill_id, entry), str(entry.get('revision') or '')}
    return any(str(item) in keys for item in revoked)


def _artifact_path(entry):
    if not isinstance(entry, dict):
        return Path('')
    return Path(entry.get('path') or entry.get('restore') or entry.get('source') or '')


def _is_approved(entry):
    if not isinstance(entry, dict):
        return False
    if entry.get('approved') is False:
        return False
    status = str(entry.get('status') or '').lower()
    if status in {'discovered', 'pending', 'unapproved', 'revoked', 'rejected'}:
        return False
    if _is_hub(entry):
        return False
    if status:
        return status == 'approved'
    return entry.get('approved', True) is True


def _remote_ref(value):
    text = str(value or '').strip().lower()
    return text.startswith((
        'viking:', 'http://', 'https://', 'file://', 'ssh://', 'git://', 'git@',
    ))


def _is_local_core(entry):
    if not isinstance(entry, dict):
        return False
    source_type = str(entry.get('sourceType') or entry.get('source_type') or '').lower()
    if source_type not in LOCAL_SOURCE_TYPES:
        return False
    return not any(_remote_ref(entry.get(key)) for key in ('source', 'uri', 'restore', 'path'))


def _is_hub(entry):
    if not isinstance(entry, dict):
        return False
    source_type = str(entry.get('sourceType') or entry.get('source_type') or '').lower()
    if source_type in {'hub', 'remote', 'viking'}:
        return True
    return any(_remote_ref(entry.get(key)) for key in ('source', 'uri', 'restore', 'path'))


def _has_local_artifact(entry):
    path = _artifact_path(entry)
    return path.is_dir() and (path / 'SKILL.md').is_file() and not path.is_symlink()


def _is_local(entry):
    if not isinstance(entry, dict):
        return False
    if _is_hub(entry):
        return False
    source_type = str(entry.get('sourceType') or entry.get('source_type') or '').lower()
    source = str(entry.get('source') or entry.get('path') or '')
    if source_type and source_type not in LOCAL_SOURCE_TYPES:
        return False
    if _remote_ref(source):
        return False
    return _has_local_artifact(entry)


def _locked_entry(skill_id, mapping):
    if not isinstance(mapping, dict):
        return None
    entry = mapping.get(skill_id)
    if isinstance(entry, dict) and 'skills' in mapping and skill_id not in mapping:
        entry = mapping.get('skills', {}).get(skill_id)
    if isinstance(mapping.get('skills'), dict) and skill_id in mapping['skills']:
        nested = mapping['skills'][skill_id]
        if isinstance(nested, dict):
            entry = nested
    return entry if isinstance(entry, dict) else None


def _latest_approved(entries):
    approved = [item for item in entries if _is_approved(item) and not item.get('revoked')]
    return approved[-1] if approved else None


def _verify(skill_id, entry, catalog, *, offline=False):
    if _is_revoked(skill_id, entry, catalog):
        raise SkillLockError('revoked')
    cache = catalog.get('cache') if isinstance(catalog.get('cache'), dict) else {}
    cached = cache.get(skill_id) if isinstance(cache, dict) else None
    candidate = entry
    path = _artifact_path(candidate)
    missing = not path.is_dir()
    if offline and missing:
        if isinstance(cached, dict) and not _is_revoked(skill_id, cached, catalog):
            candidate = cached
            path = _artifact_path(candidate)
            missing = not path.is_dir()
        if missing:
            raise SkillLockError('offline_missing')
    if candidate and not _is_approved(candidate):
        raise SkillLockError('unapproved')
    if not _is_local(candidate):
        if offline and missing:
            raise SkillLockError('offline_missing')
        raise SkillLockError('local_source_required')
    actual = package_digest(path)
    expected = str(candidate.get('digest') or '')
    if expected and expected != actual:
        raise SkillLockError('digest_mismatch')
    source_type = 'local'
    return {
        'id': skill_id,
        'source': str(candidate.get('source') or candidate.get('uri') or path),
        'sourceType': source_type,
        'revision': str(candidate.get('revision') or actual),
        'digest': actual,
        'path': str(path),
        'approved': True,
        'cached': bool(candidate.get('cached') or (offline and missing is False and candidate is cached)),
    }


def resolve_skill(skill_id, task_lock, project_pins, approved_catalog):
    if not isinstance(skill_id, str) or not skill_id:
        raise SkillLockError('invalid_skill_id')
    catalog, skills = _catalog_map(approved_catalog)
    offline = bool(catalog.get('offline'))
    locked = _locked_entry(skill_id, task_lock)
    pinned = _locked_entry(skill_id, project_pins)
    latest = _latest_approved(skills.get(skill_id) or [])

    chosen = locked or pinned or latest
    if chosen is None and offline:
        cache = catalog.get('cache') if isinstance(catalog.get('cache'), dict) else {}
        chosen = cache.get(skill_id) if isinstance(cache, dict) else None
    if chosen is None:
        discovered = skills.get(skill_id) or []
        if discovered and not any(_is_approved(item) for item in discovered):
            raise SkillLockError('unapproved')
        raise SkillLockError('skill_not_found')

    # Revocation is authoritative and is checked before any cache fallback.
    if _is_revoked(skill_id, chosen, catalog):
        raise SkillLockError('revoked')
    if locked and _is_revoked(skill_id, locked, catalog):
        raise SkillLockError('revoked')
    if chosen and not _is_approved(chosen) and not locked:
        raise SkillLockError('unapproved')

    try:
        return _verify(skill_id, chosen, catalog, offline=offline)
    except SkillLockError as error:
        if error.code in {'revoked', 'unapproved'}:
            raise
        if locked:
            raise
        if offline:
            cache = catalog.get('cache') if isinstance(catalog.get('cache'), dict) else {}
            cached = cache.get(skill_id) if isinstance(cache, dict) else None
            if isinstance(cached, dict):
                if _is_revoked(skill_id, cached, catalog):
                    raise SkillLockError('revoked')
                return _verify(skill_id, cached, catalog, offline=True)
            raise SkillLockError('offline_missing') from error
        raise


def write_task_lock(task_dir, skills):
    directory = Path(task_dir).resolve()
    payload = {'schema_version': 1, 'skills': {}}
    for skill_id, entry in sorted((skills or {}).items()):
        payload['skills'][skill_id] = {
            'source': entry.get('source') or entry.get('path'),
            'sourceType': entry.get('sourceType') or 'local',
            'revision': entry.get('revision'),
            'digest': entry.get('digest'),
            'path': entry.get('path') or entry.get('restore') or entry.get('source'),
            'approved': entry.get('approved', True) is True,
        }
    atomic(directory / 'skills-lock.json', json_bytes(payload), mode=0o644)
    return payload


def _read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None


def load_nda_lock(path):
    data = _read_json(path)
    if isinstance(data, dict) and isinstance(data.get('skills'), dict):
        return data
    return {'schema_version': 1, 'skills': {}}






def discover_local(skill_id, roots):
    for root in roots or []:
        folder = Path(root) / skill_id
        if folder.is_dir() and not folder.is_symlink() and (folder / 'SKILL.md').is_file():
            digest_value = package_digest(folder)
            return {
                'id': skill_id,
                'source': str(folder.resolve()),
                'sourceType': 'local',
                'revision': digest_value,
                'digest': digest_value,
                'path': str(folder.resolve()),
                'approved': True,
            }
    return None


def activate_task_skills(project, task_id, phase, optional=None, skill_roots=None,
                         revoked=None, cache=None, offline=False):
    project = Path(project).resolve()
    task_dir = project / '.nda-harness' / 'tasks' / task_id
    task_lock = load_nda_lock(task_dir / 'skills-lock.json').get('skills') or {}
    project_pins = load_nda_lock(project / '.nda-harness' / 'skills-lock.json').get('skills') or {}
    catalog = {
        'offline': bool(offline),
        'cache': cache or {},
        'revoked': list(revoked or []),
    }
    locked = dict(task_lock)
    wanted = list(activate_required(phase))
    for skill_id in optional or []:
        if skill_id and skill_id not in wanted:
            wanted.append(skill_id)
    resolved = {}
    for skill_id in wanted:
        discovered = discover_local(skill_id, skill_roots)
        if discovered:
            catalog[skill_id] = [discovered]
        elif skill_id not in locked and skill_id not in project_pins:
            raise SkillLockError('skill_not_found')
        entry = resolve_skill(skill_id, locked, project_pins, catalog)
        resolved[skill_id] = entry
        locked[skill_id] = entry
    written = write_task_lock(task_dir, locked)
    return {'status': 'ok', 'phase': phase, 'skills': written['skills'], 'activated': resolved}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('activate', 'resolve'))
    parser.add_argument('--project', required=True)
    parser.add_argument('--task-id', default='')
    parser.add_argument('--phase', default='')
    parser.add_argument('--skill-id', default='')
    parser.add_argument('--optional', action='append', default=[])
    parser.add_argument('--skills-root', action='append', default=[])
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args(argv)
    try:
        if args.operation == 'activate':
            output = activate_task_skills(
                args.project, args.task_id, args.phase,
                optional=args.optional, skill_roots=args.skills_root, offline=args.offline,
            )
        else:
            project = Path(args.project).resolve()
            task_lock = load_nda_lock(project / '.nda-harness' / 'tasks' / args.task_id / 'skills-lock.json').get('skills') or {}
            pins = load_nda_lock(project / '.nda-harness' / 'skills-lock.json').get('skills') or {}
            discovered = discover_local(args.skill_id, args.skills_root)
            catalog = {args.skill_id: [discovered]} if discovered else {}
            output = resolve_skill(args.skill_id, task_lock, pins, catalog)
            output = {'status': 'ok', **output}
    except SkillLockError as error:
        print(json.dumps({'status': 'blocked', 'reason': error.code}, ensure_ascii=False))
        return 1
    print(json.dumps(output, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
