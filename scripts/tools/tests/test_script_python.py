"""A script that holds its packages at a date also holds its Python (#2809). On a computer without Python uv downloads the
newest one, and the packages of that date have no build for a Python released later. Nothing here goes online."""

import importlib.machinery
import importlib.util
import re
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_cli", str(TOOLS))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("fishcut_tools_cli", loader))
loader.exec_module(cli)


def held_at_a_date(text: str) -> bool:
    return "exclude-newer" in cli.script_header(text).get("tool", {}).get("uv", {})


def takes_any_later_python(text: str) -> bool:
    return not re.search(r"<|==|~=", cli.script_header(text).get("requires-python", ""))


@pytest.mark.parametrize(("python", "open_ended"), [
    (">=3.14", True), (">=3.14,<3.15", False), ("==3.12.*", False), ("~=3.12.0", False), (None, True)])
def test_reads_the_upper_end_of_the_python_range(python, open_ended):
    line = f'# requires-python = "{python}"  # a comment\n' if python else ""
    text = f'# /// script\n{line}# dependencies = ["numpy"]\n#\n# [tool.uv]\n# exclude-newer = "2026-09-24T00:00:00Z"\n# ///\n'
    assert held_at_a_date(text)
    assert takes_any_later_python(text) is open_ended


def test_every_script_held_at_a_date_caps_its_python():
    texts = {f: (cli.ROOT / f).read_text(encoding="utf-8") for f in cli.repo_files(cli.ROOT) if f.endswith(".py")}
    held = {f for f, text in texts.items() if held_at_a_date(text)}
    assert held, "no script header was read"
    assert sorted(f for f in held if takes_any_later_python(texts[f])) == []
