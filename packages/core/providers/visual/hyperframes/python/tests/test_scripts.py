#!/usr/bin/env python3
"""scripts/의 순수 함수와 explainer 스타터 수치 단위 테스트. 네트워크, TTS, Whisper, HyperFrames 없이 돈다.

python3 tests/test_scripts.py   (numpy, soundfile, pillow가 없으면 uv로 한 번 다시 실행한다)
"""

import argparse
import contextlib
import html
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from unittest import mock

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

try:
    import numpy as np
    import soundfile as sf
    import PIL  # noqa: F401  list_card가 쓴다
except ModuleNotFoundError:
    uv = shutil.which("uv")
    if not uv or os.environ.get("FISHCUT_GENERATOR_TEST_REEXEC"):
        sys.exit(
            f"numpy, soundfile, pillow가 필요합니다: uv run --with-requirements scripts/tools/tests/requirements.txt python3 {__file__}"
        )
    os.environ["FISHCUT_GENERATOR_TEST_REEXEC"] = "1"
    args = (
        [uv, "run", "-q"]
        + ["--with-requirements", str(pathlib.Path(__file__).resolve().parents[7] / "scripts/tools/tests/requirements.txt")]
        + ["python3", __file__]
    )
    os.execv(uv, args)

SCRIPTS = pathlib.Path(__file__).resolve().parents[1]
COMPOSITIONS = pathlib.Path(__file__).resolve().parents[5] / "templates" / "compositions"
# The narrated compositions (the starters `composition.start` copies) share caption and cut code. Other frames may
# provide their own runtime, such as the music-only product stage.
STARTERS = sorted(p.parent for p in COMPOSITIONS.glob("*/index.html"))
CAPTION_STARTERS = [
    starter for starter in STARTERS
    if 'src/main.js' in (starter / "index.html").read_text()
]


def load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


bt = load("beat_timeline")
rc = load("resolve_cues")
mx = load("mix_audio")
newp = load("new_project")
REPO_ROOT_FOR_TESTS = pathlib.Path(__file__).resolve().parents[7]
GSAP_SOURCE = REPO_ROOT_FOR_TESTS / "node_modules/gsap/dist/gsap.min.js"
GSAP_FIXTURE = b"test-only gsap bytes"


def test_gsap_pin_accepts_matching_bytes_and_rejects_wrong_bytes_and_versions():
    pin = {"version": "3.15.0", "sha256": hashlib.sha256(GSAP_FIXTURE).hexdigest(), "url": "fixture"}
    assert newp.gsap_pin.verify_bytes(GSAP_FIXTURE, pin) == GSAP_FIXTURE
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        correct = newp.gsap_pin.installed_path(pin, root)
        correct.parent.mkdir(parents=True)
        correct.write_bytes(GSAP_FIXTURE)
        wrong_version = {**pin, "version": "3.14.2"}
        old = newp.gsap_pin.installed_path(wrong_version, root)
        old.parent.mkdir(parents=True)
        old.write_bytes(b"old version bytes")
        assert newp.gsap_pin.installed_path(pin, root) == correct
        try:
            newp.gsap_pin.read_verified_file(old, pin)
        except ValueError as exc:
            assert "expected GSAP 3.15.0" in str(exc)
        else:
            raise AssertionError("accepted a GSAP file from the wrong version path")
        with mock.patch.object(newp.urllib.request, "urlopen", side_effect=AssertionError("network fallback")):
            try:
                newp.fetch_gsap(str(old))
            except SystemExit as exc:
                assert "GSAP --gsap 파일 검증 실패" in str(exc)
            else:
                raise AssertionError("accepted an explicit GSAP path with the wrong bytes")
        with mock.patch.object(newp.gsap_pin, "installed_path", return_value=GSAP_SOURCE), mock.patch.object(
            newp.urllib.request, "urlopen", side_effect=AssertionError("unexpected network fallback")
        ):
            assert newp.fetch_gsap() == GSAP_SOURCE.read_bytes()
    try:
        newp.gsap_pin.verify_bytes(b"wrong bytes", pin)
    except ValueError as exc:
        assert "expected GSAP 3.15.0" in str(exc)
    else:
        raise AssertionError("accepted GSAP bytes with the wrong sha256")
    assert newp.GSAP_VERSION == json.loads((GSAP_SOURCE.parents[1] / "package.json").read_text())["version"]
    assert newp.gsap_pin.read_verified_file(GSAP_SOURCE) == GSAP_SOURCE.read_bytes()

    # Also check the local HyperFrames copy when that optional install is present.
    installed = newp.gsap_pin.installed_path()
    if installed.is_file():
        assert newp.gsap_pin.read_verified_file(installed) == GSAP_SOURCE.read_bytes()


def test_new_project_default_canvas_creates_a_runnable_composition():
    with tempfile.TemporaryDirectory() as tmp:
        dst = pathlib.Path(tmp) / "My Short"
        dst.mkdir()  # A caller may already be inside this empty folder.
        original = dst.stat()
        argv = ["new_project.py", str(dst), "--title", "A & <B> {{ID}}"]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(newp, "fetch_gsap", return_value=b"gsap"):
            newp.main()
        assert os.path.samestat(original, dst.stat())
        hf = dst / "hf"
        assert "<title>A &amp; &lt;B&gt; {{ID}}</title>" in (hf / "index.html").read_text()
        assert json.loads((hf / "meta.json").read_text())["id"] == "my-short"
        assert json.loads((hf / "package.json").read_text())["name"] == "my-short"
        assert (hf / "src/main.js").read_bytes() == (COMPOSITIONS / "canvas/src/main.js").read_bytes()
        assert (hf / "assets/vendor/gsap.min.js").read_bytes() == b"gsap"
        for name in newp.FONTS:
            assert (hf / "assets/fonts" / name).read_bytes() == (newp.FONT_DIR / name).read_bytes()
        assert {p.name for p in dst.iterdir()} == {"hf", "build", "out"}


# e5f4190ae: a standalone composition and the same composition inside a project
# starter must produce the same files under hf/. Only the wrapper supplies project notes.
def test_new_project_raw_and_wrapped_starters_produce_the_same_composition():
    examples = [
        ("Cut 12!", "cut-12", 'A & <B> "{{ID}}"'),
        ("한글", "short", "봄날의 장면\n두 번째"),
    ]
    templated = {"hf/index.html", "hf/meta.json", "hf/package.json", "hf/data/content.js",
                 "brief.md", "review.md", "SOURCES.md"}
    installed = {f"hf/assets/fonts/{name}" for name in newp.FONTS}
    installed.add("hf/assets/vendor/gsap.min.js")
    if (newp.FONT_DIR / "OFL.txt").is_file():
        installed.add("hf/assets/fonts/OFL.txt")
    starters = sorted(p for p in COMPOSITIONS.iterdir() if p.is_dir())
    assert starters
    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(newp, "fetch_gsap", return_value=b"local vendor fixture"):
        root = pathlib.Path(tmp)
        for starter in starters:
            wrapped = root / starter.name / "wrapped"
            if (starter / "hf/index.html").is_file():
                raw = starter / "hf"
                shutil.copytree(starter, wrapped)
            else:
                raw = starter
                shutil.copytree(raw, wrapped / "hf")
            (wrapped / "production-note.txt").write_text(starter.name)
            for folder_name, slug, title in examples:
                for existing in (False, True):
                    outputs = []
                    for layout, source in [("raw", raw), ("wrapped", wrapped)]:
                        dst = root / starter.name / str(existing) / layout / folder_name
                        if existing:
                            dst.mkdir(parents=True)
                        argv = ["new_project.py", str(dst), "--starter", str(source), "--title", title]
                        with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                            newp.main()
                        hf = dst / "hf"
                        page = (hf / "index.html").read_text()
                        assert f"<title>{html.escape(title)}</title>" in page
                        assert json.loads((hf / "meta.json").read_text())["id"] == slug
                        assert json.loads((hf / "package.json").read_text())["name"] == slug
                        if layout == "wrapped":
                            assert (dst / "production-note.txt").read_text() == starter.name
                        files = {f.relative_to(hf): f.read_bytes() for f in hf.rglob("*") if f.is_file()}
                        # list-card gains timing data at composition.build. Here every shipped file,
                        # including outer scripts and notes in a wrapped starter, must still be present.
                        for src in source.rglob("*"):
                            if not src.is_file():
                                continue
                            rel = src.relative_to(source)
                            target = (pathlib.Path("hf") / rel if layout == "raw" else rel).as_posix()
                            published = dst / target
                            assert published.is_file(), (starter.name, target)
                            if target in installed:
                                continue
                            before = src.read_bytes()
                            if target == "SOURCES.md":
                                before = before.replace(b"{{GSAP_VERSION}}", newp.GSAP_VERSION.encode())
                                before = before.replace(b"{{GSAP_SHA256}}", newp.GSAP_SHA256.encode())
                            if target in templated and (b"{{TITLE}}" in before or b"{{ID}}" in before):
                                continue
                            assert published.read_bytes() == before, (starter.name, target)
                        outputs.append(files)
                    assert outputs[0].keys() == outputs[1].keys(), (starter.name, folder_name, existing)
                    for path, raw_bytes in outputs[0].items():
                        assert raw_bytes == outputs[1][path], (starter.name, folder_name, existing, path)


def test_new_project_expands_product_input_with_json_escaping():
    """A frame's product input must use the requested title, including quotes."""
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        starter, fonts, dst = root / "starter", root / "fonts", root / "product-demo"
        fonts.mkdir()
        for name in (*newp.FONTS, "OFL.txt"):
            (fonts / name).write_text("fixture", encoding="utf-8")
        for rel in ("hf/index.html", "hf/meta.json", "hf/package.json", "brief.md", "review.md"):
            p = starter / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("{{TITLE}} {{ID}}", encoding="utf-8")
        sources = starter / "SOURCES.md"
        sources.parent.mkdir(parents=True, exist_ok=True)
        sources.write_text("GSAP {{GSAP_VERSION}} SHA-256 {{GSAP_SHA256}}\n", encoding="utf-8")
        (starter / "hf/meta.json").write_text('{"name":"{{TITLE}}","id":"{{ID}}"}', encoding="utf-8")
        content = starter / "hf/data/content.js"
        content.parent.mkdir()
        content.write_text('window.PRODUCT = {"name":"{{TITLE}}","id":"{{ID}}"};\n', encoding="utf-8")
        title = '문서 "찾기" \\ demo {{GSAP_VERSION}}\nsecond line'
        argv = ["new_project.py", str(dst), "--title", title, "--starter", str(starter), "--fonts", str(fonts)]
        changed_pin = {**newp.gsap_pin.PIN, "version": "4.2.0", "sha256": hashlib.sha256(b"fixture").hexdigest()}
        with mock.patch.object(sys, "argv", argv), mock.patch.object(newp, "fetch_gsap", return_value=b"fixture"), mock.patch.object(newp.gsap_pin, "PIN", changed_pin), contextlib.redirect_stdout(io.StringIO()):
            newp.main()
        product = json.loads((dst / "hf/data/content.js").read_text().removeprefix("window.PRODUCT = ").removesuffix(";\n"))
        assert product == {"name": title, "id": "product-demo"}
        assert json.loads((dst / "hf/meta.json").read_text()) == product
        assert (dst / "brief.md").read_text() == f"{title} product-demo"
        assert (dst / "SOURCES.md").read_text() == f"GSAP 4.2.0 SHA-256 {changed_pin['sha256']}\n"
        assert not (dst / "hf/hf").exists()
        assert (dst / "hf/assets/audio").is_dir()


def test_new_project_can_retry_after_an_incomplete_starter_copy():
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        starter, dst = root / "starter", root / "short"
        starter.mkdir()
        (starter / "index.html").write_text("<title>{{TITLE}}</title>")
        (starter / "scene.js").symlink_to("source.js")
        argv = ["new_project.py", str(dst), "--title", "Demo", "--starter", str(starter)]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(newp, "fetch_gsap", return_value=b"gsap"):
            try:
                newp.main()
            except shutil.Error:
                pass
            else:
                raise AssertionError("copying a dangling link should fail")
            assert not dst.exists()
            (starter / "source.js").write_text("// scene")
            newp.main()
            assert (dst / "hf/scene.js").read_text() == "// scene"


def test_new_project_preserves_a_replaced_file_on_publish_failure():
    with tempfile.TemporaryDirectory() as tmp:
        dst = pathlib.Path(tmp)
        project = dst / "staging/project"
        project.mkdir(parents=True)
        for name in ("a.txt", "b.txt"):
            (project / name).write_text(name)
        copy = shutil.copyfileobj

        def edit_then_fail(source, out):
            if pathlib.Path(source.name).name == "b.txt":
                replacement = dst / "replacement"
                replacement.write_text("user edit")
                replacement.replace(dst / "a.txt")
                raise OSError("copy failed")
            copy(source, out)

        with mock.patch.object(shutil, "copyfileobj", side_effect=edit_then_fail):
            try:
                newp.publish_in_empty_dir(project, dst)
            except OSError as error:
                assert str(error) == "copy failed"
            else:
                raise AssertionError("publish should fail")
        assert (dst / "a.txt").read_text() == "user edit"
        assert not (dst / "b.txt").exists()


def test_scenes_of_takes_measured_lines_and_grid_defaults_have_one_source():
    """v2의 list_card_compose.py는 잰 줄 시각을 scenes_of에 그대로 넣는다. 같은 기본값이다."""
    a = argparse.Namespace(**bt.GRID)
    placed = [
        {"id": "L1", "scene": "hook", "speech_start": 0.25, "speech_end": 3.51},
        {"id": "L2", "scene": "list", "speech_start": 4.0, "speech_end": 6.0},
        {"id": "L3", "scene": "cta", "speech_start": 23.0, "speech_end": 25.79},
    ]
    scenes, narration_end, duration = bt.scenes_of(placed, a)
    assert [(s["id"], s["start"], s["end"]) for s in scenes] == [
        ("hook", 0.0, 4.0),
        ("list", 4.0, 23.0),
        ("cta", 23.0, 26.0),
        ("end", 26.0, 27.5),
    ]
    assert narration_end == 25.79 and duration == 27.5


def test_list_card_compose_refuses_links_in_the_inputs():
    """v2 composition.build: assets/cards나 script/*.json 안의 링크는 프로젝트 밖 파일을 끌어오므로 복사 전에 거절한다."""
    cmp_ = load("list_card_compose")
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        outside = root / "outside"
        outside.mkdir()
        (outside / "secret.txt").write_text("secret", encoding="utf-8")
        proj = root / "project"
        (proj / "assets" / "cards").mkdir(parents=True)
        (proj / "script").mkdir()
        for n in ("lines.json", "list.json"):
            (proj / "script" / n).write_text("{}", encoding="utf-8")
        (proj / "assets" / "cards" / "01.png").write_bytes(b"png")
        cmp_.check_tree(proj / "assets" / "cards", proj)  # 통제: 일반 파일만 있으면 통과
        os.symlink(outside / "secret.txt", proj / "assets" / "cards" / "02.png")
        req = {"repo": str(REPO_ROOT_FOR_TESTS), "starter": "x", "project": str(proj), "out": str(root / "out"), "work": str(root / "work"), "lines": [], "title": "t"}
        (root / "req.json").write_text(json.dumps(req), encoding="utf-8")
        with mock.patch.object(sys, "argv", ["list_card_compose.py", "--request", str(root / "req.json")]):
            try:
                cmp_.main()
                raise AssertionError("링크가 있는데 멈추지 않았습니다")
            except SystemExit as err:
                assert "링크" in str(err), err
        assert not (root / "work").exists()


def resolver():
    tl = {
        "duration": 10.0,
        "scenes": [
            {"id": "a", "start": 0.0, "end": 4.0},
            {"id": "b", "start": 4.0, "end": 10.0},
        ],
    }
    cap = {
        "lines": [
            {
                "id": "L1",
                "groups": [
                    {
                        "words": [
                            {"text": "읽고,", "start": 1.0, "end": 1.4},
                            {"text": "넘게", "start": 1.5, "end": 1.8},
                            {"text": "넘게", "start": 2.5, "end": 2.9},
                        ]
                    }
                ],
            }
        ]
    }
    return rc.Resolver(tl, cap)


def test_cue_grammar():
    r = resolver()
    cues = rc.resolve_cues(
        {
            "g": {
                "x": "L1:읽고",
                "y": "L1:읽고|end + 0.1",
                "z": "L1:넘게#2|end",
                "c": "@b",
                "e": "@a.end - 0.5",
                "n": 1.25,
                "ref": "g.x + 2",
            },
            "_note": "무시",
        },
        r,
    )
    assert cues == {
        "g": {"x": 1.0, "y": 1.5, "z": 2.9, "c": 4.0, "e": 3.5, "n": 1.25, "ref": 3.0}
    }, cues


def test_cue_errors_steer():
    r = resolver()
    for bad, hint in (
        ("L1:없음", "이 줄의 unit"),
        ("@nope", "장면: a, b"),
        ("L2:읽고", "줄: L1"),
        ("L1:읽고 + x", "초 단위"),
    ):
        try:
            r.expr(bad)
        except rc.CueError as err:
            assert hint in str(err), (bad, str(err))
        else:
            raise AssertionError(f"{bad} should fail")


def test_sync_durations():
    html = (
        '<div id="root" data-composition-id="main" data-duration="1"><div data-duration="3"></div>'
        '<audio id="mix" src="a.wav" data-duration="1"></audio></div>'
    )
    out, n, added = rc.sync_durations(html, 40.5)
    assert n == 2 and added == []  # #stage가 없으면 속성을 더하지 않는다
    assert out.count('data-duration="40.5"') == 2 and 'data-duration="3"' in out
    assert "clip" not in out


STAGE_OLD = '<div id="stage">'
STAGE_CLIP = '<div id="stage" class="clip" data-start="0" data-duration="1" data-track-index="0">'
OTHERS = (
    '<div id="card" data-start="2" data-duration="3">',
    '<div id="stagehand" data-duration="4">',  # id가 stage로 시작할 뿐인 요소
    '<div data-id="stage" data-duration="5">',  # data-id는 id가 아니다
    '<div id="s-hook" class="scene" data-start="1" data-duration="2">',
)


def stage_page(stage):
    return (
        '<div id="root" data-composition-id="main" data-start="0" data-duration="1">'
        + stage
        + "".join(f"{t}</div>" for t in OTHERS)
        + '</div><audio id="mix" src="a.wav" data-start="0" data-duration="1"></audio></div>'
    )


def tag_of(html, ident):
    return re.search(rf'<[^<>]*(?<![\w-])id="{ident}"[^<>]*>', html).group(0)


def duration_of(html, ident):
    return re.search(r'data-duration="([^"]*)"', tag_of(html, ident)).group(1)


def test_sync_durations_stage_matches_root_and_mix():
    out, n, added = rc.sync_durations(stage_page(STAGE_CLIP), 36.5)
    assert n == 2 and added == []
    assert {duration_of(out, i) for i in ("root", "mix", "stage")} == {"36.5"}


def test_sync_durations_adds_stage_clip_to_old_project():
    out, n, added = rc.sync_durations(stage_page(STAGE_OLD), 36.5)
    assert n == 2
    assert tag_of(out, "stage") == (
        '<div id="stage" class="clip" data-start="0" data-duration="36.5" data-track-index="0">'
    )
    assert added == ["class", "data-start", "data-duration", "data-track-index"]
    # class가 이미 있으면 clip만 더하고 있는 속성은 그대로 둔다. Studio가 단 data-hf-id는 id로 읽지 않는다
    old = '<div data-hf-id="hf-1rt5" id="stage" class="frame" data-start="0">'
    out, _, added = rc.sync_durations(stage_page(old), 36.5)
    assert tag_of(out, "stage") == (
        '<div data-hf-id="hf-1rt5" id="stage" class="frame clip" data-start="0" data-duration="36.5" data-track-index="0">'
    )
    assert added == ["class", "data-duration", "data-track-index"]


def test_sync_durations_is_idempotent():
    once, _, _ = rc.sync_durations(stage_page(STAGE_OLD), 36.5)
    twice, n, added = rc.sync_durations(once, 36.5)
    assert twice == once and n == 2 and added == []


def test_sync_durations_composition_video_grows_shrinks_and_is_idempotent():
    full = (
        '<video data-hf-id="hf-video" id="vfullscreen" class="clip" src="assets/video/main.mp4" '
        'data-start="0" data-duration="1" data-duration-source="composition" data-track-index="1" muted playsinline>'
    )
    ordinary = (
        '<video id="short" class="clip" src="assets/video/short.mp4" data-start="3" data-duration="2" '
        'data-track-index="2" muted playsinline>'
    )
    other_source = '<video id="scene-video" data-duration-source="scene" data-start="4" data-duration="1.5">'
    missing_duration = '<video id="no-duration" data-duration-source="composition" data-start="0" muted>'
    not_video = '<div id="not-video" data-duration-source="composition" data-start="2" data-duration="3">'
    html = stage_page(STAGE_CLIP).replace(
        STAGE_CLIP,
        full + '</video>' + ordinary + '</video>' + other_source + '</video>'
        + missing_duration + '</video>' + not_video + '</div>' + STAGE_CLIP
    )
    previous_duration = "1"
    for duration in (36.5, 36.5, 7.25, 7.25, 42.0, 42.0):
        out, n, added = rc.sync_durations(html, duration)
        expected_duration = f"{duration:g}"
        assert n == 2 and added == []  # video and stage must not inflate the root + mix count
        assert {duration_of(out, i) for i in ("root", "mix", "stage", "vfullscreen", "no-duration")} == {expected_duration}
        assert tag_of(out, "vfullscreen") == full.replace('data-duration="1"', f'data-duration="{expected_duration}"')
        assert tag_of(out, "no-duration") == missing_duration[:-1] + f' data-duration="{expected_duration}">'
        assert tag_of(out, "short") == ordinary
        assert tag_of(out, "scene-video") == other_source
        assert tag_of(out, "not-video") == not_video
        for tag in OTHERS:
            assert tag in out, tag
        if previous_duration == expected_duration:
            assert out == html
        html, previous_duration = out, expected_duration


def test_sync_durations_leaves_other_timing():
    html = stage_page(STAGE_OLD)
    out, _, _ = rc.sync_durations(html, 36.5)
    for tag in OTHERS:
        assert tag in out, tag

    def without_synced(h):
        return re.sub(r'<[^<>]*(?<![\w-])id="(root|mix|stage)"[^<>]*>', "", h)

    assert without_synced(out) == without_synced(html)


def test_resolve_cues_main_reports_stage_clip():
    tl = {
        "duration": 5.0,
        "fps": 30,
        "beat": 0.5,
        "scenes": [{"id": "a", "start": 0.0, "end": 5.0}],
    }
    argv = sys.argv
    with tempfile.TemporaryDirectory() as tmp:
        proj = pathlib.Path(tmp)
        (proj / "build").mkdir()
        (proj / "hf").mkdir()
        (proj / "build" / "timeline.json").write_text(json.dumps(tl))
        (proj / "build" / "captions.json").write_text(json.dumps({"lines": []}))
        index = proj / "hf" / "index.html"
        index.write_text(stage_page(STAGE_OLD))
        outs, pages = [], []
        try:
            for _ in range(2):
                sys.argv = ["resolve_cues.py", "--project", tmp]
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc.main()
                outs.append(buf.getvalue())
                pages.append(index.read_text())
        finally:
            sys.argv = argv
    assert "#stage에 클립 속성을 더했습니다" in outs[0], outs[0]
    assert "#stage에 클립 속성" not in outs[1], outs[1]
    assert pages[0] == pages[1]
    assert {duration_of(pages[0], i) for i in ("root", "mix", "stage")} == {"5"}


def test_resolve_cues_main_writes_nothing_when_it_stops():
    """index.html에 <audio id="mix">가 없거나 영상 밖 큐가 있으면 아무 파일도 쓰지 않고 멈춘다.
    중간에 멈추면 build/와 hf/가 서로 다른 시각을 갖는다(#339)."""
    tl = {
        "duration": 5.0,
        "fps": 30,
        "beat": 0.5,
        "scenes": [{"id": "a", "start": 0.0, "end": 5.0}],
    }
    no_mix = re.sub(r'<audio id="mix"[^>]*></audio>', "", stage_page(STAGE_CLIP))
    argv = sys.argv
    for page, cues, why in (
        (no_mix, {}, '<audio id="mix">'),
        (stage_page(STAGE_CLIP), {"g": {"late": 9}}, "밖의 큐 1개"),
    ):
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp)
            for sub in ("build", "hf", "script"):
                (proj / sub).mkdir()
            (proj / "build" / "timeline.json").write_text(json.dumps(tl))
            (proj / "build" / "captions.json").write_text(json.dumps({"lines": []}))
            (proj / "script" / "cues.json").write_text(json.dumps(cues))
            (proj / "script" / "sfx.json").write_text(
                json.dumps({"sounds": {}, "events": []})
            )
            (proj / "hf" / "index.html").write_text(page)
            try:
                sys.argv = ["resolve_cues.py", "--project", tmp]
                with contextlib.redirect_stdout(io.StringIO()):
                    rc.main()
            except SystemExit as stop:
                assert why in str(stop.code), stop.code
            else:
                raise AssertionError(f"{why}: 멈추지 않았습니다")
            finally:
                sys.argv = argv
            for rel in ("build/cues.json", "build/sfx.json", "hf/data/timeline.js"):
                assert not (proj / rel).exists(), (why, rel)
            assert (proj / "hf" / "index.html").read_text() == page, why


def test_attack_and_peak():
    sr = mx.SR
    # 첫 샘플부터 최대인 소리: 타격은 0
    t = np.arange(int(0.03 * sr)) / sr
    click = np.sin(2 * np.pi * 2400 * t) * np.exp(-t / 0.004)
    assert mx.attack(click) == 0.0
    # 20ms 무음 뒤 5ms에 오르고 60ms 평평한 띵: 타격은 오르는 곳(20ms 안팎), 최댓값 위치(평평한 끝)가 아니다
    n0, rise, flat = int(0.02 * sr), int(0.005 * sr), int(0.06 * sr)
    env = np.concatenate(
        [
            np.zeros(n0),
            np.linspace(0, 1, rise),
            np.ones(flat),
            np.linspace(1, 0, int(0.2 * sr)),
        ]
    )
    ding = env * np.sin(2 * np.pi * 1000 * np.arange(len(env)) / sr)
    assert 0.019 <= mx.attack(ding) <= 0.026, mx.attack(ding)
    # 0.3초에 꼭대기인 휙
    whoosh = mx.synth_sound("whoosh", np.random.default_rng(0))
    assert abs(mx.peak(whoosh) - 0.3) < 0.02, mx.peak(whoosh)
    # 쿵은 바로 치고(경고가 그 프레임에 맞는다) 낮다(나레이션 대역 아래)
    thud = mx.synth_sound("thud", np.random.default_rng(0))
    assert mx.attack(thud) <= 0.01, mx.attack(thud)
    spec = np.abs(np.fft.rfft(thud))
    assert np.fft.rfftfreq(len(thud), 1 / mx.SR)[spec.argmax()] < 120


def run_deliver(tp, delivered, peak_db=-0.5):
    """Run mix_audio.deliver with the AAC measurement scripted. Returns (result, limiter ceilings, final bytes == src)."""
    ceilings = []
    readings = iter(delivered)

    def fake_limit(src, dst, limit_db):
        ceilings.append(round(limit_db, 2))
        shutil.copyfile(src, dst)
        pathlib.Path(dst).write_bytes(pathlib.Path(dst).read_bytes() + b"L")

    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        src, final = tmp / "mix-gain.wav", tmp / "mix.wav"
        x = np.zeros((mx.SR // 10, 2))
        x[100] = mx.db(peak_db)
        mx.write(src, x)
        with mock.patch.object(mx, "limit", fake_limit), mock.patch.object(
            mx, "delivery_true_peak", lambda *_: next(readings)
        ):
            res = mx.deliver(src, final, tp, tmp, 0.1)
        return res, ceilings, final.read_bytes() == src.read_bytes()


# 34c83a6e2: the limiter stops at the first passing delivered peak, reducing its ceiling at every prior attempt.
def test_deliver_adjusts_only_until_first_passing_aac_measurement():
    for step in range(mx.LIMIT_STEPS + 1):
        for peak in (-1.1, -1.5, -3.0):
            (limit, measured, adjustments), ceilings, _ = run_deliver(0.2, [-0.8] * step + [peak])
            assert (measured, adjustments) == (peak, step)
            assert len(ceilings) == step + 1 and round(limit, 2) == ceilings[-1]
            assert all(b < a for a, b in zip(ceilings, ceilings[1:]))


def test_mix_keeps_delivered_aac_under_hyperframes_true_peak_guard():
    # #547: HyperFrames turns the whole MP4 track down when its AAC tops -1 dBTP.
    # A mix that already passes keeps the old result: -1.6 dB limiter, or an untouched copy.
    assert run_deliver(0.1, [-1.5])[:2] == ((-1.6, -1.5, 0), [-1.6])
    assert run_deliver(-1.2, [-1.4]) == ((None, -1.4, 0), [], True)
    # e2e-fullscreen-en: -1.6 dB delivered +0.1 dBTP. Step the ceiling down to the first that passes.
    res, ceilings, _ = run_deliver(0.2, [0.1, -1.1])
    assert ceilings == [-1.6, -1.8] and res == (ceilings[-1], -1.1, 1), (res, ceilings)
    # -1.0 dBTP still steps once more: the stop line sits 0.1 dB under the guard.
    assert run_deliver(0.2, [0.1, -1.0, -1.3])[1] == [-1.6, -1.8, -2.0]
    # An unlimited mix starts from its own sample peak when that is under -1.6 dBFS.
    assert run_deliver(-1.2, [-0.5, -1.2], peak_db=-2.0)[1] == [-2.2]
    assert run_deliver(-1.2, [-0.5, -1.2], peak_db=-1.2)[1] == [-1.8]
    # The search stops at -3.2 dB and reports the overshoot; main() warns about it.
    res, ceilings, _ = run_deliver(0.2, [0.5] * 9)
    assert len(ceilings) == 9 and res[0] < -3.19 and res[1:] == (0.5, mx.LIMIT_STEPS), res


def _fx_project(tmp, voice_fx=None):
    """Three lines of 100 Hz + 1 kHz + 6 kHz tones on a 4.4 s timeline, with project.json voice_fx."""
    proj = pathlib.Path(tmp) / "p"
    (proj / "build").mkdir(parents=True)
    t = np.arange(int(4.4 * mx.SR)) / mx.SR
    tone = 0.2 * sum(np.sin(2 * np.pi * f * t) for f in (100, 1000, 6000))
    spans = [("l1", 0.2, 1.2), ("l2", 1.6, 2.6), ("l3", 3.0, 4.0)]
    voice = np.zeros_like(t)
    for _, a, b in spans:
        voice[int(a * mx.SR):int(b * mx.SR)] = tone[int(a * mx.SR):int(b * mx.SR)]
    sf.write(proj / "build" / "narration.wav", voice, mx.SR, subtype="PCM_24")
    tl = {"duration": 4.4, "beat": 0.5, "narration_end": 4.0, "scenes": [{"id": "a", "start": 0}],
          "lines": [{"id": i, "speech_start": a, "speech_end": b} for i, a, b in spans]}
    (proj / "build" / "timeline.json").write_text(json.dumps(tl))
    cfg = {"schema": "shorts-project/1"}
    if voice_fx is not None:
        cfg["voice_fx"] = voice_fx
    (proj / "project.json").write_text(json.dumps(cfg))
    return proj, voice


def _run_mix(proj):
    return subprocess.run([sys.executable, str(SCRIPTS / "mix_audio.py"), "--project", str(proj), "--music", "none"],
                          capture_output=True, text=True)


def test_mix_voice_fx_typo_stops_before_the_mix():
    with tempfile.TemporaryDirectory() as tmp:
        proj, _ = _fx_project(tmp, {"lines": {"l9": "radoi"}})
        run = _run_mix(proj)
        assert run.returncode != 0 and "Traceback" not in run.stderr, run.stderr
        assert "project.json voice_fx.lines.l9 'radoi' is not a voice effect (did you mean 'radio'?)" in run.stderr
        assert "project.json voice_fx.lines names line 'l9' that the script does not have" in run.stderr
        assert not (proj / "build" / "mix.wav").exists() and not (proj / "build" / "stems").exists()


def test_mix_voice_fx_on_one_line_band_limits_that_line_only():
    with tempfile.TemporaryDirectory() as tmp:
        proj, dry = _fx_project(tmp, {"lines": {"l2": "megaphone"}})
        narration = (proj / "build" / "narration.wav").read_bytes()
        run = _run_mix(proj)
        assert run.returncode == 0, run.stderr
        # the alignment input stays the dry narration
        assert (proj / "build" / "narration.wav").read_bytes() == narration
        voice = sf.read(proj / "build" / "stems" / "voice.wav")[0][:, 0]
        rep = json.loads((proj / "build" / "audio-report.json").read_text())
        assert rep["voice_fx"]["regions"] == [{"preset": "megaphone", "start": 1.4, "end": 2.8, "lines": ["l2"]}]
        assert set(rep["voice_fx"]["gain_db"]) == {"megaphone"}

        def bands(x, a, b):
            spec = np.abs(np.fft.rfft(x[int(a * mx.SR):int(b * mx.SR)]))
            f = np.fft.rfftfreq(int(b * mx.SR) - int(a * mx.SR), 1 / mx.SR)
            return [20 * np.log10(spec[np.argmin(np.abs(f - hz))] + 1e-12) for hz in (100, 1000, 6000)]

        # the dry lines keep their balance; the megaphone line loses 100 Hz and 6 kHz against 1 kHz
        for a, b in ((0.4, 1.0), (3.2, 3.8)):
            lo, mid, hi = bands(voice, a, b)
            assert abs(lo - mid) < 1 and abs(hi - mid) < 1, (lo, mid, hi)
        lo, mid, hi = bands(voice, 1.8, 2.4)
        assert mid - lo > 20 and mid - hi > 10, (lo, mid, hi)
        # dry lines are the narration times one gain: the voice LUFS step only
        d, v = dry[: int(1.3 * mx.SR)], voice[: int(1.3 * mx.SR)]
        k = np.dot(v, d) / np.dot(d, d)
        assert np.max(np.abs(v - k * d)) < 1e-6  # 24-bit stem rounding only
        # ducking still follows speech: the envelope is on in every line and off in the pauses
        env = mx.speech_env(voice, len(voice))
        assert all(env[int(t * mx.SR)] > 0.9 for t in (1.0, 2.4, 3.8))
        assert all(env[int(t * mx.SR)] < 0.6 for t in (0.1, 1.55, 2.95))


def _music_library(root, rows):
    """A packages/core/library/audio/index.jsonl under root with the given rows; a file exists for each row not marked absent."""
    audio = root / "packages" / "core" / "library" / "audio"
    audio.mkdir(parents=True)
    for row in rows:
        if not row.pop("absent", False):
            (root / "packages" / "core" / "library" / row["path"]).parent.mkdir(parents=True, exist_ok=True)
            (root / "packages" / "core" / "library" / row["path"]).write_bytes(b"x")
    (audio / "index.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))


def test_music_choice_takes_the_flag_then_project_json_then_synth():
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        _music_library(root, [{"id": "bgm_034", "path": "audio/bgm/034_Marimba_Office.mp3"}])
        proj = root / "p"
        proj.mkdir()
        with mock.patch.object(mx, "ROOT", root):
            assert mx.music_choice(proj, None) == ("synth", 0.0)  # no project.json
            (proj / "project.json").write_text(json.dumps({"schema": "shorts-project/1"}))
            assert mx.music_choice(proj, None) == ("synth", 0.0)
            (proj / "project.json").write_text(json.dumps({"music": {"bgm": "bgm_034", "start": 1.3}}))
            assert mx.music_choice(proj, None) == (str(root / "packages/core/library/audio/bgm/034_Marimba_Office.mp3"), 1.3)
            assert mx.music_choice(proj, "none") == ("none", 0.0)  # the flag wins and starts the song at 0
            (proj / "project.json").write_text(json.dumps({"music": {"bgm": "bgm_034"}}))
            assert mx.music_choice(proj, None)[1] == 0.0


def test_music_choice_finds_the_song_in_the_data_folder_audio_pack():
    # #2238: the shared pack's files are an addon of the data folder (packages/core/addons); the index stays in the checkout
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        _music_library(root, [{"id": "bgm_034", "path": "audio/bgm/034_Marimba_Office.mp3", "absent": True}])
        audio = root / "packages/core/library/audio"
        (audio / "pack.json").write_text(json.dumps({"tag": "assets-test-v1", "sha256": "a" * 64, "files": []}))
        addons_root = root / "addons"
        song = addons_root / "audio-pack" / f"assets-test-v1-{'a' * 12}" / "bgm/034_Marimba_Office.mp3"
        song.parent.mkdir(parents=True)
        song.write_bytes(b"x")
        proj = root / "p"
        proj.mkdir()
        (proj / "project.json").write_text(json.dumps({"music": {"bgm": "bgm_034", "start": 2}}))
        with mock.patch.object(mx, "ROOT", root), mock.patch.dict(os.environ, {"FISHCUT_ADDONS_DIR": str(addons_root)}):
            assert mx.music_choice(proj, None) == (str(song), 2.0)


def test_music_choice_names_the_install_command_of_its_program_folder():
    # #2278: a checkout installs the pack with ./fishcut, fishcut.app (a program folder with a build file) with fishcut
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        _music_library(root, [{"id": "bgm_035", "path": "audio/bgm/035_Gone.mp3", "absent": True}])
        proj = root / "p"
        proj.mkdir()
        (proj / "project.json").write_text(json.dumps({"music": {"bgm": "bgm_035"}}))
        for build, command in [(None, "./fishcut library install"), ({"git_sha": "abc", "bun": "1.3.0"}, "fishcut library install")]:
            if build:
                (root / "build.json").write_text(json.dumps(build))
            with mock.patch.object(mx, "ROOT", root), mock.patch.dict(os.environ, {"FISHCUT_ADDONS_DIR": str(root / "addons")}):
                try:
                    mx.music_choice(proj, None)
                except SystemExit as stop:
                    assert f" {command}로 받으세요" in f" {stop}", (build, stop)
                else:
                    raise AssertionError("a song without its file was accepted")


def test_music_choice_stops_on_a_song_it_cannot_use():
    cases = [({"bgm": "bgm_099"}, "index.jsonl에 없습니다"), ({"bgm": "bgm_035"}, "파일이 없습니다"),
             ({"bgm": "bgm_034", "start": -1}, "꼴이어야 합니다"), ("bgm_034", "꼴이어야 합니다")]
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        _music_library(root, [{"id": "bgm_034", "path": "audio/bgm/034_Marimba_Office.mp3"},
                              {"id": "bgm_035", "path": "audio/bgm/035_Gone.mp3", "absent": True}])
        proj = root / "p"
        proj.mkdir()
        with mock.patch.object(mx, "ROOT", root):
            for music, message in cases:
                (proj / "project.json").write_text(json.dumps({"music": music}))
                try:
                    mx.music_choice(proj, None)
                except SystemExit as stop:
                    assert message in str(stop), (music, stop)
                else:
                    raise AssertionError(f"{music} was accepted")


def test_a_stretched_bed_fills_its_span_with_its_peak_at_the_end_and_ducks_under_speech():
    # the what-if opening riser (#845): a 2 s swell fills 0..4 s, pitch kept, loudest at the cut, quieter while speaking
    sr = mx.SR
    t = np.arange(2 * sr) / sr
    swell = (t / 2) ** 3 * np.sin(2 * np.pi * 440 * t)
    speech = np.zeros(6 * sr)
    speech[int(0.5 * sr):int(2.5 * sr)] = 1.0
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        mx.write(tmp / "swell.wav", np.stack([swell, swell], 1))
        spec = {"sounds": {"riser": {"file": str(tmp / "swell.wav")}},
                "events": [{"sound": "riser", "mode": "bed", "from": 0.0, "to": 4.0, "stretch": True, "duck": 0.6,
                            "db": -6}]}
        bus, log = mx.sfx_bus(spec, 6 * sr, np.random.default_rng(0), tmp, speech)
        plain, _ = mx.sfx_bus({**spec, "events": [{**spec["events"][0], "duck": 0}]}, 6 * sr,
                              np.random.default_rng(0), tmp, speech)
    m = np.abs(bus[:, 0])
    assert np.argmax(m) / sr > 3.8 and not m[int(4.0 * sr):].any()  # fills 0..4 s, loudest at the end
    assert abs(20 * np.log10(m.max()) + 6) < 0.01
    assert log[0]["stretch"] == 2.0 and log[0]["duck"] == 0.6
    # pitch kept: 440 Hz zero crossings in the stretched sound
    seg = plain[int(3.0 * sr):int(3.5 * sr), 0]
    crossings = np.count_nonzero(np.diff(np.signbit(seg))) / 0.5 / 2
    assert abs(crossings - 440) < 10, crossings
    # while speaking (0.5..2.5 s) the ducked riser is lower than the plain one, after it they match in shape
    def level(x, a, b):
        return 20 * np.log10(np.sqrt(np.mean(x[int(a * sr):int(b * sr), 0] ** 2)) + 1e-12)
    ducked_gap = level(plain, 1.8, 2.4) - level(bus, 1.8, 2.4)
    after_gap = level(plain, 3.6, 3.9) - level(bus, 3.6, 3.9)
    assert ducked_gap > after_gap + 4, (ducked_gap, after_gap)


def _two_clicks(tmp):
    """0.1 s and 1.5 s clicks in a 2 s file, the second louder: which one a rule finds shows what it measured.
    attack only looks at the first 0.15 s of what plays."""
    sr = mx.SR
    x = np.zeros(2 * sr)
    x[int(0.1 * sr):int(0.11 * sr)] = 0.3
    x[int(1.5 * sr):int(1.51 * sr)] = 0.9
    path = pathlib.Path(tmp) / "clicks.wav"
    mx.write(path, np.stack([x, x], 1))
    return str(path)


def test_skip_measures_the_hit_on_the_sound_that_plays():
    with tempfile.TemporaryDirectory() as tmp:
        f = _two_clicks(tmp)
        got = mx.prepare_sounds({"plain": {"file": f, "hit": "attack"}, "late": {"file": f, "hit": "attack", "skip": 1.4},
                                 "top": {"file": f, "hit": "peak", "skip": 1.0},
                                 "near": {"file": f, "hit": "attack", "skip": 0.05}}, None, tmp)
    assert abs(got["plain"][1] - 0.1) < 0.01  # the first click comes first in the file
    assert abs(got["late"][1] - 0.1) < 0.01  # the second click: 1.5 s in the file, 0.1 s into what plays
    assert abs(got["top"][1] - 0.5) < 0.01  # 1.5 s in the file, 0.5 s into what plays
    assert abs(got["near"][1] - 0.05) < 0.01
    assert len(got["top"][0]) == mx.SR  # 2 s less the 1 s it skipped


def test_a_hit_in_seconds_stays_on_the_same_moment_of_the_file_whatever_the_skip():
    with tempfile.TemporaryDirectory() as tmp:
        f = _two_clicks(tmp)
        got = mx.prepare_sounds({"a": {"file": f, "hit": 1.5, "skip": 0.5}, "b": {"file": f, "hit": 1.5}}, None, tmp)
        assert got["a"][1] == 1.0 and got["b"][1] == 1.5 and got["a"][2] == "manual"
        for bad, why in (({"file": f, "hit": 0.2, "skip": 0.5}, "skip"), ({"file": f, "skip": 2.0}, "skip"),
                         ({"file": f, "skip": -1}, "skip"), ({"file": f, "skip": True}, "skip")):
            with mock.patch.object(sys, "stderr", io.StringIO()), contextlib.suppress(SystemExit):
                try:
                    mx.prepare_sounds({"x": bad}, None, tmp)
                except SystemExit as e:
                    assert why in str(e), e
                    raise
                raise AssertionError(f"{bad} was accepted")


def test_skip_fades_in_so_a_cut_inside_the_wave_does_not_click_and_keep_counts_after_it():
    sr = mx.SR
    tone = 0.5 * np.ones(2 * sr)
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / "tone.wav"
        mx.write(path, np.stack([tone, tone], 1))
        got = mx.prepare_sounds({"x": {"file": str(path), "skip": 0.5, "keep": 0.2, "hit": 0.6}}, None, tmp)
    x = got["x"][0]
    assert len(x) == int(0.2 * sr) and x[0, 0] == 0 and abs(x[int(mx.SKIP_FADE * sr) + 1, 0] - 0.5) < 1e-3


def test_a_placed_sound_with_a_skip_lands_its_hit_on_the_cue_and_reports_the_skip():
    sr = mx.SR
    with tempfile.TemporaryDirectory() as tmp:
        spec = {"sounds": {"c": {"file": _two_clicks(tmp), "skip": 1.4}},
                "events": [{"sound": "c", "at": 1.0, "db": -6}]}
        bus, log = mx.sfx_bus(spec, 3 * sr, np.random.default_rng(0), tmp)
    assert abs(np.argmax(np.abs(bus[:, 0])) / sr - 1.0) < 0.02
    assert abs(20 * np.log10(np.abs(bus).max()) + 6) < 0.01  # the level is measured on what plays
    assert log[0]["skip"] == 1.4 and abs(log[0]["start"] - 0.9) < 0.01


def test_no_skip_leaves_the_sound_and_the_report_as_they_were():
    sr = mx.SR
    with tempfile.TemporaryDirectory() as tmp:
        f = _two_clicks(tmp)
        spec = {"sounds": {"c": {"file": f}}, "events": [{"sound": "c", "at": 1.0, "db": -6}]}
        bus, log = mx.sfx_bus(spec, 3 * sr, np.random.default_rng(0), tmp)
        zero, _ = mx.sfx_bus({**spec, "sounds": {"c": {"file": f, "skip": 0}}}, 3 * sr, np.random.default_rng(0), tmp)
        raw = mx.load_file(f, tmp)
    assert "skip" not in log[0]
    assert np.array_equal(bus, zero)
    hit = mx.attack(raw)
    start = int(round((1.0 - hit) * sr))
    expected = np.zeros((3 * sr, 2))
    expected[start:start + len(raw)] = mx.peak_norm(raw, -6)
    assert np.array_equal(bus, expected)


def test_a_bed_offset_counts_after_the_skip():
    sr = mx.SR
    ramp = np.linspace(0, 1, 4 * sr)
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / "ramp.wav"
        mx.write(path, np.stack([ramp, ramp], 1))
        ev = {"sound": "r", "mode": "bed", "from": 0.0, "to": 1.0, "db": 0}
        both, _ = mx.sfx_bus({"sounds": {"r": {"file": str(path), "skip": 1.0}}, "events": [{**ev, "offset": 0.5}]},
                             2 * sr, np.random.default_rng(0), tmp)
        offset, _ = mx.sfx_bus({"sounds": {"r": {"file": str(path)}}, "events": [{**ev, "offset": 1.5}]},
                               2 * sr, np.random.default_rng(0), tmp)
    # the same part of the file: a whole second past the 10 ms fade, the two agree
    a, b = both[int(0.2 * sr):int(0.8 * sr), 0], offset[int(0.2 * sr):int(0.8 * sr), 0]
    assert np.max(np.abs(a - b)) < 1e-3


def test_a_stretched_bed_with_a_skip_fills_the_span_with_what_is_left_and_still_peaks_at_the_end():
    # the what-if opening riser (#890): started late in the file, the top still lands on the first cut
    sr = mx.SR
    t = np.arange(2 * sr) / sr
    swell = (t / 2) ** 3 * np.sin(2 * np.pi * 440 * t)
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / "swell.wav"
        mx.write(path, np.stack([swell, swell], 1))
        ev = {"sound": "r", "mode": "bed", "from": 0.0, "to": 3.0, "stretch": True, "db": -6}
        whole, log0 = mx.sfx_bus({"sounds": {"r": {"file": str(path)}}, "events": [ev]}, 4 * sr,
                                 np.random.default_rng(0), tmp)
        late, log = mx.sfx_bus({"sounds": {"r": {"file": str(path), "skip": 0.5}}, "events": [ev]}, 4 * sr,
                               np.random.default_rng(0), tmp)
    assert log[0]["stretch"] == 2.0 and log0[0]["stretch"] == 1.5  # 1.5 s left fills 3 s
    assert log[0]["skip"] == 0.5 and "skip" not in log0[0]
    m = np.abs(late[:, 0])
    assert np.argmax(m) / sr > 2.8 and not m[int(3.0 * sr):].any()
    assert abs(20 * np.log10(m.max()) + 6) < 0.01

    def level(x):
        return 20 * np.log10(np.sqrt(np.mean(x[:sr, 0] ** 2)) + 1e-12)

    assert level(late) > level(whole) + 3  # the first second is louder: that is what the skip is for


def test_delivery_true_peak_runs_the_hyperframes_aac_chain():
    t = np.arange(mx.SR) / mx.SR
    tone = 0.5 * np.sin(2 * np.pi * 440 * t)
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        mx.write(tmp / "tone.wav", np.stack([tone, tone], 1))
        tp = mx.delivery_true_peak(tmp / "tone.wav", tmp, 1.0)
        probe = subprocess.run(
            [FFPROBE, "-v", "error", "-show_entries", "stream=codec_name,bit_rate",
             "-of", "csv=p=0", str(tmp / "delivery-2.m4a")],
            capture_output=True, text=True, check=True,
        ).stdout
    # A clean tone keeps its level through both AAC passes; the second pass is the trim re-encode.
    assert abs(tp - 20 * np.log10(0.5)) < 0.5, tp
    assert probe.startswith("aac"), probe


def test_typing_segments_distinct():
    sr = mx.SR
    x = np.zeros((sr * 6, 2))
    rng = np.random.default_rng(0)
    for k in range(0, 6 * 12):  # 초당 12타
        s = int(k / 12 * sr)
        x[s : s + 200] = rng.standard_normal((200, 2)) * 0.5
    offs = mx.typing_segments(x, 1.0, 3)
    assert len(offs) == 3
    assert all(abs(a - b) > 1.0 for i, a in enumerate(offs) for b in offs[i + 1 :]), (
        offs
    )


def test_starter_caption_emphasis_keeps_word_gap():
    """말하는 단어의 확대 폭이 단어 간격을 넘으면 긴 단어가 옆 단어와 붙는다."""
    import re

    assert CAPTION_STARTERS, COMPOSITIONS
    for starter in CAPTION_STARTERS:
        css = (starter / "src" / "style.css").read_text()
        js = (starter / "src" / "main.js").read_text()
        size = float(re.search(r"\.cap \.cg \{[^}]*font-size: ([\d.]+)px", css).group(1))
        margin = float(re.search(r"\.cap \.w \{[^}]*margin: 0 ([\d.]+)em", css).group(1))
        grow = float(re.search(r"const GROW_PX = ([\d.]+);", js).group(1))
        assert "grow * hi" in js
        # 이웃한 두 단어가 함께 켜지면 서로 쪽으로 grow/2씩 커진다
        assert grow < 2 * margin * size, (starter, grow, 2 * margin * size)


# e9521ff21: a product-stage citation must lead to the same document and a strictly increasing sequence of cues.
def test_product_stage_validates_generated_citation_sequences_before_rendering():
    program = """
      const vm = require('node:vm');
      const source = require('node:fs').readFileSync(process.argv[1], 'utf8');
      async function check(product) {
        const reached = new Error('reached font loading');
        const scope = {window: {PRODUCT: product}, document: {get fonts() { throw reached; }}};
        vm.runInNewContext(source, scope);
        try { await scope.window.PRODUCT_READY; }
        catch (error) { return error === reached ? 'valid' : error.message; }
        throw new Error('missing font boundary');
      }
      (async () => {
        for (let start = 0; start < 4; start++) for (const gap of [0.125, 1, 3]) {
          const id = 'source' + start, file = 'file' + start;
          const times = Array.from({length: 6}, (_, i) => start + i * gap);
          const [answer, cursorStart, click, open, highlight, end] = times;
          const product = { cuts: {answer, end}, interactive: {source: id, cursorStart, click, open, highlight},
            documents: [{file}], replay: {document: {source: id, file, rows: ['given'], highlights: ['given']},
              fields: [{evidence: [id]}], sources: [{id, file}]} };
          const valid = await check(product);
          if (valid !== 'valid') throw new Error(JSON.stringify({start, gap, valid}));
          for (const [index, field] of ['cursorStart','click','open','highlight'].entries()) {
            const bad = {...product, interactive: {...product.interactive, [field]: times[index]}};
            if (!(await check(bad)).includes('increasing')) throw new Error(JSON.stringify({start, gap, field}));
          }
          product.documents[0].file = 'other';
          if (!(await check(product)).includes('same file')) throw new Error('mismatched citation accepted');
        }
      })().catch(error => { console.error(error); process.exitCode = 1; });
    """
    subprocess.run(["node", "-e", program, str(COMPOSITIONS / "product-stage/src/product-stage.js")], check=True)


def test_starters_share_caption_and_cut_code():
    """main.js(자막, 장면 전환, 카메라)와 core.js(모션 헬퍼)는 화면 틀이 달라도 같은 파일이다.
    한 스타터만 고치면 틀마다 자막 동작이 갈린다."""
    for name in ("main.js", "core.js"):
        texts = {s.name: (s / "src" / name).read_text() for s in CAPTION_STARTERS}
        assert len(set(texts.values())) == 1, f"{name}가 스타터마다 다릅니다: {sorted(texts)}"


def write_lines(proj, lines):
    (proj / "script").mkdir(parents=True, exist_ok=True)
    (proj / "script" / "lines.json").write_text(json.dumps({"lines": lines}))


def refused(fn, *args):
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            fn(*args)
    except SystemExit:
        return True
    return False


def test_lines_marks_are_checked():
    """marks는 unit 번호(문자열)에 표시 이름(소문자)을 적는다."""
    ok = {
        "id": "L1",
        "scene": "a",
        "units": [["Type", "Type"], ["T,", "T,"], ["H", "H"], ["bigger.", "bigger."]],
        "breaks": [3],
        "marks": {"1": "key", "3": "warn"},
    }
    with tempfile.TemporaryDirectory() as tmp:
        proj = pathlib.Path(tmp)
        write_lines(proj, [ok])
        assert bt.load_lines(proj)[0]["marks"] == {"1": "key", "3": "warn"}
        for bad in ({"marks": {"4": "key"}}, {"marks": {"x": "key"}}, {"marks": {"1": "Key!"}}):
            write_lines(proj, [{**ok, **bad}])
            assert refused(bt.load_lines, proj), bad


def test_starter_caption_marks():
    """자막 단어의 표시(mark)는 m-<이름> 클래스가 되고 색은 틀의 CSS가 정한다."""
    assert CAPTION_STARTERS, COMPOSITIONS
    for starter in CAPTION_STARTERS:
        assert "`w m-${w.mark}`" in (starter / "src" / "main.js").read_text(), starter


def main():
    tests = [v for k, v in globals().items() if k.startswith("test_")]
    for fn in tests:
        fn()
        print("ok", fn.__name__)
    print(f"{len(tests)} passed")


RIG_DIR = SCRIPTS.parent / "rig"


RIG_SAFE_LINE = "const SAFE = null;"


def rig_with_safe_zone():
    """rig.js with RIG.SAFE set to the three platforms' common safe area, as a page that lays out text sets it."""
    x0, y0, x1, y1 = load("safe_area").common_rect()
    text = (RIG_DIR / "rig.js").read_text(encoding="utf-8")
    return text.replace(RIG_SAFE_LINE, f"const SAFE = {{ x0: {x0}, x1: {x1}, y0: {y0}, y1: {y1} }};")


def run_rig_node(body):
    """Runs body in node with rig.js (its safe area set) and rig-props.js, and returns its JSON output."""
    with tempfile.TemporaryDirectory() as tmp:
        (pathlib.Path(tmp) / "rig.js").write_text(rig_with_safe_zone(), encoding="utf-8")
        (pathlib.Path(tmp) / "rig-props.js").write_text((RIG_DIR / "rig-props.js").read_text(encoding="utf-8"),
                                                        encoding="utf-8")
        code = (
            f"const R = require({json.dumps(str(pathlib.Path(tmp) / 'rig.js'))});"
            f"const P = require({json.dumps(str(pathlib.Path(tmp) / 'rig-props.js'))});"
            "const widthCtx = { font: '', measureText: (s) => ({ width: [...s].length * 10 }) };"
            + body
        )
        out = subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_rig_holds_no_safe_zone_numbers_until_a_page_sets_them():
    source = (RIG_DIR / "rig.js").read_text(encoding="utf-8")
    assert source.count(RIG_SAFE_LINE) == 1
    left, top, right, bottom = load("safe_area").common_rect()
    got = run_rig_node("console.log(JSON.stringify(R.SAFE))")
    assert got == {"x0": left, "x1": right, "y0": top, "y1": bottom}
    props = (RIG_DIR / "rig-props.js").read_text(encoding="utf-8")
    assert "SAFE.x1 - SAFE.x0" in props and not re.search(r"SAFE\s*=\s*\{", props)


def test_rig_wrap_breaks_on_spaces_first():
    got = run_rig_node(
        "console.log(JSON.stringify(["
        "P.wrapKo(widthCtx, '내일 회의는 두 시로 당깁니다', 80),"
        "P.wrapKo(widthCtx, '가나다라마바사아자차', 40),"
        "P.wrapKo(widthCtx, '짧게 가나다라마바사아자차 끝', 60),"
        "P.wrapKo(widthCtx, '  공백   여러  개 ', 200),"
        "P.wrapKo({ font: '', measureText: () => ({ width: 99 }) }, '가', 10),"
        "]))"
    )
    assert got[0] == ["내일 회의는 두", "시로 당깁니다"]  # no word is split while it fits on a line
    assert got[1] == ["가나다라", "마바사아", "자차"]  # only a word wider than the line breaks between letters
    assert got[2] == ["짧게", "가나다라마바", "사아자차 끝"]
    assert got[3] == ["공백 여러 개"]
    assert got[4] == ["가"]  # a glyph wider than the line never leaves an empty line


def test_rig_fit_size_measures_pixels():
    got = run_rig_node(
        "console.log(JSON.stringify(["
        "P.fitSize(widthCtx, '가나다', 100, 40), P.fitSize(widthCtx, '가나다', 15, 40)]))"
    )
    assert got == [40, 20]


def test_rig_draws_the_same_calls_for_the_same_t():
    """A recording context: the same t makes the same drawing calls, in any seek order, with finite numbers."""
    got = run_rig_node(
        """
        function recorder() {
            const log = [];
            const ctx = new Proxy({}, {
                get(target, key) {
                    if (key === 'measureText') return (s) => ({ width: [...s].length * 10 });
                    if (key === 'createLinearGradient') return () => ({ addColorStop() {} });
                    if (key in target) return target[key];
                    return (...args) => { log.push([key, ...args.map((a) => typeof a === 'function' ? 'fn' : a)]); };
                },
                set(target, key, value) { target[key] = value; log.push([key, value]); return true; },
            });
            return { ctx, log };
        }
        const faces = ['normal', 'wide', 'happy', 'squint', 'spiral', 'x', 'smug', 'half'];
        const mouths = ['smile', 'flat', 'frown', 'smirk', 'o', 'grin', 'teeth'];
        function frame(t) {
            const { ctx, log } = recorder();
            P.officeBG(ctx, t, { x: 540, y: 960, z: 1.02, r: 0.01 }, { clock: [3, 0] });
            faces.forEach((eyes, i) => R.drawStick(ctx, {
                ...P.WORKER, x: 100 * i, y: 1200, s: 700, t,
                face: { eyes, mouth: mouths[i % mouths.length], look: [0.5, 0.2] },
                legs: R.walkLegs(t), arms: { L: { ik: [-0.2, -0.7] }, R: R.POSE.handsUp.arms.R },
            }));
            P.drawSpeech(ctx, 540, 350, 800, null, 700, 500, '회의요? 아까 두 시에 끝났어요', 66);
            return log;
        }
        const a = frame(2.5);
        frame(9.1);
        const b = frame(2.5);
        const c = frame(9.1);
        const finite = a.every((row) => row.every((v) => typeof v !== 'number' || Number.isFinite(v)));
        console.log(JSON.stringify({
            same: JSON.stringify(a) === JSON.stringify(b),
            moves: JSON.stringify(a) !== JSON.stringify(c),
            finite, calls: a.length,
        }));
        """
    )
    assert got["same"] and got["moves"] and got["finite"] and got["calls"] > 100


def test_rig_survives_one_limb_and_an_empty_chat_line():
    got = run_rig_node(
        """
        const log = [];
        const ctx = new Proxy({}, {
            get(target, key) {
                if (key === 'measureText') return (s) => ({ width: [...s].length * 10 });
                if (key === 'createLinearGradient') return () => ({ addColorStop() {} });
                if (key in target) return target[key];
                return (...args) => { log.push(args); };
            },
            set(target, key, value) { target[key] = value; return true; },
        });
        const out = {};
        try {
            R.drawStick(ctx, { ...P.WORKER, x: 540, y: 1200, s: 700, arms: { L: [0.3, -0.1] }, legs: { R: [0.1, -0.05] } });
            out.limbs = 'ok';
        } catch (err) { out.limbs = String(err); }
        const bh = P.chatBubble(ctx, 1000, 300, '', { size: 48 });
        out.empty = log.every((args) => args.every((v) => typeof v !== 'number' || Number.isFinite(v)));
        out.height = bh;
        console.log(JSON.stringify(out));
        """
    )
    assert got["limbs"] == "ok", got
    assert got["empty"], "an empty chat line draws only finite numbers"
    assert isinstance(got["height"], (int, float)) and got["height"] > 0


def test_rig_sources_are_deterministic_and_neutral():
    sources = [RIG_DIR / "rig.js", RIG_DIR / "rig-props.js", RIG_DIR / "example" / "scenes.js"]
    for path in sources:
        text = path.read_text(encoding="utf-8")
        for banned in ("Math.random", "Date.now", "setTimeout", "setInterval", "requestAnimationFrame", "performance.now"):
            assert banned not in text, f"{path.name}: {banned}"
        for pirate in ("bandana", "sailor", "captain", "patch", "AutoRAG", "LOGO"):
            assert pirate.lower() not in text.lower(), f"{path.name}: {pirate}"
        subprocess.run(["node", "--check", str(path)], check=True, capture_output=True)
    license_text = (RIG_DIR / "LICENSE").read_text(encoding="utf-8")
    assert "MIT License" in license_text and "Permission is hereby granted" in license_text
    # Every font the rig asks for is one new_project.py copies into the project.
    assert re.search(r"FONT_WEIGHTS = \[400, 600, 800\]", (RIG_DIR / "rig.js").read_text(encoding="utf-8"))


# ---------------------------------------------------------------- list-card (#998)

lc = load("list_card")
LIST_STARTER = REPO_ROOT_FOR_TESTS / "packages" / "core" / "templates" / "compositions" / "list-card"


def _list_project(tmp, n=5, **spec_more):
    """원고 n+2줄(훅, 항목 n, CTA)과 list.json을 가진 최소 프로젝트."""
    proj = pathlib.Path(tmp) / "p"
    lines = [{"id": "L1", "scene": "hook", "units": [["Ten", "Ten"], ["tools", "tools"], ["Only", "Only"], ["mine.", "mine."]]}]
    for k in range(n):
        lines.append({"id": f"L{k + 2}", "scene": "list", "units": [[f"name{k + 1},", f"name {k + 1},"], ["does", "does"], ["things.", "things."]]})
    lines.append({"id": f"L{n + 2}", "scene": "cta", "units": [["Comment", "Comment"], ['"go"', "go"], ["and", "and"], ["go", "go"], ["again.", "again."]]})
    write_lines(proj, lines)
    spec = {
        "title": {"lines": ["Must-have for", "*Claude Code*"], "sub": "{n} free tools"},
        "items": [{"name": f"name{k + 1}", "line": f"L{k + 2}", "card": f"assets/cards/{k + 1}.mp4"} for k in range(n)],
        "hook": {"cuts": [{"card": "assets/cards/hook.mp4"}, {"at": "L1:tools", "item": 2, "offset": 0.5}, {"at": "L1:Only", "item": 1}]},
        "cta": {"lines": ['Comment *"go"*', "and go again."]},
    } | spec_more
    (proj / "script" / "list.json").write_text(json.dumps(spec))
    return proj


def _list_refused(proj, words):
    try:
        lc.load_spec(proj)
    except lc.ListCardError as err:
        assert words in str(err), (words, str(err))
        return
    raise AssertionError(f"accepted, wanted refusal with {words!r}")


# 4eb487f36: fitted source clips need square pixels to join a single timeline, even when the input is anamorphic.
def test_card_clips_normalize_pixel_aspect_across_source_sizes():
    if not (os.path.isfile(FFMPEG) and os.path.isfile(FFPROBE)):
        import unittest
        raise unittest.SkipTest("requires pinned FFmpeg")
    with tempfile.TemporaryDirectory() as directory:
        root = pathlib.Path(directory)
        source, out = root / "source.mkv", root / "card.mp4"
        for w, h in ((48, 32), (32, 48)):
            for sar in ("1:1", "4:3", "3:4"):
                subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=s={w}x{h}",
                                "-vf", f"setsar={sar.replace(':', '/')}", "-frames:v", "2", str(source)], check=True)
                lc.clip(source, 0, 0.2, out, 24, 36, 25, frames=2)
                stream = subprocess.check_output([FFPROBE, "-v", "error", "-show_entries",
                                                  "stream=width,height,sample_aspect_ratio,nb_frames", "-of", "json", str(out)])
                [info] = json.loads(stream)["streams"]
                assert (info["width"], info["height"], info["sample_aspect_ratio"], info["nb_frames"]) == (24, 36, "1:1", "2")


def test_list_card_spec_is_checked_before_any_file_is_written():
    with tempfile.TemporaryDirectory() as tmp:
        proj = _list_project(tmp)
        spec = lc.load_spec(proj)
        assert [it["line"] for it in spec["items"]] == ["L2", "L3", "L4", "L5", "L6"]
        assert spec["title"][1] == [{"t": "Claude Code", "a": True}]
        assert spec["sub"] == [{"t": "5", "n": True}, {"t": " free tools"}]
        assert spec["cta"]["line"] == "L7" and spec["cta"]["scene"] == "cta"
        assert [w["key"] for row in spec["cta"]["rows"] for w in row] == [False, True, False, False, False]
        assert len(spec["ending"]) == 6 and [e["item"] for e in spec["ending"]] == [1, 2, 3, 4, 5, 1]
        cases = [
            ({"items": spec_items(2)}, "3~10"),
            ({"items": spec_items(11)}, "3~10"),
            ({"title": {"lines": ["*open"]}}, "짝"),
            ({"title": {"lines": ["a", "b", "c"]}}, "title"),
            ({"items": [{"name": "a", "line": "L3", "card": "a.mp4"}, {"name": "b", "line": "L2", "card": "b.mp4"}, {"name": "c", "line": "L4", "card": "c.mp4"}]}, "원고 순서"),
            ({"items": [{"name": "a", "line": "L9", "card": "a.mp4"}] + spec_items(3)[1:]}, "원고에 없는 줄"),
            ({"items": [{"name": "a", "line": "L2", "card": "../a.mp4"}] + spec_items(3)[1:]}, "상대 경로"),
            ({"hook": {"cuts": [{"item": 1, "at": "L1:Ten"}]}}, "첫 컷"),
            ({"hook": {"cuts": [{"item": 1}, {"item": 2}]}}, "시각 식"),
            ({"hook": {"cuts": [{"item": 1, "card": "x.mp4"}]}}, "하나만"),
            ({"hook": {"cuts": [{"item": 9}]}}, "항목 번호"),
            ({"ending": [{"item": 1}]}, "6칸"),
            ({"ending": [{"item": 1, "top": 2}] * 6}, "top"),
            ({"reveal": "sometimes"}, "reveal"),
            ({"colour": "red"}, "모르는 키"),
        ]
        for more, words in cases:
            bad = _list_project(pathlib.Path(tmp) / words.replace("~", "-").replace(" ", "_"), **more)
            _list_refused(bad, words)


def spec_items(n):
    return [{"name": f"n{k + 2}", "line": f"L{k + 2}", "card": f"{k}.mp4"} for k in range(n)]


def test_list_card_cues_hang_on_spoken_words_and_resolve():
    with tempfile.TemporaryDirectory() as tmp:
        proj = _list_project(tmp)
        lines = json.loads((proj / "script" / "lines.json").read_text())["lines"]
        cues = lc.cue_spec(lc.load_spec(proj), lines)
        assert cues["rows"]["r1"] == "L2:name1, - 0.1" and cues["cards"]["c1"] == "L2:name1,"
        assert cues["hook"] == {"h1": 0, "h2": "L1:tools", "h3": "L1:Only"}
        assert cues["cta"]["cut"] == "@cta"
        # the CTA says "go" twice; the second screen word takes the second spoken one
        assert [cues["cta"][f"w{k}"] for k in range(1, 6)] == ["L7:Comment", 'L7:"go"', "L7:and", "L7:go#2", "L7:again."]
        # one second per unit, the same structure resolve_cues reads
        t, caps, scenes = 0.0, [], []
        for ln in lines:
            words = []
            for u in ln["units"]:
                words.append({"text": u[0], "start": t, "end": t + 0.8})
                t += 1.0
            caps.append({"id": ln["id"], "groups": [{"start": words[0]["start"], "end": words[-1]["end"], "words": words}]})
            if not scenes or scenes[-1]["id"] != ln["scene"]:
                scenes.append({"id": ln["scene"], "start": words[0]["start"], "end": None})
        for a, b in zip(scenes, scenes[1:]):
            a["end"] = b["start"]
        scenes[-1]["end"] = t + 2
        r = rc.Resolver({"scenes": scenes, "duration": t + 2}, {"lines": caps})
        out = rc.resolve_cues(cues, r)
        assert out["rows"]["r1"] == 3.9 and out["cards"]["c1"] == 4.0
        assert out["cta"]["w4"] == out["cta"]["w2"] + 2  # the second "go"
        plan = lc.plan_video(lc.load_spec(proj), out, t + 2)
        assert [h["frames"] for h in plan["hook"]] == [30, 30, 60]  # 0 -> tools(1s) -> Only(2s) -> first card(4s)
        assert [c["start"] for c in plan["cards"]] == [120, 210, 300, 390, 480]
        assert plan["cards"][-1]["frames"] == plan["end"] - 480 and plan["end"] == 570
        assert abs(plan["cards"][0]["seconds"] - (3 + 0.1 + 2 / 30)) < 1e-9


def test_list_card_reveal_name_uses_the_named_word():
    with tempfile.TemporaryDirectory() as tmp:
        proj = _list_project(tmp, reveal="name")
        spec = json.loads((proj / "script" / "list.json").read_text())
        spec["items"][0]["word"] = "does"
        (proj / "script" / "list.json").write_text(json.dumps(spec))
        lines = json.loads((proj / "script" / "lines.json").read_text())["lines"]
        rows = lc.cue_spec(lc.load_spec(proj), lines)["rows"]
        assert rows["r1"] == "L2:does - 0.1" and rows["r2"] == "L3:name2 - 0.1"
        spec["items"][1]["word"] = "nobody"
        (proj / "script" / "list.json").write_text(json.dumps(spec))
        try:
            lc.cue_spec(lc.load_spec(proj), lines)
        except lc.ListCardError as err:
            assert "nobody" in str(err)
        else:
            raise AssertionError("a word the line does not say was accepted")


def test_list_card_plan_refuses_cuts_out_of_order():
    with tempfile.TemporaryDirectory() as tmp:
        proj = _list_project(tmp, n=3)
        spec = lc.load_spec(proj)
        good = {"cards": {"c1": 4.0, "c2": 5.0, "c3": 6.0}, "hook": {"h1": 0, "h2": 1.0, "h3": 2.0}, "cta": {"cut": 7.0}}
        assert lc.plan_video(spec, good, 9.0)["end"] == 210
        for change, words in (
            ({"cards": {"c1": 4.0, "c2": 4.0, "c3": 6.0}}, "항목 2"),
            ({"hook": {"h1": 0, "h2": 2.5, "h3": 2.0}}, "훅 컷 3"),
            ({"hook": {"h1": 0, "h2": 1.0, "h3": 4.0}}, "첫 항목 카드"),
            ({"cta": {"cut": 6.0}}, "엔딩 편집점"),
            ({"cards": {"c1": 4.0}}, "prepare"),
        ):
            try:
                lc.plan_video(spec, good | change, 9.0)
            except lc.ListCardError as err:
                assert words in str(err), (words, str(err))
            else:
                raise AssertionError(words)


def test_list_card_prepare_keeps_other_cues_and_sounds():
    with tempfile.TemporaryDirectory() as tmp:
        proj = _list_project(tmp)
        (proj / "script" / "cues.json").write_text(json.dumps({"list": {"r1": "L2:x"}, "mine": {"a": 1.5}}))
        (proj / "script" / "sfx.json").write_text(json.dumps({
            "sounds": {"riser": {"file": "assets/audio/r.wav"}, "tick": {"synth": "tick", "gain": 2}},
            "events": [{"sound": "riser", "at": 0, "note": "mine"}, {"sound": "tick", "at": 1, "note": "list-card: old"}],
        }))
        with contextlib.redirect_stdout(io.StringIO()):
            lc.prepare(proj)
            first = {f: (proj / f).read_text() for f in ("script/cues.json", "script/sfx.json", "hf/data/list.js")}
            lc.prepare(proj)
        assert {f: (proj / f).read_text() for f in first} == first  # running again changes nothing
        cues = json.loads(first["script/cues.json"])
        assert list(cues) == ["rows", "cards", "hook", "cta", "mine"]  # the old "list" group is gone
        sfx = json.loads(first["script/sfx.json"])
        assert sfx["sounds"]["tick"] == {"synth": "tick", "gain": 2} and "riser" in sfx["sounds"] and "ding" in sfx["sounds"]
        notes = [e["note"] for e in sfx["events"]]
        assert notes.count("mine") == 1 and "list-card: old" not in notes
        assert sum(n.startswith("list-card: 훅 컷") for n in notes) == 2
        assert sum("와이프" in n for n in notes) == 5 and [e["sound"] for e in sfx["events"] if "와이프" in e["note"]][:2] == ["whoosh", "click"]
        ding = next(e for e in sfx["events"] if e["sound"] == "ding")
        assert ding["at"] == "cta.w2"
        data = json.loads(first["hf/data/list.js"].split("window.LIST = ", 1)[1].rstrip().rstrip(";"))
        assert data["layout"]["list_top"] == 590 + (840 - 5 * 80) // 2
        assert [i["id"] for i in data["items"]] == ["r1", "r2", "r3", "r4", "r5"]
        assert [[w["id"] for w in row] for row in data["cta"]] == [["w1", "w2"], ["w3", "w4", "w5"]]


def test_list_card_starter_data_matches_its_list_json():
    """The starter ships list.js, cues.json and sfx.json made by prepare; they must not drift from list.json."""
    with tempfile.TemporaryDirectory() as tmp:
        proj = pathlib.Path(tmp) / "s"
        shutil.copytree(LIST_STARTER, proj)
        names = ("script/cues.json", "script/sfx.json", "hf/data/list.js")
        before = {f: (proj / f).read_text() for f in names}
        with contextlib.redirect_stdout(io.StringIO()):
            lc.prepare(proj)
        assert {f: (proj / f).read_text() for f in names} == before
    assert lc.list_top(10) == 610  # the adopted reel's list top (KO r10)


def test_list_card_starter_page_reads_its_layout_and_bundles_its_fonts():
    html = (LIST_STARTER / "hf" / "index.html").read_text()
    for src in ("data/list.js", "data/timeline.js", "src/scenes.js", "src/main.js"):
        assert f'src="{src}"' in html
    assert 'src="assets/video/main.mp4"' in html and 'data-duration-source="composition"' in html
    fonts = re.findall(r'url\("assets/fonts/([^"]+)"\)', html)
    for name in fonts:
        if not name.startswith("Pretendard"):  # Pretendard comes from packages/core/library/fonts via new_project.py
            assert (LIST_STARTER / "hf" / "assets" / "fonts" / name).is_file(), name
    assert "local(" not in html  # no system fonts: the page renders the same on any machine
    for lic in ("LICENSE-SourceSerif4.md", "OFL-NanumMyeongjo.txt"):
        assert "SIL Open Font License" in (LIST_STARTER / "hf" / "assets" / "fonts" / lic).read_text()
    scenes = (LIST_STARTER / "hf" / "src" / "scenes.js").read_text()
    assert "window.CAPTION_GROW_MAX = 0.015" in scenes and "window.LIST" in scenes
    for scene in ("hook", "list", "cta", "end"):
        assert f'id="s-{scene}"' in html


@contextlib.contextmanager
def stick_workspace(sp):
    with tempfile.TemporaryDirectory() as tmp:
        logos = pathlib.Path(tmp) / "logos"
        fixture = REPO_ROOT_FOR_TESTS / "scripts/tools/tests/stick_logo_fixtures.py"
        subprocess.run([sys.executable, fixture, logos], check=True)
        with mock.patch.object(sp, "LOGO_DIR", logos), mock.patch.object(
            sp.new_project.gsap_pin, "installed_path", return_value=GSAP_SOURCE
        ):
            yield tmp


def test_stick_preset_assembles_every_topic_into_a_renderable_composition_folder():
    sp = load("stick_preset")
    assert sp.topics() == ["notice-en", "notice-ko", "office-en", "office-ko"]
    with stick_workspace(sp) as tmp:
        for topic in sp.topics():
            out = sp.assemble(topic, pathlib.Path(tmp) / topic)
            html = (out / "index.html").read_text(encoding="utf-8")
            meta = json.loads((sp.PRESET / "topics" / topic / "topic.json").read_text(encoding="utf-8"))
            end = sp.narration(sp.PRESET / "topics" / topic)["scenes"]["end"][1]
            assert "{{" not in html
            assert 'data-composition-id="main"' in html and f'data-duration="{end:g}"' in html
            assert f'<html lang="{meta["lang"]}">' in html
            assert f'<script src="{meta["env"]}"></script>' in html
            for key, file in meta["logos"].items():
                assert f'id="logo-{key}" src="logos/{file}"' in html and (out / "logos" / file).is_file()
            for src in re.findall(r'<script src="([^"]+)"', html):
                assert (out / src).is_file(), src
            for font in re.findall(r"url\(fonts/([^)]+)\)", html):
                assert (out / "fonts" / font).is_file(), font
            assert (out / "engine-LICENSE.txt").read_text(encoding="utf-8").startswith("MIT License")


# 83477c622: local room settings are independently optional. Exercise the assembled
# drawing code with the images declared by its own generated page.
def test_stick_preset_keeps_custom_backgrounds_and_topic_settings():
    class PageImages(HTMLParser):
        def __init__(self):
            super().__init__()
            self.sources = {}

        def handle_starttag(self, tag, attrs):
            if tag == "img":
                image = dict(attrs)
                if image.get("id") and image.get("src"):
                    self.sources[image["id"]] = image["src"]

    def draw_room(folder, kinds):
        images = PageImages()
        images.feed((folder / "index.html").read_text())
        images.close()
        harness = """
const noop = () => {};
const labels = [], drawn = [];
const document = { getElementById(id) {
  return sources[id] && {src: sources[id], complete: true, naturalWidth: 64, naturalHeight: 32};
}};
const ctx = new Proxy({drawImage(image) { drawn.push(image.src); }}, {
  get(target, key) { return target[key] ?? noop; }
});
const INK = '#000', backOut = x => x, clamp = x => x;
const rrect = noop, fillStroke = noop, circle = noop;
function text(ctx, value) { labels.push(value); }
drawCalendar(ctx, 0, 0);
for (const kind of kinds) appTile(ctx, 0, 0, 64, kind, 1);
console.log(JSON.stringify({labels, drawn}));
"""
        script = (folder / "room.js").read_text()
        values = f"const sources = {json.dumps(images.sources)}, kinds = {json.dumps(kinds)};"
        result = json.loads(subprocess.check_output(["node"], input="\n".join((script, values, harness)), text=True))
        for src in result["drawn"]:
            assert (folder / src).is_file(), src
        return result

    sp = load("stick_preset")
    with stick_workspace(sp) as tmp:
        root = pathlib.Path(tmp)
        preset = root / "preset"
        shutil.copytree(sp.PRESET, preset)
        topic = preset / "topics" / "notice-en"
        meta_file = topic / "topic.json"
        meta = json.loads(meta_file.read_text())
        shared = (preset / "backgrounds" / "room.js").read_bytes()
        local_file = topic / "room.js"
        with mock.patch.object(sp, "PRESET", preset), mock.patch.object(sp.new_project, "fetch_gsap", return_value=b"fixture"):
            for label in (None, "Quiz"):
                for extra in ({}, {"sheet": "microsoft-word"}, {"sheet": "nomadamas", "notes": "microsoft-word"}):
                    settings = []
                    if label is not None:
                        settings.append(f"const CALENDAR_LABEL = {json.dumps(label)};")
                    if extra:
                        settings.append(f"const DOCUMENT_LOGO = {json.dumps(extra)};")
                    if settings:
                        local_file.write_text("\n".join(settings))
                    else:
                        local_file.unlink(missing_ok=True)
                    out = sp.assemble("notice-en", root / "output")
                    prefix = local_file.read_bytes() + b"\n" if settings else b""
                    assert (out / "room.js").read_bytes() == prefix + shared
                    logos = {"kakao": "kakaotalk", "gmail": "gmail", **extra}
                    assert draw_room(out, list(logos)) == {
                        "labels": ["시험" if label is None else label, "D-1"],
                        "drawn": [f"logos/{meta['logos'][key]}" for key in logos.values()],
                    }
            local = b"// standalone topic room"
            local_file.write_bytes(local)
            del meta["shared_env"]
            meta_file.write_text(json.dumps(meta))
            sp.assemble("notice-en", root / "output")
            assert (out / "room.js").read_bytes() == local


def test_stick_preset_custom_topic_keeps_its_own_shots():
    sp = load("stick_preset")
    with stick_workspace(sp) as tmp:
        root = pathlib.Path(tmp)
        preset = root / "preset"
        shutil.copytree(sp.PRESET, preset)
        topic = preset / "topics" / "custom"
        shutil.copytree(preset / "topics" / "notice-en", topic)
        meta = json.loads((topic / "topic.json").read_text())
        del meta["shot_helpers"]
        (topic / "topic.json").write_text(json.dumps(meta))
        local = b'"use strict";\nconst SHOTS = [];'
        (topic / "shots.js").write_bytes(local)
        with mock.patch.object(sp, "PRESET", preset), mock.patch.object(sp.new_project, "fetch_gsap", return_value=b"fixture"):
            out = sp.assemble("custom", root / "output")
            shots = out / "shots.js"
            assert shots.read_bytes() == local
            meta["shot_helpers"] = ["scene.js"]
            (topic / "topic.json").write_text(json.dumps(meta))
            sp.assemble("custom", out)
            expected = local + b"\n" + (preset / "shot-helpers" / "scene.js").read_bytes()
            assert shots.read_bytes() == expected
            for invalid in ("scene.js", ["../scene.js"], ["absent.js"]):
                meta["shot_helpers"] = invalid
                (topic / "topic.json").write_text(json.dumps(meta))
                try:
                    sp.assemble("custom", out)
                except SystemExit:
                    pass
                else:
                    raise AssertionError(f"accepted invalid shot helpers: {invalid}")
                assert shots.read_bytes() == expected


def test_stick_preset_engine_is_one_copy_and_uses_verified_provider_gsap():
    sp = load("stick_preset")
    with stick_workspace(sp) as tmp:
        a = sp.assemble("notice-ko", pathlib.Path(tmp) / "a")
        b = sp.assemble("office-en", pathlib.Path(tmp) / "b")
        for name in sp.ENGINE_FILES:
            assert (a / name).read_bytes() == (b / name).read_bytes() == (sp.PRESET / "engine" / name).read_bytes()
        assert (a / "vendor" / "gsap.min.js").read_bytes() == GSAP_SOURCE.read_bytes()


def test_stick_preset_sizes_only_the_listed_svg_logos():
    sp = load("stick_preset")
    bare = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 40"><path d="M0 0"/></svg>'
    assert b'width="48" height="40" viewBox="0 0 48 40"' in sp.sized_logo("a.svg", bare)
    sized = b'<svg width="127" height="127" xmlns="http://www.w3.org/2000/svg"></svg>'
    assert sp.sized_logo("b.svg", sized) == sized
    with stick_workspace(sp) as tmp:
        word = pathlib.Path(tmp) / "n" / "logos" / "microsoft-word.svg"
        excel = pathlib.Path(tmp) / "o" / "logos" / "microsoft-excel.svg"
        sp.assemble("notice-en", word.parents[1])
        sp.assemble("office-ko", excel.parents[1])
        assert b' width="48" height="48" viewBox' in word.read_bytes()
        assert b" width=" not in re.search(rb"<svg\b[^>]*>", excel.read_bytes()).group(0)


def test_stick_preset_chars_draw_through_the_rig_and_rig_js_is_copied_unchanged():
    sp = load("stick_preset")
    chars = (sp.PRESET / "engine" / "chars.js").read_text(encoding="utf-8")
    assert "RIG.drawStick(" in chars
    for own in ("function limbPts", "function ik(", "function drawFace", "ctx.roundRect", "const POSE"):
        assert own not in chars, own  # no figure drawing of its own
    with stick_workspace(sp) as tmp:
        out = sp.assemble("notice-ko", pathlib.Path(tmp) / "c")
        assert (out / "rig.js").read_bytes() == (sp.RIG / "rig.js").read_bytes()
        html = (out / "index.html").read_text(encoding="utf-8")
        assert html.index('src="rig.js"') < html.index('src="chars.js"')


if __name__ == "__main__":
    sys.exit(main())
