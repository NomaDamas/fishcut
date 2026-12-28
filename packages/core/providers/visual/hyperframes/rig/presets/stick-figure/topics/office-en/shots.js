// ---------- one shot per script line, timed from window.NARR (motion/build_timing.py) ----------
// Everything important stays above the caption band (y 1250~1470).
const SHOTS = [];
const TOPIC = {
  chip: ['Example', 160],
  rows: [['Deadline', 'Monday', 'Email'], ['Price', '$890', 'Prices'], ['Term', '12 months', 'Contract']],
  sourcePrefix: '',
  hook: {
    beat: w('L1', 6),
    tiles: [['slack', 180, 410, 0], ['mail', 540, 320, 2], ['folder', 900, 410, 3], ['notion', 250, 680, 4], ['excel', 830, 680, 5]],
  },
  scatter: {
    a: w('L2', 0), b: w('L2', 6), lost: w('L2', 9), deadline: 'Deadline', deadlineSize: 42,
    cards: [{ kind: 'slack', label: 'Slack', fill: '#efe6f7', ink: '#3f1d5c', day: 'Friday' }, { label: 'Email', day: 'Monday' }],
  },
  files: { a: w('L3', 1), b: w('L3', 5), from: w('L3', 9), done: w('L3', 12), titles: ['Contract', 'Prices'] },
  intro: { openSource: w('L4', 1), name: w('L4', 10), label: 'Open source' },
  inplace: {
    cells: [['folder', 'Files', 300, 335, w('L5', 2)], ['slack', 'Slack', 780, 335, w('L5', 3)], ['mail', 'Email', 300, 665, w('L5', 4)], ['notion', 'Notion', 780, 665, w('L5', 6)]],
    labelSize: 56, walkStart: w('L5', 11), end: w('L5', 14), noMove: w('L5', 8), noEnd: w('L5', 11),
  },
  versus: {
    search: 'Normal search', results: [['contract.pdf, line 12', w('L6', 2)], ['mail-0312, line 3', w('L6', 3)], ['prices.xlsx, line 8', w('L6', 4)]],
    thrown: w('L6', 5), compare: w('L6', 7), mine: w('L6', 10), titles: ['Contract', 'Email'], titleSize: 56,
  },
  verify: { open: w('L7', 2), original: 'Original', answer: 'Answer', items: [7, 9, 10] },
  source: { trace: w('L8', 9), found: w('L8', 13), rows: w('L8', 2), original: w('L8', 10), email: ['Original email', 46], due: ['Deadline: Monday', 54] },
  caveat: { orig: w('L9', 6), ok: w('L9', 8), label: 'Original' },
  lite: {
    tab1: w('L10', 2), tab2: w('L10', 5), lite: w('L10', 6), plug: w('L10', 7), done: w('L10', 9), typed: w('L10', 6),
    noAi: w('L10', 13), xed: w('L10', 14), model: 'AI model',
  },
  close: w('L11', 7),
};

function liteScreen(c, t, tab1, tab2, done) {
  if (tab1 > 0) { c.globalAlpha = tab1; text(c, 'Claude Code', -112, -180, 32, '#fff', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
  if (tab2 > 0) { c.globalAlpha = tab2; text(c, 'Codex', -112, -140, 32, '#fff', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
  if (done > 0) { c.globalAlpha = done; text(c, 'Lite connected', -104, -60, 34, '#7be495', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
}

scene('hook', 'whip', hookShot);
scene('scatter', 'cut', scatterShot);
scene('files', 'whip', filesShot);
scene('intro', 'cut', introShot);
scene('inplace', 'whip', inplaceShot);
scene('versus', 'whip', versusShot);
scene('verify', 'whip', verifyShot);
scene('source', 'cut', sourceShot);
scene('caveat', 'whip', caveatShot);
scene('lite', 'whip', liteShot);
scene('close', 'cut', closeShot);
scene('end', 'cut', endShot);
