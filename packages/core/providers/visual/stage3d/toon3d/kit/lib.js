// What several toon3d modules share: geometry and painted surfaces of a set, cards that hold one drawing, paper and wood fills.
// Modules read it as Toon3D.kit.lib. It is sent to the page only through ./fishcut 3d render; hand-written scenes never load it.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const THREE = window.THREE;
  const { toonMat, tiled, painted, paintTex, card, noInk } = T3;

  const box = (w, h, d, mat, x, y, z, { shadow = true } = {}) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y + h / 2, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    return m;
  };

  const BOOK_COLORS = ['#a8372b', '#2b5d8f', '#d2b25a', '#3f7d5b', '#6a4aa6', '#c9774a', '#e6dcc0'];
  const bookSpines = () => painted('spines', 512, 512, (g, W, H, r) => {
    g.fillStyle = '#4a2f1f';
    g.fillRect(0, 0, W, H);
    const rows = 4;
    for (let k = 0; k < rows; k++) {
      const y0 = 14 + k * (H / rows);
      const h = H / rows - 22;
      g.fillStyle = '#2d1c12';
      g.fillRect(0, y0, W, h);
      let x = 8;
      while (x < W - 14) {
        const bw = 14 + r() * 20;
        const bh = h * (0.68 + r() * 0.3);
        g.fillStyle = BOOK_COLORS[Math.floor(r() * BOOK_COLORS.length)];
        g.fillRect(x, y0 + h - bh, bw, bh);
        g.fillStyle = 'rgba(36,23,38,0.55)';
        g.fillRect(x, y0 + h - bh, 3, bh);
        g.fillStyle = 'rgba(255,255,255,0.35)';
        g.fillRect(x + 4, y0 + h - bh + 8, bw - 9, 4);
        x += bw + 2;
      }
      g.fillStyle = '#7a5230';
      g.fillRect(0, y0 + h, W, 8);
    }
  });

  // An interior: floor, back wall, side walls, a ceiling with beams. The ceiling and walls cast no shadow, so the sun
  // from the side reaches the floor. Options choose the floor, the wall colour and what hangs on the walls.
  function room(scene, { w = 9, depth = 14, back = -4, h = 4.6, floor = '#b58a58', wall = '#d9c7a4', shelves = 'back', windows = 'right', ceil = '#6a4528', beams = true } = {}) {
    const planks = toonMat({ map: tiled(paintTex.wood({ base: floor }), 6, 6) });
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(w + 2, depth), planks);
    fl.rotation.x = -Math.PI / 2;
    fl.position.set(0, 0.002, back + depth / 2);
    fl.receiveShadow = true;
    scene.add(fl);
    const plaster = toonMat({ map: tiled(paintTex.plaster({ base: wall }), 4, 1) });
    const ns = { shadow: false };
    scene.add(box(w, h, 0.3, plaster, 0, 0, back, ns));
    scene.add(box(0.3, h, depth, plaster, -w / 2, 0, back + depth / 2, ns));
    scene.add(box(0.3, h, depth, plaster, w / 2, 0, back + depth / 2, ns));
    const wood = toonMat({ map: tiled(paintTex.wood({ base: ceil }), 4, 2) });
    scene.add(box(w, 0.25, depth, wood, 0, h, back + depth / 2, ns));
    if (beams) for (let z = back + 1.2; z < back + depth; z += 2.6) scene.add(box(w, 0.36, 0.42, wood, 0, h - 0.34, z, ns));
    for (const x of [-w / 2 + 0.2, w / 2 - 0.2]) scene.add(box(0.4, h, 0.4, toonMat({ map: tiled(paintTex.wood({ base: '#a82f26' }), 1, 1) }), x, 0, back + 0.4, ns));
    const shelfMat = toonMat({ map: tiled(bookSpines(), 3, 1) });
    if (shelves === 'back' || shelves === 'both') scene.add(box(w - 1.0, 3.5, 0.55, shelfMat, 0, 0.2, back + 0.4));
    if (shelves === 'both') scene.add(box(0.55, 3.5, 6, toonMat({ map: tiled(bookSpines(), 2, 1) }), -w / 2 + 0.4, 0.2, back + 4.2));
    if (windows === 'right' || windows === 'both') {
      const glow = new THREE.MeshBasicMaterial({ color: 0xfff0c4, fog: false });
      for (const z of [back + 3.0, back + 6.0, back + 9.0]) {
        scene.add(box(0.2, 2.4, 1.8, toonMat({ color: 0x3a2a22 }), w / 2 - 0.1, 1.0, z, ns));
        const pl = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.1), glow);
        pl.rotation.y = -Math.PI / 2;
        pl.position.set(w / 2 - 0.22, 2.05, z);
        noInk(pl);
        scene.add(pl);
        for (const dz of [-0.5, 0.5]) scene.add(box(0.06, 2.1, 0.06, toonMat({ color: 0x3a2a22 }), w / 2 - 0.25, 1.0, z + dz, ns));
      }
    }
    // paper lanterns hang from the beams
    if (beams) for (const [x, z] of [[-1.8, back + 3.2], [1.9, back + 6.4]]) {
      scene.add(new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 1.0, 4), toonMat({ color: 0x222222 })).translateX(x).translateY(h - 0.5).translateZ(z));
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffd36a, fog: false }));
      lamp.scale.y = 1.25;
      lamp.position.set(x, h - 1.15, z);
      scene.add(lamp);
    }
  }

  // A small card that holds one drawing, centred on its position. No shadow: it floats or hangs.
  function iconCard(scene, w, h, draw, { res = 1.2, key = 'icon' } = {}) {
    const c = card(scene, { w, h, anchor: [w / 2, h / 2], res, cast: false });
    c.paint(key, (p) => draw(p, w, h));
    return c;
  }
  // Show a card at scale s (0 hides it).
  function popCard(c, camera, pos, s) {
    const on = s > 0.01;
    c.mesh.visible = on;
    if (c.caster) c.caster.visible = on;
    if (on) c.place(camera, pos, s);
  }

  // Tiled fills for drawings on a canvas: an image the cut gave (a param value), or a painted default so nothing is required.
  const paperDefault = () => paintTex.plaster({ base: '#fcf0dc', name: 'kit-paper' }).image;
  const woodDefault = () => paintTex.wood({ base: '#9c6a3c', name: 'kit-wood' }).image;
  const image = (name) => T3.tex(name).image;
  const paperImage = (name) => (name ? image(name) : paperDefault());
  const woodImage = (name) => (name ? image(name) : woodDefault());
  const roundFill = (g, img, x, y, w, h, r, lineWidth, ink) => {
    g.save();
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.clip();
    g.fillStyle = g.createPattern(img, 'repeat');
    g.fillRect(x, y, w, h);
    g.restore();
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.lineWidth = lineWidth;
    g.strokeStyle = ink;
    g.stroke();
  };
  // A param colour is six hex digits; canvases take '#rrggbb', and '' means none.
  const hex = (c) => (c ? `#${c}` : null);

  // The gat, as a mark drawn on a canvas (the hat on a card comes from HATS in toon2d.js).
  function hatMark(g, x, y, s, alpha, ink, col = '#2a1f2a') {
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    g.globalAlpha = alpha;
    g.beginPath();
    g.ellipse(0, 20, 62, 15, 0, 0, Math.PI * 2);
    g.fillStyle = col;
    g.fill();
    g.lineWidth = 7;
    g.strokeStyle = ink;
    g.stroke();
    g.beginPath();
    g.moveTo(-26, 16);
    g.lineTo(-22, -52);
    g.quadraticCurveTo(0, -62, 22, -52);
    g.lineTo(26, 16);
    g.closePath();
    g.fillStyle = col;
    g.fill();
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(-12, -40);
    g.lineTo(-10, 4);
    g.stroke();
    g.restore();
  }

  T3.kit = T3.kit || {};
  T3.kit.lib = { box, room, bookSpines, BOOK_COLORS, iconCard, popCard, image, paperImage, woodImage, roundFill, hex, hatMark };
})(window.Toon3D);
