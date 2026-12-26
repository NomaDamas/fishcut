import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PUBLIC_DMG = Path(__file__).resolve().parents[1] / "public_dmg.py"

POLICY = """| path | reason |
|---|---|
| `research/` | local |
| `projects/` | local |
| `docs/private/` | internal |
| `**/prompts/*.json` | private |
| `packages/core/library/audio/pack.json` | private pack |
| `approved/**` | private sample |
"""


class PublicDmgTest(unittest.TestCase):
    def test_release_checkout_and_final_bundle_apply_the_same_tag_policy(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "source"
            release = Path(tmp) / "release"
            source.mkdir()
            git = ["git", "-C", str(source)]
            subprocess.run([*git, "init", "-q"], check=True)
            paths = {
                "PUBLIC_EXPORT.md": POLICY,
                ".agents/skills/fishcut/references/WORKFLOW.md": "public guide",
                "packages/core/library/audio/starter.json": "public asset",
                "packages/core/library/audio/pack.json": "private asset",
                "approved/script.md": "private sample",
                "packages/core/prompts/private.json": "private transcript",
            }
            for name, content in paths.items():
                path = source / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)
            subprocess.run([*git, "add", "."], check=True)
            subprocess.run([*git, "-c", "user.name=Fixture", "-c", "user.email=test@example.test",
                            "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"], check=True)

            # The old tag has no packaging tool. A branch with the same name has a newer policy and source.
            tag = "fixture-release"
            sha = subprocess.check_output([*git, "rev-parse", "HEAD"])
            subprocess.run([*git, "tag", tag], check=True)
            subprocess.run([*git, "switch", "-qc", tag], check=True)
            (source / "PUBLIC_EXPORT.md").write_text(POLICY.replace("approved/**", "another-folder/**"))
            subprocess.run([*git, "-c", "user.name=Fixture", "-c", "user.email=test@example.test",
                            "-c", "commit.gpgsign=false", "commit", "-qam", "different branch policy"], check=True)
            self.assertNotEqual(sha, subprocess.check_output([*git, "rev-parse", "HEAD"]))
            target = Path(tmp) / "release-source"
            subprocess.run([*git, "worktree", "add", "-q", "--detach", target, f"refs/tags/{tag}"], check=True)
            self.assertFalse((target / "scripts/tools/public_dmg.py").exists())

            def run_tool(operation, folder, *, check=True):
                return subprocess.run([sys.executable, PUBLIC_DMG, operation, "--source", target, folder],
                                      cwd=tmp, text=True, capture_output=True, check=check)

            run_tool("prepare", release)
            public = {"PUBLIC_EXPORT.md", ".agents/skills/fishcut/references/WORKFLOW.md", "packages/core/library/audio/starter.json"}
            tracked = subprocess.check_output(["git", "-C", release, "ls-files", "-z"]).split(b"\0")
            self.assertEqual({os.fsdecode(p) for p in tracked if p}, public)
            for name, content in paths.items():
                self.assertEqual((release / name).exists(), name in public)
                self.assertEqual((target / name).read_text(), content)
            self.assertEqual(subprocess.check_output(["git", "-C", release, "rev-parse", "HEAD"]), sha)

            program = release / "apps/desktop/dist/mac-arm64/fishcut.app/Contents/Resources/fishcut"
            program.mkdir(parents=True)
            (program / "build.json").write_text(json.dumps({"git_sha": "different revision"}))
            mismatch = run_tool("verify", program, check=False)
            self.assertNotEqual(mismatch.returncode, 0)
            self.assertIn("tag revision", mismatch.stderr)
            (program / "build.json").write_text(json.dumps({"git_sha": sha.decode().strip()}))
            for name in public - {"PUBLIC_EXPORT.md"}:
                path = program / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes((release / name).read_bytes())
            run_tool("verify", program)
            (program / "approved").mkdir()
            (program / "approved/script.md").write_text("excluded by the old tag policy only")
            rejected = run_tool("verify", program, check=False)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn("excluded path: approved/", rejected.stderr)
