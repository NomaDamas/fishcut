#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.14,<3.15"  # 3.12 cffi wheel in uv cache fails macOS code-signing
# dependencies = ["torch", "transformers>=4.40", "librosa>=0.10", "numpy"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""Add CLAP zero-shot sound tags to LIBRARY/audio/index.jsonl.

Usage: audio_clap.py --lib LIBRARY [--top 3]

Writes `clap_tags` (top descriptive labels) and `clap_use_for` (best matching use_for tag).
Review decisions (`tier`, `use_for`) are left untouched.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import librosa
import numpy as np
import torch
from transformers import ClapModel, ClapProcessor

MODEL = "laion/clap-htsat-unfused"

# Descriptive labels shown on the review board.
LABELS = [
    "cartoon whoosh",
    "fast swoosh",
    "wind",
    "page turn",
    "rewind tape",
    "record scratch",
    "bubble pop",
    "bright ding",
    "magic sparkle chime",
    "coin sound",
    "game power up",
    "harp glissando",
    "big explosion",
    "punch hit",
    "glass breaking",
    "drum hit",
    "thunder",
    "gunshot",
    "car brakes screeching",
    "cartoon boing",
    "fart",
    "silly slide whistle",
    "squeaky toy",
    "phone notification",
    "error buzzer",
    "camera shutter",
    "cash register",
    "mouse click",
    "keyboard typing",
    "car horn",
    "suspense music",
    "horror ambience",
    "sad music",
    "clock ticking",
    "crickets",
    "siren",
    "crowd cheering",
    "audience laughter",
    "applause",
    "baby laughing",
    "man shouting",
    "man screaming",
    "surprised gasp",
    "evil laugh",
    "spoken words",
    "fanfare",
    "happy jingle",
    "short melody",
    "tv static",
    "glitch noise",
]

USE_FOR_PROMPTS = {
    "transition": "a fast whoosh transition sound effect",
    "pop": "a short pop or ding sound when something appears",
    "impact": "a heavy impact, hit, or explosion",
    "comic": "a funny cartoon sound effect",
    "notify": "a notification, beep, or alert sound",
    "tension": "tense or sad background music",
    "crowd": "people cheering, laughing, or clapping",
    "voice_meme": "a person saying a short exclamation",
    "bed": "background music loop",
    "ui": "keyboard typing or mouse clicking",
}


# BGM: whole-track mood, judged on three 10-second windows.
MUSIC_LABELS = [
    "playful ukulele", "whistling", "pizzicato strings", "cartoon comedy music", "quirky clarinet",
    "upbeat pop", "happy acoustic guitar", "calm piano", "lofi chill", "tango", "dramatic orchestra",
    "suspense music", "sad piano", "electronic dance", "jazz", "marching band", "kids music", "retro game music",
]
BGM_PROMPTS = {
    "playful": "playful light-hearted background music",
    "quirky": "quirky silly comedy music",
    "upbeat": "upbeat energetic happy music",
    "calm": "calm relaxing background music",
    "tense": "tense suspenseful music",
    "dramatic": "dramatic cinematic music",
    "sad": "sad melancholic music",
}


def as_tensor(out) -> torch.Tensor:
    """Newer transformers return a ModelOutput instead of a bare tensor."""
    return out if isinstance(out, torch.Tensor) else out.pooler_output


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lib", type=Path, required=True)
    ap.add_argument("--top", type=int, default=3)
    a = ap.parse_args()
    lib = a.lib.expanduser()
    index = lib / "audio" / "index.jsonl"
    rows = [
        json.loads(l)
        for l in index.read_text(encoding="utf-8").splitlines()
        if l.strip()
    ]

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    model = ClapModel.from_pretrained(MODEL).to(device).eval()
    proc = ClapProcessor.from_pretrained(MODEL)

    def text_emb(texts: list[str]) -> torch.Tensor:
        inp = proc(text=texts, return_tensors="pt", padding=True).to(device)
        with torch.no_grad():
            e = model.get_text_features(**inp)
        return torch.nn.functional.normalize(as_tensor(e), dim=-1)

    vocab = {
        "sfx": (LABELS, text_emb(LABELS), list(USE_FOR_PROMPTS), text_emb(list(USE_FOR_PROMPTS.values()))),
        "bgm": (MUSIC_LABELS, text_emb(MUSIC_LABELS), list(BGM_PROMPTS), text_emb(list(BGM_PROMPTS.values()))),
    }

    def windows(row: dict) -> list[np.ndarray]:
        path = lib / row["path"]
        if row.get("kind") != "bgm":
            return [librosa.load(path, sr=48000, mono=True, duration=10)[0]]
        dur = row["duration"]
        return [librosa.load(path, sr=48000, mono=True, offset=max(dur * f - 5, 0), duration=10)[0]
                for f in (0.2, 0.5, 0.8)]

    for row in rows:
        labels, label_emb, use_keys, use_emb = vocab[row.get("kind", "sfx")]
        inp = proc(audio=[w.astype(np.float32) for w in windows(row)], sampling_rate=48000,
                   return_tensors="pt").to(device)
        with torch.no_grad():
            ae = torch.nn.functional.normalize(as_tensor(model.get_audio_features(**inp)), dim=-1)
        ae = torch.nn.functional.normalize(ae.mean(dim=0, keepdim=True), dim=-1)
        sims = (ae @ label_emb.T)[0].cpu().numpy()
        row["clap_tags"] = [labels[i] for i in np.argsort(-sims)[: a.top]]
        us = (ae @ use_emb.T)[0].cpu().numpy()
        row["clap_use_for"] = use_keys[int(np.argmax(us))]
        print(
            f"{row['id']}\t{row['name']}\t{', '.join(row['clap_tags'])}\t-> {row['clap_use_for']}"
        )

    index.write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows),
        encoding="utf-8",
    )
    print(f"tagged {len(rows)} rows")


if __name__ == "__main__":
    main()
