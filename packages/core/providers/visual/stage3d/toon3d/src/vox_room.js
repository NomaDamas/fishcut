// The voxel cast's room: a study with a desk, a laptop, two monitors, a window and a bookshelf, at dusk by default, lit by one rig
// whose values live in ROOM_LIGHT and nowhere else; by day or at night the rig is TIMES[time] (timeRig). Options add a doorway in
// the front wall with a door that swings out into a lit hallway, a trackpad, and a laptop screen a module draws every frame. Read as Toon3D.voxRoom. Everything is a function of t: dust and glints come from seeded tables
// and the shot time, never from a clock or state kept between frames.
// ANCHORS are the room's named places in world metres. The kit's vox-room stage hands them to Toon3D.cast, and a continuity ledger
// names them; their positions are written here only.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const { place, lerp, V } = T3;
  const { seeded, Blocks, solid, blockMat, occlude, markWalls } = T3.vox;
  const THREE = window.THREE;
  const FPS = 30;
  const frameOf = (t) => Math.round(t * FPS);
  const clamp01 = (x) => Math.max(0, Math.min(1, x));

  const NEUTRAL_GRADE = { curve: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1], sat: [1, 1, 1], tintS: [0, 0, 0], tintM: [0, 0, 0], tintH: [0, 0, 0], vig: [0, 0.6] };
  const DESK = 0.76;

  // A plain stage with the sky and the preset's lights removed, so each shot owns its light. It keeps the painted post stack:
  // lens blur, HDR bloom over 1.0, neutral tone map (keeps saturated colour) and an adjustable vignette.
  function bareStage(makePaintedStage) {
    const scene = makePaintedStage({ light: 'golden', shadowSize: 1, shadowRes: 256, grade: NEUTRAL_GRADE });
    for (const c of [...scene.children]) scene.remove(c);
    scene.fog = null;
    scene.userData.sky = new THREE.Object3D();
    return scene;
  }

  // ---------- camera ----------
  // One curve for every shot, as measured: image scale 0.79 to 1.0, nearly still for the first 7 to 8 frames, ease-in-out,
  // settled just before the end, stretched to the shot length. Dolly, not zoom: the target plane scales exactly by s and the
  // room keeps its parallax. No shake.
  function pushScale(t, frames) {
    const f = t * FPS;
    const u = clamp01((f - 7.5) / (frames * 0.945 - 7.5));
    const k = u * u * u * (u * (u * 6 - 15) + 10);
    return 0.79 + 0.21 * k;
  }
  function pushCam(camera, t, frames, end, target, { pan = [0, 0, 0] } = {}) {
    const s = pushScale(t, frames);
    const pos = [0, 1, 2].map((i) => target[i] + (end[i] - target[i]) / s);
    const q = (1 - s) / 0.21; // 1 at the start, 0 at the end
    place(camera, [pos[0] + pan[0] * q, pos[1] + pan[1] * q, pos[2] + pan[2] * q], [target[0] + pan[0] * q, target[1] + pan[1] * q, target[2] + pan[2] * q]);
    return s;
  }
  // How many world units one pixel of a 720-wide frame is at this distance. Lets bobs be written in those pixels.
  const worldPer720px = (camera, dist) => (2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / 1280;

  // ---------- light ----------
  function rig(scene, { key, fill, hemi, points = [], size = 2, target = [0, 1, -0.8], res = 4096 }) {
    if (hemi) scene.add(new THREE.HemisphereLight(hemi[0], hemi[1], hemi[2]));
    let keyLight = null;
    if (key) {
      keyLight = new THREE.DirectionalLight(key.color, key.i);
      keyLight.position.set(target[0] + key.dir[0], target[1] + key.dir[1], target[2] + key.dir[2]);
      keyLight.target.position.set(...target);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(res, res);
      const c = keyLight.shadow.camera;
      c.left = c.bottom = -size;
      c.right = c.top = size;
      c.near = 0.2;
      c.far = 16;
      keyLight.shadow.bias = -0.0003;
      keyLight.shadow.normalBias = 0.004;
      keyLight.shadow.radius = 6;
      scene.add(keyLight, keyLight.target);
    }
    for (const f of fill || []) {
      const l = new THREE.DirectionalLight(f.color, f.i);
      l.position.set(target[0] + f.dir[0], target[1] + f.dir[1], target[2] + f.dir[2]);
      l.target.position.set(...target);
      scene.add(l, l.target);
    }
    for (const p of points) {
      const l = new THREE.PointLight(p.color, p.i, p.range ?? 0, p.decay ?? 2);
      l.position.set(...p.pos);
      scene.add(l);
    }
    return keyLight;
  }

  // ---------- the room's one lighting rig ----------
  // Every source is in the world, on from the first frame of every cut, and never written again. Values live here and nowhere else.
  const ROOM_LIGHT = {
    ambient: { sky: '#B4A8C8', ground: '#70442A', i: 0.34 },
    // dusk through the window, from behind the desk, high: cool on tops and on whatever faces the window
    sky: { dir: [2.0, 1.6, -2.6], color: '#BDB6F0', i: 1.1 },
    // the room's warm lamp, high in the corner behind the camera of the wide shot
    lamp: { pos: [-2.4, 2.95, 2.5], target: [0.2, 0.85, -0.55], color: '#FFCFA6', i: 46, angle: 0.6, penumbra: 0.9 },
    // a desk lamp at the left end of the desk, low, shaded toward the room
    deskLamp: { pos: [-1.5, 1.32, -0.82], target: [0.1, 1.1, 0.2], color: '#FFA662', i: 4.2, angle: 0.62, penumbra: 0.9 },
    // the laptop's screen: cool, wide, weak, thrown from the glass along the way it faces
    screen: { color: '#D8E2FF', i: 2.7, angle: 1.05, penumbra: 1, back: 0.35 },
  };
  function spot(scene, pos, target, { color, i, angle, penumbra }, res = 2048, near = 0.1, far = 9) {
    const l = new THREE.SpotLight(color, i, 0, angle, penumbra, 2);
    l.position.set(...pos);
    l.target.position.set(...target);
    l.castShadow = true;
    l.shadow.mapSize.set(res, res);
    l.shadow.camera.near = near;
    l.shadow.camera.far = far;
    l.shadow.bias = -0.0004;
    l.shadow.normalBias = 0.006;
    l.shadow.radius = 5;
    scene.add(l, l.target);
    return l;
  }
  function roomRig(scene, rm) {
    const R = ROOM_LIGHT;
    scene.add(new THREE.HemisphereLight(R.ambient.sky, R.ambient.ground, R.ambient.i));
    const sky = new THREE.DirectionalLight(R.sky.color, R.sky.i);
    sky.position.set(R.sky.dir[0], R.sky.dir[1], R.sky.dir[2]);
    sky.target.position.set(0, 0, 0);
    scene.add(sky, sky.target);
    spot(scene, R.lamp.pos, R.lamp.target, R.lamp, 4096, 0.5, 12);
    spot(scene, R.deskLamp.pos, R.deskLamp.target, R.deskLamp, 2048, 0.1, 7);
    const c = rm.screenCentre;
    // the lid leans back 0.26 rad, so the glass faces forward and a little up
    // A screen is an area, not a point: near it the light falls off slowly. A point set back behind the glass has that falloff, and its shadow map starts past the lid.
    const back = R.screen.back;
    return spot(scene, [c[0], c[1] - back * 0.257, c[2] - back * 0.966], [c[0], c[1] + 0.26, c[2] + 1], R.screen, 2048, back + 0.04, 5);
  }

  // The room by day and at night. Dusk is ROOM_LIGHT (roomRig). Every source has a cause: by day the sun through the window; at
  // night the laptop's screen (its key, the glow off the glass, its light caught on whatever sits in front of it on the desk, a
  // thin spill toward the doorway) and, with a doorway, one hall lamp. room: the voxel shader's window and bounce (vox.roomLight).
  const TIMES = {
    dusk: { room: { win: ['#B4AAE8', 1.0], bounce: ['#FF9A58', 0.7], ao: 1 } },
    day: {
      room: { win: ['#FFF0D2', 1.25], bounce: ['#FFD8A0', 0.8], ao: 1 },
      hemi: ['#D8E8FF', '#8A6A4A', 0.85],
      sun: { key: { color: '#FFE4B8', i: 2.6, dir: [1.8, 2.6, -2.8] }, size: 2.6, target: [0.2, 0.9, -0.6], res: 4096 },
      screen: ['#E8EEFF', 0.9],
      glint: { size: 0.3, gain: 1.4 },
    },
    night: {
      room: { win: ['#2B3560', 0.2], bounce: ['#3C5AA0', 0.1], ao: 1 },
      hemi: ['#1A2244', '#05040A', 0.06],
      moon: { color: '#5A6FB0', i: 0.2, pos: [2.0, 1.6, -2.6] },
      screen: ['#E2E9FF', 0.5],
      glow: { color: '#A9C4FF', i: 0.12, reach: 0.6 },
      // the screen's light caught on the back and sides of whatever sits on the desk right in front of the laptop: short reach,
      // warmer white behind and to the left (a blue-white fill turns an orange body pink)
      caught: [[-0.06, 0.95, 0.02, 2.4, 0.9, '#FFDDBE'], [0.3, 1.0, -0.55, 0.4, 0.48, '#D8E2FF'], [-0.5, 0.92, -0.45, 1.1, 0.6, '#FFDDBE']],
      spill: { color: '#9FB4F0', i: 3.2, reach: 6.5, angle: 0.27, penumbra: 0.9, target: [-1.5, 1.2, 3.12] },
      hallLamp: { color: '#FFC98A', i: 1.4, reach: 2.4, pos: [-0.85, 2.3, 4.35] },
    },
  };
  // The day or night rig on a room built with that time. Returns the lights that come from the screen, which fade as its lid
  // shuts, and the glint on the lid's top edge (null at night).
  function timeRig(scene, rm, time, { door = false, glint = true } = {}) {
    const T = TIMES[time];
    if (!T || time === 'dusk') throw new Error(`timeRig: time "${time}" is one of day, night (dusk is roomRig)`);
    scene.add(new THREE.HemisphereLight(...T.hemi));
    const c = rm.screenCentre;
    const back = 0.35;
    const screenSpot = ([color, i]) => spot(scene, [c[0], c[1] - back * 0.257, c[2] - back * 0.966], [c[0], c[1] + 0.26, c[2] + 1], { color, i, angle: 1.1, penumbra: 1 }, 2048, back + 0.04, 6);
    const screen = [];
    let glinted = null;
    if (time === 'day') {
      rig(scene, T.sun);
      if (c) screen.push(screenSpot(T.screen));
      if (glint && rm.laptopTop) glinted = star(scene, rm.laptopTop, T.glint.size, { gain: T.glint.gain });
      return { screen, glint: glinted };
    }
    const moon = new THREE.DirectionalLight(T.moon.color, T.moon.i);
    moon.position.set(...T.moon.pos);
    scene.add(moon, moon.target);
    if (c) {
      screen.push(screenSpot(T.screen));
      const glow = new THREE.PointLight(T.glow.color, T.glow.i, T.glow.reach, 2);
      glow.position.set(c[0], c[1] + 0.02, c[2] + 0.24);
      scene.add(glow);
      screen.push(glow);
      for (const [x, y, z, i, reach, col] of T.caught) {
        const lit = new THREE.PointLight(col, i, reach, 1);
        lit.position.set(x, y, z);
        scene.add(lit);
      }
      if (door) {
        const S = T.spill;
        const spill = new THREE.SpotLight(S.color, S.i, S.reach, S.angle, S.penumbra, 1);
        spill.position.set(c[0], c[1] + 0.15, c[2] + 0.4);
        spill.target.position.set(...S.target);
        scene.add(spill, spill.target);
      }
    }
    if (door) {
      const H = T.hallLamp;
      const lamp = new THREE.PointLight(H.color, H.i, H.reach, 2);
      lamp.position.set(...H.pos);
      scene.add(lamp);
    }
    return { screen, glint: null };
  }

  // ---------- screen textures, drawn here ----------
  function canvasTex(w, h, paint) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    paint(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 16;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  }
  // Screens carry no words: a lit page of bars, a warning panel, or a dark glass. A cut that needs a real screen passes an image.
  function barLines(g, rows, x, y, lead, colors, seed, maxW) {
    const r = seeded(seed);
    for (let i = 0; i < rows; i++) {
      const c = colors[Math.floor(r() * colors.length)];
      g.fillStyle = c;
      const indent = r() < 0.3 ? 40 : 0;
      g.fillRect(x + indent, y + i * lead, maxW * (0.18 + r() * 0.74), lead * 0.36);
    }
  }
  const SCREENS = {
    lit: () => canvasTex(1536, 960, (g, W, H) => {
      g.fillStyle = '#0B0F16';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#141B26';
      g.fillRect(0, 0, W, 74);
      barLines(g, 28, 60, 112, 29, ['#6FD48A', '#6FD48A', '#E5B56A', '#E5905E', '#7E8896', '#7E8896', '#7E8896'], 11, 1200);
    }),
    warning: () => canvasTex(1536, 960, (g, W, H) => {
      g.fillStyle = '#030406';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = '#F0CF7E';
      g.lineWidth = 9;
      g.strokeRect(100, 240, W - 200, 480);
      barLines(g, 3, 170, 330, 110, ['#F0CF7E', '#E8E4DA', '#8D8A82'], 5, 900);
    }),
    off: () => canvasTex(16, 16, (g, W, H) => {
      g.fillStyle = '#020203';
      g.fillRect(0, 0, W, H);
    }),
  };
  // ---------- star and dust ----------
  let starTexture = null;
  function starTex() {
    if (starTexture) return starTexture;
    starTexture = canvasTex(512, 512, (g, W) => {
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, W);
      g.globalCompositeOperation = 'lighter';
      const c = W / 2;
      const glow = g.createRadialGradient(c, c, 0, c, c, c * 0.42);
      glow.addColorStop(0, 'rgba(255,255,255,1)');
      glow.addColorStop(0.18, 'rgba(225,230,255,0.55)');
      glow.addColorStop(1, 'rgba(160,170,255,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, W, W);
      const streak = (dx, dy, len, width) => {
        const grad = dx ? g.createLinearGradient(c - len, 0, c + len, 0) : g.createLinearGradient(0, c - len, 0, c + len);
        grad.addColorStop(0, 'rgba(180,190,255,0)');
        grad.addColorStop(0.5, 'rgba(255,255,255,1)');
        grad.addColorStop(1, 'rgba(180,190,255,0)');
        g.fillStyle = grad;
        if (dx) g.fillRect(c - len, c - width, len * 2, width * 2);
        else g.fillRect(c - width, c - len, width * 2, len * 2);
      };
      streak(1, 0, c * 0.98, 4);
      streak(1, 0, c * 0.6, 9);
      streak(0, 1, c * 0.16, 1.5);
    });
    return starTexture;
  }
  // The cross-shaped glint that sits on a monitor or laptop top edge. HDR so the bloom pass catches it.
  function star(scene, pos, size, { gain = 3.5, tint = [0.82, 0.88, 1] } = {}) {
    const mat = new THREE.SpriteMaterial({ map: starTex(), color: new THREE.Color(tint[0] * gain, tint[1] * gain, tint[2] * gain), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, depthTest: true });
    const s = new THREE.Sprite(mat);
    s.position.set(...pos);
    s.scale.set(size, size, 1);
    scene.add(s);
    return s;
  }
  let dotTexture = null;
  const dotTex = () => {
    if (dotTexture) return dotTexture;
    dotTexture = canvasTex(64, 64, (g, W) => {
      const grad = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.55, 'rgba(255,255,255,0.75)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, W, W);
    });
    return dotTexture;
  };
  // Dust seeded in the frustum of the shot's end camera: near ones are small hard squares, far ones soft dots. Sizes are pixels
  // of the 1080-wide frame at the mote's own depth, so a shot's framing cannot blow them up. Each one drifts on its own.
  function dust(scene, { seed, end, target, fov, near, far, squares = 16, dots = 26, sq = 11, dot = 16, gain = 1.0 }) {
    const r = seeded(seed);
    const eye = V(...end);
    const fwd = V(...target).sub(eye).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, V(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const tan = Math.tan((fov * Math.PI) / 360);
    const make = (count, range2, px, soft) => {
      const items = [];
      for (let i = 0; i < count; i++) {
        const d = lerp(range2[0], range2[1], r());
        const halfH = d * tan * 1.2;
        const p = eye.clone().addScaledVector(fwd, d).addScaledVector(right, (r() * 2 - 1) * halfH * (9 / 16)).addScaledVector(up, (r() * 2 - 1) * halfH);
        const perPx = (2 * d * tan * (9 / 16)) / 1080;
        items.push({ p, v: [(r() - 0.5) * 0.05, -0.012 - r() * 0.025, (r() - 0.5) * 0.04], ph: r() * 6.28, sz: px * perPx * (0.65 + r() * 0.8), w: 0.5 + r() * 0.8 });
      }
      const mat = soft
        ? new THREE.MeshBasicMaterial({ map: dotTex(), color: new THREE.Color(0.95 * gain, 0.82 * gain, 0.62 * gain), transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending })
        : new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9 * gain, 0.78 * gain, 0.58 * gain) });
      const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, count);
      mesh.frustumCulled = false;
      scene.add(mesh);
      return { items, mesh };
    };
    const sets = [make(squares, near, sq, false), make(dots, far, dot, true)];
    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    return (t, camera) => {
      for (const { items, mesh } of sets) {
        items.forEach((d, i) => {
          pos.set(d.p.x + d.v[0] * t + Math.sin(t * d.w + d.ph) * 0.012, d.p.y + d.v[1] * t + Math.cos(t * d.w * 0.8 + d.ph) * 0.008, d.p.z + d.v[2] * t);
          scl.setScalar(d.sz);
          m.compose(pos, camera.quaternion, scl);
          mesh.setMatrixAt(i, m);
        });
        mesh.instanceMatrix.needsUpdate = true;
      }
    };
  }

  // A soft dark oval just above a surface: cheap contact shadow, not lit, for what the shadow map leaves floating.
  let aoTexture = null;
  function contact(scene, [x, y, z], rx, rz, alpha = 0.55) {
    if (!aoTexture) {
      aoTexture = canvasTex(128, 128, (g, W) => {
        const grad = g.createRadialGradient(W / 2, W / 2, W * 0.12, W / 2, W / 2, W / 2);
        grad.addColorStop(0, 'rgba(0,0,0,1)');
        grad.addColorStop(0.55, 'rgba(0,0,0,0.6)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, W, W);
      });
    }
    const m = new THREE.Mesh(new THREE.PlaneGeometry(rx * 2, rz * 2), new THREE.MeshBasicMaterial({ map: aoTexture, transparent: true, opacity: alpha, depthWrite: false, color: 0x000000 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y + 0.003, z);
    m.renderOrder = 1;
    scene.add(m);
    return m;
  }

  // ---------- the room ----------
  const PLANK = ['#7A4426', '#6A381E', '#86502C', '#724024'];
  const BOOKS = ['#8E2A1E', '#C9B48E', '#B7762A', '#2E4A33', '#1D2A44', '#3D1F3A', '#A9502A', '#D6C49C', '#5A1E1A', '#25402F'];
  // collider: the name the overlap check gives these boxes ('wall', 'desk'), so contact rules read names, not positions
  function addBoxes(scene, list, opts, shadow = {}, collider = null) {
    const b = new Blocks();
    for (const x of list) b.box(...x);
    const m = solid(b.geometry(), blockMat({ roughness: 0.82, ...opts }), shadow);
    if (collider) m.userData.collider = collider;
    scene.add(m);
    return m;
  }
  // time: 'dusk' (default), 'day' or 'night': the sky and the forest outside (the light is roomRig or timeRig). door: a doorway in
  // the front wall, a door that swings out into a hallway behind it, lit by its own lamps (out.door). trackpad: a pad below the
  // keys. laptop 'live': a blank canvas on the glass that a module draws on every frame (out.screenCanvas). out.setLid(k) shuts
  // the lid (0 open, 1 shut on the base).
  function room(scene, { monitors = true, screenSmall = null, laptop = 'lit', laptopPos = [-0.02, DESK, -0.84], desk = true, window: win = true, screenGain = 1.5, laptopTex = null, bandGain = 1, wild = [], time = 'dusk', door = false, trackpad = false } = {}) {
    if (!SKY[time]) throw new Error(`room: time "${time}" is one of ${Object.keys(SKY).join(', ')}`);
    const r = seeded(4242);
    const out = {};
    // floor: real planks with real gaps, turned diagonal
    const floor = new THREE.Group();
    floor.rotation.y = 0.62;
    const planks = new Blocks();
    const PW = 0.46;
    // boards with deep gaps; each board is cut into lengths of its own tint, so the floor is never one flat colour
    const tinted = (hex, amount) => {
      const c = new THREE.Color(hex);
      const k = 1 + (r() * 2 - 1) * amount;
      return [c.r * k, c.g * k, c.b * k];
    };
    for (let i = -16; i < 16; i++) {
      const base = PLANK[Math.floor(r() * PLANK.length)];
      let z = -9 - r() * 1.5;
      while (z < 9) {
        const len = 1.1 + r() * 1.6;
        planks.box(i * PW, -0.05, z, (i + 1) * PW - 0.03, 0, z + len - 0.012, tinted(base, 0.16));
        z += len;
      }
    }
    floor.add(solid(planks.geometry(), blockMat({ roughness: 0.72 }), { cast: false }));
    floor.userData.collider = 'floor';
    scene.add(floor);
    const under = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: 0x050201 }));
    under.rotation.x = -Math.PI / 2;
    under.position.y = -0.045;
    scene.add(under);

    // walls, ceiling. The back wall has the window hole x -1.7..1.7, y 1.04..2.72.
    const WALL = '#C49878';
    const ZB = -1.9;
    // wild: walls taken out for this setup, as on a set. Only ever a wall behind the camera, which the push would otherwise cross.
    const walls = [
      ...(wild.includes('back') ? [] : [[-3.5, 0, ZB - 0.2, -1.7, 3.4, ZB, WALL], [1.7, 0, ZB - 0.2, 3.5, 3.4, ZB, WALL], [-1.7, 0, ZB - 0.2, 1.7, 1.04, ZB, WALL], [-1.7, 3.04, ZB - 0.2, 1.7, 3.4, ZB, WALL]]),
      ...(wild.includes('left') ? [] : [[-3.7, 0, ZB - 0.2, -3.5, 3.4, 3.6, WALL]]),
      [3.5, 0, ZB - 0.2, 3.7, 3.4, 3.6, WALL],
      [-3.7, 3.4, ZB - 0.2, 3.7, 3.6, 3.6, '#2A1208'],
    ];
    // Wall boards: same flat planes, cut into upright boards of their own tint. The keys sit above the ceiling: a casting shell would shadow the whole room.
    const wallBoards = [];
    for (const [x0, y0, z0, x1, y1, z1, hex] of walls) {
      if (hex !== WALL) {
        wallBoards.push([x0, y0, z0, x1, y1, z1, hex]);
        continue;
      }
      const alongX = x1 - x0 > z1 - z0;
      const from = alongX ? x0 : z0;
      const to = alongX ? x1 : z1;
      for (let a = from; a < to - 1e-4; a += 0.34) {
        const b = Math.min(to, a + 0.34);
        const t = tinted(WALL, 0.07);
        wallBoards.push(alongX ? [a, y0, z0, b, y1, z1, t] : [x0, y0, a, x1, y1, b, t]);
      }
    }
    addBoxes(scene, wallBoards, { emissive: new THREE.Color('#C07040'), emissiveIntensity: 0.05 }, { cast: false }, 'wall');
    occlude(-40, -2, -40, 40, 0, 40); // floor
    occlude(-1.7, 0, ZB - 0.2, -3.5, 3.4, ZB);
    occlude(1.7, 0, ZB - 0.2, 3.5, 3.4, ZB);
    occlude(-1.7, 0, ZB - 0.2, 1.7, 1.04, ZB);
    occlude(-1.7, 3.04, ZB - 0.2, 1.7, 3.4, ZB);
    occlude(-3.7, 0, ZB - 0.2, -3.5, 3.4, 3.6);
    occlude(3.5, 0, ZB - 0.2, 3.7, 3.4, 3.6);
    occlude(-3.7, 3.4, ZB - 0.2, 3.7, 3.6, 3.6);
    if (door) {
      // the front wall around its doorway, so whatever stands in the hole is not read as inside the wall
      occlude(-3.5, 0, 3.4, DOORWAY.x0, 3.6, 3.6);
      occlude(DOORWAY.x1, 0, 3.4, 3.5, 3.6, 3.6);
      occlude(DOORWAY.x0, DOORWAY.y1, 3.4, DOORWAY.x1, 3.6, 3.6);
    } else occlude(-3.5, 0, 3.4, 3.5, 3.6, 3.6);
    if (win) {
      occlude(-1.76, 1.0, ZB - 0.14, 1.76, 1.08, ZB + 0.04);
      occlude(-1.76, 3.0, ZB - 0.14, 1.76, 3.08, ZB + 0.04);
    }
    markWalls();
    // skirting
    if (!wild.includes('back')) addBoxes(scene, [[-3.5, 0, ZB, 3.5, 0.12, ZB + 0.03, '#4A2412']], {}, { cast: false }, 'wall');
    // Front wall behind the camera of the WS, in front of it for the CU: horizontal wood bands, a dark door and a ledge.
    const bands = [];
    const BAND = ['#A47A58', '#8A6444', '#987050', '#7C583C'];
    for (let i = 0; i < 14; i++) {
      let x = -3.5 - r() * 0.6;
      while (x < 3.5) {
        const len = 0.9 + r() * 1.3;
        bands.push([Math.max(-3.5, x), i * 0.26, 3.4, Math.min(3.5, x + len - 0.006), (i + 1) * 0.26 - 0.012, 3.6, tinted(BAND[i % BAND.length], 0.13)]);
        x += len;
      }
    }
    if (!wild.includes('front')) {
      // with a doorway the bands are the same boards with the hole cut out, and the painted door and its lintel give way to it
      const D = DOORWAY;
      const cut = door ? bands.flatMap((b) => (b[1] < D.y1 ? [[b[0], Math.min(b[3], D.x0)], [Math.max(b[0], D.x1), b[3]]].filter(([u, v]) => v - u > 0.01).map(([u, v]) => [u, b[1], b[2], v, b[4], b[5], b[6]]) : [b])) : bands;
      addBoxes(scene, cut, { color: new THREE.Color(bandGain, bandGain, bandGain) }, { cast: false }, 'wall');
      addBoxes(scene, door ? [[0.7, 1.52, 3.2, 2.5, 1.58, 3.4, '#B98A5C']] : [[-2.0, 0, 3.36, -1.05, 2.2, 3.4, '#2E1309'], [-2.1, 2.2, 3.32, -0.95, 2.3, 3.4, '#A6764C'], [0.7, 1.52, 3.2, 2.5, 1.58, 3.4, '#B98A5C']], {}, { cast: false }, 'wall');
      if (door) out.door = doorway(scene, time);
    }

    if (win) {
      // window frame: cream bars, a cross, a deep sill
      const CREAM = '#EADBC6';
      addBoxes(scene, [
        [-1.76, 3.0, ZB - 0.14, 1.76, 3.08, ZB + 0.04, CREAM],
        [-1.76, 1.0, ZB - 0.14, -1.68, 3.08, ZB + 0.04, CREAM], [1.68, 1.0, ZB - 0.14, 1.76, 3.08, ZB + 0.04, CREAM],
        [0.34, 1.04, ZB - 0.12, 0.46, 3.04, ZB + 0.02, CREAM], [-1.7, 2.12, ZB - 0.12, 1.7, 2.21, ZB + 0.02, CREAM],
        [-1.84, 0.95, ZB - 0.14, 1.84, 1.08, ZB + 0.22, CREAM],
      ], { emissive: new THREE.Color('#FFD2A8'), emissiveIntensity: 0.32 }, {}, 'window');
      // the sky of the time of day
      const skyTex = canvasTex(32, 256, (g, W, H) => {
        const grad = g.createLinearGradient(0, 0, 0, H);
        // The same sky from every camera: a low camera sees the middle of this gradient through the window, a high one the bottom, and they must not read as two times of day.
        for (const [k, c] of SKY[time]) grad.addColorStop(k, c);
        g.fillStyle = grad;
        g.fillRect(0, 0, W, H);
      });
      const sky = new THREE.Mesh(new THREE.PlaneGeometry(90, 34), new THREE.MeshBasicMaterial({ map: skyTex, fog: false }));
      sky.position.set(0, 12, -32);
      scene.add(sky);
      // conifers in three depths, plus a dark ground with trunks showing under the near row
      const tr = seeded(99);
      const treeMat = (hex) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex) });
      // Dusk all the way down: from above, a camera looks through the lower pane at the near trees and the ground, and those must not read as a night sky.
      // the house stands on a rise: the treetops sit below eye level, so every camera height sees them against the sky, not a wall of near trunks
      const FOREST_Y = -0.7;
      const rows = [[-20, 44, 0x1E2342, 4.4], [-14, 56, 0x1A1E3A, 3.3], [-9, 48, 0x161932, 2.1], [-5, 40, 0x13152C, 1.25]];
      // by day the forest is green in the sun; at dusk and at night it stays the dusk navy
      const forest = (hex) => (time === 'day' ? DAY_FOREST[hex] : hex);
      for (const [z, count, hex0, base] of rows) {
        const hex = forest(hex0);
        const cone = new THREE.ConeGeometry(1, 1, 4);
        const trees = new THREE.InstancedMesh(cone, treeMat(hex), count);
        const m = new THREE.Matrix4();
        for (let i = 0; i < count; i++) {
          const x = -19 + (38 * (i + tr())) / count;
          const h = base * (0.62 + tr() * 0.62);
          const w = h * (0.17 + tr() * 0.08);
          m.compose(new THREE.Vector3(x, h / 2 + FOREST_Y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, tr() * 3, 0)), new THREE.Vector3(w, h, w));
          trees.setMatrixAt(i, m);
        }
        trees.frustumCulled = false;
        scene.add(trees);
        const mass = new THREE.Mesh(new THREE.PlaneGeometry(90, base * 0.3), treeMat(hex));
        mass.position.set(0, FOREST_Y + base * 0.15, z - 0.2);
        scene.add(mass);
      }
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(90, 30), treeMat(forest(0x2A2F58)));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(0, 0.2, -18); // above the room's floor, which runs out under the back wall
      scene.add(ground);
    }

    if (desk) {
      // desk
      occlude(-1.75, DESK - 0.05, -1.55, 1.75, DESK, -0.3);
      occlude(-1.68, 0, -1.5, -1.58, DESK - 0.05, -0.4);
      occlude(1.58, 0, -1.5, 1.68, DESK - 0.05, -0.4);
      occlude(-1.68, 0.2, -1.5, 1.68, DESK - 0.14, -1.44);
      const deskPlanks = [];
      for (let i = 0; i < 6; i++) deskPlanks.push([-1.75, DESK - 0.05, -1.55 + i * 0.2083, 1.75, DESK, -1.55 + (i + 1) * 0.2083 - 0.006, PLANK[i % 4]]);
      addBoxes(scene, deskPlanks, {}, {}, 'desk');
      addBoxes(scene, [[-1.75, DESK - 0.08, -1.55, 1.75, DESK - 0.03, -0.312, '#1E0E06']], {}, { cast: false }, 'desk'); // dark under the gaps
      addBoxes(scene, [
        [-1.75, DESK - 0.14, -0.34, 1.75, DESK - 0.05, -0.3, '#5E3218'],
        [-1.68, 0, -1.5, -1.58, DESK - 0.05, -0.4, '#3A1D0E'], [1.58, 0, -1.5, 1.68, DESK - 0.05, -0.4, '#3A1D0E'],
        [-1.68, 0.2, -1.5, 1.68, DESK - 0.14, -1.44, '#3A1D0E'],
      ], {}, {}, 'desk');
      if (monitors) {
        const mon = (cx, w, h, z, screen) => {
          const y0 = DESK + 0.22;
          contact(scene, [cx, DESK, z - 0.05], 0.3, 0.18);
          occlude(cx - w / 2, y0, z - 0.03, cx + w / 2, y0 + h, z);
          occlude(cx - 0.05, DESK, z - 0.06, cx + 0.05, y0, z - 0.03);
          occlude(cx - 0.2, DESK, z - 0.16, cx + 0.2, DESK + 0.02, z + 0.06);
          addBoxes(scene, [
            [cx - w / 2, y0, z - 0.03, cx + w / 2, y0 + h, z, '#17131B'],
            [cx - 0.05, DESK, z - 0.06, cx + 0.05, y0, z - 0.03, '#120F15'],
            [cx - 0.2, DESK, z - 0.16, cx + 0.2, DESK + 0.02, z + 0.06, '#120F15'],
          ], {}, {}, 'monitor');
          const face = new THREE.Mesh(
            new THREE.PlaneGeometry(w - 0.03, h - 0.03),
            screen
              ? new THREE.MeshBasicMaterial({ map: screen, color: new THREE.Color(1.5, 1.5, 1.5) })
              : new THREE.MeshStandardMaterial({ color: '#2A2230', roughness: 0.4 }),
          );
          face.position.set(cx, y0 + h / 2, z + 0.002);
          scene.add(face);
          return { top: [cx, y0 + h, z + 0.02], w, h };
        };
        out.left = mon(-0.82, 1.18, 0.66, -1.26, null);
        out.right = mon(1.02, 1.0, 0.7, -1.2, null);
        if (screenSmall) {
          // the small display the tabs live on, in front of the big dark one
          const cx = -0.34;
          const z = -1.02;
          const w = 0.74;
          const h = 0.46;
          const y0 = DESK + 0.1;
          const back = new THREE.Group();
          back.position.set(cx, y0, z);
          back.rotation.x = -0.14;
          const bb = new Blocks().box(-w / 2, 0, -0.022, w / 2, h, 0, '#3A3440');
          back.add(solid(bb.geometry(), blockMat({ roughness: 0.5 })));
          const glass = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.03, h - 0.03), new THREE.MeshBasicMaterial({ map: screenSmall, color: new THREE.Color(1.5, 1.5, 1.5) }));
          glass.position.set(0, h / 2, 0.001);
          back.add(glass);
          back.userData.collider = 'monitor';
          scene.add(back);
          addBoxes(scene, [[cx - 0.04, DESK, z - 0.1, cx + 0.04, y0 + 0.05, z - 0.03, '#120F15'], [cx - 0.22, DESK, z - 0.16, cx + 0.22, DESK + 0.018, z + 0.14, '#B7ABC0']], { roughness: 0.45 }, {}, 'monitor');
          out.small = { top: [cx, y0 + h * Math.cos(0.14), z - h * Math.sin(0.14) + 0.012], w };
        }
      }
      // the desk lamp, so that light has a thing it comes from
      addBoxes(scene, [[-1.6, DESK, -0.94, -1.38, DESK + 0.025, -0.72, '#1A1410'], [-1.505, DESK, -0.845, -1.475, DESK + 0.42, -0.815, '#1A1410']], {}, {}, 'lamp');
      const shade = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.13, 0.2), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.25, 0.62) }));
      shade.position.set(-1.49, DESK + 0.47, -0.83);
      shade.userData.collider = 'lamp';
      scene.add(shade);
      if (laptop) {
        const [lx, ly, lz] = laptopPos;
        contact(scene, [lx, ly, lz + 0.18], 0.36, 0.26);
        occlude(lx - 0.28, ly, lz, lx + 0.28, ly + 0.018, lz + 0.36);
        occlude(lx - 0.28, ly + 0.02, lz - 0.09, lx + 0.28, ly + 0.34, lz - 0.05);
        const W = 0.56;
        const D = 0.36;
        const BASE = '#B7ABC0';
        addBoxes(scene, [
          [lx - W / 2, ly, lz, lx + W / 2, ly + 0.0215, lz + D, BASE],
          [lx - W / 2 + 0.03, ly + 0.0215, lz + 0.04, lx + W / 2 - 0.03, ly + 0.022, lz + 0.23, '#1A1520'],
        ], { roughness: 0.85 }, {}, 'laptop');
        // Keys: a real grid, so a hand has something to land on and a close shot has something to read.
        const keys = [];
        const KW = 0.0345;
        for (let row = 0; row < 5; row++) for (let col = 0; col < 14; col++) {
          const x0 = lx - W / 2 + 0.036 + col * KW;
          const z0 = lz + 0.046 + row * 0.0352;
          keys.push([x0, ly + 0.022, z0, x0 + KW - 0.005, ly + 0.0245, z0 + 0.0302, '#2C2632']);
        }
        const keyMesh = addBoxes(scene, keys, { roughness: 0.9 }, { cast: false }, 'keys');
        if (trackpad) {
          // a flat lighter pad below the keys, for a finger to swipe
          addBoxes(scene, [[lx - 0.075, ly + 0.0215, lz + 0.255, lx + 0.075, ly + 0.0235, lz + 0.345, '#B9BEC6']], { roughness: 0.5 }, { cast: false }, 'trackpad');
          out.trackpad = [lx, ly + 0.0235, lz + 0.3];
        }
        out.keyTop = ly + 0.0245;
        // A pressed key goes down under the finger: its top verts move, the rest of the grid stays one mesh.
        {
          const P = keyMesh.geometry.attributes.position;
          const rest = P.array.slice();
          const perKey = P.count / keys.length;
          const down = new Set();
          out.keysUp = () => {
            for (const k of down) for (let i = k * perKey; i < (k + 1) * perKey; i++) P.setY(i, rest[i * 3 + 1]);
            if (down.size) P.needsUpdate = true;
            down.clear();
          };
          out.keyDown = (x, z, depth) => {
            const col = Math.floor((x - (lx - W / 2 + 0.036)) / KW);
            const row = Math.floor((z - (lz + 0.046)) / 0.0352);
            if (col < 0 || col > 13 || row < 0 || row > 4) return;
            const k = row * 14 + col;
            for (let i = k * perKey; i < (k + 1) * perKey; i++) if (rest[i * 3 + 1] > ly + 0.024) P.setY(i, rest[i * 3 + 1] - depth);
            P.needsUpdate = true;
            down.add(k);
          };
        }
        const lid = new THREE.Group();
        lid.position.set(lx, ly + 0.018, lz + 0.01);
        lid.rotation.x = -0.26;
        const LH = 0.35;
        const lidB = new Blocks();
        lidB.box(-W / 2, 0, -0.014, W / 2, LH, 0, '#5A5048');
        lid.add(solid(lidB.geometry(), blockMat({ roughness: 0.85 })));
        if (!laptopTex && !SCREENS[laptop] && laptop !== 'live') throw new Error(`room: laptop screen "${laptop}" is not one of ${[...Object.keys(SCREENS), 'live'].join(', ')}`);
        let tex = laptopTex || (laptop === 'live' ? null : SCREENS[laptop]());
        if (!tex) {
          // the glass as a canvas: the module that owns the screen's programme draws on it every frame and sets tex.needsUpdate
          const canvas = document.createElement('canvas');
          canvas.width = 1664;
          canvas.height = 992;
          tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 16;
          out.screenCanvas = { canvas, g: canvas.getContext('2d'), tex };
        }
        const face = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.04, LH - 0.04), new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(screenGain, screenGain, screenGain) }));
        face.position.set(0, LH / 2, 0.001);
        lid.add(face);
        lid.userData.collider = 'laptop_lid';
        scene.add(lid);
        out.lid = lid;
        // 0 open (the lid's -0.26 rad), 1 shut on the base
        out.setLid = (k) => {
          lid.rotation.x = -0.26 + (1.535 + 0.26) * clamp01(k);
        };
        out.laptopTop = [lx, ly + 0.018 + LH * Math.cos(0.26), lz + 0.01 - LH * Math.sin(0.26) + 0.012];
        // the bottom edge of the glass, where a second glint can sit: on the lit screen, not on the base
        out.laptopFront = [lx, ly + 0.018 + 0.03 * Math.cos(0.26), lz + 0.01 - 0.03 * Math.sin(0.26) + 0.012];
        out.screen = face.material;
        out.screenCentre = [lx, ly + 0.018 + (LH / 2) * Math.cos(0.26), lz + 0.01 - (LH / 2) * Math.sin(0.26) + 0.03];
      }
    }

    // Bookshelf on the left wall, faces +x. The upper board (y 1.42) is the shelf anchor; books fill the board below. On this wall a character on the shelf
    // and one at the desk can look at each other across a cut, each to one side of his frame. No wide shot from behind the desk sees this part of the wall.
    const SX0 = -3.5;
    const SX1 = -3.0;
    const ZS0 = -1.55;
    const ZS1 = 0.25;
    const SHELF = '#4A2412';
    const boards = [0.62, 1.42].map((y) => [SX0, y - 0.05, ZS0, SX1, y, ZS1, SHELF]);
    boards.push([SX0, 0, ZS0 - 0.06, SX1, 2.5, ZS0, SHELF], [SX0, 0, ZS1, SX1, 2.5, ZS1 + 0.06, SHELF]);
    boards.push([SX0, 2.62, ZS0 - 0.3, SX1 + 0.2, 2.84, ZS1 + 0.3, '#2A1208']); // the beam that darkens the top of the MS
    boards.push([SX0, 1.42, ZS0, SX0 + 0.03, 2.62, ZS1, '#2E1A10']); // the shelf's dark back, so the wall behind whoever stands there is not the room's lit wall
    addBoxes(scene, boards, {}, {}, 'shelf');
    occlude(SX0, 0.57, ZS0, SX1, 0.62, ZS1);
    occlude(SX0, 1.37, ZS0, SX1, 1.42, ZS1);
    occlude(SX0, 0, ZS0 - 0.06, SX1, 2.5, ZS0);
    occlude(SX0, 0, ZS1, SX1, 2.5, ZS1 + 0.06);
    occlude(SX0, 2.62, ZS0 - 0.3, SX1 + 0.2, 2.84, ZS1 + 0.3);
    occlude(SX0 + 0.04, 0.62, ZS0 + 0.04, SX1 - 0.08, 1.08, ZS1 - 0.08);
    const bookList = [];
    const br = seeded(777);
    let z = ZS0 + 0.04;
    while (z < ZS1 - 0.08) {
      const th = 0.038 + br() * 0.05;
      const h = 0.46 + br() * 0.26;
      const x1 = SX1 - 0.02 - br() * 0.05;
      bookList.push([SX0 + 0.04, 0.62, z, x1, 0.62 + h, z + th - 0.004, BOOKS[Math.floor(br() * BOOKS.length)]]);
      z += th;
    }
    addBoxes(scene, bookList, {}, {}, 'books');
    out.shelfY = 1.42;
    return out;
  }

  // The doorway in the front wall: x0..x1, 0..y1 (1.09 m wide, since the kit's people are 0.78 m across the arms), and the
  // hallway behind it: x -4.6..1.6, z 3.6..5.0, 2.5 m high.
  const DOORWAY = { x0: -2.07, x1: -0.98, y1: 2.22, z0: 3.4, z1: 3.6 };
  const HALL = { x0: -4.6, x1: 1.6, z0: 3.6, z1: 5.0, h: 2.5 };
  // the hall's ceiling lamps by time of day [x, y, z, strength]: at night only the dim one right of the door is on
  const HALL_LAMPS = { day: [[-1.55, 2.42, 4.3, 1.0], [-3.55, 2.42, 4.3, 0.85], [0.45, 2.42, 4.3, 0.85]], night: [[-0.85, 2.42, 4.3, 0.16]] };
  HALL_LAMPS.dusk = HALL_LAMPS.day;
  // The door's hinge sits just behind the wall's room face; the leaf swings out into the hall (rotation y down to -DOOR_OPEN), so
  // its sweep never crosses the room or anyone in it.
  const DOOR = { hinge: [-2.045, 0, 3.452], open: 1.6 };
  // The hallway's light is baked into its vertex colours: no lamp of the room reaches through a wall, and the sun's shadow map
  // stops short of it, so scene lights would light it as if there were no walls. Unlit material: the room's rig never touches it.
  function doorway(scene, time) {
    const { x0: DX0, x1: DX1, y1: DY, z0: ZW0, z1: ZW1 } = DOORWAY;
    const { x0: HX0, x1: HX1, z0: HZ0, z1: HZ1, h: HY } = HALL;
    const night = time === 'night';
    const LAMPS = HALL_LAMPS[time];
    const AMB = night ? 0.03 : 0.3;
    const WARM = new THREE.Color(night ? '#FFC98A' : '#FFE7C4');
    function baked(list, name) {
      const b = new Blocks();
      for (const x of list) b.box(...x);
      const g = b.geometry();
      const P = g.attributes.position;
      const N = g.attributes.normal;
      const C = g.attributes.color;
      for (let i = 0; i < P.count; i++) {
        const px = P.getX(i);
        const py = P.getY(i);
        const pz = P.getZ(i);
        let l = AMB;
        for (const [lx, ly, lz, li] of LAMPS) {
          const dx = lx - px;
          const dy = ly - py;
          const dz = lz - pz;
          const d = Math.hypot(dx, dy, dz) || 1;
          const nl = Math.max(0, (dx * N.getX(i) + dy * N.getY(i) + dz * N.getZ(i)) / d);
          l += (li * (0.35 + 0.65 * nl)) / (1 + (d / 1.6) ** 2);
        }
        C.setXYZ(i, C.getX(i) * l * WARM.r, C.getY(i) * l * WARM.g, C.getZ(i) * l * WARM.b);
      }
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true }));
      m.userData.collider = name;
      scene.add(m);
      return m;
    }
    const r = seeded(7373);
    const boards = [];
    for (let z = HZ0; z < HZ1 - 1e-6; z += 0.2) {
      let x = HX0 - r() * 0.8;
      while (x < HX1) {
        const len = 1.0 + r() * 1.4;
        const k = 1 + (r() * 2 - 1) * 0.12;
        const c = new THREE.Color('#B48A5E');
        boards.push([Math.max(HX0, x), -0.02, z, Math.min(HX1, x + len - 0.008), 0.002, Math.min(HZ1, z + 0.192), [c.r * k, c.g * k, c.b * k]]);
        x += len;
      }
    }
    boards.push([-3.9, 0.002, 4.0, 1.0, 0.008, 4.62, '#7B2E2A'], [-3.84, 0.008, 4.06, 0.94, 0.009, 4.56, '#9C4A3A']); // a runner along the hall
    baked(boards, 'hall_floor');
    const WALLC = '#E3D2B4';
    const hall = [
      [HX0, 0, HZ1, HX1, HY, HZ1 + 0.1, WALLC], // far wall
      [HX0, 0, HZ1 - 0.02, HX1, 0.9, HZ1, '#8F6C4C'], // wainscot
      [HX0, 0.9, HZ1 - 0.04, HX1, 0.94, HZ1, '#6E4E34'], // chair rail
      [HX0 - 0.1, 0, HZ0, HX0, HY, HZ1 + 0.1, WALLC], // the two ends
      [HX1, 0, HZ0, HX1 + 0.1, HY, HZ1 + 0.1, WALLC],
      [HX0, HY, HZ0, HX1, HY + 0.1, HZ1 + 0.1, '#F2E8D6'], // ceiling
      [HX0, 0, HZ0, DX0, HY, HZ0 + 0.02, WALLC], // the hall side of the front wall, beside and above the doorway
      [DX1, 0, HZ0, HX1, HY, HZ0 + 0.02, WALLC],
      [DX0, DY, HZ0, DX1, HY, HZ0 + 0.02, WALLC],
      // a far door, half in view down the hall, and a framed landscape across from the doorway
      [-4.1, 0, HZ1 - 0.05, -3.16, 2.12, HZ1, '#6A4A30'],
      [-4.04, 0, HZ1 - 0.07, -3.22, 2.06, HZ1 - 0.05, '#7E5A3A'],
      [-3.36, 0.98, HZ1 - 0.12, -3.28, 1.06, HZ1 - 0.07, '#D9B26A'],
      [-2.86, 1.18, HZ1 - 0.04, -2.06, 1.8, HZ1, '#3A2A1E'],
      [-2.8, 1.24, HZ1 - 0.045, -2.12, 1.74, HZ1 - 0.04, '#9CC3D8'],
      [-2.8, 1.24, HZ1 - 0.05, -2.12, 1.42, HZ1 - 0.045, '#6E9A5A'],
      [-2.62, 1.42, HZ1 - 0.05, -2.36, 1.56, HZ1 - 0.045, '#5A8048'],
      [-2.32, 1.58, HZ1 - 0.05, -2.24, 1.66, HZ1 - 0.045, '#F4D27A'],
      // a small console with a plant, at the right of the view
      [0.45, 0, HZ1 - 0.4, 1.45, 0.8, HZ1 - 0.02, '#7A5636'],
      [1.2, 0.8, HZ1 - 0.3, 1.4, 0.98, HZ1 - 0.12, '#C9B48E'],
      [1.16, 0.98, HZ1 - 0.34, 1.44, 1.3, HZ1 - 0.08, '#4E7A44'],
    ];
    for (const [x, , z] of LAMPS) hall.push([x - 0.2, HY - 0.03, z - 0.2, x + 0.2, HY, z + 0.2, '#FFFFFF']);
    if (night) for (const [x, , z] of HALL_LAMPS.day) hall.push([x - 0.2, HY - 0.03, z - 0.2, x + 0.2, HY, z + 0.2, '#BDB2A2']); // the lamps that are off
    const hm = baked(hall, 'hall');
    {
      // the lit lamp faces stay bright whatever the bake gives them
      const C = hm.geometry.attributes.color;
      const P = hm.geometry.attributes.position;
      const g = night ? 0.75 : 2.2;
      for (let i = 0; i < P.count; i++) {
        if (P.getY(i) > HY - 0.031 && P.getY(i) < HY - 0.029 && LAMPS.some(([x, , z]) => Math.abs(P.getX(i) - x) < 0.21 && Math.abs(P.getZ(i) - z) < 0.21)) C.setXYZ(i, g * WARM.r, g * WARM.g, g * WARM.b);
      }
    }
    // the jambs that line the hole through the wall, lit from both sides
    baked([[DX0, 0, ZW0, DX0 + 0.02, DY, ZW1, '#A6764C'], [DX1 - 0.02, 0, ZW0, DX1, DY, ZW1, '#A6764C'], [DX0, DY - 0.02, ZW0, DX1, DY, ZW1, '#A6764C']], 'door_frame');
    const casing = addBoxes(scene, [[DX0 - 0.1, 0, 3.29, DX0 + 0.02, 2.3, ZW0, '#A6764C'], [DX1 - 0.02, 0, 3.29, DX1 + 0.1, 2.3, ZW0, '#A6764C'], [DX0 - 0.1, DY - 0.02, 3.32, DX1 + 0.1, DY + 0.08, ZW0, '#A6764C']], {}, { cast: false }, 'door_frame');
    const group = new THREE.Group();
    group.position.set(...DOOR.hinge);
    const leaf = addBoxes(scene, [
      [0.0, 0.012, -0.04, 1.05, 2.17, 0.0, '#7A4A2A'], // 12 mm off the floor: it clears the hall's runner as it swings
      [0.13, 1.22, -0.052, 0.92, 2.02, -0.04, '#683C20'],
      [0.13, 0.18, -0.052, 0.92, 1.04, -0.04, '#683C20'],
      [0.86, 0.95, -0.1, 0.96, 1.05, -0.04, '#D9B26A'], // the knob, room side
      [0.86, 0.95, 0.0, 0.96, 1.05, 0.06, '#D9B26A'], // and hall side
    ], { roughness: 0.7 });
    scene.remove(leaf);
    group.add(leaf);
    group.userData.collider = 'door_leaf';
    scene.add(group);
    return {
      group,
      casing,
      // 0 shut, 1 open (swung out into the hall)
      set(k) {
        group.rotation.y = -DOOR.open * clamp01(k);
      },
      // the knob on the room side (or the hall side), where a hand holds it, in world metres, wherever the door is
      knob(side = 'room') {
        group.updateMatrixWorld(true);
        return new THREE.Vector3(0.91, 1.0, side === 'hall' ? 0.12 : -0.16).applyMatrix4(group.matrixWorld).toArray();
      },
    };
  }
  const SKY = {
    dusk: [[0, '#2C3A68'], [0.45, '#384270'], [0.72, '#463F72'], [0.9, '#5E4C70'], [1, '#6E5468']],
    day: [[0, '#7FB6F0'], [0.6, '#BFDDF6'], [1, '#F4E9D0']],
    night: [[0, '#05070F'], [0.6, '#0B1022'], [1, '#141A33']],
  };
  const DAY_FOREST = { 0x1e2342: 0x6f9a5c, 0x1a1e3a: 0x5c8a4e, 0x161932: 0x4c7842, 0x13152c: 0x3f6638, 0x2a2f58: 0x8daa62 };

  // Named places, in world metres. pos is where a character stands (its root); yaw turns a seat. The desk and shelf heights are the room's.
  const ANCHORS = {
    desk_spot: { pos: [0.62, DESK, -0.55], note: 'right of the laptop, on the desk' },
    desk_front: { pos: [-0.08, DESK, -0.42], note: 'the front edge of the desk' },
    keyboard: { pos: [-0.03, 0.7845, -0.76], note: 'on the laptop keys' },
    behind_monitor: { pos: [1.0, DESK, -1.45], note: 'behind the right monitor, out of most frames' },
    shelf: { pos: [-3.25, 1.42, -0.5], note: 'the upper shelf board on the left wall' },
    seat: { pos: [-0.22, 0, -0.03], yaw: Math.PI - 0.1, note: 'the chair at the laptop' },
    seat_back: { pos: [-0.22, 0, 0.3], yaw: Math.PI + 0.75, note: 'the chair rolled back and turned toward the shelf' },
    laptop_screen: { pos: [-0.06, 1.05, -0.965], note: 'the upper half of the laptop screen, what a reader at the seat looks at' },
    window: { pos: [0, 1.88, -1.9], note: 'the middle of the window in the back wall' },
    hand_l: { pos: [0.06, 0.867, -0.67], note: 'the seated left hand on the keys' },
    hand_r: { pos: [-0.3, 0.867, -0.67], note: 'the seated right hand on the keys' },
  };
  // The doorway's places, when the room has one (room({ door: true })).
  const DOOR_ANCHORS = {
    door: { pos: [-1.5, 0, 3.12], yaw: Math.PI, note: 'in the room just inside the doorway, facing in' },
    door_knob: { pos: [-1.135, 1.0, 3.38], note: 'the door knob, room side, door shut' },
    door_knob_hall: { pos: [-1.135, 1.0, 3.53], note: 'the door knob, hall side, door shut' },
    hall_door: { pos: [-0.9, 0, 4.16], yaw: -2.6, note: 'in the hall right of the door, facing its knob, clear of its swing' },
    doorway: { pos: [-1.525, 1.58, 3.42], note: 'the middle of the doorway at eye height' },
    hall: { pos: [1.5, 1.55, 4.75], note: 'down the hallway to the right of the door, at eye height' },
  };
  // The trackpad, when the room has one: where a seated right hand rests on it.
  const TRACKPAD_ANCHORS = { trackpad: { pos: [-0.075, 0.872, -0.66], note: 'the seated right hand on the trackpad, below the keys' } };
  // The laptop sits at one place in every cut, so the screen anchor and the screen light agree.
  const LAPTOP = [-0.06, DESK, -0.96];

  T3.voxRoom = { ROOM_LIGHT, TIMES, timeRig, DOORWAY, HALL, DOOR, DOOR_ANCHORS, TRACKPAD_ANCHORS, ANCHORS, LAPTOP, DESK, NEUTRAL_GRADE, roomRig, rig, spot, frameOf, clamp01, bareStage, pushScale, pushCam, worldPer720px, canvasTex, SCREENS, star, dust, dotTex, addBoxes, room, contact };
})(window.Toon3D);
