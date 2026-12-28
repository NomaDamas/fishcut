"""3D scripts parse, runners explain their usage, animation helpers reject mixed property evaluation, and the what-if props build."""

import ast
import importlib.util
import py_compile
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[6]
LIB = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d"
SCENES = [
    LIB / "blocks.py",
    LIB / "export_unity.py",
    LIB / "props_whatif.py",
    LIB / "cozyclay" / "cc.py",
    ROOT / "packages" / "core" / "library" / "animations" / "title-cards" / "desert" / "scene.py",
]


@pytest.mark.parametrize("path", SCENES, ids=lambda p: str(p.relative_to(ROOT)))
def test_scene_code_compiles(path, tmp_path):
    py_compile.compile(str(path), cfile=str(tmp_path / "x.pyc"), doraise=True)


@pytest.mark.parametrize("script", ["render.sh", "cozyclay/studio.sh", "cozyclay/capture.sh"])
def test_runner_without_arguments_shows_its_usage(script):
    out = subprocess.run(["bash", str(LIB / script)], capture_output=True, text=True)
    assert out.returncode == 2 and "sage" in out.stderr


@pytest.mark.parametrize("workspace", [[], ["ws1"]], ids=["no-workspace", "workspace"])
def test_capture_runs_one_operate_and_capture_per_frame_with_or_without_a_workspace(tmp_path, workspace):
    """macOS bash 3.2 aborts on an empty array under `set -u`; the stub cclay records what capture.sh calls."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    calls = tmp_path / "calls.txt"
    cclay = bin_dir / "cclay"
    cclay.write_text(
        "#!/bin/sh\n"
        'echo "$@" >> "$CALLS"\n'
        'while [ $# -gt 0 ]; do [ "$1" = --out ] && : > "$2"; shift; done\n'
    )
    ffmpeg = bin_dir / "ffmpeg"
    ffmpeg.write_text('#!/bin/sh\nfor last; do :; done\n: > "$last"\n')
    for stub in (cclay, ffmpeg):
        stub.chmod(0o755)
    out = tmp_path / "out.mp4"
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "CCLAY": str(cclay), "CALLS": str(calls), "FISHCUT_FFMPEG": str(ffmpeg)}
    run = subprocess.run(
        ["/bin/bash", str(LIB / "cozyclay" / "capture.sh"), "0", "2", str(out), *workspace],
        capture_output=True,
        text=True,
        env=env,
    )
    assert run.returncode == 0, run.stderr
    assert out.exists()
    lines = calls.read_text().splitlines()
    assert [line.split()[1] for line in lines] == ["operate", "capture"] * 3
    assert all(("--workspace ws1" in line) == bool(workspace) for line in lines)


def test_the_desert_plan_names_one_shot():
    import json

    plan = json.loads((ROOT / "packages" / "core" / "library" / "animations" / "title-cards" / "desert" / "plan.json").read_text())
    assert plan["w"] == 1080 and plan["h"] == 900 and [s["shot"] for s in plan["shots"]] == ["desert"]


@pytest.fixture
def animation_helpers():
    # Execute the real helpers without importing Blender or constructing a scene.
    path = LIB / "blocks.py"
    module = ast.parse(path.read_text())
    names = {"_reject_animation_mix", "_check_keyframe_drivers", "drive", "key", "anim"}
    module.body = [node for node in module.body
                   if (isinstance(node, ast.FunctionDef) and node.name in names)
                   or (isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                       and node.targets[0].id == "TINY")]
    namespace = {"N": 3, "FPS": 2}
    exec(compile(module, str(path), "exec"), namespace)
    return SimpleNamespace(**namespace)


class ActionStrip:
    """The installed Blender's layered Action API, scoped to an assigned slot."""

    def __init__(self):
        self.bags = {}

    def channelbag(self, slot):
        return self.bags.get(slot)


class AnimationObject:
    def __init__(self, name="Cube", parent=None):
        self.name = name
        self.parent = parent
        self.location = (0, 0, 0)
        self.rotation_euler = (0, 0, 0)
        self.scale = (1, 1, 1)
        self.animation_data = None
        self.keyframes = []

    def animation_data_create(self):
        if self.animation_data is None:
            self.animation_data = SimpleNamespace(action=None, action_slot=None, drivers=[])
        return self.animation_data

    def keyframe_insert(self, path, *, frame, index=-1):
        animation = self.animation_data_create()
        if animation.action is None:
            animation.action = SimpleNamespace(layers=[SimpleNamespace(strips=[ActionStrip()])])
            animation.action_slot = object()
        strip = animation.action.layers[0].strips[0]
        bag = strip.bags.setdefault(animation.action_slot, SimpleNamespace(fcurves=[]))
        for component in range(3) if index == -1 else (index,):
            if not any(curve.data_path == path and curve.array_index == component for curve in bag.fcurves):
                bag.fcurves.append(SimpleNamespace(data_path=path, array_index=component))
        self.keyframes.append((path, frame, getattr(self, path)))
        return True

    def driver_add(self, path, index):
        animation = self.animation_data_create()
        for curve in animation.drivers:
            if curve.data_path == path and curve.array_index == index:
                return curve
        curve = SimpleNamespace(data_path=path, array_index=index,
                                driver=SimpleNamespace(type="AVERAGE", expression=""))
        animation.drivers.append(curve)
        return curve


@pytest.mark.parametrize("writer", ["key", "anim"])
@pytest.mark.parametrize("path, alias", [("location", "loc"), ("rotation_euler", "rot"), ("scale", "scl")])
def test_keyed_property_rejects_driver_before_adding_a_curve(animation_helpers, writer, path, alias):
    obj = AnimationObject()
    if writer == "key":
        animation_helpers.key(obj, 0.5, **{path: (1, 2, 3)})
    else:
        animation_helpers.anim(obj, lambda t: {alias: (t, 2, 3)})
    before = obj.keyframes.copy()

    with pytest.raises(ValueError, match=rf"Cube\.{path}.*parent empty"):
        animation_helpers.drive(obj, path, 2, "sin(frame)")

    assert obj.animation_data.drivers == []
    assert obj.keyframes == before


@pytest.mark.parametrize("driver_index", [0, 1, 2])
def test_one_keyed_component_blocks_drivers_on_the_entire_property(animation_helpers, driver_index):
    obj = AnimationObject()
    obj.keyframe_insert("location", frame=1, index=0)

    with pytest.raises(ValueError, match=r"Cube\.location.*different components.*parent empty"):
        animation_helpers.drive(obj, "location", driver_index, "frame")

    assert obj.animation_data.drivers == []
    assert obj.keyframes == [("location", 1, (0, 0, 0))]


@pytest.mark.parametrize("writer", ["key", "anim"])
@pytest.mark.parametrize("path", ["location", "rotation_euler", "scale"])
def test_driven_property_rejects_all_requested_keyframe_writes(animation_helpers, writer, path):
    obj = AnimationObject()
    animation_helpers.drive(obj, path, 2, "sin(frame)")

    with pytest.raises(ValueError, match=rf"Cube\.{path}.*parent empty"):
        if writer == "key":
            animation_helpers.key(obj, 0.5, location=(1, 2, 3), rotation_euler=(4, 5, 6), scale=(2, 3, 4))
        else:
            animation_helpers.anim(obj, lambda t: {"loc": (1, 2, 3), "rot": (4, 5, 6), "scl": (2, 3, 4)})

    assert (obj.location, obj.rotation_euler, obj.scale) == ((0, 0, 0), (0, 0, 0), (1, 1, 1))
    assert obj.keyframes == []
    assert obj.animation_data.action is None
    assert len(obj.animation_data.drivers) == 1
    assert obj.animation_data.drivers[0].driver.expression == "sin(frame)"


def test_anim_preflights_later_frames_without_partially_writing_the_invalid_frame(animation_helpers):
    obj = AnimationObject()
    animation_helpers.drive(obj, "scale", 1, "frame")
    times = []

    def pose(t):
        times.append(t)
        if t == 0:
            return {"loc": (1, 2, 3)}
        return {"loc": (4, 5, 6), "rot": (1, 2, 3), "scl": 2}

    with pytest.raises(ValueError, match=r"Cube\.scale.*parent empty"):
        animation_helpers.anim(obj, pose)

    assert times == [0, 0.5]
    assert obj.keyframes == [("location", 1, (1, 2, 3))]
    assert (obj.location, obj.rotation_euler, obj.scale) == ((1, 2, 3), (0, 0, 0), (1, 1, 1))
    bag = obj.animation_data.action.layers[0].strips[0].channelbag(obj.animation_data.action_slot)
    assert {curve.data_path for curve in bag.fcurves} == {"location"}


@pytest.mark.parametrize("writer", ["key", "anim"])
@pytest.mark.parametrize("drive_first", [False, True])
@pytest.mark.parametrize("driven, keyed, alias", [
    ("rotation_euler", "location", "loc"),
    ("location", "rotation_euler", "rot"),
])
def test_different_properties_can_mix_drivers_and_keyframes(animation_helpers, writer, drive_first, driven, keyed, alias):
    obj = AnimationObject()
    if drive_first:
        animation_helpers.drive(obj, driven, 0, "frame / 2")
    if writer == "key":
        animation_helpers.key(obj, 0.5, **{keyed: (1, 2, 3)})
        assert obj.keyframes == [(keyed, 2, (1, 2, 3))]
    else:
        animation_helpers.anim(obj, lambda t: {alias: (t, 2, 3)})
        assert obj.keyframes == [(keyed, f, ((f - 1) / 2, 2, 3)) for f in (1, 2, 3)]
    if not drive_first:
        animation_helpers.drive(obj, driven, 0, "frame / 2")

    driver = obj.animation_data.drivers[0]
    assert (driver.data_path, driver.driver.type, driver.driver.expression) == (driven, "SCRIPTED", "frame / 2")


@pytest.mark.parametrize("writer", ["key", "anim"])
@pytest.mark.parametrize("drive_first", [False, True])
def test_parent_empty_can_drive_the_same_property_keyed_on_its_child(animation_helpers, writer, drive_first):
    parent = AnimationObject("DriverParent")
    child = AnimationObject(parent=parent)
    if drive_first:
        animation_helpers.drive(parent, "location", 2, "sin(frame)")
    if writer == "key":
        animation_helpers.key(child, 1, location=(1, 2, 3))
    else:
        animation_helpers.anim(child, lambda t: {"loc": (t, 2, 3)})
    if not drive_first:
        animation_helpers.drive(parent, "location", 2, "sin(frame)")

    assert child.parent is parent
    assert child.keyframes[-1] == ("location", 3, (1, 2, 3))
    assert child.animation_data.drivers == []
    assert parent.animation_data.action is None
    assert parent.animation_data.drivers[0].driver.expression == "sin(frame)"


@pytest.mark.parametrize("own_slot", ["unassigned", "empty", "other-property"])
def test_driver_only_checks_the_objects_assigned_action_slot(animation_helpers, own_slot):
    other = AnimationObject("Other")
    other.keyframe_insert("location", frame=1)
    obj = AnimationObject()
    animation = obj.animation_data_create()
    animation.action = other.animation_data.action
    animation.action_slot = None if own_slot == "unassigned" else object()
    if own_slot == "other-property":
        obj.keyframe_insert("rotation_euler", frame=1)

    animation_helpers.drive(obj, "location", 2, "frame")

    assert animation.drivers[0].data_path == "location"
    assert other.animation_data.drivers == []
    assert other.keyframes == [("location", 1, (0, 0, 0))]


@pytest.mark.parametrize("later", ["layer", "strip"])
def test_driver_checks_assigned_slot_curves_beyond_the_first_channelbag(animation_helpers, later):
    obj = AnimationObject()
    obj.keyframe_insert("location", frame=1, index=0)
    animation = obj.animation_data
    unrelated = ActionStrip()
    unrelated.bags[animation.action_slot] = SimpleNamespace(fcurves=[SimpleNamespace(data_path="rotation_euler")])
    if later == "layer":
        animation.action.layers.insert(0, SimpleNamespace(strips=[unrelated]))
    else:
        animation.action.layers[0].strips.insert(0, unrelated)

    with pytest.raises(ValueError, match=r"Cube\.location.*parent empty"):
        animation_helpers.drive(obj, "location", 2, "frame")

    assert animation.drivers == []


def test_driver_only_animation_keeps_multiple_components_and_replacement(animation_helpers):
    obj = AnimationObject()
    animation_helpers.drive(obj, "location", 0, "frame")
    animation_helpers.drive(obj, "location", 2, "sin(frame)")
    animation_helpers.drive(obj, "location", 0, "frame / 2")

    assert obj.animation_data.action is None
    assert [(curve.array_index, curve.driver.expression) for curve in obj.animation_data.drivers] == [
        (0, "frame / 2"), (2, "sin(frame)"),
    ]


def test_anim_without_drivers_preserves_frame_times_and_scalar_and_vector_scale_clamping(animation_helpers):
    obj = AnimationObject()
    times = []

    def pose(t):
        times.append(t)
        return {"loc": (t, 1, 2), "rot": (0, t, 0), "scl": -1 if t == 0 else (-2, 0, t)}

    animation_helpers.anim(obj, pose)

    assert times == [0, 0.5, 1]
    assert obj.keyframes == [entry for f, t in enumerate(times, 1) for entry in (
        ("location", f, (t, 1, 2)),
        ("rotation_euler", f, (0, t, 0)),
        ("scale", f, (0.001, 0.001, max(t, 0.001))),
    )]
    assert obj.animation_data.drivers == []


# ---------------------------------------------------------------- props_whatif (#415)

PROPS = LIB / "props_whatif.py"
PROP_FUNCTIONS = ["mosquito", "swarm", "bedroom", "setup_light_night", "living_room", "outdoor", "tree", "hut", "airport", "savanna",
                  "airplane", "parked_jet", "rail", "boarding_stairs"]


def test_props_whatif_imports_only_blocks_names_that_blocks_defines():
    props = ast.parse(PROPS.read_text())
    imports = [n for n in props.body if isinstance(n, (ast.Import, ast.ImportFrom))]
    assert sorted(getattr(n, "module", None) or n.names[0].name for n in imports) == ["blocks", "math", "random"]
    wanted = {a.name for n in imports if isinstance(n, ast.ImportFrom) for a in n.names}
    blocks = ast.parse((LIB / "blocks.py").read_text())
    defined = set()
    for n in blocks.body:
        if isinstance(n, (ast.FunctionDef, ast.ClassDef)):
            defined.add(n.name)
        elif isinstance(n, ast.Assign):
            defined.update(t.id for t in n.targets if isinstance(t, ast.Name))
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            defined.update((a.asname or a.name).split(".")[0] for a in n.names)
    assert wanted <= defined, sorted(wanted - defined)


def test_props_whatif_keeps_the_helper_names():
    # The episode that checked its shots against these names (projects/what-if-mosquito-fat) left with #947.
    props = ast.parse(PROPS.read_text())
    assert [n.name for n in props.body if isinstance(n, ast.FunctionDef)] == PROP_FUNCTIONS


@pytest.fixture
def props(monkeypatch):
    """props_whatif loaded against a recording stand-in for blocks, so it runs without Blender."""
    import random
    import sys
    import types

    created = []

    class Obj:
        def __init__(self, kind, name, loc, size=None, mat=None):
            self.kind, self.name, self.loc, self.size, self.mat = kind, name, tuple(loc), size, mat
            self.parent, self.scale, self.drivers = None, (1, 1, 1), []
            created.append(self)

    class Vec(tuple):
        def __new__(cls, v):
            return super().__new__(cls, v)

        def __add__(self, other):
            return Vec(a + b for a, b in zip(self, other))

        def __sub__(self, other):
            return Vec(a - b for a, b in zip(self, other))

        @property
        def length(self):
            return sum(c * c for c in self) ** 0.5

        def to_track_quat(self, *_):
            return SimpleNamespace(to_euler=lambda: (0, 0, 0))

    stub = types.ModuleType("blocks")
    stub.PI, stub.rng, stub.Vector = 3.141592653589793, random.Random(7), Vec
    stub.SKIN, stub.HAIR = {"light": "f0c49a"}, {"black": "1d1d1f"}
    stub.hexc = lambda h: h
    stub.clamp01 = lambda x: max(0.0, min(1.0, x))
    stub.ease_io = lambda x: x * x * (3 - 2 * x)
    stub.solid = lambda color, **kw: ("solid", color, tuple(sorted(kw.items())))
    stub.material = lambda name, *a, **kw: ("material", name)
    stub.pixel_image = lambda *a: "image"
    stub.face_image = lambda *a: "face"
    for name in ("tex_floor_wood", "tex_wall_stone", "tex_wallpaper", "tex_tile", "tex_noise"):
        setattr(stub, name, lambda *a, _n=name, **kw: _n)
    for kind in ("box", "plane", "cyl", "cone"):
        setattr(stub, kind, lambda name, loc, *a, _k=kind, **kw: Obj(_k, name, loc, a, kw))
    stub.empty = lambda name, loc=(0, 0, 0), parent=None: Obj("empty", name, loc)
    stub.sign = lambda *a, **kw: Obj("sign", a[0], a[2])
    stub.sun = lambda *a, **kw: Obj("sun", "Sun", (0, 0, 0))
    stub.point = lambda *a, **kw: Obj("point", "Point", a[0])
    stub.drive = lambda obj, path, index, expr: obj.drivers.append((path, index, expr))
    monkeypatch.setitem(sys.modules, "blocks", stub)
    spec = importlib.util.spec_from_file_location("props_whatif_under_test", PROPS)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.created = created
    return module


def test_swarm_draws_the_same_orbits_for_the_same_seed(props):
    props.swarm(3, (1, 2, 3), 0.5, seed=9)
    first = [(o.name, o.drivers) for o in props.created if o.kind == "empty"]
    props.created.clear()
    props.swarm(3, (1, 2, 3), 0.5, seed=9)
    assert [(o.name, o.drivers) for o in props.created if o.kind == "empty"] == first
    assert [name for name, _ in first] == ["Sw0", "Sw1", "Sw2"]
    assert all(len(drivers) == 4 for _, drivers in first)  # x, y, z and the heading


def test_mosquito_has_a_belly_only_when_fat_and_flaps_both_wings(props):
    plain = props.mosquito("Plain")
    fat = props.mosquito("Fat", 2.0, belly="fat")
    names = [o.name for o in props.created]
    assert "FatBelly" in names and "PlainBelly" not in names
    assert fat.scale == (2.0, 2.0, 2.0) and plain.scale == (1.0, 1.0, 1.0)
    wings = [o for o in props.created if "Wing" in o.name]
    assert len(wings) == 4 and all(len(o.drivers) == 1 for o in wings)
    for bug, prefix in ((plain, "Plain"), (fat, "Fat")):
        parts = [o for o in props.created if o.name.startswith(prefix) and o is not bug]
        assert parts and all(o.parent is bug for o in parts)


def test_tree_takes_its_leaf_colours_from_the_rng_the_shot_sets(props):
    import random

    props.rng = random.Random("s12")
    props.tree((0, 0, 0))
    props.tree((5, 0, 0))
    leaves = [o.size[1] for o in props.created if o.name == "Leaves"]
    expected = random.Random("s12")
    assert len(leaves) == 6
    assert [c[1] for c in leaves] == [expected.choice(("3f8f4a", "4aa356", "37803f")) for _ in range(6)]


def test_bedroom_returns_the_shoulder_pivot_and_the_night_adds_the_moon(props):
    shoulder = props.bedroom(night=True)
    assert shoulder.name == "SShoulderL" and shoulder.kind == "empty"
    names = [o.name for o in props.created]
    assert names.count("Moon") == 1 and names.count("Sun") == 1 and names.count("Point") == 2
    assert names.index("Floor") < names.index("BedFrame") < names.index("SHead")
    props.created.clear()
    props.bedroom(night=False, net=True)
    names = [o.name for o in props.created]
    assert "Moon" not in names and names.count("NetPole") == 4 and names.count("Point") == 0
    assert props.HEAD == (props.BX, props.BY + 0.72, 0.85)


def test_each_set_helper_builds_without_blocks_beyond_its_imports(props):
    for build in (props.living_room, props.outdoor, props.airport, props.savanna, lambda: props.hut((0, 0, 0)), props.setup_light_night):
        props.created.clear()
        build()
        assert props.created


def test_parked_jet_puts_its_door_where_the_stairs_end(props):
    jet, side_y, sill = props.parked_jet(1.2, y=4.0, z=2.25, scale=3.6)
    assert jet.name == "Jet" and jet.scale == (3.6, 3.6, 3.6)
    assert jet.loc[0] + props.DOOR_X * 3.6 == pytest.approx(1.2)
    assert (side_y, sill) == pytest.approx((4.0 - 0.31 * 3.6, 2.25 + props.DOOR_Z * 3.6))
    gear = [o.name for o in props.created if o.name in ("JetStrut", "JetWheel")]
    assert gear.count("JetStrut") == 3 and gear.count("JetWheel") == 3
    assert all(o.parent is jet for o in props.created if o.name.startswith("Jet") and o is not jet)


def test_boarding_stairs_rise_step_by_step_from_the_foot_to_the_sill(props):
    s = props.boarding_stairs(1.2, 2.0, 1.458, steps=6, run=0.3)
    assert (s["landing"], s["foot"]) == pytest.approx((1.8, 3.6))
    z = s["z"]
    assert z(s["foot"] + 1) == 0.0 and z(s["landing"] - 0.1) == pytest.approx(1.458)
    heights = [z(s["foot"] - k * 0.3) for k in range(7)]
    assert heights == pytest.approx([1.458 / 6 * k for k in range(7)])  # on each step edge, the step below
    xs = [s["foot"] - i * 0.01 for i in range(181)]
    assert all(z(a) <= z(b) + 1e-9 for a, b in zip(xs, xs[1:]))  # never steps down while climbing
    names = [o.name for o in props.created]
    assert names.count("Step") == 6 and names.count("Riser") == 6 and names.count("TruckWheel") == 4


# ---------------------------------------------------------------- printed heads and pixel colour (#845)


@pytest.fixture
def heads():
    """blocks.py's colour and head helpers, run against a stand-in bpy that keeps the pixels an image is given."""
    module = ast.parse((LIB / "blocks.py").read_text())
    names = {"lin", "srgb", "hexc", "shade", "pixel_image", "grid_image", "_lum", "_fleck",
             "head_front", "head_side", "head_back", "head_top"}
    consts = {"SKIN", "HAIR", "MOODS", "HEAD_PX", "BLUSH", "TEAR"}
    module.body = [node for node in module.body
                   if (isinstance(node, ast.FunctionDef) and node.name in names)
                   or (isinstance(node, ast.Assign) and {n.id for n in ast.walk(node.targets[0]) if isinstance(n, ast.Name)} & consts)]

    class Image:
        def __init__(self, name, w, h):
            self.name, self.size, self.pixels = name, (w, h), []

        def rgb(self, x, y):
            """The stored bytes (0-255) of a pixel, y counted from the top row."""
            w, h = self.size
            i = ((h - 1 - y) * w + x) * 4
            return tuple(round(v * 255) for v in self.pixels[i:i + 3])

    bpy = SimpleNamespace(data=SimpleNamespace(images=SimpleNamespace(new=lambda name, w, h: Image(name, w, h))))
    namespace = {"bpy": bpy}
    exec(compile(module, str(LIB / "blocks.py"), "exec"), namespace)
    return SimpleNamespace(**namespace)


def test_a_drawn_texture_stores_the_hex_it_was_given(heads):
    """Generated images are 8-bit sRGB: a linear colour written as it is showed darker (f0c49a as de8c54)."""
    for hx in ("f0c49a", "7a4a2a", "1d1d1f", "ffffff", "3d7dd8"):
        img = heads.pixel_image("t", 2, 2, lambda x, y, hx=hx: heads.hexc(hx))
        assert img.rgb(0, 0) == tuple(int(hx[i:i + 2], 16) for i in (0, 2, 4))
    assert all(abs(a - b) < 1e-9 for a, b in zip(heads.srgb(heads.lin((0.2, 0.5, 0.9))), (0.2, 0.5, 0.9)))


@pytest.mark.parametrize("skin", ["light", "tan", "brown", "dark"])
def test_the_face_is_printed_in_the_same_skin_as_the_limbs(heads, skin):
    """The arms are solid(SKIN[skin]); the cheek of every mood, the side and the back neck show that same hex."""
    hx = heads.SKIN[skin]
    want = tuple(int(hx[i:i + 2], 16) for i in (0, 2, 4))
    for mood in heads.MOODS:
        assert heads.head_front("f", hx, heads.HAIR["black"], mood).rgb(1, 13) == want
    assert heads.head_side("s", hx, heads.HAIR["black"]).rgb(2, 13) == want
    assert heads.head_back("b", hx, heads.HAIR["black"]).rgb(8, 15) == want


def test_the_six_moods_are_six_different_faces_and_an_unknown_mood_is_refused(heads):
    faces = {mood: heads.head_front("f", heads.SKIN["light"], heads.HAIR["brown"], mood) for mood in heads.MOODS}
    assert len({tuple(img.pixels) for img in faces.values()}) == 6
    assert faces["joy"].rgb(2, 10) == (0xF0, 0x8A, 0x8A)  # blush
    with pytest.raises(ValueError, match="mood 'angry'"):
        heads.head_front("f", heads.SKIN["light"], heads.HAIR["black"], "angry")


@pytest.mark.parametrize("mood, at", [("sleep", (3, 7)), ("smile", (7, 12)), ("open", (6, 12))])
def test_features_on_deep_skin_turn_light_so_they_do_not_sink_into_it(heads, mood, at):
    def lum(c):
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

    for skin in ("brown", "dark"):
        face = heads.head_front("f", heads.SKIN[skin], heads.HAIR["black"], mood)
        assert lum(face.rgb(*at)) > lum(face.rgb(1, 13)) + 20, (skin, mood)


def test_grey_hair_has_no_dark_flecks_and_dark_hair_does(heads):
    grey = heads.head_top("g", heads.HAIR["grey"])
    black = heads.head_top("k", heads.HAIR["black"])
    assert len({grey.rgb(x, y) for x in range(16) for y in range(16)}) == 1
    assert len({black.rgb(x, y) for x in range(16) for y in range(16)}) == 2
