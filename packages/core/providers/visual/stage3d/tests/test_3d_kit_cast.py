"""The voxel cast in the toon3d kit, and the scene side of the continuity check (./fishcut 3d continuity).
The scene check runs the cuts' real modules in Node and compares each actor's report with the ledger. Each injected defect below
fails before it is fixed and passes after, and a fourth cast member needs no change to the check."""

import copy
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import wave
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
KIT = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "kit"
TOOL = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "toon3d"
TOON = TOOL / "kit"
EXAMPLE = TOON / "examples" / "vox-skit" / "cuts.json"
LEDGER = EXAMPLE.with_name("continuity.json")
THREE = ROOT / "packages" / "core" / "templates" / "compositions" / "product-stage" / "assets" / "vendor" / "three.min.js"
MOTION = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "third_party" / "quaternius-ual"
NODE = shutil.which("node")
# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
HF_BIN = ROOT / "packages" / "core" / "providers" / "visual" / "hyperframes" / "node_modules" / ".bin" / "hyperframes"
needs_node = pytest.mark.skipif(not NODE, reason="node is not on PATH")
needs_hf = pytest.mark.skipif(not HF_BIN.is_file() or not os.path.exists(FFMPEG), reason="needs the pinned HyperFrames and ffmpeg")


def cli(*args, toon=None):
    env = dict(os.environ)
    env.pop("FISHCUT_3D_KIT", None)
    env.pop("FISHCUT_3D_TOON3D_KIT", None)
    if toon:
        env["FISHCUT_3D_TOON3D_KIT"] = str(toon)
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], capture_output=True, text=True, env=env)


def cuts():
    return json.loads(EXAMPLE.read_text(encoding="utf-8"))


def motion(data, cut, actor):
    c = next(c for c in data["cuts"] if c["id"] == cut)
    return next(a for a in c["actors"] if a["id"] == actor)["params"]["motion"]


def write(tmp_path, data, name="cuts.json", ledger=None):
    path = tmp_path / name
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    shutil.copy2(LEDGER, tmp_path / "continuity.json") if ledger is None else (tmp_path / "continuity.json").write_text(json.dumps(ledger), encoding="utf-8")
    return path


# ---------------------------------------------------------------- the scene check


@needs_node
def test_the_example_matches_its_ledger():
    done = cli("continuity", str(EXAMPLE))
    assert done.returncode == 0, done.stdout + done.stderr
    assert done.stdout.strip().endswith("4 cuts match continuity.json")


def lit_after_off(d):
    motion(d, "s4", "codey").update(power=1, power_end=1)


def wrong_gaze(d):
    motion(d, "s3", "aiden").update(look="laptop_screen")


def missing_speaker(d):
    motion(d, "s4", "clawd").update(talk=[])


def stray_speaker(d):
    motion(d, "s3", "aiden").update(talk=[[0.2, 0.9]])


def wrong_place(d):
    motion(d, "s1", "codey").update(place="desk_front")


def extra_actor(d):
    next(c for c in d["cuts"] if c["id"] == "s3")["actors"].append({"id": "clawd", "prop": "clawd", "motion": "perform", "params": {"motion": {"place": "desk_front"}}})


@needs_node
@pytest.mark.parametrize("breaks, kind, message", [
    (lit_after_off, "state", "codey.power is 1 at frame 0; the ledger says 0"),
    (lit_after_off, "state", "codey is off by the ledger and still lit at frame 0"),
    (wrong_gaze, "gaze", "aiden is "),
    (missing_speaker, "speakers", "clawd is a listed speaker and never speaks in the scene"),
    (stray_speaker, "speakers", "aiden speaks at frame"),
    (wrong_place, "place", "codey stands "),
    (extra_actor, "cast", "clawd is in the scene and not in the ledger cut's cast [aiden]"),
], ids=lambda x: x.__name__ if callable(x) else None)
def test_an_injected_defect_fails_and_the_fixed_cuts_pass(tmp_path, breaks, kind, message):
    broken = cuts()
    breaks(broken)
    done = cli("continuity", str(write(tmp_path, broken)), "--json")
    assert done.returncode == 1, done.stdout + done.stderr
    fails = json.loads(done.stdout)["fails"]
    assert any(f["kind"] == kind and message in f["msg"] for f in fails), fails
    fixed = cli("continuity", str(write(tmp_path, cuts())))
    assert fixed.returncode == 0, fixed.stdout


@needs_node
def test_a_ledger_problem_stops_before_the_scene(tmp_path):
    led = json.loads(LEDGER.read_text(encoding="utf-8"))
    next(c for c in led["cuts"] if c["id"] == "s4")["state"]["codey"]["power"] = 1
    done = cli("continuity", str(write(tmp_path, cuts(), ledger=led)))
    assert done.returncode == 1
    assert "FAIL  ledger  cut s4: codey.power is 1 at the start" in done.stdout and "the scene is not checked" in done.stdout


@needs_node
def test_a_cut_the_ledger_does_not_have_is_named(tmp_path):
    d = cuts()
    d["cuts"][0]["id"] = "s0"
    done = cli("continuity", str(write(tmp_path, d)), "--json")
    fails = json.loads(done.stdout)["fails"]
    assert {"cut": "s0", "kind": "ledger", "msg": "the ledger has no cut with this id: write the cut in the ledger before making it"} in fails


PIP = """// A test-only fourth member: a block character registered as data.
function build(kit) {
  const T3 = kit.T3;
  if (!T3.cast.members().includes('pip')) {
    T3.cast.member('pip', { turn: 'body', make: (scene) => T3.cast.blockActor(scene, T3.vox.makeClawd(), { eye: 0.75, set: (c, f, s, m) => c.set({ blink: s.blink, sy: m.sy }) }) });
  }
  return T3.cast.spawn('pip', kit.scene);
}
"""


@needs_node
def test_a_fourth_member_is_checked_by_the_same_code(tmp_path):
    toon = tmp_path / "toon"
    shutil.copytree(TOON, toon)
    (toon / "props" / "pip").mkdir()
    meta = json.loads((TOON / "props" / "clawd" / "module.json").read_text(encoding="utf-8"))
    meta.update(id="pip", name={"ko": "핍", "en": "Pip"})
    (toon / "props" / "pip" / "module.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (toon / "props" / "pip" / "module.js").write_text(PIP, encoding="utf-8")
    d = cuts()
    s1 = d["cuts"][0]
    s1["actors"].append({"id": "pip", "prop": "pip", "motion": "perform", "params": {"motion": {"place": "desk_front", "look": "codey", "talk": [[0.5, 1.0]]}}})
    led = json.loads(LEDGER.read_text(encoding="utf-8"))
    led["cast"]["pip"] = {"src": "script"}
    led["initial"]["pip.place"] = {"v": "desk_front", "src": "script"}
    c1 = led["cuts"][0]
    c1["cast"].append("pip")
    c1["gaze"]["pip"] = {"target": "codey", "src": "script"}
    c1["speakers"].append("pip")
    c1["visible"].append("pip")
    led["initial"]["clawd.place"]["v"] = "keyboard"  # pip takes the desk front; clawd waits on the keys
    led["places"]["keyboard"] = {"src": "script"}
    for c in led["cuts"]:
        if "clawd" in c.get("state", {}):
            c["state"]["clawd"]["place"] = "keyboard"
    motion(d, "s4", "clawd").update(place="keyboard")
    done = cli("continuity", str(write(tmp_path, d, ledger=led)), toon=toon)
    assert done.returncode == 0, done.stdout + done.stderr
    s1["actors"][-1]["params"]["motion"]["look"] = "camera"
    done = cli("continuity", str(write(tmp_path, d, ledger=led)), "--json", toon=toon)
    assert any(f["kind"] == "gaze" and f["msg"].startswith("pip is ") for f in json.loads(done.stdout)["fails"])
    check = (TOOL / "continuity.js").read_text(encoding="utf-8")
    assert not re.search(r"clawd|codey|aiden", check, re.I), "the scene check reads names from the ledger and the actors only"


# ---------------------------------------------------------------- the cast's own rules


HARNESS = """
globalThis.window = globalThis;
const noop = () => {};
const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop: noop }) : k === 'measureText' ? () => ({ width: 10 }) : noop), set: (t, k, v) => { t[k] = v; return true; } });
const canvas = () => ({ width: 1, height: 1, style: {}, getContext: () => ctx2d });
globalThis.document = { createElement: canvas, createElementNS: canvas };
const fs = require('fs');
const load = (f) => (0, eval)(fs.readFileSync(f, 'utf8'));
const [threeFile, srcDir, motionFile] = process.argv.slice(-3);
load(threeFile);
for (const f of ['anim', 'textures', 'materials', 'human', 'props', 'toon2d', 'paint', 'ink', 'look', 'cards', 'vox', 'vox_room']) load(srcDir + '/' + f + '.js');
load(motionFile);
for (const f of ['vox_body', 'vox_cast']) load(srcDir + '/' + f + '.js');
const T3 = window.Toon3D, THREE = window.THREE, cast = T3.cast;
"""


def run_js(body):
    if not NODE:
        pytest.skip("node is not installed")
    out = subprocess.run([NODE, "-e", HARNESS + body, "--", str(THREE), str(TOOL / "src"), str(MOTION / "motion.js")], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


def test_three_members_and_a_fourth_needs_make_and_a_turn():
    got = run_js("""
        let refused = '';
        try { cast.member('pip', { make: () => ({}) }); } catch (e) { refused = e.message; }
        console.log(JSON.stringify({ members: cast.members(), refused }));
    """)
    assert got["members"] == ["clawd", "codey", "aiden"]
    assert "needs make() and turn 'head' or 'body'" in got["refused"]


def test_voice_power_and_blinks_are_functions_of_the_frame():
    got = run_js("""
        const env = cast.levels({ envelope: [[0, 0], [1, 1]], frames: 31, fps: 30 });
        const talk = cast.levels({ talk: [[0.5, 1.0]], frames: 45, fps: 30, seed: 2 });
        const again = cast.levels({ talk: [[0.5, 1.0]], frames: 45, fps: 30, seed: 2 });
        const silent = cast.hops(new Float32Array(30));
        const hop = cast.hops(talk, 2);
        const p = { from: 1, to: 0, at: 10, frames: 7 };
        const up = { from: 0, to: 1, at: 10, frames: 10 };
        const blinks = Array.from({ length: 300 }, (_, f) => cast.blinkAt(f, 3));
        const backward = Array.from({ length: 300 }, (_, f) => cast.blinkAt(299 - f, 3)).reverse();
        console.log(JSON.stringify({
          mid: env[15], last: env[30],
          before: Math.max(...talk.slice(0, 14)), during: Math.max(...talk.slice(15, 31)), after: Math.max(...talk.slice(32)),
          same: JSON.stringify(Array.from(talk)) === JSON.stringify(Array.from(again)),
          silent: Math.max(...silent.y, ...silent.sq.map(Math.abs)), lifts: Math.max(...hop.y),
          power: [9, 10, 13, 16, 17, 30].map((f) => cast.powerAt(f, p)),
          wake: [9, 15, 20].map((f) => cast.powerAt(f, up)),
          blinks: blinks.filter(Boolean).length, order: JSON.stringify(blinks) === JSON.stringify(backward),
        }));
    """)
    assert got["mid"] == pytest.approx(0.5, abs=1e-6) and got["last"] == pytest.approx(1)
    assert got["before"] == 0 and got["during"] > 0.3 and got["after"] == 0 and got["same"]
    assert got["silent"] == 0 and 0 < got["lifts"] <= 0.05
    assert got["power"][0] == 1 and got["power"][1] == 1 and got["power"][-2:] == [0, 0] and 0 < got["power"][3] < 1
    assert got["wake"][0] == 0 and 0 < got["wake"][1] < 1 and got["wake"][2] == 1
    assert got["blinks"] % 4 == 0 and got["blinks"] >= 4 * 50 // 30 and got["order"]


def test_an_unknown_gaze_target_throws_instead_of_looking_at_nothing():
    got = run_js("""
        cast.reset();
        cast.setAnchors({ desk: { pos: [0, 0.76, 0] } });
        let msg = '';
        try { cast.point('shelf', new THREE.PerspectiveCamera()); } catch (e) { msg = e.message; }
        console.log(JSON.stringify({ msg, desk: cast.point('desk', null) }));
    """)
    assert got["desk"] == [0, 0.76, 0]
    assert 'nothing called "shelf"' in got["msg"] and "anchors: desk" in got["msg"]


def test_the_voxel_files_hold_no_clock_and_draw_text_only_in_pretendard():
    banned = re.compile(r"Math\.random|Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame|new Date")
    for name in ("vox.js", "vox_room.js", "vox_body.js", "vox_cast.js"):
        text = (TOOL / "src" / name).read_text(encoding="utf-8")
        assert not banned.search(text), name
        for font in re.findall(r"\.font = `([^`]+)`", text):
            assert font.endswith("px Pretendard"), f"{name}: {font}"


def test_the_motion_clips_keep_their_license_and_source():
    assert "CC0 1.0 Universal" in (MOTION / "LICENSE.txt").read_text(encoding="utf-8")
    source = (MOTION / "SOURCE.md").read_text(encoding="utf-8")
    assert "Sitting_Idle_Loop" in source and "cc73fc4e495b82958207316596317a3f40b9fa38065bde1027937452da537724" in source
    assert (MOTION / "motion.js").read_text(encoding="utf-8").startswith("window.BODY_MOTION = ")
    assert "packages/core/providers/visual/stage3d/third_party/quaternius-ual/motion.js" in (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")


# ---------------------------------------------------------------- voice envelope


def test_a_voice_envelope_has_one_point_per_frame_and_follows_the_voice(tmp_path):
    rate = 16000
    wav = tmp_path / "v.wav"
    with wave.open(str(wav), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = bytearray()
        for i in range(rate):  # one second: silence, a tone from 0.3 to 0.6 s, silence
            v = 0.5 * math.sin(2 * math.pi * 220 * i / rate) if 0.3 <= i / rate < 0.6 else 0.0
            frames += struct.pack("<h", int(v * 32767))
        w.writeframes(bytes(frames))
    done = subprocess.run([sys.executable, str(TOOL / "voice_envelope.py"), str(wav), "--fps", "30", "--start", "0.1"], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    pts = json.loads(done.stdout)
    assert len(pts) == 27 and pts[0][0] == 0 and pts[1][0] == pytest.approx(1 / 30, abs=1e-4)
    level = {round(t * 30): v for t, v in pts}
    # frame 9 after the 0.1 s start is 0.4 s into the recording, inside the tone; frame 25 is 0.93 s, after it
    assert level[0] == 0 and level[9] == pytest.approx(1, abs=0.01) and level[25] == 0
    bad = subprocess.run([sys.executable, str(TOOL / "voice_envelope.py"), str(tmp_path / "none.wav")], capture_output=True, text=True)
    assert bad.returncode == 2


# ---------------------------------------------------------------- the example renders


@needs_hf
def test_the_voxel_example_renders_a_still_of_every_cut(tmp_path):
    data = {**cuts(), "w": 136, "h": 240}
    path = tmp_path / "small.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    done = cli("render", str(path), "--out", str(tmp_path / "o"), "--build", str(tmp_path / "b"), "--stills", "0.9")
    assert done.returncode == 0, done.stderr[-800:]
    made = {p.parent.name for p in (tmp_path / "b" / "stills").rglob("0.9.png")}
    assert made == {c["id"] for c in data["cuts"]}
