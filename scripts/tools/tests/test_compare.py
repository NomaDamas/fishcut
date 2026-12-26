"""Comparison remains strict by default; opted-in image metrics never hide missing evidence."""

import argparse
import importlib.machinery
import importlib.util
import json
import subprocess
from pathlib import Path

import pytest
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_compare_cli", str(TOOLS))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)


@pytest.fixture
def comparison(tmp_path, monkeypatch):
    a, b = tmp_path / "a.mp4", tmp_path / "b.mp4"
    a.touch()
    b.touch()
    monkeypatch.setattr(cli, "video_info", lambda _: {"size": "64x64", "fps": "30/1", "frames": 3})
    monkeypatch.setattr(cli, "stream_hash", lambda p, kind: "audio" if kind == "a" else p.name)
    monkeypatch.setattr(cli, "psnr_frames", lambda *_: [70.0, 69.0, 68.0])
    monkeypatch.setattr(cli, "ssim_frames", lambda *_: [0.99998, 0.99997, 0.99996], raising=False)
    return argparse.Namespace(a=str(a), b=str(b), psnr_min=None, ssim_min=None)


def test_no_threshold_keeps_exact_video_comparison(comparison):
    assert cli.cmd_compare(comparison) == 1


@pytest.mark.parametrize("psnr,ssim,expected", [(67, .9999, 0), (69, .9999, 1),
                                                (67, .99999, 1), (None, .9999, 0)])
def test_every_requested_metric_must_pass(comparison, psnr, ssim, expected):
    comparison.psnr_min, comparison.ssim_min = psnr, ssim
    assert cli.cmd_compare(comparison) == expected


def test_image_tolerances_never_accept_changed_audio(comparison, monkeypatch):
    comparison.psnr_min, comparison.ssim_min = 67, .9999
    monkeypatch.setattr(cli, "stream_hash", lambda p, kind: p.name)
    assert cli.cmd_compare(comparison) == 1


@pytest.mark.parametrize("field,value", [("size", "32x64"), ("fps", "60/1"), ("frames", 2)])
def test_image_tolerances_never_accept_changed_video_shape(comparison, monkeypatch, field, value):
    comparison.psnr_min, comparison.ssim_min = 67, .9999
    def info(p):
        result = {"size": "64x64", "fps": "30/1", "frames": 3}
        if p.name == "b.mp4":
            result[field] = value
        return result
    monkeypatch.setattr(cli, "video_info", info)
    monkeypatch.setattr(cli, "stream_hash", lambda *_: pytest.fail("different shape reached content comparison"))
    assert cli.cmd_compare(comparison) == 1


def test_negative_ssim_is_a_mismatch_not_missing_evidence(comparison, monkeypatch):
    comparison.psnr_min, comparison.ssim_min = 67, .9999
    monkeypatch.setattr(cli, "ssim_frames", lambda *_: [1, -0.25, 1])
    assert cli.cmd_compare(comparison) == 1


@pytest.mark.parametrize("metric,values", [("psnr", []), ("psnr", [70]),
    ("psnr", [70, float("nan"), 70]), ("ssim", []),
    ("ssim", [1, 1]), ("ssim", [1, float("inf"), 1])])
def test_missing_or_invalid_metric_frames_cannot_pass(comparison, monkeypatch, metric, values):
    comparison.psnr_min, comparison.ssim_min = 67, .9999
    monkeypatch.setattr(cli, metric + "_frames", lambda *_: values)
    with pytest.raises(RuntimeError, match="metric"):
        cli.cmd_compare(comparison)


@pytest.mark.parametrize("name,value", [("psnr_min", float("nan")), ("psnr_min", float("inf")),
    ("psnr_min", -1), ("ssim_min", float("nan")), ("ssim_min", 1.1), ("ssim_min", -1)])
def test_invalid_threshold_is_rejected_before_probing(comparison, monkeypatch, name, value):
    setattr(comparison, name, value)
    monkeypatch.setattr(cli, "video_info", lambda _: pytest.fail("invalid threshold reached ffprobe"))
    with pytest.raises(SystemExit) as failure:
        cli.cmd_compare(comparison)
    assert failure.value.code == 2


def test_zero_frame_videos_cannot_pass(comparison, monkeypatch):
    monkeypatch.setattr(cli, "video_info", lambda _: {"size": "64x64", "fps": "30/1", "frames": 0})
    monkeypatch.setattr(cli, "stream_hash", lambda *_: pytest.fail("empty video reached hashing"))
    assert cli.cmd_compare(comparison) == 1


def test_audio_decode_failure_is_not_treated_as_an_absent_track(monkeypatch):
    def output(command, **_):
        if command[0] == cli.FFPROBE:
            return json.dumps({"streams": [{"index": 1}]}).encode()
        raise RuntimeError("audio decoder failed")
    monkeypatch.setattr(cli, "run_out", output)
    with pytest.raises(RuntimeError, match="decoder failed"):
        cli.stream_hash(Path("audio.mp4"), "a")


def test_structured_result_measures_once_and_keeps_cli_transcript(comparison, monkeypatch, capsys):
    calls = []

    def digest(path, kind):
        calls.append((path.name, kind))
        return "audio" if kind == "a" else path.name

    monkeypatch.setattr(cli, "stream_hash", digest)
    result = cli.compare_result(comparison)
    assert result == {"frame_match": True, "audio_match": True, "video_match": False,
                      "psnr_min_db": 68.0, "rc": 1}
    assert calls == [("a.mp4", "a"), ("b.mp4", "a"), ("a.mp4", "v"), ("b.mp4", "v")]
    assert capsys.readouterr().out.splitlines() == [
        f"a  64x64 30/1 3 frames  {comparison.a}", f"b  64x64 30/1 3 frames  {comparison.b}",
        "frames  same (3)", "audio   same (audio)",
        "video   DIFFERENT in 3/3 frames, min PSNR 68.00 dB", "-> MISMATCH"]


def test_structured_shape_mismatch_has_no_unmeasured_track_values(comparison, monkeypatch, capsys):
    monkeypatch.setattr(cli, "video_info", lambda path: {"size": "64x64", "fps": "30/1",
                                                       "frames": 3 if path.name == "a.mp4" else 2})
    result = cli.compare_result(comparison)
    assert result == {"frame_match": False, "rc": 1}
    assert capsys.readouterr().out.endswith("frames  DIFFERENT\n")


def test_structured_metric_failure_retains_hash_evidence_not_success(comparison, monkeypatch):
    result = {}
    monkeypatch.setattr(cli, "psnr_frames", lambda *_: [70, float("nan"), 70])
    with pytest.raises(RuntimeError, match="metric"):
        cli.compare_result(comparison, result)
    assert result == {"frame_match": True, "audio_match": True, "video_match": False}


def test_structured_probe_failure_does_not_invent_measurements(comparison, monkeypatch):
    result = {}

    def probe(_):
        raise RuntimeError("ffprobe failed")

    monkeypatch.setattr(cli, "video_info", probe)
    with pytest.raises(RuntimeError, match="ffprobe failed"):
        cli.compare_result(comparison, result)
    assert result == {}


def test_structured_hf_threshold_keeps_exact_hash_mismatch_visible(comparison):
    comparison.psnr_min = 67
    result = cli.compare_result(comparison)
    assert result["rc"] == 0 and result["video_match"] is False
    assert result["audio_match"] is True and result["frame_match"] is True


@pytest.mark.skipif(not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                    reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)")
def test_ssim_probe_reads_real_per_frame_scores(tmp_path):
    a, b = tmp_path / "a.mp4", tmp_path / "b.mp4"
    for output, color in [(a, "red"), (b, "blue")]:
        subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i",
                        f"color={color}:s=64x64:r=10:d=0.3", "-an", "-c:v", "libx264",
                        "-threads", "1", "-crf", "0", str(output)], check=True, capture_output=True)
    assert cli.ssim_frames(a, a) == [1.0] * 3
    changed = cli.ssim_frames(a, b)
    assert len(changed) == 3 and all(0 <= value < 0.9999 for value in changed)
    assert cli.stream_hash(a, "a") is None
