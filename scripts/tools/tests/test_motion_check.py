"""motion_check.py finds a flip, a long still and a spike in synthetic clips and flags nothing in a clean pan (#2299).

The clips are made here: a smooth non-repeating texture panning sideways, with a frame pushed away (flip), a jump that
stays (spike) or a run of repeated frames (still) put in on purpose. Nothing is a recording. The tool's d1 and d2 are
checked against numpy (the oracle: it decodes the same file to the same gray frames and averages the differences with
the formulas the 2026-12-17 script used)."""

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

import motion_check as tool

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
needs_ffmpeg = pytest.mark.skipif(not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                                  reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)")

ROOT = Path(__file__).resolve().parents[3]
WIDTH, HEIGHT, FRAMES = 270, 480, 90
JUMP = 60  # pixels a pushed-away frame (flip) or a jump (spike) moves the picture


def texture() -> np.ndarray:
    """Blurred noise, 8-bit: a picture that changes by an amount that grows with the shift and has no period, so a
    shifted copy never lines up with the original by accident (stripes would make every second frame equal)."""
    rng = np.random.default_rng(2299)
    base = rng.random((HEIGHT, WIDTH * 4))
    box = np.ones(25) / 25
    base = np.apply_along_axis(np.convolve, 1, base, box, "same")
    base = np.apply_along_axis(np.convolve, 0, base, box, "same")
    return ((base - base.min()) / (base.max() - base.min()) * 255).astype(np.uint8)


def pan(speed: int = 1, flip_at: int | None = None, jump_at: int | None = None,
        hold: tuple[int, int] | None = None) -> list[int]:
    """The texture's x offset of each frame: a pan of `speed` pixels a frame; frame `flip_at` alone pushed away; every
    frame from `jump_at` on moved; frames hold[0]..hold[1] the same picture (the pan goes on from there)."""
    out = []
    for i in range(FRAMES):
        x = speed * i
        if hold and i > hold[1]:
            x = speed * (i - (hold[1] - hold[0]))
        elif hold and i >= hold[0]:
            x = speed * hold[0]
        x += JUMP if jump_at is not None and i >= jump_at else 0
        x += JUMP if flip_at == i else 0
        out.append(x)
    return out


def write_clip(path: Path, offsets: list[int]) -> Path:
    base = texture()
    raw = b"".join(np.ascontiguousarray(base[:, x:x + WIDTH]).tobytes() for x in offsets)
    subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{WIDTH}x{HEIGHT}",
                    "-r", "30", "-i", "-", "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", str(path)],
                   input=raw, check=True)
    return path


CLIPS = {
    "clean": pan(speed=2),  # a quick steady pan: every step is above the flip's minimum and none is a jump
    "flip": pan(flip_at=40),
    "spike": pan(jump_at=40),
    "still": pan(hold=(30, 50)),  # 21 equal frames: 20 steps with no change
    "short_hold": pan(hold=(30, 35)),  # 6 equal frames: 5 steps
    "mixed": pan(flip_at=20, jump_at=50, hold=(65, 85)),
}


@pytest.fixture(scope="module")
def clips(tmp_path_factory) -> dict[str, Path]:
    folder = tmp_path_factory.mktemp("motion")
    return {name: write_clip(folder / f"{name}.mp4", offsets) for name, offsets in CLIPS.items()}


def report(path: Path, *options: str) -> dict:
    result = subprocess.run([sys.executable, str(ROOT / "scripts/tools/motion_check.py"), "--json", *options, str(path)],
                            capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def oracle(path: Path) -> tuple[list[float], list[float]]:
    """d1 and d2 as the 2026-12-17 script computed them: 270x480 gray, mean |difference|, in numpy."""
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-vf", f"scale={WIDTH}:{HEIGHT},format=gray",
                          "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, HEIGHT, WIDTH).astype(np.int16)
    d1 = [float(np.abs(frames[i + 1] - frames[i]).mean()) for i in range(len(frames) - 1)]
    d2 = [float(np.abs(frames[i + 2] - frames[i]).mean()) for i in range(len(frames) - 2)]
    return d1, d2


def oracle_findings(d1: list[float], d2: list[float]) -> dict:
    flips = [i for i in range(len(d2)) if d1[i] > 2.0 and d2[i] < 0.5 * d1[i]]
    spikes = [i for i in range(1, len(d1) - 1) if d1[i] > 2.5 * max(0.5, (d1[i - 1] + d1[i + 1]) / 2)]
    run = best = end = 0
    for i, x in enumerate(d1):
        run = run + 1 if x < 0.3 else 0
        if run > best:
            best, end = run, i
    return {"flips": flips, "spikes": spikes, "still_frames": best, "still_end": end if best else None}


# --- the rules, on lists (no ffmpeg) ---------------------------------------------------------------------------

def test_flip_needs_a_step_above_the_minimum_and_a_return_below_half():
    # step 0 leaves by 3.0 and frame 2 is back within 1.0; step 1 is exactly 2.0 (not above the minimum); step 2 leaves
    # by 2.01 and returns to 1.0, below half of it; step 3 returns to exactly half (not below)
    assert tool.find_flips([3.0, 2.0, 2.01, 4.0], [1.0, 0.5, 1.0]) == [0, 2]
    assert tool.find_flips([3.0, 2.0, 2.01, 4.0, 3.0], [1.0, 0.5, 1.0, 2.0]) == [0, 2]


def test_a_step_of_exactly_the_still_limit_is_not_a_still():
    assert tool.still_runs([0.29, 0.3, 0.29, 0.29, 2.0, 0.1]) == [(0, 0), (2, 3), (5, 5)]


def test_spike_neighbours_count_as_at_least_the_floor_and_the_ends_are_never_spikes():
    assert tool.find_spikes([9.0, 0.0, 1.3, 0.0, 1.2, 0.0, 9.0]) == [2]  # 1.3 > 2.5 * 0.5, 1.2 is not
    assert tool.find_spikes([9.0, 1.0, 1.0, 9.0]) == []  # the first and last step have one neighbour


def test_the_longest_of_equal_stills_is_the_first_and_only_long_ones_are_listed():
    d1 = [0.0] * 20 + [0.4] + [0.0] * 20 + [0.4] + [0.0] * 5  # 0.4 moves the picture: it ends a still, it is no spike
    found = tool.analyse(d1, [0.4] * (len(d1) - 1), fps=30.0, ss=2.0)
    assert found["still"]["longest"] == {"frames": 20, "start_frame": 0, "end_frame": 19, "time_s": 2.0,
                                         "duration_s": 0.667}
    assert [run["start_frame"] for run in found["still"]["runs"]] == [0, 21]
    assert found["flags"] == ["still"]


@pytest.mark.parametrize("fps,steps,flagged", [(30.0, 14, False), (30.0, 15, True), (60.0, 29, False), (60.0, 30, True)])
def test_a_hold_is_flagged_from_half_a_second(fps, steps, flagged):
    d1 = [0.4] + [0.0] * steps + [0.4]  # 0.4 moves the picture, so the hold is exactly `steps` steps
    found = tool.analyse(d1, [0.4] * (len(d1) - 1), fps=fps, ss=0.0)
    assert found["still"]["longest"]["frames"] == steps
    assert found["still"]["flagged"] is flagged and found["flags"] == (["still"] if flagged else [])


# --- clips ------------------------------------------------------------------------------------------------------

@needs_ffmpeg
def test_a_clean_pan_flags_nothing(clips):
    found = report(clips["clean"])
    assert found["frames"] == FRAMES and found["fps"] == 30.0
    assert found["flags"] == []
    assert found["flip"] == {"flagged": False, "count": 0, "items": []}
    assert found["spike"] == {"flagged": False, "count": 0, "items": []}
    assert found["still"] == {"flagged": False, "longest": None, "runs": []}
    assert found["d1"]["mean"] > tool.FLIP_STEP_MIN  # the pan is fast enough for the flip rule to have looked at it
    assert found["summary"].endswith("표시 없음")


@needs_ffmpeg
def test_a_pushed_away_frame_is_a_flip_and_not_a_spike(clips):
    found = report(clips["flip"])
    assert found["flags"] == ["flip"]
    item = found["flip"]["items"][0]
    assert [i["frame"] for i in found["flip"]["items"]] == [39]  # frame 40 is the odd one: step 39 leaves, 41 is back
    assert item["time_s"] == pytest.approx(1.3) and item["d1"] > tool.FLIP_STEP_MIN
    assert item["d2"] < tool.FLIP_RETURN_RATIO * item["d1"]
    assert found["spike"]["count"] == 0 and found["still"]["longest"] is None


@needs_ffmpeg
def test_a_jump_that_stays_is_a_spike_and_not_a_flip(clips):
    found = report(clips["spike"])
    assert found["flags"] == ["spike"]
    item = found["spike"]["items"][0]
    assert [i["frame"] for i in found["spike"]["items"]] == [39]
    assert item["time_s"] == pytest.approx(1.3) and item["d1"] > tool.SPIKE_RATIO * item["around"]
    assert found["flip"]["count"] == 0 and found["still"]["longest"] is None


@needs_ffmpeg
def test_twenty_equal_frames_are_a_flagged_still(clips):
    found = report(clips["still"])
    assert found["flags"] == ["still"]
    assert found["still"]["longest"] == {"frames": 20, "start_frame": 30, "end_frame": 49, "time_s": 1.0,
                                         "duration_s": 0.667}
    assert found["still"]["runs"] == [found["still"]["longest"]]
    assert found["flip"]["count"] == 0 and found["spike"]["count"] == 0  # the pan resumes without a jump


@needs_ffmpeg
def test_a_short_hold_is_measured_but_not_flagged(clips):
    found = report(clips["short_hold"])
    assert found["still"]["longest"]["frames"] == 5 and found["still"]["longest"]["duration_s"] == 0.167
    assert found["still"]["flagged"] is False and found["still"]["runs"] == []
    assert found["flags"] == []


@needs_ffmpeg
def test_each_check_reports_its_own_finding_in_one_clip(clips):
    found = report(clips["mixed"])
    assert found["flags"] == ["flip", "still", "spike"]
    assert [i["frame"] for i in found["flip"]["items"]] == [19]
    assert [i["frame"] for i in found["spike"]["items"]] == [49]
    assert found["still"]["longest"]["start_frame"] == 65 and found["still"]["longest"]["frames"] == 20
    assert found["summary"].endswith("확인할 것: 떨림, 정지, 튐")


@needs_ffmpeg
@pytest.mark.parametrize("name", list(CLIPS))
def test_the_lists_match_numpy_and_the_script_s_formulas(clips, name):
    d1, d2 = tool.measure(clips[name], None, None)
    want1, want2 = oracle(clips[name])
    assert len(d1) == len(want1) and len(d2) == len(want2)
    assert max(abs(a - b) for a, b in zip(d1, want1)) < 1e-3  # ffmpeg prints the mean / 255 with six decimals
    assert max(abs(a - b) for a, b in zip(d2, want2)) < 1e-3
    want = oracle_findings(want1, want2)
    found = report(clips[name])
    assert [i["frame"] for i in found["flip"]["items"]] == want["flips"]
    assert [i["frame"] for i in found["spike"]["items"]] == want["spikes"]
    longest = found["still"]["longest"]
    assert (longest["frames"] if longest else 0) == want["still_frames"]
    assert (longest["end_frame"] if longest else None) == want["still_end"]


@needs_ffmpeg
def test_a_full_size_clip_is_scaled_down_like_the_script(clips, tmp_path):
    big = tmp_path / "big.mp4"  # the size a render has (1080x1920); every other clip here is already the analysis size
    subprocess.run([FFMPEG, "-v", "error", "-i", str(clips["mixed"]), "-vf", "scale=1080:1920:flags=neighbor",
                    "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", str(big)], check=True)
    d1, d2 = tool.measure(big, None, None)
    want1, want2 = oracle(big)
    assert len(d1) == len(want1) and len(d2) == len(want2)
    assert max(abs(a - b) for a, b in zip(d1, want1)) < 1e-3
    assert max(abs(a - b) for a, b in zip(d2, want2)) < 1e-3
    found = report(big)
    want = oracle_findings(want1, want2)
    assert [i["frame"] for i in found["flip"]["items"]] == want["flips"] == [19]
    assert [i["frame"] for i in found["spike"]["items"]] == want["spikes"] == [49]


@needs_ffmpeg
def test_a_range_counts_frames_from_its_start_and_times_from_the_file(clips):
    found = report(clips["flip"], "--ss", "1", "--t", "1")
    assert found["frames"] == 30 and found["range"] == {"ss": 1.0, "t": 1.0}
    assert [i["frame"] for i in found["flip"]["items"]] == [9]  # file frame 39, 1 s in
    assert found["flip"]["items"][0]["time_s"] == pytest.approx(1.3)
    assert report(clips["flip"], "--ss", "2")["flags"] == []  # the flip is before the range


@needs_ffmpeg
def test_the_thresholds_are_in_the_report(clips):
    assert report(clips["clean"])["thresholds"] == tool.THRESHOLDS
    assert tool.THRESHOLDS["spike_ratio"] == 2.5 and tool.THRESHOLDS["flip_step_min"] == 2.0


# --- the command line --------------------------------------------------------------------------------------------

@needs_ffmpeg
def test_text_output_is_a_summary_line_and_a_line_for_each_finding(clips, capsys):
    assert tool.main([str(clips["mixed"])]) == 0  # flags do not change the exit code
    lines = capsys.readouterr().out.splitlines()
    assert lines[0].startswith("mixed.mp4: 90프레임 30fps, 떨림 1, 튐 1, 가장 긴 정지 20프레임 0.67초 -> 확인할 것")
    assert any(line.startswith("  떨림 19프레임 0.63초") for line in lines)
    assert any(line.startswith("  튐 49프레임 1.63초") for line in lines)
    assert any(line.startswith("  정지 20프레임 0.67초, 65프레임 2.17초부터") for line in lines)


@needs_ffmpeg
def test_fishcut_tools_sends_motion_to_the_tool_with_options_first(clips):
    result = subprocess.run([sys.executable, str(ROOT / "scripts/tools/fishcut_tools.py"), "motion", "--json",
                             "--ss", "1", str(clips["flip"])], capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout)["range"]["ss"] == 1.0
    bare = subprocess.run([sys.executable, str(ROOT / "scripts/tools/fishcut_tools.py"), "motion"],
                          capture_output=True, text=True, check=False)
    assert bare.returncode == 2 and "usage: ./fishcut motion" in bare.stderr


def run_cli(argv: list[str]) -> int:
    try:
        return tool.main(argv)
    except SystemExit as stop:  # an option the parser refuses
        return stop.code


@needs_ffmpeg
def test_unusable_input_exits_2_and_says_why(clips, tmp_path, capsys):
    garbage = tmp_path / "garbage.mp4"
    garbage.write_text("not a video")
    audio = tmp_path / "tone.m4a"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "aac", str(audio)], check=True)
    two = tmp_path / "two.mp4"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=30", "-frames:v", "2",
                    "-pix_fmt", "yuv420p", str(two)], check=True)
    cases = [
        ([str(tmp_path / "missing.mp4")], "no such file"),
        ([str(garbage)], "ffprobe failed"),
        ([str(audio)], "no video stream"),
        ([str(two)], "fewer than three frames"),
        ([str(clips["flip"]), "--ss", "99"], "past the end"),
        ([str(clips["flip"]), "--ss", "-1"], "--ss must be 0 or more"),
        ([str(clips["flip"]), "--t", "0"], "--t more than 0"),
    ]
    for argv, message in cases:
        assert run_cli(argv) == 2, argv
        assert message in capsys.readouterr().err, argv


def test_a_missing_pinned_ffmpeg_says_how_to_get_it(tmp_path, monkeypatch, capsys):
    clip = tmp_path / "x.mp4"
    clip.touch()
    monkeypatch.delenv("FISHCUT_FFPROBE", raising=False)
    assert tool.main([str(clip)]) == 2
    assert "FISHCUT_FFPROBE is not set" in capsys.readouterr().err
    monkeypatch.setenv("FISHCUT_FFPROBE", str(tmp_path / "no-ffprobe"))
    assert tool.main([str(clip)]) == 2
    assert "run ./fishcut ffmpeg build" in capsys.readouterr().err
