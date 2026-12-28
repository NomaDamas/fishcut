"""Starts on the stage's 'aside' landmark, or an angle off the subject if it has none. No motion blur in the pipeline."""

import math

from blocks import prog
from mathutils import Vector
from runtime import camera_path, lerp


def path(ctx, s, p):
    end_dir = s.home_tgt - s.home_pos
    y1, p1 = math.atan2(end_dir.x, end_dir.y), math.atan2(end_dir.z, end_dir.xy.length)
    aside = s.stage.landmarks.get("aside")
    if aside is not None:
        wall_dir = Vector(aside) - s.home_pos
        y0, p0 = math.atan2(wall_dir.x, wall_dir.y), math.atan2(wall_dir.z, wall_dir.xy.length)
    else:
        y0, p0 = y1 - math.radians(p["angle"]), p1
    t0, dur = 0.5, p["duration"]

    def fn(t):
        k = prog(t, t0, dur)
        k = k * k * k * (k * (k * 6 - 15) + 10)
        over = 0.05 * math.exp(-9 * max(0, t - t0 - dur)) * math.sin(14 * max(0, t - t0 - dur)) if t > t0 + dur else 0.0
        yaw, pitch = lerp(y0, y1, k) + over, lerp(p0, p1, k)
        return s.home_pos, s.home_pos + Vector((math.sin(yaw) * math.cos(pitch), math.cos(yaw) * math.cos(pitch), math.sin(pitch)))
    camera_path(fn, lens=s.lens)
