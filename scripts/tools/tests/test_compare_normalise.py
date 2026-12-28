"""`compare --json` brings both files to limited-range bt709 at a's frame rate before SSIM (tiny clips, pinned ffmpeg).

The same picture encoded full range, with a bt601 matrix, or at 29.97 fps must score (almost) perfectly, while a
picture that is really different (one frame later, 5 percent larger) still scores clearly lower."""

import importlib.machinery
import importlib.util
import os
import subprocess
from pathlib import Path

import pytest

FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_normalise_cli", str(TOOLS))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)

TV709 = "scale=out_range=tv:out_color_matrix=bt709"

needs_ffmpeg = pytest.mark.skipif(not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                                  reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)")


def make(path: Path, rate: str = "30", vf: str = "", pix_fmt: str = "yuv420p", tags: tuple = (), untagged: bool = False) -> Path:
    """Colour bars and a white box that moves 30 px a second (1 px a frame at 30 fps): every frame says where it is, so a
    frame later or a different size is a visible change. The picture goes through RGB so the colour conversion in
    `vf` (range, matrix) is the only one that happens."""
    graph = (f"[0:v][1:v]overlay=x='t*30':y=40:eval=frame,format=rgb24,{vf + ',' if vf else ''}format={pix_fmt}"
             + (",setparams=range=unknown:colorspace=unknown:color_primaries=unknown:color_trc=unknown" if untagged else "")
             + "[v]")
    command = [FFMPEG, "-v", "error", "-f", "lavfi", "-i", f"smptebars=s=192x108:r={rate}:d=2", "-f", "lavfi", "-i",
               f"color=c=white:s=36x36:r={rate}:d=2", "-filter_complex", graph, "-map", "[v]",
               "-c:v", "libx264", "-crf", "0", "-threads", "1", *tags, str(path)]
    subprocess.run(command, check=True, capture_output=True)
    return path


def measure(a: Path, b: Path) -> dict:
    cli.FFMPEG, cli.FFPROBE = FFMPEG, FFPROBE
    return cli.measure_report(a, b)


@pytest.fixture(scope="module")
def clips(tmp_path_factory):
    folder = tmp_path_factory.mktemp("normalise")
    tv709 = ("-colorspace", "bt709", "-color_range", "tv")
    return {
        "ref": make(folder / "ref.mp4", vf=TV709, tags=tv709),
        "pc709": make(folder / "pc709.mp4", vf="scale=out_range=pc:out_color_matrix=bt709", pix_fmt="yuvj420p",
                      tags=("-colorspace", "bt709", "-color_range", "pc")),
        "tv601": make(folder / "tv601.mp4", vf="scale=out_range=tv:out_color_matrix=bt601", tags=("-colorspace", "smpte170m", "-color_range", "tv")),
        "pc601": make(folder / "pc601.mp4", vf="scale=out_range=pc:out_color_matrix=bt601", pix_fmt="yuvj420p",
                      tags=("-colorspace", "smpte170m", "-color_range", "pc")),
        "f2997": make(folder / "f2997.mp4", rate="30000/1001", vf=TV709, tags=tv709),
        "untagged": make(folder / "untagged.mp4", vf=TV709, untagged=True),
        # really different pictures
        "later": make(folder / "later.mp4", vf=TV709 + ",tpad=start=1:start_mode=clone", tags=tv709),
        "larger": make(folder / "larger.mp4", vf=TV709 + ",scale=iw*1.05:ih*1.05,crop=192:108", tags=tv709),
    }


@needs_ffmpeg
@pytest.mark.parametrize("name", ["pc709", "tv601", "pc601", "untagged"])
def test_other_range_matrix_or_untagged_scores_as_the_same_picture(clips, name):
    report = measure(clips["ref"], clips[name])
    assert report["ssim"]["min"] > 0.99, report["ssim"]
    assert report["normalise"]["frames_match"]


@needs_ffmpeg
def test_range_and_matrix_are_read_from_the_file_and_untagged_is_reported_as_a_guess(clips):
    report = measure(clips["ref"], clips["pc601"])
    b = report["normalise"]["b"]
    assert (b["range"], b["matrix"], b["assumed"]) == ("pc", "bt601", [])
    untagged = measure(clips["ref"], clips["untagged"])["normalise"]["b"]
    assert untagged["assumed"] == ["range", "matrix"]


@needs_ffmpeg
def test_29_97_against_30_fps_keeps_the_frame_count_and_the_playback_speed(clips):
    report = measure(clips["ref"], clips["f2997"])
    assert report["video"]["fps_match"] is False
    n = report["normalise"]
    assert n["frames_a"] == n["frames_b"] == 60
    # a box that moves 30 px a second is at most one frame (1 px) off where the 30 fps reference has it
    assert report["ssim"]["min"] > 0.99, report["ssim"]


@needs_ffmpeg
def test_real_differences_still_fail_after_normalisation(clips):
    same = measure(clips["ref"], clips["pc601"])["ssim"]["min"]
    assert same > 0.99
    for name in ("later", "larger"):
        for other in ("ref", "pc601"):
            report = measure(clips[other], clips[name])
            assert report["ssim"]["min"] < 0.985 < same, (name, other, report["ssim"])
