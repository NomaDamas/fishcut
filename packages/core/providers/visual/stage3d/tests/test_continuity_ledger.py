"""The continuity ledger's logic check: it reads only the ledger, so a 3D, HyperFrames or FFmpeg project runs it alike.
Every red case below is a ledger that breaks one rule, and the message names the cut, the field and what to do."""

import copy
import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
SCRIPT = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "continuity.py"
spec = importlib.util.spec_from_file_location("continuity_ledger_test", SCRIPT)
continuity = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = continuity
spec.loader.exec_module(continuity)
VOX = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "toon3d" / "kit" / "examples" / "vox-skit" / "continuity.json"
TALK = Path(__file__).resolve().parent / "fixtures" / "continuity" / "talk-show.json"


def ledger(path=VOX):
    return json.loads(path.read_text(encoding="utf-8"))


def cut_of(data, cid):
    return next(c for c in data["cuts"] if c["id"] == cid)


def problems(data):
    return continuity.Ledger(data).problems


@pytest.mark.parametrize("path", [VOX, TALK], ids=["3d-kit", "no-3d"])
def test_the_example_ledgers_hold(path):
    assert problems(ledger(path)) == []


def test_fold_gives_each_cut_its_start_end_and_events():
    led = continuity.Ledger(ledger())
    assert led.fold["s2"]["start"]["codey.power"] == 1 and led.fold["s2"]["end"]["codey.power"] == 0
    assert [e["id"] for e in led.fold["s2"]["events"]] == ["codey_off"]
    assert led.fold["s4"]["start"]["codey.power"] == 0 and led.fold["s4"]["events"] == []


def break_lit_after_off(d):
    cut_of(d, "s4")["state"]["codey"]["power"] = 1


def break_change_without_event(d):
    d["events"] = []


def break_event_from(d):
    d["events"][0]["from"] = 0


def break_gaze_target(d):
    cut_of(d, "s3")["gaze"]["aiden"]["target"] = "shelf"


def break_gaze_absent(d):
    d["initial"]["clawd.place"]["v"] = "absent"
    cut_of(d, "s4")["cast"] = ["codey"]
    del cut_of(d, "s4")["state"]["clawd"]
    cut_of(d, "s4")["visible"] = ["codey"]
    cut_of(d, "s4")["speakers"] = ["codey"]
    cut_of(d, "s4")["gaze"] = {"codey": {"target": "clawd", "src": "script"}}


def break_speakers_text(d):
    cut_of(d, "s1")["speakers"] = "codey"


def break_speaker_not_there(d):
    cut_of(d, "s3")["speakers"] = ["codey"]


def break_missing_src(d):
    del cut_of(d, "s1")["gaze"]["aiden"]["src"]


def break_no_cause(d):
    d["events"][0]["cause"] = " "


def break_field_without_initial(d):
    cut_of(d, "s1")["state"]["laptop"]["lid"] = "open"


def break_gaze_outside_cast(d):
    cut_of(d, "s2")["gaze"]["aiden"] = {"target": "codey", "src": "script"}


def break_cast_unknown(d):
    cut_of(d, "s4")["cast"].append("pip")


@pytest.mark.parametrize("breaks, message", [
    (break_lit_after_off, "cut s4: codey.power is 1 at the start, but the cut before leaves it 0 (last changed by event codey_off in cut s2)"),
    (break_change_without_event, "cut s2: codey.power is 0 at the end, but no event in this cut changes it from 1"),
    (break_event_from, "cut s2: event codey_off changes codey.power from 0, but it is 1 here"),
    (break_gaze_target, "cut s3: aiden looks at 'shelf', which is not a cast member, place, target or camera"),
    (break_gaze_absent, "cut s4: codey looks at clawd, who is absent in this cut"),
    (break_speakers_text, "cut s1: speakers must be a list, even for one speaker or none"),
    (break_speaker_not_there, "cut s3: speaker 'codey' is neither in this cut's cast nor listed offscreen"),
    (break_missing_src, "cut s1: gaze.aiden: src must be one of inferred, reference, script, user"),
    (break_no_cause, "event codey_off: cause must say what on screen makes the change happen"),
    (break_field_without_initial, "cut s1: laptop.lid has no initial value"),
    (break_gaze_outside_cast, "cut s2: gaze of 'aiden', who is not in this cut's cast"),
    (break_cast_unknown, "cut s4: 'pip' is not in the ledger's cast"),
], ids=lambda x: x.__name__ if callable(x) else None)
def test_each_broken_ledger_is_named(breaks, message):
    d = copy.deepcopy(ledger())
    breaks(d)
    found = problems(d)
    assert any(p.startswith(message) for p in found), found


def test_an_offscreen_speaker_is_a_voice_and_no_cast_is_allowed():
    d = ledger(TALK)
    seg4 = cut_of(d, "seg-4")
    assert seg4["cast"] == [] and seg4["speakers"] == ["guest"]
    seg4["offscreen"] = []
    assert any("speaker 'guest' is neither" in p for p in problems(d))


def test_a_fourth_member_is_data_and_the_check_names_no_one():
    d = copy.deepcopy(ledger())
    d["cast"]["pip"] = {"src": "script"}
    d["initial"]["pip.place"] = {"v": "desk_front", "src": "script"}
    d["initial"]["pip.power"] = {"v": 1, "src": "script"}
    cut_of(d, "s1")["cast"].append("pip")
    cut_of(d, "s1")["gaze"]["pip"] = {"target": "codey", "src": "script"}
    assert problems(d) == []
    cut_of(d, "s2")["state"]["pip"] = {"power": 0, "src": "script"}
    assert any(p.startswith("cut s2: pip.power is 0 at the start") for p in problems(d))
    source = SCRIPT.read_text(encoding="utf-8")
    assert not re.search(r"clawd|codey|aiden", source, re.I), "the check reads names from the ledger only"


def test_the_command_exits_1_and_lists_the_problems(tmp_path):
    d = ledger()
    break_lit_after_off(d)
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps(d), encoding="utf-8")
    done = subprocess.run([sys.executable, str(SCRIPT), "check", str(bad)], capture_output=True, text=True)
    assert done.returncode == 1 and "FAIL  cut s4: codey.power is 1 at the start" in done.stdout
    ok = subprocess.run([str(ROOT / "scripts/tools/fishcut_tools.py"), "continuity", str(VOX)], capture_output=True, text=True)
    assert ok.returncode == 0 and ok.stdout.startswith("ok"), ok.stdout + ok.stderr


def test_an_unreadable_ledger_is_one_problem(tmp_path):
    p = tmp_path / "x.json"
    p.write_text("{", encoding="utf-8")
    led = continuity.load(p)
    assert len(led.problems) == 1 and "cannot read the ledger" in led.problems[0]
