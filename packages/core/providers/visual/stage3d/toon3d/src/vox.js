// The voxel cast: three characters that share one block language (flat-coloured boxes, no textures, small emissive glyphs),
// and the block lighting they share with the room in vox_room.js. Read as Toon3D.vox.
// Each maker returns { root, set(state), height, width }. root stands on y = 0 and faces +z. set() is a pure function of its
// arguments, so a shot stays a function of t. No randomness except seeded tables built once at load.
// Toon3D.cast (vox_cast.js) wraps these makers for the kit and the continuity check; a shot can also call them directly.
window.Toon3D = window.Toon3D || {};
window.Toon3D.vox = (function () {
  const THREE = window.THREE;

  // A tiny seeded generator: scenes take no clock or unseeded randomness.
  function seeded(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let x = Math.imul(s ^ (s >>> 15), 1 | s);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }

  const linear = (hex) => {
    const c = new THREE.Color(hex);
    return [c.r, c.g, c.b];
  };

  // ---------- geometry ----------
  // Collects quads with per-face normals and per-vertex colours into one BufferGeometry.
  class Blocks {
    constructor() {
      this.pos = [];
      this.nor = [];
      this.col = [];
      this.idx = [];
    }

    // shade, when given, is one multiplier per corner: the baked voxel AO.
    quad(a, b, c, d, n, rgb, shade = null) {
      const base = this.pos.length / 3;
      [a, b, c, d].forEach((p, i) => {
        const k = shade ? shade[i] : 1;
        this.pos.push(p[0], p[1], p[2]);
        this.nor.push(n[0], n[1], n[2]);
        this.col.push(rgb[0] * k, rgb[1] * k, rgb[2] * k);
      });
      this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }

    // skip names faces to leave out: px, nx, py, ny, pz, nz
    // normal, when given, replaces every face normal: stepped geometry can then shade like the smooth form under it.
    box(x0, y0, z0, x1, y1, z1, hex, skip = '', normal = null) {
      const base = Array.isArray(hex) ? hex : linear(hex);
      const n = (face) => normal || face;
      // faceTint paints a face apart by direction, for forms that must separate in dim light whatever the rig does
      const c = (face) => (this.faceTint && this.faceTint[face] ? base.map((v, i) => v * this.faceTint[face][i]) : base);
      if (!skip.includes('pz')) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], n([0, 0, 1]), c('pz'));
      if (!skip.includes('nz')) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], n([0, 0, -1]), c('nz'));
      if (!skip.includes('px')) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], n([1, 0, 0]), c('px'));
      if (!skip.includes('nx')) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], n([-1, 0, 0]), c('nx'));
      if (!skip.includes('py')) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], n([0, 1, 0]), c('py'));
      if (!skip.includes('ny')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], n([0, -1, 0]), c('ny'));
      return this;
    }

    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
      g.setIndex(this.idx);
      return g;
    }
  }

  // cells: Map 'i,j,k' -> hex or [r,g,b]. Faces between two filled cells are dropped.
  // Every face gets the classic voxel-corner AO: two side neighbours and the corner neighbour in the layer just outside the face.
  const FACES = [
    { dir: [0, 0, 1], u: 0, v: 1, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { dir: [0, 0, -1], u: 0, v: 1, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
    { dir: [1, 0, 0], u: 2, v: 1, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { dir: [-1, 0, 0], u: 2, v: 1, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { dir: [0, 1, 0], u: 0, v: 2, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { dir: [0, -1, 0], u: 0, v: 2, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  ];
  const AO_LEVEL = [0.5, 0.68, 0.85, 1];
  function gridInto(blocks, cells, size, [ox, oy, oz] = [0, 0, 0], normalOf = null, aoAmount = 1) {
    const has = (p) => cells.has(`${p[0]},${p[1]},${p[2]}`);
    const hex = {};
    for (const [key, tone] of cells) {
      const cell = key.split(',').map(Number);
      const rgb = Array.isArray(tone) ? tone : (hex[tone] ||= linear(tone));
      for (const face of FACES) {
        const out = [cell[0] + face.dir[0], cell[1] + face.dir[1], cell[2] + face.dir[2]];
        if (has(out)) continue;
        const shade = face.corners.map((corner) => {
          const su = corner[face.u] ? 1 : -1;
          const sv = corner[face.v] ? 1 : -1;
          const a = out.slice();
          a[face.u] += su;
          const b2 = out.slice();
          b2[face.v] += sv;
          const d = a.slice();
          d[face.v] += sv;
          const s1 = has(a) ? 1 : 0;
          const s2 = has(b2) ? 1 : 0;
          const level = s1 && s2 ? 0 : 3 - (s1 + s2 + (has(d) ? 1 : 0));
          return 1 - (1 - AO_LEVEL[level]) * aoAmount;
        });
        const pts = face.corners.map((q) => [ox + (cell[0] + q[0]) * size, oy + (cell[1] + q[1]) * size, oz + (cell[2] + q[2]) * size]);
        blocks.quad(pts[0], pts[1], pts[2], pts[3], normalOf ? normalOf(key) : face.dir, rgb, shade);
      }
    }
    return blocks;
  }

  // ---------- room light, from scene code alone ----------
  // Every block material gets the same small addition to its shader, on this page's shared uniforms:
  // - AO from a signed distance field over a list of boxes: corners, contact, what stands on what. World space, no extra pass.
  // - the window: a pool of sky light cut by the window's hole and cross bars, and blocked by the listed boxes (one ray per fragment).
  // - warm bounce: a gradient up the vertical surfaces.
  const MAX_OCC = 56;
  const LIGHT = {
    voxN: { value: 0 },
    voxSkip: { value: 0 },
    voxC: { value: Array.from({ length: MAX_OCC }, () => new THREE.Vector3()) },
    voxH: { value: Array.from({ length: MAX_OCC }, () => new THREE.Vector3()) },
    voxAO: { value: 1.0 },
    voxWinDir: { value: new THREE.Vector3(0.18, 0.95, -1).normalize() },
    voxWinColor: { value: new THREE.Color(0, 0, 0) },
    voxBounce: { value: new THREE.Color(0, 0, 0) },
  };
  function occlude(x0, y0, z0, x1, y1, z1) {
    const n = LIGHT.voxN.value;
    if (n >= MAX_OCC) return;
    LIGHT.voxC.value[n].set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    LIGHT.voxH.value[n].set(Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, Math.abs(z1 - z0) / 2);
    LIGHT.voxN.value = n + 1;
  }
  // Boxes before this index block AO only: the walls hold the window, so they cannot block its light.
  const markWalls = () => {
    LIGHT.voxSkip.value = LIGHT.voxN.value;
  };
  function roomLight({ win = null, bounce = null, ao = 1 } = {}) {
    LIGHT.voxAO.value = ao;
    if (win) LIGHT.voxWinColor.value.set(win[0]).multiplyScalar(win[1]);
    if (bounce) LIGHT.voxBounce.value.set(bounce[0]).multiplyScalar(bounce[1]);
  }
  const VOX_VERT = `
    vVoxPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
    vVoxN = normalize(mat3(modelMatrix) * objectNormal);
  `;
  const VOX_FRAG_HEAD = `
    varying vec3 vVoxPos;
    varying vec3 vVoxN;
    uniform int voxN;
    uniform int voxSkip;
    uniform vec3 voxC[${MAX_OCC}];
    uniform vec3 voxH[${MAX_OCC}];
    uniform float voxAO;
    uniform vec3 voxWinDir;
    uniform vec3 voxWinColor;
    uniform vec3 voxBounce;
    float voxD(vec3 p) {
      float d = 1e3;
      for (int i = 0; i < voxN; i++) {
        vec3 q = abs(p - voxC[i]) - voxH[i];
        d = min(d, length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0));
      }
      return d;
    }
    float voxOcclusion(vec3 p, vec3 n) {
      float occ = 0.0;
      float w = 0.5;
      for (int k = 1; k <= 4; k++) {
        float h = 0.018 * float(k * k);
        occ += w * clamp((h - voxD(p + n * h)) / h, 0.0, 1.0);
        w *= 0.72;
      }
      return clamp(1.0 - occ * voxAO, 0.0, 1.0);
    }
    float voxWindow(vec3 p, vec3 n) {
      float nl = dot(n, voxWinDir);
      if (nl <= 0.0 || voxWinDir.z >= 0.0 || p.z < -1.9) return 0.0;
      float t = (-1.9 - p.z) / voxWinDir.z;
      vec3 h = p + voxWinDir * t;
      float e = 0.012 + 0.012 * t; // the sky is a wide source: the edge softens with distance
      float m = smoothstep(-1.7 - e, -1.7 + e, h.x) * (1.0 - smoothstep(1.7 - e, 1.7 + e, h.x));
      m *= smoothstep(1.04 - e, 1.04 + e, h.y) * (1.0 - smoothstep(3.04 - e, 3.04 + e, h.y));
      m *= 1.0 - smoothstep(0.34 - e, 0.34 + e, h.x) * (1.0 - smoothstep(0.46 - e, 0.46 + e, h.x));
      m *= 1.0 - smoothstep(2.12 - e, 2.12 + e, h.y) * (1.0 - smoothstep(2.21 - e, 2.21 + e, h.y));
      if (m <= 0.0) return 0.0;
      vec3 o = p + n * 0.012;
      vec3 inv = 1.0 / voxWinDir;
      for (int i = voxSkip; i < voxN; i++) {
        vec3 a = (voxC[i] - voxH[i] - o) * inv;
        vec3 b = (voxC[i] + voxH[i] - o) * inv;
        vec3 lo = min(a, b);
        vec3 hi = max(a, b);
        float t0 = max(lo.x, max(lo.y, lo.z));
        float t1 = min(hi.x, min(hi.y, hi.z));
        if (t1 > max(t0, 0.0) && t0 < t) return 0.0;
      }
      return m * nl;
    }
  `;
  const VOX_FRAG_LIGHT = `
    {
      vec3 voxNormal = normalize(vVoxN);
      float voxOcc = voxOcclusion(vVoxPos, voxNormal);
      reflectedLight.indirectDiffuse *= voxOcc;
      reflectedLight.directDiffuse *= mix(1.0, voxOcc, 0.6);
      reflectedLight.indirectSpecular *= voxOcc;
      float voxUp = clamp(1.0 - vVoxPos.y / 3.4, 0.0, 1.0);
      reflectedLight.directDiffuse += voxBounce * material.diffuseColor * voxUp * voxUp * (1.0 - abs(voxNormal.y)) * voxOcc;
      reflectedLight.directDiffuse += voxWinColor * material.diffuseColor * voxWindow(vVoxPos, voxNormal);
    }
  `;
  function patchLight(mat) {
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, LIGHT);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vVoxPos;\nvarying vec3 vVoxN;')
        .replace('#include <project_vertex>', `#include <project_vertex>\n${VOX_VERT}`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${VOX_FRAG_HEAD}`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${VOX_FRAG_LIGHT}`);
    };
    mat.customProgramCacheKey = () => 'vox-light-1';
    return mat;
  }

  const blockMat = (opts = {}) => patchLight(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0, ...opts }));
  const glowMat = (hex) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex), toneMapped: false });

  function solid(geometry, material, { cast = true, receive = true } = {}) {
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = cast;
    m.receiveShadow = receive;
    return m;
  }

  // ---------- Clawd ----------
  // Decoded from the terminal sprite, 18 x 5 quadrants (x marks a filled quadrant, e an eye hole):
  //   row 0  ...xxxxxxxxxxxx...      row 3  ...xxxxxxxxxxxx...
  //   row 1  ...xxexxxxxxexx...      row 4  ....x.x....x.x....   four legs in two pairs
  //   row 2  .xxxxxxxxxxxxxxxx.      row 5  empty
  // A terminal cell is about 1:2, so a quadrant is twice as tall as it is wide. In units of one quadrant height (U):
  // body 6 x 4, nubs 1 x 1 at row 2, legs and eyes 0.5 wide and 1 tall. Depth is our choice.
  const CLAWD_ROWS = ['...xxxxxxxxxxxx...', '...xxexxxxxxexx...', '.xxxxxxxxxxxxxxxx.', '...xxxxxxxxxxxx...', '....x.x....x.x....'];
  const CLAWD = { body: '#D97757', eye: '#16100E', depth: 3.6 };

  function makeClawd({ unit = 0.06 } = {}) {
    const U = unit;
    const col = (k) => ((k - 9) * 0.5);
    const rowTop = (r) => 5 - r;
    const D = CLAWD.depth / 2;
    const root = new THREE.Group();
    const mat = blockMat({ emissive: new THREE.Color(CLAWD.body), emissiveIntensity: 0 });

    // Runs of filled quadrants become boxes, so the silhouette is the sprite itself.
    let nubAt = null;
    const bodyB = new Blocks();
    // Dark sides and back, a lifted pink top, as in the reference: the face has to stand apart from the side in any light.
    bodyB.faceTint = { px: [0.27, 0.2, 0.19], nx: [0.27, 0.2, 0.19], nz: [0.2, 0.16, 0.15], ny: [0.18, 0.14, 0.13], py: [1.3, 1.22, 1.28] };
    for (let r = 0; r < 4; r++) {
      const row = CLAWD_ROWS[r];
      let k = 0;
      while (k < row.length) {
        if (row[k] !== 'x' && row[k] !== 'e') {
          k += 1;
          continue;
        }
        let e = k;
        while (e + 1 < row.length && (row[e + 1] === 'x' || row[e + 1] === 'e')) e += 1;
        const inBody = k >= 3 && e <= 14;
        const yTop = rowTop(r);
        if (inBody) bodyB.box(col(k) * U, (yTop - 1) * U, -D * U, col(e + 1) * U, yTop * U, D * U, CLAWD.body);
        else {
          // row 2 runs past the body: the middle is body depth, the nubs are a stub cube
          bodyB.box(col(3) * U, (yTop - 1) * U, -D * U, col(15) * U, yTop * U, D * U, CLAWD.body);
          nubAt = [col(k), col(3), col(15), col(e + 1), yTop];
        }
        k = e + 1;
      }
    }
    const body = solid(bodyB.geometry(), mat);
    root.add(body);
    // The side nubs hang from the body's edge on their own pivots, so they can lag behind it.
    const nubs = [[nubAt[0], nubAt[1]], [nubAt[2], nubAt[3]]].map(([x0, x1], i) => {
      const pivotX = (i === 0 ? x1 : x0) * U;
      const b = new Blocks();
      b.faceTint = bodyB.faceTint;
      b.box(x0 * U - pivotX, -1 * U, -0.5 * U, x1 * U - pivotX, 0, 0.5 * U, CLAWD.body);
      const m = solid(b.geometry(), mat);
      m.position.set(pivotX, nubAt[4] * U, 0);
      body.add(m);
      return m;
    });

    // Eyes sit a hair proud of the front face. Open: the sprite's 0.5 x 1 hole. Closed: the 4-frame swap to a line.
    const eyeMat = new THREE.MeshStandardMaterial({ color: CLAWD.eye, roughness: 0.5 });
    const open = new Blocks();
    const shut = new Blocks();
    for (const k of [5, 12]) {
      open.box(col(k) * U, 3 * U, D * U, col(k + 1) * U, 4 * U, (D + 0.03) * U, CLAWD.eye);
      shut.box((col(k) - 0.12) * U, 3.42 * U, D * U, (col(k + 1) + 0.12) * U, 3.58 * U, (D + 0.03) * U, CLAWD.eye);
    }
    const eyesOpen = solid(open.geometry(), blockMat({ roughness: 0.45 }), { cast: false });
    const eyesShut = solid(shut.geometry(), blockMat({ roughness: 0.45 }), { cast: false });
    eyesShut.visible = false;
    body.add(eyesOpen, eyesShut);
    eyeMat.dispose();

    // Four legs: the sprite's columns 4, 6, 11, 13. Outer pair forward, inner pair back: the same front silhouette, and from
    // the side it stands on two rows instead of a single blade.
    const legs = [[4, 1.1], [6, -1.5], [11, -1.5], [13, 1.1]].map(([k, z]) => {
      const b = new Blocks().box(col(k) * U, -1 * U, z * U, col(k + 1) * U, 0, (z + 0.5) * U, CLAWD.body);
      const m = solid(b.geometry(), mat);
      m.position.y = U;
      root.add(m);
      return m;
    });

    return {
      root,
      height: 5 * U,
      width: 8 * U,
      unit: U,
      material: mat,
      // named parts for the overlap check, first match wins: the nubs, the body block, and under the root only the legs are left
      parts: () => [{ name: 'nub_L', root: nubs[0] }, { name: 'nub_R', root: nubs[1] }, { name: 'body', root: body }, { name: 'feet', root }],
      // sy squashes the body about its base and keeps its volume; drop shortens the legs, as a share of their length, with the feet where they are.
      set({ blink = false, sy = 1, drop = 0, tilt = 0, glow = 0, dim = 1, arm = 0.24 } = {}) {
        const flap = (arm - 0.24) * 0.9;
        nubs[0].rotation.z = -flap;
        nubs[1].rotation.z = flap;
        const side = 1 / Math.sqrt(sy);
        const hip = U * (1 - drop);
        body.scale.set(side, sy, side);
        body.position.y = hip - U * sy;
        body.position.x = 0;
        body.rotation.z = tilt;
        for (const leg of legs) {
          leg.scale.y = 1 - drop;
          leg.position.y = hip;
        }
        this.pose = { sy, sx: side, sz: side, y: this.liftY || 0 };
        eyesOpen.visible = !blink;
        eyesShut.visible = blink;
        mat.color.setScalar(dim);
        mat.emissiveIntensity = glow;
      },
    };
  }

  // ---------- Codey ----------
  // Proportions measured on the idle cell of the official atlas (192 x 208 cell, figure 144 x 170 px). Everything is written
  // in sprite pixels. The cloud's front lobes are fitted to the sprite's bumps and notches: the head is a small core plus
  // round lobes, so the notches between them stay open. P is the grid: fine enough that a lobe reads round, still visibly stepped.
  const CODEY = {
    light: '#6898F8', mid: '#5078F0', shade: '#3858D8', visor: '#202860', cyan: '#9AF5FC', chest: '#EAF6FE', off: '#1A1C26', offBody: 0.26, selfLit: 0.2,
    // x right, y up from the head centre (sprite 95.5, 86), z forward, radius.
    // A big core fills the middle; only the rim carries lobes, so the notches are in the silhouette and not all over the face.
    lobes: [
      [0, -2, 0, 45],
      [-19, 30, 0, 27], [22, 28, 0, 25], [-47.5, 3, 0, 24], [47.5, 3, 0, 24], [-39, -29, 0, 23], [39, -29, 0, 23], [0, -38, 0, 21],
      // the back carries one matching ring so it reads as cloud from behind and from the side
      [-20, 18, -24, 22], [22, 16, -24, 21], [-26, -18, -24, 21], [26, -18, -24, 21],
    ],
  };
  // 7 wide, 9 tall unless noted. The sheet's expressions.
  const GLYPHS = {
    '>': ['XX.....', 'XXX....', '.XXX...', '..XXX..', '...XXXX', '..XXX..', '.XXX...', 'XXX....', 'XX.....'],
    '<': ['.....XX', '....XXX', '...XXX.', '..XXX..', 'XXXX...', '..XXX..', '...XXX.', '....XXX', '.....XX'],
    '^': ['.........', '.........', '...XXX...', '..XXXXX..', '.XXX.XXX.', 'XXX...XXX', 'XX.....XX', '.........', '.........'],
    '|': ['.XXX.', '.XXX.', '.XXX.', '.XXX.', '.XXX.', '.XXX.', '.XXX.', '.XXX.', '.XXX.'],
    x: ['.........', 'XX.....XX', 'XXX...XXX', '.XXX.XXX.', '...XXX...', '.XXX.XXX.', 'XXX...XXX', 'XX.....XX', '.........'],
    u: ['.........', '.........', '.........', 'XX.....XX', 'XXX...XXX', '.XXXXXXX.', '..XXXXX..', '.........', '.........'],
    _: null,
  };

  function makeCodey({ scale = 1 } = {}) {
    const P = 2.4; // sprite px per voxel
    const S = 0.00245 * scale; // world metres per sprite px, so the figure is about 0.42 tall on the desk
    const V = P * S;
    const root = new THREE.Group();
    const headCY = 170 - 56; // sprite px above the ground: the head centre (head spans 58 to 170)

    const lobes = CODEY.lobes;
    const visor = { x: 42.5, yc: -16.5, h: 27.5, z: 36, r: 13 }; // z is a grid plane: cells stop at it and the panel front sits just over it
    const inVisorRect = (x, y) => {
      const dx = Math.abs(x) - (visor.x - visor.r);
      const dy = Math.abs(y - visor.yc) - (visor.h - visor.r);
      if (dx <= 0 || dy <= 0) return Math.abs(x) <= visor.x && Math.abs(y - visor.yc) <= visor.h;
      return dx * dx + dy * dy <= visor.r * visor.r;
    };
    const LIGHT = linear(CODEY.light);
    const MID = linear(CODEY.mid);
    const SHADE = linear(CODEY.shade);
    const mix3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    // Smooth forms, not voxels: a stepped skin showed as stairs close up. Ellipsoids and capsules overlap to make the silhouette, and the
    // sprite's light-to-shade paint runs over them by normal. Everything in sprite px; world size comes from S.
    const toneAt = (n) => {
      const t = Math.max(-1, Math.min(1, -0.25 * n.x + 0.85 * n.y + 0.3 * n.z));
      return t > 0 ? mix3(MID, LIGHT, Math.min(1, t * 1.5)) : mix3(MID, SHADE, Math.min(1, -t * 1.2));
    };
    const smooth = (parts) => {
      const pos = [];
      const nor = [];
      const col = [];
      const idx = [];
      for (const g of parts) {
        const base = pos.length / 3;
        const P0 = g.attributes.position;
        const N0 = g.attributes.normal;
        const n = new THREE.Vector3();
        for (let i = 0; i < P0.count; i++) {
          pos.push(P0.getX(i), P0.getY(i), P0.getZ(i));
          n.fromBufferAttribute(N0, i).normalize();
          nor.push(n.x, n.y, n.z);
          const c = toneAt(n);
          col.push(c[0], c[1], c[2]);
        }
        const I = g.index.array;
        for (let i = 0; i < I.length; i++) idx.push(I[i] + base);
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      out.setIndex(idx);
      return out;
    };
    const blobOf = (rx, ry, rz, cx = 0, cy = 0, cz = 0) => {
      const g = new THREE.SphereGeometry(1, 48, 32);
      g.applyMatrix4(new THREE.Matrix4().makeScale(rx * S, ry * S, rz * S));
      g.applyMatrix4(new THREE.Matrix4().makeTranslation(cx * S, cy * S, cz * S));
      return g;
    };
    const mat = blockMat({ emissive: new THREE.Color(CODEY.mid), emissiveIntensity: CODEY.selfLit });
    const head = new THREE.Group();
    head.position.y = headCY * S;
    // The core is flattened front to back, so the visor sits on it and the rim lobes make the cloud's edge.
    const headParts = lobes.map(([x, y, z, r], i) => (i === 0 ? blobOf(r, r, 33, x, y, z) : blobOf(r, r, r * 0.95, x, y, z)));
    // One soft normal over all the lobes: the silhouette keeps its bumps, the shading runs across them as one cloud rather than a cluster of balls.
    const headGeo = smooth(headParts);
    {
      const P0 = headGeo.attributes.position;
      const N0 = headGeo.attributes.normal;
      const C0 = headGeo.attributes.color;
      const n = new THREE.Vector3();
      for (let i = 0; i < P0.count; i++) {
        const x = P0.getX(i) / S;
        const y = P0.getY(i) / S;
        const z = P0.getZ(i) / S;
        n.set(0, 0, 0);
        lobes.forEach(([lx, ly, lz, lr]) => {
          const len = Math.hypot(x - lx, y - ly, z - lz) || 1e-3;
          const w = Math.exp(-(len - lr) / 11) / len;
          n.x += (x - lx) * w;
          n.y += (y - ly) * w;
          n.z += (z - lz) * w;
        });
        n.normalize();
        N0.setXYZ(i, n.x, n.y, n.z);
        const c = toneAt(n);
        C0.setXYZ(i, c[0], c[1], c[2]);
      }
    }
    head.add(solid(headGeo, mat, { receive: false })); // self-shadow on the soft normals would come back as blotches

    // The visor: a rounded plate on the core, with a small bevel.
    const panelMat = new THREE.MeshStandardMaterial({ color: CODEY.visor, roughness: 0.42, metalness: 0 });
    const shape = new THREE.Shape();
    const vx = visor.x * S;
    const vy = visor.h * S;
    const vr = visor.r * S;
    shape.moveTo(-vx + vr, -vy);
    shape.lineTo(vx - vr, -vy);
    shape.quadraticCurveTo(vx, -vy, vx, -vy + vr);
    shape.lineTo(vx, vy - vr);
    shape.quadraticCurveTo(vx, vy, vx - vr, vy);
    shape.lineTo(-vx + vr, vy);
    shape.quadraticCurveTo(-vx, vy, -vx, vy - vr);
    shape.lineTo(-vx, -vy + vr);
    shape.quadraticCurveTo(-vx, -vy, -vx + vr, -vy);
    const panelGeo = new THREE.ExtrudeGeometry(shape, { depth: 12 * S, bevelEnabled: true, bevelThickness: 1.5 * S, bevelSize: 1.5 * S, bevelSegments: 3, curveSegments: 16 });
    const panel = new THREE.Mesh(panelGeo, panelMat);
    panel.position.set(0, visor.yc * S, (visor.z - 13.5) * S);
    panel.castShadow = false;
    panel.receiveShadow = true;
    head.add(panel);

    // Glyphs: small boxes in emissive cyan on the panel. Every expression is built up front and only visibility changes.
    const px = 2.6; // sprite px per glyph pixel: the official > is 17 wide and 25 tall
    const glyphZ = visor.z + 1;
    const cyan = glowMat(CODEY.cyan);
    const glyphGroup = new THREE.Group();
    head.add(glyphGroup);
    const makeGlyph = (rows, cx, cy) => {
      const b = new Blocks();
      const w = rows[0].length * px;
      const h = rows.length * px;
      rows.forEach((row, r) => {
        for (let c = 0; c < row.length; c++) {
          if (row[c] !== 'X') continue;
          const x0 = cx - w / 2 + c * px;
          const y1 = cy + h / 2 - r * px;
          b.box(x0 * S, (y1 - px) * S, glyphZ * S, (x0 + px) * S, y1 * S, (glyphZ + 0.9) * S, [1, 1, 1], 'nz');
        }
      });
      const m = new THREE.Mesh(b.geometry(), cyan);
      m.material = cyan.clone();
      m.material.vertexColors = false;
      return m;
    };
    const LX = -19;
    const RX = 18;
    const CY = visor.yc;
    const faces = {
      '>_': [makeGlyph(GLYPHS['>'], LX, CY)],
      '^^': [makeGlyph(GLYPHS['^'], LX, CY), makeGlyph(GLYPHS['^'], RX, CY)],
      '||': [makeGlyph(GLYPHS['|'], LX + 3, CY), makeGlyph(GLYPHS['|'], RX - 3, CY)],
      xx: [makeGlyph(GLYPHS.x, LX, CY), makeGlyph(GLYPHS.x, RX, CY)],
      uu: [makeGlyph(GLYPHS.u, LX, CY), makeGlyph(GLYPHS.u, RX, CY)],
      '><': [makeGlyph(GLYPHS['>'], LX, CY), makeGlyph(GLYPHS['<'], RX, CY)],
    };
    const glyphMats = [];
    for (const list of Object.values(faces)) for (const m of list) {
      glyphGroup.add(m);
      glyphMats.push(m.material);
    }
    // The cursor is one box whose height follows the talking value, baseline fixed (official: 20 wide, 7 tall, bottom 12 under centre).
    const cursorMat = cyan.clone();
    glyphMats.push(cursorMat);
    const CURSOR = { x: RX, w: 20, thin: 6, thick: 25, base: CY - 12 };
    const cursor = new THREE.Mesh(new Blocks().box(-0.5, 0, 0, 0.5, 1, 1, [1, 1, 1], 'nz').geometry(), cursorMat);
    cursor.position.set(CURSOR.x * S, CURSOR.base * S, glyphZ * S);
    glyphGroup.add(cursor);

    // Body, arms and legs: the same smooth forms.
    const body = new THREE.Group();
    body.position.y = 36 * S; // sprite: legs 13 tall, body 46 tall
    // pear: slim under the head, wide at the belly, as in the sprite
    // the head's shadow on the chest is painted: smooth normals on stepped faces cannot take a shadow map
    body.add(solid(smooth([blobOf(30, 25, 24, 0, -2), blobOf(26, 18, 21, 0, 8)]), mat));
    // the white >- on the chest (sprite x 89 to 117, 12 tall)
    const chestMat = glowMat(CODEY.chest);
    const chestB = new Blocks();
    const chestPx = 2;
    const chestRows = ['XX......', '.XXX....', '...XX.XX', '.XXX....', 'XX......'];
    const chestW = 15 * chestPx;
    chestRows.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        if (row[c] !== 'X') continue;
        const span = c >= 5 ? 3 : 1;
        const x0 = -chestW / 2 + (c >= 5 ? (c - 5) * 3 * chestPx + 8 * chestPx : c * chestPx);
        const y1 = 5 + (chestRows.length * chestPx) / 2 - r * chestPx;
        chestB.box(x0 * S, (y1 - chestPx) * S, 24.5 * S, (x0 + span * chestPx) * S, y1 * S, 26 * S, [1, 1, 1], 'nz');
      }
    });
    const chestMesh = new THREE.Mesh(chestB.geometry(), chestMat);
    chestMat.vertexColors = false;
    body.add(chestMesh);

    // a stub leaning out and down from the shoulder
    const armGeom = (() => {
      const c = new THREE.CapsuleGeometry(9.5 * S, 15 * S, 10, 24);
      c.applyMatrix4(new THREE.Matrix4().makeTranslation(0, -7.5 * S, 0));
      c.applyMatrix4(new THREE.Matrix4().makeRotationZ(0.3));
      return smooth([c]);
    })();
    const armL = new THREE.Group();
    armL.position.set(-30 * S, 54 * S, 0);
    armL.add(solid(armGeom, mat));
    armL.scale.x = -1;
    const armR = new THREE.Group();
    armR.position.set(30 * S, 54 * S, 0);
    armR.add(solid(armGeom, mat));
    const legGeom = smooth([blobOf(11, 14, 12)]);
    // Leg ellipsoids are 14 tall about their centre: at 14 their soles are on the ground, and everything above goes up with them.
    const LEG_Y = 14 * S;
    const UPPER_Y = 3 * S;
    const PIVOT = 12 * S; // the bottom of the belly: the upper body squashes about this
    const legs = [-17, 17].map((x) => {
      const g = solid(legGeom, mat);
      g.position.set(x * S, LEG_Y, 0);
      root.add(g);
      return g;
    });
    const upper = new THREE.Group();
    const headRestY = head.position.y;
    upper.add(head, body, armL, armR);
    root.add(upper);

    const glowCyan = new THREE.Color(CODEY.cyan);
    const offGlyph = new THREE.Color(CODEY.off);
    const scratchGlyph = new THREE.Color();
    const panelLit = new THREE.Color(CODEY.visor);
    const panelRough = panelMat.roughness;
    const out = {
      root,
      height: 173 * S,
      width: 144 * S,
      material: mat,
      s: S,
      // named parts for the overlap check, first match wins: head, arms, the rest of the upper body, then the legs under the root
      parts: () => [{ name: 'head', root: head }, { name: 'arm_L', root: armL }, { name: 'arm_R', root: armR }, { name: 'body', root: upper }, { name: 'feet', root }],
      // sy, drop and tilt as Clawd's. lag is the head trailing the body, in metres; arm is how far the stubs stand out.
      set({ face = '>_', talk = 0, cursorOn = true, power = 1, glyphGain = 3.2, glow = 0, dim = 1, sy = 1, drop = 0, tilt = 0, lag = 0, arm = 0.24 } = {}) {
        for (const [name, list] of Object.entries(faces)) for (const m of list) m.visible = name === face;
        cursor.visible = face === '>_' && cursorOn;
        const h = CURSOR.thin + (CURSOR.thick - CURSOR.thin) * talk;
        cursor.scale.set(CURSOR.w * S, h * S, 0.9 * S);
        // power 1 is the lit Codey, power 0 is off: glyph almost dead, panel and chest dark, body and cloud clearly darker, nothing self-lit. Between them he is dying.
        const gain = glyphGain * power;
        for (const m of glyphMats) m.color.copy(offGlyph).multiplyScalar(1 - power).add(scratchGlyph.copy(glowCyan).multiplyScalar(gain));
        panelMat.color.set(CODEY.visor).multiplyScalar(0.3 + 0.7 * power);
        panelMat.emissive.copy(panelLit).multiplyScalar(0.25 * power);
        panelMat.roughness = panelRough + (0.95 - panelRough) * (1 - power); // a dead screen stops catching the lamp
        chestMat.color.set(CODEY.chest).multiplyScalar(0.04 + 1.48 * power);
        mat.color.setScalar(dim * (CODEY.offBody + (1 - CODEY.offBody) * power));
        mat.emissiveIntensity = (CODEY.selfLit + glow) * power;
        const side = 1 / Math.sqrt(sy);
        const legShort = 1 - 0.6 * drop;
        upper.scale.set(side, sy, side);
        upper.position.y = UPPER_Y + PIVOT * (1 - sy) - drop * PIVOT * 0.7;
        upper.rotation.z = tilt;
        head.position.y = headRestY + lag;
        for (const leg of legs) {
          leg.scale.y = legShort;
          leg.position.y = LEG_Y * legShort;
        }
        this.pose = { sy, sx: side, sz: side, y: this.liftY || 0 };
        armL.rotation.z = -arm;
        armR.rotation.z = arm;
      },
    };
    out.set();
    return out;
  }

  // ---------- Aiden ----------
  // Head in voxels of H = 1/16 of the head. Grammar from the reference: cube head, block nose, bar brows, square eyes, a
  // rectangular mouth with continuous height, neck block, torso block, two-segment bar arms. Identity from the photo:
  // volumed crown, centre-parted see-through bangs to the brows, visible ears, navy ribbed crewneck, plus thick black glasses.
  const AIDEN = {
    skin: '#EFC9AE', skinDeep: '#E2B092', neck: '#C4906C', ear: '#E8BEA2', mouth: '#5E1E16', eye: '#1A1210', lid: '#2A1A14', glint: '#E8E2D8', eyes: 'glint',
    hair: ['#150D0A', '#190F0B', '#120B08'], brow: '#1A100C', frame: '#0A0808',
    // The neutral tone map subtracts a toe from the lowest channel, so dark navy renders bluer than its hex: green and blue carry the hue so a warm key still lands on navy, near the photo's #1F2A44.
    navy: ['#183462', '#162E5A', '#1A3868'], band: ['#2A5090', '#224480'], cuff: '#224680',
    pants: '#23252B', shoe: '#17181C',
  };

  function makeAiden({ head: headSize = 0.4, eyes = AIDEN.eyes } = {}) {
    const H = headSize / 16;
    const root = new THREE.Group();
    const mat = blockMat();
    const rand = seeded(20261106);

    const headG = new THREE.Group();
    headG.rotation.order = 'YXZ'; // a neck: turn, then nod in the turned frame, so a target to the side never bows the head
    const faceB = new Blocks();
    // Skin: a cube with a stepped jaw, because the photo's face tapers.
    faceB.box(-8 * H, 2 * H, -8 * H, 8 * H, 16 * H, 8 * H, AIDEN.skin);
    faceB.box(-6 * H, 0, -6 * H, 6 * H, 2 * H, 8 * H, AIDEN.skin);
    headG.add(solid(faceB.geometry(), mat));
    // Block nose with its side showing: it casts on the face. Ears behind the sideburn take no shadow, so both stay skin.
    const noseB = new Blocks();
    noseB.box(-1.25 * H, 5.6 * H, 8 * H, 1.25 * H, 8.2 * H, 9.5 * H, AIDEN.skinDeep);
    headG.add(solid(noseB.geometry(), mat));
    const earB = new Blocks();
    earB.box(8 * H, 5.6 * H, -2.4 * H, 10.2 * H, 10.2 * H, 0.8 * H, AIDEN.ear);
    earB.box(-10.2 * H, 5.6 * H, -2.4 * H, -8 * H, 10.2 * H, 0.8 * H, AIDEN.ear);
    headG.add(solid(earB.geometry(), mat, { cast: false, receive: false }));

    // Eyes and blink: a 4-frame swap between two meshes.
    // The photo's eyes are small and slim, so the eye is a low wide bar with skin all round it inside the lens.
    // eyes selects the variant: 'small', 'lid' (adds a thin upper lid) or 'glint' (lid plus a tiny highlight).
    const eyesOpenB = new Blocks();
    const eyesShutB = new Blocks();
    const EY = 8.55; // eye centre, the middle of the lens
    const EX = 3.9;
    for (const s of [-1, 1]) {
      const cx = s * EX;
      if (eyes === 'small') {
        eyesOpenB.box((cx - 1.0) * H, (EY - 0.48) * H, 8 * H, (cx + 1.0) * H, (EY + 0.48) * H, 8.15 * H, AIDEN.eye);
      } else {
        eyesOpenB.box((cx - 0.95) * H, (EY - 0.5) * H, 8 * H, (cx + 0.95) * H, (EY + 0.3) * H, 8.15 * H, AIDEN.eye);
        eyesOpenB.box((cx - 1.2) * H, (EY + 0.3) * H, 8 * H, (cx + 1.2) * H, (EY + 0.56) * H, 8.15 * H, AIDEN.lid);
      }
      if (eyes === 'glint') eyesOpenB.box((cx - 0.55) * H, (EY - 0.1) * H, 8.15 * H, (cx - 0.25) * H, (EY + 0.2) * H, 8.2 * H, AIDEN.glint);
      eyesShutB.box((cx - 1.15) * H, (EY - 0.14) * H, 8 * H, (cx + 1.15) * H, (EY + 0.14) * H, 8.15 * H, AIDEN.eye);
    }
    const eyesOpen = solid(eyesOpenB.geometry(), blockMat({ roughness: 0.35 }), { cast: false });
    const eyesShut = solid(eyesShutB.geometry(), blockMat({ roughness: 0.35 }), { cast: false });
    eyesShut.visible = false;
    headG.add(eyesOpen, eyesShut);

    // Brows: bars between the frame's top edge and the fringe tips.
    const browB = new Blocks();
    for (const s of [-1, 1]) {
      const a = s * 1.7;
      const b = s * 6.3;
      browB.box(Math.min(a, b) * H, 11.15 * H, 8 * H, Math.max(a, b) * H, 11.8 * H, 8.3 * H, AIDEN.brow);
    }
    headG.add(solid(browB.geometry(), mat, { cast: false }));

    // Mouth: height is continuous, the top edge stays put. The two corner blocks make the closed soft smile.
    const mouthMat = new THREE.MeshStandardMaterial({ color: AIDEN.mouth, roughness: 0.7 });
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.12 * H), mouthMat);
    mouth.position.z = 8.06 * H;
    headG.add(mouth);
    const cornerB = new Blocks();
    for (const s of [-1, 1]) cornerB.box(Math.min(s * 2.9, s * 3.6) * H, 3.72 * H, 8 * H, Math.max(s * 2.9, s * 3.6) * H, 4.05 * H, 8.12 * H, AIDEN.mouth);
    const corners = solid(cornerB.geometry(), blockMat(), { cast: false });
    headG.add(corners);

    // Hair. Everything is on the H grid, and tone runs per strand column, so it reads as combed rather than as noise.
    const hair = new Map();
    const strand = new Map();
    const hairTone = (i, k) => {
      const key = `${i},${k}`;
      if (!strand.has(key)) strand.set(key, AIDEN.hair[Math.floor(rand() * AIDEN.hair.length)]);
      return strand.get(key);
    };
    // A rounded height field gives the volumed crown; the groove on the front half is the parting.
    const SPAN = 10;
    for (let i = -SPAN; i < SPAN; i++) for (let k = -SPAN; k < SPAN; k++) {
      const x = i + 0.5;
      const z = k + 0.5;
      if (i < -9 || i >= 9 || k >= 9 || k < -10) continue; // flush with the fringe and the sides: no brim, or it reads as a beanie
      const ax = Math.abs(x) / 9.4;
      const az = Math.abs(z) / 10;
      let top = 16 + 5.4 * (1 - ax ** 3.4) * (1 - az ** 3.4);
      // A groove on the front half says centre part; no swells, they left bumps on the crown.
      const front = Math.min(1, Math.max(0, (z + 3) / 4));
      top -= front * 1.2 * Math.exp(-((x / 1.15) ** 2));
      for (let j = 15; j < Math.round(top); j++) hair.set(`${i},${j},${k}`, hairTone(i, k));
    }
    // Sides stop above the ear; a sideburn drops in front of it; the back comes down to the nape.
    for (let j = 11; j < 16; j++) for (let k = -9; k < 8; k++) {
      hair.set(`8,${j},${k}`, hairTone(8, k));
      hair.set(`-9,${j},${k}`, hairTone(-9, k));
    }
    for (let j = 7; j < 11; j++) for (const k of [1, 2]) {
      hair.set(`8,${j},${k}`, hairTone(8, k));
      hair.set(`-9,${j},${k}`, hairTone(-9, k));
    }
    for (let j = 3; j < 16; j++) for (let i = -9; i < 9; i++) {
      hair.set(`${i},${j},-9`, hairTone(i, -9));
      if (j >= 6) hair.set(`${i},${j},-10`, hairTone(i, -10));
    }
    for (let j = 4; j < 11; j++) for (let k = -9; k < -4; k++) {
      hair.set(`8,${j},${k}`, hairTone(8, k));
      hair.set(`-9,${j},${k}`, hairTone(-9, k));
    }
    // Fringe: half-voxel strands falling from the hairline to just above the brows. A V opens at the parting, thin slits let
    // the forehead show through, and the whole thing stays behind the glasses (front at z 9) and above the frame's top edge.
    const fringe = new Blocks();
    const fringeRand = seeded(7321);
    const FW = 0.5;
    for (let c = -18; c < 18; c++) {
      const x0 = c * FW;
      const d = Math.abs(x0 + FW / 2);
      let tip = 12 + 2.9 * Math.exp(-d / 1.1) + (fringeRand() - 0.5) * 0.5;
      if (d > 6.5) tip -= 0.5; // a little longer toward the temple
      const slit = c % 5 === 2 || c % 5 === -3;
      const tone = hairTone(c, 99);
      // the strand slopes away from the parting in one step
      const out = x0 >= 0 ? 0.15 : -0.15;
      fringe.box(x0 + out - FW / 2 + FW / 2, tip, 8, x0 + out + FW - (slit ? 0.22 : 0.02), 16, 9, tone);
    }
    const fringeMesh = solid(fringe.geometry(), mat);
    fringeMesh.scale.setScalar(H);
    headG.add(fringeMesh);
    const hairB = new Blocks();
    gridInto(hairB, hair, H);
    headG.add(solid(hairB.geometry(), mat));

    // Glasses: chunky box frames proud of the face, temples running back to the ears. Thick enough to read at a WS.
    const glassesB = new Blocks();
    const F = AIDEN.frame;
    const z0 = 8.7 * H;
    const z1 = 10.1 * H;
    const rim = (x0, x1) => {
      glassesB.box(x0 * H, 10 * H, z0, x1 * H, 11.05 * H, z1, F); // top
      glassesB.box(x0 * H, 6.3 * H, z0, x1 * H, 7.3 * H, z1, F); // bottom
      glassesB.box(x0 * H, 7.3 * H, z0, (x0 + 1) * H, 10 * H, z1, F);
      glassesB.box((x1 - 1) * H, 7.3 * H, z0, x1 * H, 10 * H, z1, F);
    };
    rim(0.9, 6.9);
    rim(-6.9, -0.9);
    glassesB.box(-0.9 * H, 8.7 * H, z0, 0.9 * H, 9.7 * H, z1, F); // bridge
    for (const s of [-1, 1]) {
      const x0 = Math.min(s * 6.9, s * 9.1);
      const x1 = Math.max(s * 6.9, s * 9.1);
      glassesB.box(x0 * H, 9.6 * H, z0, x1 * H, 11.05 * H, z1, F); // end piece
      const t0 = Math.min(s * 8.15, s * 9.1);
      const t1 = Math.max(s * 8.15, s * 9.1);
      glassesB.box(t0 * H, 9.7 * H, -2.6 * H, t1 * H, 10.6 * H, z0, F); // temple, ending over the ear
    }
    headG.add(solid(glassesB.geometry(), blockMat({ roughness: 0.32 })));
    // a faint lens so the eye reads as behind glass
    const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.6, 0.75), transparent: true, opacity: 0.02, depthWrite: false });
    for (const s of [-1, 1]) {
      const lens = new THREE.Mesh(new THREE.PlaneGeometry(4 * H, 2.7 * H), lensMat);
      lens.position.set(s * 3.9 * H, 8.65 * H, 9.4 * H);
      headG.add(lens);
    }

    // Neck, torso, arms, legs. Torso in the same H units.
    const NECK = 3;
    const TORSO_H = 23;
    const HALF_W = 13;
    const HALF_D = 7.5;
    const hipY = 0.62;
    const torso = new THREE.Group();
    torso.rotation.order = 'YXZ'; // a twist, then a lean along where he then faces
    torso.position.y = hipY;
    root.add(torso);
    const bodyB = new Blocks();
    // knit: vertical columns in three close navies
    let ribI = 0;
    for (let i = -HALF_W; i < HALF_W; i += 1.5) {
      const tone = AIDEN.navy[Math.abs(Math.round(i * 2 / 3)) % 3];
      // every other rib stands proud, so the knit catches the light and drops a line of shade
      const proud = ribI % 2 ? 0.16 : 0;
      ribI += 1;
      bodyB.box(i * H, 0, -(HALF_D + proud) * H, (i + 1.5) * H, TORSO_H * H, (HALF_D + proud) * H, tone);
    }
    // hem band
    bodyB.box(-(HALF_W + 0.25) * H, 0, -(HALF_D + 0.25) * H, (HALF_W + 0.25) * H, 2.2 * H, (HALF_D + 0.25) * H, AIDEN.band[1]);
    // shoulder slope in two steps
    bodyB.box(-(HALF_W - 3) * H, TORSO_H * H, -(HALF_D - 1) * H, (HALF_W - 3) * H, (TORSO_H + 1.4) * H, (HALF_D - 1) * H, AIDEN.navy[0]);
    // Ribbed crewneck: a stepped ring of alternating ribs around the neck.
    const ringY0 = (TORSO_H + 1.4) * H;
    const ringY1 = (TORSO_H + 3.4) * H;
    const ring = (x0, z0_, x1, z1_, tone) => bodyB.box(x0 * H, ringY0, z0_ * H, x1 * H, ringY1, z1_ * H, tone);
    const NW = 6.6;
    const ND = 6.6;
    const THICK = 1.7;
    for (let x = -NW; x < NW; x += 1) {
      const t = AIDEN.band[Math.abs(Math.floor(x)) % 2];
      ring(x, ND - THICK, x + 1, ND, t);
      ring(x, -ND, x + 1, -ND + THICK, t);
    }
    for (let z = -ND + THICK; z < ND - THICK; z += 1) {
      const t = AIDEN.band[Math.abs(Math.floor(z)) % 2];
      ring(-NW, z, -NW + THICK, z + 1, t);
      ring(NW - THICK, z, NW, z + 1, t);
    }
    // neck block in the ring
    // the chin's shadow is painted in as well as cast: from a near-frontal key the real one falls short of the neck
    bodyB.box(-(NW - THICK) * H, ringY0, -(ND - THICK) * H, (NW - THICK) * H, (TORSO_H + 1.4 + NECK + 2) * H, (ND - THICK) * H, AIDEN.neck);
    torso.add(solid(bodyB.geometry(), mat));

    headG.position.set(0, (TORSO_H + 1.4 + NECK + 1.8) * H, 0);
    torso.add(headG);

    // Two-segment bar arms. Each segment hangs from a pivot; pose with armL/armR values.
    const ARM = 15; // each arm segment, in H. Long enough that a seated hand reaches the keys and a hanging one the thigh.
    const makeArm = (side) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * (HALF_W + 2.5) * H, (TORSO_H - 2.2) * H, 0);
      const upperB = new Blocks();
      for (let u = -2.6; u < 2.5; u += 1.3) upperB.box(u * H, -ARM * H, -3.2 * H, (u + 1.3) * H, 2.0 * H, 3.2 * H, AIDEN.navy[Math.round((u + 2.6) / 1.3) % 3]);
      upperB.box(-2.9 * H, 0.2 * H, -3.5 * H, 2.9 * H, 2.2 * H, 3.5 * H, AIDEN.navy[2]); // the shoulder block, level with the torso's top
      shoulder.add(solid(upperB.geometry(), mat));
      const elbow = new THREE.Group();
      elbow.position.set(0, -ARM * H, 0);
      const lowerB = new Blocks();
      lowerB.box(-2.4 * H, -(ARM - 2) * H, -3 * H, 2.4 * H, 0, 3 * H, AIDEN.navy[0]);
      lowerB.box(-2.7 * H, -ARM * H, -3.3 * H, 2.7 * H, -(ARM - 2) * H, 3.3 * H, AIDEN.cuff);
      elbow.add(solid(lowerB.geometry(), mat));
      // The hand hangs from its own wrist, so it can lie flat on what it touches.
      const hand = new THREE.Group();
      hand.position.y = -ARM * H;
      // a palm flush with the cuff on the side it rests on, and four fingers on their own knuckles
      hand.add(solid(new Blocks().box(-2 * H, -2.2 * H, -3.3 * H, 2 * H, 0, 1.9 * H, AIDEN.skin).geometry(), mat));
      const fingers = [-1.5, -0.5, 0.5, 1.5].map((c) => {
        const g = new THREE.Group();
        g.position.set(c * H, -2.2 * H, -2.0 * H);
        g.add(solid(new Blocks().box(-0.42 * H, -1.9 * H, -0.8 * H, 0.42 * H, 0, 0.8 * H, AIDEN.skin).geometry(), mat));
        hand.add(g);
        return g;
      });
      elbow.add(hand);
      shoulder.add(elbow);
      torso.add(shoulder);
      return { shoulder, elbow, lower: elbow, hand, fingers, restY: shoulder.position.y, side };
    };
    const armL = makeArm(-1);
    const armR = makeArm(1);
    const legsB = new Blocks();
    for (const s of [-1, 1]) {
      const x0 = Math.min(s * 1, s * 13);
      const x1 = Math.max(s * 1, s * 13);
      legsB.box(x0 * H, 0, -7 * H, x1 * H, hipY, 7 * H, AIDEN.pants);
      legsB.box(x0 * H, 0, -7 * H, x1 * H, 2.4 * H, 11 * H, AIDEN.shoe);
    }
    const legs = solid(legsB.geometry(), mat);
    root.add(legs);

    const out = {
      root,
      head: headG,
      torso,
      legs,
      arms: { L: armL, R: armR },
      torsoSize: { w: 2 * HALF_W * H, h: TORSO_H * H, d: 2 * HALF_D * H },
      H,
      height: hipY + (TORSO_H + 1.4 + NECK + 1.8 + 21.6) * H,
      headCenter: () => hipY + (TORSO_H + 1.4 + NECK + 1.8 + 9) * H,
      hipY,
      bodyMesh: torso.children[0],
      // Seated: thighs running forward from the hip, shins down to the floor, a dark chair under him. rootY is where his root stands, so the
      // shoes end on the floor at y = 0. His standing legs stay hidden in this pose.
      sit(rootY) {
        const f = -rootY;
        const b = new Blocks();
        const knee = hipY - 6.5 * H;
        b.box(-12.5 * H, knee, -5 * H, 12.5 * H, hipY + 0.5 * H, 18 * H, AIDEN.pants);
        for (const sgn of [-1, 1]) {
          const x0 = Math.min(sgn * 1, sgn * 12.5);
          const x1 = Math.max(sgn * 1, sgn * 12.5);
          b.box(x0 * H, f + 2.4 * H, 12 * H, x1 * H, knee, 18 * H, AIDEN.pants);
          b.box(x0 * H, f, 12 * H, x1 * H, f + 2.4 * H, 23 * H, AIDEN.shoe);
        }
        b.box(-13 * H, knee, -8.5 * H, 13 * H, hipY + 5 * H, 8.5 * H, AIDEN.pants); // the hips: leaning forward, the sweater's hem stays on them
        b.box(-14 * H, knee - 3 * H, -10 * H, 14 * H, knee, 9 * H, '#14100E');
        b.box(-2 * H, f, -2 * H, 2 * H, knee - 3 * H, 2 * H, '#14100E');
        b.box(-11 * H, f, -11 * H, 11 * H, f + 1.2 * H, 10 * H, '#14100E');
        const m = solid(b.geometry(), mat, { cast: false });
        root.add(m);
        this.seatMesh = m;
        return m;
      },
      planted: { L: null, R: null },
      // Two-bone IK: put this wrist at a world point, the hand flat. The arm is in the shoulder's y-z plane, swung out by rotation.z and
      // up by rotation.x, as in set(). The target stays where it is whatever the body does, so a planted hand does not slide.
      // swivel turns the arm about the shoulder-to-wrist line, elbow outward when positive: the wrist does not move, the elbow does.
      reach(side, target, swivel = 0.35) {
        const arm = this.arms[side];
        this.root.updateMatrixWorld(true);
        const L1 = ARM * H;
        const L2 = ARM * H;
        const p = torso.worldToLocal(new THREE.Vector3(...target)).sub(arm.shoulder.position);
        let d = p.length();
        const most = (L1 + L2) * 0.998;
        if (d > most) {
          p.multiplyScalar(most / d);
          d = most;
        }
        const el = -Math.acos(Math.max(-1, Math.min(1, (d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2))));
        const ay = -L1 - L2 * Math.cos(el);
        const az = -L2 * Math.sin(el);
        const sz = Math.asin(Math.max(-1, Math.min(1, p.x / -ay)));
        const yy = ay * Math.cos(sz);
        const sx = Math.atan2(p.z, p.y) - Math.atan2(az, yy);
        arm.shoulder.rotation.set(sx, 0, sz);
        if (swivel) {
          // arm.side is -1 for local -x. Positive about the shoulder-to-wrist axis takes the elbow to that side.
          const q = new THREE.Quaternion().setFromAxisAngle(p.clone().normalize(), -arm.side * swivel);
          arm.shoulder.quaternion.premultiply(q);
        }
        arm.elbow.rotation.set(el, 0, 0);
        this.root.updateMatrixWorld(true);
        // The hand lies flat along the forearm's way: -y along that line, +z straight up, whatever the arm's roll.
        const a = arm.elbow.getWorldPosition(new THREE.Vector3());
        const b = arm.hand.getWorldPosition(new THREE.Vector3());
        const along = b.sub(a);
        along.y = 0;
        along.normalize();
        const yAxis = along.clone().negate();
        const zAxis = new THREE.Vector3(0, 1, 0);
        const xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
        const flat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
        const inv = new THREE.Quaternion();
        arm.elbow.getWorldQuaternion(inv).invert();
        arm.hand.quaternion.copy(inv.multiply(flat));
      },
      set({ mouth: open = 0, blink = false, headYaw = 0, headPitch = 0, headRoll = 0, expression = 'smile', armL: al = [0.04, 0.1, -0.04], armR: ar = [0.04, 0.1, 0.04], glow = 0 } = {}) {
        // closed: a thin bar. open: the rectangle grows downward and thins, to the reference's proportion at 1 (a quarter of the face wide, a tenth tall).
        const h = 0.34 + 1.5 * open;
        mouth.scale.set((5.8 - 1.5 * Math.min(1, open * 1.6)) * H, h * H, 1);
        mouth.position.y = (3.92 - h / 2) * H;
        // the two corner blocks: up is the closed soft smile, none is flat, down is a frown
        corners.visible = open < 0.3 && expression !== 'flat';
        corners.position.y = expression === 'panic' ? -0.86 * H : 0;
        eyesOpen.visible = !blink;
        eyesShut.visible = blink;
        headG.rotation.set(headPitch, headYaw, headRoll);
        armL.hand.quaternion.identity();
        armR.hand.quaternion.identity();
        for (const arm of [armL, armR]) for (const g of arm.fingers) g.rotation.x = 0.28;
        armL.shoulder.rotation.set(al[0], 0, al[2]);
        armL.elbow.rotation.set(al[1], 0, 0);
        armR.shoulder.rotation.set(ar[0], 0, ar[2]);
        armR.elbow.rotation.set(ar[1], 0, 0);
        mat.emissive.setScalar(glow);
      },
    };
    out.set();
    return out;
  }

  // ---------- talk curve ----------
  // No voice in this look test, so talking is a seeded curve. It imitates the measured mouth: 1 to 7 open runs per shot, a value
  // that changes every frame, a first opening 3 to 10 frames after the cut, and a snap to 0 at the end of a run.
  function talkCurve({ seed, duration, fps = 30, start = 0.2, end = null, runs = 3, peak = 1 }) {
    const r = seeded(seed);
    const stop = end ?? duration - 0.1;
    const span = stop - start;
    const list = [];
    let at = start;
    for (let i = 0; i < runs; i++) {
      const len = (span / runs) * (0.62 + 0.3 * r());
      list.push({ t0: at, t1: Math.min(stop, at + len), peak: peak * (0.55 + 0.45 * r()), rate: 3 + r() * 3, phase: r() * 6.28 });
      at += span / runs;
    }
    return (t) => {
      const q = Math.round(t * fps) / fps; // same value for the same frame, however t was rounded by the seek
      for (const b of list) {
        if (q < b.t0 || q > b.t1) continue;
        const u = (q - b.t0) / (b.t1 - b.t0);
        const env = Math.min(1, u / 0.22) * (u > 0.72 ? Math.max(0.28, 1 - (u - 0.72) / 0.28 * 0.72) : 1);
        const wob = 0.72 + 0.28 * Math.sin(q * b.rate * 6.283 + b.phase);
        return b.peak * env * wob;
      }
      return 0;
    };
  }

  return { LIGHT, occlude, markWalls, roomLight, seeded, Blocks, gridInto, blockMat, glowMat, solid, linear, makeClawd, makeCodey, makeAiden, talkCurve, CLAWD_ROWS };
})();
