"""박자 격자에 놓인 줄에서 장면 경계를 계산하는 공용 함수. 목록 카드(list_card_compose.py)가 잰 줄 시각으로 부른다.

- 장면 컷은 그 장면 첫 줄의 발화 시작과 같은 시각이다(컷과 첫 음절이 같은 박자에 온다)
- 마지막 줄 뒤에 락업 장면 `end`를 박자 위에서 시작하고, 나레이션 끝에서 hold초 뒤에 끝낸다
"""

import json
import math
import re
import sys

# 박자 격자 기본값의 정본. v2의 목록 카드(list_card_compose.py)가 이 값을 읽는다
GRID = {"bpm": 120, "first_onset": 0.25, "gap_line": 0.18, "gap_scene": 0.30, "hold": 1.6, "end_min": 1.5, "fps": 30}
# 단어가 소리보다 먼저 뜨는 시간(list_card_compose.py가 자막 시작에 쓴다)
PLAN_LEAD = 0.06


def fail(msg):
    sys.exit(f"ERROR: {msg}")


def load_lines(project, text=None):
    """script/lines.json을 읽고 검사한다. text를 주면 디스크 대신 그 내용을 쓴다."""
    path = project / "script" / "lines.json"
    if text is None:
        if not path.exists():
            fail(
                f"{path}가 없습니다. 원고를 먼저 쓰세요(형식은 references/brief-and-script.md)"
            )
        text = path.read_text()
    try:
        lines = json.loads(text)["lines"]
    except (ValueError, KeyError, TypeError) as err:
        fail(f"script/lines.json을 읽지 못했습니다: {err}")
    if not isinstance(lines, list) or not lines:
        fail("script/lines.json에 줄이 하나 이상 있어야 합니다")
    seen_scenes, prev_scene, ids = [], None, set()
    for n, ln in enumerate(lines, 1):
        for key in ("id", "scene", "units"):
            if key not in ln:
                fail(
                    f"{n}번째 줄에 '{key}'가 없습니다. 줄마다 id, scene, units, breaks가 필요합니다"
                )
        if ln["id"] in ids:
            fail(f"줄 id '{ln['id']}'가 겹칩니다")
        ids.add(ln["id"])
        if ln["scene"] == "end":
            fail("장면 id 'end'는 락업 장면용으로 비워 둡니다. 다른 이름을 쓰세요")
        units = ln["units"]
        if not units or any(not (isinstance(u, list) and len(u) == 2) for u in units):
            fail(f"{ln['id']}: units는 [화면 표기, 발화 표기] 쌍의 목록이어야 합니다")
        breaks = ln.get("breaks", [])
        if breaks != sorted(set(breaks)) or any(not 0 < b < len(units) for b in breaks):
            fail(
                f"{ln['id']}: breaks는 1~{len(units) - 1} 사이 오름차순 unit 번호여야 합니다: {breaks}"
            )
        # 선택: marks는 unit 번호(문자열)에 표시 이름(화면 CSS의 m-<이름>)을 적는다
        marks = ln.get("marks", {})
        if not isinstance(marks, dict) or any(
            not (k.isdigit() and int(k) < len(units) and re.fullmatch(r"[a-z][a-z0-9-]*", str(v)))
            for k, v in marks.items()
        ):
            fail(
                f'{ln["id"]}: marks는 {{"unit 번호": "표시 이름"}}이고 번호는 0~{len(units) - 1}, 이름은 소문자입니다: {marks}'
            )
        # 한 장면의 줄은 이어져 있어야 한다. 떨어져 있으면 같은 장면이 두 번 컷된다
        if ln["scene"] != prev_scene:
            if ln["scene"] in seen_scenes:
                fail(
                    f"{ln['id']}: 장면 '{ln['scene']}'의 줄이 떨어져 있습니다. 한 장면의 줄은 연달아 둡니다"
                )
            seen_scenes.append(ln["scene"])
            prev_scene = ln["scene"]
    return lines


def ceil_to(x, grid):
    return math.ceil(x / grid - 1e-9) * grid


def scenes_of(placed, a):
    """배치한 줄(speech_start, speech_end가 있는 기록)에서 장면 경계, 나레이션 끝, 영상 길이를 계산한다.

    장면 컷은 그 장면 첫 줄의 발화 시작이다. v2의 목록 카드(list_card_compose.py)처럼 이미 잰 시각을 가진 쪽도 쓴다."""
    beat = 60 / a.bpm
    scenes = []
    for rec in placed:
        if not scenes or scenes[-1]["id"] != rec["scene"]:
            scenes.append(
                {"id": rec["scene"], "start": rec["speech_start"] if scenes else 0.0}
            )
    narration_end = placed[-1]["speech_end"]
    # 락업은 마지막 음절 뒤 0.2초 이상 띄워 다음 박자에서 시작한다(말꼬리 위로 컷하지 않게)
    end_start = ceil_to(narration_end + 0.2, beat)
    scenes.append({"id": "end", "start": round(end_start, 4)})
    duration = math.ceil((narration_end + a.hold) * a.fps) / a.fps
    duration = round(max(duration, end_start + a.end_min), 4)
    for s, nxt in zip(scenes, scenes[1:] + [{"start": duration}]):
        s["end"] = nxt["start"]
    return scenes, narration_end, duration
