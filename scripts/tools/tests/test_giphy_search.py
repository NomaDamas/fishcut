"""giphy_search: keys, results, source receipts and real local BT.709 pick encodes."""

import datetime
import importlib.util
import json
import pathlib
import shutil
import subprocess
import sys

import pytest
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "giphy_search", SCRIPTS / "giphy_search.py"
)
gs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gs)

NEEDS_FFMPEG = pytest.mark.skipif(
    not os.path.exists(FFMPEG) or not os.path.exists(FFPROBE),
    reason="the pinned ffmpeg and ffprobe (./fishcut ffmpeg build)",
)
BLUE, ORANGE = (0, 0, 255), (255, 128, 0)
WEIGHTS = {"bt709": (0.2126, 0.0722), "smpte170m": (0.299, 0.114)}


def test_environment_wins(monkeypatch, tmp_path):
    (tmp_path / ".env").write_text("GIPHY_API_KEY=from-file\n")
    monkeypatch.setenv("GIPHY_API_KEY", "from-env")
    assert gs.load_api_key(tmp_path / ".env") == "from-env"


# 77462d878: a portable checkout supplies a GIPHY setting without any personal tools; the environment takes priority.
@pytest.mark.parametrize("depth", range(4))
@pytest.mark.parametrize("override", [True, False])
def test_giphy_setting_follows_relocated_checkout(tmp_path, monkeypatch, depth, override):
    checkout = tmp_path.joinpath(*[f"project {i}" for i in range(depth)])
    checkout.mkdir(parents=True, exist_ok=True)
    dotenv = checkout / ".env"
    dotenv.write_text("GIPHY_API_KEY=local-test-value\n")
    monkeypatch.setenv("GIPHY_API_KEY", "environment-test-value" if override else "")
    assert gs.load_api_key(dotenv) == ("environment-test-value" if override else "local-test-value")


def test_dotenv_fallback_and_missing(monkeypatch, tmp_path):
    monkeypatch.delenv("GIPHY_API_KEY", raising=False)
    env = tmp_path / ".env"
    env.write_text('# comment\nTYPECAST_API_KEY=x\nexport GIPHY_API_KEY="abc"\n')
    assert gs.load_api_key(env) == "abc"
    env.write_text("GIPHY_API_KEY=\n")
    with pytest.raises(RuntimeError, match=r"GIPHY_API_KEY=<value> to \.env at the repo root\."):
        gs.load_api_key(env)


# 9c0b4a091: duration probing must be noninteractive for every candidate filename and reported duration.
@pytest.mark.parametrize("stem", ["clip", "테스트 이름", "take.01"])
@pytest.mark.parametrize("seconds", [0, 0.125, 3.75, 123.5])
def test_duration_probe_closes_stdin_for_every_candidate(monkeypatch, tmp_path, stem, seconds):
    file = tmp_path / f"{stem}.mp4"
    def probe(args, **options):
        assert args[-1] == str(file)
        assert options["stdin"] == subprocess.DEVNULL
        return subprocess.CompletedProcess(args, 0, str(seconds), "")
    monkeypatch.setattr(gs.subprocess, "run", probe)
    assert gs.duration(file) == seconds


def test_hits_from_response():
    data = {
        "data": [
            {
                "id": "a1",
                "title": "Shocked Cat GIF by Animation Lab",
                "username": "studio",
                "url": "https://giphy.com/gifs/a1",
                "rating": "g",
                "images": {
                    "original": {"mp4": "https://m/a1.mp4"},
                    "fixed_height": {"mp4": "https://m/a1_h.mp4"},
                },
            },
            {"id": "b2", "images": {"original": {"mp4": "https://m/b2.mp4"}}},
            {"id": "c3", "images": {"original": {}}},
        ]
    }
    hits = gs.hits_from_response("Shocked  cartoon!", data)
    assert [h["label"] for h in hits] == ["shocked_cartoon_0", "shocked_cartoon_1"]
    assert hits[0]["preview_mp4"] == "https://m/a1_h.mp4"
    assert (
        hits[1]["preview_mp4"] == "https://m/b2.mp4"
    )  # no small rendition: preview the original
    assert hits[0]["search"] == "Shocked  cartoon!" and hits[0]["username"] == "studio"


@pytest.mark.parametrize(
    ("seconds", "loop_sec", "loops"), [(8, 1.333, 6), (8, 8, 0), (8, 10, 0), (8, 0, 0)]
)
def test_loop_count(seconds, loop_sec, loops):
    assert gs.loop_count(seconds, loop_sec) == loops


def test_upsert_source_replaces_same_key(tmp_path):
    path = tmp_path / "source.json"
    path.write_text(
        json.dumps([{"key": "shock", "id": "old"}, {"key": "like", "id": "keep"}])
    )
    rows = gs.upsert_source(path, {"key": "shock", "id": "new"})
    assert [(r["key"], r["id"]) for r in rows] == [("like", "keep"), ("shock", "new")]
    assert json.loads(path.read_text()) == rows


def test_fit_filter_blur_and_color():
    blur = gs.fit_filter(1080, 900, "blur")
    assert "force_original_aspect_ratio=increase" in blur
    assert "format=gbrp,crop=1080:900,boxblur=40:4" in blur
    assert "overlay=(W-w)/2:(H-h)/2:format=rgb" in blur and "pad=" not in blur
    for size, radius in ((32, 15), (80, 39), (82, 40)):
        assert f"boxblur={radius}:4" in gs.fit_filter(size, size, "blur")
    color = gs.fit_filter(1080, 900, "white")
    assert "pad=1080:900:(ow-iw)/2:(oh-ih)/2:color=white" in color
    for graph in (blur, color):
        assert graph.count("format=yuv420p") == 1
        assert graph.endswith(gs.TO_YUV)
    assert gs.fill_label("blur") == "같은 움짤을 흐리게 깐 여백"
    assert gs.fill_label("black") == "black 여백"


@pytest.mark.parametrize(
    ("options", "background"),
    [([], "blur"), (["--bg", "white"], "white"), (["--bg", "#193366"], "#193366")],
)
def test_pick_cli_forwards_default_blur_and_explicit_color(monkeypatch, tmp_path, options, background):
    hits, dest = tmp_path / "hits.json", tmp_path / "picked"
    calls = []
    monkeypatch.setattr(gs, "pick", lambda *args: calls.append(args))
    monkeypatch.setattr(
        sys, "argv", ["giphy_search.py", "pick", str(hits), "local_0", str(dest), "--key", "shock", *options]
    )

    gs.main()

    assert calls == [(hits, "local_0", dest, "shock", "1080x900", 8.0, background)]


def fake_programs(tmp_path):
    """Two executable stand-ins: the check only asks for executable files at a path, it never runs them."""
    ffmpeg, ffprobe = tmp_path / "ffmpeg", tmp_path / "ffprobe"
    for program in (ffmpeg, ffprobe):
        program.write_text("#!/bin/sh\n")
        program.chmod(0o755)
    return str(ffmpeg), str(ffprobe)


# The guidance names env.sh by absolute path, so it works from any folder. Derived here from the test file's own
# location, not from the tool's ROOT, so a wrong ROOT would show.
ENV_SH = SCRIPTS.parents[1] / "scripts" / "ffmpeg" / "env.sh"
SOURCE = f"`. {ENV_SH}`"
RESET_AND_SOURCE = f"`unset FISHCUT_FFMPEG FISHCUT_FFPROBE; . {ENV_SH}`"


# 407f296cd, cfb4d9782: tool availability and recovery guidance hold independently for both program paths.
@pytest.mark.parametrize("encoder", ["ready", "unset", "missing", "bare"])
@pytest.mark.parametrize("probe", ["ready", "unset", "missing", "bare"])
def test_pinned_program_pair_and_recovery_guidance(monkeypatch, tmp_path, encoder, probe):
    ready = tmp_path / "executable with spaces"
    ready.touch(mode=0o700)
    for var, state in (("FFMPEG", encoder), ("FFPROBE", probe)):
        options = {"ready": str(ready), "unset": f"FISHCUT_{var} is not set",
                   "missing": str(tmp_path / "missing program"), "bare": var.lower()}
        monkeypatch.setattr(gs, var, options[state])
    if encoder == probe == "ready":
        gs.require_pinned_ffmpeg()
        return
    with pytest.raises(RuntimeError) as failure:
        gs.require_pinned_ffmpeg()
    diagnostic, _, recovery = str(failure.value).partition("; run ")
    assert ("FISHCUT_FFMPEG" in diagnostic) == (encoder != "ready")
    assert ("FISHCUT_FFPROBE" in diagnostic) == (probe != "ready")
    assert bool(recovery)
    assert ("unset FISHCUT_FFMPEG FISHCUT_FFPROBE" in recovery) == ("unset" not in (encoder, probe))


def test_guidance_names_an_existing_env_sh_by_absolute_path():
    assert ENV_SH.is_absolute() and ENV_SH.is_file()
    assert pathlib.Path(gs.ENV_SH) == ENV_SH


def test_pinned_ffmpeg_accepts_executable_paths(monkeypatch, tmp_path):
    ffmpeg, ffprobe = fake_programs(tmp_path)
    monkeypatch.setattr(gs, "FFMPEG", ffmpeg)
    monkeypatch.setattr(gs, "FFPROBE", ffprobe)
    assert gs.pinned_ffmpeg_problem() == ""
    gs.require_pinned_ffmpeg()


def test_pinned_ffmpeg_names_each_unset_variable(monkeypatch, tmp_path):
    ffmpeg, ffprobe = fake_programs(tmp_path)
    monkeypatch.setattr(gs, "FFMPEG", "FISHCUT_FFMPEG is not set")
    monkeypatch.setattr(gs, "FFPROBE", "FISHCUT_FFPROBE is not set")
    both = gs.pinned_ffmpeg_problem()
    assert "FISHCUT_FFMPEG is not set; FISHCUT_FFPROBE is not set;" in both
    # Unset variables: env.sh sets them, so plain sourcing is the whole guidance.
    assert SOURCE in both and "unset" not in both and "`./fishcut ffmpeg build`" in both
    assert "\n" not in both
    monkeypatch.setattr(gs, "FFMPEG", ffmpeg)
    only_probe = gs.pinned_ffmpeg_problem()
    assert only_probe.startswith("FISHCUT_FFPROBE is not set;") and "FISHCUT_FFMPEG" not in only_probe
    assert SOURCE in only_probe and "unset" not in only_probe
    monkeypatch.setattr(gs, "FFMPEG", "FISHCUT_FFMPEG is not set")
    monkeypatch.setattr(gs, "FFPROBE", ffprobe)
    assert gs.pinned_ffmpeg_problem().startswith("FISHCUT_FFMPEG is not set;")


@pytest.mark.parametrize("kind", ["missing", "directory", "not-executable", "bare-name"])
def test_pinned_ffmpeg_rejects_values_that_are_not_executable_paths(monkeypatch, tmp_path, kind):
    ffmpeg, ffprobe = fake_programs(tmp_path)
    bad = {
        "missing": str(tmp_path / "nowhere" / "ffmpeg"),
        "directory": str(tmp_path),
        "not-executable": str(tmp_path / "plain"),
        "bare-name": "ffmpeg",  # run as-is it would be found on PATH, which the pinned build never is
    }[kind]
    (tmp_path / "plain").write_text("data")
    monkeypatch.setattr(gs, "FFMPEG", bad)
    monkeypatch.setattr(gs, "FFPROBE", ffprobe)
    problem = gs.pinned_ffmpeg_problem()
    assert problem.startswith(f"FISHCUT_FFMPEG is not the path of an executable file ({bad});")
    assert "FISHCUT_FFPROBE" not in problem.split(";")[0]
    # Both variables are set, so env.sh would do nothing: the guidance unsets them first.
    assert RESET_AND_SOURCE in problem and "`./fishcut ffmpeg build`" in problem
    assert "\n" not in problem
    with pytest.raises(RuntimeError, match="FISHCUT_FFMPEG is not the path"):
        gs.require_pinned_ffmpeg()


def test_guidance_for_one_unset_and_one_wrong_is_plain_sourcing(monkeypatch, tmp_path):
    """env.sh sets both variables when either is empty, so no unset is needed; both orders."""
    ffmpeg, ffprobe = fake_programs(tmp_path)
    for name, value in (("FFMPEG", "ffmpeg"), ("FFPROBE", "ffprobe")):
        monkeypatch.setattr(gs, "FFMPEG", ffmpeg)
        monkeypatch.setattr(gs, "FFPROBE", ffprobe)
        monkeypatch.setattr(gs, name, f"FISHCUT_{name} is not set")
        other = "FFPROBE" if name == "FFMPEG" else "FFMPEG"
        monkeypatch.setattr(gs, other, value)  # a bare name: wrong, but set
        problem = gs.pinned_ffmpeg_problem()
        assert f"FISHCUT_{name} is not set;" in problem
        assert f"FISHCUT_{other} is not the path of an executable file ({value});" in problem
        assert SOURCE in problem and "unset" not in problem


def test_guidance_quotes_a_path_with_spaces(monkeypatch, tmp_path):
    spaced = tmp_path / "a checkout" / "scripts" / "ffmpeg" / "env.sh"
    monkeypatch.setattr(gs, "ENV_SH", spaced)
    assert f"`. '{spaced}'`" in gs.ffmpeg_hint(reset=False)
    assert f"`unset FISHCUT_FFMPEG FISHCUT_FFPROBE; . '{spaced}'`" in gs.ffmpeg_hint(reset=True)


def test_search_and_pick_stop_before_network_or_files(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(gs, "FFMPEG", "FISHCUT_FFMPEG is not set")
    monkeypatch.setattr(gs, "FFPROBE", "FISHCUT_FFPROBE is not set")

    def forbidden(*args, **kwargs):
        raise AssertionError("reached the key, the network or the disk")

    for name in ("load_api_key", "fetch_json", "download"):
        monkeypatch.setattr(gs, name, forbidden)
    out_dir, dest, hits = tmp_path / "out", tmp_path / "picked", tmp_path / "hits.json"
    for argv in (
        ["search", str(out_dir), "shocked cartoon"],
        ["pick", str(hits), "local_0", str(dest), "--key", "shock"],
    ):
        monkeypatch.setattr(sys, "argv", ["giphy_search.py", *argv])
        with pytest.raises(SystemExit) as stop:
            gs.main()
        message = str(stop.value.code)
        assert message.startswith("FISHCUT_FFMPEG is not set; FISHCUT_FFPROBE is not set;")
        assert "\n" not in message
    assert list(tmp_path.iterdir()) == []  # no out_dir, prev/, hits.json or picked folder
    assert capsys.readouterr().out == ""


def test_search_cli_without_pinned_ffmpeg_exits_non_zero_not_zero_hits(tmp_path):
    env = {k: v for k, v in os.environ.items() if k not in ("FISHCUT_FFMPEG", "FISHCUT_FFPROBE")}
    out_dir = tmp_path / "out"
    run = subprocess.run(
        [sys.executable, str(SCRIPTS / "giphy_search.py"), "search", str(out_dir), "shocked cartoon"],
        capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL,
    )
    assert run.returncode == 1
    assert run.stdout == ""
    assert "hits" not in run.stderr and "skip" not in run.stderr
    assert run.stderr.startswith("FISHCUT_FFMPEG is not set; FISHCUT_FFPROBE is not set;")
    assert len(run.stderr.splitlines()) == 1
    assert not out_dir.exists()
    assert SOURCE in run.stderr and "unset" not in run.stderr


def test_search_cli_with_wrong_pinned_ffmpeg_says_to_unset_before_sourcing(tmp_path):
    env = {**os.environ, "FISHCUT_FFMPEG": "ffmpeg", "FISHCUT_FFPROBE": "ffprobe"}  # set, so env.sh would do nothing
    out_dir = tmp_path / "out"
    run = subprocess.run(
        [sys.executable, str(SCRIPTS / "giphy_search.py"), "search", str(out_dir), "shocked cartoon"],
        capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL, cwd=tmp_path,
    )
    assert run.returncode == 1
    assert run.stdout == ""
    assert run.stderr.startswith("FISHCUT_FFMPEG is not the path of an executable file (ffmpeg); ")
    assert RESET_AND_SOURCE in run.stderr  # absolute: this ran from a folder that is not the repo root
    assert len(run.stderr.splitlines()) == 1
    assert not out_dir.exists()


def yuv(rgb, matrix="bt709", full=False):
    """Independent BT.709 limited-range matrix oracle."""
    kr, kb = WEIGHTS[matrix]
    r, g, b = (c / 255 for c in rgb)
    y = kr * r + (1 - kr - kb) * g + kb * b
    offset, luma, chroma = (0, 255, 255) if full else (16, 219, 224)
    return (
        offset + luma * y,
        128 + chroma * (b - y) / (2 - 2 * kb),
        128 + chroma * (r - y) / (2 - 2 * kr),
    )


def rgb_from_yuv(samples, matrix, full):
    # Account for the source's 8-bit quantization before testing the new conversion.
    kr, kb = WEIGHTS[matrix]
    offset, luma, chroma = (0, 255, 255) if full else (16, 219, 224)
    y = (samples[0] - offset) / luma
    r = y + (samples[2] - 128) * (2 - 2 * kr) / chroma
    b = y + (samples[1] - 128) * (2 - 2 * kb) / chroma
    g = (y - kr * r - kb * b) / (1 - kr - kb)
    return tuple(max(0, min(255, c * 255)) for c in (r, g, b))


def probe(video):
    result = subprocess.run(
        [FFPROBE, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(video)],
        check=True, capture_output=True, text=True,
    )
    return json.loads(result.stdout)


def stored_frames(video):
    # Pick writes yuv420p already: reading the same pixel format does not convert its colors.
    return subprocess.run(
        [FFMPEG, "-nostdin", "-v", "error", "-i", str(video), "-map", "0:v:0",
         "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"],
        check=True, capture_output=True,
    ).stdout


def pixel(raw, w, h, frame, x, y):
    start = frame * w * h * 3 // 2
    chroma = (y // 2) * (w // 2) + x // 2
    return (
        raw[start + y * w + x],
        raw[start + w * h + chroma],
        raw[start + w * h * 5 // 4 + chroma],
    )


def local_source(tmp_path, matrix, full=False, tagged=True):
    """A lossless 12-frame MP4, blue then orange, with audio that pick must remove."""
    w, h = 64, 32
    frames, expected, samples = [], [], []
    for color in (BLUE, ORANGE):
        if matrix is None:
            frame = bytes(color) * (w * h)
            expected.append(yuv(color))
        else:
            values = tuple(max(0, min(255, round(v))) for v in yuv(color, matrix, full))
            samples.append(values)
            frame = b"".join(bytes([v]) * n for v, n in zip(values, (w * h, w * h // 4, w * h // 4)))
            expected.append(yuv(rgb_from_yuv(values, matrix, full)))
        frames.append(frame * 6)
    tags = []
    if matrix is not None and tagged:
        # Isolate matrix/range handling: both sources have the same RGB primaries/TRC.
        tags = ["-colorspace", matrix, "-color_primaries", "bt709", "-color_trc", "bt709",
                "-color_range", "pc" if full else "tv"]
    source = tmp_path / "local.mp4"
    subprocess.run(
        [FFMPEG, "-nostdin", "-v", "error", "-y", "-f", "rawvideo",
         "-pixel_format", "rgb24" if matrix is None else "yuv420p",
         "-video_size", f"{w}x{h}", "-framerate", "30", *tags, "-i", "pipe:0",
         "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "0.4",
         "-c:v", "libx264rgb" if matrix is None else "libx264", "-qp", "0",
         "-preset", "ultrafast", "-c:a", "aac", *tags, str(source)],
        input=b"".join(frames), check=True, capture_output=True,
    )
    streams = probe(source)["streams"]
    video = next(s for s in streams if s["codec_type"] == "video")
    assert any(s["codec_type"] == "audio" for s in streams)
    if matrix is None:
        assert video["pix_fmt"] == "gbrp"
    else:
        if tagged:
            assert video["color_space"] == matrix
            assert video["color_range"] == ("pc" if full else "tv")
        else:
            assert video.get("color_space", "unknown") == "unknown"
        # Decode full-range YUV in its own pixel format too, without a range conversion.
        raw = subprocess.run(
            [FFMPEG, "-nostdin", "-v", "error", "-i", str(source), "-map", "0:v:0",
             "-f", "rawvideo", "-pix_fmt", video["pix_fmt"], "pipe:1"],
            check=True, capture_output=True,
        ).stdout
        assert len(raw) == 12 * w * h * 3 // 2
        assert pixel(raw, w, h, 2, 32, 16) == samples[0]
        assert pixel(raw, w, h, 8, 32, 16) == samples[1]
    return source, expected


def mock_download(monkeypatch, tmp_path, source):
    hit = {
        "label": "local_0", "id": "local-id", "title": "Local colors",
        "username": "test-author", "url": "https://example.invalid/local",
        "rating": "g", "search": "local colors",
        "original_mp4": "https://example.invalid/local.mp4",
    }
    hits = tmp_path / "hits.json"
    hits.write_text(json.dumps([hit]), encoding="utf-8")
    requests = []

    def download(url, out):
        requests.append(url)
        shutil.copyfile(source, out)

    monkeypatch.setattr(gs, "download", download)
    return hits, hit, requests


@NEEDS_FFMPEG
@pytest.mark.parametrize(
    ("matrix", "full", "tagged", "bg"),
    [
        pytest.param(None, False, False, BLUE, id="rgb-blue-pad"),
        pytest.param(None, False, False, ORANGE, id="rgb-orange-pad"),
        pytest.param("smpte170m", False, True, ORANGE, id="bt601-limited"),
        pytest.param("smpte170m", True, True, ORANGE, id="bt601-full"),
        pytest.param("bt709", False, True, ORANGE, id="bt709-limited"),
        pytest.param("bt709", True, True, ORANGE, id="bt709-full"),
        pytest.param("smpte170m", False, False, ORANGE, id="untagged-bt601-convention"),
    ],
)
def test_pick_preserves_source_and_rgb_pad_in_bt709(monkeypatch, tmp_path, matrix, full, tagged, bg):
    source, expected = local_source(tmp_path, matrix, full, tagged)
    hits, hit, requests = mock_download(monkeypatch, tmp_path, source)
    dest = tmp_path / "picked"
    dest.mkdir()
    keep = {"key": "other", "id": "keep", "note": "leave this source untouched"}
    receipt = dest / "source.json"
    receipt.write_text(json.dumps([{"key": "shock", "id": "old"}, keep]), encoding="utf-8")
    background = "#" + "".join(f"{c:02x}" for c in bg)
    today = datetime.date.today()

    out = gs.pick(hits, hit["label"], dest, "shock", "128x128", 1.0, background)

    assert out == dest / "gif_shock.mp4"
    assert requests == [hit["original_mp4"]]
    assert (dest / "shock_raw.mp4").read_bytes() == source.read_bytes()
    info = probe(out)
    assert len(info["streams"]) == 1  # No source audio survives.
    video = info["streams"][0]
    assert (video["codec_name"], video["pix_fmt"]) == ("h264", "yuv420p")
    assert (video["width"], video["height"], video["avg_frame_rate"]) == (128, 128, "30/1")
    assert [video.get(k) for k in ("color_space", "color_primaries", "color_transfer", "color_range")] == [
        "bt709", "bt709", "bt709", "tv",
    ]
    assert float(info["format"]["duration"]) == pytest.approx(1.0, abs=1 / 30)
    raw = stored_frames(out)
    assert len(raw) == 30 * 128 * 128 * 3 // 2
    for frame in (2, 8, 14, 20, 26):  # Both colors, including the second and third plays.
        want_core = expected[(frame % 12) // 6]
        for x, y, want in ((64, 64, want_core), (64, 8, yuv(bg)), (64, 120, yuv(bg))):
            got = pixel(raw, 128, 128, frame, x, y)
            assert all(abs(a - b) <= 1 for a, b in zip(got, want)), (frame, x, y, got, want)

    # Walk top-level atoms in this small MP4: faststart puts moov before the media.
    data, atoms, offset = out.read_bytes(), [], 0
    while offset < len(data):
        size = int.from_bytes(data[offset:offset + 4], "big")
        assert 8 <= size <= len(data) - offset
        atoms.append(data[offset + 4:offset + 8])
        offset += size
    assert atoms.index(b"moov") < atoms.index(b"mdat")
    rows = json.loads(receipt.read_text(encoding="utf-8"))
    assert rows[0] == keep
    assert len(rows) == 2
    assert today <= datetime.date.fromisoformat(rows[1]["downloaded"]) <= datetime.date.today()
    assert rows[1] == {
        "key": "shock",
        **{k: hit[k] for k in ("id", "title", "username", "url", "rating", "search")},
        "loop_sec": 0.4,
        "downloaded": rows[1]["downloaded"],
        "edit": f"-stream_loop 2, fps=30, 128x128에 맞춰 {background} 여백, 소리 없음, 1초",
    }


@NEEDS_FFMPEG
@pytest.mark.parametrize("size", [32, 80, 82, 128])
@pytest.mark.parametrize(
    ("matrix", "full", "tagged"),
    [
        pytest.param(None, False, False, id="rgb"),
        pytest.param("smpte170m", False, True, id="bt601-limited"),
        pytest.param("smpte170m", True, True, id="bt601-full"),
        pytest.param("bt709", False, True, id="bt709-limited"),
        pytest.param("bt709", True, True, id="bt709-full"),
        pytest.param("smpte170m", False, False, id="untagged-bt601-convention"),
    ],
)
def test_pick_blur_preserves_source_colors_in_foreground_and_background(
    monkeypatch, tmp_path, matrix, full, tagged, size
):
    source, expected = local_source(tmp_path, matrix, full, tagged)
    original = source.read_bytes()
    hits, hit, requests = mock_download(monkeypatch, tmp_path, source)
    dest = tmp_path / "picked"
    dest.mkdir()
    keep = {"key": "other", "id": "keep"}
    receipt = dest / "source.json"
    receipt.write_text(json.dumps([{"key": "shock", "id": "old"}, keep]), encoding="utf-8")
    today = datetime.date.today()

    out = gs.pick(hits, hit["label"], dest, "shock", f"{size}x{size}", 1.0, "blur")

    assert out == dest / "gif_shock.mp4"
    assert requests == [hit["original_mp4"]]
    assert source.read_bytes() == original == (dest / "shock_raw.mp4").read_bytes()
    info = probe(out)
    assert len(info["streams"]) == 1
    video = info["streams"][0]
    assert (video["codec_type"], video["codec_name"], video["pix_fmt"]) == ("video", "h264", "yuv420p")
    assert (video["width"], video["height"], video["avg_frame_rate"]) == (size, size, "30/1")
    assert [video.get(k) for k in ("color_space", "color_primaries", "color_transfer", "color_range")] == [
        "bt709", "bt709", "bt709", "tv",
    ]
    assert float(info["format"]["duration"]) == pytest.approx(1.0, abs=1 / 30)
    raw = stored_frames(out)
    assert len(raw) == 30 * size * size * 3 // 2
    for frame in range(30):
        # All three plays and every color-change boundary must stay in sync.
        want = expected[(frame % 12) // 6]
        for x, y in ((size // 2, size // 2), (size // 2, 2), (size // 2, size - 4)):
            got = pixel(raw, size, size, frame, x, y)
            assert all(abs(a - b) <= 1 for a, b in zip(got, want)), (frame, x, y, got, want)

    data, atoms, offset = out.read_bytes(), [], 0
    while offset < len(data):
        atom_size = int.from_bytes(data[offset:offset + 4], "big")
        assert 8 <= atom_size <= len(data) - offset
        atoms.append(data[offset + 4:offset + 8])
        offset += atom_size
    assert atoms.index(b"moov") < atoms.index(b"mdat")
    rows = json.loads(receipt.read_text(encoding="utf-8"))
    assert len(rows) == 2 and rows[0] == keep
    assert today <= datetime.date.fromisoformat(rows[1]["downloaded"]) <= datetime.date.today()
    assert rows[1] == {
        "key": "shock",
        **{k: hit[k] for k in ("id", "title", "username", "url", "rating", "search")},
        "loop_sec": 0.4,
        "downloaded": rows[1]["downloaded"],
        "edit": f"-stream_loop 2, fps=30, {size}x{size}에 맞춰 같은 움짤을 흐리게 깐 여백, 소리 없음, 1초",
    }


@NEEDS_FFMPEG
@pytest.mark.parametrize("portrait", [False, True], ids=["landscape", "portrait"])
def test_pick_blur_centers_contain_over_blurred_cover(monkeypatch, tmp_path, portrait):
    # An off-center edge distinguishes a cover crop from a stretched backdrop.
    # In the square output the sharp foreground edge is at 192, the cover edge
    # at 128, and the contained foreground occupies the centered [128, 384) band.
    w, h = (256, 512) if portrait else (512, 256)
    frames = []
    for phase in (0, 1):
        frame = bytearray()
        for y in range(h):
            for x in range(w):
                value = 255 * (((y if portrait else x) >= 192) ^ phase)
                frame.extend((value, value, value))
        frames.append(bytes(frame) * 6)
    source = tmp_path / "edge.mp4"
    subprocess.run(
        [FFMPEG, "-nostdin", "-v", "error", "-y", "-f", "rawvideo",
         "-pixel_format", "rgb24", "-video_size", f"{w}x{h}", "-framerate", "30",
         "-i", "pipe:0", "-c:v", "libx264rgb", "-qp", "0", "-preset", "ultrafast", str(source)],
        input=b"".join(frames), check=True, capture_output=True,
    )
    original = source.read_bytes()
    # Check the generated fixture itself without a color transform or gs filters.
    decoded = subprocess.run(
        [FFMPEG, "-nostdin", "-v", "error", "-i", str(source),
         "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
        check=True, capture_output=True,
    ).stdout
    assert decoded == b"".join(frames)
    hits, hit, requests = mock_download(monkeypatch, tmp_path, source)
    dest = tmp_path / "picked"

    out = gs.pick(hits, hit["label"], dest, "edge", "512x512", 1.0, "blur")

    assert requests == [hit["original_mp4"]]
    assert source.read_bytes() == original == (dest / "edge_raw.mp4").read_bytes()
    raw = stored_frames(out)
    assert len(raw) == 30 * 512 * 512 * 3 // 2
    for frame in (2, 8, 14, 20, 26):
        phase = (frame % 12) // 6

        def sample(along, across):
            x, y = (across, along) if portrait else (along, across)
            return pixel(raw, 512, 512, frame, x, y)

        # Both edges of the contained band retain the original sharp edge,
        # with no stretching, cropping, blur or off-center overlay in front.
        for across in (132, 256, 380):
            for along in (160, 224):
                value = 255 * ((along >= 192) ^ phase)
                want, got = yuv((value, value, value)), sample(along, across)
                assert all(abs(a - b) <= 1 for a, b in zip(got, want)), (frame, along, across, got, want)

        # The same spatially blurred edge must appear in both empty bands and
        # invert with the foreground, not be a frozen frame or a solid fill.
        # Normalize its contrast so the same geometric assertions cover both phases.
        dark, light = yuv((0, 0, 0))[0], yuv((255, 255, 255))[0]
        for across in (16, 124, 388, 496):
            values = [(sample(along, across)[0] - dark) / (light - dark) for along in (96, 128, 160, 192)]
            if phase:
                values = [1 - value for value in values]
            assert 0 < values[0] < values[1] < values[2] < values[3] < 1, (frame, across, values)
            # A cover crop places the midpoint at 128; a stretched/contained
            # background puts it at 192, and an unblurred cover has a hard edge.
            assert values[0] < 0.5 < values[2]
            assert values[3] > 0.75


@NEEDS_FFMPEG
@pytest.mark.parametrize("existing_receipt", [False, True])
@pytest.mark.parametrize("background", ["white", "blur"])
def test_pick_failed_command_does_not_record_success(monkeypatch, tmp_path, capsys, existing_receipt, background):
    source = tmp_path / "broken.mp4"
    source.write_bytes(b"This is not a playable MP4.")
    hits, hit, requests = mock_download(monkeypatch, tmp_path, source)
    dest = tmp_path / "picked"
    dest.mkdir()
    receipt = dest / "source.json"
    previous = '[{"key": "shock", "id": "previous-success"}]\n'
    if existing_receipt:
        receipt.write_text(previous, encoding="utf-8")

    with pytest.raises(subprocess.CalledProcessError) as error:
        gs.pick(hits, hit["label"], dest, "shock", "128x128", 1.0, background)

    assert error.value.cmd[0] == gs.FFMPEG and error.value.returncode != 0
    assert requests == [hit["original_mp4"]]
    if existing_receipt:
        assert receipt.read_text(encoding="utf-8") == previous
    else:
        assert not receipt.exists()
    assert "source:" not in capsys.readouterr().out
