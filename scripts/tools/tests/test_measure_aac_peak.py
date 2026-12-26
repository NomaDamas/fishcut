"""measure_aac_peak.py reports a known synthetic peak, a stable JSON shape, and the AAC change (#390)."""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "scripts/tools/measure_aac_peak.py"
spec = importlib.util.spec_from_file_location("measure_aac_peak_under_test", SCRIPT)
tool = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = tool
spec.loader.exec_module(tool)
TOOLS = pytest.mark.skipif(not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                           reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)")

CHAIN_KEYS = {"name", "filter", "pre_aac", "generations", "final_true_peak_dbtp",
              "final_true_peak_4x_dbtp", "exceeds_ceiling"}
STAGE_KEYS = {"integrated_lufs", "lra_lu", "true_peak_dbtp", "true_peak_4x_dbtp", "sample_peak_dbfs"}
STEP_KEYS = STAGE_KEYS | {"generation", "delta_true_peak_db", "delta_true_peak_4x_db", "delta_integrated_lu"}


def synth(path: Path, expr: str, seconds: float = 3.0) -> Path:
    """A float WAV of expr (one channel per |). A 0.3 s fade at both ends keeps the cut-off click out of the
    peaks, so the steady tone sets them: the encoder's overshoot at an abrupt end is not what these tests check."""
    fade = f"max(0,min(1,min(t,{seconds}-t)/0.3))"
    expr = "|".join(f"{fade}*({channel})" for channel in expr.split("|")).replace(",", "\\,")
    subprocess.run(
        [FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"aevalsrc={expr}:s=48000:d={seconds}",
         "-c:a", "pcm_f32le", str(path)],
        check=True,
    )
    return path


@pytest.fixture(scope="module")
def sine(tmp_path_factory):
    # 997 Hz at amplitude 0.5: sample peak and true peak are both 20*log10(0.5) = -6.02 dB.
    return synth(tmp_path_factory.mktemp("peak") / "sine.wav", "0.5*sin(2*PI*997*t)|0.5*sin(2*PI*997*t)")


@pytest.fixture(scope="module")
def intersample(tmp_path_factory):
    # fs/4 tone at 45 degrees: every sample is +-0.5657 (-4.95 dB) but the waveform between them reaches 0.8 (-1.94 dB).
    return synth(tmp_path_factory.mktemp("peak") / "inter.wav", "0.8*sin(2*PI*12000*t+PI/4)")


@TOOLS
def test_measure_reports_known_sample_and_true_peak(sine):
    got = tool.measure(sine)
    assert got["sample_peak_dbfs"] == pytest.approx(-6.02, abs=0.01)
    assert got["true_peak_4x_dbtp"] == pytest.approx(-6.02, abs=0.05)
    assert got["true_peak_dbtp"] == pytest.approx(-6.0, abs=0.1)
    assert set(got) == STAGE_KEYS


@TOOLS
def test_true_peak_sees_the_peak_between_samples(intersample):
    got = tool.measure(intersample)
    assert got["sample_peak_dbfs"] == pytest.approx(-4.95, abs=0.02)
    assert got["true_peak_4x_dbtp"] == pytest.approx(-1.94, abs=0.1)
    assert got["true_peak_dbtp"] == pytest.approx(-1.9, abs=0.15)
    assert got["true_peak_4x_dbtp"] - got["sample_peak_dbfs"] > 2.5


@TOOLS
def test_report_schema_is_stable_and_aac_stays_near_the_input(sine, tmp_path):
    out = tmp_path / "peak.json"
    assert tool.main([str(sine), "--tp", "-2", "--lufs", "-16", "--limiter", "-3", "--chain", "quiet=volume=-3dB",
                      "--out", str(out)]) == 0
    report = json.loads(out.read_text(encoding="utf-8"))
    assert set(report) == {"schema", "input", "duration_s", "ceiling_dbtp", "encoder", "chains"}
    assert report["schema"] == "fishcut/aac-peak/1"
    assert report["duration_s"] == pytest.approx(3.0, abs=0.05)
    assert report["ceiling_dbtp"] == -1.0
    assert report["encoder"] == {"codec": "aac", "bit_rate": "192k", "sample_rate": 48000,
                                 "generations": 2, "ffmpeg": report["encoder"]["ffmpeg"]}
    assert [c["name"] for c in report["chains"]] == ["as-is", "loudnorm-tp-2", "alimiter-3", "quiet"]
    assert report["chains"][1]["filter"] == "loudnorm=I=-16:TP=-2:LRA=11"
    assert report["chains"][2]["filter"] == "alimiter=limit=-3dB:attack=2:release=60:level=disabled"
    for chain in report["chains"]:
        assert set(chain) == CHAIN_KEYS
        assert set(chain["pre_aac"]) == STAGE_KEYS
        assert [s["generation"] for s in chain["generations"]] == [1, 2]
        for step in chain["generations"]:
            assert set(step) == STEP_KEYS
            # a transparent 192 kbit/s AAC moves a tone's peak by a dB or two at most, never by 10
            assert abs(step["delta_true_peak_4x_db"]) < 3.0
    as_is = report["chains"][0]
    assert as_is["pre_aac"]["true_peak_4x_dbtp"] == pytest.approx(-6.02, abs=0.05)
    assert as_is["exceeds_ceiling"] is False
    # the -3 dB candidate is quieter than the untouched one by about 3 dB after AAC too
    quiet = report["chains"][3]
    assert as_is["final_true_peak_4x_dbtp"] - quiet["final_true_peak_4x_dbtp"] == pytest.approx(3.0, abs=0.6)
    # loudnorm moves the tone to -16 LUFS; AAC leaves loudness within a fraction of a LU
    assert report["chains"][1]["pre_aac"]["integrated_lufs"] == pytest.approx(-16.0, abs=1.0)
    assert abs(as_is["generations"][0]["delta_integrated_lu"]) < 0.3


def test_tp_chain_needs_the_style_loudness(tmp_path, capsys):
    (tmp_path / "x.wav").write_bytes(b"")
    assert tool.main([str(tmp_path / "x.wav"), "--tp", "-2"]) == 2
    assert "--lufs" in capsys.readouterr().err


@TOOLS
def test_ceiling_flag_marks_a_chain_over(intersample, tmp_path, capsys):
    out = tmp_path / "over.json"
    assert tool.main([str(intersample), "--generations", "1", "--ceiling", "-3", "--out", str(out)]) == 0
    chain = json.loads(out.read_text(encoding="utf-8"))["chains"][0]
    assert len(chain["generations"]) == 1
    assert chain["exceeds_ceiling"] is True
    line = capsys.readouterr().err.strip().splitlines()[-1]
    assert line.startswith("as-is:") and "over -3 dBTP" in line


@TOOLS
def test_silence_reads_as_null_and_video_input_is_accepted(tmp_path):
    silent = synth(tmp_path / "silent.wav", "0", 1.0)
    got = tool.measure(silent)
    assert got["true_peak_dbtp"] is None and got["sample_peak_dbfs"] is None
    movie = tmp_path / "clip.mp4"
    subprocess.run(
        [FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1:r=10",
         "-i", str(synth(tmp_path / "tone.wav", "0.5*sin(2*PI*440*t)", 1.0)),
         "-c:v", "libx264", "-c:a", "aac", "-shortest", str(movie)],
        check=True,
    )
    assert tool.measure(movie)["sample_peak_dbfs"] == pytest.approx(-6.0, abs=1.5)  # AAC moves it a little


def test_bad_arguments_stop_with_exit_code_2(tmp_path, capsys):
    assert tool.main([str(tmp_path / "missing.wav")]) == 2
    assert "no such file" in capsys.readouterr().err
    touched = tmp_path / "x.wav"
    touched.write_bytes(b"")
    assert tool.main([str(touched), "--chain", "novalue"]) == 2
    assert tool.main([str(touched), "--chain", "bad name=volume=0dB"]) == 2
    assert tool.main([str(touched), "--generations", "0"]) == 2
