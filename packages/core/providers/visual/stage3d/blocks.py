"""Block-world helpers for a shots.py run in Blender (packages/core/providers/visual/stage3d/README.md): pixel-grid materials, boxes,
people with printed heads and six moods, lights, a tracked camera, screens that show real captures, 3D text, stars,
robots, and per-frame animation from Python functions.

First written for the mosquito what-if (research/2026-10-20-pixe-whatif/mosquito-60s/shots.py), grown for the REA
shorts (projects/rea-reverse-engineer-ko/assets/visual/3d/shots.py) and given the printed heads of the AutoRAG what-if
(projects/what-if-autorag, #845). A shots.py sets N (frames), FPS, W, H, TEX and FONT before building a shot.
"""

import math
import random
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

N, FPS, W, H = 75, 30, 1080, 900
TEX = Path(".")
FONT = ""
PI = math.pi
rng = random.Random(7)

# ---------------------------------------------------------------- basics


def lin(c):
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)


def srgb(c):
    """The inverse of lin: linear RGB to sRGB-encoded values."""
    return tuple(v * 12.92 if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055 for v in c)


def hexc(h):
    return lin(tuple(int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)))


def shade(c, k):
    return tuple(min(1.0, v * k) for v in c)


def pixel_image(name, w, h, fn):
    """fn(x, y) -> linear RGB; y = 0 is the bottom row, as Blender stores images.

    A generated image is an 8-bit sRGB image: Blender keeps the values it is given as its stored bytes, and
    export_unity.py saves those bytes for Unity to read as sRGB. So the linear values are encoded to sRGB here; stored
    as they were, every texture came out darker and more saturated than its hex (skin f0c49a showed as de8c54, #845)
    while solid(hex) of the same colour, a linear material colour, did not."""
    img = bpy.data.images.new(name, w, h)
    px = []
    for y in range(h):
        for x in range(w):
            px.extend((*srgb(fn(x, y)), 1.0))
    img.pixels = px
    return img


def noise_image(name, colors, size=16, seed=1):
    r = random.Random(seed)
    grid = [[r.choice(colors) for _ in range(size)] for _ in range(size)]
    return pixel_image(name, size, size, lambda x, y: grid[y][x])


def material(name, img=None, color=(1, 1, 1), box_scale=None, rough=0.9, alpha=1.0, emit=0.0, closest=True):
    mat = bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = rough
    if img is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        tex.interpolation = "Closest" if closest else "Linear"
        if box_scale:
            # Box projection in object space: the same texel size on every face, like a voxel world.
            tex.projection = "BOX"
            coord = nt.nodes.new("ShaderNodeTexCoord")
            mapping = nt.nodes.new("ShaderNodeMapping")
            mapping.inputs["Scale"].default_value = (box_scale,) * 3
            nt.links.new(coord.outputs["Object"], mapping.inputs["Vector"])
            nt.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if emit:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
    else:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        if emit:
            bsdf.inputs["Emission Color"].default_value = (*color, 1.0)
    if emit:
        bsdf.inputs["Emission Strength"].default_value = emit
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
    return mat


MATS = {}


def solid(hex_color, **kw):
    key = (hex_color, tuple(sorted(kw.items())))
    if key not in MATS:
        MATS[key] = material(f"c{hex_color}", color=hexc(hex_color), **kw)
    return MATS[key]


def empty(name, loc=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    if parent is not None:
        o.parent = parent
    return o


def box(name, loc, size, mat, rot=(0, 0, 0), parent=None):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    o = bpy.context.object
    o.name = name
    o.scale = (size[0] / 2, size[1] / 2, size[2] / 2)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    o.data.materials.append(mat)
    if parent is not None:
        o.parent = parent
    return o


def plane(name, loc, size, mat, rot=(0, 0, 0), parent=None):
    bpy.ops.mesh.primitive_plane_add(location=loc, rotation=rot)
    o = bpy.context.object
    o.name = name
    o.scale = (size[0] / 2, size[1] / 2, 1)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    o.data.materials.append(mat)
    if parent is not None:
        o.parent = parent
    return o


def cyl(name, loc, radius, depth, mat, verts=8, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    o = bpy.context.object
    o.name = name
    o.data.materials.append(mat)
    return o


def cone(name, loc, radius, depth, mat, verts=8):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=radius, depth=depth, location=loc)
    o = bpy.context.object
    o.name = name
    o.data.materials.append(mat)
    return o


def sign(name, width, loc, rz=0.0, emit=0.35, backing="2b2b2e", parent=None, facing="wall"):
    """An image from prep_tex.py on a thin backing. facing='wall' stands upright facing -Y (before rz)."""
    img = image(name)
    w, h = img.size
    height = width * h / w
    mat = material(f"sign_{name}", img, emit=emit, closest=False, rough=0.6)
    holder = empty(f"{name}Holder", loc, parent)
    holder.rotation_euler = (0, 0, rz)
    if facing == "wall":
        plane(f"{name}Face", (0, -0.016, 0), (width, height), mat, rot=(PI / 2, 0, 0), parent=holder)
        if backing:
            box(f"{name}Back", (0, 0, 0), (width + 0.04, 0.03, height + 0.04), solid(backing), parent=holder)
    else:  # lying face up
        plane(f"{name}Face", (0, 0, 0.001), (width, height), mat, parent=holder)
    return holder


def _reject_animation_mix(obj, path):
    # Blender can bake previous-frame values even when different components share the property.
    raise ValueError(
        f"{obj.name}.{path}: keyframes and drivers cannot share a property, even on different components. "
        "Put the driver on a parent empty instead."
    )


def _check_keyframe_drivers(obj, paths):
    animation = obj.animation_data
    if animation is not None:
        for path in paths:
            if any(curve.data_path == path for curve in animation.drivers):
                _reject_animation_mix(obj, path)


def drive(obj, path, index, expr):
    animation = obj.animation_data
    if animation is not None and animation.action is not None and animation.action_slot is not None:
        # Layered Actions store each object's curves in its assigned slot, not on the Action itself.
        for layer in animation.action.layers:
            for strip in layer.strips:
                channelbag = strip.channelbag(animation.action_slot)
                if channelbag is not None and any(curve.data_path == path for curve in channelbag.fcurves):
                    _reject_animation_mix(obj, path)
    d = obj.driver_add(path, index).driver
    d.type = "SCRIPTED"
    d.expression = expr


def key(obj, frac, **props):
    _check_keyframe_drivers(obj, props)
    f = 1 + round(frac * (N - 1))
    for prop, value in props.items():
        setattr(obj, prop, value)
        obj.keyframe_insert(prop, frame=f)

# ---------------------------------------------------------------- scene, light, camera


def setup(world_hex="e9edf2", world_strength=0.9):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = W, H
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 1, N
    scene.view_settings.view_transform = "Standard"
    scene.eevee.taa_render_samples = 16
    scene.render.image_settings.file_format = "PNG"
    world = bpy.data.worlds.new("World")
    scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (*hexc(world_hex), 1)
    bg.inputs["Strength"].default_value = world_strength
    return scene


def sun(energy=2.2, rot=(50, -15, -35), color=(1, 1, 1), angle=12):
    s = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    bpy.context.scene.collection.objects.link(s)
    s.data.energy = energy
    s.data.color = color
    s.data.angle = math.radians(angle)
    s.rotation_euler = tuple(math.radians(v) for v in rot)
    return s


def point(loc, energy=60, color=(1.0, 0.8, 0.55), radius=0.2):
    p = bpy.data.objects.new("Point", bpy.data.lights.new("Point", "POINT"))
    bpy.context.scene.collection.objects.link(p)
    p.location = loc
    p.data.energy = energy
    p.data.color = color
    p.data.shadow_soft_size = radius
    return p


def camera(keys, lens=24):
    """keys: (fraction of the shot, camera location, look-at point)."""
    scene = bpy.context.scene
    cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.lens = lens
    cam.data.sensor_fit = "HORIZONTAL"  # the same width in both languages; the taller en card shows more above and below
    cam.data.clip_start = 0.01
    target = empty("Target")
    track = cam.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis, track.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"
    for frac, loc, tgt in keys:
        key(cam, frac, location=Vector(loc))
        key(target, frac, location=Vector(tgt))
    return cam


# ---------------------------------------------------------------- textures

PLANKS = [hexc(h) for h in ("c8823f", "b97535", "d6904a", "a9672c")]
STONES = [hexc(h) for h in ("c9c8c2", "bdbcb5", "d5d4ce", "b1b0a9")]


def tex_floor_wood():
    return material("floor", pixel_image(
        "floor", 32, 32,
        lambda x, y: tuple(c * (0.92 + 0.08 * ((x * 7 + y * 13) % 5) / 4) for c in PLANKS[(y // 2 + (x // 8) * (y % 2)) % 4]),
    ), box_scale=0.25)


def tex_wall_stone():
    return material("wall", pixel_image(
        "wall", 16, 16,
        lambda x, y: hexc("aeada6") if y % 4 == 0 or (x + 4 * ((y // 4) % 2)) % 8 == 0 else STONES[(x * 7 + y * 3) % 4],
    ), box_scale=0.22)


def tex_wallpaper(a="f3ead8", b="e8dcc4"):
    return material("wallpaper", pixel_image("wallpaper", 16, 16, lambda x, y: hexc(a) if (x // 2) % 3 else hexc(b)), box_scale=0.3)


def tex_tile(a="f4f5f7", grout="c9ccd2", scale=0.35):
    return material("tile", pixel_image("tile", 16, 16, lambda x, y: hexc(grout) if x % 8 == 0 or y % 8 == 0 else hexc(a)), box_scale=scale)


def tex_noise(name, colors, scale=0.3, size=16):
    return material(name, noise_image(name, [hexc(c) for c in colors], size, seed=len(name)), box_scale=scale)


# ---------------------------------------------------------------- characters

SKIN = {"light": "f0c49a", "tan": "d9a066", "brown": "a8693f", "dark": "7a4a2a"}
HAIR = {"black": "1d1d1f", "brown": "5a3a22", "grey": "b9b9b9"}
MOODS = ("open", "smile", "joy", "shock", "sad", "sleep")

# ---------------------------------------------------------------- printed heads
# The head is one cube of six 16x16 pixel quads (front, both sides, back, top, bottom) printed from one palette, so it
# reads as one object from the front, 3/4 and side, like a Minecraft head; the hair wraps the sides and the back.
# The face, arms and legs are the same skin colour: grids go through pixel_image (sRGB-encoded) and limbs through
# solid(), and both show the hex as given. First drawn for projects/what-if-autorag (v3, v4; #845).

HEAD_PX = 16
BLUSH, TEAR = "f08a8a", "7fc8f0"


def grid_image(name, rows):
    """rows: lists of linear RGB, top row first (pixel_image counts from the bottom row)."""
    n = len(rows)
    return pixel_image(name, len(rows[0]), n, lambda x, y: rows[n - 1 - y][x])


def _lum(c):
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def _fleck(hair):
    """Darker pixels give dark hair some texture; on light (grey) hair they read as speckled stone, so it stays flat."""
    return hair if _lum(hair) > 0.3 else shade(hair, 0.8)


def head_front(name, skin, hair, mood, lashes=False):
    """The face: hair crown and fringe, brows, eyes with whites and a highlight, nose, blush (smile, joy) and a mouth
    per mood. skin and hair are hex. On brown and dark skin the dark features sink into the skin, so lids and lips
    turn light instead."""
    if mood not in MOODS:
        raise ValueError(f"mood '{mood}': use one of {', '.join(MOODS)}")
    S, H = hexc(skin), hexc(hair)
    H2 = _fleck(H)
    BROW = shade(H, 0.55) if _lum(H) > 0.3 else shade(H, 0.9)
    EYE, WHITE, MOUTH, DARK = hexc("1d1d1f"), hexc("ffffff"), hexc("b5524a"), hexc("5a1f1c")
    LID, NOSE, PINK, TONGUE = shade(S, 0.45), shade(S, 0.84), hexc(BLUSH), hexc("e06a6a")
    deep = _lum(S) < 0.25
    if deep:
        LID, MOUTH, NOSE = EYE, hexc("d9837a"), shade(S, 0.7)
    g = [[S] * HEAD_PX for _ in range(HEAD_PX)]

    def put(pts, c):
        for x, r in pts:
            g[r][x] = c

    # hair: crown, a side-swept fringe, sideburns
    for r in range(3):
        put([(x, r) for x in range(16)], H)
    put([(x, 2) for x in (2, 7, 12)], H2)
    put([(x, 3) for x in (0, 1, 2, 3, 4, 5, 6, 7, 14, 15)], H)
    put([(x, 4) for x in (0, 1, 2, 3, 15)], H)
    put([(0, 5), (15, 5), (0, 6), (15, 6)], H)
    put([(x, 3) for x in (3, 6)], H2)
    brows = {"shock": [(3, 4), (4, 4), (5, 4), (10, 4), (11, 4), (12, 4)],
             "sad": [(3, 6), (4, 5), (5, 5), (10, 5), (11, 5), (12, 6)],
             "sleep": [(3, 6), (4, 6), (5, 6), (10, 6), (11, 6), (12, 6)]}.get(
        mood, [(3, 5), (4, 5), (5, 5), (10, 5), (11, 5), (12, 5)])
    put(brows, BROW)
    if mood == "joy":  # closed, smiling arches
        put([(3, 8), (4, 7), (5, 8), (10, 8), (11, 7), (12, 8)], EYE)
    elif mood == "sleep":
        put([(3, 8), (4, 8), (5, 8), (10, 8), (11, 8), (12, 8)], LID)
        if deep:  # a lit eyelid above the closed line
            put([(3, 7), (4, 7), (5, 7), (10, 7), (11, 7), (12, 7)], shade(S, 2.2))
    elif mood == "shock":  # wide whites, small pupils
        put([(x, r) for x in (3, 4, 5, 10, 11, 12) for r in (6, 7, 8)], WHITE)
        put([(4, 7), (11, 7)], EYE)
    else:
        put([(3, 7), (3, 8), (12, 7), (12, 8)], WHITE)
        put([(4, 7), (5, 7), (4, 8), (5, 8), (10, 7), (11, 7), (10, 8), (11, 8)], EYE)
        put([(5, 7), (11, 7)], shade(WHITE, 0.9))  # highlight
        if mood == "sad":
            put([(4, 9)], hexc(TEAR))
    if lashes and mood not in ("joy", "sleep"):
        put([(2, 6), (13, 6)], EYE)
    put([(7, 10), (8, 10)], NOSE)
    if mood in ("joy", "smile"):
        soft = tuple((a + b) / 2 for a, b in zip(PINK, S))
        put([(2, 10), (3, 10), (12, 10), (13, 10)], PINK if mood == "joy" else soft)
    mouths = {
        "open": [((6, 12), MOUTH), ((7, 12), DARK), ((8, 12), DARK), ((9, 12), MOUTH), ((7, 13), DARK), ((8, 13), DARK)],
        "smile": [((5, 11), MOUTH), ((10, 11), MOUTH), ((6, 12), MOUTH), ((7, 12), MOUTH), ((8, 12), MOUTH), ((9, 12), MOUTH)],
        "joy": [((5, 11), DARK), ((10, 11), DARK)] + [((x, 11), WHITE) for x in range(6, 10)]
               + [((x, 12), DARK) for x in range(5, 11)] + [((x, 13), DARK) for x in (6, 9)] + [((7, 13), TONGUE), ((8, 13), TONGUE)],
        "shock": [((7, 11), DARK), ((8, 11), DARK), ((6, 12), DARK), ((9, 12), DARK), ((6, 13), DARK), ((9, 13), DARK),
                  ((7, 12), TONGUE), ((8, 12), DARK), ((7, 13), DARK), ((8, 13), TONGUE), ((7, 14), DARK), ((8, 14), DARK)],
        "sad": [((6, 12), MOUTH), ((7, 12), MOUTH), ((8, 12), MOUTH), ((9, 12), MOUTH), ((5, 13), MOUTH), ((10, 13), MOUTH)],
        "sleep": [((7, 12), MOUTH), ((8, 12), MOUTH)],
    }
    for (x, r), c in mouths[mood]:
        g[r][x] = c
    return grid_image(f"{name}front", g)


def head_side(name, skin, hair, back_right=True):
    """A side: hair over the crown and down the back half, the fringe edge, a sideburn and an ear."""
    S, H = hexc(skin), hexc(hair)
    H2, EAR, EAR2 = _fleck(H), shade(S, 0.88), shade(S, 0.7)
    g = [[S] * HEAD_PX for _ in range(HEAD_PX)]
    for r in range(16):
        for x in range(16):
            if r < 4 or x >= 9 and r < 12 or x >= 11 and r < 14:
                g[r][x] = H
    for r, x in ((4, 2), (4, 3), (5, 2), (4, 8), (5, 8), (6, 8)):
        g[r][x] = H
    for r, x in ((1, 5), (2, 10), (6, 12), (9, 13), (12, 12)):
        g[r][x] = H2
    for r in (8, 9, 10):
        for x in (6, 7):
            g[r][x] = EAR
    g[9][7] = EAR2
    if not back_right:
        g = [row[::-1] for row in g]
    return grid_image(f"{name}side{'R' if back_right else 'L'}", g)


def head_back(name, skin, hair):
    S, H = hexc(skin), hexc(hair)
    H2 = _fleck(H)
    g = [[H if r < 13 else S for _ in range(16)] for r in range(16)]
    for r, x in ((2, 4), (5, 11), (8, 6), (10, 9), (12, 3), (12, 12)):
        g[r][x] = H2
    return grid_image(f"{name}back", g)


def head_top(name, hair):
    H = hexc(hair)
    H2 = _fleck(H)
    g = [[H] * 16 for _ in range(16)]
    for r, x in ((3, 4), (6, 10), (9, 3), (11, 12), (13, 7)):
        g[r][x] = H2
    return grid_image(f"{name}top", g)


HEAD_SIZE = 0.42  # the edge of a printed head cube


def print_head(p, name, skin, hair, mood, lashes=False):
    """Six printed quads on the neck pivot, the cube resting on the neck. skin and hair are hex."""
    neck, h = p["neck"], HEAD_SIZE / 2
    tag = f"{name}{len(bpy.data.objects)}"  # unique image names when one name is built twice

    def quad(part, loc, rot, img):
        return plane(f"{name}{part}", loc, (HEAD_SIZE, HEAD_SIZE), material(f"{tag}{part}", img), rot=rot, parent=neck)

    quad("Face", (0, -h, h), (PI / 2, 0, 0), head_front(f"{tag}{mood}", skin, hair, mood, lashes))
    quad("HeadR", (h, 0, h), (PI / 2, 0, PI / 2), head_side(tag, skin, hair, True))
    quad("HeadL", (-h, 0, h), (PI / 2, 0, -PI / 2), head_side(tag, skin, hair, False))
    quad("HeadB", (0, h, h), (PI / 2, 0, PI), head_back(tag, skin, hair))
    quad("HeadT", (0, 0, 2 * h), (0, 0, 0), head_top(tag, hair))
    quad("HeadU", (0, 0, 0), (PI, 0, 0), grid_image(f"{tag}under", [[hexc(skin)]]))
    p.update(name=name, skin=skin, hair=hair, lashes=lashes)


def face_swap(p, mood, t0):
    """Change a person's expression at t0 (seconds from the shot start) inside a shot: a second printed face just in
    front of the first, hidden before t0. Call it again for a third mood later on."""
    if "skin" not in p:
        raise ValueError("face_swap needs a printed head: person(..., head='print')")
    name = p["name"]
    img = head_front(f"{name}{len(bpy.data.objects)}swap{mood}", p["skin"], p["hair"], mood, p["lashes"])
    depth = -HEAD_SIZE / 2 - 0.0012 * (1 + sum(o.name.startswith(f"{name}Face2") for o in p["neck"].children))
    f = plane(f"{name}Face2", (0, depth, HEAD_SIZE / 2), (HEAD_SIZE, HEAD_SIZE), material(f"{name}face2{mood}{len(bpy.data.objects)}", img),
              rot=(PI / 2, 0, 0), parent=p["neck"])
    anim(f, lambda t: {"scl": 1.0 if t >= t0 else TINY})
    return f


def face_image(name, skin, hair, mood):
    """The 8x8 face of the flat head (person(head='flat')) and of props_whatif's sleeper, kept for older shots."""
    S, H = hexc(skin), hexc(hair)
    EYE, LID, MOUTH, WHITE = hexc("1d1d1f"), shade(hexc(skin), 0.45), hexc("b5524a"), hexc("ffffff")
    BROW = shade(hexc(skin), 0.7)

    def px(x, y):
        if y >= 6 or (y == 5 and x in (0, 7)):
            return H
        if mood == "sleep":
            if y == 4 and x in (1, 2, 5, 6):
                return LID
            if y == 2 and x in (3, 4):
                return MOUTH
        elif mood == "joy":  # eyes closed in a smile: little arches
            if (y == 3 and x in (1, 3, 4, 6)) or (y == 4 and x in (2, 5)):
                return LID
            if (y == 2 and x in (2, 5)) or (y == 1 and x in (3, 4)):
                return MOUTH
        else:
            if y in (3, 4) and x in (2, 5):
                return EYE
            if y == 4 and x in (1, 6) and mood == "shock":
                return WHITE
            if mood == "sad" and y == 5 and x in (2, 5):
                return BROW
            if mood == "smile" and ((y == 2 and x in (2, 5)) or (y == 1 and x in (3, 4))):
                return MOUTH
            if mood == "sad" and ((y == 1 and x in (2, 5)) or (y == 2 and x in (3, 4))):
                return MOUTH
            if mood == "shock" and y in (0, 1) and x in (3, 4):
                return hexc("6b2a26")
            if mood == "open" and y == 1 and x in (3, 4):
                return MOUTH
        return S

    return pixel_image(name, 8, 8, px)


def person(name, loc=(0, 0, 0), rz=0.0, skin="light", hair="black", shirt="e0574f", pants="34495e", mood="open",
           pose="stand", scale=1.0, sleeves=True, head="print", lashes=False):
    """A blocky person facing -Y. Returns the parts that animate: root, neck, shoulders, hips, knees.

    skin is a SKIN key or a hex, hair a HAIR key or a hex, mood one of MOODS. head='print' (default) is the printed
    cube (print_head; face_swap changes its mood mid-shot); head='flat' is the older skin box with an 8x8 face plate
    and hair boxes, for re-rendering shots made before #845. lashes adds two lash pixels to a printed face."""
    if head not in ("print", "flat"):
        raise ValueError(f"head '{head}': use 'print' or 'flat'")
    root = empty(name)
    skin_hex, hair_hex = SKIN.get(skin, skin), HAIR.get(hair, hair)
    m_skin, m_shirt, m_pants, m_hair = solid(skin_hex), solid(shirt), solid(pants), solid(hair_hex)
    hips, knees = [], []
    for side in (-1, 1):
        hip = empty(f"{name}Hip{side}", (side * 0.11, 0, 0.62), root)
        box(f"{name}Thigh{side}", (0, 0, -0.16), (0.2, 0.22, 0.32), m_pants, parent=hip)
        knee = empty(f"{name}Knee{side}", (0, 0, -0.31), hip)
        box(f"{name}Shin{side}", (0, 0, -0.14), (0.2, 0.22, 0.28), m_pants, parent=knee)
        box(f"{name}Shoe{side}", (0, -0.03, -0.29), (0.21, 0.28, 0.04), solid("2b2b2e"), parent=knee)
        hips.append(hip)
        knees.append(knee)
    box(f"{name}Body", (0, 0, 0.91), (0.46, 0.26, 0.58), m_shirt, parent=root)
    shoulders = []
    for side in (-1, 1):
        sh = empty(f"{name}Shoulder{side}", (side * 0.31, 0, 1.17), root)
        if sleeves:
            box(f"{name}Sleeve{side}", (0, 0, -0.1), (0.16, 0.18, 0.22), m_shirt, parent=sh)
        box(f"{name}Arm{side}", (0, 0, -0.33 if sleeves else -0.27), (0.14, 0.16, 0.34 if sleeves else 0.54), m_skin, parent=sh)
        shoulders.append(sh)
    neck = empty(f"{name}Neck", (0, 0, 1.2), root)
    p = {"root": root, "neck": neck, "shoulders": shoulders, "hips": hips, "knees": knees}
    if head == "print":
        print_head(p, name, skin_hex, hair_hex, mood, lashes)
    else:
        box(f"{name}Head", (0, 0, 0.21), (0.42, 0.42, 0.42), m_skin, parent=neck)
        plane(f"{name}Face", (0, -0.2105, 0.21), (0.42, 0.42), material(f"{name}face", face_image(f"{name}face", skin_hex, hair_hex, mood)),
              rot=(PI / 2, 0, 0), parent=neck)
        box(f"{name}HairTop", (0, 0.01, 0.435), (0.44, 0.44, 0.07), m_hair, parent=neck)
        box(f"{name}HairBack", (0, 0.2, 0.27), (0.44, 0.06, 0.34), m_hair, parent=neck)
    if pose == "sit":
        for hip, knee in zip(hips, knees):
            hip.rotation_euler = (-PI / 2, 0, 0)
            knee.rotation_euler = (PI / 2, 0, 0)
    root.location = loc
    root.rotation_euler = (0, 0, rz)
    root.scale = (scale,) * 3
    return p


def idle(p, seed=0.0, arms=True):
    """Small life: a breathing sway of the head and arms."""
    drive(p["neck"], "rotation_euler", 2, f"0.12 * sin(frame * 0.07 + {seed})")
    if arms:
        for i, sh in enumerate(p["shoulders"]):
            base = sh.rotation_euler[0]
            drive(sh, "rotation_euler", 0, f"{base:.3f} + 0.06 * sin(frame * 0.09 + {seed + i * 1.7})")


def walk(p, speed=0.32):
    for i, (hip, sh) in enumerate(zip(p["hips"], p["shoulders"])):
        sgn = 1 if i else -1
        drive(hip, "rotation_euler", 0, f"{sgn} * 0.45 * sin(frame * {speed})")
        drive(sh, "rotation_euler", 0, f"{-sgn} * 0.4 * sin(frame * {speed})")


def arms_up(p):
    for sh, side in zip(p["shoulders"], (-1, 1)):
        sh.rotation_euler = (0, -side * math.radians(150), 0)


def arms_forward(p, angle=-80, both=True):
    for i, sh in enumerate(p["shoulders"]):
        if both or i == 1:
            sh.rotation_euler = (math.radians(angle), 0, 0)


def suitcase(p, color="3d7dd8"):
    case = box("Case", (0.48, -0.05, 0.3), (0.22, 0.42, 0.52), solid(color), parent=p["root"])
    box("CaseHandle", (0.48, -0.05, 0.6), (0.04, 0.04, 0.1), solid("2b2b2e"), parent=p["root"])
    return case



# ---------------------------------------------------------------- REA additions: screens, text, stars, robots


def image(name):
    return bpy.data.images.load(str(TEX / f"{name}.png"), check_existing=True)


def aspect(name):
    w, h = image(name).size
    return h / w


def screen_mat(name, emit=0.45):
    return material(f"scr_{name}", image(name), emit=emit, closest=False, rough=0.5)


def screen(name, loc, width, tex, parent=None, emit=0.45, rot=(PI / 2, 0, 0)):
    """A capture on a plane, upright facing -Y by default."""
    return plane(name, loc, (width, width * aspect(tex)), screen_mat(tex, emit), rot=rot, parent=parent)


def monitor(name, loc, width, tex, rz=0.0, stand=True, bezel="1d1f24", parent=None, emit=0.45):
    """A flat monitor facing -Y (before rz); loc is the screen centre. Returns (holder, screen, height)."""
    h = width * aspect(tex)
    holder = empty(f"{name}Mon", loc, parent)
    holder.rotation_euler = (0, 0, rz)
    box(f"{name}Bezel", (0, 0.03, 0), (width + 0.08, 0.05, h + 0.08), solid(bezel, rough=0.4), parent=holder)
    scr = screen(f"{name}Screen", (0, -0.002, 0), width, tex, holder, emit)
    if stand:
        box(f"{name}Neck", (0, 0.1, -h / 2 - 0.12), (0.08, 0.06, 0.3), solid(bezel), parent=holder)
        box(f"{name}Foot", (0, 0.05, -h / 2 - 0.27), (0.4, 0.26, 0.03), solid(bezel), parent=holder)
    return holder, scr, h


def text3d(name, text, loc, size, depth, mat, rot=(PI / 2, 0, 0), align="CENTER", parent=None):
    """Extruded text converted to a mesh (the Unity export reads meshes only). Upright facing -Y by default."""
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = text
    cu.font = bpy.data.fonts.load(FONT, check_existing=True)
    cu.size = size
    cu.extrude = depth / 2
    cu.align_x = align
    cu.align_y = "CENTER"
    tmp = bpy.data.objects.new(f"{name}Curve", cu)
    bpy.context.scene.collection.objects.link(tmp)
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(tmp)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(mat)
    o.location = loc
    o.rotation_euler = rot
    if parent is not None:
        o.parent = parent
    return o


def star(name, loc, r, depth, mat, parent=None):
    """A five-point star in the XZ plane, faceted front and back."""
    bm = bmesh.new()
    front, back = [], []
    for i in range(10):
        a = PI / 2 + i * PI / 5
        rr = r if i % 2 == 0 else r * 0.45
        front.append(bm.verts.new((rr * math.cos(a), -depth / 2, rr * math.sin(a))))
        back.append(bm.verts.new((rr * math.cos(a), depth / 2, rr * math.sin(a))))
    cf = bm.verts.new((0, -depth, 0))
    cb = bm.verts.new((0, depth, 0))
    for i in range(10):
        j = (i + 1) % 10
        bm.faces.new((cf, front[j], front[i]))
        bm.faces.new((cb, back[i], back[j]))
        bm.faces.new((front[i], front[j], back[j], back[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(mat)
    o.location = loc
    if parent is not None:
        o.parent = parent
    return o


def robot(name, loc=(0, 0, 0), rz=0.0, body="eef1f5", accent="3d7dd8", logo=None, scale=1.0):
    """A blocky agent robot facing -Y with a logo badge on the chest. Returns root, neck, shoulders."""
    root = empty(name, loc)
    m_body, m_dark, m_acc = solid(body, rough=0.35), solid("2b2f36", rough=0.5), solid(accent, rough=0.4)
    for side in (-1, 1):
        box(f"{name}Leg{side}", (side * 0.12, 0, 0.17), (0.16, 0.2, 0.34), m_dark, parent=root)
    box(f"{name}Torso", (0, 0, 0.6), (0.56, 0.38, 0.52), m_body, parent=root)
    if logo:
        plane(f"{name}Badge", (0, -0.192, 0.62), (0.28, 0.28), material(f"{name}badge", image(logo), closest=False, rough=0.5, emit=0.25),
              rot=(PI / 2, 0, 0), parent=root)
    neck = empty(f"{name}Neck", (0, 0, 0.88), root)
    box(f"{name}Head", (0, 0, 0.2), (0.5, 0.42, 0.38), m_body, parent=neck)
    box(f"{name}Visor", (0, -0.2, 0.2), (0.4, 0.04, 0.2), m_dark, parent=neck)
    eye = solid("7df9ff", emit=3.0)
    for side in (-1, 1):
        box(f"{name}Eye{side}", (side * 0.09, -0.225, 0.21), (0.07, 0.02, 0.07), eye, parent=neck)
    box(f"{name}Ant", (0, 0, 0.44), (0.03, 0.03, 0.12), m_dark, parent=neck)
    box(f"{name}AntTip", (0, 0, 0.52), (0.08, 0.08, 0.08), solid(accent, emit=1.5), parent=neck)
    shoulders = []
    for side in (-1, 1):
        sh = empty(f"{name}Sh{side}", (side * 0.34, 0, 0.8), root)
        box(f"{name}Arm{side}", (0, 0, -0.17), (0.12, 0.14, 0.34), m_acc, parent=sh)
        box(f"{name}Hand{side}", (0, 0, -0.38), (0.15, 0.15, 0.1), m_dark, parent=sh)
        shoulders.append(sh)
    root.rotation_euler = (0, 0, rz)
    root.scale = (scale,) * 3
    return {"root": root, "neck": neck, "shoulders": shoulders}


# ---------------------------------------------------------------- per-frame animation from functions of time


def clamp01(x):
    return max(0.0, min(1.0, x))


def prog(t, t0, dur):
    return clamp01((t - t0) / dur) if dur > 0 else float(t >= t0)


def ease_out(x):
    return 1 - (1 - x) ** 3


def ease_io(x):
    return x * x * (3 - 2 * x)


def spring(t, t0, k=9.0, w=16.0):
    """0 before t0, then a damped overshoot that settles at 1."""
    s = t - t0
    return 0.0 if s <= 0 else 1 - math.exp(-k * s) * math.cos(w * s)


def drop(t, t0, h, dur=0.35):
    """Height above the rest point for a fall of h that lands at t0 + dur, then one small bounce."""
    if t < t0:
        return h
    s = t - t0
    if s < dur:
        return h * (1 - (s / dur) ** 2)
    s -= dur
    b = 0.12 * h
    bd = 2 * math.sqrt(b / h) * dur
    return max(0.0, b * (1 - (2 * s / bd - 1) ** 2)) if s < bd else 0.0


TINY = 1e-3


def anim(obj, fn):
    """fn(t) -> dict with any of loc, rot, scl (t: seconds from the shot start). Keyed on every frame."""
    props = (("loc", "location"), ("rot", "rotation_euler"), ("scl", "scale"))
    for f in range(1, N + 1):
        d = fn((f - 1) / FPS)
        _check_keyframe_drivers(obj, (attr for k, attr in props if k in d))
        for k, attr in props:
            if k in d:
                v = d[k]
                if k == "scl":
                    v = (max(v, TINY),) * 3 if not hasattr(v, "__len__") else tuple(max(c, TINY) for c in v)
                setattr(obj, attr, v)
                obj.keyframe_insert(attr, frame=f)
