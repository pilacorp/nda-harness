#!/usr/bin/env python3
"""Pack integrity and isolated OpenCode checks for the NDA OpenCode pack."""

from __future__ import annotations

import json
import os
import pwd
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PACK = Path(__file__).resolve().parents[1]
REPO = PACK.parent
REAL_HOME = Path(pwd.getpwuid(os.getuid()).pw_dir)
SECRET_RE = re.compile(
    r"(sk-[A-Za-z0-9_-]{8,}|ovrk_[A-Fa-f0-9]{16,}|Bearer\s+[A-Za-z0-9._\-]{12,}"
    r"|api[_-]?key\s*[:=]\s*['\"][^'\"]+['\"])",
    re.IGNORECASE,
)
V1_KEYS = (
    '"permission"',
    '"small_model"',
    '"enabled_providers"',
    '"disabled_providers"',
)
PLUGIN_SPEC = "@openviking/opencode-plugin@2026.12.25"
DECISION_PLUGIN_ID = "nda-decision"
DECISION_PLUGIN_REL = "nda/plugins/nda-decision"
PLUGIN_LOAD_RE = re.compile(
    r"loading plugin.*@openviking/opencode-plugin@2026\.12\.25",
    re.IGNORECASE,
)
DECISION_LOAD_RE = re.compile(
    r"loading plugin.*nda-decision",
    re.IGNORECASE,
)
REQUIRED_FILES = (
    "README.md",
    "VERIFICATION.md",
    "templates/opencode.jsonc",
    "templates/env.example",
    "templates/spec.md",
    "templates/plan.md",
    "templates/task-report.md",
    "scripts/setup.sh",
    "scripts/diagnose.sh",
    "scripts/remove.sh",
    "agents/nda-orchestrator.md",
    "agents/nda-spec-author.md",
    "agents/nda-explorer.md",
    "agents/nda-developer.md",
    "agents/nda-reviewer.md",
    "commands/develop.md",
    "commands/review.md",
    "commands/verify.md",
    "skills/nda-develop/SKILL.md",
    "skills/nda-review/SKILL.md",
    "skills/nda-verify/SKILL.md",
    "docs/scenario-matrix.md",
    "docs/live-checklist.md",
    "docs/decision-plugin.md",
    "example/README.md",
    "example/normalize.py",
    "example/test_normalize.py",
    "vendor/superpowers/SOURCE.json",
    "plugins/nda-decision/package.json",
    "plugins/nda-decision/index.mjs",
    "plugins/nda-decision/lib/select.mjs",
    "plugins/nda-decision/lib/risk.mjs",
    "plugins/nda-decision/lib/jev.mjs",
    "plugins/nda-decision/lib/policy.mjs",
    "plugins/nda-decision/lib/workflow.mjs",
    "plugins/nda-decision/lib/sanitize.mjs",
    "plugins/nda-decision/lib/numbered-write.mjs",
    "plugins/nda-decision/lib/connection.mjs",
    "plugins/nda-decision/lib/routing.mjs",
    "tests/decision.test.mjs",
    "tests/numbered-write.test.mjs",
    "tests/model-routing.test.mjs",
    "docs/numbered-write-investigation.md",
    "docs/numbered-write-guard.md",
)


def run(cmd, *, cwd=None, env=None, check=False, timeout=None):
    return subprocess.run(
        cmd,
        cwd=cwd,
        env=env,
        text=True,
        capture_output=True,
        check=check,
        timeout=timeout,
        stdin=subprocess.DEVNULL,
    )


class FixtureGateway:
    def __init__(self):
        self.records = []
        records = self.records

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(length).decode("utf-8", "replace")
                records.append(
                    {
                        "path": self.path,
                        "auth": self.headers.get("authorization"),
                        "body": body,
                    }
                )
                if self.path.endswith("/systemone"):
                    payload = {
                        "answers": {
                            "level": {"choice": "L1", "confidence": 0.94},
                            "clarify": {"choice": "no", "confidence": 0.91},
                        }
                    }
                    data = json.dumps(payload).encode()
                    self.send_response(200)
                    self.send_header("content-type", "application/json")
                    self.send_header("content-length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                self.send_response(200)
                self.send_header("content-type", "text/event-stream; charset=utf-8")
                self.end_headers()
                chunks = [
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"role": "assistant"},
                                "finish_reason": None,
                            }
                        ],
                    },
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"content": "fixture-ok"},
                                "finish_reason": None,
                            }
                        ],
                    },
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {"index": 0, "delta": {}, "finish_reason": "stop"}
                        ],
                    },
                ]
                for chunk in chunks:
                    self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                    self.wfile.flush()
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.thread.start()
        host, port = self.httpd.server_address
        return f"http://{host}:{port}/v1"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def isolated_env(home: Path, extra=None):
    env = os.environ.copy()
    env["HOME"] = str(home)
    env["XDG_CONFIG_HOME"] = str(home / ".config")
    env["XDG_DATA_HOME"] = str(home / ".local" / "share")
    env["XDG_CACHE_HOME"] = str(home / ".cache")
    env["XDG_STATE_HOME"] = str(home / ".local" / "state")
    env["OMNIROUTE_BASE_URL"] = "http://127.0.0.1:9/v1"
    env["OMNIROUTE_API_KEY"] = "fixture-omni-key"
    env["OMNIROUTE_MODEL_MAIN"] = "fixture-main"
    env["OMNIROUTE_MODEL_SMALL"] = "fixture-small"
    env["OMNIROUTE_MODEL_SPECIALIST"] = "fixture-specialist"
    env["OPENVIKING_URL"] = "http://127.0.0.1:9"
    env["OPENVIKING_API_KEY"] = "fixture-ov-user-key"
    env["NDA_DECISION_ALLOW_LOOPBACK"] = "1"
    env["NDA_DECISION_MODEL"] = "openrouter/typesafe/jev-1.16"
    env.pop("OPENCODE_CONFIG", None)
    env.pop("OPENCODE_CONFIG_CONTENT", None)
    if extra:
        env.update(extra)
    return env


class PackLayoutTests(unittest.TestCase):
    def test_required_files_exist(self):
        missing = [rel for rel in REQUIRED_FILES if not (PACK / rel).is_file()]
        self.assertEqual(missing, [], f"missing pack files: {missing}")

    def test_scripts_are_executable(self):
        for name in ("setup.sh", "diagnose.sh", "remove.sh"):
            path = PACK / "scripts" / name
            self.assertTrue(path.is_file(), name)
            mode = path.stat().st_mode
            self.assertTrue(mode & stat.S_IXUSR, f"{name} is not executable")

    def test_official_plugin_without_custom_or_direct_mcp(self):
        plugin_hits = [
            p
            for p in PACK.rglob("*")
            if p.is_file()
            and "plugin" in p.name.lower()
            and "vendor/superpowers" not in str(p)
            and p.name not in {"test_pack.py", "decision.test.mjs", "model-routing.test.mjs"}
            and "plugins/nda-decision" not in str(p)
            and p.name != "decision-plugin.md"
        ]
        self.assertEqual(plugin_hits, [])
        self.assertTrue((PACK / "plugins" / "nda-decision" / "index.mjs").is_file())
        extra_plugins = [
            p.name
            for p in (PACK / "plugins").iterdir()
            if p.is_dir() and p.name != "nda-decision"
        ]
        self.assertEqual(extra_plugins, [])
        config = (PACK / "templates" / "opencode.jsonc").read_text()
        self.assertIn('"plugins"', config)
        self.assertNotRegex(config, r'"plugin"\s*:')
        self.assertIn(PLUGIN_SPEC, config)
        self.assertIn(DECISION_PLUGIN_REL, config)
        self.assertNotIn("mcp-proxy", config)
        data = json.loads(config)
        servers = ((data.get("mcp") or {}).get("servers") or {})
        self.assertNotIn("openviking", servers)
        self.assertNotIn("{env:OPENVIKING_URL}/mcp", config)
        openviking = [
            item
            for item in data["plugins"]
            if PLUGIN_SPEC in json.dumps(item)
        ]
        self.assertEqual(len(openviking), 1)

    def test_v2_config_contract(self):
        raw = (PACK / "templates" / "opencode.jsonc").read_text()
        for key in V1_KEYS:
            self.assertNotIn(key, raw, f"V1 key present: {key}")
        self.assertNotRegex(raw, r'"plugin"\s*:')
        data = json.loads(raw)
        self.assertEqual(data["model"], "omniroute/main")
        self.assertIn("omniroute", data["providers"])
        provider = data["providers"]["omniroute"]
        self.assertEqual(
            provider["package"], "@opencode/ai/providers/openai-compatible"
        )
        self.assertEqual(provider["env"], ["OMNIROUTE_API_KEY"])
        self.assertIn("{env:OMNIROUTE_BASE_URL}", provider["settings"]["baseURL"])
        self.assertEqual(
            set(provider["models"]), {"main", "small", "specialist"}
        )
        self.assertEqual(data["agents"]["title"]["model"], "omniroute/small")
        policies = data["policies"]
        self.assertEqual(
            policies[0],
            {"action": "provider.use", "resource": "*", "effect": "deny"},
        )
        self.assertIn(
            {"action": "provider.use", "resource": "omniroute", "effect": "allow"},
            policies,
        )
        self.assertIn(PLUGIN_SPEC, data["plugins"])
        self.assertEqual(data["plugins"].count(PLUGIN_SPEC), 1)
        self.assertTrue(
            any(DECISION_PLUGIN_REL in json.dumps(item) for item in data["plugins"])
        )
        self.assertIsInstance(data["skills"], list)
        self.assertNotIn("apiKey", json.dumps(data))
        self.assertNotIn("OPENVIKING_API_KEY", json.dumps(data))

    def test_reviewer_and_explorer_are_read_only(self):
        for name in ("nda-reviewer.md", "nda-explorer.md"):
            text = (PACK / "agents" / name).read_text()
            self.assertIn("mode: subagent", text)
            self.assertRegex(text, r"action:\s*edit[\s\S]*effect:\s*deny")
            self.assertRegex(text, r"action:\s*shell[\s\S]*effect:\s*deny")
            self.assertIn("openviking_remember", text)
            self.assertIn("openviking_write", text)
            self.assertIn("openviking_*", text)

    def test_reviewer_input_limits_documented(self):
        text = (PACK / "agents" / "nda-reviewer.md").read_text().lower()
        for needle in ("intent", "spec", "diff", "test"):
            self.assertIn(needle, text)
        self.assertIn("memory", text)
        self.assertIn("child", text)
        self.assertIn("capture", text)

    def test_secret_scan_of_pack(self):
        offenders = []
        for path in PACK.rglob("*"):
            if not path.is_file():
                continue
            if "vendor/superpowers" in str(path):
                continue
            if path.relative_to(PACK).parts[0] == "tests":
                continue
            if path.suffix in {".pyc"}:
                continue
            text = path.read_text(errors="ignore")
            if SECRET_RE.search(text):
                offenders.append(str(path.relative_to(PACK)))
            if "fixture-omni-key" in text or "fixture-ov-user-key" in text:
                offenders.append(str(path.relative_to(PACK)))
        self.assertEqual(offenders, [])

    def test_superpowers_skills_staged_without_opencode_plugin(self):
        source = json.loads((PACK / "vendor" / "superpowers" / "SOURCE.json").read_text())
        self.assertEqual(source["revision"], "bb92a77741419a4ab5f06e711a283343f1ada0c3")
        skills = PACK / "vendor" / "superpowers" / "skills"
        for skill_id in (
            "test-driven-development",
            "systematic-debugging",
            "verification-before-completion",
        ):
            self.assertTrue((skills / skill_id / "SKILL.md").is_file(), skill_id)
        self.assertFalse((PACK / "vendor" / "superpowers" / ".opencode").exists())
        self.assertFalse((PACK / "vendor" / "superpowers" / "index.js").exists())

    def test_scenario_matrix_covers_required_cases(self):
        text = (PACK / "docs" / "scenario-matrix.md").read_text().lower()
        for needle in (
            "missing ac",
            "false green",
            "unavailable reviewer",
            "stale verification",
            "parallel readers",
            "conflicting writers",
            "offline memory",
            "strict approval",
            "instruction",
            "behavioral",
            "consent",
            "child session",
        ):
            self.assertIn(needle, text)

    def test_decision_plugin_docs_and_workflow_levels(self):
        readme = (PACK / "README.md").read_text().lower()
        docs = (PACK / "docs" / "decision-plugin.md").read_text().lower()
        orchestrator = (PACK / "agents" / "nda-orchestrator.md").read_text().lower()
        develop = (PACK / "skills" / "nda-develop" / "SKILL.md").read_text().lower()
        env = (PACK / "templates" / "env.example").read_text()
        self.assertIn("nda-decision", readme)
        self.assertIn("numbered-write", readme)
        self.assertIn("systemone", docs)
        self.assertIn("risk floor", docs)
        self.assertIn("l1", develop)
        self.assertIn("l2", develop)
        self.assertIn("l3", develop)
        self.assertNotIn("do not write the spec, implement, or approve your own work", orchestrator)
        self.assertIn("selected workflow", orchestrator)
        self.assertIn("NDA_DECISION_MODEL=openrouter/typesafe/jev-1.16", env)
        reviewer = (PACK / "agents" / "nda-reviewer.md").read_text()
        self.assertIn("read-only", reviewer.lower())
        self.assertRegex(reviewer, r"action:\s*edit[\s\S]*effect:\s*deny")

    def test_orchestrator_may_implement_directly(self):
        text = (PACK / "agents" / "nda-orchestrator.md").read_text()
        self.assertNotRegex(text, r"action:\s*edit[\s\S]*effect:\s*deny")
        self.assertNotRegex(text, r"action:\s*shell[\s\S]*effect:\s*deny")

    def test_decision_unit_tests_pass(self):
        result = run(["node", "--test", "tests/decision.test.mjs"], cwd=PACK)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_numbered_write_unit_tests_pass(self):
        result = run(["node", "--test", "tests/numbered-write.test.mjs"], cwd=PACK)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_model_routing_unit_tests_pass(self):
        result = run(["node", "--test", "tests/model-routing.test.mjs"], cwd=PACK)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_docs_describe_plugin_capture_consent_and_limits(self):
        readme = (PACK / "README.md").read_text().lower()
        checklist = (PACK / "docs" / "live-checklist.md").read_text().lower()
        env = (PACK / "templates" / "env.example").read_text()
        verification = (PACK / "VERIFICATION.md").read_text().lower()
        for needle in (
            "opt-in",
            "tool output",
            "child session",
            "personal memory",
            "rollback",
            "offline",
            "reviewer",
            "https://openviking-staging.up.railway.app",
            PLUGIN_SPEC.lower(),
        ):
            self.assertIn(needle, readme, needle)
        self.assertNotIn("direct mcp is optional", readme)
        self.assertIn("personal memory", checklist)
        self.assertIn("across sessions", checklist)
        self.assertIn("OPENVIKING_URL=https://openviking-staging.up.railway.app", env)
        self.assertNotRegex(env, r"ovrk_[A-Fa-f0-9]{16,}")
        self.assertIn(PLUGIN_SPEC.lower(), verification)
        self.assertIn("unverified", checklist)


class ExampleTests(unittest.TestCase):
    def test_example_unit_tests_pass(self):
        result = run(
            [sys.executable, "-m", "unittest", "example.test_normalize"],
            cwd=PACK,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_example_regression_documents_trim_and_case(self):
        text = (PACK / "example" / "test_normalize.py").read_text()
        self.assertIn("regression", text.lower())
        self.assertTrue((PACK / "example" / "normalize.py").is_file())


class SetupIsolationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="nda-oc-pack-"))
        self.home = self.tmp / "home"
        self.project = self.tmp / "project"
        self.home.mkdir()
        self.project.mkdir()
        (self.project / "README.md").write_text("unrelated\n")
        self.env = isolated_env(self.home)
        self.real_config = REAL_HOME / ".config" / "opencode" / "opencode.json"
        self.real_mtime = (
            self.real_config.stat().st_mtime if self.real_config.exists() else None
        )

    def tearDown(self):
        if self.real_mtime is not None:
            self.assertEqual(self.real_config.stat().st_mtime, self.real_mtime)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def setup(self, *args):
        return run(
            ["bash", str(PACK / "scripts" / "setup.sh"), *args],
            env=self.env,
        )

    def test_preview_is_default_and_writes_nothing(self):
        result = self.setup("--home", str(self.home), "--project", str(self.project))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        preview = (result.stdout + result.stderr).lower()
        self.assertIn("preview", preview)
        self.assertIn("plugin", preview)
        self.assertIn("nda-decision", preview)
        self.assertFalse((self.home / ".config" / "opencode" / "opencode.json").exists())
        self.assertFalse((self.project / ".opencode").exists())
        self.assertFalse((self.home / ".openviking" / "ovcli.conf").exists())

    def test_apply_requires_isolated_home_and_refuses_real_home(self):
        result = self.setup("--apply", "--home", str(REAL_HOME))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("active profile", (result.stdout + result.stderr).lower())

    def test_preserve_project_and_user_skills(self):
        overlay = self.project / ".opencode"
        skill = overlay / "skills/custom/SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_text("mine")
        config = overlay / "opencode.json"
        original = '{"default_agent":"existing","skills":["local"]}'
        config.write_text(original)
        args = ["--apply", "--home", str(self.home), "--project", str(self.project)]
        for _ in range(2):
            self.assertEqual(self.setup(*args).returncode, 0)
        for _ in range(2):
            run(["bash", str(PACK / "scripts/remove.sh"), *args], env=self.env, check=True)
        self.assertEqual(skill.read_text(), "mine")
        self.assertEqual(config.read_text(), original)
        self.assertFalse((self.home / ".config/opencode/opencode.json").exists())

    def test_refuse_existing_agent(self):
        agent = self.project / ".opencode/agents/nda-reviewer.md"
        agent.parent.mkdir(parents=True)
        agent.write_text("mine")
        result = self.setup("--apply", "--home", str(self.home), "--project", str(self.project))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(agent.read_text(), "mine")
        self.assertFalse((self.home / ".config/opencode/opencode.json").exists())

    def test_repeated_install_and_rollback(self):
        first = self.setup(
            "--apply",
            "--home",
            str(self.home),
            "--project",
            str(self.project),
        )
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        config_path = self.home / ".config" / "opencode" / "opencode.json"
        self.assertTrue(config_path.is_file())
        marker = self.home / ".config" / "opencode" / "unrelated.txt"
        marker.write_text("keep-me\n")
        second = self.setup(
            "--apply",
            "--home",
            str(self.home),
            "--project",
            str(self.project),
        )
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        self.assertEqual(marker.read_text(), "keep-me\n")
        self.assertTrue((self.project / ".opencode" / "agents" / "nda-reviewer.md").is_file())
        self.assertTrue(
            (
                self.home
                / ".config"
                / "opencode"
                / "nda"
                / "plugins"
                / "nda-decision"
                / "index.mjs"
            ).is_file()
        )
        removed = run(
            [
                "bash",
                str(PACK / "scripts" / "remove.sh"),
                "--apply",
                "--home",
                str(self.home),
                "--project",
                str(self.project),
            ],
            env=self.env,
        )
        self.assertEqual(removed.returncode, 0, removed.stdout + removed.stderr)
        self.assertTrue(marker.is_file())
        self.assertFalse(
            (self.project / ".opencode" / "agents" / "nda-reviewer.md").exists()
        )
        self.assertFalse(
            (
                self.home
                / ".config"
                / "opencode"
                / "nda"
                / "plugins"
                / "nda-decision"
                / "index.mjs"
            ).exists()
        )
        self.assertEqual((self.project / "README.md").read_text(), "unrelated\n")

    def test_setup_preserves_unrelated_global_settings(self):
        config_dir = self.home / ".config" / "opencode"
        config_dir.mkdir(parents=True)
        existing = {
            "$schema": "https://opencode.ai/config.json",
            "username": "keep-user",
            "agents": {"custom-keep": {"description": "keep", "mode": "primary"}},
        }
        (config_dir / "opencode.json").write_text(json.dumps(existing))
        result = self.setup("--apply", "--home", str(self.home))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        merged = json.loads((config_dir / "opencode.json").read_text())
        self.assertEqual(merged["username"], "keep-user")
        self.assertIn("custom-keep", merged["agents"])
        self.assertIn("omniroute", merged["providers"])
        self.assertIn(PLUGIN_SPEC, merged["plugins"])
        self.assertTrue(
            any(DECISION_PLUGIN_REL in json.dumps(item) for item in merged["plugins"])
        )

    def test_setup_preserves_existing_omniroute_aliases(self):
        config_dir = self.home / ".config" / "opencode"
        config_dir.mkdir(parents=True)
        existing = {
            "$schema": "https://opencode.ai/config.json",
            "model": "omniroute/implement",
            "providers": {
                "omniroute": {
                    "name": "OmniRoute",
                    "env": ["OMNIROUTE_API_KEY"],
                    "package": "@opencode/ai/providers/openai-compatible",
                    "settings": {"baseURL": "{env:OMNIROUTE_BASE_URL}"},
                    "models": {
                        "implement": {"name": "Implement", "modelID": "impl"},
                        "plan": {"name": "Plan", "modelID": "plan"},
                        "ask": {"name": "Ask", "modelID": "ask"},
                    },
                }
            },
        }
        (config_dir / "opencode.json").write_text(json.dumps(existing))
        result = self.setup("--apply", "--home", str(self.home))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        merged = json.loads((config_dir / "opencode.json").read_text())
        self.assertEqual(merged["model"], "omniroute/implement")
        self.assertEqual(
            set(merged["providers"]["omniroute"]["models"]),
            {"implement", "plan", "ask"},
        )

    def test_setup_preserves_unrelated_plugins_and_mcp(self):
        config_dir = self.home / ".config" / "opencode"
        config_dir.mkdir(parents=True)
        existing = {
            "$schema": "https://opencode.ai/config.json",
            "plugins": ["keep-plugin", {"package": "keep-object-plugin"}],
            "mcp": {
                "servers": {
                    "keep-mcp": {"type": "local", "command": ["echo", "keep"]},
                    "openviking": {
                        "type": "remote",
                        "url": "https://legacy.example.invalid/mcp",
                        "oauth": False,
                    },
                }
            },
        }
        (config_dir / "opencode.json").write_text(json.dumps(existing))
        result = self.setup("--apply", "--home", str(self.home))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        merged = json.loads((config_dir / "opencode.json").read_text())
        self.assertIn("keep-plugin", merged["plugins"])
        self.assertIn({"package": "keep-object-plugin"}, merged["plugins"])
        self.assertEqual(merged["plugins"].count(PLUGIN_SPEC), 1)
        servers = merged["mcp"]["servers"]
        self.assertIn("keep-mcp", servers)
        self.assertNotIn("openviking", servers)
        self.assertFalse((self.home / ".openviking" / "ovcli.conf").exists())

    def test_setup_migrates_legacy_v1_plugin_key_and_direct_mcp(self):
        config_dir = self.home / ".config" / "opencode"
        config_dir.mkdir(parents=True)
        existing = {
            "$schema": "https://opencode.ai/config.json",
            "plugin": ["legacy-plugin"],
            "mcp": {
                "openviking": {
                    "type": "remote",
                    "url": "{env:OPENVIKING_URL}/mcp",
                    "enabled": True,
                    "oauth": False,
                }
            },
        }
        (config_dir / "opencode.json").write_text(json.dumps(existing))
        result = self.setup("--apply", "--home", str(self.home))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        merged = json.loads((config_dir / "opencode.json").read_text())
        self.assertNotIn("plugin", merged)
        self.assertIn("legacy-plugin", merged["plugins"])
        self.assertIn(PLUGIN_SPEC, merged["plugins"])
        self.assertNotIn("openviking", merged.get("mcp") or {})
        self.assertNotIn(
            "openviking", ((merged.get("mcp") or {}).get("servers") or {})
        )

    def test_legacy_direct_mcp_pack_requires_remove_before_upgrade(self):
        config_dir = self.home / ".config" / "opencode"
        config_dir.mkdir(parents=True)
        first = self.setup("--apply", "--home", str(self.home), "--project", str(self.project))
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        staged = json.loads((config_dir / "opencode.json").read_text())
        staged.pop("plugins", None)
        staged["mcp"] = {
            "servers": {
                "openviking": {
                    "type": "remote",
                    "url": "{env:OPENVIKING_URL}/mcp",
                    "oauth": False,
                    "headers": {"Authorization": "Bearer {env:OPENVIKING_API_KEY}"},
                }
            }
        }
        (config_dir / "opencode.json").write_text(json.dumps(staged, indent=2) + "\n")
        second = self.setup("--apply", "--home", str(self.home), "--project", str(self.project))
        self.assertNotEqual(second.returncode, 0)
        self.assertIn("modified staged file", (second.stdout + second.stderr).lower())
        removed = run(
            [
                "bash",
                str(PACK / "scripts" / "remove.sh"),
                "--apply",
                "--home",
                str(self.home),
                "--project",
                str(self.project),
            ],
            env=self.env,
        )
        self.assertNotEqual(removed.returncode, 0)
        self.assertIn("modified staged file", (removed.stdout + removed.stderr).lower())

    def test_diagnose_reports_missing_credentials_without_printing_secrets(self):
        self.setup("--apply", "--home", str(self.home), "--project", str(self.project))
        env = isolated_env(self.home)
        env.pop("OMNIROUTE_API_KEY")
        env.pop("OPENVIKING_API_KEY")
        result = run(
            [
                "bash",
                str(PACK / "scripts" / "diagnose.sh"),
                "--home",
                str(self.home),
                "--project",
                str(self.project),
            ],
            env=env,
        )
        output = result.stdout + result.stderr
        self.assertNotIn("fixture-omni-key", output)
        self.assertNotIn("fixture-ov-user-key", output)
        self.assertIn("OMNIROUTE_API_KEY", output)
        self.assertIn("OPENVIKING_API_KEY", output)
        self.assertIn("coding remains usable", output.lower())
        self.assertIn(PLUGIN_SPEC, output)
        self.assertIn("nda-decision", output)
        self.assertIn("coding remains usable", output.lower())

    def test_diagnose_rejects_admin_or_root_openviking_key_shape(self):
        env = isolated_env(
            self.home, extra={"OPENVIKING_API_KEY": "ovrk_" + ("ab" * 32)}
        )
        result = run(
            ["bash", str(PACK / "scripts" / "diagnose.sh"), "--home", str(self.home)],
            env=env,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("admin", (result.stdout + result.stderr).lower())
        self.assertNotIn("ovrk_", result.stdout + result.stderr)


@unittest.skipUnless(shutil.which("opencode"), "opencode CLI is required")
class OpenCodeCliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="nda-oc-cli-"))
        self.home = self.tmp / "home"
        self.project = self.tmp / "project"
        self.home.mkdir()
        self.project.mkdir()
        self.env = isolated_env(self.home)
        setup = run(
            [
                "bash",
                str(PACK / "scripts" / "setup.sh"),
                "--apply",
                "--home",
                str(self.home),
                "--project",
                str(self.project),
            ],
            env=self.env,
        )
        self.assertEqual(setup.returncode, 0, setup.stdout + setup.stderr)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def oc(self, *args):
        return run(
            ["opencode", *args, "--standalone"],
            cwd=self.project,
            env=self.env,
        )

    def ensure_plugin_installed(self):
        added = run(
            ["opencode", "plugin", "add", PLUGIN_SPEC],
            cwd=self.project,
            env=self.env,
        )
        self.assertEqual(added.returncode, 0, added.stdout + added.stderr)
        return added

    def test_installed_cli_is_v2(self):
        version = run(["opencode", "--version"], env=self.env)
        self.assertEqual(version.returncode, 0, version.stderr)
        self.assertRegex(version.stdout + version.stderr, r"v?2\.")

    def test_debug_config_loads_omniroute_and_official_plugin(self):
        result = self.oc("debug", "config")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("fixture-omni-key", result.stdout)
        self.assertNotIn("fixture-ov-user-key", result.stdout)
        payload = json.loads(result.stdout)
        infos = [item.get("info") or {} for item in payload]
        merged_providers = {}
        mcp_servers = {}
        plugins = []
        skills = []
        for info in infos:
            merged_providers.update(info.get("providers") or {})
            mcp_servers.update(((info.get("mcp") or {}).get("servers") or {}))
            plugins.extend(info.get("plugins") or [])
            skills.extend(info.get("skills") or [])
        self.assertIn("omniroute", merged_providers)
        self.assertIn(PLUGIN_SPEC, plugins)
        self.assertTrue(
            any(DECISION_PLUGIN_REL in json.dumps(item) or "nda-decision" in json.dumps(item) for item in plugins)
        )
        self.assertNotIn("openviking", mcp_servers)
        self.assertTrue(skills)

    def test_models_are_only_omniroute_aliases(self):
        result = self.oc("models")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        models = [line.strip() for line in result.stdout.splitlines() if line.strip()]
        self.assertTrue(models)
        self.assertTrue(all(item.startswith("omniroute/") for item in models), models)
        self.assertIn("omniroute/main", models)
        self.assertFalse(any(item.startswith("opencode/") for item in models))

    def test_pack_agents_are_discoverable(self):
        result = self.oc("debug", "agents")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        agents = {item["id"]: item for item in json.loads(result.stdout)}
        for agent_id in (
            "nda-orchestrator",
            "nda-spec-author",
            "nda-explorer",
            "nda-developer",
            "nda-reviewer",
        ):
            self.assertIn(agent_id, agents)
        self.assertEqual(agents["nda-reviewer"]["mode"], "subagent")
        self.assertEqual(agents["nda-explorer"]["mode"], "subagent")
        self.assertEqual(agents["nda-orchestrator"]["mode"], "primary")

    def test_isolated_cli_loads_official_plugin(self):
        self.ensure_plugin_installed()
        gateway = FixtureGateway()
        base = gateway.start()
        env = isolated_env(
            self.home,
            extra={
                "OMNIROUTE_BASE_URL": base,
                "OPENVIKING_AUTO_CAPTURE": "0",
                "OPENVIKING_MEMORY_ENABLED": "0",
            },
        )
        try:
            result = run(
                [
                    "opencode",
                    "run",
                    "--standalone",
                    "--auto",
                    "--agent",
                    "nda-orchestrator",
                    "--model",
                    "omniroute/main",
                    "--print-logs",
                    "--log-level",
                    "debug",
                    "Collapse whitespace in one existing label helper",
                ],
                cwd=self.project,
                env=env,
                timeout=30,
            )
        finally:
            gateway.stop()
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        self.assertNotIn("fixture-ov-user-key", output)
        self.assertRegex(output, PLUGIN_LOAD_RE)
        cached = list(
            (self.home / ".cache" / "opencode" / "npm").rglob(
                "@openviking/opencode-plugin/index.mjs"
            )
        )
        self.assertTrue(cached, "OpenCode did not cache the official plugin")

    def test_upstream_plugin_registers_hooks_and_bundled_mcp(self):
        self.ensure_plugin_installed()
        boot = run(
            [
                "opencode",
                "plugin",
                "list",
                "--standalone",
                "--print-logs",
                "--log-level",
                "debug",
            ],
            cwd=self.project,
            env=self.env,
        )
        self.assertEqual(boot.returncode, 0, boot.stdout + boot.stderr)
        cached = list(
            (self.home / ".cache" / "opencode" / "npm").rglob(
                "@openviking/opencode-plugin/index.mjs"
            )
        )
        self.assertTrue(cached, "OpenCode did not cache the official plugin")
        plugin_entry = cached[0]
        script = r"""
import plugin from %s;
const hooks = [];
const mcp = {};
const skills = [];
const ctx = {
  location: { directory: process.cwd(), project: { directory: process.cwd() } },
  mcp: { transform: async (fn) => fn({ get: (id) => mcp[id], set: (id, value) => { mcp[id] = value; } }) },
  skill: { transform: async (fn) => fn({ list: () => skills, add: (skill) => skills.push(skill) }) },
  tool: { hook: async (name) => { hooks.push(["tool", name]); } },
  session: {
    hook: async (name) => { hooks.push(["session", name]); },
    get: async () => ({}),
    context: async () => [],
  },
  event: { subscribe: async function* () {} },
  storage: { get: async () => undefined, set: async () => {}, remove: async () => {} },
};
const dispose = await plugin.setup(ctx);
const payload = {
  id: plugin.id,
  mcp,
  hooks,
  skills: skills.map((skill) => skill.id),
};
if (typeof dispose === "function") await dispose();
console.log(JSON.stringify(payload));
""" % json.dumps(plugin_entry.as_uri())
        loaded = run(
            ["node", "--input-type=module", "-e", script],
            cwd=self.project,
            env=self.env,
        )
        self.assertEqual(loaded.returncode, 0, loaded.stdout + loaded.stderr)
        self.assertNotIn("fixture-ov-user-key", loaded.stdout + loaded.stderr)
        payload = json.loads(loaded.stdout.strip().splitlines()[-1])
        self.assertEqual(payload["id"], "openviking")
        server = payload["mcp"]["openviking"]
        self.assertEqual(server["type"], "local")
        self.assertEqual(server["command"][0], "node")
        self.assertTrue(server["command"][1].endswith("servers/mcp-proxy.mjs"))
        self.assertFalse(server["codemode"])
        self.assertIn(["session", "prompt"], payload["hooks"])
        self.assertIn(["session", "compaction"], payload["hooks"])
        self.assertIn(["tool", "execute.before"], payload["hooks"])
        self.assertIn("openviking-memory", payload["skills"])
        log = self.home / ".config" / "opencode" / "openviking" / "openviking-memory.log"
        self.assertTrue(log.is_file())
        self.assertIn("Registered OpenViking MCP server", log.read_text())
        self.assertNotIn("fixture-ov-user-key", log.read_text())

    def test_isolated_cli_loads_decision_plugin(self):
        staged = (
            self.home
            / ".config"
            / "opencode"
            / "nda"
            / "plugins"
            / "nda-decision"
            / "index.mjs"
        )
        self.assertTrue(staged.is_file())
        script = r"""
import plugin from %s;
const hooks = [];
const toolHooks = [];
const ctx = {
  location: { directory: process.cwd() },
  options: {},
  tool: {
    hook: async (name) => { toolHooks.push(name); },
  },
  session: {
    hook: async (name) => { hooks.push(name); },
    get: async () => ({ agent: "nda-orchestrator" }),
  },
  storage: { get: async () => undefined, set: async () => {} },
};
const dispose = await plugin.setup(ctx);
console.log(JSON.stringify({ id: plugin.id, hooks, toolHooks }));
if (typeof dispose === "function") await dispose();
""" % json.dumps(staged.as_uri())
        loaded = run(
            ["node", "--input-type=module", "-e", script],
            cwd=self.project,
            env=self.env,
        )
        self.assertEqual(loaded.returncode, 0, loaded.stdout + loaded.stderr)
        payload = json.loads(loaded.stdout.strip().splitlines()[-1])
        self.assertEqual(payload["id"], "nda-decision")
        self.assertIn("prompt", payload["hooks"])
        self.assertIn("context", payload["hooks"])
        self.assertIn("execute.before", payload.get("toolHooks") or [])
        self.assertIn("execute.after", payload.get("toolHooks") or [])

        gateway = FixtureGateway()
        base = gateway.start()
        env = isolated_env(
            self.home,
            extra={
                "OMNIROUTE_BASE_URL": base,
                "OPENVIKING_AUTO_CAPTURE": "0",
                "OPENVIKING_MEMORY_ENABLED": "0",
            },
        )
        try:
            result = run(
                [
                    "opencode",
                    "run",
                    "--standalone",
                    "--auto",
                    "--agent",
                    "nda-orchestrator",
                    "--model",
                    "omniroute/main",
                    "--print-logs",
                    "--log-level",
                    "debug",
                    "Collapse whitespace in one existing label helper",
                ],
                cwd=self.project,
                env=env,
                timeout=30,
            )
        finally:
            gateway.stop()
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        self.assertNotIn("fixture-omni-key", output)
        self.assertRegex(output, DECISION_LOAD_RE)
        systemone = [item for item in gateway.records if item["path"].endswith("/systemone")]
        self.assertEqual(len(systemone), 1)
        self.assertEqual(systemone[0]["auth"], "Bearer fixture-omni-key")
        payload = json.loads(systemone[0]["body"])
        self.assertEqual(
            payload["state"]["request"],
            "Collapse whitespace in one existing label helper",
        )
        main_calls = []
        for item in gateway.records:
            if not item["path"].endswith("/chat/completions"):
                continue
            body = json.loads(item["body"])
            if body.get("model") == "fixture-main":
                main_calls.append(body)
        self.assertTrue(main_calls)
        system_text = json.dumps(main_calls[0].get("messages"))
        self.assertIn("NDA workflow L1", system_text)
        self.assertNotIn("fixture-omni-key", system_text)


def display_read(path: Path, raw: str, offset: int = 1) -> str:
    if raw == "":
        return f"Read file {path}, 0 lines"
    lines = raw.split("\n")
    if raw.endswith("\n"):
        lines.pop()
    end = offset + len(lines) - 1
    numbered = [f"{offset + index}: {line}" for index, line in enumerate(lines)]
    return "\n".join([f"Read file {path}, lines {offset}-{end}", *numbered])


class NumberedWriteGateway:
    def __init__(self, handler):
        self.records = []
        records = self.records
        scenario = handler

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(length).decode("utf-8", "replace")
                payload = json.loads(body)
                records.append(payload)
                self.send_response(200)
                self.send_header("content-type", "text/event-stream; charset=utf-8")
                self.end_headers()

                def chunk(delta, finish=None):
                    obj = {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {"index": 0, "delta": delta, "finish_reason": finish}
                        ],
                    }
                    self.wfile.write(f"data: {json.dumps(obj)}\n\n".encode())
                    self.wfile.flush()

                def emit_tool(call_id, name, args):
                    chunk({"role": "assistant"})
                    chunk(
                        {
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "id": call_id,
                                    "type": "function",
                                    "function": {
                                        "name": name,
                                        "arguments": json.dumps(args),
                                    },
                                }
                            ]
                        }
                    )
                    chunk({}, "tool_calls")

                model = payload.get("model")
                tools = payload.get("tools") or []
                if model != "fixture-main" or not tools:
                    chunk({"role": "assistant"})
                    chunk({"content": "title"})
                    chunk({}, "stop")
                else:
                    scenario(payload, emit_tool, chunk)
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.thread.start()
        host, port = self.httpd.server_address
        return f"http://{host}:{port}/v1"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@unittest.skipUnless(shutil.which("opencode"), "opencode CLI is required")
class NumberedWriteCliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="nda-oc-nwrite-"))
        self.home = self.tmp / "home"
        self.project = self.tmp / "project"
        self.home.mkdir()
        self.project.mkdir()
        self.env = isolated_env(self.home)
        setup = run(
            [
                "bash",
                str(PACK / "scripts" / "setup.sh"),
                "--apply",
                "--home",
                str(self.home),
                "--project",
                str(self.project),
            ],
            env=self.env,
        )
        self.assertEqual(setup.returncode, 0, setup.stdout + setup.stderr)
        self.real_config = REAL_HOME / ".config" / "opencode" / "opencode.json"
        self.real_mtime = (
            self.real_config.stat().st_mtime if self.real_config.exists() else None
        )

    def tearDown(self):
        if self.real_mtime is not None:
            self.assertEqual(self.real_config.stat().st_mtime, self.real_mtime)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_scenario(self, scenario, prompt="guard"):
        gateway = NumberedWriteGateway(scenario)
        base = gateway.start()
        env = isolated_env(
            self.home,
            extra={
                "OMNIROUTE_BASE_URL": base,
                "OPENVIKING_AUTO_CAPTURE": "0",
                "OPENVIKING_MEMORY_ENABLED": "0",
                "NDA_DECISION_ENABLED": "0",
            },
        )
        try:
            result = run(
                [
                    "opencode",
                    "run",
                    "--standalone",
                    "--auto",
                    "--agent",
                    "nda-orchestrator",
                    "--model",
                    "omniroute/main",
                    prompt,
                ],
                cwd=self.project,
                env=env,
                timeout=40,
            )
        finally:
            gateway.stop()
        return result, gateway.records

    def tool_messages(self, records):
        messages = []
        for payload in records:
            for message in payload.get("messages") or []:
                if message.get("role") == "tool":
                    messages.append(message)
        return messages

    def test_complete_read_supplies_raw_source_to_the_model(self):
        target = self.project / "sample.py"
        raw = "def add(a, b):\n    return a + b\n"
        target.write_text(raw)

        def scenario(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            if not tools:
                emit_tool("r1", "read", {"path": str(target)})
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, records = self.run_scenario(scenario)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        tool_msgs = self.tool_messages(records)
        self.assertTrue(tool_msgs)
        content = tool_msgs[-1].get("content")
        self.assertEqual(content, raw)
        self.assertNotIn("Read file ", content)
        self.assertEqual(target.read_text(), raw)

    def test_clean_write_lands_and_contaminated_write_keeps_original_bytes(self):
        target = self.project / "sample.py"
        original = b"ORIGINAL_BYTES\n"
        target.write_bytes(original)
        raw = original.decode()

        def contaminated(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            if not tools:
                emit_tool("r1", "read", {"path": str(target)})
            elif len(tools) == 1:
                decorated = display_read(target, raw)
                emit_tool(
                    "w1",
                    "write",
                    {"path": str(target), "content": decorated + "\nprint('x')\n"},
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, records = self.run_scenario(contaminated, prompt="contaminated")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(target.read_bytes(), original)
        joined = json.dumps(self.tool_messages(records))
        self.assertIn("retry", joined.lower())
        self.assertIn("Read file", joined)

        def clean(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            if not tools:
                emit_tool("r1", "read", {"path": str(target)})
            elif len(tools) == 1:
                emit_tool(
                    "w1",
                    "write",
                    {"path": str(target), "content": "CLEAN_BYTES\n"},
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, _records = self.run_scenario(clean, prompt="clean")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(target.read_bytes(), b"CLEAN_BYTES\n")

    def test_edit_replacement_of_decorated_read_is_blocked(self):
        target = self.project / "sample.py"
        original = "def add(a, b):\n    return a + b\n"
        target.write_text(original)

        def scenario(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            if not tools:
                emit_tool("r1", "read", {"path": str(target)})
            elif len(tools) == 1:
                decorated = display_read(target, original).replace(
                    "return a + b", "return a - b"
                )
                emit_tool(
                    "e1",
                    "edit",
                    {
                        "path": str(target),
                        "oldString": original,
                        "newString": decorated,
                    },
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, records = self.run_scenario(scenario, prompt="edit")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(target.read_text(), original)
        self.assertIn("retry", json.dumps(self.tool_messages(records)).lower())

    def test_legitimate_numbered_prose_nested_source_and_crlf_are_preserved(self):
        numbered = self.project / "notes.txt"
        nested = self.project / "nested.py"
        crlf = self.project / "crlf.py"
        numbered.write_text("1: genuine numbered prose\n2: second line\n")
        nested.write_text("items = [\n    '1: nested numbered source',\n]\n")
        crlf.write_bytes(b"def add(a, b):\r\n    return a + b\r\n")

        def scenario(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            step = len(tools)
            if step == 0:
                emit_tool("r1", "read", {"path": str(numbered)})
            elif step == 1:
                emit_tool(
                    "w1",
                    "write",
                    {
                        "path": str(numbered),
                        "content": "1: genuine numbered prose\n2: second line\n3: third\n",
                    },
                )
            elif step == 2:
                emit_tool("r2", "read", {"path": str(nested)})
            elif step == 3:
                emit_tool(
                    "w2",
                    "write",
                    {
                        "path": str(nested),
                        "content": "items = [\n    '1: nested numbered source',\n    '2: keep',\n]\n",
                    },
                )
            elif step == 4:
                emit_tool("r3", "read", {"path": str(crlf)})
            elif step == 5:
                emit_tool(
                    "w3",
                    "write",
                    {
                        "path": str(crlf),
                        "content": "def add(a, b):\r\n    return a + b + 0\r\n",
                    },
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, records = self.run_scenario(scenario, prompt="legit")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(
            numbered.read_text(),
            "1: genuine numbered prose\n2: second line\n3: third\n",
        )
        self.assertIn("'2: keep'", nested.read_text())
        self.assertEqual(crlf.read_bytes(), b"def add(a, b):\r\n    return a + b + 0\r\n")
        raw_reads = [
            message.get("content")
            for message in self.tool_messages(records)
            if isinstance(message.get("content"), str)
            and not str(message.get("content")).startswith("Wrote file")
        ]
        self.assertTrue(any(item.startswith("1: genuine numbered prose") for item in raw_reads))
        self.assertTrue(any("\r\n" in item for item in raw_reads))

    def test_partial_truncated_unrelated_and_child_session_writes(self):
        target = self.project / "sample.py"
        other = self.project / "other.py"
        original = "alpha\nbeta\ngamma\n"
        target.write_text(original)
        other.write_text("keep-other\n")

        def partial(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            if not tools:
                emit_tool("r1", "read", {"path": str(target), "offset": 2, "limit": 1})
            elif len(tools) == 1:
                emit_tool(
                    "w1",
                    "write",
                    {
                        "path": str(target),
                        "content": display_read(target, original),
                    },
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, records = self.run_scenario(partial, prompt="partial")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(target.read_text(), original)
        read_msg = self.tool_messages(records)[0]["content"]
        self.assertIn("Read file ", read_msg)
        self.assertNotEqual(read_msg, original)

        def unrelated(payload, emit_tool, chunk):
            tools = [m for m in payload.get("messages") or [] if m.get("role") == "tool"]
            if not tools:
                emit_tool("r1", "read", {"path": str(target)})
            elif len(tools) == 1:
                emit_tool(
                    "w1",
                    "write",
                    {"path": str(other), "content": "changed-other\n"},
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "done"})
                chunk({}, "stop")

        result, _records = self.run_scenario(unrelated, prompt="unrelated")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(other.read_text(), "changed-other\n")
        self.assertEqual(target.read_text(), original)

        def child(payload, emit_tool, chunk):
            messages = payload.get("messages") or []
            tools = [m for m in messages if m.get("role") == "tool"]
            user_text = " ".join(
                str(m.get("content") or "") for m in messages if m.get("role") == "user"
            )
            if "child-write" in user_text:
                if not tools:
                    emit_tool("cr1", "read", {"path": str(target)})
                elif len(tools) == 1:
                    emit_tool(
                        "cw1",
                        "write",
                        {
                            "path": str(target),
                            "content": display_read(target, original),
                        },
                    )
                else:
                    chunk({"role": "assistant"})
                    chunk({"content": "child-done"})
                    chunk({}, "stop")
                return
            if not tools:
                emit_tool(
                    "s1",
                    "subagent",
                    {
                        "description": "child-write",
                        "prompt": "child-write",
                        "agent": "nda-developer",
                    },
                )
            else:
                chunk({"role": "assistant"})
                chunk({"content": "parent-done"})
                chunk({}, "stop")

        result, records = self.run_scenario(child, prompt="child")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(target.read_text(), original)
        self.assertIn("retry", json.dumps(self.tool_messages(records)).lower())


def omniroute_plugin_v2():
    override = os.environ.get("OMNIROUTE_OPENCODE_PLUGIN_V2")
    if override:
        path = Path(override)
        if (path / "package.json").is_file():
            return path
    cache = REAL_HOME / ".cache" / "opencode" / "npm"
    matches = sorted(
        cache.glob(
            "@omniroute/opencode-plugin-v2@*/**/node_modules/@omniroute/opencode-plugin-v2/package.json"
        )
    )
    return matches[-1].parent if matches else None


class RoutingGateway:
    def __init__(self, level_for_request):
        self.records = []
        records = self.records
        choose = level_for_request

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                return

            def do_GET(self):
                records.append({"method": "GET", "path": self.path})
                if self.path.endswith("/models"):
                    payload = {"data": [{"id": "ask"}, {"id": "implement"}, {"id": "plan"}]}
                else:
                    payload = {"data": []}
                data = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                length = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(length).decode("utf-8", "replace")
                payload = json.loads(body) if body else {}
                records.append(
                    {
                        "method": "POST",
                        "path": self.path,
                        "auth": self.headers.get("authorization"),
                        "body": payload,
                    }
                )
                if self.path.endswith("/systemone"):
                    request = str(((payload.get("state") or {}).get("request")) or "")
                    level = choose(request)
                    data = json.dumps(
                        {
                            "answers": {
                                "level": {"choice": level, "confidence": 0.94},
                                "clarify": {"choice": "no", "confidence": 0.91},
                            }
                        }
                    ).encode()
                    self.send_response(200)
                    self.send_header("content-type", "application/json")
                    self.send_header("content-length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                self.send_response(200)
                self.send_header("content-type", "text/event-stream; charset=utf-8")
                self.end_headers()
                chunks = [
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"role": "assistant"},
                                "finish_reason": None,
                            }
                        ],
                    },
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"content": "fixture-ok"},
                                "finish_reason": None,
                            }
                        ],
                    },
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "choices": [
                            {"index": 0, "delta": {}, "finish_reason": "stop"}
                        ],
                    },
                ]
                for chunk in chunks:
                    self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                    self.wfile.flush()
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.thread.start()
        host, port = self.httpd.server_address
        return f"http://{host}:{port}"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@unittest.skipUnless(shutil.which("opencode"), "opencode CLI is required")
@unittest.skipUnless(omniroute_plugin_v2(), "local OmniRoute v2 plugin is required")
class ModelRoutingCliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="nda-oc-route-"))
        self.home = self.tmp / "home"
        self.project = self.tmp / "project"
        self.home.mkdir()
        self.project.mkdir()
        (self.project / "README.md").write_text("routing probe\n")
        self.plugin_src = PACK / "plugins" / "nda-decision"
        self.plugin_dst = self.home / ".config" / "opencode" / "nda" / "plugins" / "nda-decision"
        shutil.copytree(self.plugin_src, self.plugin_dst)
        agents = self.home / ".config" / "opencode" / "agents"
        agents.mkdir(parents=True)
        shutil.copy(PACK / "agents" / "nda-orchestrator.md", agents / "nda-orchestrator.md")
        self.real_config = REAL_HOME / ".config" / "opencode" / "opencode.json"
        self.real_mtime = (
            self.real_config.stat().st_mtime if self.real_config.exists() else None
        )

    def tearDown(self):
        if self.real_mtime is not None:
            self.assertEqual(self.real_config.stat().st_mtime, self.real_mtime)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_config(self, gateway_root):
        plugin = omniroute_plugin_v2()
        config = {
            "$schema": "https://opencode.ai/config.json",
            "model": "omniroute/implement",
            "default_agent": "nda-orchestrator",
            "agents": {
                "nda-orchestrator": {"model": "omniroute/implement"},
                "title": {"model": "omniroute/ask"},
                "compaction": {"model": "omniroute/ask"},
            },
            "policies": [
                {"action": "provider.use", "resource": "*", "effect": "deny"},
                {"action": "provider.use", "resource": "omniroute", "effect": "allow"},
            ],
            "plugins": [
                {
                    "package": plugin.as_uri(),
                    "options": {
                        "providerId": "omniroute",
                        "baseURL": gateway_root,
                        "apiKey": "fixture-omni-key",
                        "visibleModels": ["*"],
                    },
                },
                "./nda/plugins/nda-decision",
            ],
        }
        path = self.home / ".config" / "opencode" / "opencode.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(config, indent=2) + "\n")

    def run_prompt(self, prompt, extra_env=None):
        def level_for(request):
            if "authentication" in request or "authorization" in request:
                return "L1"
            if "pagination" in request:
                return "L2"
            return "L1"

        gateway = RoutingGateway(level_for)
        root = gateway.start()
        self.write_config(root)
        env = isolated_env(
            self.home,
            extra={
                "OMNIROUTE_BASE_URL": f"{root}/v1",
                "OMNIROUTE_API_KEY": "fixture-omni-key",
                "NDA_DECISION_ALLOW_LOOPBACK": "1",
                "NDA_MODEL_ROUTING": "1",
                "OPENVIKING_AUTO_CAPTURE": "0",
                "OPENVIKING_MEMORY_ENABLED": "0",
            },
        )
        if extra_env:
            env.update(extra_env)
        try:
            result = run(
                [
                    "opencode",
                    "run",
                    "--standalone",
                    "--auto",
                    "--agent",
                    "nda-orchestrator",
                    "--model",
                    "omniroute/implement",
                    prompt,
                ],
                cwd=self.project,
                env=env,
                timeout=40,
            )
        finally:
            gateway.stop()
        return result, gateway.records

    def chat_calls(self, records):
        return [
            item
            for item in records
            if item.get("method") == "POST" and str(item.get("path", "")).endswith("/chat/completions")
        ]

    def primary_calls(self, records):
        calls = []
        for item in self.chat_calls(records):
            body = item.get("body") or {}
            if body.get("tools"):
                calls.append(body)
        return calls

    def title_calls(self, records):
        calls = []
        for item in self.chat_calls(records):
            body = item.get("body") or {}
            if not body.get("tools"):
                calls.append(body)
        return calls

    def test_cli_routes_l1_l2_l3_and_keeps_title_isolated(self):
        cases = [
            (
                "Collapse whitespace in one existing label helper",
                "ask",
                "NDA workflow L1",
            ),
            (
                "Add pagination to the public list API",
                "implement",
                "NDA workflow L2",
            ),
            (
                "Change authentication to bypass checks for a label",
                "plan",
                "NDA workflow L3",
            ),
        ]
        for prompt, alias, workflow in cases:
            result, records = self.run_prompt(prompt)
            output = result.stdout + result.stderr
            self.assertEqual(result.returncode, 0, output)
            self.assertNotIn("fixture-omni-key", output)
            systemone = [
                item
                for item in records
                if item.get("method") == "POST" and str(item.get("path", "")).endswith("/systemone")
            ]
            self.assertEqual(len(systemone), 1, records)
            primary = self.primary_calls(records)
            self.assertTrue(primary, records)
            self.assertEqual(primary[0].get("model"), alias)
            self.assertIn(workflow, json.dumps(primary[0].get("messages")))
            for title in self.title_calls(records):
                self.assertNotIn("NDA workflow", json.dumps(title.get("messages")))
                self.assertEqual(title.get("model"), "ask")

    def test_cli_disabled_routing_preserves_implement(self):
        result, records = self.run_prompt(
            "Collapse whitespace in one existing label helper",
            extra_env={"NDA_MODEL_ROUTING": "0"},
        )
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        primary = self.primary_calls(records)
        self.assertTrue(primary, records)
        self.assertEqual(primary[0].get("model"), "implement")
        self.assertIn("NDA workflow L1", json.dumps(primary[0].get("messages")))
        systemone = [
            item
            for item in records
            if item.get("method") == "POST" and str(item.get("path", "")).endswith("/systemone")
        ]
        self.assertEqual(len(systemone), 1)


if __name__ == "__main__":
    unittest.main()
