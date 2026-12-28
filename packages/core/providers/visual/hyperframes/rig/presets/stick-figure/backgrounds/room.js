// ---------- night studio room (자취방) and props for this reel ----------
// Generic helpers (kr, krL, realLogo, appTile, sheet) are copied from projects/autorag-stick-office/motion/office.js.
// The rest of that set (drawDesk, drawLaptop, textBars, pill, checkMark, crossMark, magnifierAt, bookAt) is in engine/env.js.
const KR = 'Pretendard';
const kr = (ctx, s, x, y, size, fill = '#fff', stroke = INK, sw = 0, weight = 800) => text(ctx, s, x, y, size, fill, stroke, sw, KR, weight);
const krL = (ctx, s, x, y, size, fill = '#222', weight = 800) => text(ctx, s, x, y, size, fill, INK, 0, KR, weight, 'left');

// Night sky window with a moon and twinkling stars. dark 0..1 deepens the sky (late night).
function nightWindow(ctx, x, y, w, h, t, dark = 0) {
  rrect(ctx, x - 14, y - 14, w + 28, h + 28, 12); fillStroke(ctx, '#d9cfb8', 6);
  ctx.save(); rrect(ctx, x, y, w, h, 8); ctx.clip();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, mix('#1d2a5a', '#0b1030', dark)); g.addColorStop(1, mix('#4b4f8f', '#1a1c45', dark));
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  const R = rng(41);
  for (let i = 0; i < 14; i++) {
    const sx = x + R() * w, sy = y + R() * h, ph = R() * TAU;
    const a = .45 + .55 * (.5 + .5 * Math.sin(t * 2.2 + ph));
    sparkle(ctx, sx, sy, 7 + R() * 7, a);
  }
  // crescent moon
  const mx = x + w * .68, my = y + h * .3, mr = Math.min(w, h) * .17;
  circle(ctx, mx, my, mr); ctx.fillStyle = '#fff4c4'; ctx.fill();
  circle(ctx, mx + mr * .45, my - mr * .25, mr * .85); ctx.fillStyle = mix('#1d2a5a', '#0b1030', dark); ctx.fill();
  ctx.restore();
  rrect(ctx, x, y, w, h, 8); fillStroke(ctx, null, 6);
  line(ctx, x + w / 2, y, x + w / 2, y + h, 6); line(ctx, x, y + h / 2, x + w, y + h / 2, 6);
  // curtains
  for (const [cx, dir] of [[x - 30, 1], [x + w + 30, -1]]) {
    ctx.beginPath(); ctx.moveTo(cx, y - 30); ctx.lineTo(cx + dir * 70, y - 30);
    ctx.quadraticCurveTo(cx + dir * 30, y + h * .5, cx + dir * 55, y + h + 30); ctx.lineTo(cx, y + h + 30); ctx.closePath();
    fillStroke(ctx, '#c46a5a', 5);
  }
}
// Wall clock. hours is a float (23.5 = 11:30, 26.75 = 2:45).
function drawClock(ctx, x, y, r, hours) {
  circle(ctx, x, y, r); fillStroke(ctx, '#fbf7ee', r * .08);
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * TAU, r1 = r * (i % 3 === 0 ? .72 : .8);
    line(ctx, x + Math.sin(a) * r1, y - Math.cos(a) * r1, x + Math.sin(a) * r * .88, y - Math.cos(a) * r * .88, r * (i % 3 === 0 ? .06 : .035));
  }
  const ha = ((hours % 12) / 12) * TAU, ma = (hours % 1) * TAU;
  line(ctx, x, y, x + Math.sin(ha) * r * .48, y - Math.cos(ha) * r * .48, r * .09);
  line(ctx, x, y, x + Math.sin(ma) * r * .7, y - Math.cos(ma) * r * .7, r * .06, '#d8312b');
  circle(ctx, x, y, r * .07); ctx.fillStyle = INK; ctx.fill();
}
// Wall calendar showing the exam countdown.
function drawCalendar(ctx, x, y, k = 1, swing = 0) {
  const e = backOut(clamp(k)); if (e <= .01) return;
  ctx.save(); ctx.translate(x, y); ctx.rotate(swing); ctx.scale(e, e);
  rrect(ctx, -125, -150, 250, 300, 14); fillStroke(ctx, '#fffdf7', 6);
  ctx.save(); rrect(ctx, -125, -150, 250, 300, 14); ctx.clip(); ctx.fillStyle = '#d8312b'; ctx.fillRect(-125, -150, 250, 76); ctx.restore();
  rrect(ctx, -125, -150, 250, 300, 14); fillStroke(ctx, null, 6);
  for (const rx of [-60, 60]) { circle(ctx, rx, -150, 12); fillStroke(ctx, '#888', 5); }
  kr(ctx, typeof CALENDAR_LABEL === 'undefined' ? '시험' : CALENDAR_LABEL, 0, -110, 46, '#fff');
  kr(ctx, 'D-1', 0, 40, 110, '#d8312b');
  ctx.restore();
}
function drawBed(ctx, x, floor) {
  rrect(ctx, x, floor - 250, 40, 250, 8); fillStroke(ctx, '#8d6b45', 6);
  rrect(ctx, x + 20, floor - 120, 520, 90, 14); fillStroke(ctx, '#e9e4f2', 6);
  rrect(ctx, x + 60, floor - 165, 150, 60, 26); fillStroke(ctx, '#ffffff', 6);
  ctx.beginPath(); ctx.moveTo(x + 190, floor - 125); ctx.quadraticCurveTo(x + 330, floor - 175, x + 540, floor - 130); ctx.lineTo(x + 540, floor - 40); ctx.lineTo(x + 170, floor - 40); ctx.closePath(); fillStroke(ctx, '#7a8fd1', 6);
  rrect(ctx, x + 20, floor - 34, 520, 34, 6); fillStroke(ctx, '#8d6b45', 6);
}
function roomBG(ctx, t, cam, o = {}) {
  applyCam(ctx, cam, .12);
  const g = ctx.createLinearGradient(0, -300, 0, 1050);
  g.addColorStop(0, o.wallTop || '#434a7c'); g.addColorStop(1, o.wallBot || '#7c79a2');
  ctx.fillStyle = g; ctx.fillRect(-1500, -1500, 4200, 2600);
  // warm desk-lamp glow on the wall
  const gl = ctx.createRadialGradient(o.glowX || 540, 760, 40, o.glowX || 540, 760, 760);
  gl.addColorStop(0, `rgba(255,214,150,${o.glow == null ? .38 : o.glow})`); gl.addColorStop(1, 'rgba(255,214,150,0)');
  ctx.fillStyle = gl; ctx.fillRect(-1500, -1500, 4200, 2600);
  // faint wallpaper stripes
  for (let i = -6; i < 16; i++) line(ctx, i * 90, -400, i * 90, 1000, 3, 'rgba(255,255,255,.035)');
  if (o.window) nightWindow(ctx, o.window[0], o.window[1], o.window[2], o.window[3], t, o.dark || 0);
  if (o.clock != null) drawClock(ctx, o.clockX || 540, o.clockY || 190, o.clockR || 74, o.clock);
  applyCam(ctx, cam, 1);
  const f0 = 1010;
  ctx.fillStyle = '#8f7457'; ctx.fillRect(-800, f0, 2700, 1800);
  ctx.fillStyle = '#6e563f'; ctx.fillRect(-800, f0, 2700, 14);
  for (let i = -4; i < 14; i++) line(ctx, 540 + (i * 260 - 540) * .35, f0, i * 260 - 700, f0 + 1500, 4, 'rgba(60,40,25,.35)');
  ctx.fillStyle = '#b9b0c6'; ctx.fillRect(-800, f0 - 46, 2700, 46);
  // rug
  ellipse(ctx, 540, 1150, 470, 70); ctx.fillStyle = 'rgba(190,120,110,.55)'; ctx.fill();
  if (o.bed) drawBed(ctx, o.bed, f0 + 40);
  if (o.dim) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = `rgba(10,8,40,${o.dim})`; ctx.fillRect(0, 0, W, H); ctx.restore(); applyCam(ctx, cam, 1); }
}
// Near desk edge under the caption band, so the bottom of the frame is never an empty floor.
function nearDesk(ctx, cam, t) {
  applyCam(ctx, cam, 1.15);
  rrect(ctx, -160, 1560, 1400, 560, 30); fillStroke(ctx, '#a77d4e', 8);
  ctx.fillStyle = 'rgba(70,40,10,.16)'; ctx.fillRect(-150, 1600, 1380, 16);
  for (let i = 0; i < 4; i++) line(ctx, -160, 1660 + i * 66, 1240, 1650 + i * 70, 4, 'rgba(90,55,20,.22)');
  // instant noodle cup with steam
  ctx.save(); ctx.translate(200, 1555);
  path(ctx, [[-62, -90], [62, -90], [48, 40], [-48, 40]]); fillStroke(ctx, '#f4efe6', 7);
  ctx.fillStyle = '#e0392f'; ctx.fillRect(-56, -60, 112, 26);
  for (let i = 0; i < 2; i++) {
    const ph = t * 1.6 + i * 2;
    ctx.beginPath(); ctx.moveTo(-14 + i * 28, -104);
    ctx.bezierCurveTo(-34 + i * 28 + Math.sin(ph) * 12, -140, 6 + i * 28 - Math.sin(ph) * 12, -170, -14 + i * 28, -200);
    ctx.lineWidth = 7; ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineCap = 'round'; ctx.stroke();
  }
  ctx.restore();
  // textbook and highlighter
  ctx.save(); ctx.translate(820, 1665); ctx.rotate(-.07);
  rrect(ctx, -150, -100, 300, 200, 10); fillStroke(ctx, '#2f63c9', 7);
  rrect(ctx, -132, -82, 264, 164, 6); fillStroke(ctx, '#fffdf7', 5);
  line(ctx, 0, -82, 0, 82, 5);
  for (let i = 0; i < 3; i++) { line(ctx, -110, -46 + i * 40, -24, -46 + i * 40, 6, 'rgba(40,40,60,.4)'); line(ctx, 24, -46 + i * 40, 110, -46 + i * 40, 6, 'rgba(40,40,60,.4)'); }
  ctx.fillStyle = 'rgba(255,225,77,.6)'; ctx.fillRect(20, -32, 96, 20);
  ctx.restore();
  ctx.save(); ctx.translate(500, 1690); ctx.rotate(.45); rrect(ctx, -100, -14, 200, 28, 8); fillStroke(ctx, '#ffe14d', 6); rrect(ctx, 70, -14, 40, 28, 6); fillStroke(ctx, '#3a3322', 6); ctx.restore();
}
// Phone standing on a nightstand, screen glowing with an unread badge.
function drawPhone(ctx, x, y, s, t, badge = 0) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  const gl = ctx.createRadialGradient(0, 0, 10, 0, 0, 170); gl.addColorStop(0, 'rgba(180,220,255,.45)'); gl.addColorStop(1, 'rgba(180,220,255,0)');
  ctx.fillStyle = gl; ctx.fillRect(-180, -180, 360, 360);
  rrect(ctx, -58, -100, 116, 200, 20); fillStroke(ctx, '#2c3340', 6);
  rrect(ctx, -48, -88, 96, 168, 10); ctx.fillStyle = '#e8f3ff'; ctx.fill();
  rrect(ctx, -38, -60, 70, 30, 12); ctx.fillStyle = '#fee500'; ctx.fill();
  rrect(ctx, -32, -18, 64, 30, 12); ctx.fillStyle = '#ffffff'; ctx.fill();
  rrect(ctx, -38, 24, 54, 30, 12); ctx.fillStyle = '#fee500'; ctx.fill();
  if (badge > 0) { const e = backOut(clamp(badge)); circle(ctx, 52, -96, 26 * e); fillStroke(ctx, '#e0392f', 5); kr(ctx, '3', 52, -94, 32 * e, '#fff'); }
  ctx.restore();
}
function drawNightstand(ctx, x, floor) {
  rrect(ctx, x - 110, floor - 190, 220, 190, 10); fillStroke(ctx, '#b98e5a', 6);
  line(ctx, x - 110, floor - 95, x + 110, floor - 95, 5);
  circle(ctx, x, floor - 140, 10); ctx.fillStyle = INK; ctx.fill(); circle(ctx, x, floor - 45, 10); ctx.fill();
  return floor - 190;
}
// Official logos from packages/core/library/logos, preloaded as <img> in index.html.
const REAL_LOGO = { kakao: 'kakaotalk', gmail: 'gmail', ...(typeof DOCUMENT_LOGO === 'undefined' ? {} : DOCUMENT_LOGO) };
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
  const fills = { folder: '#ffcb52', pdf: '#e0392f' };
  rrect(ctx, -s / 2, -s / 2, s, s, s * .24); fillStroke(ctx, fills[kind] || '#ffffff', 7);
  if (REAL_LOGO[kind]) { realLogo(ctx, kind, s); ctx.restore(); return; }
  if (kind === 'folder') {
    path(ctx, [[-s * .3, -s * .2], [-s * .08, -s * .2], [-s * .02, -s * .12], [s * .3, -s * .12], [s * .3, s * .22], [-s * .3, s * .22]]); fillStroke(ctx, '#f29a2e', 6);
  } else if (kind === 'pdf') {
    // generic document glyph with a PDF label (no vendor logo)
    path(ctx, [[-s * .2, -s * .3], [s * .1, -s * .3], [s * .22, -s * .18], [s * .22, s * .3], [-s * .2, s * .3]]); fillStroke(ctx, '#fff', 5);
    kr(ctx, 'PDF', 0, s * .06, s * .2, '#e0392f');
  }
  ctx.restore();
}
// Leaves the context translated and saved; the caller restores it.
function sheet(ctx, x, y, w, h, rot = 0, fill = '#fffdf7') {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
  ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 12;
  rrect(ctx, -w / 2, -h / 2, w, h, 18); fillStroke(ctx, fill, 6);
  ctx.shadowColor = 'transparent';
}
// A titled document card: icon tile, title, text lines. Caller passes pop k.
function docCard(ctx, x, y, w, h, kind, title, k, rot = 0, rows = 5, titleSize = 52) {
  if (k <= 0) return; const e = backOut(clamp(k));
  ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
  sheet(ctx, 0, 0, w, h, rot);
  appTile(ctx, -w / 2 + 80, -h / 2 + 80, 100, kind, 1);
  krL(ctx, title, -w / 2 + 148, -h / 2 + 82, titleSize);
  textBars(ctx, -w / 2 + 40, -h / 2 + 175, w - 80, rows, 48);
  ctx.restore(); ctx.restore();
}
// Cardboard moving box, open flaps. Drawn around (x, y) = box centre.
function movingBox(ctx, x, y, s, rot = 0) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(s, s);
  path(ctx, [[-190, -120], [-250, -190], [-60, -170], [-10, -120]]); fillStroke(ctx, '#c99a5e', 7);
  path(ctx, [[190, -120], [250, -190], [60, -170], [10, -120]]); fillStroke(ctx, '#c99a5e', 7);
  rrect(ctx, -190, -120, 380, 260, 10); fillStroke(ctx, '#d9ab6c', 8);
  ctx.fillStyle = 'rgba(80,40,0,.15)'; ctx.fillRect(60, -116, 126, 252);
  rrect(ctx, -40, -120, 80, 260, 0); ctx.fillStyle = 'rgba(255,240,200,.45)'; ctx.fill();
  ctx.restore();
}
// Laptop-shaped station with a folder on the screen (the student's own files).
function folderLaptop(ctx, x, y, s, k = 1) {
  const e = backOut(clamp(k)); if (e <= .01) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
  drawLaptop(ctx, 0, 90 * s, s, (c) => {
    c.fillStyle = '#dfe9f7'; c.fillRect(-144, -214, 288, 200);
    path(c, [[-80, -160], [-25, -160], [-12, -146], [80, -146], [80, -50], [-80, -50]]); fillStroke(c, '#ffcb52', 6);
  });
  ctx.restore();
}
function thumbAt(ctx, h) {
  ctx.save(); ctx.translate(h[0], h[1]);
  rrect(ctx, -.045, -.03, .09, .075, .02); fillStroke(ctx, HEAD, .012);
  rrect(ctx, -.02, -.105, .04, .085, .018); fillStroke(ctx, HEAD, .012);
  ctx.restore();
}
function phoneAt(ctx, h) {
  ctx.save(); ctx.translate(h[0], h[1] - .05);
  rrect(ctx, -.04, -.07, .08, .13, .014); fillStroke(ctx, '#2c3340', .012);
  rrect(ctx, -.03, -.06, .06, .1, .006); ctx.fillStyle = '#cfe6ff'; ctx.fill();
  ctx.restore();
}
function zzz(ctx, x, y, t, a = 1) {
  if (a <= 0) return;
  for (let i = 0; i < 3; i++) {
    const p = ((t * .55 + i / 3) % 1);
    ctx.save(); ctx.globalAlpha = a * Math.sin(p * Math.PI);
    kr(ctx, 'Z', x + p * 110 + Math.sin(p * 6) * 14, y - p * 190, 44 + p * 34, '#fff', INK, 8);
    ctx.restore();
  }
}
