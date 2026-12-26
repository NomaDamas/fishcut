// Screen-space ink for the 3D world, on core three.js. Adapted from the MIT code named in ../LICENSE, without its composer.
// 1. Draw the world alone (camera layer 0) into a normal + depth target. Cards, sky and soft things sit on layer NOINK,
//    so they get no rectangle outlines and cut no holes in the lines.
// 2. Edge mask: along x, y and both diagonals, the signed second difference of 1/z marks the near side of a depth jump
//    (it is exactly 0 on any plane, so grazing floors get no false lines); a normal turn at equal depth marks a crease.
// 3. Composite: blend near-black ink in display gamma through a small tent filter. This is its own pass before any blur,
//    so the lens blur softens the lines together with the background.
// Every width is given in pixels at 1080x1920 and scales with the render height / 1920.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const NOINK = 3;
  const INK_DEFAULTS = {
    color: 0x030303, strength: 1,
    widthNear: 5.1, widthFar: 3.3, distNear: 6, distFar: 90, creaseScale: 0.8,
    depthLo: 0.01, depthHi: 0.03, angleLo: 35, angleHi: 50, concaveGain: 0.7,
    farOpacity: 0.95, fadeNear: 150, fadeFar: 450, fogInk: 0.3, fogStart: 60,
  };
  const RMAX = 10; // the widest loop: 5.1 px at a render 1.33 times 1080x1920, plus the anti-alias ramp
  const inkScale = (renderHeight) => renderHeight / 1920;
  const inkOptions = (over = {}) => ({ ...INK_DEFAULTS, ...over });

  const noInk = (object) => {
    object.traverse((o) => o.layers.set(NOINK));
    return object;
  };

  const NORMAL_VERT = `
    #include <common>
    varying vec3 vN; varying vec3 vV;
    void main() {
      #include <beginnormal_vertex>
      #include <defaultnormal_vertex>
      vN = transformedNormal;
      #include <begin_vertex>
      #include <project_vertex>
      vV = mvPosition.xyz;
    }`;
  const NORMAL_FRAG = `
    varying vec3 vN; varying vec3 vV;
    void main() {
      vec3 n = dot(vN, vN) < 1e-8 ? normalize(cross(dFdx(vV), dFdy(vV))) : normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
      gl_FragColor = vec4(n, 1.0);
    }`;
  const MASK_FRAG = `
    #include <packing>
    uniform sampler2D tNormal, tDepth, tMainDepth; uniform vec2 texel; uniform vec2 fogRange;
    uniform float cNear, cFar, p00, p11, wNear, wFar, dNear, dFar, creaseScale, depthLo, depthHi, cosLo, cosHi, concaveGain;
    uniform float farOpacity, fadeNear, fadeFar, strength, pxScale, fogStart;
    varying vec2 vUv;
    const vec2 STEP[4] = vec2[4](vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(1.0, 1.0), vec2(1.0, -1.0));
    const float SLEN[4] = float[4](1.0, 1.0, 1.41421, 1.41421);
    float dist(sampler2D t, vec2 uv) { return -perspectiveDepthToViewZ(textureLod(t, uv, 0.0).x, cNear, cFar); }
    vec3 viewPos(vec2 uv, float d) { vec2 n = uv * 2.0 - 1.0; return vec3(n.x * d / p00, n.y * d / p11, -d); }
    float crease(vec3 n0, vec3 P0, float zc, vec2 uq, float zq) {
      vec4 nq = textureLod(tNormal, uq, 0.0);
      if (nq.a < 0.5 || abs(zq - zc) > zc * depthLo) return 0.0;
      float k = 1.0 - smoothstep(cosHi, cosLo, dot(n0, nq.xyz));
      if (dot(viewPos(uq, zq) - P0, n0) > 0.0) k *= concaveGain;
      return k;
    }
    void main() {
      vec4 nc = textureLod(tNormal, vUv, 0.0);
      if (nc.a < 0.5) { gl_FragColor = vec4(0.0); return; }
      float zc = dist(tDepth, vUv);
      // a card in front of this pixel: no world ink over it
      float zm = dist(tMainDepth, vUv);
      zm = min(zm, dist(tMainDepth, vUv + vec2(texel.x, 0.0)));
      zm = min(zm, dist(tMainDepth, vUv - vec2(texel.x, 0.0)));
      zm = min(zm, dist(tMainDepth, vUv + vec2(0.0, texel.y)));
      zm = min(zm, dist(tMainDepth, vUv - vec2(0.0, texel.y)));
      if (zm < zc * 0.985 - 0.03) { gl_FragColor = vec4(0.0); return; }
      float t = clamp(log(zc / dNear) / log(dFar / dNear), 0.0, 1.0);
      float w = mix(wNear, wFar, t) * pxScale;
      float hc = 0.5 * w * creaseScale;
      float Wc = 1.0 / zc;
      vec3 P0 = viewPos(vUv, zc);
      float eD = 0.0, eN = 0.0;
      for (int a = 0; a < 4; a++) {
        for (int r = 1; r <= RMAX; r++) {
          vec2 o = STEP[a] * texel * float(r);
          float d = (float(r) - 0.5) * SLEN[a];
          float cw = clamp(w + 0.5 - d, 0.0, 1.0);
          float ch = clamp(hc + 0.5 - d, 0.0, 1.0);
          if (cw <= 0.0 && ch <= 0.0) break;
          float z1 = dist(tDepth, vUv - o), z2 = dist(tDepth, vUv + o);
          float s = (1.0 / z1 + 1.0 / z2 - 2.0 * Wc) / Wc;
          eD = max(eD, smoothstep(depthLo, depthHi, -s) * cw);
          if (ch > 0.0) eN = max(eN, max(crease(nc.xyz, P0, zc, vUv - o, z1), crease(nc.xyz, P0, zc, vUv + o, z2)) * ch);
        }
      }
      float ink = max(eD, eN) * strength * mix(1.0, farOpacity, t) * (1.0 - smoothstep(fadeNear, fadeFar, zc));
      float f0 = max(fogRange.x, fogStart);
      float fogK = fogRange.y > f0 ? clamp((zc - f0) / (fogRange.y - f0), 0.0, 1.0) : 0.0;
      gl_FragColor = vec4(ink, fogK, 0.0, 1.0);
    }`;
  const COMPOSITE_FRAG = `
    uniform sampler2D tColor, tMask; uniform vec2 texel; uniform vec3 inkColor, fogColor; uniform float fogInk; varying vec2 vUv;
    float m(float x, float y) { return texture2D(tMask, vUv + vec2(x, y) * texel).r; }
    void main() {
      float a = (4.0 * m(0.0, 0.0) + 2.0 * (m(1.0, 0.0) + m(-1.0, 0.0) + m(0.0, 1.0) + m(0.0, -1.0)) + m(1.0, 1.0) + m(-1.0, 1.0) + m(1.0, -1.0) + m(-1.0, -1.0)) / 16.0;
      vec4 c = texture2D(tColor, vUv);
      float fk = texture2D(tMask, vUv).g;
      fk = max(fk, max(texture2D(tMask, vUv + vec2(texel.x, 0.0)).g, texture2D(tMask, vUv - vec2(texel.x, 0.0)).g));
      fk = max(fk, max(texture2D(tMask, vUv + vec2(0.0, texel.y)).g, texture2D(tMask, vUv - vec2(0.0, texel.y)).g));
      vec3 ink = mix(inkColor, fogColor, fk * fogInk);
      vec3 g = pow(max(c.rgb, 0.0), vec3(1.0 / 2.2));
      gl_FragColor = vec4(pow(mix(g, pow(ink, vec3(1.0 / 2.2)), a), vec3(2.2)), c.a);
    }`;

  // Built on the first frame that asks for ink, so a shot without it allocates nothing and runs no extra pass.
  function makeInkPass({ renderer, fsPass, blit, rw, rh }) {
    const THREE = window.THREE;
    const nearest = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false };
    const worldRT = new THREE.WebGLRenderTarget(rw, rh, { ...nearest, type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(rw, rh, THREE.UnsignedIntType) });
    const maskRT = new THREE.WebGLRenderTarget(rw, rh, { ...nearest, type: THREE.UnsignedByteType, depthBuffer: false });
    const outRT = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.HalfFloatType, depthBuffer: false });
    const normalMat = new THREE.ShaderMaterial({ vertexShader: NORMAL_VERT, fragmentShader: NORMAL_FRAG, side: THREE.DoubleSide });
    const texel = new THREE.Vector2(1 / rw, 1 / rh);
    const mask = fsPass(MASK_FRAG, {
      tNormal: { value: worldRT.texture }, tDepth: { value: worldRT.depthTexture }, tMainDepth: { value: null }, texel: { value: texel },
      fogRange: { value: new THREE.Vector2() }, cNear: { value: 0.05 }, cFar: { value: 200 }, p00: { value: 1 }, p11: { value: 1 },
      wNear: { value: 0 }, wFar: { value: 0 }, dNear: { value: 6 }, dFar: { value: 90 }, creaseScale: { value: 0.8 }, depthLo: { value: 0.01 }, depthHi: { value: 0.03 },
      cosLo: { value: 0 }, cosHi: { value: 0 }, concaveGain: { value: 0.7 }, farOpacity: { value: 1 }, fadeNear: { value: 150 }, fadeFar: { value: 450 },
      strength: { value: 1 }, pxScale: { value: inkScale(rh) }, fogStart: { value: 60 },
    }, { RMAX });
    const composite = fsPass(COMPOSITE_FRAG, {
      tColor: { value: null }, tMask: { value: maskRT.texture }, texel: { value: texel }, inkColor: { value: new THREE.Color() }, fogColor: { value: new THREE.Color() }, fogInk: { value: 0.3 },
    });
    const clear = new THREE.Color();

    return (scene, camera, color, mainDepth, over) => {
      const o = inkOptions(over);
      // 1. the world alone. Shadow maps were drawn by the main render and do not change here.
      const layers = camera.layers.mask;
      const shadowAuto = renderer.shadowMap.autoUpdate;
      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(clear);
      camera.layers.disable(NOINK);
      scene.overrideMaterial = normalMat;
      renderer.shadowMap.autoUpdate = false;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(worldRT);
      renderer.render(scene, camera);
      camera.layers.mask = layers;
      scene.overrideMaterial = null;
      renderer.shadowMap.autoUpdate = shadowAuto;
      renderer.setClearColor(clear, alpha);
      // 2. the mask
      const u = mask.uniforms;
      const e = camera.projectionMatrix.elements;
      u.tMainDepth.value = mainDepth;
      u.cNear.value = camera.near;
      u.cFar.value = camera.far;
      u.p00.value = e[0];
      u.p11.value = e[5];
      u.wNear.value = o.widthNear;
      u.wFar.value = o.widthFar;
      u.dNear.value = o.distNear;
      u.dFar.value = o.distFar;
      u.creaseScale.value = o.creaseScale;
      u.depthLo.value = o.depthLo;
      u.depthHi.value = o.depthHi;
      u.cosLo.value = Math.cos((o.angleLo * Math.PI) / 180);
      u.cosHi.value = Math.cos((o.angleHi * Math.PI) / 180);
      u.concaveGain.value = o.concaveGain;
      u.farOpacity.value = o.farOpacity;
      u.fadeNear.value = o.fadeNear;
      u.fadeFar.value = o.fadeFar;
      u.strength.value = o.strength;
      u.fogStart.value = o.fogStart;
      if (scene.fog) u.fogRange.value.set(scene.fog.near, scene.fog.far);
      else u.fogRange.value.set(0, 0);
      blit(mask, maskRT);
      // 3. the composite
      const c = composite.uniforms;
      c.tColor.value = color;
      c.inkColor.value.set(o.color);
      c.fogInk.value = o.fogInk;
      if (scene.fog) c.fogColor.value.copy(scene.fog.color);
      blit(composite, outRT);
      return outRT.texture;
    };
  }

  Object.assign(T3, { NOINK, noInk, INK_DEFAULTS, inkOptions, inkScale, makeInkPass });
})(window.Toon3D);
