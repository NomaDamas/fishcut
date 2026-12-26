#!/usr/bin/env node
// The overlap check: runs a toon3d cuts file's real modules and three.js in Node with no pixels (scene_runner.js, as the continuity
// check does) and tests, frame by frame, whether any two solid things occupy the same space, and whether any IK arm breaks.
//   solids    every visible mesh. A mesh built from voxel Blocks boxes is that list of boxes (the Blocks class is wrapped before the
//             scene is built so each geometry keeps its boxes); any other mesh is its geometry's bounding box. Flat meshes (a plane,
//             a card, the sky), instanced meshes (trees outside) and anything under userData.noCollide are not solid. A skinned mesh
//             is skinned vertex by vertex and boxed per bone. Each box becomes an oriented box in world space.
//   names     a cast actor's meshes are its body, named by actor.parts() ([{ name, root }], first match wins; the rest is 'body'),
//             as '<actor id>:<part>'. Everything else is the set, named by the nearest userData.collider up its parents, or 'set'.
//   moving    the cast every checked frame; a set mesh from the first frame its world matrix or visibility differs from frame 0
//             (a door, a lid, a chair rolled back, a prop that appears), the rest of the set once per cut.
//   pairs     cast part x set, cast part x another actor's part, moving set x the rest of the set. Two parts of one actor never count.
//   contacts  rules.contacts: { a, b, max_m? } name patterns ('*' matches any run) that may touch, either way round; max_m allows
//             the contact only up to that depth (a seated body pressing into a chair, a foot on a floor).
//   joints    every actor that has joints() (IK arms): each checked frame each arm fails when the elbow folds past elbow_max_deg,
//             the hand bends off the forearm past wrist_max_deg, the elbow points forward (the arm bent backward: its offset from
//             the shoulder-wrist line, in the actor's root frame, has a forward share above elbow_forward_max while bent), or the
//             elbow moves more than elbow_jump_m per frame about the shoulder in the actor's root frame (a pop). Limits are
//             rules.joints[<actor id>] over rules.joints['*'].
//   failure   any other pair whose boxes overlap by more than rules.tolerance_m (separating-axis test; the depth is the least overlap).
// It never names a character: names come from the actors and the stage. Input is one JSON file that ./fishcut 3d overlap writes:
// { three, src, scene, fps, w, h, cuts, rules, step }. Prints one JSON object { fails, cuts } to stdout and exits 0.
// Debugging (stderr): OVERLAP_DEBUG=1 lists each actor's named boxes at frame 0; OVERLAP_TRACE=<id>:<side> an arm every frame.
const fs = require('node:fs');
const { page, buildCut } = require('./scene_runner.js');

const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const { fps, w, h, rules } = input;
const step = Math.max(1, input.step || 1);
const TOL = rules.tolerance_m;
const read = (f) => fs.readFileSync(f, 'utf8');
const libs = [read(input.three), ...input.src.map(read)];
const kitScene = read(input.scene);

// keep every Blocks box on the geometry it makes, so a merged mesh is still its boxes
function keepBoxes(sb) {
  const B = sb.Toon3D.vox.Blocks.prototype;
  const box0 = B.box;
  B.box = function (x0, y0, z0, x1, y1, z1) {
    (this.__boxes ||= []).push([Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)]);
    return box0.apply(this, arguments);
  };
  const geo0 = B.geometry;
  B.geometry = function () {
    const g = geo0.apply(this, arguments);
    g.userData.boxes = this.__boxes || [];
    return g;
  };
}

const glob = (pat) => new RegExp('^' + pat.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
const contacts = rules.contacts.map((c) => [glob(c.a), glob(c.b), typeof c.max_m === 'number' ? c.max_m : Infinity]);
// how deep a and b may go into each other (0: no deeper than the tolerance)
const allowed = (a, b) => contacts.reduce((d, [x, y, m]) => ((x.test(a) && y.test(b)) || (x.test(b) && y.test(a)) ? Math.max(d, m) : d), 0);
const limitsOf = (id) => ({ ...(rules.joints['*'] || {}), ...(rules.joints[id] || {}) });

// An oriented box: centre c, unit axes u[3], half sizes e[3], and its world AABB.
function obbOf(THREE, m, b) {
  const lc = new THREE.Vector3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2).applyMatrix4(m);
  const el = m.elements;
  const u = [];
  const e = [];
  const half = [(b[3] - b[0]) / 2, (b[4] - b[1]) / 2, (b[5] - b[2]) / 2];
  for (let i = 0; i < 3; i++) {
    const col = [el[i * 4], el[i * 4 + 1], el[i * 4 + 2]];
    const len = Math.hypot(...col) || 1;
    u.push(col.map((v) => v / len));
    e.push(half[i] * len);
  }
  const c = [lc.x, lc.y, lc.z];
  const ext = [0, 1, 2].map((k) => Math.abs(u[0][k]) * e[0] + Math.abs(u[1][k]) * e[1] + Math.abs(u[2][k]) * e[2]);
  return { c, u, e, lo: c.map((v, k) => v - ext[k]), hi: c.map((v, k) => v + ext[k]) };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// Separating-axis test: the least overlap over the 15 axes, or a negative number when some axis separates them.
function depth(A, B) {
  for (let k = 0; k < 3; k++) if (A.hi[k] < B.lo[k] || B.hi[k] < A.lo[k]) return -1;
  const T = [B.c[0] - A.c[0], B.c[1] - A.c[1], B.c[2] - A.c[2]];
  const axes = [...A.u, ...B.u];
  for (const a of A.u) for (const b of B.u) {
    const x = cross(a, b);
    const l = Math.hypot(...x);
    if (l > 1e-6) axes.push(x.map((v) => v / l));
  }
  let best = Infinity;
  for (const L of axes) {
    const ra = A.e[0] * Math.abs(dot(A.u[0], L)) + A.e[1] * Math.abs(dot(A.u[1], L)) + A.e[2] * Math.abs(dot(A.u[2], L));
    const rb = B.e[0] * Math.abs(dot(B.u[0], L)) + B.e[1] * Math.abs(dot(B.u[1], L)) + B.e[2] * Math.abs(dot(B.u[2], L));
    const o = ra + rb - Math.abs(dot(T, L));
    if (o < 0) return -1;
    if (o < best) best = o;
  }
  return best;
}

const shown = (o) => {
  for (let p = o; p; p = p.parent) if (p.visible === false) return false;
  return true;
};
const under = (o, root) => {
  for (let p = o; p; p = p.parent) if (p === root) return true;
  return false;
};
const skip = (mesh) => {
  if (mesh.isInstancedMesh) return true;
  for (let p = mesh; p; p = p.parent) if (p.userData && p.userData.noCollide) return true;
  return false;
};
// A skinned mesh is in its bind pose until the bones move it: skin every vertex, give it to the bone that weighs most on it, and
// fit one box per bone in that bone's frame.
function skinnedBoxes(THREE, mesh, nameOfBone) {
  const g = mesh.geometry;
  const P = g.attributes.position;
  const SI = g.attributes.skinIndex;
  const SW = g.attributes.skinWeight;
  const bones = mesh.skeleton.bones;
  const per = new Map();
  const v = new THREE.Vector3();
  for (let i = 0; i < P.count; i++) {
    v.fromBufferAttribute(P, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    let best = 0;
    for (let k = 1; k < 4; k++) if (SW.getComponent(i, k) > SW.getComponent(i, best)) best = k;
    const bi = SI.getComponent(i, best);
    if (!per.has(bi)) per.set(bi, []);
    per.get(bi).push(v.clone());
  }
  const out = [];
  for (const [bi, pts] of per) {
    const bone = bones[bi];
    const inv = bone.matrixWorld.clone().invert();
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) {
      const q = p.clone().applyMatrix4(inv);
      const a = [q.x, q.y, q.z];
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], a[k]);
        hi[k] = Math.max(hi[k], a[k]);
      }
    }
    for (let k = 0; k < 3; k++) if (hi[k] - lo[k] < 0.002) {
      lo[k] -= 0.001;
      hi[k] += 0.001;
    }
    out.push({ ...obbOf(THREE, bone.matrixWorld, [...lo, ...hi]), name: nameOfBone(bone) });
  }
  return out;
}
// the boxes of one mesh in world space, each named by name(objectItHangsFrom)
function boxesOf(THREE, mesh, name) {
  const g = mesh.geometry;
  if (!g || !g.attributes || !g.attributes.position) return [];
  if (mesh.isSkinnedMesh && g.attributes.skinIndex) return skinnedBoxes(THREE, mesh, (bone) => name(bone));
  const out = [];
  const add = (b) => {
    if (b[3] - b[0] < 1e-4 || b[4] - b[1] < 1e-4 || b[5] - b[2] < 1e-4) return; // flat: a face, a card, a plane
    out.push({ ...obbOf(THREE, mesh.matrixWorld, b), name: name(mesh) });
  };
  const list = (g.userData && g.userData.boxes) || [];
  for (const b of list) add(b);
  if (!list.length) {
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox;
    add([bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z]);
  }
  return out;
}
const setName = (mesh) => {
  for (let p = mesh; p; p = p.parent) if (p.userData && p.userData.collider) return p.userData.collider;
  return 'set';
};

// A grid of still boxes, 0.5 m cells, so a part is tested only against the set near it.
function grid(boxes) {
  const CELL = 0.5;
  const cells = new Map();
  const each = (b, fn) => {
    for (let i = Math.floor(b.lo[0] / CELL); i <= Math.floor(b.hi[0] / CELL); i++)
      for (let j = Math.floor(b.lo[1] / CELL); j <= Math.floor(b.hi[1] / CELL); j++)
        for (let k = Math.floor(b.lo[2] / CELL); k <= Math.floor(b.hi[2] / CELL); k++) fn(`${i},${j},${k}`);
  };
  for (const b of boxes) each(b, (key) => (cells.get(key) || cells.set(key, []).get(key)).push(b));
  return (b) => {
    const seen = new Set();
    each(b, (key) => {
      for (const x of cells.get(key) || []) seen.add(x);
    });
    return seen;
  };
}

const fails = {};
const summary = [];
for (const cut of input.cuts) {
  const { built, T3, THREE } = buildCut(page(libs, { before: keepBoxes }), kitScene, cut, { fps, w, h });
  built.update(0);
  const actors = T3.cast.live();
  const members = actors.map((a) => {
    if (!a.root) throw new Error(`cut ${cut.id}: cast actor ${a.id} has no root object to measure`);
    const parts = typeof a.parts === 'function' ? a.parts().filter((p) => p && p.root) : [];
    return { id: a.id, a, root: a.root, parts, joints: typeof a.joints === 'function' ? a.joints() : null, last: {} };
  });
  let scene = members.length ? members[0].root : null;
  while (scene && scene.parent) scene = scene.parent;
  if (!scene) {
    summary.push({ cut: cut.id, frames: cut.frames, step, still: 0, tests: 0, set: [], joints: {} });
    continue;
  }
  const memberOf = (o) => members.find((mb) => under(o, mb.root));
  const partName = (mb, o) => {
    for (const p of mb.parts) if (under(o, p.root)) return `${mb.id}:${p.name}`;
    return `${mb.id}:body`;
  };
  // the set: every solid mesh outside the cast, with its world matrix at frame 0
  scene.updateMatrixWorld(true);
  const set = [];
  scene.traverse((o) => {
    if (!o.isMesh || memberOf(o) || skip(o)) return;
    const v0 = shown(o);
    set.push({ mesh: o, m0: o.matrixWorld.clone(), v0, name: setName(o), moving: false, boxes: v0 ? boxesOf(THREE, o, () => setName(o)) : [] });
  });
  for (const s of set) for (const b of s.boxes) b.src = s;
  const near = grid(set.flatMap((s) => s.boxes));
  const setNames = [...new Set(set.filter((s) => s.boxes.length).map((s) => s.name))].sort();
  if (process.env.OVERLAP_DEBUG) {
    for (const mb of members) mb.root.traverse((o) => {
      if (o.isMesh && shown(o)) for (const x of boxesOf(THREE, o, (at) => partName(mb, at))) console.error(cut.id, x.name, x.lo.map((v) => v.toFixed(2)).join(','), x.hi.map((v) => v.toFixed(2)).join(','));
    });
  }
  let tests = 0;
  const jointStats = {};
  const record = (key, base, f, worst, at, extra = {}) => {
    const r = (fails[key] ||= { ...base, frames: 0, first: f, last: f, worst: 0, worst_frame: f, at: null, ...extra });
    r.frames += 1;
    r.last = f;
    if (worst > r.worst) {
      r.worst = worst;
      r.worst_frame = f;
      r.at = at;
      Object.assign(r, extra);
    }
  };
  for (let f = 0; f < cut.frames; f += step) {
    built.update(f / fps);
    for (const mb of members) if (mb.a.report) mb.a.report();
    scene.updateMatrixWorld(true);
    // set meshes that have moved, or appeared, since frame 0 are measured from now on, every frame
    const moving = [];
    for (const s of set) {
      if (!s.moving && (!s.mesh.matrixWorld.equals(s.m0) || shown(s.mesh) !== s.v0)) s.moving = true;
      if (s.moving && shown(s.mesh)) moving.push(...boxesOf(THREE, s.mesh, () => s.name).map((b) => ({ ...b, src: s })));
    }
    const still = (b) => [...near(b)].filter((x) => !x.src.moving && shown(x.src.mesh));
    const mine = [];
    for (const mb of members) mb.root.traverse((o) => {
      if (o.isMesh && !skip(o) && shown(o)) mine.push(...boxesOf(THREE, o, (at) => partName(mb, at)).map((x) => ({ ...x, who: mb.id })));
    });
    const hitPairs = new Set();
    const test = (A, B) => {
      if (A.who && A.who === B.who) return;
      if (A.src && A.src === B.src) return;
      const lim = Math.max(TOL, allowed(A.name, B.name));
      if (lim === Infinity) return;
      tests += 1;
      const d = depth(A, B);
      if (d <= lim) return;
      const [a, b] = [A.name, B.name].sort();
      const at = [0, 1, 2].map((k) => +(((A.c[k] + B.c[k]) / 2).toFixed(3)));
      const key = `${cut.id}|${a}|${b}`;
      if (hitPairs.has(key)) {
        if (d > fails[key].worst) Object.assign(fails[key], { worst: d, worst_frame: f, at });
        return;
      }
      hitPairs.add(key);
      record(key, { cut: cut.id, a, b }, f, d, at);
    };
    for (const A of mine) {
      for (const B of still(A)) test(A, B);
      for (const B of moving) test(A, B);
      for (const B of mine) if (B.who !== A.who && A.name < B.name) test(A, B);
    }
    for (let i = 0; i < moving.length; i++) {
      const A = moving[i];
      for (const B of still(A)) test(A, B);
      for (let j = i + 1; j < moving.length; j++) test(A, moving[j]);
    }
    // arms
    for (const mb of members) {
      if (!mb.joints) continue;
      const J = limitsOf(mb.id);
      const inv = mb.root.getWorldQuaternion(new THREE.Quaternion()).invert();
      for (const [side, arm] of Object.entries(mb.joints)) {
        const P = arm.shoulder.getWorldPosition(new THREE.Vector3());
        const E = arm.elbow.getWorldPosition(new THREE.Vector3());
        const W = arm.wrist.getWorldPosition(new THREE.Vector3());
        const u = P.clone().sub(E).normalize();
        const v = W.clone().sub(E).normalize();
        const flex = 180 - (Math.acos(Math.max(-1, Math.min(1, u.dot(v)))) * 180) / Math.PI;
        const line = W.clone().sub(P).normalize();
        const off = E.clone().sub(P);
        off.addScaledVector(line, -off.dot(line));
        const fwd = off.length() > 1e-4 ? off.normalize().applyQuaternion(inv).z : 0;
        const handDir = new THREE.Vector3(0, -1, 0).applyQuaternion(arm.hand.getWorldQuaternion(new THREE.Quaternion()));
        const wrist = (Math.acos(Math.max(-1, Math.min(1, handDir.dot(v)))) * 180) / Math.PI;
        const key = `${mb.id}:${side}`;
        const st = (jointStats[key] ||= { flex_max: 0, wrist_max: 0, fwd_max: -1, jump_max: 0, frames: 0 });
        st.frames += 1;
        const rel = E.clone().sub(P).applyQuaternion(inv);
        const prev = mb.last[side];
        const jump = prev ? prev.distanceTo(rel) : 0;
        mb.last[side] = rel;
        if (process.env.OVERLAP_TRACE === key) console.error(cut.id, f, key, 'elbow', rel.toArray().map((x) => x.toFixed(3)).join(','), 'wrist', W.toArray().map((x) => x.toFixed(3)).join(','));
        st.flex_max = Math.max(st.flex_max, flex);
        st.wrist_max = Math.max(st.wrist_max, wrist);
        if (flex > 20) st.fwd_max = Math.max(st.fwd_max, fwd);
        st.jump_max = Math.max(st.jump_max, jump);
        const at = [P, E, W].map((x) => x.toArray().map((k) => +k.toFixed(3)));
        const flag = (what, val, lim) => record(`${cut.id}|${key}|${what}`, { cut: cut.id, a: key, b: what, joint: true }, f, val, at, { limit: lim });
        if (J.elbow_max_deg !== undefined && flex > J.elbow_max_deg) flag('elbow_fold_deg', flex, J.elbow_max_deg);
        if (J.wrist_max_deg !== undefined && wrist > J.wrist_max_deg) flag('wrist_bend_deg', wrist, J.wrist_max_deg);
        if (J.elbow_forward_max !== undefined && flex > 20 && fwd > J.elbow_forward_max) flag('elbow_forward', fwd, J.elbow_forward_max);
        if (J.elbow_jump_m !== undefined && jump > J.elbow_jump_m * step) flag('elbow_jump_m', jump, +(J.elbow_jump_m * step).toFixed(4));
      }
    }
  }
  for (const s of Object.values(jointStats)) for (const k of ['flex_max', 'wrist_max', 'fwd_max', 'jump_max']) s[k] = +s[k].toFixed(3);
  summary.push({ cut: cut.id, frames: cut.frames, step, still: set.length, tests, set: setNames, joints: jointStats });
}
const list = Object.values(fails).map((r) => ({ ...r, worst: +r.worst.toFixed(4) }));
list.sort((x, y) => (x.cut < y.cut ? -1 : x.cut > y.cut ? 1 : y.worst - x.worst));
process.stdout.write(`${JSON.stringify({ fails: list, cuts: summary })}\n`);
