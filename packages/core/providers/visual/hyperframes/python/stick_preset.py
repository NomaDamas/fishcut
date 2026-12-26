#!/usr/bin/env python3
"""Assemble a HyperFrames composition folder from the stick-figure rig preset.

    python3 packages/core/providers/visual/hyperframes/python/stick_preset.py --list
    python3 packages/core/providers/visual/hyperframes/python/stick_preset.py <topic> --out DIR [--gsap FILE] [--fonts DIR] [--logos DIR]

The preset is packages/core/providers/visual/hyperframes/rig/presets/stick-figure/ (contract: its README.md). One engine, one page
template, and a folder per topic (scene code, narration times, the logo list). This script copies them into DIR
together with the Pretendard fonts, the pinned GSAP, and the logos from packages/core/library/logos, and fills the page template
from the topic. DIR is then a composition folder the v2 HyperFrames provider renders
(packages/core/providers/visual/hyperframes.ts) or `./fishcut hf render` renders. DIR is written fresh each run.
"""

import argparse
import json
import pathlib
import re
import shutil
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import new_project  # noqa: E402  the one source of the font folder, the GSAP pin and its sha256

REPO = new_project.REPO
PRESET = HERE.parent / "rig" / "presets" / "stick-figure"
LOGO_DIR = REPO / "packages" / "core" / "library" / "logos"
RIG = HERE.parent / "rig"
LICENSE = RIG / "LICENSE"
ENGINE_FILES = ("lib.js", "chars.js", "env.js", "words.js", "main.js")
SVG_ROOT = re.compile(r"<svg\b[^>]*>")


def fail(msg):
    sys.exit(f"ERROR: {msg}")


def topics():
    return sorted(p.name for p in (PRESET / "topics").iterdir() if (p / "topic.json").exists())


def narration(topic_dir):
    """window.NARR of the topic's data.js: scene and word times in seconds."""
    text = (topic_dir / "data.js").read_text(encoding="utf-8")
    m = re.match(r"\s*window\.NARR=(.*);\s*$", text, re.S)
    if not m:
        fail(f"{topic_dir / 'data.js'} does not start with window.NARR=")
    return json.loads(m.group(1))


def sized_logo(name, data):
    """Gives an SVG that has only a viewBox its viewBox size as width and height (the earlier project did this for
    the Word logo only; the other logos render as they did, so a topic lists the files in `sized_logos`)."""
    text = data.decode("utf-8")
    root = SVG_ROOT.search(text)
    if not root or re.search(r"\swidth=", root.group(0)):
        return data
    box = re.search(r'viewBox="[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)"', root.group(0))
    if not box:
        fail(f"{name} has no width, height or viewBox")
    tag = root.group(0).replace(" viewBox=", f' width="{box.group(1)}" height="{box.group(2)}" viewBox=', 1)
    return text.replace(root.group(0), tag, 1).encode("utf-8")


def logo_tags(logos):
    style = "position:absolute;left:0;top:0;width:1px;height:1px;opacity:0"
    return "".join(
        f'<img id="logo-{key}" src="logos/{file}" alt="" style="{style}">' for key, file in logos.items()
    )


def shot_script(topic_dir, helpers):
    # Declarations are hoisted in a classic script. Keep the topic first so its directives still apply.
    parts = [(topic_dir / "shots.js").read_bytes()]
    library = (PRESET / "shot-helpers").resolve()
    if not isinstance(helpers, list):
        fail("shot_helpers must be a list of JavaScript file names")
    for name in helpers:
        if not isinstance(name, str) or pathlib.Path(name).name != name or not name.endswith(".js"):
            fail(f"invalid shot helper name: {name!r}")
        path = (library / name).resolve()
        if path.parent != library or not path.is_file():
            fail(f"shot helper {name!r} was not found in {library}")
        parts.append(path.read_bytes())
    return b"\n".join(parts)


def assemble(topic, out, gsap=None, fonts=None, logos=None):
    topic_dir = PRESET / "topics" / topic
    if not (topic_dir / "topic.json").exists():
        fail(f"no topic {topic!r}; topics: {', '.join(topics())}")
    meta = json.loads((topic_dir / "topic.json").read_text(encoding="utf-8"))
    template = (PRESET / "composition.html").read_text(encoding="utf-8")
    duration = narration(topic_dir)["scenes"]["end"][1]
    font_names = re.findall(r"url\(fonts/([^)]+)\)", template)
    logo_dir = pathlib.Path(logos).expanduser() if logos is not None else LOGO_DIR
    logo_bytes = {}
    for file in meta["logos"].values():
        src = logo_dir / file
        if not src.is_file():
            folder = logo_dir if logos is not None else "packages/core/library/logos"
            fail(f"logo {file} is not in {folder}")
        data = src.read_bytes()
        logo_bytes[file] = sized_logo(file, data) if file in meta.get("sized_logos", []) else data

    font_src = new_project.find_fonts(fonts)
    gsap_bytes = new_project.fetch_gsap(gsap)
    shots = shot_script(topic_dir, meta.get("shot_helpers", []))
    out = pathlib.Path(out)
    if out.exists():
        shutil.rmtree(out)
    (out / "fonts").mkdir(parents=True)
    (out / "vendor").mkdir()
    (out / "logos").mkdir()
    for name in font_names:
        shutil.copyfile(font_src[name], out / "fonts" / name)
    (out / "vendor" / "gsap.min.js").write_bytes(gsap_bytes)
    for file, data in logo_bytes.items():
        (out / "logos" / file).write_bytes(data)
    for name in ENGINE_FILES:
        shutil.copyfile(PRESET / "engine" / name, out / name)
    shutil.copyfile(topic_dir / "data.js", out / "data.js")
    (out / "shots.js").write_bytes(shots)
    env = topic_dir / meta["env"]
    if shared := meta.get("shared_env"):
        background = (PRESET / "backgrounds" / shared).read_bytes()
        if env.is_file():
            background = env.read_bytes() + b"\n" + background
        (out / meta["env"]).write_bytes(background)
    else:
        shutil.copyfile(env, out / meta["env"])
    shutil.copyfile(RIG / "rig.js", out / "rig.js")  # the rig's own file: the one figure-drawing code path
    shutil.copyfile(LICENSE, out / "engine-LICENSE.txt")
    page = (
        template.replace("{{LANG}}", meta["lang"])
        .replace("{{DURATION}}", f"{duration:g}")
        .replace("{{LOGOS}}", logo_tags(meta["logos"]))
        .replace("{{ENV}}", meta["env"])
    )
    (out / "index.html").write_text(page, encoding="utf-8")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("topic", nargs="?", help="topic folder name under the preset's topics/")
    ap.add_argument("--list", action="store_true", help="print the topic names and exit")
    ap.add_argument("--out", help="composition folder to write (replaced if it exists)")
    ap.add_argument("--gsap", help="the pinned GSAP file (default: the installed HyperFrames copy, else jsDelivr)")
    ap.add_argument("--fonts", help="folder with the Pretendard OTF files (default: packages/core/library/fonts)")
    ap.add_argument("--logos", help="folder with the topic's logo files (default: packages/core/library/logos)")
    a = ap.parse_args()
    if a.list:
        print("\n".join(topics()))
        return
    if not a.topic or not a.out:
        ap.error("topic and --out are required")
    print(assemble(a.topic, a.out, a.gsap, a.fonts, a.logos))


if __name__ == "__main__":
    main()
