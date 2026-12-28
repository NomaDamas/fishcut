"""A zigzag that always runs away from the camera, so every face stays visible and falls face up."""

import math

from blocks import PI, prog
from mathutils import Vector
from runtime import anim

WAY = [(1.3, -1.1), (-1.95, 0.2), (1.9, 1.55), (-2.3, 2.95), (1.85, 4.2)]
W = 0.6


def chain(area, spacing):
    pts = [Vector(q) for q in WAY]
    for _ in range(3):  # round the corners
        out = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            out += [a.lerp(b, 0.2), a.lerp(b, 0.8)]
        pts = out + [pts[-1]]
    dense = []
    for a, b in zip(pts, pts[1:]):
        dense += [a.lerp(b, k / 12) for k in range(12)]
    world = [Vector(area.xy(q.x, q.y)) for q in dense]
    out, acc = [(world[0], world[1] - world[0])], 0.0
    for a, b in zip(world, world[1:]):
        acc += (b - a).length
        if acc >= spacing:
            out.append((b, b - a))
            acc = 0.0
    return out


def build(ctx, p):
    area = ctx.stage.area
    h = W * 520 / 420
    _, depth, _ = ctx.fit_size(W, h)
    path = chain(area, max(p["spacing"], depth * 1.05))  # a thick prop needs room to stand
    n = len(path)
    ctx.expect(n)
    for i, (q, d) in enumerate(path):
        hero = i == n - 1
        heading = math.atan2(d.y, d.x) - PI / 2  # local +Y points along the chain
        inst = ctx.spawn(f"Hold{i}", index=i, slot=i, role="hero" if hero else "item", pivot="foot", w=W, h=h, loc=(q.x, q.y, area.origin.z), lift=0.002)
        t0 = 0.2 + i * 2.1 / n
        rest = 1.5708 if hero else 1.12

        def fn(t, t0=t0, rest=rest, heading=heading, thick=inst.thick, q=q):
            s = prog(t, t0, 0.26)
            a = rest * s * s
            if s >= 1:
                b = t - t0 - 0.26
                a = rest - 0.08 * math.exp(-9 * b) * abs(math.sin(13 * b))
            out = {"rot": (-a, 0, heading)}
            if thick:
                out["loc"] = (q.x, q.y, area.origin.z + thick * math.sin(a))  # a solid prop rolls over its edge instead of sinking
            return out
        anim(inst.root, fn)
    end = path[-1][0]
    return ctx.subject(area.world(0, 1.6, 0.4), focus=(end.x, end.y, area.origin.z + 0.3), moments={"reveal": 2.3, "impact": 0.46})
