#!/usr/bin/env python3
"""스타터를 복사해 쇼츠 프로젝트 폴더를 만든다. 폰트와 GSAP까지 넣어 바로 lint가 돌게 한다.

    python3 packages/core/providers/visual/hyperframes/python/new_project.py <폴더> --title "제목" [--starter DIR] [--fonts DIR] [--gsap FILE]

- 폴더가 이미 있고 비어 있지 않으면 멈춘다(기존 작업을 덮지 않는다)
- 기본 canvas처럼 index.html이 바로 있는 스타터는 새 프로젝트의 hf/에 넣는다. hf/index.html이 있는 프로젝트 스타터는 폴더 전체를 복사한다.
- 폰트: Pretendard Regular, SemiBold, ExtraBold OTF와 OFL 고지를 저장소 packages/core/library/fonts(또는 --fonts 폴더)에서 복사한다
- GSAP: HyperFrames 설치(데이터 폴더의 애드온, 그다음 체크아웃의 node_modules)에 든 고정 파일을 먼저 쓰고, 없으면 고정 버전을 jsDelivr에서 받아 sha256을 확인한다. --gsap 경로도 같은 해시를 검사한다
"""

import argparse
from contextlib import ExitStack
import errno
import html
import json
import os
import pathlib
import re
import shutil
import stat
import sys
import tempfile
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import gsap_pin  # noqa: E402

REPO = pathlib.Path(__file__).resolve().parents[6]
STARTER = REPO / "packages" / "core" / "templates" / "compositions" / "canvas"
FONT_DIR = REPO / "packages" / "core" / "library" / "fonts"
FONTS = (
    "Pretendard-Regular.otf",
    "Pretendard-SemiBold.otf",
    "Pretendard-ExtraBold.otf",
)
GSAP_VERSION = gsap_pin.PIN["version"]
GSAP_URL = gsap_pin.PIN["url"]
GSAP_SHA256 = gsap_pin.PIN["sha256"]


def fail(msg):
    sys.exit(f"ERROR: {msg}")


def find_fonts(font_dir):
    base = pathlib.Path(font_dir).expanduser() if font_dir else FONT_DIR
    found = {f: base / f for f in FONTS}
    if (base / "OFL.txt").exists():
        found["OFL.txt"] = base / "OFL.txt"
    missing = [f for f in FONTS if not found[f].exists()]
    if missing:
        fail(
            f"Pretendard 글꼴 {', '.join(missing)}를 찾지 못했습니다. "
            "https://github.com/orioncactus/pretendard/releases 의 OTF 묶음을 받아 --fonts <폴더>로 주세요(SIL OFL)"
        )
    return found


def fetch_gsap(local=None):
    if local:
        try:
            return gsap_pin.read_verified_file(pathlib.Path(local))
        except (OSError, ValueError) as err:
            fail(f"GSAP --gsap 파일 검증 실패: {err}")

    for installed in (gsap_pin.addon_path(), gsap_pin.installed_path()):
        if installed is None:
            continue
        try:
            return gsap_pin.read_verified_file(installed)
        except (OSError, ValueError):
            pass

    try:
        with urllib.request.urlopen(GSAP_URL, timeout=30) as r:
            data = r.read()
    except OSError as err:
        fail(
            f"GSAP {GSAP_VERSION}를 받지 못했습니다({err}). 같은 파일을 받아 --gsap <파일>로 주세요: {GSAP_URL}"
        )
    try:
        return gsap_pin.verify_bytes(data)
    except ValueError as err:
        fail(str(err))


def fill_template(path, title, slug):
    if path.suffix == ".html":
        title = html.escape(title)
    elif path.suffix in (".json", ".js"):
        title = json.dumps(title, ensure_ascii=False)[1:-1]
    text = path.read_text(encoding="utf-8")
    if path.name == "SOURCES.md":
        text = text.replace("{{GSAP_VERSION}}", gsap_pin.PIN["version"]).replace("{{GSAP_SHA256}}", gsap_pin.PIN["sha256"])
    text = text.replace("{{ID}}", slug).replace("{{TITLE}}", title)
    path.write_text(text, encoding="utf-8")


def undo_created(path, acquired):
    # A user can replace a published file while we are still copying its siblings.
    try:
        if os.path.samestat(acquired, path.lstat()):
            if stat.S_ISDIR(acquired.st_mode):
                path.rmdir()
            else:
                path.unlink()
    except OSError as error:
        if error.errno not in (errno.ENOENT, errno.ENOTEMPTY, errno.EEXIST):
            print(f"프로젝트 정리 실패: {error}", file=sys.stderr)


def publish_in_empty_dir(project, dst):
    # Keep the directory itself: it can be the caller's cwd. Each new name is acquired exclusively.
    if any(p != project.parent for p in dst.iterdir()):
        fail(f"{dst}에 다른 파일이 생겨 프로젝트를 복사할 수 없습니다")
    with ExitStack() as rollback:
        dirs = []
        for src in sorted(project.rglob("*")):
            target = dst / src.relative_to(project)
            if src.is_dir():
                target.mkdir()
                rollback.callback(undo_created, target, target.lstat())
                dirs.append((src, target))
            else:
                with src.open("rb") as source, target.open("xb") as out:
                    rollback.callback(undo_created, target, os.fstat(out.fileno()))
                    shutil.copyfileobj(source, out)
                shutil.copystat(src, target)
        for src, target in reversed(dirs):
            shutil.copystat(src, target)
        rollback.pop_all()


def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("project", help="만들 프로젝트 폴더")
    ap.add_argument(
        "--title", required=True, help="영상 제목(창 제목, 락업 문구의 기본값)"
    )
    ap.add_argument(
        "--fonts", help="Pretendard OTF 3개가 있는 폴더(기본: 저장소 packages/core/library/fonts)"
    )
    ap.add_argument(
        "--starter", default=str(STARTER), help="복사할 스타터 폴더(기본: canvas)"
    )
    ap.add_argument("--gsap", help=f"GSAP {GSAP_VERSION} gsap.min.js 로컬 파일")
    a = ap.parse_args()
    dst = pathlib.Path(a.project).expanduser().resolve()
    existing = dst.exists()
    if existing and (not dst.is_dir() or any(dst.iterdir())):
        fail(
            f"{dst}가 비어 있지 않습니다. 기존 작업을 덮지 않도록 새 폴더 이름을 주세요"
        )
    starter = pathlib.Path(a.starter).expanduser().resolve()
    wrapped = (starter / "hf" / "index.html").is_file()
    if not wrapped and not (starter / "index.html").is_file():
        fail(f"{starter}에서 hf/index.html 또는 index.html을 찾지 못했습니다")
    if dst.is_relative_to(starter):
        fail(f"새 프로젝트 폴더는 스타터 폴더 {starter} 밖에 만들어 주세요")

    fonts = find_fonts(a.fonts)
    gsap = fetch_gsap(a.gsap)
    slug = re.sub(r"[^a-z0-9]+", "-", dst.name.lower()).strip("-") or "short"
    if not existing:
        dst.parent.mkdir(parents=True, exist_ok=True)
    # Publish a complete project, so a failed copy can be retried at the same destination.
    with tempfile.TemporaryDirectory(dir=dst if existing else dst.parent) as tmp:
        project = pathlib.Path(tmp) / "project"
        hf = project / "hf"
        shutil.copytree(starter, project if wrapped else hf)
        for path in (hf / "index.html", hf / "meta.json", hf / "package.json", hf / "data/content.js",
                     project / "brief.md", project / "review.md", project / "SOURCES.md"):
            if path.is_file():
                fill_template(path, a.title, slug)
        for sub in ("fonts", "vendor", "audio", "logos"):
            (hf / "assets" / sub).mkdir(parents=True, exist_ok=True)
        for name, src in fonts.items():
            shutil.copyfile(src, hf / "assets/fonts" / name)
        (hf / "assets/vendor/gsap.min.js").write_bytes(gsap)
        for sub in ("build", "out"):
            (project / sub).mkdir(exist_ok=True)
        if existing or dst.exists():
            publish_in_empty_dir(project, dst)
        else:
            project.rename(dst)
    print(dst)
    print(f"fonts: {', '.join(str(p) for p in fonts.values())}")
    print(f"gsap {GSAP_VERSION} sha256 ok")
    print(f"컴포지션: {dst / 'hf/index.html'}")


if __name__ == "__main__":
    main()
