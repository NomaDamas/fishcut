// Reusable props and effects. Text is drawn into canvases, in Pretendard, and fitted by measured width.
(function (T3) {
  const THREE = window.THREE;
  const { rng, canvasTex, text, glowTexture, materials, range, easeIn, easeInOut, std, shadowAll: shadow } = T3;

  const box = (w, h, d, mat, p = [0, 0, 0], r = [0, 0, 0]) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(...p);
    m.rotation.set(...r);
    return m;
  };

  // ---------- effects ----------
  let glow;
  function glowSprite(color = 0xffffff, size = 1) {
    glow = glow || glowTexture();
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false }));
    s.scale.setScalar(size);
    return s;
  }

  // deterministic spark burst: update(time since the burst)
  function sparks(count = 60, { speed = 2.5, spread = 1, gravity = -6, life = 0.6, color = [1, 0.75, 0.3], size = 0.02, seed = 9, dir = new THREE.Vector3(0, 0, 1) } = {}) {
    const r = rng(seed);
    glow = glow || glowTexture();
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({ size, map: glow, vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    const vel = [];
    const lifeOf = [];
    const d = dir.clone().normalize();
    for (let i = 0; i < count; i++) {
      vel.push(new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(spread).add(d).normalize().multiplyScalar(speed * (0.3 + r() * 0.9)));
      lifeOf.push(life * (0.4 + r() * 0.8));
    }
    pts.update = (t) => {
      const tt = Math.max(0, t);
      for (let i = 0; i < count; i++) {
        const v = vel[i];
        pos[i * 3] = v.x * tt;
        pos[i * 3 + 1] = v.y * tt + 0.5 * gravity * tt * tt;
        pos[i * 3 + 2] = v.z * tt;
        const a = t < 0 ? 0 : Math.max(0, 1 - tt / lifeOf[i]);
        col[i * 3] = color[0] * a * 3;
        col[i * 3 + 1] = color[1] * a * 3;
        col[i * 3 + 2] = color[2] * a * 3;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
    };
    pts.update(-1);
    return pts;
  }

  // glowing tracer streak between two points
  function streak(color = 0xfff2dd) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    const tmp = new THREE.Vector3();
    m.set = (a, b, r = 0.003, op = 0.7) => {
      m.position.copy(a).add(b).multiplyScalar(0.5);
      tmp.subVectors(b, a);
      const L = tmp.length();
      m.scale.set(r, Math.max(L, 1e-4), r);
      if (L > 1e-5) m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tmp.normalize());
      m.material.opacity = op;
      m.visible = op > 0.001 && L > 1e-4;
    };
    return m;
  }

  // ---------- panels ----------
  const grayBars = (g, x, y, w, rows, gap = 40, h = 16) => {
    const r = rng(y + rows);
    g.fillStyle = '#c9ccd2';
    for (let i = 0; i < rows; i++) g.fillRect(x, y + i * gap, w * (i === rows - 1 ? 0.55 : 0.8 + r() * 0.2), h);
  };
  function rrShape(w, h, r) {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0);
    s.lineTo(x + w, y + h - r);
    s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    s.lineTo(x + r, y + h);
    s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    s.lineTo(x, y + r);
    s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    return s;
  }
  // face of a rounded panel with UVs 0..1
  function rrFace(w, h, r, mat) {
    const g = new THREE.ShapeGeometry(rrShape(w, h, r), 16);
    const p = g.attributes.position;
    const uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
    return new THREE.Mesh(g, mat);
  }
  function panel(w, h, r, depth, body, map, faceOpts = {}) {
    const g = new THREE.Group();
    const geo = new THREE.ExtrudeGeometry(rrShape(w, h, r), { depth, bevelEnabled: false, curveSegments: 16 });
    geo.translate(0, 0, -depth);
    g.add(new THREE.Mesh(geo, body));
    const face = rrFace(w, h, r, std({ map, roughness: 0.7, ...faceOpts }));
    face.position.z = 0.0008;
    g.add(face);
    g.face = face;
    shadow(g);
    face.castShadow = false;
    return g;
  }
  const hlMat = (color = 0xffd21f) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: THREE.MultiplyBlending, premultipliedAlpha: true });

  // ---------- paper ----------
  // A4 document, 1024 x 1434 canvas. .setLabel(v) and .setValue(v) light the highlighter strips. Front is +z.
  function paperDoc({ title = '', sub = '', label = '', value = '', w = 0.5 } = {}) {
    const M = materials();
    const h = (w * 1434) / 1024;
    const CW = 1024;
    const CH = 1434;
    const inner = CW - 172;
    let labelW = 0;
    const map = canvasTex(CW, CH, (g) => {
      g.fillStyle = '#fbfaf5';
      g.fillRect(0, 0, CW, CH);
      text(g, title, 84, 190, 118, 800, '#1b2233', 'left', inner);
      text(g, sub, 86, 266, 50, 600, '#5d6577', 'left', inner);
      g.fillStyle = '#1b2233';
      g.fillRect(84, 306, CW - 168, 7);
      grayBars(g, 86, 360, inner, 4);
      labelW = text(g, label, 86, 680, 104, 800, '#1b2233', 'left', inner);
      text(g, value, 80, 880, 196, 800, '#1b2233', 'left', inner);
      grayBars(g, 86, 980, inner, 8);
    });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.004), M.paper));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), std({ map, roughness: 0.92, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.14 }));
    face.position.z = 0.0022;
    group.add(face);
    const px = (x, y) => [(x / CW - 0.5) * w, (0.5 - y / CH) * h];
    const strip = (x0, y0, x1, y1) => {
      const [a, b] = px(x0, y0);
      const [c, d] = px(x1, y1);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(c - a, b - d), hlMat());
      m.position.set((a + c) / 2, (b + d) / 2, 0.0026);
      group.add(m);
      return m;
    };
    const sl = strip(70, 585, 86 + labelW + 14, 712);
    const sv = strip(66, 712, CW - 66, 915);
    group.setLabel = (v) => {
      sl.material.opacity = v;
      sl.visible = v > 0.01;
    };
    group.setValue = (v) => {
      sv.material.opacity = v;
      sv.visible = v > 0.01;
    };
    group.setLabel(0);
    group.setValue(0);
    group.labelAnchor = new THREE.Vector3(px(86 + labelW / 2, 0)[0], px(0, 650)[1], 0.003);
    group.valueAnchor = new THREE.Vector3(px(500, 0)[0], px(0, 800)[1], 0.003);
    group.size = [w, h];
    shadow(group);
    face.castShadow = false;
    sl.castShadow = false;
    sv.castShadow = false;
    return group;
  }

  function paperStack(n = 14, w = 0.5, seed = 5) {
    const M = materials();
    const r = rng(seed);
    const g = new THREE.Group();
    const h = w * 1.4;
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.006, h), M.paper);
      m.position.set((r() - 0.5) * 0.02, 0.003 + i * 0.0062, (r() - 0.5) * 0.02);
      m.rotation.y = (r() - 0.5) * 0.06;
      g.add(m);
    }
    return shadow(g);
  }

  // ---------- phone ----------
  // A chat screen. Bubbles are separate meshes so they can pop in: .setBubble(i, v). Bubble text fits its panel by width.
  function phoneProp({ room = '', bubbles = [] } = {}) {
    const M = materials();
    const map = canvasTex(630, 1260, (g) => {
      g.fillStyle = '#8fa6c2';
      g.fillRect(0, 0, 630, 1260);
      g.fillStyle = '#eef2f7';
      g.fillRect(0, 0, 630, 150);
      text(g, room, 315, 104, 46, 800, '#1b2233', 'center', 560);
    });
    const g = panel(0.42, 0.84, 0.05, 0.03, M.plastic, map, { emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.35 });
    g.face.scale.set(0.93, 0.965, 1);
    const metas = [];
    for (const b of bubbles) {
      const bw = b.w || 0.36;
      const bh = b.h || 0.16;
      const CW = 720;
      const CH = Math.round((CW * bh) / bw);
      const m2 = canvasTex(CW, CH, (c) => {
        c.fillStyle = b.fill || '#ffffff';
        c.fillRect(0, 0, CW, CH);
        b.lines.forEach((l, i) => text(c, l, 44, 104 + i * (b.lead || 112), b.size || 86, 800, b.color || '#1b2233', 'left', CW - 88));
      });
      const face = rrFace(bw, bh, 0.03, std({ map: m2, roughness: 0.75, emissive: 0xffffff, emissiveMap: m2, emissiveIntensity: 0.35 }));
      const holder = new THREE.Group();
      holder.position.set(b.x ?? 0, b.y, 0.004 + (b.z ?? 0.006));
      holder.add(face);
      g.add(holder);
      metas.push(holder);
    }
    g.bubbles = metas;
    g.setBubble = (i, v) => {
      metas[i].scale.setScalar(Math.max(0.0001, v));
      metas[i].visible = v > 0.001;
    };
    metas.forEach((_, i) => {
      g.setBubble(i, 0);
    });
    return g;
  }

  // ---------- envelope ----------
  // Front +z, width .6. .setOpen(0..1) lifts the flap, .setLetter(0..1) raises the letter. Line: { t, x, y, s, w, c, strike }.
  function envelope({ lines = [] } = {}) {
    const M = materials();
    const w = 0.6;
    const h = 0.4;
    const g = new THREE.Group();
    const paperMat = std({ color: 0xf1e7d0, roughness: 0.85, side: THREE.DoubleSide });
    const inner = std({ color: 0xcdb98f, roughness: 0.9, side: THREE.DoubleSide });
    g.add(box(w, h, 0.004, inner, [0, 0, -0.012]));
    const lw = w * 0.9;
    const lh = 0.5;
    const map = canvasTex(1024, 900, (c) => {
      c.fillStyle = '#fbfaf5';
      c.fillRect(0, 0, 1024, 900);
      for (const l of lines) {
        const x = l.x ?? 60;
        const width = text(c, l.t, x, l.y, l.s, l.w ?? 800, l.c || '#1b2233', 'left', 1024 - x - 40);
        if (l.strike) {
          c.fillStyle = l.c || '#9aa0ab';
          c.fillRect(x, l.y - l.s * 0.34, width, 7);
        }
      }
    });
    const letter = new THREE.Group();
    g.add(letter);
    letter.add(box(lw, lh, 0.002, M.paper));
    const lf = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), std({ map, roughness: 0.92, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.14 }));
    lf.position.z = 0.0013;
    letter.add(lf);
    letter.position.set(0, 0.06, -0.006);
    // front pocket with a V notch
    const s = new THREE.Shape();
    s.moveTo(-w / 2, -h / 2);
    s.lineTo(w / 2, -h / 2);
    s.lineTo(w / 2, h / 2 - 0.02);
    s.lineTo(0, -0.03);
    s.lineTo(-w / 2, h / 2 - 0.02);
    s.closePath();
    g.add(new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 0.004, bevelEnabled: false }), paperMat));
    // flap hinged at the top edge
    const hinge = new THREE.Group();
    hinge.position.set(0, h / 2, 0.004);
    g.add(hinge);
    const fs = new THREE.Shape();
    fs.moveTo(-w / 2, 0);
    fs.lineTo(w / 2, 0);
    fs.lineTo(0, -h * 0.62);
    fs.closePath();
    hinge.add(new THREE.Mesh(new THREE.ShapeGeometry(fs), std({ color: 0xe6d9bb, roughness: 0.85, side: THREE.DoubleSide })));
    // the flap ends up behind the letter
    g.setOpen = (v) => {
      hinge.rotation.x = -v * Math.PI * 1.04;
      hinge.position.z = v > 0.6 ? -0.02 : 0.004 + 0.003 * Math.sin(v * Math.PI);
      letter.visible = v > 0.3;
    };
    g.setLetter = (v) => {
      letter.position.y = 0.06 + v * 0.25;
    };
    g.setOpen(0);
    g.setLetter(0);
    g.letter = letter;
    return shadow(g);
  }

  function folderProp(label = '') {
    const M = materials();
    const w = 0.62;
    const h = 0.44;
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.ExtrudeGeometry(rrShape(w, h, 0.016), { depth: 0.008, bevelEnabled: false, curveSegments: 8 }), M.manila));
    g.add(box(0.22, 0.05, 0.008, M.manila, [-0.17, h / 2 + 0.018, 0.004]));
    for (let i = 0; i < 3; i++) g.add(box(w - 0.05, h - 0.05, 0.003, M.paper, [0.004 * i, 0.022 + i * 0.004, 0.011 + i * 0.003]));
    const map = canvasTex(1024, 720, (c) => {
      c.fillStyle = '#e8c683';
      c.fillRect(0, 0, 1024, 720);
      text(c, label, 512, 480, 150, 800, '#3f2d10', 'center', 900);
    });
    const front = rrFace(w, h * 0.86, 0.016, std({ map, roughness: 0.85 }));
    front.position.set(0, -h * 0.07, 0.024);
    g.add(front);
    return shadow(g);
  }

  // ---------- desk ----------
  function deskProp() {
    const M = materials();
    const g = new THREE.Group();
    g.add(box(1.7, 0.05, 0.86, M.deskTop, [0, 0.74, 0]));
    for (const s of [1, -1]) g.add(box(0.05, 0.72, 0.8, M.deskBody, [s * 0.8, 0.36, 0]));
    g.add(box(1.56, 0.5, 0.03, M.deskBody, [0, 0.47, 0.2]));
    return shadow(g);
  }

  function laptopProp() {
    const M = materials();
    const g = new THREE.Group();
    g.add(box(0.4, 0.016, 0.27, M.alu, [0, 0.008, 0]));
    const hinge = new THREE.Group();
    hinge.position.set(0, 0.016, -0.135);
    hinge.rotation.x = -0.2;
    g.add(hinge);
    hinge.add(box(0.4, 0.26, 0.01, M.alu, [0, 0.13, 0]));
    return shadow(g);
  }

  // Floating search box. .setTyped(i) picks a pre-drawn frame, so it stays a pure function of t.
  // frames: [{ ghost }, { t }, ...]
  function searchBar(frames, { w = 0.66, h = 0.15 } = {}) {
    const M = materials();
    const CW = 1320;
    const CH = Math.round((CW * h) / w);
    const maps = frames.map((f) => canvasTex(CW, CH, (g) => {
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, CW, CH);
      const cy = CH / 2;
      g.strokeStyle = '#5d6577';
      g.lineWidth = 15;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(120, cy - 12, 44, 0, 7);
      g.stroke();
      g.beginPath();
      g.moveTo(153, cy + 21);
      g.lineTo(196, cy + 64);
      g.stroke();
      if (f.ghost) text(g, f.ghost, 250, cy + 52, 146, 600, '#a4aab6', 'left', CW - 300);
      if (f.t) {
        const width = text(g, f.t, 250, cy + 54, 150, 800, '#1b2233', 'left', CW - 320);
        g.fillStyle = '#5338c2';
        g.fillRect(250 + width + 12, cy - 72, 9, 144);
      }
    }));
    const p = panel(w, h, h / 2 - 0.002, 0.03, M.deskBody, maps[0], { roughness: 0.6, emissive: 0xffffff, emissiveMap: maps[0], emissiveIntensity: 0.25 });
    p.setTyped = (i) => {
      const m = maps[Math.min(i, maps.length - 1)];
      p.face.material.map = m;
      p.face.material.emissiveMap = m;
    };
    return p;
  }

  // Rounded card with arbitrary canvas drawing: draw(g, W, H, text)
  function cardProp(w, h, draw, { depth = 0.012, px = 1600, emissive = 0.2, r = 0.03 } = {}) {
    const M = materials();
    const CW = px;
    const CH = Math.round((px * h) / w);
    const map = canvasTex(CW, CH, (g) => {
      g.fillStyle = '#fcfbf7';
      g.fillRect(0, 0, CW, CH);
      draw(g, CW, CH, text);
    });
    return panel(w, h, r, depth, M.deskBody, map, { roughness: 0.75, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: emissive });
  }

  // Rubber stamp, face pointing -y, origin at the face.
  function stampProp() {
    const M = materials();
    const g = new THREE.Group();
    g.add(box(0.36, 0.012, 0.24, M.rubber, [0, 0.006, 0]));
    g.add(box(0.38, 0.05, 0.26, M.stampWood, [0, 0.037, 0]));
    const P = [[0, 0.06], [0.11, 0.06], [0.1, 0.085], [0.055, 0.12], [0.046, 0.2], [0.075, 0.26], [0.078, 0.3], [0.05, 0.335], [0, 0.345]];
    const curve = new THREE.SplineCurve(P.map(([x, y]) => new THREE.Vector2(x, y)));
    g.add(new THREE.Mesh(new THREE.LatheGeometry(curve.getPoints(40), 48), M.stampWood));
    return shadow(g);
  }

  // Ink droplets: pure function of time since impact. Meshes, since additive sparks vanish on white paper.
  function inkSpatter(n = 42, { seed = 8, color = 0xc4121c } = {}) {
    const r = rng(seed);
    const g = new THREE.Group();
    const mat = std({ color, roughness: 0.35 });
    const geo = new THREE.SphereGeometry(1, 10, 8);
    const ps = [];
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const sp = 0.35 + r() * 0.9;
      const up = 0.5 + r() * 1.5;
      const sz = 0.002 + r() * r() * 0.006;
      const m = new THREE.Mesh(geo, mat);
      m.scale.setScalar(sz);
      m.visible = false;
      g.add(m);
      ps.push({ m, vx: Math.cos(a) * sp, vz: Math.sin(a) * sp, up, sz });
    }
    g.update = (t) => {
      for (const p of ps) {
        p.m.visible = t > 0;
        if (t <= 0) continue;
        const y = Math.max(0.002, p.up * t - 2.2 * t * t); // slowed gravity reads as slow motion
        p.m.position.set(p.vx * t, y, p.vz * t);
        const landed = y <= 0.002;
        p.m.scale.set(p.sz * (landed ? 1.9 : 1), p.sz * (landed ? 0.15 : 1), p.sz * (landed ? 1.9 : 1));
      }
    };
    g.update(-1);
    return g;
  }

  // Magnifier. Face +z, lens centre at the origin. tex (optional) fills the lens with an image, otherwise clear glass.
  function lensProp(tex = null) {
    const M = materials();
    const g = new THREE.Group();
    const R = 0.17;
    g.add(new THREE.Mesh(new THREE.TorusGeometry(R, 0.016, 20, 72), M.purple));
    const fill = tex ? std({ map: tex, roughness: 0.5, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.08 }) : M.glass;
    g.add(new THREE.Mesh(new THREE.CircleGeometry(R - 0.004, 64), fill));
    const h = new THREE.Mesh(new THREE.CapsuleGeometry(0.021, 0.2, 8, 16), M.purple);
    h.position.set(R * 0.72 + 0.075, -R * 0.72 - 0.075, 0);
    h.rotation.z = Math.PI / 4;
    g.add(h);
    return shadow(g);
  }

  // ---------- the slow-motion impact shot ----------
  // Slow fall, hit, shake, splat. It moves `hitter` (origin at its contact face) onto `point` at time `at`, and owns the
  // ink and dust it throws. The scene code keeps what is being hit and any mark left behind, and shows the mark while
  // update(t).hit is true. Every value is a function of t.
  function impactShot(scene, hitter, { point, at, drop = 0.95, lift = 1.1, scale = 1, ink = 42, dust = 44, inkColor = 0xc4121c, dustColor = [0.95, 0.35, 0.3], seed = 8 } = {}) {
    if (!Number.isFinite(at) || at <= 0) throw new Error(`impactShot: at must be a positive time in seconds (a cue from plan.json), got ${at}`);
    const splat = ink > 0 ? inkSpatter(ink, { seed, color: inkColor }) : null;
    const puff = dust > 0 ? sparks(dust, { speed: 0.5, spread: 1.6, gravity: -0.5, life: 0.75, size: 0.02, seed: seed + 9, dir: new THREE.Vector3(0, 1, 0), color: dustColor }) : null;
    for (const o of [splat, puff]) {
      if (o) {
        o.position.set(point[0], point[1] + 0.003, point[2]);
        scene.add(o);
      }
    }
    return {
      at,
      update(t) {
        const it = t - at;
        const hit = it > 0;
        const down = hit ? 0 : 1 - easeIn(range(t, 0, at));
        const up = hit ? easeInOut(range(it, 0.26, 0.74)) : 0;
        const squash = hit ? 1 - 0.12 * Math.exp(-it * 16) : 1;
        hitter.position.set(point[0], point[1] + down * drop + up * lift, point[2]);
        hitter.scale.set(scale * (2 - squash), scale * squash, scale * (2 - squash));
        if (splat) splat.update(it);
        if (puff) puff.update(it);
        return {
          it,
          hit,
          // how far the struck surface dips, in world units
          dent: hit ? Math.exp(-it * 10) * 0.004 : 0,
          // pass to shake(t * shakeRate, shakeAmp, seed) for the camera
          shakeAmp: hit ? 9 * Math.exp(-it * 7) : 0.5,
          shakeRate: hit ? 5 : 1,
          bloom: hit ? 0.5 * Math.exp(-it * 4) + 0.25 : 0.3,
        };
      },
    };
  }

  Object.assign(T3, { glowSprite, sparks, streak, paperDoc, paperStack, phoneProp, envelope, folderProp, deskProp, laptopProp, searchBar, cardProp, stampProp, inkSpatter, lensProp, impactShot });
})(window.Toon3D);
