#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.14,<3.15"  # same interpreter as scene_detect.py and sfx_embed_job.py
# dependencies = ["mediapipe==1.2.3", "torch", "torchvision", "transformers>=4.40", "numpy", "pillow"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"  # scene_detect.py's cutoff: the same RT-DETR and OWL-ViT readings
# exclude-newer-package = { mediapipe = "2026-11-15T00:00:00Z" }
# # mediapipe's wheel asks for opencv-contrib-python (its wheel carries libavcodec/libavformat, which the ffmpeg rule
# # forbids, see the ffmpeg README), matplotlib and sounddevice; the Tasks API used here needs none of them.
# # A marker that is never true drops them from the resolution.
# override-dependencies = [
#     "opencv-contrib-python; sys_platform == 'never'",
#     "matplotlib; sys_platform == 'never'",
#     "sounddevice; sys_platform == 'never'",
# ]
# ///
"""Per-frame reading of a reference cut for 프리비즈 (reference/previz-track.ts reads the result).

    uv run --script previz_track.py <request.json> <result.json>

A model-bound Python tool (glossary): MediaPipe Pose (heavy), Hand and Face Landmarker in VIDEO mode on every frame of
each cut, and the RT-DETR r50vd (COCO) + OWL-ViT (open vocabulary) detectors of scene_detect.py on every `detect_every`th
frame (at most `detect_max` per cut). Frames come from the pinned ffmpeg (request `ffmpeg`) as raw RGB; there is no
OpenCV. The MediaPipe `.task` models are fetched once into `models_dir` and checked against their sha256.

request: {"video": path, "ffmpeg": path, "fps": output frame rate, "models_dir": folder, "out_dir": folder,
          "models": [{"name", "url", "sha256"}], "detect_every": 3, "detect_max": 60, "coco_min": 0.2,
          "open_vocab": [{"label", "text", "min_score", "max"}],
          "cuts": [{"id", "start_us", "frames"}]}
result:  {"cuts": [{"id", "file", "frames", "pose", "hands", "face", "samples", "seconds"}]}
Each cut is written to `<out_dir>/<id>.json` (schema fishcut.previz-track): `rows[i]` per output frame i
({pose: {img: 33x[x,y,z,vis], world: 33x[x,y,z]} | null, hands: [{side, score, img: 21x[x,y,z], world: 21x[x,y,z]}],
face: {pts: {name: [x,y,z]}, bs: {name: score}, mat: 4x4} | null}) and `samples` ([{f, boxes: [{label, conf, box, color}],
surface_color, wall_color, green, sky}]). Image coordinates are 0..1 of the picture, y down. Progress: JSON lines.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import time
import types
import urllib.request
from pathlib import Path

for _name in ("cv2", "matplotlib", "matplotlib.pyplot", "sounddevice"):  # mediapipe's top package imports them
    sys.modules.setdefault(_name, types.ModuleType(_name))

UA = "previz/0.1"
COCO = "PekingU/rtdetr_r50vd"
FACE_PTS = {"nose": 1, "chin": 152, "forehead": 10, "eye_l": 263, "eye_r": 33, "eye_l_in": 362, "eye_r_in": 133,
            "mouth_top": 13, "mouth_bot": 14, "mouth_l": 291, "mouth_r": 61, "cheek_l": 454, "cheek_r": 234}
KEEP_BS = {"jawOpen", "mouthFunnel", "mouthPucker", "eyeBlinkLeft", "eyeBlinkRight", "mouthSmileLeft", "mouthSmileRight"}


def say(progress: float, message: str) -> None:
    print(json.dumps({"progress": round(progress, 3), "message": message}), flush=True)


def r4(v: float) -> float:
    return round(float(v), 4)


def fetch_models(models: list[dict], folder: Path) -> dict[str, Path]:
    folder.mkdir(parents=True, exist_ok=True)
    out = {}
    for m in models:
        path = folder / f"{m['name']}.task"
        if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest() != m["sha256"]:
            req = urllib.request.Request(m["url"], headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
            got = hashlib.sha256(data).hexdigest()
            if got != m["sha256"]:
                raise SystemExit(f"{m['name']}: sha256 {got} is not the pinned {m['sha256']} ({m['url']})")
            tmp = path.with_suffix(".part")
            tmp.write_bytes(data)
            tmp.replace(path)
        out[m["name"]] = path
    return out


def probe_size(ffmpeg: str, video: str) -> tuple[int, int]:
    ffprobe = str(Path(ffmpeg).with_name("ffprobe"))
    out = subprocess.run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                          "-of", "json", video], capture_output=True, text=True, check=True)
    s = json.loads(out.stdout)["streams"][0]
    return int(s["width"]), int(s["height"])


def frames_of(ffmpeg: str, video: str, start_us: int, n: int, fps: float, size: tuple[int, int]):
    """The cut's n output frames as HxWx3 uint8 arrays: frame i is the source picture at start + i / fps."""
    import numpy as np

    w, h = size
    cmd = [ffmpeg, "-v", "error", "-ss", f"{start_us / 1e6:.6f}", "-i", video, "-vf", f"fps={fps}",
           "-frames:v", str(n), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    size_b = w * h * 3
    got = 0
    last = None
    assert proc.stdout is not None
    while got < n:
        buf = proc.stdout.read(size_b)
        if len(buf) < size_b:
            break
        last = np.frombuffer(buf, np.uint8).reshape(h, w, 3)
        got += 1
        yield last
    proc.stdout.close()
    proc.wait()
    # the source ends a frame early now and then (rounded cut edges): the last picture stands in for the missing ones
    while got < n and last is not None:
        got += 1
        yield last


class Detector:
    """RT-DETR (COCO) + OWL-ViT (open vocabulary), the pair scene_detect.py runs, with the same output fields."""

    def __init__(self, open_vocab: list[dict], coco_min: float):
        import torch
        from transformers import AutoImageProcessor, OwlViTForObjectDetection, OwlViTProcessor, RTDetrForObjectDetection

        self.torch = torch
        self.coco_min = coco_min
        self.ov = open_vocab
        self.proc = AutoImageProcessor.from_pretrained(COCO)
        self.model = RTDetrForObjectDetection.from_pretrained(COCO).eval()
        self.ov_proc = OwlViTProcessor.from_pretrained("google/owlvit-base-patch32")
        self.ov_model = OwlViTForObjectDetection.from_pretrained("google/owlvit-base-patch32").eval()
        self.texts = [q["text"] for q in open_vocab]

    def __call__(self, img) -> dict:
        import numpy as np
        from PIL import Image

        torch = self.torch
        pil = Image.fromarray(img)
        h, w = img.shape[:2]
        boxes = []

        def color(x0, y0, x1, y1):
            cx0, cx1 = int(x0 + (x1 - x0) * 0.3), int(x0 + (x1 - x0) * 0.7)
            cy0, cy1 = int(y0 + (y1 - y0) * 0.3), int(y0 + (y1 - y0) * 0.7)
            core = img[max(cy0, 0): max(cy1, cy0 + 1), max(cx0, 0): max(cx1, cx0 + 1)].reshape(-1, 3)
            return "#%02x%02x%02x" % tuple(int(v) for v in np.median(core, axis=0)) if core.size else None

        with torch.no_grad():
            out = self.model(**self.proc(images=pil, return_tensors="pt"))
        found = self.proc.post_process_object_detection(out, target_sizes=torch.tensor([[h, w]]), threshold=self.coco_min)[0]
        for score, lab, box in zip(found["scores"], found["labels"], found["boxes"]):
            x0, y0, x1, y1 = [float(v) for v in box.tolist()]
            boxes.append({"label": self.model.config.id2label[int(lab)], "conf": r4(score),
                          "box": [r4(max(x0, 0) / w), r4(max(y0, 0) / h), r4(min(x1, w) / w), r4(min(y1, h) / h)],
                          "color": color(x0, y0, x1, y1)})
        if self.texts:
            with torch.no_grad():
                ov_out = self.ov_model(**self.ov_proc(text=[self.texts], images=pil, return_tensors="pt"))
            res = self.ov_proc.post_process_grounded_object_detection(
                ov_out, threshold=min(q["min_score"] for q in self.ov), target_sizes=torch.tensor([[h, w]]),
                text_labels=[self.texts])[0]
            by: dict[str, list] = {}
            for score, tl, box in zip(res["scores"].tolist(), res["text_labels"], res["boxes"].tolist()):
                q = next(q for q in self.ov if q["text"] == tl)
                if score >= q["min_score"]:
                    by.setdefault(q["label"], []).append((score, box))
            for q in self.ov:
                for score, (x0, y0, x1, y1) in sorted(by.get(q["label"], []), reverse=True)[: q.get("max", 1)]:
                    boxes.append({"label": q["label"], "conf": r4(score),
                                  "box": [r4(max(x0, 0) / w), r4(max(y0, 0) / h), r4(min(x1, w) / w), r4(min(y1, h) / h)],
                                  "color": color(x0, y0, x1, y1), "open_vocab": True})
        return {"boxes": boxes, **scene_colors(img, boxes)}


def scene_colors(img, boxes) -> dict:
    """Surface and wall colours (scene_detect.py's rule), plus the share of green foliage and of sky in the picture."""
    import numpy as np

    h, w = img.shape[:2]
    mask = np.ones((h, w), bool)
    for b in boxes:
        x0, y0, x1, y1 = b["box"]
        mask[int(y0 * h): int(y1 * h) + 1, int(x0 * w): int(x1 * w) + 1] = False

    def region(y0: float, y1: float, bright: bool = False):
        rows = slice(int(h * y0), int(h * y1))
        part = img[rows][mask[rows]]
        if part.shape[0] < 200:
            part = img[rows].reshape(-1, 3)
        if bright and part.shape[0]:
            luma = part @ np.array([0.299, 0.587, 0.114])
            part = part[luma >= np.median(luma)]
        return "#%02x%02x%02x" % tuple(int(v) for v in np.median(part, axis=0)) if part.shape[0] else None

    f = img.astype(np.float32) / 255
    mx, mn = f.max(axis=2), f.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1e-6)
    r, g, b = f[..., 0], f[..., 1], f[..., 2]
    green = (g >= r) & (g >= b) & (sat > 0.25) & (mx > 0.15)
    sky = (b >= g) & (b > r + 0.04) & (mx > 0.55)
    return {"surface_color": region(0.4, 1.0, True), "wall_color": region(0.0, 0.15),
            "green": r4(green.mean()), "sky": r4(sky[: h // 3].mean())}


def main() -> None:
    req = json.loads(Path(sys.argv[1]).read_text())
    import numpy as np
    import mediapipe as mp
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision

    out_dir = Path(req["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    say(0.01, "MediaPipe models")
    paths = fetch_models(req["models"], Path(req["models_dir"]))
    size = probe_size(req["ffmpeg"], req["video"])
    fps = float(req["fps"])
    every, most = int(req.get("detect_every", 3)), int(req.get("detect_max", 60))
    say(0.03, "detectors")
    detector = Detector(req.get("open_vocab", []), float(req.get("coco_min", 0.2)))
    done = []
    total = sum(c["frames"] for c in req["cuts"]) or 1
    seen = 0
    for cut in req["cuts"]:
        t0 = time.time()
        n = int(cut["frames"])
        V = vision.RunningMode.VIDEO
        # fresh landmarkers per cut: VIDEO mode follows a hand from frame to frame, and a cut is a new picture
        pose = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
            base_options=mpt.BaseOptions(model_asset_path=str(paths["pose_landmarker_heavy"])), running_mode=V, num_poses=1))
        hands = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
            base_options=mpt.BaseOptions(model_asset_path=str(paths["hand_landmarker"])), running_mode=V, num_hands=2))
        face = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
            base_options=mpt.BaseOptions(model_asset_path=str(paths["face_landmarker"])), running_mode=V, num_faces=1,
            output_face_blendshapes=True, output_facial_transformation_matrixes=True))
        step = max(every, -(-n // most))
        picks = set(range(0, n, step)) | {n - 1}
        rows, samples = [], []
        for i, img in enumerate(frames_of(req["ffmpeg"], req["video"], int(cut["start_us"]), n, fps, size)):
            m = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(img))
            ts = int(round(i * 1000 / fps))
            p, hd, fc = pose.detect_for_video(m, ts), hands.detect_for_video(m, ts), face.detect_for_video(m, ts)
            row: dict = {"pose": None, "hands": [], "face": None}
            if p.pose_landmarks:
                row["pose"] = {"img": [[r4(l.x), r4(l.y), r4(l.z), r4(l.visibility)] for l in p.pose_landmarks[0]],
                               "world": [[r4(l.x), r4(l.y), r4(l.z)] for l in p.pose_world_landmarks[0]]}
            for hl, hw, side in zip(hd.hand_landmarks, hd.hand_world_landmarks, hd.handedness):
                row["hands"].append({"side": side[0].category_name, "score": r4(side[0].score),
                                     "img": [[r4(l.x), r4(l.y), r4(l.z)] for l in hl],
                                     "world": [[r4(l.x), r4(l.y), r4(l.z)] for l in hw]})
            if fc.face_landmarks:
                lm = fc.face_landmarks[0]
                row["face"] = {"pts": {k: [r4(lm[j].x), r4(lm[j].y), r4(lm[j].z)] for k, j in FACE_PTS.items()},
                               "bs": {b.category_name: r4(b.score) for b in fc.face_blendshapes[0] if b.category_name in KEEP_BS},
                               "mat": [[r4(v) for v in rr] for rr in np.asarray(fc.facial_transformation_matrixes[0]).tolist()]}
            rows.append(row)
            if i in picks:
                samples.append({"f": i, **detector(img)})
            seen += 1
            if seen % 60 == 0:
                say(0.05 + 0.95 * seen / total, f"{cut['id']} frame {i + 1}/{n}")
        for lm in (pose, hands, face):
            lm.close()
        dt = time.time() - t0
        doc = {"schema": "fishcut.previz-track", "id": cut["id"], "fps": fps, "frames": len(rows),
               "size": list(size), "detector": COCO, "open_vocab_model": "google/owlvit-base-patch32",
               "seconds": round(dt, 2), "rows": rows, "samples": samples}
        file = out_dir / f"{cut['id']}.json"
        file.write_text(json.dumps(doc, separators=(",", ":")))
        done.append({"id": cut["id"], "file": str(file), "frames": len(rows), "seconds": round(dt, 2),
                     "pose": sum(1 for r in rows if r["pose"]), "hands": sum(1 for r in rows if r["hands"]),
                     "face": sum(1 for r in rows if r["face"]), "samples": len(samples)})
        say(0.05 + 0.95 * seen / total, f"{cut['id']} {len(rows)} frames in {dt:.1f}s")
    Path(sys.argv[2]).write_text(json.dumps({"cuts": done}))


if __name__ == "__main__":
    main()
