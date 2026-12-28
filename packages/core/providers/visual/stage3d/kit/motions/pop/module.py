"""Staggered rows pop up from the front row back."""

from blocks import TINY, spring
from mathutils import Vector
from runtime import FILL_ROWS, anim, cells

W = 0.66
H = W * 520 / 420


def build(ctx, p):
    area = ctx.stage.area
    spots = cells(area, FILL_ROWS, ctx.rng(2), 0.02)
    o = area.origin
    spots.sort(key=lambda q: (Vector((q[0] - o.x, q[1] - o.y, 0)).dot(area.away), -q[0]))
    spots = spots[: p["count"]]
    n = len(spots)
    ctx.expect(n)
    hero_at = min(6, n - 1)
    for i, (x, y) in enumerate(spots):
        inst = ctx.spawn(f"Hold{i}", index=i, slot=i * 3, role="hero" if i == hero_at else "item", pivot="foot", w=W, h=H, loc=(x, y, o.z), lift=0.002)
        t0 = 0.05 + 1.75 * i / n
        anim(inst.root, lambda t, t0=t0: {"scl": max(TINY, spring(t, t0, 5.0, 14.0)) if t >= t0 else TINY})
    x, y = spots[hero_at]
    return ctx.subject(area.world(0, 1.5, 0.4), focus=(x, y, o.z + H / 2), moments={"reveal": 0.5, "impact": 0.1})
