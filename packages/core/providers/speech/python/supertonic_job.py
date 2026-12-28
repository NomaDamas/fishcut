#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy", "onnxruntime==1.31.0"]
#
# [tool.uv]
# exclude-newer = "2026-10-17T00:00:00Z"
# ///
"""File-in/file-out TTS job for the current provider `supertonic` (Supertonic 3 on ONNX Runtime, CPU).

    uv run --script supertonic_job.py <request.json> <result.json>

request: {"helper": path of the vendored Supertonic helper (supertonic.py, beside this file),
          "snapshot": the pinned model snapshot folder (onnx/, voice_styles/), "voice": {"mode": "preset", "name": "M1"},
          "language": "ko", "steps": 8, "speed": 1.0, "seed": 0, "threads": 2,
          "rate"?: target syllables per second (with it, each line's "syllables" picks the model speed, see native_speed),
          "lines": [{"key": str, "text": str, "out": absolute wav path, "syllables"?: int}]}
result:  {"lines": [{"key": str, "path": str}]}

Inference settings: 8 steps, speed 1 (or native_speed when the request has a rate), 2 threads, 120-character chunks joined by
0.3 s of silence), one raw clip per line. The noise seed is set before every line, so a line's clip depends only
on its text and the request's fixed fields (the current clip cache relies on that). Only prepared local files are read:
nothing is downloaded, and ONNX Runtime telemetry is off before it is imported (#894). Plain fields only; this
program knows nothing of the editor's files. Progress is one JSON line per clip on stdout.
"""
import importlib.util
import json
import os
import sys
import wave
from pathlib import Path

CHUNK_CHARS = 120
CHUNK_GAP_S = 0.3
# Supertonic divides its duration predictor's seconds by `speed`. Measured on M1 Korean (#1075): 1.6 dropped final
# syllables (Whisper large-v3-turbo) and 1.4 kept them. Targets slower than the model keep speed 1.
NATIVE_SPEED_RANGE = (1.0, 1.4)
# Share of the predicted seconds that remains after the pipeline trims the edge silence (0.80-0.89 measured, #1075).
PREDICTED_SPEECH_SHARE = 0.85


def native_speed(rate, syllable_count, predicted_seconds, gaps):
    """Model speed that brings the trimmed speech near `rate`; the pipeline's tempo fit trims the rest."""
    low, high = NATIVE_SPEED_RANGE
    budget = syllable_count / rate - CHUNK_GAP_S * gaps
    if budget <= 0:
        return high
    return round(min(high, max(low, PREDICTED_SPEECH_SHARE * predicted_seconds / budget)), 2)


def chunks(text):
    """Split at spaces into pieces of at most 120 characters."""
    out, current = [], ""
    for word in text.split():
        if len(current) + len(word) + 1 > CHUNK_CHARS and current:
            out.append(current)
            current = ""
        current += (" " if current else "") + word
    if current:
        out.append(current)
    return out


def load_helper(path):
    spec = importlib.util.spec_from_file_location("supertonic_helper", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_wav(path, samples, rate, np):
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())


def main():
    request_path, result_path = Path(sys.argv[1]), Path(sys.argv[2])
    req = json.loads(request_path.read_text(encoding="utf-8"))
    voice = req["voice"]
    if voice.get("mode") != "preset" or not voice.get("name"):
        sys.exit(f"[supertonic_job] Supertonic takes a preset voice name, not {voice!r}")
    snapshot = Path(req["snapshot"])
    style_file = snapshot / "voice_styles" / f"{voice['name']}.json"
    if not style_file.is_file():
        sys.exit(f"[supertonic_job] voice {voice['name']!r} is not in {snapshot / 'voice_styles'}")
    # Telemetry and network must be off before onnxruntime is imported.
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_IMPLICIT_TOKEN="1", HF_HUB_DISABLE_TELEMETRY="1",
                      ORT_DISABLE_TELEMETRY="1")
    import numpy as np
    import onnxruntime as ort

    ort.disable_telemetry_events()
    helper = load_helper(req["helper"])
    onnx = str(snapshot / "onnx")
    options = ort.SessionOptions()
    threads = int(req.get("threads", 2))
    options.intra_op_num_threads, options.inter_op_num_threads = threads, 1
    engine = helper.TextToSpeech(helper.load_cfgs(onnx), helper.load_text_processor(onnx),
                                 *helper.load_onnx_all(onnx, options, ["CPUExecutionProvider"]))
    style = helper.load_voice_style([str(style_file)])
    rate = engine.sample_rate
    lines = req["lines"]
    done = []
    for i, line in enumerate(lines):
        print(json.dumps({"progress": i / len(lines), "message": f"line {i + 1}/{len(lines)}"}), flush=True)
        np.random.seed(int(req.get("seed", 0)))
        pieces = []
        parts = chunks(line["text"])
        speed = float(req.get("speed", 1.0))
        if req.get("rate") and line.get("syllables"):
            def predicted(part):
                ids, mask = engine.text_processor([part], [req["language"]])
                seconds, *_ = engine.dp_ort.run(None, {"text_ids": ids, "style_dp": style.dp, "text_mask": mask})
                return float(seconds[0])
            speed = native_speed(float(req["rate"]), line["syllables"], sum(map(predicted, parts)), len(parts) - 1)
        for part in parts:
            audio, durations = engine(part, req["language"], style, total_step=int(req.get("steps", 8)),
                                      speed=speed)
            count = int(float(durations[0]) * rate)
            if count <= 0 or count > audio.shape[1] or not np.isfinite(audio).all():
                sys.exit(f"[supertonic_job] the model returned no usable audio for line {line['key']}")
            if pieces:
                pieces.append(np.zeros(int(CHUNK_GAP_S * rate), dtype=np.float32))
            pieces.append(audio[0, :count])
        if not pieces:
            sys.exit(f"[supertonic_job] line {line['key']} has no text to speak")
        out = Path(line["out"])
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(out.name + ".part")
        write_wav(tmp, np.concatenate(pieces), rate, np)
        os.replace(tmp, out)
        done.append({"key": line["key"], "path": str(out)})
    print(json.dumps({"progress": 1, "message": "done"}), flush=True)
    result_path.write_text(json.dumps({"lines": done}, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
