"""What the kit's module.py files use inside Blender: the small contracts between the five kinds, on top of blocks.py.

    stage  -> Stage: the furniture, one action Area, a home camera view, lights and named landmarks
    look   -> BaseLook: every material and shape; stages and props never choose a material themselves
    prop   -> built into an Instance by ctx.spawn(); knows nothing of motion or camera
    motion -> places and animates Instances in the Area; knows nothing of what a prop is; returns a Subject
    camera -> reads the Subject (centre, focus, moments); knows no scene coordinates

Time: module code is written against a 3-second design timeline. ctx.anim and camera_path scale real time onto it, so a
cut of any length keeps its proportions. ctx.cue() converts the cut's cues (real seconds) onto the same timeline.
"""

import math
import random
from pathlib import Path

import bmesh
import blocks
import bpy
from blocks import PI, TINY, aspect, box, cyl, ease_io, ease_out, empty, image, material, plane, point, prog, setup, sign, solid, spring, sun
from mathutils import Euler, Matrix, Vector
from registry import cli_command, texture_name

DESIGN_T = 3.0


def lerp(a, b, s):
    return a + (b - a) * s


def vlerp(a, b, s):
    return Vector(a).lerp(Vector(b), s)


def ease_expo(x):
    """Very fast in the middle, a dead-precise stop."""
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    return 0.5 * 2 ** (20 * x - 10) if x < 0.5 else 1 - 0.5 * 2 ** (-20 * x + 10)


def look_matrix(pos, tgt, roll=0.0):
    pos, tgt = Vector(pos), Vector(tgt)
    f = (tgt - pos).normalized()
    r = f.cross(Vector((0, 0, 1))).normalized()
    u = r.cross(f)
    rot = Matrix((r, u, -f)).transposed().to_4x4()
    return Matrix.Translation(pos) @ rot @ Matrix.Rotation(roll, 4, "Z")


def time_scale():
    return DESIGN_T / (blocks.N / blocks.FPS)


def anim(obj, fn):
    """blocks.anim on the design timeline: fn(t) with t from 0 to 3 whatever the cut's real length."""
    k = time_scale()
    blocks.anim(obj, lambda t: fn(t * k))


def pop(obj, t0, s=1.0):
    anim(obj, lambda t: {"scl": max(TINY, s * spring(t, t0)) if t >= t0 else TINY})


def camera_matrix(fn, lens=24):
    """fn(t) -> a world matrix for the camera, keyed on every frame (real roll and shake, no Track To)."""
    scene = bpy.context.scene
    cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.lens = lens
    cam.data.sensor_fit = "VERTICAL"  # lens 24: the frame is as tall as the distance to the subject
    cam.data.clip_start = 0.01
    k = time_scale()
    for f in range(1, blocks.N + 1):
        loc, rot, _ = fn((f - 1) / blocks.FPS * k).decompose()
        cam.location = loc
        cam.rotation_euler = rot.to_euler("XYZ")
        cam.keyframe_insert("location", frame=f)
        cam.keyframe_insert("rotation_euler", frame=f)
    return cam


def camera_path(fn, lens=24):
    """fn(t) -> (position, look-at point[, roll])."""
    def m(t):
        r = fn(t)
        return look_matrix(r[0], r[1], r[2] if len(r) > 2 else 0.0)
    return camera_matrix(m, lens)


# ---------------------------------------------------------------- mesh helpers


def bbox(name, loc, size, mat, bevel=0.02, seg=1, parent=None, rot=(0, 0, 0)):
    """A box with chamfered (seg 1) or rounded (seg 3) edges. The export shades flat, so the chamfers catch the light."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    bmesh.ops.bevel(bm, geom=list(bm.verts) + list(bm.edges), offset=bevel, offset_type="OFFSET", segments=seg, profile=0.5, affect="EDGES")
    return _finish(name, bm, mat, loc, rot, parent)


def _finish(name, bm, mat, loc=(0, 0, 0), rot=(0, 0, 0), parent=None):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(mat)
    o.location = loc
    o.rotation_euler = rot
    if parent is not None:
        o.parent = parent
    return o


def voxels(name, cells, v, mat, parent=None, gap=0.9):
    """Cubes of edge v at grid cells (i, j, k), one mesh, so many cubes stay one animated object."""
    bm = bmesh.new()
    for c in cells:
        bmesh.ops.create_cube(bm, size=v * gap, matrix=Matrix.Translation(Vector(c) * v))
    return _finish(name, bm, mat, parent=parent)


def quads_mesh(name, quads, mat):
    bm = bmesh.new()
    for q in quads:
        bm.faces.new([bm.verts.new(v) for v in q])
    return _finish(name, bm, mat)


def disc(name, loc, r, depth, mat, parent=None, verts=32, facing_y=True):
    o = cyl(name, (0, 0, 0), r, depth, mat, verts=verts, rot=(PI / 2, 0, 0) if facing_y else (0, 0, 0))
    o.location = loc
    if parent is not None:
        o.parent = parent
    return o


def burst_star(name, loc, r_out, r_in, n, mat, parent=None):
    """A flat many-pointed star facing -Y."""
    bm = bmesh.new()
    pts = []
    for i in range(2 * n):
        a = i * PI / n
        rr = r_out if i % 2 == 0 else r_in
        pts.append(bm.verts.new((rr * math.cos(a), 0, rr * math.sin(a))))
    c = bm.verts.new((0, 0, 0))
    for i in range(2 * n):
        bm.faces.new((c, pts[i], pts[(i + 1) % (2 * n)]))
    return _finish(name, bm, mat, loc=loc, parent=parent)


def hex_mix(a, b, s):
    """Mix two hex colours in display space."""
    pa, pb = [[int(h[i : i + 2], 16) for i in (0, 2, 4)] for h in (a, b)]
    return "".join(f"{round(lerp(x, y, s)):02x}" for x, y in zip(pa, pb))


def hex_shade(h, k):
    return "".join(f"{min(255, round(int(h[i : i + 2], 16) * k)):02x}" for i in (0, 2, 4))


# ---------------------------------------------------------------- the action area and what a stage returns


class Area:
    """Where a motion plays: a at the viewer's right, b away from the viewer, z up from the surface. Motions never use world axes."""

    def __init__(self, origin, w, d, yaw=0.0, front=None, floor=0.0, mount=None, world_origin=None):
        self.origin = Vector(origin)
        self.w, self.d, self.yaw = w, d, yaw
        self.across = Vector((math.cos(yaw), math.sin(yaw), 0))
        self.away = Vector((-math.sin(yaw), math.cos(yaw), 0))
        self.front = d / 2 if front is None else front  # surface in front of the origin, along -away
        self.floor = floor  # the floor's height relative to the surface (negative)
        self.mount = mount  # instances hang from this when the whole area moves (a turntable)
        self.world_origin = Vector(world_origin) if world_origin is not None else self.origin

    def at(self, a, b, z=0.0):
        return self.origin + self.across * a + self.away * b + Vector((0, 0, z))

    def xy(self, a, b):
        p = self.at(a, b)
        return p.x, p.y

    def world(self, a, b, z=0.0):
        return self.world_origin + self.across * a + self.away * b + Vector((0, 0, z))


class Stage:
    """home: the stage's own view (position, look-at, lens). elev tilts the views cameras derive from the subject,
    so a low room and a high 3/4 desk share camera modules. sweep is the arc an orbit can use without hitting a wall."""

    def __init__(self, area, home, lens, elev=0.0, scale=1.0, sun_energy=2.2, sun_rot=(50, -10, -30), fill=(0, 0, 2.5), fill_energy=80,
                 fill_color=(1.0, 0.92, 0.7), wall_y=None, floor_z=0.0, landmarks=None, sweep=(-72, 18)):
        self.area, self.home, self.lens, self.elev, self.scale = area, (Vector(home[0]), Vector(home[1])), lens, elev, scale
        self.sun_energy, self.sun_rot, self.fill, self.fill_energy, self.fill_color = sun_energy, sun_rot, Vector(fill), fill_energy, fill_color
        self.wall_y, self.floor_z, self.landmarks, self.sweep = wall_y, floor_z, landmarks or {}, sweep


class Subject:
    """What a camera may know. center and focus are world points, moments are design seconds, rider and hero_rig only exist
    when the motion provides them (module.json: provides, and a camera's requires, reject the rest before anything renders)."""

    def __init__(self, ctx, center, focus=None, focus_size=1.0, moments=None, rider=None, rider_end=None, hero_rig=None, hero_loc=None, bounds=None):
        self.ctx, self.stage, self.area = ctx, ctx.stage, ctx.stage.area
        self.center = Vector(center)
        self.focus = Vector(focus) if focus is not None else self.center
        self.focus_size = focus_size
        self.moments = moments or {}
        self.rider, self.rider_end = rider, rider_end
        self.hero_rig, self.hero_loc = hero_rig, hero_loc
        self.bounds = bounds
        self.lens = ctx.stage.lens
        self.scale = ctx.stage.scale
        self.home_pos, self.home_tgt = self._fitted_home()

    def moment(self, name, default):
        return self.moments.get(name, default)

    def _project(self, pos, tgt, p):
        m = look_matrix(pos, tgt).inverted() @ Vector(p)
        k = self.lens / 12  # vertical sensor 24
        if m.z >= 0:
            return None
        return 540 + m.x / -m.z * k * 960, 960 - m.y / -m.z * k * 960

    def _fitted_home(self):
        """The stage's home view, pulled straight back only if the motion's declared bounds would leave the frame at the top or sides."""
        pos, tgt = self.stage.home
        if not self.bounds:
            return pos, tgt
        lo, hi = self.bounds
        corners = [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
        back = pos - tgt
        for step in range(151):
            p = tgt + back * (1 + 0.02 * step)
            xy = [self._project(p, tgt, c) for c in corners]
            if all(q and q[1] >= -20 and -20 <= q[0] <= 1100 for q in xy):  # a few pixels off a corner of the box is not a crop
                return p, tgt
        return p, tgt

    def local(self, x, y, z):
        """A point around the subject's centre: x across, y away, z up, in stage scale."""
        a = self.area
        return self.center + (a.across * x + a.away * y + Vector((0, 0, z))) * self.scale

    def view(self, side, back, lift, around=None, scale=None):
        """A viewpoint: side across, back toward the viewer, lift up, tilted by the stage's elevation."""
        a, e = self.area, self.stage.elev
        k = self.scale if scale is None else scale
        return (self.center if around is None else around) + (a.across * side - a.away * (back * math.cos(e)) + Vector((0, 0, lift + back * math.sin(e)))) * k

    def near(self, side, back, lift):
        """A viewpoint close to the focus, sized by what the focus is."""
        return self.view(side, back, lift, around=self.focus, scale=self.focus_size)


# ---------------------------------------------------------------- looks


class BaseLook:
    """The default look. Stage calls: world, slab, table, decor, lights. Prop calls: box, cyl, plate, screen, card, halo, tag.
    A look overrides what it changes; a prop or stage that goes through these works in every look."""

    name = "block"
    world_color, world_strength = "e3e7ee", 0.9

    def __init__(self, ctx, params):
        self.ctx, self.params = ctx, params

    # the world
    def world(self):
        setup(self.world_color, self.world_strength)

    def surface(self, role, make=None, tone="c8a27a", **kw):
        """A stage's material for a role (floor, wall, top, leg, trim, wood, decor...). make is the stage's own block appearance."""
        return make() if make else solid(tone, **kw)

    def slab(self, name, loc, size, role, make=None, tone="c8a27a", rot=(0, 0, 0), parent=None, **kw):
        return box(name, loc, size, self.surface(role, make, tone, **kw), rot=rot, parent=parent)

    def table(self, cx, cy, z_top, w, d, leg_dx, leg_h, tone="c8a27a", leg_tone="6b6e73"):
        """A table whose top surface is at z_top."""
        self.slab("Table", (cx, cy, z_top - 0.03), (w, d, 0.06), "top", tone=tone)
        for dx in (-leg_dx, leg_dx):
            self.slab(f"TableLeg{dx}", (cx + dx, cy, leg_h / 2), (0.08, d - 0.2, leg_h), "leg", tone=leg_tone)

    def decor(self, stage):
        """Anything the look adds to the world once the stage stands (neon grids, cut paper)."""

    def lights(self, stage):
        sun(stage.sun_energy, stage.sun_rot)
        point(stage.fill, stage.fill_energy, stage.fill_color, 0.8)

    # shapes for props
    def box(self, name, loc, size, color, rough=0.9, emit=0.0, alpha=1.0, rot=(0, 0, 0), parent=None):
        return box(name, loc, size, self._solid(color, rough, emit, alpha), rot=rot, parent=parent)

    def cyl(self, name, loc, radius, depth, color, rough=0.9, emit=0.0, verts=24, parent=None):
        o = cyl(name, loc, radius, depth, self._solid(color, rough, emit, 1.0), verts=verts)
        if parent is not None:
            o.parent = parent
        return o

    def _solid(self, color, rough, emit, alpha):
        kw = {}
        if rough != 0.9:
            kw["rough"] = rough
        if emit:
            kw["emit"] = emit
        if alpha != 1.0:
            kw["alpha"] = alpha
        return solid(color, **kw)

    def plate(self, name, loc, size, mat, rot=(0, 0, 0), parent=None):
        """A flat textured face (a drawn face, a dial) that keeps its image in every look."""
        return plane(name, loc, size, mat, rot=rot, parent=parent)

    def screen(self, name, tex, loc, size, emit=0.45, rot=(PI / 2, 0, 0), parent=None):
        return plane(name, loc, size, material(f"scr_{tex}", image(tex), emit=emit, closest=False, rough=0.5), rot=rot, parent=parent)

    def sign(self, name, tex, width, loc, rz=0.0, emit=0.3, backing="9aa3b0"):
        """A drawn board on a wall."""
        holder = sign(tex, width, loc, rz=rz, emit=emit, backing=backing)
        holder.name = name
        return holder

    def card(self, name, tex, loc, w, h, hero=False, i=0, slot=0, parent=None, back="dfe3e8", back_label=False):
        """A labelled flat thing, facing -Y: the file icon of the variations, the look's own version of it in others."""
        g = empty(name, loc, parent)
        hh = w * aspect(tex)
        box(f"{name}Back", (0, 0.012, 0), (w, 0.024, hh), solid(back), parent=g)
        plane(f"{name}Front", (0, -0.0005, 0), (w, hh), material(f"{name}m", image(tex), closest=False, emit=0.25, rough=0.6), rot=(PI / 2, 0, 0), parent=g)
        if back_label:  # someone riding the card sees its back: the same name, readable from behind its top edge
            plane(f"{name}BackLabel", (0, 0.0255, 0), (w, h), material(f"{name}bm", image(tex), closest=False, emit=0.25, rough=0.6), rot=(-PI / 2, 0, 0), parent=g)
        return g

    def halo(self, parent, loc, size=1.5):
        return plane("Halo", loc, (size, size), solid("ffe27a", emit=2.2, alpha=0.85), rot=(PI / 2, 0, 0), parent=parent)

    def tag(self, tex, loc, w, parent):
        return panel("LatestTag", tex, loc, w, parent=parent, emit=0.5, backing="c48a00")


def panel(name, tex, loc, w, parent=None, emit=0.3, depth=0.02, backing="2b2b2e"):
    g = empty(name, loc, parent)
    h = w * aspect(tex)
    if backing:
        box(f"{name}Back", (0, depth / 2 + 0.001, 0), (w + 0.02, depth, h + 0.02), solid(backing), parent=g)
    plane(f"{name}Face", (0, 0, 0), (w, h), material(f"{name}m", image(tex), closest=False, emit=emit, rough=0.6), rot=(PI / 2, 0, 0), parent=g)
    return g


def filtered_texture(tex, prefix, fn):
    """A look's own version of a drawn label: fn(rgb top-down floats 0..1) -> the same shape. Saved with the scene by export_unity."""
    import numpy as np

    name = f"{prefix}_{tex}"
    if name in bpy.data.images:
        return bpy.data.images[name]
    src = image(tex)
    w, h = src.size
    px = np.empty(w * h * 4, dtype=np.float32)
    src.pixels.foreach_get(px)
    rgb = np.round(px.reshape(h, w, 4)[::-1, :, :3] * 255) / 255  # stored bytes, top row first as PNG has them
    out = (np.clip(fn(rgb.astype(float)), 0, 1) * 255).astype("uint8")
    rgba = np.concatenate([out[::-1].astype(np.float32) / 255, np.ones((h, w, 1), dtype=np.float32)], axis=2)
    img = bpy.data.images.new(name, w, h)
    img.pixels.foreach_set(rgba.ravel())
    img.update()
    return img


# ---------------------------------------------------------------- layouts in area units

# Staggered rows that fill a desk-sized area from the front row back: (b, [a...]). Rear rows are wider, as the view narrows them.
FILL_ROWS = [(-1.1, (-0.95, -0.32, 0.32, 0.95)), (-0.1, (-1.2, -0.6, 0.0, 0.6, 1.2)), (0.95, (-1.0, -0.33, 0.33, 1.0)), (2.0, (-1.4, -0.7, 0.0, 0.7, 1.4)),
             (3.05, (-1.15, -0.38, 0.38, 1.15)), (4.1, (-1.6, -0.8, 0.0, 0.8, 1.6))]


def cells(area, rows, r, jitter=0.05):
    return [area.xy(x + r.uniform(-jitter, jitter), b + r.uniform(-jitter, jitter)) for b, xs in rows for x in xs]


# ---------------------------------------------------------------- instances and the context modules get


class Instance:
    """One built prop. root is what a motion animates; the prop hangs from it, centred on or standing at root's origin."""

    def __init__(self, root, body, w, d, h, role, index, slot, back):
        self.root, self.body, self.w, self.d, self.h = root, body, w, d, h
        self.role, self.index, self.slot, self.back = role, index, slot, back
        self.hero = role == "hero"
        self.parts = {}

    @property
    def thick(self):
        """How much higher the centre must sit when the instance lies on its back. Thin cards are 0: they lie flat as drawn."""
        return max(0.0, self.d / 2 - 0.05)


class Ctx:
    """Handed to every module: the chosen look and stage, the cut's cues and seed, and spawn() for building the chosen prop."""

    def __init__(self, cut, reg, loader, tex_dir):
        self.cut, self.reg, self._load, self.tex_dir = cut, reg, loader, Path(tex_dir)
        self.seed = cut["seed"]
        self.params = cut["params"]
        self.look = None
        self.stage = None
        self.prop_meta = reg.get("prop", cut["prop"])
        self._prop = loader("prop", cut["prop"])
        self.motion_meta = reg.get("motion", cut["motion"])
        self.expected = 1
        self.inner = 1.0  # a prop that scales its own group says so, so a look can size its detail (voxels) in the prop's units

    def rng(self, base):
        return random.Random(base + self.seed)

    def cue(self, name):
        """A cue on the design timeline: the cut's value in real seconds if it gives one, else the motion's default."""
        if name in self.cut["cues"]:
            return self.cut["cues"][name] * time_scale()
        return self.motion_meta["cues"][name]

    def tex(self, style, **fields):
        """The name of a drawn texture. labels.py drew it from the module's "textures" data before Blender started."""
        name = texture_name(style, **fields)
        if not (self.tex_dir / f"{name}.png").is_file():
            raise SystemExit(f"texture {name} ({style} {fields}) is missing from {self.tex_dir}: render through {cli_command('3d render')}")
        return name

    def expect(self, n):
        """How many instances this motion will spawn, so a costly look can spend less on each."""
        self.expected = max(1, n)

    def fit_size(self, w, h=None):
        """The (w, d, h) an instance would have if spawned at this size, before building it."""
        size = self.prop_meta["size"]
        if self.prop_meta.get("sized"):
            return w, size["d"], w * size["h"] / size["w"]
        k = 1.0 if w is None else min(w / size["w"], (h or w * size["h"] / size["w"]) / size["h"])
        return size["w"] * k, size["d"] * k, size["h"] * k

    def spawn(self, name, index=0, slot=None, role="item", pivot="center", w=0.66, h=None, loc=(0, 0, 0), parent=None, lift=0.0, back="dfe3e8"):
        """Build one instance of the cut's prop. w and h are the box it fits in; w=None keeps its natural size. pivot center or foot."""
        size = self.prop_meta["size"]
        slot = index if slot is None else slot
        k = 1.0
        if self.prop_meta.get("sized"):
            iw, id_, ih = w, size["d"], w * size["h"] / size["w"]
        else:
            iw, id_, ih = self.fit_size(w, h)
            k = iw / size["w"]
        root = empty(name, loc, self.stage.area.mount if parent is None else parent)
        z = lift if pivot == "foot" else -ih / 2
        body = empty(f"{name}Body", (0, 0, z), root)
        if k != 1.0:
            body.scale = (k, k, k)
        inst = Instance(root, body, iw, id_, ih, role, index, slot, back)
        self.inner = 1.0
        self._prop.build(self, inst, self.params["prop"])
        return inst

    def subject(self, center, **kw):
        return Subject(self, center, **kw)
