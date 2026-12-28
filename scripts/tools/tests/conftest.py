"""The repository tools import shared helpers such as envfile.py as siblings, as they do when run directly."""

import os
import pathlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

# no test reads the API keys the person saved in the keychain (envfile.keychain_value): a service name nothing uses
os.environ.setdefault("FISHCUT_KEYCHAIN_SERVICE", f"fishcut-test-{os.getpid()}")
# no test reads this computer's local sound index (local_sounds.py); a test that wants one sets a temp one
import local_sounds  # noqa: E402

os.environ.setdefault(local_sounds.ENV, "")
if _problem := local_sounds.outside_temp():
    raise pytest.UsageError(_problem)
os.environ[local_sounds.ENV] = ""
# no test reads or writes this computer's addons (packages/core/addons: the installed HyperFrames and audio pack in the
# data folder); a test that wants an addons folder sets its own with monkeypatch.setenv
import tempfile  # noqa: E402

os.environ["FISHCUT_ADDONS_DIR"] = str(pathlib.Path(tempfile.gettempdir()) / f"fishcut-test-addons-{os.getpid()}")
