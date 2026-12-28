"""sfx_embed_job.describe on made-up sounds: a pop, a whoosh and a ding differ in the numbers 효과음 맞춤 compares.

Only the plain-number part runs here (numpy); the CLAP part needs the pinned weights and is exercised by the real run.
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sfx_embed_job as job  # noqa: E402

R = job.RATE


def t(seconds):
    return np.arange(int(seconds * R)) / R


def pop():
    x = t(0.25)
    return (np.sin(2 * np.pi * 800 * x) * np.exp(-x * 40)).astype(np.float32)


def whoosh():
    x = t(1.4)
    rng = np.random.default_rng(0)
    env = np.sin(np.pi * x / 1.4) ** 2
    noise = rng.standard_normal(x.size)
    # one-pole high-pass so the noise is bright
    return (np.diff(noise, prepend=0) * env * 0.3).astype(np.float32)


def ding():
    x = t(0.9)
    return (np.sin(2 * np.pi * 2400 * x) * np.exp(-x * 6)).astype(np.float32)


def test_pop_is_short_whoosh_is_long_and_bright():
    p, w, d = job.describe(pop()), job.describe(whoosh()), job.describe(ding())
    assert p["duration_s"] < 0.3 < d["duration_s"] < w["duration_s"] + 0.5
    assert w["duration_s"] > 0.8
    assert p["centroid_hz"] < 1200 < d["centroid_hz"] < 3000
    assert w["hf_ratio"] > 0.4 > d["hf_ratio"]
    assert w["attack_ms"] > p["attack_ms"]


def test_a_sound_with_a_quiet_lead_in_is_trimmed_to_its_active_part():
    lead = np.zeros(R, dtype=np.float32)  # one second of silence before the pop
    x = np.concatenate([lead + 1e-5, pop()])
    assert job.active_part(x).size < 0.5 * R
    assert abs(job.describe(x)["duration_s"] - job.describe(pop())["duration_s"]) < 0.05


def test_a_silent_clip_has_no_duration():
    assert job.describe(np.zeros(100, dtype=np.float32))["duration_s"] == 0.0
