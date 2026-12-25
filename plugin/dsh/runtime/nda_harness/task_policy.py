"""Experimental task classification. Production L1 stays disabled."""
import difflib
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess

from nda_harness.files import digest, json_bytes

DEFAULT_CLASSIFICATION = {
    'l1_enabled': False,
    'max_source_files': 3,
    'max_changed_lines': 100,
    'exclude_tests_from_counts': True,
    'sensitive_paths': [],
}
CLASSIFICATION_KEYS = set(DEFAULT_CLASSIFICATION)
RISK_FLAGS = (
    'unclear_business', 'architecture', 'new_dependency', 'public_api', 'schema',
    'migration', 'auth', 'permission', 'payment', 'secrets', 'sensitive_data',
    'ci_cd', 'infrastructure',
)
TEST_SUFFIXES = ('_test.py', '.test.js', '.test.ts', '.test.mjs', '.spec.js', '.spec.ts')
PERMISSION_LINE = re.compile(
    r'permission|chmod|chown|\bacl\b|\bsudo\b|authori[sz]|rbac|capabilit|'
    r'allow_|deny_|privilege|\badmin\b|\brole\b|\bgrant\b|\brevoke\b|umask|'
    r'l1_enabled|workflow_mode|task_classification|'
    r'\bcan_[A-Za-z0-9_]+|\bis_superuser\b|\bis_staff\b|\bis_admin\b|'
    r'\bis_authenticated\b|\bis_anonymous\b|\bguest\b|\bsuperuser\b|\bstaff\b|'
    r'authz|authn|\bhas_perms?\b|\breadonly\b',
    re.I,
)
PERMISSION_PATH = re.compile(
    r'(^|/)\.nda-harness/(config\.json|policy\.md|release\.md)$|'
    r'(^|/)(config|policy|auth|acl|permissions?|rbac)(\.|/|$)|'
    r'(^|/)(\.env|credentials|secrets)(\.|/|$)',
    re.I,
)
FLAG_ASSIGNMENT = re.compile(
    r'''(?:
        ["']([A-Za-z_][\w]*)["']\s*\]?
        |
        (?<![\w"'])([A-Za-z_][\w]*)
    )
    \s*(?:=|:)\s*
    ["']?(true|false|0|1|yes|no|on|off)["']?
    (?![\w])
    ''',
    re.I | re.X,
)
SETATTR_FLAG = re.compile(
    r'''setattr\s*\(\s*[^,\n]+,\s*["']([A-Za-z_][\w]*)["']\s*,\s*'''
    r'''["']?(true|false|0|1|yes|no|on|off)["']?''',
    re.I,
)
STRING_ASSIGNMENT = re.compile(
    r'''(?:
        ["']([A-Za-z_][\w]*)["']\s*\]?
        |
        (?<![\w"'])([A-Za-z_][\w]*)
    )
    \s*(?:=|:)\s*
    ["']([^"']+)["']
    ''',
    re.X,
)
OPEN_CALL_MODE = re.compile(
    r'''(?:
        (?<![\w.])(?:open|fdopen|openSync)
        | \.(?:open|fdopen|openSync)
        | \b(?:os|io|fs)(?:\.promises)?\.open(?:Sync)?
    )\s*\([^)\n]*?["']([rwaxtb+]{1,4})["']''',
    re.I | re.X,
)
ACCESS_CALL = re.compile(
    r'''(?:
        (?<![\w.])(?:access|accessSync)
        | \.(?:access|accessSync)
        | \b(?:os|fs)(?:\.promises)?\.access(?:Sync)?
    )\s*\(''',
    re.I | re.X,
)
MODE_CONST = re.compile(
    r'\b(?:O_RDONLY|O_WRONLY|O_RDWR|O_APPEND|O_CREAT|O_TRUNC|O_EXCL|'
    r'R_OK|W_OK|X_OK|F_OK|'
    r'S_IRWXU|S_IRUSR|S_IWUSR|S_IXUSR|'
    r'S_IRWXG|S_IRGRP|S_IWGRP|S_IXGRP|'
    r'S_IRWXO|S_IROTH|S_IWOTH|S_IXOTH|'
    r'S_IREAD|S_IWRITE|S_IEXEC|S_ISUID|S_ISGID|S_ISVTX)\b',
    re.I,
)
QUOTED_ACCESS_MODE = re.compile(
    r'''["'](r|w|x|ro|rw|rx|wx|rwx|rb|wb|ab|r\+|w\+|a\+|'''
    r'''read|write|execute|exec|readonly|readwrite|read-only|read_only|'''
    r'''read-write|read_write|readable|writable|executable)["']''',
    re.I,
)
INDIRECT_CALLABLE = '<invoke>'
OCTAL_LITERAL = re.compile(r'\b0[oO][0-7]+\b')
NUMERIC_LITERAL = re.compile(r'\b(?:0[oO][0-7]+|0[xX][0-9a-fA-F]+|\d+)\b')
OPEN_NUMERIC_MODE = re.compile(
    r'''(?:
        (?<![\w.])(?:open|fdopen|openSync|chmod|fchmod)
        | \.(?:open|fdopen|openSync|chmod|fchmod)
        | \b(?:os|io|fs)(?:\.promises)?\.(?:open(?:Sync)?|chmod)
    )\s*\([^)\n]*?,\s*(0[oO][0-7]+|0[xX][0-9a-fA-F]+|\d+)''',
    re.I | re.X,
)
MODE_NUMERIC_ASSIGN = re.compile(
    r'''(?:^|[^\w])(?:mode|perm|perms|permission|permissions|access)'''
    r'''\s*=\s*(0[oO][0-7]+|0[xX][0-9a-fA-F]+|\d+)\b''',
    re.I,
)
IO_API_PARTS = frozenset({
    'read', 'write', 'open', 'append',
    'unlink', 'rm', 'rmdir', 'rmtree', 'remove', 'truncate',
    'rename', 'replace', 'move', 'copy', 'cp',
    'rimraf', 'ftruncate', 'removedirs',
    'copyfile', 'copytree', 'copymode', 'copystat',
})
MUTATING_FS_PREFIXES = (
    'rename', 'replace', 'copy', 'unlink', 'truncate', 'remove',
    'ftruncate', 'rimraf', 'removedirs', 'move',
)
PRIVILEGE_CALLS = frozenset({
    'setuid', 'seteuid', 'setgid', 'setegid',
    'setreuid', 'setregid', 'setresuid', 'setresgid',
    'setfsuid', 'setfsgid',
})
IDENT = re.compile(r'[A-Za-z_][A-Za-z0-9_]*')
ACCESS_IDENT = re.compile(
    r'access|mode|perm|auth|priv|acl|role|right|readonly|grant|share',
    re.I,
)
ACCESS_MODE_VALUES = frozenset({
    'r', 'w', 'x', 'ro', 'rw', 'rx', 'wx', 'rwx',
    'rb', 'wb', 'ab', 'r+', 'w+', 'a+',
    'read', 'write', 'execute', 'exec',
    'readonly', 'readwrite', 'read-only', 'read_only',
    'read-write', 'read_write', 'none', 'deny', 'allow',
    'readable', 'writable', 'executable',
})
PRIVILEGE_PARTS = frozenset({
    'permission', 'permissions', 'chmod', 'chown', 'acl', 'sudo',
    'authorize', 'authorise', 'authorization', 'authorisation',
    'rbac', 'capability', 'capabilities', 'allow', 'deny',
    'privilege', 'privileges', 'admin', 'role', 'roles', 'grant', 'revoke',
    'umask', 'guest', 'superuser', 'staff', 'authz', 'authn',
    'readonly', 'authenticated', 'anonymous', 'access',
    'readable', 'writable', 'executable',
})
PRIVILEGE_IS_PARTS = frozenset({
    'staff', 'admin', 'superuser', 'authenticated', 'anonymous', 'guest',
})
BOOL_RETURN = re.compile(
    r'^\s*return\s+(True|False|true|false)\s*;?\s*$',
)
RETURN_EXPR = re.compile(
    r'^\s*return\s+(not\s+)?(.+?)\s*;?\s*$',
    re.I,
)
BOOL_ASSERT = re.compile(
    r'\bassert(?:Equal|Is|True|False)?\b.*\b(True|False|true|false)\b',
)
ASSERT_TRUE_FALSE = re.compile(
    r'\bassert(True|False)\s*\((.*)\)\s*$',
    re.I,
)
ASSERT_NOT = re.compile(
    r'\bassert\s+not\s+(.+)$',
    re.I,
)
ASSERT_POS = re.compile(
    r'\bassert\s+(?!not\b)(.+)$',
    re.I,
)
PRIVILEGE_CONTEXT = re.compile(
    r'can_|is_|has_|allow|deny|perm|auth|admin|priv|access|role|'
    r'readonly|superuser|staff|grant|revoke|write|read',
    re.I,
)
PRESENTATION_SUFFIXES = ('.css', '.scss', '.less', '.sass')
SNAPSHOT_KEYS = ('base', 'index', 'unstaged', 'untracked', 'files')
TEST_DEF_LINE = re.compile(
    r'^\s*(?:async\s+)?def\s+test_[A-Za-z0-9_]*\s*\('
    r'|^\s*class\s+Test[A-Za-z0-9_]*\b'
    r'|^\s*(?:it|test|describe|specify|context)\s*\(',
    re.I,
)
TEST_DEF_NAME = re.compile(
    r'^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(',
)
ASSERT_LINE = re.compile(
    r'^\s*(?:assert\b|self\.assert[A-Za-z0-9_]*\s*\(|expect\s*\()',
    re.I,
)
SETUP_LINE = re.compile(
    r'^\s*(?:(?:const|let|var)\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*.+$',
)
COMMENT_LINE = re.compile(r'^\s*(?:#|//)')
ORDINARY_TEST_CALLABLES = frozenset({
    'test', 'it', 'describe', 'specify', 'context',
    'assertequal', 'assertequals', 'asserttrue', 'assertfalse',
    'assertis', 'assertisnone', 'assertisnotnone', 'assertin', 'assertnotin',
    'assertraises', 'assertalmostequal', 'assertgreater', 'assertless',
    'assertregex', 'assertcountequal', 'assertdictequal', 'assertlistequal',
    'assertsetequal', 'asserttupleequal', 'assertsequenceequal',
    'assertmultilineequal', 'fail', 'expect', 'tobe', 'toequal',
    'tobetruthy', 'tobefalsy', 'tocontain', 'tohavelength',
})


def valid_classification(value):
    if not isinstance(value, dict) or set(value) - CLASSIFICATION_KEYS:
        raise ValueError('invalid task_classification')
    if 'l1_enabled' in value and type(value['l1_enabled']) is not bool:
        raise ValueError('invalid task_classification')
    if 'exclude_tests_from_counts' in value and type(value['exclude_tests_from_counts']) is not bool:
        raise ValueError('invalid task_classification')
    for key in ('max_source_files', 'max_changed_lines'):
        if key in value and (type(value[key]) is not int or value[key] < 0):
            raise ValueError('invalid task_classification')
    if 'sensitive_paths' in value:
        paths = value['sensitive_paths']
        if not isinstance(paths, list):
            raise ValueError('invalid task_classification')
        for item in paths:
            if (not isinstance(item, str) or not item or item.startswith('/')
                    or '\\' in item or '\x00' in item or '..' in Path(item).parts):
                raise ValueError('invalid task_classification')
    return value


def _copy_classification(source):
    copied = dict(DEFAULT_CLASSIFICATION)
    copied['sensitive_paths'] = list(DEFAULT_CLASSIFICATION['sensitive_paths'])
    if not source:
        return copied
    valid_classification(source)
    for key, value in source.items():
        copied[key] = list(value) if key == 'sensitive_paths' else value
    return copied


def merge_classification(baseline=None, worktree=None):
    """Merge field by field. Worktree values may tighten, never widen."""
    merged = _copy_classification(baseline)
    if worktree:
        valid_classification(worktree)
        if worktree.get('l1_enabled') is False:
            merged['l1_enabled'] = False
        if 'max_source_files' in worktree:
            merged['max_source_files'] = min(merged['max_source_files'], worktree['max_source_files'])
        if 'max_changed_lines' in worktree:
            merged['max_changed_lines'] = min(merged['max_changed_lines'], worktree['max_changed_lines'])
        if worktree.get('exclude_tests_from_counts') is False:
            merged['exclude_tests_from_counts'] = False
        if 'sensitive_paths' in worktree:
            merged['sensitive_paths'] = sorted(set(merged['sensitive_paths']) | set(worktree['sensitive_paths']))
    merged['l1_enabled'] = False
    return merged


def policy_view(config, classification=None):
    classification = classification if classification is not None else merge_classification(
        (config or {}).get('task_classification'))
    view = {
        'enabled': bool((config or {}).get('enabled', True)),
        'workflow_mode': (config or {}).get('workflow_mode', 'strict'),
        'task_classification': classification,
    }
    target = (config or {}).get('target_branch')
    if target:
        view['target_branch'] = target
    return view


def policy_digest(view):
    payload = {
        'enabled': bool(view.get('enabled', True)),
        'workflow_mode': view.get('workflow_mode', 'strict'),
        'task_classification': view.get('task_classification') or merge_classification({}),
    }
    if view.get('target_branch'):
        payload['target_branch'] = view['target_branch']
    return digest(json_bytes(payload))


def effective_policy(config):
    classification = merge_classification((config or {}).get('task_classification'))
    view = policy_view(config or {}, classification)
    return {**view, 'policy_digest': policy_digest(view)}


def _resolved_enabled(resolved):
    if type(resolved.get('enabled')) is bool:
        return resolved['enabled']
    return resolved.get('status') != 'blocked'


def load_policy(project):
    from nda_harness import workflow
    resolved = workflow.resolve(project)
    enabled = _resolved_enabled(resolved)
    if resolved.get('status') == 'blocked' or 'task_classification' not in resolved:
        classification = merge_classification({})
        view = policy_view({'workflow_mode': 'strict', 'enabled': enabled}, classification)
        return {
            **classification,
            'workflow_mode': resolved.get('workflow_mode') or 'strict',
            'enabled': enabled,
            'policy_digest': resolved.get('policy_digest') or policy_digest(view),
            'status': resolved.get('status'),
            'diagnostic': resolved.get('diagnostic'),
        }
    classification = dict(resolved['task_classification'])
    classification['l1_enabled'] = False
    return {
        **classification,
        'workflow_mode': resolved.get('workflow_mode', 'strict'),
        'enabled': enabled,
        'policy_digest': resolved['policy_digest'],
        'status': resolved.get('status'),
    }


def _is_test_path(path):
    name = Path(path).name
    parts = Path(path).parts
    return (
        parts[:1] == ('tests',) or parts[:1] == ('test',)
        or name.startswith('test_') or name.endswith(TEST_SUFFIXES)
    )


def _git(project, *args):
    return subprocess.run(['git', '-C', str(project), *args], capture_output=True, timeout=30)


def _count_bytes_lines(data):
    if data is None:
        return 0
    if b'\x00' in data:
        return None
    if not data:
        return 0
    return data.count(b'\n') + (0 if data.endswith(b'\n') else 1)


def _skip_task_artifact(name):
    return (
        name == '.nda-harness/tasks' or name.startswith('.nda-harness/tasks/')
        or name == '.nda-harness/locks' or name.startswith('.nda-harness/locks/')
    )


def _decode_names(blob):
    names = []
    for raw in blob.split(b'\0'):
        if not raw:
            continue
        name = raw.decode('utf-8', 'surrogateescape').replace('\\', '/')
        if not _skip_task_artifact(name):
            names.append(name)
    return names


def _empty_observed(*, complete=True):
    return {
        'source_files': [], 'test_files': [], 'added': 0, 'deleted': 0,
        'source_added': 0, 'source_deleted': 0, 'test_added': 0, 'test_deleted': 0,
        'modules': [], 'symlinks': [], 'complete': complete,
        'permission_assessed': False, 'permission_changed': False,
        'developer_diff_assessed': False, 'developer_diff_overlap': False,
    }


def _entry_mode(path):
    try:
        return stat.S_IMODE(path.lstat().st_mode)
    except OSError:
        return None


def _read_entry(project, name):
    path = project / name
    try:
        if path.is_symlink():
            return {
                'kind': 'symlink', 'target': os.readlink(path), 'content': None,
                'mode': _entry_mode(path),
            }
        if path.is_file():
            return {
                'kind': 'file', 'target': None, 'content': path.read_bytes(),
                'mode': _entry_mode(path),
            }
        if not path.exists():
            return {'kind': 'missing', 'target': None, 'content': None, 'mode': None}
    except OSError:
        return None
    return None


def _entry_bytes(entry):
    if not entry or entry.get('kind') == 'missing':
        return b''
    if entry.get('kind') == 'symlink':
        target = entry.get('target') or ''
        return target.encode('utf-8', 'surrogateescape')
    return entry.get('content') or b''


def _entries_equal(left, right):
    left = left or {'kind': 'missing', 'target': None, 'content': None, 'mode': None}
    right = right or {'kind': 'missing', 'target': None, 'content': None, 'mode': None}
    return (left.get('kind'), left.get('target'), left.get('content'), left.get('mode')) == (
        right.get('kind'), right.get('target'), right.get('content'), right.get('mode'))


def _mode_changed(previous, current):
    previous = previous or {}
    current = current or {}
    prev_kind = previous.get('kind')
    curr_kind = current.get('kind')
    if prev_kind in (None, 'missing') or curr_kind in (None, 'missing'):
        return False
    if 'mode' not in previous or 'mode' not in current:
        return True
    if previous.get('mode') is None or current.get('mode') is None:
        return True
    return previous.get('mode') != current.get('mode')


def _line_delta(before, after):
    before_lines = before.splitlines()
    after_lines = after.splitlines()
    added = deleted = 0
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=before_lines, b=after_lines).get_opcodes():
        if tag == 'replace':
            deleted += i2 - i1
            added += j2 - j1
        elif tag == 'delete':
            deleted += i2 - i1
        elif tag == 'insert':
            added += j2 - j1
    return added, deleted


def _changed_line_sides(before, after):
    before_lines = before.decode('utf-8', 'surrogateescape').splitlines()
    after_lines = after.decode('utf-8', 'surrogateescape').splitlines()
    before_changed = []
    after_changed = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=before_lines, b=after_lines).get_opcodes():
        if tag == 'equal':
            continue
        before_changed.extend(before_lines[i1:i2])
        after_changed.extend(after_lines[j1:j2])
    return before_changed, after_changed


def _changed_lines(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    return before_changed + after_changed


def _assignment_name(match):
    return (match.group(1) or match.group(2) or '').lower()


def _ident_parts(name):
    spaced = re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', name or '')
    spaced = re.sub(r'([A-Z]+)([A-Z][a-z])', r'\1_\2', spaced)
    return [part.lower() for part in spaced.split('_') if part]


def _can_privilege(name):
    if not name or len(name) <= 3 or name[:3].lower() != 'can':
        return False
    rest = name[3:]
    if rest.startswith('_'):
        return len(rest) > 1
    return rest[:1].isupper() or rest.isupper()


def _privilege_ident(name):
    if not name:
        return False
    if PERMISSION_LINE.search(name) or _can_privilege(name):
        return True
    parts = _ident_parts(name)
    if any(part in PRIVILEGE_PARTS for part in parts):
        return True
    if parts[:1] == ['is'] and any(part in PRIVILEGE_IS_PARTS for part in parts[1:]):
        return True
    if parts[:1] == ['has'] and any(part.startswith('perm') for part in parts[1:]):
        return True
    compact = ''.join(parts)
    if compact in PRIVILEGE_CALLS or any(part in PRIVILEGE_CALLS for part in parts):
        return True
    return compact in {
        'l1enabled', 'workflowmode', 'taskclassification',
        'issuperuser', 'isstaff', 'isadmin', 'isauthenticated', 'isanonymous',
        'hasperm', 'hasperms',
    }


def _line_has_privilege_ident(line):
    if PERMISSION_LINE.search(line):
        return True
    return any(_privilege_ident(name) for name in IDENT.findall(line or ''))


def _strip_line_comment(line):
    in_single = in_double = False
    index = 0
    while index < len(line):
        char = line[index]
        if char == "'" and not in_double:
            in_single = not in_single
        elif char == '"' and not in_single:
            in_double = not in_double
        elif char == '#' and not in_single and not in_double:
            return line[:index]
        elif (char == '/' and index + 1 < len(line) and line[index + 1] == '/'
              and not in_single and not in_double):
            return line[:index]
        index += 1
    return line


def _code_without_strings(line):
    line = _strip_line_comment(line or '')
    out = []
    in_single = in_double = False
    for char in line:
        if char == "'" and not in_double:
            in_single = not in_single
            out.append(' ')
        elif char == '"' and not in_single:
            in_double = not in_double
            out.append(' ')
        elif in_single or in_double:
            out.append(' ')
        else:
            out.append(char)
    return ''.join(out)


ORDINARY_VALUE_WORDS = frozenset({
    'true', 'false', 'none', 'null', 'undefined',
})
JS_TEST_WORDS = frozenset({'it', 'test', 'describe', 'specify', 'context'})
COMPARE_OPS = frozenset({'==', '!=', '===', '!==', '<', '>', '<=', '>='})
ADD_OPS = frozenset({'+', '-'})
MUL_OPS = frozenset({'*', '/', '%', '//'})
STRING_PREFIX = re.compile(r'^[rRuUbBfF]{1,3}$')
MULTI_OPS = (
    '===', '!==', '**=', '//=', '>>>', '<<=', '>>=',
    '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.',
    '**', '//', '<<', '>>',
)



def _mutating_fs_part(part):
    if not part:
        return False
    if part in IO_API_PARTS:
        return True
    if part.endswith('truncate') or part.startswith('remove'):
        return True
    return any(part.startswith(prefix) for prefix in MUTATING_FS_PREFIXES)


def _io_api_name(name):
    if not name:
        return False
    parts = _ident_parts(name)
    if any(_mutating_fs_part(part) for part in parts):
        return True
    return _mutating_fs_part(''.join(parts))


def _io_api_names(line):
    return [name.lower() for name in IDENT.findall(_code_without_strings(line)) if _io_api_name(name)]


def _unproven_invocation(line):
    """True when a line uses an invocation form that is not a kept ordinary test."""
    text = line or ''
    if '?.' in text or '/*' in text or chr(96) in text:
        return True
    if re.search(r'\bnew\s+[A-Za-z_]', text):
        return True
    if re.search(r'(?:^|[^A-Za-z_])(?:rf|fr|f)["\']', text, re.I) and '{' in text:
        return True
    code = _code_without_strings(_strip_line_comment(text))
    if re.search(r'[\]\)]\s*\(', code) or re.search(r'\)\s*\(', code):
        return True
    return False


def _callable_names(line):
    """Return named calls and any unproven or indirect invocation."""
    names = []
    if _unproven_invocation(line):
        names.append(INDIRECT_CALLABLE)
    code = _code_without_strings(_strip_line_comment(line or ''))
    code = re.sub(r'/\*.*?\*/', ' ', code)
    for match in re.finditer(r'([A-Za-z_][\w.]*)\s*(?:\?\.\s*)?\(', code):
        names.append(match.group(1).split('.')[-1].lower())
    if re.search(r'[\)\]\}]\s*(?:\?\.\s*)?\(', code):
        names.append(INDIRECT_CALLABLE)
    return names


def _read_write_verbs(line):
    verbs = []
    for name in IDENT.findall(_code_without_strings(line)):
        parts = _ident_parts(name)
        if any(part in {'read', 'write'} for part in parts):
            verbs.append(name.lower())
    return verbs


def _numeric_mode_tokens(line):
    code = _code_without_strings(line)
    tokens = [match.group(0).lower() for match in OCTAL_LITERAL.finditer(code)]
    tokens.extend(match.group(1).lower() for match in OPEN_NUMERIC_MODE.finditer(code))
    tokens.extend(match.group(1).lower() for match in MODE_NUMERIC_ASSIGN.finditer(code))
    return tokens


def _access_signature(line):
    code = _code_without_strings(line)
    return (
        tuple(_callable_names(line)),
        tuple(match.group(0).lower() for match in MODE_CONST.finditer(code)),
        tuple(match.group(0).lower() for match in NUMERIC_LITERAL.finditer(code)),
        tuple(_numeric_mode_tokens(line)),
        tuple(_read_write_verbs(line)),
        tuple(_io_api_names(line)),
    )


def _normalized_line(line):
    return _strip_line_comment(line).rstrip().rstrip(';').rstrip()


def _flag_assignments(lines):
    found = {}
    for line in lines:
        for match in FLAG_ASSIGNMENT.finditer(line):
            name = _assignment_name(match)
            if name:
                found[name] = match.group(3).lower()
        for match in SETATTR_FLAG.finditer(line):
            found[match.group(1).lower()] = match.group(2).lower()
    return found


def _flag_flip(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    previous = _flag_assignments(before_changed)
    current = _flag_assignments(after_changed)
    for name, value in current.items():
        if name in previous and previous[name] != value:
            return True
    return False


def _string_assignments(lines):
    found = {}
    for line in lines:
        for match in STRING_ASSIGNMENT.finditer(line):
            name = _assignment_name(match)
            if name:
                found[name] = match.group(3)
    return found


def _open_modes(lines):
    modes = []
    for line in lines:
        for match in OPEN_CALL_MODE.finditer(line):
            modes.append(match.group(1).lower())
    return modes


def _mode_tokens(lines):
    tokens = []
    for line in lines:
        tokens.extend(match.group(1).lower() for match in OPEN_CALL_MODE.finditer(line))
        tokens.extend(match.group(0).lower() for match in MODE_CONST.finditer(line))
        tokens.extend(match.group(1).lower() for match in QUOTED_ACCESS_MODE.finditer(line))
        tokens.extend(_numeric_mode_tokens(line))
        tokens.extend(_io_api_names(line))
        if ACCESS_CALL.search(line):
            tokens.append('access_call')
    return tokens


def _access_mode_flip(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    previous = _string_assignments(before_changed)
    current = _string_assignments(after_changed)
    for name, value in current.items():
        if name not in previous or previous[name] == value:
            continue
        old = previous[name].lower()
        new = value.lower()
        if ACCESS_IDENT.search(name) or _privilege_ident(name) or (
                old in ACCESS_MODE_VALUES and new in ACCESS_MODE_VALUES):
            return True
    previous_modes = _mode_tokens(before_changed)
    current_modes = _mode_tokens(after_changed)
    if previous_modes != current_modes and (previous_modes or current_modes):
        return True
    return False


def _boolean_returns(lines):
    values = []
    for line in lines:
        match = BOOL_RETURN.match(_normalized_line(line))
        if match:
            values.append(match.group(1).lower())
    return values


def _boolean_return_flip(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    previous = _boolean_returns(before_changed)
    current = _boolean_returns(after_changed)
    return bool(previous and current and previous != current)


def _return_parts(line):
    match = RETURN_EXPR.match(_normalized_line(line))
    if not match:
        return None
    return bool(match.group(1)), match.group(2).strip()


def _return_inversion(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    previous = [_return_parts(line) for line in before_changed]
    current = [_return_parts(line) for line in after_changed]
    previous = [item for item in previous if item]
    current = [item for item in current if item]
    if not previous or not current:
        return False
    for old_neg, old_expr in previous:
        for new_neg, new_expr in current:
            if old_expr == new_expr and old_neg != new_neg:
                return True
    return False


def _privilege_assertion_flip(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    previous = [
        line for line in before_changed
        if BOOL_ASSERT.search(line) and (
            PRIVILEGE_CONTEXT.search(line) or _line_has_privilege_ident(line))
    ]
    current = [
        line for line in after_changed
        if BOOL_ASSERT.search(line) and (
            PRIVILEGE_CONTEXT.search(line) or _line_has_privilege_ident(line))
    ]
    if not previous or not current:
        return False
    before_bools = [BOOL_ASSERT.search(line).group(1).lower() for line in previous]
    after_bools = [BOOL_ASSERT.search(line).group(1).lower() for line in current]
    return before_bools != after_bools


def _assert_true_false_parts(line):
    match = ASSERT_TRUE_FALSE.search(_normalized_line(line))
    if not match:
        return None
    return match.group(1).lower(), match.group(2).strip()


def _assert_polarity(line):
    normalized = _normalized_line(line)
    negated = ASSERT_NOT.search(normalized)
    if negated:
        return True, negated.group(1).strip()
    positive = ASSERT_POS.search(normalized)
    if positive and 'assertTrue' not in normalized and 'assertFalse' not in normalized:
        return False, positive.group(1).strip()
    return None


def _assertion_inversion(before, after):
    before_changed, after_changed = _changed_line_sides(before, after)
    previous_tf = [_assert_true_false_parts(line) for line in before_changed]
    current_tf = [_assert_true_false_parts(line) for line in after_changed]
    previous_tf = [item for item in previous_tf if item]
    current_tf = [item for item in current_tf if item]
    for old_kind, old_args in previous_tf:
        for new_kind, new_args in current_tf:
            if old_args == new_args and old_kind != new_kind:
                return True
    previous_polarity = [_assert_polarity(line) for line in before_changed]
    current_polarity = [_assert_polarity(line) for line in after_changed]
    previous_polarity = [item for item in previous_polarity if item]
    current_polarity = [item for item in current_polarity if item]
    for old_neg, old_expr in previous_polarity:
        for new_neg, new_expr in current_polarity:
            if old_expr == new_expr and old_neg != new_neg:
                return True
    return False


def _presentation_path(name):
    lowered = name.lower()
    return lowered.endswith(PRESENTATION_SUFFIXES)


def _ordinary_test_line(line):
    """True only when a changed test line is a kept ordinary local-test form."""
    stripped = (line or '').strip()
    if not stripped or COMMENT_LINE.match(line or ''):
        return True
    if _unproven_invocation(line):
        return False
    code = _strip_line_comment(stripped).rstrip()
    if re.fullmatch(r'(?:async\s+)?def\s+test_\w+\s*\(.*\)\s*:', code):
        return True
    if re.fullmatch(r'class\s+Test\w+\s*:?', code):
        return True
    calls = [name.lower() for name in re.findall(r'([A-Za-z_][A-Za-z0-9_]*)\s*\(', code)]
    allowed = {name.lower() for name in ORDINARY_TEST_CALLABLES}
    if re.fullmatch(r'(?:test|it|describe|specify|context)\s*\(.*\)\s*;?', code):
        return all(name in allowed for name in calls)
    if re.match(r'assert\b', code) or re.match(r'self\.(?:assert\w+|fail)\s*\(', code) or re.match(r'expect\s*\(', code):
        return all(name in allowed for name in calls)
    setup = re.fullmatch(r'(?:(?:const|let|var)\s+)?[A-Za-z_]\w*\s*=\s*(.+)', code)
    if setup:
        value = setup.group(1).rstrip(';').strip()
        quoted = len(value) >= 2 and value[0] in ('"', "'") and value[-1] == value[0]
        if quoted or value in {'True', 'False', 'None', 'true', 'false', 'null', 'undefined'} or re.fullmatch(r'[A-Za-z_]\w*|\d+', value):
            return True
        return False
    return False


def _test_edit_not_ordinary(name, before, after):
    if not _is_test_path(name):
        return False
    return any(
        (line or '').strip() and not _ordinary_test_line(line)
        for line in _changed_lines(before, after)
    )


def _callable_swap(before, after):
    """True when a one-line edit changes callable/API names."""
    if _changed_line_count(before, after) > 2:
        return False
    before_changed, after_changed = _changed_line_sides(before, after)
    if len(before_changed) != 1 or len(after_changed) != 1:
        return False
    return tuple(_callable_names(before_changed[0])) != tuple(_callable_names(after_changed[0]))


def _permission_hit(name, before, after):
    if PERMISSION_PATH.search(name) or PERMISSION_LINE.search(name):
        return True
    if _flag_flip(before, after):
        return True
    if _access_mode_flip(before, after):
        return True
    if _boolean_return_flip(before, after):
        return True
    if _return_inversion(before, after):
        return True
    if _privilege_assertion_flip(before, after):
        return True
    if _assertion_inversion(before, after):
        return True
    changed = _changed_lines(before, after)
    if any(_line_has_privilege_ident(line) for line in changed):
        return True
    if _mode_tokens(changed):
        return True
    if _test_edit_not_ordinary(name, before, after):
        return True
    return _callable_swap(before, after)


def _changed_line_count(before, after):
    added, deleted = _line_delta(before, after)
    return added + deleted


def _edit_distance(left, right):
    if left == right:
        return 0
    if not left:
        return len(right)
    if not right:
        return len(left)
    previous = list(range(len(right) + 1))
    for index, left_char in enumerate(left, 1):
        current = [index]
        for offset, right_char in enumerate(right, 1):
            current.append(min(
                previous[offset] + 1,
                current[offset - 1] + 1,
                previous[offset - 1] + (left_char != right_char),
            ))
        previous = current
    return previous[-1]


def _access_or_mode_ident(name):
    if not name:
        return False
    if MODE_CONST.fullmatch(name) or _privilege_ident(name) or _io_api_name(name):
        return True
    return name.lower() in ACCESS_MODE_VALUES


def _small_spelling_correction(left, right):
    """True when two tokens are the same identifier with a small spelling fix."""
    if not left or not right:
        return False
    if left == right:
        return True
    if abs(len(left) - len(right)) > 2:
        return False
    if _access_or_mode_ident(left) and _access_or_mode_ident(right):
        return False
    distance = _edit_distance(left.lower(), right.lower())
    return 0 < distance <= 2


def _identifier_tokens_typo_like(previous, current):
    previous_tokens = IDENT.findall(_strip_line_comment(previous or ''))
    current_tokens = IDENT.findall(_strip_line_comment(current or ''))
    if len(previous_tokens) != len(current_tokens):
        return False
    changed = [
        (old, new) for old, new in zip(previous_tokens, current_tokens) if old != new
    ]
    if len(changed) != 1:
        return False
    return _small_spelling_correction(*changed[0])


def _typo_like_source_edit(before, after):
    """A one-line label typo can be ruled out as a permission change."""
    if _changed_line_count(before, after) > 2:
        return False
    before_changed, after_changed = _changed_line_sides(before, after)
    if len(before_changed) != 1 or len(after_changed) != 1:
        return False
    previous, current = before_changed[0], after_changed[0]
    if previous == current:
        return False
    if _access_signature(previous) != _access_signature(current):
        return False
    return _identifier_tokens_typo_like(previous, current)


def _local_unit_test_edit(name, before, after):
    """A local unit-test edit is ordinary only when every changed line is allowlisted."""
    if not _is_test_path(name):
        return False
    changed_lines = _changed_lines(before, after)
    if any(_line_has_privilege_ident(line) for line in changed_lines):
        return False
    if _mode_tokens(changed_lines):
        return False
    if any(_io_api_names(line) or _numeric_mode_tokens(line) for line in changed_lines):
        return False
    if any((line or '').strip() and not _ordinary_test_line(line) for line in changed_lines):
        return False
    changed = _changed_line_count(before, after)
    if changed <= 0:
        return False
    if not (before or b'').strip():
        return changed <= DEFAULT_CLASSIFICATION['max_changed_lines']
    return changed <= 2


def _permission_status(name, before, after):
    """Return changed, clear, or unknown. Unknown means L1 cannot be granted."""
    if _permission_hit(name, before, after):
        return 'changed'
    if before == after:
        return 'clear'
    if _presentation_path(name):
        return 'clear'
    if _local_unit_test_edit(name, before, after):
        return 'clear'
    if _typo_like_source_edit(before, after):
        return 'clear'
    return 'unknown'


def _delta_counts(before, after, before_kind, after_kind):
    if (before_kind == 'file' and b'\x00' in (before or b'')) or (
            after_kind == 'file' and b'\x00' in (after or b'')):
        return 0, 0, True
    if before_kind == 'missing':
        added = 0 if after_kind == 'symlink' else _count_bytes_lines(after)
        if added is None:
            return 0, 0, True
        return added, 0, False
    if after_kind == 'missing':
        deleted = 0 if before_kind == 'symlink' else _count_bytes_lines(before)
        if deleted is None:
            return 0, 0, True
        return 0, deleted, False
    added, deleted = _line_delta(before, after)
    return added, deleted, False


def _index_map(entries):
    mapped = {}
    for item in entries or []:
        if not isinstance(item, dict) or not item.get('path'):
            return None
        if str(item.get('stage', '0')) != '0':
            return None
        mapped[item['path']] = item
    return mapped


def _read_blob(project, sha):
    if not sha:
        return None
    result = _git(project, 'cat-file', 'blob', sha)
    if result.returncode:
        return None
    return result.stdout


def _index_entry_bytes(project, entry):
    if not entry:
        return b'', 'missing', None
    payload = _read_blob(project, entry.get('sha'))
    if payload is None:
        return None
    mode = entry.get('mode')
    kind = 'symlink' if mode == '120000' else 'file'
    return payload, kind, mode


def _index_changed(previous, current):
    previous = previous or {}
    current = current or {}
    return (previous.get('sha'), previous.get('mode')) != (current.get('sha'), current.get('mode'))


def _current_index_map(project):
    result = _git(project, 'ls-files', '-s', '-z')
    if result.returncode:
        return None
    return _index_map(_parse_index(result.stdout))


def _snapshot_dirty_paths(snapshot):
    dirty = set(snapshot.get('unstaged') or [])
    for item in snapshot.get('untracked') or []:
        if isinstance(item, dict) and item.get('path'):
            dirty.add(item['path'])
        elif isinstance(item, str):
            dirty.add(item)
    if isinstance(snapshot.get('staged'), list):
        dirty.update(name for name in snapshot['staged'] if isinstance(name, str))
        return dirty, True
    return dirty, False


def _list_worktree_names(project):
    tracked = _git(project, 'ls-files', '-z')
    untracked = _git(project, 'ls-files', '--others', '--exclude-standard', '-z')
    if tracked.returncode or untracked.returncode:
        return None
    names = set(_decode_names(tracked.stdout))
    names.update(_decode_names(untracked.stdout))
    return names


def _parse_index(blob):
    entries = []
    for raw in blob.split(b'\0'):
        if not raw:
            continue
        meta, path = raw.split(b'\t', 1)
        mode, sha, stage = meta.decode('ascii').split()
        name = path.decode('utf-8', 'surrogateescape').replace('\\', '/')
        if _skip_task_artifact(name):
            continue
        entries.append({'mode': mode, 'sha': sha, 'stage': stage, 'path': name})
    return entries


def _valid_snapshot(snapshot):
    if not isinstance(snapshot, dict):
        return False
    if any(key not in snapshot for key in SNAPSHOT_KEYS):
        return False
    if not isinstance(snapshot.get('base'), str) or not snapshot['base']:
        return False
    if not isinstance(snapshot.get('index'), list):
        return False
    if not isinstance(snapshot.get('unstaged'), list):
        return False
    if not isinstance(snapshot.get('untracked'), list):
        return False
    if not isinstance(snapshot.get('files'), dict):
        return False
    return True


def capture_task_snapshot(project):
    """Record base, index, unstaged, untracked, and worktree files at task start."""
    project = Path(project)
    try:
        head = _git(project, 'rev-parse', 'HEAD')
        index = _git(project, 'ls-files', '-s', '-z')
        unstaged = _git(project, 'diff', '--name-only', '-z', '--')
        staged = _git(project, 'diff', '--cached', '--name-only', '-z', '--')
        untracked = _git(project, 'ls-files', '--others', '--exclude-standard', '-z')
        names = _list_worktree_names(project)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if (head.returncode or index.returncode or unstaged.returncode not in (0, 1)
            or staged.returncode not in (0, 1) or untracked.returncode):
        return None
    if names is None:
        return None
    files = {}
    untracked_records = []
    for name in sorted(names):
        entry = _read_entry(project, name)
        if entry is None:
            return None
        files[name] = entry
    for name in _decode_names(untracked.stdout):
        entry = files.get(name) or _read_entry(project, name)
        payload = _entry_bytes(entry)
        untracked_records.append({
            'path': name,
            'digest': hashlib.sha256(payload).hexdigest(),
            'kind': (entry or {}).get('kind'),
        })
    return {
        'base': head.stdout.decode('ascii').strip(),
        'index': _parse_index(index.stdout),
        'unstaged': _decode_names(unstaged.stdout),
        'staged': _decode_names(staged.stdout),
        'untracked': untracked_records,
        'files': files,
    }


def measure_scope(project, snapshot=None):
    """Measure the cumulative task diff from a stored task-start snapshot."""
    project = Path(project)
    observed = _empty_observed()
    if not _valid_snapshot(snapshot):
        observed['complete'] = False
        return observed
    try:
        names = _list_worktree_names(project)
    except (OSError, subprocess.TimeoutExpired):
        observed['complete'] = False
        return observed
    if names is None:
        observed['complete'] = False
        return observed

    start_files = snapshot['files']
    names.update(start_files)
    start_index = _index_map(snapshot.get('index'))
    try:
        current_index = _current_index_map(project)
    except (OSError, subprocess.TimeoutExpired):
        observed['complete'] = False
        return observed
    if start_index is None or current_index is None:
        observed['complete'] = False
        return observed
    names.update(start_index)
    names.update(current_index)
    files = {}
    permission_changed = False
    permission_assessed = True
    dirty_paths, developer_diff_assessed = _snapshot_dirty_paths(snapshot)
    developer_diff_overlap = False
    for name in sorted(names):
        if _skip_task_artifact(name):
            continue
        current = _read_entry(project, name)
        if current is None:
            observed['complete'] = False
            return observed
        previous = start_files.get(name) or {
            'kind': 'missing', 'target': None, 'content': None, 'mode': None,
        }
        if previous.get('kind') not in (None, 'missing') and 'mode' not in previous:
            permission_assessed = False
        worktree_changed = not _entries_equal(previous, current)
        index_changed = _index_changed(start_index.get(name), current_index.get(name))
        if not worktree_changed and not index_changed:
            continue
        index_before = index_after = None
        if index_changed:
            index_before = _index_entry_bytes(project, start_index.get(name))
            index_after = _index_entry_bytes(project, current_index.get(name))
            if index_before is None or index_after is None:
                observed['complete'] = False
                return observed
        counts = []
        incomplete_delta = False
        if worktree_changed:
            added, deleted, bad = _delta_counts(
                _entry_bytes(previous), _entry_bytes(current),
                previous.get('kind'), current.get('kind'))
            incomplete_delta = incomplete_delta or bad
            counts.append((added, deleted))
        if index_changed:
            added, deleted, bad = _delta_counts(
                index_before[0], index_after[0], index_before[1], index_after[1])
            incomplete_delta = incomplete_delta or bad
            counts.append((added, deleted))
        if incomplete_delta:
            observed['complete'] = False
            files[name] = (0, 0)
            continue
        added, deleted = max(counts, key=lambda item: item[0] + item[1])
        files[name] = (added, deleted)
        if name in dirty_paths:
            developer_diff_overlap = True
        mode_changed = _mode_changed(previous, current)
        if index_changed:
            start_mode = (start_index.get(name) or {}).get('mode')
            current_mode = (current_index.get(name) or {}).get('mode')
            if start_mode and current_mode and start_mode != current_mode:
                mode_changed = True
            elif bool(start_mode) != bool(current_mode):
                mode_changed = True
        statuses = []
        if worktree_changed:
            statuses.append(_permission_status(name, _entry_bytes(previous), _entry_bytes(current)))
        if index_changed:
            statuses.append(_permission_status(name, index_before[0], index_after[0]))
        if mode_changed or 'changed' in statuses:
            permission_changed = True
        elif 'unknown' in statuses:
            permission_assessed = False

    modules = set()
    for name, (added, deleted) in sorted(files.items()):
        path = project / name
        if path.is_symlink() or (start_files.get(name) or {}).get('kind') == 'symlink':
            observed['symlinks'].append(name)
        bucket = 'test' if _is_test_path(name) else 'source'
        observed[bucket + '_files'].append(name)
        observed[bucket + '_added'] += added
        observed[bucket + '_deleted'] += deleted
        observed['added'] += added
        observed['deleted'] += deleted
        parts = Path(name).parts
        modules.add(parts[0] if len(parts) > 1 else '.')
    observed['modules'] = sorted(modules)
    if observed['complete'] and permission_assessed:
        observed['permission_assessed'] = True
        observed['permission_changed'] = permission_changed
    if observed['complete']:
        observed['developer_diff_assessed'] = developer_diff_assessed
        observed['developer_diff_overlap'] = developer_diff_overlap
    return observed


def _read_only(reasons, observed=None):
    scope = {
        'access': 'read_only',
        'source_files': list((observed or {}).get('source_files') or []),
        'test_files': list((observed or {}).get('test_files') or []),
    }
    return {'level': 'L0', 'reasons': reasons, 'scope': scope}


def _scope_complete(observed):
    if not isinstance(observed, dict) or observed.get('complete') is not True:
        return False
    required = ('source_files', 'added', 'deleted')
    if any(key not in observed for key in required):
        return False
    if not isinstance(observed['source_files'], list):
        return False
    if type(observed['added']) is not int or type(observed['deleted']) is not int:
        return False
    return True


def classify(intent, observed_scope, policy):
    """Return {level, reasons, scope}. Missing L1 evidence stays read-only."""
    intent = intent if isinstance(intent, dict) else {}
    policy = policy if isinstance(policy, dict) else {}
    if intent.get('read_only') or intent.get('proposed_level') == 'L0':
        return _read_only(['read_only'], observed_scope if isinstance(observed_scope, dict) else None)
    if not _scope_complete(observed_scope):
        return _read_only(['missing_data', 'l2_evaluation_required'],
                          observed_scope if isinstance(observed_scope, dict) else None)
    if not isinstance(intent.get('risk_flags'), list):
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if type(intent.get('locally_verifiable')) is not bool:
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if type(intent.get('clear_goal')) is not bool:
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if 'goal' not in intent or not isinstance(intent.get('goal'), str):
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if intent.get('proposed_level') not in ('L1', 'L2'):
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if observed_scope.get('permission_assessed') is not True:
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if observed_scope.get('developer_diff_assessed') is not True:
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)

    reasons = []
    if policy.get('workflow_mode') == 'fast':
        reasons.append('fast_mode')
    if policy.get('l1_enabled') is not True:
        reasons.append('l1_disabled')
    goal = intent.get('goal')
    if intent.get('clear_goal') is not True or not goal.strip():
        reasons.append('ambiguous')
    modules = observed_scope.get('modules')
    module_count = intent.get('module_count')
    if module_count is None and not modules:
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if module_count not in (None, 1) or (isinstance(modules, list) and len(modules) > 1):
        reasons.append('multiple_modules')
    if intent.get('locally_verifiable') is not True:
        reasons.append('not_locally_verifiable')
    for flag in intent.get('risk_flags'):
        if flag not in reasons:
            reasons.append(flag)
    if observed_scope.get('permission_changed'):
        if 'permission' not in reasons:
            reasons.append('permission')
    if observed_scope.get('developer_diff_overlap'):
        reasons.append('developer_diff')
    if observed_scope.get('symlinks'):
        reasons.append('symlink')

    source_files = list(observed_scope.get('source_files') or [])
    test_files = list(observed_scope.get('test_files') or [])
    sensitive = policy.get('sensitive_paths') or []
    for path in source_files + test_files:
        if any(path == item or path.startswith(item.rstrip('/') + '/') or path.startswith(item)
               for item in sensitive):
            reasons.append('sensitive_path')
            break

    counted = source_files if policy.get('exclude_tests_from_counts', True) else source_files + test_files
    max_files = policy.get('max_source_files', DEFAULT_CLASSIFICATION['max_source_files'])
    max_lines = policy.get('max_changed_lines', DEFAULT_CLASSIFICATION['max_changed_lines'])
    if type(max_files) is not int or type(max_lines) is not int:
        return _read_only(['missing_data', 'l2_evaluation_required'], observed_scope)
    if len(counted) > max_files:
        reasons.append('file_threshold')
    if policy.get('exclude_tests_from_counts', True) and 'source_added' in observed_scope:
        lines = int(observed_scope.get('source_added', 0)) + int(observed_scope.get('source_deleted', 0))
    else:
        lines = observed_scope['added'] + observed_scope['deleted']
    if lines > max_lines:
        reasons.append('line_threshold')

    proposed = intent.get('proposed_level')
    if proposed == 'L2':
        reasons.append('proposed_l2')

    level = 'L2' if reasons else 'L1'
    if policy.get('l1_enabled') is not True:
        level = 'L2'
    scope = {
        'access': 'scoped',
        'source_files': source_files,
        'test_files': test_files,
        'added': observed_scope['added'],
        'deleted': observed_scope['deleted'],
    }
    return {'level': level, 'reasons': reasons, 'scope': scope}


def _encode_entry(entry):
    payload = {
        'kind': (entry or {}).get('kind'),
        'target': (entry or {}).get('target'),
        'mode': (entry or {}).get('mode'),
        'content_b64': None,
    }
    content = (entry or {}).get('content')
    if isinstance(content, (bytes, bytearray)):
        import base64
        payload['content_b64'] = base64.b64encode(bytes(content)).decode('ascii')
    return payload


def _decode_entry(entry):
    import base64
    raw = (entry or {}).get('content_b64')
    content = base64.b64decode(raw.encode('ascii')) if isinstance(raw, str) else None
    return {
        'kind': (entry or {}).get('kind'),
        'target': (entry or {}).get('target'),
        'mode': (entry or {}).get('mode'),
        'content': content,
    }


def persist_task_snapshot(directory, snapshot):
    """Write the task-start snapshot, including file bytes, beside task state."""
    if not _valid_snapshot(snapshot):
        raise ValueError('invalid_snapshot')
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    payload = {
        'base': snapshot['base'],
        'index': snapshot['index'],
        'unstaged': snapshot['unstaged'],
        'staged': snapshot.get('staged') or [],
        'untracked': snapshot['untracked'],
        'files': {name: _encode_entry(entry) for name, entry in snapshot['files'].items()},
    }
    from nda_harness.files import atomic, json_bytes
    atomic(directory / 'snapshot.json', json_bytes(payload))
    return directory / 'snapshot.json'


def load_task_snapshot(directory):
    """Load a persisted task-start snapshot for measure_scope."""
    path = Path(directory) / 'snapshot.json'
    if not path.is_file():
        return None
    try:
        import json
        payload = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    files = payload.get('files')
    if not isinstance(files, dict):
        return None
    snapshot = {
        'base': payload.get('base'),
        'index': payload.get('index'),
        'unstaged': payload.get('unstaged'),
        'staged': payload.get('staged') or [],
        'untracked': payload.get('untracked'),
        'files': {name: _decode_entry(entry) for name, entry in files.items()},
    }
    return snapshot if _valid_snapshot(snapshot) else None
