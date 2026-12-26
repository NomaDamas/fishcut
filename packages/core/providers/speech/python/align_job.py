#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""File-in/file-out alignment job for the provider `whispermlx`.

    uv run --script align_job.py <request.json> <result.json>

request: {"audio": absolute wav path, "language": "ko"|"en",
          "whisper_model": "large-v3-turbo", "align_model": HF repo or null, "chunk_size": 15,
          "work_dir": absolute folder for the raw transcript,
          "message": what the job says while whispermlx runs (optional)}
result:  {"words": [{"text": str, "start": seconds, "end": seconds}], "raw": path, "command": [...]}

The transcriber is the pinned whispermlx command (`item_timings.WHISPERMLX`, item_timings.py beside this file) and its reader with the
repetition guard (`item_timings.words_of`). The language picks the align model (#827): Korean passes the
Korean wav2vec2 model, other languages let whispermlx choose. Plain fields only.
"""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path


def load_item_timings():
    spec = importlib.util.spec_from_file_location("item_timings", Path(__file__).resolve().parent / "item_timings.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    request_path, result_path = Path(sys.argv[1]), Path(sys.argv[2])
    req = json.loads(request_path.read_text(encoding="utf-8"))
    it = load_item_timings()
    audio = Path(req["audio"])
    out_dir = Path(req["work_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        *it.WHISPERMLX, str(audio),
        "--language", req["language"],
        "--model", req.get("whisper_model") or "large-v3-turbo",
        "--chunk_size", str(req.get("chunk_size") or 15),
        "--output_format", "json",
        "--output_dir", str(out_dir),
        "--print_progress", "False",
    ]
    if req.get("align_model"):
        cmd += ["--device", "mps", "--align_model", req["align_model"]]
    print(json.dumps({"progress": 0.05, "message": req.get("message") or "whispermlx"}), flush=True)
    subprocess.run(cmd, check=True, stdout=sys.stderr)
    raw = out_dir / f"{audio.stem}.json"
    try:
        words = it.words_of(raw)
    except it.InputError as exc:
        sys.exit(f"[align_job] {exc}")
    result = {
        "words": [{"text": w["word"], "start": w["start"], "end": w.get("end", w["start"])} for w in words],
        "raw": str(raw),
        "command": cmd,
    }
    print(json.dumps({"progress": 1, "message": "done"}), flush=True)
    result_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
