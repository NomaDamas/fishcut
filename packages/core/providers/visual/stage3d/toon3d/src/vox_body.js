// Aiden's body. Box parts, subdivided and skinned to a small rig, so a box sleeve bends at the elbow and a box sweater curves at the spine.
// Proportions after Kenney Blocky Characters (CC0); no file of theirs is used. Motion from Quaternius UAL (CC0, third_party/quaternius-ual):
// a clip plays on a mesh-less copy of its skeleton and this body takes the spine's turn and the arms' directions. Head, hair, glasses, mouth and blink are makeAiden's own.
window.Toon3D = window.Toon3D || {};
window.Toon3D.voxBody = (function () {
  const THREE = window.THREE;
  const { makeAiden, Blocks, solid, blockMat } = window.Toon3D.vox;
  const C = { navy: '#183462', tones: ['#183462', '#162E5A', '#1A3868'], band: '#2A5090', cuff: '#224680', skin: '#EFC9AE', neck: '#C4906C', pants: '#23252B', shoe: '#17181C', chair: '#14100E' };
  const H = 0.025;
  const T = { w: 0.52, d: 0.3, h: 0.56 };
  const ARM = { w: 0.125, up: 0.295, lo: 0.295 };
  const LEG = { w: 0.17, up: 0.42, lo: 0.42 };
  const HIP = 0.5; // the root stands on the floor; the hips are this high
  const CHEST_Y = 0.38; // the chest joint above the hips' base
  const FOOT = 0.09;
  const FOOT_AHEAD = 0.3;
  const FOOT_SIDE = 0.13;
  const THIGH_TOP = HIP + LEG.w / 2 + 0.002;
  const PALM_DROP = 1.5 * H; // wrist to the palm's underside
  const CUFF_DROP = 2.5 * H; // wrist to the cuff's underside: what clears a surface
  const sm = (a, b, x) => {
    const u = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };
  const v3 = (o, t = new THREE.Vector3()) => o.getWorldPosition(t);
  const wq = (o, t = new THREE.Quaternion()) => o.getWorldQuaternion(t);
  const col = (hex) => {
    const c = new THREE.Color(hex);
    return [c.r, c.g, c.b];
  };
  // Knit ribs as a multiply map: row 0 is ribs, row 1 is white for what is not knit.
  let ribTex = null;
  function ribs() {
    if (ribTex) return ribTex;
    const w = 16;
    const data = new Uint8Array(w * 2 * 4);
    const tones = [255, 205, 240, 190];
    for (let x = 0; x < w; x++) {
      const v = tones[Math.floor(x / 4) % tones.length];
      data.set([v, v, v, 255], x * 4);
      data.set([255, 255, 255, 255], (x + w) * 4);
    }
    ribTex = new THREE.DataTexture(data, w, 2);
    ribTex.wrapS = THREE.RepeatWrapping;
    ribTex.magFilter = THREE.LinearFilter;
    ribTex.minFilter = THREE.LinearFilter;
    ribTex.colorSpace = THREE.NoColorSpace;
    ribTex.needsUpdate = true;
    return ribTex;
  }
  function skinnedBox({ w, d, y0, y1, seg, x = 0, z = 0, weights, paint, taper = null }) {
    const g = new THREE.BoxGeometry(w, Math.abs(y1 - y0), d, 1, seg, 1);
    g.translate(x, (y0 + y1) / 2, z);
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const n = P.count;
    const color = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const py = P.getY(i);
      const px = P.getX(i) - x;
      const pz = P.getZ(i) - z;
      if (taper) {
        const k = taper(py);
        P.setX(i, x + px * k);
        P.setZ(i, z + pz * k);
      }
      weights(py).forEach(([b, a], k) => {
        si[i * 4 + k] = b;
        sw[i * 4 + k] = a;
      });
      const p = paint(py);
      color.set(col(p.c), i * 3);
      const ax = Math.abs(N.getX(i)) > 0.5 ? pz : px; // ribs run along the box whichever side this is
      uv[i * 2] = p.knit ? (ax / H) * p.knit : 0;
      uv[i * 2 + 1] = p.knit ? 0.25 : 0.75;
    }
    g.setAttribute('color', new THREE.BufferAttribute(color, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    return g;
  }

  // ---------- the clip's skeleton, no mesh ----------
  let MOTION = null;
  function motion() {
    if (MOTION) return MOTION;
    const dec = (s) => {
      const bin = atob(s);
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      return new Float32Array(u.buffer);
    };
    const D = window.BODY_MOTION;
    const root = new THREE.Group();
    const objs = D.nodes.map((n) => {
      const o = new THREE.Group();
      o.name = n.name;
      o.position.set(...n.t);
      o.quaternion.set(...n.r);
      return o;
    });
    D.nodes.forEach((n, i) => (n.parent >= 0 ? objs[n.parent] : root).add(objs[i]));
    const by = Object.fromEntries(objs.map((o) => [o.name, o]));
    root.updateMatrixWorld(true);
    const rest = objs.map((o) => ({ p: o.position.clone(), q: o.quaternion.clone() }));
    const chest0 = wq(by.spine_03).invert();
    const clips = {};
    for (const [name, c] of Object.entries(D.clips)) {
      clips[name] = { dur: c.dur, ch: c.ch.map((x) => ({ o: by[x.node], rot: x.path === 'rotation', cubic: x.interp === 'CUBICSPLINE', step: x.interp === 'STEP', t: dec(x.times), v: dec(x.vals) })) };
    }
    const qa = new THREE.Quaternion();
    const qb = new THREE.Quaternion();
    MOTION = {
      // the hand-from-shoulder and elbow offset of each arm, and the chest's turn from rest, all in the skeleton's own frame (+x his R, +z ahead, as this body)
      read(clip, time) {
        objs.forEach((o, i) => {
          o.position.copy(rest[i].p);
          o.quaternion.copy(rest[i].q);
        });
        const c = clips[clip];
        const t = ((time % c.dur) + c.dur) % c.dur;
        for (const ch of c.ch) {
          const K = ch.t;
          let i = 0;
          while (i < K.length - 2 && K[i + 1] <= t) i++;
          const k = K.length < 2 || ch.step ? 0 : Math.max(0, Math.min(1, (t - K[i]) / (K[i + 1] - K[i])));
          const s = ch.rot ? 4 : 3;
          const at = (j) => (ch.cubic ? j * 3 * s + s : j * s);
          const a = at(i);
          const b = at(Math.min(K.length - 1, i + 1));
          if (ch.rot) {
            qa.fromArray(ch.v, a);
            qb.fromArray(ch.v, b);
            ch.o.quaternion.copy(qa.slerp(qb, k));
          } else ch.o.position.set(ch.v[a] + (ch.v[b] - ch.v[a]) * k, ch.v[a + 1] + (ch.v[b + 1] - ch.v[a + 1]) * k, ch.v[a + 2] + (ch.v[b + 2] - ch.v[a + 2]) * k);
        }
        root.updateMatrixWorld(true);
        const arm = (u, l, h) => {
          const S = v3(by[u]);
          const E = v3(by[l]);
          const W = v3(by[h]);
          const L = S.distanceTo(E) + E.distanceTo(W);
          const reach = W.clone().sub(S);
          const dir = reach.clone().normalize();
          const elbow = E.clone().sub(S);
          elbow.addScaledVector(dir, -elbow.dot(dir));
          return { reach, L, elbow };
        };
        return { chest: wq(by.spine_03).multiply(chest0), R: arm('upperarm_l', 'lowerarm_l', 'hand_l'), L: arm('upperarm_r', 'lowerarm_r', 'hand_r') };
      },
    };
    return MOTION;
  }

  // ---------- the body ----------
  function make() {
    const root = new THREE.Group();
    const bones = [];
    const byName = {};
    const bone = (name, parent, x, y, z) => {
      const b = new THREE.Bone();
      b.name = name;
      b.position.set(x, y, z);
      parent.add(b);
      byName[name] = b;
      bones.push(b);
      return b;
    };
    const pelvis = bone('pelvis', root, 0, HIP, 0);
    const sp1 = bone('spine1', pelvis, 0, 0.02, 0);
    const sp2 = bone('spine2', sp1, 0, 0.18, 0);
    const chest = bone('chest', sp2, 0, 0.18, 0);
    const SX = T.w / 2 - 0.015; // the shoulder turns inside the sweater, so a raised arm never leaves a block standing off the torso
    const SY = T.h - 0.07 - CHEST_Y;
    const armOf = (nm, sgn) => {
      const up = bone(`up${nm}`, chest, sgn * SX, SY, 0);
      const lo = bone(`lo${nm}`, up, 0, -ARM.up, 0);
      const wr = bone(`wr${nm}`, lo, 0, -ARM.lo, 0);
      return { shoulder: up, elbow: lo, lower: lo, up, lo, wr, side: sgn, restY: SY };
    };
    const arms = { R: armOf('R', 1), L: armOf('L', -1) };
    const legOf = (nm, sgn) => {
      const up = bone(`th${nm}`, pelvis, sgn * FOOT_SIDE, 0, 0);
      const lo = bone(`sh${nm}`, up, 0, -LEG.up, 0);
      const wr = bone(`ft${nm}`, lo, 0, -LEG.lo, 0);
      return { up, lo, wr, side: sgn };
    };
    arms.legR = legOf('R', 1);
    arms.legL = legOf('L', -1);
    root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(bones, bones.map((b) => b.matrixWorld.clone().invert()));
    const idx = (b) => bones.indexOf(b);
    const mat = blockMat({ map: ribs() });
    const add = (g, part) => {
      const m = new THREE.SkinnedMesh(g, mat);
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData.skinPart = part;
      root.add(m);
      m.bind(skeleton, new THREE.Matrix4());
      return m;
    };
    const blend = (pairs) => (y) => {
      for (let i = 0; i < pairs.length - 1; i++) {
        const [a, ya] = pairs[i];
        const [b, yb] = pairs[i + 1];
        if (y <= yb) {
          const u = sm(ya, yb, y);
          return [[idx(a), 1 - u], [idx(b), u], [0, 0], [0, 0]];
        }
      }
      return [[idx(pairs[pairs.length - 1][0]), 1], [0, 0], [0, 0], [0, 0]];
    };
    // sweater
    const y0 = HIP - 0.02;
    add(skinnedBox({
      w: T.w, d: T.d, y0, y1: y0 + T.h, seg: 14,
      weights: blend([[sp1, HIP + 0.1], [sp2, HIP + 0.24], [chest, HIP + 0.42]]),
      paint: (y) => (y < y0 + 0.05 ? { c: C.band, knit: 0.5 } : { c: C.navy, knit: 0.5 }),
    }), 'torso');
    // the hips under the sweater
    add(skinnedBox({ w: T.w - 0.02, d: T.d - 0.02, y0: HIP - 0.12, y1: HIP + 0.02, seg: 2, weights: blend([[pelvis, HIP], [pelvis, HIP + 1]]), paint: () => ({ c: C.pants }) }), 'legs');
    // Sleeve and cuff in one box. The top stays with the chest and the upper arm stretches out of it, so a raised arm shows a shoulder and not an end cap. The elbow blends over a short stretch.
    const armTop = 0.025;
    const handOf = (a) => {
      const sy = v3(a.up).y;
      const ey = sy - ARM.up;
      const wy = ey - ARM.lo;
      add(skinnedBox({
        w: ARM.w, d: ARM.w, x: v3(a.up).x, y0: wy, y1: sy + armTop, seg: 18,
        weights: (y) => {
          if (y > sy - 0.08) {
            const v = sm(sy - 0.08, sy + armTop * 0.4, y);
            return [[idx(a.up), 1 - v], [idx(chest), v], [0, 0], [0, 0]];
          }
          const u = sm(ey - 0.06, ey + 0.06, y);
          return [[idx(a.lo), 1 - u], [idx(a.up), u], [0, 0], [0, 0]];
        },
        paint: (y) => (y < wy + 0.05 ? { c: C.cuff, knit: 0.5 } : { c: C.navy, knit: 0.5 }),
        taper: (y) => 1 - 0.2 * (1 - sm(wy, wy + 0.1, y)), // a sleeve tapers to its cuff
      }), `arm.${a.side > 0 ? 'R' : 'L'}`);
      // A flat palm, four block fingers on their own knuckles, a block thumb on the inner side. -y runs along the forearm, +z is the back of the hand.
      const hand = new THREE.Group();
      hand.add(solid(new Blocks().box(-2 * H, -2.6 * H, -1.5 * H, 2 * H, 0, 0.7 * H, C.skin).geometry(), blockMat()));
      a.fingers = [-1.5, -0.5, 0.5, 1.5].map((c) => {
        const g = new THREE.Group();
        g.position.set(c * H, -2.6 * H, -1.1 * H);
        g.add(solid(new Blocks().box(-0.42 * H, -2.2 * H, -0.35 * H, 0.42 * H, 0, 0.35 * H, C.skin).geometry(), blockMat()));
        hand.add(g);
        return g;
      });
      const inner = -a.side; // hand's +x runs toward his L when it lies flat ahead of him
      hand.add(solid(new Blocks().box(Math.min(inner * 2 * H, inner * 2.8 * H), -2.1 * H, -0.9 * H, Math.max(inner * 2 * H, inner * 2.8 * H), -0.6 * H, 0.1 * H, C.skin).geometry(), blockMat()));
      a.wr.add(hand);
      a.hand = hand;
    };
    handOf(arms.R);
    handOf(arms.L);
    const legGeo = (a) => {
      const sy = v3(a.up).y;
      const ky = sy - LEG.up;
      add(skinnedBox({
        w: LEG.w, d: LEG.w + 0.01, x: v3(a.up).x, y0: ky - LEG.lo, y1: sy + 0.04, seg: 16,
        weights: (y) => {
          const u = sm(ky - 0.08, ky + 0.08, y);
          return [[idx(a.lo), 1 - u], [idx(a.up), u], [0, 0], [0, 0]];
        },
        paint: () => ({ c: C.pants }),
      }), 'legs');
      a.shoe = solid(new Blocks().box(-LEG.w / 2 - 0.005, -FOOT, -0.11, LEG.w / 2 + 0.005, 0, 0.17, C.shoe).geometry(), blockMat(), { cast: true });
      a.wr.add(a.shoe);
    };
    legGeo(arms.legR);
    legGeo(arms.legL);
    // head, neck and knit collar
    const aiden = makeAiden();
    const headG = aiden.head;
    headG.parent.remove(headG);
    headG.position.set(0, 0, 0);
    const holder = new THREE.Group();
    holder.position.set(0, T.h - CHEST_Y + 0.05, 0.01);
    chest.add(holder);
    holder.add(headG);
    const n = new Blocks();
    const W = 6.5;
    const D = 5.5;
    const c0 = T.h - CHEST_Y;
    let k = 0;
    for (let x = -W; x < W; x += 1) {
      const c = C.tones[k++ % 3];
      n.box(x * H, c0 - 0.01, -D * H, (x + 1) * H, c0 + 2.2 * H, (-D + 1.5) * H, c);
      n.box(x * H, c0 - 0.01, (D - 1.5) * H, (x + 1) * H, c0 + 2.2 * H, D * H, c);
    }
    for (let z = -D + 1.5; z < D - 1.5; z += 1) {
      const c = C.tones[k++ % 3];
      n.box(-W * H, c0 - 0.01, z * H, (-W + 1.5) * H, c0 + 2.2 * H, (z + 1) * H, c);
      n.box((W - 1.5) * H, c0 - 0.01, z * H, W * H, c0 + 2.2 * H, (z + 1) * H, c);
    }
    n.box(-(W - 1.5) * H, c0 - 0.01, -(D - 1.5) * H, (W - 1.5) * H, c0 + 0.14, (D - 1.5) * H, C.neck);
    chest.add(solid(n.geometry(), blockMat({ map: ribs() }), { cast: true }));
    // the chair, under the hips, turning with him
    const seat = new Blocks();
    const chairTop = HIP - 0.1;
    seat.box(-14 * H, chairTop - 3 * H, -11 * H, 14 * H, chairTop, 10 * H, C.chair);
    seat.box(-2 * H, 1.2 * H, -2 * H, 2 * H, chairTop - 3 * H, 2 * H, C.chair);
    seat.box(-11 * H, 0, -11 * H, 11 * H, 1.2 * H, 10 * H, C.chair);
    const seatMesh = solid(seat.geometry(), blockMat(), { cast: false });
    root.add(seatMesh);
    root.updateMatrixWorld(true);
    const rest = bones.map((b) => ({ p: b.position.clone(), q: b.quaternion.clone() }));
    const q0 = new THREE.Quaternion();
    const turn = (bone2, from, to) => {
      const q = new THREE.Quaternion().setFromUnitVectors(from.clone().normalize(), to.clone().normalize());
      const nw = q.multiply(wq(bone2));
      bone2.quaternion.copy(wq(bone2.parent).invert().multiply(nw));
      bone2.updateWorldMatrix(false, true);
    };
    const out = {
      root, bones, byName, aiden, head: headG, arms, H, hipY: HIP, seatMesh, legs: seatMesh, planted: { L: null, R: null },
      // The named parts the overlap check reads, first match wins: a mesh (or a skinned bone) under an entry's root takes its name,
      // and anything else of the body is 'body'. Hands and shoes come before the arms and legs that carry them.
      parts: () => [
        { name: 'head', root: headG },
        { name: 'seat', root: seatMesh },
        { name: 'hand_R', root: arms.R.hand },
        { name: 'hand_L', root: arms.L.hand },
        { name: 'foot_R', root: arms.legR.shoe },
        { name: 'foot_L', root: arms.legL.shoe },
        { name: 'leg_R', root: arms.legR.up },
        { name: 'leg_L', root: arms.legL.up },
        { name: 'arm_R', root: arms.R.up },
        { name: 'arm_L', root: arms.L.up },
      ],
      // The bones the joint limits read, per arm: shoulder, elbow, wrist and the hand that hangs from it (-y along the fingers).
      joints: () => Object.fromEntries(['R', 'L'].map((s) => [s, { shoulder: arms[s].up, elbow: arms[s].lo, wrist: arms[s].wr, hand: arms[s].hand }])),
      palmDrop: PALM_DROP,
      resetRest() {
        bones.forEach((b, i) => {
          b.position.copy(rest[i].p);
          b.quaternion.copy(rest[i].q);
        });
      },
      // The clip's spine turn at half strength and its arm directions, then feet flat on the floor with the knees forward, the lean split along the back, and most of the tilt taken back at the neck.
      pose({ clip, t, lean = 0, twist = 0, side = 0, hands = true, level = 0.85 }) {
        out.resetRest();
        root.updateMatrixWorld(true);
        const m = motion().read(clip, t);
        const rq = wq(root);
        const rqi = rq.clone().invert();
        const shares = [['spine1', 0.15], ['spine2', 0.17], ['chest', 0.18]];
        for (const [name, w] of shares) {
          const b = byName[name];
          const q = rq.clone().multiply(q0.clone().slerp(m.chest, w)).multiply(rqi);
          const nw = q.multiply(wq(b));
          b.quaternion.copy(wq(b.parent).invert().multiply(nw));
          b.updateWorldMatrix(false, true);
        }
        // feet: the legs only answer to the hips and the floor
        const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(rq);
        const rt = new THREE.Vector3(1, 0, 0).applyQuaternion(rq);
        const hp = v3(pelvis);
        for (const key of ['legR', 'legL']) {
          const a = arms[key];
          const target = hp.clone().addScaledVector(rt, a.side * FOOT_SIDE).addScaledVector(fw, FOOT_AHEAD);
          target.y = root.position.y + FOOT;
          out.ik(key, target.toArray(), [0, 0.1, 1], null);
          a.wr.quaternion.copy(wq(a.wr.parent).invert().multiply(rq));
          a.wr.updateWorldMatrix(false, true);
        }
        // back: each joint takes a share, so the back curves instead of tilting as one box
        const rx = new THREE.Vector3(1, 0, 0).applyQuaternion(rq);
        const ry = new THREE.Vector3(0, 1, 0).applyQuaternion(rq);
        const rz = new THREE.Vector3(0, 0, 1).applyQuaternion(rq);
        for (const [name, w] of [['spine1', 0.3], ['spine2', 0.35], ['chest', 0.35]]) {
          const b = byName[name];
          const q = new THREE.Quaternion().setFromAxisAngle(rx, lean * w).multiply(new THREE.Quaternion().setFromAxisAngle(ry, twist * w)).multiply(new THREE.Quaternion().setFromAxisAngle(rz, side * w));
          const nw = q.multiply(wq(b));
          b.quaternion.copy(wq(b.parent).invert().multiply(nw));
          b.updateWorldMatrix(false, true);
        }
        const hr = headG.parent;
        const pw = wq(hr.parent);
        if (!hr.userData.q0) hr.userData.q0 = hr.quaternion.clone();
        const cur = pw.clone().multiply(hr.userData.q0).slerp(rq, level);
        hr.quaternion.copy(pw.invert().multiply(cur));
        hr.updateWorldMatrix(false, true);
        // arms from the clip, in this body's reach. The clip's skeleton is slimmer than this body and knows nothing of this desk, so the hands are kept ahead of the sweater, outside it, above the thighs and short of the desk.
        if (hands) {
          for (const s of ['R', 'L']) {
            const A = m[s];
            const target = v3(arms[s].up).add(A.reach.clone().multiplyScalar((ARM.up + ARM.lo) / A.L).applyQuaternion(rq));
            out.liftHand(target, arms[s].side);
            out.ik(s, target.toArray(), [arms[s].side * 0.55, -0.7, -0.35], 'along', -arms[s].side * 0.75);
          }
        }
      },
      // Keep a free hand above what it would pass through. Everything here is about the wrist; the palm hangs PALM_DROP under it.
      liftHand(target, sgn) {
        const soft = (x, lim, w) => (x >= lim + w ? x : lim + w * (1 - Math.tanh((lim + w - x) / w))); // x, held softly above lim
        const loc = root.worldToLocal(target.clone());
        loc.x = sgn * soft(sgn * loc.x, 0.32, 0.03);
        loc.z = soft(loc.z, 0.29, 0.03);
        loc.y = soft(loc.y, THIGH_TOP + CUFF_DROP + 0.012 - root.position.y, 0.03);
        target.copy(root.localToWorld(loc));
        const edge = -0.16; // world z where a hand holds back from the vox-room desk (its front is at -0.3), and the hand runs 10 cm past the wrist
        if (target.z < edge) target.z = edge - 0.04 * Math.tanh((edge - target.z) / 0.04);
        target.y = Math.max(target.y, soft(target.y, window.Toon3D.voxRoom.DESK + 0.07, 0.03)); // near the edge it rests level with the desk, not under it
      },
      // Two-bone IK with a pole in the root's frame. The shoulder keeps what the spine gave it. hand: 'flat' lies level along the forearm's way, 'along' continues the forearm with the back of the hand up, null leaves it.
      ik(side, target, pole = [side === 'R' ? 0.8 : -0.8, -0.6, -0.2], hand = 'flat', roll = 0) {
        const arm = arms[side];
        root.updateMatrixWorld(true);
        const P = v3(arm.up);
        const E = v3(arm.lo);
        const W2 = v3(arm.wr);
        const L1 = P.distanceTo(E);
        const L2 = E.distanceTo(W2);
        const Tg = new THREE.Vector3(...target);
        const toT = Tg.clone().sub(P);
        const d2 = Math.min(toT.length(), (L1 + L2) * 0.999);
        const dir = toT.normalize();
        const a = (L1 * L1 - L2 * L2 + d2 * d2) / (2 * d2);
        const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
        const pw = new THREE.Vector3(...pole).applyQuaternion(wq(root));
        pw.addScaledVector(dir, -pw.dot(dir)).normalize();
        const E2 = P.clone().addScaledVector(dir, a).addScaledVector(pw, h);
        turn(arm.up, E.clone().sub(P), E2.clone().sub(P));
        const W1 = v3(arm.wr);
        turn(arm.lo, W1.clone().sub(E2), P.clone().addScaledVector(dir, d2).sub(E2));
        if (hand) out.handPose(side, hand, roll);
      },
      handPose(side, mode, roll = 0) {
        const arm = arms[side];
        const along = v3(arm.wr).sub(v3(arm.lo));
        if (mode === 'flat') along.y = 0;
        along.normalize();
        const yAxis = along.clone().negate();
        const up = new THREE.Vector3(0, 1, 0);
        up.addScaledVector(yAxis, -up.dot(yAxis));
        if (up.lengthSq() < 1e-5) up.set(0, 0, 1).applyQuaternion(wq(root));
        const zAxis = up.normalize();
        const xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
        const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
        if (roll) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), roll));
        arm.hand.quaternion.copy(wq(arm.hand.parent).invert().multiply(q));
        arm.hand.updateWorldMatrix(false, true);
      },
      // reach: IK for the arm. The target stays where it is whatever the body does, so a planted hand does not slide.
      reach(side, target, opts = {}) {
        out.ik(side, target, opts.pole || [side === 'R' ? 0.85 : -0.85, -0.4, -0.05], opts.hand === undefined ? 'flat' : opts.hand, opts.roll || 0);
      },
      // press is 0 to 1: the hand tips forward from the wrist into the stroke, so a press reads from behind him as well as from the front
      tipHand(side, press) {
        const hand = arms[side].hand;
        hand.rotateX(0.18 * press);
        hand.updateWorldMatrix(false, true);
      },
      fingers(side, f) {
        arms[side].fingers.forEach((g, i) => {
          g.rotation.x = f(i);
        });
      },
      // The yaw and pitch that point his face at a world point, from the pose as it stands. Call it after pose().
      aim(target) {
        holder.updateWorldMatrix(true, false);
        const eye = holder.localToWorld(new THREE.Vector3(0, 9 * H, 8 * H));
        const d = new THREE.Vector3(...target).sub(eye).normalize().applyQuaternion(wq(holder).invert());
        // a neck, not a turret: past the limit he looks as far round as he can, and never flips over
        const LIM = 1.25;
        if (d.z <= 0.05 || Math.abs(d.x) > Math.sin(LIM)) return { yaw: Math.sign(d.x || 1) * LIM, pitch: Math.atan2(-d.y, Math.hypot(d.x, d.z)) * 0.5 };
        // the head turns, then nods in the turned frame (rotation order YXZ in vox.js), so pitch is the elevation from the horizontal
        return { yaw: Math.atan2(d.x, d.z), pitch: Math.atan2(-d.y, Math.hypot(d.x, d.z)) };
      },
      set({ mouth = 0, blink = false, headYaw = 0, headPitch = 0, headRoll = 0, fingers = 0.28, expression = 'smile' } = {}) {
        aiden.set({ mouth, blink, headYaw, headPitch, headRoll, expression });
        out.fingers('L', () => fingers);
        out.fingers('R', () => fingers);
      },
      world: (name) => v3(byName[name]),
    };
    out.set();
    return out;
  }
  return { make, sizes: { T, ARM, LEG, HIP, H, PALM_DROP } };
})();
