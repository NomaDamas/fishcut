// A move between two poses. Linear by default, so a slow push never eases to a stop inside a shot, with a sharp shake on a cue.
function path(kit, p) {
  const { cam, place, lerp, range, smooth } = kit.T3;
  const camera = cam(p.fov);
  const impact = kit.cues.impact;
  return {
    camera,
    focus: [p.focus_x, p.focus_y, p.focus_z],
    update(t) {
      const raw = range(t, 0, p.duration);
      const k = p.ease === 'smooth' ? smooth(raw) : raw;
      const kick = t >= impact ? Math.max(0, 1 - ((t - impact) * kit.fps) / p.kick_frames) : 0;
      const flip = kick * (Math.round(t * kit.fps) % 2 ? 1 : -1) * p.kick_size;
      place(camera, [lerp(p.from_x, p.to_x, k) + flip, lerp(p.from_y, p.to_y, k) + flip * 0.5, lerp(p.from_z, p.to_z, k)],
        [lerp(p.look_from_x, p.look_to_x, k), lerp(p.look_from_y, p.look_to_y, k), lerp(p.look_from_z, p.look_to_z, k)], lerp(p.roll_from, p.roll_to, k));
    },
  };
}
