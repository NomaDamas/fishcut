"""통과한 회차의 편집 계획을 만든다. 쓰는 법: plan.py <회차 폴더> <계획.json> readme|site

장면 다섯 개의 길이, 문구, 카메라를 여기서 정한다. `time`은 완성본의 시각을 회차의 시각에 잇는다. 에이전트가 일하는 시간만 빨리 감고
나머지는 실제 빠르기다. README용은 문구와 테두리가 있는 1336x912, 사이트용은 화면만 있는 1600x1000이다.
"""
import json
import os
import sys

take, out, kind = sys.argv[1:4]
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "layout.json"), encoding="utf-8") as file:
    layout = json.load(file)
with open(f"{take}/take.json", encoding="utf-8") as file:
    data = json.load(file)
at = {e["label"]: e["t"] - data["t0"] for e in data["events"] if e["type"] == "mark"}
cam = layout["cameras"]
first, second = sorted([at["captions"], at["photos"]])
wide = [(a + b) / 2 for a, b in zip(cam["ask"], cam["full"])]
fonts = os.path.join(os.environ["DEMO_REPO"], "packages/core/library/fonts")


def keys(rows: list, seconds: float) -> list:
    """장면 안의 초를 0에서 1 사이로 바꾼다."""
    return [[round(row[0] / seconds, 4), *row[1:]] for row in rows]


def shot(seconds: float, caption: str, time: list, camera: list, **more) -> dict:
    return {"take": take, "out": seconds, "caption": caption, "time": keys(time, seconds), "cam": keys(camera, seconds), **more}


undo_from, undo_to = at["undo1"] - 0.35, at["redo3"] + 0.5
play = at["play"] + float(os.environ.get("PLAY_AT", "2.38"))  # 재생을 누르고 이만큼 뒤부터 보인다
shots = [
    shot(2.4, "Ask for a cut.",
         [(0, at["focus"] - 0.25), (1.95, at["typed"]), (2.15, at["sent"]), (2.4, at["sent"] + 0.3)],
         [(0, *cam["ask"]), (2.0, *cam["ask"]), (2.4, *wide)]),
    shot(3.2, "The agent edits the real timeline.",
         [(0, at["sent"] + 0.3), (1.0, first - 0.08), (1.5, first + 0.5), (2.2, second - 0.08), (2.7, second + 0.5), (3.2, at["done"])],
         [(0, *wide), (0.5, *cam["full"]), (3.2, *cam["full"])], clock_from=at["sent"], cursor=False),
    shot(2.4, "Fix anything by hand.",
         [(0, at["hand"] + 0.36), (2.4, at["dropped"] + 0.65)],
         [(0, *cam["full"]), (0.4, *cam["hand"]), (2.4, *cam["hand"])]),
    shot(3.7, "One undo history for both of you.",
         [(0, undo_from), (3.7, undo_to)], [(0, *cam["full"]), (3.7, *cam["full"])], cursor=False),
    shot(4.4, "Cuts land on the words.",
         [(0, play), (4.4, play + 4.4)], [(0, *cam["play"]), (4.4, *cam["play"])], cursor=False),
]

# 되돌리기 장면에 누른 키와 그 키가 옮긴 편집을 적는다.
agent = ["agent: captions", "agent: 6 photos"]
if at["photos"] < at["captions"]:
    agent.reverse()
steps = ["your edit", *reversed(agent)]
rate = 3.7 / (undo_to - undo_from)
pressed = [(at[k] - undo_from) * rate for k in ("undo1", "undo2", "undo3", "redo1", "redo2", "redo3")] + [3.7]
shots[3]["keys"] = [
    [round(t, 3), "⌘Z" if i < 3 else "⇧⌘Z", round(min(0.62, pressed[i + 1] - t - 0.03), 3), [*steps, *reversed(steps)][i]]
    for i, t in enumerate(pressed[:6])
]

plan = {
    "size": [1280, 800] if kind == "readme" else [1600, 1000],
    "fps": 30,
    "view": layout["window"],
    "font": f"{fonts}/Pretendard-Regular.otf",
    "font_bold": f"{fonts}/Pretendard-SemiBold.otf",
    "font_key": "/System/Library/Fonts/SFNS.ttf",
    "crf": 14,
    "key_at": [0.357, 0.315],
    "shots": shots,
}
if kind == "readme":
    plan["stage"] = {"pad": 28, "foot": 84, "radius": 14, "bg": [13, 14, 17], "line": [52, 55, 62],
                     "text": [244, 246, 250, 255], "dim": [150, 156, 168, 255], "size": 34}
else:
    for one in shots:
        del one["caption"]
        one["keys"] = [[*key[:3], ""] for key in one.get("keys", [])]
with open(out, "w", encoding="utf-8") as file:
    json.dump(plan, file, ensure_ascii=False, indent=1)
print(f"에이전트 {at['done'] - at['sent']:.1f}초, 완성본 {sum(s['out'] for s in shots):.1f}초")
