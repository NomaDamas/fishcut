"""The ManimGL scene path: the page coordinates and clock, the prerender stamp, command and page sync, and (when uv
is installed) one tiny scene rendered twice to the same frames with each cue on its frame."""

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import clock  # noqa: E402
import prerender  # noqa: E402

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"

TINY_SCENE = '''
from kit import *


class Main(CueScene):
    def construct(self):
        dot = Dot(px(540, 960), radius=length(200), fill_color=WHITE)
        self.play_at(self.cue("a", "go"), FadeIn(dot), run_time=0.1)
        self.finish()
'''


def make_project(root: Path, duration: float = 0.5, go: float = 0.2) -> Path:
    (root / "build").mkdir(parents=True)
    (root / "manim").mkdir()
    (root / "hf").mkdir()
    (root / "manim" / "scene.py").write_text(TINY_SCENE, encoding="utf-8")
    tl = {"bpm": 120, "beat": 0.5, "fps": 30, "duration": duration, "scenes": [{"id": "a", "start": 0, "end": duration}]}
    (root / "build" / "timeline.json").write_text(json.dumps(tl), encoding="utf-8")
    (root / "build" / "cues.json").write_text(json.dumps({"a": {"go": go}}), encoding="utf-8")
    (root / "hf" / "index.html").write_text('<video id="vmanim-main" class="clip" src="assets/manim/main.mp4" '
                                            'data-start="0" data-duration="1" muted></video>\n', encoding="utf-8")
    return root


def test_page_pixels_become_scene_points():
    # 1080x1920 px on an 8-unit-tall frame: 240 px per unit, the page centre is the origin, y points up
    assert clock.px(540, 960) == (0.0, 0.0, 0.0)
    assert clock.px(0, 0) == (-2.25, 4.0, 0.0)
    assert clock.px(1080, 1920) == (2.25, -4.0, 0.0)
    assert clock.length(240) == 1.0
    # a 100 px CSS font has 72 px digits; ManimGL's Text("0") is one unit (240 px) tall at font size 144
    assert clock.font_size(100) == pytest.approx(144 * 72 / 240)


def test_timeline_reads_the_project_clock(tmp_path):
    tl = clock.Timeline(make_project(tmp_path, duration=2.0))
    assert tl.frames == 60
    assert tl.frame(0) == 0 and tl.frame(1.0) == 30 and tl.frame(0.2) == 6
    assert tl.start("a") == 0 and tl.start("missing") == 2.0
    assert tl.cue("a", "go") == 0.2
    with pytest.raises(KeyError, match="cues of manim.render"):
        tl.cue("a", "nope")


@pytest.mark.parametrize(("fps", "duration", "frames"), [(30, 0.149999, 4), (30, 0.15, 5), (30, 0.150001, 5),
                                                        (30, 0.000001, 1), (25, 0.58, 15), (50, 0.29, 15), (100, 0.145, 15)])
def test_clock_uses_the_provider_frame_count_and_reads_older_clocks(tmp_path, fps, duration, frames):
    project = make_project(tmp_path, duration=duration)
    path = project / "build" / "timeline.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["fps"] = fps
    path.write_text(json.dumps(data), encoding="utf-8")
    legacy = clock.Timeline(project)
    assert legacy.frames == legacy.frame(legacy.duration) == frames
    data["frames"] = frames
    path.write_text(json.dumps(data), encoding="utf-8")
    current = clock.Timeline(project)
    assert current.frames == current.frame(current.duration) == frames



def test_digest_follows_the_scene_the_clock_and_the_pin(tmp_path):
    p = make_project(tmp_path)
    first = prerender.digest(p)
    assert prerender.digest(p) == first
    assert prerender.digest(p, "manimgl 0000000") != first
    (p / "build" / "cues.json").write_text(json.dumps({"a": {"go": 0.3}}), encoding="utf-8")
    second = prerender.digest(p)
    assert second != first
    # data files next to the scene count too
    (p / "manim" / "numbers.json").write_text("{}", encoding="utf-8")
    assert prerender.digest(p) != second


def test_manimgl_is_pinned_and_writes_without_a_window(tmp_path):
    cmd = prerender.manim_command(tmp_path, tmp_path / "w", 30)
    assert cmd[:3] == ["uv", "run", "-q"] and cmd[cmd.index("--python") + 1] == prerender.PYTHON
    assert cmd[cmd.index("--exclude-newer") + 1] == prerender.PIN
    assert any(prerender.MANIMGL_COMMIT in c for c in cmd)
    # -w writes the file; ManimGL opens a window only when it does not write
    assert "-w" in cmd and cmd[cmd.index("-r") + 1] == "1080x1920" and cmd[cmd.index("--fps") + 1] == "30"
    assert cmd[cmd.index("manimgl") + 2] == "Main"


def test_video_is_cut_or_held_to_the_timeline(tmp_path):
    cmd = prerender.encode_command(tmp_path / "raw.mp4", tmp_path / "main.mp4", 30, 1170)
    assert cmd[cmd.index("-frames:v") + 1] == "1170" and "tpad=stop_mode=clone:stop=1170" in cmd
    # HyperFrames seeks the clip on every frame; sparse keyframes freeze the picture
    assert cmd[cmd.index("-g") + 1] == "30" and cmd[cmd.index("-keyint_min") + 1] == "30"
    assert Path(prerender.__file__).resolve() in prerender.KIT


def test_video_tag_takes_the_timeline():
    html = '<div><video class="clip" id="vmanim-main" src="a.mp4" data-start="3" muted></video></div>'
    out, found = prerender.sync_video(html, 41.5)
    assert found and re.search(r'id="vmanim-main"[^>]*data-start="0"[^>]*data-duration="41.5">', out)
    assert prerender.sync_video("<div></div>", 1.0) == ("<div></div>", False)


@pytest.mark.skipif(not shutil.which("uv"), reason="uv is not installed (brew install uv)")
def test_tiny_scene_renders_twice_to_the_same_frames(tmp_path):
    p = make_project(tmp_path / "p")
    run = [sys.executable, str(SCRIPTS / "prerender.py"), "--project", str(p)]
    small = ["--resolution", "108x192"]
    first = subprocess.run([*run, *small, "--video-dir", str(tmp_path / "a")], capture_output=True, text=True, check=False)
    assert first.returncode == 0, first.stdout + first.stderr
    # The echoed command may contain a folder name of the checkout path; only cue diagnostics indicate lateness.
    assert not any(line.startswith("WARN: cue") for line in first.stdout.splitlines())
    again = subprocess.run([*run, *small, "--video-dir", str(tmp_path / "b")], capture_output=True, text=True, check=False)
    assert again.returncode == 0, again.stdout + again.stderr

    def gray(path):
        res = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                             capture_output=True, check=True)
        n = 108 * 192
        return [res.stdout[i : i + n] for i in range(0, len(res.stdout), n)]

    a, b = gray(tmp_path / "a" / "main.mp4"), gray(tmp_path / "b" / "main.mp4")
    assert len(a) == 15 and a == b
    # the dot fades in on the cue frame (0.2 s = frame 6), not before
    lit = [sum(f) for f in a]
    assert lit[5] < lit[6] and max(lit[:6]) - min(lit[:6]) < 108 * 192 * 2
    # the page size refuses a small render that would land where the page plays it
    bad = subprocess.run([*run, *small], capture_output=True, text=True, check=False)
    assert bad.returncode != 0 and "--video-dir" in bad.stderr
