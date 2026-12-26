"""Instances rain down in random order, squash on the surface, hop once and settle. The hero lands last."""

import math

from blocks import PI
from runtime import FILL_ROWS, anim, cells

W = 0.66
H = W * 520 / 420


def build(ctx, p):
    area = ctx.stage.area
    r = ctx.rng(5)
    spots = cells(area, FILL_ROWS, ctx.rng(7), 0.06)[: p["count"]]
    order = list(range(len(spots)))
    r.shuffle(order)
    last = min(1, len(spots) - 1)
    order.remove(last)
    order.append(last)
    n = len(spots)
    ctx.expect(n)
    drop_z = p["height"]
    z0 = area.origin.z
    for i, idx in enumerate(order):
        x, y = spots[idx]
        rz = r.uniform(-0.25, 0.45)
        inst = ctx.spawn(f"Hold{i}", index=i, slot=i * 2 + 1, role="hero" if i == n - 1 else "item", pivot="foot", w=W, h=H, loc=(x, y, z0 + drop_z), lift=0.002)
        inst.root.rotation_euler = (0, 0, rz)
        t0 = -0.25 + i * 1.75 / n  # the first lands early: no empty stage
        d = 0.36

        def fn(t, x=x, y=y, t0=t0, d=d):
            if t < t0:
                return {"loc": (x, y, z0 + drop_z), "scl": 1.0}
            s = t - t0
            if s < d:
                return {"loc": (x, y, z0 + drop_z * (1 - (s / d) ** 2)), "scl": (0.88, 0.88, 1.22)}
            s -= d
            hop = 0.34
            if s < 0.11:  # squash on the surface before the hop
                q = 0.5 * math.sin(s / 0.11 * PI)
                return {"loc": (x, y, z0), "scl": (1 + 0.55 * q, 1 + 0.55 * q, 1 - 0.95 * q)}
            s2 = s - 0.11
            if s2 < hop:
                st = 0.1 * (1 - abs(2 * s2 / hop - 1))
                return {"loc": (x, y, z0 + 0.5 * (1 - (2 * s2 / hop - 1) ** 2)), "scl": (1 - st, 1 - st, 1 + st * 1.6)}
            s3 = s2 - hop
            q = 0.2 * math.exp(-8 * s3) * math.sin(s3 * 22)
            return {"loc": (x, y, z0), "scl": (1 + q * 0.6, 1 + q * 0.6, 1 - q)}
        anim(inst.root, fn)
    x, y = spots[last]
    return ctx.subject(area.world(0, 1.5, 0.4), focus=(x, y, z0 + H / 2), moments={"reveal": 1.9, "impact": 0.11})
