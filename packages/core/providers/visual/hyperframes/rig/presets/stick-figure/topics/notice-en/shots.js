// ---------- one shot per script line, timed from window.NARR (motion/build_timing.py) ----------
// Everything important stays above the caption band (y 1230~1490).
const SHOTS = [];
const TOPIC = {
  docs: [['word', 'Syllabus'], ['pdf', 'Slides']],
  hook: { clutch: w('L1', 4), question: w('L1', 6), phone: w('L1', 3) },
  scatter: { a0: w('L2', 1), a1: w('L2', 6), b0: w('L2', 10), b1: w('L2', 14), shrug: we('L2', 14) + .1 },
  files: { pile: w('L3', 11), dawn: w('L3', 14), second: w('L3', 7), hours: [24.75, 24.82], late: 'Past midnight' },
  intro: { enter: w('L4', 1), openSource: w('L4', 2), name: w('L4', 8), label: 'Open source', clock: 24.8 },
  sources: {
    visit: [w('L5', 3), w('L5', 5), w('L5', 7)], arrive: w('L5', 3), all: w('L5', 8), back: w('L5', 10), titleAt: w('L5', 12),
    labels: ['My computer', 'Group chat', 'Email'], labelSize: 44, title: 'Personal librarian', sparkleY: [595, 785],
  },
  inplace: {
    no: w('L6', 2), noCloud: w('L6', 4), fly: [w('L6', 0) + .1, w('L6', 1), w('L6', 1) + .15], pin: w('L6', 5),
    visits: [w('L6', 9), w('L6', 7), w('L6', 6)], done: w('L6', 11), tag: 'Right where it lives',
  },
  verify: {
    first: w('L7', 3), second: w('L7', 6), open: w('L7', 7), scan: w('L7', 7), check: w('L7', 8), merge: w('L7', 10),
    answer: 'The answer', steps: [w('L7', 11), w('L7', 11) + .15, w('L7', 14)],
  },
  cite: { row1: w('L8', 2), row2: w('L8', 4), row3: w('L8', 16), lit1: w('L8', 13), ring: w('L8', 17), yes: w('L8', 20) },
  close: { box: w('L9', 7), type: w('L9', 8), send: w('L9', 9), reply: w('L9', 13), buttonX: 830, buttonW: 300 },
};

// L2: exam range in the class chat, room change by school mail
function chatCard(ctx, x, y, k, rot) {
  if (k <= 0) return; const e = backOut(clamp(k));
  ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
  sheet(ctx, 0, 0, 490, 400, rot, '#bcd3e8');
  appTile(ctx, -172, -125, 92, 'kakao', 1); krL(ctx, 'Class group chat', -114, -125, 36);
  rrect(ctx, -205, -48, 300, 82, 30); fillStroke(ctx, '#ffffff', 5); kr(ctx, 'Exam scope?', -55, -6, 40, '#26324a');
  rrect(ctx, -50, 58, 250, 92, 30); fillStroke(ctx, '#fee500', 5); kr(ctx, 'Ch. 3-7!', 75, 104, 48, '#3b1f1e');
  ctx.restore(); ctx.restore();
}
function mailCard(ctx, x, y, k, rot) {
  if (k <= 0) return; const e = backOut(clamp(k));
  ctx.save(); ctx.translate(x, y); ctx.scale(e, e);
  sheet(ctx, 0, 0, 470, 400, rot, '#f4f8ff');
  appTile(ctx, -150, -125, 104, 'gmail', 1); krL(ctx, 'School email', -88, -125, 44);
  rrect(ctx, -200, -50, 400, 210, 18); fillStroke(ctx, '#ffffff', 5);
  kr(ctx, 'Exam room change', 0, 6, 42, '#c62f26');
  kr(ctx, 'Room 301', 0, 92, 46, '#26324a', INK, 0, 700);
  ctx.restore(); ctx.restore();
}
const CITE = [['Exam scope', 'kakao', 'Class group chat', ''], ['Room change', 'gmail', 'School email', ''], ['Exam topics', 'pdf', 'slides.pdf', 'p.12']];
function citeTitle(ctx) { krL(ctx, 'Answer, with sources', -440, -250, 50, '#222'); }
function followLabel(ctx, following) {
  if (following > .5) { kr(ctx, 'Following', 28, 2, 44, '#26324a'); checkMark(ctx, -110, 0, 24, (following - .5) * 2); }
  else kr(ctx, 'Follow', 0, 2, 50, '#ffffff');
}
function commentHint(ctx) { krL(ctx, 'Add a comment...', 160, 582, 42, '#a0a4ae', 700); }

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
