// A hanging paper map on a canvas lit by nothing but itself. Regions are polygons in sheet pixels (1080 wide, 230 to 1230 tall);
// every region, stamp and label is a value of the cut, so one map works for any place and language.
const { THREE, Toon3D: T3 } = window;
const { easeOut } = T3;
const INK = '#241726';

function build(kit, p) {
  const { scene } = kit;
  const { box, hex, paperImage, hatMark } = T3.kit.lib;
  const cv = document.createElement('canvas');
  cv.width = 1080;
  cv.height = 1000;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(p.width, (p.width * 1000) / 1080), new THREE.MeshBasicMaterial({ map, toneMapped: false, fog: false, transparent: true }));
  quad.position.set(p.at_x, p.at_y, p.at_z);
  T3.noInk(quad);
  scene.add(quad);
  if (p.cords) {
    const rod = T3.toonMat({ map: T3.tiled(T3.paintTex.wood({ base: '#6a4528' }), 2, 1) });
    for (const sx of [-0.9, 0.9]) scene.add(box(0.03, 0.7, 0.03, rod, sx, 3.72, -1.25, { shadow: false }));
  }
  const paper = paperImage(p.paper);
  const [cr, cg, cb] = [1, 3, 5].map((i) => parseInt(p.stamp_color.slice(i - 1, i + 1), 16));
  const red = (a) => `rgba(${cr},${cg},${cb},${a})`;
  // the shaky outline is fixed once, in list order, so a redraw never changes it
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const shaky = (pts) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      for (let s = 0; s < 4; s++) out.push([a[0] + ((b[0] - a[0]) * s) / 4 + (rnd() - 0.5) * 4, a[1] + ((b[1] - a[1]) * s) / 4 + (rnd() - 0.5) * 4]);
    }
    return out;
  };
  const regions = p.regions.map((r) => ({ ...r, shape: shaky(r.points) })).sort((a, b) => a.layer - b.layer);
  const blob = (r, tint) => {
    g.beginPath();
    r.shape.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fillStyle = hex(r.color);
    g.fill();
    if (tint > 0) {
      g.fillStyle = red(tint);
      g.fill();
    }
    g.lineWidth = r.line;
    g.lineJoin = 'round';
    g.strokeStyle = INK;
    g.stroke();
  };
  const seal = (x, y, s, k) => {
    if (k <= 0) return;
    const pop = 1 + 0.35 * Math.max(0, 1 - k * 3);
    const sc = s * (0.4 + 0.6 * easeOut(Math.min(1, k * 2))) * pop;
    g.save();
    g.globalAlpha = Math.min(1, k * 3);
    g.beginPath();
    g.arc(x, y, 50 * sc, 0, Math.PI * 2);
    g.fillStyle = red(0.88);
    g.fill();
    g.lineWidth = 7 * sc;
    g.strokeStyle = INK;
    g.stroke();
    hatMark(g, x, y + 4 * sc, 0.5 * sc, 1, INK);
    g.restore();
  };
  const label = (text, x, y, k) => {
    g.save();
    g.translate(x, y);
    g.rotate(-0.04);
    g.scale(0.85 + 0.15 * easeOut(k), 0.85 + 0.15 * easeOut(k));
    g.fillStyle = g.createPattern(paper, 'repeat');
    g.strokeStyle = INK;
    g.lineWidth = 8;
    const w = Math.max(280, Array.from(text).length * 34 + 90);
    g.beginPath();
    g.rect(-w / 2, -42, w, 84);
    g.fill();
    g.stroke();
    T3.text(g, text, 0, 18, 54, 800, INK, 'center');
    g.restore();
  };
  return {
    draw({ tints, stamps, final, label: text, labelK }) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, 1080, 1000);
      g.translate(0, -230);
      g.fillStyle = hex(p.sea);
      g.fillRect(70, 270, 940, 790);
      g.fillStyle = g.createPattern(paper, 'repeat');
      g.globalAlpha = 0.3;
      g.fillRect(70, 270, 940, 790);
      g.globalAlpha = 1;
      g.lineWidth = 14;
      g.strokeStyle = INK;
      g.strokeRect(70, 270, 940, 790);
      g.fillStyle = hex(p.rail);
      g.fillRect(40, 250, 1000, 36);
      g.fillRect(40, 1044, 1000, 36);
      g.lineWidth = 7;
      g.strokeRect(40, 250, 1000, 36);
      g.strokeRect(40, 1044, 1000, 36);
      for (const r of regions) blob(r, tints[r.name] || 0);
      for (const s of stamps) seal(s.x, s.y, s.s, s.k);
      if (final > 0) {
        const s = 1 + 1.3 * Math.max(0, 1 - final * 2.2);
        g.save();
        g.globalAlpha = Math.min(1, final * 4) * 0.92;
        g.beginPath();
        g.arc(540, 640, 300 * s * 0.85, 0, Math.PI * 2);
        g.fillStyle = red(0.55);
        g.fill();
        g.lineWidth = 16;
        g.strokeStyle = INK;
        g.stroke();
        g.restore();
        hatMark(g, 540, 690, 4.2 * s * 0.9, Math.min(1, final * 4), INK);
        g.save();
        g.strokeStyle = INK;
        g.lineWidth = 10;
        g.lineCap = 'round';
        g.globalAlpha = Math.max(0, 1 - final * 1.4);
        for (let a = 0; a < 16; a++) {
          const an = (a / 16) * Math.PI * 2;
          const r0 = 330 + 90 * final;
          const r1 = r0 + 70;
          g.beginPath();
          g.moveTo(540 + Math.cos(an) * r0, 640 + Math.sin(an) * r0 * 0.9);
          g.lineTo(540 + Math.cos(an) * r1, 640 + Math.sin(an) * r1 * 0.9);
          g.stroke();
        }
        g.restore();
      }
      label(text, 540, 1150, labelK);
      map.needsUpdate = true;
    },
  };
}
