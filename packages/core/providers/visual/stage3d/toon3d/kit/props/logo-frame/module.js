// A square picture the cut gives, such as a logo, optionally hung from two cords. With no image it shows a paper plate with a short label.
function build(kit, p) {
  const { T3 } = kit;
  const { iconCard, image, hex, paperImage, roundFill } = T3.kit.lib;
  const INK = T3.INK2D;
  const s = p.size;
  const k = s / 460;
  const h = p.cords ? s + 180 * k : s;
  const top = p.cords ? 170 * k : 0;
  const c = iconCard(kit.scene, s, h, (pen, w) => {
    if (p.cords) {
      for (const [lw, col] of [[10, INK], [5, hex(p.cord)]]) {
        pen.stroke([[w / 2, 6], [60 * k, 190 * k]], lw, col);
        pen.stroke([[w / 2, 6], [w - 60 * k, 190 * k]], lw, col);
      }
    }
    if (p.image) {
      pen.g.drawImage(image(p.image), 0, top, s, s);
    } else {
      roundFill(pen.g, paperImage(''), 20, top + 20, s - 40, s - 40, 30, 12, '#241726');
      if (p.label) T3.text(pen.g, p.label, s / 2, top + s / 2 + 30, 90, 800, '#241726', 'center', s - 90);
    }
  }, { key: 'frame', res: p.res });
  return { card: c };
}
