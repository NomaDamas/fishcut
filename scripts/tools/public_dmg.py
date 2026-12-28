"""Prepare the release tag's public build inputs and verify the final packaged program folder."""
import argparse
import json
import os
import subprocess
from pathlib import Path

from fishcut_tools import POLICY, export_plan, head_files, validated_export_rules


def release_rules(source: Path):
    policy = subprocess.check_output(["git", "-C", source, "show", f"HEAD:{POLICY}"])
    return validated_export_rules(policy.decode("utf-8"))


def prepare(source: Path, dest: Path) -> None:
    # A fresh detached worktree retains the release SHA. Only public paths enter its index and filesystem.
    # The renderer, Pi guide copier, source stamp and git ls-files in stage.ts all read this same tree.
    if dest.exists():
        raise ValueError(f"public build folder already exists: {dest}")
    keep, _ = export_plan(release_rules(source), head_files(source))
    if not keep:
        raise ValueError("no public build inputs")
    subprocess.run(["git", "-C", source, "worktree", "add", "--detach", "--no-checkout", dest, "HEAD"], check=True)
    paths = b"".join(os.fsencode(path) + b"\0" for path, *_ in keep)
    subprocess.run(["git", "--literal-pathspecs", "-C", dest, "restore", "--source=HEAD", "--staged",
                    "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], input=paths, check=True)


def verify(source: Path, program: Path) -> None:
    build = json.loads((program / "build.json").read_text(encoding="utf-8"))
    revision = subprocess.check_output(["git", "-C", source, "rev-parse", "HEAD"], text=True).strip()
    if build.get("git_sha") != revision:
        raise ValueError("packaged build.json does not match the release tag revision")
    rules = release_rules(source)
    # Include symlinks themselves. Do not traverse linked dependency folders twice.
    for folder, dirs, files in os.walk(program, onerror=raise_walk_error):
        for name in [*dirs, *files]:
            path = Path(folder, name)
            rel = path.relative_to(program).as_posix()
            if path.is_dir():
                rel += "/"
            if any(rx.match(rel) for _, _, rx in rules):
                raise ValueError(f"public app contains an excluded path: {rel}")
            if path.is_symlink() and not path.resolve().is_relative_to(program):
                raise ValueError(f"public app link leaves the program folder: {rel}")


def raise_walk_error(error: OSError) -> None:
    raise error


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("prepare", "verify"))
    parser.add_argument("--source", required=True, type=Path, help="checkout of the exact release tag")
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    try:
        (prepare if args.operation == "prepare" else verify)(args.source.resolve(), args.folder.resolve())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"public DMG: {error}\n")
