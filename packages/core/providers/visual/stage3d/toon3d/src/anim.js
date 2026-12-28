// Timing helpers and two-bone arm IK. Everything here is a pure function of its arguments.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const THREE = window.THREE;

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => {
    const k = clamp(t);
    return k * k * (3 - 2 * k);
  };
  const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
  const easeIn = (t) => clamp(t) ** 3;
  const easeInOut = (t) => {
    const k = clamp(t);
    return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
  };
  const range = (t, a, b) => clamp((t - a) / (b - a));

  // keyframes: [[time, value(number|array)], ...]
  function kf(t, keys, ease = smooth) {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 0; i < keys.length - 1; i++) {
      const [t0, v0] = keys[i];
      const [t1, v1] = keys[i + 1];
      if (t <= t1) {
        const k = ease((t - t0) / (t1 - t0));
        return Array.isArray(v0) ? v0.map((x, j) => lerp(x, v1[j], k)) : lerp(v0, v1, k);
      }
    }
    return keys[keys.length - 1][1];
  }

  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  function cam(fov = 35) {
    // near stays well off zero: a printed face sits a fraction of a millimetre over its sheet and would z-fight
    return new THREE.PerspectiveCamera(fov, 9 / 16, 0.05, 200);
  }
  function place(c, pos, look, roll = 0) {
    c.position.set(...pos);
    c.up.set(Math.sin(roll), Math.cos(roll), 0);
    c.lookAt(...look);
  }
  // subtle handheld drift
  function shake(t, amp = 1, seed = 0) {
    const f = (a, b, c) => Math.sin(t * a + seed) * 0.5 + Math.sin(t * b + seed * 2.3) * 0.3 + Math.sin(t * c + seed * 4.1) * 0.2;
    return [f(1.3, 2.9, 5.1) * 0.006 * amp, f(1.7, 3.3, 4.7) * 0.006 * amp, f(0.9, 2.1, 6.3) * 0.004 * amp];
  }

  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _pq = new THREE.Quaternion();
  const _x = new THREE.Vector3();
  const _y = new THREE.Vector3();
  const _z = new THREE.Vector3();
  // orient group so local -Y points along dir (world), local +Z as close as possible to hint (world).
  // A zero dir has no direction to aim at: the group keeps the orientation it has.
  function aimNegY(group, dir, hint) {
    if (dir.lengthSq() < 1e-12) return;
    _y.copy(dir).normalize().negate();
    _z.copy(hint).addScaledVector(_y, -hint.dot(_y));
    if (_z.lengthSq() < 1e-8) _z.set(0, 0, 1).addScaledVector(_y, -_y.z);
    if (_z.lengthSq() < 1e-8) _z.set(1, 0, 0).addScaledVector(_y, -_y.x);
    _z.normalize();
    _x.crossVectors(_y, _z).normalize();
    _m.makeBasis(_x, _y, _z);
    _q.setFromRotationMatrix(_m);
    group.parent.getWorldQuaternion(_pq);
    group.quaternion.copy(_pq.invert().multiply(_q));
    group.updateMatrixWorld(true);
  }

  // Two-bone arm IK. target is the hand centre (world), pole is where the elbow points, hint is the desired palm normal.
  function ikArm(h, side, target, pole, hint, a = 0.3, b = 0.345) {
    const sh = h.j[`${side}Sh`];
    const el = h.j[`${side}El`];
    const wr = h.j[`${side}Wr`];
    h.root.updateMatrixWorld(true);
    const S = sh.getWorldPosition(new THREE.Vector3());
    const D = target.clone().sub(S);
    // The hand can reach no closer than |a - b| (and never the shoulder itself) and no farther than a + b.
    const d = clamp(D.length(), Math.max(Math.abs(a - b), 1e-3), a + b - 1e-3);
    // A target on the shoulder has no direction. Pick the one that hangs the elbow down the body: the upper arm runs along dir when
    // it is the longer bone and against it when it is the shorter one (cosA below is then +1 or -1).
    const down = h.root.localToWorld(new THREE.Vector3(0, -1, 0)).sub(h.root.getWorldPosition(new THREE.Vector3())).normalize();
    const dir = D.lengthSq() < 1e-12 ? (a < b ? down.negate() : down) : D.normalize();
    const cosA = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    const sinA = Math.sqrt(1 - cosA * cosA);
    const p = pole.clone().sub(S);
    p.addScaledVector(dir, -p.dot(dir)).normalize();
    const E = S.clone().addScaledVector(dir, a * cosA).addScaledVector(p, a * sinA);
    aimNegY(sh, E.clone().sub(S), hint);
    const T = S.clone().addScaledVector(dir, d);
    aimNegY(el, T.clone().sub(E), hint);
    wr.rotation.set(0, 0, 0);
    wr.updateMatrixWorld(true);
  }

  Object.assign(T3, { clamp, lerp, smooth, easeOut, easeIn, easeInOut, range, kf, V, cam, place, shake, aimNegY, ikArm });
})(window.Toon3D);
