// ---------- one shot per script line, timed from window.NARR (motion/build_timing.py) ----------
// Everything important stays above the caption band (y 1230~1490).
const SHOTS = [];
const TOPIC = {
  docs: [['hwp', '강의계획서'], ['pdf', '강의자료']],
  hook: { clutch: w('L1', 3), question: w('L1', 4), phone: w('L1', 1) },
  scatter: { a0: w('L2', 1), a1: w('L2', 3), b0: w('L2', 7), b1: w('L2', 11), shrug: w('L2', 14) },
  files: { pile: w('L3', 5), dawn: w('L3', 9), second: w('L3', 4), hours: [26.75, 26.82], late: '새벽 2:45' },
  intro: { enter: w('L4', 2), openSource: w('L4', 4), name: w('L4', 5), label: '오픈소스', clock: 26.8 },
  sources: {
    visit: [w('L5', 3), w('L5', 4), w('L5', 5)], arrive: w('L5', 2), all: w('L5', 6), back: w('L5', 9), titleAt: w('L5', 11),
    labels: ['내 컴퓨터', '카톡', '메일'], labelSize: 52, title: '개인 사서', sparkleY: [610, 700],
  },
  inplace: {
    no: w('L6', 4), noCloud: w('L6', 5), fly: [w('L6', 1), w('L6', 2), w('L6', 2) + .15], pin: w('L6', 6),
    visits: [w('L6', 8) + .25, w('L6', 8), w('L6', 6)], done: w('L6', 9), tag: '있는 자리 그대로',
  },
  verify: {
    first: w('L7', 0), second: w('L7', 2), open: w('L7', 4), scan: w('L7', 5), check: w('L7', 6), merge: w('L7', 7),
    answer: '정리한 답', steps: [w('L7', 8), w('L7', 8) + .15, w('L7', 9)],
  },
  cite: { row1: w('L8', 1), row2: w('L8', 2), row3: w('L8', 8), lit1: w('L8', 5), ring: w('L8', 10), yes: w('L8', 11) },
  close: { box: w('L9', 6), type: w('L9', 7), send: w('L9', 8), reply: w('L9', 12), buttonX: 835, buttonW: 250 },
};

// L2: exam range in the class chat, room change by school mail
function chatCard(ctx, x, y, k, rot) {
  if (k <= 0) return; const e = backOut(clamp(k));
  ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
  sheet(ctx, 0, 0, 470, 400, rot, '#bcd3e8');
  appTile(ctx, -150, -125, 104, 'kakao', 1); krL(ctx, '과 단톡방', -82, -125, 50);
  rrect(ctx, -200, -48, 260, 82, 30); fillStroke(ctx, '#ffffff', 5); kr(ctx, '시험 범위?', -70, -6, 44, '#26324a');
  rrect(ctx, -30, 58, 230, 92, 30); fillStroke(ctx, '#fee500', 5); kr(ctx, '3~7장!', 85, 104, 56, '#3b1f1e');
  ctx.restore(); ctx.restore();
}
function mailCard(ctx, x, y, k, rot) {
  if (k <= 0) return; const e = backOut(clamp(k));
  ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
  sheet(ctx, 0, 0, 470, 400, rot, '#f4f8ff');
  appTile(ctx, -150, -125, 104, 'gmail', 1); krL(ctx, '학교 메일', -82, -125, 50);
  rrect(ctx, -200, -50, 400, 210, 18); fillStroke(ctx, '#ffffff', 5);
  kr(ctx, '시험 장소 변경', 0, 6, 50, '#c62f26');
  kr(ctx, '공학관 301호', 0, 92, 46, '#26324a', INK, 0, 700);
  ctx.restore(); ctx.restore();
}
const CITE = [['시험 범위', 'kakao', '과 단톡방', ''], ['장소 변경', 'gmail', '학교 메일', ''], ['출제 범위', 'pdf', '강의자료.pdf', 'p.12']];
function citeTitle(ctx) { kr(ctx, '답', -405, -250, 54, '#222'); krL(ctx, '출처까지 함께', -330, -250, 44, '#666', 700); }
function followLabel(ctx, following) {
  if (following > .5) { kr(ctx, '팔로잉', 18, 2, 48, '#26324a'); checkMark(ctx, -78, 0, 24, (following - .5) * 2); }
  else kr(ctx, '팔로우', 0, 2, 50, '#ffffff');
}
function commentHint(ctx) { kr(ctx, '댓글 달기...', 260, 582, 42, '#a0a4ae', INK, 0, 700); }

scene('hook', 'whip', hookShot);
scene('scatter', 'cut', scatterShot);
scene('files', 'whip', filesShot);
scene('intro', 'cut', introShot);
scene('sources', 'whip', sourcesShot);
scene('inplace', 'whip', inplaceShot);
scene('verify', 'whip', verifyShot);
scene('cite', 'whip', citeShot);
scene('close', 'cut', closeShot);
scene('end', 'cut', closeShot);
