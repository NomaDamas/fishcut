"""A ribbed suitcase with a handle, stickers and sunglasses."""

from blocks import empty


def sunglasses(look, parent, name, s, loc):
    g = empty(name, loc, parent)
    for side in (-1, 1):
        look.box(f"{name}Lens{side}", (side * 0.1 * s, 0, 0), (0.15 * s, 0.012 * s, 0.1 * s), "1d1d1f", rough=0.2, parent=g)
        look.box(f"{name}Temple{side}", (side * 0.175 * s, 0.09 * s, 0.03 * s), (0.012 * s, 0.18 * s, 0.015 * s), "1d1d1f", rough=0.2, parent=g)
    look.box(f"{name}Bridge", (0, 0, 0.015 * s), (0.08 * s, 0.012 * s, 0.025 * s), "1d1d1f", rough=0.2, parent=g)


def build(ctx, inst, p):
    look = ctx.look
    n = inst.root.name
    g = empty(f"{n}Case", (0, 0, 0), inst.body)
    body = "ffd84d" if inst.hero else p["color"]
    look.box(f"{n}CaseBody", (0, 0, 0.98), (1.15, 0.55, 1.5), body, rough=0.45, parent=g)
    for j, x in enumerate((-0.32, 0.0, 0.32)):
        look.box(f"{n}Rib{j}", (x, -0.285, 0.98), (0.1, 0.03, 1.5), p["rib"], rough=0.45, parent=g)
    for j, x in enumerate((-0.42, 0.42)):
        look.box(f"{n}Wheel{j}", (x, 0.1, 0.11), (0.16, 0.2, 0.22), "1d1d1f", parent=g)
        look.box(f"{n}Rod{j}", (x * 0.6, 0.2, 1.95), (0.05, 0.05, 0.45), "8a9099", rough=0.3, parent=g)
    look.box(f"{n}Grip", (0, 0.2, 2.17), (0.6, 0.07, 0.07), "2b2b2e", parent=g)
    look.box(f"{n}Latch", (0, -0.3, 1.5), (0.22, 0.05, 0.12), "f0b542", rough=0.3, parent=g)
    look.box(f"{n}Sticker", (-0.28, -0.305, 0.72), (0.34, 0.012, 0.24), "ff7fa8", rot=(0, 0.2, 0), parent=g)
    look.box(f"{n}Sticker2", (0.26, -0.305, 1.0), (0.26, 0.012, 0.26), "ffd84d", rot=(0, -0.15, 0), parent=g)
    if p["sunglasses"]:
        sunglasses(look, g, f"{n}Shades", 2.8, (0, -0.1, 1.89))
