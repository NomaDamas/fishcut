// The scenes the two notice topics (notice-ko, notice-en) share. Each topic's shots.js defines TOPIC: the word times, texts and
// layout numbers these functions read, plus chatCard, mailCard, citeTitle, followLabel and commentHint (the pieces that are drawn
// differently in each language) and CITE (the rows citeRow draws).
const HEAD_HOLD = { L: { ik: [-.16, -.86], bend: -1 }, R: { ik: [.16, -.86], bend: 1 } };

// L1: exam tomorrow, where was the notice?
function hookShot(ctx, lt, t) {
  const H = TOPIC.hook;
  const clutch = pop(t, H.clutch, .22), q = pop(t, H.question, .3);
  const cam = camAt(t, lt, 1 + .08 * easeOut(q), 540, 960 - 50 * easeOut(q));
  roomBG(ctx, t, cam, { window: [80, 250, 250, 290], glowX: 300 });
  applyCam(ctx, cam, 1);
  drawCalendar(ctx, 860, 400, pop(t, -.12, .3), Math.sin(t * 2.6) * .04);
  const top = drawDesk(ctx, 200, FEET - 10, 330, 300);
  drawLaptop(ctx, 200, top + 4, .92, (c) => {
    c.fillStyle = '#ffffff'; c.fillRect(-144, -214, 288, 200);
    textBars(c, -120, -180, 240, 4, 34, 'rgba(40,40,60,.3)');
    const k = pop(t, w('L1', 0), .3);
    if (k > 0) { c.save(); c.translate(70, -90); c.scale(backOut(k), backOut(k)); text(c, '?', 0, 0, 120, '#2f63c9', INK, 0, KR, 800); c.restore(); }
  });
  const st = drawNightstand(ctx, 910, FEET - 14);
  drawPhone(ctx, 910, st - 92, .92, t, pop(t, H.phone, .25));
  const look = t < H.phone ? [-.9, .2] : t < H.clutch ? [.9, .1] : [0, -.2];
  student(ctx, {
    x: 560, y: FEET, s: 500, bob: Math.sin(t * 3) * .004, t,
    headTilt: clutch > 0 ? Math.sin(t * 9) * .07 : (t < H.phone ? -.12 : .12),
    arms: clutch > 0 ? HEAD_HOLD : t < H.phone ? { L: [1.45, -.25], R: [.3, -.1] } : { L: [.3, -.1], R: [1.45, -.25] },
    face: q > 0 ? { eyes: 'spiral', mouth: 'o', browUp: 1 } : clutch > 0 ? { eyes: 'wide', mouth: 'o', browUp: 1 } : { eyes: 'normal', look, mouth: 'flat', browOne: 1, browUp: .6 },
  });
  if (clutch > 0) { sweat(ctx, 700, 770 + Math.sin(t * 6) * 5, 36, clutch); sweat(ctx, 410, 800, 28, clutch); }
  qMarks(ctx, 560, 640, t, q);
  nearDesk(ctx, cam, t);
}

function scatterShot(ctx, lt, t) {
  const S = TOPIC.scatter;
  const cam = camAt(t, lt); roomBG(ctx, t, cam, { bed: 640 }); applyCam(ctx, cam, 1);
  const { a0, a1, b0, b1 } = S, shrug = pop(t, S.shrug, .25);
  const A = [300, 430], B = [790, 510], head = [560, 820];
  const ka = inv(a0, a1, t), kb = inv(b0, b1, t);
  if (t >= a0 && ka < 1) { const p = arc(head, A, easeOut(ka), 260); talkBubble(ctx, p[0], p[1], lerp(.5, 1.1, ka), Math.sin(t * 9) * .2); }
  if (t >= b0 && kb < 1) { const p = arc(head, B, easeOut(kb), 300); envelope(ctx, p[0], p[1], lerp(.5, 1.2, kb), Math.sin(t * 8) * .25); }
  chatCard(ctx, A[0], A[1] + Math.sin(t * 2.2) * 8, pop(t, a1, .28), -.04);
  mailCard(ctx, B[0], B[1] + Math.sin(t * 2.2 + 1.5) * 8, pop(t, b1, .28), .04);
  const look = t < b0 ? [-.9, -.8] : [.9, -.8];
  student(ctx, {
    x: 560, y: FEET, s: 500, bob: Math.sin(t * 4) * .005, t,
    headTilt: shrug > 0 ? Math.sin(t * 6) * .1 : (t < b0 ? -.12 : .12),
    arms: shrug > 0 ? { L: [1.25, 1.35], R: [1.25, 1.35] } : t < b0 ? { L: [1.9, -.3], R: [.3, -.1] } : { L: [.3, -.1], R: [1.9, -.3] },
    face: shrug > 0 ? { eyes: 'normal', look: [0, -.3], mouth: 'frown', browOne: 1, browUp: 1 } : { eyes: 'normal', look, mouth: 'flat', browUp: .5 },
  });
  if (shrug > 0) { const e = backOut(shrug); ctx.save(); ctx.translate(430, 715 + Math.sin(t * 5) * 8); ctx.scale(e, e); kr(ctx, '?', 0, 0, 110, '#fff', INK, 14); ctx.restore(); }
  nearDesk(ctx, cam, t);
}

// L3: HWP syllabus, PDF slides; opening them one by one until it's 2 a.m.
function filesShot(ctx, lt, t) {
  const F = TOPIC.files, [syllabus, slides] = TOPIC.docs;
  const { pile, dawn } = F, until = NARR.scenes.files[1] - .3;
  const late = inv(pile, dawn, t);
  const cam = camAt(t, lt); roomBG(ctx, t, cam, { window: [60, 600, 220, 250], dark: late, glow: .38 - .2 * late }); applyCam(ctx, cam, 1);
  if (late > 0) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = `rgba(10,8,40,${.22 * late})`; ctx.fillRect(0, 0, W, H); ctx.restore(); applyCam(ctx, cam, 1); }
  const a = pop(t, w('L3', 1)), b = pop(t, F.second), gone = pop(t, pile, .35);
  if (gone < 1) {
    ctx.save(); ctx.globalAlpha = 1 - gone;
    docCard(ctx, lerp(285, 190, gone), lerp(430, 1000, easeIn(gone)), 440, 400, syllabus[0], syllabus[1], a * (1 - gone * .6), -.05, 4, 50);
    docCard(ctx, lerp(795, 890, gone), lerp(430, 1000, easeIn(gone)), 440, 400, slides[0], slides[1], b * (1 - gone * .6), .05, 4, 50);
    ctx.restore();
  }
  // clock spins from 11 p.m. to the hour the topic names
  const ck = pop(t, pile, .3);
  if (ck > 0) {
    const e = backOut(ck), hours = kf(t, [[pile, 23.0], [dawn, F.hours[0]], [until + .3, F.hours[1]]]);
    ctx.save(); ctx.translate(540, 330); ctx.scale(e, e); drawClock(ctx, 0, 0, 160, hours); ctx.restore();
    if (t < dawn) for (let i = 0; i < 3; i++) { const a2 = t * 9 + i * 2.1; line(ctx, 540 + Math.cos(a2) * 200, 330 + Math.sin(a2) * 200, 540 + Math.cos(a2 + .4) * 200, 330 + Math.sin(a2 + .4) * 200, 10, 'rgba(255,255,255,.7)'); }
  }
  const dk = pop(t, dawn, .28);
  if (dk > 0) { const e = backOut(dk); ctx.save(); ctx.translate(540, 590); ctx.scale(e, e); pill(ctx, F.late, 0, 0, 62, '#232a5c', '#fff'); ctx.restore(); }
  paperStack(ctx, 180, 1215, 13, t, pile, (until - pile) / 14, 5);
  paperStack(ctx, 900, 1215, 12, t, pile + .08, (until - pile) / 13, 9);
  const mess = pop(t, pile, .5);
  student(ctx, {
    x: 540, y: FEET, s: 470, bob: Math.sin(t * 4) * .005, t,
    headTilt: dk > 0 ? .18 + Math.sin(t * 2) * .04 : mess * Math.sin(t * 5) * .07,
    arms: dk > 0 ? { L: [.15, -.05], R: [.15, -.05] } : mess > 0 ? { L: [1.2 + Math.sin(t * 12) * .25, -.6], R: [1.2 - Math.sin(t * 12) * .25, -.6] } : t < F.second ? { L: [1.9, -.3], R: [.3, -.1] } : { L: [.3, -.1], R: [1.9, -.3] },
    face: dk > 0 ? { eyes: 'half', look: [0, .4], mouth: 'o' } : mess > .2 ? { eyes: 'wide', mouth: 'frown', browUp: 1 } : { eyes: 'normal', look: t < F.second ? [-.9, -.8] : [.9, -.8], mouth: 'flat' },
  });
  sweat(ctx, 680, 830, 34, mess * (1 - dk));
  nearDesk(ctx, cam, t);
}

// L4: the librarian arrives with a name
function introShot(ctx, lt, t) {
  const I = TOPIC.intro;
  const cam = camAt(t, lt); roomBG(ctx, t, cam, { clock: I.clock + lt / 60, clockY: 170 }); applyCam(ctx, cam, 1);
  const enter = I.enter, appear = pop(t, enter, .24), openSrc = pop(t, I.openSource), name = pop(t, I.name, .28);
  nameSign(ctx, 540, 420, name);
  if (openSrc > 0) { ctx.save(); ctx.translate(540, 610); const e = backOut(openSrc); ctx.scale(e, e); pill(ctx, I.label, 0, 0, 64); ctx.restore(); }
  if (name > .6) for (let i = 0; i < 5; i++) sparkle(ctx, 120 + i * 210, 300 + (i % 2) * 240, 30 + Math.sin(t * 9 + i) * 14, .9);
  student(ctx, {
    x: 270, y: FEET, s: 470, flip: 1, bob: Math.sin(t * 3) * .004, t,
    arms: appear > 0 ? { L: [.5, -.2], R: [.5, -.2] } : { L: [.3, -.1], R: { ik: [.2, -.8], bend: -1 } },
    headTilt: appear > 0 ? 0 : .15,
    face: appear > 0 ? { eyes: 'wide', look: [.9, -.2], mouth: 'o', browUp: 1 } : { eyes: 'half', look: [0, .4], mouth: 'flat' },
  });
  if (appear > 0) {
    librarian(ctx, { x: 790, y: FEET, s: 480 * backOut(appear), flip: 1, bob: Math.sin(t * 4) * .004,
      arms: { L: [1.0, -.5], R: name > 0 ? [2.5 + Math.sin(t * 8) * .2, .1] : [.5, -.2] }, prop: (c, k, h) => { if (k === 'L') bookAt(c, h); },
      face: { eyes: 'happy', mouth: 'grin', look: [-.6, 0] } });
    puff(ctx, 790, 1010, 170, t, '#f3efe6', 3, 1 - pop(t, enter, .5));
  }
  nearDesk(ctx, cam, t);
}

// L5: files on my computer, KakaoTalk, mail: one librarian visits them all
function sourcesShot(ctx, lt, t) {
  const S = TOPIC.sources, STATIONS = [[200, 'laptop'], [540, 'kakao'], [880, 'gmail']];
  const cam = camAt(t, lt); roomBG(ctx, t, cam, {}); applyCam(ctx, cam, 1);
  const { visit, all, back } = S, title = S.titleAt;
  const shown = [w('L5', 1), visit[1] - .12, visit[2] - .12];
  const px = kf(t, [[w('L5', 0), -160], [S.arrive, 200], [visit[0] + .12, 200], [visit[1], 540], [visit[1] + .12, 540], [visit[2], 880], [all, 880], [back, 540]]);
  const walking = (t > w('L5', 0) && t < S.arrive) || (t > visit[0] + .12 && t < visit[2]) || (t > all && t < back);
  STATIONS.forEach(([x, kind], i) => {
    const near = clamp(1 - Math.abs(px - x) / 160) * (t < all ? 1 : 0);
    const k = pop(t, shown[i], .26);
    const lit = Math.max(near, pop(t, all, .2) * (1 - pop(t, title, .3)) * .8);
    station(ctx, x, 380 + Math.sin(t * 2.4 + i) * 6, kind, k, lit);
  });
  // "all at once": beams from every source to the librarian's book
  const beam = pop(t, all, .25) * (1 - pop(t, title, .3));
  if (beam > 0) STATIONS.forEach(([x], i) => {
    ctx.save(); ctx.globalAlpha = beam; ctx.setLineDash([22, 16]); ctx.lineDashOffset = -t * 120;
    ctx.beginPath(); ctx.moveTo(x, 480); ctx.lineTo(lerp(x, px + 60, .92), 900); ctx.lineWidth = 10; ctx.strokeStyle = '#ffe14d'; ctx.lineCap = 'round'; ctx.stroke(); ctx.restore();
    const p = ((t - all) * 1.4 + i * .33) % 1;
    if (t > all) { ctx.save(); ctx.globalAlpha = beam; sheet(ctx, lerp(x, px + 60, p), lerp(480, 900, p), 70, 90, (i - 1) * .2); ctx.restore(); ctx.restore(); }
  });
  // labels go on top of the beams and flying cards
  STATIONS.forEach(([x], i) => { if (pop(t, shown[i], .26) > .4) kr(ctx, S.labels[i], x, 545, S.labelSize, '#fff', INK, 10); });
  const tk = pop(t, title, .28);
  if (tk > 0) {
    const e = backOut(tk); ctx.save(); ctx.translate(540, 690); ctx.scale(e, e); pill(ctx, S.title, 0, 0, 72, '#1f6f46', '#fff', 40); ctx.restore();
    for (let i = 0; i < 4; i++) sparkle(ctx, 250 + i * 190, S.sparkleY[i % 2], 26 + Math.sin(t * 9 + i) * 10, tk);
  }
  if (px > -150) {
    const flip = t > all && t < back ? -1 : 1;
    librarian(ctx, { x: px, y: FEET, s: 430, flip, bob: walking ? Math.abs(Math.sin(t * 9)) * .012 : Math.sin(t * 3) * .004,
      legs: walking ? walkLegs(t) : undefined,
      arms: tk > 0 ? { L: [1.0, -.5], R: [2.5 + Math.sin(t * 8) * .2, .1] } : beam > 0 ? { L: [1.3, -.4], R: [1.3, -.4] } : { L: [.3, -.2], R: [2.4, .15] },
      prop: (c, k, h) => { if (tk > 0 || beam > 0) { if (k === 'L') bookAt(c, h); } else if (k === 'R') magnifierAt(c, h); },
      face: tk > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [.5, -.9], mouth: 'smile' } });
  }
  nearDesk(ctx, cam, t);
}

// L6: no moving, no uploading; search where each source sits
function inplaceShot(ctx, lt, t) {
  const P = TOPIC.inplace, PLACES = [[260, 'laptop'], [540, 'kakao'], [820, 'gmail']];
  const cam = camAt(t, lt); roomBG(ctx, t, cam, {}); applyCam(ctx, cam, 1);
  const no = pop(t, P.no, .22), noCloud = pop(t, P.noCloud, .22), swap = pop(t, P.noCloud + .3, .3);
  // phase A: packing into a moving box and uploading
  if (swap < 1) {
    ctx.save(); ctx.globalAlpha = 1 - swap; ctx.translate(0, swap * 200);
    const jig = no > 0 ? shake(t, 6, 2) : [0, 0];
    movingBox(ctx, 600 + jig[0], 620 + jig[1], 1, -.02);
    [['kakao', [200, 300], P.fly[0]], ['gmail', [980, 300], P.fly[1]], [TOPIC.docs[0][0], [300, 760], P.fly[2]]].forEach(([kind, from, t0], i) => {
      const k = inv(t0 - .25, t0 + .2, t); if (k <= 0) return;
      const p = arc(from, [600, 520], easeIn(k), 160);
      if (k < 1) appTile(ctx, p[0], p[1], lerp(150, 80, k), kind, 1);
      else appTile(ctx, 540 + i * 60, 512 - (i % 2) * 18, 80, kind, 1);
    });
    const up = pop(t, w('L6', 3), .25);
    if (up > 0) {
      const e = backOut(up); ctx.save(); ctx.translate(880, 260); ctx.scale(e, e);
      drawCloud(ctx, 0, 0, 90, 4);
      const ay = -Math.abs(Math.sin(t * 5)) * 16;
      line(ctx, 0, 70 + ay, 0, -20 + ay, 18, '#2f63c9'); path(ctx, [[-36, 0 + ay], [0, -44 + ay], [36, 0 + ay]]); fillStroke(ctx, '#2f63c9', 0);
      ctx.restore();
      ctx.save(); ctx.setLineDash([20, 16]); ctx.lineDashOffset = t * 80; line(ctx, 700, 470, 820, 340, 8, 'rgba(255,255,255,.8)'); ctx.restore();
    }
    crossMark(ctx, 600, 620, 170, no);
    crossMark(ctx, 880, 260, 80, noCloud);
    ctx.restore();
  }
  // phase B: every source stays put; the librarian inspects each in place
  // inspection time per PLACES entry (laptop, kakao, gmail); the librarian walks from the right, so the last entry is the earliest
  const { visits, done } = P;
  if (swap > 0) {
    PLACES.forEach(([x, kind], i) => {
      const k = pop(t, P.noCloud + .3 + i * .1, .25);
      const insp = pop(t, visits[i] - .1, .15) * (1 - pop(t, visits[i] + .45, .2));
      station(ctx, x, 430, kind, k, insp);
      const pin = pop(t, P.pin + i * .08, .2);
      if (pin > 0) { const yy = 300 - (1 - easeOut(pin)) * 80; line(ctx, x - 70, yy, x - 70, yy + 34, 6); circle(ctx, x - 70, yy, 22); fillStroke(ctx, '#e0392f', 5); }
      checkMark(ctx, x + 85, 330, 44, pop(t, done + i * .1, .2));
    });
    const tag = pop(t, done, .3);
    if (tag > 0) { const e = backOut(tag); ctx.save(); ctx.translate(540, 640); ctx.scale(e, e); pill(ctx, P.tag, 0, 0, 56, '#fff7c2'); ctx.restore(); }
  }
  // characters: student packs on the left, librarian walks the sources
  student(ctx, {
    x: 130, y: FEET, s: 440, bob: Math.sin(t * 4) * .005, t,
    arms: no > 0 ? { L: [.5, -.2], R: { ik: [.16, -.84], bend: 1 } } : { L: [1.5 + Math.sin(t * 10) * .15, -.3], R: [1.5 - Math.sin(t * 10) * .15, -.3] },
    face: no > 0 ? { eyes: 'wide', look: [.8, -.6], mouth: 'o', browUp: 1 } : { eyes: 'normal', look: [.9, -.6], mouth: 'smile' },
  });
  const lx = kf(t, [[P.noCloud + .3, 880], [visits[2], 820], [visits[2] + .1, 820], [visits[1], 540], [visits[1] + .1, 540], [visits[0] - .05, 420], [done + .5, 440]]);
  const walking = t > visits[2] + .1 && t < visits[0] - .05;
  librarian(ctx, { x: lx, y: FEET, s: 420, flip: t > visits[2] ? -1 : 1, bob: walking ? Math.abs(Math.sin(t * 9)) * .012 : Math.sin(t * 3) * .004,
    legs: walking ? walkLegs(t) : undefined,
    headTilt: no > 0 && swap < 1 ? Math.sin(t * 10) * .12 : 0,
    arms: t > done + .1 ? { L: [.5, -.2], R: [2.5 + Math.sin(t * 8) * .2, .1] } : swap > 0 ? { L: [.3, -.2], R: [2.4, .15] } : { L: [.5, -.2], R: [1.2, -.2] },
    prop: (c, k, h) => { if (swap > 0 && t <= done + .1 && k === 'R') magnifierAt(c, h); if (t > done + .1 && k === 'R') thumbAt(c, h); },
    face: t > done ? { eyes: 'happy', mouth: 'grin' } : no > 0 && swap < 1 ? { eyes: 'normal', mouth: 'flat', look: [-.8, -.4] } : { eyes: 'normal', look: [.4, -.9], mouth: 'smile' } });
  nearDesk(ctx, cam, t);
}

// L7: opens the HWP and the PDF itself, checks them, then writes the answer
function verifyShot(ctx, lt, t) {
  const V = TOPIC.verify;
  const cam = camAt(t, lt); roomBG(ctx, t, cam, {}); applyCam(ctx, cam, 1);
  const a = pop(t, V.first, .25), b = pop(t, V.second, .25), open = pop(t, V.open, .3);
  const scanK = inv(V.scan, V.check + .2, t), ok = pop(t, V.check, .22), merge = pop(t, V.merge, .35);
  if (merge < 1) {
    ctx.save(); ctx.globalAlpha = 1 - merge;
    [[285, ...TOPIC.docs[0], a, -.03], [795, ...TOPIC.docs[1], b, .03]].forEach(([x, kind, title, k, rot], i) => {
      if (k <= 0) return;
      const cx = lerp(x, 540, easeIn(merge)), cy = 500, sc = backOut(k) * lerp(1, .4, merge) * (1 + .06 * open);
      ctx.save(); ctx.translate(cx, cy); ctx.scale(sc, sc);
      sheet(ctx, 0, 0, 440, 560, rot);
      appTile(ctx, -140, -200, 100, kind, 1); krL(ctx, title, -72, -200, 50);
      ctx.save(); ctx.globalAlpha *= .35 + .65 * open; textBars(ctx, -180, -90, 360, 7, 48); ctx.restore();
      if (open > 0 && scanK > 0 && scanK < 1) { const sy = lerp(-110, 210, scanK); rrect(ctx, -200, sy - 24, 400, 48, 10); ctx.fillStyle = 'rgba(255,225,77,.6)'; ctx.fill(); }
      checkMark(ctx, 150, 200, 70, ok - i * .15);
      ctx.restore(); ctx.restore();
    });
    ctx.restore();
  }
  if (merge > 0) {
    const e = backOut(merge); ctx.save(); ctx.translate(540, 500); ctx.scale(e, e);
    sheet(ctx, 0, 0, 760, 600, 0, '#fffdf7');
    kr(ctx, V.answer, 0, -220, 66, '#222');
    V.steps.forEach((t0, i) => {
      const k = pop(t, t0, .2), y = -90 + i * 140; if (k <= 0) return;
      ctx.save(); ctx.globalAlpha = k; ctx.translate((1 - easeOut(k)) * 80, 0);
      circle(ctx, -290, y, 50); fillStroke(ctx, '#2f63c9', 6); kr(ctx, String(i + 1), -290, y + 4, 62, '#fff');
      textBars(ctx, -210, y - 22, 520, 2, 46, 'rgba(40,40,60,.45)');
      ctx.restore();
    });
    ctx.restore(); ctx.restore();
  }
  const reading = open > 0 && merge <= 0;
  librarian(ctx, { x: 540, y: FEET, s: 420, flip: 1, bob: Math.sin(t * 4) * .004,
    headTilt: reading ? Math.sin(t * 4.2) * .12 : 0,
    arms: merge > 0 ? { L: [.5, -.2], R: [2.5 + Math.sin(t * 8) * .2, .1] } : reading ? { L: [2.2, .2], R: [2.2, .2] } : { L: [.3, -.1], R: [1.3, -.25] },
    prop: (c, k, h) => { if (reading && k === 'R') magnifierAt(c, h); if (merge > 0 && k === 'R') thumbAt(c, h); },
    face: merge > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [Math.sin(t * 4.2) > 0 ? .9 : -.9, -.8], mouth: 'smile' } });
  nearDesk(ctx, cam, t);
}

// L8: every answer carries its source, down to the PDF page
function citeShot(ctx, lt, t) {
  const C8 = TOPIC.cite;
  const cam = camAt(t, lt); roomBG(ctx, t, cam, {}); applyCam(ctx, cam, 1);
  const card = pop(t, w('L8', 0), .3), r1 = pop(t, C8.row1, .25), r2 = pop(t, C8.row2, .25), r3 = pop(t, C8.row3, .25);
  const lit1 = pop(t, C8.lit1, .2) * (1 - pop(t, C8.row3, .2)), lit3 = pop(t, C8.row3, .2), ring = pop(t, C8.ring, .35), yes = pop(t, C8.yes, .2);
  if (card > 0) {
    const e = backOut(card); ctx.save(); ctx.translate(540, 510 + Math.sin(t * 1.8) * 5); ctx.scale(e, e);
    sheet(ctx, 0, 0, 1000, 650, 0);
    citeTitle(ctx);
    line(ctx, -470, -200, 470, -200, 5, 'rgba(40,40,60,.18)');
    citeRow(ctx, 0, -100, r1, lit1);
    citeRow(ctx, 1, 75, r2, 0);
    citeRow(ctx, 2, 245, r3, lit3, ring);
    ctx.restore(); ctx.restore();
  }
  if (yes > 0) for (let i = 0; i < 3; i++) sparkle(ctx, 330 + i * 200, 900 + (i % 2) * 40, 30 + Math.sin(t * 9 + i) * 10, yes);
  const look = t < C8.row3 ? [.9, -.9] : [.9, -.4];
  student(ctx, {
    x: 160, y: FEET, s: 400, bob: Math.sin(t * 5) * .005, t,
    arms: yes > 0 ? { L: [.5, -.2], R: [2.6 + Math.sin(t * 9) * .15, .1] } : { L: [.5, -.2], R: [2.0, -.05] },
    face: yes > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look, mouth: 'smile', browUp: 1 },
  });
  librarian(ctx, { x: 925, y: FEET, s: 400, flip: 1, bob: Math.sin(t * 4 + 1) * .004,
    arms: { L: [1.6 + Math.sin(t * 3) * .1, -.15], R: [.5, -.2] }, prop: (c, k, h) => { if (k === 'R') bookAt(c, h); },
    face: { eyes: 'happy', mouth: 'smile', look: [-.8, -.6] } });
  nearDesk(ctx, cam, t);
}

// L9 + end: call to action. A generic profile card (NomaDamas logo as the avatar, no wordmark),
// follow tap, "AutoRAG" typed into a comment box, then a DM flies to the student's phone.
function closeShot(ctx, lt, t) {
  const E = TOPIC.close;
  const cs = NARR.scenes.close[0];
  const cam = camAt(t, t - cs); roomBG(ctx, t, cam, {}); applyCam(ctx, cam, 1);
  const L = i => w('L9', i);
  const card = pop(t, L(4), .3), tapT = L(5) + .18, tap = pop(t, tapT, .12), following = pop(t, tapT + .07, .2);
  const boxOn = pop(t, E.box, .2), typeK = inv(E.type, E.type + .4, t), sendK = pop(t, E.send, .2);
  const planeK = inv(L(11), E.reply + .15, t), arrive = pop(t, E.reply + .15, .25), thumb = pop(t, E.reply, .2);
  // profile card
  if (card > 0) {
    const e = backOut(card); ctx.save(); ctx.translate(540, 470); ctx.scale(e, e); ctx.translate(-540, -470);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.3)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 12;
    rrect(ctx, 80, 190, 920, 520, 36); fillStroke(ctx, '#fffdf7', 7); ctx.restore();
    avatarLogo(ctx, 225, 330, 95);
    line(ctx, 360, 300, 600, 300, 22, 'rgba(40,40,60,.28)'); line(ctx, 360, 356, 520, 356, 16, 'rgba(40,40,60,.18)');
    // follow button
    const bx = E.buttonX, by = 330, bw = E.buttonW, bh = 96, pr = tap * (1 - following);
    ctx.save(); ctx.translate(bx, by); ctx.scale(1 - pr * .08, 1 - pr * .08);
    rrect(ctx, -bw / 2, -bh / 2, bw, bh, 28); fillStroke(ctx, following > .5 ? '#e8eaf0' : '#2f7bd9', 6);
    followLabel(ctx, following);
    ctx.restore();
    if (tap > 0 && tap < 1) { ctx.save(); ctx.globalAlpha = 1 - tap; circle(ctx, bx, by, 40 + 90 * tap); ctx.lineWidth = 8; ctx.strokeStyle = '#2f7bd9'; ctx.stroke(); ctx.restore(); }
    line(ctx, 120, 450, 960, 450, 5, 'rgba(40,40,60,.15)');
    // comment box
    rrect(ctx, 120, 520, 840, 120, 30); fillStroke(ctx, '#ffffff', 6, boxOn > 0 ? '#2f7bd9' : INK);
    const typed = 'AutoRAG'.slice(0, Math.floor(7 * typeK + 1e-6));
    if (typed.length === 0) commentHint(ctx);
    else {
      krL(ctx, typed, 160, 584, 56, '#222');
      ctx.font = `800 56px ${KR}`;
      if (sendK <= 0 && Math.floor(t * 3) % 2 === 0) line(ctx, 168 + ctx.measureText(typed).width, 552, 168 + ctx.measureText(typed).width, 616, 5, '#2f7bd9');
    }
    if (boxOn > 0 && typed.length === 0 && Math.floor(t * 3) % 2 === 0) line(ctx, 160, 552, 160, 616, 5, '#2f7bd9');
    const sb = backOut(clamp(.6 + sendK * .4));
    ctx.save(); ctx.translate(900, 580); ctx.scale(sb, sb);
    circle(ctx, 0, 0, 44); fillStroke(ctx, sendK > 0 ? '#2f7bd9' : '#c9ccd4', 6);
    line(ctx, -14, 0, 16, 0, 9, '#fff'); path(ctx, [[2, -16], [20, 0], [2, 16]], false); ctx.lineWidth = 9; ctx.strokeStyle = '#fff'; ctx.lineCap = 'round'; ctx.stroke();
    ctx.restore();
    ctx.restore();
  }
  // tap cursor: follow button, then the comment box
  if (t > L(4) + .1 && t < E.send + .3) {
    const p = kf(t, [[L(4) + .1, [760, 1000]], [tapT - .02, [850, 345]], [E.box, [850, 345]], [E.box + .2, [500, 600]], [E.send, [500, 600]], [E.send + .3, [1150, 760]]]);
    cursorArrow(ctx, p[0], p[1], 1, tap * (1 - following));
  }
  // student with phone, librarian on the right
  const phoneHand = { ik: [.22, -.66], bend: -1 };
  student(ctx, {
    x: 200, y: FEET, s: 430, bob: Math.sin(t * 3.5) * .004, t,
    arms: arrive > 0 ? { L: [2.5 + Math.sin(t * 8) * .15, .1], R: phoneHand } : { L: [.4, -.15], R: phoneHand },
    prop: (c, k, h) => { if (k === 'R') phoneAt(c, h); },
    face: arrive > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [.9, -.8], mouth: 'smile', browUp: .6 },
  });
  // DM: paper plane from the send button to the phone, then a message bubble
  if (planeK > 0 && planeK < 1) {
    const p = arc([900, 580], [300, 930], easeInOutQ(planeK), 120);
    paperPlane(ctx, p[0], p[1], 1.1, lerp(.2, 2.6, planeK));
    for (let i = 1; i <= 3; i++) { const q = arc([900, 580], [300, 930], easeInOutQ(Math.max(0, planeK - i * .06)), 120); circle(ctx, q[0], q[1], 9 - i * 2); ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.fill(); }
  }
  if (arrive > 0) {
    const e = backOut(arrive); ctx.save(); ctx.translate(390, 800 + Math.sin(t * 3) * 6); ctx.scale(e, e);
    rrect(ctx, -90, -62, 180, 124, 34); fillStroke(ctx, '#ffffff', 6);
    path(ctx, [[-50, 50], [-80, 92], [-14, 60]]); fillStroke(ctx, '#ffffff', 6); rrect(ctx, -84, -56, 168, 112, 30); ctx.fillStyle = '#fff'; ctx.fill();
    paperPlane(ctx, 0, 0, .9, -.2);
    circle(ctx, 84, -58, 28); fillStroke(ctx, '#e0392f', 5); kr(ctx, '1', 84, -55, 36, '#fff');
    ctx.restore();
    for (let i = 0; i < 4; i++) sparkle(ctx, 300 + i * 160, 820 - (i % 2) * 70, 26 + Math.sin(t * 9 + i) * 9, arrive * .9);
  }
  librarian(ctx, { x: 870, y: FEET, s: 430, flip: 1, bob: Math.sin(t * 3) * .004,
    arms: thumb > 0 ? { L: [.5, -.2], R: [2.0 + Math.sin(t * 5) * .08, -1.1] } : { L: [.5, -.2], R: [.6, -.2] },
    prop: (c, k, h) => { if (thumb > 0 && k === 'R') thumbAt(c, h); else if (k === 'L') bookAt(c, h); },
    face: thumb > 0 ? { eyes: 'happy', mouth: 'grin' } : { eyes: 'normal', look: [-.8, -.7], mouth: 'smile' } });
  nearDesk(ctx, cam, t);
}
function easeInOutQ(k) { return k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; }
