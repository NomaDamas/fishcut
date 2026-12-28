# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["pillow"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""list-card 화면 틀(packages/core/templates/frames/list-card.json)의 목록 입력을 화면 데이터, 큐 식, 효과음, 카드 영상으로 바꾼다.

    python3 packages/core/providers/visual/hyperframes/python/list_card.py prepare --project <기존 모양 프로젝트>
    uv run packages/core/providers/visual/hyperframes/python/list_card.py video --project <기존 모양 프로젝트> [--dry-run]

입력은 프로젝트의 script/list.json(제목, 항목, 훅 컷, 엔딩 미니 카드, 댓글 CTA)과 script/lines.json이다.

prepare: 원고만 있으면 돈다(음성 전).
  - hf/data/list.js       window.LIST: 배치 수치(LAYOUT), 제목, 목록 이름, CTA 단어. 화면 코드(scenes.js)가 읽는다
  - script/cues.json      rows(이름 등장), cards(카드 와이프), hook(훅 컷), cta(엔딩 편집점과 CTA 단어) 네 묶음을 식으로 다시 쓴다.
                          다른 키는 그대로 둔다. 식은 resolve_cues.py가 정렬된 단어 시각(build/captions.json)으로 푼다
  - script/sfx.json       note가 "list-card:"로 시작하는 이벤트만 다시 쓴다(훅 컷 tick, 와이프 whoosh/click, 엔딩 whoosh,
                          키워드 ding). 다른 이벤트와 소리는 그대로 둔다
video: resolve_cues.py 뒤에 돈다. build/cues.json과 build/timeline.json의 시각으로 hf/assets/video/main.mp4를 굽는다.
  회색 판(카드 자리 구멍과 그림자), 항목 카드(줄 시작에서 0.1초 wipeleft), 훅 컷, 검정 엔딩과 미니 카드 3x2.
  컷은 그 시각 다음 첫 프레임(올림)이다. 카드 에셋은 프로젝트가 준비한다(packages/core/templates/compositions/list-card/assets/cards/README.md)

배치 수치의 정본은 아래 LAYOUT이다. 글자 안전 영역의 정본은 safe-zones.json이고 page_data가 layout.safe로 싣는다. CSS는 list.js로 받은 값만 쓴다.
"""

import argparse
import json
import math
import pathlib
import re
import subprocess
import sys

sys.path.append(str(pathlib.Path(__file__).resolve().parent))
import safe_area  # noqa: E402  글자 안전 영역(인스타)의 정본은 safe-zones.json 하나
import os

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
FFPROBE = os.environ.get("FISHCUT_FFPROBE") or "FISHCUT_FFPROBE is not set"

LAYOUT = {
    "width": 1080,
    "height": 1920,
    "fps": 30,
    "bg": [241, 241, 240],
    # 카드 칸(x, y, 폭, 높이)과 모서리. 카드 에셋은 CARD_SOURCE 크기로 맞춘 뒤 이 칸으로 줄인다
    "card": [455, 590, 505, 840],
    "card_radius": 12,
    "card_source": [1010, 1680],
    # 번호 목록: 행 높이 80, 왼쪽 60, 폭 385. 행 수가 10보다 적으면 카드 칸 세로 가운데에 놓는다
    "list": {"left": 60, "width": 385, "row": 80, "min": 3, "max": 10},
    "title_top": 290,
    "caption_top": 1450,
    # 엔딩 미니 카드 3x2(왼쪽 위 좌표)와 CTA 띠(미니 카드 두 줄 사이)
    "end": {"x": [60, 365, 670], "y": [300, 1215], "w": 290, "h": 320, "bg": [11, 11, 11], "cta": [620, 1215]},
    "wipe": 0.1,
}
REVEAL_LEAD = 0.1  # 이름이 줄 시작(또는 이름 단어)보다 먼저 뜨는 초
NOTE = "list-card:"
SOUNDS = {"tick": {"synth": "tick"}, "whoosh": {"synth": "whoosh"}, "click": {"synth": "click"}, "ding": {"synth": "ding"}}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp"}
TOP_KEYS = {"title", "items", "hook", "cta", "ending", "reveal"}


class ListCardError(Exception):
    pass


def norm(s):
    """resolve_cues.norm과 같은 규칙. 큐 식의 글자가 자막 unit과 맞는지 미리 본다."""
    return re.sub(r"[\s,.!?\"'“”‘’/·:;()\[\]-]", "", s.lower())


def segments(text, where):
    """'*Claude Code* 쓴다면' -> [{"t": "Claude Code", "a": True}, {"t": " 쓴다면", "a": False}]. *로 감싼 곳이 강조다."""
    if not isinstance(text, str) or not text.strip():
        raise ListCardError(f"{where}: 비어 있지 않은 문자열이어야 합니다")
    parts = text.split("*")
    if len(parts) % 2 == 0:
        raise ListCardError(f"{where}: 강조 표시 *가 짝이 맞지 않습니다: {text!r}")
    return [{"t": p, "a": i % 2 == 1} for i, p in enumerate(parts) if p]


def rel_path(project, value, where):
    if not isinstance(value, str) or not value:
        raise ListCardError(f"{where}: 프로젝트 안의 파일 경로여야 합니다")
    p = pathlib.PurePosixPath(value)
    if p.is_absolute() or ".." in p.parts:
        raise ListCardError(f"{where}: 프로젝트 안의 상대 경로여야 합니다: {value}")
    return project / value


def number(v, where, low=0.0, high=None):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < low or (high is not None and v > high):
        span = f"{low} 이상" + (f" {high} 이하" if high is not None else "")
        raise ListCardError(f"{where}: {span}의 숫자여야 합니다: {v!r}")
    return float(v)


def load_lines(project):
    path = project / "script" / "lines.json"
    try:
        lines = json.loads(path.read_text(encoding="utf-8"))["lines"]
    except (OSError, ValueError, KeyError, TypeError) as err:
        raise ListCardError(f"{path}: 원고를 읽지 못했습니다({err})") from None
    return lines


def source_ref(project, entry, n_items, where, items=None):
    """훅 컷과 엔딩 칸의 에셋: {"item": 번호} 또는 {"card": 경로} 중 하나."""
    if not isinstance(entry, dict):
        raise ListCardError(f"{where}: 객체여야 합니다")
    has_item, has_card = "item" in entry, "card" in entry
    if has_item == has_card:
        raise ListCardError(f'{where}: "item"(항목 번호)과 "card"(에셋 경로) 가운데 하나만 적습니다')
    if has_item:
        k = entry["item"]
        if isinstance(k, bool) or not isinstance(k, int) or not 1 <= k <= n_items:
            raise ListCardError(f"{where}.item: 1~{n_items}의 항목 번호여야 합니다: {k!r}")
        return {"item": k}
    return {"card": rel_path(project, entry["card"], f"{where}.card")}


def load_spec(project, lines=None):
    """script/list.json을 읽어 검사하고 정리한 값을 돌려준다. 잘못된 곳은 ListCardError로 한 번에 하나씩 알린다."""
    project = pathlib.Path(project)
    path = project / "script" / "list.json"
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise ListCardError(f"{path}: 읽지 못했습니다({err})") from None
    if not isinstance(raw, dict):
        raise ListCardError(f"{path}: 객체여야 합니다")
    unknown = sorted(k for k in raw if k not in TOP_KEYS and not k.startswith("_"))
    if unknown:
        raise ListCardError(f"list.json: 모르는 키 {unknown}. 쓸 수 있는 키: {sorted(TOP_KEYS)}")
    lines = load_lines(project) if lines is None else lines
    by_id = {ln.get("id"): ln for ln in lines if isinstance(ln, dict)}
    order = [ln.get("id") for ln in lines if isinstance(ln, dict)]

    title = raw.get("title")
    if not isinstance(title, dict) or not isinstance(title.get("lines"), list) or not 1 <= len(title["lines"]) <= 2:
        raise ListCardError('list.json title: {"lines": [한두 줄], "sub": "둘째 줄"} 모양이어야 합니다')
    title_lines = [segments(t, f"title.lines[{i}]") for i, t in enumerate(title["lines"])]

    items = raw.get("items")
    lo, hi = LAYOUT["list"]["min"], LAYOUT["list"]["max"]
    if not isinstance(items, list) or not lo <= len(items) <= hi:
        raise ListCardError(f"list.json items: 항목 {lo}~{hi}개의 목록이어야 합니다")
    out_items, last = [], -1
    for i, it in enumerate(items, 1):
        where = f"items[{i}]"
        if not isinstance(it, dict):
            raise ListCardError(f"{where}: 객체여야 합니다")
        name = it.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ListCardError(f"{where}.name: 화면에 보일 이름이 필요합니다")
        line = it.get("line")
        if line not in by_id:
            raise ListCardError(f"{where}.line: 원고에 없는 줄 {line!r}. 줄: {', '.join(map(str, order))}")
        if order.index(line) <= last:
            raise ListCardError(f"{where}.line: 항목 줄은 원고 순서대로 하나씩이어야 합니다({line})")
        last = order.index(line)
        out_items.append({
            "name": name,
            "line": line,
            "card": rel_path(project, it.get("card"), f"{where}.card"),
            "offset": number(it.get("offset", 0), f"{where}.offset"),
            "word": it.get("word"),
        })
        if it.get("word") is not None and (not isinstance(it["word"], str) or not it["word"].strip()):
            raise ListCardError(f"{where}.word: 이름을 말하는 단어(문자열)여야 합니다")
    n = len(out_items)
    sub = title.get("sub", "")
    if not isinstance(sub, str):
        raise ListCardError("list.json title.sub: 문자열이어야 합니다")
    sub_parts = []
    for i, part in enumerate(sub.split("{n}")):
        if i:
            sub_parts.append({"t": str(n), "n": True})
        if part:
            sub_parts.append({"t": part})

    reveal = raw.get("reveal", "line")
    if reveal not in ("line", "name"):
        raise ListCardError('list.json reveal: "line"(줄 시작에 이름 등장) 또는 "name"(이름을 말할 때)이어야 합니다')

    cta = raw.get("cta")
    if not isinstance(cta, dict) or not isinstance(cta.get("lines"), list) or not 1 <= len(cta["lines"]) <= 4:
        raise ListCardError('list.json cta: {"lines": [화면에 쌓을 1~4줄]} 모양이어야 합니다')
    cta_line = cta.get("line")
    if cta_line is None:
        found = [ln["id"] for ln in lines if isinstance(ln, dict) and ln.get("scene") == "cta"]
        if len(found) != 1:
            raise ListCardError('list.json cta.line: 장면이 "cta"인 줄이 하나가 아니라 직접 적어야 합니다')
        cta_line = found[0]
    if cta_line not in by_id or order.index(cta_line) <= last:
        raise ListCardError(f"list.json cta.line: 마지막 항목 뒤의 원고 줄이어야 합니다: {cta_line!r}")
    cta_scene = by_id[cta_line].get("scene")
    if not isinstance(cta_scene, str) or not cta_scene:
        raise ListCardError(f"lines.json {cta_line}: scene이 없습니다")
    cta_words = []
    for i, text in enumerate(cta["lines"]):
        row = []
        for seg in segments(text, f"cta.lines[{i}]"):
            for word in seg["t"].split():
                row.append({"t": word, "key": seg["a"]})
        if not row:
            raise ListCardError(f"cta.lines[{i}]: 단어가 없습니다")
        cta_words.append(row)

    hook = raw.get("hook", {"cuts": [{"item": 1}]})
    cuts = hook.get("cuts") if isinstance(hook, dict) else None
    if not isinstance(cuts, list) or not cuts:
        raise ListCardError('list.json hook: {"cuts": [첫 컷, ...]} 모양이어야 합니다')
    out_cuts = []
    for i, c in enumerate(cuts, 1):
        where = f"hook.cuts[{i}]"
        ref = source_ref(project, c, n, where)
        if i == 1 and "at" in c:
            raise ListCardError(f"{where}: 첫 컷은 0초에 시작하므로 at을 적지 않습니다")
        if i > 1 and (not isinstance(c.get("at"), (str, int, float)) or isinstance(c.get("at"), bool)):
            raise ListCardError(f'{where}.at: 컷 시각 식이 필요합니다(예: "L1:꼭", "L1:꼭 + 0.45")')
        out_cuts.append({**ref, "at": 0 if i == 1 else c["at"], "offset": number(c.get("offset", 0), f"{where}.offset")})

    ending = raw.get("ending")
    cells = len(LAYOUT["end"]["x"]) * len(LAYOUT["end"]["y"])
    if ending is None:
        ending = [{"item": (k % n) + 1} for k in range(cells)]
    if not isinstance(ending, list) or len(ending) != cells:
        raise ListCardError(f"list.json ending: 미니 카드 {cells}칸의 목록이어야 합니다")
    out_end = []
    for i, e in enumerate(ending, 1):
        where = f"ending[{i}]"
        ref = source_ref(project, e, n, where)
        out_end.append({
            **ref,
            "offset": number(e.get("offset", 0), f"{where}.offset"),
            "top": number(e.get("top", 0), f"{where}.top", 0.0, 1.0),
            "length": number(e["length"], f"{where}.length", 0.1) if "length" in e else None,
        })
    return {
        "title": title_lines,
        "sub": sub_parts,
        "items": out_items,
        "reveal": reveal,
        "cta": {"line": cta_line, "scene": cta_scene, "rows": cta_words},
        "hook": out_cuts,
        "ending": out_end,
    }


def display_units(line):
    return [u[0] if isinstance(u, list) else str(u) for u in line.get("units", [])]


def word_ref(line_id, units, text, nth=1, where=""):
    """줄 line_id에서 text로 시작하는 nth번째 unit을 가리키는 큐 항. 원고에 없으면 지금 알린다."""
    key = norm(text)
    if not key:
        raise ListCardError(f"{where}: 글자가 없어 시각을 찾을 수 없습니다: {text!r}")
    hits = [u for u in units if norm(u).startswith(key)]
    if len(hits) < nth:
        raise ListCardError(f"{where}: {line_id}에 '{text}'로 시작하는 단어가 없습니다. 이 줄: {' / '.join(units)}")
    return f"{line_id}:{text.strip()}" + (f"#{nth}" if nth > 1 else "")


def cue_spec(spec, lines):
    """script/cues.json에 넣을 네 묶음. 시각은 모두 식이고 resolve_cues.py가 자막 단어 시각으로 푼다."""
    by_id = {ln["id"]: ln for ln in lines}
    rows, cards = {}, {}
    for k, it in enumerate(spec["items"], 1):
        units = display_units(by_id[it["line"]])
        if not units:
            raise ListCardError(f"lines.json {it['line']}: units가 비어 있습니다")
        start = word_ref(it["line"], units, units[0], where=f"items[{k}]")
        # 카드 와이프는 줄 첫 단어의 자막 시각에 출발한다. 0.1, 0.2초 앞당긴 판은 채택본(KO r10, EN r1)과 더 멀었다
        cards[f"c{k}"] = start
        if spec["reveal"] == "name":
            name = it["word"] or it["name"].split()[0]
            rows[f"r{k}"] = f"{word_ref(it['line'], units, name, where=f'items[{k}].name')} - {REVEAL_LEAD}"
        else:
            rows[f"r{k}"] = f"{start} - {REVEAL_LEAD}"
    hook = {f"h{k}": c["at"] for k, c in enumerate(spec["hook"], 1)}
    cta = {"cut": f"@{spec['cta']['scene']}"}
    units = display_units(by_id[spec["cta"]["line"]])
    seen = {}
    k = 0
    for row in spec["cta"]["rows"]:
        for w in row:
            k += 1
            key = norm(w["t"])
            seen[key] = seen.get(key, 0) + 1
            cta[f"w{k}"] = word_ref(spec["cta"]["line"], units, w["t"], seen[key], f"cta 단어 {w['t']!r}")
    return {"rows": rows, "cards": cards, "hook": hook, "cta": cta}


def sfx_events(spec):
    """훅 컷 tick, 카드 와이프 whoosh/click 번갈아, 엔딩 whoosh, 키워드 ding. note 머리의 list-card:가 이 파일이 쓴 표시다."""
    ev = [{"sound": "tick", "at": f"hook.h{k}", "db": -34, "note": f"{NOTE} 훅 컷 {k}"} for k in range(2, len(spec["hook"]) + 1)]
    for k in range(1, len(spec["items"]) + 1):
        sound, db = ("whoosh", -22) if k % 2 else ("click", -22)
        ev.append({"sound": sound, "at": f"cards.c{k}", "db": db, "note": f"{NOTE} {k}번 와이프"})
    ev.append({"sound": "whoosh", "at": "cta.cut", "db": -19, "note": f"{NOTE} 엔딩 편집점"})
    words = [w for row in spec["cta"]["rows"] for w in row]
    key = next((i for i, w in enumerate(words, 1) if w["key"]), None)
    if key is not None:
        ev.append({"sound": "ding", "at": f"cta.w{key}", "db": -20, "note": f"{NOTE} 키워드 {words[key - 1]['t']}"})
    return ev


def list_top(n):
    lay = LAYOUT["list"]
    _, y, _, h = LAYOUT["card"]
    return y + (h - n * lay["row"]) // 2


def page_data(spec):
    """hf/data/list.js의 window.LIST. 화면 코드는 이 값만 보고 제목, 목록, CTA를 그린다."""
    n = len(spec["items"])
    k = 0
    cta = []
    for row in spec["cta"]["rows"]:
        out = []
        for w in row:
            k += 1
            out.append({"id": f"w{k}", "t": w["t"], "key": w["key"]})
        cta.append(out)
    left, _, right, _ = safe_area.platform_rect("instagram")
    return {
        "layout": {**LAYOUT, "list_top": list_top(n), "safe": {"left": left, "right": safe_area.PORTRAIT_SIZE[0] - right}},
        "title": spec["title"],
        "sub": spec["sub"],
        "items": [{"id": f"r{k}", "name": it["name"]} for k, it in enumerate(spec["items"], 1)],
        "cta": cta,
    }


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8")


def prepare(project):
    project = pathlib.Path(project)
    lines = load_lines(project)
    spec = load_spec(project, lines)
    cues_new = cue_spec(spec, lines)
    cues_path = project / "script" / "cues.json"
    cues = json.loads(cues_path.read_text(encoding="utf-8")) if cues_path.exists() else {}
    if not isinstance(cues, dict):
        raise ListCardError(f"{cues_path}: 객체여야 합니다")
    # 예전 판의 묶음 이름(list)은 rows로 바뀌었으므로 남기지 않는다
    cues = {**cues_new, **{k: v for k, v in cues.items() if k not in cues_new and k != "list"}}
    sfx_path = project / "script" / "sfx.json"
    sfx = json.loads(sfx_path.read_text(encoding="utf-8")) if sfx_path.exists() else {}
    if not isinstance(sfx, dict):
        raise ListCardError(f"{sfx_path}: 객체여야 합니다")
    sounds = {**SOUNDS, **sfx.get("sounds", {})}
    keep = [e for e in sfx.get("events", []) if not str(e.get("note", "")).startswith(NOTE)]
    data = page_data(spec)
    write_json(cues_path, cues)
    write_json(sfx_path, {**sfx, "sounds": sounds, "events": sfx_events(spec) + keep})
    out = project / "hf" / "data" / "list.js"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        "// list_card.py prepare가 script/list.json에서 만든 파일. 직접 고치지 않는다.\nwindow.LIST = "
        + json.dumps(data, ensure_ascii=False)
        + ";\n",
        encoding="utf-8",
    )
    print(f"items {len(spec['items'])}, list top {data['layout']['list_top']}, hook cuts {len(spec['hook'])}, "
          f"cta words {sum(len(r) for r in data['cta'])}, reveal {spec['reveal']}")
    print(f"wrote {out.relative_to(project)}, {cues_path.relative_to(project)}, {sfx_path.relative_to(project)}")
    return spec


def frame_at(t, fps):
    """그 시각 다음 첫 프레임. 부동소수 오차로 정확한 프레임 시각이 한 프레임 밀리지 않게 반올림 뒤 올린다."""
    return math.ceil(round(t * fps, 6))


def plan_video(spec, cues, duration):
    """build/cues.json의 시각에서 프레임 계획을 만든다. 영상을 만들지 않고 검사와 테스트에 쓴다."""
    fps, wipe = LAYOUT["fps"], LAYOUT["wipe"]
    try:
        card_t = [cues["cards"][f"c{k}"] for k in range(1, len(spec["items"]) + 1)]
        hook_t = [cues["hook"][f"h{k}"] for k in range(1, len(spec["hook"]) + 1)]
        cut_t = cues["cta"]["cut"]
    except (KeyError, TypeError) as err:
        raise ListCardError(f"build/cues.json에 list-card 큐 {err}가 없습니다. list_card.py prepare 뒤 resolve_cues.py를 돌리세요") from None
    cards = [frame_at(t, fps) for t in card_t]
    end = frame_at(cut_t, fps)
    total = frame_at(duration, fps)
    for k in range(1, len(cards)):
        if cards[k] <= cards[k - 1]:
            raise ListCardError(f"항목 {k + 1}의 카드 컷({card_t[k]}초)이 앞 항목보다 늦지 않습니다")
    if end <= cards[-1]:
        raise ListCardError(f"엔딩 편집점({cut_t}초)이 마지막 항목 카드보다 늦지 않습니다")
    if total <= end:
        raise ListCardError(f"엔딩 편집점({cut_t}초)이 영상 끝({duration}초)보다 늦지 않습니다")
    hooks = [0] + [frame_at(t, fps) for t in hook_t[1:]]
    bounds = hooks + [cards[0]]
    for k in range(1, len(bounds)):
        if bounds[k] <= bounds[k - 1]:
            what = "첫 항목 카드" if k == len(bounds) - 1 else f"훅 컷 {k + 1}"
            raise ListCardError(f"{what}이 앞 컷보다 늦지 않습니다(프레임 {bounds[k - 1]} -> {bounds[k]})")
    segs = []
    for k, f in enumerate(cards):
        nxt = cards[k + 1] if k + 1 < len(cards) else end
        segs.append({"item": k + 1, "start": f, "frames": nxt - f, "seconds": (nxt - f) / fps + wipe + 2 / fps})
    hook = [{"index": k + 1, "start": bounds[k], "frames": bounds[k + 1] - bounds[k]} for k in range(len(hooks))]
    return {"fps": fps, "cards": segs, "hook": hook, "end": end, "total": total}


# ---------------------------------------------------------------- 영상(ffmpeg, Pillow)

ENC = ["-c:v", "libx264", "-crf", "12", "-preset", "fast", "-pix_fmt", "yuv420p"]


def ff(*args):
    subprocess.run([FFMPEG, "-nostdin", "-v", "error", "-y", *map(str, args)], check=True)


def fit(w, h):
    return f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h}"


def clip(src, start, seconds, out, w, h, fps, frames=None):
    """에셋 하나를 카드 크기(w x h), fps로 맞춰 자른다. 에셋이 짧으면 끝 프레임을 잡아 둔다. 그림은 멈춘 화면이다."""
    if not src.is_file():
        raise ListCardError(f"카드 에셋이 없습니다: {src}")
    pre = ["-loop", "1"] if src.suffix.lower() in IMAGE_EXT else ["-ss", f"{start:.4f}"]
    vf = f"{fit(w, h)},fps={fps},tpad=stop_mode=clone:stop_duration={seconds + 1:.3f},setsar=1"
    span = ["-frames:v", frames] if frames is not None else ["-t", f"{seconds:.4f}"]
    ff(*pre, "-i", src, "-an", "-vf", vf, *span, *ENC, "-r", fps, out)


def plates(work):
    """카드 자리가 뚫린 회색 판(그림자 포함)과 미니 카드 구멍 6개가 뚫린 검정 엔딩 판."""
    from PIL import Image, ImageDraw, ImageFilter

    W, H = LAYOUT["width"], LAYOUT["height"]
    x, y, w, h = LAYOUT["card"]
    r = LAYOUT["card_radius"]
    sh = Image.new("L", (W, H), 0)
    ImageDraw.Draw(sh).rounded_rectangle((x, y + 24, x + w, y + h + 24), r, fill=round(255 * 0.28))
    sh = sh.filter(ImageFilter.GaussianBlur(22))
    bg = tuple(LAYOUT["bg"])
    frame = Image.composite(Image.new("RGBA", (W, H), (0, 0, 0, 255)), Image.new("RGBA", (W, H), (*bg, 255)), sh)
    hole = Image.new("L", (W * 2, H * 2), 255)
    ImageDraw.Draw(hole).rounded_rectangle((x * 2, y * 2, (x + w) * 2, (y + h) * 2), r * 2, fill=0)
    frame.putalpha(hole.resize((W, H), Image.LANCZOS))
    frame.save(work / "frame.png")
    e = LAYOUT["end"]
    end = Image.new("L", (W * 2, H * 2), 255)
    dr = ImageDraw.Draw(end)
    for my in e["y"]:
        for mx in e["x"]:
            dr.rounded_rectangle((mx * 2, my * 2, (mx + e["w"]) * 2, (my + e["h"]) * 2), 20, fill=0)
    plate = Image.new("RGBA", (W, H), (*e["bg"], 255))
    plate.putalpha(end.resize((W, H), Image.LANCZOS))
    plate.save(work / "end_plate.png")


def hexcolor(rgb):
    return "0x" + "".join(f"{c:02x}" for c in rgb)


def video(project, dry_run=False):
    project = pathlib.Path(project)
    lines = load_lines(project)
    spec = load_spec(project, lines)
    build = project / "build"
    for p, step in ((build / "cues.json", "resolve_cues.py"), (build / "timeline.json", "list_card_compose.py")):
        if not p.is_file():
            raise ListCardError(f"{p}가 없습니다. {step}를 먼저 돌리세요")
    cues = json.loads((build / "cues.json").read_text(encoding="utf-8"))
    duration = json.loads((build / "timeline.json").read_text(encoding="utf-8"))["duration"]
    plan = plan_video(spec, cues, duration)
    fps = plan["fps"]
    for h in plan["hook"]:
        print(f"hook {h['index']}: {h['start'] / fps:7.3f}s  {h['frames']} frames")
    for s in plan["cards"]:
        print(f"card {s['item']:2d} {spec['items'][s['item'] - 1]['name']}: {s['start'] / fps:7.3f}s  {s['frames']} frames")
    print(f"ending cut {plan['end'] / fps:.3f}s, video {plan['total'] / fps:.3f}s")
    if dry_run:
        return plan
    for it in spec["items"]:
        if not it["card"].is_file():
            raise ListCardError(f"카드 에셋이 없습니다: {it['card']}")
    work = build / "list-card"
    work.mkdir(parents=True, exist_ok=True)
    cw, ch = LAYOUT["card_source"]
    wipe = LAYOUT["wipe"]
    # 항목 카드: 줄 시작부터 다음 항목까지(와이프 겹침 포함)
    for s in plan["cards"]:
        it = spec["items"][s["item"] - 1]
        clip(it["card"], it["offset"], s["seconds"], work / f"item{s['item']}.mp4", cw, ch, fps)
    # 훅: 0초부터 첫 항목 카드까지 컷을 잇는다
    parts = []
    for h, cut in zip(plan["hook"], spec["hook"]):
        src, base = (spec["items"][cut["item"] - 1]["card"], spec["items"][cut["item"] - 1]["offset"]) if "item" in cut else (cut["card"], 0.0)
        out = work / f"hook{h['index']}.mp4"
        clip(src, base + cut["offset"], h["frames"] / fps, out, cw, ch, fps, frames=h["frames"])
        parts.append(out)
    (work / "hook.txt").write_text("".join(f"file '{p.resolve()}'\n" for p in parts), encoding="utf-8")
    ff("-f", "concat", "-safe", 0, "-i", work / "hook.txt", "-vf", f"tpad=stop_mode=clone:stop_duration={wipe + 0.1}",
       *ENC, "-r", fps, work / "hook.mp4")
    names = ["hook"] + [f"item{s['item']}" for s in plan["cards"]]
    inputs, chain, prev = [], [], "0:v"
    for n in names:
        inputs += ["-i", work / f"{n}.mp4"]
    for i, s in enumerate(plan["cards"], 1):
        chain.append(f"[{prev}][{i}:v]xfade=transition=wipeleft:duration={wipe}:offset={s['start'] / fps:.5f}[x{i}]")
        prev = f"x{i}"
    cut = plan["end"] / fps
    ff(*inputs, "-filter_complex", ";".join(chain), "-map", f"[{prev}]", "-t", f"{cut:.5f}", *ENC, "-r", fps, work / "cards.mp4")
    plates(work)
    x, y, w, h = LAYOUT["card"]
    ff("-i", work / "cards.mp4", "-loop", 1, "-i", work / "frame.png", "-filter_complex",
       f"color=c={hexcolor(LAYOUT['bg'])}:s={LAYOUT['width']}x{LAYOUT['height']}:r={fps}:d={cut:.5f}[b];"
       f"[0:v]scale={w}:{h}:flags=lanczos,setsar=1[c];[b][c]overlay={x}:{y}:shortest=1[m];[m][1:v]overlay=0:0:shortest=1[v]",
       "-map", "[v]", "-t", f"{cut:.5f}", *ENC, "-r", fps, work / "body.mp4")
    # 엔딩: 미니 카드 6칸이 에셋을 되풀이한다
    e = LAYOUT["end"]
    tail = (plan["total"] - plan["end"]) / fps
    inputs, chain = [], []
    for i, cell in enumerate(spec["ending"]):
        # 칸은 에셋을 length초만큼 잘라 되풀이한다. 기본은 항목 카드 한 바퀴, 경로로 준 에셋은 엔딩 길이 전체
        if "item" in cell:
            src, start = work / f"item{cell['item']}.mp4", cell["offset"]
            length = cell["length"] or max(0.1, plan["cards"][cell["item"] - 1]["seconds"] - start)
        else:
            src, start = cell["card"], cell["offset"]
            length = cell["length"] or tail
        loop = work / f"mini{i + 1}.mp4"
        clip(src, start, length, loop, cw, ch, fps)
        inputs += ["-stream_loop", "-1", "-i", loop]
        chain.append(f"[{i}:v]scale={e['w']}:-2:flags=lanczos,crop={e['w']}:{e['h']}:0:(ih-{e['h']})*{cell['top']},"
                     f"setsar=1,trim=duration={tail:.4f},setpts=PTS-STARTPTS[m{i}]")
    inputs += ["-loop", "1", "-i", work / "end_plate.png"]
    base = f"color=c={hexcolor(e['bg'])}:s={LAYOUT['width']}x{LAYOUT['height']}:r={fps}:d={tail:.4f}[b0]"
    cur, k = "b0", 0
    for my in e["y"]:
        for mx in e["x"]:
            chain.append(f"[{cur}][m{k}]overlay={mx}:{my}:eof_action=repeat[b{k + 1}]")
            cur, k = f"b{k + 1}", k + 1
    chain.append(f"[{cur}][{len(spec['ending'])}:v]overlay=0:0:shortest=1[v]")
    ff(*inputs, "-filter_complex", ";".join([base, *chain]), "-map", "[v]", "-t", f"{tail:.4f}", *ENC, "-r", fps, work / "end.mp4")
    (work / "main.txt").write_text(f"file '{(work / 'body.mp4').resolve()}'\nfile '{(work / 'end.mp4').resolve()}'\n", encoding="utf-8")
    out = project / "hf" / "assets" / "video" / "main.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)
    ff("-f", "concat", "-safe", 0, "-i", work / "main.txt", "-c:v", "libx264", "-crf", "15", "-preset", "medium",
       "-pix_fmt", "yuv420p", "-r", fps, "-g", "15", "-movflags", "+faststart", out)
    print(f"wrote {out.relative_to(project)}")
    return plan


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("prepare", "video"))
    ap.add_argument("--project", default=".", help="쇼츠 프로젝트 폴더(기본: 현재 폴더)")
    ap.add_argument("--dry-run", action="store_true", help="video: 프레임 계획만 출력하고 영상을 만들지 않는다")
    a = ap.parse_args(argv)
    project = pathlib.Path(a.project).resolve()
    try:
        if a.command == "prepare":
            prepare(project)
        else:
            video(project, a.dry_run)
    except ListCardError as err:
        sys.exit(f"ERROR: {err}")
    except subprocess.CalledProcessError as err:
        sys.exit(f"ERROR: ffmpeg가 실패했습니다: {' '.join(map(str, err.cmd[:6]))} ...")
    return 0


if __name__ == "__main__":
    sys.exit(main())
