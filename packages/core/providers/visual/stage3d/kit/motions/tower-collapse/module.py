"""A tower sways, lets go from the top, its top instance flies off the front (a camera can ride it), the hero rises forward."""

import math

from blocks import PI, ease_io, ease_out, empty, prog
from mathutils import Euler, Matrix, Vector
from runtime import anim, lerp, pop

W, H = 0.5, 0.62
HERO, COLS = 1, 3  # bottom row, middle: the hero rises out of the collapse


def build(ctx, p):
    area = ctx.stage.area
    fall, rise = ctx.cue("fall"), ctx.cue("rise")
    t_halo, t_tag, t_hit = rise + 0.4, rise + 0.55, fall + 0.55
    rider_t0, rider_dur = fall - 0.05, 0.72
    count = p["count"]
    ctx.expect(count)
    last = count - 1
    yaw = area.yaw
    b0 = max(0.0, area.front - 0.7)  # the tower stands so that the rider has the same run in front of it on any stage
    r8 = ctx.rng(8)
    pos = []
    for row in range(6):
        for col in range(COLS):
            if len(pos) >= count:
                break
            pos.append((area.at((col - 1) * 0.56 + (0.1 if row % 2 else -0.05), b0, H / 2 + row * (H + 0.03)), r8.uniform(-0.06, 0.06)))
    base = area.origin.z
    end = area.at(0, b0 - 0.8, 1.5)  # where the hero ends: forward and higher than where it starts
    # The rider lands on the surface if there is room in front of the tower, else on the floor.
    rider_end = area.at(0.7, 0.3 - area.front, 0.006) if area.front >= 1.2 else area.at(0.7, b0 - 4.4, area.floor + 0.006)
    p0r, wobr = pos[last]

    def rider_lr(t):
        sway = 0.035 * math.sin(t * 3.2) * (p0r.z - base)
        if t < rider_t0:
            return p0r + area.across * (sway * 0.5), (0, sway + wobr, yaw)
        s = prog(t, rider_t0, rider_dur)
        if s < 1:
            return p0r.lerp(Vector((rider_end.x, rider_end.y, p0r.z)), s) + Vector((0, 0, (rider_end.z - p0r.z) * s * s)), (PI / 2 * ease_io(s), (sway + wobr) * (1 - s), yaw)
        b = prog(t, rider_t0 + rider_dur, 0.32)
        return rider_end + Vector((0, 0, 0.17 * math.sin(PI * b) * (1 - 0.4 * b))), (PI / 2 - 0.13 * math.sin(PI * b), 0, yaw)

    def rider_matrix(t):
        loc, rot = rider_lr(t)
        return Matrix.Translation(loc) @ Euler(rot, "XYZ").to_matrix().to_4x4()

    others = [i for i in range(count) if i not in (HERO, last)]
    span = max(1, len(others) - 1)
    r = ctx.rng(11)
    slot = 0
    for k, (p0, wob) in enumerate(pos):
        if k == HERO:
            continue
        if k == last:
            icon = ctx.spawn(f"Ver{k}", index=k, slot=slot, role="rider", w=W, h=H, loc=p0)
            slot += 1

            def fn(t):
                loc, rot = rider_lr(t)
                return {"loc": loc, "rot": rot}
        else:
            icon = ctx.spawn(f"Ver{k}", index=k, slot=slot, w=W, h=H, loc=p0)
            slot += 1
            i = others.index(k)
            p1 = area.at(-1.5 + i * 3.0 / span, b0 - 0.35 + 0.03 * (i % 2), 0.015 + i * 0.004 + icon.thick)
            r1 = (-PI / 2, 0, r.uniform(-0.15, 0.15))
            tk = fall + 0.025 * (last - k)

            def fn(t, p0=p0, p1=p1, r1=r1, tk=tk, wob=wob):
                sway = 0.035 * math.sin(t * 3.2) * (p0.z - base)
                if t < tk:
                    return {"loc": p0 + area.across * (sway * 0.5), "rot": (0, sway + wob, yaw)}
                s = prog(t, tk, 0.5)
                xy = p0.lerp(p1, ease_io(s))
                return {"loc": Vector((xy.x, xy.y, p0.z + (p1.z - p0.z) * s * s)), "rot": (r1[0] * ease_io(s), (sway + wob) * (1 - s), r1[2] * s + yaw)}
        anim(icon.root, fn)
    start = pos[HERO][0]
    rig = empty("HeroRig", start)

    def hero_loc(t):
        return start.lerp(end, ease_out(prog(t, rise, 0.55)))
    anim(rig, lambda t: {"loc": hero_loc(t), "rot": (0, 0, yaw)})
    hero = ctx.spawn("Hero", index=last, slot=16, role="hero", w=W, h=H, parent=rig)

    def hero_fn(t):
        s = ease_out(prog(t, rise, 0.55))
        return {"rot": (0, 0.04 * math.sin(t * 3) * (1 - s), 0), "scl": 1 + 0.9 * s}
    anim(hero.root, hero_fn)
    if p["halo"]:
        pop(ctx.look.halo(rig, (0, 0.1, 0)), t_halo)
    if p["tag"]:
        pop(ctx.look.tag(ctx.tex("tag", text=p["tag"]), (0, -0.15, 0.8), 0.8, rig), t_tag)
    top = H + (math.ceil(count / COLS) - 1) * (H + 0.03)
    lo, hi = area.at(-1.0, b0 - 0.1, 0), area.at(1.0, b0 + 0.1, top)  # the standing tower: what must stay in frame before it falls
    return ctx.subject(area.at(0, b0 - 0.2, 1.0), focus=end, moments={"reveal": rise, "impact": t_hit}, rider=rider_matrix, rider_end=rider_end, hero_rig=rig, hero_loc=hero_loc,
                       bounds=([min(a, b) for a, b in zip(lo, hi)], [max(a, b) for a, b in zip(lo, hi)]))
