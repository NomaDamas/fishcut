#!/usr/bin/env python3
"""Read one key from a .env file, and find an API key in the places Fishcut keeps them. The repository
tools (`giphy_search.py`) and `./fishcut check` share this reading.

The last line for the key wins and `export ` is allowed. A quoted value keeps everything inside the
quotes, `#` included. In an unquoted value a `#` at the start or after whitespace begins a comment, so
`KEY=abc # note` reads as `abc` while `KEY=abc#def` stays whole. Values are returned, never printed.

An API key (the names of api-keys.json) is looked up in this order: the process environment, the
checkout's .env, then the macOS keychain item the daemon reads (service `fishcut`, or the
FISHCUT_KEYCHAIN_SERVICE value; account = the key name; packages/core/providers/keys.ts). The keychain
is shared by every checkout and git worktree of this user, so a key saved once reaches a worktree that
has no .env of its own.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from collections.abc import Callable, Mapping
from pathlib import Path

COMMENT = re.compile(r"(?:^|\s)#")
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
KEYS = ROOT / "packages/core/providers/api-keys.json"
KEYCHAIN_SERVICE_ENV = "FISHCUT_KEYCHAIN_SERVICE"
DEFAULT_KEYCHAIN_SERVICE = "fishcut"
NAME = re.compile(r"[A-Z][A-Z0-9_]*")
SOURCES = ("environment", ".env", "keychain")
# A failing call `security` names, other than the search that ran and found nothing (packages/core/providers/keys.ts).
KEYCHAIN_FAILED = re.compile(r"^security: Sec(?!KeychainSearchCopyNext\b)\w+", re.MULTILINE)


def dotenv_value(raw: str) -> str:
    """The value part of one `KEY=value` line, without its quotes or a trailing comment."""
    raw = raw.strip()
    if len(raw) >= 2 and raw[0] in "\"'" and raw[0] in raw[1:]:
        return raw[1 : raw.index(raw[0], 1)]
    return COMMENT.split(raw, maxsplit=1)[0].strip()


def read_key(name: str, path: Path) -> str:
    """The value `path` gives `name`, or "" when the file, the line or the value is missing."""
    if not path.is_file():
        return ""
    value = ""
    found = False
    for line in path.read_text(encoding="utf-8").splitlines():
        key, sep, raw = line.strip().removeprefix("export ").partition("=")
        if sep and key.strip() == name:
            found = True
            value = dotenv_value(raw)
    return value if found else ""


def api_key_names() -> list[str]:
    """The API keys Fishcut reads, in the order the settings screen lists them."""
    return list(json.loads(KEYS.read_text(encoding="utf-8")))


def keychain_value(name: str, env: Mapping[str, str] = os.environ) -> str:
    """The keychain item the daemon reads for `name` (packages/core/providers/keys.ts), or "" when there is none
    or this is not macOS. The value is returned, never printed."""
    if sys.platform != "darwin" or not NAME.fullmatch(name):
        return ""
    service = env.get(KEYCHAIN_SERVICE_ENV) or DEFAULT_KEYCHAIN_SERVICE
    r = subprocess.run(["security", "find-generic-password", "-s", service, "-a", name, "-w"],
                       capture_output=True, text=True, check=False)
    if r.returncode == 0:
        return r.stdout.removesuffix("\n")
    detail = r.stderr.strip().splitlines()[0] if r.stderr.strip() else ""
    # exit 44 says "not there" only when the search ran: a process that outlived its login session gets it for every item (#2900)
    no_answer = r.returncode == 44 and KEYCHAIN_FAILED.search(r.stderr)
    if not no_answer and (r.returncode == 44 or "could not be found" in detail.lower() or "not found" in detail.lower()):
        return ""
    raise RuntimeError(
        f"macOS keychain lookup failed for {name}"
        + (f": {detail[:200]}" if detail else f" (security exited {r.returncode})")
    )


def find_key(name: str, root: Path = ROOT, env: Mapping[str, str] = os.environ, *,
             empty_env_disables: bool = False,
             keychain: Callable[[str, Mapping[str, str]], str] = keychain_value) -> tuple[str, str]:
    """(value, source) of `name`: source is "environment", ".env", "keychain", or "" when no place sets it.

    An empty environment value falls through to the files, unless `empty_env_disables`: then it is the
    answer, ("", "environment"), the way the speech providers let a person switch a key off."""
    if name in env and (env[name] or empty_env_disables):
        return env[name], "environment"
    value = read_key(name, root / ".env")
    if value:
        return value, ".env"
    value = keychain(name, env)
    return (value, "keychain") if value else ("", "")


def api_key(name: str, root: Path = ROOT, env: Mapping[str, str] = os.environ, *,
            empty_env_disables: bool = False) -> str:
    """The value of `name` from find_key(), or "". Never printed."""
    return find_key(name, root, env, empty_env_disables=empty_env_disables)[0]


def missing_message(name: str) -> str:
    """What to tell a person whose key is not set anywhere."""
    return (f"{name} is not set. Save it in Fishcut settings (API keys), export {name}, "
            f"or add {name}=<value> to .env at the repo root.")
