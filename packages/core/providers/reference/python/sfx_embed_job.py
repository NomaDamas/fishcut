#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.14,<3.15"  # same interpreter as scripts/tools/audio_clap.py (3.12 cffi wheel fails macOS code-signing)
# dependencies = ["torch", "transformers>=4.40", "numpy"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""File-in/file-out sound description for 효과음 맞춤 (reference sfx matching).

    uv run --script sfx_embed_job.py <request.json> <result.json>

request: {"ffmpeg": path of the ffmpeg program, "snapshot": folder of the pinned CLAP snapshot, "device": "cpu"|"mps"|"auto" (default "auto"),
          "clips": [{"id": str, "path": audio file, "start_s": 0.0, "end_s": null|seconds}],
          "texts": [str]}                      # optional: sentences to embed in the same CLAP space
result:  {"model": str, "device": str,
          "clips": [{"id": str, "embedding": [float], "features": {...}, "total_s": decoded length, "error": null|str}],
          "texts": [{"text": str, "embedding": [float]}]}

The embedding is of the active part of the clip (from 30 dB below its peak, 30 ms of margin, at most 4 s), so a sound
with a long quiet lead-in is compared with a sound that has none on the same footing. features (all measured on the part of the clip that is within 35 dB of its peak): duration_s, peak_db, attack_ms (rise
from -20 dB below the peak to the peak), decay_ms (fall from the peak to -20 dB below it), centroid_hz, hf_ratio (share
of the energy above 4 kHz). The CLAP model (laion/clap-htsat-unfused) is read from the snapshot folder the request
names; nothing is downloaded here. Plain fields only: this program knows nothing of the editor's files.
"""
import json
import os
import subprocess
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")

import numpy as np

RATE = 48000
HOP = 480  # 10 ms
ACTIVE_DB = 35.0
EDGE_DB = 20.0
HF_HZ = 4000.0
CLIP_DB = 30.0
MARGIN = 3  # hops
MAX_CLIP_S = 4.0


def decode(ffmpeg, path, start_s, end_s):
    cmd = [ffmpeg, "-nostdin", "-v", "error"]
    if start_s:
        cmd += ["-ss", f"{start_s:.4f}"]
    if end_s is not None:
        cmd += ["-t", f"{max(end_s - (start_s or 0.0), 0.01):.4f}"]
    cmd += ["-i", path, "-vn", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"]
    out = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype="<f4").astype(np.float32)


def describe(x):
    """Plain numbers about one sound (the same function runs on the reference snippet and on every candidate)."""
    if x.size < HOP * 2:
        return {"duration_s": 0.0, "peak_db": -100.0, "attack_ms": 0.0, "decay_ms": 0.0, "centroid_hz": 0.0, "hf_ratio": 0.0}
    n = x.size // HOP
    env = np.sqrt((x[: n * HOP].reshape(n, HOP) ** 2).mean(axis=1) + 1e-12)
    db = 20 * np.log10(env)
    peak = float(db.max())
    i_peak = int(db.argmax())
    active = np.nonzero(db > peak - ACTIVE_DB)[0]
    first, last = int(active[0]), int(active[-1])
    edge = np.nonzero(db[: i_peak + 1] > peak - EDGE_DB)[0]
    rise = (i_peak - int(edge[0]) + 1) * 10 if edge.size else 0
    after = np.nonzero(db[i_peak:] <= peak - EDGE_DB)[0]
    fall = (int(after[0]) if after.size else (n - i_peak)) * 10
    seg = x[first * HOP : (last + 1) * HOP]
    spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size))) ** 2
    freqs = np.fft.rfftfreq(seg.size, 1.0 / RATE)
    total = float(spec.sum()) + 1e-12
    return {
        "duration_s": round((last - first + 1) * HOP / RATE, 4),
        "peak_db": round(peak, 2),
        "attack_ms": float(rise),
        "decay_ms": float(fall),
        "centroid_hz": round(float((freqs * spec).sum() / total), 1),
        "hf_ratio": round(float(spec[freqs >= HF_HZ].sum() / total), 4),
    }


def active_part(x):
    """The part of the sound between its first and last hop within CLIP_DB of the peak, with a little margin."""
    n = x.size // HOP
    db = 20 * np.log10(np.sqrt((x[: n * HOP].reshape(n, HOP) ** 2).mean(axis=1) + 1e-12))
    on = np.nonzero(db > db.max() - CLIP_DB)[0]
    first, last = max(int(on[0]) - MARGIN, 0), min(int(on[-1]) + MARGIN + 1, n)
    last = min(last, first + int(MAX_CLIP_S * RATE / HOP))
    return x[first * HOP : last * HOP]


def main():
    request = json.load(open(sys.argv[1], encoding="utf-8"))
    ffmpeg = request.get("ffmpeg")
    if not ffmpeg:
        raise SystemExit("request.ffmpeg is required (the pinned ffmpeg path)")
    clips = request.get("clips", [])
    texts = request.get("texts", [])

    import torch
    from transformers import ClapModel, ClapProcessor

    asked = request.get("device", "auto")
    device = ("mps" if torch.backends.mps.is_available() else "cpu") if asked == "auto" else asked
    model = ClapModel.from_pretrained(request["snapshot"]).to(device).eval()
    proc = ClapProcessor.from_pretrained(request["snapshot"])

    def tensor(out):
        return out if isinstance(out, torch.Tensor) else out.pooler_output

    def norm(t):
        return torch.nn.functional.normalize(tensor(t), dim=-1)

    result = {"model": os.path.basename(os.path.normpath(request["snapshot"])), "device": device, "clips": [], "texts": []}
    for i, clip in enumerate(clips):
        row = {"id": clip["id"], "embedding": None, "features": None, "total_s": None, "error": None}
        try:
            x = decode(ffmpeg, clip["path"], clip.get("start_s") or 0.0, clip.get("end_s"))
            if x.size < HOP * 2:
                raise ValueError("no sound in this clip")
            row["total_s"] = round(x.size / RATE, 3)
            row["features"] = describe(x)
            x = active_part(x)
            with torch.no_grad():
                inputs = proc(audio=[x], sampling_rate=RATE, return_tensors="pt").to(device)
                row["embedding"] = [round(float(v), 6) for v in norm(model.get_audio_features(**inputs))[0].cpu()]
        except Exception as error:  # one unreadable candidate never stops the others
            row["error"] = f"{type(error).__name__}: {error}"[:300]
        result["clips"].append(row)
        print(json.dumps({"progress": (i + 1) / max(len(clips), 1), "message": "소리 읽기"}), flush=True)
    if texts:
        with torch.no_grad():
            inputs = proc(text=texts, return_tensors="pt", padding=True).to(device)
            emb = norm(model.get_text_features(**inputs)).cpu()
        result["texts"] = [
            {"text": t, "embedding": [round(float(v), 6) for v in emb[i]]} for i, t in enumerate(texts)
        ]
    json.dump(result, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)


if __name__ == "__main__":
    main()
