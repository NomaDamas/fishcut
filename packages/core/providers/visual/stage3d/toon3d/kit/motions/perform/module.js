// One cast member's performance in a cut: a place, a gaze target, a voice, a power level and an expression, all values of the cut.
// Every frame is computed from the frame number, so stills and clips agree in any seek order.
function build(kit, p) {
  const cast = kit.T3.cast;
  const actor = cast.enlist(kit.id, kit.spawn());
  const at = p.place ? cast.anchor(p.place) : null;
  if (p.place && !at) throw new Error(`actor ${kit.id}: the stage has no place "${p.place}" (places: ${cast.anchorNames().join(', ') || 'none'})`);
  const pos = at ? at.pos : [p.at_x, kit.floor + p.at_y, p.at_z];
  actor.stand(pos, at && at.yaw !== undefined ? at.yaw : (p.yaw * Math.PI) / 180);
  const level = cast.levels({ envelope: p.envelope, talk: p.talk, frames: kit.frames, fps: kit.fps, seed: p.seed, late: p.late });
  const hop = cast.hops(level, p.seed);
  const speaks = level.some((v) => v > cast.SPEAKING);
  const power = { from: p.power, to: p.power_end, at: Math.round(kit.cues.power * kit.fps), frames: p.power_frames };
  return (t) => {
    const f = Math.max(0, Math.min(kit.frames - 1, Math.round(t * kit.fps)));
    actor.frame(f, {
      t,
      target: p.look ? cast.point(p.look, kit.camera) : null,
      lens: kit.camera.position.toArray(),
      cheat: (p.cheat * Math.PI) / 180,
      level: level[f],
      hop,
      speaks,
      power: cast.powerAt(f, power),
      expr: p.expr,
      blink: cast.blinkAt(f, p.seed, kit.fps),
      hands: p.hands,
    });
  };
}
