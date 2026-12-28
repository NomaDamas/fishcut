#!/usr/bin/env python3
"""Resolve the owning Fishcut checkout and invoke its CLI without a shell."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


class InputError(ValueError):
    """An actionable checkout or invocation error."""


def validate_repo(value):
    if not isinstance(value, str) or not value.strip():
        raise InputError("Repository path must be a nonempty string")
    repo = Path(value).expanduser().resolve(strict=True)
    if not repo.is_dir():
        raise InputError(f"Repository is not a directory: {repo}")
    for name in ("fishcut", ".agents/skills/fishcut/references/WORKFLOW.md"):
        file = repo / name
        if not file.is_file():
            raise InputError(f"Invalid Fishcut checkout {repo}: missing {name} file")
        try:
            file.resolve(strict=True).relative_to(repo)
        except ValueError:
            raise InputError(f"Invalid Fishcut checkout {repo}: {name} leaves the checkout") from None
        with file.open("rb") as stream:
            if not stream.read(1):
                raise InputError(f"Invalid Fishcut checkout {repo}: empty {name} file")
        if name == "fishcut" and not os.access(file, os.X_OK):
            raise InputError(f"Invalid Fishcut checkout {repo}: {name} is not executable")
    for name in ("apps/cli", "packages/core"):
        directory = repo / name
        if not directory.is_dir():
            raise InputError(f"Invalid Fishcut checkout {repo}: missing {name} directory")
        try:
            directory.resolve(strict=True).relative_to(repo)
        except ValueError:
            raise InputError(f"Invalid Fishcut checkout {repo}: {name} leaves the checkout") from None
    # Linked worktrees and public source archives do not require a .git directory.
    return repo


def locate(override=None):
    if override is not None:
        return validate_repo(override)
    if "FISHCUT_REPO" in os.environ:
        return validate_repo(os.environ["FISHCUT_REPO"])
    # Follow runtime skill links to the repository-owned source, never caller cwd.
    return validate_repo(str(Path(__file__).resolve(strict=True).parents[4]))


def parser():
    result = argparse.ArgumentParser(
        description=__doc__,
        epilog=(
            "Selection: --repo > FISHCUT_REPO > this script's owning checkout. "
            "Invalid selections fail without fallback. Resolve caller-relative asset paths "
            "before run: the child uses the selected checkout as its working directory."
        ),
        allow_abbrev=False,
    )
    commands = result.add_subparsers(dest="command", required=True)
    location = commands.add_parser("locate", help="Print the resolved checkout without writing", allow_abbrev=False)
    location.add_argument("--repo", metavar="PATH", help="Select this checkout without saving a default")
    location.add_argument("--json", action="store_true", help="Print a JSON repository object")
    run = commands.add_parser("run", help="Run literal fishcut CLI arguments after --", allow_abbrev=False)
    run.add_argument("--repo", metavar="PATH", help="Select this checkout without saving a default")
    run.add_argument("args", nargs=argparse.REMAINDER, help="-- followed by fishcut CLI arguments")
    return result


def main(argv=None):
    arguments = parser().parse_args(argv)
    try:
        if arguments.command == "locate":
            repo = locate(arguments.repo)
            print(json.dumps({"repository": str(repo)}, ensure_ascii=False) if arguments.json else repo)
            return 0
        if not arguments.args or arguments.args[0] != "--" or len(arguments.args) == 1:
            raise InputError("Usage: run [--repo PATH] -- <fishcut CLI args...>")
        repo = locate(arguments.repo)
        if Path.cwd() != repo:
            print(
                f"fishcut: child cwd is {repo}; resolve caller-relative asset paths before run",
                file=sys.stderr,
            )
        completed = subprocess.run(
            [str(repo / "fishcut"), *arguments.args[1:]],
            cwd=repo,
            check=False,
        )
        return completed.returncode
    except (OSError, ValueError, RuntimeError, IndexError) as error:
        print(f"fishcut: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    status = main()
    # Preserve child signal termination as well as ordinary numeric exit codes.
    if status < 0:
        import signal

        signal.signal(-status, signal.SIG_DFL)
        os.kill(os.getpid(), -status)
    sys.exit(status)
