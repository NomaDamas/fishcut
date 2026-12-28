"""Local sounds (non-redistributable effects kept on this computer) are found by the sound-effect consumers and by
nothing that builds, packs, checks or reviews the shared library."""

import hashlib
import json
import shutil
from pathlib import Path

import pytest

import library_pack as pack
import local_sounds as local


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def kit(tmp_path, monkeypatch):
    folder = tmp_path / "kit"
    (folder / "mixkit").mkdir(parents=True)
    data = b"RIFF" + b"local" * 20
    (folder / "mixkit/riser.wav").write_bytes(data)
    row = {"id": "mix_790", "name": "Riser", "path": "mixkit/riser.wav", "sha256": sha(data), "impact": 0.5, "duration": 1.0}
    (folder / "manifest.jsonl").write_text(json.dumps(row) + "\n", encoding="utf-8")
    monkeypatch.setenv(local.ENV, str(folder / "manifest.jsonl"))
    return folder


def test_without_a_manifest_nothing_is_local(tmp_path, monkeypatch):
    monkeypatch.setenv(local.ENV, str(tmp_path / "absent.jsonl"))
    assert local.load() == {}
    shared = {"sfx_001": {"id": "sfx_001"}}
    assert local.sfx_rows(shared) == shared
    monkeypatch.setenv(local.ENV, "")  # an empty value turns the index off
    assert local.manifest_path() is None and local.load() == {}


def test_the_default_manifest_is_in_the_kit_under_the_home_folder(monkeypatch, tmp_path):
    monkeypatch.delenv(local.ENV, raising=False)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("FISHCUT_HOME", raising=False)
    assert local.manifest_path() == tmp_path / ".fishcut/library/sfx-local/manifest.jsonl"
    monkeypatch.setenv("FISHCUT_HOME", str(tmp_path / "elsewhere"))
    assert local.manifest_path() == tmp_path / "elsewhere/library/sfx-local/manifest.jsonl"


# ebe0aa1fd: relocating the data directory moves the manifest with it unless a per-kit override is supplied.
@pytest.mark.parametrize("depth", range(5))
@pytest.mark.parametrize("override", ["unset", "explicit", "disabled"])
def test_manifest_path_follows_the_selected_data_root(tmp_path, depth, override):
    home = tmp_path.joinpath(*[f"폴더 {i}" for i in range(depth)])
    env = {"FISHCUT_HOME": str(home)}
    expected = home / "library" / "sfx-local" / "manifest.jsonl"
    if override == "explicit":
        expected = tmp_path / f"custom {depth}.jsonl"
        env[local.ENV] = str(expected)
    elif override == "disabled":
        expected = None
        env[local.ENV] = ""
    assert local.manifest_path(env) == expected


def test_rows_get_an_absolute_path_and_a_local_mark(kit):
    row = local.load()["mix_790"]
    assert row["local"] is True and row["kind"] == "sfx"
    assert Path(row["path"]) == (kit / "mixkit/riser.wav").resolve()
    assert local.verified_path(row) == Path(row["path"])


def test_a_local_id_never_shadows_a_shared_one(kit):
    with pytest.raises(local.LocalSoundError, match="mix_790.*shared library index"):
        local.load({"mix_790": {}})
    with pytest.raises(local.LocalSoundError, match="mix_790"):
        local.sfx_rows({"mix_790": {"id": "mix_790"}})


def test_a_duplicate_id_in_the_manifest_is_an_error(kit):
    manifest = kit / "manifest.jsonl"
    manifest.write_text(manifest.read_text() * 2, encoding="utf-8")
    with pytest.raises(local.LocalSoundError, match="mix_790.*same manifest"):
        local.load()


@pytest.mark.parametrize("bad", ["../outside.wav", "/etc/hosts"])
def test_a_path_cannot_leave_the_kit(kit, bad):
    (kit / "manifest.jsonl").write_text(json.dumps({"id": "x_1", "path": bad, "sha256": "0" * 64}) + "\n", encoding="utf-8")
    with pytest.raises(local.LocalSoundError, match="x_1.*leaves the kit"):
        local.load()


def test_a_row_needs_its_sha256(kit):
    (kit / "manifest.jsonl").write_text(json.dumps({"id": "x_1", "path": "a.wav"}) + "\n", encoding="utf-8")
    with pytest.raises(local.LocalSoundError, match="x_1.*sha256"):
        local.load()


def test_a_changed_file_stops_with_the_id_and_never_plays(kit):
    (kit / "mixkit/riser.wav").write_bytes(b"another sound")
    with pytest.raises(local.LocalSoundError, match="local sound mix_790.*sha256"):
        local.verified_path(local.load()["mix_790"])


def test_a_missing_file_stops_with_the_id(kit):
    (kit / "mixkit/riser.wav").unlink()
    with pytest.raises(local.LocalSoundError, match="local sound mix_790.*missing"):
        local.verified_path(local.load()["mix_790"])


def test_an_unknown_id_is_explained_only_when_a_kit_exists(tmp_path, monkeypatch, kit):
    assert "mix_999" in local.unavailable("mix_999") and "neither the shared index" in local.unavailable("mix_999")
    monkeypatch.setenv(local.ENV, str(tmp_path / "absent.jsonl"))
    assert local.unavailable("mix_790") is None  # no kit: the message of the shared index is all there is


# ---- the shared library never sees them

@pytest.fixture
def library(tmp_path, kit):
    root, source = tmp_path / "checkout", tmp_path / "source"
    path = "sfx/001_a.wav"
    (source / "sfx").mkdir(parents=True)
    (source / path).write_bytes(b"RIFF-shared")
    index = root / "packages/core/library/audio/index.jsonl"
    index.parent.mkdir(parents=True)
    index.write_text(json.dumps({"id": "sfx_001", "kind": "sfx", "path": "audio/" + path, "license": "unknown"}) + "\n", encoding="utf-8")
    return root, source


def test_pack_build_ignores_local_sounds(library, tmp_path):
    # the pack's check is the Fishcut CLI's (packages/core/addons/audio-pack.ts) and reads only this pack.json
    root, source = library
    archive, manifest_file = pack.build(root, source, tmp_path / "release", "assets-test-v1")
    shutil.copyfile(manifest_file, root / pack.MANIFEST)
    manifest = json.loads((root / pack.MANIFEST).read_text(encoding="utf-8"))
    assert [f["path"] for f in manifest["files"]] == ["sfx/001_a.wav"]
    assert "mix_790" not in (root / pack.MANIFEST).read_text(encoding="utf-8")
    assert "mix_790" not in json.dumps(pack.index_entries(root))


def test_the_library_scripts_do_not_know_the_local_index():
    scripts = Path(__file__).resolve().parents[1]
    for name in ("library_pack.py", "audio_index.py", "audio_clap.py"):
        assert "local_sounds" not in (scripts / name).read_text(encoding="utf-8"), name


def test_merge_and_board_leave_local_sounds_out(library, tmp_path, monkeypatch):
    import importlib.util
    import sys
    import types

    for name in ("librosa", "numpy", "pyloudnorm"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    spec = importlib.util.spec_from_file_location("audio_index_local_test", Path(__file__).resolve().parents[1] / "audio_index.py")
    audio_index = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(audio_index)
    root, _ = library
    lib = root / "packages/core/library"
    review = tmp_path / "review.json"
    review.write_text(json.dumps({"mix_790": {"tier": "core", "use_for": ["riser"], "memo": "x"}}), encoding="utf-8")
    before = (lib / "audio/index.jsonl").read_text(encoding="utf-8")
    audio_index.merge(lib, review)
    assert (lib / "audio/index.jsonl").read_text(encoding="utf-8") == before
    audio_index.board(lib)
    assert "mix_790" not in (lib / "audio/board.html").read_text(encoding="utf-8")
