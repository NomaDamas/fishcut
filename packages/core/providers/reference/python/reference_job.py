#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""File-in/file-out reference analysis job for the v2 provider `local-reference`.

    uv run --script reference_job.py <request.json> <result.json>

request: {"video": absolute path, "duration_s": seconds,
          "language": "auto"|"ko"|"en", "transcript": bool, "work_dir": absolute folder for the transcript cache}
result:  {"cuts": [0, ..., duration] seconds, "lines": [[start, end, text], ...], "transcript_source": str|null}

The cut times are `analyze_ref.cuts` (analyze_ref.py beside this file) (ffmpeg scene score, flicker merged) and the transcript is v1's
`analyze_ref.transcribe` (the pinned whispermlx command, checked timestamps). Plain fields only.
"""
import importlib.util
import json
import sys
from pathlib import Path


def load_analyze_ref():
    spec = importlib.util.spec_from_file_location("analyze_ref", Path(__file__).resolve().parent / "analyze_ref.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    request_path, result_path = Path(sys.argv[1]), Path(sys.argv[2])
    req = json.loads(request_path.read_text(encoding="utf-8"))
    ar = load_analyze_ref()
    video = Path(req["video"])
    duration = float(req["duration_s"])
    print(json.dumps({"progress": 0.05, "message": "편집점"}), flush=True)
    cuts = ar.cuts(video, duration)
    lines, source = [], None
    if req.get("transcript"):
        print(json.dumps({"progress": 0.3, "message": "전사"}), flush=True)
        work = Path(req["work_dir"])
        work.mkdir(parents=True, exist_ok=True)
        try:
            rows, source = ar.transcribe(video, work, duration, req.get("language") or "auto")
        except (RuntimeError, ValueError) as exc:
            sys.exit(f"[reference_job] {exc}")
        lines = [[s, e, t] for s, e, t in rows]
    print(json.dumps({"progress": 1, "message": "done"}), flush=True)
    result_path.write_text(
        json.dumps({"cuts": cuts, "lines": lines, "transcript_source": source}, ensure_ascii=False),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
