"""audio_index.py build empties audio/<kind>/ before it copies the sources in. After `./fishcut library link` that
folder is a link to someone's own sound folder, so build must refuse it and leave those files alone."""

import importlib.util
import json
import sys
import types
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "audio_index.py"


@pytest.fixture
def audio_index(monkeypatch):
    # build refuses before it reads any audio, so the analysis libraries can be empty stand-ins
    for name in ("librosa", "numpy", "pyloudnorm"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    spec = importlib.util.spec_from_file_location("audio_index_under_test", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("link", ["audio/sfx", "audio"])
def test_build_refuses_a_linked_folder_and_deletes_nothing(audio_index, tmp_path, link):
    mine = tmp_path / "my-sounds"  # the user's own folder the link points at
    original = mine / ("001_뽁.wav" if link == "audio/sfx" else "sfx/001_뽁.wav")
    original.parent.mkdir(parents=True)
    original.write_bytes(b"RIFF original")
    lib = tmp_path / "repo/library"
    (lib / link).parent.mkdir(parents=True)
    (lib / link).symlink_to(mine, target_is_directory=True)
    src = tmp_path / "new-sounds"
    src.mkdir()
    (src / "002_딩.wav").write_bytes(b"RIFF new")

    with pytest.raises(SystemExit, match="is a link"):
        audio_index.build([src], lib, "sfx")
    assert [p for p in mine.rglob("*") if p.is_file()] == [original]
    assert original.read_bytes() == b"RIFF original"


@pytest.fixture
def offline(audio_index, monkeypatch):
    """No audio analysis or ffmpeg: a file's 'sound' is its bytes, so equal bytes are the same sound."""
    monkeypatch.setattr(audio_index, "features", lambda p: {"duration": 30.0, "lufs": -16.0,
                                                           "audio_hash": p.read_bytes().hex()[:12]})
    monkeypatch.setattr(audio_index, "energy_curve", lambda p: [0.2, 1.0])
    monkeypatch.setattr(audio_index, "run", lambda cmd: "")
    return audio_index


def write_index(lib, rows):
    (lib / "audio").mkdir(parents=True, exist_ok=True)
    (lib / "audio/index.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")


def read_index(lib):
    return {r["name"]: r for r in map(json.loads, (lib / "audio/index.jsonl").read_text(encoding="utf-8").splitlines())}


# d989d71ee: linked library destinations are rejected before indexing, independent of library kind or link depth.
@pytest.mark.parametrize("kind", ["bgm", "sfx"])
@pytest.mark.parametrize("level", ["library", "audio", "kind"])
def test_build_preserves_a_linked_library_at_each_layout_level(audio_index, tmp_path, kind, level):
    lib = tmp_path / "library"
    destination = {"library": lib, "audio": lib / "audio", "kind": lib / "audio" / kind}[level]
    mine = tmp_path / "sounds"
    mine.mkdir()
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.symlink_to(mine, target_is_directory=True)
    saved = lib / "audio" / kind / "existing.wav"
    saved.parent.mkdir(parents=True, exist_ok=True)
    saved.write_bytes(b"existing sound")
    before = sorted(p.relative_to(mine) for p in mine.rglob("*"))
    with pytest.raises(SystemExit, match="is a link"):
        audio_index.build([], lib, kind)
    assert sorted(p.relative_to(mine) for p in mine.rglob("*")) == before
    assert saved.read_bytes() == b"existing sound"


# 68432d981: indexes built on different machines can be shared, including old reviewed IDs and duplicates.
@pytest.mark.parametrize("depth", range(4))
@pytest.mark.parametrize("direct_file", [False, True])
def test_build_source_labels_survive_relocation(offline, tmp_path, depth, direct_file):
    relative = Path(*(f"녹음 {i}" for i in range(depth)))
    tracks = ("A track - Band.mp3", "B copy - Band.mp3")
    lib = tmp_path / "library"
    for machine in ("old checkout", "other machine"):
        bundle = tmp_path / machine / "sounds"
        folder = bundle / relative
        folder.mkdir(parents=True)
        paths = [folder / name for name in tracks]
        for path in paths:
            path.write_bytes(b"identical sound")
        if machine == "old checkout":
            write_index(lib, [{"id": "bgm_041", "kind": "bgm", "src": str(paths[0]), "tier": "core"}])
        offline.build(paths if direct_file else [bundle], lib, "bgm")
        rows = read_index(lib)
        assert set(rows) == {"A track"}
        row = rows["A track"]
        labels = [p.name if direct_file else str(p.relative_to(bundle.parent)) for p in paths]
        assert (row["id"], row["tier"], row["src"], row["dup_srcs"]) == ("bgm_041", "core", labels[0], labels[1:])


# 7a687c20b: each supported library audio extension is ignored, wherever a source is staged in the checkout.
def test_audio_source_extensions_are_ignored_at_every_directory_depth(audio_index):
    import subprocess

    files = [
        "/".join([*(f"example{n}" for n in range(depth)), "sample" + extension])
        for extension in sorted(audio_index.AUDIO_EXT) for depth in range(4)
    ]
    repo = SCRIPT.parents[2]
    result = subprocess.run(["git", "-C", str(repo), "check-ignore", "--no-index", "--stdin"],
                            input="\n".join(files) + "\n", text=True, capture_output=True, check=True)
    assert set(result.stdout.splitlines()) == set(files)


def test_build_keeps_the_ids_projects_already_use(offline, tmp_path):
    # projects name BGM by id; a new track that sorts first must not shift bgm_001 and bgm_002 onto other songs
    src = tmp_path / "bgm"
    src.mkdir()
    for title in ("Apple", "Banana", "Cherry"):
        (src / f"{title} - Band.mp3").write_bytes(title.encode())
    lib = tmp_path / "library"
    write_index(lib, [{"id": "bgm_001", "kind": "bgm", "name": "Banana", "src": "bgm/Banana - Band.mp3", "tier": "core"},
                      {"id": "bgm_002", "kind": "bgm", "name": "Cherry", "src": "bgm/Cherry - Band.mp3"}])

    offline.build([src], lib, "bgm")

    rows = read_index(lib)
    assert {n: r["id"] for n, r in rows.items()} == {"Banana": "bgm_001", "Cherry": "bgm_002", "Apple": "bgm_003"}
    assert rows["Banana"]["tier"] == "core"
    assert (lib / rows["Apple"]["path"]).name == "003_Apple.mp3"


# 6adf9fbfc: a rebuild keeps each surviving source's ID even when earlier-sorting songs are added or removed.
@pytest.mark.parametrize("survivors", range(1, 8))
def test_rebuilds_preserve_existing_track_ids_across_membership_changes(offline, tmp_path, survivors):
    src = tmp_path / "tracks"
    src.mkdir()
    lib = tmp_path / "library"
    titles = ("Bravo", "Delta", "Foxtrot")
    for title in titles:
        (src / f"{title}.mp3").write_bytes(title.encode())
    offline.build([src], lib, "bgm")
    original = {title: row["id"] for title, row in read_index(lib).items()}
    kept = {title for i, title in enumerate(titles) if survivors & (1 << i)}
    for title in set(titles) - kept:
        (src / f"{title}.mp3").unlink()
    for title in ("Alpha", "Echo"):
        (src / f"{title}.mp3").write_bytes(title.encode())
    offline.build([src], lib, "bgm")
    updated = {title: row["id"] for title, row in read_index(lib).items()}
    assert {title: updated[title] for title in kept} == {title: original[title] for title in kept}
    assert set(updated.values()) - set(original.values()) == {"bgm_004", "bgm_005"}
    assert len(set(updated.values())) == len(updated)


def test_add_appends_to_a_linked_library_and_moves_nothing(offline, tmp_path):
    mine = tmp_path / "my-bgm"  # the folder `./fishcut library link` points audio/bgm at
    mine.mkdir()
    (mine / "001_Old.mp3").write_bytes(b"old")
    lib = tmp_path / "library"
    write_index(lib, [{"id": "bgm_001", "kind": "bgm", "name": "Old", "src": "bgm/Old - Band.mp3",
                       "path": "audio/bgm/001_Old.mp3", "audio_hash": b"old".hex()[:12]}])
    (lib / "audio/bgm").symlink_to(mine, target_is_directory=True)
    new = tmp_path / "made"
    new.mkdir()
    (new / "Arcade Pulse 1 - Stable Audio 3.mp3").write_bytes(b"pulse")
    (new / "Same As Old - Someone.mp3").write_bytes(b"old")

    offline.add(sorted(new.iterdir()), lib, "bgm", license="stable_audio_3_community", memo="seed 1")

    rows = read_index(lib)
    assert set(rows) == {"Old", "Arcade Pulse 1"}  # the copy of an indexed sound is skipped
    pulse = rows["Arcade Pulse 1"]
    assert (pulse["id"], pulse["artist"], pulse["license"], pulse["memo"]) == (
        "bgm_002", "Stable Audio 3", "stable_audio_3_community", "seed 1")
    assert sorted(p.name for p in mine.iterdir()) == ["001_Old.mp3", "002_Arcade_Pulse_1.mp3"]
    assert (lib / "audio/src/bgm/Arcade Pulse 1 - Stable Audio 3.mp3").read_bytes() == b"pulse"


def test_an_added_riser_keeps_its_quiet_start_and_its_id_through_a_later_build(offline, tmp_path, monkeypatch):
    # a riser swells out of near silence; trimming it changes its length and where its peak lands (#845)
    commands = []

    def ffmpeg(cmd):
        commands.append(cmd)
        if cmd[0] == offline.FFMPEG and "showwavespic" not in " ".join(cmd):
            Path(cmd[-1]).write_bytes(Path(cmd[cmd.index("-i") + 1]).read_bytes())
        return ""

    def staged():
        """source file name -> was it trimmed"""
        return {Path(c[c.index("-i") + 1]).name: "-af" in c for c in commands
                if c[0] == offline.FFMPEG and "showwavespic" not in " ".join(c)}

    monkeypatch.setattr(offline, "run", ffmpeg)
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    (bundle / "001_뽁.wav").write_bytes(b"pop")
    lib = tmp_path / "library"
    offline.build([bundle], lib, "sfx")
    made = tmp_path / "made"
    made.mkdir()
    (made / "Cinematic trailer riser.wav").write_bytes(b"riser")

    commands.clear()
    offline.add([made / "Cinematic trailer riser.wav"], lib, "sfx", license="mixkit_sfx_free", keep_start=True)
    assert staged() == {"Cinematic trailer riser.wav": False}
    rows = read_index(lib)
    assert (rows["Cinematic trailer riser"]["id"], rows["Cinematic trailer riser"]["keep_start"]) == ("sfx_002", True)

    commands.clear()
    offline.build([bundle, lib / "audio/src/sfx"], lib, "sfx")  # the documented rebuild keeps added sounds
    rows = read_index(lib)
    assert {n: r["id"] for n, r in rows.items()} == {"뽁": "sfx_001", "Cinematic trailer riser": "sfx_002"}
    assert rows["Cinematic trailer riser"]["license"] == "mixkit_sfx_free"
    assert staged() == {"001_뽁.wav": True, "Cinematic trailer riser.wav": False}


def test_a_build_keeps_the_usage_notes(offline, tmp_path):
    lib = tmp_path / "library"
    src = tmp_path / "bundle"
    src.mkdir()
    (src / "001_Old.mp3").write_bytes(b"old")
    usage = [{"note": "맨 앞이면 뒤부터", "start": [0.4, 0.5], "by": "agent", "at": "2026-11-06T15:20:00+0900"}]
    write_index(lib, [{"id": "bgm_001", "kind": "bgm", "name": "Old", "src": "bundle/001_Old.mp3", "usage": usage}])
    offline.build([src], lib, "bgm")
    assert next(iter(read_index(lib).values()))["usage"] == usage


def replaceable(lib, audio_index):
    (lib / "audio/sfx").mkdir(parents=True)
    (lib / "audio/waves").mkdir()
    (lib / "audio/sfx/128_riser.wav").write_bytes(b"old-audio")
    write_index(lib, [
        {"id": "sfx_001", "kind": "sfx", "name": "pop", "src": "sfx/pop.wav", "path": "audio/sfx/001_pop.wav",
         "audio_hash": b"pop".hex()},
        {"id": "sfx_128", "kind": "sfx", "name": "riser", "src": "sfx/riser.wav", "path": "audio/sfx/128_riser.wav",
         "duration": 2.575, "impact": 2.491, "audio_hash": "old", "tier": "core", "use_for": ["tension"], "memo": "old",
         "reviewed": True, "keep_start": True, "license": "mixkit_sfx_free", "usage": [{"note": "n"}]}])


def test_replace_swaps_the_audio_and_keeps_what_is_about_the_sound(offline, tmp_path, monkeypatch):
    lib = tmp_path / "library"
    replaceable(lib, offline)
    commands = []

    def ffmpeg(cmd):
        commands.append(cmd)
        if "showwavespic" not in " ".join(cmd):
            Path(cmd[-1]).write_bytes(Path(cmd[cmd.index("-i") + 1]).read_bytes())
        return ""

    monkeypatch.setattr(offline, "run", ffmpeg)
    new = tmp_path / "trimmed.wav"
    new.write_bytes(b"new-audio")
    offline.replace("sfx_128", new, lib, memo="trimmed")
    row = read_index(lib)["riser"]
    assert (lib / row["path"]).read_bytes() == b"new-audio" and row["path"] == "audio/sfx/128_riser.wav"
    assert row["memo"] == "trimmed" and row["duration"] == 30.0 and row["audio_hash"] == b"new-audio".hex()[:12]
    for key, value in (("id", "sfx_128"), ("tier", "core"), ("reviewed", True), ("use_for", ["tension"]),
                       ("license", "mixkit_sfx_free"), ("keep_start", True), ("usage", [{"note": "n"}])):
        assert row[key] == value
    assert not any("-af" in c for c in commands)  # keep_start: the quiet start stays
    assert any("showwavespic" in " ".join(c) for c in commands)  # the wave is drawn again
    assert (lib / "audio/src/sfx/riser.wav").read_bytes() == b"new-audio"  # a later build reads this one
    # a second replace keeps the first original beside it, where a build does not read it as audio
    other = tmp_path / "other.wav"
    other.write_bytes(b"other-audio")
    offline.replace("sfx_128", other, lib)
    assert read_index(lib)["riser"]["memo"] == "trimmed"
    assert sorted(p.name for p in (lib / "audio/src/sfx").iterdir())[0] == "riser.wav"
    assert len(list((lib / "audio/src/sfx").glob("riser.wav.replaced-*"))) == 1


def test_replace_refuses_the_same_sound_as_another_id_and_a_linked_folder(offline, tmp_path, monkeypatch):
    lib = tmp_path / "library"
    replaceable(lib, offline)
    monkeypatch.setattr(offline, "run", lambda cmd: Path(cmd[-1]).write_bytes(Path(cmd[cmd.index("-i") + 1]).read_bytes()) or "")
    dup = tmp_path / "dup.wav"
    dup.write_bytes(b"pop")
    before = (lib / "audio/index.jsonl").read_bytes()
    with pytest.raises(SystemExit, match="same sound as sfx_001"):
        offline.replace("sfx_128", dup, lib)
    assert (lib / "audio/index.jsonl").read_bytes() == before and (lib / "audio/sfx/128_riser.wav").read_bytes() == b"old-audio"
    assert not list((lib / "audio/sfx").glob("_replace*"))
    with pytest.raises(SystemExit, match="not a sound effect"):
        offline.replace("sfx_999", dup, lib)
    linked = tmp_path / "linked/library"
    (linked / "audio").mkdir(parents=True)
    (linked / "audio/sfx").symlink_to(lib / "audio/sfx", target_is_directory=True)
    with pytest.raises(SystemExit, match="is a link"):
        offline.replace("sfx_128", dup, linked)
