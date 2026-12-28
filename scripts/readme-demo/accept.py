"""한 회차가 시연의 문구대로 나왔는지 판정한다. 쓰는 법: accept.py <회차 폴더>

에이전트는 부탁할 때마다 다르게 편집한다. 아래를 모두 지킨 회차만 쓴다.
- 사진 여섯 장이 놓였고, 재생 장면에 나오는 컷이 모두 어떤 단어의 시작에서 0.075초 안에 있다.
- 에이전트가 45초 안에 끝났고, 자막과 사진이 0.8초 넘게 떨어져 들어왔다(두 번 취소하는 장면이 되려면 편집이 둘이어야 한다).
- 되돌리기 세 번이 사람의 편집, 에이전트의 두 편집을 차례로 없애고, 다시 실행 세 번이 그대로 되살린다.

사진이 그 단어와 어울리는지는 판정하지 않는다. 출력에 나온 단어를 보고 사람이 고른다.
"""
import json
import os
import subprocess
import sys

TOLERANCE = 0.075
PLAYED = 6.95  # 재생 장면이 보이는 나레이션의 끝(초). 이 뒤의 숫자 단어는 시각이 소리보다 늦다(#2511).


def document() -> dict:
    command = [os.environ["DEMO_REPO"] + "/fishcut", "show", "--doc", "--project", os.environ["DEMO_PROJECT"], "--json"]
    answer = json.loads(subprocess.run(command, capture_output=True, text=True, check=True).stdout)
    return answer.get("doc") or answer


def main(folder: str) -> int:
    with open(f"{folder}/take.json", encoding="utf-8") as file:
        take = json.load(file)
    marks = {e["label"]: e["t"] - take["t0"] for e in take["events"] if e["type"] == "mark"}
    states = {e["label"].removesuffix("-state"): e["state"] for e in take["events"] if e.get("state")}
    if "end" not in marks or not {"captions", "photos"} <= marks.keys():
        print(os.path.basename(folder), "NO 끝까지 찍지 못했다")
        return 1

    doc = document()
    names = {a["id"]: a.get("name", "?") for a in doc["assets"]}
    screen = next(t for t in doc["tracks"] if t["id"] == "trk_screen")["segments"]
    cuts = sorted((s["at_us"] / 1e6, names[s["asset_id"]]) for s in screen)
    words = [(w["start_us"] / 1e6, w["text"].strip(".,")) for line in doc["script"]["lines"] for w in line["words"]]
    turn = marks["done"] - marks["sent"]
    gap = abs(marks["photos"] - marks["captions"])

    why = []
    if len(screen) != 6:
        why.append(f"사진 {len(screen)}장")
    shown = []
    for at, photo in cuts:
        start, word = min(words, key=lambda w: abs(w[0] - at))
        shown.append(f'{photo} {at:.3f} "{word}"')
        if 0.2 < at < PLAYED and abs(start - at) > TOLERANCE:
            why.append(f"{photo} 컷이 단어의 시작이 아님")
    if turn > 45:
        why.append("느림")
    if gap < 0.8:
        why.append("편집이 하나로 들어옴")

    count = {k: (s["text"], s["image"]) for k, s in states.items()}
    moved, back = states["dropped"], states["undo1"]
    if moved["y"] == back["y"] or count["undo1"] != count["dropped"]:
        why.append("첫 되돌리기가 사람의 편집을 없애지 않음")
    if 0 not in count["undo2"] or count["undo2"] == (0, 0) or count["undo3"] != (0, 0):
        why.append(f"에이전트 편집 되돌리기 {count['undo2']} {count['undo3']}")
    if [states[k] for k in ("redo1", "redo2", "redo3")] != [states["undo2"], back, moved]:
        why.append("다시 실행이 같은 상태를 되살리지 않음")

    print(f"{os.path.basename(folder)} {turn:.1f}초 자막 {moved['text']}개", "NO " + "; ".join(why) if why else "OK")
    print("  " + "\n  ".join(shown))
    return 1 if why else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1].rstrip("/")))
