# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["numpy", "soundfile"]
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""Place optional narration on beats, then mix library music and timed effects.

With voice: --prepare-voice, align_captions.py, resolve_cues.py, then this script.
Without voice: this script builds the complete music/effects mix in one step.
"""
import argparse
from pathlib import Path
import hashlib
import importlib.util
import json
import subprocess

import numpy as np
import soundfile as sf
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT.parents[1]
BUILD = PROJECT / "build"
CONTENT = json.loads((PROJECT / "hf/data/content.js").read_text().removeprefix("window.PRODUCT = ").removesuffix(";\n"))
spec = importlib.util.spec_from_file_location("shorts_mix", ROOT / "engines/hyperframes/scripts/mix_audio.py")
audio = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audio)
SR = audio.SR


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def voice_fingerprint(config):
    h = hashlib.sha256()
    for rel in (config["audio"], config["timings"], "script/lines.json"):
        h.update((PROJECT / rel).read_bytes())
    h.update(json.dumps({"slots": config["slots"], "bpm": CONTENT["bpm"], "cuts": CONTENT["cuts"], "duration": CONTENT["duration"]}, sort_keys=True).encode())
    return h.hexdigest()


def place_voice(config, timeline, n):
    lines = json.loads((PROJECT / "script/lines.json").read_text())["lines"]
    segments = json.loads((PROJECT / config["timings"]).read_text())["segments"]
    if len(lines) != len(segments) or [s["id"] for s in config["slots"]] != [ln["id"] for ln in lines]:
        raise SystemExit("Voice lines, real TTS timings and beat slots must have the same order and count")
    resampled = BUILD / "voice-resampled.wav"
    subprocess.run([FFMPEG, "-y", "-v", "error", "-i", str(PROJECT / config["audio"]), "-ar", str(SR), "-ac", "1", str(resampled)], check=True)
    source, _ = sf.read(resampled, dtype="float64")
    voice = np.zeros(n)
    previous_end = 0
    for ln, seg, slot in zip(lines, segments, config["slots"]):
        chunk = source[round(seg["start"] * SR):min(len(source), round(seg["end"] * SR))]
        start = round(slot["beat"] * timeline["beat"] * SR)
        end = start + len(chunk)
        if start < previous_end or end > n:
            raise SystemExit(f"Narration {ln['id']} overlaps another line or exceeds the composition")
        voice[start:end] = chunk
        timeline["lines"].append({**ln, "file_start": start / SR, "speech_start": start / SR, "speech_end": end / SR})
        previous_end = end
    timeline["narration_end"] = previous_end / SR
    timeline["voice_source_sha256"] = voice_fingerprint(config)
    sf.write(BUILD / "narration.wav", voice, SR, subtype="PCM_24")
    write_json(BUILD / "timeline.json", timeline)
    print(f"Placed {len(lines)} real speech segments; narration ends at {previous_end / SR:.3f}s")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare-voice", action="store_true")
    args = parser.parse_args()
    duration = CONTENT["duration"]
    cuts = CONTENT["cuts"]
    n = round(duration * SR)
    starts = sorted(cuts.items(), key=lambda item: item[1])
    timeline = {
        "duration": duration, "fps": 60, "bpm": CONTENT["bpm"], "beat": 60 / CONTENT["bpm"],
        "narration_end": 0,
        "scenes": [{"id": name, "start": start, "end": starts[i+1][1] if i+1 < len(starts) else duration} for i, (name, start) in enumerate(starts)],
        "lines": [],
    }
    BUILD.mkdir(exist_ok=True)
    (BUILD / "stems").mkdir(exist_ok=True)
    (PROJECT / "hf/assets/audio").mkdir(parents=True, exist_ok=True)
    config = CONTENT.get("voice")
    if args.prepare_voice:
        if not config:
            raise SystemExit("content.js has no voice configuration")
        place_voice(config, timeline, n)
        return
    if config:
        need = ("timeline.json", "narration.wav", "captions.json", "cues.json")
        if any(not (BUILD / name).exists() for name in need):
            raise SystemExit("Run --prepare-voice, align_captions.py and resolve_cues.py before mixing")
        timeline = json.loads((BUILD / "timeline.json").read_text())
        if timeline.get("voice_source_sha256") != voice_fingerprint(config):
            raise SystemExit("Voice inputs changed; prepare, transcribe and resolve cues again")
    else:
        write_json(BUILD / "timeline.json", timeline)

    library = [json.loads(line) for line in (ROOT / "library/audio/index.jsonl").read_text().splitlines()]
    meta = next((entry for entry in library if entry["id"] == CONTENT["music"]["id"]), None)
    if meta is None:
        raise SystemExit("The chosen BGM id is not in the library index")
    source = ROOT / "library" / meta["path"]
    tempo_ratio = CONTENT["bpm"] / meta["bpm"]
    if not source.exists():
        raise SystemExit("The chosen BGM is missing; run the repository's library link/install entry point")
    music_path = BUILD / "music-cut.wav"
    subprocess.run([FFMPEG, "-y", "-v", "error", "-i", str(source), "-af", f"atempo={tempo_ratio:.9f},afade=t=in:st=0:d=0.04,afade=t=out:st={max(0, duration-0.75)}:d=0.75", "-t", str(duration), "-ar", str(SR), "-ac", "2", str(music_path)], check=True)
    music, _ = sf.read(music_path, always_2d=True)
    music = np.pad(music, ((0, max(0, n-len(music))), (0, 0)))[:n, :2]
    voice = np.zeros(n)
    voice_report = None
    if config:
        voice, _ = sf.read(BUILD / "narration.wav")
        vi, _ = audio.measure(BUILD / "narration.wav")
        voice *= audio.db(-16 - vi)
        mi, _ = audio.measure(music_path)
        music *= audio.db(-21 - mi)
        music *= (1 - 0.64 * audio.speech_env(voice, n))[:, None]
        voice_report = {"provider": "clone", "speaker": "aiden", "target_lufs": -16, "rate": json.loads((PROJECT / config["timings"]).read_text())["rate"], "source_sha256": timeline["voice_source_sha256"], "duck_gain": 0.36, "music_lufs_before_duck": -21}

    sfx = np.zeros((n, 2))
    rng = np.random.default_rng(210488)
    events = [(cuts["ask"], "whoosh", -24, "TUI enters"), (cuts["read"], "whoosh", -26, "documents join the query"), (cuts["answer"], "ding", -24, "verified answer arrives"), (cuts["end"], "whoosh", -25, "product lockup")]
    interaction = CONTENT.get("interactive")
    if interaction:
        resolved = json.loads((BUILD / "cues.json").read_text()) if config else {}
        interaction = resolved.get("interaction", interaction)
        events += [(interaction["click"], "click", -22, "citation click"), (interaction["open"], "whoosh", -25, "source document opens"), (interaction["highlight"], "pop", -27, "matching source lines highlight")]
    else:
        events.append((cuts["evidence"], "pop", -22, "source documents open"))
    for i in range(12):
        events.append((cuts["ask"] + 0.6 + i * 0.108, "tick", -33, "typed query"))
    report_events = []
    for hit, sound, gain, note in sorted(events):
        x = audio.peak_norm(audio.synth_sound(sound, rng), gain)
        offset = audio.peak(x) if sound == "whoosh" else audio.attack(x)
        audio.place(sfx, x, hit - offset)
        report_events.append({"kind": "point" if note != "typed query" else "typing", "sound": sound, "rule": "peak" if sound == "whoosh" else "attack", "hit": hit, "note": note})
    sf.write(BUILD / "stems/voice.wav", voice, SR, subtype="PCM_24")
    sf.write(BUILD / "stems/music.wav", music, SR, subtype="PCM_24")
    sf.write(BUILD / "stems/sfx.wav", sfx, SR, subtype="PCM_24")
    sf.write(BUILD / "mix-unmastered.wav", music + sfx + voice[:, None], SR, subtype="PCM_24")
    subprocess.run([FFMPEG, "-y", "-v", "error", "-i", str(BUILD / "mix-unmastered.wav"), "-af", "lowpass=f=18000,acompressor=threshold=0.25:ratio=2:attack=5:release=80,loudnorm=I=-14:TP=-2:LRA=7", "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s24le", str(BUILD / "mix.wav")], check=True)
    subprocess.run([FFMPEG, "-y", "-v", "error", "-i", str(BUILD / "mix.wav"), "-c:a", "pcm_s16le", str(PROJECT / "hf/assets/audio/mix.wav")], check=True)
    lufs, peak = audio.measure(BUILD / "mix.wav")
    report = {"target_lufs": -14, "integrated_lufs": lufs, "true_peak_dbtp": peak, "duration": duration, "music": {"id": meta["id"], "name": meta["name"], "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "tempo_ratio": tempo_ratio, "license": meta.get("license")}, "voice": voice_report, "sfx": report_events}
    write_json(BUILD / "audio-report.json", report)
    print(json.dumps({"duration": duration, "lufs": lufs, "true_peak": peak, "sfx_events": len(events), "voice": bool(config)}))


if __name__ == "__main__":
    main()
