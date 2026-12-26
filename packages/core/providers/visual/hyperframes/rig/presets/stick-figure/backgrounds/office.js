// ---------- office world and props for this reel ----------
const KR = 'Pretendard';
const kr = (ctx, s, x, y, size, fill = '#fff', stroke = INK, sw = 0, weight = 800) => text(ctx, s, x, y, size, fill, stroke, sw, KR, weight);
const krL = (ctx, s, x, y, size, fill = '#222', weight = 800) => text(ctx, s, x, y, size, fill, INK, 0, KR, weight, 'left');

function officeBG(ctx, t, cam, o = {}) {
  applyCam(ctx, cam, .12);
  const g = ctx.createLinearGradient(0, -300, 0, 1050); g.addColorStop(0, o.wallTop || '#dfeaf6'); g.addColorStop(1, o.wallBot || '#f3f0e6');
  ctx.fillStyle = g; ctx.fillRect(-1500, -1500, 4200, 2600);
  if (o.window !== false) {
    rrect(ctx, 760, 520, 240, 330, 10); fillStroke(ctx, '#bfe3f7', 6);
    ctx.save(); rrect(ctx, 760, 520, 240, 330, 10); ctx.clip(); drawCloud(ctx, 830 + (t * 6) % 80, 640, 50, 3); ctx.restore();
    line(ctx, 880, 520, 880, 850, 6); line(ctx, 760, 685, 1000, 685, 6);
  }
  applyCam(ctx, cam, 1);
  const f0 = o.back || 1010;
  ctx.fillStyle = '#c9b89a'; ctx.fillRect(-800, f0, 2700, 1800);
  ctx.fillStyle = '#9c8a6c'; ctx.fillRect(-800, f0, 2700, 14);
  for (let i = -4; i < 14; i++) line(ctx, 540 + (i * 260 - 540) * .35, f0, i * 260 - 700, f0 + 1500, 4, 'rgba(110,90,60,.35)');
  ctx.fillStyle = '#e5ddc9'; ctx.fillRect(-800, f0 - 46, 2700, 46);
}
// Near desk edge under the caption band, so the bottom of the frame is never an empty floor.
function nearDesk(ctx, cam, t) {
  applyCam(ctx, cam, 1.15);
  rrect(ctx, -160, 1560, 1400, 560, 30); fillStroke(ctx, '#b98e5a', 8);
  ctx.fillStyle = 'rgba(70,40,10,.14)'; ctx.fillRect(-150, 1600, 1380, 16);
  for (let i = 0; i < 4; i++) line(ctx, -160, 1660 + i * 66, 1240, 1650 + i * 70, 4, 'rgba(90,55,20,.22)');
  // mug
  rrect(ctx, 150, 1490, 112, 120, 16); fillStroke(ctx, '#f4efe6', 7);
  ctx.beginPath(); ctx.arc(268, 1548, 30, -1.3, 1.3); ctx.lineWidth = 12; ctx.strokeStyle = INK; ctx.stroke();
  ctx.fillStyle = '#e0392f'; ctx.fillRect(154, 1540, 104, 20);
  // sticky notes and pencil
  ctx.save(); ctx.translate(800, 1660); ctx.rotate(-.08); rrect(ctx, -78, -78, 156, 156, 6); fillStroke(ctx, '#ffe67a', 6); for (let i = 0; i < 3; i++) line(ctx, -50, -36 + i * 36, 50, -36 + i * 36, 6, 'rgba(90,70,20,.45)'); ctx.restore();
  ctx.save(); ctx.translate(480, 1680); ctx.rotate(.5); rrect(ctx, -110, -12, 220, 24, 6); fillStroke(ctx, '#f2b52a', 6); ctx.restore();
}
// Official logos from packages/core/library/logos, preloaded as <img> in index.html.
const REAL_LOGO = { kakao: 'kakaotalk', slack: 'slack', notion: 'notion', excel: 'microsoft-excel' };
function realLogo(ctx, kind, s) {
  const img = document.getElementById('logo-' + REAL_LOGO[kind]);
  if (!img || !img.complete || !img.naturalWidth) throw new Error('logo not loaded: ' + kind);
  const box = s * .68, r = img.naturalWidth / img.naturalHeight;
  const w = r >= 1 ? box : box * r, h = r >= 1 ? box / r : box;
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
}
function appTile(ctx, x, y, s, kind, pop) {
  const k = backOut(clamp(pop)); if (k <= .01) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(k, k);
  const fills = { mail: '#4d8dff', folder: '#ffcb52' };
  rrect(ctx, -s / 2, -s / 2, s, s, s * .24); fillStroke(ctx, fills[kind] || '#ffffff', 7);
  if (REAL_LOGO[kind]) { realLogo(ctx, kind, s); ctx.restore(); return; }
  if (kind === 'kakao') {
    ctx.fillStyle = '#3b1f1e';
    ellipse(ctx, 0, -s * .04, s * .3, s * .22); ctx.fill();
    path(ctx, [[-s * .1, s * .14], [-s * .16, s * .27], [s * .02, s * .17]]); ctx.fill();
  } else if (kind === 'mail') {
    rrect(ctx, -s * .29, -s * .19, s * .58, s * .38, 8); fillStroke(ctx, '#fff', 6);
    ctx.beginPath(); ctx.moveTo(-s * .29, -s * .17); ctx.lineTo(0, s * .06); ctx.lineTo(s * .29, -s * .17); ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.stroke();
  } else if (kind === 'folder') {
    path(ctx, [[-s * .3, -s * .2], [-s * .08, -s * .2], [-s * .02, -s * .12], [s * .3, -s * .12], [s * .3, s * .22], [-s * .3, s * .22]]); fillStroke(ctx, '#f29a2e', 6);
  } else if (kind === 'slack') {
    kr(ctx, '#', 0, s * .03, s * .62, '#fff');
  } else {
    kr(ctx, 'X', 0, s * .03, s * .58, '#fff');
  }
  ctx.restore();
}
// Leaves the context translated and saved; the caller restores it.
function sheet(ctx, x, y, w, h, rot = 0, fill = '#fffdf7') {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
  ctx.shadowColor = 'rgba(0,0,0,.25)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 12;
  rrect(ctx, -w / 2, -h / 2, w, h, 18); fillStroke(ctx, fill, 6);
  ctx.shadowColor = 'transparent';
}
