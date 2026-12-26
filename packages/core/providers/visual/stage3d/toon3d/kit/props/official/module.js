// A 2D figure on a card: the toon3d figure with a flared robe, a belt and a crossed collar painted over the hips, so the
// silhouette has shoulders, a waist and a hem. Colours, hat, hair and a chest badge are params; a pose comes from the motion.
const { THREE, Toon3D: T3 } = window;
const { card, drawFigure, roundPose, curvePoints, ellipsePoints, tintHelpers } = T3;
const INK = T3.INK2D;
const { mul, mix } = tintHelpers;
const CLOTH = [0.62, 0.64, 0.74];
const rnd = (seed, k) => {
  const x = Math.sin(seed * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function dress(p, o, q, seed) {
  const a = o.headSize || 118;
  const Hb = a * (0.94 + 0.08 * (rnd(seed, 1) - 0.5));
  const HH = 2 * Hb;
  const W = 2 * a;
  const u = W / 100;
  const X = 500;
  const facing = q.facing || 0;
  const walk = q.walk === undefined || q.walk === null ? null : q.walk;
  const tall = (1 + 1.1 + 1.4) * HH;
  const bob = walk !== null ? 0.025 * tall * Math.cos(4 * Math.PI * walk) : 0;
  const hipY = 1150 - 1.4 * HH + bob - 0.12 * HH;
  const bottom = hipY + 0.12 * HH;
  const chin = bottom - 1.1 * HH;
  const tcx = X + 3 * u * facing;
  const col = o.jacket;
  const light = q.light;
  const sway = walk !== null ? 1.6 * Math.sin(2 * Math.PI * walk) : 0;
  const A = (q.lean || 0) + sway;
  const wTop = 0.3 * W;
  const wHem = 0.62 * W;
  const top = bottom - 0.46 * HH;
  const hem = 1150 - 0.34 * HH;
  const belt = o.belt || '#7a2230';
  p.turned(A * 0.6, [X, hipY], () => {
    const mid = (top + hem) / 2;
    const L = curvePoints([tcx - wTop, top], [tcx - (wTop + wHem) / 2 - 5 * u, mid], [tcx - wHem, hem], 10);
    const B = curvePoints([tcx - wHem, hem], [tcx, hem + 8 * u], [tcx + wHem, hem], 10);
    const R = curvePoints([tcx + wHem, hem], [tcx + (wTop + wHem) / 2 + 5 * u, mid], [tcx + wTop, top], 10);
    const pts = [...L, ...B.slice(1), ...R.slice(1)];
    p.grad(pts, col, mul(col, CLOTH), light, 0.22);
    p.stroke([[tcx + 4 * u, top + 2 * u], [tcx + 6 * u, hem + 6 * u]], 1.8 * u, mix(col, INK, 0.65));
    p.stroke(L, 4.2 * u, INK);
    p.stroke(B, 4.2 * u, INK);
    p.stroke(R, 4.2 * u, INK);
    p.stroke([[tcx - wTop - 1.5 * u, top], [tcx + wTop + 1.5 * u, top]], 7 * u, INK);
    p.stroke([[tcx - wTop - 1 * u, top], [tcx + wTop + 1 * u, top]], 4 * u, belt);
    const kx = tcx - 10 * u * (facing || 1);
    p.ell(kx, top, 4 * u, 3.4 * u, belt, 1.6 * u);
    for (const s of [-1, 1]) p.stroke([[kx, top], [kx + s * 4 * u, top + 0.5 * HH]], 2.6 * u, belt);
  });
  p.turned(A, [X, hipY], () => {
    const cross = tcx + 7 * u * facing;
    const y0 = chin + 0.04 * HH;
    const collar = o.collar || '#f6f1e4';
    for (const [c0, c1] of [[[cross - 16 * u, y0 - 0.03 * HH], [cross + 13 * u, y0 + 0.36 * HH]], [[cross + 16 * u, y0 - 0.03 * HH], [cross - 2 * u, y0 + 0.18 * HH]]]) {
      p.stroke([c0, c1], 8 * u, INK);
      p.stroke([c0, c1], 5.4 * u, collar);
    }
    if (o.badge) {
      const tx = tcx - 26 * u;
      const ty = chin + 0.46 * HH;
      const s = 22 * u;
      p.g.drawImage(T3.kit.lib.image(o.badge), tx - s * 1.1, ty - s * 1.1, s * 2.2, s * 2.2);
    }
  });
  if (o.hair) {
    const r = (A * Math.PI) / 180;
    const dy = chin - hipY;
    const moved = [-dy * Math.sin(r), dy * Math.cos(r) - dy];
    p.turned(A + (q.headTilt || 0), [X, chin], () => {
      const hc = chin - Hb;
      const crown = hc - Hb;
      const cap = ellipsePoints(X, hc, a * 1.0, Hb * 1.0, 190, 350, 0, 28);
      const fringe = curvePoints([X + a * 0.97, hc - 0.1 * Hb], [X, hc - 0.5 * Hb], [X - a * 0.97, hc - 0.1 * Hb], 10);
      p.poly([...cap, ...fringe], o.hair, 4 * u);
      p.ell(X, crown - 0.16 * Hb, 0.34 * a, 0.3 * Hb, o.hair, 4 * u);
      p.stroke([[X - 0.5 * a, crown - 0.02 * Hb], [X + 0.5 * a, crown - 0.02 * Hb]], 1.6 * u, mix(o.hair, '#ffffff', 0.35));
    }, moved);
  }
}

function build(kit, p) {
  const { hex } = T3.kit.lib;
  const outfit = {
    skin: hex(p.skin), headSize: p.head_size, hat: p.hat === 'none' ? null : p.hat, shoes: hex(p.shoes), pants: hex(p.pants),
    jacket: hex(p.color), belt: hex(p.belt), collar: hex(p.collar) || undefined, moustache: hex(p.moustache) || undefined,
    beard: hex(p.beard) || undefined, hair: hex(p.hair) || undefined, badge: p.badge || undefined, armWidth: p.arm_width || undefined,
  };
  const c = card(kit.scene, { contact: {}, res: p.res });
  const id = JSON.stringify(outfit);
  return {
    card: c,
    pose(camera, pos, pose = {}, { scale = 1, mirror = false } = {}) {
      c.place(camera, pos, scale, { tilt: p.tilt });
      const arms = {};
      for (const s of ['l', 'r']) {
        const a = pose.arms && pose.arms[s];
        if (!a) continue;
        const hand = a.world ? c.designAt(camera, a.world) : a.hand;
        arms[s] = { ...a, hand: mirror ? [T3.DESIGN.w - hand[0], hand[1]] : hand };
        delete arms[s].world;
      }
      const q = roundPose({ seed: p.seed, light: c.lightAngle(camera, mirror), ...pose, arms });
      c.paint(`${id}|${JSON.stringify(q)}`, (pen) => {
        drawFigure(pen, outfit, q);
        dress(pen, outfit, q, p.seed);
      }, { mirror });
      return c;
    },
  };
}
