// Sky, lights, post stack and the frame clock. window.__render(t) draws one frame from t alone.
// The bundled three.js build has no postprocessing addons, so depth of field and bloom are written here on core three.
(function (T3) {
  const THREE = window.THREE;
  const { shot: SHOT, w: W, h: H, fps: FPS, scale: SCALE } = window.TOON3D;
  const DURATION = SHOT.frames / FPS;
  const shots = {};
  T3.shot = (name, build) => {
    shots[name] = build;
  };

  let renderer;
  let envTex;

  // ---------- sky ----------
  const SKY_VERT = 'varying vec3 vDir; void main(){ vDir = (modelMatrix*vec4(position,1.)).xyz - cameraPosition; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); gl_Position.z = gl_Position.w; }';
  const SKY_FRAG = `
    uniform vec3 top, mid, horizon, floorC; varying vec3 vDir;
    void main(){
      vec3 d = normalize(vDir);
      float y = d.y;
      vec3 c = y > 0.0 ? mix(mix(horizon, mid, smoothstep(0.0,0.12,y)), top, smoothstep(0.1,0.8,y))
                       : mix(horizon, floorC, smoothstep(0.0,-0.08,y));
      gl_FragColor = vec4(c,1.0);
    }`;
  function skyMaterial({ top = 0x2b78d6, mid = 0x5b9fea, horizon = 0x92c3f2, floor = 0xa9cdf1 } = {}) {
    return new THREE.ShaderMaterial({
      uniforms: {
        top: { value: new THREE.Color(top) },
        mid: { value: new THREE.Color(mid) },
        horizon: { value: new THREE.Color(horizon) },
        floorC: { value: new THREE.Color(floor) },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      toneMapped: false,
    });
  }

  // a soft studio for reflections, shared by every shot
  function studioEnv() {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(new THREE.SphereGeometry(20, 64, 32), skyMaterial({ top: 0x9aa6b6, mid: 0xb7c2cf, horizon: 0xe2e6ea, floor: 0x5c6066 })));
    const add = (w, h, pos, v) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(v, v, v), side: THREE.DoubleSide }));
      m.position.set(...pos);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    add(8, 4, [-6, 8, 6], 3.2);
    add(4, 10, [9, 3, -2], 1.6);
    add(10, 3, [0, 4, -9], 1.0);
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshBasicMaterial({ color: 0x55595f }));
    fl.rotation.x = -Math.PI / 2;
    fl.position.y = -1.2;
    env.add(fl);
    const tex = pmrem.fromScene(env, 0.02).texture;
    pmrem.dispose();
    return tex;
  }

  // The sky dome of a stage: drawn first, never culled.
function addDome(scene, material) {
  const dome = new THREE.Mesh(new THREE.SphereGeometry(80, 48, 24), material);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  scene.add(dome);
  scene.userData.sky = dome;
  return dome;
}

// The key light of a stage: the one that casts the shadow, on a square shadow camera of half-size `size`.
function addKey(scene, key, size, res, bias, normalBias) {
  key.castShadow = true;
  key.shadow.mapSize.set(res, res);
  const c = key.shadow.camera;
  c.left = c.bottom = -size;
  c.right = c.top = size;
  c.near = 0.5;
  c.far = 30;
  key.shadow.bias = bias;
  key.shadow.normalBias = normalBias;
  scene.add(key, key.target);
  scene.userData.key = key;
}

function makeStage({ shadowSize = 3, sunDir = [-3, 6, 4], sun = 2.3, sky = {} } = {}) {
    const scene = new THREE.Scene();
    scene.environment = envTex;
    scene.environmentIntensity = 1.0;
    addDome(scene, skyMaterial(sky));
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ color: 0x1a3a66, opacity: 0.32 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x7f93ad, 0.75));
    const key = new THREE.DirectionalLight(0xfff3e6, sun);
    key.position.set(...sunDir);
    key.shadow.radius = 4;
    addKey(scene, key, shadowSize, 1536, -0.0004, 0.02);
    const rim = new THREE.DirectionalLight(0xdbe9ff, 1.2);
    rim.position.set(4, 3, -5);
    scene.add(rim);
    return scene;
  }

  // The painted look: two-tone world, fog equal to the horizon, cards and ink. A shot opts in by building this stage;
  // nothing below runs for makeStage. Everything that should not be outlined goes on layer NOINK.
  // sky: false builds no dome, for a closed room: the background is the horizon colour, which is also the fog colour.
  function makePaintedStage({ light = 'day', shadowSize = 12, shadowRes = 4096, target = [0, 0, 0], sky, ...over } = {}) {
    const L = T3.resolveLight(light, sky === false ? over : { ...over, sky });
    T3.applyLight(L);
    const scene = new THREE.Scene();
    if (sky === false) {
      scene.background = new THREE.Color(L.sky.horizon);
    } else {
      addDome(scene, skyMaterial({ ...L.sky, floor: L.sky.horizon })).layers.set(T3.NOINK);
    }
    scene.userData.look = L;
    scene.fog = new THREE.Fog(L.sky.horizon, L.fog.near, L.fog.far);
    // for materials that are not two-tone: the human, props and glass
    scene.add(new THREE.HemisphereLight(0xdcecff, 0xb49a78, 0.55));
    const key = new THREE.DirectionalLight(L.sunColor, 2.8);
    key.position.set(target[0] + L.sunDir[0], target[1] + L.sunDir[1], target[2] + L.sunDir[2]);
    key.target.position.set(...target);
    addKey(scene, key, shadowSize, shadowRes, -0.00025, 0.015);
    return scene;
  }

  // ---------- post ----------
  const QUAD_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  let post = null;

  function fsPass(fragmentShader, uniforms, defines = {}) {
    return new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, toneMapped: false });
  }

  const DOF_FRAG = `
    #include <packing>
    uniform sampler2D tColor, tDepth; uniform float focus, aperture, maxblur, near, far, aspect; varying vec2 vUv;
    void main(){
      float viewZ = perspectiveDepthToViewZ(texture2D(tDepth, vUv).x, near, far);
      float blur = clamp((focus + viewZ) * aperture, -maxblur, maxblur);
      vec4 sum = vec4(0.0);
      for (int i = 0; i < SAMPLES; i++) {
        float k = (float(i) + 0.5) / float(SAMPLES);
        float a = float(i) * 2.399963;
        vec2 o = vec2(cos(a), sin(a) * aspect) * sqrt(k) * 0.4 * blur;
        sum += texture2D(tColor, vUv + o);
      }
      gl_FragColor = sum / float(SAMPLES);
    }`;
  const HIGH_FRAG = `
    uniform sampler2D tColor; uniform float threshold; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tColor, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor = c * smoothstep(threshold, threshold + 0.01, l);
    }`;
  const BLUR_FRAG = `
    uniform sampler2D tColor; uniform vec2 dir; uniform float weights[RADIUS]; varying vec2 vUv;
    void main(){
      vec3 sum = texture2D(tColor, vUv).rgb * weights[0];
      for (int i = 1; i < RADIUS; i++) {
        vec2 o = dir * float(i);
        sum += (texture2D(tColor, vUv + o).rgb + texture2D(tColor, vUv - o).rgb) * weights[i];
      }
      gl_FragColor = vec4(sum, 1.0);
    }`;
  const OUT_FRAG = `
    uniform sampler2D tColor, m0, m1, m2, m3, m4; uniform float strength, exposure, uTime, uVig, uGrain, aspect, res; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + uTime*7.13) * 43758.5453); }
    vec3 aces(vec3 color){
      const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
      const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
      color *= exposure / 0.6;
      color = inM * color;
      vec3 a = color * (color + 0.0245786) - 0.000090537;
      vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
      return clamp(outM * (a / b), 0.0, 1.0);
    }
    vec3 srgb(vec3 c){ return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
    void main(){
      vec3 bloom = texture2D(m0, vUv).rgb*0.68 + texture2D(m1, vUv).rgb*0.64 + texture2D(m2, vUv).rgb*0.6 + texture2D(m3, vUv).rgb*0.56 + texture2D(m4, vUv).rgb*0.52;
      vec3 c = srgb(aces(texture2D(tColor, vUv).rgb + bloom * strength));
      vec2 q = vUv - 0.5; q.x *= aspect;
      c *= 1.0 - uVig * smoothstep(0.18, 0.62, length(q));
      c += (h(vUv * res) - 0.5) * uGrain;
      gl_FragColor = vec4(c, 1.0);
    }`;

  function makePost() {
    const rw = Math.round(W * SCALE);
    const rh = Math.round(H * SCALE);
    const hdr = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
    const sceneRT = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(rw, rh, THREE.UnsignedIntType) });
    const dofRT = hdr(rw, rh);
    const highRT = hdr(rw, rh);
    const dof = fsPass(DOF_FRAG, {
      tColor: { value: null }, tDepth: { value: null }, focus: { value: 1 }, aperture: { value: 0 }, maxblur: { value: 0 },
      near: { value: 0.1 }, far: { value: 100 }, aspect: { value: W / H },
    }, { SAMPLES: 41 });
    const high = fsPass(HIGH_FRAG, { tColor: { value: null }, threshold: { value: 1.6 } });
    // five mips, kernels widening with each level
    const mips = [];
    let mw = rw;
    let mh = rh;
    const RADII = [3, 5, 7, 9, 11];
    for (const radius of RADII) {
      mw = Math.max(1, Math.round(mw / 2));
      mh = Math.max(1, Math.round(mh / 2));
      const sigma = radius;
      const weights = [];
      for (let i = 0; i < radius; i++) weights.push(Math.exp((-0.5 * i * i) / (sigma * sigma)));
      const total = weights.reduce((a, b, i) => a + (i ? 2 * b : b), 0);
      weights.forEach((v, i) => {
        weights[i] = v / total;
      });
      const mat = fsPass(BLUR_FRAG, { tColor: { value: null }, dir: { value: new THREE.Vector2() }, weights: { value: weights } }, { RADIUS: radius });
      mips.push({ h: hdr(mw, mh), v: hdr(mw, mh), mat, dx: 1 / mw, dy: 1 / mh });
    }
    const out = fsPass(OUT_FRAG, {
      tColor: { value: null }, m0: { value: mips[0].v.texture }, m1: { value: mips[1].v.texture }, m2: { value: mips[2].v.texture },
      m3: { value: mips[3].v.texture }, m4: { value: mips[4].v.texture }, strength: { value: 0 }, exposure: { value: 1 }, uTime: { value: 0 },
      uVig: { value: 0.28 }, uGrain: { value: 0.018 }, aspect: { value: W / H }, res: { value: H },
    });
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), out);
    quad.frustumCulled = false;
    const blit = (material, target) => {
      quad.material = material;
      renderer.setRenderTarget(target);
      renderer.render(quad, quadCam);
    };
    return { sceneRT, dofRT, highRT, dof, high, mips, out, blit, rw, rh };
  }

  // Blurs what `P.high` picked out of its input through the mips, one horizontal and one vertical pass each.
  function blurMips(P) {
    P.blit(P.high, P.highRT);
    let input = P.highRT.texture;
    for (const m of P.mips) {
      m.mat.uniforms.tColor.value = input;
      m.mat.uniforms.dir.value.set(m.dx, 0);
      P.blit(m.mat, m.h);
      m.mat.uniforms.tColor.value = m.h.texture;
      m.mat.uniforms.dir.value.set(0, m.dy);
      P.blit(m.mat, m.v);
      input = m.v.texture;
    }
  }

  function draw(scene, camera, r, t) {
    const P = post;
    renderer.setRenderTarget(P.sceneRT);
    renderer.render(scene, camera);
    let color = P.sceneRT.texture;
    const d = r.dof || null;
    if (d && d.aperture > 0) {
      const u = P.dof.uniforms;
      u.tColor.value = color;
      u.tDepth.value = P.sceneRT.depthTexture;
      u.focus.value = d.focus;
      u.aperture.value = d.aperture;
      u.maxblur.value = d.maxblur ?? 0.012;
      u.near.value = camera.near;
      u.far.value = camera.far;
      P.blit(P.dof, P.dofRT);
      color = P.dofRT.texture;
    }
    P.high.uniforms.tColor.value = color;
    blurMips(P);
    const o = P.out.uniforms;
    o.tColor.value = color;
    o.strength.value = (r.bloom ?? 0.35) * 0.6;
    o.exposure.value = r.exposure ?? 1.0;
    o.uTime.value = t;
    P.blit(P.out, null);
  }

  // The painted look's order: scene, ink, lens, bloom, neutral tone map and grade. Its passes are built on first use.
  const look = {};
  function drawLook(scene, camera, r) {
    const P = post;
    const parts = { renderer, fsPass, blit: P.blit, rw: P.rw, rh: P.rh, mips: P.mips };
    camera.layers.enable(T3.NOINK);
    renderer.setRenderTarget(P.sceneRT);
    renderer.render(scene, camera);
    const depth = P.sceneRT.depthTexture;
    let color = P.sceneRT.texture;
    if (r.ink !== false) {
      look.ink = look.ink || T3.makeInkPass(parts);
      color = look.ink(scene, camera, color, depth, r.ink || {});
    }
    if (r.lens && r.lens.cInf > 0) {
      look.lens = look.lens || T3.makeLensPass(parts);
      color = look.lens(camera, color, depth, r.lens);
    }
    const strength = (r.bloom ?? 0) * 0.6;
    if (strength > 0) {
      P.high.uniforms.tColor.value = color;
      P.high.uniforms.threshold.value = 1.0;
      blurMips(P);
    }
    look.out = look.out || T3.makeLookOut(parts);
    look.out(color, { ...scene.userData.look.grade, ...r.grade }, strength, r.exposure ?? 1);
  }

  // ---------- clock ----------
  let built = null;
  function setup() {
    const build = shots[SHOT.shot];
    if (!build) throw new Error(`scene file has no shot "${SHOT.shot}". It defines: ${Object.keys(shots).join(', ')}`);
    renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('world'), antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(SCALE);
    renderer.setSize(W, H, false);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    envTex = studioEnv();
    post = makePost();
    built = build({ makeStage, makePaintedStage, skyMaterial, W, H, fps: FPS, frames: SHOT.frames, duration: DURATION, cues: SHOT.cues || {}, opts: SHOT.opts || {}, tex: T3.tex });
    // Shots add props after building the stage; compile once so the first captured frame is not a late-load frame.
    renderAt(0);
  }

  function renderAt(t) {
    const r = built.update(t) || {};
    const c = built.camera;
    c.aspect = W / H;
    c.updateProjectionMatrix();
    if (built.scene.userData.sky) built.scene.userData.sky.position.copy(c.position);
    if (built.scene.userData.look) drawLook(built.scene, c, r);
    else draw(built.scene, c, r, t);
  }

  T3.tex = (name) => {
    const t = T3.textures[name];
    if (!t) throw new Error(`no texture "${name}" in --tex. It has: ${Object.keys(T3.textures).join(', ')}`);
    return t;
  };
  T3.textures = {};

  // Fonts first: document.fonts.ready alone resolves before any Hangul is requested, and canvas text would then fall
  // back to a system font without a word.
  async function prepare() {
    const sample = '가나다 ABC 123';
    await Promise.all(['400', '600', '800'].map((w) => document.fonts.load(`${w} 64px Pretendard`, sample)));
    await document.fonts.ready;
    for (const w of ['400', '600', '800']) {
      if (!document.fonts.check(`${w} 64px Pretendard`, sample)) throw new Error(`Pretendard ${w} did not load`);
    }
    await Promise.all((window.TOON3D.textures || []).map((name) => new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(`tex/${name}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 16;
        T3.textures[name] = t;
        resolve();
      }, undefined, () => reject(new Error(`texture tex/${name} did not load`)));
    })));
    setup();
  }

  // The stage builders, for code that reads them outside a shot (the scene checks and tests); a shot gets them in ctx.
  Object.assign(T3, { makeStage, makePaintedStage });

  window.__render = (t) => {
    if (!built) return;
    renderAt(Math.min(t, DURATION));
  };
  window.TOON3D_READY = () => prepare();
  window.TOON3D_DURATION = DURATION;
})(window.Toon3D);
