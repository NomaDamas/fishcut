"""A blocky polar bear holding a box in front of it."""

from blocks import empty


def build(ctx, inst, p):
    look = ctx.look
    n = inst.root.name
    bear = empty(f"{n}Bear", (0, 0, 0), inst.body)
    bear.scale = (0.92, 0.92, 0.92)
    ctx.inner = 0.92
    fur = p["fur"]
    for side in (-1, 1):
        look.box(f"{n}Leg{side}", (side * 0.22, 0, 0.3), (0.28, 0.32, 0.6), fur, rough=0.8, parent=bear)
    look.box(f"{n}Torso", (0, 0, 1.05), (0.8, 0.55, 1.0), fur, rough=0.8, parent=bear)
    neck = empty(f"{n}Neck", (0, 0, 1.55), bear)
    look.box(f"{n}Head", (0, -0.05, 0.25), (0.55, 0.5, 0.45), fur, rough=0.8, parent=neck)
    look.box(f"{n}Snout", (0, -0.35, 0.18), (0.26, 0.2, 0.2), fur, rough=0.8, parent=neck)
    look.box(f"{n}Nose", (0, -0.46, 0.24), (0.1, 0.03, 0.07), "1d1d1f", parent=neck)
    for side in (-1, 1):
        look.box(f"{n}Eye{side}", (side * 0.14, -0.305, 0.36), (0.06, 0.02, 0.06), "1d1d1f", parent=neck)
        look.box(f"{n}Ear{side}", (side * 0.2, -0.02, 0.52), (0.13, 0.1, 0.12), fur, rough=0.8, parent=neck)
    for side in (-1, 1):
        sh = empty(f"{n}Sh{side}", (side * 0.46, 0, 1.4), bear)
        look.box(f"{n}Arm{side}", (0, 0, -0.28), (0.22, 0.26, 0.6), fur, rough=0.8, parent=sh)
        sh.rotation_euler = (-1.05, 0, 0)
    look.box(f"{n}HeldBox", (0, -0.62, 1.15), (0.6, 0.45, 0.45), "ffd84d" if inst.hero else p["box"], parent=bear)
    look.box(f"{n}HeldTape", (0, -0.62, 1.375), (0.62, 0.1, 0.01), "e8d3a8", parent=bear)
