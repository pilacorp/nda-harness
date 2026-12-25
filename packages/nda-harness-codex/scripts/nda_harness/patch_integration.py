"""Checked patch integration that preserves the developer index and dirty files.

Integration writes an uncommitted worktree diff. It never stages, commits,
resets, cleans, or stashes. If integrity cannot be proven, the patch is
exported for developer review and is not applied.
"""
from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile

INTEGRATION_DIR = Path('.nda-harness') / 'integration'
FORBIDDEN_GIT = {
    ('add',),
    ('commit',),
    ('reset',),
    ('clean',),
    ('stash',),
}


class IntegrationError(ValueError):
    pass


def _git(repo, *args, check=True, input_bytes=None):
    if args and (args[0],) in FORBIDDEN_GIT:
        raise IntegrationError('forbidden_git_' + args[0])
    if args[:2] == ('reset', '--hard') or (args and args[0] == 'reset' and '--hard' in args):
        raise IntegrationError('forbidden_git_reset')
    result = subprocess.run(
        ['git', '-C', str(repo), *args],
        capture_output=True,
        input=input_bytes,
    )
    if check and result.returncode != 0:
        raise IntegrationError(result.stderr.decode('utf-8', 'replace') or 'git_failed')
    return result


def _sha256(data):
    if isinstance(data, str):
        data = data.encode('utf-8')
    return hashlib.sha256(data).hexdigest()


def _json_bytes(value):
    return (json.dumps(value, indent=2, sort_keys=True) + '\n').encode('utf-8')


def _integration_root(repo):
    return Path(repo) / INTEGRATION_DIR


def _state_path(repo):
    return _integration_root(repo) / 'state.json'


def _read_state(repo):
    path = _state_path(repo)
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def _write_state(repo, state):
    root = _integration_root(repo)
    root.mkdir(parents=True, exist_ok=True)
    path = _state_path(repo)
    tmp = path.with_suffix('.tmp')
    tmp.write_bytes(_json_bytes(state))
    os.replace(tmp, path)
    return state


def _baseline_dir(repo):
    return _integration_root(repo) / 'baseline'


def _baseline_meta_path(repo):
    return _integration_root(repo) / 'baseline.json'


def _read_baseline(repo):
    path = _baseline_meta_path(repo)
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def capture_baseline(repo, scope=None, agent_id=''):
    """Record the developer workspace before sequential implementation writes."""
    repo = Path(repo).resolve()
    snapshot = capture(repo)
    root = _baseline_dir(repo)
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(parents=True, exist_ok=True)
    for rel, path in _iter_worktree(repo):
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if path.is_symlink():
            if target.exists() or target.is_symlink():
                target.unlink()
            target.symlink_to(os.readlink(path))
        elif path.is_file():
            shutil.copy2(path, target)
    assigned = [_safe_rel(item) for item in (scope or [])]
    snapshot_files = list(snapshot.get('files') or {})
    ignored = _ignored_paths(repo, snapshot_files)
    baseline_files = [
        name for name in snapshot_files
        if name and name not in ignored
    ]
    meta = {
        'revision': snapshot['revision'],
        'digest': snapshot['digest'],
        'index_digest': snapshot['index_digest'],
        'developer_paths': snapshot['developer_paths'],
        'untracked': snapshot['untracked'],
        'files': snapshot['files'],
        'scope': assigned,
        'allow_new_files': bool(assigned) and set(baseline_files) <= set(assigned),
        'agent_id': str(agent_id or ''),
    }
    _baseline_meta_path(repo).write_bytes(_json_bytes(meta))
    return meta


def _rewrite_no_index_diff(text, rel):
    lines = str(text or '').splitlines(keepends=True)
    rewritten = []
    for line in lines:
        if line.startswith('diff --git '):
            rewritten.append(f'diff --git a/{rel} b/{rel}\n')
        elif line.startswith('--- '):
            rewritten.append('--- /dev/null\n' if '/dev/null' in line else f'--- a/{rel}\n')
        elif line.startswith('+++ '):
            rewritten.append('+++ /dev/null\n' if '/dev/null' in line else f'+++ b/{rel}\n')
        else:
            rewritten.append(line)
    return ''.join(rewritten)


def _path_diff(rel, before, after):
    left = str(before) if before and Path(before).exists() else '/dev/null'
    right = str(after) if after and Path(after).exists() else '/dev/null'
    if left == '/dev/null' and right == '/dev/null':
        return ''
    result = subprocess.run(
        ['git', 'diff', '--binary', '--no-index', '--', left, right],
        capture_output=True,
    )
    if result.returncode not in (0, 1) or not result.stdout:
        return ''
    return _rewrite_no_index_diff(result.stdout.decode('utf-8', 'replace'), rel)


def collect_workspace_patches(repo):
    """Collect agent implementation patches from a shared workspace against the baseline."""
    repo = Path(repo).resolve()
    baseline = _read_baseline(repo)
    head = _git(repo, 'rev-parse', 'HEAD').stdout.decode().strip()
    if not baseline:
        return {'base': head, 'patches': []}
    baseline_root = _baseline_dir(repo)
    current_files = {rel: path for rel, path in _iter_worktree(repo)}
    baseline_files = {}
    if baseline_root.is_dir():
        for dirpath, dirnames, filenames in os.walk(baseline_root, followlinks=False):
            for name in filenames:
                path = Path(dirpath) / name
                baseline_files[path.relative_to(baseline_root).as_posix()] = path
    changed = []
    for rel in sorted(set(current_files) | set(baseline_files)):
        before = baseline_files.get(rel)
        after = current_files.get(rel)
        before_record = _file_record(before) if before else {'kind': 'missing', 'mode': '', 'blob': ''}
        after_record = _file_record(after) if after else {'kind': 'missing', 'mode': '', 'blob': ''}
        if before_record != after_record:
            changed.append(rel)
    if not changed:
        return {'base': baseline.get('revision') or head, 'patches': []}
    diff = ''.join(_path_diff(rel, baseline_files.get(rel), current_files.get(rel)) for rel in changed)
    if not diff.strip():
        return {'base': baseline.get('revision') or head, 'patches': []}
    scope = list(baseline.get('scope') or [])
    if scope and baseline.get('allow_new_files'):
        known = set(baseline.get('files') or {})
        for rel in changed:
            if rel not in known and rel not in scope:
                scope.append(rel)
        scope = sorted(set(scope))
    return {
        'base': baseline.get('revision') or head,
        'patches': [{
            'id': 'implementation',
            'source': 'agent',
            'agent_id': str(baseline.get('agent_id') or 'implementer'),
            'scope': scope,
            'diff': diff,
        }],
    }


def _restore_path_from_baseline(repo, rel):
    source = _baseline_dir(repo) / rel
    target = Path(repo) / rel
    if source.is_symlink():
        if target.exists() or target.is_symlink():
            target.unlink()
        target.parent.mkdir(parents=True, exist_ok=True)
        os.symlink(os.readlink(source), target)
        return
    if source.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists() or target.is_symlink():
            target.unlink()
        shutil.copy2(source, target)
        return
    if target.is_symlink() or target.is_file():
        target.unlink()


def _already_applied(repo, patches, paths):
    if not _read_baseline(repo):
        return False
    with tempfile.TemporaryDirectory(prefix='nda-patch-applied-') as tmp:
        trial = Path(tmp) / 'trial'
        _copy_repo(repo, trial)
        for path in paths:
            _restore_path_from_baseline(trial, path)
        for patch in patches:
            ok, _error = _apply_diff(trial, patch['diff'])
            if not ok:
                return False
        for path in paths:
            if _file_record(trial / path) != _file_record(Path(repo) / path):
                return False
        return True


def _keep_patches(repo, patches):
    patch_dir = _integration_root(repo) / 'patches'
    patch_dir.mkdir(parents=True, exist_ok=True)
    kept = []
    for index, patch in enumerate(patches):
        patch_id = str(patch.get('id') or f'patch-{index + 1}')
        path = patch_dir / f'{patch_id}.diff'
        path.write_text(str(patch.get('diff') or ''), encoding='utf-8')
        kept.append(str(path))
    exported = _integration_root(repo) / 'exported.patch'
    exported.write_text('\n'.join(str(patch.get('diff') or '') for patch in patches), encoding='utf-8')
    return kept, str(exported)


def _safe_rel(path):
    text = str(path or '').replace('\\', '/')
    if not text or text.startswith('/') or text.startswith('../') or '/../' in f'/{text}/':
        raise IntegrationError('unsafe_path')
    if text == '.git' or text.startswith('.git/'):
        raise IntegrationError('unsafe_path')
    return text


def _file_record(path):
    path = Path(path)
    if path.is_symlink():
        target = os.readlink(path)
        return {
            'kind': 'symlink',
            'mode': '120000',
            'blob': _sha256(target),
            'target': target,
        }
    if path.is_file():
        data = path.read_bytes()
        mode = '100755' if path.stat().st_mode & stat.S_IXUSR else '100644'
        return {
            'kind': 'file',
            'mode': mode,
            'blob': _sha256(data),
            'size': len(data),
        }
    if path.is_dir():
        return {'kind': 'dir', 'mode': '040000', 'blob': ''}
    return {'kind': 'missing', 'mode': '', 'blob': ''}


def _ignored_paths(repo, paths):
    names = [str(path) for path in paths if path]
    if not names:
        return set()
    result = subprocess.run(
        ['git', '-C', str(repo), 'check-ignore', '-z', '--stdin'],
        input=b'\0'.join(name.encode('utf-8', 'surrogateescape') for name in names) + b'\0',
        capture_output=True,
    )
    ignored = set()
    for raw in result.stdout.split(b'\0'):
        if raw:
            ignored.add(raw.decode('utf-8', 'surrogateescape').replace('\\', '/'))
    return ignored


def _iter_worktree(repo):
    repo = Path(repo)
    found = []
    for dirpath, dirnames, filenames in os.walk(repo, followlinks=False):
        dirnames[:] = [name for name in dirnames if name not in {'.git', '.nda-harness', '__pycache__'}]
        for name in filenames:
            path = Path(dirpath) / name
            rel = path.relative_to(repo).as_posix()
            if rel == '.git' or rel.startswith('.git/'):
                continue
            found.append((rel, path))
    ignored = _ignored_paths(repo, [rel for rel, _path in found])
    for rel, path in found:
        if rel in ignored:
            continue
        yield rel, path


def capture(repo):
    """Capture HEAD, index, unstaged diff, untracked files, modes, and blobs."""
    repo = Path(repo).resolve()
    head = _git(repo, 'rev-parse', 'HEAD').stdout.decode().strip()
    cached = _git(repo, 'diff', '--cached', '--binary').stdout
    unstaged = _git(repo, 'diff', '--binary').stdout
    index = _git(repo, 'ls-files', '-s').stdout
    untracked_raw = _git(repo, 'ls-files', '--others', '--exclude-standard', '-z').stdout
    untracked = []
    files = {}
    for rel, path in _iter_worktree(repo):
        files[rel] = _file_record(path)
    for raw in untracked_raw.split(b'\0'):
        if not raw:
            continue
        name = raw.decode('utf-8', 'surrogateescape').replace('\\', '/')
        if name == '.nda-harness' or name.startswith('.nda-harness/'):
            continue
        untracked.append(name)
        files.setdefault(name, _file_record(repo / name))
    staged = [
        line for line in _git(repo, 'diff', '--cached', '--name-only').stdout.decode().splitlines()
        if line
    ]
    unstaged_names = [
        line for line in _git(repo, 'diff', '--name-only').stdout.decode().splitlines()
        if line
    ]
    payload = {
        'revision': head,
        'index': index.decode('utf-8', 'replace'),
        'cached': _sha256(cached),
        'unstaged': _sha256(unstaged),
        'files': files,
        'untracked': sorted(untracked),
        'staged': staged,
        'unstaged_names': unstaged_names,
    }
    digest = _sha256(_json_bytes(payload))
    return {
        'repo': str(repo),
        'revision': head,
        'digest': digest,
        'index_digest': _sha256(index),
        'cached_digest': payload['cached'],
        'files': files,
        'untracked': sorted(untracked),
        'staged': staged,
        'unstaged_names': unstaged_names,
        'developer_paths': sorted(set(staged) | set(unstaged_names) | set(untracked)),
    }


def _repo_of(current):
    if isinstance(current, dict):
        repo = current.get('repo')
        if not repo:
            raise IntegrationError('snapshot_missing_repo')
        return Path(repo).resolve(), current
    repo = Path(current).resolve()
    return repo, capture(repo)


def _normalize_patches(patches):
    normalized = []
    for index, patch in enumerate(patches or []):
        if isinstance(patch, str):
            patch = {'diff': patch}
        if not isinstance(patch, dict) or not str(patch.get('diff') or '').strip():
            raise IntegrationError('invalid_patch')
        source = str(patch.get('source') or 'unknown')
        if source not in {'agent', 'developer', 'unknown'}:
            source = 'unknown'
        scope = [_safe_rel(item) for item in (patch.get('scope') or [])]
        normalized.append({
            'id': str(patch.get('id') or f'patch-{index + 1}'),
            'source': source,
            'agent_id': str(patch.get('agent_id') or ''),
            'scope': scope,
            'diff': str(patch.get('diff')),
        })
    if not normalized:
        raise IntegrationError('missing_patches')
    return normalized


def _copy_repo(repo, destination):
    shutil.copytree(repo, destination, symlinks=True, dirs_exist_ok=False)
    return destination


def _patch_paths(diff):
    paths = []
    for line in str(diff).splitlines():
        if line.startswith('diff --git '):
            parts = line.split(' ')
            if len(parts) >= 4:
                left = parts[2][2:] if parts[2].startswith('a/') else parts[2]
                right = parts[3][2:] if parts[3].startswith('b/') else parts[3]
                for item in (left, right):
                    if item and item != '/dev/null':
                        paths.append(_safe_rel(item))
        elif line.startswith('rename from '):
            paths.append(_safe_rel(line[len('rename from '):]))
        elif line.startswith('rename to '):
            paths.append(_safe_rel(line[len('rename to '):]))
        elif line.startswith('+++ ') or line.startswith('--- '):
            name = line[4:]
            if name != '/dev/null':
                if name.startswith('a/') or name.startswith('b/'):
                    name = name[2:]
                paths.append(_safe_rel(name))
    seen = []
    for path in paths:
        if path not in seen:
            seen.append(path)
    return seen


def _apply_diff(repo, diff):
    result = _git(repo, 'apply', '--whitespace=nowarn', check=False, input_bytes=diff.encode('utf-8'))
    return result.returncode == 0, result.stderr.decode('utf-8', 'replace')


def _tree_delta(before_repo, after_repo):
    before = {rel: _file_record(path) for rel, path in _iter_worktree(before_repo)}
    after = {rel: _file_record(path) for rel, path in _iter_worktree(after_repo)}
    operations = []
    for path in sorted(set(before) | set(after)):
        old = before.get(path) or {'kind': 'missing', 'mode': '', 'blob': ''}
        new = after.get(path) or {'kind': 'missing', 'mode': '', 'blob': ''}
        if old == new:
            continue
        entry = {
            'path': path,
            'before': old,
            'after': new,
        }
        after_path = Path(after_repo) / path
        if new['kind'] == 'file':
            entry['content'] = after_path.read_bytes().hex()
        elif new['kind'] == 'symlink':
            entry['target'] = os.readlink(after_path)
        operations.append(entry)
    return operations


def _developer_conflict(snapshot, path):
    return path in set(snapshot.get('developer_paths') or [])


def _scope_ok(patch, path):
    scope = patch.get('scope') or []
    return bool(scope) and path in scope


def _is_binary(data):
    return b'\0' in data


def _changed_base_indexes(base_lines, other_lines):
    changed = set()
    matcher = difflib.SequenceMatcher(a=base_lines, b=other_lines)
    for tag, i1, i2, _j1, _j2 in matcher.get_opcodes():
        if tag == 'equal':
            continue
        if i1 == i2:
            changed.add(i1)
        else:
            changed.update(range(i1, i2))
    return changed


def _merge_text(current, base, agent):
    if current == base:
        return agent, False
    if agent == base or current == agent:
        return current, False
    try:
        current_text = current.decode('utf-8')
        base_text = base.decode('utf-8')
        agent_text = agent.decode('utf-8')
    except UnicodeDecodeError:
        return None, True
    base_lines = base_text.splitlines(keepends=True)
    current_lines = current_text.splitlines(keepends=True)
    agent_lines = agent_text.splitlines(keepends=True)
    ours_changed = _changed_base_indexes(base_lines, current_lines)
    theirs_changed = _changed_base_indexes(base_lines, agent_lines)
    if ours_changed & theirs_changed:
        return None, True
    merged = []
    ours_map = {}
    theirs_map = {}
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=base_lines, b=current_lines).get_opcodes():
        if tag != 'equal':
            ours_map[i1] = current_lines[j1:j2]
            for index in range(i1, i2):
                ours_map.setdefault(('skip', index), True)
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=base_lines, b=agent_lines).get_opcodes():
        if tag != 'equal':
            theirs_map[i1] = agent_lines[j1:j2]
            for index in range(i1, i2):
                theirs_map.setdefault(('skip', index), True)
    index = 0
    while index <= len(base_lines):
        if index in ours_map:
            merged.extend(ours_map[index])
        elif index in theirs_map:
            merged.extend(theirs_map[index])
        if index == len(base_lines):
            break
        if ('skip', index) in ours_map or ('skip', index) in theirs_map:
            index += 1
            continue
        merged.append(base_lines[index])
        index += 1
    return ''.join(merged).encode('utf-8'), False


def _head_bytes(repo, path):
    shown = _git(repo, 'show', f'HEAD:{path}', check=False)
    if shown.returncode != 0:
        return None
    return shown.stdout


def _propose_developer_merge(repo, patches, paths):
    with tempfile.TemporaryDirectory(prefix='nda-patch-merge-') as tmp:
        current = Path(tmp) / 'current'
        agent = Path(tmp) / 'agent'
        merged = Path(tmp) / 'merged'
        _copy_repo(repo, current)
        _copy_repo(repo, agent)
        _copy_repo(repo, merged)
        baseline = _read_baseline(repo)
        for path in paths:
            if baseline:
                _restore_path_from_baseline(agent, path)
                continue
            head = _head_bytes(repo, path)
            target = agent / path
            if head is None:
                if target.exists() or target.is_symlink():
                    if target.is_dir() and not target.is_symlink():
                        shutil.rmtree(target)
                    else:
                        target.unlink()
            else:
                _git(agent, 'checkout', 'HEAD', '--', path, check=False)
        for patch in patches:
            ok, error = _apply_diff(agent, patch['diff'])
            if not ok:
                return [], '', error
        merged_text = []
        for path in paths:
            current_path = current / path
            agent_path = agent / path
            merged_path = merged / path
            baseline_path = _baseline_dir(repo) / path
            if baseline_path.is_file() and not baseline_path.is_symlink():
                current_bytes = baseline_path.read_bytes()
            else:
                current_bytes = current_path.read_bytes() if current_path.is_file() and not current_path.is_symlink() else b''
            agent_bytes = agent_path.read_bytes() if agent_path.is_file() and not agent_path.is_symlink() else b''
            base_bytes = _head_bytes(repo, path) or b''
            if current_path.is_symlink() or agent_path.is_symlink() or _is_binary(current_bytes) or _is_binary(agent_bytes) or _is_binary(base_bytes):
                return [], '', 'unsafe_merge'
            merged_bytes, conflicted = _merge_text(current_bytes, base_bytes, agent_bytes)
            if merged_bytes is None:
                return [], '', 'merge_failed'
            merged_path.parent.mkdir(parents=True, exist_ok=True)
            merged_path.write_bytes(merged_bytes)
            merged_text.append(f'--- {path}\n' + merged_bytes.decode('utf-8', 'replace'))
            if conflicted:
                return [], '', 'merge_conflict'
        operations = _tree_delta(current, merged)
        return operations, '\n'.join(merged_text), ''


def prepare(base, patches, current):
    """Build an integration proposal from base, patches, and the current workspace.

    Returns ``{proposal_digest, paths, conflicts}`` plus the stored proposal.
    Trial application happens on a copy. Integrity is re-checked at write time.
    """
    repo, snapshot = _repo_of(current)
    live = capture(repo)
    if snapshot.get('digest') and snapshot.get('digest') != live['digest']:
        snapshot = live
    baseline = _read_baseline(repo)
    developer_view = live
    if baseline:
        developer_view = {
            **live,
            'developer_paths': list(baseline.get('developer_paths') or []),
            'untracked': list(baseline.get('untracked') or []),
        }
    patches = _normalize_patches(patches)
    kept, exported = _keep_patches(repo, patches)
    paths = []
    for patch in patches:
        for path in _patch_paths(patch['diff']):
            if path not in paths:
                paths.append(path)

    conflicts = []
    for patch in patches:
        for path in _patch_paths(patch['diff']):
            if not _scope_ok(patch, path):
                conflicts.append({
                    'path': path,
                    'source': 'unknown',
                    'kind': 'out_of_scope',
                    'requires_accept': True,
                    'patch_id': patch['id'],
                })
            if patch['source'] != 'agent':
                conflicts.append({
                    'path': path,
                    'source': patch['source'],
                    'kind': 'unknown_or_developer_source',
                    'requires_accept': True,
                    'patch_id': patch['id'],
                })
            if _developer_conflict(developer_view, path):
                conflicts.append({
                    'path': path,
                    'source': 'developer',
                    'kind': 'developer_change',
                    'requires_accept': True,
                    'patch_id': patch['id'],
                })
            if path in set(developer_view.get('untracked') or []) and (repo / path).exists():
                conflicts.append({
                    'path': path,
                    'source': 'developer',
                    'kind': 'untracked_collision',
                    'requires_accept': True,
                    'patch_id': patch['id'],
                })

    agent_paths = {}
    for patch in patches:
        if patch['source'] != 'agent':
            continue
        for path in _patch_paths(patch['diff']):
            agent_paths.setdefault(path, []).append(patch)
    for path, owners in agent_paths.items():
        agents = {item['agent_id'] or item['id'] for item in owners}
        if len(agents) > 1 and all(_scope_ok(item, path) for item in owners):
            # Known agent-to-agent overlap stays auto-resolvable when trial merge works.
            pass
        elif len(agents) > 1:
            conflicts.append({
                'path': path,
                'source': 'unknown',
                'kind': 'agent_scope_unknown',
                'requires_accept': True,
            })

    operations = []
    trial_ok = False
    trial_error = ''
    already_applied = False
    with tempfile.TemporaryDirectory(prefix='nda-patch-trial-') as tmp:
        pristine = Path(tmp) / 'before'
        trial = Path(tmp) / 'trial'
        _copy_repo(repo, pristine)
        _copy_repo(repo, trial)
        applied_all = True
        for patch in patches:
            ok, error = _apply_diff(trial, patch['diff'])
            if not ok:
                applied_all = False
                trial_error = error
                break
        if applied_all:
            operations = _tree_delta(pristine, trial)
            trial_ok = True
        elif _already_applied(repo, patches, paths):
            operations = []
            trial_ok = True
            already_applied = True
        elif not any(item.get('requires_accept') for item in conflicts):
            conflicts.append({
                'path': paths[0] if paths else '',
                'source': 'unknown',
                'kind': 'trial_apply_failed',
                'requires_accept': True,
                'detail': trial_error[:200],
            })

    proposed_merge = ''
    developer_conflict = any(item.get('source') == 'developer' for item in conflicts)
    merge_failed = False
    if (not trial_ok or developer_conflict) and any(
            item.get('requires_accept') for item in conflicts):
        merged_ops, proposed_merge, merge_error = _propose_developer_merge(repo, patches, paths)
        if merged_ops:
            operations = merged_ops
            trial_ok = True
        elif merge_error:
            trial_error = merge_error
            if developer_conflict:
                merge_failed = True
                trial_ok = False
                operations = []
                proposed_merge = ''

    requires_accept = any(item.get('requires_accept') for item in conflicts)
    status = 'needs_accept' if requires_accept else ('ready' if trial_ok else 'blocked')
    if not trial_ok or merge_failed:
        status = 'blocked'
        requires_accept = True

    previous = _read_state(repo)
    revision = int(previous.get('revision') or 0) + 1
    proposal_body = {
        'base': str(base),
        'revision': revision,
        'snapshot_digest': live['digest'],
        'index_digest': live['index_digest'],
        'paths': paths,
        'conflicts': conflicts,
        'operations': [
            {key: value for key, value in item.items() if key != 'content'} | (
                {'content_digest': _sha256(bytes.fromhex(item['content']))} if item.get('content') else {}
            )
            for item in operations
        ],
        'patches': [{'id': item['id'], 'source': item['source'], 'diff_digest': _sha256(item['diff'])} for item in patches],
    }
    proposal_digest = _sha256(_json_bytes(proposal_body))
    original_diff = '\n'.join(item['diff'] for item in patches)
    current_diff = _git(repo, 'diff', '--binary', 'HEAD').stdout.decode('utf-8', 'replace')
    proposed_diff = proposed_merge if merge_failed else (proposed_merge or original_diff)
    stored_merge = '' if merge_failed else (proposed_merge or proposed_diff)
    state = {
        'revision': revision,
        'proposal_digest': proposal_digest,
        'status': status,
        'snapshot_digest': live['digest'],
        'index_digest': live['index_digest'],
        'paths': paths,
        'conflicts': conflicts,
        'requires_accept': requires_accept,
        'already_applied': already_applied and not merge_failed,
        'merge_failed': merge_failed,
        'operations': operations,
        'patches': patches,
        'patch_kept': True,
        'kept_patches': kept,
        'exported_patch': exported,
        'original_diff': original_diff,
        'current_diff': current_diff,
        'proposed_diff': proposed_diff,
        'proposed_merge': stored_merge,
        'acceptance': None,
        'base': str(base),
        'repo': str(repo),
    }
    _write_state(repo, state)
    _save_before_images(repo, operations)
    return {
        'proposal_digest': proposal_digest,
        'paths': paths,
        'conflicts': conflicts,
        'revision': revision,
        'status': status,
        'snapshot': live,
        'operations': operations,
        'exported_patch': exported,
        'kept_patch': True,
        'requires_accept': requires_accept,
        'already_applied': already_applied and not merge_failed,
        'merge_failed': merge_failed,
        'proposal': state,
        'repo': str(repo),
        'original_diff': original_diff,
        'current_diff': current_diff,
        'proposed_diff': proposed_diff,
        'proposed_merge': stored_merge,
    }


def _proposal_state(proposal):
    if isinstance(proposal, dict) and proposal.get('proposal') and isinstance(proposal['proposal'], dict):
        state = dict(proposal['proposal'])
        repo = proposal.get('repo') or state.get('repo')
        return Path(repo).resolve(), state
    if isinstance(proposal, dict) and proposal.get('repo'):
        repo = Path(proposal['repo']).resolve()
        stored = _read_state(repo)
        return repo, stored or proposal
    raise IntegrationError('invalid_proposal')


def _snapshot_digest(expected_snapshot):
    if isinstance(expected_snapshot, dict):
        return expected_snapshot.get('digest') or expected_snapshot.get('snapshot_digest')
    return str(expected_snapshot or '')


def _invalidate(repo, state, reason):
    state = dict(state)
    state['status'] = 'invalidated'
    state['acceptance'] = {
        'status': 'invalidated',
        'reason': reason,
    }
    state['patch_kept'] = True
    _write_state(repo, state)
    return state


def accept(repo, proposal_digest, revision, actor='developer'):
    repo = Path(repo).resolve()
    state = _read_state(repo)
    if not state:
        return {'status': 'blocked', 'reason': 'missing_proposal', 'kept_patch': True}
    if str(state.get('proposal_digest')) != str(proposal_digest) or int(state.get('revision') or 0) != int(revision):
        return {'status': 'blocked', 'reason': 'stale_revision_or_digest', 'kept_patch': True}
    if state.get('merge_failed') or state.get('status') == 'blocked':
        return {'status': 'blocked', 'reason': 'merge_failed', 'kept_patch': True}
    live = capture(repo)
    if live['digest'] != state.get('snapshot_digest'):
        _invalidate(repo, state, 'workspace_changed')
        return {'status': 'invalidated', 'reason': 'workspace_changed', 'kept_patch': True}
    state['acceptance'] = {
        'status': 'accepted',
        'actor': str(actor or ''),
        'revision': int(revision),
        'proposal_digest': str(proposal_digest),
        'snapshot_digest': live['digest'],
    }
    state['status'] = 'accepted'
    _write_state(repo, state)
    return {'status': 'accepted', 'revision': int(revision), 'proposal_digest': proposal_digest, 'kept_patch': True}


def reject(repo, proposal_digest, revision, actor='developer'):
    repo = Path(repo).resolve()
    state = _read_state(repo)
    if not state:
        return {'status': 'blocked', 'reason': 'missing_proposal', 'kept_patch': True}
    if str(state.get('proposal_digest')) != str(proposal_digest) or int(state.get('revision') or 0) != int(revision):
        return {'status': 'blocked', 'reason': 'stale_revision_or_digest', 'kept_patch': True}
    patches = state.get('patches') or []
    _keep_patches(repo, patches)
    live = capture(repo)
    if _read_baseline(repo) and live.get('digest') == state.get('snapshot_digest'):
        for path in state.get('paths') or []:
            _restore_path_from_baseline(repo, path)
    state['acceptance'] = {
        'status': 'rejected',
        'actor': str(actor or ''),
        'revision': int(revision),
        'proposal_digest': str(proposal_digest),
    }
    state['status'] = 'rejected'
    state['patch_kept'] = True
    _write_state(repo, state)
    return {'status': 'rejected', 'kept_patch': True, 'exported_patch': state.get('exported_patch')}


def _matches(record, expected):
    expected = expected or {'kind': 'missing', 'mode': '', 'blob': ''}
    record = record or {'kind': 'missing', 'mode': '', 'blob': ''}
    return (
        record.get('kind') == expected.get('kind')
        and record.get('blob') == expected.get('blob')
        and (record.get('mode') or '') == (expected.get('mode') or '')
    )


def _write_entry(repo, entry, expected):
    repo = Path(repo)
    path = repo / entry['path']
    live = _file_record(path)
    if not _matches(live, expected):
        raise IntegrationError('prestate_mismatch')
    after = entry.get('after') or {'kind': 'missing'}
    if after.get('kind') == 'missing':
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.is_dir():
            raise IntegrationError('refusing_to_remove_directory')
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() or path.is_symlink():
        if path.is_dir() and not path.is_symlink():
            raise IntegrationError('path_is_directory')
        path.unlink()
    if after.get('kind') == 'symlink':
        os.symlink(entry.get('target') or after.get('target'), path)
        return
    data = bytes.fromhex(entry.get('content') or '')
    path.write_bytes(data)
    if after.get('mode') == '100755':
        path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def apply_checked(proposal, expected_snapshot):
    """Apply a prepared proposal after re-checking snapshot, index, blobs, and sources."""
    repo, state = _proposal_state(proposal)
    stored = _read_state(repo) or state
    live = capture(repo)
    expected = _snapshot_digest(expected_snapshot)
    patches = stored.get('patches') or []
    kept, exported = _keep_patches(repo, patches)

    def blocked(reason, status='blocked'):
        stored['status'] = status
        stored['patch_kept'] = True
        stored['exported_patch'] = exported
        _write_state(repo, stored)
        return {
            'status': status,
            'reason': reason,
            'kept_patch': True,
            'exported_patch': exported,
            'snapshot': live,
        }

    if expected and live['digest'] != expected:
        stored = _invalidate(repo, stored, 'workspace_changed')
        return blocked('workspace_changed', 'invalidated')
    if stored.get('snapshot_digest') and live['digest'] != stored.get('snapshot_digest'):
        stored = _invalidate(repo, stored, 'workspace_changed')
        return blocked('workspace_changed', 'invalidated')
    if live['index_digest'] != stored.get('index_digest'):
        return blocked('index_changed', 'invalidated')

    if stored.get('requires_accept'):
        acceptance = stored.get('acceptance') or {}
        if acceptance.get('status') != 'accepted':
            return blocked('accept_required')
        if acceptance.get('proposal_digest') != stored.get('proposal_digest'):
            return blocked('stale_acceptance', 'invalidated')
        if int(acceptance.get('revision') or 0) != int(stored.get('revision') or 0):
            return blocked('stale_acceptance', 'invalidated')
        if acceptance.get('snapshot_digest') != live['digest']:
            stored = _invalidate(repo, stored, 'workspace_changed_after_accept')
            return blocked('workspace_changed_after_accept', 'invalidated')

    operations = stored.get('operations') or []
    if not operations:
        accepted = (stored.get('acceptance') or {}).get('status') == 'accepted'
        developer_conflict = any(item.get('source') == 'developer' for item in (stored.get('conflicts') or []))
        if (
            stored.get('already_applied')
            and not stored.get('merge_failed')
            and not developer_conflict
            and (not stored.get('requires_accept') or accepted)
        ):
            after = capture(repo)
            if after['index_digest'] != live['index_digest']:
                return blocked('index_changed', 'invalidated')
            stored['status'] = 'applied'
            stored['applied_snapshot'] = after['digest']
            stored['patch_kept'] = True
            _write_state(repo, stored)
            return {
                'status': 'applied',
                'kept_patch': True,
                'snapshot': after,
                'paths': stored.get('paths') or [],
                'index_digest': after['index_digest'],
            }
        return blocked('missing_operations')

    written = []
    try:
        for entry in operations:
            path = entry['path']
            live_record = _file_record(repo / path)
            if not _matches(live_record, entry.get('before')):
                raise IntegrationError('blob_or_mode_changed')
            _write_entry(repo, entry, entry.get('before'))
            written.append(entry)
            after_live = _file_record(repo / path)
            if not _matches(after_live, entry.get('after')):
                raise IntegrationError('poststate_mismatch')
        after = capture(repo)
        if after['index_digest'] != live['index_digest']:
            raise IntegrationError('index_changed_during_apply')
    except Exception as error:
        restored = True
        for entry in reversed(written):
            before = entry.get('before') or {}
            path = repo / entry['path']
            live_record = _file_record(path)
            if not _matches(live_record, entry.get('after')):
                restored = False
                break
            if before.get('kind') == 'missing':
                if path.is_symlink() or path.is_file():
                    path.unlink()
                continue
            # Restore from the pre-apply copy stored beside the proposal when present.
            blob_path = _integration_root(repo) / 'before' / entry['path']
            if before.get('kind') == 'symlink':
                if path.exists() or path.is_symlink():
                    path.unlink()
                os.symlink(before.get('target'), path)
                continue
            if blob_path.is_file():
                if path.exists() or path.is_symlink():
                    path.unlink()
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(blob_path.read_bytes())
                continue
            # Fall back to HEAD content for tracked files.
            head = _git(repo, 'show', f'HEAD:{entry["path"]}', check=False)
            if head.returncode == 0 and before.get('kind') == 'file':
                if path.exists() or path.is_symlink():
                    path.unlink()
                path.write_bytes(head.stdout)
                continue
            restored = False
            break
        stored['status'] = 'failed'
        stored['patch_kept'] = True
        stored['restore_proven'] = restored
        stored['exported_patch'] = exported
        _write_state(repo, stored)
        return {
            'status': 'failed',
            'reason': str(error),
            'kept_patch': True,
            'exported_patch': exported,
            'restored': restored,
        }

    stored['status'] = 'applied'
    stored['applied_snapshot'] = after['digest']
    stored['patch_kept'] = True
    _write_state(repo, stored)
    return {
        'status': 'applied',
        'kept_patch': True,
        'snapshot': after,
        'paths': stored.get('paths') or [],
        'index_digest': after['index_digest'],
    }


def _save_before_images(repo, operations):
    root = _integration_root(repo) / 'before'
    if root.exists():
        shutil.rmtree(root)
    for entry in operations:
        before = entry.get('before') or {}
        source = Path(repo) / entry['path']
        if before.get('kind') == 'file' and source.is_file() and not source.is_symlink():
            target = root / entry['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())
        elif before.get('kind') == 'symlink' and source.is_symlink():
            target = root / entry['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(os.readlink(source), encoding='utf-8')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('capture', 'baseline', 'collect', 'prepare', 'apply', 'accept', 'reject', 'status'))
    parser.add_argument('--project', required=True)
    parser.add_argument('--request')
    parser.add_argument('--digest')
    parser.add_argument('--revision', type=int)
    parser.add_argument('--actor', default='developer')
    args = parser.parse_args(argv)
    repo = Path(args.project).resolve()
    try:
        if args.action == 'capture':
            print(json.dumps(capture(repo)))
            return 0
        if args.action == 'baseline':
            print(json.dumps(capture_baseline(repo)))
            return 0
        if args.action == 'collect':
            print(json.dumps(collect_workspace_patches(repo)))
            return 0
        if args.action == 'status':
            print(json.dumps(_read_state(repo)))
            return 0
        if args.action == 'prepare':
            request = json.loads(Path(args.request).read_text(encoding='utf-8'))
            print(json.dumps(prepare(request.get('base'), request.get('patches'), request.get('current') or str(repo))))
            return 0
        if args.action == 'apply':
            state = _read_state(repo)
            expected = state.get('snapshot_digest')
            if args.request:
                snapshot = json.loads(Path(args.request).read_text(encoding='utf-8'))
                expected = snapshot.get('digest') if isinstance(snapshot, dict) else snapshot
            print(json.dumps(apply_checked(state, expected)))
            return 0
        if args.action == 'accept':
            print(json.dumps(accept(repo, args.digest, args.revision, actor=args.actor)))
            return 0
        if args.action == 'reject':
            print(json.dumps(reject(repo, args.digest, args.revision, actor=args.actor)))
            return 0
    except (OSError, ValueError, IntegrationError) as error:
        print(json.dumps({'status': 'blocked', 'reason': str(error), 'kept_patch': True}))
        return 1
    return 2


if __name__ == '__main__':
    raise SystemExit(main())
