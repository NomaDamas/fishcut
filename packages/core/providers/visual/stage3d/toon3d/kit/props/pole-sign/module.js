// A board on a pole, the kind a crowd holds up. Its foot stands on the ground, so it is taller than it looks in a low shot.
function build(kit, p) {
  const { T3 } = kit;
  const { hex } = T3.kit.lib;
  const w = 380;
  const h = 1500;
  const c = T3.card(kit.scene, { w, h, anchor: [w / 2, h], res: p.res, cast: false });
  c.paint('sign', (pen) => {
    pen.stroke([[w / 2, h], [w / 2, h - 1400]], 20, T3.INK2D);
    pen.stroke([[w / 2, h], [w / 2, h - 1400]], 12, hex(p.pole));
    pen.poly([[24, 20], [w - 24, 20], [w - 24, 270], [24, 270]], hex(p.board), 9);
    pen.poly([[44, 40], [w - 44, 40], [w - 44, 250], [44, 250]], null, 3, '#b9a87c');
    T3.text(pen.g, p.text, w / 2, 232, p.text_size, 800, hex(p.text_color), 'center', w - 100);
  });
  return { card: c };
}
