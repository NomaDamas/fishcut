"""snapshot.py and version_watch.py on tiny fake draft folders (all content is plainly fake)."""

import json
import pathlib
import plistlib
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import snapshot  # noqa: E402
import version_watch  # noqa: E402


def fake_draft(root, name, app_version, new_version="1.0.0"):
    d = root / name
    (d / "Timelines" / "TL-FAKE").mkdir(parents=True)
    info = {"id": "FAKE", "version": 1, "new_version": new_version, "last_modified_platform": {"app_version": app_version}, "platform": {"app_version": "0.0.1"}}
    body = json.dumps(info)
    (d / "draft_info.json").write_text(body)
    (d / "draft_info.json.bak").write_text(body)
    (d / "Timelines" / "TL-FAKE" / "draft_info.json").write_text(body)
    (d / "Timelines" / "project.json").write_text("{}")
    (d / "draft_meta_info.json").write_text("{}")
    (d / "draft_settings").write_text("[General]\n")
    (d / "draft_cover.jpg").write_bytes(b"fake-jpg")
    (d / "crypto_key_store.dat").write_bytes(b"fake-key")
    (d / "matting").mkdir()
    (d / "matting" / "big.json").write_text("{}")
    (d / "link.json").symlink_to(d / "draft_meta_info.json")
    return d


def fake_app(root, version, build="1"):
    plist = root / "Fake.app" / "Contents" / "Info.plist"
    plist.parent.mkdir(parents=True)
    plist.write_bytes(plistlib.dumps({"CFBundleShortVersionString": version, "CFBundleVersion": build}))
    return str(root / "Fake.app")


@pytest.fixture
def env(tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    fake_draft(src, "a draft", "8.5.0")
    fake_draft(src, "b-draft", "9.7.1")
    (src / ".recycle_bin").mkdir()
    return src, tmp_path / "out", fake_app(tmp_path / "app1", "9.7.1")


def test_snapshot_copies_round_trip_files_only(env):
    src, out, app = env
    before = sorted(p.relative_to(src).as_posix() for p in src.rglob("*"))
    m = snapshot.build(src, out, "2026-01-02", app)
    assert sorted(p.relative_to(src).as_posix() for p in src.rglob("*")) == before
    assert m["draft_count"] == 2 and m["non_drafts"] == [".recycle_bin"]
    d = next(x for x in m["drafts"] if x["folder"] == "a draft")
    assert set(d["files"]) == {"draft_info.json", "draft_info.json.bak", "Timelines/TL-FAKE/draft_info.json", "Timelines/project.json", "draft_meta_info.json", "draft_settings"}
    assert d["skipped_by_ext"].get(".jpg") == 1 and d["skipped_by_ext"].get(".dat") == 1
    assert d["skipped_by_ext"].get("(symlink/special)") == 1
    assert d["last_modified_app_version"] == "8.5.0"
    assert m["last_modified_versions"] == {"8.5.0": 1, "9.7.1": 1}
    copied = out / "2026-01-02" / "drafts" / "a draft" / "draft_info.json"
    assert copied.read_bytes() == (src / "a draft" / "draft_info.json").read_bytes()
    assert snapshot.sha256(copied) == d["files"]["draft_info.json"]["sha256"]
    assert not (out / "2026-01-02" / "drafts" / "a draft" / "matting").exists()
    saved = json.loads((out / "2026-01-02" / "manifest.json").read_text())
    assert saved["installed_capcut"] == {"version": "9.7.1", "build": "1"}


def test_snapshot_refuses_overwrite_and_bad_places(env):
    src, out, app = env
    snapshot.build(src, out, "2026-01-02", app)
    with pytest.raises(SystemExit):
        snapshot.build(src, out, "2026-01-02", app)
    with pytest.raises(SystemExit):
        snapshot.build(src, src / "inside", "2026-01-03", app)
    with pytest.raises(SystemExit):
        snapshot.build(src, snapshot.REPO / "snap-test-never-created", "2026-01-03", app)
    assert not (snapshot.REPO / "snap-test-never-created").exists()
    with pytest.raises(SystemExit):
        snapshot.build(src, out, "yesterday", app)


def test_version_watch_decisions(env, tmp_path):
    src, out, app = env
    snapshot.build(src, out, "2026-01-02", app)
    m = version_watch.newest_manifest(out)
    assert m and m["as_of"] == "2026-01-02"
    assert version_watch.newest_manifest(tmp_path / "none") is None
    assert version_watch.decide("9.8.0", None, [])[0] is True
    assert version_watch.decide("9.7.1", m, ["b-draft"])[0] is False
    needed, why = version_watch.decide("9.8.0", m, [])
    assert needed is False and "no draft is saved" in why
    needed, why = version_watch.decide("9.8.0", m, ["x"])
    assert needed is True and why.startswith("new snapshot needed")
    assert version_watch.decide("10.0.0", m, ["x"])[0] is True
    assert version_watch.decide("9.10.0", m, ["x"])[0] is True


def test_version_watch_cli_exit_codes(env, tmp_path, capsys):
    src, out, app = env
    snapshot.build(src, out, "2026-01-02", app)
    assert version_watch.main(["--out-root", str(out), "--drafts", str(src), "--app", app]) == 0
    fake_draft(src, "c-new", "9.8.0")
    newer = fake_app(tmp_path / "app2", "9.8.0")
    capsys.readouterr()
    assert version_watch.main(["--out-root", str(out), "--drafts", str(src), "--app", newer]) == 1
    assert "new snapshot needed" in capsys.readouterr().out
