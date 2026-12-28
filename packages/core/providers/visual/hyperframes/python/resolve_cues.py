#!/usr/bin/env python3
"""큐 식을 초로 바꿔 화면과 소리에 같은 시각을 넣는다.

    python3 packages/core/providers/visual/hyperframes/python/resolve_cues.py [--project DIR]

입력: build/timeline.json, build/captions.json, script/cues.json, script/sfx.json(없으면 건너뜀)
출력: build/cues.json, build/sfx.json(시각이 모두 숫자), hf/data/timeline.js(window.TL),
      hf/index.html의 루트 컴포지션, #stage, <audio id="mix">와 전체 길이를 명시한 영상의 data-duration을 맞춤
      (#stage에 클립 속성이 없는 옛 프로젝트는 속성을 더하고 한 줄로 알린다)
      식 오류, hf/index.html의 두 태그 없음, 영상 밖 큐 가운데 하나라도 있으면 아무 파일도 쓰지 않고 멈춘다

시각 식: 항 하나에 초 단위 덧셈과 뺄셈을 붙인다. 예: "L3:읽고 - 0.2"
  12.5               숫자 그대로
  @agent             장면 agent의 시작(컷), @agent.end는 끝
  L3:읽고            줄 L3에서 화면 표기가 "읽고"로 시작하는 첫 unit의 자막 시작
  L3:읽고|end        그 unit의 끝.  L6:넘게#2 는 두 번째로 맞는 unit
  agent.read         앞에서 이미 정한 큐(cues.json 안에서는 위쪽 키, sfx.json에서는 모든 큐)
unit 자막 시작은 소리보다 lead(기본 0.06초)만큼 이르다. 화면 이벤트가 자막 단어와 같은 프레임에 온다.
"""

import argparse
import json
import pathlib
import re
import sys


class CueError(Exception):
    pass


def norm(s):
    return re.sub(r"[\s,.!?\"'“”‘’/·:;()\[\]-]", "", s.lower())


class Resolver:
    def __init__(self, timeline, captions):
        self.scenes = {s["id"]: s for s in timeline["scenes"]}
        self.duration = timeline["duration"]
        self.words = {
            ln["id"]: [w for g in ln["groups"] for w in g["words"]]
            for ln in captions["lines"]
        }
        self.cues = {}

    def term(self, t):
        t = t.strip()
        if re.fullmatch(r"-?\d+(\.\d+)?", t):
            return float(t)
        if t.startswith("@"):
            name, _, edge = t[1:].partition(".")
            if name not in self.scenes:
                raise CueError(
                    f"장면 '{name}'이 없습니다. 장면: {', '.join(self.scenes)}"
                )
            if edge not in ("", "start", "end"):
                raise CueError(f"'{t}': 장면 뒤에는 .end만 붙일 수 있습니다")
            return self.scenes[name]["end" if edge == "end" else "start"]
        m = re.fullmatch(r"([A-Za-z0-9_-]+):(.+?)(?:#(\d+))?(\|end)?", t)
        if m:
            line, text, nth, end = m.groups()
            if line not in self.words:
                raise CueError(f"줄 '{line}'이 없습니다. 줄: {', '.join(self.words)}")
            key = norm(text)
            hits = [w for w in self.words[line] if norm(w["text"]).startswith(key)]
            k = int(nth or 1)
            if len(hits) < k:
                units = " / ".join(w["text"] for w in self.words[line])
                which = "" if k == 1 else f" {k}번째"
                raise CueError(
                    f"'{t}': {line}에 '{text}'로 시작하는{which} unit이 없습니다. 이 줄의 unit: {units}"
                )
            return hits[k - 1]["end" if end else "start"]
        node = self.cues
        for part in t.split("."):
            if not isinstance(node, dict) or part not in node:
                raise CueError(
                    f"'{t}'를 해석하지 못했습니다. 숫자, @장면, 줄:글자, 앞에서 정한 큐 경로 중 하나여야 합니다"
                )
            node = node[part]
        if not isinstance(node, (int, float)):
            raise CueError(f"'{t}'는 숫자 큐가 아니라 묶음입니다")
        return node

    def expr(self, e):
        if isinstance(e, (int, float)):
            return float(e)
        if not isinstance(e, str):
            raise CueError(f"시각 식은 숫자나 문자열이어야 합니다: {e!r}")
        # 첫 항 뒤의 " + 0.2", " - 0.05"만 산술로 본다(항 안의 하이픈, 소수점과 섞이지 않게 공백을 요구)
        parts = re.split(r"\s+([+-])\s+", e.strip())
        v = self.term(parts[0])
        for op, num in zip(parts[1::2], parts[2::2]):
            if not re.fullmatch(r"\d+(\.\d+)?", num):
                raise CueError(f"'{e}': 더하고 빼는 값은 초 단위 숫자여야 합니다")
            v = v + float(num) if op == "+" else v - float(num)
        return round(v, 3)


def resolve_cues(spec, r, path="", into=None):
    """위에서 아래로 풀면서 into(최상위는 r.cues)를 채운다. 그래서 아래 큐가 위 큐를 경로로 가리킬 수 있다.
    밑줄로 시작하는 키는 메모로 보고 건너뛴다."""
    out = r.cues if into is None else into
    for k, v in spec.items():
        if k.startswith("_"):
            continue
        p = f"{path}{k}"
        if isinstance(v, dict):
            out[k] = {}
            resolve_cues(v, r, p + ".", out[k])
            continue
        try:
            out[k] = r.expr(v)
        except CueError as err:
            raise CueError(f"cues.json {p}: {err}") from None
    return out


def resolve_sfx(spec, r, project):
    sounds = {}
    for name, s in spec.get("sounds", {}).items():
        s = dict(s)
        if "file" in s:
            f = pathlib.Path(s["file"]).expanduser()
            f = f if f.is_absolute() else project / f
            if not f.exists():
                raise CueError(f"sfx.json sounds.{name}: 파일이 없습니다: {f}")
            s["file"] = str(f)
        elif "synth" not in s:
            raise CueError(
                f"sfx.json sounds.{name}: file이나 synth 중 하나가 필요합니다"
            )
        sounds[name] = s
    events = []
    for n, ev in enumerate(spec.get("events", [])):
        ev = dict(ev)
        if "sound" in ev and ev["sound"] not in sounds:
            raise CueError(
                f"sfx.json events[{n}]: sounds에 '{ev['sound']}'가 없습니다. 정의된 소리: {', '.join(sounds)}"
            )
        for key in ("at", "from", "to"):
            if key in ev:
                try:
                    ev[key] = r.expr(ev[key])
                except CueError as err:
                    raise CueError(f"sfx.json events[{n}].{key}: {err}") from None
        if "at" not in ev and not ("from" in ev and "to" in ev):
            raise CueError(
                f"sfx.json events[{n}]: 점 소리는 at, 구간 소리는 from과 to가 필요합니다"
            )
        events.append(ev)
    return {"sounds": sounds, "events": events}


def flatten(d, path=""):
    for k, v in d.items():
        if isinstance(v, dict):
            yield from flatten(v, f"{path}{k}.")
        else:
            yield f"{path}{k}", v


def tag_attr(tag, name):
    """태그 안의 name="..." 속성 match. data-id처럼 뒤쪽 이름만 같은 속성은 건너뛴다."""
    return re.search(rf'(?<![\w-]){name}="([^"]*)"', tag)


def stage_clip(tag, dur):
    """#stage 여는 태그를 클립으로 맞춘다. 이미 있는 속성은 두고 data-duration만 dur로 고친다.
    돌려주는 값: (태그, 새로 단 속성 이름들)"""
    added, extra = [], ""
    cls = tag_attr(tag, "class")
    if cls is None:
        extra, added = ' class="clip"', ["class"]
    elif "clip" not in cls.group(1).split():
        value = (cls.group(1) + " clip").strip()
        tag = tag[: cls.start(1)] + value + tag[cls.end(1) :]
        added = ["class"]
    for name, value in (
        ("data-start", "0"),
        ("data-duration", dur),
        ("data-track-index", "0"),
    ):
        m = tag_attr(tag, name)
        if m is None:
            extra += f' {name}="{value}"'
            added.append(name)
        elif name == "data-duration":
            tag = tag[: m.start(1)] + dur + tag[m.end(1) :]
    if extra:
        tag = tag[:-1].rstrip() + extra + ">"
    return tag, added


def sync_durations(html, duration):
    """루트, 믹스, #stage와 명시적으로 전체 길이를 따르는 영상의 data-duration을 맞춘다.

    <video data-duration-source="composition">만 전체 길이에 opt-in한다. 일반 영상의 타이밍은 건드리지 않는다.

    #stage에 클립 속성(class="clip", data-start, data-duration, data-track-index)이 없으면 더한다.
    player와 Studio 미리보기의 런타임은 시각 조상이 없는 [id] 요소마다 data-start="0"과 전체 길이의 data-duration을 붙이고
    visibility를 직접 써서 숨긴 장면의 자식이 보이게 한다. #stage가 클립이면 이 자동 부여가 없다.
    클립이 컴포지션보다 짧으면 그 시각부터 렌더에서도 카드 틀이 사라지므로 길이를 여기서 함께 맞춘다.
    돌려주는 값: (html, 맞춘 루트와 믹스 태그 수, 새로 단 #stage 속성 이름들)
    """
    count, added = 0, []
    dur = f"{duration:g}"

    def fix(m):
        nonlocal count
        tag = m.group(0)
        if 'data-composition-id="main"' in tag or re.search(r'\bid="mix"', tag):
            count += 1
            return re.sub(r'data-duration="[^"]*"', f'data-duration="{dur}"', tag)
        ident = tag_attr(tag, "id")
        if ident and ident.group(1) == "stage":
            tag, new = stage_clip(tag, dur)
            added.extend(new)
        if re.match(r"<video\b", tag, re.IGNORECASE):
            source = tag_attr(tag, "data-duration-source")
            if source and source.group(1) == "composition":
                current = tag_attr(tag, "data-duration")
                if current:
                    tag = tag[: current.start(1)] + dur + tag[current.end(1) :]
                else:
                    tag = tag[:-1].rstrip() + f' data-duration="{dur}">'
        return tag

    return re.sub(r"<[^<>]+>", fix, html), count, added


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--project", default=".", help="쇼츠 프로젝트 폴더(기본: 현재 폴더)"
    )
    a = ap.parse_args()
    project = pathlib.Path(a.project).resolve()
    build, hf = project / "build", project / "hf"
    need = {
        build / "timeline.json": "list_card_compose.py",
        build / "captions.json": "list_card_compose.py",
        hf / "index.html": "new_project.py",
    }
    for p, step in need.items():
        if not p.exists():
            sys.exit(f"ERROR: {p}가 없습니다. {step}를 먼저 돌리세요")
    tl = json.loads((build / "timeline.json").read_text())
    cap = json.loads((build / "captions.json").read_text())
    r = Resolver(tl, cap)
    cue_spec = project / "script" / "cues.json"
    sfx_spec = project / "script" / "sfx.json"
    try:
        cues = resolve_cues(
            json.loads(cue_spec.read_text()) if cue_spec.exists() else {}, r
        )
        sfx = (
            resolve_sfx(json.loads(sfx_spec.read_text()), r, project)
            if sfx_spec.exists()
            else None
        )
    except CueError as err:
        sys.exit(f"ERROR: {err}")
    # 파일은 모든 검사를 통과한 뒤에 쓴다. 중간에 멈추면 build/와 hf/가 서로 다른 시각을 갖는다(#339)
    html, n, added = sync_durations((hf / "index.html").read_text(), tl["duration"])
    if n < 2:
        sys.exit(
            'ERROR: hf/index.html에서 data-composition-id="main" 루트와 <audio id="mix">를 모두 찾지 못했습니다. '
            "스타터의 두 태그를 지우지 마세요"
        )

    def scene_at(t):
        cur = tl["scenes"][0]["id"]
        for s in tl["scenes"]:
            if t >= s["start"]:
                cur = s["id"]
        return cur

    scenes = {s["id"]: s for s in tl["scenes"]}
    warn = 0
    for p, v in flatten(cues):
        flag = ""
        if not 0 <= v <= tl["duration"]:
            flag, warn = "  <- 영상 밖", warn + 1
        else:
            # 큐 묶음 이름이 장면 id면 그 장면 안에 떨어져야 한다. 장면 첫 단어는 lead만큼 컷보다 이르므로
            # 그 단어에 건 큐는 컷 앞(이전 장면)에 떨어진다. 그런 큐는 "@장면 + 0.02"처럼 컷에 건다
            own = scenes.get(p.split(".")[0])
            if own and not own["start"] <= v < own["end"]:
                flag = f"  <- {own['id']} 장면({own['start']:g}~{own['end']:g}초) 밖"
        print(f"  {v:7.3f}  [{scene_at(v)}]  {p}{flag}")
    if warn:
        sys.exit(
            f"ERROR: 영상 길이(0~{tl['duration']}초) 밖의 큐 {warn}개. 아무 파일도 바꾸지 않았습니다"
        )
    (build / "cues.json").write_text(json.dumps(cues, ensure_ascii=False, indent=1))
    if sfx is not None:
        (build / "sfx.json").write_text(json.dumps(sfx, ensure_ascii=False, indent=1))
    data = {
        "duration": tl["duration"],
        "fps": tl["fps"],
        "beat": tl["beat"],
        "scenes": tl["scenes"],
        "cues": cues,
        "captions": cap,
    }
    (hf / "data").mkdir(exist_ok=True)
    (hf / "data" / "timeline.js").write_text(
        "// resolve_cues.py가 만든 파일. 직접 고치지 않는다.\nwindow.TL = "
        + json.dumps(data, ensure_ascii=False)
        + ";\n"
    )
    (hf / "index.html").write_text(html)
    if sfx is not None:
        print(f"sfx events {len(sfx['events'])}, sounds {len(sfx['sounds'])}")
    if added:
        print(f"hf/index.html #stage에 클립 속성을 더했습니다: {', '.join(added)}")
    print(
        f"hf/data/timeline.js, hf/index.html duration={tl['duration']:g}s, scenes={len(tl['scenes'])}"
    )


if __name__ == "__main__":
    main()
