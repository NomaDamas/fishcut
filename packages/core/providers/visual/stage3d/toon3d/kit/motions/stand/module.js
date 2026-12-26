// A figure standing, optionally with one hand raised to a design point. The hand stays dipped until the rise cue, then lifts.
function build(kit, p) {
  const { blinkAt } = kit.T3;
  const figure = kit.spawn();
  const rise = kit.cues.rise;
  return (t) => {
    const arms = {};
    if (p.hand !== 'none') {
      const dip = 1 - Math.min(1, Math.max(0, t - rise) / 0.25);
      arms[p.hand] = { hand: [p.hand_x, p.hand_y - p.hand_dip * dip], bend: p.hand_bend };
    }
    figure.pose(kit.camera, [p.at_x, kit.floor + p.at_y, p.at_z], {
      expr: p.expr, blink: blinkAt(t, p.blink, kit.fps), facing: p.facing, stance: p.stance, lean: p.lean, arms,
    }, { scale: p.scale });
  };
}
