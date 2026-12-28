# /// script
# requires-python = ">=3.14,<3.15"  # same interpreter as sfx_embed_job.py (the 3.12 cffi wheel fails macOS code-signing)
# dependencies = ["torch", "torchvision", "transformers>=4.40", "numpy", "pillow"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""Free local scene reading for 프리비즈 (previz.ts): COCO objects, their colours and the surface colours of frames.

Run: `uv run --script scene_detect.py <out.json> <frame.jpg>...` (the worker does, reference/previz-detect.ts).
A model-bound Python tool by design (glossary: model-bound code is Python, run by uv): RT-DETR r50vd (`PekingU/rtdetr_r50vd`,
Apache-2.0 code and weights, COCO 80 classes) through transformers, plus an OWL-ViT open-vocabulary pass for props COCO has no class for (rules `desk.open_vocab`); the weights download once into the Hugging Face cache
(free, no key). An earlier try with Ultralytics YOLO11m was dropped: AGPL-3.0 is outside the repo's allowed licenses. Output: {"model": ..., "frames": {<path>: {w, h, boxes: [{label, conf, box: [x0,y0,x1,y1]
in 0..1, color}], surface_color, wall_color}}}. `color` is the median colour of the box centre; `surface_color` the median
of the light pixels of the lower frame outside every box and `wall_color` the same for the top strip.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

RULES = Path(__file__).resolve().parent.parent / "previz-rules.json"
MODEL = "PekingU/rtdetr_r50vd"
CONF = 0.2


def hexcolor(rgb) -> str:
    return "#%02x%02x%02x" % tuple(int(round(float(v))) for v in rgb)


def main() -> None:
    import numpy as np
    from PIL import Image
    import torch
    from transformers import AutoImageProcessor, OwlViTForObjectDetection, OwlViTProcessor, RTDetrForObjectDetection

    out, frames = Path(sys.argv[1]), sys.argv[2:]
    ov = json.loads(RULES.read_text())["desk"]["open_vocab"]  # props COCO has no class for: lamp, pen holder, lantern ...
    ov_proc = OwlViTProcessor.from_pretrained(ov["model"])
    ov_model = OwlViTForObjectDetection.from_pretrained(ov["model"]).eval()
    texts = [q["text"] for q in ov["queries"]]
    processor = AutoImageProcessor.from_pretrained(MODEL)
    model = RTDetrForObjectDetection.from_pretrained(MODEL).eval()
    result: dict = {"model": MODEL, "conf": CONF, "frames": {}}
    for path in frames:
        pil = Image.open(path).convert("RGB")
        w, h = pil.size
        with torch.no_grad():
            out_ = model(**processor(images=pil, return_tensors="pt"))
        found = processor.post_process_object_detection(out_, target_sizes=torch.tensor([[h, w]]), threshold=CONF)[0]
        img = np.asarray(pil)
        mask = np.ones((h, w), bool)
        boxes = []
        for score, lab, box in zip(found["scores"], found["labels"], found["boxes"]):
            x0, y0, x1, y1 = [float(v) for v in box.tolist()]
            cx0, cx1 = int(x0 + (x1 - x0) * 0.3), int(x0 + (x1 - x0) * 0.7)
            cy0, cy1 = int(y0 + (y1 - y0) * 0.3), int(y0 + (y1 - y0) * 0.7)
            core = img[cy0 : max(cy1, cy0 + 1), cx0 : max(cx1, cx0 + 1)].reshape(-1, 3)
            boxes.append({
                "label": model.config.id2label[int(lab)], "conf": round(float(score), 3),
                "box": [round(x0 / w, 4), round(y0 / h, 4), round(x1 / w, 4), round(y1 / h, 4)],
                "color": hexcolor(np.median(core, axis=0)),
            })
            mask[int(y0) : int(y1) + 1, int(x0) : int(x1) + 1] = False

        with torch.no_grad():
            ov_out = ov_model(**ov_proc(text=[texts], images=pil, return_tensors="pt"))
        ov_found = ov_proc.post_process_grounded_object_detection(
            ov_out, threshold=min(q["min_score"] for q in ov["queries"]), target_sizes=torch.tensor([[h, w]]), text_labels=[texts])[0]
        by_label: dict[str, list] = {}
        for score, tl, box in zip(ov_found["scores"].tolist(), ov_found["text_labels"], ov_found["boxes"].tolist()):
            q = next(q for q in ov["queries"] if q["text"] == tl)
            if score >= q["min_score"]:
                by_label.setdefault(q["label"], []).append((score, box))
        for q in ov["queries"]:
            for score, (x0, y0, x1, y1) in sorted(by_label.get(q["label"], []), reverse=True)[: q.get("max", 1)]:
                cx0, cx1 = int(x0 + (x1 - x0) * 0.3), int(x0 + (x1 - x0) * 0.7)
                cy0, cy1 = int(y0 + (y1 - y0) * 0.3), int(y0 + (y1 - y0) * 0.7)
                core = img[max(cy0, 0) : max(cy1, cy0 + 1), max(cx0, 0) : max(cx1, cx0 + 1)].reshape(-1, 3)
                boxes.append({
                    "label": q["label"], "conf": round(float(score), 3),
                    "box": [round(max(x0, 0) / w, 4), round(max(y0, 0) / h, 4), round(min(x1, w) / w, 4), round(min(y1, h) / h, 4)],
                    "color": hexcolor(np.median(core, axis=0)) if core.size else None,
                })

        def region(y0: float, y1: float, bright: bool = False) -> str | None:
            rows = slice(int(h * y0), int(h * y1))
            part = img[rows][mask[rows]]
            if part.shape[0] < 200:  # boxes cover the region: read it with the boxes in
                part = img[rows].reshape(-1, 3)
            if bright and part.shape[0]:  # a desk is the light part of the frame: keep the pixels above the median luma
                luma = part @ np.array([0.299, 0.587, 0.114])
                part = part[luma >= np.median(luma)]
            return hexcolor(np.median(part, axis=0)) if part.shape[0] else None

        result["frames"][path] = {
            "w": int(w), "h": int(h), "boxes": boxes,
            "surface_color": region(0.4, 1.0, True), "wall_color": region(0.0, 0.15),
        }
    out.write_text(json.dumps(result))


if __name__ == "__main__":
    main()
