"""Check and sync the DSH Desktop runtime from the shared Python source."""
import argparse
import json
from pathlib import Path
import shutil
import sys

RUNTIME_MODULES = (
    'bank_select.py',
    'files.py',
    'hooks.py',
    'patch_integration.py',
    'project.py',
    'skill_lock.py',
    'task_policy.py',
    'task_state.py',
    'workflow.py')
RUNTIME_FILES = ('__init__.py',) + RUNTIME_MODULES
DSH_INIT = '"""Bundled NDA Harness workflow runtime for the DSH plugin."""\n'
SKIP_DIR_NAMES = {'__pycache__', '.git', 'profile', 'profiles'}
SKIP_FILE_NAMES = {
    'profile.json', 'credentials.json', 'credentials', '.env',
}
SKIP_SUFFIXES = {'.pyc', '.pyo', '.pyd'}
FORBIDDEN_MARKERS = ('credential', 'secret', 'token', '.pem', '.key')
PACKAGE_EXPORTS = {
    '.': './index.js',
    './mcp': './mcp.js',
    './openviking': './openviking.js',
    './workflow': './workflow.js',
    './preset': './preset.js',
    './tool-policy': './tool-policy.js',
    './decision': './decision.js',
    './delegation': './delegation.js',
    './context': './context.js',
    './scheduler': './scheduler.js',
    './worktree-manager': './worktree-manager.js',
    './client': './client.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
}
PACKAGE_FILES = (
    'index.js',
    'mcp.js',
    'openviking.js',
    'workflow.js',
    'preset.js',
    'tool-policy.js',
    'decision.js',
    'delegation.js',
    'context.js',
    'scheduler.js',
    'worktree-manager.js',
    'runtime',
    'client.js',
    'cordis.patch.yml',
    'locale/*.json',
    'docs',
    'icon.svg',
    'production.js',
    'roles.js',
)


def _is_skipped_name(name):
    lowered = name.lower()
    if name in SKIP_DIR_NAMES or name in SKIP_FILE_NAMES or name.startswith('.'):
        return True
    if Path(name).suffix in SKIP_SUFFIXES:
        return True
    return any(marker in lowered for marker in FORBIDDEN_MARKERS)


def _iter_files(root, *, include_ignored=False):
    root = Path(root)
    if not root.is_dir():
        return
    for path in sorted(root.rglob('*')):
        if not include_ignored and any(
                _is_skipped_name(part) for part in path.relative_to(root).parts):
            continue
        if path.is_file() and not path.is_symlink():
            yield path


def check_runtime(source, destination):
    """Compare the DSH runtime copy with the shared source manifest.

    ``source`` is ``scripts/nda_harness``. ``destination`` is the
    ``nda_harness`` package directory inside the Desktop bundle. Returns a
    list of drift messages; an empty list means the copy is clean.
    """
    source, destination = Path(source), Path(destination)
    problems = []
    if not source.is_dir():
        return [f'missing source: {source}']
    if not destination.is_dir():
        return [f'missing destination: {destination}']

    expected = set(RUNTIME_FILES)
    extras = sorted(
        path.relative_to(destination).as_posix()
        for path in _iter_files(destination, include_ignored=True)
        if path.relative_to(destination).as_posix() not in expected
    )
    for name in extras:
        problems.append(f'extra: {name}')

    for name in RUNTIME_MODULES:
        src = source / name
        dst = destination / name
        if not src.is_file():
            problems.append(f'missing source: {name}')
            continue
        if not dst.is_file():
            problems.append(f'missing: {name}')
            continue
        if src.read_bytes() != dst.read_bytes():
            problems.append(f'content: {name}')

    init = destination / '__init__.py'
    if not init.is_file():
        problems.append('missing: __init__.py')
    elif init.read_text(encoding='utf-8') != DSH_INIT:
        problems.append('content: __init__.py')

    for path in _iter_files(destination, include_ignored=True):
        relative = path.relative_to(destination)
        if _is_skipped_name(path.name) and path.suffix not in SKIP_SUFFIXES:
            problems.append(f'forbidden: {relative.as_posix()}')
    return problems


def sync_runtime(source, destination):
    """Copy the DSH runtime manifest from source into destination.

    Cache, profile and credential files are never copied. ``dsh_bundle.py``
    stays in the checker package and is not part of the Desktop runtime.
    """
    source, destination = Path(source), Path(destination)
    if not source.is_dir():
        raise ValueError(f'DSH runtime source is missing: {source}')
    destination.mkdir(parents=True, exist_ok=True)
    for name in RUNTIME_MODULES:
        src = source / name
        if not src.is_file() or src.is_symlink():
            raise ValueError(f'DSH runtime source module is missing: {name}')
        target = destination / name
        target.write_bytes(src.read_bytes())
        target.chmod(0o644)
    init = destination / '__init__.py'
    init.write_text(DSH_INIT, encoding='utf-8')
    init.chmod(0o644)
    return destination


def _package_members(plugin):
    plugin = Path(plugin)
    members = []
    manifest = plugin / 'package.json'
    if manifest.is_file():
        members.append(manifest)
    for entry in PACKAGE_FILES:
        if entry.endswith('/*.json'):
            directory = plugin / entry.split('/', 1)[0]
            if directory.is_dir():
                members.extend(sorted(path for path in directory.glob('*.json') if path.is_file()))
            continue
        path = plugin / entry
        if path.is_file():
            members.append(path)
        elif path.is_dir():
            members.extend(_iter_files(path))
    return members


def assemble_bundle(plugin, destination):
    """Copy the Desktop plugin working tree into a temporary package directory.

    Untracked release files are included. Marketplace builder output is not
    used as the Desktop package.
    """
    plugin, destination = Path(plugin), Path(destination)
    if destination.exists() or destination.is_symlink():
        raise ValueError('Choose a new DSH package output directory.')
    destination.mkdir(parents=True)
    for path in _package_members(plugin):
        relative = path.relative_to(plugin)
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
    return destination


def check_bundle(package):
    """Validate a temporary Desktop package: manifest, patch, exports, assets, locale, runtime."""
    package = Path(package)
    problems = []
    manifest_path = package / 'package.json'
    patch_path = package / 'cordis.patch.yml'
    if not manifest_path.is_file():
        return ['missing: package.json']
    try:
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return ['content: package.json']
    if manifest.get('name') != '@local/nda-harness':
        problems.append('content: package.json name')
    if manifest.get('type') != 'module':
        problems.append('content: package.json type')
    exports = manifest.get('exports') or {}
    for key, value in PACKAGE_EXPORTS.items():
        if exports.get(key) != value:
            problems.append(f'content: export {key}')
        relative = value[2:] if value.startswith('./') else value
        if '*' not in relative and not (package / relative).is_file():
            problems.append(f'missing: {relative}')
    files = manifest.get('files') or []
    for entry in PACKAGE_FILES:
        if entry not in files:
            problems.append(f'missing: package files {entry}')
    bundle = ((manifest.get('dsh') or {}).get('bundle') or {})
    if bundle.get('patch') != './cordis.patch.yml':
        problems.append('content: dsh bundle patch')
    if not patch_path.is_file():
        problems.append('missing: cordis.patch.yml')
    else:
        patch = patch_path.read_text(encoding='utf-8')
        for row in ("'@local/nda-harness'", "'@local/nda-harness/mcp'", "'@local/nda-harness/openviking'",
                    "'@local/nda-harness/workflow'",
                    "'@local/nda-harness/tool-policy'", "'@local/nda-harness/preset'",
                    "'@local/nda-harness/delegation'",
                    "'@local/nda-harness/context'",
                    "'@local/nda-harness/worktree-manager'",
                    "'@deepseek-ai/dsh-agent-preset'"):
            if row not in patch:
                problems.append(f'content: cordis.patch.yml {row}')
    if not (package / 'icon.svg').is_file():
        problems.append('missing: icon.svg')
    for locale in ('en.json', 'vi.json'):
        path = package / 'locale' / locale
        if not path.is_file():
            problems.append(f'missing: locale/{locale}')
            continue
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            problems.append(f'content: locale/{locale}')
            continue
        if not isinstance(data.get('meta'), dict) or not data['meta'].get('title'):
            problems.append(f'content: locale/{locale}')
    runtime = package / 'runtime' / 'nda_harness'
    if not runtime.is_dir():
        problems.append('missing: runtime/nda_harness')
    else:
        source = Path(__file__).resolve().parent
        problems.extend(check_runtime(source, runtime))
    return problems


def _repo_root():
    return Path(__file__).resolve().parents[2]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('check', 'sync'))
    parser.add_argument('--source', type=Path)
    parser.add_argument('--destination', type=Path)
    parser.add_argument('--plugin', type=Path)
    args = parser.parse_args(argv)
    root = _repo_root()
    source = (args.source or root / 'scripts' / 'nda_harness').resolve()
    plugin = (args.plugin or root / 'plugin' / 'dsh').resolve()
    try:
        if args.mode == 'check':
            destination = (args.destination or plugin / 'runtime' / 'nda_harness').resolve()
            problems = check_runtime(source, destination)
            problems.extend(check_bundle(plugin) if destination == (plugin / 'runtime' / 'nda_harness').resolve() else [])
            if problems:
                print('\n'.join(problems), file=sys.stderr)
                return 1
            print('clean')
            return 0
        if not args.destination:
            parser.error('sync requires --destination pointing at a temporary runtime directory')
        destination = args.destination.resolve()
        live = (plugin / 'runtime' / 'nda_harness').resolve()
        if destination == live:
            parser.error('sync writes a temporary runtime directory, not the live plugin copy')
        sync_runtime(source, destination)
        problems = check_runtime(source, destination)
        if problems:
            print('\n'.join(problems), file=sys.stderr)
            return 1
        print(destination)
        return 0
    except (OSError, ValueError) as error:
        print(f'DSH bundle {args.mode} failed: {error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
