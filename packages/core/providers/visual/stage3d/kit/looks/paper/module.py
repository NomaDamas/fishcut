"""A cut-paper world. Limit: props keep their 3D shape with a warm matte colour, since flattening an arbitrary prop into layered sheets is not something a colour change can do."""

import numpy as np
from blocks import aspect, box, empty, material, plane, solid, sun, tex_noise
from runtime import BaseLook, burst_star, filtered_texture, hex_mix


def paper_label(tex, seed_name):
    warm = np.array([0.99, 0.93, 0.8])
    rng = np.random.default_rng(len(seed_name) + sum(map(ord, seed_name)))  # by position, so changing a word keeps the grain

    def fn(a):
        lum = a @ np.array([0.2126, 0.7152, 0.0722])
        return a * warm * (1 - 0.035 * rng.random(lum.shape)[..., None])
    return filtered_texture(tex, "paper", fn)


def warm(color):
    return hex_mix(color, "fff3dc", 0.25)


class Look(BaseLook):
    world_color, world_strength = "f3e6cf", 1.0

    def surface(self, role, make=None, tone="c8a27a", **kw):
        if role == "floor":
            return tex_noise("paperf", ("dcc297", "dabe93", "dec49a", "d6bc90"), 4.0)
        if role == "wall":
            return tex_noise("paperw", ("e7cea8", "e5caa3", "e9d2ab", "e0c69d"), 4.0)
        if role == "top":
            return solid("c9976a", rough=1.0)
        return solid(warm(tone), rough=1.0, **({"emit": kw["emit"]} if "emit" in kw else {}))

    def table(self, cx, cy, z_top, w, d, leg_dx, leg_h, tone="c8a27a", leg_tone="6b6e73"):
        """Flat sheets: a thin top, a front strip and two strips for legs."""
        box("Table", (cx, cy, z_top - 0.015), (w, d, 0.02), solid("c9976a", rough=1.0))
        front = cy - d / 2
        box("TableEdge", (cx, front, z_top - 0.04), (w, 0.01, 0.06), solid("b5835a", rough=1.0))
        for dx in (-leg_dx + 0.05, leg_dx - 0.05):
            box(f"TableLeg{dx}", (cx + dx, front + 0.01, leg_h / 2), (0.14, 0.01, leg_h), solid("b5835a", rough=1.0))

    def decor(self, stage):
        """Cut paper layered on the back wall, standing off it so each sheet drops a shadow."""
        wall, floor = stage.wall_y, stage.floor_z
        for j, (x, z, sx, sz, c, rz, y) in enumerate(((-2.2, 1.6, 2.6, 2.4, "e6b98f", 0.1, 0.14), (2.3, 1.9, 2.4, 3.0, "bcd0be", -0.08, 0.19), (0.1, 0.9, 7.0, 1.0, "d99a78", 0.02, 0.29),
                                                      (-1.3, 4.6, 1.5, 0.5, "fff7e6", 0.03, 0.14), (1.6, 3.9, 1.8, 0.55, "fff7e6", -0.05, 0.14))):
            box(f"Sheet{j}", (x, wall - y, floor + z), (sx, 0.01, sz), solid(c, rough=1.0), rot=(0, rz, 0))

    def lights(self, stage):
        rx, ry, rz = stage.sun_rot
        sun(2.5, (rx - 8, ry - 4, rz - 10), color=(1.0, 0.95, 0.86))

    def box(self, name, loc, size, color, rough=0.9, emit=0.0, alpha=1.0, rot=(0, 0, 0), parent=None):
        return super().box(name, loc, size, warm(color), 1.0, emit, alpha, rot, parent)

    def cyl(self, name, loc, radius, depth, color, rough=0.9, emit=0.0, verts=24, parent=None):
        return super().cyl(name, loc, radius, depth, warm(color), 1.0, emit, verts, parent)

    def card(self, name, tex, loc, w, h, hero=False, i=0, slot=0, parent=None, back="dfe3e8", back_label=False):
        g = empty(name, loc, parent)
        box(f"{name}Back", (0, 0.004, 0), (w + 0.03, 0.006, h + 0.03), solid(back if back != "dfe3e8" else "fff7e6", rough=1.0), parent=g)
        plane(f"{name}Front", (0, -0.0005, 0), (w, h), material(f"{name}m", paper_label(tex, f"ver{slot:02d}"), closest=False, emit=0.08, rough=1.0), rot=(1.5707963267948966, 0, 0), parent=g)
        return g

    def halo(self, parent, loc, size=1.5):
        return burst_star("Halo", loc, 0.95 * size / 1.5, 0.62 * size / 1.5, 16, solid("f5c04a", rough=1.0), parent=parent)

    def tag(self, tex, loc, w, parent):
        tag = empty("LatestTag", loc, parent)
        h = w * aspect(tex)
        box("LatestTagBack", (0, 0.004, 0), (w + 0.02, 0.006, h + 0.02), solid("fff7e6"), parent=tag)
        plane("LatestTagFace", (0, 0, 0), (w, h), material("LatestTagm", paper_label(tex, "latest_tag"), closest=False, emit=0.08, rough=0.6), rot=(1.5707963267948966, 0, 0), parent=tag)
        return tag


def make(ctx, params):
    return Look(ctx, params)
