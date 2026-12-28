"""A single instance at its natural size pops up at the middle of the area."""

from blocks import TINY, spring
from runtime import anim


def build(ctx, p):
    area = ctx.stage.area
    t0 = ctx.cue("pop")
    size = ctx.prop_meta["size"]
    inst = ctx.spawn("Prop", role="hero" if p["hero"] else "item", pivot="foot", w=size["w"] if ctx.prop_meta.get("sized") else None, loc=area.at(0, 0, 0))
    g = p["scale"]
    anim(inst.root, lambda t: {"scl": max(TINY, g * spring(t, t0, 5.5, 14.0)) if t >= t0 else TINY})
    focus = area.world(0, 0, inst.h * g / 2)
    return ctx.subject(area.world(0, 0, inst.h * g / 2), focus=focus, focus_size=max(inst.h * g * 0.62, 0.5), moments={"reveal": t0 + 0.2, "impact": t0})
