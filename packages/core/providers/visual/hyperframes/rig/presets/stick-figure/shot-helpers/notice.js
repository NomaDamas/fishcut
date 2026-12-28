const STUDENT = { cols: PAL.yellow, hat: 'none', belt: false };
const LIBRARIAN = { cols: PAL.green, hat: 'none', belt: false };
function student(ctx, o) { drawStick(ctx, C(STUDENT, o)); }

// The librarian: green figure with round glasses drawn on top of the head.
function librarian(ctx, o) {
  drawStick(ctx, C(LIBRARIAN, o));
  const s = o.s, flip = o.flip || 1, turn = (o.face && o.face.turn) || 0;
  ctx.save(); ctx.translate(o.x, o.y); ctx.rotate(o.lean || 0);
  const hx = flip * turn * .06 * s, hy = (-.765 + (o.bob || 0)) * s;
  ctx.translate(hx, hy);
  for (const side of [-1, 1]) { circle(ctx, side * .072 * s, -.005 * s, .058 * s); ctx.lineWidth = .014 * s; ctx.strokeStyle = INK; ctx.stroke(); }
  line(ctx, -.014 * s, -.005 * s, .014 * s, -.005 * s, .014 * s);
  ctx.restore();
}

function nameSign(ctx, x, y, k, big = 1) {
  const e = backOut(clamp(k)); if (e <= .01) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(e * big, e * big);
  ctx.shadowColor = 'rgba(0,0,0,.32)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 12;
  rrect(ctx, -440, -96, 880, 192, 34); fillStroke(ctx, '#1f6f46', 9);
  ctx.shadowColor = 'transparent';
  kr(ctx, 'AutoRAG Agent', 0, 6, 104, '#fff');
  ctx.restore();
}

// floating "?" marks around a point
function qMarks(ctx, x, y, t, k) {
  if (k <= 0) return;
  [[-150, -40, -.3], [150, -70, .3], [0, -150, 0]].forEach(([dx, dy, r], i) => {
    const e = backOut(pop(k, i * .15, .5));
    if (e <= 0) return;
    ctx.save(); ctx.translate(x + dx, y + dy + Math.sin(t * 5 + i) * 10); ctx.rotate(r + Math.sin(t * 4 + i) * .1); ctx.scale(e, e);
    kr(ctx, '?', 0, 0, 110, '#fff', INK, 14);
    ctx.restore();
  });
}

// Path point on a quadratic arc from a to b bending up by lift.
function arc(a, b, k, lift = 220) {
  const mx = (a[0] + b[0]) / 2, my = Math.min(a[1], b[1]) - lift;
  const u = 1 - k;
  return [u * u * a[0] + 2 * u * k * mx + k * k * b[0], u * u * a[1] + 2 * u * k * my + k * k * b[1]];
}

function envelope(ctx, x, y, s, rot) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(s, s);
  rrect(ctx, -80, -52, 160, 104, 10); fillStroke(ctx, '#ffffff', 6);
  ctx.beginPath(); ctx.moveTo(-78, -48); ctx.lineTo(0, 12); ctx.lineTo(78, -48); ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.stroke();
  ctx.restore();
}

function talkBubble(ctx, x, y, s, rot) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(s, s);
  ellipse(ctx, 0, 0, 86, 64); fillStroke(ctx, '#fee500', 6);
  path(ctx, [[-30, 50], [-50, 92], [6, 58]]); fillStroke(ctx, '#fee500', 6);
  ellipse(ctx, 0, 0, 80, 58); ctx.fillStyle = '#fee500'; ctx.fill();
  for (let i = -1; i <= 1; i++) { circle(ctx, i * 30, 0, 9); ctx.fillStyle = '#3b1f1e'; ctx.fill(); }
  ctx.restore();
}

function paperStack(ctx, x, base, n, t, t0, step, seed) {
  const R = rng(seed);
  for (let i = 0; i < n; i++) {
    const jx = (R() - .5) * 40, rot = (R() - .5) * .08, col = R() > .5 ? '#fffdf7' : '#eef4ff';
    const k = pop(t, t0 + i * step, .16); if (k <= 0) continue;
    const y = base - i * 24 - (1 - easeOut(k)) * 260;
    ctx.save(); ctx.translate(x + jx, y); ctx.rotate(rot);
    rrect(ctx, -130, -22, 260, 24, 5); fillStroke(ctx, col, 4);
    if (i % 4 === 1) { ctx.fillStyle = i % 8 === 1 ? '#2f7bd9' : '#e0392f'; ctx.fillRect(-120, -16, 40, 12); }
    ctx.restore();
  }
}

function station(ctx, x, y, kind, k, lit) {
  if (lit > 0) { ctx.save(); ctx.globalAlpha = lit; circle(ctx, x, y, 150); ctx.fillStyle = 'rgba(255,225,77,.45)'; ctx.fill(); ctx.restore(); }
  if (kind === 'laptop') folderLaptop(ctx, x, y, .72, k);
  else appTile(ctx, x, y, 200, kind, k);
}

function srcChip(ctx, x, y, kind, label, page, ring = 0) {
  ctx.font = `800 42px ${KR}`; const lw = ctx.measureText(label).width, pw = page ? ctx.measureText(page).width : 0;
  const gap = page ? 22 : 0, wdt = 96 + lw + gap + pw + 26;
  rrect(ctx, x, y - 38, wdt, 76, 38); fillStroke(ctx, '#fff7c2', 5);
  appTile(ctx, x + 42, y, 56, kind, 1);
  krL(ctx, label, x + 82, y + 2, 42, '#3a3322');
  if (page) {
    krL(ctx, page, x + 82 + lw + gap, y + 2, 42, '#c62f26');
    if (ring > 0) { const e = 1 + .25 * (1 - easeOut(ring)); ctx.save(); ctx.translate(x + 82 + lw + gap + pw / 2, y + 2); ctx.scale(e, e); ctx.globalAlpha *= clamp(ring * 2); rrect(ctx, -pw / 2 - 8, -30, pw + 16, 60, 14); fillStroke(ctx, null, 6, '#d8312b'); ctx.restore(); }
  }
}

function citeRow(ctx, i, y, k, lit, ring = 0) {
  const [topic, kind, label, page] = CITE[i];
  if (lit > 0) { rrect(ctx, -470, y - 76, 940, 152, 22); ctx.fillStyle = `rgba(255,225,77,${.55 * lit})`; ctx.fill(); }
  circle(ctx, -405, y, 46); fillStroke(ctx, '#2f63c9', 5); kr(ctx, `${i + 1}`, -405, y + 3, 56, '#fff');
  if (k <= 0) { textBars(ctx, -330, y - 20, 560, 2, 44, 'rgba(40,40,60,.18)'); return; }
  ctx.save(); ctx.globalAlpha = clamp(k * 2); ctx.translate((1 - easeOut(k)) * 60, 0);
  krL(ctx, topic, -330, y - 36, 56, '#222');
  srcChip(ctx, -330, y + 40, kind, label, page, ring);
  ctx.restore();
}

function avatarLogo(ctx, x, y, r) {
  const img = document.getElementById('logo-nomadamas');
  if (!img || !img.complete || !img.naturalWidth) throw new Error('logo not loaded: nomadamas');
  circle(ctx, x, y, r); ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.save(); circle(ctx, x, y, r); ctx.clip(); const d = r * 2.3; ctx.drawImage(img, x - d / 2, y - d / 2, d, d); ctx.restore();
  circle(ctx, x, y, r); fillStroke(ctx, null, 7);
}

function cursorArrow(ctx, x, y, s = 1, press = 0) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s * (1 - press * .15), s * (1 - press * .15));
  path(ctx, [[0, 0], [0, 76], [19, 58], [33, 90], [47, 84], [33, 53], [58, 53]]); fillStroke(ctx, '#ffffff', 6);
  ctx.restore();
}

function paperPlane(ctx, x, y, s, rot) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(s, s);
  path(ctx, [[-50, -8], [52, -34], [-6, 34]]); fillStroke(ctx, '#ffffff', 6);
  path(ctx, [[-6, 34], [4, 6], [52, -34]], false); ctx.lineWidth = 5; ctx.strokeStyle = INK; ctx.stroke();
  ctx.restore();
}
