"""What the toon3d kit gained from the Clone Instagram skit (#951): a project's own module folders beside the kit's, a stage's
moving set pieces handed to the actors, the vox-room's time of day, doorway and hallway, laptop lid, trackpad and live screen,
a chair of its own, a standing and walking Aiden who reaches for things, and props that hang on a cast member. Every new value
defaults to what the kit did before, so the existing examples render the same."""

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
KIT = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "kit"
TOOL = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "toon3d"
TOON = TOOL / "kit"
UAL = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "third_party" / "quaternius-ual"
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(not NODE, reason="node is not on PATH")


def cli(*args):
    env = dict(os.environ)
    env.pop("FISHCUT_3D_KIT", None)
    env.pop("FISHCUT_3D_TOON3D_KIT", None)
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], capture_output=True, text=True, env=env, timeout=600)


def write(tmp_path, data, name="cuts.json"):
    path = tmp_path / name
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path


def room_cut(cid="c", frames=30, stage=None, actors=None, camera=None):
    return {
        "id": cid, "frames": frames, "look": "vox", "stage": "vox-room", "camera": "hold",
        "params": {"stage": stage or {}, "camera": camera or {"fov": 44, "x": 1.35, "y": 1.6, "z": 1.45, "look_x": 0.15, "look_y": 0.95, "look_z": -0.4}},
        "actors": actors if actors is not None else [{"id": "aiden", "prop": "aiden", "motion": "perform", "params": {"motion": {"place": "seat", "look": "laptop_screen", "seed": 3}}}],
    }


def project_prop(folder, mid="sign-board", code=None):
    """A project's own prop folder, laid out like the kit's."""
    d = folder / "props" / mid
    d.mkdir(parents=True)
    (d / "module.json").write_text(json.dumps({
        "id": mid, "kind": "prop", "name": {"ko": "표지판", "en": "Sign board"},
        "description": {"ko": "프로젝트 전용 소품", "en": "A prop of the project's own"},
        "size": {"w": 0.4, "d": 0.05, "h": 0.3}, "provides": ["set-piece"], "params": {},
    }, ensure_ascii=False), encoding="utf-8")
    (d / "module.js").write_text(code or (
        "function build(kit) {\n  const m = new kit.THREE.Mesh(new kit.THREE.BoxGeometry(0.4, 0.3, 0.05), new kit.THREE.MeshBasicMaterial());\n"
        "  kit.scene.add(m);\n  return m;\n}\n"), encoding="utf-8")
    mo = folder / "motions" / "place-at"
    mo.mkdir(parents=True, exist_ok=True)
    (mo / "module.json").write_text(json.dumps({
        "id": "place-at", "kind": "motion", "name": {"ko": "자리에 둠", "en": "Placed"},
        "description": {"ko": "소품을 x, z에 둔다", "en": "Puts the prop at x, z"},
        "params": {"x": {"type": "number", "default": 0, "min": -10, "max": 10, "label": {"ko": "x", "en": "x"}},
                   "z": {"type": "number", "default": 0, "min": -10, "max": 10, "label": {"ko": "z", "en": "z"}}},
    }, ensure_ascii=False), encoding="utf-8")
    (mo / "module.js").write_text("function build(kit, p) {\n  const m = kit.spawn();\n  m.position.set(p.x, 1.2, p.z);\n  return () => {};\n}\n", encoding="utf-8")
    return d


def scene_report(tmp_path, data, script):
    """Run a few lines of JS against each built cut in the pixel-free runner and return what they print as JSON."""
    path = write(tmp_path, data)
    probe = tmp_path / "probe.js"
    probe.write_text(script, encoding="utf-8")
    done = subprocess.run([sys.executable, "-I", "-c", PROBE, str(KIT), str(path), str(probe)], capture_output=True, text=True, timeout=600)
    assert done.returncode == 0, done.stdout + done.stderr
    return json.loads(done.stdout.strip().splitlines()[-1])


# Builds the cuts with the kit's own scene runner (the one continuity.js and overlap.js use) and runs a probe on each:
# probe.js defines probe({ built, T3, THREE, cut }) and returns something JSON.
PROBE = r"""
import json, subprocess, sys, tempfile
from pathlib import Path
kit_dir, cuts_path, probe = sys.argv[1:4]
sys.path.insert(0, kit_dir)
import cli
k = cli.kit_for(Path(cuts_path))
data = k.resolve_file(json.loads(Path(cuts_path).read_text()))
reg = k.registries["toon3d"]
render = cli._module("toon3d_render", cli.TOON3D / "render.py")
with tempfile.TemporaryDirectory() as d:
    scene = Path(d) / "kit-scene.js"
    scene.write_text(cli.toon3d_scene(reg, data["cuts"]))
    src = [str(render.THIRD_PARTY.get(n, cli.TOON3D / "src" / n)) for n in render.SOURCES if n != "stage.js"]
    js = Path(d) / "run.js"
    js.write_text('''
const fs = require('fs');
const R = require(%r);
const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const libs = [fs.readFileSync(job.three, 'utf8'), ...job.src.map((p) => fs.readFileSync(p, 'utf8'))];
const kitScene = fs.readFileSync(job.scene, 'utf8');
const probe = new Function('return ' + fs.readFileSync(job.probe, 'utf8'))();
const out = {};
for (const cut of job.cuts) {
  const sb = R.page(libs);
  const b = R.buildCut(sb, kitScene, cut, { fps: job.fps, w: job.w, h: job.h });
  out[cut.id] = probe({ built: b.built, T3: b.T3, THREE: b.THREE, cut });
}
console.log(JSON.stringify(out));
''' % str(cli.TOON3D / "scene_runner.js"))
    job = Path(d) / "job.json"
    job.write_text(json.dumps({"three": str(render.THREE_BUNDLE), "src": src, "scene": str(scene), "fps": data["fps"], "w": data["w"], "h": data["h"], "cuts": data["cuts"], "probe": probe}))
    done = subprocess.run(["node", str(js), str(job)], capture_output=True, text=True)
    sys.stderr.write(done.stderr)
    print(done.stdout.strip().splitlines()[-1] if done.stdout.strip() else "")
    sys.exit(done.returncode)
"""


# ---------------------------------------------------------------- 1. a project's module folders beside the kit's


def test_a_cuts_file_adds_its_own_module_folder_without_replacing_the_kit(tmp_path):
    project_prop(tmp_path / "modules")
    data = {"modules": ["modules"], "cuts": [room_cut(actors=[
        {"id": "aiden", "prop": "aiden", "motion": "perform", "params": {"motion": {"place": "seat", "seed": 3}}},
        {"id": "sign", "prop": "sign-board", "motion": "place-at"},
    ])]}
    done = cli("render", str(write(tmp_path, data)), "--out", str(tmp_path / "out"), "--dry-run")
    assert done.returncode == 0, done.stdout + done.stderr
    plan = json.loads(done.stdout)
    assert [a["prop"] for a in plan["shots"][0]["opts"]["actors"]] == ["aiden", "sign-board"]


def test_without_the_modules_key_a_project_module_is_unknown(tmp_path):
    project_prop(tmp_path / "modules")
    data = {"cuts": [room_cut(actors=[{"id": "sign", "prop": "sign-board", "motion": "place-at"}])]}
    done = cli("render", str(write(tmp_path, data)), "--out", str(tmp_path / "out"), "--dry-run")
    assert done.returncode == 2
    assert "sign-board" in done.stderr


@pytest.mark.parametrize("modules, message", [
    ("modules", "modules is a list of folders"),
    (["missing"], "no module folder"),
    ([7], "modules is a list of folders"),
])
def test_a_bad_modules_key_is_refused(tmp_path, modules, message):
    data = {"modules": modules, "cuts": [room_cut()]}
    done = cli("render", str(write(tmp_path, data)), "--out", str(tmp_path / "out"), "--dry-run")
    assert done.returncode == 2
    assert message in done.stderr, done.stderr


def test_a_project_module_may_not_take_a_kit_id(tmp_path):
    project_prop(tmp_path / "modules", mid="codey")
    data = {"modules": ["modules"], "cuts": [room_cut()]}
    done = cli("render", str(write(tmp_path, data)), "--out", str(tmp_path / "out"), "--dry-run")
    assert done.returncode == 1
    assert "props/codey" in done.stderr and "already" in done.stderr, done.stderr


def test_a_broken_project_module_is_named(tmp_path):
    d = project_prop(tmp_path / "modules")
    (d / "module.js").write_text("// no entry\n", encoding="utf-8")
    data = {"modules": ["modules"], "cuts": [room_cut()]}
    done = cli("render", str(write(tmp_path, data)), "--out", str(tmp_path / "out"), "--dry-run")
    assert done.returncode == 1
    assert "sign-board" in done.stderr, done.stderr


def test_list_and_check_take_the_same_folders(tmp_path):
    project_prop(tmp_path / "modules")
    listed = cli("list", "--kind", "prop", "--backend", "toon3d", "--modules", str(tmp_path / "modules"))
    assert listed.returncode == 0, listed.stderr
    assert re.search(r"^prop +sign-board ", listed.stdout, re.M)
    assert "sign-board" not in cli("list", "--kind", "prop", "--backend", "toon3d").stdout
    assert cli("check", "--modules", str(tmp_path / "modules")).returncode == 0


@needs_node
def test_the_scene_checks_read_the_project_modules_too(tmp_path):
    project_prop(tmp_path / "modules")
    data = {"modules": ["modules"], "cuts": [room_cut(actors=[
        {"id": "aiden", "prop": "aiden", "motion": "perform", "params": {"motion": {"place": "seat", "seed": 3}}},
        {"id": "sign", "prop": "sign-board", "motion": "place-at", "params": {"motion": {"x": 2.5, "z": 1.5}}},
    ])]}
    done = cli("overlap", str(write(tmp_path, data)), "--step", "10")
    assert done.returncode == 0, done.stdout + done.stderr


# ---------------------------------------------------------------- 2. the vox-room: time of day, doorway, trackpad, lid, live screen

DOOR = TOON / "examples" / "vox-door"


def stage_params():
    return json.loads((TOON / "stages" / "vox-room" / "module.json").read_text(encoding="utf-8"))["params"]


def test_every_new_room_value_defaults_to_the_room_as_it_was():
    p = stage_params()
    assert (p["time"]["default"], p["door"]["default"], p["trackpad"]["default"], p["screen"]["default"]) == ("dusk", "none", False, "lit")
    assert p["time"]["enum"] == ["dusk", "day", "night"] and p["door"]["enum"] == ["none", "closed", "open"] and "live" in p["screen"]["enum"]


SET_PROBE = """({ built, T3, THREE, cut }) => {
  const scene = built.scene;
  const names = new Set();
  scene.traverse((o) => { if (o.userData && o.userData.collider) names.add(o.userData.collider); });
  const lights = [];
  scene.traverse((o) => { if (o.isLight) lights.push(o.type); });
  return { names: [...names].sort(), lights: lights.length, anchors: T3.cast.anchorNames().sort() };
}"""


@needs_node
def test_the_default_room_has_no_door_hall_or_trackpad(tmp_path):
    got = scene_report(tmp_path, {"cuts": [room_cut()]}, SET_PROBE)["c"]
    assert not {"door_leaf", "hall", "hall_floor", "door_frame", "trackpad"} & set(got["names"])
    assert "door" not in got["anchors"] and "trackpad" not in got["anchors"]


@needs_node
@pytest.mark.parametrize("time", ["day", "night"])
def test_a_room_with_a_door_has_a_hallway_and_the_door_places(tmp_path, time):
    got = scene_report(tmp_path, {"cuts": [room_cut(stage={"time": time, "door": "closed", "trackpad": True})]}, SET_PROBE)["c"]
    assert {"door_leaf", "hall", "hall_floor", "door_frame", "trackpad", "laptop_lid", "wall"} <= set(got["names"])
    assert {"door", "door_knob", "door_knob_hall", "hall_door", "doorway", "hall", "trackpad"} <= set(got["anchors"])


PIECES_PROBE = """({ built, T3, THREE, cut }) => {
  const set = built.set;
  const out = { keys: Object.keys(set).sort() };
  if (set.door) {
    const shut = set.door.knob('room');
    set.door.set(1);
    const open = set.door.knob('room');
    out.knobMoved = Math.hypot(open[0] - shut[0], open[2] - shut[2]);
    out.knobShutZ = shut[2];
    out.openYaw = set.door.group.rotation.y;
  }
  if (set.lid) {
    const lights = [];
    built.scene.traverse((o) => { if (o.isLight && o.intensity > 0) lights.push(o); });
    const before = lights.map((l) => l.intensity);
    set.lid.set(1);
    out.lidX = set.lid.group.rotation.x;
    out.dimmed = lights.filter((l, i) => l.intensity < before[i] - 1e-9).length;
  }
  if (set.screen) out.screen = [set.screen.canvas.width, set.screen.canvas.height, typeof set.screen.g.fillRect, !!set.screen.tex.isTexture];
  return out;
}"""


@needs_node
def test_the_room_hands_its_moving_pieces_to_the_actors(tmp_path):
    got = scene_report(tmp_path, {"cuts": [room_cut(stage={"door": "closed", "screen": "live"})]}, PIECES_PROBE)["c"]
    assert got["keys"] == ["door", "lid", "screen"]
    assert got["knobMoved"] > 0.5 and got["knobShutZ"] < 3.4 and abs(got["openYaw"] + 1.6) < 1e-6  # it swings out into the hall
    assert abs(got["lidX"] - 1.535) < 1e-6 and got["dimmed"] >= 1  # shut on the base; the screen's own light goes out with it
    assert got["screen"] == [1664, 992, "function", True]


@needs_node
def test_a_room_without_a_door_hands_only_its_lid(tmp_path):
    got = scene_report(tmp_path, {"cuts": [room_cut()]}, PIECES_PROBE)["c"]
    assert got["keys"] == ["lid"]


@needs_node
def test_an_open_door_starts_open(tmp_path):
    probe = "({ built }) => built.set.door.group.rotation.y"
    assert abs(scene_report(tmp_path, {"cuts": [room_cut(stage={"door": "open"})]}, probe)["c"] + 1.6) < 1e-6


# ---------------------------------------------------------------- 3. a chair of its own, and props a cast member wears


@needs_node
def test_a_chair_stands_at_a_place_or_a_point(tmp_path):
    probe = """({ built, T3 }) => {
      const out = [];
      built.scene.traverse((o) => { if (o.userData && o.userData.collider === 'chair') out.push([...o.position.toArray().map((v) => +v.toFixed(3)), +o.rotation.y.toFixed(3)]); });
      return out;
    }"""
    actors = lambda motion: [{"id": "chair", "prop": "chair", "motion": "fixed", "params": {"motion": motion}}]
    got = scene_report(tmp_path, {"cuts": [room_cut("a", actors=actors({"at_x": 1.0, "at_z": 0.5, "yaw": 90})), room_cut("b", actors=actors({"place": "seat_back"}))]}, probe)
    assert got["a"] == [[1.0, 0.0, 0.5, round(3.141592653589793 / 2, 3)]]
    assert got["b"] == [[-0.22, 0.0, 0.3, round(3.141592653589793 + 0.75, 3)]]


def test_a_fixed_piece_at_an_unknown_place_says_which_places_there_are(tmp_path):
    if not NODE:
        pytest.skip("node is not on PATH")
    data = {"cuts": [room_cut(actors=[{"id": "chair", "prop": "chair", "motion": "fixed", "params": {"motion": {"place": "garden"}}}])]}
    done = cli("overlap", str(write(tmp_path, data)), "--step", "30")
    assert done.returncode == 2
    assert 'no place "garden"' in done.stderr and "seat_back" in done.stderr


WEAR_PROBE = """({ built, T3, THREE }) => {
  const clawd = T3.cast.find('clawd');
  built.update(0);
  let badge = null;
  clawd.root.traverse((o) => { if (o.userData && o.userData.collider === 'badge') badge = o; });
  const at0 = badge ? badge.getWorldPosition(new THREE.Vector3()).toArray() : null;
  return { report: clawd.report().badge, under: !!badge, at0 };
}"""


def badge_cut(worn):
    return room_cut(actors=[
        {"id": "clawd", "prop": "clawd", "motion": "perform", "params": {"motion": {"place": "desk_spot", "seed": 5}}},
        {"id": "badge", "prop": "badge", "motion": "wear", "params": {"prop": {"text": "TEST"}, "motion": {"on": "clawd", "worn": worn, "height": 0.82, "scale": 1.3}}},
    ])


@needs_node
def test_a_worn_badge_hangs_on_the_body_and_the_report_says_so(tmp_path):
    on = scene_report(tmp_path, {"cuts": [badge_cut(True)]}, WEAR_PROBE)["c"]
    assert on["under"] and on["report"] == "on"
    assert abs(on["at0"][0] - 0.62) < 0.05 and abs(on["at0"][2] + 0.55) < 0.2 and on["at0"][1] > 0.76  # on Clawd at desk_spot, above the desk
    off = scene_report(tmp_path, {"cuts": [badge_cut(False)]}, WEAR_PROBE)["c"]
    assert not off["under"] and off["report"] == "off"


@needs_node
def test_the_ledger_catches_a_badge_that_should_be_on(tmp_path):
    data = json.loads((DOOR / "cuts.json").read_text(encoding="utf-8"))
    for c in data["cuts"]:
        for a in c["actors"]:
            if a["motion"] == "wear":
                a["params"]["motion"]["worn"] = False
    path = write(tmp_path, data)
    shutil.copy(DOOR / "continuity.json", tmp_path / "continuity.json")
    done = cli("continuity", str(path))
    assert done.returncode == 1
    assert re.search(r"FAIL +w1 +state +.*badge", done.stdout), done.stdout


def test_a_badge_says_no_words_of_its_own():
    p = json.loads((TOON / "props" / "badge" / "module.json").read_text(encoding="utf-8"))["params"]
    assert p["text"]["default"] == ""


# ---------------------------------------------------------------- 4. Aiden stands, walks and reaches


def test_the_walk_clip_keeps_its_source_and_license():
    walk = (UAL / "walk.js").read_text(encoding="utf-8")
    assert walk.startswith("window.WALK_MOTION = ")
    data = json.loads(walk.removeprefix("window.WALK_MOTION = ").rstrip().removesuffix(";"))
    assert data["clip"] == "Walk_Loop" and data["frames"] == len(data["pos"]) == 40 and len(data["joints"]) == 11
    source = (UAL / "SOURCE.md").read_text(encoding="utf-8")
    assert "Walk_Loop" in source and "walk.js" in source and "cc73fc4e495b82958207316596317a3f40b9fa38065bde1027937452da537724" in source
    assert "quaternius-ual/motion.js`와 `walk.js`" in (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")


def test_the_page_loads_the_walk_after_the_body():
    spec = __import__("importlib.util").util.spec_from_file_location("toon3d_render_gaps", TOOL / "render.py")
    render = __import__("importlib.util").util.module_from_spec(spec)
    spec.loader.exec_module(render)
    s = render.SOURCES
    assert s.index("vox_cast.js") < s.index("ual_walk.js") < s.index("vox_walk.js") < s.index("stage.js")
    assert render.THIRD_PARTY["ual_walk.js"] == UAL / "walk.js"


def test_every_new_aiden_value_defaults_to_the_seated_aiden():
    p = json.loads((TOON / "props" / "aiden" / "module.json").read_text(encoding="utf-8"))["params"]
    assert p["stand"]["default"] is False and p["pad"]["default"] is False
    assert p["path"]["default"] == [] and p["swipes"]["default"] == []
    assert all(p[k]["default"] == -99 for k in ("rise_at", "lid_at", "door_open_at", "door_close_at", "hands_back_at", "push_at", "turn_at", "look_at"))


AIDEN_PROBE = """({ built, T3, THREE, cut }) => {
  const a = T3.cast.find('aiden');
  const b = a.body;
  const hand = (side) => b.arms[side].hand.getWorldPosition(new THREE.Vector3());
  const foot = (key) => b.arms[key].shoe.getWorldPosition(new THREE.Vector3());
  const at = (t) => {
    built.update(t);
    const r = a.report();
    return { root: b.root.position.toArray(), pos: r.pos, R: hand('R').toArray(), L: hand('L').toArray(),
             knobHall: built.set.door ? built.set.door.knob('hall') : null, knobRoom: built.set.door ? built.set.door.knob('room') : null,
             lid: built.set.lid ? built.set.lid.k : null, door: built.set.door ? -built.set.door.group.rotation.y / 1.6 : null,
             feet: [foot('legL').y, foot('legR').y], chair: (() => { let c = null; built.scene.traverse((o) => { if (o.userData && o.userData.collider === 'chair' && o.visible) c = o.position.toArray(); }); return c; })(),
             heads: (() => { let n = 0; b.head.traverse((o) => { if (o.isMesh) n++; }); return n; })() };
  };
  return (cut.probe_t || [0]).map(at);
}"""


def door_cut(cid):
    data = json.loads((DOOR / "cuts.json").read_text(encoding="utf-8"))
    c = next(c for c in data["cuts"] if c["id"] == cid)
    return c


def probe_cut(tmp_path, c, times):
    """Pose the cut at each time and read Aiden, the set pieces and the chair."""
    script = AIDEN_PROBE.replace("(cut.probe_t || [0])", json.dumps(times))
    return dict(zip(map(str, times), scene_report(tmp_path, {"cuts": [c]}, script)[c["id"]]))


@needs_node
def test_with_no_walking_values_aiden_is_the_kit_seated_aiden(tmp_path):
    plain = probe_cut(tmp_path, room_cut(), [0])["0"]
    walking = probe_cut(tmp_path, door_cut("w3"), [0])["0"]
    assert walking["heads"] > plain["heads"]  # only a walking Aiden, seen from behind, gets the fuller back of the head
    assert abs(plain["root"][1] - 0) < 1e-9


@needs_node
def test_he_shuts_the_lid_with_his_right_hand_on_it(tmp_path):
    c = door_cut("w1")
    got = probe_cut(tmp_path, c, [0.4, 0.75, 1.2])
    assert got["0.4"]["lid"] == 0 and got["1.2"]["lid"] == 1
    assert 0 < got["0.75"]["lid"] < 1


@needs_node
def test_he_gets_up_and_walks_his_path_and_the_chair_stays(tmp_path):
    c = door_cut("w2")
    got = probe_cut(tmp_path, c, [0.0, 2.2, 2.89, 3.4, 4.053])
    assert got["0.0"]["chair"] is None  # seated, the chair is part of his body
    for t in ("2.89", "4.053"):
        assert got[t]["chair"] is not None
    assert abs(got["2.89"]["root"][0] + 0.3982) < 0.01 and abs(got["2.89"]["root"][2] - 0.5293) < 0.01
    assert abs(got["4.053"]["root"][0] + 0.95) < 0.01 and abs(got["4.053"]["root"][2] - 1.5) < 0.01
    assert got["4.053"]["root"][1] > 0.3  # standing hips
    assert abs(got["4.053"]["pos"][1]) < 0.06  # the report takes the lift back off: he stands on the floor
    assert got["2.89"]["chair"] == got["4.053"]["chair"]  # the chair he left does not follow him


@needs_node
def test_walking_lifts_one_foot_while_the_other_is_down(tmp_path):
    c = door_cut("w3")
    times = [round(1.0 + i / 15, 3) for i in range(12)]
    got = probe_cut(tmp_path, c, times)
    lows = [min(v["feet"]) for v in got.values()]
    highs = [max(v["feet"]) for v in got.values()]
    assert max(lows) < 0.15 and max(highs) > 0.15  # one foot always near the floor, the other swinging up


def test_a_path_that_starts_away_from_where_he_gets_up_is_refused(tmp_path):
    if not NODE:
        pytest.skip("node is not on PATH")
    c = door_cut("w2")
    c["actors"][0]["params"]["prop"]["path"][0]["x"] += 0.5
    done = cli("overlap", str(write(tmp_path, {"cuts": [c]})), "--step", "30")
    assert done.returncode == 2
    assert "the path starts" in done.stderr


@needs_node
def test_his_hand_rides_the_knob_as_he_pulls_the_door_open(tmp_path):
    c = door_cut("w4")  # from the hall, the right hand on the knob at door_open_at 0.6 (held 0.2 s)
    got = probe_cut(tmp_path, c, [0.0, 0.6, 0.8, 2.0])
    dist = lambda a, b: sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5
    offset = lambda t: [h - k for h, k in zip(got[t]["R"], got[t]["knobHall"])]
    assert dist(got["0.6"]["knobHall"], got["0.8"]["knobHall"]) > 0.05  # the door has started to swing toward him
    assert dist(offset("0.6"), offset("0.8")) < 0.02  # and the hand goes with the knob
    assert dist(got["0.8"]["R"], got["0.8"]["knobHall"]) < 0.15  # the wrist, a palm's length from where the fingers hold
    assert dist(got["0.0"]["R"], got["0.0"]["knobHall"]) > 0.4  # before, the hand was at his side
    assert got["0.0"]["door"] == 0 and got["2.0"]["door"] == 1


# ---------------------------------------------------------------- 5. the example


@needs_node
def test_the_door_example_holds_its_ledger_and_nothing_overlaps():
    done = cli("continuity", str(DOOR / "cuts.json"))
    assert done.returncode == 0, done.stdout + done.stderr
    done = cli("overlap", str(DOOR / "cuts.json"), "--step", "2")
    assert done.returncode == 0, done.stdout + done.stderr


@pytest.mark.parametrize("prop, stage, message", [
    ({"pad": True}, {}, "need a stage with a trackpad"),
    ({"stand": True, "door_open_at": 0.5}, {}, "need a stage with a door"),
])
def test_asking_for_a_set_piece_the_stage_lacks_says_which(tmp_path, prop, stage, message):
    if not NODE:
        pytest.skip("node is not on PATH")
    c = room_cut(stage=stage, actors=[{"id": "aiden", "prop": "aiden", "motion": "perform", "params": {"motion": {"place": "seat", "seed": 3}, "prop": prop}}])
    done = cli("overlap", str(write(tmp_path, {"cuts": [c]})), "--step", "30")
    assert done.returncode == 2
    assert message in done.stderr, done.stderr
