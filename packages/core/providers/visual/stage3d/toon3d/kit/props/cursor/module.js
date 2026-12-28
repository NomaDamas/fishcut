// A mouse pointer on paper.
function build(kit, p) {
  const { iconCard, paperImage } = kit.T3.kit.lib;
  const c = iconCard(kit.scene, 200, 240, (pen) => {
    const g = pen.g;
    g.beginPath();
    g.moveTo(30, 20);
    g.lineTo(30, 190);
    g.lineTo(76, 148);
    g.lineTo(112, 224);
    g.lineTo(146, 208);
    g.lineTo(112, 134);
    g.lineTo(168, 126);
    g.closePath();
    g.fillStyle = g.createPattern(paperImage(p.paper), 'repeat');
    g.fill();
    g.lineWidth = 12;
    g.lineJoin = 'round';
    g.strokeStyle = '#241726';
    g.stroke();
  }, { key: 'cursor', res: p.res });
  return { card: c };
}
