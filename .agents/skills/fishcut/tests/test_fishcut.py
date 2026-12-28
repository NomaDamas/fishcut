"""Portable resolver and installer regressions; all executions use temporary checkouts."""

from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


REPOSITORY = Path(__file__).resolve().parents[4]
WRAPPER_SCRIPT = REPOSITORY / ".agents" / "skills" / "fishcut" / "scripts" / "fishcut.py"
INSTALLER_SCRIPT = REPOSITORY / "scripts" / "tools" / "install_skill.py"
WRAPPER_SPEC = importlib.util.spec_from_file_location("fishcut_wrapper", WRAPPER_SCRIPT)
WRAPPER = importlib.util.module_from_spec(WRAPPER_SPEC)
WRAPPER_SPEC.loader.exec_module(WRAPPER)
INSTALLER_SPEC = importlib.util.spec_from_file_location("fishcut_installer", INSTALLER_SCRIPT)
INSTALLER = importlib.util.module_from_spec(INSTALLER_SPEC)
INSTALLER_SPEC.loader.exec_module(INSTALLER)


class PortableFishcutTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.home = self.root / "clean home"
        self.home.mkdir()
        environment = {"HOME": str(self.home), "PYTHONDONTWRITEBYTECODE": "1"}
        self.environment = mock.patch.dict(os.environ, environment, clear=True)
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.repo = self.checkout("production")
        self.other = self.checkout("explicit worktree", git_file=True)
        self.caller = self.root / "unrelated caller"
        self.caller.mkdir()

    def checkout(self, name, git_file=False, with_git=True):
        repo = self.root / name
        (repo / "apps" / "cli").mkdir(parents=True)
        (repo / "packages" / "core").mkdir(parents=True)
        (repo / ".agents/skills/fishcut/references").mkdir(parents=True)
        (repo / ".agents/skills/fishcut/references/WORKFLOW.md").write_text(
            "synthetic workflow\n", encoding="utf-8"
        )
        if with_git:
            if git_file:
                (repo / ".git").write_text("gitdir: elsewhere\n", encoding="utf-8")
            else:
                (repo / ".git").mkdir()
        cli = repo / "fishcut"
        program = (
            "import json, os, signal, sys\n"
            "if '--signal' in sys.argv[1:]:\n"
            "    os.kill(os.getpid(), signal.SIGTERM)\n"
            "print(json.dumps({'cwd': os.getcwd(), 'argv': sys.argv[1:], "
            "'environment': os.environ.get('FISHCUT_TEST_VALUE')}))\n"
            "sys.exit(17 if '--fail' in sys.argv[1:] else 0)\n"
        )
        cli.write_text(
            f'#!/bin/sh\nexec {shlex.quote(sys.executable)} -c {shlex.quote(program)} "$@"\n',
            encoding="utf-8",
        )
        cli.chmod(0o755)
        source = self.skill(repo)
        (source / "scripts").mkdir(parents=True)
        (source / "SKILL.md").write_text("---\nname: fishcut\n---\n", encoding="utf-8")
        shutil.copy2(WRAPPER_SCRIPT, source / "scripts" / "fishcut.py")
        installer = self.installer(repo)
        installer.parent.mkdir(parents=True)
        shutil.copy2(INSTALLER_SCRIPT, installer)
        return repo

    def skill(self, repo=None):
        return (repo or self.repo) / ".agents" / "skills" / "fishcut"

    def wrapper(self, repo=None):
        return self.skill(repo) / "scripts" / "fishcut.py"

    def installer(self, repo=None):
        return (repo or self.repo) / "scripts" / "tools" / "install_skill.py"

    def child(self, *args, script=None, cwd=None):
        return subprocess.run(
            [sys.executable, "-B", str(script or self.wrapper()), *args],
            cwd=cwd or self.caller,
            env=os.environ.copy(),
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )

    def install(self, *args, repo=None):
        return self.child(*args, script=self.installer(repo))

    def user_target(self, runtime):
        parts = {
            "claude": (".claude", "skills", "fishcut"),
            "codex": (".agents", "skills", "fishcut"),
            "cursor": (".agents", "skills", "fishcut"),
            "gemini": (".agents", "skills", "fishcut"),
            "pi": (".agents", "skills", "fishcut"),
            "gjc": (".gjc", "agent", "skills", "fishcut"),
        }
        return self.home.joinpath(*parts[runtime])

    def test_clean_home_resolves_owning_checkout_without_writing(self):
        result = self.child("locate", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"repository": str(self.repo)})
        self.assertEqual(list(self.home.iterdir()), [])
        self.assertEqual(list(self.caller.iterdir()), [])

    def test_wrapper_follows_runtime_skill_and_script_symlinks(self):
        alias = self.root / "runtime" / "skills" / "fishcut"
        alias.parent.mkdir(parents=True)
        alias.symlink_to(self.skill(), target_is_directory=True)
        file_alias = self.root / "wrapper-link.py"
        file_alias.symlink_to(self.wrapper())
        for script in (alias / "scripts" / "fishcut.py", file_alias):
            with self.subTest(script=script):
                result = self.child("locate", "--json", script=script)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["repository"], str(self.repo))

    def test_owning_checkout_moves_and_project_links_remain_portable(self):
        for runtime in ("claude", "gjc"):
            result = self.install("--runtime", runtime, "--scope", "project")
            self.assertEqual(result.returncode, 0, result.stderr)
        moved = self.root / "renamed checkout"
        self.repo.rename(moved)
        scripts = (
            self.wrapper(moved),
            moved / ".claude" / "skills" / "fishcut" / "scripts" / "fishcut.py",
            moved / ".gjc" / "skills" / "fishcut" / "scripts" / "fishcut.py",
        )
        for script in scripts:
            with self.subTest(script=script):
                result = self.child("locate", "--json", script=script)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["repository"], str(moved))

    def test_explicit_then_environment_then_owner_precedence_ignores_config(self):
        config = self.home / ".config" / "fishcut" / "config.json"
        config.parent.mkdir(parents=True)
        config.write_text("{broken JSON", encoding="utf-8")
        before = config.read_bytes()
        os.environ["XDG_CONFIG_HOME"] = "invalid relative config path"
        os.environ["FISHCUT_REPO"] = str(self.other)
        result = self.child("locate", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["repository"], str(self.other))
        os.environ["FISHCUT_REPO"] = ""
        result = self.child("locate", "--repo", str(self.repo), "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["repository"], str(self.repo))
        del os.environ["FISHCUT_REPO"]
        result = self.child("locate", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["repository"], str(self.repo))
        self.assertEqual(config.read_bytes(), before)
        self.assertEqual(list(config.parent.iterdir()), [config])

    def test_invalid_explicit_or_environment_selection_never_falls_back(self):
        candidates = (str(self.root / "missing"), "", "   ", str(self.caller), str(self.repo / "fishcut"))
        for candidate in candidates:
            os.environ["FISHCUT_REPO"] = str(self.other)
            for command in (("locate", "--repo", candidate), ("run", "--repo", candidate, "--", "inspect")):
                with self.subTest(command=command):
                    result = self.child(*command)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertEqual(result.stdout, "")
                    self.assertIn("fishcut:", result.stderr)
                    self.assertNotIn("Traceback", result.stderr)
            os.environ["FISHCUT_REPO"] = candidate
            result = self.child("locate")
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertEqual(result.stdout, "")
        self.assertEqual(list(self.caller.iterdir()), [])

    def test_checkout_requires_nonempty_local_cli_and_production_guides(self):
        names = ("fishcut", ".agents/skills/fishcut/references/WORKFLOW.md")
        for index, name in enumerate(names):
            repo = self.checkout(f"invalid marker {index}")
            marker = repo / name
            marker.unlink()
            for kind in ("missing", "empty", "directory", "external link"):
                with self.subTest(marker=name, kind=kind):
                    if kind == "empty":
                        marker.write_text("", encoding="utf-8")
                    elif kind == "directory":
                        marker.unlink()
                        marker.mkdir()
                    elif kind == "external link":
                        marker.rmdir()
                        outside = self.root / f"outside-{index}"
                        outside.write_text("not owned by checkout\n", encoding="utf-8")
                        marker.symlink_to(outside)
                    result = self.child("run", "--repo", str(repo), "--", "inspect")
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(name, result.stderr)

    def test_checkout_requires_an_executable_cli(self):
        (self.repo / "fishcut").chmod(0o644)
        result = self.child("run", "--", "inspect")
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("fishcut is not executable", result.stderr)

    def test_run_passes_literal_argv_environment_and_child_status(self):
        os.environ["FISHCUT_REPO"] = str(self.repo)
        os.environ["FISHCUT_TEST_VALUE"] = "preserved"
        arguments = ["render", "two words", "한국어", "$(touch INJECTED)", "; touch INJECTED", "*.mp4", "--repo", "literal"]
        before = Path.cwd()
        result = self.child("run", "--repo", str(self.other), "--", *arguments)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {
            "cwd": str(self.other), "argv": arguments, "environment": "preserved"
        })
        self.assertIn("caller-relative", result.stderr)
        self.assertFalse((self.other / "INJECTED").exists())
        self.assertEqual(Path.cwd(), before)
        result = self.child("run", "--", "--fail")
        self.assertEqual(result.returncode, 17, result.stderr)

    @unittest.skipUnless(os.name == "posix", "POSIX signal status")
    def test_run_preserves_signal_termination(self):
        result = self.child("run", "--", "--signal")
        self.assertEqual(result.returncode, -signal.SIGTERM, result.stderr)

    def test_run_has_no_shell_and_requires_separator_and_nonempty_arguments(self):
        output, errors = io.StringIO(), io.StringIO()
        with mock.patch.object(WRAPPER.subprocess, "run", return_value=subprocess.CompletedProcess([], 23)) as run:
            with redirect_stdout(output), redirect_stderr(errors):
                status = WRAPPER.main(["run", "--repo", str(self.repo), "--", "a;b"])
        self.assertEqual(status, 23, errors.getvalue())
        run.assert_called_once_with([str(self.repo / "fishcut"), "a;b"], cwd=self.repo, check=False)
        for args in (("run",), ("run", "--"), ("run", "render")):
            result = self.child(*args)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertEqual(result.stdout, "")

    def test_installer_requires_runtime_and_check_is_read_only(self):
        result = self.install()
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(list(self.home.iterdir()), [])
        for runtime in ("claude", "codex", "cursor", "gemini", "pi", "gjc"):
            with self.subTest(runtime=runtime):
                result = self.install("--runtime", runtime, "--check")
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("status: missing", result.stdout)
                self.assertIn("target-real: <missing>", result.stdout)
                self.assertEqual(list(self.home.iterdir()), [])
        self.assertFalse((self.repo / ".claude").exists())
        self.assertFalse((self.repo / ".gjc").exists())

    def test_user_runtime_links_are_absolute_idempotent_and_report_real_target(self):
        for runtime in ("claude", "codex", "cursor", "gemini", "pi", "gjc"):
            with self.subTest(runtime=runtime):
                result = self.install("--runtime", runtime)
                self.assertEqual(result.returncode, 0, result.stderr)
                target = self.user_target(runtime)
                self.assertTrue(target.is_symlink())
                self.assertEqual(os.readlink(target), str(self.skill()))
                self.assertEqual(target.resolve(), self.skill())
                original = target.lstat()
                result = self.install("--runtime", runtime)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(target.lstat().st_ino, original.st_ino)
                result = self.install("--runtime", runtime, "--check")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"target-real: {self.skill()}", result.stdout)
        self.assertFalse((self.home / ".gjc" / "config.json").exists())

    def test_project_links_are_relative_codex_is_source_and_public_repo_works(self):
        public = self.checkout("public source archive", with_git=False)
        for runtime in ("claude", "codex", "cursor", "gemini", "pi", "gjc"):
            result = self.install("--runtime", runtime, "--scope", "project", repo=public)
            self.assertEqual(result.returncode, 0, result.stderr)
            result = self.install("--runtime", runtime, "--scope", "project", "--check", repo=public)
            self.assertEqual(result.returncode, 0, result.stderr)
        claude = public / ".claude" / "skills" / "fishcut"
        gjc = public / ".gjc" / "skills"
        self.assertEqual(os.readlink(claude), "../../.agents/skills/fishcut")
        self.assertEqual(claude.resolve(), self.skill(public))
        self.assertEqual(os.readlink(gjc), "../.agents/skills")
        self.assertEqual(gjc.resolve(), self.skill(public).parent)
        self.assertFalse(self.skill(public).is_symlink())
        self.assertEqual(list(self.home.iterdir()), [])
        result = self.child("locate", "--json", script=self.wrapper(public))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["repository"], str(public))

    def test_installer_preserves_file_directory_foreign_and_dangling_conflicts(self):
        for index, kind in enumerate(("file", "directory", "foreign link", "dangling link")):
            home = self.root / f"conflict home {index}"
            home.mkdir()
            target = home / ".agents" / "skills" / "fishcut"
            target.parent.mkdir(parents=True)
            if kind == "file":
                target.write_text("user data\n", encoding="utf-8")
            elif kind == "directory":
                target.mkdir()
                (target / "user.txt").write_text("user data\n", encoding="utf-8")
            else:
                destination = self.root / f"foreign {index}"
                if kind == "foreign link":
                    destination.mkdir()
                target.symlink_to(destination, target_is_directory=True)
            original = target.lstat()
            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                for extra, status in (((), 2), (("--check",), 1)):
                    result = self.install("--runtime", "codex", *extra)
                    self.assertEqual(result.returncode, status, result.stderr)
                    self.assertEqual(target.lstat().st_ino, original.st_ino)
                    self.assertIn("status: conflict", result.stdout)
            if kind == "file":
                self.assertEqual(target.read_text(encoding="utf-8"), "user data\n")
            elif kind == "directory":
                self.assertEqual((target / "user.txt").read_text(encoding="utf-8"), "user data\n")
            else:
                self.assertEqual(os.readlink(target), str(destination))

    def test_symlink_parents_rejected_for_check_install_and_idempotent_target(self):
        for index, kind in enumerate(("foreign", "dangling", "same source")):
            home = self.root / f"symlink home {index}"
            home.mkdir()
            parent = home / ".agents"
            destination = self.root / f"parent destination {index}"
            if kind == "same source":
                destination = self.repo / ".agents"
            elif kind == "foreign":
                destination.mkdir()
            parent.symlink_to(destination, target_is_directory=True)
            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                for extra in ((), ("--check",)):
                    result = self.install("--runtime", "codex", *extra)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertIn("parent is a symlink", result.stderr)
                    self.assertEqual(os.readlink(parent), str(destination))
            self.assertEqual(list(home.iterdir()), [parent])

    def test_installer_rejects_symlink_source_parents_source_and_entrypoint(self):
        for index, kind in enumerate(("parent escape", "same-repo parent", "source link", "entrypoint link")):
            repo = self.checkout(f"invalid source {index}")
            source = self.skill(repo)
            if kind == "parent escape":
                (repo / ".agents").rename(self.root / f"outside agents {index}")
                (repo / ".agents").symlink_to(self.root / f"outside agents {index}", target_is_directory=True)
            elif kind == "same-repo parent":
                (repo / ".agents" / "skills").rename(repo / "local-skills")
                (repo / ".agents" / "skills").symlink_to(repo / "local-skills", target_is_directory=True)
            elif kind == "source link":
                source.rename(repo / "local-skill")
                source.symlink_to(repo / "local-skill", target_is_directory=True)
            else:
                (source / "SKILL.md").rename(source / "entry.md")
                (source / "SKILL.md").symlink_to(source / "entry.md")
            result = self.install("--runtime", "claude", repo=repo)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertEqual(list(self.home.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
