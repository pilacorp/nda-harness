"""Stage and roll back an isolated OpenCode profile, tracking individual files."""
import hashlib
import json
import os
import sys
from pathlib import Path

PLUGIN_SPEC = "@openviking/opencode-plugin@2026.12.25"
PLUGIN_PREFIX = "@openviking/opencode-plugin"
DECISION_PLUGIN_REL = "nda/plugins/nda-decision"


def plugin_name(item):
    if isinstance(item, str):
        return item
    if isinstance(item, dict):
        return str(item.get("package") or "")
    if isinstance(item, list) and item:
        return str(item[0])
    return ""


def is_openviking_plugin(item):
    name = plugin_name(item)
    return name == PLUGIN_PREFIX or name.startswith(PLUGIN_PREFIX + "@")


def merge_plugins(current, incoming):
    merged = list(current or [])
    have_openviking = any(is_openviking_plugin(item) for item in merged)
    for item in incoming or []:
        if item in merged:
            continue
        if is_openviking_plugin(item) and have_openviking:
            continue
        merged.append(item)
        if is_openviking_plugin(item):
            have_openviking = True
    return merged


def strip_direct_openviking_mcp(config):
    mcp = config.get("mcp")
    if not isinstance(mcp, dict):
        return
    servers = mcp.get("servers")
    if isinstance(servers, dict):
        servers.pop("openviking", None)
        mcp["servers"] = servers
    mcp.pop("openviking", None)
    if not mcp.get("servers") and set(mcp) <= {"servers"}:
        config.pop("mcp", None)
    else:
        config["mcp"] = mcp


def migrate_legacy(config):
    plugins = list(config.get("plugins") or [])
    legacy = config.pop("plugin", None)
    if isinstance(legacy, list):
        plugins = merge_plugins(plugins, legacy)
    if plugins:
        config["plugins"] = plugins
    strip_direct_openviking_mcp(config)
    return config


def merge(dst, src):
    out = migrate_legacy(dict(dst))
    for key, value in src.items():
        if key in {"providers", "agents", "mcp"} and isinstance(value, dict):
            current = dict(out.get(key) or {})
            if key == "mcp":
                servers = dict((current.get("servers") or {}))
                servers.update((value.get("servers") or {}))
                current["servers"] = servers
                for nested_key, nested_val in value.items():
                    if nested_key != "servers":
                        current[nested_key] = nested_val
                out[key] = current
            elif key == "providers":
                for provider_id, provider in value.items():
                    existing = current.get(provider_id)
                    if isinstance(existing, dict) and isinstance(provider, dict):
                        merged_provider = dict(provider)
                        merged_provider.update(existing)
                        if existing.get("models"):
                            merged_provider["models"] = existing["models"]
                        if existing.get("settings") or provider.get("settings"):
                            settings = dict(provider.get("settings") or {})
                            settings.update(existing.get("settings") or {})
                            merged_provider["settings"] = settings
                        current[provider_id] = merged_provider
                    else:
                        current[provider_id] = provider
                out[key] = current
            else:
                for nested_key, nested_val in value.items():
                    current.setdefault(nested_key, nested_val)
                out[key] = current
        elif key in {"policies", "permissions"}:
            current = list(out.get(key) or [])
            for item in value:
                if item not in current:
                    current.append(item)
            out[key] = current
        elif key == "skills":
            current = list(out.get(key) or [])
            for item in value:
                if item not in current:
                    current.append(item)
            out[key] = current
        elif key == "plugins":
            out[key] = merge_plugins(out.get(key) or [], value)
        elif key == "model" and out.get("model"):
            continue
        else:
            out[key] = value
    strip_direct_openviking_mcp(out)
    return out


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, indent=2) + "\n").encode()


def main(action, home, project):
    pack = Path(__file__).resolve().parents[1]
    roots = [Path(home).resolve() / ".config/opencode"]
    if project:
        roots.append(Path(project).resolve() / ".opencode")
    manifest = roots[0] / "nda-opencode-pack.manifest.json"
    if any(root.resolve() != root for root in roots) or manifest.is_symlink():
        sys.exit("Refusing symlinked profile")
    files = {}
    for folder in (pack / "agents", pack / "commands", pack / "skills",
                   pack / "vendor/superpowers/skills"):
        for src in folder.rglob("*"):
            if src.is_file() and "__pycache__" not in src.parts:
                files[str(src.relative_to(folder.parent))] = src.read_bytes()
    plugin_files = {}
    plugin_root = pack / "plugins" / "nda-decision"
    if plugin_root.is_dir():
        for src in plugin_root.rglob("*"):
            if src.is_file() and "__pycache__" not in src.parts:
                plugin_files[f"{DECISION_PLUGIN_REL}/{src.relative_to(plugin_root)}"] = src.read_bytes()

    if manifest.exists():
        state = json.loads(manifest.read_text())
        if state.get("roots") != list(map(str, roots)):
            sys.exit("Profile or project differs from the original install")
        changes = []
        for index, name, checksum, original in state["entries"]:
            root = roots[index]
            path = root / name
            known = set(files) | set(plugin_files) | {"opencode.json"}
            if name not in known or path.resolve() != path:
                sys.exit(f"Unexpected staged path: {path}")
            if not path.is_file() or digest(path.read_bytes()) != checksum:
                sys.exit(f"Modified staged file. Preserve edits before rollback: {path}")
            changes.append((path, original))
        if action == "setup":
            print("Pack already staged. Remove before upgrading.")
            return
        for path, original in changes:
            if original is None:
                path.unlink()
            else:
                path.write_bytes(original.encode())
        manifest.unlink()
        print("Removed staged files and restored original configuration.")
        return
    if action == "remove":
        print("No pack manifest. Nothing removed.")
        return

    template = json.loads((pack / "templates/opencode.jsonc").read_text())
    pending = {}
    entries = []
    for index, root in enumerate(roots):
        config = root / "opencode.json"
        if config.is_symlink():
            sys.exit("Refusing symlinked configuration")
        original = config.read_bytes().decode() if config.exists() else None
        settings = template.copy() if not index else {
            key: template[key] for key in ("$schema", "default_agent")
        }
        settings["skills"] = [str(root / "skills")]
        merged = merge(json.loads(original) if original is not None else {}, settings)
        staged_files = dict(files)
        if index == 0:
            staged_files.update(plugin_files)
        for name, data in {**staged_files, "opencode.json": encode(merged)}.items():
            path = root / name
            if path.resolve() != path or (path != config and path.exists()):
                sys.exit(f"Refusing to overwrite existing file: {path}")
            pending[path] = data
            entries.append([index, name, digest(data), original if path == config else None])

    os.umask(0o077)
    for path, data in pending.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    manifest.write_bytes(encode({"roots": list(map(str, roots)), "entries": entries}))
    print("Staged NDA OpenCode pack in isolated profile.")


if __name__ == "__main__":
    main(*sys.argv[1:])
