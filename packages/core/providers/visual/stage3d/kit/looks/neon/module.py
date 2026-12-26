"""Dark bodies with emissive edges, on a glowing grid. Limit: no bloom in the pipeline, so a glow is stacked faint squares that can show steps,
and a prop's own colours survive only as the hue of its edges; a thin part may read as lines only."""

import colorsys

import numpy as np
from blocks import aspect, box, empty, material, plane, point, solid, sun
from runtime import BaseLook, filtered_texture, panel, quads_mesh

SURFACE = {"floor": ("0a0e20", 0.22), "wall": ("0d1228", 0.5), "top": ("10152e", 0.15), "leg": ("151b38", 0.9)}
EDGES = ("37f2ff", "ff4fd8", "6cff8f", "8f7bff")


def neon_label(tex, hero):
    tint = np.array([1.0, 0.82, 0.25]) if hero else np.array([0.45, 0.95, 1.0])
    dark = np.array([0.03, 0.045, 0.1])

    def fn(a):
        lum = a @ np.array([0.2126, 0.7152, 0.0722])
        ink = np.clip((0.85 - lum) / 0.7, 0, 1)[..., None]
        return dark + ink * (tint - dark)
    return filtered_texture(tex, "neon", fn)


def glow_color(color):
    r, g, b = [int(color[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    if s < 0.15:
        return "37f2ff"  # white and grey parts: the look's own cyan
    r, g, b = colorsys.hsv_to_rgb(h, 0.75, 1.0)
    return f"{round(r * 255):02x}{round(g * 255):02x}{round(b * 255):02x}"


def neon_frame(name, w, h, color, parent, thick=0.014, emit=2.6, y=-0.012):
    m = solid(color, emit=emit)
    for j, (x, z, sx, sz) in enumerate(((0, h / 2, w + thick, thick), (0, -h / 2, w + thick, thick), (-w / 2, 0, thick, h + thick), (w / 2, 0, thick, h + thick))):
        box(f"{name}Edge{j}", (x, y, z), (sx, thick, sz), m, parent=parent)


class Look(BaseLook):
    world_color, world_strength = "070a18", 1.0

    def surface(self, role, make=None, tone="c8a27a", **kw):
        if role in SURFACE:
            c, rough = SURFACE[role]
            return solid(c, rough=rough) if rough != 0.9 else solid(c)
        if role == "glass":
            return solid(glow_color(tone), emit=1.1)
        return solid("10152e", rough=0.5)

    def slab(self, name, loc, size, role, make=None, tone="c8a27a", rot=(0, 0, 0), parent=None, **kw):
        o = super().slab(name, loc, size, role, make, tone, rot, parent, **kw)
        if role == "top":  # a big surface glows at its rim
            self._rim(name, loc, size)
        return o

    def _rim(self, name, loc, size):
        m = solid("ff4fd8", emit=3.0)
        x, y, z = loc
        sx, sy, sz = size
        top = z + sz / 2 - 0.03
        for j, (dx, dy, wx, wy) in enumerate(((0, -sy / 2, sx + 0.02, 0.02), (0, sy / 2, sx + 0.02, 0.02), (-sx / 2, 0, 0.02, sy + 0.02), (sx / 2, 0, 0.02, sy + 0.02))):
            box(f"{name}Rim{j}", (x + dx, y + dy, top), (wx, wy, 0.07), m)

    def table(self, cx, cy, z_top, w, d, leg_dx, leg_h, tone="c8a27a", leg_tone="6b6e73"):
        box("Table", (cx, cy, z_top - 0.03), (w, d, 0.06), solid("10152e", rough=0.15))
        self._rim("Table", (cx, cy, z_top - 0.03), (w, d, 0.06))
        for dx in (-leg_dx, leg_dx):
            box(f"TableLeg{dx}", (cx + dx, cy, leg_h / 2), (0.08, d - 0.2, leg_h), solid("151b38"))

    def decor(self, stage):
        m = solid("2a3fa8", emit=1.3)
        wall, floor = stage.wall_y, stage.floor_z
        q = []
        for i in range(-20, 21):
            x = i * 0.8
            q.append([(x - 0.012, -20, floor + 0.003), (x + 0.012, -20, floor + 0.003), (x + 0.012, wall, floor + 0.003), (x - 0.012, wall, floor + 0.003)])
            q.append([(x - 0.012, wall, floor), (x + 0.012, wall, floor), (x + 0.012, wall, floor + 9), (x - 0.012, wall, floor + 9)])
        for i in range(0, 29):
            y = wall - 0.04 - i * 0.8
            q.append([(-16, y - 0.012, floor + 0.003), (16, y - 0.012, floor + 0.003), (16, y + 0.012, floor + 0.003), (-16, y + 0.012, floor + 0.003)])
        for i in range(0, 12):
            z = floor + i * 0.8
            q.append([(-16, wall, z - 0.012), (16, wall, z - 0.012), (16, wall, z + 0.012), (-16, wall, z + 0.012)])
        quads_mesh("Grid", q, m)

    def lights(self, stage):
        sun(0.35, stage.sun_rot, color=(0.5, 0.6, 1.0))
        f = stage.fill
        point((f.x - 1.8, f.y + 0.2, f.z - 0.4), 90, (0.2, 0.9, 1.0), 0.8)
        point((f.x + 1.8, f.y + 0.2, f.z - 1.0), 90, (1.0, 0.3, 0.85), 0.8)
        point(f, 60, (1.0, 0.85, 0.4), 0.8)

    def box(self, name, loc, size, color, rough=0.9, emit=0.0, alpha=1.0, rot=(0, 0, 0), parent=None):
        if alpha != 1.0:
            return super().box(name, loc, size, glow_color(color), rough, max(emit, 1.0), alpha, rot, parent)
        g = empty(name, loc, parent)
        g.rotation_euler = rot
        box(f"{name}Body", (0, 0, 0), size, solid("0c1124", rough=0.8), parent=g)
        sx, sy, sz = size
        t = max(min(size) * 0.14, 0.012 / self.ctx.inner)
        m = solid(glow_color(color), emit=2.6)
        for j, (dx, dz) in enumerate(((-1, -1), (-1, 1), (1, -1), (1, 1))):
            box(f"{name}EY{j}", (dx * sx / 2, 0, dz * sz / 2), (t, sy + t, t), m, parent=g)
            box(f"{name}EX{j}", (0, dx * sy / 2, dz * sz / 2), (sx + t, t, t), m, parent=g)
            box(f"{name}EZ{j}", (dx * sx / 2, dz * sy / 2, 0), (t, t, sz + t), m, parent=g)
        return g

    def cyl(self, name, loc, radius, depth, color, rough=0.9, emit=0.0, verts=24, parent=None):
        g = empty(name, loc, parent)
        super().cyl(f"{name}Body", (0, 0, 0), radius, depth, "0c1124", 0.8, 0.0, verts, g)
        t = max(depth * 0.1, 0.01 / self.ctx.inner)
        for j, z in enumerate((-depth / 2, depth / 2)):
            super().cyl(f"{name}Rim{j}", (0, 0, z), radius * 1.03, t, glow_color(color), 0.9, 2.6, verts, g)
        return g

    def card(self, name, tex, loc, w, h, hero=False, i=0, slot=0, parent=None, back="dfe3e8", back_label=False):
        g = empty(name, loc, parent)
        color = "ffd84d" if hero else EDGES[i % len(EDGES)]
        box(f"{name}Back", (0, 0.012, 0), (w, 0.024, h), solid(back if back != "dfe3e8" else "0c1124", rough=0.8), parent=g)
        plane(f"{name}Front", (0, -0.0005, 0), (w - 0.02, h - 0.02), material(f"{name}m", neon_label(tex, hero), closest=False, emit=1.0, rough=0.9), rot=(1.5707963267948966, 0, 0), parent=g)
        neon_frame(name, w, h, color, g)
        plane(f"{name}Glow", (0, 0.03, 0), (w + 0.16, h + 0.16), solid(color, emit=1.2, alpha=0.16), rot=(1.5707963267948966, 0, 0), parent=g)
        return g

    def halo(self, parent, loc, size=1.5):
        halo = empty("Halo", loc, parent)
        for j in range(8):  # no bloom in the pipeline: a stack of faint squares makes a falloff
            sz = (0.85 + 0.16 * j) * size / 1.5
            plane(f"HaloGlow{j}", (0, 0.015 * j, 0), (sz, sz), solid("ffd84d", emit=1.4, alpha=0.085), rot=(1.5707963267948966, 0, 0), parent=halo)
        return halo

    def tag(self, tex, loc, w, parent):
        tag = empty("LatestTag", loc, parent)
        h = w * aspect(tex)
        box("LatestTagBack", (0, 0.011, 0), (w + 0.02, 0.02, h + 0.02), solid("0c1124"), parent=tag)
        plane("LatestTagFace", (0, 0, 0), (w, h), material("LatestTagm", neon_label(tex, True), closest=False, emit=1.0, rough=0.6), rot=(1.5707963267948966, 0, 0), parent=tag)
        neon_frame("LatestTag", w, h, "ffd84d", tag, y=-0.01)
        return tag


def make(ctx, params):
    return Look(ctx, params)
