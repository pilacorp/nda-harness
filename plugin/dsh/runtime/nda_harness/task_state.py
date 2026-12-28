"""Durable, local SDD task state shared by every client integration."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nda_harness import workflow
from nda_harness.files import atomic, digest, json_bytes, read
from nda_harness.project import root_for
from nda_harness.patch_integration import capture_baseline
from nda_harness.task_policy import (
    capture_task_snapshot, classify, load_policy, load_task_snapshot,
    measure_scope, persist_task_snapshot,
)

TASK_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,79}')
MAX_TEXT = 300_000
STAGES = ('intake', 'spec_drafting', 'spec_review', 'planning', 'implementing',
          'implementation_review', 'verifying', 'completed', 'blocked')
READABLE_SCHEMAS = {1, 2}
CURRENT_SCHEMA = 2
FULL_SDD = 'L2'
READ_ONLY_ACTIONS = {'status', 'check'}
MUTATING_ACTIONS = {
    'submit_spec', 'review_spec', 'submit_plan', 'submit_implementation',
    'review_implementation', 'record_verification', 'complete', 'resume',
    'recheck', 'submit_mini_spec', 'self_review', 'escalate',
    'record_assignment', 'reconcile_assignment', 'reopen_review',
}
L1_ACTIONS = {'submit_mini_spec', 'self_review'}
ROLE_ALIASES = {
    'developer': 'implementer',
    'code-reviewer': 'reviewer',
    'implementation-reviewer': 'reviewer',
    'spec-reviewer': 'reviewer',
}
READONLY_PRESETS = {'explorer', 'architect', 'researcher'}
ASSIGNMENT_RECORD_KEYS = (
    'assignmentId', 'taskId', 'attempt', 'revision', 'sessionId', 'role', 'preset',
    'status', 'childId', 'runId', 'dependencies', 'testSummary', 'artifacts',
    'retry', 'cancelled',
)


def _result(state, status='ok', reason=None, extra=None):
    out = {'status': status, 'task_id': state.get('task_id'),
           'workflow_mode': state.get('workflow_mode'), 'stage': state.get('stage'),
           'revision': state.get('revision', 0)}
    if reason:
        out['reason'] = reason
        out['diagnostic'] = reason
    if state.get('blocker_reason'):
        out['blocker_reason'] = state['blocker_reason']
    if state.get('pending_governance'):
        out['pending_governance'] = state['pending_governance']
    out['implementation_authorized'] = bool(
        status == 'ok' and state.get('stage') in ('implementing', 'implementation_review',
                                                  'verifying', 'completed')
        and state.get('workflow_mode') in ('strict', 'autonomous')
        and state.get('write_open', True) is not False
    )
    if extra:
        out.update(extra)
    return out


def _blocked(state, reason, extra=None):
    return _result(state, 'blocked', reason, extra)


def _validate_task_id(task_id):
    if not isinstance(task_id, str) or not TASK_ID.fullmatch(task_id):
        raise ValueError('invalid_task_id')
    return task_id


def task_dir(project, task_id):
    _validate_task_id(task_id)
    return Path(project).resolve() / '.nda-harness' / 'tasks' / task_id


def _l1_enabled(project):
    try:
        return load_policy(project).get('l1_enabled') is True
    except Exception:
        return False


def _normalize_level(value, project=None):
    """Production L1 stays disabled. Experimental policy may keep a stored L1."""
    if value == 'L0':
        return 'L0'
    if value == 'L1' and project is not None and _l1_enabled(project):
        return 'L1'
    return FULL_SDD


def _level_reasons(state, project=None):
    reasons = []
    stored = state.get('level')
    normalized = _normalize_level(stored, project)
    if stored in (None, '') or stored != normalized:
        reasons.append('full_sdd')
    if stored == 'L1' and normalized != 'L1':
        reasons.append('l1_disabled')
    if state.get('escalate_reason'):
        reasons.append(state['escalate_reason'])
    return reasons


def _assignments(state):
    items = []
    if state.get('orchestrator'):
        items.append({'role': 'orchestrator', 'actor': state['orchestrator']})
    if state.get('spec_author'):
        items.append({'role': 'spec-author', 'actor': state['spec_author']})
    if state.get('implementer'):
        items.append({'role': 'implementer', 'actor': state['implementer']})
    for actor in state.get('spec_reviewers') or []:
        items.append({'role': 'spec-reviewer', 'actor': actor})
    for actor in state.get('implementation_reviewers') or []:
        items.append({'role': 'implementation-reviewer', 'actor': actor})
    return items


def _blockers(state):
    reason = state.get('blocker_reason')
    return [reason] if isinstance(reason, str) and reason else []


def _state_bytes(state):
    return (json.dumps(state, separators=(',', ':'), sort_keys=True) + '\n').encode('utf-8')


def _parse_state(raw):
    try:
        state = json.loads(raw)
    except (TypeError, ValueError):
        raise ValueError('task_state_invalid') from None
    if not isinstance(state, dict) or state.get('schema_version') not in READABLE_SCHEMAS:
        raise ValueError('task_state_invalid')
    return state


def _backup_paths(directory, kind='v1'):
    if kind != 'v1':
        raise ValueError('live_backup_removed')
    return directory / 'state.v1.bak', directory / 'state.v1.bak.sha256'


def _write_backup(directory, raw, kind='v1'):
    backup, digest_path = _backup_paths(directory, kind)
    if backup.exists():
        return
    atomic(backup, raw)
    atomic(digest_path, (digest(raw) + '\n').encode('utf-8'))


def _read_backup(directory, kind='v1'):
    backup, digest_path = _backup_paths(directory, kind)
    raw = read(backup)
    recorded = read(digest_path)
    if raw is None or recorded is None:
        return None, 'backup_missing'
    expected = recorded.decode('utf-8').strip()
    if digest(raw) != expected:
        return None, 'backup_digest_mismatch'
    return raw, None


def restore(project, task_id):
    """Restore durable task state under the per-task lock.

    Recovery contract: restore is not a revision-bumping mutation. If
    ``state.json`` is readable, it wins and derived files are refreshed from
    that durable record. Live ``state.json.bak`` copies are not written or
    read. Schema-1 ``state.v1.bak`` may recover a missing or invalid record
    after a digest check. Otherwise restore fails closed.
    """
    project = root_for(project)
    try:
        _validate_task_id(task_id)
    except ValueError as error:
        return {'status': 'blocked', 'reason': str(error), 'task_id': task_id}
    try:
        with _task_lock(project, task_id):
            return _restore_locked(project, task_id)
    except ValueError as error:
        return {'status': 'blocked', 'reason': str(error), 'task_id': task_id}


def _restore_locked(project, task_id):
    """Recover or refresh sidecars. Caller must hold the per-task lock."""
    directory = task_dir(project, task_id)
    current_raw = read(directory / 'state.json')
    if current_raw is not None:
        try:
            current = _parse_state(current_raw)
        except ValueError:
            current = None
        if current is not None:
            _write_sidecars(project, current)
            return _result(current)
    raw, error = _read_backup(directory, 'v1')
    if error:
        return {'status': 'blocked', 'reason': error, 'task_id': task_id}
    try:
        state = _parse_state(raw)
    except ValueError:
        return {'status': 'blocked', 'reason': 'task_state_invalid', 'task_id': task_id}
    atomic(directory / 'state.json', raw)
    _write_sidecars(project, state)
    return _result(state)


def _write_sidecars(project, state):
    directory = task_dir(project, state['task_id'])
    level = _normalize_level(state.get('level'), project)
    payloads = {
        'revision.json': {'revision': int(state.get('revision', 0))},
        'policy.json': {'policy_digest': state.get('policy_digest')},
        'level.json': {'level': level, 'reasons': _level_reasons(state, project)},
        'scope.json': {
            'task_type': state.get('task_type', 'feature'),
            'issue_url': state.get('issue_url', ''),
            'spec_path': state.get('spec_path', ''),
        },
        'evidence.json': {
            'spec_digest': state.get('spec_digest'),
            'spec_reviewed_digest': state.get('spec_reviewed_digest'),
            'plan_digest': state.get('plan_digest'),
            'implementation_digest': state.get('implementation_digest'),
            'verification_digest': state.get('verification_digest'),
        },
        'assignment.json': {'assignments': _assignments(state)},
        'assignment-runs.json': {'records': list(state.get('assignment_records') or [])},
    }
    for name, payload in payloads.items():
        atomic(directory / name, _state_bytes(payload))


@contextmanager
def _task_lock(project, task_id):
    _validate_task_id(task_id)
    lock_dir = Path(project).resolve() / '.nda-harness' / 'locks'
    lock_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = lock_dir / (task_id + '.lock')
    with lock_path.open('a') as lock:
        os.chmod(lock_path, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def _load(project, task_id, *, restore_on_error=False):
    path = task_dir(project, task_id) / 'state.json'
    raw = read(path)
    if raw is None:
        raise ValueError('task_not_found')
    try:
        return _parse_state(raw)
    except ValueError:
        if not restore_on_error:
            raise
        recovered = _restore_locked(project, task_id)
        if recovered.get('status') != 'ok':
            raise ValueError(recovered.get('reason', 'task_state_invalid'))
        raw = read(path)
        if raw is None:
            raise ValueError('task_not_found')
        return _parse_state(raw)


def _save(project, state, *, previous_raw=None):
    directory = task_dir(project, state['task_id'])
    directory.mkdir(parents=True, exist_ok=True)
    raw_before = previous_raw if previous_raw is not None else read(directory / 'state.json')
    if raw_before:
        try:
            previous = _parse_state(raw_before)
        except ValueError:
            previous = None
        if previous is not None and previous.get('schema_version') == 1:
            _write_backup(directory, raw_before, 'v1')
    state['schema_version'] = CURRENT_SCHEMA
    state['level'] = _normalize_level(state.get('level'), project)
    state['updated_at'] = int(time.time())
    state['revision'] = int(state.get('revision', 0)) + 1
    payload = _state_bytes(state)
    atomic(directory / 'state.json', payload)
    _write_sidecars(project, state)


def task_view(project, task_id):
    """Panel snapshot: revision, level, reasons, stage, assignments, blockers.

    Crash recovery writes only while holding the per-task lock, so a panel
    read cannot clobber a writer that already owns the lock.
    """
    project = root_for(project)
    try:
        _validate_task_id(task_id)
        with _task_lock(project, task_id):
            state = _load(project, task_id, restore_on_error=True)
    except ValueError as error:
        return {
            'revision': 0, 'level': FULL_SDD, 'reasons': [str(error)],
            'stage': '', 'assignments': [], 'blockers': [str(error)],
        }
    return {
        'revision': int(state.get('revision', 0)),
        'level': _normalize_level(state.get('level'), project),
        'reasons': _level_reasons(state, project),
        'stage': state.get('stage') or '',
        'assignments': _assignments(state),
        'blockers': _blockers(state),
    }


def _write_artifact(project, task_id, name, text):
    path = task_dir(project, task_id) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic(path, text.encode('utf-8'))
    return digest(text.encode('utf-8'))


def _file_digest(project, task_id, name):
    raw = read(task_dir(project, task_id) / name)
    return digest(raw) if raw is not None else None


def _text(value, field, limit=MAX_TEXT, required=True):
    if value is None and not required:
        return ''
    if not isinstance(value, str) or not value.strip() or len(value.encode('utf-8')) > limit:
        raise ValueError('invalid_' + field)
    return value


def _git(project, *args):
    return subprocess.run(['git', '-C', str(project), *args], capture_output=True, timeout=30)


def snapshot(project):
    """Hash implementation changes, excluding private task artifacts."""
    project = Path(project)
    h = hashlib.sha256()
    for args in (('diff', '--binary', 'HEAD', '--'), ('diff', '--cached', '--binary', '--')):
        run = _git(project, *args)
        if run.returncode not in (0, 1):
            raise ValueError('repository_snapshot_unavailable')
        h.update(b'\0' + b' '.join(a.encode() for a in args) + b'\0' + run.stdout)
    untracked = _git(project, 'ls-files', '--others', '--exclude-standard', '-z')
    if untracked.returncode:
        raise ValueError('repository_snapshot_unavailable')
    for raw in sorted(item for item in untracked.stdout.split(b'\0') if item):
        name = raw.decode('utf-8', 'surrogateescape').replace('\\', '/')
        if name == '.nda-harness/tasks' or name.startswith('.nda-harness/tasks/'):
            continue
        h.update(b'\0U\0' + raw + b'\0')
        path = project / name
        if path.is_file() and not path.is_symlink():
            h.update(path.read_bytes())
    return h.hexdigest()


def _baseline_check(project, state):
    resolved = workflow.resolve(project)
    if resolved.get('status') == 'blocked':
        return _blocked(state, resolved.get('diagnostic', 'baseline_unavailable'))
    if resolved.get('workflow_mode') != state.get('workflow_mode'):
        return _blocked(state, 'policy_mismatch')
    if resolved.get('policy_digest') != state.get('policy_digest'):
        return _blocked(state, 'policy_mismatch')
    if resolved.get('target_branch') != state.get('target_branch'):
        return _blocked(state, 'target_branch_mismatch')
    if resolved.get('target_revision') != state.get('target_revision'):
        state['target_revision'] = resolved['target_revision']
        state['target_ref'] = resolved.get('target_ref', state.get('target_ref'))
    return None


def _strict_verify(state, project, **kwargs):
    task_type = state.get('task_type', 'feature')
    return workflow.verify(workflow.github, project, state.get('issue_url', ''), state.get('spec_path', ''),
                           pr_number=kwargs.pop('pr_number', state.get('pr_number')),
                           task_type=task_type, **kwargs)


def _pending_governance(state, project):
    if state.get('workflow_mode') != 'strict' or not state.get('pending_governance'):
        return None
    before_merge = state.get('pending_governance') == 'complete'
    report = _strict_verify(state, project, before_merge=before_merge)
    if report.get('status') == 'verified':
        state['pending_governance'] = None
        state['blocker_reason'] = None
        if state.get('stage') == 'blocked':
            state['stage'] = 'planning' if state.get('blocked_stage') == 'spec_review' else 'verifying'
        state.pop('blocked_stage', None)
        return None
    return report.get('diagnostic', 'governance_blocked')


def _normalize_role(role):
    if not isinstance(role, str) or not role:
        return role
    if role in READONLY_PRESETS:
        return role
    return ROLE_ALIASES.get(role, role)


def _assignment_records(state):
    records = state.get('assignment_records')
    return list(records) if isinstance(records, list) else []


def _find_assignment(records, assignment_id, attempt):
    for index, record in enumerate(records):
        if record.get('assignmentId') == assignment_id and int(record.get('attempt') or 0) == int(attempt or 0):
            return index, record
    return None, None


def _clean_assignment(raw, task_id):
    if not isinstance(raw, dict):
        raise ValueError('invalid_assignment')
    assignment_id = raw.get('assignmentId') or raw.get('assignment_id')
    if not isinstance(assignment_id, str) or not assignment_id:
        raise ValueError('invalid_assignment')
    role = _normalize_role(raw.get('role') or raw.get('preset') or '')
    record = {
        'assignmentId': assignment_id,
        'taskId': raw.get('taskId') or task_id,
        'attempt': int(raw.get('attempt') or 1),
        'status': str(raw.get('status') or 'pending'),
        'role': role,
        'preset': raw.get('preset') or raw.get('role') or '',
        'retry': int(raw.get('retry') or 0),
        'cancelled': bool(raw.get('cancelled')),
        'dependencies': list(raw.get('dependencies') or []),
        'artifacts': list(raw.get('artifacts') or []),
    }
    for key in ('revision', 'sessionId', 'childId', 'runId', 'testSummary'):
        if raw.get(key) not in (None, ''):
            record[key] = raw[key]
    if record['status'] == 'cancelled':
        record['cancelled'] = True
    return record


def _check_role(state, actor, role, *, allow_repeat=False):
    if not isinstance(actor, str) or not actor or len(actor) > 200:
        return 'actor_required'
    if not isinstance(role, str) or not role:
        return 'role_required'
    role = _normalize_role(role)
    if role in READONLY_PRESETS:
        return 'role_not_allowed'
    if actor == state.get('orchestrator'):
        return 'specialist_required'
    used = [state.get('spec_author'), state.get('implementer'),
            *state.get('spec_reviewers', []), *state.get('implementation_reviewers', [])]
    if role == 'spec-author':
        existing = state.get('spec_author')
        if existing and existing != actor:
            return 'spec_author_changed'
        if actor in used and actor != existing:
            return 'role_separation_required'
    elif role == 'implementer':
        existing = state.get('implementer')
        if existing and existing != actor:
            return 'implementer_changed'
        if actor in used and actor != existing:
            return 'role_separation_required'
    elif role == 'reviewer':
        if actor in used or actor in state.get('reviewers_used', []):
            return 'fresh_reviewer_required'
    else:
        return 'role_not_allowed'
    return None


def _record_reviewer(state, actor):
    state.setdefault('reviewers_used', []).append(actor)


def _task_snapshot(project, task_id):
    snapshot = load_task_snapshot(task_dir(project, task_id))
    if snapshot is None:
        snapshot = capture_task_snapshot(project)
        if snapshot is not None:
            persist_task_snapshot(task_dir(project, task_id), snapshot)
    return snapshot


def _scope_files(snapshot):
    files = (snapshot or {}).get('files') if isinstance(snapshot, dict) else None
    if not isinstance(files, dict):
        return []
    names = []
    for name in files:
        path = str(name).replace('\\', '/')
        if not path or path == '.nda-harness' or path.startswith('.nda-harness/'):
            continue
        names.append(path)
    return sorted(set(names))


def _open_write(project, task_id, state):
    snapshot = _task_snapshot(project, task_id)
    observed = measure_scope(project, snapshot)
    scope_files = _scope_files(snapshot)
    state['write_scope_known'] = observed.get('complete') is True and bool(scope_files)
    state['scope_files'] = scope_files
    state['write_open'] = state['write_scope_known'] is True
    capture_baseline(project, scope=scope_files, agent_id=state.get('implementer') or '')
    return snapshot


def _close_write(state):
    state['write_open'] = False


def _saved_diff(project):
    chunks = []
    for args in (('diff', '--binary', 'HEAD', '--'), ('diff', '--cached', '--binary', '--')):
        run = _git(project, *args)
        if run.returncode in (0, 1):
            chunks.append(run.stdout.decode('utf-8', 'surrogateescape'))
    untracked = _git(project, 'ls-files', '--others', '--exclude-standard', '-z')
    if untracked.returncode == 0:
        for raw in untracked.stdout.split(b'\0'):
            if not raw:
                continue
            name = raw.decode('utf-8', 'surrogateescape').replace('\\', '/')
            if name == '.nda-harness/tasks' or name.startswith('.nda-harness/tasks/'):
                continue
            path = Path(project) / name
            chunks.append('untracked ' + name + '\n')
            if path.is_file() and not path.is_symlink():
                try:
                    chunks.append(path.read_text(encoding='utf-8'))
                except (OSError, UnicodeDecodeError):
                    chunks.append('')
    return ''.join(chunks)


def _main_actor(state, actor):
    if not isinstance(actor, str) or not actor or len(actor) > 200:
        return 'actor_required'
    if actor != state.get('orchestrator'):
        return 'orchestrator_required'
    return None


def _l1_ready(state):
    return _normalize_level(state.get('level')) == 'L1' or state.get('level') == 'L1'


def _validate_evidence(evidence):
    if not isinstance(evidence, dict):
        return False
    criteria = evidence.get('criteria')
    if not isinstance(criteria, list) or not criteria:
        return False
    ids = set()
    for item in criteria:
        if not isinstance(item, dict):
            return False
        cid = item.get('id')
        if (not isinstance(cid, str) or not cid.strip() or cid in ids
                or item.get('status') != 'passed'
                or not isinstance(item.get('evidence'), str) or not item['evidence'].strip()):
            return False
        ids.add(cid)
    tests = evidence.get('tests', [])
    if not isinstance(tests, list):
        return False
    for test in tests:
        if (not isinstance(test, dict) or test.get('status') != 'passed'
                or not isinstance(test.get('name'), str) or not test['name'].strip()):
            return False
    return True


def _verification_markdown(evidence, snapshot_value):
    lines = ['# Verification', '', 'Implementation snapshot: `' + snapshot_value + '`', '',
             '## Acceptance criteria']
    for item in evidence['criteria']:
        lines.append(f"- **{item['id']}** — passed: {item['evidence']}")
    lines += ['', '## Tests']
    for test in evidence.get('tests', []):
        lines.append(f"- {test['name']} — passed: {test.get('evidence', '')}")
    if evidence.get('commands'):
        lines += ['', '## Commands'] + [f'- `{cmd}`' for cmd in evidence['commands']]
    return '\n'.join(lines) + '\n'


def _inspect(project, state, current_snapshot, *, persist):
    if state.get('stage') == 'completed':
        if current_snapshot != state.get('verification_digest'):
            return _blocked(state, 'completed_changed')
        if persist:
            _save(project, state)
        return _result(state)
    if state.get('stage') in ('implementation_review', 'verifying'):
        if current_snapshot != state.get('implementation_digest'):
            if persist:
                state['stage'] = 'implementing'
                state['implementation_digest'] = None
                state['implementation_reviewed_digest'] = None
                state['verification_ready'] = False
                state['blocker_reason'] = 'implementation_changed'
                _save(project, state)
            return _blocked(state, 'implementation_changed')
    if persist:
        reason = _pending_governance(state, project)
    elif state.get('workflow_mode') == 'strict' and state.get('pending_governance'):
        reason = state.get('blocker_reason') or 'governance_blocked'
    else:
        reason = None
    if reason:
        if persist:
            state['blocker_reason'] = reason
            state['stage'] = 'blocked'
            _save(project, state)
        return _blocked(state, reason)
    if persist:
        _save(project, state)
    return _result(state)


def advance(project, task_id, request):
    project = root_for(project)
    if not isinstance(request, dict):
        return {'status': 'blocked', 'reason': 'invalid_request'}
    action = request.get('action')
    actor = request.get('actor') or ''
    role = request.get('role') or ''
    if action == 'init':
        if not TASK_ID.fullmatch(task_id):
            return {'status': 'blocked', 'reason': 'invalid_task_id'}
        resolved = workflow.resolve(project)
        if resolved.get('status') == 'blocked':
            return {**resolved, 'task_id': task_id, 'reason': resolved.get('diagnostic', 'baseline_unavailable')}
        if not isinstance(actor, str) or not actor or len(actor) > 200:
            return {'status': 'blocked', 'reason': 'actor_required', 'task_id': task_id}
        try:
            intent = _text(request.get('intent'), 'intent', 100_000)
            task_type = request.get('task_type', 'feature')
            if task_type not in ('feature', 'bugfix'):
                raise ValueError('invalid_task_type')
            if not isinstance(request.get('issue_url', ''), str) or not isinstance(request.get('spec_path', ''), str):
                raise ValueError('invalid_issue_or_spec')
            pr_number = request.get('pr_number')
            if pr_number is not None and (type(pr_number) is not int or pr_number < 1):
                raise ValueError('invalid_pr_number')
            state = {
                'schema_version': CURRENT_SCHEMA, 'task_id': task_id, 'revision': 0,
                'created_at': int(time.time()), 'updated_at': int(time.time()),
                'workflow_mode': resolved['workflow_mode'],
                'target_branch': resolved['target_branch'],
                'target_ref': resolved.get('target_ref'),
                'target_revision': resolved['target_revision'],
                'policy_digest': resolved['policy_digest'],
                'level': FULL_SDD, 'stage': 'spec_drafting', 'task_type': task_type,
                'intent_title': next((line.strip().lstrip('#').strip() for line in intent.splitlines()
                                      if line.strip()), task_id)[:160],
                'issue_url': request.get('issue_url', ''),
                'spec_path': request.get('spec_path', ''),
                'pr_number': pr_number, 'orchestrator': actor,
                'spec_reviewers': [], 'implementation_reviewers': [], 'reviewers_used': [],
                'attempts': {'spec': 0, 'implementation': 0},
                'write_open': False, 'write_scope_known': False,
            }
            snapshot = capture_task_snapshot(project)
            if snapshot is None:
                return {'status': 'blocked', 'reason': 'snapshot_unavailable', 'task_id': task_id}
            observed = measure_scope(project, snapshot)
            policy = load_policy(project)
            classified = classify({
                'goal': intent, 'clear_goal': True, 'locally_verifiable': True,
                'risk_flags': [], 'proposed_level': 'L1', 'module_count': 1,
            }, observed, policy)
            if policy.get('l1_enabled') is True and classified.get('level') == 'L1':
                state['level'] = 'L1'
                state['stage'] = 'spec_drafting'
            with _task_lock(project, task_id):
                directory = task_dir(project, task_id)
                if (directory / 'state.json').exists():
                    return {'status': 'blocked', 'reason': 'task_exists', 'task_id': task_id}
                directory.mkdir(parents=True, exist_ok=False, mode=0o700)
                persist_task_snapshot(directory, snapshot)
                state['task_snapshot'] = 'snapshot.json'
                _write_artifact(project, task_id, 'intent.md', intent + '\n')
                _save(project, state)
            return _result(state)
        except Exception as error:
            reason = str(error) if str(error) in ('invalid_intent', 'invalid_task_type',
                                                   'invalid_issue_or_spec', 'invalid_pr_number') else 'invalid_request'
            return {'status': 'blocked', 'reason': reason, 'task_id': task_id}
    try:
        with _task_lock(project, task_id):
            return _advance_locked(project, task_id, request, action, actor, role)
    except ValueError as error:
        return {'status': 'blocked', 'reason': str(error), 'task_id': task_id}


def _advance_locked(project, task_id, request, action, actor, role):
    try:
        raw_before = read(task_dir(project, task_id) / 'state.json')
        state = _load(project, task_id, restore_on_error=True)
    except ValueError as error:
        return {'status': 'blocked', 'reason': str(error), 'task_id': task_id}
    if action in MUTATING_ACTIONS:
        if 'expected_revision' not in request or request.get('expected_revision') is None:
            return _blocked(state, 'expected_revision_required')
    expected = request.get('expected_revision')
    if expected is not None and expected != state.get('revision'):
        return _blocked(state, 'stale_state')
    baseline = _baseline_check(project, state)
    if baseline:
        return baseline
    try:
        current_snapshot = snapshot(project)
    except ValueError:
        current_snapshot = None
    if action in READ_ONLY_ACTIONS:
        return _inspect(project, state, current_snapshot, persist=False)
    if action == 'recheck':
        return _inspect(project, state, current_snapshot, persist=True)
    if action == 'submit_spec':
        error = _check_role(state, actor, role)
        if error:
            return _blocked(state, error)
        if state.get('stage') not in ('spec_drafting', 'spec_review'):
            return _blocked(state, 'invalid_transition')
        try:
            content = _text(request.get('content'), 'spec')
        except ValueError as exc:
            return _blocked(state, str(exc))
        state['spec_author'] = actor
        state['spec_digest'] = _write_artifact(project, task_id, 'spec.md', content)
        state['spec_reviewed_digest'] = None
        state['spec_review_verdict'] = None
        state['pending_governance'] = None
        state['blocker_reason'] = None
        state['stage'] = 'spec_review'
        _save(project, state, previous_raw=raw_before)
        return _result(state)
    if action == 'review_spec':
        error = _check_role(state, actor, 'reviewer')
        if error:
            return _blocked(state, error)
        if state.get('stage') != 'spec_review' or not state.get('spec_digest'):
            return _blocked(state, 'invalid_transition')
        if _file_digest(project, task_id, 'spec.md') != state['spec_digest']:
            return _blocked(state, 'spec_changed')
        try:
            content = _text(request.get('content'), 'review')
        except ValueError as exc:
            return _blocked(state, str(exc))
        verdict = request.get('verdict')
        if verdict not in ('PASS', 'REVISE', 'ESCALATE'):
            return _blocked(state, 'invalid_verdict')
        state['attempts']['spec'] = int(state['attempts'].get('spec', 0)) + 1
        _record_reviewer(state, actor)
        state.setdefault('spec_reviewers', []).append(actor)
        state['spec_review_verdict'] = verdict
        _write_artifact(project, task_id, 'spec-review.md',
                        f'# Spec Review\n\nVerdict: {verdict}\nReviewer run: {actor}\nSpec: {state["spec_digest"]}\n\n{content}\n')
        if verdict == 'ESCALATE':
            state['stage'] = 'blocked'
            state['blocked_stage'] = 'spec_review'
            state['blocker_reason'] = 'spec_escalated'
            _save(project, state)
            return _blocked(state, 'spec_escalated')
        if verdict == 'REVISE':
            if state['attempts']['spec'] >= 3:
                state['stage'] = 'blocked'
                state['blocked_stage'] = 'spec_review'
                state['blocker_reason'] = 'review_limit'
                _save(project, state)
                return _blocked(state, 'review_limit')
            state['stage'] = 'spec_drafting'
            state['spec_reviewed_digest'] = None
            _save(project, state)
            return _result(state)
        state['spec_reviewed_digest'] = state['spec_digest']
        if state.get('workflow_mode') == 'autonomous':
            state['stage'] = 'planning'
            state['blocker_reason'] = None
            _save(project, state)
            return _result(state)
        report = _strict_verify(state, project)
        if report.get('status') == 'verified':
            state['stage'] = 'planning'
            state['pending_governance'] = None
            state['blocker_reason'] = None
            _save(project, state)
            return _result(state)
        state['stage'] = 'blocked'
        state['blocked_stage'] = 'spec_review'
        state['pending_governance'] = 'post_spec'
        state['blocker_reason'] = report.get('diagnostic', 'governance_blocked')
        _save(project, state)
        return _blocked(state, report.get('diagnostic', 'governance_blocked'),
                        {'workflow': report})
    if action == 'submit_plan':
        error = _check_role(state, actor, 'implementer')
        if error:
            return _blocked(state, error)
        revising = state.get('stage') == 'implementing' and state.get('implementation_review_verdict') == 'REVISE'
        if state.get('stage') != 'planning' and not revising:
            return _blocked(state, 'invalid_transition')
        if _file_digest(project, task_id, 'spec.md') != state.get('spec_reviewed_digest'):
            return _blocked(state, 'spec_changed')
        try:
            content = _text(request.get('content'), 'plan')
        except ValueError as exc:
            return _blocked(state, str(exc))
        if state.get('implementer') and state['implementer'] != actor:
            return _blocked(state, 'implementer_changed')
        state['implementer'] = actor
        state['plan_digest'] = _write_artifact(project, task_id, 'plan.md', content)
        if not revising:
            state['implementation_base_snapshot'] = current_snapshot
        state['stage'] = 'implementing'
        state['blocker_reason'] = None
        _open_write(project, task_id, state)
        _save(project, state)
        return _result(state)
    if action == 'submit_implementation':
        error = _check_role(state, actor, 'implementer')
        if error:
            return _blocked(state, error)
        if state.get('stage') not in ('implementing', 'implementation_review'):
            return _blocked(state, 'invalid_transition')
        if _file_digest(project, task_id, 'spec.md') != state.get('spec_reviewed_digest'):
            return _blocked(state, 'spec_changed')
        if _file_digest(project, task_id, 'plan.md') != state.get('plan_digest'):
            return _blocked(state, 'plan_changed')
        if current_snapshot is None or current_snapshot == state.get('implementation_base_snapshot'):
            return _blocked(state, 'implementation_changes_required')
        state['implementation_digest'] = current_snapshot
        state['implementation_reviewed_digest'] = None
        state['implementation_review_verdict'] = None
        state['verification_ready'] = False
        state['stage'] = 'implementation_review'
        state['blocker_reason'] = None
        _close_write(state)
        _save(project, state)
        return _result(state)
    if action == 'review_implementation':
        error = _check_role(state, actor, 'reviewer')
        if error:
            return _blocked(state, error)
        if state.get('stage') != 'implementation_review' or not state.get('implementation_digest'):
            return _blocked(state, 'invalid_transition')
        if current_snapshot != state['implementation_digest']:
            return _blocked(state, 'implementation_changed')
        try:
            content = _text(request.get('content'), 'review')
        except ValueError as exc:
            return _blocked(state, str(exc))
        verdict = request.get('verdict')
        if verdict not in ('PASS', 'REVISE', 'ESCALATE'):
            return _blocked(state, 'invalid_verdict')
        state['attempts']['implementation'] = int(state['attempts'].get('implementation', 0)) + 1
        _record_reviewer(state, actor)
        state.setdefault('implementation_reviewers', []).append(actor)
        state['implementation_review_verdict'] = verdict
        _write_artifact(project, task_id, 'implementation-review.md',
                        f'# Implementation Review\n\nVerdict: {verdict}\nReviewer run: {actor}\n'
                        f'Spec: {state["spec_reviewed_digest"]}\nSnapshot: {state["implementation_digest"]}\n\n{content}\n')
        if verdict == 'ESCALATE':
            state['stage'] = 'blocked'
            state['blocked_stage'] = 'implementation_review'
            state['blocker_reason'] = 'implementation_escalated'
            _save(project, state)
            return _blocked(state, 'implementation_escalated')
        if verdict == 'REVISE':
            if state['attempts']['implementation'] >= 3:
                state['stage'] = 'blocked'
                state['blocked_stage'] = 'implementation_review'
                state['blocker_reason'] = 'review_limit'
                _save(project, state)
                return _blocked(state, 'review_limit')
            state['stage'] = 'implementing'
            state['implementation_digest'] = None
            state['implementation_reviewed_digest'] = None
            _open_write(project, task_id, state)
            _save(project, state)
            return _result(state)
        state['implementation_reviewed_digest'] = state['implementation_digest']
        state['stage'] = 'verifying'
        state['verification_ready'] = False
        _save(project, state)
        return _result(state)
    if action == 'record_verification':
        error = _check_role(state, actor, 'implementer')
        if error:
            return _blocked(state, error)
        if (state.get('stage') not in ('verifying', 'blocked')
                or state.get('implementation_review_verdict') != 'PASS'):
            return _blocked(state, 'invalid_transition')
        if current_snapshot != state.get('implementation_reviewed_digest'):
            return _blocked(state, 'implementation_changed')
        evidence = request.get('evidence')
        if not _validate_evidence(evidence):
            return _blocked(state, 'verification_evidence_invalid')
        text = _verification_markdown(evidence, current_snapshot)
        state['verification_digest'] = _write_artifact(project, task_id, 'verification.md', text)
        state['verification_ready'] = True
        state['stage'] = 'verifying'
        state['blocker_reason'] = None
        _save(project, state)
        return _result(state)
    if action == 'submit_mini_spec':
        if not _l1_enabled(project) or state.get('level') != 'L1':
            return _blocked(state, 'l1_disabled')
        error = _main_actor(state, actor)
        if error:
            return _blocked(state, error)
        if state.get('stage') not in ('spec_drafting', 'intake'):
            return _blocked(state, 'invalid_transition')
        try:
            content = _text(request.get('content'), 'spec')
        except ValueError as exc:
            return _blocked(state, str(exc))
        state['mini_spec_digest'] = _write_artifact(project, task_id, 'mini-spec.md', content)
        _open_write(project, task_id, state)
        state['implementation_base_snapshot'] = current_snapshot
        state['stage'] = 'implementing'
        state['blocker_reason'] = None
        _save(project, state, previous_raw=raw_before)
        return _result(state)
    if action == 'self_review':
        if not _l1_enabled(project) or state.get('level') != 'L1':
            return _blocked(state, 'l1_disabled')
        error = _main_actor(state, actor)
        if error:
            return _blocked(state, error)
        if state.get('stage') not in ('implementing', 'verifying'):
            return _blocked(state, 'invalid_transition')
        if not state.get('mini_spec_digest'):
            return _blocked(state, 'mini_spec_required')
        task_snap = _task_snapshot(project, task_id)
        observed = measure_scope(project, task_snap)
        if observed.get('complete') is not True:
            return _blocked(state, 'snapshot_mismatch')
        if current_snapshot is None or current_snapshot == state.get('implementation_base_snapshot'):
            return _blocked(state, 'implementation_changes_required')
        evidence = request.get('evidence')
        if evidence is not None and not _validate_evidence(evidence):
            return _blocked(state, 'verification_evidence_invalid')
        if evidence is None:
            try:
                _text(request.get('content'), 'review')
            except ValueError:
                return _blocked(state, 'verification_evidence_invalid')
        try:
            content = _text(request.get('content'), 'review')
        except ValueError as exc:
            return _blocked(state, str(exc))
        state['self_review_digest'] = _write_artifact(
            project, task_id, 'self-review.md', content)
        if evidence is not None:
            text = _verification_markdown(evidence, current_snapshot)
            state['verification_digest'] = _write_artifact(project, task_id, 'verification.md', text)
            state['verification_ready'] = True
        state['implementation_digest'] = current_snapshot
        state['stage'] = 'verifying'
        _close_write(state)
        state['blocker_reason'] = None
        _save(project, state, previous_raw=raw_before)
        return _result(state)
    if action == 'escalate':
        if not isinstance(actor, str) or not actor or len(actor) > 200:
            return _blocked(state, 'actor_required')
        try:
            reason = _text(request.get('reason') or request.get('content'), 'reason', 10_000)
        except ValueError:
            return _blocked(state, 'reason_required')
        diff = _saved_diff(project)
        _write_artifact(project, task_id, 'promote.diff', diff or '(no diff)\n')
        task_snap = _task_snapshot(project, task_id)
        measure_scope(project, task_snap)
        previous = state.get('level')
        state['level'] = FULL_SDD
        _close_write(state)
        state['escalate_reason'] = reason
        state['kept_progress'] = True
        if previous == 'L1' or state.get('stage') in ('implementing', 'verifying'):
            if not state.get('spec_reviewed_digest'):
                state['stage'] = 'spec_drafting'
        if state.get('workflow_mode') == 'strict':
            if not state.get('issue_url') or not state.get('spec_path'):
                state['blocker_reason'] = state.get('blocker_reason') or 'issue_or_spec_required'
        _save(project, state, previous_raw=raw_before)
        return _result(state)
    if action == 'complete':
        if actor != state.get('orchestrator'):
            return _blocked(state, 'orchestrator_required')
        if state.get('level') == 'L1' and _l1_enabled(project):
            if not state.get('mini_spec_digest') or not state.get('self_review_digest'):
                return _blocked(state, 'self_review_required')
            if not state.get('verification_ready'):
                return _blocked(state, 'verification_required')
            task_snap = _task_snapshot(project, task_id)
            observed = measure_scope(project, task_snap)
            if observed.get('complete') is not True:
                return _blocked(state, 'snapshot_mismatch')
            if current_snapshot != state.get('implementation_digest'):
                return _blocked(state, 'implementation_changed')
            state['stage'] = 'completed'
            _close_write(state)
            state['blocker_reason'] = None
            _save(project, state, previous_raw=raw_before)
            return _result(state)
        if state.get('stage') not in ('verifying', 'blocked') or not state.get('verification_ready'):
            return _blocked(state, 'verification_required')
        if current_snapshot != state.get('implementation_reviewed_digest'):
            return _blocked(state, 'implementation_changed')
        if _file_digest(project, task_id, 'spec.md') != state.get('spec_reviewed_digest'):
            return _blocked(state, 'spec_changed')
        if state.get('workflow_mode') == 'strict':
            if not state.get('pr_number'):
                return _blocked(state, 'pull_request_required')
            report = _strict_verify(state, project, before_merge=True)
            if report.get('status') != 'verified':
                state['stage'] = 'blocked'
                state['blocked_stage'] = 'verifying'
                state['pending_governance'] = 'complete'
                state['blocker_reason'] = report.get('diagnostic', 'governance_blocked')
                _save(project, state)
                return _blocked(state, report.get('diagnostic', 'governance_blocked'), {'workflow': report})
        state['stage'] = 'completed'
        state['blocker_reason'] = None
        state['pending_governance'] = None
        _save(project, state)
        return _result(state)
    if action == 'record_assignment':
        if actor != state.get('orchestrator'):
            return _blocked(state, 'assignment_host_only')
        try:
            record = _clean_assignment(request.get('assignment'), task_id)
        except (TypeError, ValueError):
            return _blocked(state, 'invalid_assignment')
        records = _assignment_records(state)
        index, existing = _find_assignment(records, record['assignmentId'], record['attempt'])
        if existing and existing.get('status') == 'blocked' and (
                request.get('assignment', {}).get('spawn')
                or record.get('childId')
                or record.get('status') in ('pending', 'running')):
            return _blocked(state, 'child_missing_after_crash')
        if existing and existing.get('status') == 'pending' and not existing.get('childId') and request.get('assignment', {}).get('spawn'):
            existing['status'] = 'blocked'
            records[index] = existing
            state['assignment_records'] = records
            _save(project, state, previous_raw=raw_before)
            return _blocked(state, 'child_missing_after_crash')
        if existing:
            merged = {**existing, **{key: value for key, value in record.items() if value not in (None, '', []) or key in ('cancelled', 'retry', 'status')}}
            if record.get('dependencies'):
                merged['dependencies'] = record['dependencies']
            if record.get('artifacts'):
                merged['artifacts'] = record['artifacts']
            records[index] = merged
        else:
            records.append(record)
        state['assignment_records'] = records
        _save(project, state, previous_raw=raw_before)
        return _result(state, extra={'assignment': records[index] if existing else record})
    if action == 'reconcile_assignment':
        if actor != state.get('orchestrator'):
            return _blocked(state, 'assignment_host_only')
        raw = request.get('assignment') if isinstance(request.get('assignment'), dict) else {}
        assignment_id = raw.get('assignmentId') or raw.get('assignment_id')
        attempt = int(raw.get('attempt') or 1)
        records = _assignment_records(state)
        index, existing = _find_assignment(records, assignment_id, attempt)
        if existing is None:
            return _blocked(state, 'assignment_not_found')
        found = raw.get('foundChild')
        child_id = raw.get('childId') or existing.get('childId')
        run_id = raw.get('runId') or existing.get('runId')
        if found is False or (not child_id and existing.get('status') in ('pending', 'running', 'blocked')):
            existing['status'] = 'blocked'
            existing['blocker'] = 'child_missing_after_crash'
            records[index] = existing
            state['assignment_records'] = records
            state['blocker_reason'] = 'child_missing_after_crash'
            _save(project, state, previous_raw=raw_before)
            return _blocked(state, 'child_missing_after_crash', {'assignment': existing})
        if child_id:
            existing['childId'] = child_id
        if run_id:
            existing['runId'] = run_id
        existing['status'] = existing.get('status') if existing.get('status') not in (None, 'pending') else 'running'
        records[index] = existing
        state['assignment_records'] = records
        _save(project, state, previous_raw=raw_before)
        return _result(state, extra={'assignment': existing})
    if action == 'resume':
        if state.get('stage') == 'blocked':
            reason = _pending_governance(state, project)
            if reason:
                return _blocked(state, reason)
            if state.get('blocked_stage') == 'spec_review' and state.get('spec_review_verdict') == 'PASS':
                state['stage'] = 'planning'
                state['blocker_reason'] = None
                _save(project, state)
                return _result(state)
            return _blocked(state, state.get('blocker_reason', 'blocked'))
        _save(project, state)
        return _result(state)
    if action == 'reopen_review':
        if actor != state.get('orchestrator'):
            return _blocked(state, 'orchestrator_required')
        try:
            reason = _text(request.get('reason') or request.get('content'), 'reason', 10_000)
        except ValueError:
            return _blocked(state, 'reason_required')
        if state.get('stage') != 'blocked' or state.get('blocker_reason') != 'review_limit':
            return _blocked(state, 'invalid_transition')
        blocked_stage = state.get('blocked_stage')
        if blocked_stage == 'spec_review':
            state['stage'] = 'spec_drafting'
            state['attempts']['spec'] = 0
        elif blocked_stage == 'implementation_review':
            state['stage'] = 'implementing'
            state['attempts']['implementation'] = 0
            _open_write(project, task_id, state)
        else:
            return _blocked(state, 'invalid_transition')
        state['blocker_reason'] = None
        state['blocked_stage'] = None
        state['review_limit_reason'] = reason
        _save(project, state, previous_raw=raw_before)
        return _result(state)
    return _blocked(state, 'unknown_action')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('resolve', 'init', 'check', 'status', 'recheck', 'restore', 'advance'))
    parser.add_argument('--project', required=True)
    parser.add_argument('--task-id', default='')
    parser.add_argument('--request', default='')
    args = parser.parse_args(argv)
    project = root_for(args.project)
    if args.operation == 'resolve':
        output = workflow.resolve(project)
    else:
        if args.operation == 'init':
            request = json.loads(Path(args.request).read_text(encoding='utf-8') if args.request and args.request != '-'
                                 else (sys.stdin.read(300001) if args.request == '-' else '{}'))
            request['action'] = 'init'
            task_id = args.task_id or 'task-' + str(int(time.time()))
            output = advance(project, task_id, request)
        elif args.operation in ('check', 'status'):
            output = advance(project, args.task_id, {'action': args.operation})
        elif args.operation == 'restore':
            output = restore(project, args.task_id)
        elif args.operation == 'recheck':
            raw = sys.stdin.read(300001) if args.request == '-' else (
                Path(args.request).read_text(encoding='utf-8') if args.request else '{}')
            request = json.loads(raw) if raw else {}
            request['action'] = 'recheck'
            output = advance(project, args.task_id, request)
        else:
            raw = sys.stdin.read(300001) if args.request == '-' else (
                Path(args.request).read_text(encoding='utf-8') if args.request else '{}')
            request = json.loads(raw)
            output = advance(project, args.task_id, request)
    print(json.dumps(output, ensure_ascii=False))
    return 0 if output.get('status') in ('ok', 'strict', 'autonomous', 'verified') else 1


if __name__ == '__main__':
    raise SystemExit(main())
