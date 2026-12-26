// The one character: office outfit, cartoon head with a continuous face, tapered limbs and jointed hands.
(function (T3) {
  const THREE = window.THREE;
  const { lerp, smooth, clamp, ikArm, shadowAll } = T3;

  // ---------- torso profile (radius by height in spine space) ----------
  const KEYS = [
    [-0.2, 0.172], [-0.08, 0.17], [0.0, 0.16], [0.1, 0.148], [0.2, 0.16],
    [0.3, 0.178], [0.4, 0.198], [0.46, 0.196], [0.51, 0.16], [0.55, 0.1], [0.58, 0.055],
  ];
  // Cubic through the keys. A smoothstep per interval flattens the slope at every key, which lights up as horizontal bands.
  function torsoR(y) {
    if (y <= KEYS[0][0]) return KEYS[0][1];
    const slope = (i) => {
      const [y0, r0] = KEYS[Math.max(0, i - 1)];
      const [y1, r1] = KEYS[Math.min(KEYS.length - 1, i + 1)];
      return (r1 - r0) / (y1 - y0);
    };
    for (let i = 0; i < KEYS.length - 1; i++) {
      const [y0, r0] = KEYS[i];
      const [y1, r1] = KEYS[i + 1];
      if (y <= y1) {
        const h = y1 - y0;
        const u = (y - y0) / h;
        const u2 = u * u;
        const u3 = u2 * u;
        return (2 * u3 - 3 * u2 + 1) * r0 + (u3 - 2 * u2 + u) * h * slope(i) + (-2 * u3 + 3 * u2) * r1 + (u3 - u2) * h * slope(i + 1);
      }
    }
    return KEYS[KEYS.length - 1][1];
  }
  const TORSO_SX = 1.13;
  const TORSO_SZ = 0.66;

  function torsoShell(y0, y1, rows = 40) {
    const pts = [];
    for (let i = 0; i <= rows; i++) {
      const y = y0 + (y1 - y0) * (i / rows);
      pts.push(new THREE.Vector2(torsoR(y), y));
    }
    const g = new THREE.LatheGeometry(pts, 72, Math.PI, Math.PI * 2);
    g.scale(TORSO_SX, 1, TORSO_SZ);
    g.computeVertexNormals();
    return g;
  }

  function sph(r, mat, pos = [0, 0, 0], scl = [1, 1, 1], seg = 32) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.round(seg * 0.75)), mat);
    m.position.set(...pos);
    m.scale.set(...scl);
    return m;
  }
  // A child group of `parent` at (x, y, z): a joint the parts below hang from.
  function joint(parent, x = 0, y = 0, z = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }
  // A capsule hanging from the origin along -Y.
  function bone(r, len, mat) {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 8, 16), mat);
    m.position.y = -len / 2;
    return m;
  }

  // A tapered tube hanging from the origin. Its end radii equal the joint spheres, so a bent joint shows no ball.
  function limb(r0, r1, len, mat, bulge = 0, peak = 0.3) {
    const pts = [];
    const rows = 24;
    for (let i = 0; i <= rows; i++) {
      const u = 1 - i / rows; // 1 at the far end, 0 at the origin: Lathe wants the profile bottom to top
      const swell = bulge * Math.sin(Math.PI * clamp(u < peak ? (u / peak) * 0.5 : 0.5 + ((u - peak) / (1 - peak)) * 0.5));
      pts.push(new THREE.Vector2(lerp(r0, r1, smooth(u)) + swell, -len * u));
    }
    return new THREE.Mesh(new THREE.LatheGeometry(pts, 36), mat);
  }

  // ---------- head ----------
  const R_SKULL = 0.112;
  function eggXYZ(v) {
    const y = v.y / R_SKULL;
    const k = y < 0 ? 1 - 0.2 * y * y : 1 - 0.05 * y * y;
    v.set(v.x * k * 0.93, v.y * 1.12, v.z * k);
    return v;
  }

  // Hair is the skull surface itself, offset outward and cut along a hairline: forehead, over the ears, down to the nape.
  // A cap placed on top of the head reads as a beret, because its rim floats at one height all around. The hairline here
  // also zigzags, so its edge reads as locks, and raised clumps give the silhouette an uneven top.
  const HAIR_CLUMPS = [
    // [polar, azimuth, width, height]; azimuth 0 faces front, positive toward the wearer's left
    [0.62, 0.62, 0.5, 0.017],
    [0.58, -0.2, 0.46, 0.02],
    [0.78, -0.86, 0.46, 0.012],
    [0.42, 2.0, 0.62, 0.014],
    [0.86, 2.6, 0.6, 0.011],
    [0.95, -2.2, 0.6, 0.011],
    [1.0, 1.55, 0.42, 0.008],
    [1.0, -1.55, 0.42, 0.008],
  ];
  function hairShell(M) {
    const g = new THREE.SphereGeometry(R_SKULL, 192, 96);
    const p = g.attributes.position;
    const v = new THREE.Vector3();
    const line = (az) => {
      const a = Math.abs(az); // 0 at the front, PI at the back
      let lim;
      if (a < 1.05) lim = lerp(0.84, 1.14, smooth(a / 1.05));
      else if (a < 1.6) lim = lerp(1.14, 1.42, smooth((a - 1.05) / 0.55));
      else if (a < 2.3) lim = lerp(1.42, 2.06, smooth((a - 1.6) / 0.7));
      else lim = lerp(2.06, 2.22, smooth((a - 2.3) / (Math.PI - 2.3)));
      // side parting: the fringe falls lower toward the wearer's right
      lim += 0.13 * smooth((-az + 0.1) / 0.9) * smooth((1.5 + az) / 0.5);
      // locks: a sawtooth along the front and sides, fading out at the back
      const tooth = az * 3.4 + 0.4 - Math.floor(az * 3.4 + 0.4);
      return lim + (tooth - 0.5) * 0.15 * smooth((2.3 - a) / 0.8);
    };
    const dir = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).normalize();
      const az = Math.atan2(v.x, v.z);
      const lim = line(az);
      const polar = (Math.acos(clamp(v.y, -1, 1)) / Math.PI) * lim;
      const edge = smooth((lim - polar) / 0.22); // 0 on the hairline, where the shell meets the skull
      dir.set(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az));
      let clumps = 0;
      for (const [cp, ca, width, height] of HAIR_CLUMPS) {
        c.set(Math.sin(cp) * Math.sin(ca), Math.cos(cp), Math.sin(cp) * Math.cos(ca));
        const d = Math.acos(clamp(dir.dot(c), -1, 1)) / width;
        clumps += height * Math.exp(-d * d);
      }
      const lift = R_SKULL + (0.0075 + clumps) * edge - 0.0006;
      v.copy(dir).multiplyScalar(lift);
      eggXYZ(v);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return new THREE.Mesh(g, M.hair);
  }

  function buildHead(M, { glasses = true } = {}) {
    const head = new THREE.Group();
    const eggG = new THREE.SphereGeometry(R_SKULL, 72, 54);
    const ep = eggG.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < ep.count; i++) {
      v.fromBufferAttribute(ep, i);
      eggXYZ(v);
      ep.setXYZ(i, v.x, v.y, v.z);
    }
    eggG.computeVertexNormals();
    const skull = new THREE.Mesh(eggG, M.skin);
    skull.position.set(0, 0.09, 0);
    head.add(skull);
    head.add(sph(0.017, M.skin, [0, 0.082, 0.112], [1.05, 0.9, 1.0])); // nose
    const parts = {};
    const flat = [];
    for (const s of [-1, 1]) {
      head.add(sph(0.023, M.skin, [s * 0.104, 0.086, -0.002], [0.42, 0.95, 0.75])); // ear
      const eye = joint(head, s * 0.042, 0.112, 0.082);
      eye.add(sph(0.0255, M.eyeWhite));
      const ball = joint(eye);
      ball.add(sph(0.0145, M.iris, [0, 0, 0.0175], [1, 1, 0.5]));
      ball.add(sph(0.0085, M.mouth, [0, 0, 0.0232], [1, 1, 0.35]));
      const glint = new THREE.Mesh(new THREE.SphereGeometry(0.0034, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      glint.position.set(-0.004, 0.005, 0.0262);
      ball.add(glint);
      const lid = new THREE.Mesh(new THREE.SphereGeometry(0.027, 32, 16, 0, Math.PI * 2, 0, 1.3), M.skin);
      eye.add(lid);
      const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.0062, 0.034, 6, 12), M.hair);
      brow.position.set(s * 0.044, 0.153, 0.098);
      head.add(brow);
      flat.push(brow);
      parts[`ball${s}`] = ball;
      parts[`lid${s}`] = lid;
      parts[`brow${s}`] = brow;
      if (glasses) {
        const rimG = new THREE.Mesh(new THREE.TorusGeometry(0.0345, 0.0028, 10, 40), M.frame);
        rimG.position.set(s * 0.043, 0.112, 0.1115);
        head.add(rimG);
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0022, 0.113, 8), M.frame);
        arm.rotation.set(Math.PI / 2, 0, s * 0.18);
        arm.position.set(s * 0.0875, 0.114, 0.056);
        head.add(arm);
        flat.push(rimG, arm);
      }
    }
    if (glasses) {
      const bridge = new THREE.Mesh(new THREE.CylinderGeometry(0.0024, 0.0024, 0.018, 8), M.frame);
      bridge.rotation.z = Math.PI / 2;
      bridge.position.set(0, 0.118, 0.117);
      head.add(bridge);
      flat.push(bridge);
    }
    const hair = hairShell(M);
    hair.position.set(0, 0.09, 0);
    head.add(hair);
    // mouth: open = dark ellipsoid with a tongue, smile = arc
    const mouth = sph(0.024, M.mouth, [0, 0.036, 0.098], [1.0, 0.08, 0.42]);
    head.add(mouth);
    const tongue = sph(0.015, M.tongue, [0, 0.03, 0.103], [1.0, 0.45, 0.25]);
    head.add(tongue);
    const smile = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.0034, 8, 28, Math.PI * 0.8), M.mouth);
    smile.rotation.z = Math.PI + Math.PI * 0.1;
    smile.position.set(0, 0.058, 0.103);
    smile.rotation.x = 0.28;
    head.add(smile);
    shadowAll(head);
    // these sit on the face surface; self shadow only makes them muddy
    for (const o of [mouth, tongue, smile, ...flat]) o.castShadow = false;
    function setFace({ open = 0, grin = 0, brow = 0, frown = 0, lid = 0, gx = 0, gy = 0 } = {}) {
      mouth.scale.set(1.0 - open * 0.15 + grin * 0.1, 0.08 + open * 1.0, 0.42);
      mouth.position.y = 0.036 - open * 0.006;
      mouth.visible = open > 0.03;
      tongue.visible = open > 0.35;
      tongue.position.y = 0.03 - open * 0.012;
      smile.visible = open <= 0.03;
      const g = 0.15 + 0.85 * grin;
      smile.scale.set(0.6 + 0.4 * grin, g, 1);
      smile.position.y = 0.046 + 0.012 * g;
      for (const s of [-1, 1]) {
        parts[`ball${s}`].rotation.set(-gy, gx, 0);
        parts[`lid${s}`].rotation.x = -0.72 + lid * 1.1;
        parts[`brow${s}`].position.y = 0.153 + brow * 0.016 - frown * 0.008;
        parts[`brow${s}`].rotation.z = Math.PI / 2 + s * (0.1 + frown * 0.36 - brow * 0.18);
      }
    }
    setFace({});
    return { head, setFace };
  }

  // ---------- hands ----------
  // Local frame: fingers along -Y, palm normal +Z. The thumb sits on hand +X for the left hand (s = 1), so a raised
  // left hand with the palm forward has its thumb toward the body, as a real one does.
  const HAND_SCALE = 1.14;
  // Where a sheet's edge sits: the web between thumb and fingers, with the sheet just in front of the fingers.
  const GRIP_POINT = [0, -0.09, 0.0245];
  const HAND_POSES = {
    relaxed: { curl: 0.34, splay: 0.05, thumbOut: 0.42, thumbFront: 0.4, thumbCurl: 0.25 },
    open: { curl: 0.05, splay: 0.14, thumbOut: 0.72, thumbFront: 0.15, thumbCurl: 0.05 },
    fist: { curl: 1, splay: 0, thumbOut: -0.18, thumbFront: 0.95, thumbCurl: 0.7 },
    grip: { curl: 0.02, splay: 0.03, thumbOut: -0.1, thumbFront: 0.34, thumbCurl: -0.08 },
    typing: { curl: 0.42, splay: 0.06, thumbOut: 0.3, thumbFront: 0.3, thumbCurl: 0.2 },
  };

  function buildHand(M, s) {
    const hand = new THREE.Group();
    hand.scale.setScalar(HAND_SCALE);
    const mat = M.skin;
    hand.add(sph(0.026, mat, [0, -0.002, 0], [1, 1, 0.8], 20)); // wrist, its back half inside the cuff
    // the palm is a smooth rounded slab: an ellipsoid reads as a ball from the front, an extrusion as a cookie
    const palmG = new THREE.SphereGeometry(1, 40, 28);
    const pp = palmG.attributes.position;
    for (let i = 0; i < pp.count; i++) {
      const x = pp.getX(i);
      const y = pp.getY(i);
      pp.setXYZ(i, Math.sign(x) * Math.abs(x) ** 0.6 * 0.043, Math.sign(y) * Math.abs(y) ** 0.6 * 0.045, pp.getZ(i) * 0.019);
    }
    palmG.computeVertexNormals();
    const palm = new THREE.Mesh(palmG, mat);
    palm.position.set(0, -0.05, 0);
    hand.add(palm);
    hand.add(sph(0.02, mat, [s * 0.03, -0.034, 0.009], [0.85, 1.3, 0.6], 16)); // ball of the thumb
    const fingers = [];
    const LEN = [0.96, 1.08, 1.0, 0.8];
    for (let i = 0; i < 4; i++) {
      const j0 = joint(hand, s * (0.0285 - i * 0.019), -0.092 - (i === 1 ? 0.003 : 0) + (i === 3 ? 0.004 : 0));
      const k = LEN[i];
      j0.add(bone(0.0108, 0.03 * k, mat));
      const j1 = joint(j0, 0, -0.03 * k);
      j1.add(bone(0.0104, 0.022 * k, mat));
      const j2 = joint(j1, 0, -0.022 * k);
      j2.add(bone(0.0099, 0.016 * k, mat));
      fingers.push([j0, j1, j2]);
    }
    const t0 = joint(hand, s * 0.04, -0.03, 0.022);
    t0.add(bone(0.0124, 0.034, mat));
    const t1 = joint(t0, 0, -0.034);
    t1.add(bone(0.012, 0.03, mat));
    function setPose(name) {
      const p = typeof name === 'string' ? HAND_POSES[name] : { ...HAND_POSES.relaxed, ...name };
      fingers.forEach(([a, b, c], i) => {
        a.rotation.set(-p.curl * 1.35, 0, s * (1.5 - i) * p.splay);
        b.rotation.x = -p.curl * 1.65;
        c.rotation.x = -p.curl * 1.1;
      });
      t0.rotation.set(-p.thumbFront, 0, s * p.thumbOut);
      t1.rotation.x = -p.thumbCurl;
    }
    setPose('relaxed');
    return { group: shadowAll(hand), setPose };
  }

  // ---------- full character ----------
  function makeHuman({ top = null, hair = null, glasses = true } = {}) {
    const base = T3.materials();
    const M = { ...base };
    if (top != null) {
      M.cardigan = base.cardigan.clone();
      M.cardigan.color.set(top);
    }
    if (hair != null) {
      M.hair = base.hair.clone();
      M.hair.color.set(hair);
    }
    const root = new THREE.Group();
    const pelvis = joint(root, 0, 0.95);
    const spine = joint(pelvis);
    const chest = joint(spine, 0, 0.2);
    const j = { root, pelvis, spine, chest };

    spine.add(new THREE.Mesh(torsoShell(-0.2, 0.2), M.cardigan));
    const upperG = torsoShell(0.18, 0.58);
    upperG.translate(0, -0.2, 0);
    chest.add(new THREE.Mesh(upperG, M.cardigan));
    // cardigan hem
    const hem = new THREE.Mesh(new THREE.TorusGeometry(torsoR(-0.2) + 0.001, 0.0065, 10, 72), M.cardigan);
    hem.rotation.x = Math.PI / 2;
    hem.scale.set(TORSO_SX, TORSO_SZ, 1);
    hem.position.y = -0.2;
    spine.add(hem);
    for (let i = 0; i < 3; i++) {
      chest.add(sph(0.009, M.frame, [0.0, 0.1 - i * 0.09, torsoR(0.3 - i * 0.09) * TORSO_SZ + 0.002], [1, 1, 0.4]));
    }

    const neck = joint(chest, 0, 0.36);
    const neckM = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.058, 0.13, 24), M.skin);
    neckM.position.y = 0.036;
    neck.add(neckM);
    // No collar ring: on the sloped chest a torus shows only its front half, floating, and reads as a disc on the neck.
    const H = buildHead(M, { glasses });
    H.head.scale.setScalar(1.32);
    H.head.position.y = 0.06;
    neck.add(H.head);
    j.neck = neck;
    j.head = H.head;

    const hands = {};
    for (const s of [1, -1]) {
      const k = s > 0 ? 'l' : 'r';
      // arm: tapered tubes whose ends match the joint spheres exactly
      const sh = joint(chest, s * 0.205, 0.25, -0.005);
      sh.add(sph(0.058, M.cardigan));
      sh.add(limb(0.058, 0.044, 0.3, M.cardigan, 0.004));
      const el = joint(sh, 0, -0.3);
      el.add(sph(0.044, M.cardigan));
      el.add(limb(0.044, 0.035, 0.27, M.cardigan, 0.005, 0.25));
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.0395, 0.0405, 0.034, 28), M.cardigan);
      cuff.position.y = -0.256;
      el.add(cuff);
      const wr = joint(el, 0, -0.27);
      const hand = buildHand(M, s);
      wr.add(hand.group);
      hands[k] = hand;
      j[`${k}Sh`] = sh;
      j[`${k}El`] = el;
      j[`${k}Wr`] = wr;
      // leg
      const hip = joint(pelvis, s * 0.09, -0.06);
      hip.add(sph(0.07, M.slacks));
      hip.add(limb(0.07, 0.056, 0.44, M.slacks, 0.004));
      const kn = joint(hip, 0, -0.44);
      kn.add(sph(0.056, M.slacks));
      kn.add(limb(0.056, 0.046, 0.45, M.slacks, 0.006, 0.28));
      const an = joint(kn, 0, -0.45);
      const ank = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 0.11, 20), M.shoe);
      an.add(ank);
      const cuffL = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 20), M.slacks);
      cuffL.position.y = 0.045;
      an.add(cuffL);
      an.add(sph(0.05, M.shoe, [0, -0.035, 0.05], [0.95, 0.62, 2.3]));
      j[`${k}Hip`] = hip;
      j[`${k}Kn`] = kn;
      j[`${k}An`] = an;
    }
    shadowAll(root);

    const human = {
      root,
      j,
      setFace: H.setFace,
      // name from HAND_POSES, or an object that overrides the relaxed values
      setHand(side, pose) {
        hands[side].setPose(pose);
      },
      // pose: { joint: [x,y,z] }, all others reset to rest
      setPose(p = {}) {
        for (const k of ['pelvis', 'spine', 'chest', 'neck', 'head', 'lSh', 'lEl', 'lWr', 'rSh', 'rEl', 'rWr', 'lHip', 'lKn', 'lAn', 'rHip', 'rKn', 'rAn']) {
          const v = p[k] || [0, 0, 0];
          j[k].rotation.set(v[0], v[1], v[2], 'YXZ');
        }
        j.pelvis.position.y = 0.95 + (p.drop || 0);
      },
    };
    human.setPose({});
    return human;
  }

  // blend two pose objects
  function lerpPose(a, b, t) {
    const o = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (k === 'drop') {
        o.drop = (a.drop || 0) + ((b.drop || 0) - (a.drop || 0)) * t;
        continue;
      }
      const va = a[k] || [0, 0, 0];
      const vb = b[k] || [0, 0, 0];
      o[k] = [0, 1, 2].map((i) => va[i] + (vb[i] - va[i]) * t);
    }
    return o;
  }

  const _pq = new THREE.Quaternion();
  const _m = new THREE.Matrix4();
  const UPPER = 0.3;
  const FORE = 0.27;

  // Puts the hand's grip point at a world position with a world orientation, solving the arm to reach it.
  function handAt(h, side, point, quat, pole) {
    const grip = new THREE.Vector3(...GRIP_POINT).multiplyScalar(HAND_SCALE).applyQuaternion(quat);
    const wrist = point.clone().sub(grip);
    const hint = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    ikArm(h, side, wrist, pole, hint, UPPER, FORE);
    const wr = h.j[`${side}Wr`];
    wr.parent.getWorldQuaternion(_pq);
    wr.quaternion.copy(_pq.invert().multiply(quat));
    wr.updateMatrixWorld(true);
  }

  // Holds a flat object by one edge: palm and fingers behind it, thumb over its front. at = [x, y] on the object's face
  // (its +Z side faces away from the holder). tilt turns the fingers from pointing inward toward pointing up. Keep it low:
  // near 1 the fingers run along the edge and show beside the sheet, and the thumb's root ends up behind the paper.
  function gripSheet(h, side, sheet, at, { tilt = 0.65, pole = null, pose = 'grip' } = {}) {
    const s = side === 'l' ? 1 : -1;
    h.root.updateMatrixWorld(true);
    sheet.updateMatrixWorld(true);
    const point = sheet.localToWorld(new THREE.Vector3(at[0], at[1], 0));
    const X = new THREE.Vector3().setFromMatrixColumn(sheet.matrixWorld, 0).normalize();
    const Y = new THREE.Vector3().setFromMatrixColumn(sheet.matrixWorld, 1).normalize();
    const Z = new THREE.Vector3().setFromMatrixColumn(sheet.matrixWorld, 2).normalize();
    const fingers = X.clone().multiplyScalar(-s * Math.cos(tilt)).addScaledVector(Y, Math.sin(tilt)).normalize();
    const yAxis = fingers.clone().negate();
    const xAxis = new THREE.Vector3().crossVectors(yAxis, Z).normalize();
    _m.makeBasis(xAxis, yAxis, Z);
    const quat = new THREE.Quaternion().setFromRotationMatrix(_m);
    // by default the elbow hangs down and a little out, so the forearm rises to the sheet
    const down = new THREE.Vector3(s * 0.5, -1, -0.25).applyQuaternion(h.root.getWorldQuaternion(new THREE.Quaternion()));
    const elbow = pole || h.j[`${side}Sh`].getWorldPosition(new THREE.Vector3()).add(down);
    h.setHand(side, pose);
    handAt(h, side, point, quat, elbow);
  }

  // Both hands to world targets with the elbows out, for gestures that hold nothing.
  function handsAt(h, L, R, hintL = new THREE.Vector3(0, 1, 0.4), hintR = new THREE.Vector3(0, 1, 0.4)) {
    h.root.updateMatrixWorld(true);
    ikArm(h, 'l', L, h.root.localToWorld(new THREE.Vector3(0.75, 0.75, -0.35)), hintL);
    ikArm(h, 'r', R, h.root.localToWorld(new THREE.Vector3(-0.75, 0.75, -0.35)), hintR);
  }

  Object.assign(T3, { makeHuman, lerpPose, handAt, gripSheet, handsAt, HAND_POSES });
})(window.Toon3D);
