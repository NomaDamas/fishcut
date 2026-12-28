#!/usr/bin/env python3
"""Make the media of the capcut-render test set with Fishcut's own tools (goal capcut-render, row 6).

    python3 -I scripts/capcut-proof/testset/make-media.py --out-root <folder outside the repo> [--force] [--only NAME ...]
    python3 -I scripts/capcut-proof/testset/make-media.py --out-root <folder> --check   # writes nothing: names stale inputs
    # env alternative: FISHCUT_CAPCUT_TESTSET_DIR. Files go to <out-root>/media/ and <out-root>/media/manifest.json.

Nothing here is committed except this script and hf/*.html. The media is git-ignored work material (the folder is
outside the repository). What it uses: HyperFrames compositions rendered through `./fishcut hf` (motion graphics, text),
the toon3d three.js cuts of the repository's own example through `./fishcut 3d render`, and the pinned ffmpeg
(scripts/ffmpeg/env.sh) for tones, noise and still frames. No speech synthesis, no paid provider, no network call
except what the pinned HyperFrames and 3D tools already do. It never starts the daemon.

Every picture is a pure function of time (no random values), so a second run makes the same frames; an existing file is
kept unless --force. The list of files with duration, size and sha256 is written to media/manifest.json.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
HF_DIR = Path(__file__).resolve().parent / "hf"
GSAP_PYTHON = ROOT / "packages/core/providers/visual/hyperframes/python"
sys.path.insert(0, str(GSAP_PYTHON))
import gsap_pin  # noqa: E402

GSAP = gsap_pin.installed_file()
FONTS = ROOT / "packages/core/library/fonts"
CUTS_3D = ROOT / "packages/core/providers/visual/stage3d/toon3d/kit/examples/cuts.json"
FPS = 30

# name -> (layout, width, height, seconds, layout parameters)
HF_JOBS: dict[str, tuple[str, int, int, int, dict[str, int]]] = {
    "v-counter-portrait": ("counter", 1080, 1920, 12, {"BARH": 120, "SWEEPW": 14, "DISC": 150, "TICKH": 18}),
    "v-counter-landscape": ("counter", 1920, 1080, 10, {"BARH": 90, "SWEEPW": 14, "DISC": 110, "TICKH": 14}),
    "v-shapes-portrait": ("shapes", 1080, 1920, 10, {}),
    "v-titles-portrait": ("titles", 1080, 1920, 10, {}),
    "v-metronome-portrait": ("metronome", 1080, 1920, 20, {}),
    "v-chroma-portrait": ("chroma", 1080, 1920, 10, {}),
    "v-counter-portrait-60fps": ("counter", 1080, 1920, 6, {"BARH": 120, "SWEEPW": 14, "DISC": 150, "TICKH": 18}),
}
# Frame rate of an HF job when it is not FPS (ffmpeg-style rational; the counter's frame number follows it).
HF_FPS: dict[str, str] = {"v-counter-portrait-60fps": "60"}

# A clip as a phone held upright writes it (#1497): .mov, HEVC Main 8-bit, coded 1920x1080 with display rotation -90,
# 30000/1001 fps, AAC-LC 44.1 kHz stereo, BT.709. The picture is the counter rendered at 30000/1001 (so each frame still
# shows its own time), turned counter-clockwise; the rotation flag turns it upright again. Its sound is a 1 kHz click on
# every half second of the source. HEVC 10-bit is not made: the pinned x265 is 8-bit only and VideoToolbox Main10 gives
# other bytes on every run (#1509); the 10-bit HLG input is ProRes (HLG below).
PHONE = "v-phone-hevc-upright"
PHONE_FPS = "30000/1001"
PHONE_SECONDS = 6
# Every video this script encodes with ffmpeg converts to YUV with the BT.709 matrix explicitly and then writes all three
# tags (#1509). In the pinned ffmpeg the -color_* output options leave primaries and transfer untagged, and setparams
# alone on an RGB source (testsrc2) converts with BT.601 while it tags BT.709 (docs/capcut/test-set.md 결정한 것).
TO_BT709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"
TAG_BT709 = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"
BT709 = f"{TO_BT709},{TAG_BT709}"
# A variable frame rate clip (#1509): the 60 fps counter keeping the frames n with n mod 6 in {0, 1, 3}, so the gaps are
# 1/60, 2/60 and 3/60 s (30 fps on average) and every kept frame shows its own 60 fps frame number. Timescale 600.
VFR = "v-counter-vfr"
VFR_KEEP = "select='eq(mod(n\\,6)\\,0)+eq(mod(n\\,6)\\,1)+eq(mod(n\\,6)\\,3)'"
# A 10-bit HLG clip (#1509): the counter turned into BT.2020 HLG without zscale (the pinned build has none). BT.709 ->
# BT.2020 primaries in linear light, the BT.2100 HLG OETF per channel with SDR white at 75 % HLG (the BT.2408 reference
# white, scene light 0.26496), 4:2:2 10-bit, ProRes 422 HQ in .mov (prores_ks gives the same bytes on every run).
HLG = "v-counter-hlg-prores"
HLG_SECONDS = 3
_E = "(0.26496*val/maxval)"
_OETF = f"if(lte({_E}\\,1/12)\\,sqrt(3*{_E})\\,0.17883277*log(12*{_E}-0.28466892)+0.55991073)*maxval"
TO_HLG = ("colorspace=iall=bt709:primaries=bt2020:space=bt2020ncl:trc=linear:format=yuv444p12,"
          "scale=in_color_matrix=bt2020:in_range=tv,format=gbrp16le,"
          f"lutrgb=r={_OETF}:g={_OETF}:b={_OETF},"
          "scale=out_color_matrix=bt2020:out_range=tv,format=yuv422p10le")
TAG_HLG = "setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv"
# The tags each made video must carry (--check): BT.709 everywhere except the HLG clip.
VIDEO_COLOR = {f"{HLG}.mov": "bt2020/arib-std-b67/bt2020nc"}
# A mono sound (#1509): AAC-LC 48 kHz, one channel, in .m4a (the shape of a voice memo), a 1 kHz click every 0.5 s.
MONO = "a-click-mono-10s"
# libx265 gives the same bytes for the same input only on one thread
X265_ONE_THREAD = "pools=1:frame-threads=1:log-level=error"


# Every file this script makes (media/<name>); testset.json may use only these.
OUTPUTS = (
    [f"{n}.mp4" for n in HF_JOBS]
    + ["v-3d-yard-tug.mp4", "v-3d-office-button.mp4", "v-testsrc-portrait.mp4", "v-counter-portrait-av.mp4", "v-metronome-portrait-av.mp4"]
    + [f"{PHONE}.mov", f"{VFR}.mp4", f"{HLG}.mov"]
    + ["a-sine-440hz-10s.wav", "a-sweep-100-8000hz-10s.wav", "a-pink-noise-10s.wav", "a-click-120bpm-20s.wav", "a-stereo-l440-r880-10s.wav", "a-loudness-steps-15s.wav", "a-chords-bed-30s.wav"]
    + [f"{MONO}.m4a"]
    + ["p-counter-portrait.png", "p-counter-landscape.jpg", "p-counter-4x3.png", "p-shapes-portrait.jpg", "p-3d-yard-tug.png", "p-badge-alpha.png"]
)


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    r = subprocess.run(cmd, cwd=ROOT, text=True, capture_output=True, **kw)
    if r.returncode != 0:
        sys.exit(f"failed: {' '.join(map(str, cmd))}\n{r.stdout[-1500:]}\n{r.stderr[-1500:]}")
    return r


def pinned_ffmpeg() -> tuple[str, str]:
    out = run(["bash", "-c", '. scripts/ffmpeg/env.sh && printf "%s\\n%s" "$FISHCUT_FFMPEG" "$FISHCUT_FFPROBE"']).stdout.split("\n")
    if len(out) < 2 or not os.access(out[0], os.X_OK):
        sys.exit("the pinned ffmpeg is missing; run ./fishcut ffmpeg fetch")
    return out[0], out[1]


def sections(text: str) -> dict[str, str]:
    parts: dict[str, list[str]] = {}
    cur = ""
    for line in text.splitlines():
        tag = line.strip()
        if tag in ("<!-- CSS -->", "<!-- BODY -->", "<!-- JS -->"):
            cur = tag[5:-4].strip()
            parts[cur] = []
        elif cur:
            parts[cur].append(line)
    return {k: "\n".join(v) for k, v in parts.items()}


def fill(text: str, values: dict[str, object]) -> str:
    for k, v in values.items():
        text = text.replace("{{" + k + "}}", str(v))
    return text


def hf_project(build: Path, name: str, layout: str, w: int, h: int, dur: int, params: dict[str, int], fps: str = str(FPS)) -> Path:
    proj = build / "hf" / name
    if proj.exists():
        shutil.rmtree(proj)
    (proj / "assets/vendor").mkdir(parents=True)
    (proj / "assets/fonts").mkdir(parents=True)
    (proj / "assets/vendor/gsap.min.js").write_bytes(gsap_pin.read_verified_file(GSAP))
    for f in FONTS.glob("Pretendard-*.otf"):
        shutil.copy(f, proj / "assets/fonts" / f.name)
    sec = sections((HF_DIR / f"{layout}.html").read_text(encoding="utf-8"))
    values: dict[str, object] = {"W": w, "H": h, "DUR": dur, "NAME": name, "FPS": fps, **params}
    html = (HF_DIR / "_shell.html").read_text(encoding="utf-8")
    html = html.replace("{{CSS}}", sec.get("CSS", "")).replace("{{BODY}}", sec.get("BODY", "")).replace("{{JS}}", sec.get("JS", ""))
    (proj / "index.html").write_text(fill(html, values), encoding="utf-8")
    return proj


def render_hf(build: Path, out: Path, name: str, spec, fps: str = str(FPS)) -> None:
    layout, w, h, dur, params = spec
    proj = hf_project(build, name, layout, w, h, dur, params, fps)
    tmp = build / f"{name}.render.mp4"
    run(["./fishcut", "hf", "render", str(proj), "-o", str(tmp), "--fps", fps], timeout=900)
    tmp.replace(out)


def make_phone(ffmpeg: str, media: Path, build: Path) -> None:
    """The phone-shot clip (PHONE): counter at 30000/1001 -> turned, HEVC 8-bit, AAC 44.1 kHz -> rotation flag -90."""
    upright = build / f"{PHONE}.upright.mp4"
    render_hf(build, upright, f"{PHONE}-counter", ("counter", 1080, 1920, PHONE_SECONDS, HF_JOBS["v-counter-portrait"][4]), PHONE_FPS)
    e = "0.8*sin(2*PI*1000*t)*exp(-60*mod(t,0.5))"
    click = build / f"{PHONE}.click.wav"
    ff(ffmpeg, ["-f", "lavfi", "-i", f"aevalsrc='{e}|{e}':s=44100:d={PHONE_SECONDS + 0.1}", "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le"], click)
    coded = build / f"{PHONE}.coded.mov"
    ff(ffmpeg, ["-i", str(upright), "-i", str(click), "-map", "0:v", "-map", "1:a", "-vf", f"transpose=cclock,{BT709}",
                "-c:v", "libx265", "-x265-params", X265_ONE_THREAD, "-crf", "18", "-pix_fmt", "yuv420p", "-tag:v", "hvc1",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2", "-shortest"], coded)
    # the display matrix of a phone held upright; the stream is copied, not encoded again
    ff(ffmpeg, ["-display_rotation:v:0", "-90", "-i", str(coded), "-c", "copy", "-movflags", "+faststart"], media / f"{PHONE}.mov")


def make_testsrc(ffmpeg: str, media: Path, build: Path) -> None:
    """ffmpeg's testsrc2 chart (RGB): converted with the BT.709 matrix, three tags."""
    ff(ffmpeg, ["-f", "lavfi", "-i", f"testsrc2=size=1080x1920:rate={FPS}:duration=10", "-vf", BT709,
                "-c:v", "libx264", "-crf", "14", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], media / "v-testsrc-portrait.mp4")


def make_vfr(ffmpeg: str, media: Path, build: Path) -> None:
    """VFR from the 60 fps counter; the kept frames keep their own times (passthrough, timescale 600)."""
    ff(ffmpeg, ["-i", str(media / "v-counter-portrait-60fps.mp4"), "-an", "-vf", f"{VFR_KEEP},{BT709}", "-fps_mode", "passthrough",
                "-c:v", "libx264", "-crf", "14", "-pix_fmt", "yuv420p", "-video_track_timescale", "600", "-movflags", "+faststart"],
       media / f"{VFR}.mp4")


def make_hlg(ffmpeg: str, media: Path, build: Path) -> None:
    """HLG: the first HLG_SECONDS of the 30 fps counter turned into BT.2020 HLG, ProRes 422 HQ 10-bit."""
    ff(ffmpeg, ["-i", str(media / "v-counter-portrait.mp4"), "-t", str(HLG_SECONDS), "-an", "-vf", f"{TO_HLG},{TAG_HLG}",
                "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le", "-vendor", "apl0", "-movflags", "+faststart"],
       media / f"{HLG}.mov")


# Every video this script encodes with ffmpeg, in the order they are made, with the media file it needs first.
VIDEO_RECIPES = {
    "v-testsrc-portrait": (make_testsrc, None),
    PHONE: (make_phone, None),
    VFR: (make_vfr, "v-counter-portrait-60fps.mp4"),
    HLG: (make_hlg, "v-counter-portrait.mp4"),
}


def stale_inputs(ffprobe: str, media: Path) -> list[str]:
    """Reads only: every video file of OUTPUTS that is missing or does not carry the tags its recipe writes now."""
    problems = []
    for name in OUTPUTS:
        if not name.endswith((".mp4", ".mov")):
            continue
        if not (media / name).exists():
            problems.append(f"{name}: missing")
            continue
        s = json.loads(run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_primaries,color_transfer,color_space", "-of", "json", str(media / name)]).stdout)["streams"][0]
        got = "/".join(s.get(k, "unknown") for k in ("color_primaries", "color_transfer", "color_space"))
        want = VIDEO_COLOR.get(name, "bt709/bt709/bt709")
        if got != want:
            problems.append(f"{name}: tags {got}, the recipe writes {want}; make it again with --force --only {Path(name).stem}")
    return problems


def ff(ffmpeg: str, args: list[str], out: Path) -> None:
    tmp = out.with_name(out.stem + ".tmp" + out.suffix)
    run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *args, str(tmp)])
    tmp.replace(out)


WAV = ["-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le"]


def audio_jobs(ffmpeg: str, media: Path, build: Path):
    """name -> function making that file. Every signal is exact math, so its spectrum and level are known."""

    def sine():
        ff(ffmpeg, ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10", "-af", "volume=-20dB,aformat=channel_layouts=stereo", *WAV], media / "a-sine-440hz-10s.wav")

    def sweep():
        expr = "0.1*sin(2*PI*(100*t+(8000-100)/(2*10)*t*t))|0.1*sin(2*PI*(100*t+(8000-100)/(2*10)*t*t))"
        ff(ffmpeg, ["-f", "lavfi", "-i", f"aevalsrc='{expr}':s=48000:d=10", *WAV], media / "a-sweep-100-8000hz-10s.wav")

    def pink():
        ff(ffmpeg, ["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.2:seed=7:sample_rate=48000:duration=10", "-af", "aformat=channel_layouts=stereo", *WAV], media / "a-pink-noise-10s.wav")

    def click():
        e = "0.8*sin(2*PI*1000*t)*exp(-60*mod(t,0.5))"
        ff(ffmpeg, ["-f", "lavfi", "-i", f"aevalsrc='{e}|{e}':s=48000:d=20", *WAV], media / "a-click-120bpm-20s.wav")

    def lr():
        ff(ffmpeg, ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=10",
                    "-filter_complex", "[0:a]volume=-20dB[l];[1:a]volume=-20dB[r];[l][r]amerge=inputs=2", *WAV], media / "a-stereo-l440-r880-10s.wav")

    def steps():
        parts = []
        for i, db in enumerate((-36, -26, -16)):
            p = build / f"steps{i}.wav"
            ff(ffmpeg, ["-f", "lavfi", "-i", f"anoisesrc=color=pink:amplitude=0.5:seed={11 + i}:sample_rate=48000:duration=5", "-af", f"volume={db}dB,aformat=channel_layouts=stereo", *WAV], p)
            parts.append(p)
        ff(ffmpeg, [x for p in parts for x in ("-i", str(p))] + ["-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1", *WAV], media / "a-loudness-steps-15s.wav")

    def mono():
        e = "0.8*sin(2*PI*1000*t)*exp(-60*mod(t,0.5))"
        ff(ffmpeg, ["-f", "lavfi", "-i", f"aevalsrc='{e}':s=48000:d=10", "-ac", "1", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"], media / f"{MONO}.m4a")

    def music():
        chords = [(220.0, 277.18, 329.63), (196.0, 246.94, 293.66), (174.61, 220.0, 261.63), (196.0, 246.94, 392.0)]
        segs = []
        for i, c in enumerate(chords):
            p = build / f"chord{i}.wav"
            e = "+".join(f"0.07*sin(2*PI*{f}*t)" for f in c)
            e = f"({e})*(0.6+0.4*sin(2*PI*2*t))"
            ff(ffmpeg, ["-f", "lavfi", "-i", f"aevalsrc='{e}|{e}':s=48000:d=2", "-af", "afade=t=in:d=0.05,afade=t=out:st=1.95:d=0.05", *WAV], p)
            segs.append(p)
        loop8 = build / "music8.wav"
        ff(ffmpeg, [x for p in segs for x in ("-i", str(p))] + ["-filter_complex", "concat=n=4:v=0:a=1", *WAV], loop8)
        ff(ffmpeg, ["-stream_loop", "3", "-i", str(loop8), "-t", "30", *WAV], media / "a-chords-bed-30s.wav")

    return {"audio-sine": sine, "audio-sweep": sweep, "audio-pink": pink, "audio-click": click, "audio-lr": lr, "audio-steps": steps, "audio-music": music, "audio-mono": mono}


def mux(ffmpeg: str, video: Path, audio: Path, out: Path) -> None:
    ff(ffmpeg, ["-i", str(video), "-i", str(audio), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart"], out)


def probe(ffprobe: str, path: Path) -> dict:
    j = json.loads(run([ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)]).stdout)
    v = next((s for s in j["streams"] if s["codec_type"] == "video"), None)
    a = next((s for s in j["streams"] if s["codec_type"] == "audio"), None)
    info = {"file": path.name, "bytes": path.stat().st_size, "seconds": round(float(j["format"].get("duration", 0)), 3)}
    if v:
        num, den = v["avg_frame_rate"].split("/")
        info.update(width=v["width"], height=v["height"], fps=round(int(num) / int(den), 3) if int(den) else 0, video_codec=v["codec_name"], frames=int(v.get("nb_frames", 0) or 0))
        rotation = next((int(d["rotation"]) for d in v.get("side_data_list", []) if "rotation" in d), 0)
        info.update(color="/".join(v.get(k, "unknown") for k in ("color_primaries", "color_transfer", "color_space")), rotation=rotation)
    if a:
        info.update(audio_codec=a["codec_name"], sample_rate=int(a["sample_rate"]), channels=a["channels"])
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    info["sha256"] = h.hexdigest()
    return info


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out-root", default=os.environ.get("FISHCUT_CAPCUT_TESTSET_DIR"))
    ap.add_argument("--force", action="store_true", help="make files again even when they exist")
    ap.add_argument("--only", nargs="*", default=[], help="make only these file stems (e.g. v-counter-portrait)")
    ap.add_argument("--check", action="store_true", help="write nothing; name the video files that are missing or stale")
    a = ap.parse_args()
    if not a.out_root:
        ap.error("--out-root or FISHCUT_CAPCUT_TESTSET_DIR is required (a folder outside the repository)")
    out_root = Path(os.path.expanduser(a.out_root)).resolve()
    if ROOT in out_root.parents or out_root == ROOT:
        sys.exit("the out root is inside the repository; test media is never committed")
    media = out_root / "media"
    build = out_root / ".build"
    if a.check:
        problems = stale_inputs(pinned_ffmpeg()[1], media)
        print("\n".join(problems) if problems else f"every video in {media} is there with the tags its recipe writes")
        return 1 if problems else 0
    media.mkdir(parents=True, exist_ok=True)
    build.mkdir(parents=True, exist_ok=True)
    ffmpeg, ffprobe = pinned_ffmpeg()

    def wanted(stem: str) -> bool:
        return (not a.only or stem in a.only) and (a.force or not any(media.glob(stem + ".*")))

    made: list[str] = []
    # 1. HyperFrames pictures (motion graphics and text)
    for name, spec in HF_JOBS.items():
        if wanted(name):
            print(f"hf: {name}", flush=True)
            render_hf(build, media / f"{name}.mp4", name, spec, HF_FPS.get(name, str(FPS)))
            made.append(name)
    # 2. three.js 3D cuts (toon3d example of the repository)
    cuts = {"v-3d-yard-tug": "yard-tug", "v-3d-office-button": "office-button"}
    todo = {k: v for k, v in cuts.items() if wanted(k)}
    if todo:
        d3 = build / "3d"
        args = ["./fishcut", "3d", "render", str(CUTS_3D), "--out", str(d3)]
        for cut in todo.values():
            args += ["--only", cut]
        print("3d:", ", ".join(todo.values()), flush=True)
        run(args, timeout=1800)
        for stem, cut in todo.items():
            shutil.copy(d3 / f"{cut}.mp4", media / f"{stem}.mp4")
            made.append(stem)
    # 3. ffmpeg test pattern (color chart with moving parts) and audio
    if wanted("v-testsrc-portrait"):
        print("ffmpeg: v-testsrc-portrait", flush=True)
        make_testsrc(ffmpeg, media, build)
        made.append("v-testsrc-portrait")
    for stem, fn in audio_jobs(ffmpeg, media, build).items():
        target = {"audio-mono": MONO, "audio-sine": "a-sine-440hz-10s", "audio-sweep": "a-sweep-100-8000hz-10s", "audio-pink": "a-pink-noise-10s", "audio-click": "a-click-120bpm-20s", "audio-lr": "a-stereo-l440-r880-10s", "audio-steps": "a-loudness-steps-15s", "audio-music": "a-chords-bed-30s"}[stem]
        if wanted(target):
            print(f"ffmpeg: {target}", flush=True)
            fn()
            made.append(target)
    # 4. pictures with sound (video that carries its own audio track)
    for stem, v, au in (("v-counter-portrait-av", "v-counter-portrait", "a-sweep-100-8000hz-10s"), ("v-metronome-portrait-av", "v-metronome-portrait", "a-click-120bpm-20s")):
        if wanted(stem) and (media / f"{v}.mp4").exists() and (media / f"{au}.wav").exists():
            print(f"mux: {stem}", flush=True)
            if stem == "v-counter-portrait-av":  # 12 s picture, 10 s sound: loop the sound so it covers the picture
                ext = build / "sweep-12s.wav"
                ff(ffmpeg, ["-stream_loop", "1", "-i", str(media / f"{au}.wav"), "-t", "12", *WAV], ext)
                mux(ffmpeg, media / f"{v}.mp4", ext, media / f"{stem}.mp4")
            else:
                mux(ffmpeg, media / f"{v}.mp4", media / f"{au}.wav", media / f"{stem}.mp4")
            made.append(stem)
    # 4b. the phone-shot clip and the clips made from the counters (variable frame rate, 10-bit HLG)
    for stem, (fn, needs) in VIDEO_RECIPES.items():
        if stem != "v-testsrc-portrait" and wanted(stem) and (needs is None or (media / needs).exists()):
            print(f"ffmpeg: {stem}", flush=True)
            fn(ffmpeg, media, build)
            made.append(stem)
    # 5. still photos: frames grabbed from the renders above, and one image with transparency
    stills = [
        ("p-counter-portrait", "v-counter-portrait.mp4", 4.0, [], "png"),
        ("p-counter-landscape", "v-counter-landscape.mp4", 4.0, ["-q:v", "2"], "jpg"),
        ("p-counter-4x3", "v-counter-landscape.mp4", 6.0, ["-vf", "crop=1440:1080"], "png"),
        ("p-shapes-portrait", "v-shapes-portrait.mp4", 3.0, ["-q:v", "2"], "jpg"),
        ("p-3d-yard-tug", "v-3d-yard-tug.mp4", 1.5, [], "png"),
    ]
    for stem, src, at, extra, ext in stills:
        if wanted(stem) and (media / src).exists():
            print(f"still: {stem}", flush=True)
            ff(ffmpeg, ["-ss", str(at), "-i", str(media / src), "-frames:v", "1", *extra], media / f"{stem}.{ext}")
            made.append(stem)
    if wanted("p-badge-alpha"):
        print("still: p-badge-alpha", flush=True)
        ff(ffmpeg, ["-f", "lavfi", "-i", "color=c=0xff9500:s=500x500,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(hypot(X-250,Y-250),240),255,0)'", "-frames:v", "1"], media / "p-badge-alpha.png")
        made.append("p-badge-alpha")

    files = sorted(p for p in media.iterdir() if p.is_file() and p.suffix in (".mp4", ".mov", ".wav", ".m4a", ".png", ".jpg"))
    manifest = {"fps": FPS, "files": [probe(ffprobe, p) for p in files]}
    (media / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    print(f"made {len(made)}, {len(files)} files in {media}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
