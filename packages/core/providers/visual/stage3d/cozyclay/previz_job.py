"""Program side of the CozyClay 프리비즈 provider: `python3 previz_job.py <request.json> <result.json>`.

Request: {stage3d: {w, h, fps, cuts: [scene]}, only, out}. A scene (`fishcut.previz-scene`, built by
reference/previz-motion.ts) is plain data: lighting, blocks, sculpted props (with keys along their tracks, or riding a
hand), rigged characters with a motion spec, and the camera. This program only carries it out in a CozyClay studio:
it builds the scene, compiles each character's motion (`motion.compile`, with a fallback ladder when the compiler
refuses a spec), dresses and attaches what rides on a bone, keys the camera, captures EVERY frame of the cut with
`capture --frames` in chunks, and encodes `<out>/<id>.mp4` with the pinned ffmpeg (FISHCUT_FFMPEG): exactly `frames`
frames at `fps`, no frame is held.

The few steps that need the rig (where the head is, for a camera that keeps a face where the reference has it) are
directives in the scene (`camera.solve`) that this program resolves by sampling bones (`motion.sample`); the numbers
come with the directive. The studio is started and stopped here (studio.sh; one studio per Mac), holding the studio lock
(studio_lock.py) from before the start until after the stop. Result: {cuts: [{id, file, frames, fps, w, h, duration_us,
alpha, sha256, bytes, recipe, rung, checks}]}. Progress: one JSON line per step.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
STUDIO = HERE / "studio.sh"
CHUNK = 120  # frames per `capture --frames` call
KEYS_PER_SHOT = 60  # CozyClay keeps at most 64 camera keys on a shot


def say(progress: float, message: str) -> None:
    print(json.dumps({"progress": round(progress, 3), "message": message}), flush=True)


def start_studio() -> str:
    out = subprocess.run(["bash", str(STUDIO), "start"], capture_output=True, text=True)
    lines = [ln for ln in out.stdout.splitlines() if ln.startswith("export CCLAY=")]
    if out.returncode != 0 or not lines:
        raise SystemExit(f"studio.sh start failed: {(out.stderr or out.stdout).strip()[-400:]}")
    return lines[-1].split("=", 1)[1].strip()


def stop_studio() -> None:
    subprocess.run(["bash", str(STUDIO), "stop"], capture_output=True, text=True)


# ---- camera math (the same pinhole as reference/previz-camera.ts: yaw 0 looks down -Z, + turns toward -X; pitch + up)

def sub(a, b):
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


def add(a, b):
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]


def mul(a, k):
    return [a[0] * k, a[1] * k, a[2] * k]


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def norm(a):
    n = math.sqrt(dot(a, a)) or 1.0
    return [a[0] / n, a[1] / n, a[2] / n]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def yaw_pitch(pos, look):
    d = norm(sub(look, pos))
    return math.atan2(-d[0], -d[2]), math.asin(max(-1.0, min(1.0, d[1])))


class Cam:
    def __init__(self, pos, yaw, pitch, fov_deg, aspect):
        self.pos, self.yaw, self.pitch, self.fov, self.aspect = list(pos), yaw, pitch, fov_deg, aspect
        cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)
        self.fwd = [-sy * cp, sp, -cy * cp]
        self.right = [cy, 0.0, -sy]
        self.up = cross(self.right, self.fwd)
        self.t = math.tan(math.radians(fov_deg) / 2)

    def ray(self, u, v):
        x = (2 * u - 1) * self.t * self.aspect
        y = (1 - 2 * v) * self.t
        return norm(add(add(self.fwd, mul(self.right, x)), mul(self.up, y)))

    def project(self, p):
        q = sub(p, self.pos)
        z = dot(q, self.fwd)
        if z <= 1e-6:
            return None
        x = dot(q, self.right) / z / (self.t * self.aspect)
        y = dot(q, self.up) / z / self.t
        return (x + 1) / 2, (1 - y) / 2

    def key(self, frame):
        return {"frame": int(frame), "framing": {"pos": dict(zip("xyz", map(float, self.pos))), "yaw": float(self.yaw),
                                                  "pitch": float(self.pitch), "fovDeg": float(self.fov)}}


def cam_at(key: dict, fov: float, aspect: float) -> Cam:
    yaw, pitch = yaw_pitch(key["position"], key["look"])
    return Cam(key["position"], yaw, pitch, fov, aspect)


# ---- scene building

def recipe_bounds(parts):
    """Approximate recipe bounds (min, max) in its own axes: part centres (parent chain summed) +- half sizes, mirrors
    included, a part turned about x by about 90 degrees swapping its y and z extent. Subtracting parts do not count."""
    byid = {p["id"]: p for p in parts}
    lo, hi = [1e9] * 3, [-1e9] * 3
    for p in parts:
        if p.get("op") == "subtract":
            continue
        c = list(map(float, p.get("position", [0, 0, 0])))
        q = p
        while q.get("parent"):
            q = byid[q["parent"]]
            c = add(c, q.get("position", [0, 0, 0]))
        h = [float(v) / 2 for v in p["size"]]
        rx = abs((p.get("rotation") or [0, 0, 0])[0]) % 180
        rz = abs((p.get("rotation") or [0, 0, 0])[2]) % 180
        if 60 < rx < 120:
            h = [h[0], h[2], h[1]]
        if 60 < rz < 120:
            h = [h[1], h[0], h[2]]
        for cc_ in ([c, [-c[0], c[1], c[2]]] if p.get("mirror") else [c]):
            lo = [min(lo[i], cc_[i] - h[i]) for i in range(3)]
            hi = [max(hi[i], cc_[i] + h[i]) for i in range(3)]
    return lo, hi


def clamp_parts(parts):
    for p in parts:
        p["size"] = [max(0.005, float(v)) for v in p["size"]]
        if "thickness" in p:
            p["thickness"] = max(0.005, float(p["thickness"]))
            p["size"] = [max(p["thickness"], v) for v in p["size"]]
    return parts


def put_recipe(cc, name: str, parts: list, origin, yaw_deg: float) -> str:
    """Sculpt so the recipe origin lands on `origin` (CozyClay places the bounds' x/z centre and bottom at the placement)."""
    parts = clamp_parts([dict(p) for p in parts])
    lo, hi = recipe_bounds(parts)
    off = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2]
    a = math.radians(yaw_deg)
    w = [off[0] * math.cos(a) + off[2] * math.sin(a), off[1], -off[0] * math.sin(a) + off[2] * math.cos(a)]
    p = add(list(origin), w)
    return cc.sculpt(name, float(p[0]), max(0.0, float(p[1])), float(p[2]), parts, rot=yaw_deg)


def build_blocks(cc, blocks: list) -> dict[str, str]:
    ops = []
    for b in blocks:
        x, y, z = b["position"]
        sx, sy, sz = b["scale"]
        op = {"op": "create", "source": {"kind": b.get("shape", "cube")}, "name": b["name"],
              "position": {"world": {"x": x, "y": max(0.0, y), "z": z}}, "scale": {"x": sx, "y": sy, "z": sz}, "color": b["color"]}
        r = b.get("rot_deg") or [0, 0, 0]
        if any(r):
            op["rotationDeg"] = dict(zip("xyz", r))
        ops.append(op)
    ids = dict(zip([b["name"] for b in blocks], cc.arrange(ops))) if ops else {}
    for b in blocks:
        extra = {k: b[k] for k in ("material", "finish") if b.get(k)}
        if extra:
            cc.obj_set(ids[b["name"]], check=False, **extra)
        if b.get("glow"):
            cc.glow(ids[b["name"]], b["color"], float(b["glow"]))
    return ids


def build_scene(cc, cut: dict) -> dict:
    """A fresh 3D stage with the cut's lighting, blocks, props and characters (no motion yet); returns the ids."""
    cc.run("scene.create")
    cc.run("stage.setFilmback", {"shotAspect": cut.get("aspect", "9:16")})
    stage = cut.get("stage") or {}
    if stage.get("preset"):
        cc.run("stage.applyLighting", {"preset": stage["preset"]}, check=False)
    if stage.get("set"):
        cc.run("stage.set", stage["set"], check=False)
    d = cc.describe()
    for c in d.get("characters", []):  # a new stage brings its own mannequin: the scene casts its own
        cc.run("character.remove", {"characterId": c["id"]}, check=False)
    ids: dict = {"blocks": build_blocks(cc, cut.get("blocks", [])), "props": {}, "chars": {}, "seats": {}, "dress": {}}
    for p in cut.get("props", []):
        # `position` is where the recipe's bounds stand: x/z centre and bottom, as object.sculpt places them
        x, y, z = p["position"]
        ids["props"][p["name"]] = cc.sculpt(p["name"], float(x), max(0.0, float(y)), float(z), clamp_parts([dict(q) for q in p["recipe"]]),
                                            rot=float(p.get("yaw_deg", 0)))
        if p.get("scale"):
            cc.obj_set(ids["props"][p["name"]], check=False, scale=dict(zip("xyz", p["scale"])))
    for ch in cut.get("characters", []):
        seat = ch.get("seat")
        if seat:
            x, _, z = seat["position"]
            sid = cc.arrange([{"op": "create", "source": {"kind": "cube"}, "name": f"{ch['id']}-seat",
                               "position": {"world": {"x": x, "y": 0, "z": z}}, "scale": dict(zip("xyz", seat["size"])),
                               "rotationDeg": {"x": 0, "y": float(seat.get("yaw_deg", 0)), "z": 0}, "color": seat.get("color", "#6b5a4c")}])[0]
            ids["seats"][ch["id"]] = sid
        x, _, z = ch["position"]
        r = cc.run("character.add", {"character": {"model": ch.get("model", "x-bot-tpose"), "x": x, "z": z, "rot": float(ch.get("yaw_deg", 0))}})
        cid = r["affectedIds"][0]
        ids["chars"][ch["id"]] = cid
        if ch.get("tint"):
            cc.run("character.set", {"id": cid, "set": {"tint": ch["tint"]}}, check=False)
    return ids


def spec_for(ch: dict, cut: dict, ids: dict, rung: int) -> dict:
    """The motion spec of a character at a fallback rung: 0 everything, 1 without object keys, 2 head and hands only
    (no seat skill, plain hips), 3 head turns only."""
    m = ch["motion"]
    keys = m.get("keys") or [{"f": 0, "set": {}}]
    spec: dict = {"schema": "cozyclay.motion-spec.v1", "fps": 24, "frames": int(cut["frames"]), "fix": {"retime": False}}
    if rung <= 1 and ch.get("seat") and ch["id"] in ids["seats"]:
        spec["use"] = [{"skill": "sitInSeat", "f0": 0, "args": {"seat": ids["seats"][ch["id"]], "floor": 0.0}}]
    head = {"head_yaw", "head_pitch", "head_roll", "yaw", "spine_pitch", "spine_yaw", "spine_roll"}
    if rung >= 3:
        keys = [{"f": k["f"], "set": {c: v for c, v in k["set"].items() if c in head}, **({"step": k["step"]} if "step" in k else {})}
                for k in keys]
    elif rung >= 2:
        keys = [{"f": k["f"], "set": {c: v for c, v in k["set"].items() if not c.startswith("fingers")}} for k in keys]
    spec["keys"] = [k for k in keys if k["set"]] or [{"f": 0, "set": {"head_yaw": 0}}]
    if m.get("channels"):
        spec["channels"] = m["channels"]
    objects = {}
    if rung == 0:
        for name, keys_ in (m.get("object_keys") or {}).items():
            if name in ids["props"]:
                objects[ids["props"][name]] = {"keys": keys_}
    for name, chan in (m.get("visible") or {}).items():
        oid = ids["dress"].get(name) or ids["props"].get(name)
        if oid:
            objects[oid] = {"visible": chan}
    if objects:
        spec["objects"] = objects
    return spec


def compile_motion(cc, ch: dict, cut: dict, ids: dict) -> tuple[int, dict]:
    """motion.compile from the full spec down the fallback ladder; returns the rung that installed and the QA total."""
    last = None
    for rung in range(4):
        spec = spec_for(ch, cut, ids, rung)
        out = cc.run("motion.compile", {"characterId": ids["chars"][ch["id"]], "spec": spec, "install": True, "thin": False},
                     check=False, timeout_ms=300_000)
        o = out.get("output") or {}
        if out.get("ok") is not False and o.get("installed"):
            qa = o.get("qa") or {}
            return rung, {"total": qa.get("total"), "groups": [g.get("kind") for g in qa.get("groups", [])][:8]}
        last = out.get("error") or o.get("qa") or out
    raise cc.CozyError(f"motion.compile {ch['id']}: no rung installed: {json.dumps(last, ensure_ascii=False)[:600]}")


def dress(cc, cut: dict, ids: dict) -> None:
    """Sculpts that ride a bone (hair, face, glasses, a held prop): placed at the bone, attached, then set to the local
    offset and turn the scene gives (`local`, `local_rot`)."""
    for ch in cut.get("characters", []):
        cid = ids["chars"][ch["id"]]
        for item in ch.get("dress", []):
            oid = put_recipe(cc, item["name"], item["recipe"], [0, 0.003, 0], 0)
            ids["dress"][item["name"]] = oid
    for ch in cut.get("characters", []):
        cid = ids["chars"][ch["id"]]
        for item in ch.get("dress", []):
            attach(cc, ids["dress"][item["name"]], cid, item)
    for p in cut.get("props", []):
        a = p.get("attach")
        if a and a.get("character") in ids["chars"]:
            attach(cc, ids["props"][p["name"]], ids["chars"][a["character"]], a)


def attach(cc, oid: str, cid: str, item: dict) -> None:
    cc.run("object.attach", {"objectId": oid, "characterId": cid, "bone": item["bone"]}, check=False)
    rot = item.get("local_rot") or [0, 0, 0]
    cc.run("object.set", {"id": oid, "set": {"position": dict(zip("xyz", item.get("local", [0, 0, 0]))),
                                             "rotation": dict(zip("xyz", rot))}}, check=False)


def camera_keys(cc, cut: dict, ids: dict, aspect: float) -> list[tuple[int, Cam]]:
    cam = cut["camera"]
    fov = float(cam["fov_deg"])
    solve = cam.get("solve")
    if not solve:
        return [(k["frame"], cam_at(k, fov, aspect)) for k in cam["keys"]]
    # face solve: the camera keeps the character's eye point where the reference's eyes are, at the reference's size
    cid = ids["chars"][solve["character"]]
    targets = solve["targets"]
    frames = [t["frame"] for t in targets]
    heads: dict[int, dict] = {}
    for i in range(0, len(frames), 60):
        heads.update(cc.sample(cid, ["Head", "HeadTop_End"], frames[i:i + 60]))
    pitch = math.radians(float(solve.get("pitch_deg", 0)))
    yaw0 = math.radians(float(solve.get("yaw_deg", 0)))
    base = Cam([0, 0, 0], yaw0, pitch, fov, aspect)
    keys = []
    for t in targets:
        b = heads[t["frame"]]
        head, top = b["Head"], b["HeadTop_End"]
        up = norm(sub(top, head))
        y = math.radians(float(t.get("head_yaw_deg", 0)) + float(solve.get("body_yaw_deg", 0)))
        f0 = [math.sin(y), 0.0, math.cos(y)]
        fw = norm(sub(f0, mul(up, dot(f0, up))))
        eye = add(add(head, mul(sub(top, head), float(solve.get("eye_up", 0.45)))), mul(fw, float(solve.get("eye_fwd", 0.085))))
        d = base.ray(t["u"], t["v"])
        pos = sub(eye, mul(d, float(t["depth"]) / dot(d, base.fwd)))
        keys.append((t["frame"], Cam(pos, yaw0, pitch, fov, aspect)))
    # a little smoothing: the face track jitters
    k = int(solve.get("smooth", 3))
    if k > 0 and len(keys) > 2:
        P = [c.pos for _, c in keys]
        S = []
        for i in range(len(P)):
            lo, hi = max(0, i - k), min(len(P), i + k + 1)
            S.append([sum(P[j][a] for j in range(lo, hi)) / (hi - lo) for a in range(3)])
        keys = [(f, Cam(S[i], yaw0, pitch, fov, aspect)) for i, (f, _) in enumerate(keys)]
    return keys


def key_shots(cc, keys: list[tuple[int, Cam]], frames: int) -> int:
    """Camera keys over shots of at most KEYS_PER_SHOT keys that tile [0, frames); returns the number of shots."""
    keys = sorted({f: c for f, c in keys if 0 <= f < frames}.items())
    if not keys or keys[0][0] != 0:
        keys = [(0, keys[0][1] if keys else None)] + keys
    starts = list(range(0, len(keys), KEYS_PER_SHOT))
    for n, i in enumerate(starts):
        part = keys[i:i + KEYS_PER_SHOT + 1]  # the next shot's first key closes this one
        start = part[0][0]
        end = frames if n == len(starts) - 1 else keys[i + KEYS_PER_SHOT][0]
        if end <= start:
            continue
        cc.run("timeline.seek", {"frame": start})
        sid = cc.run("shot.create")["affectedIds"][0]
        cc.run("shot.setRange", {"shotId": sid, "range": {"startFrame": start, "endFrameExclusive": end}})
        ck = [c.key(f) for f, c in part if f < end]
        last_f, last_c = part[-1]
        if last_f >= end:  # the boundary key, pulled onto this shot's last frame
            ck.append(last_c.key(end - 1))
        dedup = {k["frame"]: k for k in ck}
        cc.run("shot.set", {"id": sid, "set": {"cameraKeys": [dedup[f] for f in sorted(dedup)][:64]}})
    return len(starts)


def checks(cc, cut: dict, ids: dict, keys: list[tuple[int, Cam]]) -> list[dict]:
    """Where the rig's bones land in the picture against where the reference has them (`checks` of the scene):
    {bone, frame, want: [u, v], got: [u, v] | null, err} in frame units."""
    want = cut.get("checks") or []
    if not want:
        return []
    by_char: dict[str, list] = {}
    for c in want:
        by_char.setdefault(c["character"], []).append(c)
    cams = dict(keys)
    frames_sorted = sorted(cams)
    out = []
    for ch, items in by_char.items():
        cid = ids["chars"].get(ch)
        if not cid:
            continue
        bones = sorted({c["bone"] for c in items})
        fr = sorted({c["frame"] for c in items})
        got = {}
        for i in range(0, len(fr), 60):
            got.update(cc.sample(cid, bones, fr[i:i + 60]))
        for c in items:
            f = c["frame"]
            near = max([k for k in frames_sorted if k <= f] or frames_sorted[:1])
            p = cams[near].project(got[f][c["bone"]]) if f in got and c["bone"] in got[f] else None
            err = math.hypot(p[0] - c["u"], (p[1] - c["v"]) * 16 / 9) if p else None
            out.append({"character": ch, "bone": c["bone"], "frame": f, "want": [c["u"], c["v"]],
                        "got": [round(p[0], 4), round(p[1], 4)] if p else None, "err": round(err, 4) if err is not None else None})
    return out


def capture_all(cc, frames: int, frames_dir: Path, report) -> None:
    """Every timeline frame 0..frames-1, CHUNK at a time, each chunk into its own folder (`--force` empties the folder it
    writes), then moved into frames_dir."""
    frames_dir.mkdir(parents=True, exist_ok=True)
    for a in range(0, frames, CHUNK):
        b = min(frames - 1, a + CHUNK - 1)
        tmp = frames_dir.parent / f"{frames_dir.name}-chunk"
        for attempt in range(1, 5):
            shutil.rmtree(tmp, ignore_errors=True)
            try:
                cc.capture_frames(a, b, tmp)
                break
            except cc.CozyError as e:
                # a headless tab now and then reports itself hidden for a moment (TAB_HIDDEN): wait, wake it, try again
                if attempt == 4 or not any(code in str(e) for code in ("TAB_HIDDEN", "EDITOR_ERROR", "TIMEOUT")):
                    raise
                time.sleep(2 * attempt)
                cc.live("operate", "--frame", str(a), check=False)
        for k in range(a, b + 1):
            src = tmp / f"{k:06d}.png"
            if not src.exists():
                raise cc.CozyError(f"capture --frames {a}-{b} wrote no {src.name}")
            src.replace(frames_dir / f"{k:06d}.png")
        shutil.rmtree(tmp, ignore_errors=True)
        report(b + 1)


def encode(ffmpeg: str, frames_dir: Path, cut: dict, out: Path) -> None:
    n, fps = cut["frames"], cut["fps"]
    subprocess.run(
        [ffmpeg, "-v", "error", "-y", "-framerate", str(fps), "-start_number", "0", "-i", str(frames_dir / "%06d.png"),
         "-frames:v", str(n), "-vf", f"scale={cut['w']}:{cut['h']},format=yuv420p", "-r", str(fps), "-c:v", "libx264",
         "-crf", "17", "-an", "-movflags", "+faststart", str(out)],
        check=True)


TRANSIENT = ("TARGET_NOT_READY", "STALE_SCENE", "NO_SERVER", "EDITOR_ERROR")


def render_cut(cc, cut: dict, out_dir: Path, ffmpeg: str, report) -> dict:
    aspect = cut["w"] / cut["h"]
    ids = None
    for attempt in range(1, 4):
        try:
            ids = build_scene(cc, cut)
            break
        except cc.CozyError as e:
            if attempt == 3 or not any(code in str(e) for code in TRANSIENT):
                raise
            time.sleep(2 * attempt)
    assert ids is not None
    scene = cc.describe()["document"]["activeSceneId"]
    frames_dir = out_dir / f".frames-{cut['id']}"
    try:
        dress(cc, cut, ids)
        rungs = {}
        qa = {}
        for ch in cut.get("characters", []):
            rungs[ch["id"]], qa[ch["id"]] = compile_motion(cc, ch, cut, ids)
        for ch in cut.get("characters", []):
            if ch.get("hidden"):
                cc.run("character.set", {"id": ids["chars"][ch["id"]], "set": {"hidden": True}}, check=False)
        keys = camera_keys(cc, cut, ids, aspect)
        key_shots(cc, keys, cut["frames"])
        found = checks(cc, cut, ids, keys)
        shutil.rmtree(frames_dir, ignore_errors=True)
        capture_all(cc, cut["frames"], frames_dir, report)
        file = out_dir / f"{cut['id']}.mp4"
        encode(ffmpeg, frames_dir, cut, file)
    finally:
        shutil.rmtree(frames_dir, ignore_errors=True)
        # the studio keeps its project between runs: leave it with the scenes it had (project.new needs a person)
        cc.run("scene.delete", {"sceneId": scene}, check=False)
    data = file.read_bytes()
    return {"id": cut["id"], "file": str(file), "frames": cut["frames"], "fps": cut["fps"], "w": cut["w"], "h": cut["h"],
            "duration_us": round(cut["frames"] * 1_000_000 / cut["fps"]), "alpha": False,
            "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
            "recipe": hashlib.sha256(json.dumps(cut, sort_keys=True).encode()).hexdigest(),
            "rung": rungs, "qa": qa, "checks": found}


def main() -> None:
    req = json.loads(Path(sys.argv[1]).read_text())
    stage = req["stage3d"]
    only = set(req.get("only") or [])
    cuts = [c for c in stage["cuts"] if not only or c["id"] in only]
    out_dir = Path(req["out"])
    out_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = os.environ["FISHCUT_FFMPEG"]
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    sys.path.insert(0, str(HERE))
    from studio_lock import StudioLock

    lock = StudioLock()
    lock.acquire()  # waits (COZYCLAY_STUDIO_LOCK_TIMEOUT) while another job runs the studio; released after stop_studio
    try:
        run_cuts(cuts, stage, out_dir, ffmpeg)
    finally:
        lock.release()


def run_cuts(cuts: list, stage: dict, out_dir: Path, ffmpeg: str) -> None:
    try:
        os.environ["CCLAY"] = start_studio()
    except BaseException:
        stop_studio()
        raise
    import cc  # reads CCLAY at import

    done = []
    failed: list[dict] = []
    total = sum(int(c["frames"]) for c in cuts) or 1
    base = 0
    try:
        for cut in cuts:
            cut = {**{k: stage[k] for k in ("w", "h", "fps") if k in stage}, **cut}
            cut.setdefault("aspect", "9:16")
            say(base / total, f"프리비즈 {cut['id']} ({cut['frames']} frames)")
            b0 = base
            try:
                done.append(render_cut(cc, cut, out_dir, ffmpeg,
                                       lambda n, b0=b0, cid=cut["id"]: say((b0 + n) / total, f"프리비즈 {cid} frame {n}")))
            except cc.CozyError as e:
                # one cut the studio refuses does not lose the others: the caller sees which one has no clip and why
                failed.append({"id": cut["id"], "error": str(e)[:600]})
                say(base / total, f"프리비즈 {cut['id']} failed: {str(e)[:200]}")
            base += int(cut["frames"])
        say(1, "프리비즈 done")
    finally:
        stop_studio()
    Path(sys.argv[2]).write_text(json.dumps({"cuts": done, "failed": failed}))


if __name__ == "__main__":
    main()
