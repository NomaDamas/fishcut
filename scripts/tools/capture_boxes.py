#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Read original capture pixels and suggest letterbox crop/spotlight coordinates.

Reports go to stdout only; no images, project files, or approval state are changed.
Requires macOS Vision (Swift), ffmpeg and ffprobe. OCR uses the existing worker's
supported subset of English/Korean, without translation or language correction.
Coordinates describe the encoded image, not a thumbnail or EXIF-rotated preview.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

# The standalone CLI must not leave imported-module caches in the checkout.
sys.dont_write_bytecode = True
import os

import pii_scan
import pinned_ffmpeg

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

VIEW_WIDTH, VIEW_HEIGHT = 1080, 900
CAPTION_TOP, CAPTION_BOTTOM = 697, 773
PADDING, SIDE_INSET = 10, 6
TARGET_Y = 300


def integer(value, label: str, minimum: int = 0) -> int:
    if type(value) is not int or value < minimum:
        raise ValueError(f"{label} must be an integer >= {minimum} (no fractions or booleans)")
    return value


def validate_crop(crop, w: int, h: int) -> list[int]:
    if not isinstance(crop, (list, tuple)) or len(crop) != 4:
        raise ValueError("crop must be [x0, y0, x1, y1] in original pixels")
    x0, y0, x1, y1 = [integer(v, "crop coordinate") for v in crop]
    if not (x0 < x1 <= w and y0 < y1 <= h):
        raise ValueError("crop must have positive width/height and stay inside the source image")
    if (x1 - x0) * 5 != (y1 - y0) * 6:
        raise ValueError("crop must be exactly 1.2:1: an integer multiple of 6 x 5 pixels")
    return [x0, y0, x1, y1]


def validate_selection(text, y_range, w: int, h: int, crop, width) -> None:
    if text is not None and y_range is not None:
        raise ValueError("choose either text or y-range, not both")
    if text is not None and (not isinstance(text, str) or not text.strip()):
        raise ValueError("text must be a non-empty substring")
    if y_range is not None:
        if not isinstance(y_range, (list, tuple)) or len(y_range) != 2:
            raise ValueError("y-range must be [Y0, Y1] in original pixels")
        if any(type(v) not in (int, float) or (type(v) is float and not math.isfinite(v)) for v in y_range):
            raise ValueError("y-range must contain finite numbers, not booleans")
        if not 0 <= y_range[0] < y_range[1] <= h:
            raise ValueError("y-range must satisfy 0 <= Y0 < Y1 <= source height")
    if crop is not None:
        validate_crop(crop, w, h)
    if width is not None:
        integer(width, "width", 6)
        if width > w:
            raise ValueError("width must not exceed the source width")
    if crop is not None and width is not None:
        raise ValueError("width is for automatic crops; do not combine it with crop")
    if text is None and y_range is None and (crop is not None or width is not None):
        raise ValueError("crop/width need a text or y-range selector; omit them for OCR-only output")


def numbered_rows(lines, w: int, h: int) -> list[dict]:
    """Keep every OCR row, ordering top-to-bottom, then left-to-right at equal y0."""
    if not isinstance(lines, list):
        raise RuntimeError("OCR worker did not return a list of rows")
    rows = []
    for line in lines:
        if not isinstance(line, dict) or not isinstance(line.get("text"), str):
            raise RuntimeError("OCR worker returned a row without text")
        box = line.get("box")
        if not isinstance(box, (list, tuple)) or len(box) != 4 or any(type(v) is not int for v in box):
            raise RuntimeError("OCR worker returned a non-integer original-pixel box")
        x0, y0, x1, y1 = box
        if not (0 <= x0 < x1 <= w and 0 <= y0 < y1 <= h):
            raise RuntimeError("OCR worker returned an empty or out-of-bounds box")
        rows.append({"text": line["text"], "box": list(box)})
    rows.sort(key=lambda row: (row["box"][1], row["box"][0], row["box"][3], row["box"][2]))
    return [{"row": n, **row} for n, row in enumerate(rows, 1)]


def select_rows(rows: list[dict], text=None, y_range=None) -> list[dict]:
    """Select entire rows, never estimated substring boxes or invented OCR text.

    Text uses literal casefolded substring matching within each row (no whitespace
    normalization or cross-row matching). Y selection uses positive overlap of
    [row.y0, row.y1) and [Y0, Y1); touching an endpoint alone is not a match.
    """
    if text is not None:
        return [row for row in rows if text.casefold() in row["text"].casefold()]
    if y_range is not None:
        return [row for row in rows if row["box"][1] < y_range[1] and y_range[0] < row["box"][3]]
    return []


def origin_limits(start: int, end: int, extent: int, size: int, pad: float) -> tuple[int, int]:
    low, high = max(0, math.ceil(end + pad - size)), min(extent - size, math.floor(start - pad))
    if low <= high:
        return low, high
    return max(0, end - size), min(extent - size, start)


def auto_crop(box, w: int, h: int, width: int | None, warnings: list[str]) -> list[int]:
    requested = min(VIEW_WIDTH, w) if width is None else width
    units = min(requested // 6, h // 5)
    if units < 1:
        raise ValueError("source is too short for a 6 x 5 pixel crop; use a taller capture")
    cw, ch = units * 6, units * 5
    if cw != requested:
        warnings.append(f"Crop width adjusted from {requested} to {cw} px for exact 6:5 aspect and source height.")
    x0, y0, x1, y1 = box
    if x1 - x0 > cw or y1 - y0 > ch:
        raise ValueError(
            f"Selected rows span {x1 - x0} x {y1 - y0} px and cannot fit the {cw} x {ch} px crop. "
            "Increase --width within the source, narrow --text/--y-range, or split into several crops; "
            "use --crop only to inspect deliberate clipping. No selected rows were discarded."
        )
    scale = VIEW_WIDTH / cw
    lx, hx = origin_limits(x0, x1, w, cw, (PADDING + SIDE_INSET) / scale)
    ly, hy = origin_limits(y0, y1, h, ch, PADDING / scale)
    # Keep the padded selection above captions when the source bounds permit it.
    above_captions = max(ly, math.ceil(y1 - (CAPTION_TOP - PADDING) / scale))
    if above_captions <= hy:
        ly = above_captions
    cx = min(hx, max(lx, round((x0 + x1 - cw) / 2)))
    cy = min(hy, max(ly, round((y0 + y1) / 2 - TARGET_Y / scale)))
    return [cx, cy, cx + cw, cy + ch]


def spotlight(selected: list[dict], crop: list[int], warnings: list[str]) -> dict | None:
    """(original - crop origin) * 1080/crop width, then 10 scene px pad."""
    cx0, cy0, cx1, cy1 = crop
    scale = VIEW_WIDTH / (cx1 - cx0)
    source_box = pii_scan.union([row["box"] for row in selected])
    x0, y0, x1, y1 = source_box
    if x0 < cx0 or y0 < cy0 or x1 > cx1 or y1 > cy1:
        warnings.append("Selected text is partly or wholly outside the crop and will be clipped; no rows were discarded.")
    left, top, right, bottom = [(v - origin) * scale for v, origin in
                               zip(source_box, (cx0, cy0, cx0, cy0))]
    padded = [left - PADDING, top - PADDING, right + PADDING, bottom + PADDING]
    bounded = [max(SIDE_INSET, padded[0]), max(0, padded[1]),
               min(VIEW_WIDTH - SIDE_INSET, padded[2]), min(VIEW_HEIGHT, padded[3])]
    if bounded != padded:
        warnings.append("Spotlight padding is clipped to the visible viewport: x=6..1074, y=0..900.")
    if left < SIDE_INSET or right > VIEW_WIDTH - SIDE_INSET:
        warnings.append("Selected text extends beyond the 6 px side-stroke inset; the spotlight cannot enclose it fully.")
    bx0, by0, bx1, by1 = bounded
    visible_text = any(row["box"][0] < cx1 and cx0 < row["box"][2] and
                       row["box"][1] < cy1 and cy0 < row["box"][3] for row in selected)
    if not visible_text or bx0 >= bx1 or by0 >= by1:
        warnings.append("Selected text does not intersect the drawable viewport; no spotlight box is suggested.")
        return None
    for row in selected:
        rx0, ry0, rx1, ry1 = row["box"]
        if (rx0 < cx1 and cx0 < rx1 and
                (ry0 - cy0) * scale < CAPTION_BOTTOM and CAPTION_TOP < (ry1 - cy0) * scale):
            warnings.append("Selected text overlaps the caption band y=697..773 in the 1080 x 900 scene.")
            break
    else:
        if by0 < CAPTION_BOTTOM and CAPTION_TOP < by1:
            warnings.append("The spotlight overlaps the caption band y=697..773 (even though selected text does not).")
    return {"box": [bx0, by0, bx1 - bx0, by1 - by0]}


def decode_gray(path: Path) -> bytes:
    # Disable metadata rotation so the probe dimensions and original coordinates agree.
    # No scale filter, thumbnail, image output, or project mutation is involved.
    try:
        result = subprocess.run(
            [FFMPEG, "-nostdin", "-v", "error", "-noautorotate", "-i", str(path.resolve()),
             "-map", "0:v:0", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"],
            stdin=subprocess.DEVNULL, capture_output=True, check=False, timeout=120,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("ffmpeg decoding exceeded 120 seconds") from exc
    if result.returncode:
        raise RuntimeError(f"ffmpeg decode failed: {result.stderr.decode('utf-8', 'replace').strip()}")
    return result.stdout


def empty_report(path: Path) -> dict:
    return {"source": {"path": str(path), "width": None, "height": None}, "rows": [],
            "selected": [], "selected_box": None, "crop": None, "spotlight": None,
            "warnings": [], "error": None}


def capture_report(path: Path, *, text=None, y_range=None, crop=None, width=None) -> dict:
    """Read-only report. Keep all measured rows even when selection/geometry fails."""
    report = empty_report(path)
    try:
        if not path.is_file():
            raise ValueError(f"not an image file: {path}")
        if path.suffix.lower() not in pii_scan.STILL_EXTS:
            raise ValueError("use a still capture (PNG/JPEG/WebP/HEIC/BMP/TIFF), not a video or folder")
        w, h, _ = pii_scan.probe(path.resolve())
        integer(w, "source width", 6)
        integer(h, "source height", 1)
        report["source"].update(width=w, height=h)
        validate_selection(text, y_range, w, h, crop, width)
        vision = pii_scan.Vision(1)
        try:
            gray = decode_gray(path)
            if not isinstance(gray, bytes) or len(gray) != w * h:
                count = len(gray) if isinstance(gray, bytes) else "non-bytes"
                raise RuntimeError(f"ffmpeg decoded {count} bytes; expected exactly {w * h} for {w} x {h} gray pixels")
            lines = vision.read(gray, w, h)  # existing Vision.read tiles tall images and owns overlap deduplication
        finally:
            try:
                vision.close()
            finally:
                # Vision.close can raise BrokenPipeError closing stdin of a dead
                # worker before reaching wait(). Reap only this instance's child.
                for proc in getattr(vision, "procs", []):
                    if proc.poll() is None:
                        try:
                            proc.kill()
                        except ProcessLookupError:
                            pass  # the worker exited between poll and kill
                    proc.wait()
        report["rows"] = numbered_rows(lines, w, h)
        if text is None and y_range is None:
            if not report["rows"]:
                report["warnings"].append("OCR returned no text; inspect the original capture. Empty OCR is not visual approval.")
            return report
        selected = select_rows(report["rows"], text, y_range)
        if not selected:
            raise ValueError("No OCR rows match the selector. Inspect the OCR-only report and original capture; no box was invented.")
        report["selected"] = [row["row"] for row in selected]
        report["selected_box"] = list(pii_scan.union([row["box"] for row in selected]))
        report["crop"] = (validate_crop(crop, w, h) if crop is not None else
                          auto_crop(report["selected_box"], w, h, width, report["warnings"]))
        report["spotlight"] = spotlight(selected, report["crop"], report["warnings"])
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as exc:
        report["error"] = f"{type(exc).__name__}: {exc}"
    return report


def check_runtime() -> None:
    if sys.platform != "darwin":
        raise RuntimeError("macOS Vision is required (supported environment: macOS Apple Silicon)")
    # No ./fishcut subcommand runs this tool, so the message names env.sh instead (pinned_ffmpeg.py).
    if problem := pinned_ffmpeg.problem(FFMPEG, FFPROBE):
        raise RuntimeError(problem)
    if not shutil.which("swift"):
        raise RuntimeError("swift not found; install the Xcode command line tools")


def print_report(report: dict, as_json: bool) -> None:
    if as_json:
        print(json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2))
        return
    source = report["source"]
    print(f"Source: {source['path']} ({source['width']} x {source['height']} original pixels)")
    print("OCR rows: [x0, y0, x1, y1], original pixels; text is unchanged, not translated")
    for row in report["rows"]:
        print(f"{row['row']}: {row['box']} {json.dumps(row['text'], ensure_ascii=False)}")
    print(f"Selected rows: {report['selected']}; original box: {report['selected_box']}")
    print(f"Crop [x0, y0, x1, y1]: {report['crop']}")
    print(f"Spotlight (scene-relative [x, y, w, h]): {report['spotlight']}")
    for warning in report["warnings"]:
        print(f"Warning: {warning}")
    if report["error"]:
        print(f"Error: {report['error']}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("capture", type=Path, help="original full-size still capture")
    selector = parser.add_mutually_exclusive_group()
    selector.add_argument("--text", help="literal casefolded substring; selects entire matching OCR rows")
    selector.add_argument("--y-range", nargs=2, type=float, metavar=("Y0", "Y1"),
                          help="original-pixel range [Y0,Y1); selects rows with positive vertical overlap")
    parser.add_argument("--crop", nargs=4, type=int, metavar=("X0", "Y0", "X1", "Y1"),
                        help="explicit in-bounds original-pixel 6:5 crop; reports clipping, never discards rows")
    parser.add_argument("--width", type=int, help="auto crop width limit (default min(1080, source width)); rounded down to 6:5")
    parser.add_argument("--json", action="store_true", help="print the report as JSON (no output files)")
    args = parser.parse_args(argv)
    try:
        check_runtime()
    except RuntimeError as exc:
        report = empty_report(args.capture)
        report["error"] = str(exc)
        print_report(report, args.json)
        return 2
    report = capture_report(args.capture, text=args.text, y_range=args.y_range, crop=args.crop, width=args.width)
    print_report(report, args.json)
    return 2 if report["error"] else (1 if report["warnings"] else 0)


if __name__ == "__main__":
    sys.exit(main())
