// A pointer that glides to its target, clicks on the click cue, then drifts off and is gone at the hide cue.
function build(kit, p) {
  const { lerp, smooth, range, easeOut } = kit.T3;
  const { popCard } = kit.T3.kit.lib;
  const prop = kit.spawn();
  const { click, hide } = kit.cues;
  return (t) => {
    const k = smooth(range(t, click - p.arrive_before - p.move_seconds, click - p.arrive_before));
    const after = t >= click ? easeOut(range(t, click + 0.2, click + 1.0)) : 0;
    const shown = t > click - p.show_before && t < hide;
    popCard(prop.card, kit.camera, [lerp(p.from_x, p.to_x, k) + p.after_x * after, kit.floor + lerp(p.from_y, p.to_y, k) + p.after_y * after, p.at_z], shown ? p.scale : 0);
  };
}
