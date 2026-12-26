"""Matte rounded pastels. Limit: the export shades flat, so roundness is a few facets rather than a smooth curve, and text is not drawn."""

import random

from blocks import empty, solid, sun
from runtime import BaseLook, bbox, disc, hex_mix, hex_shade

SURFACE = {"floor": "cfc7ea", "wall": "f4cdc4", "top": "cde8dc", "leg": "b7d9cb"}
PASTEL = ("f7c6c7", "bfe3d0", "c9d6f5", "f9dcb8", "dcc9f2", "f6eab0")
TONE = ("e6a8aa", "9ccbb3", "a7b8e6", "e8bf90", "bea6e0", "e0cf86")


def pastel(color):
    return hex_mix(color, "ffffff", 0.45)


class Look(BaseLook):
    world_color, world_strength = "f6ece6", 0.62

    def surface(self, role, make=None, tone="c8a27a", **kw):
        if role in SURFACE:
            return solid(SURFACE[role], rough=1.0)
        return solid(pastel(tone), rough=1.0, **({"emit": kw["emit"]} if "emit" in kw else {}))

    def slab(self, name, loc, size, role, make=None, tone="c8a27a", rot=(0, 0, 0), parent=None, **kw):
        if role in ("floor", "wall", "glass") or min(size) < 0.03:
            return super().slab(name, loc, size, role, make, tone, rot, parent, **kw)
        return bbox(name, loc, size, self.surface(role, make, tone, **kw), bevel=min(0.035, min(size) * 0.3), seg=3, parent=parent, rot=rot)

    def table(self, cx, cy, z_top, w, d, leg_dx, leg_h, tone="c8a27a", leg_tone="6b6e73"):
        bbox("Table", (cx, cy, z_top - 0.03), (w, d, 0.09), solid("cde8dc", rough=1.0), bevel=0.035, seg=3)
        for dx in (-leg_dx, leg_dx):
            bbox(f"TableLeg{dx}", (cx + dx, cy, leg_h / 2), (0.12, d - 0.2, leg_h), solid("b7d9cb", rough=1.0), bevel=0.04, seg=3)

    def lights(self, stage):
        sun(1.9, stage.sun_rot, color=(1.0, 0.96, 0.92))

    def box(self, name, loc, size, color, rough=0.9, emit=0.0, alpha=1.0, rot=(0, 0, 0), parent=None):
        if alpha != 1.0 or min(size) < 1e-4:
            return super().box(name, loc, size, pastel(color), 1.0, emit, alpha, rot, parent)
        return bbox(name, loc, size, self._solid(pastel(color), 1.0, emit, alpha), bevel=min(size) * 0.3, seg=3, parent=parent, rot=rot)

    def cyl(self, name, loc, radius, depth, color, rough=0.9, emit=0.0, verts=24, parent=None):
        return super().cyl(name, loc, radius, depth, pastel(color), 1.0, emit, verts, parent)

    def card(self, name, tex, loc, w, h, hero=False, i=0, slot=0, parent=None, back="dfe3e8", back_label=False):
        g = empty(name, loc, parent)
        color = "fbe29a" if hero else (pastel(back) if back != "dfe3e8" else PASTEL[i % len(PASTEL)])
        bbox(f"{name}Body", (0, 0.03, 0), (w, 0.09, h), solid(color, rough=1.0), bevel=0.035, seg=3, parent=g)
        tone = "e2bd5e" if hero else TONE[i % len(TONE)]
        r = random.Random(i + 5)
        for j, z in enumerate((0.13, 0.0, -0.13)):
            lw = r.uniform(0.22, 0.34)
            bbox(f"{name}Line{j}", (-0.02, -0.022, z * h / 0.62), (lw * w / 0.5, 0.03, 0.05), solid(tone, rough=1.0), bevel=0.012, seg=2, parent=g)
        return g

    def halo(self, parent, loc, size=1.5):
        return disc("Halo", loc, 0.78 * size / 1.5, 0.05, solid("fff0bd", rough=1.0), parent=parent)

    def tag(self, tex, loc, w, parent):
        tag = empty("LatestTag", loc, parent)
        bbox("LatestTagBody", (0, 0.02, 0), (w, 0.09, 0.3), solid("f9d27a", rough=1.0), bevel=0.035, seg=3, parent=tag)
        for j, x in enumerate((-0.2, 0.0, 0.2)):
            disc(f"LatestTagDot{j}", (x, -0.03, 0), 0.055, 0.03, solid("e2a94f", rough=1.0), parent=tag, verts=16)
        return tag


def make(ctx, params):
    return Look(ctx, params)
