"""원곡 구간 찾기: a synthetic song cut at a known place and speed is found again (no ffmpeg, no network)."""

import importlib.util
from pathlib import Path

import numpy as np

SCRIPTS = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("bgm_align_job", SCRIPTS / "bgm_align_job.py")
job = importlib.util.module_from_spec(spec)
spec.loader.exec_module(job)

SR = job.SR


def song(seconds, seed):
    """A seeded, non-repeating chord and melody sequence (a plain tone would match everywhere)."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(seconds * SR)) / SR
    x = np.zeros_like(t)
    pos = 0.0
    while pos < seconds:
        length = float(rng.choice([0.4, 0.6, 0.8]))
        root = 110.0 * 2 ** (int(rng.integers(0, 12)) / 12)
        notes = [root, root * 2 ** (int(rng.choice([3, 4])) / 12), root * 2 ** (7 / 12), root * 4 * 2 ** (int(rng.integers(0, 12)) / 12)]
        a, b = int(pos * SR), min(len(t), int((pos + length) * SR))
        seg = t[a:b] - pos
        env = np.minimum(1.0, seg * 40) * np.exp(-seg * 2.0)
        for k, f in enumerate(notes):
            x[a:b] += env * (0.5 if k == 3 else 0.3) * (np.sin(2 * np.pi * f * seg) + 0.4 * np.sin(4 * np.pi * f * seg))
        pos += length
    return (x / np.abs(x).max() * 0.8).astype(np.float32)


def cut(x, start_s, length_s, speed):
    """What a TikTok edit does: read the song `speed` times as fast (pitch follows) from `start_s`, `length_s` long."""
    n = int(length_s * SR)
    src = start_s * SR + np.arange(n) * speed
    return np.interp(src, np.arange(len(x)), x).astype(np.float32)


def test_offset_and_speed_are_recovered_through_noise():
    orig = song(80, seed=7)
    ref = cut(orig, 31.4, 14.0, 1.15)
    rng = np.random.default_rng(1)
    ref = ref + rng.normal(0, 0.15, len(ref)).astype(np.float32)  # about 10 dB under the music
    got = job.align_xcorr(ref, orig, 0.7, 1.45)
    assert abs(got["origin_s"] - 31.4) < 0.05
    assert abs(got["speed"] - 1.15) < 0.02
    assert got["method"] == "chroma-xcorr"
    assert got["confidence"] > 0.6


def test_unity_speed_and_a_wrong_song_is_not_confident():
    orig = song(60, seed=3)
    ref = cut(orig, 12.0, 10.0, 1.0)
    got = job.align_xcorr(ref, orig, 0.7, 1.45)
    assert abs(got["origin_s"] - 12.0) < 0.05
    assert abs(got["speed"] - 1.0) < 0.02
    other = job.align_xcorr(ref, song(60, seed=99), 0.7, 1.45)
    assert other["confidence"] < got["confidence"] / 2


# c258f93b1: the cover alignment cannot promote a melody match to an original-recording candidate, even for
# a loud, clean excerpt of the exact same recording. Vary the source melody and the location of the excerpt.
def test_cover_alignment_confidence_stays_below_candidate_threshold():
    for seed in range(6):
        recording = song(18, seed)
        excerpt = cut(recording, 4 + seed / 3, 5, 1.0)
        result = job.align_dtw([excerpt], recording)
        assert 0 <= result["confidence"] < 0.30, (seed, result)


def test_place_clips_to_the_song_and_keeps_the_speed():
    r0, r1, o0, o1 = job.place({"speed": 2.0, "origin_s": -4.0}, 30.0, None, 40.0)
    assert (r0, r1, o0, o1) == (2.0, 22.0, 0.0, 40.0)


def test_usage_curve_reads_gain_fades_and_ducking():
    orig = song(60, seed=5)
    ref = cut(orig, 10.0, 12.0, 1.0)
    ref = ref * 0.5  # 6 dB under the original
    n = len(ref)
    ref[: int(1.5 * SR)] *= np.linspace(0, 1, int(1.5 * SR)).astype(np.float32)  # fade in 1.5 s
    ref[int(5 * SR): int(7 * SR)] *= 0.25  # duck 12 dB under a spoken line
    usage = job.usage_curve(ref, orig, (0.0, 12.0, 10.0, 22.0), 1.0, [(5_000_000, 7_000_000)])
    assert abs(usage["gain_db"] - (-6.0)) < 1.5
    assert 0.75e6 < usage["fade_in_us"] < 2.0e6
    assert usage["ducking"] and usage["ducking"][0]["delta_db"] < -8
