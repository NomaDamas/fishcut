"""export_sweep.py window trim on a tiny fake document (all content is plainly fake)."""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import export_sweep as sw  # noqa: E402

S = 1_000_000


def seg(sid, at, dur, kind="video", src=None):
    s = {"id": sid, "at_us": at * S, "duration_us": dur * S, "kind": kind, "asset_id": "a", "props": {}}
    if src:
        s["source"] = {"in_us": src[0] * S, "out_us": src[1] * S}
    return s


def doc(*segs):
    return {"tracks": [{"id": "t", "segments": list(segs)}]}


def test_short_draft_is_exported_whole():
    assert sw.plan_window(doc(seg("a", 0, 60)), 20, 90) is None


def test_long_draft_window_starts_at_first_drawn_segment():
    d = doc(seg("m", 0, 100, kind="capcut"), seg("a", 30, 100))
    assert sw.plan_window(d, 20, 90) == (30 * S, 20 * S)
    assert sw.plan_window(doc(seg("m", 0, 100, kind="capcut")), 20, 90) == (0, 20 * S)


def test_trim_drops_outside_clips_crossing_and_moves_to_zero():
    d = doc(seg("before", 0, 10), seg("front", 5, 10, src=(100, 110)), seg("inside", 20, 5), seg("back", 28, 10, src=(0, 20)), seg("after", 50, 5))
    out = sw.trim_window(d, 10 * S, 20 * S)
    got = {s["id"]: s for s in out["tracks"][0]["segments"]}
    assert set(got) == {"front", "inside", "back"}
    assert (got["front"]["at_us"], got["front"]["duration_us"]) == (0, 5 * S)
    assert (got["front"]["source"]["in_us"], got["front"]["source"]["out_us"]) == (105 * S, 110 * S)
    assert got["inside"]["at_us"] == 10 * S
    # the clip runs at speed 2 (20 s of source in 10 s); cut to 2 s of timeline = 4 s of source
    assert (got["back"]["at_us"], got["back"]["duration_us"]) == (18 * S, 2 * S)
    assert got["back"]["source"] == {"in_us": 0, "out_us": 4 * S}
    assert d["tracks"][0]["segments"][1]["at_us"] == 5 * S  # the input is not changed


def test_empty_draft_is_not_a_failure():
    assert sw.passed({"import_ok": True, "export_ok": False, "skipped": "empty draft"})
    assert not sw.passed({"import_ok": True, "export_ok": False})
