"""Sound of `./fishcut compare --json`: the floor and the per-channel measure (issue #1485), judged against the AC-2 limits.

The pairs are the measurement of docs/capcut/thresholds.md 「소리 지표의 바닥과 채널 (2026-11-19)」, made smaller: stereo,
48 kHz, 2 s with a digital-silence gap, from the pinned ffmpeg."""

import importlib.machinery
import importlib.util
import json
import math
import os
import subprocess
from array import array
from pathlib import Path

import compare_metrics as metrics
import pytest

FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
REPO = Path(__file__).resolve().parents[3]
LIMITS = json.loads((REPO / "scripts/capcut-proof/thresholds.json").read_text())["audio"]

loader = importlib.machinery.SourceFileLoader("fishcut_tools_audio", str(REPO / "scripts/tools/fishcut_tools.py"))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)

needs_ffmpeg = pytest.mark.skipif(not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                                  reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)")

GAP = "between(t,0.8,1.2)"
LEFT = "0.3*sin(2*PI*220*t)+0.2*sin(2*PI*330*t)"
RIGHT = "0.25*sin(2*PI*440*t)+0.05*(2*random(0)-1)"


def noise(db: float, seed: int) -> str:
    """Uniform noise of RMS `db` dBFS."""
    return f"{10 ** (db / 20) * math.sqrt(3):.12g}*(2*random({seed})-1)"


def stereo(left: str, right: str) -> str:
    return f"aevalsrc='{left}|{right}':s=48000:d=2"


def gapped(expr: str) -> str:
    return f"if({GAP},0,{expr})"


def make(path: Path, audio: str, af: str = "") -> Path:
    command = [FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=32x32:r=30:d=2", "-f", "lavfi", "-i", audio]
    if af:
        command += ["-af", af]
    command += ["-c:v", "libx264", "-crf", "0", "-threads", "1", "-c:a", "pcm_f32le", "-shortest", str(path)]
    subprocess.run(command, check=True, capture_output=True)
    return path


@pytest.fixture(scope="module")
def pairs(tmp_path_factory):
    d = tmp_path_factory.mktemp("compare-audio")
    ref = stereo(gapped(LEFT), gapped(RIGHT))
    tone = "0.3*sin(2*PI*220*t)"
    return {
        "ref": make(d / "ref.mkv", ref),
        "same": make(d / "same.mkv", ref),
        # -80 dBFS noise everywhere, also in the silent gap (dither or codec noise does not stop in silence)
        "noise": make(d / "noise.mkv", stereo(f"{gapped(LEFT)}+{noise(-80, 1)}", f"{gapped(RIGHT)}+{noise(-80, 2)}")),
        "silence": make(d / "silence.mkv", stereo("0", "0")),
        "silence-noise": make(d / "silence-noise.mkv", stereo(noise(-80, 1), noise(-80, 2))),
        "swap": make(d / "swap.mkv", ref, "pan=stereo|c0=c1|c1=c0"),
        "quieter": make(d / "quieter.mkv", ref, "volume=-1dB"),
        "one-channel": make(d / "one-channel.mkv", ref, "pan=stereo|c0=0.5*c0|c1=c1"),
        "mono": make(d / "mono.mkv", f"aevalsrc='{tone}':s=48000:d=2:c=mono"),
        "mono-as-stereo": make(d / "mono-as-stereo.mkv", stereo(tone, tone)),
    }


def audio(a: Path, b: Path) -> dict:
    cli.FFMPEG, cli.FFPROBE = FFMPEG, FFPROBE
    return cli.measure_report(a, b)["audio"]


def within_limits(sound: dict) -> bool:
    diff = sound["loudness"]["diff_lu"]
    return (sound["correlation"] >= LIMITS["correlation_min"]
            and sound["spectral"]["lsd_db"] <= LIMITS["spectral_lsd_db_max"]
            and diff is not None and abs(diff) <= LIMITS["loudness_diff_lu_max"])


@needs_ffmpeg
def test_identical_pair_scores_perfect_in_every_channel(pairs):
    sound = audio(pairs["ref"], pairs["same"])
    assert len(sound["channels"]) == 2
    for value in [sound, *sound["channels"]]:
        assert value["correlation"] == pytest.approx(1.0, abs=1e-9)
        assert value["spectral"]["lsd_db"] == pytest.approx(0.0, abs=1e-6)
        assert value["loudness"]["diff_lu"] == pytest.approx(0.0, abs=1e-9)


@needs_ffmpeg
def test_inaudible_noise_alone_is_within_the_limits(pairs):
    # with the earlier e = 1e-6 the same pair measured several dB (docs/capcut/thresholds.md)
    sound = audio(pairs["ref"], pairs["noise"])
    assert sound["spectral"]["lsd_db"] < LIMITS["spectral_lsd_db_max"] / 5
    assert within_limits(sound)


@needs_ffmpeg
def test_digital_silence_against_inaudible_noise_is_no_difference(pairs):
    # the earlier rule called the noise "not silent" and scored the correlation 0
    sound = audio(pairs["silence"], pairs["silence-noise"])
    assert sound["correlation"] == 1.0 and sound["spectral"]["lsd_db"] == 0.0
    assert within_limits(sound)


@needs_ffmpeg
def test_a_left_right_swap_is_caught(pairs):
    # a mono mix measured this pair as identical
    sound = audio(pairs["ref"], pairs["swap"])
    assert sound["correlation"] < LIMITS["correlation_min"]
    assert sound["spectral"]["lsd_db"] > LIMITS["spectral_lsd_db_max"]
    assert not within_limits(sound)


@needs_ffmpeg
def test_one_db_quieter_is_still_caught_by_the_loudness(pairs):
    sound = audio(pairs["ref"], pairs["quieter"])
    assert sound["loudness"]["diff_lu"] == pytest.approx(-1.0, abs=0.05)
    assert abs(sound["loudness"]["diff_lu"]) > LIMITS["loudness_diff_lu_max"]
    # the loudness is what catches it: the waveform keeps its shape
    assert sound["correlation"] > LIMITS["correlation_min"]


@needs_ffmpeg
def test_one_wrong_channel_is_reported_as_the_worst_channel(pairs):
    sound = audio(pairs["ref"], pairs["one-channel"])
    left, right = sound["channels"]
    assert left["loudness"]["diff_lu"] == pytest.approx(-6.0, abs=0.2)
    assert right["loudness"]["diff_lu"] == pytest.approx(0.0, abs=1e-9)
    assert sound["loudness"]["diff_lu"] == left["loudness"]["diff_lu"]
    assert sound["spectral"]["lsd_db"] == left["spectral"]["lsd_db"] > LIMITS["spectral_lsd_db_max"]


@needs_ffmpeg
def test_mono_equals_the_same_sound_on_both_channels(pairs):
    sound = audio(pairs["mono"], pairs["mono-as-stereo"])
    assert sound["layout"]["a_channels"] == 1 and sound["layout"]["b_channels"] == 2
    assert sound["spectral"]["lsd_db"] == pytest.approx(0.0, abs=1e-6)
    assert within_limits(sound)


def test_a_bin_below_the_floor_reads_as_the_floor():
    tone = array("f", [0.3 * math.sin(i / 7) for i in range(4096)])
    tiny = 10 ** ((metrics.SPECTRAL_FLOOR_DBFS - 30) / 20)
    hiss = array("f", [v + tiny * ((i * 7919) % 13 - 6) / 6 for i, v in enumerate(tone)])
    assert metrics.spectral_distance(tone, hiss)["lsd_db"] < 0.01
    silent = array("f", [0.0] * 4096)
    below = array("f", [metrics.SILENT_RMS / 2 * (1 if i % 2 else -1) for i in range(4096)])
    above = array("f", [metrics.SILENT_RMS * 4 * (1 if i % 2 else -1) for i in range(4096)])
    assert metrics.pearson(silent, below) == 1.0
    assert metrics.pearson(silent, above) == 0.0


# af3c469ec: alternating positive and negative inaudible samples compare as silence at every block length.
@pytest.mark.parametrize("frames", [2, 3, 31, 128, 1025])
@pytest.mark.parametrize("headroom", [2, 5, 32])
def test_inaudible_pearson_is_symmetric_across_signal_lengths(frames, headroom):
    silence = array("f", [0.0]) * frames
    quiet = array("f", ((-1) ** i * metrics.SILENT_RMS / headroom for i in range(frames)))
    audible = array("f", ((-1) ** i * metrics.SILENT_RMS * headroom for i in range(frames)))
    for left, right, expected in ((silence, quiet, 1.0), (silence, audible, 0.0), (quiet, audible, 0.0)):
        assert metrics.pearson(left, right) == metrics.pearson(right, left) == expected


def test_the_worst_channel_decides_each_value():
    def channel(r, lsd, lu, lag):
        return {"correlation": r, "best_lag_ms": lag, "correlation_at_best_lag": r,
                "spectral": {"lsd_db": lsd, "frames": 10}, "loudness": {"diff_lu": lu}}
    worst = metrics.worst_channel([channel(0.999, 3.0, -0.05, 0.0), channel(0.5, 0.2, 0.4, -33.0)])
    assert worst["correlation"] == 0.5 and worst["best_lag_ms"] == -33.0
    assert worst["spectral"]["lsd_db"] == 3.0 and worst["diff_lu"] == 0.4
    assert metrics.worst_channel([channel(1, 0, None, 0), channel(1, 0, 0.0, 0)])["diff_lu"] is None
