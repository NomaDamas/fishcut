"""Glossy plastic. Prop colours keep their hue with the saturation pushed up; neutrals stay near white."""

import colorsys

from blocks import aspect, empty, image, material, plane, point, solid, sun
from runtime import BaseLook, bbox

SURFACE = {"floor": ("f2a900", 0.08), "wall": ("35c5d8", 0.25), "top": ("e8352e", 0.06), "leg": ("2d6fe0", 0.1)}
FILES = ("e8352e", "2d6fe0", "1fae5b", "f08a1d", "9b4de0", "12b5c9")


def vivid(color):
    r, g, b = [int(color[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    if s < 0.15:
        return color if v > 0.5 else "2b2b2e"
    r, g, b = colorsys.hsv_to_rgb(h, max(s, 0.8), max(v, 0.85))
    return f"{round(r * 255):02x}{round(g * 255):02x}{round(b * 255):02x}"


class Look(BaseLook):
    world_color, world_strength = "fff1d6", 0.7

    def surface(self, role, make=None, tone="c8a27a", **kw):
        if role in SURFACE:
            c, rough = SURFACE[role]
            return solid(c, rough=rough)
        return solid(vivid(tone), rough=0.15, **({"emit": kw["emit"]} if "emit" in kw else {}))

    def slab(self, name, loc, size, role, make=None, tone="c8a27a", rot=(0, 0, 0), parent=None, **kw):
        mat = self.surface(role, make, tone, **kw)
        if role in ("floor", "wall", "glass") or min(size) < 0.03:
            return super().slab(name, loc, size, role, make, tone, rot, parent, **kw)
        return bbox(name, loc, size, mat, bevel=0.02, parent=parent, rot=rot)

    def table(self, cx, cy, z_top, w, d, leg_dx, leg_h, tone="c8a27a", leg_tone="6b6e73"):
        bbox("Table", (cx, cy, z_top - 0.03), (w, d, 0.07), solid("e8352e", rough=0.06), bevel=0.02)
        for dx in (-leg_dx, leg_dx):
            bbox(f"TableLeg{dx}", (cx + dx, cy, leg_h / 2), (0.1, d - 0.2, leg_h), solid("2d6fe0", rough=0.1), bevel=0.02)

    def lights(self, stage):
        sun(2.4, stage.sun_rot)
        f = stage.fill
        point((f.x - 1.4, f.y - 3.0, f.z + 1.2), 70, (1, 1, 1), 0.3)
        point((f.x + 1.3, f.y - 3.4, f.z - 0.5), 60, (1, 1, 1), 0.3)
        point((f.x + 0.1, f.y - 4.0, f.z + 2.4), 50, (1, 1, 1), 0.3)
        point(f, 60, (1.0, 0.92, 0.7), 0.8)

    def box(self, name, loc, size, color, rough=0.9, emit=0.0, alpha=1.0, rot=(0, 0, 0), parent=None):
        mat = self._solid(vivid(color), 0.1, emit, alpha)
        b = min(size) * 0.18
        if alpha != 1.0 or b < 1e-4:
            return super().box(name, loc, size, vivid(color), 0.1, emit, alpha, rot, parent)
        return bbox(name, loc, size, mat, bevel=b, parent=parent, rot=rot)

    def cyl(self, name, loc, radius, depth, color, rough=0.9, emit=0.0, verts=24, parent=None):
        return super().cyl(name, loc, radius, depth, vivid(color), 0.1, emit, verts, parent)

    def card(self, name, tex, loc, w, h, hero=False, i=0, slot=0, parent=None, back="dfe3e8", back_label=False):
        g = empty(name, loc, parent)
        color = "ffc31a" if hero else (back if back != "dfe3e8" else FILES[i % len(FILES)])
        bbox(f"{name}Body", (0, 0.03, 0), (w, 0.075, h), solid(color, rough=0.1), bevel=0.02, seg=1, parent=g)
        sw = w * 0.76
        plane(f"{name}Sticker", (0, -0.0085, 0), (sw, sw * aspect(tex)), material(f"{name}m", image(tex), closest=False, emit=0.12, rough=0.12), rot=(1.5707963267948966, 0, 0), parent=g)
        return g

    def tag(self, tex, loc, w, parent):
        tag = empty("LatestTag", loc, parent)
        bbox("LatestTagBody", (0, 0.03, 0), (w + 0.06, 0.07, 0.34), solid("e8352e", rough=0.1), bevel=0.018, parent=tag)
        sw = w - 0.08
        plane("LatestTagFace", (0, -0.0055, 0), (sw, sw * aspect(tex)), material("LatestTagm", image(tex), closest=False, emit=0.12, rough=0.12), rot=(1.5707963267948966, 0, 0), parent=tag)
        return tag


def make(ctx, params):
    return Look(ctx, params)
