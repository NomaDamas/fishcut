"""The 3D kit: modules are folders. Add one and it is listed and composes, delete it and it is gone, with no code change;
bad modules, unknown ids, out-of-range values and combinations a module cannot honestly render are all refused before rendering."""

import hashlib
import importlib.util
import json
import os
import py_compile
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
KIT = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "kit"
spec = importlib.util.spec_from_file_location("kit_registry_test", KIT / "registry.py")
registry = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = registry
spec.loader.exec_module(registry)
BLENDER = shutil.which("blender")
needs_blender = pytest.mark.skipif(not BLENDER, reason="blender is not on PATH")


def cli(*args, kit=None):
    env = dict(os.environ)
    env.pop("FISHCUT_3D_KIT", None)
    if kit:
        env["FISHCUT_3D_KIT"] = str(kit)
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], capture_output=True, text=True, env=env)


@pytest.fixture
def kit(tmp_path, monkeypatch):
    """A private copy of the kit, so a test can add and delete modules without touching the checkout."""
    monkeypatch.setenv("FISHCUT_CUT_ID_RULE", str(ROOT / "packages/core/providers/visual/cut-id.json"))
    root = tmp_path / "kit"
    shutil.copytree(KIT, root, ignore=shutil.ignore_patterns("__pycache__"))
    return root


def tree_digest(root):
    out = {}
    for p in sorted(root.rglob("*")):
        if p.is_file() and "__pycache__" not in p.parts:
            out[str(p.relative_to(root))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def clone(root, sub, src, new):
    shutil.copytree(root / sub / src, root / sub / new, ignore=shutil.ignore_patterns("__pycache__"))
    path = root / sub / new / "module.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["id"] = new
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def cut(**kw):
    return {"id": "c", "frames": 90, "prop": "file", "motion": "pop", **kw}


@pytest.mark.parametrize("bad", ["../evil", "-rf", "a/b", "$(x)", "a.b", "x" * 65])
def test_a_cut_id_that_could_leave_a_folder_or_read_as_an_option_is_refused(bad):
    with pytest.raises(registry.KitError, match="cut id"):
        registry.resolve_cut(registry.Registry(KIT), cut(id=bad))


def rejected(message, **kw):
    with pytest.raises(registry.KitError, match=message):
        registry.resolve_cut(registry.Registry(KIT), cut(**kw))


# ---------------------------------------------------------------- the real kit


def test_the_real_kit_is_valid_and_has_every_kind():
    reg = registry.Registry(KIT)
    assert reg.problems == []
    for kind in registry.KINDS:
        assert reg.modules[kind], kind
    done = cli("check")
    assert done.returncode == 0 and done.stdout.startswith("ok")


def test_module_json_is_all_the_editor_needs_and_needs_no_python():
    rows = json.loads(cli("list", "--json").stdout)
    assert {m["kind"] for m in rows} == set(registry.KINDS)
    for m in rows:
        for lang in ("ko", "en"):
            assert m["name"][lang] and m["description"][lang]
        for spec_ in m.get("params", {}).values():
            assert "type" in spec_ and "default" in spec_ and spec_["label"]["ko"] and spec_["label"]["en"]


def test_list_filters_by_kind():
    rows = json.loads(cli("list", "--kind", "look", "--json").stdout)
    assert {m["kind"] for m in rows} == {"look"} and "block" in {m["id"] for m in rows}


@pytest.mark.parametrize("path", [*KIT.glob("*/*/module.py"), KIT / "runtime.py", KIT / "compose.py", KIT / "labels.py", KIT / "cli.py"], ids=lambda p: "/".join(p.parts[-3:]))
def test_module_code_compiles(path, tmp_path):
    py_compile.compile(str(path), cfile=str(tmp_path / "x.pyc"), doraise=True)


def test_the_default_look_is_block_when_a_cut_omits_it():
    reg = registry.Registry(KIT)
    assert registry.DEFAULT_LOOK == "block"
    assert registry.resolve_cut(reg, cut())["look"] == "block"


VARIATIONS = KIT / "examples" / "variations.json"
private_examples = pytest.mark.skipif(not VARIATIONS.is_file(), reason="variations.json is left out of the public export (PUBLIC_EXPORT.md)")


@pytest.mark.parametrize("name", [pytest.param("variations.json", marks=private_examples), "combos.json"])
def test_examples_resolve(name):
    data = registry.resolve_file(registry.Registry(KIT), json.loads((KIT / "examples" / name).read_text(encoding="utf-8")))
    assert data["cuts"]


@private_examples
def test_the_32_variations_are_data_and_c01_is_a01_through_the_default_look():
    raw = json.loads((KIT / "examples" / "variations.json").read_text(encoding="utf-8"))
    by_id = {c["id"]: c for c in raw["cuts"]}
    assert len(by_id) == 32
    assert "look" not in by_id["C01_block"], "C01 must come from the default look, with look omitted"
    data = {c["id"]: c for c in registry.resolve_file(registry.Registry(KIT), raw)["cuts"]}
    assert {**data["C01_block"], "id": "x"} == {**data["A01_static"], "id": "x"}


# Words of one video, personal paths: none may reach a module, since modules ship in the public export.
PROJECT_WORDS = re.compile(r"진짜최종|찐막|최신본|AutoRAG|5537ca|회의록|/User[s]/|seungwon|\bhwp\b", re.I)


@pytest.mark.parametrize("path", [*KIT.glob("*/*/module.json"), *KIT.glob("*/*/module.py"), KIT / "runtime.py", KIT / "compose.py", KIT / "labels.py", KIT / "cli.py", KIT / "registry.py"], ids=lambda p: "/".join(p.parts[-3:]))
def test_modules_hold_no_project_content(path):
    found = PROJECT_WORDS.findall(path.read_text(encoding="utf-8"))
    assert not found, f"{path}: {found}"


# ---------------------------------------------------------------- add and delete with no code change


def write_cuts(tmp_path, **kw):
    path = tmp_path / "cuts.json"
    path.write_text(json.dumps({"cuts": [cut(**kw)]}, ensure_ascii=False), encoding="utf-8")
    return path


@pytest.mark.parametrize(("sub", "kind", "src", "new", "key"), [
    ("motions", "motion", "pop", "pop-again", "motion"),
    ("cameras", "camera", "static", "still-again", "camera"),
    ("looks", "look", "toy", "toy-again", "look"),
    ("props", "prop", "file", "file-again", "prop"),
    ("stages", "stage", "desk", "desk-again", "stage"),
])
def test_add_a_module_folder_then_delete_it(kit, tmp_path, sub, kind, src, new, key):
    before = tree_digest(kit)
    clone(kit, sub, src, new)
    assert new in {m["id"] for m in json.loads(cli("list", "--kind", kind, "--json", kit=kit).stdout)}
    assert cli("check", kit=kit).returncode == 0
    cuts = write_cuts(tmp_path, **{key: new})
    plan = cli("render", str(cuts), "--out", str(tmp_path / "o"), "--dry-run", kit=kit)
    assert plan.returncode == 0, plan.stderr
    assert json.loads(plan.stdout)["shots"][0]["opts"][key] == new
    shutil.rmtree(kit / sub / new)
    assert new not in {m["id"] for m in json.loads(cli("list", "--kind", kind, "--json", kit=kit).stdout)}
    gone = cli("render", str(cuts), "--out", str(tmp_path / "o"), "--dry-run", kit=kit)
    assert gone.returncode == 2 and f"unknown {kind} {new!r}" in gone.stderr
    assert tree_digest(kit) == before, "adding and deleting a folder must leave every other file alone"


def bake(tmp_path, root, the_cut):
    """Build one cut in Blender up to the exported scene: the whole module path except Unity's pixels."""
    tex = tmp_path / "tex"
    reg = registry.Registry(root)
    resolved = registry.resolve_cut(reg, the_cut)
    listing = tmp_path / "labels.json"
    listing.write_text(json.dumps(registry.textures_of(reg, resolved), ensure_ascii=False), encoding="utf-8")
    font = ROOT / "packages" / "core" / "library" / "fonts" / "Pretendard-ExtraBold.otf"
    subprocess.run([sys.executable, str(root / "labels.py"), str(listing), str(tex), str(font)], check=True, capture_output=True)
    out = tmp_path / "scene"
    done = subprocess.run([BLENDER, "-b", "--factory-startup", "-noaudio", "--python-exit-code", "1", "-P", str(root / "compose.py"), "--", "--shot", resolved["id"],
                           "--frames", str(resolved["frames"]), "--w", "108", "--h", "192", "--cues", "{}", "--opts", json.dumps(resolved, ensure_ascii=False),
                           "--tex", str(tex), "--font", str(font), "--lib", str(ROOT / "packages" / "core" / "providers" / "visual" / "stage3d"), "--export", str(out)], capture_output=True, text=True)
    return done, out / "scene.json"


@needs_blender
def test_a_copied_module_really_composes_in_blender_and_a_new_combination_bakes(kit, tmp_path):
    clone(kit, "motions", "pop", "pop-again")
    done, scene = bake(tmp_path, kit, cut(motion="pop-again", look="neon", prop="mug", frames=6, params={"motion": {"count": 2}}))
    assert done.returncode == 0, done.stdout[-1500:] + done.stderr[-500:]
    data = json.loads(scene.read_text())
    assert data["frames"] == 6 and data["objects"]


# ---------------------------------------------------------------- what is refused


def test_a_bad_module_is_reported_and_not_loaded(kit):
    (kit / "motions" / "pop" / "module.json").write_text("{not json", encoding="utf-8")
    reg = registry.Registry(kit)
    assert "pop" not in reg.modules["motion"]
    assert any("motions/pop" in p and "does not parse" in p for p in reg.problems)
    done = cli("check", kit=kit)
    assert done.returncode == 1 and "motions/pop" in done.stdout


def change(kit, sub, mid, **updates):
    path = kit / sub / mid / "module.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data.update(updates)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


@pytest.mark.parametrize(("updates", "message"), [
    ({"id": "other"}, "must equal the folder"),
    ({"kind": "camera"}, "must be 'motion'"),
    ({"name": {"ko": "이름"}}, "name needs ko and en"),
    ({"surprise": 1}, "unknown key 'surprise'"),
    ({"params": {"n": {"type": "number", "default": 5, "min": 0, "max": 1, "label": {"ko": "가", "en": "a"}}}}, "above the maximum"),
    ({"params": {"n": {"type": "wat", "default": 5}}}, "unknown type"),
    ({"params": {"n": {"type": "number", "default": 5}}}, "needs label"),
    ({"requires": {"nonsense": []}}, "unknown key 'nonsense'"),
    ({"textures": [{"style": "tag", "text": "$missing"}]}, "unknown param missing"),
    ({"textures": [{"style": "nope"}]}, "textures entries need a style"),
])
def test_bad_module_json_is_named(kit, updates, message):
    change(kit, "motions", "pop", **updates)
    problems = registry.Registry(kit).problems
    assert any(message in p for p in problems), problems


def test_a_missing_or_entry_less_module_py_is_named(kit):
    (kit / "cameras" / "static" / "module.py").write_text("def wrong(): pass\n", encoding="utf-8")
    (kit / "motions" / "pop" / "module.py").unlink()
    problems = registry.Registry(kit).problems
    assert any("cameras/static" in p and "def path()" in p for p in problems)
    assert any("motions/pop" in p and "module.py is missing" in p for p in problems)


@pytest.mark.parametrize(("kw", "message"), [
    ({"motion": "nope"}, "unknown motion 'nope'"),
    ({"prop": "nope"}, "unknown prop 'nope'"),
    ({"camera": "nope"}, "unknown camera 'nope'"),
    ({"look": "nope"}, "unknown look 'nope'"),
    ({"stage": "nope"}, "unknown stage 'nope'"),
    ({"id": "bad id"}, "letters, digits"),
    ({"frames": 0}, "frames must be"),
    ({"seed": "x"}, "seed must be"),
    ({"extra": 1}, "unknown key 'extra'"),
    ({"params": {"motion": {"count": 99}}}, "above the maximum 27"),
    ({"params": {"motion": {"count": 0}}}, "below the minimum 1"),
    ({"params": {"motion": {"count": 2.5}}}, "not an integer"),
    ({"params": {"motion": {"wat": 1}}}, "no param 'wat'"),
    ({"params": {"wat": {}}}, "unknown kind 'wat'"),
    ({"params": {"look": {"wat": 1}}}, "no param 'wat'"),
    ({"cues": {"wat": 1}}, "no cue 'wat'"),
])
def test_bad_cuts_are_refused_with_a_clear_message(kw, message):
    rejected(message, **kw)


@pytest.mark.parametrize(("kw", "message"), [
    ({"camera": "pass-through"}, "provides 'door'"),
    ({"camera": "as-object"}, "provides 'rider'"),
    ({"camera": "snorricam"}, "provides 'hero-rig'"),
    ({"motion": "flip", "prop": "mug"}, "provides 'card'"),
    ({"stage": "room"}, "stage area of at least"),
    ({"stage": "turntable", "motion": "tower-collapse"}, "stage area of at least"),
])
def test_combinations_a_module_cannot_render_are_refused_and_name_what_would_work(kw, message):
    rejected(message, **kw)


def test_a_refused_combination_says_which_modules_would_work():
    with pytest.raises(registry.KitError, match=r"\(these do: room\)"):
        registry.resolve_cut(registry.Registry(KIT), cut(camera="pass-through"))
    with pytest.raises(registry.KitError, match=r"\(these fit: desk, void\)"):
        registry.resolve_cut(registry.Registry(KIT), cut(stage="turntable"))


def test_render_refuses_a_bad_file_before_touching_anything(tmp_path):
    bad = write_cuts(tmp_path, camera="pass-through")
    out = tmp_path / "never"
    done = cli("render", str(bad), "--out", str(out))
    assert done.returncode == 2 and "provides 'door'" in done.stderr
    assert not out.exists()


def test_duplicate_ids_and_unknown_only_are_refused(tmp_path):
    path = tmp_path / "cuts.json"
    path.write_text(json.dumps({"cuts": [cut(), cut()]}), encoding="utf-8")
    assert "used twice" in cli("render", str(path), "--out", str(tmp_path / "o"), "--dry-run").stderr
    path.write_text(json.dumps({"cuts": [cut()]}), encoding="utf-8")
    assert "no cut named z" in cli("render", str(path), "--out", str(tmp_path / "o"), "--dry-run", "--only", "z").stderr


# ---------------------------------------------------------------- what render needs (#2281)

ALPHA = ROOT / "packages/core/providers/visual/stage3d/tests/fixtures/3d-alpha/cuts.json"
TOON3D_EXAMPLE = ROOT / "packages/core/providers/visual/stage3d/toon3d/kit/examples/vox-skit/cuts.json"


def cli_on_path(path_dir, *args):
    """cli.py with PATH holding only path_dir: no uv, blender or node."""
    env = {k: v for k, v in os.environ.items() if k not in ("FISHCUT_3D_KIT", "FISHCUT_3D_TOON3D_KIT")}
    env["PATH"] = str(path_dir)
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], capture_output=True, text=True, env=env)


@pytest.mark.parametrize(("cuts", "extra", "named", "not_named"), [
    (ALPHA, [], ["uv", "blender"], ["node"]),
    (ALPHA, ["--renderer", "unity"], ["uv"], ["blender", "node"]),
    (TOON3D_EXAMPLE, [], ["node"], ["uv", "blender"]),
], ids=["eevee", "unity", "toon3d"])
def test_render_names_the_missing_programs_of_its_backend_and_how_to_install_them(tmp_path, cuts, extra, named, not_named):
    empty = tmp_path / "bin"
    empty.mkdir()
    out = tmp_path / "clips"
    done = cli_on_path(empty, "render", str(cuts), "--out", str(out), "--only", json.loads(cuts.read_text())["cuts"][0]["id"], *extra)
    assert done.returncode == 1, done.stderr
    first, *install = done.stderr.splitlines()
    assert f"cannot render, {', '.join(named)} {'is' if len(named) == 1 else 'are'} not on PATH" in first
    assert [line.split()[0] for line in install] == named
    assert all(("https://" in line and "brew install" in line) for line in install)
    assert not any(line.split()[0] in not_named for line in install)
    assert not out.exists()
    # the plan needs none of them
    plan = cli_on_path(empty, "render", str(cuts), "--out", str(out), "--dry-run", *extra)
    assert plan.returncode == 0, plan.stderr
    assert json.loads(plan.stdout)["shots"]


def test_toon3d_flags_for_the_blender_backend_are_refused_before_the_programs_are_checked(tmp_path):
    done = cli_on_path(tmp_path, "render", str(TOON3D_EXAMPLE), "--out", str(tmp_path / "o"), "--alpha")
    assert done.returncode == 2 and "--alpha and --manifest are for the Blender backend only" in done.stderr


def test_an_older_python_is_told_what_to_install_before_any_kit_code_runs():
    older = "import runpy, sys; sys.version_info = (3, 10, 9, 'final', 0); runpy.run_path(sys.argv[1], run_name='__main__')"
    done = subprocess.run([sys.executable, "-c", older, str(KIT / "cli.py"), "check"], capture_output=True, text=True)
    assert done.returncode == 1
    assert "fishcut 3d needs Python 3.11 or later" in done.stderr and "python.org" in done.stderr
    assert not done.stdout


# ---------------------------------------------------------------- labels


def test_labels_come_from_the_cut_and_an_empty_tag_draws_nothing():
    reg = registry.Registry(KIT)
    plain = registry.textures_of(reg, registry.resolve_cut(reg, cut(motion="tornado")))
    assert not [t for t in plain if t["style"] == "tag"]
    tagged = registry.textures_of(reg, registry.resolve_cut(reg, cut(motion="tornado", params={"motion": {"tag": "가"}, "prop": {"labels": ["나"], "hero_label": "다", "badge": "e"}})))
    assert {(t["style"], t.get("text")) for t in tagged} == {("tag", "가"), ("file", "나"), ("file-hero", "다")}
    assert registry.texture_name("file", text="나", badge="e") == next(t["name"] for t in tagged if t["style"] == "file")


def test_labels_py_draws_every_style(tmp_path):
    pytest.importorskip("PIL")
    items = [{"name": s, "style": s, **f} for s, f in (("file", {"text": "가", "badge": "x"}), ("file-hero", {"text": "가", "badge": "x"}), ("tag", {"text": "가"}), ("board", {"text": "가"}), ("clock", {}), ("screen", {"lines": ["가"] * 8}))]
    listing = tmp_path / "l.json"
    listing.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
    font = ROOT / "packages" / "core" / "library" / "fonts" / "Pretendard-ExtraBold.otf"
    subprocess.run([sys.executable, str(KIT / "labels.py"), str(listing), str(tmp_path / "t"), str(font)], check=True, capture_output=True)
    assert {p.stem for p in (tmp_path / "t").glob("*.png")} == {i["name"] for i in items}
