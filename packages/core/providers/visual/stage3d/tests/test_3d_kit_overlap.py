"""The overlap check of the toon3d kit (./fishcut 3d overlap): no render, every cut's real modules run in Node, and nothing solid
may pass into anything else beyond the tolerance, except the contacts the rules declare; no IK arm may fold, bend backward or pop
past its joint limits. Each injected defect below fails before it is fixed and passes after."""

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
EXAMPLE = TOON / "examples" / "vox-skit" / "cuts.json"
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(not NODE, reason="node is not on PATH")


def cli(*args, toon=None):
    env = dict(os.environ)
    env.pop("FISHCUT_3D_KIT", None)
    env.pop("FISHCUT_3D_TOON3D_KIT", None)
    if toon:
        env["FISHCUT_3D_TOON3D_KIT"] = str(toon)
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], capture_output=True, text=True, env=env, timeout=600)


def cuts():
    return json.loads(EXAMPLE.read_text(encoding="utf-8"))


def write(tmp_path, data, rules=None):
    path = tmp_path / "cuts.json"
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    if rules is not None:
        (tmp_path / "overlap.json").write_text(json.dumps(rules), encoding="utf-8")
    return path


def motion(data, cut, actor):
    c = next(c for c in data["cuts"] if c["id"] == cut)
    return next(a for a in c["actors"] if a["id"] == actor)["params"]["motion"]


# ---------------------------------------------------------------- the example and injected bodies


@needs_node
def test_the_example_has_nothing_overlapping():
    done = cli("overlap", str(EXAMPLE), "--step", "3")
    assert done.returncode == 0, done.stdout + done.stderr
    assert re.search(r"ok +.*4 cuts, nothing overlaps", done.stdout), done.stdout


@needs_node
def test_a_body_inside_the_desk_fails_and_the_fixed_cut_passes(tmp_path):
    d = cuts()
    d["cuts"] = [c for c in d["cuts"] if c["id"] == "s1"]
    motion(d, "s1", "aiden").update(place="", at_x=-0.2, at_y=0.3, at_z=-0.9)  # under the desk: his chest and head go through its top
    done = cli("overlap", str(write(tmp_path, d)), "--step", "5", "--json")
    assert done.returncode == 1, done.stdout + done.stderr
    fails = json.loads(done.stdout)["fails"]
    assert any(f["cut"] == "s1" and "desk" in (f["a"], f["b"]) and (f["a"] + f["b"]).count("aiden:") == 1 for f in fails), fails
    motion(d, "s1", "aiden").update(place="seat")
    done = cli("overlap", str(write(tmp_path, d)), "--step", "5")
    assert done.returncode == 0, done.stdout + done.stderr


@needs_node
def test_the_room_names_its_solid_pieces():
    d = cuts()
    done = cli("overlap", str(EXAMPLE), "--step", "45", "--json")
    assert done.returncode == 0, done.stdout + done.stderr
    names = set()
    for c in json.loads(done.stdout)["cuts"]:
        names.update(c["set"])
    assert {"floor", "wall", "desk", "laptop", "keys", "laptop_lid", "lamp", "shelf"} <= names, names
    assert "set" not in names, "every solid piece of the vox room has a collider name"
    assert d  # the example is untouched


# ---------------------------------------------------------------- arms


REACH_JS = """// Test fixture: the voxel Aiden whose right hand leaves the keys for a point above his head at p.at seconds, over p.ease seconds (0: a snap).
function build(kit, p) {
  const a = kit.T3.cast.spawn('aiden', kit.scene);
  const frame = a.frame.bind(a);
  const from = kit.T3.cast.anchor('hand_r').pos;
  const to = [-0.3, 1.3, -0.35];
  a.frame = (f, s) => {
    frame(f, s);
    const u = p.ease > 0 ? Math.max(0, Math.min(1, (s.t - p.at) / p.ease)) : s.t >= p.at ? 1 : 0;
    const k = u * u * (3 - 2 * u);
    if (k > 0) a.body.reach('R', from.map((v, i) => v + (to[i] - v) * k));
  };
  return a;
}
"""


def reach_kit(tmp_path):
    toon = tmp_path / "toon"
    shutil.copytree(TOON, toon)
    (toon / "props" / "aiden-reach").mkdir()
    meta = json.loads((TOON / "props" / "aiden" / "module.json").read_text(encoding="utf-8"))
    meta.update(id="aiden-reach", name={"ko": "손 드는 에이든", "en": "Aiden reaching up"})
    meta["params"] = {
        "at": {"type": "number", "default": 0.5, "label": {"ko": "시작(초)", "en": "Start (s)"}, "min": 0, "max": 60},
        "ease": {"type": "number", "default": 0.6, "label": {"ko": "걸리는 시간(초)", "en": "Duration (s)"}, "min": 0, "max": 10},
    }
    (toon / "props" / "aiden-reach" / "module.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (toon / "props" / "aiden-reach" / "module.js").write_text(REACH_JS, encoding="utf-8")
    return toon


@needs_node
def test_an_elbow_that_pops_fails_and_the_eased_reach_passes(tmp_path):
    toon = reach_kit(tmp_path)
    d = cuts()
    d["cuts"] = [c for c in d["cuts"] if c["id"] == "s1"]
    a = next(x for x in d["cuts"][0]["actors"] if x["id"] == "aiden")
    a["prop"] = "aiden-reach"
    a["params"]["motion"]["hands"] = "desk"
    a["params"]["prop"] = {"at": 0.5, "ease": 0}
    done = cli("overlap", str(write(tmp_path, d)), "--step", "1", "--json", toon=toon)
    assert done.returncode == 1, done.stdout + done.stderr
    fails = json.loads(done.stdout)["fails"]
    assert any(f.get("joint") and f["a"] == "aiden:R" and f["b"] == "elbow_jump_m" for f in fails), fails
    a["params"]["prop"]["ease"] = 0.6
    done = cli("overlap", str(write(tmp_path, d)), "--step", "1", "--json", toon=toon)
    fails = json.loads(done.stdout)["fails"] if done.stdout.strip() else done.stderr
    assert done.returncode == 0, fails


# ---------------------------------------------------------------- rules


@needs_node
def test_a_declared_contact_has_a_depth_limit(tmp_path):
    d = cuts()
    d["cuts"] = [c for c in d["cuts"] if c["id"] == "s1"]
    motion(d, "s1", "aiden").update(place="", at_x=-0.2, at_y=0.3, at_z=-0.9)
    rules = {"contacts": [{"a": "aiden:*", "b": "desk", "why": "test: he may touch the desk"}]}
    done = cli("overlap", str(write(tmp_path, d, rules)), "--step", "5", "--json")
    fails = json.loads(done.stdout)["fails"]
    assert not any("desk" in (f["a"], f["b"]) for f in fails), fails
    rules["contacts"][0]["max_m"] = 0.01
    done = cli("overlap", str(write(tmp_path, d, rules)), "--step", "5", "--json")
    assert done.returncode == 1
    assert any("desk" in (f["a"], f["b"]) for f in json.loads(done.stdout)["fails"])


@pytest.mark.parametrize("rules, message", [
    ({"contact": []}, "unknown key contact"),
    ({"contacts": [{"a": "x:*"}]}, "contact 0 needs a and b"),
    ({"contacts": [{"a": "x", "b": "y", "max_m": -1}]}, "max_m"),
    ({"tolerance_m": "5mm"}, "tolerance_m"),
    ({"joints": {"*": {"elbow_max": 150}}}, "unknown joint limit elbow_max"),
])
def test_bad_rules_stop_before_the_scene(tmp_path, rules, message):
    done = cli("overlap", str(write(tmp_path, cuts(), rules)))
    assert done.returncode == 2, done.stdout + done.stderr
    assert message in done.stderr, done.stderr


def test_the_check_names_no_character_and_no_scene_path():
    code = (TOOL / "overlap.js").read_text(encoding="utf-8")
    assert not re.search(r"clawd|codey|aiden", code, re.I), "parts and arms come from each actor, not from the check"
    assert "body.arms" not in code and "seatMesh" not in code
    defaults = json.loads((TOOL / "overlap.json").read_text(encoding="utf-8"))
    assert not re.search(r"clawd|codey|aiden", json.dumps(defaults), re.I)


def test_continuity_and_overlap_share_one_scene_runner():
    for name in ("continuity.js", "overlap.js"):
        code = (TOOL / name).read_text(encoding="utf-8")
        assert "require('./scene_runner.js')" in code, name
        assert "vm.createContext" not in code, f"{name} builds its sandbox through scene_runner.js"
