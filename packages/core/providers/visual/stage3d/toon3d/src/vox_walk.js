// Standing, walking and reaching for the voxel cast: what lets the kit's seated Aiden get up, walk a path, open a door and shut a
// laptop. Read as Toon3D.voxWalk. Every pose is a function of the cut time alone.
//   walker(kit, actor, p)  wraps a spawned cast member (Toon3D.cast.spawn) so the perform motion still places him, aims his head
//                          and moves his mouth, and the scene checks still read him; p are the aiden prop's params (its module.json):
//                          pad and swipes (the trackpad), lid_at, hands_back_at, push_at and push_m, turn_at and turn_to, look_at,
//                          rise_at, path [{t, x, z, back}], stand, door_open_at, door_close_at, door_open_s, knob_side, knob_hand.
//                          The stage's moving pieces come from kit.set (the vox-room's lid and door). Times are cut seconds, -99
//                          is none, and a negative time happened before the cut began (the cut continues it).
//   active(p)              whether any of those params asks for something; with none the prop is the kit's seated Aiden, untouched
//   reach                  where a hand goes: lidTop (the lid's top edge, wherever the lid is), deskEdge (the desk's front edge in
//                          front of a seat), and weight(t, at, {lead, reach, hold, release}) (0..1: on its way, holding, letting go)
// The walk is Quaternius UAL Walk_Loop (CC0), sampled as joint positions in packages/core/providers/visual/stage3d/third_party/quaternius-ual/walk.js,
// loaded before this file as window.WALK_MOTION. Feet, hips and hands follow it, advanced by the distance covered, so feet do not slide.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  if (!window.WALK_MOTION) throw new Error('vox_walk.js needs walk.js (window.WALK_MOTION) loaded before it');
  const WALK = window.WALK_MOTION;
  const LIFT = 0.38; // seated hips 0.5 -> standing 0.88; legs are 0.84 long
  const RISE_STEP = 0.3; // m he moves forward while he gets up
  const CHAIR_ROLL = 0.28; // m the chair rolls back behind him as he gets up (his legs push it), so his first step clears it
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const ease = (u) => {
    const k = clamp01(u);
    return k * k * (3 - 2 * k);
  };
  // a time param is set when it is above -50 (the default -99 is none); it may be negative: it happened before this cut began
  const on = (x) => typeof x === 'number' && x > -50;
  const J = Object.fromEntries(WALK.joints.map((n, i) => [n, i]));
  const PMEAN = WALK.pos.reduce((a, f) => a + f[J.pelvis][1], 0) / WALK.pos.length;
  // metres of ground per loop: how far a planted foot travels back relative to the pelvis, twice (two steps)
  const STRIDE = (() => {
    const zs = WALK.pos.map((f) => f[J.foot_l][2] - f[J.pelvis][2]);
    return 2 * (Math.max(...zs) - Math.min(...zs));
  })();
  const ARM = (() => {
    const d = WALK.pos.map((f) => Math.hypot(...[0, 1, 2].map((k) => f[J.hand_l][k] - f[J.upperarm_l][k])));
    return d.reduce((a, x) => a + x, 0) / d.length;
  })();
  // the clip at a phase in loops: linear between samples, wrapping
  function pose(phase) {
    const u = ((phase % 1) + 1) % 1;
    const x = u * WALK.frames;
    const i = Math.floor(x) % WALK.frames;
    const j = (i + 1) % WALK.frames;
    const k = x - Math.floor(x);
    return WALK.pos[i].map((p, n) => p.map((v, c) => v + (WALK.pos[j][n][c] - v) * k));
  }
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  // a two-finger stroke on the trackpad, 0 to 1 over 0.32 s: away from him, then back lifted
  function stroke(u) {
    if (u <= 0 || u >= 1) return { dz: 0, dy: 0 };
    if (u < 0.65) return { dz: ease(u / 0.65), dy: 0 };
    const v = (u - 0.65) / 0.35;
    return { dz: 1 - ease(v), dy: Math.sin(Math.PI * v) };
  }


  const REACH = {
    // the wrist just past the lid's top edge, the hand on its back (up once shut), on the right of the man at the laptop
    lidTop(group, THREE) {
      group.updateMatrixWorld(true);
      return new THREE.Vector3(-0.12, 0.41, -0.06).applyMatrix4(group.matrixWorld);
    },
    // the desk's front edge (z -0.34 in the room) in front of a seat at base turned yaw0, one hand's width to the side
    deskEdge(base, yaw0, side, THREE) {
      const sx = side === 'R' ? 0.17 : -0.17;
      return new THREE.Vector3(base[0] + Math.cos(yaw0) * sx, 0.85 + base[1], -0.34);
    },
    // a hand on its way (lead s before at, over reach s), holding (to at + hold), then letting go (over release s)
    weight(t, at, { lead = 0.65, reach = 0.6, hold = 0.1, release = 0.5 } = {}) {
      return Math.min(ease((t - (at - lead)) / reach), 1 - ease((t - (at + hold)) / release));
    },
  };
  const TIMED = ['lid_at', 'hands_back_at', 'push_at', 'turn_at', 'look_at', 'rise_at', 'door_open_at', 'door_close_at'];
  const active = (p) => !!p && (p.stand || p.pad || (Array.isArray(p.swipes) && p.swipes.length > 0) || (Array.isArray(p.path) && p.path.length > 0) || TIMED.some((k) => on(p[k])));
  function walker(kit, a, p) {
    const { T3, THREE, scene } = kit;
    const set = kit.set || {};
    const lid = set.lid || null;
    const door = set.door || null;
    const b = a.body;
    if ((p.pad || (Array.isArray(p.swipes) && p.swipes.length)) && !T3.cast.anchor('trackpad')) throw new Error('aiden: pad and swipes need a stage with a trackpad (vox-room trackpad: true)');
    if ((on(p.door_open_at) || on(p.door_close_at)) && !door) throw new Error('aiden: door_open_at and door_close_at need a stage with a door (vox-room door: closed or open)');
    if (on(p.lid_at) && !lid) throw new Error('aiden: lid_at needs a stage whose laptop has a lid');
    // The kit's hair stops above the nape: seen from behind while he looks down (walking out, reaching for the knob) the lower back
    // and the underside of the head read as a bare face. Fill the back down to the jaw line, the nape under the skull's back edge, and
    // the sides down to the ears, on the kit's own H grid (head 0.4 m = 16 H; front +z) and in its hair tones.
    {
      const V = T3.vox;
      const H = b.H || 0.4 / 16;
      const TONES = ['#150D0A', '#190F0B', '#120B08'];
      const hb = new V.Blocks();
      const tone = (i) => TONES[((i % 3) + 3) % 3];
      for (let i = -9; i < 9; i++) {
        hb.box(i * H, 0, -9.2 * H, (i + 1) * H, 3.2 * H, -8 * H, tone(i)); // the back, down to the jaw line
        if (i >= -8 && i < 8) hb.box(i * H, 0, -8 * H, (i + 1) * H, 2 * H, -6 * H, tone(i + 1)); // the nape, behind the jaw step
      }
      for (const x0 of [8, -9]) {
        hb.box(x0 * H, 10 * H, -4 * H, (x0 + 1) * H, 11.2 * H, 1 * H, tone(x0)); // sides down to the top of the ear
        hb.box(x0 * H, 2 * H, -9 * H, (x0 + 1) * H, 4.2 * H, -5 * H, tone(x0 + 1)); // behind the ear, down to the jaw line
      }
      b.head.add(V.solid(hb.geometry(), V.blockMat()));
    }
    let base = [0, 0, 0];
    let yaw0 = 0;
    let chair = null;
    let chairSet = false;
    const path = Array.isArray(p.path) ? p.path.map((r) => ({ t: +r.t, x: +r.x, z: +r.z, back: +r.back > 0 })) : [];
    const swipes = Array.isArray(p.swipes) ? p.swipes.map((r) => +r.t) : [];
    const PUSH_S = 0.45;
    const TURN_S = 1.6; // slow: a man who just gave up
    const LOOK_S = 1.0; // the head turns to the door first, slowly
    const RISE_S = 0.5;
    const standAt = (t) => (p.stand ? 1 : on(p.rise_at) ? ease((t - p.rise_at) / RISE_S) : 0);
    const pushAt = (t) => (on(p.push_at) ? ease((t - p.push_at) / PUSH_S) : 0);
    const turnAt = (t) => (on(p.turn_at) ? ease((t - p.turn_at) / TURN_S) : 0);
    // yaw before the walk: the seat's, swivelled to turn_to
    const seatedYaw = (t) => yaw0 + wrap((on(p.turn_at) ? +p.turn_to : yaw0) - yaw0) * turnAt(t);
    // root x, z before the walk: the seat, rolled back, then the step forward as he rises
    function before(t) {
      const back = [-Math.sin(yaw0), -Math.cos(yaw0)];
      const m = (+p.push_m || 0) * pushAt(t);
      const y = on(p.turn_at) ? +p.turn_to : yaw0;
      const s = on(p.rise_at) ? RISE_STEP * standAt(t) : 0;
      return { x: base[0] + back[0] * m + Math.sin(y) * s, z: base[2] + back[1] * m + Math.cos(y) * s };
    }
    // root x, z, distance walked so far, heading of the current leg and whether he is moving, at cut time t
    function along(t) {
      if (!path.length || t < path[0].t) return { ...before(t), dist: 0, moving: 0 };
      let dist = 0;
      let x = path[0].x;
      let z = path[0].z;
      let moving = 0;
      for (let i = 0; i + 1 < path.length; i++) {
        const A = path[i];
        const B = path[i + 1];
        const len = Math.hypot(B.x - A.x, B.z - A.z);
        if (t <= A.t) break;
        const u = clamp01((t - A.t) / Math.max(1e-6, B.t - A.t));
        x = A.x + (B.x - A.x) * u;
        z = A.z + (B.z - A.z) * u;
        dist += (B.back ? -1 : 1) * len * u; // a step back plays the walk backwards
        if (u < 1 && len > 1e-4) moving = 1;
        if (u < 1) break;
      }
      return { x, z, dist, moving };
    }
    // how much he is walking (0 standing, 1 mid-stride): eases in and out over 0.2 s around each moving leg
    function walking(t) {
      let w = 0;
      for (let i = 0; i + 1 < path.length; i++) {
        const A = path[i];
        const B = path[i + 1];
        if (Math.hypot(B.x - A.x, B.z - A.z) < 1e-4) continue;
        w = Math.max(w, Math.min(ease((t - A.t) / 0.2), ease((B.t - t) / 0.2)));
      }
      return w;
    }
    // which way he faces: the seat's yaw, the swivel, then the way of each leg, turning over 0.35 s from 0.3 s before it
    function facing(t) {
      let h = seatedYaw(t);
      for (let i = 0; i + 1 < path.length; i++) {
        const A = path[i];
        const B = path[i + 1];
        if (Math.hypot(B.x - A.x, B.z - A.z) < 1e-4) continue;
        const to = Math.atan2(B.x - A.x, B.z - A.z) + (B.back ? Math.PI : 0); // stepping back he keeps facing the other way
        h = h + wrap(to - h) * ease((t - A.t + 0.3) / 0.35);
      }
      return h;
    }
    let lift = 0;
    const stand = a.stand.bind(a);
    a.stand = (pos, yaw = 0) => {
      base = pos;
      yaw0 = yaw;
      stand(pos, yaw);
      if (p.stand) b.seatMesh.visible = false;
      if (on(p.rise_at)) {
        chair = b.seatMesh.clone();
        chair.visible = false;
        chair.userData.collider = 'chair';
        scene.add(chair);
        if (path.length) {
          const e = before(p.rise_at + RISE_S);
          const d = Math.hypot(e.x - path[0].x, e.z - path[0].z);
          if (d > 0.02) throw new Error(`aiden: the path starts ${d.toFixed(3)} m from where the rise leaves him (${e.x.toFixed(3)}, ${e.z.toFixed(3)})`);
        }
      }
    };
    // the chair as it was the moment he got up (rolled back and swivelled with him); it then rolls on back as he stands
    const chair0 = new THREE.Vector3();
    function placeChair() {
      const r = before(p.rise_at);
      b.root.position.set(r.x, base[1], r.z);
      b.root.rotation.set(0, seatedYaw(p.rise_at), 0);
      b.root.updateMatrixWorld(true);
      b.seatMesh.matrixWorld.decompose(chair.position, chair.quaternion, chair.scale);
      chair0.copy(chair.position);
      chairSet = true;
    }
    const doorAt = (t) => {
      let k = 0;
      if (on(p.door_open_at)) k = ease((t - p.door_open_at) / (+p.door_open_s || 0.45));
      if (on(p.door_close_at)) k = Math.min(k, 1 - ease((t - p.door_close_at) / 0.45));
      return k;
    };
    const lidAt = (t) => (on(p.lid_at) ? ease((t - p.lid_at) / 0.45) : 0);
    const V3 = (v) => new THREE.Vector3(...v);
    const frame = a.frame.bind(a);
    a.frame = (f, s) => {
      const t = s.t;
      if (chair && !chairSet) placeChair();
      const k = standAt(t);
      const wk = walking(t);
      const at = along(t);
      const W = pose(at.dist / STRIDE);
      const bob = wk * (W[J.pelvis][1] - PMEAN);
      lift = LIFT * k + bob;
      if (door && (on(p.door_open_at) || on(p.door_close_at))) door.set(doorAt(t));
      if (lid && on(p.lid_at)) lid.set(lidAt(t)); // set here first, so the hand is on it
      b.root.position.set(at.x, base[1] + lift, at.z);
      b.root.rotation.y = facing(t);
      if (chair) {
        chair.visible = k > 0;
        b.seatMesh.visible = k === 0;
        const y = seatedYaw(p.rise_at);
        chair.position.copy(chair0).add(V3([-Math.sin(y), 0, -Math.cos(y)]).multiplyScalar(CHAIR_ROLL * k));
      }
      // on his way he looks at the door at eye height (not down at the knob: a bowed head shows the underside of the jaw from behind);
      // once the door is open he looks out into the hall (ledger: doorway, hall)
      const doorA = T3.cast.anchor('doorway');
      // from the hall at night the door opens on the dark room: his eyes go to the laptop's glow instead
      const hallA = T3.cast.anchor(p.knob_side === 'hall' ? 'laptop_screen' : 'hall');
      // the eyes go from the door to the hall over 0.4 s as it opens (a snap would jerk his head and shoulders)
      const outK = on(p.door_open_at) ? (p.knob_side === 'hall' ? ease((t - p.door_open_at) / 0.3) : ease((t - (p.door_open_at + 0.1)) / 0.4)) : 0;
      const look = doorA && hallA ? doorA.pos.map((v, i) => v + (hallA.pos[i] - v) * outK) : null;
      // with a swivel to come he looks up at the door as he takes his hands off the laptop (0.5 s), then turns to it
      const lookFrom = on(p.look_at) ? p.look_at : p.hands_back_at;
      const lookUp = on(p.turn_at) && on(lookFrom) ? ease((t - lookFrom) / LOOK_S) : path.length && (k > 0 || t >= path[0].t - 0.3) ? 1 : 0;
      const target = look && lookUp > 0 && s.target ? s.target.map((v, i) => v + (look[i] - v) * lookUp) : lookUp > 0 && look ? look : s.target;
      const hb = on(p.hands_back_at) ? ease((t - p.hands_back_at) / 0.4) : 0;
      const lb = on(p.lid_at) && t >= p.lid_at - 0.35; // the left hand is off the keys
      const free = k > 0 || hb > 0 || lb || swipes.length || p.pad || (on(p.lid_at) && t >= p.lid_at - 0.4);
      // cheat 0 (a shot from right in front of him): he looks where he looks, not toward the lens
      frame(f, { ...s, target, hands: free ? 'free' : s.hands, ...(s.cheat === 0 ? { lens: null } : {}) });
      b.root.updateMatrixWorld(true);
      const q = b.root.getWorldQuaternion(new THREE.Quaternion());
      const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      const rt = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      const local = (v) => b.root.localToWorld(V3(v));
      // seated hands: the keys (or the trackpad), the lid, the lap
      const anchor = (n) => {
        const x = T3.cast.anchor(n);
        return x ? V3(x.pos) : null;
      };
      const lap = (side) => local([side === 'R' ? 0.13 : -0.13, 0.66, 0.24]).setY(0.66 + base[1]);
      // on the desk's front edge (z -0.3 in the room), in front of where he sat: planted there while the chair rolls back
      const edge = (side) => REACH.deskEdge(base, yaw0, side, THREE);
      // once he has pushed off the edge, and before the swivel speeds up (a hand left on the desk would twist the arm round)
      const lapFrom = on(p.turn_at) ? Math.min(p.push_at + 0.2, p.turn_at - 0.05) : p.push_at + 0.2;
      const toLap = on(p.push_at) ? ease((t - lapFrom) / 0.7) : 0;
      let swipe = { dz: 0, dy: 0 };
      for (const s0 of swipes) {
        const u = (t - s0) / 0.32;
        if (u > 0 && u < 1) swipe = stroke(u);
      }
      const rest = {
        L: anchor('hand_l'),
        R: p.pad || swipes.length ? anchor('trackpad').addScaledVector(fw, 0.07 * swipe.dz).add(V3([0, 0.012 * swipe.dy, 0])) : anchor('hand_r'),
      };
      // the lid's top edge as the lid stands at kk, then the lid back where it is now
      const lidTop = (kk) => {
        if (!lid) return rest.R;
        const keep = lid.k;
        lid.set(kk);
        const top = REACH.lidTop(lid.group, THREE);
        lid.set(on(p.lid_at) ? lidAt(t) : keep);
        return top;
      };
      const seatedHand = {};
      const backW = { L: 0, R: 0 };
      for (const side of ['L', 'R']) {
        let h = rest[side] ? rest[side].clone() : null;
        if (side === 'R' && on(p.lid_at) && t >= p.lid_at - 0.4) {
          h = t < p.lid_at ? h.lerp(lidTop(0), ease((t - (p.lid_at - 0.4)) / 0.4)) : lidTop(lidAt(t));
        }
        // the left hand leaves the keys before the lid comes down on them; the right one once it has shut the lid
        const back = side === 'L' && on(p.lid_at) ? Math.max(hb, ease((t - (p.lid_at - 0.35)) / 0.4)) : hb;
        backW[side] = side === 'R' && on(p.lid_at) ? Math.max(back, ease((t - (p.lid_at - 0.4)) / 0.3)) : back;
        if (back > 0 && h) h.lerp(edge(side), back);
        // off the edge toward him first, then down into his lap (straight down-and-back would drag the forearm over the edge)
        if (toLap > 0 && h && back > 0) {
          const L0 = lap(side);
          const a1 = ease(toLap / 0.6);
          const a2 = ease((toLap - 0.3) / 0.7);
          h.set(h.x + (L0.x - h.x) * a1, h.y + (L0.y - h.y) * a2, h.z + (L0.z - h.z) * a1);
        }
        seatedHand[side] = h;
      }
      // the legs: by IK from the walk clip once he is up; with a chair to leave behind, by IK from the start of the cut, so the
      // seated feet already sit clear of the chair's base and calves clear of its seat when it stays behind
      const toWorld = (v) => rt.clone().multiplyScalar(v[0]).addScaledVector(fw, v[2]).setY(v[1]);
      if (k > 0 || chair) {
        const P = W[J.pelvis];
        for (const [key] of [['legR'], ['legL']]) {
          const hip = b.arms[key].up.getWorldPosition(new THREE.Vector3());
          const sideOf = b.root.worldToLocal(hip.clone()).x >= 0 ? 'l' : 'r'; // the clip's left leg is at +x, like this one
          const seated = hip.clone().addScaledVector(fw, 0.36); // the feet just clear of the chair's base, so it can stay behind
          seated.y = b.root.position.y + 0.09;
          const standing = hip.clone().addScaledVector(fw, 0.04);
          standing.y = 0.09;
          const F = W[J['foot_' + sideOf]];
          const Th = W[J['thigh_' + sideOf]];
          const walk = toWorld([F[0] - Th[0], F[1] - 0.012, F[2] - P[2]]);
          const walkAt = new THREE.Vector3(hip.x, 0, hip.z).add(new THREE.Vector3(walk.x, 0, walk.z)).setY(Math.max(0.085, walk.y));
          b.ik(key, seated.lerp(standing, k).lerp(walkAt, wk).toArray(), [0, 0.1, 1], null);
        }
      }
      // the arms: seated targets, then (standing) at his sides or swinging with the walk; the knob takes the nearer hand for a moment
      // pushing, he lets go after 0.1 s (over 0.5 s); pulling (from the hall) he rides the knob 0.2 s, then lets go over 0.6 s while the door is
      // still slow (later the knob moves fast and the hand would jerk off it)
      const pulls = p.knob_side === 'hall';
      const hold = pulls ? 0.2 : 0.1;
      const knobW = on(p.door_open_at) ? REACH.weight(t, p.door_open_at, { lead: 0.65, reach: 0.6, hold, release: pulls ? 0.6 : 0.5 }) : 0;
      let knobSide = null;
      let kn = null;
      if (knobW > 0 && door) {
        // pushing, the hand stays where it let go while the door swings away; pulling, the door swings toward him, so the hand
        // rides the knob until it is off it (else the leaf would run into the arm)
        const pull = p.knob_side === 'hall';
        door.set(doorAt(pull ? t : Math.min(t, p.door_open_at + hold)));
        kn = V3(door.knob(pull ? 'hall' : 'room'));
        door.set(doorAt(t));
        // the hand on the knob's side of him when he reaches it, kept for the whole grab (the knob swings across in front of him)
        const k0 = T3.cast.anchor(p.knob_side === 'hall' ? 'door_knob_hall' : 'door_knob');
        const r0 = along(p.door_open_at);
        const y0 = facing(p.door_open_at);
        const across = k0 ? (k0.pos[0] - r0.x) * Math.cos(y0) - (k0.pos[2] - r0.z) * Math.sin(y0) : 1;
        knobSide = p.knob_hand === 'R' || p.knob_hand === 'L' ? p.knob_hand : across >= 0 ? 'R' : 'L';
      }
      for (const side of ['R', 'L']) {
        let h = seatedHand[side];
        if (k > 0) {
          const sh = b.arms[side].up.getWorldPosition(new THREE.Vector3());
          const sideOf = b.root.worldToLocal(sh.clone()).x >= 0 ? 'l' : 'r';
          const sgn = sideOf === 'l' ? 1 : -1;
          const still = sh.clone().addScaledVector(rt, sgn * 0.03).addScaledVector(fw, 0.06);
          still.y -= 0.52;
          const Hd = W[J['hand_' + sideOf]];
          const S = W[J['upperarm_' + sideOf]];
          const sc = 0.52 / ARM;
          const swing = sh.clone().add(toWorldArm(rt, fw, [(Hd[0] - S[0]) * sc, 0, (Hd[2] - S[2]) * sc])).setY(sh.y + (Hd[1] - S[1]) * sc);
          const up = still.lerp(swing, wk);
          h = h ? h.clone().lerp(up, k) : up;
        }
        if (side === knobSide) h = (h || kn.clone()).clone().lerp(kn, knobW);
        // on the knob the elbow hangs down (not out to the side, where the door's jamb is), turning there as the hand goes to it
        const sg = side === 'R' ? 1 : -1;
        const kw = side === knobSide ? knobW : 0;
        // seated with the hands near him the arm bends: on the desk's edge the elbows go out to the sides (down they would go into
        // the desk), in his lap down and back; standing, the arms hang close (elbows down, a little back), so they stay inside a doorway
        const near = backW[side] * (1 - k);
        const base0 = k > 0 ? [sg * 0.35, -0.9, -0.25] : [sg * 0.85, -0.4, -0.05];
        const bent = [sg * (0.95 - 0.35 * toLap), 0.15 - 0.5 * toLap, -0.35 - 0.4 * toLap];
        const p0 = base0.map((v, i) => v + (bent[i] - v) * near);
        const pole = [p0[0] + (sg * 0.25 - p0[0]) * kw, p0[1] + (-1 - p0[1]) * kw, p0[2] + (-0.15 - p0[2]) * kw];
        if (h) b.reach(side, h.toArray(), { pole, ...(k > 0 && kw === 0 ? { hand: null } : {}) });
      }
    };
    const report = a.report.bind(a);
    a.report = () => {
      const r = report();
      r.pos = [r.pos[0], r.pos[1] - lift, r.pos[2]];
      return r;
    };
    return a;
  }
  function toWorldArm(rt, fw, v) {
    return rt.clone().multiplyScalar(v[0]).addScaledVector(fw, v[2]).setY(v[1]);
  }

  T3.voxWalk = { walker, active, reach: REACH, WALK, LIFT, STRIDE };
})(window.Toon3D);
