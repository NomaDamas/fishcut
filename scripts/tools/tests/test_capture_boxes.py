"""Original-pixel capture geometry, read-only reporting, and optional real Vision OCR."""

import json
import os
import pathlib
import shutil
import subprocess
import sys

import pytest

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import capture_boxes as cb

VISION_READ = cb.pii_scan.Vision.read


def line(text="Target", box=(200, 600, 400, 640)):
    return {"text": text, "box": list(box), "words": [[text, *box]]}


@pytest.fixture
def fake_capture(tmp_path, monkeypatch):
    path = tmp_path / "capture.png"
    path.write_bytes(b"original capture bytes")
    state = {"size": (1200, 2400), "lines": [line()], "read_error": None,
             "decode_error": None, "raw": None, "workers": [], "reads": [], "closed": 0}

    class FakeVision:
        def __init__(self, workers):
            state["workers"].append(workers)

        def read(self, gray, w, h):
            state["reads"].append((gray, w, h))
            if state["read_error"]:
                raise state["read_error"]
            return state["lines"]

        def close(self):
            state["closed"] += 1

    def decode(path):
        if state["decode_error"]:
            raise state["decode_error"]
        if state["raw"] is not None:
            return state["raw"]
        return b"\xff" * (state["size"][0] * state["size"][1])

    monkeypatch.setattr(cb.pii_scan, "probe", lambda path: (*state["size"], None))
    monkeypatch.setattr(cb.pii_scan, "Vision", FakeVision)
    monkeypatch.setattr(cb, "decode_gray", decode)
    monkeypatch.setattr(cb, "check_runtime", lambda: None)
    return path, state


def test_spotlight_uses_frame_formula_and_scene_pixel_padding():
    warnings = []
    selected = cb.numbered_rows([line(box=(200, 500, 400, 540))], 1200, 2400)
    result = cb.spotlight(selected, [100, 300, 820, 900], warnings)
    # (200-100, 500-300) * (1080/720) - 10; width/height + 20 scene pixels.
    assert result == {"box": [140, 290, 320, 80]}
    assert warnings == []


def test_fractional_scene_coordinates_are_not_rounded_to_source_pixels():
    selected = cb.numbered_rows([line(box=(103, 205, 307, 229))], 1200, 2400)
    result = cb.spotlight(selected, [11, 19, 1013, 854], [])
    assert result["box"] == pytest.approx([
        (103 - 11) * 1080 / 1002 - 10, (205 - 19) * 1080 / 1002 - 10,
        (307 - 103) * 1080 / 1002 + 20, (229 - 205) * 1080 / 1002 + 20,
    ])


def test_ocr_only_keeps_all_rows_in_reading_order_and_original_language(fake_capture):
    path, state = fake_capture
    state["lines"] = [line("아래", (5, 1200, 150, 1220)), line("Right", (210, 50, 300, 70)),
                      line("왼쪽 Straße", (5, 50, 200, 70))]
    report = cb.capture_report(path)
    assert report["error"] is None
    assert [(row["row"], row["text"], row["box"]) for row in report["rows"]] == [
        (1, "왼쪽 Straße", [5, 50, 200, 70]), (2, "Right", [210, 50, 300, 70]),
        (3, "아래", [5, 1200, 150, 1220]),
    ]
    assert report["selected"] == [] and report["crop"] is None and report["spotlight"] is None
    gray, w, h = state["reads"][0]
    assert (w, h, len(gray)) == (1200, 2400, 1200 * 2400)
    assert state["workers"] == [1] and state["closed"] == 1


def test_text_selection_is_casefolded_literal_substring_of_entire_rows(fake_capture):
    path, state = fake_capture
    state["lines"] = [line("Straße 가격 100", (100, 900, 600, 930)),
                      line("STRASSE", (120, 950, 400, 980)), line("Unselected", (100, 2000, 300, 2020))]
    report = cb.capture_report(path, text="strasse")
    assert report["error"] is None
    assert report["selected"] == [1, 2]
    assert report["selected_box"] == [100, 900, 600, 980]
    assert len(report["rows"]) == 3
    assert cb.select_rows(report["rows"], text="100 STRASSE") == []


def test_y_range_uses_positive_half_open_overlap_and_allows_finite_fractional_limits():
    rows = cb.numbered_rows([line("before", (10, 80, 100, 100)), line("within", (10, 100, 100, 120)),
                             line("after", (10, 120, 100, 140))], 1080, 900)
    assert [row["text"] for row in cb.select_rows(rows, y_range=[100, 120])] == ["within"]
    cb.validate_selection(None, [99.5, 100.5], 1080, 900, None, None)
    assert [row["text"] for row in cb.select_rows(rows, y_range=[99.5, 100.5])] == ["before", "within"]


def test_auto_crop_contains_all_selected_pixels_and_aims_above_captions():
    warnings = []
    box = [700, 2000, 1000, 2060]
    crop = cb.auto_crop(box, 2200, 12000, None, warnings)
    assert crop == [310, 1730, 1390, 2630]
    result = cb.spotlight([{"box": box}], crop, warnings)
    assert result == {"box": [380, 260, 320, 80]}
    assert warnings == []


def test_auto_crop_keeps_a_tall_selection_above_caption_band_when_possible():
    warnings = []
    box = [100, 2000, 500, 2670]
    crop = cb.auto_crop(box, 1200, 10000, None, warnings)
    assert crop[1] == 1990
    result = cb.spotlight([{"box": box}], crop, warnings)
    assert result["box"][1] + result["box"][3] == 690
    assert warnings == []


@pytest.mark.parametrize("size,width,expected_width", [((1079, 3000), None, 1074),
                                                       ((1200, 2400), 721, 720),
                                                       ((1080, 401), None, 480),
                                                       ((6, 50), None, 6)])
def test_auto_crop_adjusts_to_integer_six_by_five(size, width, expected_width):
    warnings = []
    crop = cb.auto_crop([1, 1, 3, 3], *size, width, warnings)
    x0, y0, x1, y1 = cb.validate_crop(crop, *size)
    assert x1 - x0 == expected_width
    assert (x1 - x0) * 5 == (y1 - y0) * 6
    assert x0 <= 1 < 3 <= x1 and y0 <= 1 < 3 <= y1
    if expected_width != (min(1080, size[0]) if width is None else width):
        assert any("adjusted" in w for w in warnings)


@pytest.mark.parametrize("box", [(0, 0, 1080, 20), (0, 880, 1080, 900)])
def test_source_edges_preserve_text_box_but_clip_spotlight_padding(box):
    warnings = []
    selected = cb.numbered_rows([line(box=box)], 1080, 900)
    result = cb.spotlight(selected, [0, 0, 1080, 900], warnings)
    x, y, w, h = result["box"]
    assert x == 6 and x + w == 1074
    assert 0 <= y < y + h <= 900
    assert selected[0]["box"] == list(box)
    assert any("padding is clipped" in w for w in warnings)
    assert any("side-stroke inset" in w for w in warnings)


def test_explicit_crop_warns_on_clipping_and_captions_in_scene_not_canvas_coordinates(fake_capture):
    path, state = fake_capture
    state["lines"] = [line(box=(50, 900, 300, 940))]
    report = cb.capture_report(path, text="Target", crop=[100, 200, 1180, 1100])
    assert report["error"] is None
    assert report["selected_box"] == [50, 900, 300, 940]
    assert report["spotlight"] == {"box": [6, 690, 204, 60]}
    assert any("outside the crop" in w for w in report["warnings"])
    assert any("text overlaps the caption band" in w for w in report["warnings"])


def test_spotlight_padding_alone_can_overlap_caption_band():
    warnings = []
    cb.spotlight([{"box": [100, 670, 300, 690]}], [0, 0, 1080, 900], warnings)
    assert any("even though selected text does not" in w for w in warnings)


def test_auto_crop_warns_when_source_bottom_prevents_avoiding_caption_band():
    warnings = []
    box = [100, 2200, 300, 2240]
    crop = cb.auto_crop(box, 1080, 2400, None, warnings)
    assert crop == [0, 1500, 1080, 2400]
    cb.spotlight([{"box": box}], crop, warnings)
    assert any("text overlaps the caption band" in w for w in warnings)


@pytest.mark.parametrize("boxes", [[[100, 901, 300, 920]],
                                  [[100, 50, 300, 80], [100, 1600, 300, 1630]]])
def test_crop_without_visible_selected_text_does_not_highlight_only_padding_or_a_gap(boxes):
    warnings = []
    selected = [{"box": box} for box in boxes]
    crop = [0, 0, 1080, 900] if len(boxes) == 1 else [0, 500, 1080, 1400]
    assert cb.spotlight(selected, crop, warnings) is None
    assert any("does not intersect" in w for w in warnings)


def test_explicit_crop_wholly_outside_selected_text_never_emits_empty_box(fake_capture):
    path, state = fake_capture
    state["lines"] = [line(box=(100, 1400, 300, 1440))]
    report = cb.capture_report(path, text="Target", crop=[0, 0, 1080, 900])
    assert report["error"] is None
    assert report["selected"] == [1] and report["spotlight"] is None
    assert any("does not intersect" in w for w in report["warnings"])


@pytest.mark.parametrize("box", [(10, 200, 1190, 230), (100, 100, 200, 1200)])
def test_selection_that_does_not_fit_errors_without_dropping_rows(fake_capture, box):
    path, state = fake_capture
    state["lines"] = [line(box=box)]
    report = cb.capture_report(path, text="Target")
    assert "cannot fit" in report["error"] and "Increase --width" in report["error"]
    assert report["selected"] == [1] and report["selected_box"] == list(box)
    assert report["crop"] is None and report["spotlight"] is None


def test_multiple_distant_matches_are_not_silently_reduced_to_the_first(fake_capture):
    path, state = fake_capture
    state["lines"] = [line(box=(100, 100, 200, 130)), line(box=(100, 2000, 200, 2030))]
    report = cb.capture_report(path, text="Target")
    assert "cannot fit" in report["error"] and report["selected"] == [1, 2]


@pytest.mark.parametrize("selector", [{"text": "not present"}, {"y_range": [0, 50]}])
def test_no_match_is_an_error_not_empty_box_success(fake_capture, selector):
    path, state = fake_capture
    report = cb.capture_report(path, **selector)
    assert "No OCR rows match" in report["error"]
    assert report["rows"] and report["selected"] == []
    assert report["crop"] is None and report["spotlight"] is None
    assert state["closed"] == 1


@pytest.mark.parametrize("bad", [True, False, 1.5, 6.0, float("nan"), float("inf"), "6", None])
def test_crop_coordinates_reject_non_integer_values(bad):
    with pytest.raises(ValueError, match="integer"):
        cb.validate_crop([bad, 0, 1080, 900], 1200, 2400)


@pytest.mark.parametrize("crop", [[0, 0, 1000, 900], [0, 0, 0, 0], [-6, 0, 1074, 900],
                                   [0, -5, 1080, 895], [0, 0, 1206, 1005], [0, 2000, 1080, 2900],
                                   [10, 0, 0, 900], [0, 0, 1080]])
def test_invalid_crop_geometry_is_rejected(crop):
    with pytest.raises(ValueError):
        cb.validate_crop(crop, 1200, 2400)


@pytest.mark.parametrize("options", [{"text": ""}, {"text": "  "}, {"text": True},
                                      {"text": "x", "y_range": [1, 2]}, {"y_range": [True, 2]},
                                      {"y_range": [0, float("nan")]}, {"y_range": [0, float("inf")]},
                                      {"y_range": [0, 2401]}, {"y_range": [5, 5]}, {"y_range": [-1, 5]},
                                      {"text": "x", "width": 5}, {"text": "x", "width": 1206},
                                      {"text": "x", "width": 720.5}, {"text": "x", "width": True},
                                      {"text": "x", "width": float("inf")}, {"width": 720},
                                      {"crop": [0, 0, 1080, 900]},
                                      {"text": "x", "width": 720, "crop": [0, 0, 1080, 900]}])
def test_invalid_options_do_not_start_decoder_or_worker(fake_capture, options):
    path, state = fake_capture
    report = cb.capture_report(path, **options)
    assert report["error"] and state["workers"] == [] and state["reads"] == []


@pytest.mark.parametrize("size", [(5, 100), (0, 100), (True, 100), (6.5, 100), (6, 0)])
def test_invalid_or_too_narrow_source_stops_before_ocr(fake_capture, size):
    path, state = fake_capture
    state["size"] = size
    report = cb.capture_report(path)
    assert report["error"] and state["workers"] == []


def test_source_shorter_than_five_pixels_can_report_ocr_but_not_crop(fake_capture):
    path, state = fake_capture
    state["size"] = (6, 4)
    state["lines"] = [line(box=(1, 1, 5, 3))]
    report = cb.capture_report(path, text="Target")
    assert "too short" in report["error"] and report["rows"]
    assert cb.capture_report(path)["error"] is None


@pytest.mark.parametrize("raw", [b"", b"x" * 99, b"x" * 101, "x" * 100])
def test_actual_decoded_byte_count_is_checked_and_worker_closed(fake_capture, raw):
    path, state = fake_capture
    state["size"] = (10, 10)
    state["raw"] = raw
    report = cb.capture_report(path)
    assert "expected exactly 100" in report["error"]
    assert state["reads"] == [] and state["closed"] == 1


@pytest.mark.parametrize("failure", ["decode_error", "read_error"])
def test_decoder_and_ocr_failures_close_worker_and_return_runtime_error(fake_capture, failure):
    path, state = fake_capture
    state[failure] = RuntimeError("failed deliberately")
    report = cb.capture_report(path)
    assert "failed deliberately" in report["error"] and state["closed"] == 1
    assert report["crop"] is None and report["spotlight"] is None


def test_worker_start_failure_is_reported(fake_capture, monkeypatch):
    path, state = fake_capture

    def fail(workers):
        raise OSError("cannot start Swift")

    monkeypatch.setattr(cb.pii_scan, "Vision", fail)
    report = cb.capture_report(path)
    assert "cannot start Swift" in report["error"] and state["reads"] == []


@pytest.mark.parametrize("running", [False, True])
def test_worker_is_reaped_even_when_close_raises_broken_pipe(fake_capture, monkeypatch, running):
    path, state = fake_capture
    actions = []

    class Process:
        def poll(self):
            return None if running else 1

        def kill(self):
            actions.append("kill")

        def wait(self):
            actions.append("wait")

    class FailedCloseVision:
        def __init__(self, workers):
            self.procs = [Process()]

        def read(self, gray, w, h):
            raise RuntimeError("worker stopped")

        def close(self):
            actions.append("close")
            raise BrokenPipeError("worker stdin closed")

    monkeypatch.setattr(cb.pii_scan, "Vision", FailedCloseVision)
    report = cb.capture_report(path)
    assert "worker stdin closed" in report["error"]
    assert actions == (["close", "kill", "wait"] if running else ["close", "wait"])


def test_probe_failure_never_starts_a_worker(fake_capture, monkeypatch):
    path, state = fake_capture

    def fail(path):
        raise RuntimeError("no picture")

    monkeypatch.setattr(cb.pii_scan, "probe", fail)
    report = cb.capture_report(path)
    assert "no picture" in report["error"] and state["workers"] == []


def test_missing_file_folder_and_non_capture_are_input_errors(fake_capture):
    path, state = fake_capture
    assert "not an image file" in cb.capture_report(path.parent / "absent.png")["error"]
    assert "not an image file" in cb.capture_report(path.parent)["error"]
    video = path.parent / "capture.mp4"
    video.write_bytes(b"not a still")
    assert "use a still capture" in cb.capture_report(video)["error"]
    assert state["workers"] == []


def test_malformed_ocr_is_not_fixed_or_given_invented_locations(fake_capture):
    path, state = fake_capture
    state["lines"] = [line(box=(100, 10, 100, 30))]
    report = cb.capture_report(path)
    assert "empty or out-of-bounds" in report["error"] and state["closed"] == 1
    assert report["rows"] == []


def test_existing_vision_tiles_own_overlap_deduplication_without_repeated_lines(fake_capture, monkeypatch):
    path, state = fake_capture
    state["size"] = (1080, 12000)
    bands = cb.pii_scan.tiles(*state["size"])
    # Include a row whose center lies exactly on the first ownership boundary.
    ys = [50, bands[0][3] - 10, bands[1][3] - 10, 11950]
    expected = [line(f"row {i}", (100, y, 300, y + 20)) for i, y in enumerate(ys)]

    class TiledVision:
        read = VISION_READ

        def __init__(self, workers):
            self.tile_index = 0
            self.closed = False
            state["worker"] = self

        def _read(self, gray, w, h):
            y0, y1, _, _ = bands[self.tile_index]
            self.tile_index += 1
            assert (w, h, len(gray)) == (1080, y1 - y0, 1080 * (y1 - y0))
            return [line(row["text"], (row["box"][0], row["box"][1] - y0,
                                       row["box"][2], row["box"][3] - y0))
                    for row in expected if y0 <= row["box"][1] and row["box"][3] <= y1]

        def close(self):
            self.closed = True

    monkeypatch.setattr(cb.pii_scan, "Vision", TiledVision)
    report = cb.capture_report(path)
    assert report["error"] is None
    assert [(row["text"], row["box"]) for row in report["rows"]] == [(row["text"], row["box"]) for row in expected]
    assert state["worker"].tile_index == len(bands) and state["worker"].closed


def test_raw_decoder_uses_full_size_gray_stdout_without_resize_or_output_files(tmp_path, monkeypatch):
    calls = []

    def run(cmd, **kwargs):
        calls.append((cmd, kwargs))
        return subprocess.CompletedProcess(cmd, 0, stdout=b"gray bytes", stderr=b"")

    monkeypatch.setattr(cb.subprocess, "run", run)
    assert cb.decode_gray(tmp_path / "capture.png") == b"gray bytes"
    cmd, kwargs = calls[0]
    assert cmd[-1] == "pipe:1" and cmd[cmd.index("-pix_fmt") + 1] == "gray"
    assert "-vf" not in cmd and "-s" not in cmd and "-y" not in cmd
    assert "-noautorotate" in cmd and cmd[cmd.index("-frames:v") + 1] == "1"
    assert kwargs["stdin"] == subprocess.DEVNULL and kwargs["timeout"] == 120


@pytest.mark.parametrize("timeout", [False, True])
def test_raw_decoder_errors_are_not_success(tmp_path, monkeypatch, timeout):
    def run(cmd, **kwargs):
        if timeout:
            raise subprocess.TimeoutExpired(cmd, kwargs["timeout"])
        return subprocess.CompletedProcess(cmd, 1, stdout=b"partial", stderr=b"bad image")

    monkeypatch.setattr(cb.subprocess, "run", run)
    with pytest.raises(RuntimeError, match="120 seconds" if timeout else "bad image"):
        cb.decode_gray(tmp_path / "capture.png")


def test_cli_json_and_plain_reports_leave_input_and_directory_unchanged(fake_capture, capsys):
    path, state = fake_capture
    before = path.read_bytes(), path.stat().st_mtime_ns, sorted(path.parent.iterdir())
    assert cb.main([str(path), "--text", "target", "--width", "720", "--json"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["selected"] == [1] and report["source"]["width"] == 1200
    assert report["crop"][2] - report["crop"][0] == 720
    assert cb.main([str(path)]) == 0
    plain = capsys.readouterr().out
    assert '1: [200, 600, 400, 640] "Target"' in plain and "original pixels" in plain
    assert "Spotlight" in plain
    after = path.read_bytes(), path.stat().st_mtime_ns, sorted(path.parent.iterdir())
    assert after == before and state["closed"] == 2


def test_cli_warning_and_error_exit_codes(fake_capture, capsys):
    path, state = fake_capture
    state["lines"] = [line(box=(0, 10, 1080, 40))]
    assert cb.main([str(path), "--text", "Target", "--crop", "0", "0", "1080", "900", "--json"]) == 1
    assert json.loads(capsys.readouterr().out)["warnings"]
    assert cb.main([str(path), "--text", "absent", "--json"]) == 2
    report = json.loads(capsys.readouterr().out)
    assert report["error"] and report["rows"] and report["spotlight"] is None
    state["lines"] = []
    assert cb.main([str(path), "--json"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["rows"] == [] and "not visual approval" in report["warnings"][0]


@pytest.mark.parametrize("args", [["--text", "x", "--y-range", "0", "100"],
                                   ["--crop", "0", "0", "720.5", "600"],
                                   ["--width", "nan"], ["--out", "report.json"]])
def test_cli_rejects_ambiguous_fractional_and_output_flags(fake_capture, args):
    path, state = fake_capture
    with pytest.raises(SystemExit) as exc:
        cb.main([str(path), *args])
    assert exc.value.code == 2 and state["workers"] == []


def test_cli_missing_runtime_returns_json_error(fake_capture, monkeypatch, capsys):
    path, state = fake_capture

    def fail():
        raise RuntimeError("Swift unavailable")

    monkeypatch.setattr(cb, "check_runtime", fail)
    assert cb.main([str(path), "--json"]) == 2
    report = json.loads(capsys.readouterr().out)
    assert "Swift unavailable" in report["error"]
    assert report["rows"] == [] and report["selected"] == [] and report["spotlight"] is None
    assert state["workers"] == []


needs_vision = pytest.mark.skipif(
    sys.platform != "darwin" or not shutil.which("swift")
    or not os.path.exists(os.environ.get("FISHCUT_FFMPEG", "")) or not os.path.exists(os.environ.get("FISHCUT_FFPROBE", "")),
    reason="requires macOS Vision, Swift, ffmpeg and ffprobe",
)


@needs_vision
def test_real_swift_ocr_of_tall_capture_retains_original_geometry_and_source(tmp_path):
    pytest.importorskip("PIL")
    from PIL import Image, ImageDraw, ImageFont

    path = tmp_path / "capture.png"
    page = Image.new("RGB", (1080, 4800), "white")
    draw = ImageDraw.Draw(page)
    font = ImageFont.load_default(size=48)
    draw.text((80, 600), "Capture geometry", font=font, fill="black")
    draw.text((80, 3300), "Original pixels", font=font, fill="black")
    page.save(path)
    before = path.read_bytes(), path.stat().st_mtime_ns
    report = cb.capture_report(path, text="original pixels")
    assert report["error"] is None
    assert report["source"]["width"] == 1080 and report["source"]["height"] == 4800
    assert len(report["selected"]) == 1
    row = next(row for row in report["rows"] if row["row"] == report["selected"][0])
    assert 75 <= row["box"][0] < 100 and 3290 <= row["box"][1] < row["box"][3] <= 3400
    assert len([row for row in report["rows"] if "capture geometry" in row["text"].casefold()]) == 1
    assert report["crop"][1] > 2900 and report["spotlight"]["box"][1] < 697
    assert (path.read_bytes(), path.stat().st_mtime_ns) == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["capture.png"]


PRETENDARD = SCRIPTS.parents[1] / "packages" / "core" / "library" / "fonts" / "Pretendard-Regular.otf"


# 2300: with ["en-US", "ko-KR"] and no language detection Vision read a page of Korean text as no lines (or one
# garbled line), so capture_boxes reported "rows": [] for a Korean article. A row count alone would not catch the
# garbled line, so this asserts on the Hangul text and where it was drawn.
@needs_vision
@pytest.mark.skipif(not PRETENDARD.is_file(), reason="needs the repo's Pretendard font to draw Korean text")
def test_real_swift_ocr_reads_korean_body_text_and_mixed_lines_in_place(tmp_path):
    pytest.importorskip("PIL")
    from PIL import Image, ImageDraw, ImageFont

    path = tmp_path / "capture.png"
    drawn = [(100, "한화투자증권은 LG에너지솔루션의 실적을 분석했다"),
             (250, "실제 손실액은 이보다 적을 것으로 예상된다"),
             (400, "문의: hello@example.com 으로 보내 주세요"),
             (550, "Capture geometry and original pixels")]
    page = Image.new("RGB", (1080, 900), "white")
    draw = ImageDraw.Draw(page)
    font = ImageFont.truetype(str(PRETENDARD), 48)
    for y, text in drawn:
        draw.text((60, y), text, font=font, fill="black")
    page.save(path)
    before = path.read_bytes(), path.stat().st_mtime_ns

    report = cb.capture_report(path)
    assert report["error"] is None and report["warnings"] == []
    assert len(report["rows"]) == len(drawn)
    for (y, _), row in zip(drawn, report["rows"]):
        assert 50 <= row["box"][0] < 80 and y - 5 <= row["box"][1] < row["box"][3] <= y + 85
    texts = [row["text"] for row in report["rows"]]
    assert "예상된다" in texts[1] and "hello@example.com" in texts[2] and "Capture geometry" in texts[3]
    assert "손실액" in texts[1] and "문의" in texts[2]

    selected = cb.capture_report(path, text="손실액")
    assert selected["error"] is None and selected["selected"] == [2]
    assert selected["selected_box"] == report["rows"][1]["box"]
    assert (path.read_bytes(), path.stat().st_mtime_ns) == before


# The worker's own language setting, checked without Vision so a machine that skips the test above still sees it.
def test_ocr_worker_puts_korean_first_and_detects_the_language():
    source = (SCRIPTS / "ocr_lines.swift").read_text(encoding="utf-8")
    assert '["ko-KR", "en-US"].filter' in source
    assert "automaticallyDetectsLanguage = true" in source


# 2300: the message said "the pinned FISHCUT_FFMPEG is not set is not there": a value that is not set and a file
# that is not there were mixed. check_runtime now names which one is wrong, then what to run.
@pytest.fixture
def darwin_with_swift(monkeypatch):
    monkeypatch.setattr(cb.sys, "platform", "darwin")
    monkeypatch.setattr(cb.shutil, "which", lambda name: "/usr/bin/swift")


def fake_program(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    path.chmod(0o755)
    return str(path)


ENV_SH = SCRIPTS.parents[1] / "scripts" / "ffmpeg" / "env.sh"


def runtime_error():
    with pytest.raises(RuntimeError) as failure:
        cb.check_runtime()
    return str(failure.value)


def test_unset_pinned_ffmpeg_says_it_is_not_set_and_what_to_run(monkeypatch, darwin_with_swift):
    monkeypatch.setattr(cb, "FFMPEG", "FISHCUT_FFMPEG is not set")
    monkeypatch.setattr(cb, "FFPROBE", "FISHCUT_FFPROBE is not set")
    message = runtime_error()
    assert message.startswith("FISHCUT_FFMPEG is not set; FISHCUT_FFPROBE is not set; run `")
    assert f". {ENV_SH}`" in message and "unset" not in message
    assert "is not there" not in message and "not set is" not in message and "\n" not in message


def test_missing_pinned_ffmpeg_path_names_the_path_not_an_unset_variable(monkeypatch, tmp_path, darwin_with_swift):
    missing = str(tmp_path / "nowhere" / "ffmpeg")
    monkeypatch.setattr(cb, "FFMPEG", missing)
    monkeypatch.setattr(cb, "FFPROBE", fake_program(tmp_path / "bin" / "ffprobe"))
    message = runtime_error()
    assert message.startswith(f"FISHCUT_FFMPEG is not the path of an executable file ({missing}); ")
    assert "is not set" not in message and "FISHCUT_FFPROBE" in message.split("; run ")[1]
    # Both variables are set but one is wrong: env.sh does nothing then, so they are unset first.
    assert f"`unset FISHCUT_FFMPEG FISHCUT_FFPROBE; . {ENV_SH}`" in message


def test_one_unset_and_one_missing_are_reported_separately(monkeypatch, tmp_path, darwin_with_swift):
    monkeypatch.setattr(cb, "FFMPEG", "FISHCUT_FFMPEG is not set")
    monkeypatch.setattr(cb, "FFPROBE", str(tmp_path / "ffprobe"))
    message = runtime_error()
    assert "FISHCUT_FFMPEG is not set; FISHCUT_FFPROBE is not the path of an executable file (" in message


def test_runtime_passes_with_two_executable_programs_and_swift(monkeypatch, tmp_path, darwin_with_swift):
    monkeypatch.setattr(cb, "FFMPEG", fake_program(tmp_path / "bin" / "ffmpeg"))
    monkeypatch.setattr(cb, "FFPROBE", fake_program(tmp_path / "bin" / "ffprobe"))
    cb.check_runtime()


@pytest.mark.skipif(sys.platform != "darwin", reason="other platforms stop at the macOS Vision check")
def test_cli_without_the_environment_stops_with_a_json_error_and_exit_2(tmp_path):
    env = {k: v for k, v in os.environ.items() if k not in ("FISHCUT_FFMPEG", "FISHCUT_FFPROBE")}
    done = subprocess.run([sys.executable, str(SCRIPTS / "capture_boxes.py"), str(tmp_path / "capture.png"), "--json"],
                          capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL, check=False, timeout=60)
    assert done.returncode == 2
    error = json.loads(done.stdout)["error"]
    assert "FISHCUT_FFMPEG is not set; FISHCUT_FFPROBE is not set" in error and f". {ENV_SH}" in error
    assert "is not there" not in error
