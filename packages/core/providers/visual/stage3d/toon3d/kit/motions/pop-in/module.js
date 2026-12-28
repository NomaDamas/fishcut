// A card that appears at a cue, can bob, slide in, dip when pressed, and disappears at another cue.
function build(kit, p) {
  const { easeOut, range } = kit.T3;
  const { popCard } = kit.T3.kit.lib;
  const prop = kit.spawn();
  const { in: on, out, press: pressed, rise } = kit.cues;
  return (t) => {
    const k = p.in_seconds > 0 ? easeOut(range(t, on, on + p.in_seconds)) : t >= on ? 1 : 0;
    const press = range(t, pressed - 0.25, pressed) * (1 - range(t, pressed + 0.1, pressed + 0.25));
    const dip = 1 - Math.min(1, Math.max(0, t - rise) / 0.25);
    const y = kit.floor + p.at_y + p.slide_y * k + p.bob * Math.sin(t * p.bob_speed) - p.press_dip * press - p.dip * dip;
    const s = t < out ? p.scale * k * (1 - p.press_shrink * press) : 0;
    popCard(prop.card, kit.camera, [p.at_x + p.slide_x * k, y, p.at_z], s);
  };
}
