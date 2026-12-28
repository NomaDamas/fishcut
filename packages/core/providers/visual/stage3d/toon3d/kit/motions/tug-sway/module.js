// A cloth that two people fight over: it shudders, drifts one way, is snatched back on the impact cue and settles.
// Shares the pull, the impact phases and where its cuffs are, for the people gripping it (listed after it).
function build(kit, p) {
  const { lerp, smooth, range, easeOut } = kit.T3;
  const robe = kit.spawn();
  const impact = kit.cues.impact;
  const pull = (t) => {
    const shudder = 0.016 * Math.sin(t * 27) + 0.011 * Math.sin(t * 41 + 1);
    const before = lerp(0, 0.1, smooth(range(t, 0, impact - 0.05)));
    const after = -0.22 * easeOut(range(t, impact, impact + 0.2)) + 0.08 * smooth(range(t, impact + 0.2, impact + 1.1));
    return before + after + shudder;
  };
  const state = kit.share({ pull: 0, hit: 0, relax: 0, cuffs: null });
  return (t) => {
    const s = pull(t);
    state.pull = s;
    state.hit = range(t, impact, impact + 0.12);
    state.relax = range(t, impact + 0.8, impact + 1.4);
    robe.card.place(kit.camera, [p.at_x + s * p.drift, kit.floor + p.lift, p.at_z], p.scale);
    robe.card.blob.position.y = kit.floor + 0.012;
    const tight = Math.round((0.65 + 0.35 * Math.abs(Math.sin(t * 9))) * 100) / 100;
    const sag = Math.round(12 * Math.sin(t * 7));
    state.cuffs = robe.draw(tight, sag);
  };
}
