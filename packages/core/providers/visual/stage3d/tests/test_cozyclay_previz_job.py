"""The CozyClay 프리비즈 program's own steps that need no studio (#1588): the camera math matches the scene builder's
(reference/previz-camera.ts), camera keys tile the cut over shots of at most 64 keys, every frame is captured in chunks
(a chunk that misses a frame is an error, never a held frame), the fallback ladder drops what the compiler may refuse,
and sculpt parts keep CozyClay's minimum thickness."""

import importlib.util
import json
import math
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
JOB = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "cozyclay" / "previz_job.py"
spec = importlib.util.spec_from_file_location("previz_job", JOB)
pj = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pj)


class FakeCozy:
    """Records the `cclay live` calls the program makes; `capture_frames` writes the PNG names it is asked for."""

    class CozyError(RuntimeError):
        pass

    def __init__(self, skip_frame=None):
        self.calls = []
        self.shots = 0
        self.skip_frame = skip_frame

    def run(self, action, args=None, check=True, timeout_ms=None):
        self.calls.append((action, args))
        if action == "shot.create":
            self.shots += 1
            return {"affectedIds": [f"shot-{self.shots}"]}
        return {}

    def capture_frames(self, a, b, out_dir, timeout_ms=600_000):
        out_dir.mkdir(parents=True, exist_ok=True)
        for k in range(a, b + 1):
            if k != self.skip_frame:
                (out_dir / f"{k:06d}.png").write_bytes(b"png")
        self.calls.append(("capture", (a, b)))
        return {}

    def live(self, *args, check=True):
        return {}


# 759c782df: a previz job owns one studio lock throughout any selected set of cuts, including a failed run.
@pytest.mark.parametrize("selected", range(8))
@pytest.mark.parametrize("fail", [False, True])
def test_studio_lock_encloses_the_whole_selected_cut_job(tmp_path, monkeypatch, selected, fail):
    import types

    events = []
    class Lock:
        def acquire(self):
            events.append("acquire")
        def release(self):
            events.append("release")

    cuts = [{"id": f"cut{i}"} for i in range(3)]
    only = [cut["id"] for i, cut in enumerate(cuts) if selected & (1 << i)]
    req = tmp_path / "request.json"
    req.write_text(json.dumps({"stage3d": {"cuts": cuts}, "only": only, "out": str(tmp_path)}))
    def run_cuts(active, stage, output, ffmpeg):
        events.append([cut["id"] for cut in active])
        if fail:
            raise ValueError("test cut failed")

    monkeypatch.setitem(pj.sys.modules, "studio_lock", types.SimpleNamespace(StudioLock=Lock))
    monkeypatch.setattr(pj.sys, "argv", ["job", str(req)])
    monkeypatch.setattr(pj.sys, "path", pj.sys.path.copy())
    monkeypatch.setattr(pj.signal, "signal", lambda *args: None)
    monkeypatch.setattr(pj, "run_cuts", run_cuts)
    monkeypatch.setenv("FISHCUT_FFMPEG", "test encoder")
    if fail:
        with pytest.raises(ValueError, match="test cut failed"):
            pj.main()
    else:
        pj.main()
    assert events == ["acquire", only or [c["id"] for c in cuts], "release"]


def test_camera_projects_its_own_rays_back():
    cam = pj.cam_at({"position": [0.1, 0.95, 0.4], "look": [0.0, 0.74, 0.0]}, 64.0, 9 / 16)
    for u, v in [(0.5, 0.5), (0.1, 0.9), (0.8, 0.2)]:
        p = pj.add(cam.pos, pj.mul(cam.ray(u, v), 0.7))
        got = cam.project(p)
        assert got is not None
        assert math.isclose(got[0], u, abs_tol=1e-9) and math.isclose(got[1], v, abs_tol=1e-9)
    # the look-at point is the picture centre; a point behind the camera has no picture spot
    c = cam.project([0.0, 0.74, 0.0])
    assert math.isclose(c[0], 0.5, abs_tol=1e-9) and math.isclose(c[1], 0.5, abs_tol=1e-9)
    assert cam.project(pj.add(cam.pos, pj.mul(cam.fwd, -1))) is None


@pytest.mark.skipif(not shutil.which("bun"), reason="Bun required for cross-language parity")
def test_camera_matches_the_scene_builder():
    ts = (
        'import { PinholeCamera } from "./packages/core/providers/reference/previz-camera.ts";'
        "const c = PinholeCamera.lookAt([0.3, 1.1, 0.6], [-0.1, 0.74, 0.05], 58, 9 / 16);"
        "console.log(JSON.stringify([c.yaw, c.pitch, c.project([0.05, 0.8, -0.1]), c.ray(0.2, 0.7)]));"
    )
    out = subprocess.run(["bun", "-e", ts], cwd=ROOT, capture_output=True, text=True, check=True)
    yaw, pitch, spot, ray = json.loads(out.stdout)
    cam = pj.cam_at({"position": [0.3, 1.1, 0.6], "look": [-0.1, 0.74, 0.05]}, 58.0, 9 / 16)
    assert math.isclose(cam.yaw, yaw, abs_tol=1e-9) and math.isclose(cam.pitch, pitch, abs_tol=1e-9)
    p = cam.project([0.05, 0.8, -0.1])
    assert all(math.isclose(a, b, abs_tol=1e-9) for a, b in zip(p, spot))
    assert all(math.isclose(a, b, abs_tol=1e-9) for a, b in zip(cam.ray(0.2, 0.7), ray))


def test_camera_keys_tile_the_cut_in_shots_of_at_most_64_keys():
    cc = FakeCozy()
    cam = pj.cam_at({"position": [0, 1, 1], "look": [0, 0.7, 0]}, 64.0, 9 / 16)
    frames = 200
    keys = [(f, cam) for f in range(0, frames, 1)]
    n = pj.key_shots(cc, keys, frames)
    ranges = [a["range"] for name, a in cc.calls if name == "shot.setRange"]
    sets = [a["set"]["cameraKeys"] for name, a in cc.calls if name == "shot.set"]
    assert n == len(ranges) == len(sets) == math.ceil(frames / pj.KEYS_PER_SHOT)
    assert ranges[0]["startFrame"] == 0 and ranges[-1]["endFrameExclusive"] == frames
    for r0, r1 in zip(ranges, ranges[1:]):
        assert r0["endFrameExclusive"] == r1["startFrame"]
    for r, ks in zip(ranges, sets):
        assert 0 < len(ks) <= 64
        assert ks[0]["frame"] == r["startFrame"]
        assert ks[-1]["frame"] == r["endFrameExclusive"] - 1


def test_every_frame_is_captured_in_chunks(tmp_path):
    cc = FakeCozy()
    seen = []
    pj.capture_all(cc, 300, tmp_path / "frames", seen.append)
    caps = [a for name, a in cc.calls if name == "capture"]
    assert caps == [(0, 119), (120, 239), (240, 299)]
    assert sorted(p.name for p in (tmp_path / "frames").iterdir()) == [f"{k:06d}.png" for k in range(300)]
    assert seen == [120, 240, 300]


def test_a_missing_frame_is_an_error_not_a_held_frame(tmp_path):
    cc = FakeCozy(skip_frame=130)
    with pytest.raises(FakeCozy.CozyError, match="000130.png"):
        pj.capture_all(cc, 200, tmp_path / "frames", lambda n: None)


def test_fallback_ladder_drops_what_the_compiler_may_refuse():
    ch = {
        "id": "c1",
        "seat": {"position": [0, 0, 0]},
        "motion": {
            "keys": [
                {"f": 0, "set": {"yaw": 10, "hand_r": [0, 0.8, 0.1], "fingers_r": {"grip": 1}, "head_yaw": 3}},
                {"f": 5, "set": {"hand_r": [0, 0.8, 0.2]}},
            ],
            "object_keys": {"cup-1": [{"f": 0, "pos": [0, 0.75, 0]}]},
        },
    }
    cut = {"frames": 6}
    ids = {"seats": {"c1": "seat-1"}, "props": {"cup-1": "obj-1"}, "dress": {}}
    full = pj.spec_for(ch, cut, ids, 0)
    assert full["fps"] == 24 and full["frames"] == 6
    assert full["use"][0]["skill"] == "sitInSeat"
    assert full["objects"] == {"obj-1": {"keys": [{"f": 0, "pos": [0, 0.75, 0]}]}}
    assert "objects" not in pj.spec_for(ch, cut, ids, 1)
    two = pj.spec_for(ch, cut, ids, 2)
    assert "use" not in two
    assert all(not c.startswith("fingers") for k in two["keys"] for c in k["set"])
    three = pj.spec_for(ch, cut, ids, 3)
    assert [k["set"] for k in three["keys"]] == [{"yaw": 10, "head_yaw": 3}]


def test_parts_keep_the_minimum_thickness():
    parts = pj.clamp_parts([{"size": [0.001, 0.2, 0.3], "thickness": 0.003}])
    assert parts[0]["thickness"] == 0.005
    assert min(parts[0]["size"]) == 0.005
