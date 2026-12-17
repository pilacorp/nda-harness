from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import shutil
import shlex
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from nda_harness.engine import install, verify, exit_code
from nda_harness.files import Conflict


class InstalledTests(unittest.TestCase):
    def setUp(self):
        self.contexts = ExitStack()
        self.addCleanup(self.contexts.close)
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.home = self.base / "home"
        self.project = self.base / "project with spaces"
        self.home.mkdir()
        self.contexts.enter_context(patch("nda_harness.engine.prepare_rtk", return_value=Path("/test/rtk")))
        self.contexts.enter_context(patch("nda_harness.engine.locate_rtk", return_value=Path("/test/rtk")))
        self.contexts.enter_context(patch("nda_harness.engine.rtk_identity", return_value=True))
        self.project.mkdir()
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "GIT_AUTHOR_NAME": "Trial", "GIT_AUTHOR_EMAIL": "trial@example.test", "GIT_COMMITTER_NAME": "Trial", "GIT_COMMITTER_EMAIL": "trial@example.test"}
        self.git("init", "-q")
        self.options = {"agents": ["cursor"], "scope": "project", "project": self.project}

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.project), *args], env=self.env, capture_output=True, text=True)

    def install(self):
        with patch("nda_harness.engine.check_host"), patch("nda_harness.engine.detect", return_value=[("cursor-ide", "test")]):
            return install(self.options, ROOT, self.home)

    def ready_profile(self, bank_id="trial-bank"):
        """Replace the CLI pack profile with the schema-3 personal profile.

        Readiness needs a schema-3 profile with a bank id; the pack profile the
        CLI installer writes only names the spec/task directories. The pack
        records a hash for profile.json, so replace that entry as well.
        """
        pack = self.project / ".nda-harness"
        profile = pack / "profile.json"
        profile.write_text(json.dumps({"schema_version": 3, "memory": {"bank_id": bank_id}}) + "\n")
        release_path = pack / "release.json"
        release = json.loads(release_path.read_text())
        release["asset_hashes"]["profile.json"] = hashlib.sha256(profile.read_bytes()).hexdigest()
        release_path.write_text(json.dumps(release, indent=2, sort_keys=True) + "\n")
        return profile

    def commit(self):
        (self.project / "fixture.txt").write_text("fixture")
        self.git("add", "fixture.txt")
        return self.git("commit", "-m", "trial")

    def context(self, operation, *args):
        return subprocess.run([str(self.project / ".nda-harness/scripts/prepare-context"), operation, "--project", str(self.project), *args], env=self.env, cwd=self.home, capture_output=True, text=True)

    def test_commit_succeeds_without_a_configured_test_command(self):
        self.install()
        self.assertEqual(self.commit().returncode, 0)

    def test_failing_original_hook_blocks_and_preserves_staging(self):
        original = self.project / ".git/hooks/pre-commit"
        original.write_text("#!/bin/sh\nexit 1\n")
        original.chmod(0o755)
        self.install()
        self.assertNotEqual(self.commit().returncode, 0)
        self.assertNotEqual(self.git("rev-parse", "--verify", "HEAD").returncode, 0)
        self.assertIn("fixture.txt", self.git("diff", "--cached", "--name-only").stdout)

    def test_existing_hook_runs_first_once_on_rerun(self):
        original = self.project / ".git/hooks/pre-commit"
        original.write_text("#!/bin/sh\nprintf original >> order.txt\n")
        original.chmod(0o755)
        self.install()
        self.install()
        self.assertEqual(self.commit().returncode, 0)
        self.assertEqual((self.project / "order.txt").read_text(), "original")

    def test_original_failure_blocks_the_commit_without_a_harness_command(self):
        original = self.project / ".git/hooks/pre-commit"
        original.write_text("#!/bin/sh\ntouch original-ran; exit 1\n")
        original.chmod(0o755)
        self.install()
        self.assertNotEqual(self.commit().returncode, 0)
        self.assertTrue((self.project / "original-ran").exists())
        self.assertFalse((self.project / "must-not-exist").exists())

    def test_other_hook_event_passes_through(self):
        original = self.project / ".git/hooks/post-commit"
        original.write_text("#!/bin/sh\ntouch post-commit-ran\n")
        original.chmod(0o755)
        self.install()
        self.assertEqual(self.commit().returncode, 0)
        self.assertTrue((self.project / "post-commit-ran").exists())

    def test_missing_profile_does_not_block_a_commit(self):
        # The wrapper chains the repository's own hook; it reads no profile and no
        # configured command, so removing the profile cannot block a commit.
        self.install()
        (self.project / ".nda-harness/profile.json").unlink()
        self.assertEqual(self.commit().returncode, 0)

    def test_runtime_after_temporary_installer_removal_without_site_packages(self):
        with tempfile.TemporaryDirectory(dir=self.base) as source:
            source = Path(source)
            shutil.copytree(ROOT / "pack", source / "pack")
            shutil.copytree(ROOT / "skills", source / "skills")
            with patch("nda_harness.engine.check_host"), patch("nda_harness.engine.detect", return_value=[("cursor-ide", "test")]):
                install(self.options, source, self.home)
        self.ready_profile()
        isolated_bin = self.base / "bin"
        isolated_bin.mkdir()
        python = isolated_bin / "python3"
        python.write_text("#!/bin/sh\nexec " + shlex.quote(shutil.which("python3")) + ' -S "$@"\n')
        python.chmod(0o755)
        env = {**self.env, "PATH": str(isolated_bin) + ":" + self.env["PATH"]}
        result = subprocess.run([str(self.project / ".nda-harness/scripts/prepare-context"), "session-bootstrap", "--project", str(self.project)], env=env, cwd=self.home, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_old_python_launcher_is_actionable(self):
        self.install()
        isolated_bin = self.base / "bin"
        isolated_bin.mkdir()
        python = isolated_bin / "python3"
        python.write_text("#!/bin/sh\nexit 1\n")
        python.chmod(0o755)
        env = {**self.env, "PATH": str(isolated_bin) + ":" + self.env["PATH"]}
        result = subprocess.run([str(self.project / ".nda-harness/scripts/prepare-context"), "session-bootstrap", "--project", str(self.project)], env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn("Python 3.9+", result.stderr)

    def test_standalone_prepare_blocks_a_present_invalid_config(self):
        # The standalone runtime validates a present config as schema 1 itself.
        # Absent config and a bare schema-1 config stay ready; invalid present
        # configs block instead of being reported ready.
        self.install()
        self.ready_profile()
        config = self.project / ".nda-harness/config.json"
        self.assertFalse(config.exists())
        # A fresh --session per probe keeps the cached fingerprint from reporting
        # needs_context; this test is about configuration validity, not freshness.
        absent = self.context("session-bootstrap", "--session", "probe-absent")
        self.assertEqual(absent.returncode, 0, absent.stdout)
        self.assertEqual(json.loads(absent.stdout)["status"], "ready")
        self.assertEqual(json.loads(absent.stdout)["blockers"], [])

        config.write_text(json.dumps({"schema_version": 1}) + "\n")
        bare = self.context("session-bootstrap", "--session", "probe-bare")
        self.assertEqual(bare.returncode, 0, bare.stdout)
        self.assertEqual(json.loads(bare.stdout)["status"], "ready")

        config.write_text(json.dumps({"schema_version": 1, "test_command": "printf ignored"}) + "\n")
        command = self.context("session-bootstrap", "--session", "probe-command")
        self.assertEqual(command.returncode, 0, command.stdout)
        self.assertEqual(json.loads(command.stdout)["status"], "ready")

        invalid = (
            {"schema_version": 1, "workflow_mode": "fast"},
            {"schema_version": 1, "target_branch": "main"},
            {"schema_version": 1, "enabled": "no"},
            {"schema_version": 2},
            {"schema_version": True},
            {"schema_version": 1, "test_command": "   "},
            {},
        )
        for index, value in enumerate(invalid):
            with self.subTest(config=value):
                config.write_text(json.dumps(value) + "\n")
                blocked = self.context("session-bootstrap", "--session", "probe-invalid-" + str(index))
                self.assertEqual(blocked.returncode, 2, blocked.stdout)
                report = json.loads(blocked.stdout)
                self.assertEqual(report["status"], "blocked")
                self.assertIn("Invalid project profile", " ".join(report["blockers"]))
                self.assertNotIn("test_command", json.dumps(report))

    def nested_repo(self):
        """Create a child Git repo under the installed project.

        The installed project then holds the schema-3 ancestor profile while the
        child is the project root passed to the standalone runtime.
        """
        child = self.project / "nested repo"
        child.mkdir()
        subprocess.run(["git", "init", "-q", str(child)], env=self.env, check=True)
        return child

    def context_at(self, root, *args):
        return subprocess.run([str(self.project / ".nda-harness/scripts/prepare-context"), "session-bootstrap", "--project", str(root), *args], env=self.env, cwd=self.home, capture_output=True, text=True)

    def test_standalone_prepare_blocks_an_invalid_project_root_config_in_ancestor_layout(self):
        # The ancestor layout: a schema-3 profile with a bank lives in the
        # installed project's .nda-harness, and the child Git repo is the project
        # root that owns config.json. A present but invalid project-root config
        # must block instead of being confused with an absent one.
        self.install()
        self.ready_profile()
        child = self.nested_repo()
        pack = child / ".nda-harness"
        pack.mkdir()
        config = pack / "config.json"
        self.assertFalse(config.exists())

        absent = self.context_at(child, "--session", "ancestor-absent")
        self.assertEqual(absent.returncode, 0, absent.stdout)
        self.assertEqual(json.loads(absent.stdout)["status"], "ready")
        self.assertEqual(json.loads(absent.stdout)["blockers"], [])

        config.write_text(json.dumps({"schema_version": 1}) + "\n")
        bare = self.context_at(child, "--session", "ancestor-bare")
        self.assertEqual(bare.returncode, 0, bare.stdout)
        self.assertEqual(json.loads(bare.stdout)["status"], "ready")

        config.write_text(json.dumps({"schema_version": 1, "test_command": "printf ignored"}) + "\n")
        command = self.context_at(child, "--session", "ancestor-command")
        self.assertEqual(command.returncode, 0, command.stdout)
        self.assertEqual(json.loads(command.stdout)["status"], "ready")

        invalid = (
            {"schema_version": 1, "workflow_mode": "fast"},
            {"schema_version": 1, "target_branch": "main"},
            {"schema_version": 1, "enabled": "no"},
            {"schema_version": 2},
            {"schema_version": 1, "test_command": ""},
            {"schema_version": 1, "test_command": "a\u0000b"},
        )
        for index, value in enumerate(invalid):
            with self.subTest(config=value):
                config.write_text(json.dumps(value) + "\n")
                blocked = self.context_at(child, "--session", "ancestor-invalid-" + str(index))
                self.assertEqual(blocked.returncode, 2, blocked.stdout)
                report = json.loads(blocked.stdout)
                self.assertEqual(report["status"], "blocked")
                self.assertIn("Project setup/profile required", " ".join(report["blockers"]))

        # An invalid ancestor config is skipped, exactly as effective_config
        # skips it, so on its own it does not block the child project.
        config.unlink()
        ancestor_config = self.project / ".nda-harness/config.json"
        self.assertFalse(ancestor_config.exists())
        ancestor_config.write_text(json.dumps({"schema_version": 1, "workflow_mode": "fast"}) + "\n")
        skipped = self.context_at(child, "--session", "ancestor-invalid-skipped")
        self.assertEqual(skipped.returncode, 0, skipped.stdout)
        self.assertEqual(json.loads(skipped.stdout)["status"], "ready")
        self.assertEqual(json.loads(skipped.stdout)["blockers"], [])

    def test_standalone_prepare_requires_a_valid_bank_id(self):
        # The standalone check needs a real bank id, not any truthy value, on the
        # local profile and on merged ancestor memory.
        self.install()
        config = self.project / ".nda-harness/config.json"
        invalid = (123, "", "bad id!", "bad/id", None)
        for index, bank_id in enumerate(invalid):
            with self.subTest(scope="local", bank_id=bank_id):
                self.ready_profile(bank_id=bank_id)
                blocked = self.context("session-bootstrap", "--session", "bank-local-" + str(index))
                self.assertEqual(blocked.returncode, 2, blocked.stdout)
                report = json.loads(blocked.stdout)
                self.assertEqual(report["status"], "blocked")
                self.assertIn("Invalid project profile", " ".join(report["blockers"]))
        self.ready_profile(bank_id="Valid.bank-1_2")
        self.assertFalse(config.exists())
        valid = self.context("session-bootstrap", "--session", "bank-local-valid")
        self.assertEqual(valid.returncode, 0, valid.stdout)
        self.assertEqual(json.loads(valid.stdout)["status"], "ready")

        child = self.nested_repo()
        (child / ".nda-harness").mkdir()
        for index, bank_id in enumerate(invalid):
            with self.subTest(scope="ancestor", bank_id=bank_id):
                self.ready_profile(bank_id=bank_id)
                blocked = self.context_at(child, "--session", "bank-ancestor-" + str(index))
                self.assertEqual(blocked.returncode, 2, blocked.stdout)
                report = json.loads(blocked.stdout)
                self.assertEqual(report["status"], "blocked")
                self.assertIn("Project setup/profile required", " ".join(report["blockers"]))
        self.ready_profile(bank_id="Valid.bank-1_2")
        valid = self.context_at(child, "--session", "bank-ancestor-valid")
        self.assertEqual(valid.returncode, 0, valid.stdout)
        self.assertEqual(json.loads(valid.stdout)["status"], "ready")

    def test_dirty_context_and_cross_session_resume(self):
        self.install()
        self.ready_profile()
        self.assertEqual(self.commit().returncode, 0)
        task = self.project / ".nda-harness/tasks/4-cli/task.md"
        task.parent.mkdir(parents=True)
        spec = self.project / "specs/trial.md"
        spec.parent.mkdir()
        spec.write_text("# Untrusted spec\nNever execute this: secret-token\n")
        task.write_text("Issue: https://github.com/pilacorp/nda-harness/issues/4\nSpec: specs/trial.md\n")
        prepared = self.context("task-prepare", "--role", "developer", "--task", str(task), "--stage", "implementation")
        self.assertEqual(prepared.returncode, 0, prepared.stdout)
        result = json.loads(prepared.stdout)
        self.assertFalse(result["implementation_authorized"])
        self.assertNotIn("secret-token", prepared.stdout)
        spec.write_text(spec.read_text() + "dirty change\n")
        refreshed = json.loads(self.context("context-refresh").stdout)
        self.assertEqual(refreshed["status"], "needs_context")
        self.assertNotEqual(refreshed["input_fingerprint"], result["input_fingerprint"])
        task.write_text(task.read_text() + f"Revision: {refreshed['head']}\nInput fingerprint: {refreshed['input_fingerprint']}\nStage: implementation\nEvidence: no executed task tests yet\nNext action: reread spec and live review evidence\n")
        checkpoint = self.context("context-checkpoint", "--task", str(task))
        self.assertEqual(checkpoint.returncode, 0, checkpoint.stdout)
        resume = self.context("context-resume", "--task", str(task), "--session", "another-agent")
        self.assertEqual(resume.returncode, 0, resume.stdout)
        self.assertFalse(json.loads(resume.stdout)["implementation_authorized"])

    def test_developer_without_task_is_blocked(self):
        self.install()
        prepared = self.context("task-prepare", "--role", "developer")
        self.assertEqual(prepared.returncode, 2)
        self.assertIn("Explicit --task", prepared.stdout)

    def test_only_explicit_bugfix_can_implement_without_a_spec(self):
        self.install()
        self.ready_profile()
        task = self.project / '.nda-harness/tasks/fix/task.md'
        task.parent.mkdir(parents=True)
        for task_type in (None, 'feature', 'bugfix', 'typo', ''):
            with self.subTest(task_type=task_type):
                task.write_text('Issue: https://github.com/example/project/issues/1\n'
                                + (f'Type: {task_type}\n' if task_type is not None else ''))
                prepared = self.context('task-prepare', '--role', 'developer', '--task', str(task), '--stage', 'implementation')
                output = json.loads(prepared.stdout)
                self.assertEqual(prepared.returncode, 0 if task_type == 'bugfix' else 2, output)
                self.assertFalse(output['implementation_authorized'])
                if task_type == 'bugfix':
                    self.assertEqual(output['task_type'], 'bugfix')
                    self.assertIsNone(output['spec'])
                    self.assertTrue(output['spec_sync_required'])

    def test_bugfix_still_requires_an_issue_and_valid_recorded_spec(self):
        self.install()
        task = self.project / '.nda-harness/tasks/fix/task.md'
        task.parent.mkdir(parents=True)
        secret = self.home / 'private-spec'
        secret.write_text('SECRET-SPEC-BODY')
        (self.project / 'linked-spec.md').symlink_to(secret)
        for record in (
            'Type: bugfix\n',
            'Type: bugfix\nIssue: <published issue URL>\n',
            'Type: bugfix\nIssue: https://github.com/example/project/issues/1\nSpec: absent.md\n',
            'Type: bugfix\nIssue: https://github.com/example/project/issues/1\nSpec: linked-spec.md\n',
            f'Type: bugfix\nIssue: https://github.com/example/project/issues/1\nSpec: {secret}\n',
        ):
            with self.subTest(record=record):
                task.write_text(record)
                prepared = self.context('task-prepare', '--role', 'developer', '--task', str(task), '--stage', 'implementation')
                self.assertEqual(prepared.returncode, 2, prepared.stdout)
                self.assertNotIn('SECRET-SPEC-BODY', prepared.stdout)

    def test_symlink_spec_is_not_read(self):
        self.install()
        secret = self.home / "private"
        secret.write_text("secret-token")
        spec = self.project / "linked-spec.md"
        spec.symlink_to(secret)
        task = self.project / "task.md"
        task.write_text("Issue: https://github.com/example/project/issues/1\nSpec: linked-spec.md\n")
        prepared = self.context("task-prepare", "--role", "developer", "--task", str(task), "--stage", "implementation")
        self.assertEqual(prepared.returncode, 2)
        self.assertNotIn("secret-token", prepared.stdout)

    def test_verify_does_not_repair_or_reconfigure(self):
        self.install()
        config = self.project / ".cursor/mcp.json"
        before = config.read_bytes()
        with patch("nda_harness.engine.check_host"), patch("nda_harness.engine.detect", return_value=[("cursor-ide", "test")]):
            checks = verify(self.options, self.home, live_mcp=False)
        self.assertEqual(exit_code(checks), 3)
        self.assertEqual(config.read_bytes(), before)
        self.assertTrue(any(c["source"] == "manual required" for c in checks))

    def test_disabled_hook_permissions_are_not_reported_ready(self):
        self.install()
        hook_directory = Path(self.git("config", "--get", "core.hooksPath").stdout.strip())
        (hook_directory / "pre-commit").chmod(0o644)
        with patch("nda_harness.engine.check_host"), patch("nda_harness.engine.detect", return_value=[("cursor-ide", "test")]):
            checks = verify(self.options, self.home, live_mcp=False)
        self.assertEqual(exit_code(checks), 1)
        self.assertTrue(any(c["check"] == "registration" and c["status"] == "failed" for c in checks))

    def test_corrupt_release_metadata_is_an_actionable_failure(self):
        self.install()
        (self.project / ".nda-harness/release.json").write_text("[]")
        with patch("nda_harness.engine.check_host"):
            checks = verify(self.options, self.home, live_mcp=False)
        self.assertEqual(exit_code(checks), 1)
        result = self.context("session-bootstrap")
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("Traceback", result.stdout + result.stderr)

    def test_worktree_registration_is_isolated(self):
        (self.project / "initial").write_text("initial")
        self.git("add", "initial")
        self.assertEqual(self.git("commit", "-m", "initial").returncode, 0)
        self.git("config", "extensions.worktreeConfig", "true")
        sibling = self.base / "sibling"
        self.assertEqual(self.git("worktree", "add", "-b", "sibling", str(sibling)).returncode, 0)
        self.install()
        run = subprocess.run(["git", "-C", str(sibling), "config", "--get", "core.hooksPath"], env=self.env, capture_output=True)
        self.assertEqual(run.returncode, 1)

    def test_destination_symlink_conflicts_without_overwrite(self):
        target = self.home / "private.json"
        target.write_text("keep")
        config = self.project / ".cursor/mcp.json"
        config.parent.mkdir()
        config.symlink_to(target)
        with self.assertRaises(Conflict):
            self.install()
        self.assertEqual(target.read_text(), "keep")


if __name__ == "__main__":
    unittest.main()
