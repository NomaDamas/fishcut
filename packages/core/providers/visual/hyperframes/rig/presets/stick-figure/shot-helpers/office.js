const WORKER = { cols: PAL.navy, hat: 'none' };
const LIBRARIAN = { cols: PAL.green, hat: 'none', belt: false };
// A worker or librarian with round glasses drawn on top of the head.
function librarian(ctx, o) {
  drawStick(ctx, C(LIBRARIAN, o));
  const s = o.s, flip = o.flip || 1, turn = (o.face && o.face.turn) || 0;
  const hx = o.x + flip * turn * .06 * s, hy = o.y + (-.77 + (o.bob || 0)) * s;
  ctx.save(); ctx.translate(hx, hy);
  for (const side of [-1, 1]) { circle(ctx, side * .072 * s, 0, .058 * s); ctx.lineWidth = .014 * s; ctx.strokeStyle = INK; ctx.stroke(); }
  line(ctx, -.014 * s, 0, .014 * s, 0, .014 * s);
  ctx.restore();
}

function nameSign(ctx, x, y, k, big = 1) {
  const e = backOut(clamp(k)); if (e <= .01) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(e * big, e * big);
  ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 12;
  rrect(ctx, -440, -96, 880, 192, 34); fillStroke(ctx, '#1f6f46', 9);
  ctx.shadowColor = 'transparent';
  kr(ctx, 'AutoRAG Agent', 0, 6, 104, '#fff');
  ctx.restore();
}
