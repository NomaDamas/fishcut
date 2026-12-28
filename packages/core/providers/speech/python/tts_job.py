#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10,<3.15"
# dependencies = ["mlx-audio==0.4.8"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""File-in/file-out TTS job for the provider `mlx-qwen3-tts`.

    uv run --script tts_job.py <request.json> <result.json>

request: {"repo": HF model repo,
          "voice": {"mode": "preset"|"clone"|"design", "name"?: str, "instruct"?: str},
          "language": "ko"|"en", "temperature"?: float,
          "lines": [{"key": str, "text": str, "out": absolute wav path}]}
result:  {"lines": [{"key": str, "path": str}]}

Generation is tts.py beside this file (`gen_one`, `runtime_source`): the pinned mlx-audio and the voice store.
Plain fields only; this program knows nothing of the editor's files. Progress is one JSON line per clip on stdout.
"""
import argparse
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path


def load_tts():
    spec = importlib.util.spec_from_file_location("tts", Path(__file__).resolve().parent / "tts.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def source_of(voice):
    mode = voice.get("mode")
    if mode == "preset":
        source = {"mode": "preset", "preset_voice": voice["name"]}
        if voice.get("instruct"):
            source["instruct"] = voice["instruct"]
        return source
    if mode == "clone":
        return {"mode": "clone", "voice": voice["name"]}
    if mode == "design":
        return {"mode": "design", "instruct": voice["instruct"]}
    sys.exit(f"[tts_job] unknown voice mode {mode!r}")


def main():
    request_path, result_path = Path(sys.argv[1]), Path(sys.argv[2])
    req = json.loads(request_path.read_text(encoding="utf-8"))
    tts = load_tts()
    source = tts.runtime_source(argparse.Namespace(voice_dir=None), source_of(req["voice"]))
    lang = tts.MLX_LANG_CODES[tts.lang_key(req["language"])]
    extra = ["--lang_code", lang]
    if req.get("temperature") is not None:
        extra += ["--temperature", str(float(req["temperature"]))]
    lines = req["lines"]
    done = []
    for i, line in enumerate(lines):
        print(json.dumps({"progress": i / len(lines), "message": f"line {i + 1}/{len(lines)}"}), flush=True)
        out = Path(line["out"])
        out.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".tts-job-", dir=out.parent) as tmp:
            made = tts.gen_one(req["repo"], source, line["text"], tmp, "clip", extra)
            shutil.move(str(made), out)
        done.append({"key": line["key"], "path": str(out)})
    print(json.dumps({"progress": 1, "message": "done"}), flush=True)
    result_path.write_text(json.dumps({"lines": done}, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
