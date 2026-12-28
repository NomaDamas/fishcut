"""The HyperFrames provider's Python imports its helpers (safe_area.py, voice_fx.py, fit_music.py) as siblings, as it
does when run directly, so the tests put that folder first on the path."""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

# no test reads this computer's addons (packages/core/addons: the installed HyperFrames and audio pack in the data folder)
import os  # noqa: E402
import tempfile  # noqa: E402

os.environ["FISHCUT_ADDONS_DIR"] = str(pathlib.Path(tempfile.gettempdir()) / f"fishcut-test-addons-{os.getpid()}")
