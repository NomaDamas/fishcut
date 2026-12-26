"""Exercise the real shell launcher with isolated Bun installations and a small PATH."""

import os
import shlex
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


def executable(path, script):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n" + script)
    path.chmod(0o755)
    return path


def install_bun(path):
    return executable(path, """
printf '%s\\0' "$0" "$@" > "$LOG/bun"
case "$1" in */ffmpeg/index.ts) echo 'export FISHCUT_FFMPEG=/fixture/ffmpeg FISHCUT_FFPROBE=/fixture/ffprobe';; esac
exit "${BUN_STATUS:-0}"
""")


@pytest.fixture
def launcher(tmp_path):
    root = tmp_path / "checkout with spaces"
    (root / "scripts/ffmpeg").mkdir(parents=True)
    # Map the two machine-wide locations into the fixture so missing-Bun tests work on developer Macs too.
    source = (ROOT / "fishcut").read_text()
    for location, name in [("/opt/homebrew/bin/bun", "apple-brew"), ("/usr/local/bin/bun", "local")]:
        source = source.replace(location, shlex.quote(str(tmp_path / name / "bin/bun")))
    entry = root / "fishcut"
    entry.write_text(source)
    entry.chmod(0o755)
    shutil.copyfile(ROOT / "scripts/ffmpeg/env.sh", root / "scripts/ffmpeg/env.sh")
    executable(root / "scripts/tools/fishcut_tools.py", """
printf '%s\\0' "$PATH" "$@" > "$LOG/tool"
if [ "${RUN_CHILD:-}" = 1 ]; then bun child; fi
exit "${TOOL_STATUS:-0}"
""")
    tools = tmp_path / "path"
    tools.mkdir()
    for name in ("bash", "dirname", "readlink"):
        (tools / name).symlink_to(shutil.which(name))
    link = tmp_path / "fishcut"
    link.symlink_to(entry.relative_to(tmp_path))
    env = {"PATH": str(tools), "HOME": str(tmp_path / "home"), "BUN_INSTALL": str(tmp_path / "bun install"),
           "LOG": str(tmp_path)}

    def run(*args, **overrides):
        return subprocess.run([link, *args], cwd=tmp_path, env={**env, **overrides}, capture_output=True, text=True)
    return run


def recorded(tmp_path, name):
    return (tmp_path / name).read_bytes().decode().rstrip("\0").split("\0")


@pytest.mark.parametrize("selected", ["path", "bun install/bin", "home/.bun/bin", "apple-brew/bin", "local/bin"])
def test_cli_search_order_and_argument_boundaries(tmp_path, launcher, selected):
    locations = ["path", "bun install/bin", "home/.bun/bin", "apple-brew/bin", "local/bin"]
    for location in locations[locations.index(selected):]:
        install_bun(tmp_path / location / "bun")
    result = launcher("health", "one argument with spaces", BUN_STATUS="19")
    assert result.returncode == 19
    assert recorded(tmp_path, "bun") == [
        str(tmp_path / selected / "bun"), str(tmp_path / "checkout with spaces/apps/cli/main.ts"),
        "health", "one argument with spaces",
    ]


@pytest.mark.parametrize("ffmpeg_ready", [False, True])
def test_tool_setup_and_children_use_the_selected_bun(tmp_path, launcher, ffmpeg_ready):
    bun = install_bun(tmp_path / "bun install/bin/bun")
    overrides = {"FISHCUT_FFMPEG": "ffmpeg", "FISHCUT_FFPROBE": "ffprobe", "RUN_CHILD": "1"} if ffmpeg_ready else {}
    result = launcher("check", "--only", "one suite", TOOL_STATUS="23", **overrides)
    assert result.returncode == 23
    assert recorded(tmp_path, "tool") == [os.pathsep.join(map(str, [tmp_path / "path", bun.parent])), "check", "--only", "one suite"]
    argument = "child" if ffmpeg_ready else str(tmp_path / "checkout with spaces/packages/core/ffmpeg/index.ts")
    assert recorded(tmp_path, "bun") == [str(bun), argument]


def test_missing_bun_reports_install_help_only_when_needed(tmp_path, launcher):
    (tmp_path / "bun install/bin/bun").mkdir(parents=True)  # an executable directory is not Bun
    for command in ("health", "check"):
        result = launcher(command)
        assert result.returncode == 127
        assert "Bun was not found" in result.stderr and "PATH" in result.stderr
    assert launcher("ffmpeg", "id").returncode == 0
    assert launcher("licenses", FISHCUT_FFMPEG="ffmpeg", FISHCUT_FFPROBE="ffprobe").returncode == 0
