"""Instances tremble where they lie, then the pull gets stronger the closer they get, and they snap into a wall."""

import math

from mathutils import Vector
from blocks import prog
from runtime import anim

W = 0.66
H = W * 520 / 420
STEP = 0.71


def build(ctx, p):
    area = ctx.stage.area
    rows, cols = p["rows"], p["cols"]
    ctx.expect(rows * cols)
    r = ctx.rng(12)
    bx, by = area.xy(0, -0.55)
    hero_at = min(7, rows * cols - 1)
    i = 0
    hero_rest = None
    for row in range(rows):
        for col in range(cols):
            rest = Vector((bx + (col - (cols - 1) / 2) * STEP + (0.05 if row % 2 else -0.03), by, area.origin.z + H / 2 + 0.01 + row * (H + 0.03)))
            sx, sy = area.xy(r.uniform(-1.45, 1.45), r.uniform(-1.2, 3.6))
            rise = r.choice((0.02, 0.02, r.uniform(0.3, 1.0)))
            rot0 = (r.uniform(-1.6, -1.2), r.uniform(-0.5, 0.5), r.uniform(-3.0, 3.0))
            inst = ctx.spawn(f"F{i}", index=i, slot=i * 2, role="hero" if i == hero_at else "item", w=W, h=H)
            start = Vector((sx, sy, area.origin.z + rise + inst.thick))
            inst.root.location = start
            t0 = 0.45 + 0.085 * i
            dur = 0.36
            wiggle = r.uniform(0, 6)
            if i == hero_at:
                hero_rest = rest

            def fn(t, rest=rest, start=start, rot0=rot0, t0=t0, dur=dur, wiggle=wiggle):
                if t < t0:
                    q = 0.02 * math.sin(t * 34 + wiggle) * prog(t, t0 - 0.35, 0.35)  # a tremble before it lets go
                    return {"loc": start + Vector((q, 0, abs(q))), "rot": rot0, "scl": 1.0}
                s = prog(t, t0, dur)
                k = s ** 3  # accelerates: the closer, the stronger the pull
                snap = 1 + 0.14 * math.exp(-12 * max(0, t - t0 - dur)) * math.cos(22 * max(0, t - t0 - dur)) if s >= 1 else 1.0
                return {"loc": start.lerp(rest, k), "rot": tuple(c * (1 - k) for c in rot0), "scl": snap}
            anim(inst.root, fn)
            i += 1
    return ctx.subject(area.world(0, 0.5, 1.0), focus=hero_rest, moments={"reveal": 1.1, "impact": 0.9})
