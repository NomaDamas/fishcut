/* A seekable product stage. Every visible value is a function of time and content.js. */
(() => {
  const T = window.THREE;
  const P = window.PRODUCT;
  const W = 1080;
  const H = 1920;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const progress = (t, a, b) => clamp((t - a) / (b - a));
  const ease = (p) => 1 - (1 - clamp(p)) ** 3;
  const smooth = (p) => { const v = clamp(p); return v * v * (3 - 2 * v); };
  const mix = (a, b, p) => a + (b - a) * p;
  const V = (x, y, z) => new T.Vector3(x, y, z);
  let renderer;
  let scene;
  let camera;
  let terminal;
  let screen;
  let docs = [];
  let textureFrames = [];
  let trails = [];
  let light;
  let replayCanvas;
  let replayContext;
  let replayTexture;
  let sourceCanvas;
  let sourceTexture;
  let initialized = false;
  let latestTime = 0;
  const el = {};
  const interaction = () => P.interactive ? { ...P.interactive, ...window.TL?.cues?.interaction } : null;
  const citation = (id) => P.replay?.sources?.find((source) => source.id === id)?.number ?? id;

  function validateInteraction() {
    const I = interaction();
    if (!I) return;
    const R = P.replay;
    const D = R?.document;
    const source = R?.sources?.find((item) => item.id === I.source);
    if (!D || !source || D.source !== I.source || D.file !== source.file || !P.documents?.some((doc) => doc.file === D.file)) {
      throw new Error('Interactive citation, source document and stage file must identify the same file.');
    }
    if (R.fields?.[0]?.evidence?.[0] !== I.source) {
      throw new Error('The product stage click targets the first citation of the first answer field.');
    }
    if (!Array.isArray(D.rows) || !Array.isArray(D.highlights) || !D.highlights.length || D.highlights.some((line) => !D.rows.includes(line))) {
      throw new Error('Every highlighted line must exist verbatim in the source document rows.');
    }
    const times = [P.cuts.answer, I.cursorStart, I.click, I.open, I.highlight, P.cuts.end];
    if (times.some((value) => !Number.isFinite(value)) || times.some((value, i) => i > 0 && value <= times[i - 1])) {
      throw new Error('Resolve finite, increasing interaction cues after the answer and before the end card.');
    }
  }

  function roundedPath(width, height, radius) {
    const s = new T.Shape();
    const x = -width / 2, y = -height / 2;
    s.moveTo(x + radius, y);
    s.lineTo(x + width - radius, y);
    s.quadraticCurveTo(x + width, y, x + width, y + radius);
    s.lineTo(x + width, y + height - radius);
    s.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    s.lineTo(x + radius, y + height);
    s.quadraticCurveTo(x, y + height, x, y + height - radius);
    s.lineTo(x, y + radius);
    s.quadraticCurveTo(x, y, x + radius, y);
    return s;
  }

  function plate(width, height, color, depth = 0.09) {
    const geometry = new T.ExtrudeGeometry(roundedPath(width, height, 0.13), {
      depth, bevelEnabled: true, bevelSegments: 3,
      steps: 1, bevelSize: 0.045, bevelThickness: 0.035,
      curveSegments: 12,
    });
    const material = new T.MeshPhysicalMaterial({
      color, metalness: 0.48, roughness: 0.3, clearcoat: 0.8,
    });
    return new T.Mesh(geometry, material);
  }

  function canvasTexture(width, height, draw) {
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    draw(c.getContext('2d'), width, height);
    const texture = new T.CanvasTexture(c);
    texture.colorSpace = T.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
  }

  function text(ctx, str, x, y, size, color, weight = 400) {
    ctx.font = `${weight} ${size}px Pretendard, sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  }

  function documentTexture(doc) {
    return canvasTexture(640, 820, (ctx) => {
      ctx.fillStyle = '#e9edf1'; ctx.fillRect(0, 0, 640, 820);
      ctx.fillStyle = doc.color; ctx.fillRect(0, 0, 640, 15);
      text(ctx, doc.id, 48, 102, 38, '#667586', 600);
      text(ctx, doc.title, 48, 193, 65, '#152131', 800);
      ctx.fillStyle = '#c8d1d9'; ctx.fillRect(48, 230, 544, 3);
      doc.lines.forEach((line, i) => text(ctx, line, 48, 324 + i * 74, i === 1 ? 35 : 32, '#334458', i === 1 ? 600 : 400));
      ctx.fillStyle = '#d6dee5';
      [0, 1, 2].forEach((i) => ctx.fillRect(48, 640 + i * 26, 465 - i * 63, 7));
      text(ctx, 'DEMO DOCUMENT', 48, 777, 22, '#697c8e', 600);
    });
  }

  function chromeTexture() {
    return canvasTexture(1500, 130, (ctx) => {
      ctx.fillStyle = '#171f2b'; ctx.fillRect(0, 0, 1500, 130);
      ['#ea776c', '#e8ba65', '#6cc4a3'].forEach((color, i) => {
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(48 + i * 41, 65, 11, 0, Math.PI * 2); ctx.fill();
      });
      text(ctx, 'autorag tui', 230, 80, 40, '#c8d6e7', 600);
      text(ctx, 'TUI', 1365, 80, 31, '#74dbdd', 600);
    });
  }

  function emptyScreenTexture() {
    return canvasTexture(1080, 1050, (ctx) => {
      ctx.fillStyle = '#10151e'; ctx.fillRect(0, 0, 1080, 1050);
      text(ctx, P.name, 70, 185, 95, '#8ee9e4', 800);
      text(ctx, 'personal librarian agent', 70, 250, 31, '#9ca9b7');
      text(ctx, '실제 제품 시연 프레임을 연결하세요', 70, 650, 34, '#c3ccd8');
    });
  }

  function makeDocument(doc) {
    const group = new T.Group();
    const back = plate(2.13, 2.77, '#a8b4c2', 0.08);
    const face = new T.Mesh(new T.PlaneGeometry(2.08, 2.68), new T.MeshBasicMaterial({ map: documentTexture(doc), transparent: true }));
    face.position.z = 0.145;
    group.add(back, face);
    group.userData.materials = [back.material, face.material];
    group.userData.id = doc.id;
    group.userData.file = doc.file;
    group.userData.face = face;
    group.userData.baseMap = face.material.map;
    scene.add(group);
    return group;
  }

  function setAlpha(group, alpha) {
    group.visible = alpha > 0.001;
    for (const mat of group.userData.materials || []) {
      mat.transparent = true;
      mat.opacity = alpha;
      mat.depthWrite = alpha > 0.99;
    }
  }

  async function loadImageTexture(src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const texture = new T.Texture(image);
    texture.colorSpace = T.SRGBColorSpace;
    texture.anisotropy = 8;
    texture.needsUpdate = true;
    return texture;
  }

  function buildScene() {
    renderer = new T.WebGLRenderer({ canvas: el.world, antialias: true, alpha: false, preserveDrawingBuffer: true });
    renderer.setSize(W, H, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    scene = new T.Scene();
    scene.background = new T.Color('#080c13');
    scene.fog = new T.Fog('#080c13', 25, 52);
    camera = new T.PerspectiveCamera(34, W / H, 0.1, 120);
    camera.position.set(0, 0, 21);
    scene.add(new T.HemisphereLight('#b8d9ec', '#20313f', 2.15));
    const key = new T.DirectionalLight('#f8fbff', 3.0); key.position.set(-4, 6, 9); scene.add(key);
    light = new T.PointLight('#73e7e7', 70, 24, 1.6); light.position.set(3.7, 2, 5); scene.add(light);
    const warm = new T.PointLight('#ffab63', 35, 20, 1.7); warm.position.set(-5, -2, 4); scene.add(warm);
    const floor = new T.Mesh(new T.PlaneGeometry(120, 100), new T.MeshPhysicalMaterial({ color: '#101820', roughness: 0.34, metalness: 0.7 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -4.85; scene.add(floor);
    const floorLine = new T.Mesh(new T.PlaneGeometry(6.9, 0.015), new T.MeshBasicMaterial({ color: '#26606b', transparent: true, opacity: 0.55 }));
    floorLine.position.set(0, -4.77, 0.2); floorLine.rotation.x = -Math.PI / 2; scene.add(floorLine);

    terminal = new T.Group();
    const rim = plate(6.29, 6.45, '#16414d', 0.2);
    const body = plate(6.17, 6.32, '#131c28', 0.23); body.position.z = 0.045;
    const inset = new T.Mesh(new T.PlaneGeometry(5.94, 5.96), new T.MeshBasicMaterial({ color: '#10151e' })); inset.position.set(0, -0.015, 0.337);
    const chrome = new T.Mesh(new T.PlaneGeometry(5.94, 0.51), new T.MeshBasicMaterial({ map: chromeTexture() })); chrome.position.set(0, 2.88, 0.355);
    screen = new T.Mesh(new T.PlaneGeometry(5.94, 5.48), new T.MeshBasicMaterial({ map: emptyScreenTexture() })); screen.position.set(0, -0.22, 0.36);
    terminal.add(rim, body, inset, chrome, screen);
    terminal.userData.materials = [rim.material, body.material, inset.material, chrome.material, screen.material];
    scene.add(terminal);
    docs = (P.documents || []).map(makeDocument);
    trails = docs.map((_, i) => {
      const curve = new T.CubicBezierCurve3(V(i === 1 ? 3.2 : -3.2, 2 - i * 1.5, 1), V(-2, 2, 3.5), V(1, 0.2, 2), V(0, -0.1, 0.6));
      const line = new T.Line(new T.BufferGeometry().setFromPoints(curve.getPoints(70)), new T.LineBasicMaterial({ color: '#64e2df', transparent: true, opacity: 0 }));
      const bead = new T.Mesh(new T.SphereGeometry(0.055, 12, 12), new T.MeshBasicMaterial({ color: '#bcffff' }));
      scene.add(line, bead);
      return { line, bead, curve };
    });
  }

  function paintHead(t) {
    const C = P.cuts;
    const end = ease(progress(t, C.end, C.end + 0.55));
    const I = interaction();
    const which = I && t >= I.open && P.headlines[3] ? 3 : t < C.ask ? 0 : t < C.answer ? 1 : 2;
    const head = P.headlines[which];
    const start = which === 0 ? 0 : which === 1 ? C.ask : which === 3 ? I.open : C.answer;
    const enter = ease(progress(t, start - 0.1, start + 0.3));
    el.hline1.textContent = head[0]; el.hline2.textContent = head[1];
    el.headline.style.opacity = String((1 - end) * (0.55 + 0.45 * enter));
    el.headline.style.transform = `translateY(${(1 - enter) * 24}px)`;
    el.brand.style.opacity = String(1 - end);
    el.lockup.style.opacity = String(end);
    el.lockup.style.transform = `translateY(${(1 - end) * 30}px) scale(${mix(0.94, 1, end)})`;
    el.lower.style.opacity = String(1 - end);
    el.status.textContent = t < C.ask ? '자료는 흩어져 있어도' : t < C.read ? '평소처럼 질문하고' : t < C.answer ? '파일 속 내용을 확인합니다' : t < C.evidence ? '출처가 있는 답을 받으세요' : '원문으로 이어지는 근거';
    el.demo.textContent = t >= C.ask ? P.demoLabel : '';
  }

  function setFrame(t) {
    if (P.replay) {
      paintReplay(t);
      screen.material.map = replayTexture;
      screen.material.needsUpdate = true;
      return;
    }
    if (!textureFrames.length) return;
    let frame = textureFrames[0];
    for (const candidate of textureFrames) {
      if (candidate.at <= t) frame = candidate;
    }
    if (screen.material.map !== frame.texture) {
      screen.material.map = frame.texture;
      screen.material.needsUpdate = true;
    }
  }

  /* The replay contains recorded facts, not invented search output. The source
     recording and the precise assistant message are kept with the project. */
  function paintCitation(ctx, id, x, y, t) {
    const I = interaction();
    const active = I && id === I.source && t >= I.cursorStart;
    const pressed = active && t >= I.click;
    const hover = active ? smooth(progress(t, I.cursorStart + 0.3, I.click - 0.12)) : 0;
    ctx.fillStyle = pressed ? '#91ede8' : active ? `rgba(86,210,212,${0.12 + hover * 0.18})` : '#1b3542';
    ctx.beginPath(); ctx.roundRect(x, y - 48, 144, 67, 12); ctx.fill();
    ctx.strokeStyle = active ? '#94f1eb' : '#467f8c'; ctx.lineWidth = active ? 3 : 2; ctx.stroke();
    text(ctx, `[${citation(id)}]`, x + 27, y, 46, pressed ? '#102c3a' : '#a3eeea', 600);
  }

  function paintCursor(ctx, t) {
    const I = interaction();
    if (!I || t < I.cursorStart || t > I.open + 0.35) return;
    const p = smooth(progress(t, I.cursorStart, I.click - 0.14));
    const b = (a, c, d, e) => (1 - p) ** 3 * a + 3 * (1 - p) ** 2 * p * c + 3 * (1 - p) * p ** 2 * d + p ** 3 * e;
    const x = b(1100, 970, 350, 128), y = b(855, 660, 470, 515);
    const pulse = t >= I.click ? Math.sin(progress(t, I.click, I.click + 0.18) * Math.PI) : 0;
    const fade = 1 - smooth(progress(t, I.open + 0.1, I.open + 0.35));
    ctx.save(); ctx.globalAlpha = fade * ease(progress(t, I.cursorStart, I.cursorStart + 0.12));
    if (t >= I.click) {
      const ripple = progress(t, I.click, I.click + 0.42);
      ctx.strokeStyle = `rgba(141,245,235,${1 - ripple})`; ctx.lineWidth = 7 * (1 - ripple);
      ctx.beginPath(); ctx.arc(128, 515, 18 + ripple * 92, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.translate(x, y); ctx.scale(1.35 - pulse * 0.13, 1.35 - pulse * 0.13);
    ctx.shadowColor = '#000a'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#0a1825'; ctx.lineWidth = 3.5; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 57); ctx.lineTo(14, 44); ctx.lineTo(24, 67); ctx.lineTo(36, 61); ctx.lineTo(25, 39); ctx.lineTo(45, 38); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function wrappedText(ctx, value, x, y, size, width, lineHeight, color) {
    ctx.font = `400 ${size}px Pretendard, sans-serif`;
    let line = '', row = 0;
    for (const char of value) {
      if (line && ctx.measureText(line + char).width > width) {
        text(ctx, line, x, y + row * lineHeight, size, color); row++; line = char.trimStart();
      } else line += char;
    }
    text(ctx, line, x, y + row * lineHeight, size, color);
    return row + 1;
  }

  function paintSource(t) {
    const D = P.replay.document;
    const I = interaction();
    const ctx = sourceCanvas.getContext('2d');
    ctx.clearRect(0, 0, 960, 1230);
    ctx.fillStyle = '#f1f0e9'; ctx.fillRect(0, 0, 960, 1230);
    ctx.fillStyle = '#ffad66'; ctx.fillRect(0, 0, 960, 18);
    text(ctx, `[${citation(D.source)}]  원문`, 65, 100, 39, '#78502d', 600);
    text(ctx, D.title, 65, 200, 72, '#172737', 800);
    ctx.fillStyle = '#c8cec9'; ctx.fillRect(65, 238, 830, 3);
    let y = 300;
    D.rows.forEach((row) => {
      const selected = D.highlights.indexOf(row);
      const important = selected >= 0;
      if (important) {
        const reveal = ease(progress(t, I.highlight + selected * 0.18, I.highlight + selected * 0.18 + 0.24));
        ctx.fillStyle = '#ffc57a'; ctx.fillRect(53, y - 50, 854 * reveal, 80);
        text(ctx, row, 65, y + 7, 53, '#172737', 800);
        y += 106;
      } else if (row.startsWith('이 문서는')) {
        const count = wrappedText(ctx, row, 65, y, 25, 830, 38, '#657167'); y += count * 38 + 46;
      } else if (row.length > 40) {
        const count = wrappedText(ctx, row, 65, y + 8, 34, 830, 55, '#40524c'); y += count * 55 + 26;
      } else {
        text(ctx, row, 65, y, 39, '#40524c', 600); y += 88;
      }
    });
    ctx.fillStyle = '#d0d5cf'; ctx.fillRect(65, 1030, 830, 2);
    text(ctx, D.file, 65, 1090, 29, '#61746b', 600);
    sourceTexture.needsUpdate = true;
  }

  function paintReplay(t) {
    const ctx = replayContext;
    const R = P.replay;
    const C = P.cuts;
    const w = replayCanvas.width, h = replayCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#121723'; ctx.fillRect(0, 0, w, h);
    if (t < C.answer) {
      ctx.fillStyle = '#c6aceb';
      ctx.font = '32px monospace';
      (R.banner || []).forEach((line, i) => ctx.fillText(line, 50, 88 + i * 43));
      text(ctx, `v${R.version} · personal librarian agent`, 62, 340, 29, '#a3afbf');
      ctx.fillStyle = '#33495f'; ctx.fillRect(52, 470, 1176, 3);
      const n = Math.floor(progress(t, C.ask + 0.6, C.ask + 1.9) * P.question.length);
      text(ctx, '> ' + P.question.slice(0, n), 65, 565, 53, '#eef4fb', 600);
      if (n < P.question.length || t < C.read) {
        ctx.fillStyle = Math.floor(t * 3) % 2 === 0 ? '#95ece6' : '#121723';
        ctx.fillRect(65 + ctx.measureText('> ' + P.question.slice(0, n)).width + 8, 520, 22, 54);
      }
      ctx.fillStyle = '#33495f'; ctx.fillRect(52, 608, 1176, 3);
      if (t >= C.read) {
        text(ctx, 'Searching documents', 64, 730, 43, '#99e9e3', 600);
        const statuses = ['MinSync search', 'Reading source files', 'Verifying the answer'];
        statuses.forEach((status, i) => {
          const on = t >= C.read + i * 0.5;
          text(ctx, (on ? '✓ ' : '  ') + status, 76, 818 + i * 78, 35, on ? '#d1e2e8' : '#617387');
        });
      } else {
        text(ctx, 'Ask in plain language.', 65, 735, 35, '#9facbc');
        text(ctx, 'Answers cite the files they came from.', 65, 792, 30, '#8595aa');
      }
    } else {
      text(ctx, P.name, 62, 94, 54, '#c5acec', 800);
      text(ctx, `v${R.version}`, 965, 92, 31, '#94a5b8');
      text(ctx, '> ' + P.question, 62, 205, 48, '#eef4fb', 600);
      ctx.fillStyle = '#33495f'; ctx.fillRect(52, 252, 1176, 3);
      const answerIn = ease(progress(t, C.answer - 0.08, C.answer + 0.35));
      ctx.globalAlpha = answerIn;
      R.fields.slice(0, 2).forEach((field, i) => {
        const y = 355 + i * 285;
        text(ctx, field.label, 65, y, 43, '#a0b5c7', 600);
        text(ctx, field.value, 65, y + 113, field.value.length > 13 ? 65 : 79, '#f0f7fb', 800);
        field.evidence.forEach((id, j) => paintCitation(ctx, id, 65 + j * 164, y + 180, t));
      });
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#33495f'; ctx.fillRect(52, 912, 1176, 2);
      text(ctx, '확인한 원문', 65, 983, 34, '#a6bbce', 600);
      R.sources.slice(0, 2).forEach((source, i) => {
        text(ctx, `[${citation(source.id)}] ${source.label}`, 65, 1050 + i * 66, 35, '#91dfdf', 600);
      });
      paintCursor(ctx, t);
    }
    replayTexture.needsUpdate = true;
  }

  function renderAt(time) {
    latestTime = time;
    if (!initialized) return;
    const t = clamp(time, 0, P.duration);
    const C = P.cuts;
    const I = interaction();
    const entrance = ease(progress(t, C.ask - 0.32, C.ask + 0.75));
    const close = ease(progress(t, C.end - 0.15, C.end + 0.4));
    const evidence = ease(progress(t, I ? I.open : C.evidence, (I ? I.open : C.evidence) + 0.5));
    paintHead(t);
    camera.position.set(mix(0.8, 0, entrance), mix(0.7, 0, entrance), 21);
    camera.lookAt(0, -0.04, 0);
    light.intensity = 66 + 12 * Math.cos(t * Math.PI);
    terminal.position.set(I ? evidence * 0.42 : 0, mix(-0.38, 0.76, evidence), mix(-5.8, 0, entrance) - close * 7 - (I ? evidence * 1.6 : 0));
    terminal.rotation.set(mix(0.1, 0, entrance) + close * 0.1, mix(-0.32, 0, entrance) + close * 0.25 - (I ? evidence * 0.12 : 0), mix(-0.035, 0, entrance));
    terminal.scale.setScalar(mix(0.75, 1, entrance) * mix(1, 0.75, evidence));
    setAlpha(terminal, entrance * (1 - close) * (I ? 1 - 0.68 * evidence : 1));
    setFrame(t);
    if (sourceTexture) paintSource(t);

    docs.forEach((doc, i) => {
      const positions = [[-1.72, 0.98, 0.9], [1.48, -0.12, 1.0], [-0.72, -1.92, 1.0]];
      const start = positions[i % positions.length];
      // Reset the map on every seek so a backward seek restores the intro card.
      doc.userData.face.material.map = doc.userData.baseMap;
      const gather = ease(progress(t, C.read + i * 0.16, C.answer - 0.23 + i * 0.07));
      const moveAside = smooth(progress(t, C.ask - 0.35, C.ask + 0.5));
      const sideX = i === 1 ? 2.93 : -2.93;
      const sideY = 2.25 - i * 1.6;
      const x = mix(start[0] + Math.sin(t * 0.65 + i) * 0.1, sideX, moveAside);
      const y = mix(start[1] + Math.sin(t * 0.8 + i * 1.3) * 0.09, sideY, moveAside);
      const z = mix(start[2], -0.5, moveAside);
      doc.position.set(mix(x, 0, gather), mix(y, -0.25, gather), mix(z, 0.4, gather));
      doc.rotation.set(mix(-0.09 + i * 0.08, 0, moveAside), mix(i === 1 ? -0.25 : 0.2, sideX > 0 ? -0.16 : 0.16, moveAside), mix(i === 1 ? -0.11 : 0.09, 0.04 * (i - 1), moveAside));
      doc.scale.setScalar(mix(0.88, 0.43, moveAside) * mix(1, 0.25, gather));
      const enter = ease(progress(t, i * 0.13 - 0.12, i * 0.13 + 0.3));
      let alpha = enter * (1 - ease(progress(gather, 0.5, 1))) * (1 - close);
      if (I && sourceTexture && t >= I.open && doc.userData.file === P.replay.document.file) {
        const unfold = ease(progress(t, I.open, I.open + 0.55));
        doc.position.set(mix(-2.38, 0, unfold), mix(-0.36, -0.23, unfold), mix(0.55, 2.25, unfold));
        doc.rotation.set(mix(0.08, 0, unfold), mix(0.85, -0.025, unfold), mix(-0.13, 0.008, unfold));
        doc.scale.setScalar(mix(0.08, 2.13, unfold));
        doc.userData.face.material.map = sourceTexture;
        alpha = ease(progress(t, I.open, I.open + 0.16)) * (1 - close);
      } else if (!I && t >= C.evidence && i < 2) {
        doc.position.set((i === 0 ? -1 : 1) * 1.23, -2.45 + (1 - evidence) * 0.4, 1.6);
        doc.rotation.set(-0.04, i === 0 ? 0.1 : -0.1, i === 0 ? 0.025 : -0.025);
        doc.scale.setScalar(mix(0.55, 0.72, evidence));
        alpha = evidence * (1 - close);
      }
      setAlpha(doc, alpha);
      const trail = trails[i];
      const flow = progress(t, C.read + i * 0.16, C.answer - 0.25 + i * 0.07);
      trail.line.material.opacity = flow > 0 && flow < 1 ? Math.sin(flow * Math.PI) * 0.28 : 0;
      trail.bead.visible = flow > 0 && flow < 1;
      trail.bead.position.copy(trail.curve.getPoint(smooth(flow)));
    });
    renderer.render(scene, camera);
  }

  window.__render = renderAt;
  window.PRODUCT_READY = (async () => {
    validateInteraction();
    await document.fonts.ready;
    for (const [key, id] of Object.entries({ world: 'world', headline: 'headline', hline1: 'hline1', hline2: 'hline2', brand: 'brand-small', lower: 'lower', status: 'status-text', demo: 'demo-label', lockup: 'lockup' })) el[key] = document.getElementById(id);
    document.getElementById('end-name').textContent = P.name;
    document.getElementById('end-tagline').textContent = P.tagline;
    document.getElementById('end-repo').textContent = P.repo;
    buildScene();
    if (P.replay) {
      replayCanvas = document.createElement('canvas');
      replayCanvas.width = 1280; replayCanvas.height = 1180;
      replayContext = replayCanvas.getContext('2d');
      replayTexture = new T.CanvasTexture(replayCanvas);
      replayTexture.colorSpace = T.SRGBColorSpace;
      replayTexture.anisotropy = 8;
      if (P.replay.document && P.interactive) {
        sourceCanvas = document.createElement('canvas');
        sourceCanvas.width = 960; sourceCanvas.height = 1230;
        sourceTexture = new T.CanvasTexture(sourceCanvas);
        sourceTexture.colorSpace = T.SRGBColorSpace;
        sourceTexture.anisotropy = 8;
      }
    }
    textureFrames = await Promise.all((P.frames || []).map(async (frame) => ({ at: frame.at, texture: await loadImageTexture(frame.src) })));
    initialized = true;
    renderAt(latestTime);
  })();
})();
