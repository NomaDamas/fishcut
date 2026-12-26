// 2D cartoon figures drawn with Canvas2D: a pen, bean heads, stick limbs, ink-dot hands, a small expression set, blinks and
// a walk cycle. Everything is a pure function of its arguments, so one pose always gives the same picture.
// The construction (superellipse head, thick-thin ring, painted crescent) is adapted from the MIT code named in ../LICENSE.
// Design space: 1000 x 1200 units, soles at y = 1150, body centred on x = 500. cards.js puts the drawing into the 3D world.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const DESIGN = { w: 1000, h: 1200, sole: 1150, cx: 500 };
  const INK = '#241726';
  const MOUTH = '#5a1e28';
  const WHITE = '#ffffff';
  const SKIN = '#ffe8d2';
  const HAIR = '#2a1f22'; // the back of the head when the outfit gives no hair
  const SH_SKIN = [0.97, 0.87, 0.86];
  const SH_CLOTH = [0.62, 0.64, 0.74];
  const TWO_PI = Math.PI * 2;

  const rad = (d) => (d * Math.PI) / 180;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const hex = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  const parse = (c) => {
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const mul = (c, m) => {
    const [r, g, b] = parse(c);
    return `#${hex(r * m[0])}${hex(g * m[1])}${hex(b * m[2])}`;
  };
  const shade = (c, k) => mul(c, [k, k, k]);
  const mix = (a, b, t) => {
    const A = parse(a);
    const B = parse(b);
    return `#${hex(A[0] + (B[0] - A[0]) * t)}${hex(A[1] + (B[1] - A[1]) * t)}${hex(A[2] + (B[2] - A[2]) * t)}`;
  };
  // deterministic per-figure value in [0, 1)
  const rnd = (seed, k) => {
    const x = Math.sin(seed * 127.1 + k * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const about = (q, a, c) => [c[0] + (q[0] - c[0]) * Math.cos(a) - (q[1] - c[1]) * Math.sin(a), c[1] + (q[0] - c[0]) * Math.sin(a) + (q[1] - c[1]) * Math.cos(a)];
  // a quadratic curve from a through k to b, as a polyline
  const curve = (a, k, b, n = 12) => {
    const c = [2 * k[0] - (a[0] + b[0]) / 2, 2 * k[1] - (a[1] + b[1]) / 2];
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const s = 1 - t;
      out.push([s * s * a[0] + 2 * s * t * c[0] + t * t * b[0], s * s * a[1] + 2 * s * t * c[1] + t * t * b[1]]);
    }
    return out;
  };

  class Pen {
    constructor(g) {
      this.g = g;
    }
    path(pts, close = false) {
      const g = this.g;
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      if (close) g.closePath();
    }
    fill(pts, color) {
      this.path(pts, true);
      this.g.fillStyle = color;
      this.g.fill();
    }
    // a filled shape with an even ink line; fill null draws the line only
    poly(pts, fill, w = 0, ink = INK) {
      const g = this.g;
      this.path(pts, true);
      if (fill) {
        g.fillStyle = fill;
        g.fill();
      }
      if (w) {
        g.lineWidth = w;
        g.strokeStyle = ink;
        g.lineJoin = 'round';
        g.stroke();
      }
    }
    ell(cx, cy, rx, ry, fill, w = 0, a0 = 0, a1 = 360, rot = 0) {
      this.poly(ellipse(cx, cy, rx, ry, a0, a1, rot), fill, w);
    }
    stroke(pts, w, color = INK) {
      const g = this.g;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      this.path(pts);
      g.strokeStyle = color;
      g.lineWidth = w;
      g.stroke();
    }
    arc(cx, cy, rx, ry, a0, a1, w, color = INK) {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const a = rad(a0 + ((a1 - a0) * i) / 24);
        pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
      }
      this.stroke(pts, w, color);
    }
    dot(cx, cy, r, color = INK) {
      const g = this.g;
      g.beginPath();
      g.arc(cx, cy, r, 0, TWO_PI);
      g.fillStyle = color;
      g.fill();
    }
    // tapered stroke, thick end at a: brows, moustache halves
    taper(a, b, wa, wb, color = INK) {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l;
      const ny = dx / l;
      this.fill([[a[0] + (nx * wa) / 2, a[1] + (ny * wa) / 2], [b[0] + (nx * wb) / 2, b[1] + (ny * wb) / 2], [b[0] - (nx * wb) / 2, b[1] - (ny * wb) / 2], [a[0] - (nx * wa) / 2, a[1] - (ny * wa) / 2]], color);
      this.dot(a[0], a[1], wa / 2, color);
      this.dot(b[0], b[1], wb / 2, color);
    }
    clip(pts, fn) {
      const g = this.g;
      g.save();
      this.path(pts, true);
      g.clip();
      fn();
      g.restore();
    }
    // run fn with the drawing rotated by deg about c, then shifted by off
    turned(deg, c, fn, off = [0, 0]) {
      const g = this.g;
      if (!deg && !off[0] && !off[1]) {
        fn();
        return;
      }
      g.save();
      g.translate(c[0] + off[0], c[1] + off[1]);
      g.rotate(rad(deg));
      g.translate(-c[0], -c[1]);
      fn();
      g.restore();
    }
    // flat fill with a soft crescent on the side away from the light (light = canvas angle the light comes from)
    crescent(pts, base, shadow, light, R, shift = 0.45) {
      const g = this.g;
      const [cx, cy] = centre(pts);
      const gx = cx + Math.cos(light) * shift * R;
      const gy = cy + Math.sin(light) * shift * R;
      const gr = g.createRadialGradient(gx, gy, 0, gx, gy, 1.25 * R);
      gr.addColorStop(0, base);
      gr.addColorStop(0.84, base);
      gr.addColorStop(1, shadow);
      this.fill(pts, gr);
    }
    // broad gradient along the light: lit edge = base, far edge = shadow
    grad(pts, base, shadow, light, flat = 0.22) {
      const g = this.g;
      const dx = Math.cos(light);
      const dy = Math.sin(light);
      const [cx, cy] = centre(pts);
      let lo = Infinity;
      let hi = -Infinity;
      for (const [x, y] of pts) {
        const d = (x - cx) * dx + (y - cy) * dy;
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
      const gr = g.createLinearGradient(cx + dx * hi, cy + dy * hi, cx + dx * lo, cy + dy * lo);
      gr.addColorStop(0, base);
      gr.addColorStop(flat, base);
      gr.addColorStop(1, shadow);
      this.fill(pts, gr);
    }
    // a closed contour's ink line, thickest toward angle `thick`: w(a) = w0 (1 + k cos(a - thick))
    ring(pts, w0, thick, k = 0.5, color = INK) {
      const n = pts.length;
      const [cx, cy] = centre(pts);
      const out = [];
      const inn = [];
      pts.forEach((q, i) => {
        const a = pts[(i + n - 1) % n];
        const b = pts[(i + 1) % n];
        let nx = b[1] - a[1];
        let ny = a[0] - b[0];
        const l = Math.hypot(nx, ny) || 1;
        nx /= l;
        ny /= l;
        const h = 0.5 * w0 * (1 + k * Math.cos(Math.atan2(q[1] - cy, q[0] - cx) - thick));
        out.push([q[0] + nx * h, q[1] + ny * h]);
        inn.push([q[0] - nx * h, q[1] - ny * h]);
      });
      const g = this.g;
      g.beginPath();
      for (const r of [out, inn.reverse()]) {
        r.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.closePath();
      }
      g.fillStyle = color;
      g.fill('evenodd');
    }
  }

  function centre(pts) {
    let cx = 0;
    let cy = 0;
    for (const [x, y] of pts) {
      cx += x / pts.length;
      cy += y / pts.length;
    }
    return [cx, cy];
  }

  function ellipse(cx, cy, rx, ry, a0 = 0, a1 = 360, rot = 0, n = 48) {
    const r = rad(rot);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = rad(a0 + ((a1 - a0) * i) / n);
      const x = rx * Math.cos(a);
      const y = ry * Math.sin(a);
      pts.push([cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)]);
    }
    return pts;
  }

  // Superellipse bean: its own exponents for the top and the bottom, an egg taper, a one-side bulge and a soft wobble.
  // Points run right, down, left, up: clockwise on screen, which ring() relies on.
  function bean(cx, cy, B, n = 72) {
    const ph = [rnd(B.seed, 11), rnd(B.seed, 12), rnd(B.seed, 13)].map((v) => v * TWO_PI);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = (i / n) * TWO_PI;
      const c = Math.cos(t);
      const s = Math.sin(t);
      const e = 2 / (s < 0 ? B.nTop : B.nBot);
      let X = Math.sign(c) * Math.abs(c) ** e;
      const Y = Math.sign(s) * Math.abs(s) ** e;
      X *= (1 + B.egg * Y) * (1 + B.asym * Math.sign(X));
      const r = 1 + B.noise * (Math.cos(2 * t + ph[0]) + 0.7 * Math.cos(3 * t + ph[1]) + 0.5 * Math.cos(4 * t + ph[2]));
      const x = B.a * X * r;
      const y = B.b * Y * r;
      pts.push([cx + x * Math.cos(B.rot) - y * Math.sin(B.rot), cy + x * Math.sin(B.rot) + y * Math.cos(B.rot)]);
    }
    return pts;
  }

  // Wider than tall, a slightly pointed crown, a fuller jaw, a chin taper and a bulge toward the facing side.
  const headShape = (seed, a, facing) => ({
    a,
    b: a * (0.94 + 0.08 * (rnd(seed, 1) - 0.5)),
    nTop: 1.75 + 0.3 * (rnd(seed, 2) - 0.5),
    nBot: 2.3 + 0.3 * (rnd(seed, 3) - 0.5),
    egg: -0.12 + 0.06 * (rnd(seed, 4) - 0.5),
    asym: (0.06 + 0.04 * rnd(seed, 5)) * (facing || (rnd(seed, 6) < 0.5 ? -1 : 1)),
    rot: rad(6 * (rnd(seed, 7) - 0.5)),
    noise: 0.006,
    seed,
  });

  // thickest line: away from the light, pulled toward the ground
  const thickSide = (light) => Math.atan2(-Math.sin(light) + 0.8, -Math.cos(light));
  const DEFAULT_LIGHT = rad(-120);

  // ---------- faces ----------
  // eyes, brows [inner, outer] offset in u (+ = down), mouth
  const FACES = {
    neutral: { eye: 'lid', brow: [0, -1], mouth: 'dash' },
    stern: { eye: 'lid', brow: [3, -2], mouth: 'frown' },
    angry: { eye: 'dot', brow: [8, -5], mouth: 'teeth' },
    smile: { eye: 'dot', brow: [0, -1], mouth: 'smirk' },
    grin: { eye: 'happy', brow: [-3, -3], mouth: 'grin' },
    shock: { eye: 'shock', brow: [-7, -6], mouth: 'O' },
    strain: { eye: 'squeeze', brow: [7, -3], mouth: 'teeth' },
    nervous: { eye: 'small', brow: [-3, 2], mouth: 'wave', sweat: true },
  };
  const eyeFor = (kind, lid) => {
    if (lid >= 1 && kind !== 'happy' && kind !== 'squeeze') return 'dash';
    if (lid > 0) return kind === 'dot' || kind === 'small' ? 'lid' : kind === 'lid' ? 'slit' : kind === 'shock' ? 'half' : kind;
    return kind;
  };

  function eye(p, kind, x, y, u, side, look, skin) {
    const lx = x + look * 3 * u;
    const lw = 3.8 * u;
    switch (kind) {
      case 'dot': p.ell(lx, y, 3.8 * u, 5.5 * u, INK); break;
      case 'small': p.ell(lx, y, 3 * u, 4.4 * u, INK); break;
      case 'lid':
        p.ell(lx, y - u, 7 * u, 6 * u, INK, 0, 0, 180);
        p.stroke([[x - 9 * u, y - u], [x + 9 * u, y - u]], lw);
        break;
      case 'slit':
        p.ell(lx, y, 7 * u, 2.6 * u, INK, 0, 0, 180);
        p.stroke([[x - 9 * u, y], [x + 9 * u, y]], lw);
        break;
      case 'happy': p.arc(x, y + 3 * u, 8 * u, 6 * u, 200, 340, lw); break;
      case 'dash': p.stroke([[x - 8.5 * u, y], [x + 8.5 * u, y]], lw); break;
      case 'squeeze': p.stroke([[x + 6 * u * side, y - 5 * u], [x - 6 * u * side, y], [x + 6 * u * side, y + 5 * u]], lw); break;
      default:
        p.ell(x, y, 11 * u, 11 * u, WHITE, 2.6 * u);
        p.dot(lx - side * 1.5 * u, y + 1.5 * u, 3 * u);
        if (kind === 'half') {
          p.ell(x, y, 11 * u, 11 * u, skin, 0, 180, 360);
          p.stroke([[x - 11 * u, y], [x + 11 * u, y]], 2.6 * u);
        }
    }
  }

  function mouth(p, kind, x, y, u, k = 1) {
    const w = 4 * u;
    switch (kind) {
      case 'dash': p.stroke([[x - 5.5 * u * k, y], [x + 5.5 * u * k, y - 0.8 * u]], w); break;
      case 'frown': p.arc(x, y + 3 * u, 6.5 * u * k, 3.5 * u, 200, 340, w); break;
      case 'smirk': p.arc(x + u, y - 3 * u, 7 * u * k, 4 * u, 10, 150, w); break;
      case 'grin':
        p.ell(x, y - u, 12 * u * k, 8 * u, MOUTH, 0, 0, 180);
        p.fill([[x - 11 * u * k, y - u], [x + 11 * u * k, y - u], [x + 10 * u * k, y + 2 * u], [x - 10 * u * k, y + 2 * u]], WHITE);
        p.ell(x, y - u, 12 * u * k, 8 * u, null, 3 * u, 0, 180);
        break;
      case 'O': p.ell(x, y + 2 * u, 9 * u * k, 11 * u, MOUTH, 3.2 * u); break;
      case 'wave': {
        const s = [];
        for (let i = 0; i <= 12; i++) s.push([x - 9 * u * k + i * 1.5 * u * k, y + 1.5 * u * Math.sin(i * 1.3)]);
        p.stroke(s, 3 * u);
        break;
      }
      default:
        p.poly([[x - 12 * u * k, y - 4 * u], [x + 12 * u * k, y - 4 * u], [x + 11 * u * k, y + 4 * u], [x - 11 * u * k, y + 4 * u]], WHITE, 3 * u);
        for (const j of [-1, 0, 1]) p.stroke([[x + j * 6 * u * k, y - 4 * u], [x + j * 6 * u * k, y + 4 * u]], 1.5 * u);
    }
  }

  function faceFront(p, cx, cy, W, F, facing, look, lid, brim, skin, o) {
    const u = W / 100;
    const fx = cx + 7 * u * facing;
    const gap = (F.eye === 'shock' ? 12 : 13) * u;
    for (const side of [-1, 1]) {
      const x = fx + side * gap;
      const kind = eyeFor(F.eye, lid);
      eye(p, kind, x, cy, u, side, look, skin);
      const by = cy - (brim ? 16 : 20) * u;
      if (kind === 'shock' || kind === 'half') p.arc(x, by - 4 * u, 9 * u, 3 * u, 200, 340, 4 * u);
      else p.taper([x - side * 8.5 * u, by + F.brow[0] * u], [x + side * 8.5 * u, by + F.brow[1] * u], 5 * u, 2.5 * u);
    }
    const mx = cx + 8 * u * facing;
    const my = cy + 20 * u;
    mouth(p, F.mouth, mx, my, u);
    if (o.moustache) for (const s of [-1, 1]) p.taper([mx + s * 1.5 * u, cy + 12.5 * u], [mx + s * 15 * u, cy + 15 * u], 4.5 * u, 1.6 * u, o.moustache);
    if (o.beard) p.taper([mx, cy + 29 * u], [mx + 1.5 * u * facing, cy + 44 * u], 8 * u, 2.5 * u, o.beard);
    if (F.sweat) p.ell(cx + 40 * u * (facing || 1), cy - 22 * u, 3 * u, 5 * u, '#9fd4ff', 2 * u);
  }

  function faceSide(p, hx, hy, W, F, lid, brim, skin, o) {
    const u = W / 100;
    const ex = hx + 27 * u;
    const kind = eyeFor(F.eye, lid);
    eye(p, kind, ex, hy, u, 1, 0.6, skin);
    const by = hy - (brim ? 16 : 20) * u;
    if (kind === 'shock' || kind === 'half') p.arc(ex, by - 4 * u, 9 * u, 3 * u, 200, 340, 4 * u);
    else p.taper([ex + 8 * u, by + F.brow[0] * u], [ex - 7 * u, by - u + F.brow[1] * u], 5 * u, 2.5 * u);
    p.stroke([[hx + 44 * u, hy + 4 * u], [hx + 47.5 * u, hy + 9 * u], [hx + 43 * u, hy + 10 * u]], 3 * u);
    mouth(p, F.mouth, hx + 33 * u, hy + 21 * u, u, 0.62);
    if (o.moustache) p.taper([hx + 41 * u, hy + 13.5 * u], [hx + 25 * u, hy + 16 * u], 4.5 * u, 1.6 * u, o.moustache);
    if (o.beard) p.taper([hx + 34 * u, hy + 29 * u], [hx + 38 * u, hy + 44 * u], 8 * u, 2.5 * u, o.beard);
    if (F.sweat) p.ell(hx - 30 * u, hy - 24 * u, 3 * u, 5 * u, '#9fd4ff', 2 * u);
  }

  // ---------- hats: { brim: bool, draw(p, ctx) }. Add to this table for another outfit. ----------
  const HATS = {
    // A wide flat brim that sits low on the head, a straight crown, and a chin string of beads. Fine horsehair is see-through:
    // the brim is drawn at partial alpha, so the head and crown show through it on the canvas. Outside the head the same
    // alpha still passes the card's cut-out, where it reads as a solid dark brim.
    gat: {
      brim: true,
      // the head stops at the brim: the crown holds only a topknot, so no skull shows above it
      headClip({ cx, crown, HH, u }) {
        const by = crown + 0.3 * HH;
        return [...ellipse(cx, by, 92 * u, 0.1 * HH, 180, 360, 0, 32), [cx + 300 * u, by], [cx + 300 * u, crown + 3 * HH], [cx - 300 * u, crown + 3 * HH], [cx - 300 * u, by]];
      },
      draw(p, { cx, crown, HH, u, o, light, thick, ow, side, back }) {
        const color = o.hatColor || '#2a2732';
        const lit = mix(color, '#7d88a0', 0.4);
        const by = crown + 0.3 * HH;
        const ht = 0.56 * HH;
        const bw = 25 * u;
        const tw = 21 * u;
        const x0 = cx + (side ? 3 * u : 0);
        const beads = o.hatBeads === undefined ? '#e0a94a' : o.hatBeads;
        if (beads && !back) {
          // one string falls past each cheek and the two meet on the chest
          const meet = [cx + (side ? 16 * u : 0), crown + HH * 1.2];
          for (const s of side ? [1] : [-1, 1]) {
            const line = curve([cx + s * 48 * u, by + 3 * u], [cx + s * 40 * u, crown + HH * 0.8], meet, 16);
            p.stroke(line, 1.5 * u, INK);
            for (let i = 7; i < line.length; i += 2) p.ell(line[i][0], line[i][1], 2.2 * u, 2.2 * u, beads, 0.8 * u);
          }
        }
        const body = [[x0 - bw, by], [x0 - tw, by - ht], [x0 + tw, by - ht], [x0 + bw, by]];
        p.grad(body, lit, color, light, 0.1);
        p.poly(body, null, ow * 0.8);
        p.ell(x0, by - ht, tw, 3.2 * u, shade(lit, 1.2), ow * 0.45);
        p.stroke([[x0 - bw + 0.5 * u, by - 0.1 * HH], [x0 + bw - 0.5 * u, by - 0.1 * HH]], 3.2 * u, mix(color, '#14101c', 0.5));
        const rx = 92 * u;
        const ry = 0.1 * HH;
        const brim = ellipse(cx, by, rx, ry, 0, 360, 0, 72);
        p.g.save();
        p.g.globalAlpha = 0.74;
        p.crescent(brim, lit, color, light, rx * 0.95, 0.3);
        p.g.restore();
        p.ring(brim, ow * 0.62, thick, 0.45);
        for (const k of [0.42, 0.66, 0.86]) p.arc(cx, by, rx * k, ry * k, 195, 345, 1 * u, mix(lit, '#d4dcec', 0.45));
      },
    },
  };

  // ---------- figures ----------
  const BUILD = { head: 118, torso: 1.1, legs: 1.4, torsoW: 0.8 };
  const ROBE_HEM = 0.58; // head heights of leg left below a robe
  const ARM_WIDTH = 5.2; // the stick arm in u (a hundredth of the head width); outfit.armWidth changes it

  // One walking leg in the side view: the stance foot slides back at walking speed, the swing foot follows a cycloid.
  function stride(phase, S, lift) {
    const c = ((phase % 1) + 1) % 1;
    if (c < 0.5) {
      const s = c / 0.5;
      return { x: S / 2 - S * s, h: 0, stance: true, s };
    }
    const s = (c - 0.5) / 0.5;
    return { x: -S / 2 + S * s - (S / Math.PI) * Math.sin(TWO_PI * s), h: lift * Math.sin(Math.PI * s), stance: false, s };
  }
  // two-bone knee, bending toward +x
  function knee(hip, ank, l1, l2) {
    const dx = ank[0] - hip[0];
    const dy = ank[1] - hip[1];
    const d = clamp(Math.hypot(dx, dy), 1, l1 + l2 - 0.01);
    const A = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
    const k = Math.atan2(dy, dx) - A;
    return [hip[0] + l1 * Math.cos(k), hip[1] + l1 * Math.sin(k)];
  }

  // Draws one figure into the design space. pose:
  //   expr, blink (0 open .. 1 shut), look (-1..1), facing (-1, 0, 1), view ('front' | 'side' | 'back', side faces +x;
  //   back has no face, the head in outfit.hair, and ignores facing),
  //   walk (phase 0..1 or null), lean and headTilt (degrees), stance (feet spread, 1 = natural), feet ([lx, rx] offsets in u),
  //   arms: { l, r }, each undefined to hang or { hand: [x, y], front: bool, bend } in design units,
  //   light (canvas angle the light comes from), seed (head shape).
  function drawFigure(p, o, pose = {}) {
    const { expr = 'neutral', blink = 0, look = 0, facing: turned = 0, view = 'front', walk = null, lean = 0, headTilt = 0, stance = 1, feet = [0, 0], arms = {}, light = DEFAULT_LIGHT, seed = 1 } = pose;
    const side = view === 'side';
    const back = view === 'back';
    const facing = back ? 0 : turned;
    const F = FACES[expr] || FACES.neutral;
    const skin = o.skin || SKIN;
    const H = headShape(seed, o.headSize || BUILD.head, side ? 1 : facing);
    if (side) H.asym = 0.12;
    const W = 2 * H.a;
    const HH = 2 * H.b;
    const u = W / 100;
    const { cx: X, sole } = DESIGN;
    const thick = thickSide(light);
    const ow = 5 * u;
    const robe = o.robe || null;
    const body = robe ? robe.color : o.jacket || '#6d86b8';
    const legColor = mix(o.pants || '#3b3f52', INK, 0.55);
    const armColor = mix(body, INK, 0.5);
    // the stick arm and its hand, in u; armWidth widens both together
    const armW = (o.armWidth || ARM_WIDTH) * u;
    const handR = (o.armWidth ? (5.5 * o.armWidth) / ARM_WIDTH : 5.5) * u;
    const footColor = o.shoes || INK;
    const legW = 5.8 * u;
    const footW = 7.5 * u;
    const tall = (1 + BUILD.torso + BUILD.legs) * HH;
    const moving = walk !== null;
    const ph = moving ? walk : 0;
    const bob = moving && !side ? 0.025 * tall * Math.cos(2 * TWO_PI * ph) : 0;

    // ---- legs: not turned by the lean, feet stay planted ----
    const ankY = sole - 4 * u;
    const legLen = (BUILD.legs + 0.12) * HH - 4 * u;
    let hipY = sole - BUILD.legs * HH + bob - 0.12 * HH;
    const foot = (a, b) => {
      if (footColor !== INK) p.stroke([a, b], footW + 3, INK);
      p.stroke([a, b], footW, footColor);
    };
    if (side) {
      const S = 330;
      const near = moving ? stride(ph, S, 40) : { x: 40, h: 0, stance: true, s: 0.5 };
      const far = moving ? stride(ph + 0.5, S, 40) : { x: -40, h: 0, stance: true, s: 0.5 };
      const planted = near.stance ? near : far;
      const L = legLen * (1 - 0.035 * Math.sin(Math.PI * planted.s));
      hipY = ankY - Math.sqrt(Math.max(1, L * L - planted.x * planted.x));
      for (const [leg, color] of [[far, mix(legColor, INK, 0.45)], [near, legColor]]) {
        const ank = [X + leg.x, ankY - leg.h];
        const hip = [X, hipY];
        p.stroke([hip, knee(hip, ank, legLen / 2, legLen / 2), ank], legW, color);
        foot(ank, [ank[0] + 13 * u, ank[1] + 0.5 * u]);
      }
    } else {
      const lift = moving ? 60 : 0;
      for (const [s, off, shift] of [[-1, 0, feet[0]], [1, 0.5, feet[1]]]) {
        const up = Math.max(0, Math.sin(TWO_PI * (ph + off))) * lift;
        const hx = X + s * 15 * u;
        const fx = X + s * 22 * u * stance + shift * u;
        const fy = ankY - up;
        const k = [(hx + fx) / 2 + s * (1.5 * u + up * 0.16), (hipY + fy) / 2 - up * 0.08];
        p.stroke(curve([hx, hipY], k, [fx, fy]), legW, legColor);
        foot([fx - s * 3 * u, fy], [fx + s * 13 * u, fy + 0.5 * u]);
      }
    }

    // ---- the upper body turns about the hips ----
    const sway = moving && !side ? 1.6 * Math.sin(TWO_PI * ph) : 0;
    const A = lean + sway;
    const pivot = [X, hipY];
    const bottom = hipY + 0.12 * HH;
    const chin = bottom - BUILD.torso * HH;
    const hc = chin - H.b;
    const crown = hc - H.b;
    const tcx = X + 3 * u * (side ? 1 : facing);
    const T = {
      a: ((BUILD.torsoW * (side ? 0.85 : 1)) / 2) * W / 1.06,
      b: 0.5 * (bottom - (chin - 0.25 * HH)),
      nTop: 2.2,
      nBot: 2.6,
      egg: 0.12,
      asym: 0.04 * (side ? 1 : facing),
      rot: 0,
      noise: 0.006,
      seed: seed + 7,
    };
    const shoulder = (s) => about([tcx + s * 0.85 * T.a, chin + 0.12 * HH], rad(A), pivot);
    // Sleeves and stick arms share one path: shoulder, a bent middle, the hand.
    const armPath = (s, a) => {
      const S = shoulder(s);
      if (a && a.hand) {
        const mid = [(S[0] + a.hand[0]) / 2, (S[1] + a.hand[1]) / 2];
        const dx = a.hand[0] - S[0];
        const dy = a.hand[1] - S[1];
        const l = Math.hypot(dx, dy) || 1;
        const bend = (a.bend === undefined ? 0.16 : a.bend) * l;
        return [S, [mid[0] - (dy / l) * bend * s, mid[1] + (dx / l) * bend * s], a.hand];
      }
      const swing = moving ? Math.sin(TWO_PI * ph) * (s > 0 ? 1 : -1) : 0;
      const ex = S[0] + s * 0.3 * T.a + (side ? swing * 16 * u : s * 4 * u);
      const hx = ex + (side ? swing * 20 * u : s * 3 * u + s * swing * 4 * u);
      return [S, [ex, S[1] + 0.48 * HH], [hx, S[1] + 0.94 * HH - Math.abs(swing) * 6 * u]];
    };
    const drawArm = (s, a) => {
      const [S, M, E] = armPath(s, a);
      if (robe) {
        // A wide sleeve to the middle of the forearm, sagging at the cuff; the stick arm and the ink hand come out of it.
        const k = robe.sleeveLength || 0.6;
        const cuff = [S[0] + (E[0] - S[0]) * k, S[1] + (E[1] - S[1]) * k];
        const m = [S[0] + (M[0] - S[0]) * k, S[1] + (M[1] - S[1]) * k];
        const line = curve(S, m, cuff, 12);
        p.stroke(curve(M, [(M[0] + E[0]) / 2, (M[1] + E[1]) / 2], E, 4), armW, armColor);
        p.stroke([cuff, E], armW, armColor);
        p.dot(E[0], E[1], handR);
        const w = (robe.sleeve || 20) * u;
        const top = [];
        const low = [];
        line.forEach(([x, y], i) => {
          const b = line[Math.min(i + 1, line.length - 1)];
          const c = line[Math.max(i - 1, 0)];
          const l = Math.hypot(b[0] - c[0], b[1] - c[1]) || 1;
          // the normal that points up the screen, so the sag below always goes on the lower edge
          const flip = b[0] - c[0] < 0 ? -1 : 1;
          const nx = (flip * (b[1] - c[1])) / l;
          const ny = (-flip * (b[0] - c[0])) / l;
          const t = i / (line.length - 1);
          top.push([x + nx * w * 0.34, y + ny * w * 0.34]);
          low.push([x - nx * w * 0.34, y - ny * w * 0.34 + w * 0.72 * t * t]);
        });
        const sleeve = [...top, ...low.reverse()];
        p.grad(sleeve, shade(robe.color, 1.05), mul(robe.color, SH_CLOTH), light, 0.3);
        p.poly(sleeve, null, ow * 0.72);
      } else {
        p.stroke(curve(S, M, E), armW, armColor);
        p.dot(E[0], E[1], handR);
      }
    };
    const behind = (a) => !(a && a.front);
    if (behind(arms.l)) drawArm(-1, arms.l);
    if (behind(arms.r)) drawArm(1, arms.r);

    p.turned(A, pivot, () => {
      if (robe) {
        const hem = sole - ROBE_HEM * HH + (hipY - (sole - BUILD.legs * HH - 0.12 * HH)) * 0.4;
        const top = chin - 0.2 * HH;
        const R = { a: 0.37 * W, b: 0.5 * (hem - top), nTop: 2.1, nBot: 3.6, egg: 0.13, asym: 0.03 * facing, rot: 0, noise: 0.005, seed: seed + 9 };
        const pts = bean(tcx, top + R.b, R);
        p.grad(pts, robe.color, mul(robe.color, SH_CLOTH), light);
        p.clip(pts, () => {
          const y0 = chin + 0.04 * HH;
          const cross = tcx + 7 * u * (side ? 1 : facing);
          // the overlap closes across the chest; the white collar band follows it
          if (!side && !back) {
            const collar = robe.collar || '#f6f1e4';
            p.stroke([[cross - 16 * u, y0 - 0.12 * HH], [cross + 13 * u, y0 + 0.36 * HH]], 8 * u, INK);
            p.stroke([[cross + 16 * u, y0 - 0.12 * HH], [cross - 2 * u, y0 + 0.18 * HH]], 8 * u, INK);
            p.stroke([[cross - 16 * u, y0 - 0.12 * HH], [cross + 13 * u, y0 + 0.36 * HH]], 5.4 * u, collar);
            p.stroke([[cross + 16 * u, y0 - 0.12 * HH], [cross - 2 * u, y0 + 0.18 * HH]], 5.4 * u, collar);
            p.stroke([[cross + 13 * u, y0 + 0.36 * HH], [cross + 9 * u, hem + 10 * u]], 1.8 * u, mix(robe.color, INK, 0.7));
          }
          p.stroke([[tcx - 0.6 * W, hem - 7 * u], [tcx + 0.6 * W, hem - 7 * u]], 7 * u, shade(robe.color, 0.74));
          // a thin cord at the chest
          if (robe.belt !== null) {
            const by = y0 + 0.5 * HH;
            p.stroke([[tcx - W, by], [tcx + W, by]], 3.2 * u, robe.belt || '#7a2230');
          }
        });
        if (robe.belt !== null && !side && !back) {
          const by = chin + 0.54 * HH;
          const kx = tcx - 10 * u * (facing || 1);
          p.ell(kx, by, 3.6 * u, 3 * u, robe.belt || '#7a2230', 1.6 * u);
          for (const s of [-1, 1]) p.stroke([[kx, by], [kx + s * 4 * u, by + 0.55 * HH]], 2.6 * u, robe.belt || '#7a2230');
        }
        p.ring(pts, ow, thick);
      } else {
        const pts = bean(tcx, bottom - T.b, T);
        p.grad(pts, body, mul(body, SH_CLOTH), light);
        if (o.buttons && !back) p.clip(pts, () => {
          for (let i = 0; i < 4; i++) p.dot(tcx + 2 * u * facing, chin + 0.12 * HH + i * 0.2 * HH, 2.4 * u, o.buttons);
        });
        p.ring(pts, ow, thick);
      }
    });

    if (!behind(arms.l)) drawArm(-1, arms.l);
    if (!behind(arms.r)) drawArm(1, arms.r);

    // ---- the head turns with the body, plus its own tilt about the chin ----
    const moved = about([X, chin], rad(A), pivot);
    p.turned(A + headTilt, [X, chin], () => {
      const pts = bean(X, hc, H);
      const hat = o.hat ? HATS[o.hat] : null;
      const top = back ? o.hair || HAIR : skin;
      const head = () => {
        p.crescent(pts, top, mul(top, back ? SH_CLOTH : SH_SKIN), light, H.a);
        p.ring(pts, ow, thick);
      };
      if (hat && hat.headClip) p.clip(hat.headClip({ cx: X, crown, HH, u }), head);
      else head();
      if (side) faceSide(p, X, hc, W, F, blink, !!(hat && hat.brim), skin, o);
      else if (!back) faceFront(p, X, hc, W, F, facing, look, blink, !!(hat && hat.brim), skin, o);
      if (hat) hat.draw(p, { cx: X, crown, W, HH, u, o, light, thick, ow, side, back });
    }, [moved[0] - X, moved[1] - chin]);
  }

  // ---------- time ----------
  // Eyelid 0 open .. 1 shut at time t: a 4-frame blink (half, shut, shut, half) every 0.5 to 2.3 seconds, from the seed and t alone.
  function blinkAt(t, seed = 1, fps = 30) {
    const LID = [0.5, 1, 1, 0.5];
    const f = Math.round(t * fps);
    let s = Math.round((-2 * fps) * rnd(seed, 9));
    for (let n = 0; s <= f && n < 2000; n++) {
      const k = f - s;
      if (k >= 0 && k < 4) return LID[k];
      s += Math.round(fps * (0.5 + 1.8 * rnd(seed * 31 + n, 13)));
    }
    return 0;
  }
  const walkPhase = (t, hz = 1, offset = 0) => (((t * hz + offset) % 1) + 1) % 1;

  // Rounds a pose to the steps the drawing can show, so equal poses share one picture and the key names it exactly.
  const QUANT = 120;
  const roundPose = (v) => {
    if (typeof v === 'number') return Math.round(v * QUANT) / QUANT;
    if (Array.isArray(v)) return v.map(roundPose);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = roundPose(v[k]);
      return out;
    }
    return v;
  };

  Object.assign(T3, {
    Pen, DESIGN, INK2D: INK, FIGURE_FACES: FACES, HATS, drawFigure, blinkAt, walkPhase, roundPose, beanPoints: bean, ellipsePoints: ellipse, curvePoints: curve,
    tintHelpers: { mul, shade, mix },
  });
})(window.Toon3D);
