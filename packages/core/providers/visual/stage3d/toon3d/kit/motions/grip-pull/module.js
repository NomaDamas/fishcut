// A figure gripping one cuff of a cloth driven by tug-sway: the hands stay on the cuff and the body leans with the pull.
function build(kit, p) {
  const { lerp, smooth, blinkAt } = kit.T3;
  const figure = kit.spawn();
  const target = kit.actor(p.target);
  const impact = kit.cues.impact;
  const grip = (c, o, front) => ({ world: [c[0] + o[0], c[1] + o[1], c[2]], front, bend: 0.1 });
  return (t) => {
    const { hit, relax, pull } = target;
    const cuff = target.cuffs[p.cuff];
    figure.pose(kit.camera, [p.at_x, kit.floor, p.at_z], {
      expr: t < impact ? p.expr_before : hit < 1 ? p.expr_hit : relax < 1 ? p.expr_after : p.expr_end,
      blink: blinkAt(t, p.blink, kit.fps),
      facing: p.facing,
      lean: lerp(p.lean_from, p.lean_to, smooth(hit)) + pull * p.lean_pull,
      headTilt: p.tilt + p.tilt_amount * Math.sin(t * p.tilt_speed + p.tilt_phase),
      stance: p.stance,
      feet: [p.foot_l, p.foot_r],
      arms: { l: grip(cuff, p.grips[0], p.front_l), r: grip(cuff, p.grips[1], p.front_r) },
    }, { scale: p.scale });
  };
}
