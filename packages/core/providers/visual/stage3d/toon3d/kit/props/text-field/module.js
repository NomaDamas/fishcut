// A wooden board holding a paper input line. show(n) draws the first n characters with a caret, or the placeholder at n = 0.
function build(kit, p) {
  const { T3 } = kit;
  const { roundFill, paperImage, woodImage, hex } = T3.kit.lib;
  const INK = '#241726';
  const { w, h } = p;
  const c = T3.card(kit.scene, { w, h, anchor: [w / 2, h / 2], res: p.res, cast: false });
  const chars = Array.from(p.text);
  return {
    card: c,
    length: chars.length,
    show(n) {
      c.paint(`field${n}`, (pen) => {
        const g = pen.g;
        roundFill(g, woodImage(p.wood), 20, 20, w - 40, h - 40, 36, 12, INK);
        roundFill(g, paperImage(p.paper), 70, 64, w - 140, h - 128, 22, 8, INK);
        const room = w - 240;
        const typed = n ? T3.text(g, chars.slice(0, n).join(''), 108, h / 2 + 34, p.text_size, 800, hex(p.text_color), 'left', room) : 0;
        if (!n && p.placeholder) T3.text(g, p.placeholder, 108, h / 2 + 30, p.placeholder_size, 600, hex(p.placeholder_color), 'left', room);
        if (p.caret) {
          g.fillStyle = hex(p.caret);
          g.fillRect(114 + typed, h / 2 - 40, 9, 90);
        }
      });
    },
  };
}
