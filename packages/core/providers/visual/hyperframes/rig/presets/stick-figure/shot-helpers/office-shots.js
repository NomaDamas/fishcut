// The scenes the two office topics (office-ko, office-en) share. Each topic's shots.js defines TOPIC: the word times, texts and
// layout numbers these functions read, and liteScreen, the laptop screen of the `lite` scene, which is drawn differently in
// each language.
function chip(ctx) {
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
  pill(ctx, TOPIC.chip[0], TOPIC.chip[1], 150, 38);
  ctx.restore();
}

// L1: too many tools, then "you need this"
function hookShot(ctx, lt, t) {
  const H = TOPIC.hook;
  const beat = H.beat, hit = pop(t, beat, .22);
  const cam = camAt(t, lt, 1 + .13 * easeOut(hit), 540, 960 - 60 * easeOut(hit));
  officeBG(ctx, t, cam); applyCam(ctx, cam, 1);
  if (hit > 0) burst(ctx, 540, 780, 400 * backOut(hit), 14, '#ffd23a', 5);
  H.tiles.forEach(([kind, x, y, i]) => {
    const fly = easeIn(hit); const dx = x - 540, dy = y - 860;
    appTile(ctx, x + dx * fly * 1.6, y + dy * fly * 1.6 + Math.sin(t * 2.4 + i) * 10, 200, kind, pop(t, w('L1', i), .24));
  });
  const look = kf(t, [[w('L1', 0), [-.9, -.4]], [w('L1', 2), [.9, -.6]], [w('L1', 4), [-.7, .1]], [beat, [0, 0]]]);
  drawStick(ctx, C(WORKER, {
    x: 540, y: FEET, s: 540, bob: Math.sin(t * 3) * .004, headTilt: hit > 0 ? 0 : Math.sin(t * 2.2) * .05,
    arms: hit > 0 ? { L: [.9, -2.2], R: [2.2, .15] } : { L: [.3, -.1], R: { ik: [.2, -.82], bend: -1 } },
    face: hit > 0 ? { eyes: 'wide', look: [0, 0], mouth: 'grin', browUp: 1 } : { eyes: 'normal', look, mouth: 'flat', browOne: 1, browUp: 1 },
  }));
  if (hit <= 0) sweat(ctx, 680, 700 + Math.sin(t * 5) * 4, 34, pop(t, .6));
  nearDesk(ctx, cam, t);
}

// L2: Friday in the chat, Monday in the mail
function scatterShot(ctx, lt, t) {
  const S = TOPIC.scatter, [friday, monday] = S.cards;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false }); applyCam(ctx, cam, 1);
  const a = pop(t, S.a), b = pop(t, S.b), lost = pop(t, S.lost, .2);
  const jitter = lost > 0 ? shake(t, 7, 2.2, 1) : [0, 0];
  if (a > 0) {
    const e = backOut(a); ctx.save(); ctx.translate(290 + jitter[0], 500 + jitter[1]); ctx.scale(e, e);
    sheet(ctx, 0, 0, 450, 400, -.04, '#fffdf7');
    appTile(ctx, -135, -110, 110, friday.kind, 1); krL(ctx, friday.label, -60, -110, 50);
    rrect(ctx, -180, -28, 360, 150, 28); fillStroke(ctx, friday.fill, 5);
    kr(ctx, S.deadline, 0, 12, S.deadlineSize, friday.ink, INK, 0, 700);
    kr(ctx, friday.day, 0, 72, 66, '#c62f26');
    ctx.restore(); ctx.restore();
  }
  if (b > 0) {
    const e = backOut(b); ctx.save(); ctx.translate(790 - jitter[0], 500 - jitter[1]); ctx.scale(e, e);
    sheet(ctx, 0, 0, 450, 400, .04, '#f4f8ff');
    appTile(ctx, -135, -110, 110, 'mail', 1); krL(ctx, monday.label, -60, -110, 50);
    rrect(ctx, -180, -28, 360, 150, 28); fillStroke(ctx, '#ffffff', 5);
    kr(ctx, S.deadline, 0, 12, S.deadlineSize, '#26324a', INK, 0, 700);
    kr(ctx, monday.day, 0, 72, 66, '#2f63c9');
    ctx.restore(); ctx.restore();
  }
  if (lost > 0) {
    burst(ctx, 540, 480, 120 * backOut(lost), 11, '#e0392f', 7);
    kr(ctx, '?', 540, 488, 130, '#fff', INK, 12);
  }
  const look = t < S.b ? [-.9, -.8] : t < S.lost ? [.9, -.8] : [0, 0];
  drawStick(ctx, C(WORKER, {
    x: 540, y: FEET, s: 500, bob: Math.sin(t * 4) * .005, headTilt: lost > 0 ? Math.sin(t * 8) * .08 : (t < S.b ? -.1 : .1), t,
    arms: lost > 0 ? { L: { ik: [-.16, -.86], bend: -1 }, R: { ik: [.16, -.86], bend: 1 } } : { L: [.3, -.1], R: [.3, -.1] },
    face: lost > 0 ? { eyes: 'spiral', mouth: 'o', browUp: 1 } : { eyes: 'normal', look, mouth: 'flat', browUp: .5 },
  }));
  if (lost > 0) { sweat(ctx, 690, 780, 36, lost); sweat(ctx, 395, 800, 28, lost); }
  nearDesk(ctx, cam, t); chip(ctx);
}

// L3: files everywhere; opening them only makes more
const PAPERS = (() => { const R = rng(23); return Array.from({ length: 20 }, () => ({ x: 70 + R() * 940, y: 330 + R() * 830, rot: (R() - .5) * .9, seed: R() })); })();
function filesShot(ctx, lt, t) {
  const F = TOPIC.files;
  const cam = camAt(t, lt, 1.0); officeBG(ctx, t, cam, { window: false }); applyCam(ctx, cam, 1);
  const a = pop(t, F.a), b = pop(t, F.b);
  const from = F.from, until = NARR.scenes.files[1] - .3;
  PAPERS.forEach((p, i) => {
    const t0 = from + (until - from) * (i / PAPERS.length) * .92, k = pop(t, t0, .22); if (k <= 0) return;
    const e = easeOut(k);
    sheet(ctx, p.x, p.y - (1 - e) * 240, 250, 320, p.rot * e, p.seed > .5 ? '#fffdf7' : '#f4f8ff');
    ctx.globalAlpha = clamp(k * 2); textBars(ctx, -90, -110, 180, 6, 42); ctx.globalAlpha = 1;
    ctx.restore();
  });
  const card = (x, y, kind, title, rows, k, rot) => {
    if (k <= 0) return; const e = backOut(k);
    ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
    sheet(ctx, 0, 0, 430, 330, rot);
    appTile(ctx, -130, -90, 106, kind, 1); krL(ctx, title, -60, -90, 62);
    textBars(ctx, -170, 10, 340, rows, 42);
    ctx.restore(); ctx.restore();
  };
  card(285, 480, 'folder', F.titles[0], 3, a, -.05);
  card(795, 480, 'excel', F.titles[1], 3, b, .05);
  const mess = pop(t, from, .6), done = pop(t, F.done, .2);
  drawStick(ctx, C(WORKER, {
    x: 540, y: FEET, s: 480, bob: Math.sin(t * 4) * .005, headTilt: mess * Math.sin(t * 5) * .07, t,
    arms: { L: [.3 + mess * 1.1, -.2 - mess * .6], R: [.3 + mess * 1.1, -.2 - mess * .6] },
    face: done > 0 ? { eyes: 'x', mouth: 'frown' } : mess > .2 ? { eyes: 'wide', mouth: 'frown', browUp: 1 } : { eyes: 'normal', look: t < F.b ? [-.9, -.7] : [.9, -.7], mouth: 'flat' },
  }));
  sweat(ctx, 680, 800, 36, mess);
  nearDesk(ctx, cam, t); chip(ctx);
}

// L4: the librarian arrives with a name
function introShot(ctx, lt, t) {
  const I = TOPIC.intro;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e8f1e4', wallBot: '#f5f2e6' }); applyCam(ctx, cam, 1);
  const enter = w('L4', 3), appear = pop(t, enter, .24), openSrc = pop(t, I.openSource), name = pop(t, I.name, .28);
  nameSign(ctx, 540, 420, name);
  if (openSrc > 0) { ctx.save(); ctx.translate(540, 610); const e = backOut(openSrc); ctx.scale(e, e); pill(ctx, I.label, 0, 0, 64); ctx.restore(); }
  if (name > .6) for (let i = 0; i < 5; i++) sparkle(ctx, 120 + i * 210, 300 + (i % 2) * 240, 30 + Math.sin(t * 9 + i) * 14, .9);
  drawStick(ctx, C(WORKER, {
    x: 270, y: FEET, s: 470, flip: 1, bob: Math.sin(t * 3) * .004,
    arms: appear > 0 ? { L: [.5, -.2], R: [.5, -.2] } : { L: [.3, -.1], R: { ik: [.2, -.8], bend: -1 } },
    face: appear > 0 ? { eyes: 'wide', look: [.9, -.2], mouth: 'o', browUp: 1 } : { eyes: 'normal', look: [.3, .3], mouth: 'flat' },
  }));
  if (appear > 0) {
    librarian(ctx, { x: 790, y: FEET, s: 480 * backOut(appear), flip: 1, bob: Math.sin(t * 4) * .004,
      arms: { L: [1.0, -.5], R: [.5, -.2] }, prop: (c, k, h) => { if (k === 'R') bookAt(c, h); },
      face: { eyes: 'happy', mouth: 'grin', look: [-.6, 0] } });
    puff(ctx, 790, 1010, 170, t, '#f3efe6', 3, 1 - pop(t, enter, .5));
  }
  nearDesk(ctx, cam, t);
}

// L5: every source stays where it is; the librarian walks the shelves
function inplaceShot(ctx, lt, t) {
  const P = TOPIC.inplace;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e8f1e4', wallBot: '#f5f2e6' }); applyCam(ctx, cam, 1);
  rrect(ctx, 70, 170, 940, 660, 20); fillStroke(ctx, '#a97e4e', 8);
  const walkStart = P.walkStart, walkEnd = P.end - .05;
  const walk = inv(walkStart, walkEnd, t);
  const px = t < w('L5', 7) ? -300 : kf(t, [[w('L5', 7), -200], [walkStart, 190], [walkEnd, 790], [P.end + .25, 540]]);
  P.cells.forEach(([kind, label, x, y, at], n) => {
    rrect(ctx, x - 215, y - 145, 430, 290, 14); fillStroke(ctx, '#f2e3c8', 6);
    const scanHit = Math.abs(px - x) < 160 && walk > 0 && walk < 1;
    if (scanHit) { rrect(ctx, x - 215, y - 145, 430, 290, 14); fillStroke(ctx, 'rgba(255,225,77,.75)', 10, '#f2b52a'); }
    const k = pop(t, at, .24);
    appTile(ctx, x - 80, y, 170, kind, k);
    if (k > .4) kr(ctx, label, x + 105, y, P.labelSize, '#222');
    // stay-put pin
    const pin = pop(t, w('L5', 7) + n * .08, .2);
    if (pin > 0) { const yy = y - 90 - (1 - easeOut(pin)) * 80; circle(ctx, x - 150, yy, 22); fillStroke(ctx, '#e0392f', 5); }
  });
  // "not moved": a crossed-out arrow out of the shelves
  const noMove = pop(t, P.noMove, .2), noEnd = pop(t, P.noEnd, .2);
  if (noMove > 0 && noEnd < 1) {
    ctx.save(); ctx.globalAlpha = 1 - noEnd; ctx.translate(540, 500); const e = backOut(noMove); ctx.scale(e, e);
    circle(ctx, 0, 0, 200); fillStroke(ctx, 'rgba(255,255,255,.92)', 8);
    line(ctx, -105, 0, 95, 0, 32, '#26324a');
    path(ctx, [[60, -62], [140, 0], [60, 62]]); fillStroke(ctx, '#26324a', 0);
    crossMark(ctx, 0, 0, 120, 1);
    ctx.restore();
  }
  const stop = t > walkEnd + .2;
  if (px > -200) {
    librarian(ctx, { x: px, y: FEET, s: 430, flip: 1, bob: stop ? Math.sin(t * 3) * .004 : Math.abs(Math.sin(t * 9)) * .012,
      legs: stop ? undefined : walkLegs(t),
      arms: stop ? { L: [1.0, -.5], R: [.5, -.2] } : { L: [.3, -.2], R: [1.3, -.25] },
      prop: (c, k, h) => { if (stop) { if (k === 'R') bookAt(c, h); } else if (k === 'R') magnifierAt(c, h); },
      face: stop ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [.8, -.8], mouth: 'smile' } });
  }
  nearDesk(ctx, cam, t);
}

// L6: ordinary search throws lines at you; the checking is yours
function versusShot(ctx, lt, t) {
  const V = TOPIC.versus;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#ece6f2', wallBot: '#f4f0e8' }); applyCam(ctx, cam, 1);
  const bar = pop(t, w('L6', 0));
  if (bar > 0) {
    const e = backOut(bar); ctx.save(); ctx.translate(540, 310); ctx.scale(e, e);
    rrect(ctx, -440, -62, 880, 124, 62); fillStroke(ctx, '#ffffff', 7);
    circle(ctx, -360, -8, 26); fillStroke(ctx, null, 9); line(ctx, -340, 12, -316, 36, 11);
    krL(ctx, V.search, -290, 0, 64, '#26324a');
    ctx.restore();
  }
  const { thrown, compare, mine } = V;
  V.results.forEach(([s, at], i) => {
    const k = pop(t, at, .2); if (k <= 0) return;
    const fly = easeIn(pop(t, thrown + i * .07, .35));
    const y = lerp(450 + i * 118, 1000 + i * 20, fly), x = lerp(540, 270 + i * 260, fly), rot = lerp(0, (i - 1) * .35 + .12, fly), a = 1 - pop(t, compare - .1, .2);
    if (a <= 0) return;
    ctx.save(); ctx.globalAlpha = a; ctx.translate(x, y); ctx.rotate(rot); const e = backOut(k) * lerp(1, .7, fly); ctx.scale(e, e);
    rrect(ctx, -390, -50, 780, 100, 16); fillStroke(ctx, '#fff', 6);
    kr(ctx, s, 0, 2, 54, '#26324a', INK, 0, 700);
    ctx.restore();
  });
  const cmp = pop(t, compare, .22), tired = pop(t, mine, .2);
  if (cmp > 0) {
    for (const [x, rot, title] of [[230, -.07, V.titles[0]], [850, .07, V.titles[1]]]) {
      const e = backOut(cmp); ctx.save(); ctx.translate(x, 735); ctx.scale(e, e);
      sheet(ctx, 0, 0, 350, 470, rot); kr(ctx, title, 0, -160, V.titleSize, '#222'); textBars(ctx, -130, -70, 260, 6, 46); ctx.restore(); ctx.restore();
    }
  }
  const look = cmp > 0 ? [Math.sin(t * 4.2) > 0 ? .9 : -.9, -.3] : [0, -.9];
  drawStick(ctx, C(WORKER, {
    x: 540, y: FEET, s: 500, bob: Math.sin(t * 4) * .005, t,
    arms: cmp > 0 ? { L: [1.35, -.3], R: [1.35, -.3] } : { L: [.3, -.1], R: [.3, -.1] },
    face: tired > 0 ? { eyes: 'half', look: [0, .3], mouth: 'frown' } : { eyes: cmp > 0 ? 'normal' : 'wide', look, mouth: cmp > 0 ? 'flat' : 'o', browUp: 1 },
  }));
  if (tired > 0) { sweat(ctx, 680, 790, 40, tired); sweat(ctx, 400, 810, 30, tired); }
  nearDesk(ctx, cam, t); chip(ctx);
}

// L7: opens the original, checks it, returns numbered items
function verifyShot(ctx, lt, t) {
  const V = TOPIC.verify;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e8f1e4', wallBot: '#f5f2e6' }); applyCam(ctx, cam, 1);
  const open = pop(t, V.open, .25), checked = pop(t, w('L7', 5), .2), toList = pop(t, w('L7', 6), .3);
  if (open > 0 && toList < 1) {
    const e = backOut(open); ctx.save(); ctx.globalAlpha = 1 - toList; ctx.translate(620, 560 - toList * 120); ctx.scale(e, e);
    sheet(ctx, 0, 0, 660, 760, .015);
    kr(ctx, V.original, 0, -295, 74, '#222'); textBars(ctx, -270, -190, 540, 10, 56);
    const scan = lerp(-190, 300, inv(w('L7', 3), w('L7', 5), t));
    rrect(ctx, -290, scan - 26, 580, 52, 10); ctx.fillStyle = 'rgba(255,225,77,.55)'; ctx.fill();
    checkMark(ctx, 240, 280, 88, checked);
    ctx.restore(); ctx.restore();
  }
  if (toList > 0) {
    const e = backOut(toList); ctx.save(); ctx.translate(620, 560); ctx.scale(e, e);
    sheet(ctx, 0, 0, 720, 720, 0, '#fffdf7');
    kr(ctx, V.answer, 0, -280, 70, '#222');
    V.items.forEach((wi, i) => {
      const k = pop(t, w('L7', wi), .2), y = -150 + i * 170; if (k <= 0) return;
      ctx.save(); ctx.globalAlpha = k; ctx.translate((1 - easeOut(k)) * 80, 0);
      circle(ctx, -280, y, 58); fillStroke(ctx, '#2f63c9', 6); kr(ctx, String(i + 1), -280, y + 4, 72, '#fff');
      textBars(ctx, -190, y - 26, 500, 2, 54, 'rgba(40,40,60,.45)');
      ctx.restore();
    });
    ctx.restore(); ctx.restore();
  }
  const reading = open > 0 && toList <= 0;
  librarian(ctx, { x: 170, y: FEET, s: 460, flip: 1, bob: Math.sin(t * 4) * .004,
    arms: reading ? { L: [.5, -.2], R: [1.5, -.05] } : toList > 0 ? { L: [.5, -.2], R: [2.2, .1] } : { L: [.3, -.1], R: [.3, -.1] },
    prop: (c, k, h) => { if (reading && k === 'R') magnifierAt(c, h); },
    face: toList > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [.9, -.4], mouth: 'smile' } });
  nearDesk(ctx, cam, t); chip(ctx);
}

// L8 and L9 share the answer card
function answerRow(ctx, i, y, chipK, lit) {
  const [a, b, src] = TOPIC.rows[i];
  if (lit > 0) { rrect(ctx, -440, y - 74, 880, 148, 20); ctx.fillStyle = `rgba(255,225,77,${.6 * lit})`; ctx.fill(); }
  circle(ctx, -380, y, 42); fillStroke(ctx, '#2f63c9', 5); kr(ctx, String(i + 1), -380, y + 3, 52, '#fff');
  krL(ctx, a, -318, y - 30, 42, '#666', 700); krL(ctx, b, -318, y + 28, 58, '#222', 800);
  if (chipK > 0) { const e = backOut(chipK); ctx.save(); ctx.translate(250, y); ctx.scale(e, e); pill(ctx, TOPIC.sourcePrefix + src, 0, 0, 42, '#fff7c2', '#3a3322', 24); ctx.restore(); }
}
function sourceShot(ctx, lt, t) {
  const S = TOPIC.source;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e8f1e4', wallBot: '#f5f2e6' }); applyCam(ctx, cam, 1);
  const trace = pop(t, S.trace, .25), found = pop(t, S.found, .2);
  ctx.save(); ctx.translate(540, 500);
  sheet(ctx, 0, 0, 960, 590, 0);
  TOPIC.rows.forEach((_, i) => answerRow(ctx, i, -175 + i * 175, pop(t, S.rows + i * .14, .2), i === 0 ? trace : 0));
  ctx.restore(); ctx.restore();
  if (trace > 0) {
    const k = easeOut(trace), y1 = lerp(325, 815, k);
    ctx.save(); ctx.setLineDash([26, 18]); ctx.beginPath(); ctx.moveTo(925, 325); ctx.lineTo(985, 325); ctx.lineTo(985, y1);
    ctx.lineWidth = 12; ctx.strokeStyle = '#e0392f'; ctx.lineCap = 'round'; ctx.stroke(); ctx.restore();
  }
  if (found > 0 || trace >= 1) {
    const k = pop(t, S.original, .25), e = backOut(k);
    ctx.save(); ctx.translate(740, 985); ctx.scale(e, e);
    sheet(ctx, 0, 0, 500, 330, .02, '#f4f8ff');
    appTile(ctx, -160, -95, 96, 'mail', 1); krL(ctx, S.email[0], -96, -95, S.email[1]);
    kr(ctx, S.due[0], 0, 40, S.due[1], '#2f63c9');
    ctx.restore(); ctx.restore();
    if (found > 0) sparkle(ctx, 1000, 830, 46 + Math.sin(t * 9) * 12, found);
  }
  drawStick(ctx, C(WORKER, {
    x: 245, y: FEET, s: 450, bob: Math.sin(t * 5) * .005,
    arms: trace > 0 ? { L: [.5, -.2], R: [1.75, -.05] } : { L: [.5, -.2], R: [.5, -.2] },
    face: found > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [.9, -.8], mouth: 'smile', browUp: 1 },
  }));
  nearDesk(ctx, cam, t); chip(ctx);
}

// L9: not always right, so open the original once more
function caveatShot(ctx, lt, t) {
  const V = TOPIC.caveat;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false }); applyCam(ctx, cam, 1);
  const warn = pop(t, w('L9', 1), .22), go = pop(t, w('L9', 5), .25), orig = pop(t, V.orig, .25), ok = pop(t, V.ok, .22);
  ctx.save(); ctx.translate(540, 340);
  sheet(ctx, 0, 0, 960, 260, 0);
  answerRow(ctx, 0, 0, 1, go);
  ctx.restore(); ctx.restore();
  if (warn > 0 && ok <= 0) {
    const e = backOut(warn); ctx.save(); ctx.translate(960, 215); ctx.scale(e, e);
    path(ctx, [[0, -86], [90, 66], [-90, 66]]); fillStroke(ctx, '#ffd23a', 9); kr(ctx, '?', 0, 18, 104, '#221c22');
    ctx.restore();
  }
  if (orig > 0) {
    const e = backOut(orig); ctx.save(); ctx.translate(720, 790); ctx.scale(e, e);
    sheet(ctx, 0, 0, 570, 500, -.015);
    kr(ctx, V.label, 0, -175, 76, '#222'); textBars(ctx, -220, -85, 440, 6, 52);
    checkMark(ctx, 195, 170, 92, ok);
    ctx.restore(); ctx.restore();
  }
  chip(ctx);
  const hand = go > 0;
  drawStick(ctx, C(WORKER, {
    x: 220, y: FEET, s: 480, bob: Math.sin(t * 3.5) * .004,
    arms: hand ? { L: [.5, -.2], R: [1.65, -.15] } : { L: { ik: [-.16, -.82], bend: -1 }, R: [.3, -.1] },
    prop: (c, k, h) => { if (hand && k === 'R') magnifierAt(c, h); },
    face: ok > 0 ? { eyes: 'happy', mouth: 'grin' } : warn > 0 ? { eyes: 'normal', look: [.8, -.9], mouth: 'flat', browOne: 1, browUp: 1 } : { eyes: 'normal', look: [.5, -.8], mouth: 'smile' },
  }));
  nearDesk(ctx, cam, t);
}

// L10: coding agents can plug in Lite: no AI model, search only
function liteShot(ctx, lt, t) {
  const L = TOPIC.lite;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e6ebf5', wallBot: '#f3f0e6' }); applyCam(ctx, cam, 1);
  const surface = drawDesk(ctx, 640, FEET, 800, 300);
  const tab1 = pop(t, L.tab1, .2), tab2 = pop(t, L.tab2, .2), lite = pop(t, L.lite, .25), plug = pop(t, L.plug, .4), done = pop(t, L.done, .2);
  const typing = t >= w('L10', 0) && t < L.typed;
  // Lite block with the cable to the laptop
  if (plug > 0) {
    const k = easeOut(plug);
    ctx.beginPath(); ctx.moveTo(200, 340); ctx.bezierCurveTo(180, 620, 330, 640, lerp(200, 400, k), lerp(340, 740, k));
    ctx.lineWidth = 16; ctx.strokeStyle = INK; ctx.lineCap = 'round'; ctx.stroke();
  }
  drawLaptop(ctx, 660, surface + 4, 1.95, (c) => {
    c.fillStyle = '#1b2230'; c.fillRect(-144, -214, 288, 200);
    liteScreen(c, t, tab1, tab2, done);
  });
  const noAi = pop(t, L.noAi, .22), xed = pop(t, L.xed, .2);
  if (noAi > 0) {
    const e = backOut(noAi); ctx.save(); ctx.translate(800, 240); ctx.scale(e, e);
    rrect(ctx, -180, -80, 360, 160, 26); fillStroke(ctx, '#ffffff', 7); kr(ctx, L.model, 0, 4, 66, '#26324a');
    if (xed > 0) line(ctx, -150, 4, -150 + 300 * clamp(xed), 4, 10, '#d8312b');
    crossMark(ctx, 170, -70, 42, xed);
    ctx.restore();
  }
  if (lite > 0) {
    const e = backOut(lite); ctx.save(); ctx.translate(230, 240); ctx.scale(e, e);
    rrect(ctx, -165, -92, 330, 184, 30); fillStroke(ctx, '#3fa35b', 8);
    circle(ctx, -85, -6, 36); fillStroke(ctx, 'rgba(255,255,255,.3)', 12); line(ctx, -60, 20, -24, 56, 14);
    kr(ctx, 'Lite', 62, 4, 84, '#fff');
    ctx.restore();
  }
  if (done > 0) { burst(ctx, 400, 740, 66 * backOut(done), 10, '#ffd23a', 3); }
  drawStick(ctx, C(WORKER, {
    x: 150, y: FEET, s: 430, bob: Math.sin(t * 4) * .004,
    arms: { L: [.3, -.1], R: done > 0 ? [2.6, .1] : { ik: [.32, -.42 + (typing ? Math.sin(t * 16) * .03 : 0)], bend: 1 } },
    face: done > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [.9, -.5], mouth: 'smile' },
  }));
  nearDesk(ctx, cam, t);
}

// L11: remember the name
function closeShot(ctx, lt, t) {
  const at = TOPIC.close;
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e8f1e4', wallBot: '#f5f2e6' }); applyCam(ctx, cam, 1);
  const name = pop(t, at, .25);
  const fall = 1 - pop(t, at, .3);
  if (fall > 0) PAPERS.slice(0, 7).forEach((p, i) => {
    const k = pop(t, NARR.scenes.close[0] + i * .1, .2); if (k <= 0) return;
    ctx.save(); ctx.globalAlpha = fall; sheet(ctx, p.x, p.y * .8, 230, 300, p.rot + Math.sin(t * 3 + i) * .05); textBars(ctx, -80, -100, 160, 5, 44); ctx.restore(); ctx.restore();
  });
  nameSign(ctx, 540, 420, name);
  if (name > .6) for (let i = 0; i < 4; i++) sparkle(ctx, 140 + i * 270, 290 + (i % 2) * 270, 28 + Math.sin(t * 8 + i) * 12, .9);
  drawStick(ctx, C(WORKER, {
    x: 280, y: FEET, s: 480, bob: Math.sin(t * 3.5) * .004, t,
    arms: name > 0 ? { L: [.5, -.2], R: { ik: [.2, -.84], bend: -1 } } : { L: [.8, -.4], R: [.8, -.4] },
    face: name > 0 ? { eyes: 'smug', look: [.8, -.5], mouth: 'smirk', browOne: 1, browUp: 1 } : { eyes: 'normal', look: [-.3, .2], mouth: 'frown' },
  }));
  if (name > 0) {
    librarian(ctx, { x: 790, y: FEET, s: 480, flip: 1, bob: Math.sin(t * 4) * .004,
      arms: { L: [.8, -.3], R: [2.5 + Math.sin(t * 8) * .25, .1] },
      face: { eyes: 'happy', mouth: 'grin' } });
  }
  nearDesk(ctx, cam, t);
}

// End card: no captions here. Name, repository and both characters.
function endShot(ctx, lt, t) {
  const cam = camAt(t, lt); officeBG(ctx, t, cam, { window: false, wallTop: '#e8f1e4', wallBot: '#f5f2e6' }); applyCam(ctx, cam, 1);
  nameSign(ctx, 540, 420, 1);
  pill(ctx, 'Marker-Inc-Korea/AutoRAG', 540, 590, 50, '#ffffff', '#26324a');
  for (let i = 0; i < 4; i++) sparkle(ctx, 140 + i * 270, 290 + (i % 2) * 400, 28 + Math.sin(t * 8 + i) * 12, .9);
  drawStick(ctx, C(WORKER, { x: 280, y: FEET, s: 480, bob: Math.abs(Math.sin(t * 6)) * .01, arms: { L: [2.5, .3], R: [2.5, .3] }, face: { eyes: 'happy', mouth: 'grin' } }));
  librarian(ctx, { x: 790, y: FEET, s: 480, flip: 1, bob: Math.abs(Math.sin(t * 6 + 1)) * .01, arms: { L: [.8, -.3], R: [2.5 + Math.sin(t * 8) * .25, .1] }, face: { eyes: 'happy', mouth: 'grin' } });
  nearDesk(ctx, cam, t);
}
