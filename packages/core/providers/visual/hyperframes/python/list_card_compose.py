#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["numpy", "soundfile"]
#
# [tool.uv]
# exclude-newer = "2026-09-24T00:00:00Z"
# ///
"""v2의 list-card 컴포지션 폴더를 만든다(파일만 주고받는 shim).

    uv run packages/core/providers/visual/hyperframes/python/list_card_compose.py --request request.json

Fishcut 데몬의 `composition.build` 작업이 부른다(apps/server/src/composition-work.ts). 문서는 보지 않는다. 요청
JSON은 평범한 칸만 가진다:

    repo            저장소 루트(절대 경로). 스타터를 여기서 읽는다(기존 스크립트는 이 파일 옆에 있다)
    starter         화면 틀의 스타터 폴더(저장소 기준, 예: packages/core/templates/compositions/list-card)
    project         입력 폴더(절대 경로). script/list.json, script/lines.json, assets/cards/가 있다
    out             컴포지션을 쓸 폴더(절대 경로, 없거나 비어 있다)
    work            작업 폴더(절대 경로)
    lines           [{id, start, end, words: [{start, end}]}] 줄마다 잰 시각(초). 줄 순서는 lines.json과 같다
    title           index.html의 {{TITLE}}
    narration       선택. 나레이션 파일(절대 경로). 있으면 효과음 크기를 기존 믹스처럼 나레이션을 맞춘 만큼 키운다
    gsap            선택. GSAP 파일 경로(생략하면 new_project.py가 HyperFrames 설치에서 먼저 찾는다)

하는 일은 기존 순서 그대로다(배치 수치와 큐 식은 기존 스크립트가 정본이고 여기에 다시 쓰지 않는다):
  1. 스타터, 글꼴, GSAP을 작업 폴더의 기존 모양 프로젝트로 복사(new_project.py의 함수)
  2. 잰 시각으로 build/timeline.json(beat_timeline.scenes_of)과 build/captions.json(자막 묶음은 lines.json의 breaks)
  3. list_card.py prepare, resolve_cues.py, list_card.py video(카드, 훅, 엔딩을 hf/assets/video/main.mp4로 굽는다)
  4. 효과음(build/sfx.json의 list-card: 이벤트)은 mix_audio.sfx_bus로 hf/assets/audio/sfx.wav 한 파일에 굽는다(효과음 트랙에 놓는다)
  5. 나레이션과 음악은 오디오 트랙이 맡으므로 hf/index.html의 <audio id="mix">를 빼고 hf/를 out으로 복사

결과(JSON 한 줄, 표준 출력 마지막 줄): {"duration": 초, "scenes": [...], "entry": "index.html", "sfx": "assets/audio/sfx.wav"}
"""

import argparse
import importlib.util
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import types


HERE = pathlib.Path(__file__).resolve().parent


def load(name):
    path = HERE / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def fail(msg):
    sys.exit(f"ERROR: {msg}")


def check_tree(src, root):
    """src 폴더의 모든 항목을 본다. 링크이거나, 실제 경로가 root(실제 프로젝트 폴더) 밖이거나, 일반 파일이나 폴더가 아니면 멈춘다.
    통과한 항목(src 자신 포함)을 돌려준다."""
    root = pathlib.Path(root).resolve()
    src = pathlib.Path(src)
    entries = []
    for path in [src, *sorted(src.rglob("*"))]:
        if path.is_symlink():
            fail(f"{path}는 링크입니다. 링크는 복사하지 않습니다")
        real = path.resolve()
        if real != root and root not in real.parents:
            fail(f"{path}가 프로젝트 폴더 밖({real})을 가리킵니다")
        if not (path.is_dir() or path.is_file()):
            fail(f"{path}는 일반 파일이나 폴더가 아닙니다")
        entries.append(path)
    return entries


def safe_copy_tree(src, dst, root):
    """src 폴더를 dst로 복사한다. 링크는 따라가지 않는다: check_tree가 아무것도 복사하기 전에 거절한다(프로젝트 밖 파일이 작업 폴더로 들어오지 않게)."""
    src = pathlib.Path(src)
    entries = check_tree(src, root)
    dst = pathlib.Path(dst)
    dst.mkdir(parents=True, exist_ok=True)
    for path in entries[1:]:
        target = dst / path.relative_to(src)
        if path.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            shutil.copyfile(path, target)


def safe_copy_file(src, dst, root):
    src = pathlib.Path(src)
    if src.is_symlink():
        fail(f"{src}는 링크입니다. 링크는 복사하지 않습니다")
    real = src.resolve()
    root = pathlib.Path(root).resolve()
    if root not in real.parents:
        fail(f"{src}가 프로젝트 폴더 밖({real})을 가리킵니다")
    if not src.is_file():
        fail(f"{src}가 일반 파일이 아닙니다")
    shutil.copyfile(src, dst)


mix_seed = 1  # mix_audio.py --seed 기본값


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--request", required=True)
    a = ap.parse_args()
    req = json.loads(pathlib.Path(a.request).read_text(encoding="utf-8"))
    repo = pathlib.Path(req["repo"])
    scripts = HERE
    beat = load("beat_timeline")
    newp = load("new_project")
    src = pathlib.Path(req["project"])
    out = pathlib.Path(req["out"])
    work = pathlib.Path(req["work"]) / "project"
    # 입력은 무엇이든 복사하기 전에 먼저 본다: 링크나 프로젝트 밖을 가리키는 항목이 있으면 여기서 멈춘다
    check_tree(src / "assets" / "cards", src)
    for name in ("lines.json", "list.json", "cues.json"):
        p = src / "script" / name
        if p.exists() or p.is_symlink():
            check_tree(p, src)
    if work.exists():
        shutil.rmtree(work)

    # 1. 기존 모양 프로젝트: 스타터 + 글꼴 + GSAP. 입력(원고, 목록, 카드)은 프로젝트 폴더의 것으로 덮는다
    shutil.copytree(repo / req["starter"], work)
    for rel in ("hf/index.html", "hf/meta.json", "hf/package.json"):
        p = work / rel
        slug = re.sub(r"[^a-z0-9]+", "-", out.parent.name.lower()).strip("-") or "short"
        p.write_text(p.read_text(encoding="utf-8").replace("{{TITLE}}", req["title"]).replace("{{ID}}", slug), encoding="utf-8")
    fonts = newp.find_fonts(None)
    gsap = newp.fetch_gsap(req.get("gsap"))
    (work / "hf" / "assets" / "fonts").mkdir(parents=True, exist_ok=True)
    for name, f in fonts.items():
        shutil.copyfile(f, work / "hf" / "assets" / "fonts" / name)
    (work / "hf" / "assets" / "vendor").mkdir(parents=True, exist_ok=True)
    (work / "hf" / "assets" / "vendor" / "gsap.min.js").write_bytes(gsap)
    for sub in ("build", "out"):
        (work / sub).mkdir(exist_ok=True)
    (work / "script").mkdir(exist_ok=True)
    for name in ("lines.json", "list.json"):
        safe_copy_file(src / "script" / name, work / "script" / name, src)
    if (src / "script" / "cues.json").exists() or (src / "script" / "cues.json").is_symlink():
        safe_copy_file(src / "script" / "cues.json", work / "script" / "cues.json", src)
    shutil.rmtree(work / "assets" / "cards", ignore_errors=True)
    safe_copy_tree(src / "assets" / "cards", work / "assets" / "cards", src)

    # 2. 잰 시각 -> timeline.json, captions.json
    lines = beat.load_lines(work)
    timed = req["lines"]
    if len(timed) != len(lines):
        fail(f"문서의 줄 {len(timed)}개와 script/lines.json의 줄 {len(lines)}개가 다릅니다")
    lead = beat.PLAN_LEAD
    placed, cap_lines = [], []
    for ln, t in zip(lines, timed):
        words = t["words"]
        if len(words) != len(ln["units"]):
            fail(f"{ln['id']}: 문서의 단어 {len(words)}개와 units {len(ln['units'])}개가 다릅니다")
        # 문서의 단어 시작은 자막 시작(소리보다 lead 먼저)이다. 말하는 시작은 lead 뒤, 끝은 마지막 단어의 끝이다
        rec = {
            "id": ln["id"],
            "scene": ln["scene"],
            "file_start": 0.0,
            "speech_start": round(words[0]["start"] + lead, 4),
            "speech_end": round(words[-1]["end"], 4),
            "file_dur": round(words[-1]["end"] - words[0]["start"], 4),
            "units": ln["units"],
            "breaks": ln.get("breaks", []),
            "facts": ln.get("facts", []),
        }
        if ln.get("marks"):
            rec["marks"] = ln["marks"]
        placed.append(rec)
        n = len(words)
        ends = [round(words[k + 1]["start"] + lead, 3) if k + 1 < n else round(words[k]["end"], 3) for k in range(n)]
        breaks = ln.get("breaks", [])
        groups = []
        for s, e in zip([0] + breaks, breaks + [n]):
            members = []
            for k in range(s, e):
                w = {"text": ln["units"][k][0], "start": round(words[k]["start"], 3), "end": ends[k]}
                if str(k) in ln.get("marks", {}):
                    w["mark"] = ln["marks"][str(k)]
                members.append(w)
            groups.append({"start": members[0]["start"], "end": members[-1]["end"], "words": members})
        cap_lines.append({"id": ln["id"], "scene": ln["scene"], "groups": groups, "pauses": []})
    grid = types.SimpleNamespace(**beat.GRID)
    scenes, narration_end, duration = beat.scenes_of(placed, grid)
    timeline = {
        "bpm": grid.bpm,
        "beat": 60 / grid.bpm,
        "fps": grid.fps,
        "tempo": 1.0,
        "duration": duration,
        "narration_end": narration_end,
        "scenes": scenes,
        "lines": placed,
    }
    (work / "build" / "timeline.json").write_text(json.dumps(timeline, ensure_ascii=False, indent=1), encoding="utf-8")
    (work / "build" / "captions.json").write_text(json.dumps({"lines": cap_lines}, ensure_ascii=False, indent=1), encoding="utf-8")

    # 3. 기존 단계: 목록 입력 -> 화면 데이터와 큐 식, 큐 식 풀기, 카드 영상 굽기
    def step(label, *cmd):
        r = subprocess.run(cmd, cwd=repo, capture_output=True, text=True)
        if r.returncode != 0:
            tail = "\n".join((r.stderr or r.stdout).strip().splitlines()[-6:])
            fail(f"{label} 실패: {tail}")

    step("list_card.py prepare", "python3", str(scripts / "list_card.py"), "prepare", "--project", str(work))
    step("resolve_cues.py", "python3", str(scripts / "resolve_cues.py"), "--project", str(work))
    step("list_card.py video", "uv", "run", str(scripts / "list_card.py"), "video", "--project", str(work))

    # 4. 효과음: 기존 믹서의 효과음 버스를 그대로 쓴다. 크기는 기존 믹스가 나레이션을 VOICE_LUFS로 맞추는 만큼 맞춘다
    import numpy as np
    import soundfile as sf

    mix = load("mix_audio")
    spec = json.loads((work / "build" / "sfx.json").read_text(encoding="utf-8"))
    n_samples = int(round(duration * mix.SR))
    with tempfile.TemporaryDirectory(dir=work / "build") as tmp:
        fx, _ = mix.sfx_bus(spec, n_samples, np.random.default_rng(mix_seed + 1), pathlib.Path(tmp))
        if req.get("narration"):
            heard, _ = mix.measure(pathlib.Path(req["narration"]))
            fx = fx * mix.db(mix.VOICE_LUFS - heard)
    audio = work / "hf" / "assets" / "audio"
    audio.mkdir(parents=True, exist_ok=True)
    sf.write(audio / "sfx.wav", fx.astype(np.float32), mix.SR, subtype="PCM_24")

    # 5. 소리는 오디오 트랙이 맡는다. 믹스 <audio>를 빼고 hf/를 내보낸다
    index = work / "hf" / "index.html"
    html = index.read_text(encoding="utf-8")
    html, n = re.subn(r'[ \t]*<audio id="mix"[^>]*></audio>\n?', "", html)
    if n != 1:
        fail('hf/index.html에서 <audio id="mix">를 하나 찾지 못했습니다')
    index.write_text(html, encoding="utf-8")
    shutil.copytree(work / "hf", out, dirs_exist_ok=True)
    print(json.dumps({"duration": duration, "scenes": scenes, "entry": "index.html", "sfx": "assets/audio/sfx.wav"}, ensure_ascii=False))


if __name__ == "__main__":
    main()
