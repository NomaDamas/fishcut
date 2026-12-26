"""`./fishcut library pack` freezes exactly the indexed audio, the same bytes every time, into the pack.json that the
Fishcut CLI's `library install|link|check` reads (packages/core/addons/audio-pack.ts; its tests,
packages/core/addons/audio-pack.test.ts, hold the install, link and check cases that were here, and install an archive
this file's build makes)."""

import json
import tarfile
from pathlib import Path

import pytest

import library_pack as pack

ADDONS = json.loads((Path(__file__).resolve().parents[3] / "packages/core/addons/addons.json").read_text(encoding="utf-8"))


@pytest.fixture
def prepared(tmp_path):
    root, source = tmp_path / "checkout", tmp_path / "source"
    rows = []
    for name, kind in (("sfx_001", "sfx"), ("bgm_001", "bgm")):
        path = f"{kind}/한글_{name}.wav"
        file = source / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(b"RIFF" + name.encode() * 20)
        rows.append(dict(id=name, path="audio/" + path, license="unknown"))
    index = root / "packages/core/library/audio/index.jsonl"
    index.parent.mkdir(parents=True)
    index.write_text("\n".join(json.dumps(row) for row in rows), encoding="utf-8")
    archive, manifest_file = pack.build(root, source, tmp_path / "release", "assets-test-v1")
    return root, source, archive, json.loads(manifest_file.read_text(encoding="utf-8"))


def test_pack_contains_only_indexed_audio_and_is_reproducible(prepared, tmp_path):
    root, source, archive, manifest = prepared
    (source / "private-recording.wav").write_bytes(b"not indexed")
    (source / ".env").write_text("not part of an audio pack")
    other, _ = pack.build(root, source, tmp_path / "second", "assets-test-v1")
    assert pack.digest(archive) == pack.digest(other)
    with tarfile.open(archive) as tar:
        assert {e.name for e in tar} == {e["path"] for e in manifest["files"]}
    assert all(e["license"] == "unknown" for e in manifest["files"])


def test_the_pack_json_names_what_the_cli_checks(prepared):
    *_, archive, manifest = prepared
    contract = ADDONS["addons"]["audio-pack"]
    assert manifest["schema"] == contract["pack_schema"]
    assert manifest["repository"] == contract["repository"]
    assert manifest["sha256"] == pack.digest(archive) and manifest["byteLength"] == archive.stat().st_size
    assert manifest["tag"] == "assets-test-v1" and manifest["asset"] == archive.name

