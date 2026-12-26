"""What to tell a person when a tool run directly cannot find the pinned ffmpeg and ffprobe (the pinned build, #1114).

Tools that run ffmpeg read FISHCUT_FFMPEG and FISHCUT_FFPROBE from the environment, and never look on PATH. ./fishcut
sets both; a tool run by hand needs `. scripts/ffmpeg/env.sh`. The message says what is wrong, then what to run, and tells
apart a variable that is not set from a value that is not the path of an executable file.
"""

from __future__ import annotations

import os
import shlex
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_SH = ROOT / "scripts" / "ffmpeg" / "env.sh"

# What a tool puts in its FFMPEG / FFPROBE constant when the variable is empty; `problem` reads it back as "not set".
UNSET = "{name} is not set"


def unset_value(name: str) -> str:
    return UNSET.format(name=name)


def hint(reset: bool, env_sh: Path = ENV_SH) -> str:
    """What to run so the two variables point at the pinned build (#1114).

    The path of env.sh is absolute, so it works from any folder. env.sh does nothing while both variables are
    non-empty, so wrong values (`reset`) must be unset first or the same error comes back.
    """
    source = f". {shlex.quote(str(env_sh))}"
    if reset:
        source = f"unset FISHCUT_FFMPEG FISHCUT_FFPROBE; {source}"
    return f"run `{source}` to point them at the pinned build (#1114; `./fishcut ffmpeg build` builds it)"


def problem(ffmpeg: str, ffprobe: str, env_sh: Path = ENV_SH) -> str:
    """One line naming each of FISHCUT_FFMPEG and FISHCUT_FFPROBE that is unset or not a path to an executable file, or "".

    A value without a directory part would be found on PATH when run, which the pinned build never is (#1114).
    """
    problems = []
    any_unset = False
    for name, value in (("FISHCUT_FFMPEG", ffmpeg), ("FISHCUT_FFPROBE", ffprobe)):
        if value == unset_value(name):
            problems.append(unset_value(name))
            any_unset = True
        elif os.sep not in value or not (os.path.isfile(value) and os.access(value, os.X_OK)):
            problems.append(f"{name} is not the path of an executable file ({value})")
    # env.sh sets both variables when either is empty; only when both are set and wrong must they be unset first.
    return f"{'; '.join(problems)}; {hint(not any_unset, env_sh)}" if problems else ""
