"""The toon3d backend of the 3D kit: the same module.json contract and ./fishcut 3d commands as Blender, with its modules run in the toon3d page.
A cut's modules all belong to one backend, modules are folders, and nothing a video says lives in a module."""

import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

ROOT = Path(__file__).resolve().parents[6]
KIT = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "kit"
TOON = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "toon3d" / "kit"
spec = importlib.util.spec_from_file_location("kit_registry_toon3d_test", KIT / "registry.py")
registry = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = registry
spec.loader.exec_module(registry)
HF_BIN = ROOT / "packages" / "core" / "providers" / "visual" / "hyperframes" / "node_modules" / ".bin" / "hyperframes"
needs_hf = pytest.mark.skipif(not HF_BIN.is_file() or not os.path.exists(FFMPEG), reason="needs the pinned HyperFrames and ffmpeg")
NODE = shutil.which("node")
EXAMPLE = TOON / "examples" / "cuts.json"
EXAMPLES = [EXAMPLE, TOON / "examples" / "vox-skit" / "cuts.json", TOON / "examples" / "vox-door" / "cuts.json"]
ICON = ROOT / "packages" / "core" / "library" / "logos" / "macos_folder.png"  # the example's logo, a neutral library image, since the tool folder holds no images


def cli(*args, toon=None):
    env = dict(os.environ)
    env.pop("FISHCUT_3D_KIT", None)
    env.pop("FISHCUT_3D_TOON3D_KIT", None)
    if toon:
        env["FISHCUT_3D_TOON3D_KIT"] = str(toon)
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], capture_output=True, text=True, env=env)


@pytest.fixture
def toon(tmp_path):
    """A private copy of the toon3d kit, so a test can add and delete modules without touching the checkout."""
    root = tmp_path / "toon"
    shutil.copytree(TOON, root)
    return root


def clone(root, sub, src, new):
    shutil.copytree(root / sub / src, root / sub / new)
    path = root / sub / new / "module.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["id"] = new
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def tree_digest(root):
    return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob("*")) if p.is_file()}


def cut(**kw):
    return {"id": "c", "frames": 30, "stage": "painted-room", "actors": [{"id": "a", "prop": "official", "motion": "stand"}], **kw}


def toon_reg():
    return registry.Kit().registries["toon3d"]


def write_cuts(tmp_path, *cuts, **top):
    path = tmp_path / "cuts.json"
    path.write_text(json.dumps({"cuts": list(cuts), **top}, ensure_ascii=False), encoding="utf-8")
    return path


# ---------------------------------------------------------------- one contract, two backends


def test_both_backends_are_valid_and_check_says_so():
    assert registry.Kit().problems == []
    done = cli("check")
    assert done.returncode == 0
    first, second = done.stdout.splitlines()[:2]
    assert first.startswith("ok") and "toon3d" not in first
    assert second.startswith("ok") and second.split()[1] == "toon3d:"


def test_list_json_marks_each_row_with_its_backend_and_holds_the_module_json_unchanged():
    rows = json.loads(cli("list", "--json").stdout)
    assert {m["backend"] for m in rows} == {"blender", "toon3d"}
    roots = {"blender": KIT, "toon3d": TOON}
    for m in rows:
        folder = roots[m["backend"]] / registry.KINDS[m["kind"]] / m["id"]
        assert {k: v for k, v in m.items() if k != "backend"} == json.loads((folder / "module.json").read_text(encoding="utf-8"))


def test_every_kind_has_a_toon3d_module_and_the_listing_filters_by_backend_and_kind():
    rows = json.loads(cli("list", "--backend", "toon3d", "--json").stdout)
    assert {m["backend"] for m in rows} == {"toon3d"} and {m["kind"] for m in rows} == set(registry.KINDS)
    looks = json.loads(cli("list", "--backend", "toon3d", "--kind", "look", "--json").stdout)
    assert [m["id"] for m in looks] == ["ink", "vox"]


def test_the_blender_lines_of_the_plain_listing_carry_no_mark():
    lines = cli("list").stdout.splitlines()
    toon_ids = {m["id"] for m in json.loads(cli("list", "--backend", "toon3d", "--json").stdout)}
    for line in lines:
        assert line.endswith("[toon3d]") == (line.split()[1] in toon_ids), line


def test_modules_use_the_same_keys_as_blender_modules():
    for m in json.loads(cli("list", "--backend", "toon3d", "--json").stdout):
        assert set(m) - {"backend"} <= registry.MODULE_KEYS, m["id"]
        for lang in ("ko", "en"):
            assert m["name"][lang] and m["description"][lang]
        for s in m.get("params", {}).values():
            assert s["type"] in registry.PARAM_TYPES and "default" in s and s["label"]["ko"] and s["label"]["en"]


@pytest.mark.skipif(not NODE, reason="node is not on PATH")
@pytest.mark.parametrize("path", [*TOON.glob("*/*/module.js"), TOON / "lib.js", TOON / "runtime.js"], ids=lambda p: "/".join(p.parts[-2:]))
def test_module_code_parses(path):
    done = subprocess.run([NODE, "--check", str(path)], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


def test_the_example_resolves_and_is_toon3d():
    data = registry.Kit().resolve_file(json.loads(EXAMPLE.read_text(encoding="utf-8")))
    assert data["backend"] == "toon3d" and data["cuts"]
    assert all(c["look"] == "ink" for c in data["cuts"]), "a cut that omits look gets the backend's default"


def test_every_module_appears_in_the_example():
    """The examples are the proof each module runs. A module nobody renders would only be claimed.
    examples/cuts.json holds the painted modules; examples/vox-skit/cuts.json holds the voxel cast's; examples/vox-door/cuts.json
    the vox-room's door, hallway and times of day, the standing and walking Aiden, the chair and the worn badge."""
    used = {("look", "ink")}
    for path in EXAMPLES:
        data = json.loads(path.read_text(encoding="utf-8"))
        used |= {("stage", c["stage"]) for c in data["cuts"]} | {("camera", c["camera"]) for c in data["cuts"]}
        used |= {("look", c["look"]) for c in data["cuts"] if "look" in c}
        used |= {(k, a[k]) for c in data["cuts"] for a in c["actors"] for k in ("prop", "motion")}
    reg = toon_reg()
    assert {(k, m) for k in registry.KINDS for m in reg.modules[k]} <= used


# Words of the video these modules came from, and personal paths: none may reach a module, since modules ship in the public export.
PROJECT_WORDS = re.compile(r"AutoRAG|NomaDamas|노마다마스|Joseon|조선|팔로우|팔로잉|댓글|패권국|중국|동북아|아시아|상복|c9392f|5338c2|/User[s]/|seungwon", re.I)


@pytest.mark.parametrize("path", [*TOON.glob("*/*/module.json"), *TOON.glob("*/*/module.js"), TOON / "lib.js", TOON / "runtime.js", *EXAMPLES], ids=lambda p: "/".join(p.parts[-3:]))
def test_modules_hold_no_project_content(path):
    found = PROJECT_WORDS.findall(path.read_text(encoding="utf-8"))
    assert not found, f"{path}: {found}"


def test_text_defaults_are_empty_so_a_video_supplies_its_own_words():
    for m in json.loads(cli("list", "--backend", "toon3d", "--json").stdout):
        for name, s in m.get("params", {}).items():
            if s["type"] == "string":
                assert s["default"] == "", f"{m['id']}.{name}"
            if s["type"] == "image":
                assert s["default"] == "", f"{m['id']}.{name}"


# ---------------------------------------------------------------- one backend per cut


@pytest.mark.parametrize(("the_cut", "named"), [
    ({"id": "c", "frames": 30, "prop": "file", "motion": "pop", "look": "ink"}, "look 'ink' is toon3d"),
    ({"id": "c", "frames": 30, "prop": "official", "motion": "pop"}, "prop 'official' is toon3d"),
    ({**cut(), "camera": "static"}, "camera 'static' is blender"),
    ({**cut(), "look": "block"}, "look 'block' is blender"),
    ({**cut(), "actors": [{"prop": "file", "motion": "stand"}]}, "prop 'file' is blender"),
    ({**cut(), "stage": "desk"}, "stage 'desk' is blender"),
])
def test_a_cut_that_mixes_backends_is_refused_and_says_which_is_which(tmp_path, the_cut, named):
    with pytest.raises(registry.KitError, match="two backends") as e:
        registry.Kit().backend_of(the_cut)
    assert named in str(e.value)
    done = cli("render", str(write_cuts(tmp_path, the_cut)), "--out", str(tmp_path / "o"))
    assert done.returncode == 2 and "two backends" in done.stderr
    assert not (tmp_path / "o").exists()


def test_the_kit_names_the_cli_of_its_program_folder(tmp_path):
    # #2354: a checkout says ./fishcut, fishcut.app (a program folder with a build file) says fishcut, a kit copied out says ./fishcut
    assert registry.cli_command("3d list") == "./fishcut 3d list"
    with pytest.raises(registry.KitError) as e:
        registry.Kit().backend_of({"id": "c", "frames": 30, "prop": "file", "motion": "pop", "look": "ink"})
    assert "(./fishcut 3d list --backend <name>)" in str(e.value)
    app = tmp_path / "app"
    copy = app / "packages" / "core" / "providers" / "visual" / "stage3d" / "kit"
    copy.mkdir(parents=True)
    shutil.copy(KIT / "registry.py", copy)
    for name in ("defaults.json",):
        shutil.copy(KIT / name, copy)
    shutil.copy(ROOT / "packages" / "core" / "providers" / "visual" / "cut-id.json", copy.parent.parent / "cut-id.json")
    shutil.copytree(ROOT / "packages" / "core" / "addons", app / "packages" / "core" / "addons", ignore=shutil.ignore_patterns("*.test.ts", "__pycache__"))
    (app / "build.json").write_text(json.dumps({"git_sha": "abc", "bun": "1.3.0"}))
    spec = importlib.util.spec_from_file_location("kit_registry_app_test", copy / "registry.py")
    packed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(packed)
    assert packed.cli_command("3d render") == "fishcut 3d render"
    (app / "build.json").unlink()
    assert packed.cli_command("3d render") == "./fishcut 3d render"


def test_one_file_does_not_mix_backends(tmp_path):
    blender = {"id": "b", "frames": 30, "prop": "file", "motion": "pop"}
    done = cli("render", str(write_cuts(tmp_path, blender, cut())), "--out", str(tmp_path / "o"), "--dry-run")
    assert done.returncode == 2 and "one file per backend" in done.stderr


def test_the_same_kind_and_id_in_two_backends_is_a_problem(toon):
    clone(toon, "cameras", "hold", "static")
    done = cli("check", toon=toon)
    assert done.returncode == 1 and "cameras/static" in done.stdout and "already used" in done.stdout


# ---------------------------------------------------------------- add and delete with no code change


@pytest.mark.parametrize(("sub", "kind", "src", "new"), [
    ("motions", "motion", "stand", "stand-again"),
    ("cameras", "camera", "hold", "hold-again"),
    ("looks", "look", "ink", "ink-again"),
    ("props", "prop", "official", "official-again"),
    ("stages", "stage", "painted-room", "room-again"),
])
def test_add_a_module_folder_then_delete_it(toon, tmp_path, sub, kind, src, new):
    before = tree_digest(toon)
    clone(toon, sub, src, new)
    assert new in {m["id"] for m in json.loads(cli("list", "--backend", "toon3d", "--kind", kind, "--json", toon=toon).stdout)}
    assert cli("check", toon=toon).returncode == 0
    the_cut = cut()
    if kind in ("motion", "prop"):
        the_cut["actors"] = [{"id": "a", "prop": "official", "motion": "stand", kind: new}]
    else:
        the_cut[kind] = new
    # Another toon3d module names the backend, so the removed one is reported as unknown there, not as blender.
    cuts = write_cuts(tmp_path, the_cut)
    plan = cli("render", str(cuts), "--out", str(tmp_path / "o"), "--dry-run", toon=toon)
    assert plan.returncode == 0, plan.stderr
    shutil.rmtree(toon / sub / new)
    assert new not in {m["id"] for m in json.loads(cli("list", "--backend", "toon3d", "--kind", kind, "--json", toon=toon).stdout)}
    gone = cli("render", str(cuts), "--out", str(tmp_path / "o"), "--dry-run", toon=toon)
    assert gone.returncode == 2 and f"unknown {kind} {new!r}" in gone.stderr, gone.stderr
    assert tree_digest(toon) == before, "adding and deleting a folder must leave every other file alone"


def test_the_scene_holds_only_the_modules_the_cuts_use(toon):
    spec_ = importlib.util.spec_from_file_location("kit_cli_toon3d_test", KIT / "cli.py")
    cli_mod = importlib.util.module_from_spec(spec_)
    spec_.loader.exec_module(cli_mod)
    clone(toon, "props", "cursor", "cursor-again")
    reg = registry.Registry(toon, "toon3d")
    resolved = registry.resolve_cut(reg, cut(actors=[{"prop": "cursor-again", "motion": "glide"}]))
    scene = cli_mod.toon3d_scene(reg, [resolved])
    assert 'define("prop", "cursor-again"' in scene and 'define("motion", "glide"' in scene
    assert 'define("prop", "official"' not in scene
    assert scene.rstrip().endswith("Toon3D.kit.start();")


# ---------------------------------------------------------------- what is refused


def problems_of(toon):
    return registry.Registry(toon, "toon3d").problems


def change(toon, sub, mid, **updates):
    path = toon / sub / mid / "module.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data.update(updates)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def test_a_missing_or_entry_less_module_js_is_named_and_not_loaded(toon):
    (toon / "cameras" / "dolly" / "module.js").write_text("function wrong() {}\n", encoding="utf-8")
    (toon / "motions" / "stand" / "module.js").unlink()
    reg = registry.Registry(toon, "toon3d")
    assert any("cameras/dolly" in p and "function path()" in p for p in reg.problems)
    assert any("motions/stand" in p and "module.js is missing" in p for p in reg.problems)
    assert "stand" not in reg.modules["motion"] and "dolly" not in reg.modules["camera"]


def test_an_indented_entry_is_not_a_top_level_entry(toon):
    (toon / "cameras" / "dolly" / "module.js").write_text("if (x) {\n  function path() {}\n}\n", encoding="utf-8")
    assert any("function path()" in p for p in problems_of(toon))


def test_a_missing_default_look_is_named(toon):
    shutil.rmtree(toon / "looks" / "ink")
    assert any("the default look is missing" in p for p in problems_of(toon))


@pytest.mark.parametrize(("updates", "message"), [
    ({"id": "other"}, "must equal the folder"),
    ({"surprise": 1}, "unknown key 'surprise'"),
    ({"params": {"n": {"type": "records", "default": [], "label": {"ko": "가", "en": "a"}}}}, "needs fields"),
    ({"params": {"n": {"type": "records", "default": [], "label": {"ko": "가", "en": "a"}, "fields": {"x": {"type": "number"}}}}}, "field x needs a type and label"),
    ({"params": {"n": {"type": "points", "default": [[1]], "label": {"ko": "가", "en": "a"}}}}, "list of [x, y]"),
    ({"params": {"n": {"type": "image", "default": 3, "label": {"ko": "가", "en": "a"}}}}, "not an image path"),
    ({"params": {"n": {"type": "color", "default": "", "label": {"ko": "가", "en": "a"}}}}, "not a six-digit hex"),
])
def test_bad_module_json_is_named(toon, updates, message):
    change(toon, "motions", "stand", **updates)
    problems = problems_of(toon)
    assert any(message in p for p in problems), problems


def actor(**kw):
    return {"id": "a", "prop": "official", "motion": "stand", **kw}


@pytest.mark.parametrize(("kw", "message"), [
    ({"id": "bad id"}, "letters, digits"),
    ({"frames": 0}, "frames must be"),
    ({"seed": 1}, "unknown key 'seed'"),
    ({"extra": 1}, "unknown key 'extra'"),
    ({"stage": None}, "stage is required"),
    ({"actors": []}, "non-empty list"),
    ({"actors": "x"}, "non-empty list"),
    ({"actors": [{"prop": "official"}]}, "motion is required"),
    ({"actors": [actor(), actor()]}, "used twice"),
    ({"actors": [actor(id="a b")]}, "letters, digits"),
    ({"actors": [actor(wat=1)]}, "unknown key 'wat'"),
    ({"actors": [actor(motion="nope")]}, "unknown motion 'nope'"),
    ({"actors": [actor(prop="nope")]}, "unknown prop 'nope'"),
    ({"stage": "nope"}, "unknown stage 'nope'"),
    ({"camera": "nope"}, "unknown camera 'nope'"),
    ({"look": "nope"}, "unknown look 'nope'"),
    ({"params": {"look": {"preset": "nope"}}}, "not one of"),
    ({"params": {"look": {"wat": 1}}}, "no param 'wat'"),
    ({"params": {"prop": {}}}, "unknown kind 'prop' here"),
    ({"params": {"camera": {"fov": 500}}}, "above the maximum 90"),
    ({"actors": [actor(params={"motion": {"scale": 99}})]}, "above the maximum 5"),
    ({"actors": [actor(params={"motion": {"scale": 0}})]}, "below the minimum 0.2"),
    ({"actors": [actor(params={"motion": {"blink": 1.5}})]}, "not an integer"),
    ({"actors": [actor(params={"motion": {"expr": "nope"}})]}, "not one of"),
    ({"actors": [actor(params={"prop": {"color": "red"}})]}, "not a six-digit hex"),
    ({"actors": [actor(params={"wat": {}})]}, "unknown kind 'wat'"),
    ({"actors": [actor(cues={"wat": 1})]}, "no cue 'wat'"),
    ({"actors": [actor(cues={"rise": -1})]}, "must be seconds"),
    ({"cues": {"wat": 1}}, "no module here takes the cue 'wat'"),
    ({"cues": {"rise": "soon"}}, "must be seconds"),
    ({"actors": [{"id": "a", "prop": "plaque", "motion": "stand"}]}, "provides 'figure'"),
    ({"actors": [{"id": "a", "prop": "official", "motion": "pop-in"}]}, "provides 'card'"),
    ({"actors": [{"id": "a", "prop": "plaque", "motion": "stamp-sweep"}]}, "provides 'map'"),
    ({"actors": [{"id": "a", "prop": "text-field", "motion": "pop-in"}]}, "provides 'card'"),
    ({"actors": [actor(prop="official", motion="grip-pull", params={"motion": {"target": "robe"}})]}, "no earlier actor 'robe'"),
])
def test_bad_cuts_are_refused_with_a_clear_message(kw, message):
    with pytest.raises(registry.KitError, match=re.escape(message)):
        registry.resolve_cut(toon_reg(), {**cut(), **kw})


def test_a_prop_and_motion_at_the_top_of_a_toon3d_cut_say_where_they_belong():
    with pytest.raises(registry.KitError, match="under actors"):
        registry.resolve_cut(toon_reg(), {"id": "c", "frames": 30, "stage": "painted-room", "prop": "official", "motion": "stand"})


def test_a_reference_must_point_to_an_earlier_actor():
    robe = {"id": "robe", "prop": "taut-robe", "motion": "tug-sway"}
    grip = {"id": "left", "prop": "official", "motion": "grip-pull", "params": {"motion": {"target": "robe"}}}
    registry.resolve_cut(toon_reg(), cut(actors=[robe, grip]))
    with pytest.raises(registry.KitError, match="no earlier actor 'robe'"):
        registry.resolve_cut(toon_reg(), cut(actors=[grip, robe]))


@pytest.mark.parametrize(("steps", "message"), [
    ("x", "list of objects"),
    ([{"at": 1, "regions": ["a"], "stamps": [], "label": "x", "wat": 1}], "row 0 has no field 'wat'"),
    ([{"at": 1, "regions": ["a"], "stamps": []}], "row 0 is missing the field 'label'"),
    ([{"at": "x", "regions": ["a"], "stamps": [], "label": "x"}], "row 0 field at"),
    ([{"at": 1, "regions": [], "stamps": [], "label": "x"}], "row 0 field regions"),
])
def test_a_records_param_checks_every_row(steps, message):
    bad = {"id": "m", "prop": "wall-map", "motion": "stamp-sweep", "params": {"motion": {"steps": steps}}}
    with pytest.raises(registry.KitError, match=re.escape(message)):
        registry.resolve_cut(toon_reg(), cut(actors=[bad]))


def test_cues_go_to_the_modules_that_declare_them_and_an_actor_cue_wins():
    the_cut = cut(camera="dolly", cues={"impact": 1.5, "rise": 2.0}, actors=[actor(), actor(id="b", cues={"rise": 3.0})])
    got = registry.resolve_cut(toon_reg(), the_cut)
    assert got["camera_cues"] == {"impact": 1.5}
    assert [a["cues"]["rise"] for a in got["actors"]] == [2.0, 3.0]


def test_file_wide_defaults_only_touch_modules_that_have_them():
    data = registry.Kit().resolve_file({"defaults": {"params": {"prop": {"hat": "gat"}}}, "cuts": [cut(actors=[actor(), {"id": "p", "prop": "plaque", "motion": "pop-in"}])]})
    assert data["cuts"][0]["actors"][0]["params"]["prop"]["hat"] == "gat"
    assert "hat" not in data["cuts"][0]["actors"][1]["params"]["prop"]


def test_a_missing_image_is_refused_before_anything_renders(tmp_path):
    bad = cut(actors=[{"prop": "logo-frame", "motion": "pop-in", "params": {"prop": {"image": "no-such.png"}}}])
    out = tmp_path / "never"
    done = cli("render", str(write_cuts(tmp_path, bad)), "--out", str(out))
    assert done.returncode == 2 and "no image at" in done.stderr and "no-such.png" in done.stderr
    assert not out.exists()


def test_an_image_that_is_not_a_picture_is_refused(tmp_path):
    (tmp_path / "note.txt").write_text("x", encoding="utf-8")
    bad = cut(actors=[{"prop": "logo-frame", "motion": "pop-in", "params": {"prop": {"image": "note.txt"}}}])
    done = cli("render", str(write_cuts(tmp_path, bad)), "--out", str(tmp_path / "o"), "--dry-run")
    assert done.returncode == 2 and "not a png" in done.stderr


# ---------------------------------------------------------------- the real path, through the pinned HyperFrames


SMALL = {"w": 136, "h": 240, "fps": 30}


@needs_hf
def test_the_example_renders_a_still_of_every_cut(tmp_path):
    data = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    for c in data["cuts"]:  # the example names its image relative to its own folder; this copy lives elsewhere
        for actor in c["actors"]:
            prop = actor.get("params", {}).get("prop", {})
            if prop.get("image"):
                assert (EXAMPLE.parent / prop["image"]).resolve() == ICON
                prop["image"] = str(ICON)
    path = tmp_path / "small.json"
    path.write_text(json.dumps({**data, **SMALL}, ensure_ascii=False), encoding="utf-8")
    done = cli("render", str(path), "--out", str(tmp_path / "o"), "--build", str(tmp_path / "b"), "--stills", "0.9")
    assert done.returncode == 0, done.stderr[-800:]
    made = {p.parent.name for p in (tmp_path / "b" / "stills").rglob("0.9.png")}
    assert made == {c["id"] for c in data["cuts"]}


@needs_hf
def test_a_clip_renders_the_cut_values_in_korean_and_english_and_repeats_exactly(tmp_path):
    the_cut = {"id": "words", "frames": 8, "stage": "painted-room", "camera": "hold", "actors": [
        {"id": "ko", "prop": "plaque", "motion": "pop-in", "params": {"prop": {"text": "안녕하세요"}, "motion": {"at_y": 2.4, "in_seconds": 0}}},
        {"id": "en", "prop": "plaque", "motion": "pop-in", "params": {"prop": {"text": "A long English line that has to shrink"}, "motion": {"at_y": 1.4, "in_seconds": 0}}},
    ]}
    path = write_cuts(tmp_path, the_cut, **SMALL)
    for name in ("a", "b"):
        done = cli("render", str(path), "--out", str(tmp_path / name), "--build", str(tmp_path / f"build-{name}"))
        assert done.returncode == 0, done.stderr[-800:]
    framemd5 = [subprocess.run([FFMPEG, "-v", "error", "-i", str(tmp_path / n / "words.mp4"), "-f", "framemd5", "-"], capture_output=True, text=True, check=True).stdout for n in "ab"]
    assert framemd5[0] and framemd5[0] == framemd5[1]


@needs_hf
def test_a_module_that_throws_fails_the_render_and_names_the_error(tmp_path, toon):
    (toon / "motions" / "stand" / "module.js").write_text("function build(kit, p) {\n  kit.spawn();\n  return () => { const v = undefined; v.boom; };\n}\n", encoding="utf-8")
    path = write_cuts(tmp_path, cut(frames=4), **SMALL)
    done = cli("render", str(path), "--out", str(tmp_path / "o"), "--build", str(tmp_path / "b"), toon=toon)
    assert done.returncode != 0 and "reading 'boom'" in done.stderr
    assert not list((tmp_path / "o").glob("*.mp4"))


@needs_hf
def test_an_image_param_reaches_the_page(tmp_path):
    the_cut = cut(frames=2, camera="hold", actors=[{"prop": "logo-frame", "motion": "pop-in", "params": {"prop": {"image": str(ICON)}, "motion": {"in_seconds": 0}}}])
    done = cli("render", str(write_cuts(tmp_path, the_cut, **SMALL)), "--out", str(tmp_path / "o"), "--build", str(tmp_path / "b"))
    assert done.returncode == 0, done.stderr[-800:]
    plan = json.loads((tmp_path / "b" / "kit-plan.json").read_text(encoding="utf-8"))
    name = plan["shots"][0]["opts"]["actors"][0]["params"]["prop"]["image"]
    assert (tmp_path / "b" / "kit-tex" / name).is_file() and "/" not in name
