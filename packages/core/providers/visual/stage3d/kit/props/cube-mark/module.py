"""Cubes at (x, y, size) squares, in the coordinates of a flat drawing with y going down. Nothing here knows any particular mark."""

import math
import random

from blocks import PI, ease_io, prog
from mathutils import Vector
from runtime import anim


def build(ctx, inst, p):
    look = ctx.look
    n = inst.root.name
    unit = p["unit"]
    squares = p["cells"]
    cx = (min(x for x, _, _ in squares) + max(x + s for x, _, s in squares)) / 2
    cy = (min(y for _, y, _ in squares) + max(y + s for _, y, s in squares)) / 2
    bottom = max(y + s for _, y, s in squares)
    z0 = (bottom - cy) * unit + p["base"]
    color = "ffd84d" if inst.hero else p["color"]
    r = random.Random(6 + ctx.seed + inst.index)
    for i, (x, y, size) in enumerate(sorted(squares, key=lambda q: -q[2])):
        sz = size * unit
        rest = Vector(((x + size / 2 - cx) * unit, 0, (cy - y - size / 2) * unit + z0))
        a = r.uniform(0, 2 * PI)
        start = Vector((r.uniform(0.9, 1.3) * math.cos(a), r.uniform(0.9, 1.3) * math.sin(a), r.uniform(0.5, 2.3)))
        rot0 = (r.uniform(-2, 2), r.uniform(-2, 2), r.uniform(-2, 2))
        cube = look.box(f"{n}Cube{i}", (0, 0, 0), (sz, sz, sz), color, rough=0.6, parent=inst.body)
        if not p["assemble"]:
            cube.location = rest
            continue
        t0 = 0.35 + 0.055 * i

        def fn(t, rest=rest, start=start, rot0=rot0, t0=t0):
            e = ease_io(prog(t, t0, 0.42))
            return {"loc": start.lerp(rest, e), "rot": tuple(c * (1 - e) for c in rot0)}
        anim(cube, fn)
