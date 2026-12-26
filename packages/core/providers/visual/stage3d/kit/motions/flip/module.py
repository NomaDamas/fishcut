"""A chain that snakes back and forth through the rows. Only a card has a back to reveal, so props that are not cards are rejected."""

import math

from blocks import PI, ease_io, prog
from runtime import anim

W = 0.66
H = W * 520 / 420
ROWS = [(-1.0, 4), (0.1, 3), (1.2, 4), (2.3, 3), (3.4, 4)]


def build(ctx, p):
    area = ctx.stage.area
    n = sum(c for _, c in ROWS)
    ctx.expect(n)
    yaw = area.yaw
    i = 0
    last = None
    for j, (b, cols) in enumerate(ROWS):
        spread = 0.73 + 0.06 * j  # rear rows sit farther away, so wider spacing still fits the frame
        xs = [area.xy((c_ - (cols - 1) / 2) * spread, b) for c_ in range(cols)]
        if j % 2:
            xs.reverse()
        for x, y in xs:
            last = (x, y, area.origin.z + H / 2 + 0.05)
            inst = ctx.spawn(f"Hold{i}", index=i, slot=i * 2 + 1, role="hero" if i == n - 1 else "item", w=W, h=H, loc=last, back=p["back"])
            t0 = 0.08 + 2.2 * i / n
            dur = 0.3

            def fn(t, t0=t0, dur=dur):
                s = ease_io(prog(t, t0, dur))
                over = 0.22 * math.exp(-9 * max(0, t - t0 - dur)) * math.sin(15 * max(0, t - t0 - dur)) if t > t0 + dur else 0.0
                return {"rot": (0, 0, yaw * 0.6 + PI * (1 - s) + over), "scl": 1 + 0.2 * math.sin(prog(t, t0, dur) * PI)}
            anim(inst.root, fn)
            i += 1
    return ctx.subject(area.world(0, 1.2, 0.5), focus=last, moments={"reveal": 2.2, "impact": 0.1})
