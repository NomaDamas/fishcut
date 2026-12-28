"""A person seated at a laptop, holding a book, nodding once. Built here rather than with blocks.person so every part goes through the look."""

import math

from blocks import HAIR, PI, SKIN, empty, face_image, material, prog
from runtime import anim


def laptop(ctx, name, parent, tex):
    look = ctx.look
    w, tilt = 0.5, 0.18
    d = w * 0.68
    g = empty(name, (0, 0, 0), parent)
    look.box(f"{name}Base", (0, 0, 0.009), (w, d, 0.018), "8a9099", rough=0.4, parent=g)
    look.box(f"{name}Keys", (0, 0.02, 0.0185), (w * 0.86, d * 0.5, 0.002), "2b2f36", parent=g)
    hinge = empty(f"{name}Hinge", (0, d / 2, 0.018), g)
    hinge.rotation_euler = (-tilt, 0, 0)
    h = w * 0.66
    look.box(f"{name}Lid", (0, 0.007, h / 2), (w, 0.012, h), "8a9099", rough=0.4, parent=hinge)
    sw = w * 0.92
    look.screen(f"{name}Screen", tex, (0, -0.0005, h / 2 + 0.004), (sw, sw / 1.6), emit=0.6, parent=hinge)


def person(ctx, n, parent, skin, hair, shirt, pants):
    look = ctx.look
    root = empty(n, (0.1, 0.03, 0.2694), parent)
    root.scale = (0.13, 0.13, 0.13)
    ctx.inner = 4 * 0.13
    hips, knees = [], []
    for side in (-1, 1):
        hip = empty(f"{n}Hip{side}", (side * 0.11, 0, 0.62), root)
        look.box(f"{n}Thigh{side}", (0, 0, -0.16), (0.2, 0.22, 0.32), pants, parent=hip)
        knee = empty(f"{n}Knee{side}", (0, 0, -0.31), hip)
        look.box(f"{n}Shin{side}", (0, 0, -0.14), (0.2, 0.22, 0.28), pants, parent=knee)
        look.box(f"{n}Shoe{side}", (0, -0.03, -0.29), (0.21, 0.28, 0.04), "2b2b2e", parent=knee)
        hip.rotation_euler = (-PI / 2, 0, 0)
        knee.rotation_euler = (PI / 2, 0, 0)
    look.box(f"{n}Body", (0, 0, 0.91), (0.46, 0.26, 0.58), shirt, parent=root)
    shoulders = []
    for side in (-1, 1):
        sh = empty(f"{n}Shoulder{side}", (side * 0.31, 0, 1.17), root)
        look.box(f"{n}Sleeve{side}", (0, 0, -0.1), (0.16, 0.18, 0.22), shirt, parent=sh)
        look.box(f"{n}Arm{side}", (0, 0, -0.33), (0.14, 0.16, 0.34), skin, parent=sh)
        shoulders.append(sh)
    neck = empty(f"{n}Neck", (0, 0, 1.2), root)
    look.box(f"{n}Head", (0, 0, 0.21), (0.42, 0.42, 0.42), skin, parent=neck)
    look.plate(f"{n}Face", (0, -0.2105, 0.21), (0.42, 0.42), material(f"{n}face", face_image(f"{n}face", skin, hair, "smile")), rot=(PI / 2, 0, 0), parent=neck)
    look.box(f"{n}HairTop", (0, 0.01, 0.435), (0.44, 0.44, 0.07), hair, parent=neck)
    look.box(f"{n}HairBack", (0, 0.2, 0.27), (0.44, 0.06, 0.34), hair, parent=neck)
    return neck, shoulders


def build(ctx, inst, p):
    look = ctx.look
    n = inst.root.name
    holder = empty(f"{n}Set", (0, 0, 0), inst.body)
    holder.scale = (4, 4, 4)
    ctx.inner = 4
    laptop(ctx, f"{n}Laptop", holder, ctx.tex("screen", lines=p["screen_lines"]))
    shirt = "ffd84d" if inst.hero else p["shirt"]
    neck, shoulders = person(ctx, f"{n}Libr", holder, SKIN["tan"], HAIR["grey"], shirt, "4a3a2a")
    for side in (-1, 1):
        look.box(f"{n}Lens{side}", (side * 0.1, -0.22, 0.215), (0.14, 0.012, 0.1), "cfe6f5", rough=0.1, alpha=0.5, parent=neck)
        look.box(f"{n}Rim{side}", (side * 0.1, -0.218, 0.27), (0.15, 0.014, 0.025), "1d1d1f", parent=neck)
    look.box(f"{n}Book", (0, -0.12, -0.45), (0.3, 0.1, 0.36), p["book"], parent=shoulders[1])
    shoulders[1].rotation_euler = (-0.9, 0, 0)
    anim(neck, lambda t: {"rot": (0.25 * math.sin(prog(t, 1.2, 0.5) * 2 * PI), 0, 0)})
