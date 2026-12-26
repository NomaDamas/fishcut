// A bright modern office: a chart on the wall, plants, a desk and a laptop. The laptop screen is an image the cut gives, or a plain lit panel.
function build(kit, p) {
  const { THREE, T3, scene } = kit;
  const { toonMat, tiled, paintTex, painted, noInk } = T3;
  const { box, room, hex, image } = T3.kit.lib;
  room(scene, { w: 9, depth: 12, back: -3.6, shelves: 'none', windows: 'right', floor: hex(p.floor), wall: hex(p.wall), ceil: hex(p.ceiling), beams: false });
  const chart = painted('chart', 256, 192, (c, W, H) => {
    c.fillStyle = '#fffaf0';
    c.fillRect(0, 0, W, H);
    c.fillStyle = '#2f6db0';
    for (const [i, hh] of [[0, 50], [1, 90], [2, 70], [3, 120]]) c.fillRect(24 + i * 56, H - 20 - hh, 40, hh);
    c.strokeStyle = '#241726';
    c.lineWidth = 6;
    c.strokeRect(3, 3, W - 6, H - 6);
  });
  const poster = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.65), new THREE.MeshBasicMaterial({ map: chart }));
  poster.position.set(-1.6, 2.5, -3.4);
  scene.add(noInk(poster));
  const plant = (x, z, s) => {
    const g = new THREE.Group();
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.2, 0.45, 12), toonMat({ color: 0xc9774a }));
    pot.position.y = 0.22;
    pot.castShadow = true;
    g.add(pot);
    const leaf = toonMat({ color: 0x2d9a5a });
    for (const [dx, dy, dz, r] of [[0, 0.95, 0, 0.45], [-0.25, 0.7, 0.1, 0.32], [0.26, 0.75, -0.05, 0.34], [0.05, 1.3, 0.05, 0.28]]) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), leaf);
      l.position.set(dx, dy, dz);
      l.castShadow = true;
      g.add(l);
    }
    g.position.set(x, 0, z);
    g.scale.setScalar(s);
    scene.add(g);
  };
  plant(3.4, -2.4, 1.4);
  plant(-3.5, -1.0, 1.1);
  const deskWood = toonMat({ map: tiled(paintTex.wood({ base: '#8a5a34' }), 2, 1) });
  scene.add(box(3.2, 0.1, 1.3, deskWood, 0, 0.74, -0.9));
  for (const dx of [-1.45, 1.45]) scene.add(box(0.12, 0.74, 1.1, deskWood, dx, 0, -0.9));
  const w = 0.62;
  const lap = new THREE.Group();
  const alu = toonMat({ color: 0x9aa3b4 });
  const lid = new THREE.Group();
  lid.add(box(w, w * 0.66, 0.03, alu, 0, 0, 0));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.9, w * 0.56), new THREE.MeshBasicMaterial(p.screen ? { map: T3.tex(p.screen), fog: false } : { color: 0xdfeaf7, fog: false }));
  screen.position.set(0, w * 0.33, 0.02);
  noInk(screen);
  lid.add(screen);
  lid.position.set(0, 0.04, -w * 0.33);
  lid.rotation.x = -0.18;
  lap.add(box(w, 0.04, w * 0.7, alu, 0, 0, 0), lid);
  lap.position.set(0, 0.84, -0.8);
  lap.scale.setScalar(1.5);
  scene.add(lap);
  return { floor: 0 };
}
