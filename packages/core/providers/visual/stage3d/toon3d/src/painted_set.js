// Two pieces of the painted look that the kit and the `robe-tug` example both build, so each lives here once:
//   Toon3D.paintedYard: a palace yard (stone ground, a raised walk, a tiled hall at the far end, walls, stone markers, pines,
//   hills and clouds). The walk's top is the floor (YARD_WALK), so people stand on it.
//   Toon3D.tautRobe: a robe pulled tight between two sleeves, with a frayed hem, on a card.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const THREE = window.THREE;
  const { toonMat, tiled, paintTex, painted, noInk, card, curvePoints } = T3;
  const WALK = 0.14;

  const box = (w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y + h / 2, z);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };

  // A hip roof with hollow slopes and lifted corners, as one bent grid.
  function roofGeometry(w, d, h, lift, cols = 72, rows = 36) {
    const g = new THREE.PlaneGeometry(w, d, cols, rows);
    g.rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    const uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      const nx = Math.abs(x) / (w / 2);
      const nz = Math.abs(z) / (d / 2);
      const r = Math.min(w / 2 - Math.abs(x), d / 2 - Math.abs(z)) / (d / 2);
      p.setY(i, h * r ** 1.35 + lift * (0.55 * (nx ** 4 + nz ** 4) + 1.5 * nx ** 6 * nz ** 6));
      uv.setXY(i, x / 2.2, z / 2.2);
    }
    g.computeVertexNormals();
    return g;
  }

  // Paper lattice doors in dark red frames, with a painted panel above them. One bay per repeat.
  const latticeDoors = () => painted('lattice', 512, 512, (g, W, H) => {
    g.fillStyle = '#6f241d';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#1f8d7c';
    g.fillRect(0, 0, W, 86);
    g.fillStyle = '#e3c15a';
    g.fillRect(0, 86, W, 10);
    for (const x0 of [26, W / 2 + 8]) {
      const w = W / 2 - 34;
      g.fillStyle = '#f3e7c9';
      g.fillRect(x0, 118, w, 330);
      g.fillStyle = '#6f241d';
      for (let i = 1; i < 5; i++) g.fillRect(x0 + (w * i) / 5 - 3, 118, 6, 330);
      for (let i = 1; i < 9; i++) g.fillRect(x0, 118 + (330 * i) / 9 - 3, w, 6);
    }
  });
  // Rafter ends under the eaves, in runs of green with dark gaps.
  const rafters = () => painted('rafters', 256, 256, (g, W, H) => {
    g.fillStyle = '#15231f';
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 ? '#1f8d7c' : '#2aa090';
      g.fillRect((W * i) / 6 + 7, 0, W / 6 - 14, H);
    }
  });

  function hall(scene, { x, z, w, d, colH, base = 1.6 }) {
    const n = 7;
    const stone = toonMat({ map: tiled(paintTex.stoneSlabs({ base: '#d8c9aa', seam: '#7c6c54', rows: 4 }), 2, 1) });
    const red = toonMat({ map: tiled(paintTex.wood({ base: '#b8362a' }), 1, 1) });
    const doors = toonMat({ map: tiled(latticeDoors(), n - 1, 1) });
    const beam = toonMat({ map: tiled(paintTex.bands({ colors: ['#1f8d7c', '#f2e8c8', '#c23a2c', '#1d5f9e'] }), 1, 1) });
    const tile = toonMat({ map: tiled(paintTex.tiles({ base: '#51637a' }), 1, 1) });
    const under = toonMat({ map: tiled(rafters(), 1, 1), side: THREE.BackSide });
    const ridge = toonMat({ color: 0x2c3442 });
    // a stone terrace with steps at the middle
    scene.add(box(w + 3, base * 0.5, d + 3, stone, x, 0, z));
    scene.add(box(w + 1.6, base * 0.5, d + 1.6, stone, x, base * 0.5, z));
    for (let i = 0; i < 4; i++) scene.add(box(3.2, (base * (i + 1)) / 4, 0.42, stone, x, 0, z + d / 2 + 1.5 + (3 - i) * 0.42));
    // columns, wall and doors
    for (let i = 0; i < n; i++) {
      const cx = x - w / 2 + 0.5 + ((w - 1) * i) / (n - 1);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.26, colH, 16), red);
      col.position.set(cx, base + colH / 2, z + d / 2 - 0.4);
      col.castShadow = col.receiveShadow = true;
      scene.add(col);
    }
    scene.add(box(w - 1, colH - 0.2, 0.3, doors, x, base, z + d / 2 - 1.6));
    // a painted beam under the eaves, then the roof
    const top = base + colH;
    scene.add(box(w, 0.55, d - 0.5, beam, x, top - 0.1, z - 0.1));
    const roofGeo = roofGeometry(w + 3.6, d + 3.8, 3.3, 1.1);
    const roof = new THREE.Mesh(roofGeo, tile);
    roof.position.set(x, top + 0.38, z);
    roof.castShadow = roof.receiveShadow = true;
    scene.add(roof);
    const below = new THREE.Mesh(roofGeo, under);
    below.position.copy(roof.position);
    scene.add(below);
    scene.add(box(w - d + 1.4, 0.36, 0.5, ridge, x, top + 0.38 + 3.25, z));
  }

  // A long yard wall with a small tiled cap.
  function wallRun(scene, x) {
    const wall = toonMat({ map: tiled(paintTex.plaster({ base: '#e6d9bd' }), 10, 1) });
    const footing = toonMat({ map: tiled(paintTex.stoneSlabs({ base: '#b9a98a', seam: '#655a48', rows: 3 }), 10, 1) });
    const tile = toonMat({ map: tiled(paintTex.tiles({ base: '#51637a' }), 12, 1) });
    scene.add(box(0.5, 0.7, 60, footing, x, 0, -8));
    scene.add(box(0.42, 1.5, 60, wall, x, 0.7, -8));
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 60, 3, 1), tile);
    cap.rotation.set(Math.PI / 2, 0, 0);
    cap.scale.set(1, 1, 0.42);
    cap.position.set(x, 2.32, -8);
    cap.castShadow = cap.receiveShadow = true;
    scene.add(cap);
  }

  // Square stone markers set out across the yard.
  function marker(scene, x, z, stone) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.72, 4), stone);
    m.rotation.y = Math.PI / 4;
    m.position.set(x, 0.36, z);
    m.castShadow = m.receiveShadow = true;
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.12, 4), stone);
    cap.rotation.y = Math.PI / 4;
    cap.position.set(x, 0.78, z);
    cap.castShadow = true;
    scene.add(m, cap);
  }

  function pine(scene, x, z, s) {
    const leaf = toonMat({ color: 0x2d7a4f });
    const bark = toonMat({ color: 0x6b4630 });
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * s, 0.26 * s, 3.2 * s, 8), bark);
    t.position.set(x, 1.6 * s, z);
    scene.add(t);
    for (const [dy, r] of [[3.4, 1.9], [4.3, 1.5], [5.1, 1.0]]) {
      const c = new THREE.Mesh(new THREE.SphereGeometry(r * s, 12, 8), leaf);
      c.scale.y = 0.55;
      c.position.set(x + (dy - 4) * 0.3 * s, dy * s, z);
      c.castShadow = true;
      scene.add(c);
    }
  }

  // Hazy hills and a few flat clouds behind everything. Soft shapes get no ink. They are flat colour, not lit by the light
  // preset, so a night cut darkens the hills and leaves the clouds out through the stage values.
  function distance(scene, { hills: hillColor, clouds }) {
    const hills = new THREE.Shape();
    hills.moveTo(-160, 0);
    for (let i = 0; i <= 160; i++) {
      const x = -160 + i * 2;
      hills.lineTo(x, 22.5 + 3 * Math.sin(x * 0.17 + 1.1) + 1.2 * Math.sin(x * 0.31 + 0.4));
    }
    hills.lineTo(160, 0);
    const ridge = new THREE.Mesh(new THREE.ShapeGeometry(hills), new THREE.MeshBasicMaterial({ color: new THREE.Color(hillColor), fog: false }));
    ridge.position.z = -92;
    scene.add(noInk(ridge));
    const cloudTex = painted('cloud', 512, 256, (g, W, H, r) => {
      for (let i = 0; i < 14; i++) {
        const x = 70 + r() * (W - 140);
        const y = H * 0.62 - r() * 50;
        const rad = 22 + r() * 30;
        g.fillStyle = i < 9 ? '#d8e2f4' : '#fbf8f1';
        g.beginPath();
        g.arc(x, y - (i < 9 ? 0 : 12), rad, 0, 7);
        g.fill();
      }
      g.clearRect(0, H * 0.74, W, H);
    }, { seed: 7 });
    if (!clouds) return;
    for (const [x, y, z, w] of [[-7.5, 24.5, -78, 11], [7.8, 26.2, -78, 9]]) {
      const c = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 2), new THREE.MeshBasicMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: false }));
      c.position.set(x, y, z);
      scene.add(noInk(c));
    }
  }

  // walkway, markers, pines: which parts stand. hills: the colour of the far hills; clouds: whether the flat clouds are drawn.
  function paintedYard(scene, { walkway = true, markers = true, pines = true, hills = 0x6fae9c, clouds = true } = {}) {
    const yard = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), toonMat({ map: tiled(paintTex.stoneSlabs({ base: '#998d74', seam: '#4f4a40' }), 64, 64) }));
    yard.rotation.x = -Math.PI / 2;
    yard.receiveShadow = true;
    scene.add(yard);
    distance(scene, { hills, clouds });
    hall(scene, { x: 0.3, z: -34, w: 20, d: 9, colH: 4.4 });
    if (walkway) {
      const walk = toonMat({ map: tiled(paintTex.stoneSlabs({ base: '#a39c8c', seam: '#55503f', rows: 5 }), 2, 16) });
      scene.add(box(2.6, WALK, 66, walk, 0.25, 0, 3));
    }
    wallRun(scene, -7.2);
    wallRun(scene, 7.6);
    if (markers) {
      const stone = toonMat({ color: 0xcfc2a4 });
      for (const [x, z] of [[-3.1, -7], [3.4, -7], [-3.1, -13], [3.4, -13], [-3.1, -19], [3.4, -19], [-3.1, -25], [3.4, -25]]) marker(scene, x, z, stone);
    }
    if (pines) {
      pine(scene, -10.5, -14, 2.0);
      pine(scene, -13.5, -30, 2.4);
      pine(scene, 11.2, -22, 2.2);
      pine(scene, 14.5, -36, 2.6);
    }
  }

  const SLEEVE = 240; // sleeve reach from the middle of the robe, in design units
  const COLLAR_Y = 330; // design height of the shoulders
  const HEM = 776;
  const HEMP = { cloth: '#ddcea8', shade: '#a3926a', seam: '#75653f', rope: '#b39a62', rope_dark: '#5c4a2e', rope_end: '#8a7646' };

  // A robe pulled tight between two sleeves, with a frayed hem. k is the stretch, 0 slack to 1 tight.
  function drawRobe(p, { k, sag }, c) {
    const CX = 500;
    const { cloth, shade, seam } = c;
    const cuffY = (s) => COLLAR_Y + 24 - 14 * k + (s > 0 ? sag : 0);
    const curved = (a, c, b) => curvePoints(a, c, b, 10);
    // the sleeves: a taut top edge, a belly that thins as they stretch
    for (const s of [-1, 1]) {
      const cy = cuffY(s);
      const cx = CX + s * SLEEVE;
      const top = curved([CX + s * 64, COLLAR_Y - 22], [CX + s * 170, COLLAR_Y - 22 + (cy - COLLAR_Y) * 0.4 + 7 * (1 - k)], [cx, cy - 30]);
      const low = curved([cx, cy + 34], [CX + s * 170, COLLAR_Y + 108 - 40 * k], [CX + s * 74, COLLAR_Y + 150]);
      const pts = s > 0 ? [...top, ...low] : [...top, ...low].reverse();
      p.grad(pts, cloth, shade, -2.2);
      p.poly(pts, null, 9);
      for (const j of [-1, 0, 1]) p.stroke([[cx - s * 12, cy + j * 15], [cx - s * (72 + 34 * k), cy + j * (20 + 14 * k) + 8]], 2.6, seam);
    }
    // the body, widening to a frayed hem
    const hw = 106 - 18 * k;
    const left = curved([CX - hw, HEM], [CX - 96 - 4 * k, COLLAR_Y + 250], [CX - 78, COLLAR_Y - 30]);
    const right = curved([CX + 78, COLLAR_Y - 30], [CX + 96 + 4 * k, COLLAR_Y + 250], [CX + hw, HEM]);
    const hem = [];
    const teeth = 11;
    for (let i = 1; i < teeth; i++) hem.push([CX + hw - (2 * hw * i) / teeth, HEM + (i % 2 ? 15 + 12 * ((i * 7) % 3) / 2 : -2)]);
    const body = [...left, ...right, ...hem];
    p.grad(body, cloth, shade, -2.2);
    p.poly(body, null, 10);
    p.stroke([[CX - 38, COLLAR_Y - 26], [CX + 24, COLLAR_Y + 92]], 5, seam);
    p.stroke([[CX + 38, COLLAR_Y - 26], [CX - 1, COLLAR_Y + 38]], 5, seam);
    p.stroke([[CX + 22, COLLAR_Y + 92], [CX + 20, HEM]], 3, seam);
    // a rope belt with two hanging ends
    p.stroke([[CX - 96, COLLAR_Y + 200], [CX + 96, COLLAR_Y + 200]], 14, c.rope_dark);
    p.stroke([[CX - 96, COLLAR_Y + 200], [CX + 96, COLLAR_Y + 200]], 8, c.rope);
    for (let i = 0; i < 2; i++) p.stroke([[CX - 10 + i * 20, COLLAR_Y + 200], [CX - 18 + i * 34, COLLAR_Y + 310]], 5, c.rope_end);
  }

  // The robe on a card. draw(k, sag) paints it and returns where the two cuffs are in the world, for hands to take hold of.
  function tautRobe(scene, { res = 1.9, colours = HEMP } = {}) {
    const c = card(scene, { res, contact: { w: 0.95, d: 0.3, opacity: 0.3 } });
    return {
      card: c,
      draw(k, sag) {
        c.paint(`${k}|${sag}`, (pen) => drawRobe(pen, { k, sag }, colours));
        c.mesh.updateMatrixWorld();
        const cuffY = COLLAR_Y + 24 - 14 * k;
        return { left: c.worldAt([500 - SLEEVE, cuffY]), right: c.worldAt([500 + SLEEVE, cuffY + sag]) };
      },
    };
  }

  Object.assign(T3, { paintedYard, YARD_WALK: WALK, tautRobe });
})(window.Toon3D);
