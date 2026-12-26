#!/usr/bin/env python3
"""CapCut 시험 초안 빌더 (방법 a와 clone).

테스트 초안 `fishcut-test-<태그>`의 JSON을 직접 쓴다. 칸의 모양은 스냅샷 초안(읽기 전용)의 항목을
복사해 가져오고, 시간과 연결과 값만 새로 쓴다. 스냅샷과 생성한 입력 영상은 저장소 밖에 있다.

    python3 -I scripts/capcut-proof/testset/build-drafts.py --list
    python3 -I scripts/capcut-proof/testset/build-drafts.py --out-dir <폴더> [--media-dir <폴더>] [--only 태그 ...]
    python3 -I scripts/capcut-proof/testset/build-drafts.py --install [--only 태그 ...] [--replace]

--out-dir: 초안을 쓸 폴더. 기본값은 research/capcut-testset/drafts.
--media-dir: make-media.py가 만든 입력 영상 폴더(manifest.json이 있는 곳). 기본값은 research/capcut-testset/media.
--install: CapCut 초안 폴더에 `fishcut-test-<태그>`로 쓴다(그 이름만 쓴다. 기존 초안은 건드리지 않는다).
초안이 쓰는 미디어는 어느 폴더에 쓰든 초안 폴더의 Resources/fishcut-media/에 복사한다(CapCut은 샌드박스라 ~/Movies 밖
파일을 못 읽는다, #1294. --out-dir 초안도 그대로 가져오고 렌더할 수 있다).
"""

import argparse
import copy
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

HOME = Path.home()
HERE = Path(__file__).resolve().parent


def research_root():
    """The git-ignored research/ folder, which only the main checkout has: the rule of packages/core/research-root.ts."""
    own = HERE.parents[2] / "research"
    git = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                         cwd=HERE, capture_output=True, text=True)
    shared = Path(git.stdout.strip()).parent / "research"
    return shared if git.returncode == 0 and shared.exists() and not own.exists() else own


RESEARCH = research_root()
SNAPSHOT = RESEARCH / "capcut-snapshot/2026-11-17/drafts"
MEDIA = RESEARCH / "capcut-testset/media"
CAPCUT_DRAFTS = HOME / "Movies/CapCut/User Data/Projects/com.lveditor.draft"
PREFIX = "fishcut-test-"
SKELETON = "1015"
FPS = 30
# Where CapCut can read a draft's media: CapCut for Mac is sandboxed, so the media is copied into the draft's own folder
# and the draft names it with CapCut's placeholder form (#1294). The rule's data is the one file the TypeScript
# owner (packages/core/capcut/readable-media.ts) reads too.
READABLE = json.loads((HERE / "../../../packages/core/capcut/readable-media.json").read_text(encoding="utf-8"))
MEDIA_DIR = READABLE["media_dir"]


def draft_path(rel):
    """How CapCut writes a file inside a draft folder."""
    return f"##_draftpath_placeholder_{READABLE['placeholder_id']}_##/{rel}"


def new_id():
    return str(uuid.uuid4()).upper()


def us(sec, fps=FPS):
    """초를 fps 프레임(기본 30)에 맞춘 마이크로초로 바꾼다."""
    return round(round(sec * fps) * 1_000_000 / fps)


def jload(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


# ---------------------------------------------------------------- donors


class Donors:
    """스냅샷 초안에서 조각과 에셋 항목의 모양을 복사해 온다."""

    def __init__(self, root):
        self.root = Path(root)
        self.cache = {}

    def draft(self, name):
        if name not in self.cache:
            j = jload(self.root / name / "draft_info.json")
            idx = {}
            for ln, lst in j["materials"].items():
                if isinstance(lst, list):
                    for it in lst:
                        if isinstance(it, dict) and "id" in it:
                            idx[it["id"]] = (ln, it)
            self.cache[name] = (j, idx)
        return self.cache[name]

    def segment(self, draft, track_type, mat_list, mat_type, refs):
        """(조각, 에셋 항목 목록)을 돌려준다. refs는 extra_material_refs가 가리키는 목록 이름의 집합."""
        j, idx = self.draft(draft)
        for t in j["tracks"]:
            if t["type"] != track_type:
                continue
            for s in t["segments"]:
                ln, mat = idx.get(s["material_id"], (None, {}))
                if ln != mat_list or (mat_type and (mat.get("type") != mat_type)):
                    continue
                names = [idx[r][0] for r in s["extra_material_refs"] if r in idx]
                if set(names) != set(refs) or len(names) != len(refs):
                    continue
                items = [(ln, copy.deepcopy(mat))]
                items += [(idx[r][0], copy.deepcopy(idx[r][1])) for r in s["extra_material_refs"]]
                return copy.deepcopy(s), items
        raise LookupError(f"donor not found: {draft} {track_type} {mat_list}/{mat_type} {sorted(refs)}")

    def item(self, draft, ln, pred):
        j, idx = self.draft(draft)
        for _id, (l, it) in idx.items():
            if l == ln and pred(it):
                return copy.deepcopy(it)
        raise LookupError(f"item not found: {draft} {ln}")


VIDEO_REFS = {"canvases", "material_colors", "placeholder_infos", "sound_channel_mappings", "speeds", "vocal_separations"}
PHOTO_REFS = VIDEO_REFS | {"loudnesses"}
AUDIO_REFS = {"beats", "placeholder_infos", "sound_channel_mappings", "speeds", "vocal_separations"}


# Seconds of each video and sound file make-media.py makes (a photo has no length). The media check in
# tests/test_testset.py holds this table against media/manifest.json; with it the specs are checked without media.
MEDIA_SECONDS = {
    "v-counter-portrait.mp4": 12.0, "v-counter-portrait-av.mp4": 12.0, "v-counter-landscape.mp4": 10.0,
    "v-shapes-portrait.mp4": 10.0, "v-titles-portrait.mp4": 10.0, "v-chroma-portrait.mp4": 10.0,
    "v-metronome-portrait.mp4": 20.0, "v-metronome-portrait-av.mp4": 20.0, "v-testsrc-portrait.mp4": 10.0,
    "v-3d-yard-tug.mp4": 3.0, "v-3d-office-button.mp4": 3.0,
    "a-sine-440hz-10s.wav": 10.0, "a-sweep-100-8000hz-10s.wav": 10.0, "a-pink-noise-10s.wav": 10.0,
    "a-click-120bpm-20s.wav": 20.0, "a-stereo-l440-r880-10s.wav": 10.0, "a-loudness-steps-15s.wav": 15.0,
    "a-chords-bed-30s.wav": 30.0,
    "v-counter-portrait-60fps.mp4": 6.0, "v-phone-hevc-upright.mov": 6.006,
    "v-counter-vfr.mp4": 5.967, "v-counter-hlg-prores.mov": 3.0, "a-click-mono-10s.m4a": 10.0,
}


# Frame rate of the media whose frames are not on the 30 fps grid (#1497). A 조각's source start and the file's length
# are snapped to the media's own frames; every other file stays on the 30 fps grid as before.
MEDIA_FPS = {"v-counter-portrait-60fps.mp4": 60, "v-phone-hevc-upright.mov": 30000 / 1001, "v-counter-vfr.mp4": 60}


def range_problem(media, s0, dur, speed, seconds):
    """A 조각 reads source [s0, s0 + dur * speed]. Past the end of the file by more than one frame the core refuses it
    (and CapCut may rewrite it when it opens the draft), so a test draft must not ask for it. None when it fits."""
    end = s0 + dur * speed
    if end > seconds + 1 / 30:
        return f"{media}: source range {s0:g}-{end:g} s is past the end of the file ({seconds:g} s)"
    return None


def probe_media():
    m = jload(MEDIA / "manifest.json")
    info = {}
    for f in m["files"]:
        info[f["file"]] = f
    return info


def ffprobe_video(path):
    """보이는 폭과 높이(회전 표시를 적용한 것), 길이(초), 소리 유무. 고정 ffmpeg 환경의 ffprobe를 쓴다."""
    exe = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"
    if not Path(exe).exists():
        raise SystemExit("FISHCUT_FFPROBE is not set or missing (source scripts/ffmpeg/env.sh)")
    out = subprocess.run(
        [exe, "-v", "error", "-show_entries", "stream=codec_type,width,height,duration:stream_side_data=rotation", "-of", "json", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout
    streams = json.loads(out)["streams"]
    v = next(s for s in streams if s["codec_type"] == "video")
    has_audio = any(s["codec_type"] == "audio" for s in streams)
    dur = float(v.get("duration") or 0)
    w, h = int(v["width"]), int(v["height"])
    # a phone clip held upright is coded landscape with a display rotation of -90 (#1497): it shows portrait
    if any(int(d.get("rotation", 0)) % 180 for d in v.get("side_data_list", [])):
        w, h = h, w
    return w, h, dur, has_audio


# ---------------------------------------------------------------- draft


class Draft:
    def __init__(self, donors, tag, w, h, ratio):
        self.donors = donors
        self.tag = tag
        self.name = PREFIX + tag
        skeleton, _ = donors.draft(SKELETON)
        self.j = copy.deepcopy(skeleton)
        self.j["id"] = new_id()
        self.j["name"] = ""
        self.j["fps"] = float(FPS)
        self.j["canvas_config"] = {"ratio": ratio, "width": w, "height": h, "background": None}
        self.j["tracks"] = []
        self.j["keyframe_graph_list"] = []
        for ln, lst in self.j["materials"].items():
            if isinstance(lst, list):
                self.j["materials"][ln] = []
        self.w, self.h = w, h
        self.used = set()
        self.media_used = {}  # media file name -> meta entry for draft_meta_info
        self.info = probe_media()

    # ----- tracks and ids
    def track(self, type_, main=False):
        t = {
            "id": new_id(), "type": type_, "segments": [],
            # CapCut writes the first (main) video track with flag 0 and the overlay video tracks with flag 2, attribute 0 on
            # both; the generator once wrote them the other way round
            "flag": 0 if main else 2, "attribute": 0,
            "name": "", "is_default_name": True,
        }
        self.j["tracks"].append(t)
        return t

    def add_items(self, items):
        """항목 목록(ln, item)에 새 id를 주고 materials에 넣는다. 옛 id에서 새 id로 가는 표를 돌려준다."""
        remap = {}
        for ln, it in items:
            remap[it["id"]] = new_id()
        for ln, it in items:
            it["id"] = remap[it["id"]]
            for key in ("constant_material_id",):
                if key in it and it[key]:
                    it[key] = new_id()
            self.j["materials"][ln].append(it)
        return remap

    def place(self, trk, seg, kind):
        idx = len(self.j["tracks"]) - 1 - self.j["tracks"][::-1].index(trk)
        seg["id"] = new_id()
        base = {"video": 0, "text": 14000, "filter": 10001, "audio": 0}[kind]
        seg["render_index"] = base + (idx if kind == "video" else 0)
        seg["track_render_index"] = idx
        seg["track_attribute"] = trk["attribute"]
        trk["segments"].append(seg)
        return seg

    # ----- helpers
    def _clone(self, donor_args):
        seg, items = self.donors.segment(*donor_args)
        old_ids = [it["id"] for _, it in items]
        remap = self.add_items(items)
        seg["material_id"] = remap[old_ids[0]]
        seg["extra_material_refs"] = [remap[i] for i in old_ids[1:]]
        return seg, {ln: it for ln, it in items}

    def _ref(self, seg, ln, item):
        item = copy.deepcopy(item)
        self.add_items([(ln, item)])
        seg["extra_material_refs"].append(item["id"])
        return item

    def _mat(self, seg):
        mid = seg["material_id"]
        for lst in self.j["materials"].values():
            if isinstance(lst, list):
                for it in lst:
                    if isinstance(it, dict) and it.get("id") == mid:
                        return it
        raise KeyError(mid)

    def _extra(self, seg, ln):
        ids = set(seg["extra_material_refs"])
        for it in self.j["materials"][ln]:
            if it["id"] in ids:
                return it
        return None

    def _meta(self, media, kind, dur_us, w, h):
        """draft_meta_info's entry of a media file; its file_Path is the copy in the draft, set when the draft is written."""
        self.media_used[media] = {
            "ai_group_type": "", "create_time": 0, "duration": dur_us, "enter_from": 0,
            "extra_info": media, "file_Path": "", "height": h,
            "id": str(uuid.uuid4()), "import_time": 0, "import_time_ms": 0, "item_source": 1,
            "material_color_tag": "", "md5": "", "metetype": kind,
            "roughcut_time_range": {"duration": dur_us, "start": 0},
            "sub_time_range": {"duration": -1, "start": -1}, "type": 0, "width": w, "height": h,
        }

    # ----- keyframes
    def _keyframes(self, seg, kfs):
        """kfs: {속성: [(조각 안 초, 값), ...]} 선형 보간(Line)."""
        names = {"x": "KFTypePositionX", "y": "KFTypePositionY", "scale": "KFTypeScaleX"}
        out = []
        for prop, pts in kfs.items():
            out.append({
                "id": new_id(), "material_id": "", "property_type": names[prop],
                "keyframe_list": [
                    {"id": new_id(), "curveType": "Line", "time_offset": us(t),
                     "left_control": {"x": 0.0, "y": 0.0}, "right_control": {"x": 0.0, "y": 0.0},
                     "values": [v], "string_value": "", "graphID": ""}
                    for t, v in pts
                ],
            })
        seg["common_keyframes"] = out
        self.used.add("keyframe")

    # ----- video and photo
    def video(self, trk, media, t0, dur, s0=0.0, speed=1.0, *, pos=None, scale=None, rot=None,
              alpha=None, flip=None, crop=None, canvas=None, volume=None, fade=None, loudness=None,
              adjust=None, hsl=None, lut=None, mask=None, kfs=None, main=False):
        source = str(MEDIA / media)
        path = draft_path(f"{MEDIA_DIR}/{media}")
        photo = media.startswith("p-")
        donor = ("1110", "video", "videos", "photo", PHOTO_REFS) if photo else ("1113", "video", "videos", "video", VIDEO_REFS)
        seg, parts = self._clone(donor)
        mat = self._mat(seg)
        if photo:
            w, h = {"p-counter-4x3.png": (1440, 1080), "p-badge-alpha.png": (500, 500), "p-counter-landscape.jpg": (1920, 1080)}.get(
                media, (1080, 1920))
            full = mat["duration"]
            self.used.add("media-photo")
            self._meta(media, "photo", full, w, h)
        else:
            w, h, secs, has_audio = ffprobe_video(source)
            full = us(secs, MEDIA_FPS.get(media, FPS))
            mat["has_audio"] = has_audio
            self.used.add("media-video")
            self._meta(media, "video", full, w, h)
        mat.update({"path": path, "material_name": media, "width": w, "height": h, "duration": full,
                    "unique_id": uuid.uuid4().hex, "local_material_id": str(uuid.uuid4())})
        if not photo and (why := range_problem(media, s0, dur, speed, secs)):
            raise SystemExit(f"{self.tag}: {why}")
        if photo:
            seg["source_timerange"] = {"start": 0, "duration": us(dur)}
        elif media in MEDIA_FPS:
            # the start on the media's own frames; the length is the timeline length times the speed, as CapCut keeps it
            seg["source_timerange"] = {"start": us(s0, MEDIA_FPS[media]), "duration": round(us(dur) * speed)}
        else:
            seg["source_timerange"] = {"start": us(s0), "duration": us(dur * speed)}
        seg["target_timerange"] = {"start": us(t0), "duration": us(dur)}
        self.used.update({"timing"})
        if main:
            self.used.add("main-track")
        if speed != 1.0:
            sp = self._extra(seg, "speeds")
            sp["speed"] = speed
            seg["speed"] = speed
            self.used.add("speed-constant")
        clip = seg["clip"]
        if pos:
            clip["transform"] = {"x": pos[0], "y": pos[1]}
            self.used.add("transform")
        if scale is not None:
            clip["scale"] = {"x": scale, "y": scale}
            seg["uniform_scale"] = {"on": True, "value": scale}
            self.used.add("transform")
        if rot is not None:
            clip["rotation"] = rot
            self.used.add("transform")
        if flip:
            clip["flip"] = {"horizontal": "h" in flip, "vertical": "v" in flip}
            self.used.add("transform")
        if alpha is not None:
            clip["alpha"] = alpha
            self.used.add("opacity")
        if crop:
            l, t, r, b = crop
            mat["crop"] = {"upper_left_x": l, "upper_left_y": t, "upper_right_x": r, "upper_right_y": t,
                           "lower_left_x": l, "lower_left_y": b, "lower_right_x": r, "lower_right_y": b}
            self.used.add("crop")
        cv = self._extra(seg, "canvases")
        if canvas:
            kind, val = canvas
            if kind == "blur":
                cv.update({"type": "canvas_blur", "blur": val})
            else:
                cv.update({"type": "canvas_color", "color": val})
            self.used.add("background")
        if volume is not None:
            seg["volume"] = volume
            seg["last_nonzero_volume"] = volume if volume else 1.0
            self.used.add("audio-volume")
        if fade:
            f = self._ref(seg, "audio_fades", self.donors.item("1111-복사", "audio_fades", lambda i: True))
            f["fade_in_duration"], f["fade_out_duration"] = us(fade[0]), us(fade[1])
            self.used.add("audio-fade")
        if loudness is not None:
            ld = self._extra(seg, "loudnesses")
            if ld is None:
                ld = self._ref(seg, "loudnesses", self.donors.item("1111-복사", "loudnesses", lambda i: True))
            ld.update({"enable": True, "target_loudness": loudness})
            self.used.add("audio-loudness")
        for name, val in (adjust or {}).items():
            it = self._ref(seg, "effects", self.donors.item(
                "1113" if name in ("brightness", "contrast", "saturation", "highlight", "shadow") else "1113-복사",
                "effects", lambda i, n=name: i.get("type") == n))
            it["value"] = val
            seg["enable_adjust"] = True
            self.used.add("adjust")
        if hsl:
            it = self._ref(seg, "hsl", self.donors.item("1114", "hsl", lambda i: True))
            it["hue"], it["saturation"], it["lightness"] = hsl
            seg["enable_hsl"] = True
            self.used.add("hsl")
        if lut:
            it = self._ref(seg, "effects", self.donors.item("1111", "effects", lambda i: i.get("type") == "lut" and "Soft_Neutral50" in i.get("name", "")))
            it["value"] = lut
            seg["enable_lut"] = True
            self.used.add("lut")
        if mask:
            it = self._ref(seg, "common_mask", self.donors.item("0827-복사", "common_mask", lambda i: True))
            it["config"].update(mask)
            seg["enable_video_mask"] = True
            self.used.add("mask")
        if kfs:
            self._keyframes(seg, kfs)
        return self.place(trk, seg, "video")

    # ----- text
    def text(self, trk, t0, dur, text, *, size=7.0, color=(1, 1, 1), pos=(0.0, 0.0), scale=1.0, font=None,
             caption=False, bold=None, border=None, shadow=False, background=None):
        if caption:
            seg, parts = self._clone(("0615", "text", "texts", "subtitle", {"material_animations"}))
            self.used.add("caption")
        else:
            seg, parts = self._clone(("1113-쇼츠", "text", "texts", "text", {"material_animations"}))
            self.used.add("text-basic")
        mat = self._mat(seg)
        font_path = font or mat["font_path"]
        if font:
            self.used.add("text-font")
        style = {"fill": {"content": {"solid": {"color": list(color)}, "render_type": "solid"}},
                 "range": [0, len(text)], "useLetterColor": True, "size": size,
                 "font": {"path": font_path, "id": ""}}
        if bold:
            style["bold"] = True
        mat["content"] = json.dumps({"styles": [style], "text": text}, ensure_ascii=False)
        mat["font_path"] = font_path
        mat["font_size"] = size
        mat["text_color"] = "#%02x%02x%02x" % tuple(round(c * 255) for c in color)
        if border:
            mat["border_color"], mat["border_width"] = border
        if shadow:
            mat["has_shadow"] = True
        if background:
            mat["background_color"], mat["background_alpha"] = background
        seg["target_timerange"] = {"start": us(t0), "duration": us(dur)}
        seg["source_timerange"] = None
        seg["clip"]["transform"] = {"x": pos[0], "y": pos[1]}
        seg["clip"]["scale"] = {"x": scale, "y": scale}
        self.used.update({"timing", "transform"})
        return self.place(trk, seg, "text")

    # ----- audio file
    def audio(self, trk, media, t0, dur, s0=0.0, speed=1.0, *, volume=None, fade=None, kind="extract_music"):
        path = draft_path(f"{MEDIA_DIR}/{media}")
        seg, parts = self._clone(("1113-쇼츠", "audio", "audios", kind, AUDIO_REFS))
        mat = self._mat(seg)
        secs = self.info[media]["seconds"]
        mat.update({"path": path, "name": media, "duration": us(secs), "unique_id": uuid.uuid4().hex,
                    "local_material_id": str(uuid.uuid4())})
        self._meta(media, "music", us(secs), 0, 0)
        if why := range_problem(media, s0, dur, speed, secs):
            raise SystemExit(f"{self.tag}: {why}")
        seg["source_timerange"] = {"start": us(s0), "duration": us(dur * speed)}
        seg["target_timerange"] = {"start": us(t0), "duration": us(dur)}
        self.used.update({"timing", "audio-media"})
        if speed != 1.0:
            self._extra(seg, "speeds")["speed"] = speed
            seg["speed"] = speed
            self.used.add("audio-speed")
        if volume is not None:
            seg["volume"] = volume
            seg["last_nonzero_volume"] = volume if volume else 1.0
            self.used.add("audio-volume")
        if fade:
            f = self._ref(seg, "audio_fades", self.donors.item("1111-복사", "audio_fades", lambda i: True))
            f["fade_in_duration"], f["fade_out_duration"] = us(fade[0]), us(fade[1])
            self.used.add("audio-fade")
        return self.place(trk, seg, "audio")

    # ----- filter track (필터, 조정 레이어)
    def filter(self, trk, t0, dur, value=1.0, adjustment=False):
        seg, parts = self._clone(("1111-복사", "filter", "effects", "filter", set()))
        self._mat(seg)["value"] = value
        seg["target_timerange"] = {"start": us(t0), "duration": us(dur)}
        self.used.update({"filter", "timing"})
        if adjustment:
            self.used.add("adjustment-layer")
        return self.place(trk, seg, "filter")

    # ----- finish
    def finish(self):
        end = 0
        for t in self.j["tracks"]:
            for s in t["segments"]:
                tr = s["target_timerange"]
                end = max(end, tr["start"] + tr["duration"])
        for t in self.j["tracks"]:
            segs = sorted(t["segments"], key=lambda s: s["target_timerange"]["start"])
            for a, b in zip(segs, segs[1:]):
                ta = a["target_timerange"]
                if ta["start"] + ta["duration"] > b["target_timerange"]["start"]:
                    raise SystemExit(f"{self.tag}: overlapping segments on one {t['type']} track (CapCut keeps one segment per moment on a track)")
        self.j["duration"] = end
        now = int(time.time() * 1_000_000)
        self.j["create_time"] = now
        self.j["update_time"] = now
        if len(self.j["tracks"]) > 1:
            self.used.add("overlay-order")
        self.used.add("canvas-ratio")
        return self.j


# ---------------------------------------------------------------- specs
# 각 함수는 Draft를 채운다. 시간은 초, 영상 파일 이름은 media/ 아래 이름이다.


def spec_bundle1(d):
    main = d.track("video", main=True)
    ov = d.track("video")
    d.video(main, "v-counter-portrait.mp4", 0, 3, 0, main=True)
    d.video(main, "v-counter-landscape.mp4", 3, 3, 2, canvas=("blur", 1.0), main=True)
    d.video(main, "p-counter-4x3.png", 6, 2, canvas=("color", "#1e90ff"), main=True)
    d.video(main, "v-counter-portrait.mp4", 8, 3, 1, speed=2.0, main=True)
    d.video(main, "v-counter-portrait.mp4", 11, 2, 5, scale=1.0, main=True)
    d.video(main, "v-counter-portrait.mp4", 13, 3, 0, flip="h", main=True)
    d.video(main, "v-counter-portrait.mp4", 16, 4, 2, crop=(0.1, 0.2, 0.9, 0.8), main=True)
    d.video(ov, "v-counter-portrait.mp4", 11, 2, 3, scale=0.4, pos=(0.3, -0.3), rot=15.0)
    d.video(ov, "v-counter-landscape.mp4", 13, 3, 0, scale=0.6, alpha=0.5, pos=(-0.2, 0.25))
    d.video(ov, "p-counter-portrait.png", 17, 2, scale=0.5, pos=(0.0, 0.4), alpha=0.8)


def spec_bundle2(d):
    base = d.track("video", main=True)
    d.video(base, "v-shapes-portrait.mp4", 0, 10, 0, main=True)
    d.video(base, "v-titles-portrait.mp4", 10, 10, 0, main=True)
    fonts = HOME / "Library/Containers/com.lemon.lvoverseas/Data/Library/Fonts"
    t1, t2, t3 = d.track("text"), d.track("text"), d.track("text")
    d.text(t1, 0.5, 4, "Fishcut 기본 글자", size=7.0, pos=(0.0, 0.5))
    d.text(t1, 5, 4, "굵은 글자 Bold 123", size=9.0, color=(1, 0.9, 0.1), pos=(0.0, 0.5), border=("#000000", 0.08))
    d.text(t2, 1, 5, "그림자와 배경", size=8.0, color=(0.2, 1, 0.6), pos=(0.0, 0.0), shadow=True, background=("#ff000088", 1.0))
    black = fonts / "BlackHanSans-Regular.ttf"
    d.text(t2, 7, 5, "블랙한산스 글꼴", size=9.0, pos=(0.0, 0.0), font=str(black), scale=1.2)
    d.text(t3, 12, 4, "자막 한 줄 caption", size=6.0, pos=(0.0, -0.73), caption=True)
    d.text(t3, 16.5, 3.5, "두 번째 자막, 길게 이어지는 문장입니다", size=6.0, pos=(0.0, -0.73), caption=True)


def spec_bundle3(d):
    main = d.track("video", main=True)
    d.video(main, "v-counter-portrait-av.mp4", 0, 12, 0, volume=1.0, main=True)
    d.video(main, "v-metronome-portrait-av.mp4", 12, 18, 0, volume=0.5, fade=(1.0, 2.0), loudness=-14.0, main=True)
    a1, a2, a3, a4 = d.track("audio"), d.track("audio"), d.track("audio"), d.track("audio")
    d.audio(a1, "a-sine-440hz-10s.wav", 0, 10, 0, volume=0.5)
    d.audio(a1, "a-pink-noise-10s.wav", 12, 6, 0, volume=1.0, fade=(1.0, 1.0))
    d.audio(a2, "a-sweep-100-8000hz-10s.wav", 1, 8, 0, speed=1.25)
    d.audio(a2, "a-stereo-l440-r880-10s.wav", 20, 10, 0)
    d.audio(a3, "a-loudness-steps-15s.wav", 0, 15, 0)
    d.audio(a3, "a-click-120bpm-20s.wav", 15, 15, 0, volume=0.0)
    d.audio(a4, "a-chords-bed-30s.wav", 0, 30, 0, volume=0.3, fade=(2.0, 3.0))


def spec_bundle4(d):
    main = d.track("video", main=True)
    ov = d.track("video")
    d.video(main, "v-counter-portrait.mp4", 0, 4, 0, main=True)
    d.video(main, "v-shapes-portrait.mp4", 4, 4, 0, main=True)
    d.video(main, "v-3d-yard-tug.mp4", 8, 3, 0, main=True)
    d.video(main, "v-3d-office-button.mp4", 11, 3, 0, main=True)
    d.video(main, "v-counter-portrait.mp4", 14, 6, 4, main=True)
    d.video(ov, "p-3d-yard-tug.png", 2, 4, scale=0.5, kfs={"x": [(0, -0.6), (2, 0.0), (4, 0.6)], "y": [(0, 0.5), (4, -0.5)], "scale": [(0, 0.4), (4, 0.9)]})
    d.video(ov, "p-badge-alpha.png", 14, 5, scale=0.4, kfs={"x": [(0, -0.7), (5, 0.7)]})


def spec_bundle5(d):
    main = d.track("video", main=True)
    ov = d.track("video")
    ft = d.track("filter")
    d.video(main, "v-testsrc-portrait.mp4", 0, 5, 0, adjust={"brightness": 0.3, "contrast": 0.2}, main=True)
    d.video(main, "v-testsrc-portrait.mp4", 5, 5, 0, adjust={"saturation": -0.5, "sharpen": 0.4, "temperature": 0.3}, hsl=(20, -30, 10), main=True)
    d.video(main, "v-testsrc-portrait.mp4", 10, 5, 0, lut=1.0, mask={"width": 0.6, "height": 0.4, "feather": 0.1}, main=True)
    d.video(main, "v-chroma-portrait.mp4", 15, 5, 0, main=True)
    d.filter(ft, 0, 10, 0.8)


def spec_bundle6(d):
    main = d.track("video", main=True)
    o1, o2, o3 = d.track("video"), d.track("video"), d.track("video")
    ft = d.track("filter")
    d.video(main, "v-counter-portrait.mp4", 0, 12, 0, main=True)
    d.video(main, "v-testsrc-portrait.mp4", 12, 10, 0, main=True)  # the file is 10 s long
    d.video(main, "v-counter-portrait.mp4", 22, 2, 0, main=True)
    d.video(o1, "v-shapes-portrait.mp4", 2, 8, 0, scale=0.5, pos=(0.5, 0.5))
    d.video(o2, "v-3d-yard-tug.mp4", 4, 3, 0, scale=0.4, pos=(-0.5, -0.5), alpha=0.9)
    d.video(o2, "p-badge-alpha.png", 8, 6, scale=0.3, pos=(0.5, -0.6))
    d.video(o3, "v-counter-portrait.mp4", 14, 8, 1, scale=0.35, pos=(-0.4, 0.5), rot=-10.0)
    d.filter(ft, 6, 12, 1.0, adjustment=True)


def spec_landscape(d):
    main = d.track("video", main=True)
    d.video(main, "v-counter-landscape.mp4", 0, 6, 0, main=True)
    d.video(main, "p-counter-4x3.png", 6, 3, canvas=("blur", 1.0), main=True)
    d.video(main, "p-counter-landscape.jpg", 9, 3, main=True)
    d.video(main, "v-counter-landscape.mp4", 12, 4, 2, speed=2.0, canvas=("color", "#202020"), main=True)
    d.video(main, "v-counter-landscape.mp4", 16, 4, 0, main=True)
    t = d.track("text")
    d.text(t, 1, 5, "Landscape 16:9 기본", size=7.0, pos=(0.0, 0.4))
    a, a2 = d.track("audio"), d.track("audio")
    d.audio(a, "a-chords-bed-30s.wav", 0, 20, 0, volume=0.6, fade=(1.0, 2.0))
    d.audio(a2, "a-sine-440hz-10s.wav", 10, 5, 0, volume=0.3)


def spec_realshort(d):
    main = d.track("video", main=True)
    d.video(main, "v-3d-yard-tug.mp4", 0, 3, 0, main=True)
    d.video(main, "v-3d-office-button.mp4", 3, 3, 0, main=True)
    d.video(main, "v-titles-portrait.mp4", 6, 8, 0, main=True)
    d.video(main, "v-shapes-portrait.mp4", 14, 8, 0, adjust={"saturation": 0.2}, main=True)
    d.video(main, "p-3d-yard-tug.png", 22, 8, scale=1.0, main=True)
    t = d.track("text")
    d.text(t, 0.5, 2.5, "Fishcut 쇼츠 예시", size=9.0, pos=(0.0, 0.5), scale=1.2)
    d.text(t, 7, 6, "자막은 이렇게 들어갑니다", size=6.0, pos=(0.0, -0.73), caption=True)
    a = d.track("audio")
    d.audio(a, "a-chords-bed-30s.wav", 0, 30, 0, volume=0.35, fade=(1.0, 3.0))
    ft = d.track("filter")
    d.filter(ft, 14, 8, 0.7)


def spec_unsupported(d):
    main = d.track("video", main=True)
    d.video(main, "v-counter-portrait.mp4", 0, 5, 0, main=True)
    d.video(main, "v-3d-yard-tug.mp4", 5, 3, 0, main=True)
    d.video(main, "v-counter-portrait.mp4", 8, 2, 6, main=True)
    a = d.track("audio")
    d.audio(a, "a-pink-noise-10s.wav", 0, 10, 0)


def probe_kf_source_time(d):
    main = d.track("video", main=True)
    # 원본 2초부터 8초 길이를 속도 2로 4초 동안 그린다. x 키프레임 두 개로 time_offset이 조각 시간인지 원본 시간인지 가린다.
    d.video(main, "v-counter-portrait.mp4", 0, 4, 2, speed=2.0, kfs={"x": [(2, 0.0), (4, 0.5)]}, main=True)


def _text_probe(d, media):
    """다섯 글자 조각을 0.8초씩 차례로 보인다: 크기 5, 10, 20 (위치 0, 0), 그리고 크기 10을 위치 (0, 0)과 (0, -0.73)에."""
    main = d.track("video", main=True)
    d.video(main, media, 0, 4, canvas=("color", "#303030"), main=True)
    t = d.track("text")
    rows = [(5.0, (0.0, 0.0)), (10.0, (0.0, 0.0)), (20.0, (0.0, 0.0)), (10.0, (0.0, 0.0)), (10.0, (0.0, -0.73))]
    for i, (size, pos) in enumerate(rows):
        d.text(t, i * 0.8, 0.8, "HAMBURGEFONTS", size=size, pos=pos)


def probe_text_portrait(d):
    _text_probe(d, "p-counter-portrait.png")


def probe_text_landscape(d):
    _text_probe(d, "p-counter-landscape.jpg")


def probe_crop(d):
    main = d.track("video", main=True)
    d.video(main, "v-counter-portrait.mp4", 0, 2, 0, crop=(0.0, 0.0, 0.5, 1.0), main=True)
    d.video(main, "v-counter-landscape.mp4", 2, 2, 0, crop=(0.3418, 0.0, 0.6582, 1.0), main=True)


def probe_transition(d):
    main = d.track("video", main=True)
    d.video(main, "v-counter-portrait.mp4", 0, 2, 0, main=True)
    d.video(main, "v-counter-portrait.mp4", 2, 2, 4, main=True)
    d.video(main, "v-counter-portrait.mp4", 4, 1, 8, main=True)


def probe_bg_blur(d):
    main = d.track("video", main=True)
    for i, lvl in enumerate((0.25, 0.5, 0.75, 1.0)):
        d.video(main, "v-counter-landscape.mp4", i * 1.5, 1.5, i * 1.5, canvas=("blur", lvl), main=True)


def probe_60fps_source(d):
    # 60 fps 원본을 30 fps 초안에 쓴다(#1497). 조각마다 카운터의 60 fps 프레임 번호로 어느 원본 프레임을 보이는지 본다.
    main = d.track("video", main=True)
    # A: 속도 1, 원본 1/60초(홀수 번째 60 fps 프레임, 30 fps 격자에는 없는 시각)부터
    d.video(main, "v-counter-portrait-60fps.mp4", 0, 1, 1 / 60, main=True)
    # B: 속도 0.5(슬로 모션). 30 fps 출력 프레임마다 60 fps 프레임 하나씩
    d.video(main, "v-counter-portrait-60fps.mp4", 1, 1, 2, speed=0.5, main=True)
    # C: 속도 1.5
    d.video(main, "v-counter-portrait-60fps.mp4", 2, 1, 4, speed=1.5, main=True)


def probe_phone_clip(d):
    # 휴대폰을 세워 찍은 클립(#1497): .mov, HEVC 8비트, 1920x1080에 회전 표시 -90, 29.97 fps, AAC 44.1 kHz. 자기 소리를 그대로 쓴다.
    main = d.track("video", main=True)
    d.video(main, "v-phone-hevc-upright.mov", 0, 4, 1.001, main=True)


def probe_vfr_source(d):
    # 가변 프레임 속도 원본(#1509): 60 fps 카운터에서 n mod 6이 0, 1, 3인 프레임만 남겨 간격이 1/60, 2/60, 3/60초다.
    # 원본을 홀수 60분의 1초에서 시작하면 출력 프레임 셋 중 하나가 3/60초 간격 안에 떨어져, 직전 프레임과 가장 가까운 프레임이 갈린다.
    main = d.track("video", main=True)
    d.video(main, "v-counter-vfr.mp4", 0, 3, 1 + 1 / 60, main=True)


def probe_hlg_source(d):
    # 10비트 HLG(BT.2020) 원본(#1509): ProRes 422 HQ .mov로 바꾼 카운터. SDR 흰색이 HLG 75 %(BT.2408 기준 흰색)에 있다.
    main = d.track("video", main=True)
    d.video(main, "v-counter-hlg-prores.mov", 0, 3, 0, main=True)


def probe_mono_audio(d):
    # 모노 소리(#1509): 오디오 트랙의 AAC 모노 .m4a(0.5초마다 1 kHz 클릭)를 카운터 아래에 둔다. 음량은 1로 적는다
    # (본뜬 조각의 음량을 물려받지 않게): 채널마다의 차이가 모노를 스테레오로 바꾸는 규칙만 남는다.
    main = d.track("video", main=True)
    d.video(main, "v-counter-portrait.mp4", 0, 4, 0, main=True)
    d.audio(d.track("audio"), "a-click-mono-10s.m4a", 0, 4, 0, volume=1.0)


def probe_kf_ease(d):
    for _ in range(3):
        trk = d.track("video", main=False)
        d.video(trk, "p-badge-alpha.png", 0, 3, scale=0.3, kfs={"x": [(0, 0.0), (3, 0.8)]})


SPECS = {
    "bundle1-timing": (1080, 1920, "9:16", spec_bundle1),
    "bundle2-text": (1080, 1920, "9:16", spec_bundle2),
    "bundle3-audio": (1080, 1920, "9:16", spec_bundle3),
    "bundle4-motion": (1080, 1920, "9:16", spec_bundle4),
    "bundle5-look": (1080, 1920, "9:16", spec_bundle5),
    "bundle6-mix": (1080, 1920, "9:16", spec_bundle6),
    "landscape-basic": (1920, 1080, "16:9", spec_landscape),
    "real-short": (1080, 1920, "9:16", spec_realshort),
    "unsupported-probe": (1080, 1920, "9:16", spec_unsupported),
    "probe-kf-source-time": (1080, 1920, "9:16", probe_kf_source_time),
    "probe-text-size-portrait": (1080, 1920, "9:16", probe_text_portrait),
    "probe-text-size-landscape": (1920, 1080, "16:9", probe_text_landscape),
    "probe-crop": (1080, 1920, "9:16", probe_crop),
    "probe-transition": (1080, 1920, "9:16", probe_transition),
    "probe-bg-blur": (1080, 1920, "9:16", probe_bg_blur),
    "probe-kf-ease": (1080, 1920, "9:16", probe_kf_ease),
    "probe-60fps-source": (1080, 1920, "9:16", probe_60fps_source),
    "probe-phone-clip": (1080, 1920, "9:16", probe_phone_clip),
    "probe-vfr-source": (1080, 1920, "9:16", probe_vfr_source),
    "probe-hlg-source": (1080, 1920, "9:16", probe_hlg_source),
    "probe-mono-audio": (1080, 1920, "9:16", probe_mono_audio),
}


# ---------------------------------------------------------------- write


def write_draft(donors, d, target, skeleton_dir, copy_media=False):
    """초안 폴더를 만든다. skeleton_dir의 파일 틀을 쓰고 id와 이름과 경로를 새로 쓴다.
    copy_media: 초안이 쓰는 미디어를 초안 폴더의 MEDIA_DIR에 복사한다(CapCut은 샌드박스라 ~/Movies 밖 파일을 못 읽는다, #1294)."""
    j = d.finish()
    tmp = target.parent / ("." + target.name + ".fishcut-writing")
    if tmp.exists():
        shutil.rmtree(tmp)
    shutil.copytree(skeleton_dir, tmp, ignore=shutil.ignore_patterns("*.bak", "template*.tmp", "draft.extra", "draft_cover.jpg", ".DS_Store"))
    tl_old = next(p for p in (tmp / "Timelines").iterdir() if p.is_dir())
    tl_id = j["id"]
    tl_new = tmp / "Timelines" / tl_id
    tl_old.rename(tl_new)
    for name in ("draft_info.json",):
        (tl_new / name).write_text(json.dumps(j, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        (tmp / name).write_text(json.dumps(j, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    now = int(time.time() * 1_000_000)
    pj = jload(tmp / "Timelines/project.json")
    proj_id = new_id()
    pj.update({"id": proj_id, "main_timeline_id": tl_id, "create_time": now, "update_time": now})
    pj["timelines"] = [{"create_time": now, "id": tl_id, "is_marked_delete": False, "name": "타임라인 01", "update_time": now}]
    (tmp / "Timelines/project.json").write_text(json.dumps(pj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tlo = jload(tmp / "timeline_layout.json")
    tlo["dockItems"][0]["timelineIds"] = [tl_id]
    (tmp / "timeline_layout.json").write_text(json.dumps(tlo, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    meta = jload(tmp / "draft_meta_info.json")
    meta.update({
        "draft_id": new_id(), "draft_name": d.name, "draft_fold_path": str(CAPCUT_DRAFTS / d.name),
        "draft_root_path": str(CAPCUT_DRAFTS), "tm_draft_create": now, "tm_draft_modified": now,
        "tm_duration": j["duration"],
    })
    if copy_media:
        (tmp / MEDIA_DIR).mkdir(parents=True, exist_ok=True)
        for name in d.media_used:
            shutil.copyfile(MEDIA / name, tmp / MEDIA_DIR / name)
    entries = []
    for name, e in d.media_used.items():
        entries.append({**e, "file_Path": str(target / MEDIA_DIR / name)})
    meta["draft_materials"] = [{"type": 0, "value": entries}] + [
        m for m in meta.get("draft_materials", []) if m.get("type") != 0
    ]
    (tmp / "draft_meta_info.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    vs_path = tmp / "draft_virtual_store.json"
    if vs_path.exists():
        vs = jload(vs_path)
        for blk in vs.get("draft_virtual_store", []):
            if blk.get("type") == 1:
                blk["value"] = [{"child_id": e["id"], "parent_id": ""} for e in entries]
        (vs_path).write_text(json.dumps(vs, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if target.exists():
        raise SystemExit(f"target exists: {target}")
    tmp.rename(target)


def main():
    global MEDIA
    ap = argparse.ArgumentParser()
    ap.add_argument("--snapshot", default=str(SNAPSHOT))
    ap.add_argument("--out-dir", default=str(RESEARCH / "capcut-testset/drafts"))
    ap.add_argument("--media-dir", default=str(MEDIA), help="make-media.py의 media 폴더(manifest.json이 있는 곳)")
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--install", action="store_true", help="CapCut 초안 폴더에 fishcut-test-<태그>로 쓴다")
    ap.add_argument("--replace", action="store_true", help="이미 있는 fishcut-test-* 폴더를 휴지통으로 옮기고 다시 쓴다")
    ap.add_argument("--list", action="store_true")
    a = ap.parse_args()
    if a.list:
        for t in SPECS:
            print(t)
        return 0
    MEDIA = Path(a.media_dir)
    donors = Donors(a.snapshot)
    skeleton_dir = Path(a.snapshot) / SKELETON
    tags = a.only or list(SPECS)
    testset = jload(HERE / "testset.json")
    expected = {x["tag"]: x for x in testset["drafts"]}
    out_root = Path(a.out_dir)
    for tag in tags:
        w, h, ratio, fn = SPECS[tag]
        d = Draft(donors, tag, w, h, ratio)
        fn(d)
        d.finish()
        # 이 빌더가 쓰는 기능과 testset.json의 a/clone 기능 비교
        method = testset["method"]
        want = {f for f in expected[tag]["features"] if method.get(f, "b") in ("a", "clone")} - set(expected[tag].get("in_app", []))
        missing = sorted(want - d.used)
        print(f"{tag}: tracks={len(d.j['tracks'])} used={sorted(d.used)}" + (f" MISSING={missing}" if missing else ""))
        for dest, require_prefix in ((out_root, False), (CAPCUT_DRAFTS if a.install else None, True)):
            if dest is None:
                continue
            target = dest / d.name
            if require_prefix and not d.name.startswith(PREFIX):
                raise SystemExit("refusing non-test name")
            dest.mkdir(parents=True, exist_ok=True)
            if target.exists():
                if not a.replace:
                    print(f"  skip existing {target}")
                    continue
                subprocess.run(["trash", str(target)], check=True)
            write_draft(donors, d, target, skeleton_dir, copy_media=True)
            print(f"  wrote {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
