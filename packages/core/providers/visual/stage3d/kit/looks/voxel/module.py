"""Every prop box and cylinder is rebuilt as a shell of cubes on the prop's own grid.

Limit: the grid is coarse by design (about 24 cells tall for one instance, 8 when many share the frame, since each cube is
real geometry in the exported scene). A part thinner than a cell becomes one cell thick, so fine parts such as glasses get chunky. Text is not drawn.
"""

import math
import random

from blocks import PI, empty, hexc, point, solid, sun, tex_noise
from runtime import BaseLook, hex_shade, voxels

ROLES = {"floor": ("floorv", ("7d8a99", "74818f", "86939f", "6d7a88")), "wall": ("wallv", ("e3e8ee", "dde3ea", "e7ecf1", "d9e0e8")), "top": ("tablev", ("c8a27a", "bd9670", "d0ab85", "b68f69")),
         "leg": ("tablev", ("c8a27a", "bd9670", "d0ab85", "b68f69"))}
MAX_CELLS = 2500


def deep(colors):
    """A texture shows its hex as written (#845). Voxels show a prop's tone deeper than a solid of the same tone, as approved."""
    return tuple("".join(f"{round(v * 255):02x}" for v in hexc(c)) for c in colors)


class Look(BaseLook):
    def surface(self, role, make=None, tone="c8a27a", **kw):
        if role in ROLES:
            name, colors = ROLES[role]
            return tex_noise(name, deep(colors), 0.5)
        if kw.get("emit"):
            return solid(tone, **kw)
        return tex_noise(f"vox{tone}", deep((tone, hex_shade(tone, 0.95), hex_shade(tone, 1.05), hex_shade(tone, 0.9))), 0.5)

    def lights(self, stage):
        sun(2.4, stage.sun_rot)
        point(stage.fill, 60, (1.0, 0.92, 0.7), 0.8)

    def _unit(self):
        res = max(8, 24 // math.ceil(math.sqrt(self.ctx.expected)))
        return self.ctx.prop_meta["size"]["h"] / res / self.ctx.inner

    def _cells(self, name, cells, v, mat, loc, rot, parent):
        o = voxels(name, cells, v, mat, parent=parent, gap=0.92)
        o.location, o.rotation_euler = loc, rot
        return o

    def box(self, name, loc, size, color, rough=0.9, emit=0.0, alpha=1.0, rot=(0, 0, 0), parent=None):
        v = self._unit()
        while True:
            n = [max(1, round(s / v)) for s in size]
            cells = [(i - (n[0] - 1) / 2, j - (n[1] - 1) / 2, k - (n[2] - 1) / 2) for i in range(n[0]) for j in range(n[1]) for k in range(n[2])
                     if i in (0, n[0] - 1) or j in (0, n[1] - 1) or k in (0, n[2] - 1)]
            if len(cells) <= MAX_CELLS:
                break
            v *= 1.4
        return self._cells(name, cells, v, self._solid(color, rough, emit, alpha), loc, rot, parent)

    def cyl(self, name, loc, radius, depth, color, rough=0.9, emit=0.0, verts=24, parent=None):
        v = self._unit()
        while True:
            r, nz = max(1, round(radius / v)), max(1, round(depth / v))
            ring = [(i, j) for i in range(-r, r + 1) for j in range(-r, r + 1) if i * i + j * j <= r * r]
            cells = [(i, j, k - (nz - 1) / 2) for i, j in ring for k in range(nz) if k in (0, nz - 1) or (i * i + j * j) >= (r - 1) ** 2]
            if len(cells) <= MAX_CELLS:
                break
            v *= 1.4
        return self._cells(name, cells, v, self._solid(color, rough, emit, 1.0), loc, (0, 0, 0), parent)

    def screen(self, name, tex, loc, size, emit=0.45, rot=(PI / 2, 0, 0), parent=None):
        """In front of the cubes of whatever it sits on, or the shell would hide it."""
        return super().screen(name, tex, (loc[0], loc[1] - self._unit() * 0.6, loc[2]), size, emit, rot, parent)

    def card(self, name, tex, loc, w, h, hero=False, i=0, slot=0, parent=None, back="dfe3e8", back_label=False):
        g = empty(name, loc, parent)
        v = w / 8
        body, fold, ink = [], [], []
        r = random.Random(i + 3)
        for ix in range(8):
            for iz in range(10):
                if ix >= 6 and iz >= 8:
                    if ix - 6 + iz - 8 <= 1:
                        fold.append((ix - 3.5, 0, iz - 4.5))
                    continue
                body.append((ix - 3.5, 0, iz - 4.5))
        for iz, n in ((6, r.randint(3, 4)), (4, r.randint(4, 6)), (2, r.randint(3, 6))):
            for ix in range(1, 1 + n):
                ink.append((ix - 3.5, -0.25, iz - 4.5))
        base = "ffd84d" if hero else ("f7f9fc", "e9eef5", "dfe9f7")[i % 3]
        if back != "dfe3e8":
            base = back  # a coloured back is the card's identity here: there is no face text to reveal
        voxels(f"{name}Body", body, v, solid(base, emit=0.5) if hero else solid(base), parent=g)
        voxels(f"{name}Fold", fold, v, solid("c9d2df"), parent=g)
        voxels(f"{name}Ink", ink, v, solid("c48a00" if hero else ("2f6fd0", "e0574f", "3fa34d")[i % 3]), parent=g)
        return g

    def halo(self, parent, loc, size=1.5):
        cells = [(i, 0, j) for i in range(-12, 13) for j in range(-12, 13) if 10 <= max(abs(i), abs(j)) or abs(i) == abs(j) and abs(i) >= 7]
        o = voxels("Halo", cells, 0.0625 * size / 1.5, solid("ffe27a", emit=1.6), parent=parent)
        o.location = loc
        return o


def make(ctx, params):
    return Look(ctx, params)
