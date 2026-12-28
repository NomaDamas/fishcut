"""Usage notes on library sounds: a person and an agent both write them, and a reader can tell which is which (#890)."""

import argparse
import importlib.machinery
import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts/tools"))
import local_sounds  # noqa: E402
import sound_usage as su  # noqa: E402

loader = importlib.machinery.SourceFileLoader("fishcut_cli_usage", str(ROOT / "scripts/tools/fishcut_tools.py"))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)

NOW = "2026-11-06T15:20:00+0900"


@pytest.fixture
def index(tmp_path):
    file = tmp_path / "audio/index.jsonl"
    file.parent.mkdir()
    # the odd spacing and the 1.0 stay as they are unless that row changes
    file.write_text('{"id": "sfx_001", "name": "뽁",   "duration": 1.0}\n'
                    '{"id": "sfx_128", "name": "riser", "kind": "sfx", "duration": 2.495}\n', encoding="utf-8")
    return file


def row(index, sid):
    return next(r for r in map(json.loads, index.read_text(encoding="utf-8").splitlines()) if r["id"] == sid)


def test_a_note_records_who_and_when_and_touches_only_that_row(index):
    first = index.read_text(encoding="utf-8").splitlines()[0]
    su.add(index, "sfx_128", note="영상 맨 앞이면 뒤부터", start="0.4-0.5", by="agent", now=NOW, said="댕겨쓰면 좋을 거 같아")
    assert row(index, "sfx_128")["usage"] == [{"note": "영상 맨 앞이면 뒤부터", "start": [0.4, 0.5], "by": "agent", "at": NOW,
                                                "said": "댕겨쓰면 좋을 거 같아"}]
    assert index.read_text(encoding="utf-8").splitlines()[0] == first
    su.add(index, "sfx_128", note="전환에도 맞다", by="person", now=NOW)
    assert [(u["by"], "start" in u) for u in row(index, "sfx_128")["usage"]] == [("agent", True), ("person", False)]


@pytest.mark.parametrize("text, want", [("0.45", [0.45, 0.45]), ("0.4-0.5", [0.4, 0.5]), ("0.4~0.5", [0.4, 0.5]),
                                        (1, [1.0, 1.0]), ([0.4, 0.5], [0.4, 0.5]), ("", None), (None, None)])
def test_a_start_is_one_value_or_a_range(text, want):
    assert su.parse_start(text) == want


@pytest.mark.parametrize("bad", ["soon", "0.5-0.4", "-1", [0.5, 0.4], True, [1, 2, 3]])
def test_a_bad_start_is_refused(bad):
    with pytest.raises(su.UsageError) as e:
        su.parse_start(bad)
    assert e.value.code == "INVALID"


def test_a_note_stays_on_one_line_of_the_index(index):
    su.add(index, "sfx_128", note="첫째\n둘째\u2028셋째", by="person", now=NOW)
    assert row(index, "sfx_128")["usage"][0]["note"] == "첫째 둘째 셋째"
    assert len(index.read_text(encoding="utf-8").splitlines()) == 2


def test_refusals_change_nothing(index):
    before = index.read_bytes()
    for call, code in ((lambda: su.add(index, "sfx_128", note=" ", by="agent"), "INVALID"),
                       (lambda: su.add(index, "sfx_128", note="x" * (su.NOTE_MAX + 1), by="agent"), "INVALID"),
                       (lambda: su.add(index, "sfx_128", note="ok", start="3", by="agent"), "INVALID"),  # past the end
                       (lambda: su.add(index, "sfx_999", note="ok", by="agent"), "NOT_FOUND"),
                       (lambda: su.add(index, "sfx_128", note="ok", by="robot"), "INVALID"),
                       (lambda: su.remove(index, "sfx_128", 1, by="agent"), "NOT_FOUND")):
        with pytest.raises(su.UsageError) as e:
            call()
        assert e.value.code == code
    assert index.read_bytes() == before


def test_an_agent_cannot_turn_a_persons_note_into_its_own(index):
    su.add(index, "sfx_128", note="사람 결정", by="person", now=NOW)
    before = index.read_bytes()
    for call in (lambda: su.edit(index, "sfx_128", 1, note="AI가 바꿈", by="agent"),
                 lambda: su.remove(index, "sfx_128", 1, by="agent")):
        with pytest.raises(su.UsageError) as e:
            call()
        assert e.value.code == "FORBIDDEN"
    assert index.read_bytes() == before


def test_an_agent_changes_its_own_note_and_keeps_the_persons_words(index):
    su.add(index, "sfx_128", note="처음", start="0.4", by="agent", said="원문", now=NOW)
    su.edit(index, "sfx_128", 1, note="고침", by="agent", now="later")
    assert row(index, "sfx_128")["usage"] == [{"note": "고침", "start": [0.4, 0.4], "by": "agent", "at": "later", "said": "원문"}]
    su.edit(index, "sfx_128", 1, start="", by="agent", now="later")  # "" removes the start, None keeps it
    assert "start" not in row(index, "sfx_128")["usage"][0]
    su.remove(index, "sfx_128", 1, by="agent")
    assert "usage" not in row(index, "sfx_128")


def test_a_person_can_adopt_any_note_and_it_becomes_theirs(index):
    su.add(index, "sfx_128", note="AI 추측", by="agent", said="원문", now=NOW)
    su.edit(index, "sfx_128", 1, note="확인했다", by="person", now="later", expect_at=NOW)
    assert row(index, "sfx_128")["usage"] == [{"note": "확인했다", "by": "person", "at": "later"}]


def test_a_note_changed_since_it_was_read_is_not_overwritten(index):
    su.add(index, "sfx_128", note="처음", by="agent", now=NOW)
    with pytest.raises(su.UsageError) as e:
        su.edit(index, "sfx_128", 1, note="늦은 저장", by="person", expect_at="older")
    assert e.value.code == "CONFLICT"


def test_show_lists_the_sounds_with_notes_or_the_ones_named(index):
    su.add(index, "sfx_128", note="맨 앞", start="0.4-0.5", by="agent", said="원문", now=NOW)
    assert [r["id"] for r in su.show(index)] == ["sfx_128"]
    assert su.show(index, ["sfx_001"])[0]["usage"] == []
    with pytest.raises(su.UsageError):
        su.show(index, ["sfx_999"])
    line = su.lines(row(index, "sfx_128"))[0]
    assert "agent 2026-11-06" in line and 'person said "원문"' in line and "start 0.4-0.5s" in line


def test_what_is_not_a_note_or_a_list_reads_as_no_notes():
    assert su.entries({"usage": {"tail_seconds": 0.1, "note": "초안"}}) == []
    assert su.entries({"usage": "글"}) == [] and su.entries({}) == []


def test_a_local_sound_keeps_its_notes_on_its_manifest_row(index, tmp_path, monkeypatch):
    kit = tmp_path / "kit/manifest.jsonl"
    kit.parent.mkdir()
    line = '{"id": "mix_790", "name": "riser", "path": "mixkit/790.wav", "sha256": "abc", "duration": 2.495}\n'
    kit.write_text(line + '{"id": "mix_001", "path": "a.wav", "sha256": "def"}\n', encoding="utf-8")
    monkeypatch.setenv("FISHCUT_LOCAL_SOUNDS", str(kit))
    shared = index.read_bytes()
    su.add(index, "mix_790", note="맨 앞이면 뒤부터", start="0.4-0.5", by="agent", now=NOW)
    assert index.read_bytes() == shared  # nothing about this sound goes into the shared index
    rows = [json.loads(x) for x in kit.read_text(encoding="utf-8").splitlines()]
    assert rows[0]["usage"][0]["start"] == [0.4, 0.5] and rows[0]["path"] == "mixkit/790.wav"
    assert kit.read_text(encoding="utf-8").splitlines()[1] == '{"id": "mix_001", "path": "a.wav", "sha256": "def"}'
    assert [r["id"] for r in su.show(index)] == ["mix_790"] and su.show(index, ["mix_790"])[0]["name"] == "riser"
    su.add(index, "mix_790", note="사람 결정", by="person", now=NOW)
    with pytest.raises(su.UsageError) as e:
        su.remove(index, "mix_790", 2, by="agent")
    assert e.value.code == "FORBIDDEN"


def _kit(tmp_path, monkeypatch, *rows):
    kit = tmp_path / "manifest.jsonl"
    kit.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    monkeypatch.setenv("FISHCUT_LOCAL_SOUNDS", str(kit))
    return kit


@pytest.mark.parametrize("usage", [{"note": "초안", "start": 0.4}, {}, "맨 앞이면 뒤부터", 7])
def test_a_usage_that_is_not_a_list_is_refused_and_stays(index, tmp_path, monkeypatch, usage):
    kit = _kit(tmp_path, monkeypatch, {"id": "mix_790", "path": "m.wav", "sha256": "a", "usage": usage})
    before = kit.read_bytes()
    assert su.show(index, ["mix_790"])[0]["usage"] == []
    for write in (lambda: su.add(index, "mix_790", note="새 메모", by="person", now=NOW),
                  lambda: su.edit(index, "mix_790", 1, note="새 메모", by="person"),
                  lambda: su.remove(index, "mix_790", 1, by="person")):
        with pytest.raises(su.UsageError) as e:
            write()
        assert e.value.code == "INVALID"
    assert kit.read_bytes() == before


def test_outside_temp_is_the_rule_a_test_run_fails_on(tmp_path):
    assert local_sounds.outside_temp({"FISHCUT_LOCAL_SOUNDS": ""}) is None
    assert local_sounds.outside_temp({"FISHCUT_LOCAL_SOUNDS": str(tmp_path / "m.jsonl")}) is None
    assert "outside" in local_sounds.outside_temp({"FISHCUT_LOCAL_SOUNDS": "/tmp/../etc/m.jsonl"})
    assert "not set" in local_sounds.outside_temp({})
    assert "not set" in local_sounds.outside_temp({"FISHCUT_HOME": "/opt/someone/.fishcut"})
    assert local_sounds.outside_temp({"FISHCUT_HOME": str(tmp_path)}) is None
    assert local_sounds.outside_temp({"HOME": str(tmp_path)}) is None
    assert "not set" in local_sounds.outside_temp({"HOME": "/opt/someone"})


def test_the_command_writes_as_an_agent_and_cannot_claim_a_person(index, monkeypatch, capsys):
    monkeypatch.setattr(cli, "AUDIO", index.parent)
    add = argparse.Namespace(usage_cmd="add", id="sfx_128", note="맨 앞", start="0.45", said=None)
    assert cli.cmd_library_usage(add) == 0
    assert row(index, "sfx_128")["usage"][0]["by"] == "agent"
    su.add(index, "sfx_128", note="사람 결정", by="person", now=NOW)
    remove = argparse.Namespace(usage_cmd="remove", id="sfx_128", entry=2)
    assert cli.cmd_library_usage(remove) == 1
    assert "a person's" in capsys.readouterr().err
