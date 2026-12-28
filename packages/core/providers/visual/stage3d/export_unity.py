"""Bake a shot that shots.py has built into scene.json + textures, so Unity can render the very same scene.

First made for the mosquito what-if (research/2026-10-20-pixe-whatif/mosquito-60s/export_unity.py); the camera field of
view fits any aspect (horizontal sensor fit). A shots.py calls export(N, <its --export DIR>) last. Everything is converted to Unity space here (Y up, left-handed: Blender
(x, y, z) -> Unity (x, z, y), which also flips triangle winding), so the Unity side only rebuilds and renders:
geometry per object, materials, lights, the world colour, and per-frame transforms for what moves (drivers,
keyframes and the camera's Track To are all evaluated by Blender frame by frame).
"""

import json
import math
import shutil
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

S = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))


def u3(v):
    return [round(v[0], 5), round(v[2], 5), round(v[1], 5)]


def trs(m):
    loc, rot, scl = (S @ m @ S).decompose()
    return [round(c, 5) for c in loc], [round(c, 6) for c in (rot.x, rot.y, rot.z, rot.w)], [round(c, 5) for c in scl]


def material_spec(mat, tex_dir, textures):
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    spec = {"name": mat.name, "color": [1.0, 1.0, 1.0], "alpha": bsdf.inputs["Alpha"].default_value,
            "rough": bsdf.inputs["Roughness"].default_value, "tex": "", "point": False, "box": 0.0,
            "emit": bsdf.inputs["Emission Strength"].default_value, "emit_tex": False}
    base = bsdf.inputs["Base Color"]
    if base.is_linked:
        tex = base.links[0].from_node
        img = tex.image
        if img.name not in textures:
            path = tex_dir / f"{len(textures):03d}.png"
            if img.source == "FILE":
                shutil.copyfile(bpy.path.abspath(img.filepath), path)
            else:  # drawn pixel grids: save the stored bytes, which Unity reads as sRGB like Blender does
                img.filepath_raw = str(path)
                img.file_format = "PNG"
                img.save()
            textures[img.name] = path.name
        spec["tex"] = textures[img.name]
        spec["point"] = tex.interpolation == "Closest"
        if tex.projection == "BOX":
            mapping = next(n for n in nt.nodes if n.type == "MAPPING")
            spec["box"] = mapping.inputs["Scale"].default_value[0]
        spec["emit_tex"] = bsdf.inputs["Emission Color"].is_linked
    else:
        spec["color"] = list(base.default_value[:3])
        if spec["emit"]:
            spec["color"] = list(bsdf.inputs["Emission Color"].default_value[:3])
    return spec


def mesh_spec(obj, box):
    """Flat-shaded triangles in object space, converted to Unity space. Box-projected materials get UVs from object
    coordinates (the dominant axis of each face picks the other two), which is what Blender's BOX projection does."""
    me = obj.data
    me.calc_loop_triangles()
    uv_layer = me.uv_layers.active.data if me.uv_layers.active else None
    v, n, uv, t = [], [], [], []
    for tri in me.loop_triangles:
        normal = me.polygons[tri.polygon_index].normal
        ax = max(range(3), key=lambda i: abs(normal[i]))
        base = len(v) // 3
        for li, vi in zip(tri.loops, tri.vertices):
            co = me.vertices[vi].co
            v += u3(co)
            n += u3(normal)
            if box:
                # Blender's BOX projection (node_tex_image_box, same in Cycles): X faces use (y, z), Y faces (x, z),
                # Z faces (y, x), and the first coordinate is mirrored on +Y, +Z and -X faces.
                p = [c * box for c in co]
                a, b = [(1, 2), (0, 2), (1, 0)][ax]
                mirror = normal[ax] < 0 if ax == 0 else normal[ax] > 0
                uv += [round(1 - p[a] if mirror else p[a], 5), round(p[b], 5)]
            elif uv_layer:
                uv += [round(c, 5) for c in uv_layer[li].uv]
            else:
                uv += [0.0, 0.0]
        t += [base, base + 2, base + 1]  # the axis swap mirrors the mesh, so the winding flips
    # Planes (faces, signs, wings, windows) are seen from both sides in Blender; Unity culls back faces.
    flat = any(max(p.co[k] for p in me.vertices) - min(p.co[k] for p in me.vertices) < 1e-6 for k in range(3))
    return {"v": v, "n": n, "uv": uv, "t": t, "two_sided": flat}


def export(n_frames, out_dir):
    out = Path(out_dir)
    tex_dir = out / "tex"
    tex_dir.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    textures, materials, mat_index = {}, [], {}
    objects = [o for o in scene.objects if o.type == "MESH" and not o.hide_render]
    specs = []
    for o in objects:
        mat = o.data.materials[0]
        if mat.name not in mat_index:
            mat_index[mat.name] = len(materials)
            materials.append(material_spec(mat, tex_dir, textures))
        spec = {"name": o.name, "mat": mat_index[mat.name], **mesh_spec(o, materials[mat_index[mat.name]]["box"])}
        specs.append(spec)

    # Evaluate every frame once: object transforms, camera, so drivers, keyframes and constraints all apply.
    cam = scene.camera
    track = {o.name: [] for o in objects}
    cam_pos, cam_fwd, cam_up = [], [], []
    for f in range(1, n_frames + 1):
        scene.frame_set(f)
        for o in objects:
            track[o.name].append(trs(o.matrix_world.copy()))
        m = cam.matrix_world
        cam_pos += u3(m.translation)
        cam_fwd += u3(m.to_3x3() @ Vector((0, 0, -1)))
        cam_up += u3(m.to_3x3() @ Vector((0, 1, 0)))
    anim = []
    for i, (o, spec) in enumerate(zip(objects, specs)):
        frames = track[o.name]
        spec["pos"], spec["rot"], spec["scl"] = frames[0]
        if any(fr != frames[0] for fr in frames[1:]):
            anim.append({"obj": i, "pos": [c for fr in frames for c in fr[0]], "rot": [c for fr in frames for c in fr[1]],
                         "scl": [c for fr in frames for c in fr[2]]})

    lights = []
    for o in scene.objects:
        if o.type != "LIGHT":
            continue
        d = o.data
        lights.append({"type": d.type.lower(), "color": list(d.color), "energy": d.energy, "pos": u3(o.matrix_world.translation),
                       "fwd": u3(o.matrix_world.to_3x3() @ Vector((0, 0, -1))),
                       "radius": getattr(d, "shadow_soft_size", 0.0), "angle": getattr(d, "angle", 0.0)})
    bg = scene.world.node_tree.nodes["Background"]
    # Unity's fieldOfView is vertical. blocks.camera fits the sensor horizontally, so convert through the aspect.
    cd = cam.data
    if cd.sensor_fit == "VERTICAL":
        vfov = 2 * math.atan(cd.sensor_height / 2 / cd.lens)
    else:
        vfov = 2 * math.atan(cd.sensor_width / 2 / cd.lens * scene.render.resolution_y / scene.render.resolution_x)
    data = {
        "frames": n_frames,
        "world": list(bg.inputs["Color"].default_value[:3]),
        "world_strength": bg.inputs["Strength"].default_value,
        "camera": {"fov": math.degrees(vfov), "near": cam.data.clip_start,
                   "pos": cam_pos, "fwd": cam_fwd, "up": cam_up},
        "materials": materials,
        "objects": specs,
        "anim": anim,
        "lights": lights,
    }
    (out / "scene.json").write_text(json.dumps(data, separators=(",", ":")))
    print(f"exported {len(specs)} objects, {len(anim)} animated, {len(materials)} materials, {len(textures)} textures -> {out}")
