// ---------- one shot per script line, timed from window.NARR (motion/build_timing.py) ----------
// Everything important stays above the caption band (y 1250~1470).
const SHOTS = [];
const TOPIC = {
  chip: ['가상 예시', 180],
  rows: [['납기', '월요일', '메일'], ['단가', '8만 9천원', '단가표'], ['계약 기간', '12개월', '계약서']],
  sourcePrefix: '출처 ',
  hook: {
    beat: w('L1', 5),
    tiles: [['kakao', 180, 410, 0], ['mail', 540, 320, 1], ['folder', 900, 410, 2], ['slack', 250, 680, 3], ['excel', 830, 680, 4]],
  },
  scatter: {
    a: w('L2', 2), b: w('L2', 4), lost: w('L2', 8), deadline: '납기', deadlineSize: 44,
    cards: [{ kind: 'kakao', label: '카톡', fill: '#fee500', ink: '#3b1f1e', day: '금요일' }, { label: '메일', day: '월요일' }],
  },
  files: { a: w('L3', 0), b: w('L3', 2), from: w('L3', 5), done: w('L3', 8), titles: ['계약서', '단가표'] },
  intro: { openSource: w('L4', 5), name: w('L4', 6), label: '오픈소스' },
  inplace: {
    cells: [['folder', '파일', 300, 335, w('L5', 0)], ['kakao', '카톡', 780, 335, w('L5', 1)], ['mail', '메일', 300, 665, w('L5', 2)], ['slack', '슬랙', 780, 665, w('L5', 3)]],
    labelSize: 62, walkStart: w('L5', 10), end: w('L5', 12), noMove: w('L5', 4), noEnd: w('L5', 7),
  },
  versus: {
    search: '보통 검색', results: [['계약서.pdf 12번째 줄', w('L6', 2)], ['메일 0312 3번째 줄', w('L6', 4)], ['단가표.xlsx 8번째 줄', w('L6', 6)]],
    thrown: w('L6', 7), compare: w('L6', 9), mine: w('L6', 13), titles: ['계약서', '메일'], titleSize: 60,
  },
  verify: { open: w('L7', 1), original: '원본 문서', answer: '정리한 답', items: [8, 9, 10] },
  source: { trace: w('L8', 3), found: w('L8', 7), rows: w('L8', 1), original: w('L8', 5), email: ['메일 원문', 54], due: ['납기는 월요일로', 56] },
  caveat: { orig: w('L9', 7), ok: w('L9', 11), label: '원본' },
  lite: {
    tab1: w('L10', 0), tab2: w('L10', 2), lite: w('L10', 13), plug: w('L10', 15), done: w('L10', 17), typed: w('L10', 8),
    noAi: w('L10', 8), xed: w('L10', 10), model: 'AI 모델',
  },
  close: w('L11', 5),
};

function liteScreen(c, t, tab1, tab2, done) {
  const tool = pop(t, w('L10', 4), .22);
  if (tab1 > 0) { c.globalAlpha = tab1; text(c, '클로드 코드', -112, -180, 32, '#fff', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
  if (tab2 > 0) { c.globalAlpha = tab2; text(c, '코덱스', -112, -140, 32, '#fff', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
  if (tool > 0) { c.globalAlpha = tool; rrect(c, -116, -116, 214, 42, 10); c.fillStyle = '#ffe14d'; c.fill(); text(c, 'AI 코딩 도구', -104, -94, 28, '#221c22', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
  if (done > 0) { c.globalAlpha = done; text(c, 'Lite 연결됨', -104, -44, 34, '#7be495', INK, 0, KR, 800, 'left'); c.globalAlpha = 1; }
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
