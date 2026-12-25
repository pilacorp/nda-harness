"""Local governance resolution and strict GitHub evidence checks."""
import base64
import json
import os
from pathlib import PurePosixPath
import re
import subprocess
from urllib.parse import quote

from nda_harness.files import digest, read
from nda_harness.hooks import git
from nda_harness.project import canonical_remote, validate_config
from nda_harness.task_policy import effective_policy

ISSUE = re.compile(r'https://github\.com/([\w.-]+/[\w.-]+)/issues/([1-9][0-9]*)', re.ASCII)
SHA = re.compile(r'[a-f0-9]{40}')
LOGIN = re.compile(r'[a-zA-Z0-9-]+')


def github(endpoint, *, paginate=False):
    """Use existing GitHub CLI authentication; never output raw API errors or content."""
    flags = ['--paginate', '--slurp'] if paginate else []
    result = subprocess.run(
        ['gh', 'api', '--hostname', 'github.com', '--method', 'GET', *flags, endpoint],
        capture_output=True, timeout=30, check=True,
        env={**os.environ, 'GH_PROMPT_DISABLED': '1', 'GH_NO_UPDATE_NOTIFIER': '1'},
    )
    return json.loads(result.stdout)


def _sha(value):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise ValueError('invalid remote SHA')
    return value


def _unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('duplicate config key')
    return result


def _file(api, repo, revision, path):
    """Resolve only regular blobs at an immutable remote commit (never follow symlinks)."""
    commit = api(f'{repo}/git/commits/{revision}')
    if commit['sha'] != revision:
        raise ValueError('remote commit mismatch')
    oid = _sha(commit['tree']['sha'])
    parts = PurePosixPath(path).parts
    for i, part in enumerate(parts):
        tree = api(f'{repo}/git/trees/{oid}')
        if tree['sha'] != oid or tree['truncated'] is not False:
            raise ValueError('incomplete tree evidence')
        entry = next((item for item in tree['tree'] if item['path'] == part), None)
        if entry is None:
            return None
        modes = ('100644', '100755') if i == len(parts) - 1 else ('040000',)
        if entry['mode'] not in modes:
            raise ValueError('unsafe remote file mode')
        oid = _sha(entry['sha'])
    blob = api(f'{repo}/git/blobs/{oid}')
    if blob['sha'] != oid or blob['encoding'] != 'base64':
        raise ValueError('remote blob mismatch')
    return base64.b64decode(''.join(blob['content'].splitlines()), validate=True)


def _comments(api, repo, number):
    pages = api(f'{repo}/issues/{number}/comments', paginate=True)
    return [comment for page in pages for comment in page]


def _target_head(api, repo, target):
    ref = api(f'{repo}/git/ref/heads/{quote(target, safe="")}')
    if ref['ref'] != f'refs/heads/{target}' or ref['object']['type'] != 'commit':
        raise ValueError('target branch mismatch')
    return _sha(ref['object']['sha'])


def _passing_ci(api, repo, head):
    pages = api(f'{repo}/commits/{head}/check-runs', paginate=True)
    runs = [run for page in pages for run in page['check_runs']]
    if not pages or pages[0]['total_count'] != len(runs):
        return False
    statuses = api(f'{repo}/commits/{head}/status')
    has_status = statuses['total_count'] > 0
    return (statuses['sha'] == head
            and all(run['head_sha'] == head and run['status'] == 'completed'
                    and run['conclusion'] in ('success', 'neutral', 'skipped') for run in runs)
            and (not has_status or statuses['state'] == 'success')
            and (has_status or any(run['conclusion'] == 'success' for run in runs)))


def _human(comment):
    user = comment.get('user') or {}
    return (comment.get('performed_via_github_app') is None and user.get('type') == 'User'
            and LOGIN.fullmatch(user.get('login', '')) and type(user.get('id')) is int)


def _approved(api, repo, number, author_id):
    """A strict human approval, separate from the change author and automation."""
    reviews = api(f'{repo}/pulls/{number}/reviews', paginate=True)
    items = [item for page in reviews for item in page]
    return any(item.get('state') == 'APPROVED' and _human(item)
               and item['user']['id'] != author_id for item in items)


def _pr_files(api, repo, number):
    pages = api(f'{repo}/pulls/{number}/files', paginate=True)
    return [item.get('filename', '') for page in pages for item in page]


def _merged_spec(api, repo, target, spec_path):
    """Find the latest merged, independently approved spec change on target."""
    commits = api(f'{repo}/commits?path={quote(spec_path, safe="")}&sha={target}&per_page=30')
    if not isinstance(commits, list):
        raise ValueError('invalid commits')
    for commit in commits:
        pulls = api(f'{repo}/commits/{commit["sha"]}/pulls')
        if not isinstance(pulls, list):
            continue
        for pr in pulls:
            if (pr.get('state') != 'closed' or not pr.get('merged_at')
                    or (pr.get('base') or {}).get('ref') != target):
                continue
            if spec_path not in _pr_files(api, repo, pr['number']):
                continue
            author_id = (pr.get('user') or {}).get('id')
            if not _approved(api, repo, pr['number'], author_id):
                continue
            return pr
    return None


def _issue(api, repo, number):
    issue = api(f'{repo}/issues/{number}')
    if (issue.get('number') != number or issue.get('state') != 'open'
            or 'pull_request' in issue or not isinstance(issue.get('title'), str)
            or (issue.get('body') is not None and not isinstance(issue.get('body'), str))):
        raise ValueError('not an open issue')
    return issue


def _branch_ok(value):
    return (isinstance(value, str) and value and not any(c.isspace() for c in value)
            and not value.startswith('-') and '..' not in value
            and not re.search(r'[\\\x00-\x1f\x7f~^:?*\[@]', value)
            and not value.endswith(('.', '/')) and '//' not in value)


def _config_at(project, revision):
    listed = git(project, 'ls-tree', revision, '--', '.nda-harness/config.json')
    if listed.returncode:
        raise ValueError('baseline unavailable')
    line = listed.stdout.strip()
    if not line:
        return b'', {'workflow_mode': 'strict'}
    meta, _, path = line.partition('\t')
    mode = meta.split(' ', 1)[0]
    if path != '.nda-harness/config.json' or mode not in ('100644', '100755'):
        raise ValueError('unsafe baseline config')
    shown = subprocess.run(['git', '-C', str(project), 'show', f'{revision}:.nda-harness/config.json'],
                           capture_output=True, timeout=15)
    if shown.returncode:
        raise ValueError('baseline config unreadable')
    raw = shown.stdout
    config = validate_config(json.loads(raw.decode('utf-8'), object_pairs_hook=_unique_keys))
    return raw, config


def resolve(project):
    """Resolve governance from a committed local baseline, never the worktree."""
    report = {'status': 'blocked', 'workflow_mode': None, 'implementation_authorized': False,
              'diagnostic': 'baseline_unavailable', 'enabled': False}

    def blocked(code, message=''):
        return {**report, 'diagnostic': code, 'reason': code,
                **({'message': message} if message else {})}

    try:
        project = str(project)
        configured = git(project, 'config', '--local', '--get', 'nda-harness.targetBranch')
        target = configured.stdout.strip() if configured.returncode == 0 else ''
        ref = None
        if target:
            if not _branch_ok(target):
                return blocked('target_branch_invalid')
            local = git(project, 'show-ref', '--verify', '--quiet', f'refs/heads/{target}')
            if local.returncode == 0:
                ref = f'refs/heads/{target}'
            for remote in git(project, 'remote').stdout.splitlines():
                candidate = f'refs/remotes/{remote}/{target}'
                if git(project, 'show-ref', '--verify', '--quiet', candidate).returncode == 0:
                    ref = candidate
                    break
        else:
            head = git(project, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
            if head.returncode == 0 and '/' in head.stdout.strip():
                target = head.stdout.strip().split('/', 1)[1]
                ref = 'refs/remotes/origin/' + target
            else:
                heads = [line[11:] for line in git(project, 'for-each-ref', '--format=%(refname)',
                                                   'refs/remotes/*/HEAD').stdout.splitlines()
                         if line.startswith('refs/remotes/')]
                if len(heads) == 1:
                    linked = git(project, 'symbolic-ref', '--quiet', heads[0])
                    if linked.returncode == 0 and linked.stdout.strip().startswith('refs/remotes/'):
                        ref = linked.stdout.strip()
                        target = ref.split('/', 3)[-1]
                else:
                    local = [name for name in ('main', 'master')
                             if git(project, 'show-ref', '--verify', '--quiet', f'refs/heads/{name}').returncode == 0]
                    if len(local) == 1:
                        target = local[0]
                        ref = f'refs/heads/{target}'
        if not target or not ref or not _branch_ok(target):
            return blocked('target_branch_required',
                           'Set an explicit default branch or git config --local nda-harness.targetBranch <branch>.')
        if not ref.startswith('refs/'):
            return blocked('target_branch_invalid')
        revision = git(project, 'rev-parse', '--verify', f'{ref}^{{commit}}')
        if revision.returncode:
            return blocked('target_branch_required')
        revision = _sha(revision.stdout.strip())
        report.update(target_branch=target, target_revision=revision, target_ref=ref)
        try:
            raw, config = _config_at(project, revision)
        except Exception as error:
            text = str(error)
            if 'Fast mode was removed' in text:
                return blocked('fast_mode_removed', text)
            return blocked('baseline_config_invalid', text)
        if config.get('target_branch') and config['target_branch'] != target:
            return blocked('target_branch_mismatch')
        policy = effective_policy(config)
        report.update(workflow_mode=config.get('workflow_mode', 'strict'),
                      policy_digest=policy['policy_digest'],
                      task_classification=policy['task_classification'],
                      enabled=config.get('enabled') is not False)
        if config.get('enabled') is False:
            return {**report, 'status': 'blocked', 'diagnostic': 'project_disabled',
                    'reason': 'project_disabled', 'enabled': False}
        result = {**report, 'status': report['workflow_mode']}
        for key in ('diagnostic', 'reason', 'message'):
            result.pop(key, None)
        return result
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        return blocked('baseline_unavailable')


def verify(api, project, issue_url, spec_path, *, pr_number=None, before_merge=False, task_type='feature'):
    """Verify strict GitHub governance; autonomous mode is authorized locally."""
    report = {'status': 'blocked', 'implementation_authorized': False, 'workflow_mode': 'strict'}

    def blocked(code):
        return {**report, 'diagnostic': code, 'reason': code}

    try:
        resolved = resolve(project)
        report.update({key: resolved[key] for key in ('target_branch', 'target_revision')
                       if key in resolved})
        if resolved['status'] == 'autonomous':
            if before_merge:
                return {**report, 'diagnostic': 'autonomous_has_no_github_gate'}
            return {**report, 'status': 'verified', 'workflow_mode': 'autonomous',
                    'implementation_authorized': True}
        if resolved['status'] == 'blocked':
            return blocked(resolved.get('diagnostic', 'baseline_unavailable'))
        if task_type not in ('feature', 'bugfix'):
            return blocked('workflow_inputs_invalid')
        match = ISSUE.fullmatch(issue_url) if isinstance(issue_url, str) else None
        if not match or (before_merge and pr_number is None):
            return blocked('workflow_inputs_invalid')
        name, number = match[1].lower(), int(match[2])
        if any(part in ('.', '..') for part in name.split('/')):
            return blocked('workflow_inputs_invalid')
        remotes = git(project, 'remote')
        urls = [raw for remote in remotes.stdout.splitlines()
                for raw in git(project, 'remote', 'get-url', '--all', remote).stdout.splitlines()]
        if not any(canonical_remote(raw) == f'github.com/{name}' for raw in urls):
            return blocked('issue_repository_mismatch')
        repo = f'repos/{name}'
        repository = api(repo)
        if repository['full_name'].lower() != name:
            return blocked('issue_repository_mismatch')
        pr = api(f'{repo}/pulls/{pr_number}') if pr_number is not None else None
        if pr is not None and (pr.get('number') != pr_number or pr.get('state') != 'open'
                               or pr['base']['repo']['id'] != repository['id']):
            return blocked('pull_request_mismatch')
        target = pr['base']['ref'] if pr is not None else repository['default_branch']
        if not _branch_ok(target):
            return blocked('target_branch_invalid')
        target_head = _target_head(api, repo, target)
        config_blob = _file(api, repo, target_head, '.nda-harness/config.json')
        config = {} if config_blob is None else validate_config(
            json.loads(config_blob, object_pairs_hook=_unique_keys))
        mode = config.get('workflow_mode', 'strict')
        report.update(target_branch=target, target_revision=target_head, workflow_mode=mode)
        if mode == 'autonomous':
            # Remote policy now differs from the local strict baseline.
            return blocked('policy_mismatch')
        issue = _issue(api, repo, number)
        body = issue.get('body') or ''
        labels = {item.get('name') for item in issue.get('labels') or []}
        is_bug = 'bug' in labels or any(line.strip() == 'Type: bugfix' for line in body.splitlines())
        if task_type == 'bugfix' and not is_bug:
            return blocked('bugfix_classification_required')
        if task_type == 'feature' and is_bug:
            return blocked('bugfix_classification_conflict')
        path = PurePosixPath(spec_path) if isinstance(spec_path, str) else None
        if (path is None or path.is_absolute() or not path.parts or '..' in path.parts
                or path.as_posix() != spec_path
                or re.search(r'[\\\x00-\x1f\x7f]', spec_path)):
            return blocked('local_spec_invalid')
        local_spec = read(project / spec_path)
        if not local_spec:
            return blocked('local_spec_invalid')
        if task_type == 'feature':
            merged = _merged_spec(api, repo, target, spec_path)
            if merged is None:
                return blocked('approved_merged_spec_required')
            if _file(api, repo, target_head, spec_path) != local_spec:
                return blocked('approved_spec_mismatch')
            report.update(spec_pr=merged['number'], spec_revision=target_head)
        if before_merge:
            head = _sha(pr['head']['sha'])
            report['pr_head'] = head
            if pr.get('draft') is not False:
                return blocked('pull_request_is_draft')
            first_line = next((line for line in (pr.get('body') or '').splitlines() if line.strip()), '')
            if first_line != f'Closes #{number}':
                return blocked('issue_link_required')
            if _file(api, repo, head, spec_path) != local_spec:
                return blocked('approved_spec_mismatch')
            author_id = (pr.get('user') or {}).get('id')
            if not _approved(api, repo, pr_number, author_id):
                return blocked('human_pr_approval_required')
            if not _passing_ci(api, repo, head):
                return blocked('passing_ci_required')
            report['review_verified'] = True
            report['implementation_authorized'] = False
        else:
            report['implementation_authorized'] = True
        return {**report, 'status': 'verified', 'task_type': task_type,
                'issue_fingerprint': digest(json.dumps([issue.get('title'), issue.get('body')], separators=(',', ':')).encode())}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        return blocked('workflow_evidence_unavailable')
