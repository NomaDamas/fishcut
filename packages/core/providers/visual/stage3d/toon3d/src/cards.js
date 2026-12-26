// Camera-facing cards that carry Canvas2D drawings in the 3D world: lit by the scene, dimmed by real shadows, casting their
// silhouette, with a soft contact shadow. Cards live on layer NOINK because they carry their own ink. Card shading is
// adapted from the MIT code named in ../LICENSE.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const SU = 0.00216; // metres per design unit: 1000 units = 2.16 m

  // How far (normalised shadow depth) a card looks past its own silhouette: a plane cannot shadow itself, and a caster
  // that faces the sun crosses the card. The stage's shadow camera spans 29.5 m, so this is about 0.7 m.
  const CARD_SELF_BIAS = 0.024;

  const CARD_SHADE = `
    vec3 outgoingLight = diffuseColor.rgb * uCardTint;
    #if NUM_DIR_LIGHTS > 0
    {
      vec3 sunV = directionalLights[0].direction;
      float side = sign(sunV.x) * smoothstep(0.0, 0.35, abs(sunV.x));
      float uu = clamp((vMapUv.x - 0.5) * uCardSpan, -1.0, 1.0);
      float dark = smoothstep(-0.15, 0.9, -uu * side);
      outgoingLight *= mix(uCardShade, 1.0, sunVis) * (1.0 - uCardGrad * dark) * mix(vec3(1.0), uCardSide, dark * 0.5) * uCardGain;
    }
    #endif`;
  function cardMaterial(map, span) {
    const THREE = window.THREE;
    const m = new THREE.MeshLambertMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide });
    m.alphaToCoverage = true;
    const spanU = { value: span };
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, T3.toneUniforms().CARD, { uCardSpan: spanU });
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uCardTint, uCardSide; uniform float uCardShade, uCardGrad, uCardGain, uCardSpan;')
        .replace('#include <lights_fragment_begin>', `float sunVis = 1.0;\n${T3.sunVisibilityChunk(` - ${CARD_SELF_BIAS.toFixed(4)}`)}`)
        .replace('vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;', CARD_SHADE);
    };
    m.customProgramCacheKey = () => 'toon3d-card';
    return m;
  }

  let blobTex = null;
  function contactTexture() {
    if (blobTex) return blobTex;
    const THREE = window.THREE;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 6, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.45, 'rgba(255,255,255,0.72)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    blobTex = new THREE.CanvasTexture(c);
    blobTex.generateMipmaps = false;
    blobTex.minFilter = THREE.LinearFilter;
    return blobTex;
  }

  // The canvas angle the sun comes from on a card facing this camera, in 45 degree steps, so a slow camera does not redraw.
  function lightAngle(scene, camera, mirror = false) {
    const THREE = window.THREE;
    const key = scene.userData.key;
    if (!key) return (-120 * Math.PI) / 180;
    const sun = key.position.clone().sub(key.target.position).normalize();
    camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const sx = sun.dot(right) * (mirror ? -1 : 1);
    return Math.round(Math.atan2(-sun.y, sx) / (Math.PI / 4)) * (Math.PI / 4);
  }

  // One card: w x h design units, the pivot at the design point `anchor`, drawn at `res` canvas pixels per design unit.
  // A card has one canvas, redrawn from cleared whenever the key changes, so the picture depends on the key and nothing else.
  function card(scene, { w = T3.DESIGN.w, h = T3.DESIGN.h, anchor = [T3.DESIGN.cx, T3.DESIGN.sole], res = 1.6, su = SU, cast = true, contact = null, shadeHalfWidth = 180 } = {}) {
    const THREE = window.THREE;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * res);
    canvas.height = Math.ceil(h * res);
    // CPU canvas: its pixels do not depend on what the GPU process did before
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const geo = new THREE.PlaneGeometry(w * su, h * su);
    geo.translate((w / 2 - anchor[0]) * su, (anchor[1] - h / 2) * su, 0);
    const mesh = new THREE.Mesh(geo, cardMaterial(tex, w / shadeHalfWidth)); // the shade gradient spans the body, not the empty card
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.rotation.order = 'YXZ';
    mesh.layers.set(T3.NOINK);
    scene.add(mesh);
    let caster = null;
    if (cast) {
      // Nothing visible in the frame. It faces the sun, so the silhouette stays full width from any camera.
      // The shadow pass copies map and alphaTest from this material, so the cut-out has to be set here.
      caster = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, colorWrite: false, depthWrite: false, side: THREE.DoubleSide }));
      caster.castShadow = true;
      caster.rotation.order = 'YXZ';
      caster.layers.set(T3.NOINK);
      scene.add(caster);
    }
    let blob = null;
    if (contact) {
      const c = { w: 0.62, d: 0.3, opacity: 0.55, color: 0x20183c, ...contact };
      blob = new THREE.Mesh(new THREE.PlaneGeometry(c.w, c.d), new THREE.MeshBasicMaterial({ map: contactTexture(), color: c.color, transparent: true, opacity: c.opacity, depthWrite: false, fog: false }));
      blob.rotation.x = -Math.PI / 2;
      blob.renderOrder = 0.5;
      blob.layers.set(T3.NOINK);
      scene.add(blob);
    }
    let last = null;
    const api = {
      mesh, caster, blob, canvas, su,
      // Stand at pos, turned around the vertical axis to face the camera. tilt (0..1) also leans the card back on its pivot by
      // that share of the camera's elevation over the card's middle, so a camera from above does not see it edge on.
      // The shadow caster stays upright: the shadow is the figure's, not the lean's.
      place(camera, pos, scale = 1, { tilt = 0 } = {}) {
        mesh.position.set(...pos);
        mesh.scale.setScalar(scale);
        const dx = camera.position.x - pos[0];
        const dz = camera.position.z - pos[2];
        mesh.rotation.y = Math.atan2(dx, dz);
        const middle = pos[1] + (anchor[1] - h / 2) * su * scale;
        mesh.rotation.x = tilt ? -tilt * Math.atan2(camera.position.y - middle, Math.hypot(dx, dz)) : 0;
        mesh.updateMatrixWorld();
        if (caster) {
          const key = scene.userData.key;
          const yaw = key ? Math.atan2(key.position.x - key.target.position.x, key.position.z - key.target.position.z) : mesh.rotation.y;
          caster.position.set(...pos);
          caster.scale.setScalar(scale);
          caster.rotation.y = yaw;
        }
        if (blob) blob.position.set(pos[0], pos[1] + 0.012, pos[2]);
        return api;
      },
      // The design point on this card that the camera sees in line with a world point.
      designAt(camera, world) {
        camera.updateMatrixWorld();
        const from = camera.position;
        const to = new THREE.Vector3(...world);
        const normal = new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld);
        const dir = to.clone().sub(from);
        const k = mesh.position.clone().sub(from).dot(normal) / dir.dot(normal);
        const local = mesh.worldToLocal(from.clone().addScaledVector(dir, k));
        return [anchor[0] + local.x / su, anchor[1] - local.y / su];
      },
      // The world point of a design point on this card.
      worldAt(design) {
        mesh.updateMatrixWorld();
        return mesh.localToWorld(new THREE.Vector3((design[0] - anchor[0]) * su, (anchor[1] - design[1]) * su, 0)).toArray();
      },
      lightAngle: (camera, mirror) => lightAngle(scene, camera, mirror),
      // Redraws only when the key changes. draw receives a Pen in design units.
      paint(key, draw, { mirror = false } = {}) {
        const full = `${mirror}|${key}`;
        if (full === last) return api;
        last = full;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        const kx = canvas.width / w;
        const ky = canvas.height / h;
        g.setTransform(mirror ? -kx : kx, 0, 0, ky, mirror ? canvas.width : 0, 0);
        draw(new T3.Pen(g));
        tex.needsUpdate = true;
        return api;
      },
    };
    return api;
  }

  // A figure on a card. Hands can be given as world points through arms.l.world: they are turned into design points here.
  function figureCard(scene, outfit, { seed = 1, ...opts } = {}) {
    const c = card(scene, { contact: {}, ...opts });
    const id = JSON.stringify(outfit);
    return {
      card: c,
      pose(camera, pos, pose = {}, { scale = 1, mirror = false, tilt = 0 } = {}) {
        c.place(camera, pos, scale, { tilt });
        const arms = {};
        for (const s of ['l', 'r']) {
          const a = pose.arms && pose.arms[s];
          if (!a) continue;
          const hand = a.world ? c.designAt(camera, a.world) : a.hand;
          arms[s] = { ...a, hand: mirror ? [T3.DESIGN.w - hand[0], hand[1]] : hand };
          delete arms[s].world;
        }
        const q = T3.roundPose({ seed, light: c.lightAngle(camera, mirror), ...pose, arms });
        c.paint(`${id}|${JSON.stringify(q)}`, (p) => T3.drawFigure(p, outfit, q), { mirror });
        return c;
      },
    };
  }

  Object.assign(T3, { CARD_UNIT: SU, card, figureCard, lightAngle });
})(window.Toon3D);
