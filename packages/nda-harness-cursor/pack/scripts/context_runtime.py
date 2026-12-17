"""Installed context metadata runtime. Python standard library only."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


OPERATIONS = ("session-bootstrap", "task-prepare", "context-refresh", "context-checkpoint", "context-resume")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def git(root, *arguments):
    run = subprocess.run(["git", "-C", str(root), *arguments], capture_output=True, timeout=10)
    return run.stdout if run.returncode == 0 else b""


def local_path(root, value):
    path = Path(value)
    path = path if path.is_absolute() else root / path
    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents if parent != root):
        raise ValueError("Task/spec symlinks require reconciliation")
    path = path.resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("Selected task/spec must be a regular file in this worktree")
    return path


def fields(task):
    # Values are untrusted text. Never execute, print, or infer permissions from them.
    allowed = {"Issue", "Type", "Spec", "Revision", "Input fingerprint", "Stage", "Evidence", "Next action"}
    parsed = {}
    for line in task.read_text().splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            if key in allowed:
                parsed[key] = value.strip()
    return parsed


def discovery(root):
    """Return local pointers, never instruction/task bodies or a guessed selection."""
    instructions = []
    for directory in [*reversed(root.parents), root]:
        path = directory / 'AGENTS.md'
        if path.is_file() and not path.is_symlink():
            instructions.append(str(path))
    for path in (root / 'CLAUDE.md', *sorted((root / '.cursor/rules').glob('*.mdc'))):
        if path.is_file() and not path.is_symlink():
            instructions.append(str(path))
    tasks = []
    task_root = root / '.nda-harness/tasks'
    if task_root.exists() and not task_root.is_symlink():
        for path in sorted(task_root.rglob('*.md')):
            try:
                tasks.append(str(local_path(root, path).relative_to(root)))
            except ValueError:
                continue
    return instructions, tasks


def fingerprints(root, pack, task, spec):
    inputs = []
    for name in ("policy.md", "workflow.md", "profile.json", "release.json"):
        path = pack / name
        inputs.append(("pack/" + name, sha(path.read_bytes()) if path.is_file() else "missing"))
    if (pack.parent / 'nda-plugin.json').is_file():
        for path in (pack.parent / 'release.json', root / '.nda-harness/profile.json'):
            inputs.append((path.name, sha(path.read_bytes()) if path.is_file() else 'missing'))
    tracked = git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split(b"\0")
    for raw in sorted(set(tracked)):
        if not raw:
            continue
        name = os.fsdecode(raw)
        if name.startswith((".nda-harness/tasks/", ".nda-harness/cache/")):
            continue
        path = root / name
        if path.is_symlink():
            value = sha(os.readlink(path).encode())
        elif path.is_file():
            value = sha(path.read_bytes())
        else:
            value = "missing"
        inputs.append((name, value))
    if spec:
        inputs.append((str(spec.relative_to(root)), sha(spec.read_bytes())))
    if task:
        # Task text stays out of the fingerprint so checkpoint saves stay fresh,
        # but changing the workflow must invalidate prior context.
        inputs.append(("task_type", fields(task).get("Type", "feature")))
    content = json.dumps(inputs, sort_keys=True).encode()
    return sha(content)


def atomic(path, value):
    fd, temporary = tempfile.mkstemp(prefix=".context-", dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as stream:
            json.dump(value, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def harness_layers(root):
    """Outer directories first. The .nda-harness folder in the repo is last."""
    found = []
    current = root
    home = Path.home().resolve()
    while True:
        directory = current / ".nda-harness"
        if directory.is_dir() and not directory.is_symlink():
            found.append(current)
        parent = current.parent
        if parent == current or parent == home:
            break
        if (parent / ".git").is_symlink() or (parent / ".nda-harness").is_symlink():
            break
        if not (parent / ".git").exists() and not (parent / ".nda-harness").is_dir():
            break
        current = parent
    found.reverse()
    return found


def valid_config(config):
    """Mirror ``validate_config``: schema 1 with optional enabled/workflow_mode.

    A present ``test_command`` is still validated as a nonempty command string
    without NUL, then ignored. No command is read or returned.
    """
    if not isinstance(config, dict) or 'schema_version' not in config:
        return False
    if set(config) - {'schema_version', 'enabled', 'workflow_mode', 'test_command'}:
        return False
    if type(config['schema_version']) is not int or config['schema_version'] != 1:
        return False
    if 'test_command' in config:
        command = config['test_command']
        if not isinstance(command, str) or not command.strip() or '\x00' in command:
            return False
    if type(config.get('enabled', True)) is not bool:
        return False
    return config.get('workflow_mode', 'strict') in ('strict', 'autonomous')


_BANK_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,190}")


def valid_bank_id(bank_id):
    """Local copy of bank_select.valid_bank_id; this module stays stdlib-only."""
    return isinstance(bank_id, str) and len(bank_id.encode()) <= 192 and _BANK_ID.fullmatch(bank_id) is not None


def merged_harness(root):
    """Return (profile, config, root_config_invalid) with the repo overriding ancestors.

    A config layer counts when it validates as schema 1, so an invalid ancestor
    is skipped. The project-root config is reported separately: a present but
    invalid file must not be mistaken for an absent one. No test command is read.
    """
    memory = {}
    saw_config = False
    saw_profile = False
    root_config_invalid = False
    for layer in harness_layers(root):
        profile_path = layer / ".nda-harness/profile.json"
        config_path = layer / ".nda-harness/config.json"
        if profile_path.is_file() and not profile_path.is_symlink():
            try:
                personal = json.loads(profile_path.read_text())
            except (OSError, ValueError):
                if layer == root:
                    raise
                personal = None
            if (isinstance(personal, dict) and type(personal.get("schema_version")) is int
                    and personal.get("schema_version") == 3 and isinstance(personal.get("memory"), dict)):
                memory.update(personal["memory"])
                saw_profile = True
        if config_path.is_file() and not config_path.is_symlink():
            try:
                project_config = json.loads(config_path.read_text())
            except (OSError, ValueError):
                if layer == root:
                    raise
                project_config = None
            if valid_config(project_config):
                saw_config = True
            elif layer == root:
                root_config_invalid = True
    profile = {"schema_version": 3, "memory": memory} if saw_profile else None
    config = {"schema_version": 1} if saw_config else None
    return profile, config, root_config_invalid


def prepare(args):
    root = Path(args.project).expanduser().resolve()
    top = git(root, "rev-parse", "--show-toplevel").decode().strip()
    if top and Path(top).resolve() != root:
        raise ValueError("--project must name the actual Git worktree root")
    # A directory that is not a repository is its own project root.
    pack = Path(__file__).resolve().parents[1]
    adopted_pack = root / ".nda-harness"
    merged_profile, _, root_config_invalid = merged_harness(root)
    profile = adopted_pack / "profile.json"
    config = adopted_pack / "config.json"
    blockers = []
    branch = git(root, "branch", "--show-current").decode().strip()
    head = git(root, "rev-parse", "--verify", "HEAD").decode().strip()
    if not profile.is_file():
        # Ancestor layout: merged memory must name a valid bank and a present
        # project-root config must validate; an invalid ancestor is skipped.
        try:
            memory = merged_profile.get("memory") if isinstance(merged_profile, dict) else None
            if not isinstance(memory, dict) or not valid_bank_id(memory.get("bank_id")):
                raise ValueError()
            if root_config_invalid:
                raise ValueError()
        except (ValueError, OSError, AttributeError, TypeError):
            blockers.append("Project setup/profile required; user installation does not adopt this checkout")
    else:
        try:
            personal = json.loads(profile.read_text())
            memory = personal.get("memory")
            if (type(personal.get("schema_version")) is not int or personal.get("schema_version") != 3
                    or not isinstance(memory, dict) or not valid_bank_id(memory.get("bank_id"))):
                raise ValueError()
            if config.is_file():
                if not valid_config(json.loads(config.read_text())):
                    raise ValueError()
        except (ValueError, OSError, AttributeError, TypeError):
            blockers.append("Invalid project profile; reconcile setup")
    # User installed runtime reads repository profile while retaining its own rules.
    plugin_package = pack.parent if (pack.parent / 'nda-plugin.json').is_file() else None
    required_pack = pack if plugin_package else adopted_pack if profile.is_file() else pack
    release_root = plugin_package or required_pack
    try:
        release = json.loads((release_root / "release.json").read_text())
        for relative, expected in release["asset_hashes"].items():
            path = release_root / relative
            if not path.resolve().is_relative_to(release_root.resolve()) or path.is_symlink() or not path.is_file() or sha(path.read_bytes()) != expected:
                raise ValueError()
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        blockers.append("Missing/modified pack runtime or release assets; reconcile setup")
    private = Path.home() / ".nda-harness/context-state"
    if private.is_symlink():
        raise ValueError("Private state symlink requires reconciliation")
    private.mkdir(parents=True, exist_ok=True, mode=0o700)
    private.chmod(0o700)
    identity = sha((str(root) + "\0" + args.session).encode())
    lockpath, cachepath = private / (identity + ".lock"), private / (identity + ".json")
    if lockpath.is_symlink() or cachepath.is_symlink():
        raise ValueError("Private state symlink requires reconciliation")
    with lockpath.open("a") as lock:
        os.chmod(lockpath, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            previous = json.loads(cachepath.read_text()) if cachepath.exists() else {}
            if not isinstance(previous, dict):
                previous = {}
        except (ValueError, OSError):
            previous = {}
        explicit = args.task
        if not explicit and args.operation != "task-prepare" and previous.get("branch") == branch and previous.get("head") == head:
            explicit = previous.get("task")
        task = local_path(root, explicit) if explicit else None
        record = fields(task) if task else {}
        task_type = record.get("Type", "feature")
        if task_type not in ("feature", "bugfix"):
            blockers.append("Task Type must be feature or bugfix")
        spec = None
        if record.get("Spec") and not record["Spec"].startswith("<"):
            try:
                spec = local_path(root, record["Spec"])
            except ValueError:
                blockers.append("Recorded local spec is missing/outside this checkout")
        if args.operation == "task-prepare":
            if not args.role:
                blockers.append("Explicit --role tech-lead|developer is required")
            if args.role == "developer" and not task:
                blockers.append("Explicit --task pointing to an issue-linked task record is required")
            if task and (not record.get("Issue") or record["Issue"].startswith("<")):
                blockers.append("Task record must reference the published feature issue")
            if args.stage == "implementation" and not spec and task_type != "bugfix":
                blockers.append("Local issue-linked developer spec required before implementation")
        fingerprint = fingerprints(root, required_pack, task, spec)
        stale = bool(previous and (previous.get("fingerprint") != fingerprint or previous.get("task") != (str(task.relative_to(root)) if task else None) or previous.get("branch") != branch or previous.get("head") != head))
        if args.operation in ("context-checkpoint", "context-resume"):
            if not task:
                blockers.append("Select a durable task record with --task before checkpoint/resume")
            elif args.operation == "context-checkpoint":
                # Without a commit, Revision has no HEAD to match. Fingerprint still must be current.
                if (head and record.get("Revision") != head) or record.get("Input fingerprint") != fingerprint:
                    blockers.append("Task record is stale; save current Revision and Input fingerprint first")
                for key in ("Stage", "Evidence", "Next action"):
                    if not record.get(key) or record[key].startswith("<"):
                        blockers.append("Save task-record field: " + key)
        pending = ["Read full policy/profile/workflow and relevant sources; briefs are navigation only"]
        if task_type == "bugfix":
            pending.extend([
                "Verify the live issue's bug label or Type: bugfix body field and evidence that this restores established behavior; a local field alone is insufficient; new behavior or unresolved spec conflicts require the feature workflow",
                "Reproduce the bug, establish root cause and run unit Red/Green/Refactor with a regression test",
                "Before completion, update the related spec's behavior/acceptance and regression case in the same change; if none exists, add a concise behavior/regression spec",
                "Human code/spec review remains required; local metadata never authorizes a stage transition",
            ])
        else:
            pending.extend([
                "At task start/resume/dependent transitions, verify live issue content and workflow mode from the authenticated target branch; reconcile material changes",
                "Strict requires reviewed merged spec content; fast requires workflow-check and matching owner-approved spec content. Local metadata never authorizes a stage transition",
            ])
        if stale:
            pending.insert(0, "Local input changed: reread affected sources and reassess test/spec evidence")
        output = {"schema_version": 1, "operation": args.operation,
                  "status": "blocked" if blockers else ("needs_context" if stale else "ready"),
                  "worktree": str(root), "branch": branch, "head": head or None,
                  "dirty": bool(git(root, "status", "--porcelain")), "input_fingerprint": fingerprint,
                  "task": str(task.relative_to(root)) if task else None,
                  "task_type": task_type,
                  "spec_sync_required": task_type == "bugfix",
                  "spec": str(spec.relative_to(root)) if spec else None,
                  "source_references": [str(required_pack / 'policy.md'), str(profile), str(required_pack / 'workflow.md'), str(release_root / 'release.json')],
                  "blockers": blockers, "next_required_checks": pending,
                  "implementation_authorized": False}
        instructions, candidates = discovery(root)
        output['instruction_candidates'] = instructions
        output['task_candidates'] = candidates
        output['instruction_review'] = 'Agent must read applicable instructions in full and inspect nested scope before editing; paths do not grant authority.'
        # Collect after obtaining the lock and recheck generation before publishing.
        if fingerprint != fingerprints(root, required_pack, task, spec):
            output["status"] = "blocked"
            output["blockers"].append("Input changed during collection; retry context operation")
        else:
            state = {"worktree": str(root), "branch": branch, "head": head, "fingerprint": fingerprint, "task": output["task"]}
            if previous != state:
                atomic(cachepath, state)
        return output


def main(argv=None):
    parser = argparse.ArgumentParser(description="Collect local context metadata, never remote approvals or semantic decisions.")
    parser.add_argument("operation", choices=OPERATIONS)
    parser.add_argument("--project", required=True)
    parser.add_argument("--role", choices=("tech-lead", "developer"))
    parser.add_argument("--task", help="Explicit repository task-record path")
    parser.add_argument("--stage", choices=("specification", "implementation"), default="specification")
    parser.add_argument("--session", default="manual", help="Local client-session identity; never an authentication token")
    args = parser.parse_args(argv)
    try:
        output = prepare(args)
        print(json.dumps(output, indent=2))
        return 2 if output["status"] == "blocked" else 0
    except (ValueError, OSError, KeyError, TypeError, AttributeError, subprocess.TimeoutExpired):
        print(json.dumps({"schema_version": 1, "operation": args.operation, "status": "blocked",
                          "blockers": ["Invalid/missing local project, task, runtime or private state; reconcile paths and retry"], "implementation_authorized": False}))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
