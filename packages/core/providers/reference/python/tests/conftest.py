import sys
from pathlib import Path

# the modules under test (tts.py, item_timings.py) sit one folder up
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
