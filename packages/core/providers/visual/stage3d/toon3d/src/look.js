// The painted look: light presets, two-tone world materials, lens blur, neutral tone map and colour grade, on core three.js.
// Only makePaintedStage opts a shot into this. The lens and the grade are adapted from the MIT code named in ../LICENSE.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const LOOK_LIGHTS = {
    day: {
      sunDir: [5.5, 8, 8], sunColor: 0xfff3e0,
      lit: [1.58, 1.5, 1.33], shadeCol: [0.3, 0.29, 0.36], lift: [0.05, 0.06, 0.11], lambert: 0.35, sideK: 0.84, term: 0.2, sat: 1.08,
      cardTint: [1.0, 0.95, 0.93], cardShade: 0.86, cardGrad: 0.16, cardSide: [0.92, 0.9, 0.96], cardGain: 1.0,
      sky: { top: 0x2f73d2, mid: 0x5b9be6, horizon: 0xb8d0ec }, fog: { near: 25, far: 300 },
      grade: { curve: [0, 0.1, 0.28, 0.6, 0.835, 0.945, 1], sat: [1.0, 1.05, 1.0], tintS: [-0.002, -0.002, 0.018], tintM: [0, 0, 0], tintH: [0, 0, 0.01], vig: [0.12, 0.45] },
    },
    golden: {
      sunDir: [1.2, 1.0, -7], sunColor: 0xffab5e,
      lit: [1.5, 0.68, 0.24], shadeCol: [0.15, 0.15, 0.3], lift: [0.04, 0.06, 0.17], lambert: 0.35, sideK: 0.82, term: 0.07, sat: 1.1,
      cardTint: [1.0, 0.78, 0.56], cardShade: 0.88, cardGrad: 0.2, cardSide: [0.85, 0.8, 0.95], cardGain: 1.0,
      sky: { top: 0x6a4f8c, mid: 0xe8967c, horizon: 0xffc47c }, fog: { near: 50, far: 380 },
      grade: { curve: [0, 0.09, 0.245, 0.54, 0.8, 0.93, 1], sat: [1.0, 1.12, 1.15], tintS: [0, -0.006, 0.037], tintM: [0, 0, 0], tintH: [0.009, -0.003, -0.022], vig: [0.2, 0.4] },
    },
    // Moonlight outdoors: a cool, dim key from high up, deep blue shade and sky, fog that closes in sooner.
    night: {
      sunDir: [-3, 9, 5], sunColor: 0xc4d2ff,
      lit: [0.62, 0.7, 1.02], shadeCol: [0.075, 0.085, 0.17], lift: [0.025, 0.035, 0.08], lambert: 0.35, sideK: 0.8, term: 0.2, sat: 0.85,
      cardTint: [0.66, 0.72, 0.95], cardShade: 0.78, cardGrad: 0.2, cardSide: [0.8, 0.85, 1.0], cardGain: 1.0,
      sky: { top: 0x060a1c, mid: 0x111c44, horizon: 0x2a3a6a }, fog: { near: 18, far: 150 },
      grade: { curve: [0, 0.075, 0.21, 0.47, 0.73, 0.9, 1], sat: [0.92, 0.96, 0.96], tintS: [0, 0.004, 0.03], tintM: [0, 0, 0.01], tintH: [0, 0, 0], vig: [0.3, 0.35] },
    },
  };
  // Interiors keep the sun model: the key is the light through a window. Each one is a day or golden preset with a few values
  // changed, so they are written as those changes. The kit's ink look names them; a scene passes them to makePaintedStage.
  const derive = (base, over) => ({ ...LOOK_LIGHTS[base], ...over, sky: { ...LOOK_LIGHTS[base].sky, ...over.sky }, fog: { ...LOOK_LIGHTS[base].fog, ...over.fog } });
  // a warm interior: little fog, warmer cards
  LOOK_LIGHTS['warm-interior'] = derive('golden', { sunDir: [-4, 5, 7], fog: { near: 50, far: 380 }, lit: [1.45, 1.0, 0.6], cardTint: [1.0, 0.9, 0.78] });
  // a dim interior with a side window
  LOOK_LIGHTS['dim-interior'] = derive('golden', { sunDir: [7, 5, 3], lit: [1.5, 1.08, 0.62], cardTint: [1.0, 0.9, 0.76], fog: { near: 50, far: 300 }, sky: { top: 0x4a3a60, mid: 0x8a6a70, horizon: 0xb08a6a } });
  // a bright modern interior
  LOOK_LIGHTS['bright-interior'] = derive('day', { sunDir: [6, 6, 3], lit: [1.42, 1.34, 1.18], fog: { near: 60, far: 300 } });
  // The values a shot may override, besides sky, fog and grade, which merge one level deep.
  const LIGHT_KEYS = Object.keys(LOOK_LIGHTS.day);

  // Shared uniforms of every world and card material. A page builds one shot, so one set is enough.
  let TONE = null;
  let CARD = null;
  function toneUniforms() {
    const THREE = window.THREE;
    if (!TONE) {
      const vec = () => ({ value: new THREE.Vector3() });
      TONE = { uLitCol: vec(), uShadeCol: vec(), uShadeLift: vec(), uLambert: { value: 0 }, uSideK: { value: 0 }, uTerm: { value: 0 }, uSat: { value: 1 } };
      CARD = { uCardTint: vec(), uCardShade: { value: 0 }, uCardGrad: { value: 0 }, uCardSide: vec(), uCardGain: { value: 1 } };
    }
    return { TONE, CARD };
  }
  function applyLight(L) {
    const { TONE: t, CARD: c } = toneUniforms();
    t.uLitCol.value.set(...L.lit);
    t.uShadeCol.value.set(...L.shadeCol);
    t.uShadeLift.value.set(...L.lift);
    t.uLambert.value = L.lambert;
    t.uSideK.value = L.sideK;
    t.uTerm.value = L.term;
    t.uSat.value = L.sat;
    c.uCardTint.value.set(...L.cardTint);
    c.uCardShade.value = L.cardShade;
    c.uCardGrad.value = L.cardGrad;
    c.uCardSide.value.set(...L.cardSide);
    c.uCardGain.value = L.cardGain;
  }
  // Merges a shot's overrides into a preset, one level deep for the grouped values.
  function resolveLight(name = 'day', over = {}) {
    const base = LOOK_LIGHTS[name];
    if (!base) throw new Error(`no light preset "${name}". It has: ${Object.keys(LOOK_LIGHTS).join(', ')}`);
    const unknown = Object.keys(over).filter((k) => !LIGHT_KEYS.includes(k));
    if (unknown.length) throw new Error(`unknown light value ${unknown.join(', ')}. A preset takes: ${LIGHT_KEYS.join(', ')}`);
    return { ...base, ...over, sky: { ...base.sky, ...over.sky }, fog: { ...base.fog, ...over.fog }, grade: { ...base.grade, ...over.grade } };
  }

  // The sun visibility is captured inside three's own light loop, so nothing is computed twice.
  function sunVisibilityChunk(extraBias = '') {
    const THREE = window.THREE;
    const out = THREE.ShaderChunk.lights_fragment_begin
      .replace('directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]', 'sunVis = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]')
      .replace('directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;', `directionalLightShadow.shadowBias${extraBias}, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;\n\t\tdirectLight.color *= sunVis;`);
    if (!out.includes('directLight.color *= sunVis')) throw new Error('three.js lights_fragment_begin changed: update toon3d look.js');
    return out;
  }

  const TWO_TONE = `
    #if NUM_DIR_LIGHTS > 0
    {
      vec3 sunV = directionalLights[0].direction;
      vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
      float ndl = max(dot(geometryNormal, sunV), 0.0);
      float sunTerm = sunVis * smoothstep(0.0, uTerm, ndl);
      float skyK = mix(uSideK, 1.0, 0.5 + 0.5 * dot(geometryNormal, upV));
      vec3 lit = uLitCol * mix(1.0, ndl, uLambert);
      vec3 alb = max(mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, uSat), 0.0);
      reflectedLight.directDiffuse = alb * mix(uShadeCol, lit, sunTerm) * skyK + uShadeLift * (1.0 - sunTerm);
      reflectedLight.indirectDiffuse = vec3(0.0);
    }
    #endif`;
  // A lit painted surface: albedo times a warm lit colour or a cool shade colour, from the real shadow map and a soft terminator.
  function toonMat(params = {}) {
    const THREE = window.THREE;
    const m = new THREE.MeshLambertMaterial(params);
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, toneUniforms().TONE);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uLitCol, uShadeCol, uShadeLift; uniform float uLambert, uSideK, uTerm, uSat;')
        .replace('#include <lights_fragment_begin>', `float sunVis = 1.0;\n${sunVisibilityChunk()}`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${TWO_TONE}`);
    };
    m.customProgramCacheKey = () => 'toon3d-two-tone';
    return m;
  }

  // ---------- lens blur ----------
  // Two deterministic gathers. pre fills the gaps between main's taps, so the result is a smooth disc, not copies of every edge.
  // A sample counts only if its own blur disc reaches this pixel, and a farther sample never spreads wider than this
  // pixel's own disc, so a sharp figure keeps a clean silhouette. No per-pixel noise: no grain and no flicker between frames.
  const LENS_FRAG = `
    #include <packing>
    uniform sampler2D tColor, tDepth; uniform vec2 texel; uniform float focus, sharp, cInf, nearScale, maxCoC, cNear, cFar, pxScale; varying vec2 vUv;
    float distAt(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, cNear, cFar); }
    float cocAt(float d) {
      float dd = d < focus ? min(d + sharp, focus) : max(d - sharp, focus);
      float c = cInf * pxScale * (1.0 - focus / max(dd, 1e-3));
      if (c < 0.0) c *= nearScale;
      return clamp(c, -maxCoC * pxScale, maxCoC * pxScale);
    }
    void main() {
      vec4 base = texture2D(tColor, vUv);
      float d0 = distAt(vUv);
      float R = abs(cocAt(d0)) * SPREAD;
      vec3 acc = base.rgb; float wsum = 1.0;
      if (R > 0.5) {
        for (int i = 0; i < TAPS; i++) {
          float rr = sqrt((float(i) + 0.5) / float(TAPS)) * R;
          float a = float(i) * 2.39996323 + ROT;
          vec2 suv = vUv + vec2(cos(a), sin(a)) * rr * texel;
          float ds = distAt(suv);
          float rs = abs(cocAt(ds)) * SPREAD;
          if (ds > d0) rs = min(rs, R);
          float w = clamp(rs - rr + 0.5, 0.0, 1.0);
          acc += texture2D(tColor, suv).rgb * w;
          wsum += w;
        }
      }
      gl_FragColor = vec4(acc / wsum, base.a);
    }`;
  function makeLensPass({ fsPass, blit, rw, rh }) {
    const THREE = window.THREE;
    const rts = [0, 1].map(() => new THREE.WebGLRenderTarget(rw, rh, { type: THREE.HalfFloatType, depthBuffer: false }));
    const texel = new THREE.Vector2(1 / rw, 1 / rh);
    const stage = (TAPS, SPREAD, ROT) => fsPass(LENS_FRAG, {
      tColor: { value: null }, tDepth: { value: null }, texel: { value: texel }, focus: { value: 1 }, sharp: { value: 0 }, cInf: { value: 0 }, nearScale: { value: 1.2 }, maxCoC: { value: 24 },
      cNear: { value: 0.05 }, cFar: { value: 200 }, pxScale: { value: rh / 1920 },
    }, { TAPS, SPREAD: SPREAD.toFixed(4), ROT: ROT.toFixed(4) });
    const passes = [stage(16, 0.287, 0.61), stage(64, 0.958, 0)];
    return (camera, color, depth, { focus, cInf, sharp = 0, nearScale = 1.2, maxCoC = 24 }) => {
      let input = color;
      passes.forEach((p, i) => {
        const u = p.uniforms;
        u.tColor.value = input;
        u.tDepth.value = depth;
        u.focus.value = focus;
        u.sharp.value = sharp;
        u.cInf.value = cInf;
        u.nearScale.value = nearScale;
        u.maxCoC.value = maxCoC;
        u.cNear.value = camera.near;
        u.cFar.value = camera.far;
        blit(p, rts[i]);
        input = rts[i].texture;
      });
      return input;
    };
  }

  // ---------- tone map and grade ----------
  const CURVE_X = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  // Fritsch-Carlson tangents: the tone curve can never overshoot between its knots.
  function curveTangents(ky) {
    const n = CURVE_X.length;
    const h = [];
    const d = [];
    const m = new Array(n).fill(0);
    for (let k = 0; k < n - 1; k++) {
      h.push(CURVE_X[k + 1] - CURVE_X[k]);
      d.push((ky[k + 1] - ky[k]) / h[k]);
    }
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let k = 1; k < n - 1; k++) {
      if (d[k - 1] * d[k] <= 0) continue;
      const w1 = 2 * h[k] + h[k - 1];
      const w2 = h[k] + 2 * h[k - 1];
      m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k]);
    }
    return m;
  }
  const LOOK_OUT_FRAG = `
    uniform sampler2D tColor, m0, m1, m2, m3, m4;
    uniform float strength, exposure, ky[7], km[7];
    uniform vec3 gSat, tintS, tintM, tintH; uniform vec2 vig; varying vec2 vUv;
    // Khronos neutral: keeps saturated colours saturated, which ACES would wash toward white
    vec3 neutral(vec3 c) {
      float x = min(c.r, min(c.g, c.b));
      float off = x < 0.08 ? x - 6.25 * x * x : 0.04;
      c -= off;
      float peak = max(c.r, max(c.g, c.b));
      if (peak < 0.76) return c;
      float d = 1.0 - 0.76;
      float np = 1.0 - d * d / (peak + d - 0.76);
      c *= np / peak;
      return mix(c, vec3(np), 1.0 - 1.0 / (0.15 * (peak - np) + 1.0));
    }
    vec3 srgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
    float hermite(float v, float x0, float x1, int i) {
      float h = x1 - x0, t = (v - x0) / h, t2 = t * t, t3 = t2 * t;
      return (2.0 * t3 - 3.0 * t2 + 1.0) * ky[i] + (t3 - 2.0 * t2 + t) * h * km[i] + (-2.0 * t3 + 3.0 * t2) * ky[i + 1] + (t3 - t2) * h * km[i + 1];
    }
    float tone(float v) {
      v = clamp(v, 0.0, 1.0);
      if (v < 0.1) return hermite(v, 0.0, 0.1, 0);
      if (v < 0.25) return hermite(v, 0.1, 0.25, 1);
      if (v < 0.5) return hermite(v, 0.25, 0.5, 2);
      if (v < 0.75) return hermite(v, 0.5, 0.75, 3);
      if (v < 0.9) return hermite(v, 0.75, 0.9, 4);
      return hermite(v, 0.9, 1.0, 5);
    }
    void main() {
      vec3 bloom = texture2D(m0, vUv).rgb * 0.68 + texture2D(m1, vUv).rgb * 0.64 + texture2D(m2, vUv).rgb * 0.6 + texture2D(m3, vUv).rgb * 0.56 + texture2D(m4, vUv).rgb * 0.52;
      vec3 src = srgb(neutral(max(texture2D(tColor, vUv).rgb * exposure + bloom * strength, 0.0)));
      vec3 c = vec3(tone(src.r), tone(src.g), tone(src.b));
      float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float wS = 1.0 - smoothstep(0.0, 0.55, y);
      float wH = smoothstep(0.45, 1.0, y);
      float wM = 1.0 - wS - wH;
      c = vec3(y) + (gSat.y + (gSat.x - gSat.y) * wS + (gSat.z - gSat.y) * wH) * (c - vec3(y));
      c += wS * tintS + wM * tintM + wH * tintH;
      vec2 p = vUv * 2.0 - 1.0;
      c *= 1.0 - vig.x * smoothstep(vig.y, 1.0, length(p) * 0.70710678);
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`;
  function makeLookOut({ fsPass, blit, mips }) {
    const THREE = window.THREE;
    const out = fsPass(LOOK_OUT_FRAG, {
      tColor: { value: null }, m0: { value: mips[0].v.texture }, m1: { value: mips[1].v.texture }, m2: { value: mips[2].v.texture }, m3: { value: mips[3].v.texture }, m4: { value: mips[4].v.texture },
      strength: { value: 0 }, exposure: { value: 1 }, ky: { value: new Array(7).fill(0) }, km: { value: new Array(7).fill(0) },
      gSat: { value: new THREE.Vector3(1, 1, 1) }, tintS: { value: new THREE.Vector3() }, tintM: { value: new THREE.Vector3() }, tintH: { value: new THREE.Vector3() }, vig: { value: new THREE.Vector2() },
    });
    return (color, grade, strength, exposure) => {
      const u = out.uniforms;
      u.tColor.value = color;
      u.strength.value = strength;
      u.exposure.value = exposure;
      u.ky.value = grade.curve;
      u.km.value = curveTangents(grade.curve);
      u.gSat.value.set(...grade.sat);
      u.tintS.value.set(...grade.tintS);
      u.tintM.value.set(...grade.tintM);
      u.tintH.value.set(...grade.tintH);
      u.vig.value.set(...grade.vig);
      blit(out, null);
    };
  }

  Object.assign(T3, { LOOK_LIGHTS, LIGHT_KEYS, resolveLight, applyLight, toonMat, toneUniforms, sunVisibilityChunk, makeLensPass, makeLookOut, curveTangents, CURVE_X });
})(window.Toon3D);
