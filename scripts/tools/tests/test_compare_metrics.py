"""`./fishcut compare --json` measures two renders: tiny media from the pinned ffmpeg, no thresholds involved."""

import argparse
import importlib.machinery
import importlib.util
import json
import math
import os
import subprocess
from array import array
from pathlib import Path

import pytest

import compare_metrics as metrics

FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_metrics_cli", str(TOOLS))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)

needs_ffmpeg = pytest.mark.skipif(not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                                  reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)")

VIDEO = "testsrc2=s=96x96:r=10:d=1"
TONE = "anoisesrc=d=1:r=16000:a=0.3:seed=7,aformat=sample_fmts=fltp:channel_layouts=mono"


def make(path: Path, video_filter: str = "", audio_filter: str = "") -> Path:
    command = [FFMPEG, "-v", "error", "-f", "lavfi", "-i", VIDEO, "-f", "lavfi", "-i",
               TONE + ("," + audio_filter if audio_filter else "")]
    if video_filter:
        command += ["-vf", video_filter]
    command += ["-c:v", "libx264", "-crf", "0", "-threads", "1", "-c:a", "pcm_s16le", "-shortest", str(path)]
    subprocess.run(command, check=True, capture_output=True)
    return path


def measure(a: Path, b: Path) -> dict:
    cli.FFMPEG, cli.FFPROBE = FFMPEG, FFPROBE
    return cli.measure_report(a, b)


@pytest.fixture(scope="module")
def media(tmp_path_factory):
    folder = tmp_path_factory.mktemp("compare-metrics")
    return {"ref": make(folder / "ref.mkv"), "same": make(folder / "same.mkv"),
            "shifted": make(folder / "shifted.mkv", "crop=88:96:8:0,pad=96:96:0:0", "adelay=100:all=1"),
            "recolored": make(folder / "recolored.mkv", "hue=h=90:s=0.3"),
            "quiet": make(folder / "quiet.mkv", audio_filter="volume=0.5")}


@needs_ffmpeg
def test_identical_pair_scores_perfect(media):
    report = measure(media["ref"], media["same"])
    video, ssim, audio = report["video"], report["ssim"], report["audio"]
    assert video["size_match"] and video["fps_match"] and video["frames_match"] and video["duration_match"]
    assert ssim["mean"] == 1.0 and ssim["p5"] == 1.0 and ssim["frames_compared"] == 10
    assert audio["correlation"] == pytest.approx(1.0, abs=1e-6)
    assert audio["spectral"]["lsd_db"] == pytest.approx(0.0, abs=1e-3)
    assert audio["loudness"]["diff_lu"] == pytest.approx(0.0, abs=1e-6)


@needs_ffmpeg
def test_shifted_copy_scores_lower(media):
    report = measure(media["ref"], media["shifted"])
    assert report["ssim"]["mean"] < 0.95 and report["ssim"]["p5"] <= report["ssim"]["mean"]
    assert len(report["ssim"]["worst"]) == 5
    assert report["audio"]["correlation"] < 0.9
    assert report["audio"]["spectral"]["lsd_db"] > 0.01
    # the late audio is found: b plays 100 ms later than a, so the best shift is -100 ms (the search limit)
    assert report["audio"]["best_lag_ms"] < 0


@needs_ffmpeg
def test_recolored_copy_scores_lower(media):
    report = measure(media["ref"], media["recolored"])
    assert report["ssim"]["mean"] < 0.99
    assert report["audio"]["correlation"] == pytest.approx(1.0, abs=1e-6)


@needs_ffmpeg
def test_quieter_copy_shows_a_loudness_difference(media):
    report = measure(media["ref"], media["quiet"])
    loudness = report["audio"]["loudness"]
    assert loudness["diff_lu"] == pytest.approx(-6.02, abs=0.1)
    assert report["audio"]["correlation"] == pytest.approx(1.0, abs=1e-3)
    assert report["audio"]["spectral"]["lsd_db"] > 3


@needs_ffmpeg
def test_json_option_prints_one_report_and_takes_no_threshold(media, capsys):
    cli.FFMPEG, cli.FFPROBE = FFMPEG, FFPROBE
    args = argparse.Namespace(a=str(media["ref"]), b=str(media["quiet"]), psnr_min=None, ssim_min=None, json=True)
    assert cli.cmd_compare(args) == 0
    assert json.loads(capsys.readouterr().out)["audio"]["loudness"]["a_lufs"] is not None
    args.psnr_min = 30
    with pytest.raises(SystemExit) as failure:
        cli.cmd_compare(args)
    assert failure.value.code == 2


@needs_ffmpeg
def test_different_size_reports_the_part_it_cannot_measure(media, tmp_path):
    small = make(tmp_path / "small.mkv", "scale=48:48")
    report = measure(media["ref"], small)
    assert report["video"]["size_match"] is False
    assert "error" in report["ssim"]
    assert report["audio"]["correlation"] == pytest.approx(1.0, abs=1e-6)


def test_percentile_and_summary_are_plain_arithmetic():
    assert metrics.percentile([1, 2, 3, 4, 5], 5) == pytest.approx(1.2)
    summary = metrics.ssim_summary([1.0, 0.5, 0.9, 1.0])
    assert summary["min"] == 0.5 and summary["worst"][0] == {"frame": 1, "ssim": 0.5}


def test_pearson_edge_cases():
    silent, tone = array("f", [0.0] * 100), array("f", [math.sin(i / 3) for i in range(100)])
    assert metrics.pearson(silent, silent) == 1.0
    assert metrics.pearson(silent, tone) == 0.0
    assert metrics.pearson(tone, array("f", [-v for v in tone])) == pytest.approx(-1.0)


def test_ebur128_summary_parse():
    text = "x\n  Integrated loudness:\n    I:         -23.0 LUFS\n    Threshold: -33.0 LUFS\n"
    assert metrics.parse_ebur128(text) == -23.0
    assert metrics.parse_ebur128(text.replace("-23.0", "-inf")) is None
    with pytest.raises(RuntimeError):
        metrics.parse_ebur128("nothing")
