// A small set of hand-painted surface textures drawn on seeded canvases, with seams painted in as dark tints.
// The world's ink pass only draws real geometry edges, so a surface gets its detail from here.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const cache = {};
  // Calls draw(g, w, h, r) once per name. r is the texture's own seeded random source, so the picture never depends on order.
  function painted(name, w, h, draw, { seed = 1 } = {}) {
    if (cache[name]) return cache[name];
    const THREE = window.THREE;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d', { willReadFrequently: true }), w, h, T3.rng(seed));
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    cache[name] = t;
    return t;
  }
  // A copy with its own repeat.
  function tiled(t, x, y) {
    const c = t.clone();
    c.repeat.set(x, y);
    c.needsUpdate = true;
    return c;
  }
  const { mix, shade } = T3.tintHelpers;
  const jitter = (r, c, k = 0.09) => shade(c, 1 + (r() * 2 - 1) * k);
  const speckle = (g, w, h, r, n, colors, size = 3) => {
    for (let i = 0; i < n; i++) {
      g.fillStyle = colors[Math.floor(r() * colors.length)];
      g.fillRect(r() * w, r() * h, 1 + r() * size, 1 + r() * size);
    }
  };

  // Laid stone: rows of uneven slabs, each its own tone, with dark tinted seams.
  const stoneSlabs = ({ base = '#cdbb98', seam = '#6d5f4a', rows = 7, name = 'slabs' } = {}) => painted(`${name}${base}`, 1024, 1024, (g, W, H, r) => {
    g.fillStyle = seam;
    g.fillRect(0, 0, W, H);
    const rh = H / rows;
    for (let row = 0; row < rows; row++) {
      let x = -r() * 120;
      while (x < W) {
        const w = 110 + r() * 170;
        const skew = (r() - 0.5) * 10;
        g.fillStyle = jitter(r, base);
        const tile = [[x + 4, row * rh + 4], [x + w - 4, row * rh + 4 + skew], [x + w - 4, row * rh + rh - 4 + skew], [x + 4, row * rh + rh - 4]];
        for (const dx of [0, x + w > W ? -W : 0]) {
          g.beginPath();
          tile.forEach(([px, py], i) => (i ? g.lineTo(px + dx, py) : g.moveTo(px + dx, py)));
          g.closePath();
          g.fill();
        }
        g.fillStyle = 'rgba(255,255,255,0.1)';
        g.fillRect(x + 8, row * rh + 8, w - 16, 7);
        // dry brush: soft blotches inside the slab
        for (let i = 0; i < 7; i++) {
          g.fillStyle = r() < 0.5 ? 'rgba(70,52,34,0.07)' : 'rgba(255,246,222,0.08)';
          g.beginPath();
          g.ellipse(x + 10 + r() * (w - 20), row * rh + 10 + r() * (rh - 20), 10 + r() * 34, 5 + r() * 16, r() * 3, 0, 7);
          g.fill();
        }
        x += w;
      }
    }
    speckle(g, W, H, r, 2200, ['rgba(60,48,36,0.16)', 'rgba(255,250,235,0.14)'], 4);
  });

  // Limewash with broad soft patches.
  const plaster = ({ base = '#efe6d2', name = 'plaster' } = {}) => painted(`${name}${base}`, 512, 512, (g, W, H, r) => {
    g.fillStyle = base;
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = r() < 0.5 ? 'rgba(120,100,70,0.06)' : 'rgba(255,255,255,0.09)';
      g.beginPath();
      g.ellipse(r() * W, r() * H, 30 + r() * 70, 18 + r() * 40, r() * 3, 0, 7);
      g.fill();
    }
    speckle(g, W, H, r, 500, ['rgba(90,70,50,0.12)'], 3);
  });

  // Rows of barrel tiles running with the slope (v), with near-black gaps.
  const tiles = ({ base = '#5b6b7e', cols = 10, rows = 10, name = 'tiles' } = {}) => painted(`${name}${base}`, 1024, 1024, (g, W, H, r) => {
    g.fillStyle = '#14161d';
    g.fillRect(0, 0, W, H);
    const cw = W / cols;
    const rh = H / rows;
    for (let c = 0; c < cols; c++) {
      const col = jitter(r, base, 0.07);
      const gr = g.createLinearGradient(c * cw, 0, (c + 1) * cw, 0);
      gr.addColorStop(0, shade(col, 0.72));
      gr.addColorStop(0.4, shade(col, 1.14));
      gr.addColorStop(1, shade(col, 0.78));
      g.fillStyle = gr;
      g.fillRect(c * cw + 4, 0, cw - 8, H);
      g.fillStyle = 'rgba(10,10,18,0.5)';
      for (let i = 0; i < rows; i++) g.fillRect(c * cw + 4, i * rh + (c % 2) * rh * 0.5, cw - 8, 5);
    }
    speckle(g, W, H, r, 800, ['rgba(255,255,255,0.05)', 'rgba(0,0,0,0.08)'], 3);
  });

  // Painted boards along u.
  const wood = ({ base = '#a8562e', boards = 6, name = 'wood' } = {}) => painted(`${name}${base}`, 512, 512, (g, W, H, r) => {
    const bh = H / boards;
    for (let b = 0; b < boards; b++) {
      g.fillStyle = jitter(r, base, 0.07);
      g.fillRect(0, b * bh, W, bh);
      g.strokeStyle = 'rgba(40,18,10,0.22)';
      g.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        const y = b * bh + r() * bh;
        g.beginPath();
        g.moveTo(0, y);
        g.bezierCurveTo(W * 0.3, y + 5 * (r() - 0.5), W * 0.7, y + 5 * (r() - 0.5), W, y);
        g.stroke();
      }
      g.fillStyle = 'rgba(25,12,8,0.75)';
      g.fillRect(0, b * bh, W, 3);
    }
  });

  // A stack of flat colour bands, for painted beams.
  const bands = ({ colors = ['#1f8d7c', '#f0e6c8', '#c23a2c', '#1d5f9e'], name = 'bands' } = {}) => painted(`${name}${colors.join('')}`, 64, 256, (g, W, H) => {
    const bh = H / colors.length;
    colors.forEach((c, i) => {
      g.fillStyle = c;
      g.fillRect(0, i * bh, W, bh);
      g.fillStyle = mix(c, '#14101c', 0.6);
      g.fillRect(0, i * bh, W, 4);
    });
  });

  Object.assign(T3, { painted, tiled, paintTex: { stoneSlabs, plaster, tiles, wood, bands } });
})(window.Toon3D);
