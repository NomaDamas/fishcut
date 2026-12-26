// A stamp in the shape of a hat, for a figure to hold up.
function build(kit, p) {
  const { iconCard } = kit.T3.kit.lib;
  const c = iconCard(kit.scene, 300, 300, (pen) => {
    const g = pen.g;
    g.beginPath();
    g.ellipse(150, 190, 120, 28, 0, 0, Math.PI * 2);
    g.fillStyle = '#2a1f2a';
    g.fill();
    g.lineWidth = 12;
    g.strokeStyle = '#241726';
    g.stroke();
    g.beginPath();
    g.moveTo(90, 190);
    g.lineTo(98, 70);
    g.quadraticCurveTo(150, 50, 202, 70);
    g.lineTo(210, 190);
    g.closePath();
    g.fill();
    g.stroke();
  }, { key: 'stamp', res: p.res });
  return { card: c };
}
