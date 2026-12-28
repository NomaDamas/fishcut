// ---------- stick figure character ----------
// The figure is drawn by the rig (RIG.drawStick, packages/core/providers/visual/hyperframes/rig/rig.js, loaded before this file). This file
// only sets the preset's look: torso colours, the stripes and belt decoration, and the shared helpers the scenes use.
const { HEAD, limbPts, ik, POSE } = RIG;
const PAL = {
  red: ['#e0392f', '#f6f1e8'], blue: ['#2f63c9', '#f6f1e8'], yellow: ['#f2b52a', '#f2b52a'],
  green: ['#3fa35b', '#3fa35b'], navy: ['#2a3f8f', '#f6f1e8'], purple: ['#7a4bc4', '#7a4bc4'],
};
// o as RIG.drawStick takes it, plus cols ([torso, stripe]; one colour = no stripes), belt (default on) and hat 'none'.
function drawStick(ctx, o) {
  const cols = o.cols || PAL.red;
  const ro = Object.assign({}, o, { color: cols[0] });
  if (typeof o.hat !== 'function') delete ro.hat;
  ro.torsoDeco = (c, tw, tTop, tBot) => {
    if (cols[1] !== cols[0]) {
      c.fillStyle = cols[1];
      for (let i = 0; i < 6; i++) c.fillRect(-tw, tTop + .035 + i * .07, tw * 2, .035);
    }
    if (o.belt !== false) { c.fillStyle = '#4a2c1c'; c.fillRect(-tw, -.34, tw * 2, .035); c.fillStyle = '#e8c04a'; c.fillRect(-.022, -.343, .044, .041); }
    if (o.torsoDeco) o.torsoDeco(c, tw, tTop, tBot);
  };
  RIG.drawStick(ctx, ro);
}
function sparkle(ctx, x, y, r, a = 1) {
  if (a <= 0) return; ctx.save(); ctx.globalAlpha = a; ctx.beginPath();
  ctx.moveTo(x, y - r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.quadraticCurveTo(x, y, x, y + r); ctx.quadraticCurveTo(x, y, x - r, y); ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = r * .08; ctx.strokeStyle = 'rgba(255,230,120,.9)'; ctx.stroke(); ctx.restore();
}
function drawChest(ctx, x, y, s, open = 1) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  // gold pile
  if (open > 0) { ctx.beginPath(); ctx.ellipse(0, -150, 120, 50 * open, 0, Math.PI, 0); fillStroke(ctx, '#f2c230', 5); for (let i = 0; i < 9; i++) { circle(ctx, -90 + i * 22, -152 - (i % 3) * 12 * open, 13); fillStroke(ctx, '#ffd84a', 3); } }
  rrect(ctx, -140, -150, 280, 150, 10); fillStroke(ctx, '#9a5a2a', 6);
  ctx.save(); rrect(ctx, -140, -150, 280, 150, 10); ctx.clip(); ctx.fillStyle = 'rgba(40,10,0,.25)'; ctx.fillRect(40, -160, 200, 200); ctx.restore();
  for (const bx of [-110, 90]) { rrect(ctx, bx, -150, 22, 150, 4); fillStroke(ctx, '#d9a84a', 4); }
  rrect(ctx, -22, -110, 44, 46, 6); fillStroke(ctx, '#e8c04a', 4);
  // lid (open, tilted back)
  ctx.save(); ctx.translate(0, -150); ctx.scale(1, -1 + (1 - open) * 2 * 0 + 1 * 0 + 1);
  ctx.beginPath(); ctx.moveTo(-145, 0); ctx.lineTo(145, 0); ctx.lineTo(150, -70 * open - 8); ctx.quadraticCurveTo(0, -120 * open - 10, -150, -70 * open - 8); ctx.closePath(); fillStroke(ctx, '#8a4f24', 6);
  ctx.restore();
  ctx.restore();
}
