// A text field that pops up at the appear cue and fills one character at a time from the type cue. An interval of 0 shows the whole text.
function build(kit, p) {
  const { easeOut, range } = kit.T3;
  const { popCard } = kit.T3.kit.lib;
  const field = kit.spawn();
  const { appear, type } = kit.cues;
  return (t) => {
    const count = p.interval > 0 ? Math.max(0, Math.min(field.length, Math.floor((t - type) / p.interval) + 1)) : field.length;
    field.show(count);
    popCard(field.card, kit.camera, [p.at_x, kit.floor + p.at_y, p.at_z], p.scale * easeOut(range(t, appear, appear + p.appear_seconds)));
  };
}
