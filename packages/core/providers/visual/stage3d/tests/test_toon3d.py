"""toon3d: the plan contract, the page HyperFrames seeks, the encode, and the character's grip, run on the real three.js."""

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
TOOL = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "toon3d"
SRC = TOOL / "src"
THREE = ROOT / "packages" / "core" / "templates" / "compositions" / "product-stage" / "assets" / "vendor" / "three.min.js"

spec = importlib.util.spec_from_file_location("toon3d_render", TOOL / "render.py")
render = importlib.util.module_from_spec(spec)
spec.loader.exec_module(render)


def plan_file(tmp_path, **changes):
    plan = {"w": 1080, "h": 1920, "fps": 30, "shots": [{"shot": "a", "frames": 30}]} | changes
    path = tmp_path / "plan.json"
    path.write_text(json.dumps(plan), encoding="utf-8")
    return path


# e32bb4d67: invoking the standalone renderer from any work directory works for CLI help.
@pytest.mark.parametrize("depth", range(4))
def test_renderer_can_be_invoked_directly_in_any_directory(tmp_path, depth):
    directory = tmp_path.joinpath(*[f"stage {n}" for n in range(depth)])
    directory.mkdir(parents=True, exist_ok=True)
    out = subprocess.run([str(TOOL / "render.py"), "--help"], cwd=directory, capture_output=True, text=True)
    assert out.returncode == 0 and "--plan" in out.stdout


def test_runner_without_arguments_shows_its_usage():
    out = subprocess.run(["python3", str(TOOL / "render.py")], capture_output=True, text=True)
    assert out.returncode == 2 and "sage" in out.stderr


def test_the_example_plan_loads_and_is_native_vertical():
    plan = render.load_plan(TOOL / "example" / "plan.json")
    assert (plan["w"], plan["h"]) == (1080, 1920)
    assert [s["shot"] for s in plan["shots"]] == ["hold", "phone", "impact", "closeup"]


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"w": 0}, "w must be"),
        ({"fps": 29.97}, "fps must be"),
        ({"shots": []}, "shots must be"),
        ({"shots": [{"shot": "../x", "frames": 3}]}, "bad shot name"),
        ({"shots": [{"shot": "a", "frames": 3}, {"shot": "a", "frames": 3}]}, "appears twice"),
        ({"shots": [{"shot": "a", "frames": 0}]}, "positive frames"),
    ],
)
def test_a_bad_plan_is_refused_before_any_browser_starts(tmp_path, changes, message):
    with pytest.raises(ValueError, match=message):
        render.load_plan(plan_file(tmp_path, **changes))


def test_selecting_a_shot_outside_the_plan_names_what_exists():
    plan = {"shots": [{"shot": "a"}, {"shot": "b"}]}
    assert [s["shot"] for s in render.select_shots(plan, ["b"])] == ["b"]
    assert len(render.select_shots(plan, [])) == 2
    with pytest.raises(ValueError, match="The plan has: a, b"):
        render.select_shots(plan, ["c"])


def test_the_scale_never_changes_the_output_size(tmp_path):
    # --scale is only for review stills, so a clip cannot come out upscaled.
    scene = tmp_path / "scene.js"
    scene.write_text("", encoding="utf-8")
    plan = plan_file(tmp_path)
    with pytest.raises(SystemExit) as refused:
        render.main(["--scene", str(scene), "--plan", str(plan), "--build", str(tmp_path / "b"), "--out", str(tmp_path / "c"), "--scale", "0.5"])
    assert refused.value.code == 2


def test_the_page_is_a_seekable_composition_of_the_plan_size():
    plan = {"w": 1080, "h": 900, "fps": 30}
    html = render.page_html(plan, {"shot": "desk", "frames": 45})
    assert 'data-composition-id="main"' in html and 'data-width="1080"' in html and 'data-height="900"' in html
    assert 'data-duration="1.5"' in html
    # The lint looks for the timeline registration in an inline script, and the clock must not double-draw frames.
    inline = re.findall(r"<script>(.*?)</script>", html, re.S)
    assert len(inline) == 1 and 'window.__timelines["main"]' in inline[0]
    clock = inline[0].split("const clock", 1)[1]
    assert "totalTime" not in clock and "seek(t)" in clock
    # Everything loads locally, three.js first and the scene after the library.
    srcs = re.findall(r'<script src="([^"]+)"', html)
    assert srcs[0] == "assets/vendor/three.min.js" and srcs[-1] == "scene.js"
    assert srcs[1] == "data/shot.js" and [Path(s).name for s in srcs[2:-1]] == render.SOURCES
    assert "http://" not in html and "https://" not in html


# f19d57b45: the serialized duration must recover every planned frame count at the renderer's tolerance.
@pytest.mark.parametrize("fps", [24, 25, 30, 48, 50, 60, 120])
@pytest.mark.parametrize("frames", [*range(1, 9), 45, 100, 302, 1001, 3333])
def test_the_page_duration_gives_an_exact_frame_count(frames, fps):
    # HyperFrames turns data-duration into frames by ceil outside a 1e-3 band, so 10.0667 s (302 frames) became 303.
    html = render.page_html({"w": 1080, "h": 1920, "fps": fps}, {"shot": "a", "frames": frames})
    durations = re.findall(r'data-duration="([^"]+)"', html)
    assert len(durations) == 2 and durations[0] == durations[1]
    assert abs(float(durations[0]) * fps - frames) < 1e-4


def test_a_setup_error_is_logged_and_the_wait_ends():
    html = render.page_html({"w": 1080, "h": 1920, "fps": 30}, {"shot": "a", "frames": 30})
    assert ".catch(" in html
    # The error goes to the console, which the HyperFrames log keeps. A timeline still registers so it does not wait 45 s.
    failing = html.split(".catch(", 1)[1]
    assert "console.error(" in failing and "toon3d setup failed" in failing and 'window.__timelines["main"]' in failing


def test_a_page_error_in_the_log_fails_the_render(tmp_path):
    log = tmp_path / "x-render.log"
    log.write_text('[INFO] fine\n[Browser:PAGEERROR] scene file has no shot "nope"\n[Browser:ERROR] toon3d setup failed: texture tex/x.png did not load\n', encoding="utf-8")
    with pytest.raises(SystemExit) as failed:
        render.check_page_errors(log)
    assert 'no shot "nope"' in str(failed.value) and "x.png did not load" in str(failed.value)
    log.write_text("[INFO] fine\n", encoding="utf-8")
    render.check_page_errors(log)


def test_a_failed_run_names_the_scene_and_removes_its_frames(tmp_path):
    log = tmp_path / "x-render.log"
    log.write_text("[Browser:ERROR] toon3d render failed at 0.200s: boom\n", encoding="utf-8")
    frames = tmp_path / "frames"
    frames.mkdir()
    (frames / "frame_000001.png").write_bytes(b"x")
    with pytest.raises(SystemExit) as failed:
        render.check_page_errors(log, "scene.js, shot a,", frames)
    assert "scene.js, shot a, failed" in str(failed.value) and "boom" in str(failed.value)
    assert not frames.exists()


# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
# The real path through the pinned HyperFrames: only this shows that a page's error reaches render.py and its exit code.
HF_BIN = ROOT / "packages" / "core" / "providers" / "visual" / "hyperframes" / "node_modules" / ".bin" / "hyperframes"
needs_hf = pytest.mark.skipif(not HF_BIN.is_file() or not os.path.exists(FFMPEG), reason="needs the pinned HyperFrames and ffmpeg")
SCENE = """
window.Toon3D.shot('a', ({ makePaintedStage, W, H }) => {
  %(setup)s
  const scene = makePaintedStage({ shadowRes: 256 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
  scene.add(box);
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.1, 500);
  camera.position.set(0, 0, 8);
  return { scene, camera, update(t) { box.position.x = 6 * t - 1; %(update)s return {}; } };
});
"""
THROW = "const v = undefined; v.nope;"
# Fractions 0.1 and 0.8 of 10 frames are 1/30 s and 8/30 s, so a scene that throws from 0.1 s on fails only the last still.
BROKEN = {
    "setup": {"setup": THROW, "update": ""},
    "every-frame": {"setup": "", "update": "if (t > 0) { %s }" % THROW},
    "late": {"setup": "", "update": "if (t > 0.1) { %s }" % THROW},
}


def run_tool(tmp_path, scene_parts, *mode):
    scene = tmp_path / "scene.js"
    scene.write_text(SCENE % scene_parts, encoding="utf-8")
    plan = plan_file(tmp_path, w=136, h=240, shots=[{"shot": "a", "frames": 10}])
    return subprocess.run([sys.executable, str(TOOL / "render.py"), "--scene", str(scene), "--plan", str(plan), "--build", str(tmp_path / "b"), *mode],
                          capture_output=True, text=True, check=False), scene


@needs_hf
@pytest.mark.parametrize("broken", BROKEN)
@pytest.mark.parametrize("mode", ["stills", "clip"])
def test_a_scene_that_throws_fails_the_run_and_leaves_no_output(tmp_path, broken, mode):
    args = ["--stills", "0.1,0.8"] if mode == "stills" else ["--out", str(tmp_path / "clips")]
    res, scene = run_tool(tmp_path, BROKEN[broken], *args)
    assert res.returncode != 0
    assert str(scene) in res.stderr and "reading 'nope'" in res.stderr
    assert not [p for p in tmp_path.rglob("*") if p.suffix == ".mp4" or (p.suffix == ".png" and "toon3d" not in p.parts)]


@needs_hf
def test_a_still_is_the_clip_frame_at_that_time(tmp_path):
    fine = {"setup": "", "update": ""}
    res, _ = run_tool(tmp_path, fine, "--stills", "0.1,0.8")
    assert res.returncode == 0, res.stderr
    raw = tmp_path / "b" / "stills" / "a"
    res, _ = run_tool(tmp_path, fine, "--out", str(tmp_path / "clips"), "--keep-frames")
    assert res.returncode == 0, res.stderr
    assert (tmp_path / "clips" / "a.mp4").is_file()
    frames = tmp_path / "b" / "frames" / "a"
    assert (raw / "0.1.png").read_bytes() == (frames / "frame_000002.png").read_bytes()
    assert (raw / "0.8.png").read_bytes() == (frames / "frame_000009.png").read_bytes()
    assert (raw / "0.1.png").read_bytes() != (raw / "0.8.png").read_bytes()


@pytest.mark.parametrize(
    ("plan", "message"),
    [
        ([], "plan must be an object"),
        ({"w": True, "h": 1920, "fps": 30, "shots": [{"shot": "a", "frames": 3}]}, "w must be"),
        ({"w": 1080, "h": 1920, "fps": 30, "shots": ["a"]}, "must be an object"),
        ({"w": 1080, "h": 1920, "fps": 30, "shots": [{"shot": "a", "frames": True}]}, "positive frames"),
        ({"w": 1080, "h": 1920, "fps": 30, "shots": [{"shot": "a", "frames": 3, "cues": [1]}]}, "cues must be an object"),
        ({"w": 1080, "h": 1920, "fps": 30, "shots": [{"shot": "a", "frames": 3, "opts": "x"}]}, "opts must be an object"),
    ],
)
def test_a_malformed_plan_gets_the_friendly_error(tmp_path, plan, message):
    path = tmp_path / "plan.json"
    path.write_text(json.dumps(plan), encoding="utf-8")
    with pytest.raises(ValueError, match=message):
        render.load_plan(path)


@pytest.mark.parametrize("flag", [["--scale", "0"], ["--scale", "-1"], ["--scale", "nan"], ["--workers", "0"], ["--workers", "-2"]])
def test_scale_and_workers_must_be_positive(tmp_path, flag):
    scene = tmp_path / "scene.js"
    scene.write_text("", encoding="utf-8")
    with pytest.raises(SystemExit) as refused:
        render.main(["--scene", str(scene), "--plan", str(plan_file(tmp_path)), "--build", str(tmp_path / "b"), "--stills", "0.5", *flag])
    assert refused.value.code == 2


@pytest.mark.parametrize("kind", ["missing", "file"])
def test_a_bad_tex_is_refused_before_the_page_folder_is_touched(tmp_path, kind):
    scene = tmp_path / "scene.js"
    scene.write_text("", encoding="utf-8")
    build = tmp_path / "b"
    keep = build / "toon3d" / "a" / "keep.txt"
    keep.parent.mkdir(parents=True)
    keep.write_text("previous page", encoding="utf-8")
    tex = tmp_path / "tex"
    if kind == "file":
        tex.write_bytes(b"png")
    with pytest.raises(SystemExit) as refused:
        render.main(["--scene", str(scene), "--plan", str(plan_file(tmp_path)), "--build", str(build), "--tex", str(tex), "--stills", "0.5"])
    assert refused.value.code == 2 and keep.is_file()


def test_textures_in_subfolders_are_listed_and_copied_together(tmp_path):
    scene = tmp_path / "scene.js"
    scene.write_text("", encoding="utf-8")
    tex = tmp_path / "tex"
    (tex / "cards").mkdir(parents=True)
    (tex / "logo.png").write_bytes(b"png")
    (tex / "cards" / "a.JPG").write_bytes(b"jpg")
    (tex / "notes.txt").write_text("not a texture", encoding="utf-8")
    page = tmp_path / "page"
    render.write_page(page, {"w": 1080, "h": 1920, "fps": 30}, {"shot": "a", "frames": 3}, scene, tex, 1.0)
    config = json.loads((page / "data" / "shot.js").read_text(encoding="utf-8").removeprefix("window.TOON3D = ").rstrip().rstrip(";"))
    assert config["textures"] == ["cards/a.JPG", "logo.png"]
    assert all((page / "tex" / name).is_file() for name in config["textures"])
    assert not (page / "tex" / "notes.txt").exists()


def test_page_folder_holds_only_local_copies(tmp_path):
    scene = tmp_path / "scene.js"
    scene.write_text("// scene", encoding="utf-8")
    tex = tmp_path / "tex"
    tex.mkdir()
    (tex / "logo.png").write_bytes(b"png")
    (tex / "notes.txt").write_text("not a texture", encoding="utf-8")
    page = tmp_path / "page"
    shot = {"shot": "desk", "frames": 3, "cues": {"tap": 0.1}}
    render.write_page(page, {"w": 1080, "h": 1920, "fps": 30}, shot, scene, tex, 1.0)
    config = json.loads((page / "data" / "shot.js").read_text(encoding="utf-8").removeprefix("window.TOON3D = ").rstrip().rstrip(";"))
    assert config["textures"] == ["logo.png"] and config["scale"] == 1.0 and config["shot"]["cues"] == {"tap": 0.1}
    for name in render.FONTS:
        assert (page / "assets" / "fonts" / name).is_file()
    assert not any(p.is_symlink() for p in page.rglob("*"))


def test_the_encode_is_the_same_as_the_block_3d_tool():
    # README promises one color setting for every cut; a drift here shifts colors in the export.
    # render.sh encodes through clips.py; its mp4 arguments are the block 3D tool's encode
    spec = importlib.util.spec_from_file_location("clips3d", ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "clips.py")
    clips = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(clips)
    shell = " ".join(clips.encode_args(Path("f"), Path("o.mp4"), 30, False))
    joined = " ".join(render.ENCODE)
    assert "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709" in shell and render.ENCODE[1] in shell
    for token in ("-c:v libx264 -crf 15 -preset slow -pix_fmt yuv420p", "-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv"):
        assert token in shell and token in joined
    cmd = render.encode_cmd(Path("f/frame_%06d.png"), 30, Path("o.mp4"))
    assert cmd[cmd.index("-framerate") + 1] == "30" and cmd[-1] == "o.mp4"


def test_no_clock_or_randomness_outside_t_and_seeds():
    banned = re.compile(r"Math\.random|Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame|new Date")
    for path in [*SRC.glob("*.js"), *(TOOL / "example").rglob("scene.js")]:
        assert not banned.search(path.read_text(encoding="utf-8")), path


def test_canvas_text_is_pretendard_only():
    # A system font would silently replace Hangul in a 3D prop, so nothing else may be named.
    for path in SRC.glob("*.js"):
        for font in re.findall(r"g\.font = `([^`]+)`", path.read_text(encoding="utf-8")):
            assert font.endswith("px Pretendard"), f"{path}: {font}"


def test_dead_upstream_parts_stayed_out():
    source = "\n".join(p.read_text(encoding="utf-8") for p in SRC.glob("*.js"))
    for word in ("pistol", "sword", "shield", "mace", "arrow", "chainmail", "steelTextures", "rippleOverlay"):
        assert word not in source


def test_upstream_license_stays_next_to_the_code():
    text = (TOOL / "LICENSE").read_text(encoding="utf-8")
    assert "claude-animation-skills" in text and "Copyright (c) 2026 Artem Novitckii" in text and "MIT License" in text
    assert "claude-animated-shorts" in text and "Copyright (c) 2026 Mr omi" in text
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert "packages/core/providers/visual/stage3d/toon3d/LICENSE" in notices and "claude-animated-shorts" in notices


def test_no_image_or_shot_from_the_look_reference_is_in_the_tool():
    # The reference repository's images are not under its license, so the tool holds code and JSON only (scene.sb is the
    # scene checks' macOS sandbox profile, #2311).
    suffixes = {p.suffix.lower() for p in TOOL.rglob("*") if p.is_file() and "__pycache__" not in p.parts}
    assert suffixes <= {".js", ".json", ".py", ".sb", ""}, suffixes
    source = "\n".join(p.read_text(encoding="utf-8") for p in [*SRC.glob("*.js"), *(TOOL / "example").rglob("scene.js")])
    for word in ("soldier", "rifle", "shako", "remotion", "Remotion"):
        assert word not in source


HARNESS = """
globalThis.window = globalThis;
const fs = require('fs');
const load = (f) => (0, eval)(fs.readFileSync(f, 'utf8'));
const [threeFile, srcDir] = process.argv.slice(-2);
load(threeFile);
for (const f of ['anim', 'textures', 'materials', 'human', 'props', 'toon2d', 'paint', 'ink', 'look', 'cards']) load(srcDir + '/' + f + '.js');
const T3 = window.Toon3D, THREE = window.THREE;
"""


def run_js(body: str) -> dict:
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = HARNESS + textwrap.dedent(body)
    out = subprocess.run([node, "-e", script, "--", str(THREE), str(SRC)], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


def test_keyframes_and_seeded_noise_are_pure():
    got = run_js("""
        const a = T3.rng(7), b = T3.rng(7), c = T3.rng(8);
        const seq = (r) => [r(), r(), r()];
        console.log(JSON.stringify({
          same: JSON.stringify(seq(a)) === JSON.stringify(seq(b)),
          other: JSON.stringify(seq(T3.rng(7))) !== JSON.stringify(seq(c)),
          mid: T3.kf(1, [[0, 0], [2, 10]], (k) => k),
          vec: T3.kf(1, [[0, [0, 2]], [2, [4, 6]]], (k) => k),
          before: T3.kf(-1, [[0, 3], [1, 4]]),
          after: T3.kf(9, [[0, 3], [1, 4]]),
          shake: JSON.stringify(T3.shake(1.5, 2, 3)) === JSON.stringify(T3.shake(1.5, 2, 3)),
        }));
    """)
    assert got == {"same": True, "other": True, "mid": 5, "vec": [2, 4], "before": 3, "after": 4, "shake": True}


def test_the_impact_is_a_function_of_t_in_any_seek_order():
    got = run_js("""
        const scene = new THREE.Scene();
        const stamp = new THREE.Group();
        const fx = T3.impactShot(scene, stamp, { point: [0, 1, 0], at: 1, drop: 0.5, lift: 0.4, scale: 2, dust: 0 });
        const read = (t) => { const r = fx.update(t); return { r, y: stamp.position.y, sy: stamp.scale.y }; };
        const forward = [0, 0.5, 1.01, 1.2, 2].map(read);
        const backward = [2, 1.2, 1.01, 0.5, 0].map(read).reverse();
        console.log(JSON.stringify({ same: JSON.stringify(forward) === JSON.stringify(backward), forward }));
    """)
    assert got["same"]
    start, _, hit, _, late = got["forward"]
    assert start["y"] == pytest.approx(1.5) and not start["r"]["hit"]
    assert hit["r"]["hit"] and hit["y"] == pytest.approx(1.0)
    assert hit["sy"] < 2 and late["sy"] == pytest.approx(2, abs=0.01)
    assert hit["r"]["shakeAmp"] > late["r"]["shakeAmp"] and start["r"]["shakeRate"] == 1 and hit["r"]["shakeRate"] == 5
    assert late["y"] == pytest.approx(1.4)


def test_an_impact_needs_a_real_cue_time_and_the_aim_survives_a_parallel_hint():
    got = run_js("""
        const scene = new THREE.Scene(), stamp = new THREE.Group();
        const refused = (at) => { try { T3.impactShot(scene, stamp, { point: [0, 1, 0], at, dust: 0 }); return false; } catch (e) { return e.message; } };
        const g = new THREE.Group(), parent = new THREE.Group();
        parent.add(g);
        T3.aimNegY(g, new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1));
        const e = new THREE.Matrix4().makeRotationFromQuaternion(g.quaternion).elements;
        console.log(JSON.stringify({ missing: refused(undefined), zero: refused(0), negative: refused(-1), ok: refused(1), negY: [-e[4], -e[5], -e[6]] }));
    """)
    assert "impactShot" in got["missing"] and "impactShot" in got["zero"] and "impactShot" in got["negative"] and got["ok"] is False
    # Local -Y must point along the aim even when the palm hint is parallel to it.
    assert got["negY"] == pytest.approx([0, 0, 1], abs=1e-6)


GRIP = """
    const h = T3.makeHuman();
    h.root.position.set(0, 0, -0.74);
    const doc = new THREE.Group();
    doc.position.set(0, 1.28, -0.4);
    doc.rotation.set(-0.05, 0, 0);
    const scene = new THREE.Scene();
    scene.add(h.root, doc);
    const at = { l: [0.15, -0.11], r: [-0.15, -0.11] };
    const measure = () => {
      const report = {};
      for (const side of ['l', 'r']) {
        T3.gripSheet(h, side, doc, at[side]);
        scene.updateMatrixWorld(true);
        const inv = doc.matrixWorld.clone().invert();
        const wr = h.j[side + 'Wr'];
        const local = (o) => o.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
        const groups = wr.children[0].children.filter((c) => c.isGroup);
        const tip = (g) => { let c = g; for (;;) { const n = c.children.find((x) => x.isGroup); if (!n) break; c = n; } const bone = c.children.find((x) => x.isMesh); const p = new THREE.Vector3(0, bone.position.y * 2, 0); return c.localToWorld(p).applyMatrix4(inv); };
        const fingers = groups.slice(0, 4).map(tip), thumb = tip(groups[4]);
        report[side] = { fingerZ: fingers.map((p) => p.z), thumbZ: thumb.z, thumbX: thumb.x, thumbRootX: local(groups[4]).x, fingerX: fingers.map((p) => p.x), wrist: local(wr).toArray() };
      }
      return report;
    };
"""


def test_a_held_sheet_sits_between_the_thumb_and_the_fingers():
    got = run_js(GRIP + """
        console.log(JSON.stringify(measure()));
    """)
    for side, sign in (("l", 1), ("r", -1)):
        hand = got[side]
        assert hand["thumbZ"] > 0.002, "thumb must lie over the front face"
        assert all(z < 0 for z in hand["fingerZ"]), "fingers must stay behind the sheet"
        # every fingertip and the thumb cross well past the held edge, so no finger shows beside the sheet
        assert sign * hand["thumbX"] < 0.13 and all(sign * x < 0.13 for x in hand["fingerX"])
        # the thumb's root and the wrist stay outside the edge: the sheet goes into the web of the hand, not through the thumb
        assert sign * hand["thumbRootX"] > 0.15 and sign * hand["wrist"][0] > 0.15


# 64cf81dc6: with the default grip both hands keep their fingertips behind the sheet and the thumb in front.
def test_default_grip_straddles_the_sheet_through_small_pose_changes():
    readings = run_js(GRIP + """
        const poses = [];
        for (const height of [1.27, 1.28, 1.29]) for (const tilt of [-0.06, -0.05, -0.04]) {
          doc.position.y = height;
          doc.rotation.x = tilt;
          poses.push([height, tilt, measure()]);
        }
        console.log(JSON.stringify(poses));
    """)
    for height, tilt, hands in readings:
        for side, hand in hands.items():
            assert hand["thumbZ"] > 0.002 and max(hand["fingerZ"]) < 0, (height, tilt, side)


def test_the_grip_does_not_depend_on_the_previous_frame():
    got = run_js(GRIP + """
        const first = JSON.stringify(measure());
        doc.position.y = 1.0;
        measure();
        doc.position.y = 1.28;
        h.setPose({ chest: [0.3, 0.2, 0] });
        h.setPose({});
        console.log(JSON.stringify({ same: first === JSON.stringify(measure()) }));
    """)
    assert got["same"]


def test_hand_poses_change_the_fingers_only_through_the_pose_name():
    got = run_js("""
        const h = T3.makeHuman();
        const finger = h.j.lWr.children[0].children.filter((c) => c.isGroup)[1];
        h.setHand('l', 'fist');
        const fist = finger.rotation.x;
        h.setHand('l', 'open');
        const open = finger.rotation.x;
        h.setHand('l', { curl: 0.5 });
        console.log(JSON.stringify({ fist, open, custom: finger.rotation.x, names: Object.keys(T3.HAND_POSES).sort() }));
    """)
    assert got["fist"] < got["custom"] < got["open"] <= 0
    assert got["names"] == ["fist", "grip", "open", "relaxed", "typing"]


def test_the_painted_example_is_a_native_vertical_three_second_cut():
    plan = render.load_plan(TOOL / "example" / "robe-tug" / "plan.json")
    assert (plan["w"], plan["h"], plan["fps"]) == (1080, 1920, 30)
    assert [(s["shot"], s["frames"]) for s in plan["shots"]] == [("robe-tug", 90)]


def test_the_painted_look_loads_before_the_stage_that_uses_it():
    assert render.SOURCES[-1] == "stage.js"
    for name in ("toon2d.js", "paint.js", "ink.js", "look.js", "cards.js"):
        assert name in render.SOURCES and (SRC / name).is_file()
    assert render.SOURCES.index("toon2d.js") < render.SOURCES.index("paint.js") < render.SOURCES.index("cards.js")


def test_the_painted_look_is_opt_in_at_the_stage():
    # The existing examples must keep their pixels: makeStage knows nothing about fog or layers, and only a stage that
    # sets userData.look reaches the new passes, which are built on first use.
    stage = (SRC / "stage.js").read_text(encoding="utf-8")
    plain = stage[stage.index("function makeStage("):stage.index("// The painted look: two-tone")]
    assert "fog" not in plain and "NOINK" not in plain and "userData.look" not in plain
    assert "if (built.scene.userData.look) drawLook(built.scene, c, r);\n    else draw(built.scene, c, r, t);" in stage
    assert "makeInkPass" not in stage[stage.index("function makePost("):stage.index("function draw(")]


CANVAS = """
    // A canvas stand-in: records what the pen asks for, so a picture can be compared as data.
    const fakeContext = (log) => new Proxy({ log }, {
      get(target, key) {
        if (key === 'log') return target.log;
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return (...a) => ({ addColorStop: (...s) => log.push(['stop', ...s]), args: a });
        if (key in target) return target[key];
        return (...a) => { log.push([key, ...a]); };
      },
      set(target, key, value) { target[key] = value; log.push(['set', key, typeof value === 'object' ? 'gradient' : value]); return true; },
    });
    const canvases = [];
    globalThis.document = { createElement: () => {
      const log = [];
      const c = { width: 0, height: 0, log, getContext: () => fakeContext(log) };
      canvases.push(c);
      return c;
    } };
    const picture = (outfit, pose) => { const log = []; T3.drawFigure(new T3.Pen(fakeContext(log)), outfit, pose); return JSON.stringify(log); };
    const ROBED = { hat: 'gat', robe: { color: '#2f6db0', belt: '#c23a2c' }, moustache: '#2a1f22', beard: '#2a1f22' };
    const PLAIN = { jacket: '#2fa98c', pants: '#3b3f52', buttons: '#f2e8c8' };
"""


def test_every_expression_view_and_outfit_draws_and_differs():
    got = run_js(CANVAS + """
        const names = Object.keys(T3.FIGURE_FACES);
        const set = new Set();
        for (const n of names) set.add(picture(PLAIN, { expr: n, seed: 2 }));
        const views = [PLAIN, ROBED].flatMap((o) => [{}, { view: 'side' }, { walk: 0.25 }, { view: 'side', walk: 0.25 }, { facing: 1 }, { blink: 1 }].map((p) => picture(o, { seed: 2, ...p })));
        console.log(JSON.stringify({ names: names.sort(), faces: set.size, views: new Set(views).size, count: views.length }));
    """)
    assert got["names"] == ["angry", "grin", "nervous", "neutral", "shock", "smile", "stern", "strain"]
    assert got["faces"] == 8
    assert got["views"] == got["count"]


def test_the_same_pose_draws_the_same_picture_whatever_was_drawn_before():
    got = run_js(CANVAS + """
        const pose = { expr: 'strain', walk: 0.3, lean: -7, facing: 1, seed: 4, arms: { r: { hand: [760, 640], front: true } } };
        const first = picture(ROBED, pose);
        picture(PLAIN, { expr: 'shock', seed: 9 });
        console.log(JSON.stringify({ same: first === picture(ROBED, pose), other: first !== picture(ROBED, { ...pose, lean: -6 }) }));
    """)
    assert got == {"same": True, "other": True}


def test_a_given_hand_lands_on_its_design_point():
    got = run_js(CANVAS + """
        const log = [];
        T3.drawFigure(new T3.Pen(fakeContext(log)), PLAIN, { arms: { r: { hand: [760, 640], front: true } } });
        const dots = log.filter((c) => c[0] === 'arc').map((c) => [c[1], c[2]]);
        console.log(JSON.stringify({ hit: dots.some(([x, y]) => x === 760 && y === 640) }));
    """)
    assert got["hit"]


def test_a_gat_stops_the_head_at_its_brim():
    got = run_js(CANVAS + """
        const bare = picture(PLAIN, { seed: 2 });
        const hat = picture({ ...PLAIN, hat: 'gat' }, { seed: 2 });
        console.log(JSON.stringify({ clip: hat.includes('"clip"'), bareClip: bare.includes('"clip"') && bare.split('"clip"').length === hat.split('"clip"').length, known: Object.keys(T3.HATS) }));
    """)
    assert got["clip"] and not got["bareClip"]
    assert "gat" in got["known"]


def test_blinks_are_a_pure_function_of_time_and_seed():
    got = run_js("""
        const seq = (seed) => Array.from({ length: 300 }, (_, f) => T3.blinkAt(f / 30, seed));
        const a = seq(3);
        // read backwards, the same frames must give the same lids
        const back = Array.from({ length: 300 }, (_, f) => T3.blinkAt((299 - f) / 30, 3)).reverse();
        const starts = a.map((v, i) => (v > 0 && (i === 0 || a[i - 1] === 0) ? i : -1)).filter((i) => i >= 0);
        const gaps = starts.slice(1).map((s, i) => s - starts[i]);
        console.log(JSON.stringify({ same: JSON.stringify(a) === JSON.stringify(back), other: JSON.stringify(a) !== JSON.stringify(seq(8)), values: [...new Set(a)].sort(), gaps,
          wrap: [T3.walkPhase(1.25), T3.walkPhase(-0.25), T3.walkPhase(0.5, 2, 0.25)] }));
    """)
    assert got["same"] and got["other"]
    assert got["values"] == [0, 0.5, 1]
    assert got["gaps"] and all(15 <= g <= 70 for g in got["gaps"])
    assert got["wrap"] == [0.25, 0.75, 0.25]


def test_ink_widths_scale_with_the_render_height_and_layers_skip_cards():
    got = run_js("""
        const g = new THREE.Group();
        const m = new THREE.Mesh();
        g.add(m);
        T3.noInk(g);
        console.log(JSON.stringify({
          scale: [T3.inkScale(1920), T3.inkScale(960), T3.inkScale(2560)],
          over: T3.inkOptions({ widthNear: 3 }).widthNear,
          kept: T3.inkOptions({ widthNear: 3 }).widthFar === T3.INK_DEFAULTS.widthFar,
          layerZero: m.layers.isEnabled(0),
          layerNoInk: m.layers.isEnabled(T3.NOINK),
        }));
    """)
    assert got["scale"] == [1, 0.5, pytest.approx(1.3333, abs=0.001)]
    assert got["over"] == 3 and got["kept"]
    assert not got["layerZero"] and got["layerNoInk"]


def test_the_tone_curve_tangents_never_overshoot():
    got = run_js("""
        const ky = T3.LOOK_LIGHTS.day.grade.curve;
        const m = T3.curveTangents(ky);
        const flat = T3.curveTangents([0, 0.1, 0.1, 0.1, 0.5, 0.9, 1]);
        console.log(JSON.stringify({ m, flat, presets: Object.keys(T3.LOOK_LIGHTS).sort(), merged: T3.resolveLight('day', { fog: { far: 50 } }).fog }));
    """)
    assert len(got["m"]) == 7 and all(v >= 0 for v in got["m"])
    assert got["flat"][2] == 0
    assert got["presets"] == ["bright-interior", "day", "dim-interior", "golden", "night", "warm-interior"]
    assert got["merged"]["far"] == 50 and got["merged"]["near"] == 25


def test_an_unknown_light_names_the_presets():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = HARNESS + "T3.resolveLight('noon');"
    out = subprocess.run([node, "-e", script, "--", str(THREE), str(SRC)], capture_output=True, text=True, timeout=60)
    assert out.returncode != 0 and "It has: day, golden, night, warm-interior, dim-interior, bright-interior" in out.stderr


def test_a_card_redraws_only_for_a_new_key_and_never_keeps_the_old_picture():
    got = run_js(CANVAS + """
        const scene = new THREE.Scene();
        const c = T3.card(scene, { res: 1 });
        const canvas = c.canvas;
        let draws = 0;
        const draw = (name) => (p) => { draws += 1; p.dot(10, 10, 5, name); };
        const log = () => JSON.stringify(canvas.log);
        c.paint('a', draw('#111111'));
        const a = canvas.log.length;
        c.paint('a', draw('#111111'));
        const repeat = canvas.log.length;
        canvas.log.length = 0;
        c.paint('b', draw('#222222'));
        canvas.log.length = 0;
        c.paint('a', draw('#111111'));
        const again = log();
        canvas.log.length = 0;
        c.paint('b', draw('#222222'));
        canvas.log.length = 0;
        c.paint('a', draw('#111111'));
        console.log(JSON.stringify({ draws, a, repeat, same: again === log(), clears: again.includes('clearRect') }));
    """)
    assert got["repeat"] == got["a"]
    assert got["draws"] == 5
    assert got["same"] and got["clears"]


def test_a_card_stands_on_its_pivot_faces_the_camera_and_maps_hands():
    got = run_js(CANVAS + """
        const scene = new THREE.Scene();
        const camera = T3.cam(33);
        T3.place(camera, [2, 1.3, 8], [0, 1.3, 0]);
        camera.updateMatrixWorld();
        const c = T3.card(scene, { res: 1, contact: {} });
        c.place(camera, [0.5, 0.14, -0.3]);
        const sole = c.worldAt([T3.DESIGN.cx, T3.DESIGN.sole]);
        const point = c.worldAt([700, 400]);
        const back = c.designAt(camera, point);
        // a point elsewhere in depth lands on the design point the camera sees it through
        const far = new THREE.Vector3(...point).sub(camera.position).multiplyScalar(1.4).add(camera.position).toArray();
        const through = c.designAt(camera, far);
        const toCamera = new THREE.Vector3(0, 0, 1).transformDirection(c.mesh.matrixWorld);
        const flat = new THREE.Vector3(2 - 0.5, 0, 8.3).normalize();
        console.log(JSON.stringify({ sole, back, through, facing: toCamera.dot(flat), noInk: [c.mesh, c.caster, c.blob].map((o) => o.layers.isEnabled(T3.NOINK) && !o.layers.isEnabled(0)),
          blobY: c.blob.position.y, cut: [c.caster.material.map === c.mesh.material.map, c.caster.material.alphaTest, c.caster.material.colorWrite, c.caster.castShadow, c.mesh.castShadow, c.mesh.receiveShadow] }));
    """)
    assert got["sole"] == pytest.approx([0.5, 0.14, -0.3])
    assert got["back"] == pytest.approx([700, 400], abs=1e-6)
    assert got["through"] == pytest.approx([700, 400], abs=1e-6)
    assert got["facing"] == pytest.approx(1)
    assert all(got["noInk"])
    assert got["blobY"] == pytest.approx(0.152)
    # The shadow pass copies map and alphaTest from the caster's own material: without them a card casts a full rectangle.
    assert got["cut"] == [True, 0.5, False, True, False, True]


def test_a_figure_card_turns_world_hands_into_design_points():
    got = run_js(CANVAS + """
        const scene = new THREE.Scene();
        const camera = T3.cam(33);
        T3.place(camera, [0, 1.3, 8], [0, 1.3, 0]);
        camera.updateMatrixWorld();
        const f = T3.figureCard(scene, PLAIN, { res: 1, seed: 3 });
        const pos = [0, 0, 0];
        f.pose(camera, pos, { arms: { r: { world: [0.5, 1.1, 0], front: true } } });
        const log = f.card.canvas.log;
        const dots = log.filter((c) => c[0] === 'arc').map((c) => [c[1], c[2]]);
        const want = f.card.designAt(camera, [0.5, 1.1, 0]);
        const n = log.length;
        f.pose(camera, pos, { arms: { r: { world: [0.5, 1.1, 0], front: true } } });
        console.log(JSON.stringify({ hit: dots.some(([x, y]) => Math.abs(x - want[0]) < 0.01 && Math.abs(y - want[1]) < 0.01), steady: log.length === n }));
    """)
    assert got == {"hit": True, "steady": True}


def test_interior_presets_are_the_values_the_kit_used_to_override_and_unknown_values_are_refused():
    # Before #854 the kit's ink look built its interiors as overrides of day and golden. They moved into LOOK_LIGHTS: a kit cut
    # resolves to exactly the same light, so its pixels do not change.
    got = run_js("""
        const old = {
          'warm-interior': ['golden', { sunDir: [-4, 5, 7], fog: { near: 50, far: 380 }, lit: [1.45, 1.0, 0.6], cardTint: [1.0, 0.9, 0.78] }],
          'dim-interior': ['golden', { sunDir: [7, 5, 3], lit: [1.5, 1.08, 0.62], cardTint: [1.0, 0.9, 0.76], fog: { near: 50, far: 300 }, sky: { top: 0x4a3a60, mid: 0x8a6a70, horizon: 0xb08a6a } }],
          'bright-interior': ['day', { sunDir: [6, 6, 3], lit: [1.42, 1.34, 1.18], fog: { near: 60, far: 300 } }],
        };
        const same = Object.entries(old).map(([name, [base, over]]) => JSON.stringify(T3.resolveLight(name)) === JSON.stringify(T3.resolveLight(base, over)));
        let refused = '';
        try { T3.resolveLight('night', { sunn: [1, 1, 1] }); } catch (e) { refused = e.message; }
        console.log(JSON.stringify({ same, refused, keys: T3.LIGHT_KEYS, night: T3.resolveLight('night', { fog: { near: 5 } }).fog,
          everyKey: Object.values(T3.LOOK_LIGHTS).every((L) => JSON.stringify(Object.keys(L).sort()) === JSON.stringify([...T3.LIGHT_KEYS].sort())) }));
    """)
    assert got["same"] == [True, True, True]
    assert "unknown light value sunn" in got["refused"] and "sunDir" in got["refused"]
    assert got["everyKey"] and {"sunDir", "lit", "shadeCol", "cardTint", "sky", "fog", "grade"} <= set(got["keys"])
    assert got["night"] == {"near": 5, "far": 150}


def test_the_kit_ink_look_names_every_preset_by_its_light():
    module = (TOOL / "kit" / "looks" / "ink" / "module.js").read_text(encoding="utf-8")
    spec = json.loads((TOOL / "kit" / "looks" / "ink" / "module.json").read_text(encoding="utf-8"))
    presets = spec["params"]["preset"]["enum"]
    assert presets == ["day", "golden", "night", "warm-interior", "dim-interior", "bright-interior"]
    for name in presets:
        assert f"light: '{name}'" in module
    # light values live in src/look.js only
    assert "lit:" not in module and "cardTint" not in module


STAGE = """
    globalThis.TOON3D = { shot: { shot: 'a', frames: 30 }, w: 1080, h: 1920, fps: 30, scale: 1 };
    load(srcDir + '/stage.js');
"""


def test_a_painted_stage_can_leave_out_its_sky():
    got = run_js(STAGE + """
        const open = T3.makePaintedStage({ light: 'night' });
        const shut = T3.makePaintedStage({ light: 'night', sky: false });
        const tinted = T3.makePaintedStage({ light: 'night', sky: { top: 0x000000 } });
        const domes = (s) => s.children.filter((c) => c.isMesh).length;
        console.log(JSON.stringify({ open: [domes(open), !!open.userData.sky, open.background === null],
          shut: [domes(shut), shut.userData.sky === undefined, shut.background.getHex(), shut.fog.color.getHex()],
          tinted: tinted.userData.sky.material.uniforms.top.value.getHex() }));
    """)
    assert got["open"] == [1, True, True]
    # no dome: the background is the horizon colour, the same as the fog, so a gap in the walls reads as haze
    assert got["shut"] == [0, True, 0x2A3A6A, 0x2A3A6A]
    assert got["tinted"] == 0


def test_the_arm_width_widens_the_stick_arm_and_its_hand():
    got = run_js(CANVAS + """
        const widths = (outfit) => { const log = []; T3.drawFigure(new T3.Pen(fakeContext(log)), outfit, { seed: 2 }); return log; };
        const plain = widths(PLAIN), wide = widths({ ...PLAIN, armWidth: 10.4 });
        const u = 2 * 118 * 0.94 / 100;
        console.log(JSON.stringify({ same: JSON.stringify(plain) === picture({ ...PLAIN, armWidth: undefined }, { seed: 2 }), differs: JSON.stringify(plain) !== JSON.stringify(wide),
          lines: [plain, wide].map((log) => log.filter((c) => c[0] === 'set' && c[1] === 'lineWidth').map((c) => c[2])) }));
    """)
    assert got["same"] and got["differs"]
    plain, wide = (set(round(w, 3) for w in ws) for ws in got["lines"])
    # every width the default draws is still drawn, plus the doubled arm
    assert len(wide - plain) >= 1 and max(wide) > max(plain) * 0.99


def test_the_back_view_has_no_face_and_ignores_facing():
    got = run_js(CANVAS + """
        const back = (o, p) => picture(o, { seed: 2, view: 'back', ...p });
        console.log(JSON.stringify({
          noFace: back(PLAIN, { expr: 'shock' }) === back(PLAIN, { expr: 'smile', look: 1 }),
          noTurn: back(ROBED, { facing: 1 }) === back(ROBED, { facing: -1 }),
          differs: back(PLAIN, {}) !== picture(PLAIN, { seed: 2 }),
          walks: back(ROBED, { walk: 0.25 }) !== back(ROBED, { walk: 0 }),
          hair: back({ ...PLAIN, hair: '#aa3300' }, {}).includes('#aa3300'),
        }));
    """)
    assert got == {"noFace": True, "noTurn": True, "differs": True, "walks": True, "hair": True}


# b6076fc2a: tilting a card cannot move its sole or change how drawing-space points round trip.
def test_card_points_round_trip_for_every_tilt_and_camera_height():
    readings = run_js(CANVAS + """
        const scene = new THREE.Scene(), card = T3.card(scene, { res: 1 });
        const camera = new THREE.PerspectiveCamera(30, 9/16, 0.1, 60);
        const results = [];
        for (const y of [2, 5, 9]) for (const tilt of [0, 0.25, 0.5, 0.75, 1]) {
          T3.place(camera, [0, y, 6], [0, 0, 0]);
          camera.updateMatrixWorld();
          card.place(camera, [0, 0, 0], 1, { tilt });
          for (const point of [[325, 230], [700, 400], [420, 1000]]) {
            const back = card.designAt(camera, card.worldAt(point));
            results.push([y, tilt, point, back, card.worldAt([T3.DESIGN.cx, T3.DESIGN.sole])]);
          }
        }
        console.log(JSON.stringify(results));
    """)
    for y, tilt, point, back, sole in readings:
        assert back == pytest.approx(point, abs=1e-6), (y, tilt)
        assert sole == pytest.approx([0, 0, 0], abs=1e-9), (y, tilt)


def test_a_tilted_card_leans_back_to_face_a_camera_from_above():
    got = run_js(CANVAS + """
        const scene = new THREE.Scene();
        const camera = T3.cam(33);
        T3.place(camera, [0, 9, 6], [0, 0, 0]);
        camera.updateMatrixWorld();
        const c = T3.card(scene, { res: 1 });
        const normal = () => new THREE.Vector3(0, 0, 1).transformDirection(c.mesh.matrixWorld);
        const toCam = (pos) => { const mid = new THREE.Vector3(...c.worldAt([T3.DESIGN.cx, T3.DESIGN.h / 2])); return camera.position.clone().sub(mid).normalize(); };
        c.place(camera, [0, 0, 0]);
        const upright = [normal().y, normal().dot(toCam())];
        c.place(camera, [0, 0, 0], 1, { tilt: 1 });
        const full = normal().dot(toCam());
        const sole = c.worldAt([T3.DESIGN.cx, T3.DESIGN.sole]);
        const point = c.worldAt([700, 400]);
        const back = c.designAt(camera, point);
        c.place(camera, [0, 0, 0], 1, { tilt: 0.5 });
        const half = normal().dot(toCam());
        console.log(JSON.stringify({ upright, full, half, sole, back, casterUpright: c.caster.rotation.x }));
    """)
    assert got["upright"][0] == pytest.approx(0, abs=1e-9) and got["upright"][1] < 0.7
    assert got["full"] == pytest.approx(1, abs=0.01)
    assert got["upright"][1] < got["half"] < got["full"]
    # it still stands on its pivot, still maps design points both ways, and the shadow stays the upright figure's
    assert got["sole"] == pytest.approx([0, 0, 0], abs=1e-9)
    assert got["back"] == pytest.approx([700, 400], abs=1e-6)
    assert got["casterUpright"] == 0


# 351efb7e0: local -Y tracks the world-space target even when the orientation hint is parallel or opposite.
def test_aim_direction_survives_parallel_hints_and_rotated_parents():
    readings = run_js("""
        const directions = [[0,0,1], [0,0,-1], [1,0,0], [0,1,0], [1,2,-3], [-3,-1,2]];
        const readings = [];
        for (const xyz of directions) for (const angle of [0, 0.3, -1.2]) for (const sign of [-1, 1]) {
          const parent = new THREE.Group(), bone = new THREE.Group();
          parent.rotation.y = angle;
          parent.add(bone);
          parent.updateMatrixWorld(true);
          const dir = new THREE.Vector3(...xyz).normalize();
          T3.aimNegY(bone, dir, dir.clone().multiplyScalar(sign));
          const aimed = new THREE.Vector3(0,-1,0).transformDirection(bone.matrixWorld);
          readings.push([xyz, angle, sign, aimed.dot(dir)]);
        }
        console.log(JSON.stringify(readings));
    """)
    for direction, angle, sign, dot in readings:
        assert dot == pytest.approx(1, abs=1e-8), (direction, angle, sign)


def test_an_arm_aimed_at_its_own_shoulder_stays_finite_and_hangs():
    got = run_js("""
        const h = T3.makeHuman();
        const scene = new THREE.Scene();
        scene.add(h.root);
        h.root.updateMatrixWorld(true);
        const S = h.j.rSh.getWorldPosition(new THREE.Vector3());
        const pole = S.clone().add(new THREE.Vector3(0, 0, -1)), hint = new THREE.Vector3(0, 0, 1);
        const at = (o) => o.getWorldPosition(new THREE.Vector3()).toArray();
        const read = () => ({ q: [h.j.rSh, h.j.rEl].flatMap((o) => o.quaternion.toArray()), wrist: at(h.j.rWr), elbow: at(h.j.rEl) });
        T3.ikArm(h, 'r', S.clone(), pole, hint, 0.3, 0.3);
        const equal = read();
        T3.ikArm(h, 'r', S.clone(), pole, hint);
        const unequal = read();
        // a zero aim keeps what the bone had
        const g = new THREE.Group(), parent = new THREE.Group();
        parent.add(g);
        g.quaternion.set(0.1, 0.2, 0.3, 0.927).normalize();
        const before = g.quaternion.toArray();
        T3.aimNegY(g, new THREE.Vector3(0, 0, 0), hint);
        console.log(JSON.stringify({ equal, unequal, S: S.toArray(), kept: g.quaternion.toArray(), before }));
    """)
    import math
    for case in ("equal", "unequal"):
        assert all(math.isfinite(v) for v in got[case]["q"] + got[case]["wrist"])
    # a == b: the elbow goes where the pole (behind) says and the hand folds back onto the shoulder
    assert got["equal"]["elbow"][2] < got["S"][2] - 0.2
    # a != b: the shorter upper arm hangs the elbow below the shoulder and the forearm folds back up to it
    assert got["unequal"]["elbow"][1] < got["S"][1] - 0.2
    assert got["unequal"]["wrist"][1] > got["unequal"]["elbow"][1] + 0.2
    assert got["kept"] == pytest.approx(got["before"])


def test_a_run_hard_links_the_shared_files_into_every_page(tmp_path):
    scene = tmp_path / "scene.js"
    scene.write_text("// scene", encoding="utf-8")
    tex = tmp_path / "tex"
    tex.mkdir()
    (tex / "logo.png").write_bytes(b"png")
    store = render.stage_shared(tmp_path / "b" / "toon3d" / ".shared", scene, tex)
    plan = {"w": 1080, "h": 1920, "fps": 30}
    pages = [tmp_path / "b" / "toon3d" / name for name in ("a", "b")]
    for page in pages:
        render.write_page(page, plan, {"shot": page.name, "frames": 3}, scene, tex, 1.0, None, store)
    for rel in ("assets/vendor/three.min.js", "assets/fonts/Pretendard-Regular.otf", "src/stage.js", "scene.js", "tex/logo.png"):
        a, b = (page / rel for page in pages)
        assert a.is_file() and not a.is_symlink() and a.stat().st_ino == b.stat().st_ino == (store / rel).stat().st_ino
    # each page keeps its own config
    assert '"shot": "a"' in (pages[0] / "data" / "shot.js").read_text(encoding="utf-8")
    assert '"shot": "b"' in (pages[1] / "data" / "shot.js").read_text(encoding="utf-8")
