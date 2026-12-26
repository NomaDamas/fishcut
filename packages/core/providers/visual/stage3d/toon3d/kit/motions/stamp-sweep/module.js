// A wall map taken step by step: at each step's time its regions redden, its stamps land one after another and the label
// changes; on the final time one huge stamp slams onto the whole sheet.
function build(kit, p) {
  const { easeOut, range } = kit.T3;
  const map = kit.spawn();
  let last = null;
  const draw = (t) => {
    const ks = p.steps.map((s) => range(t, s.at, s.at + 0.5));
    const final = range(t, p.final_at, p.final_at + 0.45);
    const tints = {};
    p.steps.forEach((s, i) => s.regions.forEach((name) => { tints[name] = 0.3 * easeOut(ks[i]); }));
    const stamps = [];
    p.steps.forEach((s) => s.stamps.forEach(([x, y], i) => stamps.push({ x, y, s: p.stamp_scale, k: range(t, s.at + p.stagger * i, s.at + p.stagger * i + 0.4) })));
    for (const [x, y] of p.home_stamps) stamps.push({ x, y, s: p.home_scale, k: 1 });
    let step = 0;
    ks.forEach((k, i) => { if (k > 0) step = i; });
    map.draw({ tints, stamps, final, label: final > 0 ? p.final_label : p.steps[step].label, labelK: ks[step] });
  };
  return (t) => {
    const key = Math.round(t * 60);
    if (key !== last) {
      last = key;
      draw(key / 60);
    }
  };
}
