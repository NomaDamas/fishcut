// Procedural textures and the seeded random source. Canvas text uses Pretendard, which boot waits for.
(function (T3) {
  const THREE = window.THREE;

  // Deterministic RNG so every render is identical
  function rng(seed = 1) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function canvas(w, h = w) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d')];
  }

  // soft radial sprite used for glows and sparks
  function glowTexture() {
    const [c, g] = canvas(128);
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.25, 'rgba(255,255,255,0.6)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  function canvasTex(w, h, draw) {
    const [c, g] = canvas(w, h);
    draw(g, w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 16;
    return t;
  }

  // Draws one line of text and returns its width. maxWidth measures real pixels, not characters: the line shrinks to fit.
  function text(g, s, x, y, size, weight = 800, color = '#1b2233', align = 'left', maxWidth = 0) {
    g.font = `${weight} ${size}px Pretendard`;
    const w = g.measureText(s).width;
    const fit = maxWidth > 0 && w > maxWidth ? size * (maxWidth / w) : size;
    if (fit !== size) g.font = `${weight} ${fit}px Pretendard`;
    g.fillStyle = color;
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    g.fillText(s, x, y);
    return fit !== size ? maxWidth : w;
  }

  Object.assign(T3, { rng, glowTexture, canvasTex, text });
})(window.Toon3D);
