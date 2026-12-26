"""A trembling pile bursts; instances arc out and land flat around the hero, which is revealed as they clear."""

import math

from blocks import PI, ease_out, prog, spring
from mathutils import Vector
from runtime import anim, cells, lerp

W = 0.66
H = W * 520 / 420
SPOTS = [(-0.8, (-1.0, -0.33, 0.33, 1.0)), (0.05, (-1.25, -0.5, 0.5, 1.25)), (0.8, (-1.3, 1.3)), (1.75, (-1.45, 1.45)), (2.7, (-1.45, -0.5, 0.5, 1.45)), (3.7, (-1.1, 0.0, 1.1))]


def build(ctx, p):
    area = ctx.stage.area
    r = ctx.rng(4)
    t_boom = ctx.cue("boom")
    c = area.at(0, 1.0)
    spots = cells(area, SPOTS, ctx.rng(4), 0.05)[: p["count"]]
    ctx.expect(len(spots) + 1)
    pile = Vector((c.x, c.y, area.origin.z + 0.5))
    hero = ctx.spawn("Hero", index=len(spots), slot=16, role="hero", w=W, h=H, loc=pile)
    hero_rest = Vector((c.x, c.y, area.origin.z + 0.62 * 1.55 + 0.02))

    def hero_fn(t):
        q = 0.025 * math.sin(t * 60) * prog(t, 0.0, t_boom) if t < t_boom else 0.0
        s = ease_out(prog(t, t_boom, 0.4))
        return {"loc": pile.lerp(hero_rest, s) + Vector((q, 0, 0)), "rot": (0, 0, area.yaw * s), "scl": 1 + 0.55 * spring(t, t_boom, 6.0, 15.0)}
    anim(hero.root, hero_fn)
    for i, (x, y) in enumerate(spots):
        inst = ctx.spawn(f"F{i}", index=i, slot=i, w=W, h=H)
        p0 = Vector((c.x + r.uniform(-0.2, 0.2), c.y + r.uniform(-0.2, 0.2), area.origin.z + 0.4 + i * 0.045))
        p1 = Vector((x, y, area.origin.z + 0.02 + inst.thick))
        rot0 = (r.uniform(-0.3, 0.3), r.uniform(-0.3, 0.3), r.uniform(-0.4, 0.4))
        dur = 0.62 + r.uniform(0, 0.32)
        peak = r.uniform(0.5, 0.95)
        rz1 = r.uniform(-0.35, 0.35)
        turns = r.choice((1, 2)) * 2 * PI

        def fn(t, p0=p0, p1=p1, dur=dur, peak=peak, rz1=rz1, turns=turns, rot0=rot0):
            if t < t_boom:
                q = 0.025 * math.sin(t * 60 + p0.z * 9) * prog(t, 0.0, t_boom)
                return {"loc": p0 + Vector((q, -q, 0)), "rot": rot0}
            s = prog(t, t_boom, dur)
            if s < 1:
                xy = p0.lerp(p1, s ** 0.55)
                return {"loc": Vector((xy.x, xy.y, lerp(p0.z, p1.z, s) + 4 * peak * s * (1 - s))), "rot": (lerp(rot0[0], -PI / 2 + turns, s), rot0[1] * (1 - s), lerp(rot0[2], rz1, s))}
            b = prog(t, t_boom + dur, 0.34)
            return {"loc": p1 + Vector((0, 0, 0.13 * math.sin(PI * b) * (1 - b * 0.5))), "rot": (-PI / 2 + 0.16 * math.sin(PI * b) * (1 - b), 0, rz1)}
        anim(inst.root, fn)
    return ctx.subject(area.world(0, 1.2, 0.5), focus=hero_rest, moments={"reveal": t_boom + 0.5, "impact": t_boom})
