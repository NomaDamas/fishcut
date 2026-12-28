"""Instances lie flat in rows; two waves travel from one corner, lifting and tilting each as they pass."""

import math

from blocks import PI
from mathutils import Vector
from runtime import anim

W = 0.66


def build(ctx, p):
    area = ctx.stage.area
    rows, cols = p["rows"], p["cols"]
    ctx.expect(rows * cols)
    origin = Vector(area.xy(1.6, -1.5))
    z0 = area.origin.z
    g = p["amplitude"]
    yaw = area.yaw
    i = 0
    hero_loc = None
    for r_ in range(rows):
        for c_ in range(cols):
            x, y = area.xy((c_ - (cols - 1) / 2) * (0.58 + 0.06 * r_), -0.82 + r_ * 0.86)
            hero = (r_, c_) == (min(2, rows - 1), cols // 2)
            inst = ctx.spawn(f"F{i}", index=i, slot=i * 5, role="hero" if hero else "item", w=W)
            base = z0 + 0.03 + inst.thick
            if hero:
                hero_loc = (x, y, base)
            d = (Vector((x, y)) - origin).length
            n = (Vector((x, y)) - origin).normalized()

            def fn(t, x=x, y=y, d=d, n=n, base=base):
                z, tilt = base, 0.0
                for t0, amp in ((0.1, 0.8), (1.2, 0.55)):
                    tau = t - t0 - d / 3.2
                    if 0 < tau < 0.62:
                        ph = tau / 0.62
                        z += g * amp * math.sin(ph * PI) ** 2
                        tilt += g * amp * 0.9 * math.sin(ph * 2 * PI)
                return {"loc": (x, y, z), "rot": (-PI / 2 - tilt * n.y, tilt * n.x, yaw)}
            anim(inst.root, fn)
            i += 1
    return ctx.subject(area.world(0, 1.7, 0.3), focus=hero_loc, moments={"reveal": 0.6, "impact": 0.3})
