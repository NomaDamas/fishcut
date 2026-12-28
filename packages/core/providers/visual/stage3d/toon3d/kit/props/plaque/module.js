// A rounded board with a line of text: wood or paper, an optional filled button on it, an optional tick. Any language fits: long text shrinks to the board.
function build(kit, p) {
  const { T3 } = kit;
  const { iconCard, roundFill, paperImage, woodImage, hex } = T3.kit.lib;
  const INK = '#241726';
  const c = iconCard(kit.scene, p.w, p.h, (pen, w, h) => {
    const g = pen.g;
    const img = p.frame === 'wood' ? woodImage(p.wood) : paperImage(p.paper);
    roundFill(g, img, p.inset, p.inset, w - 2 * p.inset, h - 2 * p.inset, p.radius, 12, INK);
    if (p.fill) {
      g.fillStyle = hex(p.fill);
      g.beginPath();
      g.roundRect(p.fill_x, p.fill_y, w - 2 * p.fill_x, h - 2 * p.fill_y, p.fill_radius);
      g.fill();
      g.lineWidth = 8;
      g.strokeStyle = INK;
      g.stroke();
    }
    if (p.icon === 'tick') {
      g.strokeStyle = hex(p.icon_color);
      g.lineWidth = 18;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(96, h / 2 + 4);
      g.lineTo(136, h / 2 + 40);
      g.lineTo(196, h / 2 - 26);
      g.stroke();
    }
    const x = p.align === 'center' ? w / 2 : p.text_x;
    const room = p.align === 'center' ? w - 2 * p.inset - 40 : w - p.text_x - p.inset - 20;
    if (p.text) T3.text(g, p.text, x, h / 2 + p.text_drop, p.text_size, 800, hex(p.text_color), p.align, room);
  }, { key: 'plaque', res: p.res });
  return { card: c };
}
