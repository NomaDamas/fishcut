"""3D cut clips: the mp4 default is unchanged, --alpha keeps a transparent background through VP9, and the manifest maps
each cut to its file. Use FISHCUT_3D_SMOKE=1 (EEVEE) or unity for a real render under the heavy lock."""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

ROOT = Path(__file__).resolve().parents[6]
LIB = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d"
FIXTURE = Path(__file__).parent / "fixtures" / "3d-alpha" / "cuts.json"
UNITY = Path(f"/Applications/Unity/Hub/Editor/{os.environ.get('UNITY_VERSION', '6000.3.26f1')}/Unity.app/Contents/MacOS/Unity")

spec = importlib.util.spec_from_file_location("clips3d", LIB / "clips.py")
clips = importlib.util.module_from_spec(spec)
spec.loader.exec_module(clips)


def has_vp9() -> bool:
    if not os.path.exists(FFMPEG):
        return False
    out = subprocess.run([FFMPEG, "-hide_banner", "-encoders"], check=False, capture_output=True, text=True).stdout
    return "libvpx-vp9" in out


needs_vp9 = pytest.mark.skipif(not has_vp9(), reason="needs ffmpeg with libvpx-vp9")


def alpha_range(clip: Path) -> tuple[float, float]:
    """Smallest and largest alpha over every frame, decoded with libvpx (the native vp9 decoder drops alpha)."""
    out = subprocess.run(
        [FFMPEG, "-hide_banner", "-c:v", "libvpx-vp9", "-i", str(clip), "-vf", "alphaextract,signalstats,metadata=print", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    ).stderr
    lows = [float(line.split("=")[1]) for line in out.splitlines() if "lavfi.signalstats.YMIN=" in line]
    highs = [float(line.split("=")[1]) for line in out.splitlines() if "lavfi.signalstats.YMAX=" in line]
    assert lows and highs, out[-500:]
    return min(lows), max(highs)


def probe(clip: Path) -> dict:
    out = subprocess.run(
        [FFPROBE, "-v", "error", "-show_entries", "stream=codec_name,width,height,avg_frame_rate,color_space,color_primaries,color_transfer,color_range:stream_tags=alpha_mode",
         "-of", "json", str(clip)], capture_output=True, text=True, check=True,
    ).stdout
    return json.loads(out)["streams"][0]


# 327a25021: opaque 3D clips retain BT.709 tags in the encoded file at any supported geometry and frame rate.
@pytest.mark.skipif(not os.path.isfile(FFMPEG) or not os.path.isfile(FFPROBE), reason="requires pinned FFmpeg")
@pytest.mark.parametrize("fps", [24, 30, 60])
@pytest.mark.parametrize("size", [(16, 16), (64, 36), (36, 64)])
def test_opaque_cut_encodes_bt709_independently_of_geometry_and_rate(tmp_path, fps, size):
    from PIL import Image

    frames = tmp_path / "frames"
    frames.mkdir()
    for i, color in enumerate(("indigo", "gold"), start=1):
        Image.new("RGB", size, color).save(frames / f"{i:04}.png")
    out = tmp_path / "cut.mp4"
    clips.encode(frames, out, fps, alpha=False)
    info = probe(out)
    assert (info["width"], info["height"]) == size
    assert info["avg_frame_rate"] == f"{fps}/1"
    assert [info[k] for k in ("color_space", "color_primaries", "color_transfer", "color_range")] == [
        "bt709", "bt709", "bt709", "tv",
    ]


# 0016ab29e: the shared cut ID grammar requires 1..64 ASCII identifier characters, across prefix and length cases.
@pytest.mark.parametrize("first", ["A", "z", "9", "_"])
@pytest.mark.parametrize("length", [1, 2, 31, 63, 64, 65, 70])
def test_cut_id_length_contract_for_generated_identifiers(first, length):
    body = "a-9_Z" * length
    shot = first + body[:length - 1]
    if length <= 64:
        assert clips.check_id(shot) == shot
    else:
        with pytest.raises(ValueError, match="cut-id"):
            clips.check_id(shot)


def test_the_mp4_default_is_the_encode_render_sh_always_ran(tmp_path):
    """existing projects get the same H.264 command as before the alpha option (BT.709 tags, crf 15, slow)."""
    assert clips.encode_args(tmp_path / "f", tmp_path / "a.mp4", 30, False) == [
        FFMPEG, "-v", "error", "-y", "-framerate", "30", "-i", str(tmp_path / "f" / "%04d.png"),
        "-vf", "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709",
        "-c:v", "libx264", "-crf", "15", "-preset", "slow", "-pix_fmt", "yuv420p",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", str(tmp_path / "a.mp4"),
    ]


def test_render_sh_encodes_through_clips_py_and_only_alpha_or_a_manifest_flag_writes_a_manifest():
    text = (LIB / "render.sh").read_text(encoding="utf-8")
    assert "clips.py\" encode" in text and "--alpha" in text and "--manifest" in text
    assert "-alpha 1" in text  # the Unity runner clears to alpha 0 only when asked
    assert "Alpha = Arg(\"-alpha\"" in (LIB / "unity" / "ShotsUnity.cs").read_text(encoding="utf-8")


@needs_vp9
def test_alpha_frames_become_a_vp9_webm_whose_alpha_survives_decoding(tmp_path):
    frames = tmp_path / "frames"
    frames.mkdir()
    # transparent, opaque and half-transparent columns, as Unity writes RGBA frames with --alpha
    subprocess.run(
        [FFMPEG, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=64x96:r=30", "-frames:v", "4",
         "-vf", "format=rgba,geq=r=230:g=40:b=40:a='if(lt(X,16),0,if(lt(X,48),255,128))'", str(frames / "%04d.png")], check=True,
    )
    out = tmp_path / "cut.webm"
    clips.encode(frames, out, 30, alpha=True)
    lo, hi = alpha_range(out)
    assert lo < 16 and hi > 239, (lo, hi)
    s = probe(out)
    assert s["codec_name"] == "vp9" and s.get("tags", {}).get("alpha_mode") == "1"
    assert (s["color_space"], s["color_primaries"], s["color_transfer"], s["color_range"]) == ("bt709", "bt709", "bt709", "tv")


def plan(opts=None):
    return {"w": 64, "h": 96, "fps": 30, "shots": [
        {"shot": "a", "frames": 4, "cues": {}, "opts": opts or {"prop": "mug"}},
        {"shot": "b", "frames": 6, "cues": {"tap": 0.1}, "opts": {"prop": "bear"}},
    ]}


def test_the_manifest_lists_each_cut_with_its_file_hash_and_recipe(tmp_path):
    (tmp_path / "a.webm").write_bytes(b"one")
    (tmp_path / "b.webm").write_bytes(b"two")
    m = clips.manifest(plan(), tmp_path, "webm", ["b", "a"])
    assert [c["id"] for c in m["cuts"]] == ["a", "b"]  # plan order, not the order given
    a = m["cuts"][0]
    assert a == {**a, "frames": 4, "fps": 30, "w": 64, "h": 96, "file": "a.webm", "format": "webm", "alpha": True,
                 "sha256": "7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed"}
    assert a["duration"] == pytest.approx(4 / 30, abs=1e-6)
    assert clips.manifest(plan({"prop": "mug"}), tmp_path, "webm", ["a"])["cuts"][0]["recipe"] == a["recipe"]
    assert clips.manifest({**plan(), "renderer": "eevee"}, tmp_path, "webm", ["a"])["cuts"][0]["recipe"] != a["recipe"]
    assert clips.manifest(plan({"prop": "suitcase"}), tmp_path, "webm", ["a"])["cuts"][0]["recipe"] != a["recipe"]


def test_rendering_one_cut_again_keeps_the_other_cuts_in_the_manifest(tmp_path):
    (tmp_path / "a.webm").write_bytes(b"one")
    (tmp_path / "b.webm").write_bytes(b"two")
    path = tmp_path / "manifest.json"
    assert clips.main(["manifest", str(_write(tmp_path, plan())), str(tmp_path), "--format", "webm", "a", "b"]) == 0
    before = json.loads(path.read_text())
    (tmp_path / "a.webm").write_bytes(b"one again")
    assert clips.main(["manifest", str(_write(tmp_path, plan())), str(tmp_path), "--format", "webm", "a"]) == 0
    after = json.loads(path.read_text())
    assert after["cuts"][1] == before["cuts"][1]
    assert after["cuts"][0]["sha256"] != before["cuts"][0]["sha256"]


def test_a_cut_without_its_file_is_refused(tmp_path):
    with pytest.raises(FileNotFoundError):
        clips.manifest(plan(), tmp_path, "webm", ["a"])


BAD_IDS = ["../evil", "-rf", "a/b", "$(x)", "a.b", "", "x" * 65, "--out=/tmp"]


@pytest.mark.parametrize("bad", BAD_IDS)
def test_a_shot_id_that_could_leave_the_folder_or_read_as_an_option_is_refused(tmp_path, bad):
    data = plan()
    data["shots"][0]["shot"] = bad
    with pytest.raises(ValueError, match="cut-id.json"):
        clips.manifest(data, tmp_path, "webm", [bad])


@pytest.mark.parametrize("bad", ["../evil", "-rf", "a/b", "$(x)"])
def test_render_sh_refuses_bad_shot_ids_before_it_writes_or_runs_anything(tmp_path, bad):
    """The check runs before the Blender and Unity checks and before any folder is made."""
    data = plan()
    data["shots"][0]["shot"] = bad
    p = _write(tmp_path, data)
    build = tmp_path / "build"
    run = subprocess.run(
        ["bash", str(LIB / "render.sh"), "--shots", str(p), "--plan", str(p), "--build", str(build), "--out", str(tmp_path / "out")],
        check=False, capture_output=True, text=True, env={"PATH": "/usr/bin:/bin"},
    )
    assert run.returncode == 2 and "cut-id.json" in run.stderr, run.stderr
    assert not build.exists() and not (tmp_path / "out").exists()


def test_the_id_rule_is_one_file_every_side_reads():
    rule = json.loads((ROOT / "packages/core/providers/visual/cut-id.json").read_text())["pattern"]
    assert clips.CUT_ID.pattern == rule
    assert "cut-id.json" in (LIB / "kit" / "registry.py").read_text()
    assert "cut-id.json" in (LIB / "render.sh").read_text()
    assert "./cut-id.json" in (ROOT / "packages" / "core" / "providers" / "visual" / "types.ts").read_text()


def _write(tmp_path: Path, data: dict) -> Path:
    p = tmp_path / "plan.json"
    p.write_text(json.dumps(data))
    return p


SMOKE = os.environ.get("FISHCUT_3D_SMOKE")


@pytest.mark.skipif(SMOKE not in ("1", "unity"), reason="real render: set FISHCUT_3D_SMOKE=1 or unity")
@pytest.mark.skipif(not shutil.which("blender") or not has_vp9(), reason="needs Blender and VP9")
@pytest.mark.skipif(SMOKE == "unity" and not UNITY.is_file(), reason="legacy render needs Unity")
def test_a_kit_cut_on_the_void_stage_renders_with_a_transparent_background(tmp_path):
    out = tmp_path / "clips"
    start = time.monotonic()
    run = subprocess.run(
        [str(ROOT / "fishcut"), "3d", "render", str(FIXTURE), "--out", str(out), "--build", str(tmp_path / "build"), "--alpha", "--only", "a1_mug",
         *(["--renderer", "unity"] if SMOKE == "unity" else [])],
        check=False, capture_output=True, text=True, cwd=ROOT,
    )
    print(f"3d alpha smoke {time.monotonic() - start:.1f}s")
    assert run.returncode == 0, run.stdout[-2000:] + run.stderr[-2000:]
    if SMOKE == "1":
        assert not (tmp_path / "build" / "unity").exists()
        assert json.loads((tmp_path / "build" / "kit-plan.json").read_text())["renderer"] == "eevee"
    m = json.loads((out / "manifest.json").read_text())
    assert [c["id"] for c in m["cuts"]] == ["a1_mug"] and m["cuts"][0]["alpha"]
    lo, hi = alpha_range(out / "a1_mug.webm")
    assert lo == 0 and hi == 255, (lo, hi)


def test_kit_never_writes_bytecode_inside_the_app(tmp_path):
    # The signed app has no repository CLI and must stay byte-for-byte unchanged.
    program = tmp_path / "app" / "packages" / "core" / "providers" / "visual"
    lib = program / "stage3d"
    shutil.copytree(LIB, lib, ignore=shutil.ignore_patterns("__pycache__", "tests", "third_party", "unity"))
    shutil.copyfile(LIB.parent / "cut-id.json", program / "cut-id.json")
    cmd = [sys.executable, "-E", str(lib / "kit/cli.py"), "render", str(FIXTURE), "--out", str(tmp_path / "clips"), "--alpha"]
    subprocess.run([*cmd, "--dry-run"], check=True, capture_output=True)
    assert not list(lib.rglob("__pycache__"))
    if SMOKE == "1" and shutil.which("blender") and has_vp9():
        subprocess.run([*cmd, "--only", "a1_mug"], check=True, capture_output=True)
        assert (tmp_path / "clips" / "a1_mug.webm").is_file()
        assert not list(lib.rglob("__pycache__"))


def test_kit_plan_defaults_to_eevee_and_keeps_the_legacy_recipe(tmp_path):
    def preview(*args):
        return subprocess.run([sys.executable, str(LIB / "kit/cli.py"), "render", str(FIXTURE), "--out", str(tmp_path / "clips"),
                               "--dry-run", "--only", "a2_bear", *args], capture_output=True, text=True, check=False)

    default = json.loads(preview().stdout)
    assert default["renderer"] == "eevee"
    assert [shot["shot"] for shot in default["shots"]] == ["a2_bear"]
    assert json.loads(preview("--renderer", "eevee").stdout) == default
    unity = json.loads(preview("--renderer", "unity").stdout)
    assert "renderer" not in unity and {**unity, "renderer": "eevee"} == default
    for bad in ("-0.1", "1.1", "nan", "0.5,"):
        assert preview("--stills", bad).returncode == 2
    assert not (tmp_path / "clips").exists()


@pytest.mark.parametrize("alpha,stills", [(True, []), (False, []), (True, [0, 0.5, 1])])
def test_eevee_renders_fresh_frames_and_reuses_clip_encoding(tmp_path, monkeypatch, capsys, alpha, stills):
    monkeypatch.syspath_prepend(str(LIB / "kit"))
    import eevee

    p = {**plan(), "renderer": "eevee"}
    path = _write(tmp_path, p)
    out = tmp_path / "out"
    manifest = tmp_path / "cuts.json"
    folders = []
    encodes = []

    def fake_blender(cmd, check):
        assert check and cmd[0] == "blender" and "--export" not in cmd
        assert ("--alpha" in cmd) == alpha
        frames = Path(cmd[cmd.index("--eevee") + 1])
        assert not list(frames.iterdir()) and frames not in folders
        folders.append(frames)
        count = int(cmd[cmd.index("--frames") + 1])
        if stills:
            indices = list(map(int, cmd[cmd.index("--stills") + 1:]))
            assert indices == [1, 3, count]
        else:
            indices = range(1, count + 1)
        for index in indices:
            (frames / f"{'still-' if stills else ''}{index:04d}.png").write_bytes(b"png")

    def fake_encode(folder, dest, fps, transparent):
        assert folder == folders[-1] and fps == p["fps"] and transparent == alpha
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(b"clip")
        encodes.append(dest.name)

    monkeypatch.setattr(eevee.shutil, "which", lambda name: name)
    monkeypatch.setattr(eevee.subprocess, "run", fake_blender)
    monkeypatch.setattr(eevee.clips, "encode", fake_encode)
    assert eevee.render(p, path, LIB / "kit/compose.py", tmp_path, out, tmp_path, tmp_path, stills, alpha, manifest) == 0
    assert capsys.readouterr().out.splitlines()[:2] == ["[shots] a ok", "[shots] b ok"]
    assert len(folders) == 2
    if stills:
        assert not encodes and not manifest.exists()
        assert (tmp_path / "stills/b/still-0006.png").read_bytes() == b"png"
    else:
        fmt = "webm" if alpha else "mp4"
        assert encodes == [f"a.{fmt}", f"b.{fmt}"]
        assert json.loads(manifest.read_text()) == clips.manifest(p, out, fmt, ["a", "b"])


def test_eevee_wont_encode_an_old_frame_after_a_cancelled_render(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(LIB / "kit"))
    import eevee

    monkeypatch.setattr(eevee.shutil, "which", lambda name: name)
    monkeypatch.setattr(eevee.subprocess, "run", lambda *args, **kwargs: None)
    with pytest.raises(ValueError, match="missing frame 0001.png"):
        eevee.render(plan(), tmp_path, LIB / "kit/compose.py", tmp_path, tmp_path, tmp_path, tmp_path, [], False, None)


def test_fewer_stills_replace_only_generated_names_in_the_selected_cut(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(LIB / "kit"))
    import eevee

    target = tmp_path / "stills/a"
    (target / "notes").mkdir(parents=True)
    (target / "still-custom.png").write_bytes(b"mine")
    for samples in ([1, 2, 3], [2]):
        for sample in samples:
            (tmp_path / f"still-{sample:04d}.png").write_bytes(b"generated")
        eevee.publish_stills(tmp_path, target, samples)
    assert sorted(p.name for p in target.iterdir()) == ["notes", "still-0002.png", "still-custom.png"]
    (tmp_path / "stills/b").symlink_to(target)
    with pytest.raises(ValueError, match="linked"):
        eevee.publish_stills(tmp_path, tmp_path / "stills/b", [1])
