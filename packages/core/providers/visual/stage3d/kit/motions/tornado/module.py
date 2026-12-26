"""The storm is shaped around what the camera sees: the front of each turn passes low, below the centre instance, the sides
pass outside it and the back passes behind it, so the orbit never crosses the hero's face."""

import math

from blocks import PI, ease_io, ease_out, empty, prog
from mathutils import Vector
from runtime import anim, pop

W = 0.66
H = W * 520 / 420


def build(ctx, p):
    area = ctx.stage.area
    n = p["count"]
    ctx.expect(n + 1)
    c = area.at(0, 0.9, 0.0)
    rig_at = Vector((c.x, c.y, c.z + 1.55))
    rig = empty("HeroRig", rig_at)
    rig.rotation_euler = (0, 0, area.yaw)
    hero = ctx.spawn("Hero", index=n, slot=16, role="hero", w=W, h=H, parent=rig)
    anim(hero.root, lambda t: {"scl": 1.2 + 0.35 * ease_out(prog(t, 0.1, 0.6))})
    if p["halo"]:
        pop(ctx.look.halo(rig, (0, 0.1, 0), 1.45), 0.45)
    if p["tag"]:
        pop(ctx.look.tag(ctx.tex("tag", text=p["tag"]), (0, -0.15, 0.82), 0.85, rig), 0.65)
    r = ctx.rng(9)
    for i in range(n):
        a0 = i * 2.39996
        low = 0.38 + 0.55 * i / (n - 1) if n > 1 else 0.38
        rad = 1.12 + 0.28 * (i % 3) / 2
        inst = ctx.spawn(f"F{i}", index=i, slot=i, w=W, h=H)
        flat = Vector((*area.xy(r.uniform(-1.4, 1.4), r.uniform(-1.1, 3.2)), c.z + 0.02 + inst.thick))

        def fn(t, a0=a0, low=low, rad=rad, flat=flat):
            lift = ease_io(prog(t, 0.0 + low * 0.2, 0.55))
            ang = a0 + 1.6 * t + 1.1 * t * t  # the spin keeps gaining speed
            s, co = math.sin(ang), math.cos(ang)
            away = s * rad * (0.75 if s > 0 else 1.15)  # a shallower back keeps the far side inside the frame
            z = low + 0.08 * t + 0.42 * rad * ((s + 1) / 2) ** 2  # low in front of the hero, higher behind it
            helix = c + area.across * (co * rad) + area.away * away + Vector((0, 0, z))
            return {"loc": flat.lerp(helix, lift), "rot": (-PI / 2 * (1 - lift), 0, (ang + PI / 2) * lift)}
        anim(inst.root, fn)
    return ctx.subject(area.world(0, 0.9, 0.9), focus=rig_at, focus_size=1.4, moments={"reveal": 0.65, "impact": 0.65}, hero_rig=rig, hero_loc=lambda t: rig_at)
