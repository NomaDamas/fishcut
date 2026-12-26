"""Real audio regressions for the shared music preparation entry point."""

import array
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import shutil
import subprocess
import wave
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

ROOT = Path(__file__).resolve().parents[7]
FITTER = ROOT / "packages/core/providers/visual/hyperframes/python/fit_music.py"
spec = importlib.util.spec_from_file_location("music_fitter_under_test", FITTER)
fitter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fitter)
TOOLS = pytest.mark.skipif(not shutil.which("uv") or not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
                          reason="local uv/FFmpeg tools required")


@pytest.fixture(scope="module")
def track(tmp_path_factory):
    folder = tmp_path_factory.mktemp("music-source")
    path = folder / "bed.wav"
    rate = 22050
    # Four repeating chords and a kick every half second, followed by a four-second silent tail.
    samples = array.array("h")
    for i in range(20 * rate):
        t = i / rate
        if t >= 16:
            value = 0.0
        else:
            root = (220.0, 261.63, 293.66, 196.0)[int(t) % 4]
            chord = sum(math.sin(2 * math.pi * root * ratio * t) for ratio in (1, 1.25, 1.5)) / 3
            kick = math.sin(2 * math.pi * 65 * t) * math.exp(-(t % 0.5) / 0.035)
            value = 0.18 * chord + 0.5 * kick
        samples.append(round(value * 32767))
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(samples.tobytes())
    return path


def fit(source, out, duration, *extra):
    out.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(["uv", "run", "-q", "--script", str(FITTER), "--source", str(source),
                             "--duration", str(duration), "--output", str(out / "bed.wav"),
                             "--report", str(out / "report.json"), "--bpm", "120", *extra],
                            capture_output=True, text=True)
    return result


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


@TOOLS
def test_short_music_preserves_ending_and_is_repeatable(track, tmp_path):
    original = digest(track)
    first = fit(track, tmp_path / "one", 24)
    assert first.returncode == 0, first.stderr
    report = json.loads((tmp_path / "one/report.json").read_text())
    assert report["mode"] == "phrase-loop" and report["music_end"] <= 16.02
    assert report["repeat_count"] >= 1 and report["match"] >= 0.8
    assert all(not any(a <= t <= b for a, b in report["protected_ranges"]) for t in report["seams"])
    assert abs(report["tempo"] - 1) <= 0.03
    duration = float(subprocess.check_output([FFPROBE, "-v", "error", "-show_entries",
                     "format=duration", "-of", "csv=p=0", report["path"]], text=True))
    assert abs(duration - 24) <= 1 / 48000
    raw = subprocess.check_output([FFMPEG, "-v", "error", "-i", report["path"],
                                   "-ss", "23.5", "-f", "s16le", "-"])
    tail = array.array("h", raw)
    assert math.sqrt(sum(v * v for v in tail) / len(tail)) > 100
    second = fit(track, tmp_path / "two", 24)
    assert second.returncode == 0, second.stderr
    assert digest(tmp_path / "one/bed.wav") == digest(tmp_path / "two/bed.wav")
    assert digest(track) == original


@TOOLS
def test_long_enough_music_is_not_reencoded(track, tmp_path):
    before = digest(track)
    result = fit(track, tmp_path, 8)
    assert result.returncode == 0, result.stderr
    report = json.loads((tmp_path / "report.json").read_text())
    assert report["mode"] == "unchanged" and report["path"] == str(track)
    assert not (tmp_path / "bed.wav").exists() and digest(track) == before


@TOOLS
def test_small_shortfall_uses_tempo_without_a_seam(track, tmp_path):
    result = fit(track, tmp_path, 16.3)
    assert result.returncode == 0, result.stderr
    report = json.loads((tmp_path / "report.json").read_text())
    assert report["mode"] == "tempo-fit" and report["repeat_count"] == 0
    assert report["seams"] == [] and 0.97 <= report["tempo"] < 1


@TOOLS
def test_short_internal_phrase_can_repeat_enough_times(track, tmp_path):
    result = fit(track, tmp_path, 60)
    assert result.returncode == 0, result.stderr
    report = json.loads((tmp_path / "report.json").read_text())
    assert report["repeat_count"] >= 6 and report["duration"] == 60


@TOOLS
def test_output_cannot_replace_narration(track, tmp_path):
    narration = tmp_path / "bed.wav"
    shutil.copyfile(track, narration)
    before = digest(narration)
    result = fit(track, tmp_path, 24, "--narration", str(narration))
    assert result.returncode == 2 and "must not overwrite" in result.stderr
    assert digest(narration) == before


# 6c7d2a2e2: clearing the current music receipt is idempotent and preserves every content-keyed receipt.
@pytest.mark.parametrize("count", range(6))
def test_clearing_current_music_receipt_preserves_history(tmp_path, count):
    history = tmp_path / "music-fit"
    history.mkdir()
    expected = {}
    for i in range(count):
        archived = history / f"request-{i}.json"
        expected[archived] = json.dumps({"duration": i + 2}).encode()
        archived.write_bytes(expected[archived])
    current = tmp_path / "music-fit.json"
    current.write_text('{"duration": 7}')
    for _ in range(2):
        fitter.clear_music_report(tmp_path)
        assert not current.exists()
        assert {p: p.read_bytes() for p in history.iterdir()} == expected


@TOOLS
def test_report_failure_keeps_the_previous_output(track, tmp_path):
    output = tmp_path / "bed.wav"
    output.write_bytes(b"previous reviewed audio")
    (tmp_path / "report.json").mkdir()
    result = fit(track, tmp_path, 16.3)
    assert result.returncode == 2 and output.read_bytes() == b"previous reviewed audio"


@TOOLS
def test_multiple_streams_analyse_the_stream_that_will_be_rendered(track, tmp_path):
    source = tmp_path / "two.mka"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono",
                    "-f", "lavfi", "-i", "sine=f=440:r=22050", "-map", "0:a", "-map", "1:a",
                    "-c:a", "flac", "-disposition:a:0", "0", "-disposition:a:1", "default",
                    "-t", "1", str(source)], check=True)
    result = fit(source, tmp_path / "out", 1.03)
    assert result.returncode == 2 and "music is silent" in result.stderr


@TOOLS
def test_concurrent_requests_do_not_read_each_others_report(track, tmp_path, monkeypatch):
    other = tmp_path / "other.wav"
    shutil.copyfile(track, other)
    a_done, b_done = Event(), Event()
    real_run = subprocess.run

    def interleave(command, **kwargs):
        source = Path(command[command.index("--source") + 1])
        if source == other:
            assert a_done.wait(30)
        result = real_run(command, **kwargs)
        if source == track:
            a_done.set()
            assert b_done.wait(30)
        else:
            b_done.set()
        return result

    monkeypatch.setattr(fitter.subprocess, "run", interleave)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(fitter.prepare_music, track, 8, tmp_path / "work")
        second = pool.submit(fitter.prepare_music, other, 9, tmp_path / "work")
        a, b = first.result(), second.result()
    assert a["source"] == str(track) and a["duration"] == 8
    assert b["source"] == str(other) and b["duration"] == 9
    assert a["request"] != b["request"]


@TOOLS
def test_source_change_before_publish_is_rejected(track, tmp_path, monkeypatch):
    source = tmp_path / "source.wav"
    shutil.copyfile(track, source)
    real_run = subprocess.run

    def change_after_analysis(command, **kwargs):
        result = real_run(command, **kwargs)
        with source.open("ab") as handle:
            handle.write(b"changed after analysis")
        return result

    monkeypatch.setattr(fitter.subprocess, "run", change_after_analysis)
    with pytest.raises(fitter.MusicFitError, match="source music changed"):
        fitter.prepare_music(source, 8, tmp_path / "work")
    assert not (tmp_path / "work/music-fit.json").exists()


@TOOLS
def test_no_valid_seam_fails_without_overwriting_outputs(track, tmp_path):
    old = tmp_path / "bed.wav"
    old.write_bytes(b"keep the earlier candidate")
    result = fit(track, tmp_path, 24, "--protected-ranges", "[[0,24]]")
    assert result.returncode == 2 and "choose another track" in result.stderr
    assert old.read_bytes() == b"keep the earlier candidate"
    assert not (tmp_path / "report.json").exists()


@TOOLS
@pytest.mark.parametrize("duration", ["0", "-1", "nan", "inf"])
def test_bad_duration_stops_before_writing(track, tmp_path, duration):
    result = fit(track, tmp_path, duration)
    assert result.returncode == 2 and "duration must be" in result.stderr
    assert not (tmp_path / "bed.wav").exists()


@TOOLS
def test_silent_track_is_rejected(track, tmp_path):
    silent = tmp_path / "silent.wav"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono",
                    "-t", "2", str(silent)], check=True)
    result = fit(silent, tmp_path / "out", 3)
    assert result.returncode == 2 and "music is silent" in result.stderr


@TOOLS
def test_hyperframes_mixer_reports_the_same_prepared_bed(track, tmp_path):
    build = tmp_path / "build"
    build.mkdir()
    (build / "timeline.json").write_text(json.dumps({"duration": 24, "narration_end": 24,
                                                    "beat": 0.5, "scenes": []}))
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "sine=f=180:d=24:r=48000",
                    str(build / "narration.wav")], check=True)
    before = digest(build / "narration.wav")
    result = subprocess.run(["uv", "run", "-q", "--script", str(ROOT / "packages/core/providers/visual/hyperframes/python/mix_audio.py"),
                             "--project", str(tmp_path), "--music", str(track)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr[-3000:]
    report = json.loads((build / "audio-report.json").read_text())
    assert report["music_fit"]["mode"] == "phrase-loop"
    assert report["music_fit"] == json.loads((build / "music-fit.json").read_text())
    assert digest(build / "narration.wav") == before
    assert (tmp_path / "hf/assets/audio/mix.wav").is_file()
    for mode in ("none", "synth"):
        (build / "music-fit.json").write_text(json.dumps(report["music_fit"]))
        without_file = subprocess.run(["uv", "run", "-q", "--script",
                                       str(ROOT / "packages/core/providers/visual/hyperframes/python/mix_audio.py"),
                                       "--project", str(tmp_path), "--music", mode],
                                      capture_output=True, text=True)
        assert without_file.returncode == 0, without_file.stderr[-3000:]
        assert not (build / "music-fit.json").exists()
        assert json.loads((build / "audio-report.json").read_text())["music_fit"] is None
    assert list((build / "music-fit").glob("*/report.json"))


@TOOLS
def test_hyperframes_mixer_does_not_fade_the_music_out_before_the_end(tmp_path):
    """#2476: the rule is no fade-out at the end of the video. A steady tone longer than the video is mixed with
    no ducking, so its level in the last seconds must equal its level earlier. (The last 0.2 s are left out: the
    mixer's own 80 ms edge before the cut is not what this test is about.)"""
    np = pytest.importorskip("numpy")
    sf = pytest.importorskip("soundfile")
    duration, rate = 12, 48000
    build = tmp_path / "build"
    build.mkdir()
    (build / "timeline.json").write_text(json.dumps({"duration": duration, "narration_end": 8,
                                                    "beat": 0.5, "scenes": []}))
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", f"sine=f=180:d={duration}:r={rate}",
                    "-af", "volume=0.3", str(build / "narration.wav")], check=True)
    music = tmp_path / "steady.wav"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", f"sine=f=220:d=30:r={rate}",
                    "-af", "volume=0.4", str(music)], check=True)
    result = subprocess.run(["uv", "run", "-q", "--script", str(ROOT / "packages/core/providers/visual/hyperframes/python/mix_audio.py"),
                             "--project", str(tmp_path), "--music", str(music), "--duck", "0"],
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr[-3000:]
    bed, sr = sf.read(build / "stems" / "music.wav", dtype="float64")
    assert sr == rate and len(bed) == duration * rate

    def rms(a, b):
        part = bed[int(a * rate):int(b * rate)]
        return float(np.sqrt(np.mean(np.square(part))))

    steady = rms(1.0, 2.0)
    assert steady > 0.01
    # the last 1.5 s are where the old fixed fade-out ran: every 0.25 s step must be at the steady level
    for start in np.arange(duration - 1.5, duration - 0.25, 0.25):
        level = 20 * math.log10(rms(start, start + 0.25) / steady)
        assert abs(level) < 0.5, f"music {level:+.1f} dB at {start:.2f}-{start + 0.25:.2f} s of {duration} s"


@TOOLS
def test_a_long_speech_pause_blocks_seams_in_that_interval(track, tmp_path):
    narration = tmp_path / "voice.wav"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "sine=f=180:d=24:r=48000",
                    "-af", "volume=0:enable='between(t,6,18)'", str(narration)], check=True)
    result = fit(track, tmp_path / "out", 24, "--narration", str(narration))
    assert result.returncode == 2 and "no matching seam" in result.stderr
    assert not (tmp_path / "out/bed.wav").exists()


@TOOLS
def test_silent_voice_placeholder_does_not_block_music_only_video(track, tmp_path):
    narration = tmp_path / "voice.wav"
    subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
                    "-t", "24", str(narration)], check=True)
    result = fit(track, tmp_path / "out", 24, "--narration", str(narration))
    assert result.returncode == 0, result.stderr
    report = json.loads((tmp_path / "out/report.json").read_text())
    assert report["mode"] == "phrase-loop" and [0, 24] not in report["protected_ranges"]
