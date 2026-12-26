#!/usr/bin/env python3
"""Install or inspect the repository-owned Fishcut skill links.

People should use `fishcut external-agents` (the CLI, also in fishcut.app; no Python). This script stays for the
project-scope links and for local scripts that call it.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys


RUNTIME_CHOICES = ("claude", "codex", "cursor", "gemini", "pi", "gjc")
# These read .agents/skills, in the project and in the home folder.
AGENTS_DIR_RUNTIMES = ("codex", "cursor", "gemini", "pi")
SCOPE_CHOICES = ("user", "project")
SKILL_NAME = "fishcut"


class InstallError(ValueError):
    """An installation request that would be unsafe or cannot be satisfied."""


def repository_root() -> Path:
    """Return the checkout containing this installer, not the caller's cwd."""
    return Path(__file__).resolve(strict=True).parents[2]


def source_path() -> Path:
    root = repository_root()
    source = root / ".agents" / "skills" / SKILL_NAME
    if not source.is_dir() or source.is_symlink() or not (source / "SKILL.md").is_file():
        raise InstallError(f"Skill source must be a real directory: {source}")
    try:
        root_real = root.resolve(strict=True)
        source_real = source.resolve(strict=True)
        source_real.relative_to(root_real)
    except ValueError:
        raise InstallError(f"Skill source leaves the repository: {source}") from None
    if source_real != source.absolute():
        raise InstallError(f"Skill source has a symlink parent: {source}")
    skill_file = source / "SKILL.md"
    if skill_file.is_symlink():
        raise InstallError(f"Skill entrypoint must be a regular file: {skill_file}")
    try:
        skill_file.resolve(strict=True).relative_to(source_real)
    except ValueError:
        raise InstallError(f"Skill entrypoint leaves the source directory: {skill_file}") from None
    return source


def home_path() -> Path:
    home = Path.home().expanduser()
    if not home.is_absolute() or home.is_symlink() or not home.is_dir():
        raise InstallError(f"Home must be an absolute real directory: {home}")
    return home.resolve(strict=True)


def target_for(runtime: str, scope: str, root: Path, source: Path) -> tuple[Path, Path | None]:
    """Return (target, expected link target); None means an existing project source."""
    if scope == "project":
        if runtime == "claude":
            target = root / ".claude" / "skills" / SKILL_NAME
            expected = Path(os.path.relpath(source, target.parent))
        elif runtime in AGENTS_DIR_RUNTIMES:
            return source, None
        else:
            target = root / ".gjc" / "skills"
            expected = Path("../.agents/skills")
        return target, expected

    home = home_path()
    if runtime == "claude":
        return home / ".claude" / "skills" / SKILL_NAME, source
    if runtime in AGENTS_DIR_RUNTIMES:
        return home / ".agents" / "skills" / SKILL_NAME, source
    return home / ".gjc" / "agent" / "skills" / SKILL_NAME, source


def ensure_within(path: Path, root: Path, label: str) -> None:
    try:
        path.resolve(strict=False).relative_to(root.resolve(strict=True))
    except ValueError:
        raise InstallError(f"{label} leaves the repository: {path}") from None


def check_parents(target: Path, boundary: Path) -> None:
    """Reject symlink or non-directory parents before creating anything."""
    boundary = boundary.resolve(strict=True)
    current = target.parent
    while True:
        if current == boundary:
            return
        try:
            current.relative_to(boundary)
        except ValueError:
            raise InstallError(f"Target parent leaves its boundary: {current}") from None
        if current.is_symlink():
            raise InstallError(f"Target parent is a symlink: {current}")
        if current.exists():
            if not current.is_dir():
                raise InstallError(f"Target parent is not a directory: {current}")
        current = current.parent


def link_real_target(target: Path) -> Path | None:
    if not target.is_symlink():
        return None
    try:
        return target.resolve(strict=True)
    except FileNotFoundError:
        return None


def inspect_target(target: Path, expected: Path | None, source: Path) -> tuple[str, Path | None]:
    """Return a status and the target's real destination without changing the filesystem."""
    if expected is None:
        return ("ok", source.resolve(strict=True))
    if not target.exists() and not target.is_symlink():
        return ("missing", None)
    if not target.is_symlink():
        return ("conflict", target.resolve(strict=True))
    real = link_real_target(target)
    if real is None:
        return ("conflict", None)
    if expected.is_absolute():
        desired = expected.resolve(strict=True)
    else:
        desired = (target.parent / expected).resolve(strict=True)
    if real == desired:
        return ("ok", real)
    return ("conflict", real)


def report(runtime: str, scope: str, source: Path, target: Path, status: str, real: Path | None) -> None:
    print(f"source: {source}")
    print(f"runtime: {runtime}")
    print(f"scope: {scope}")
    print(f"target: {target}")
    print(f"target-real: {real if real is not None else '<missing>'}")
    print(f"status: {status}")


def install(runtime: str, scope: str, check: bool) -> int:
    source = source_path()
    root = repository_root()
    target, expected = target_for(runtime, scope, root, source)
    boundary = home_path() if scope == "user" else root
    check_parents(target, boundary)
    if scope == "project" and expected is not None:
        # The relative destination may be valid before its link-parent directories exist.
        expected_real = (target.parent / expected).resolve(strict=False)
        ensure_within(expected_real, root, "Project link target")
    status, real = inspect_target(target, expected, source)
    if check:
        report(runtime, scope, source, target, status, real)
        return 0 if status == "ok" else 1
    if status == "conflict":
        report(runtime, scope, source, target, status, real)
        raise InstallError(f"Refusing to replace existing target: {target}")
    if status == "ok":
        report(runtime, scope, source, target, status, real)
        return 0
    if expected is None:
        raise InstallError(f"Missing project source: {source}")

    target.parent.mkdir(parents=True, exist_ok=True)
    # Re-check after mkdir to avoid replacing a path created by another process.
    check_parents(target, boundary)
    status, real = inspect_target(target, expected, source)
    if status != "missing":
        if status == "conflict":
            report(runtime, scope, source, target, status, real)
            raise InstallError(f"Refusing to replace existing target: {target}")
        report(runtime, scope, source, target, status, real)
        return 0
    link_target = source if scope == "user" else expected
    target.symlink_to(link_target, target_is_directory=True)
    status, real = inspect_target(target, expected, source)
    if status != "ok":
        raise InstallError(f"Installed target did not resolve to source: {target}")
    report(runtime, scope, source, target, status, real)
    return 0


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    result.add_argument("--runtime", choices=RUNTIME_CHOICES, required=True)
    result.add_argument("--scope", choices=SCOPE_CHOICES, default="user")
    result.add_argument("--check", action="store_true", help="Inspect without creating directories or links")
    return result


def main(argv: list[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    try:
        return install(arguments.runtime, arguments.scope, arguments.check)
    except (InstallError, OSError, RuntimeError, ValueError) as error:
        print(f"install_skill: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
