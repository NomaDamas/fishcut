"""File-only adapter to an installed official Stable Audio 3 Medium MLX CLI.

Usage: /path/to/installed/python stable_audio_job.py request.json result.json
No server imports. No package/model installation. The request selects an installed
runtime and carries only prompt/options/file paths, never an editor document.
"""
import contextlib
import importlib
import json
import math
import os
from pathlib import Path
import runpy
import re
import sys
import wave

RULES = json.loads((Path(__file__).resolve().parents[1] / "stable-audio-runtime.json").read_text())


def run(request_path, result_path):
    req = json.loads(Path(request_path).read_text())
    runtime = Path(req["runtime"]).resolve()
    out = Path(req["out"])
    kind = req["audio_type"]
    seconds = req["seconds"]
    seed = req["seed"]
    if kind not in RULES["types"] or not isinstance(req["prompt"], str) or not req["prompt"].strip():
        raise ValueError("invalid audio request")
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or not RULES["duration_seconds"]["min"] <= seconds <= RULES["duration_seconds"]["max"]:
        raise ValueError("invalid duration")
    if not isinstance(seed, int) or isinstance(seed, bool) or not RULES["seed"]["min"] <= seed <= RULES["seed"]["max"] or not out.is_absolute():
        raise ValueError("invalid seed or output path")
    for name in RULES["scripts"] + RULES["weights"]:
        path = runtime / name
        if not path.is_file() or path.stat().st_size == 0:
            raise RuntimeError("missing local runtime file: " + name)
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
    os.chdir(runtime)
    sys.path.insert(0, str(runtime / "scripts"))
    # Replace the upstream lazy downloader in memory, not on disk. A missing file
    # or a changed runtime can never fall through to hf_hub_download.
    weights = importlib.import_module("weights")

    def local_only(name):
        if name not in RULES["weights"]:
            raise RuntimeError("unsupported local weight requested")
        path = runtime / name
        if not path.is_file() or path.stat().st_size == 0:
            raise RuntimeError("required local weight is missing")
        return path

    weights.ensure_local = local_only
    prompt = RULES["types"][kind]["prefix"] + req["prompt"].strip()
    sys.argv = [str(runtime / "scripts" / "sa3_mlx.py"), "--prompt", prompt,
                "--dit", "medium", "--decoder", "same-l", "--seconds", str(seconds),
                "--seed", str(seed), "--steps", str(RULES["steps"]), "--cfg", str(RULES["cfg"]),
                "--out", str(out)]
    print(json.dumps({"progress": 0.05, "message": "Stable Audio 3 Medium"}), flush=True)
    report_stream = sys.stdout

    class StageOutput:
        pending = ""

        def isatty(self):
            return False

        def flush(self):
            sys.stderr.flush()

        def write(self, text):
            sys.stderr.write(text)
            self.pending += text
            while "\n" in self.pending:
                line, self.pending = self.pending.split("\n", 1)
                stage = re.search(r"\[([1-5])/5\]", line)
                if stage:
                    index = int(stage.group(1))
                    report_stream.write(json.dumps({"progress": index / 6,
                                                   "message": f"Stable Audio 단계 {index}/5"}) + "\n")
                    report_stream.flush()
            return len(text)

    with contextlib.redirect_stdout(StageOutput()):
        runpy.run_path(str(runtime / "scripts" / "sa3_mlx.py"), run_name="__main__")
    with wave.open(str(out), "rb") as audio:
        rate, channels, frames = audio.getframerate(), audio.getnchannels(), audio.getnframes()
        if rate != RULES["sample_rate"] or channels != RULES["channels"] or frames <= 0:
            raise RuntimeError("invalid generated WAV")
        if abs(frames / rate - seconds) > 0.1:
            raise RuntimeError("generated WAV duration differs from request")
        if len(audio.readframes(frames)) != frames * channels * audio.getsampwidth():
            raise RuntimeError("truncated generated WAV")
    Path(result_path).write_text(json.dumps({"path": str(out), "bytes": out.stat().st_size,
                                           "sample_rate": rate, "channels": channels, "frames": frames}))
    print(json.dumps({"progress": 1}), flush=True)


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2])
