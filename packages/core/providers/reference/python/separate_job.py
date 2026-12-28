#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["demucs==4.1.0", "numpy==2.5.4", "torch==2.15.0", "pyyaml==6.0.3"]
#
# [tool.uv]
# exclude-newer = "2026-11-01T00:00:00Z"
# ///
"""File-in/file-out 소리 분리 job for the v2 provider `demucs` (Demucs v4, MIT code and weights).

    uv run --script separate_job.py <request.json> <result.json>

request: {"snapshot": the pinned model snapshot folder (<name>.yaml and one .safetensors per model in the bag),
          "name": "htdemucs", "mix": raw float32 little-endian interleaved samples, "rate": 44100, "channels": 2,
          "device": "cpu"|"mps"|"auto", "shifts": 1, "seed": 0,
          "vocals": absolute wav path to write, "background": absolute wav path to write}
result:  {"vocals": str, "background": str, "demucs": version, "torch": version, "device": str, "sources": [...]}

말소리 is the model's `vocals` source; 배경음 is the sum of every other source (drums, bass, other), the same split as
`demucs --two-stems vocals`. Only the prepared local snapshot is read: nothing is downloaded (the Hugging Face hub is
offline for this process). Plain fields only; this program knows nothing of the editor's files. Progress is JSON
lines on stdout.
"""
import json
import os
import random
import sys
import wave
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"


def progress(fraction, message):
    print(json.dumps({"progress": fraction, "message": message}, ensure_ascii=False), flush=True)


def load_bag(snapshot, name):
    import yaml
    from demucs.apply import BagOfModels
    from demucs.hf import load_safetensors_model

    folder = Path(snapshot)
    with open(folder / f"{name}.yaml", encoding="utf-8") as file:
        bag = yaml.safe_load(file)
    models = [load_safetensors_model(folder / f"{sig}.safetensors") for sig in bag["models"]]
    model = BagOfModels(models, bag.get("weights"), bag.get("segment"))
    model.eval()
    return model


def pick_device(asked, torch):
    if asked == "auto":
        return "mps" if torch.backends.mps.is_available() else "cpu"
    return asked


def write_wav(path, samples, rate, np):
    """samples: (channels, n) float in [-1, 1] -> 16-bit PCM wav."""
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).round().astype("<i2")
    with wave.open(str(path), "wb") as out:
        out.setnchannels(samples.shape[0])
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.T.tobytes())


def main():
    request_path, result_path = Path(sys.argv[1]), Path(sys.argv[2])
    req = json.loads(request_path.read_text(encoding="utf-8"))
    import numpy as np
    import torch
    import demucs
    from demucs.apply import apply_model

    seed = int(req.get("seed", 0))
    random.seed(seed)
    torch.manual_seed(seed)
    progress(0.05, "모델")
    model = load_bag(req["snapshot"], req["name"])
    rate, channels = int(req["rate"]), int(req["channels"])
    if rate != model.samplerate or channels != model.audio_channels:
        sys.exit(f"[separate_job] the mix must be {model.samplerate} Hz, {model.audio_channels} channels")
    raw = np.fromfile(req["mix"], dtype="<f4")
    if raw.size < channels or raw.size % channels:
        sys.exit("[separate_job] the mix has no whole frames")
    wav = torch.from_numpy(raw.reshape(-1, channels).T.copy())
    # demucs.separate's normalisation: zero mean, unit deviation of the mono mix, undone on the sources
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std()
    std = std if float(std) > 1e-8 else torch.tensor(1.0)
    device = pick_device(req.get("device", "cpu"), torch)
    progress(0.1, "소리 분리")
    with torch.no_grad():
        sources = apply_model(
            model,
            ((wav - mean) / std)[None],
            shifts=int(req.get("shifts", 1)),
            split=True,
            overlap=0.25,
            device=device,
            progress=False,
        )[0]
    sources = (sources * std + mean).cpu().numpy()
    names = list(model.sources)
    vocals = sources[names.index("vocals")]
    background = sum(sources[i] for i, n in enumerate(names) if n != "vocals")
    progress(0.9, "파일")
    write_wav(req["vocals"], vocals, rate, np)
    write_wav(req["background"], background, rate, np)
    progress(1, "done")
    result_path.write_text(
        json.dumps(
            {
                "vocals": req["vocals"],
                "background": req["background"],
                "demucs": demucs.__version__,
                "torch": torch.__version__,
                "device": device,
                "sources": names,
            }
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
