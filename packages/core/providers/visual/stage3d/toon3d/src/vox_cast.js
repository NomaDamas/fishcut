// Toon3D.cast: the voxel cast as data. A cut names who is in it, from no one to everyone, and each member is built by a maker that
// returns an actor with one interface, so the kit's perform motion and the continuity check never name a character:
//   actor.stand(pos, yaw)   put the root on a place (a seat anchor carries its own yaw)
//   actor.frame(f, s)       one frame; s = { t, target, lens, cheat, level, hop, power, expr, blink, hands, speaks }
//   actor.report()          what the scene check reads: pos, forward, eye, power, lit, level, speaking, expr, samples
//   actor.lookPoint()       where another character looks when it looks at this one
//   actor.parts()           the overlap check's named parts: [{ name, root }], first match wins; the rest of the actor is 'body'
//   actor.joints()          optional: the IK arms the joint limits read, { side: { shoulder, elbow, wrist, hand } }
// A fourth character is one T3.cast.member(name, { turn, make }) call. turn is 'head' (a neck: the head aims) or 'body' (the whole
// block turns, cheated toward the lens as on a stage); the continuity ledger gives each its tolerance.
// Voice: levels() turns a voice envelope ([t, level] points, see toon3d/voice_envelope.py) or talk windows ([start, end] seconds)
// into one level per frame, and hops() turns that level into the talking hop: crouch, ballistic arc, landing squash, all per frame.
// Power: powerAt() holds a value, and between two values flickers down (dying) or eases up (waking) over the event's frames.
window.Toon3D = window.Toon3D || {};
(function (T3) {
  const THREE = window.THREE;
  const { vox, voxBody, voxRoom } = T3;
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const v3 = (o) => o.getWorldPosition(new THREE.Vector3());
  const SPEAKING = 0.02; // a level above this is speech, for the hop, the mouth and the check alike

  const members = {};
  let live = [];
  let anchors = {};

  // ---------- voice ----------
  function levels({ envelope = [], talk = [], frames, fps, seed = 1, late = 0 }) {
    const out = new Float32Array(frames);
    if (envelope.length) {
      const pts = [...envelope].sort((a, b) => a[0] - b[0]);
      for (let f = 0; f < frames; f++) {
        const t = (f - late) / fps;
        let v = 0;
        if (t >= pts[0][0] && t <= pts[pts.length - 1][0]) {
          let i = 1;
          while (i < pts.length - 1 && pts[i][0] < t) i += 1;
          const [t0, a] = pts[i - 1];
          const [t1, b] = pts[i];
          v = t1 > t0 ? a + ((b - a) * (t - t0)) / (t1 - t0) : b;
        }
        out[f] = clamp01(v);
      }
      return out;
    }
    // Talk windows: syllables at 4 to 6 a second, a seeded rate and phase per window, attack and tail like a spoken phrase.
    const r = vox.seeded(seed * 7919 + 17);
    const wins = talk.map(([a, b]) => ({ a, b, rate: 4 + r() * 2, phase: r() * 6.28, peak: 0.7 + 0.3 * r() }));
    for (let f = 0; f < frames; f++) {
      const t = (f - late) / fps;
      for (const w of wins) {
        if (t < w.a || t > w.b) continue;
        const u = (t - w.a) / Math.max(1e-6, w.b - w.a);
        const env = Math.min(1, u / 0.12) * (u > 0.8 ? Math.max(0.3, 1 - ((u - 0.8) / 0.2) * 0.7) : 1);
        const syl = 0.5 + 0.5 * Math.sin(t * w.rate * 2 * Math.PI + w.phase);
        out[f] = Math.max(out[f], w.peak * env * (0.25 + 0.75 * syl * syl));
      }
    }
    return out;
  }

  // The hop as a physical event. The body jumps within 1 or 2 frames of a syllable's onset and drops back over 3 to 5: an attack-now,
  // release-fast follower on the level plus a kick on the rise. Each follower peak becomes a jump whose height and flight time follow
  // one gravity; peaks too close or too weak stay on the ground as a knee bounce. Fractions of the body height, one number per frame.
  const HOP = { lead: 1, release: 0.55, kickRelease: 0.45, max: 0.05, flight: 5, leaveAt: 0.3, minGap: 6, crouch: [0.55, 1], landing: [0.7, 1, 0.55, 0.08, -0.22, -0.13, -0.03], squash: 0.07, stretch: 0.04, knee: 0.22 };
  function hops(level, seed = 1) {
    const n = level.length;
    const pad = n + 24;
    const y = new Float32Array(pad);
    const sq = new Float32Array(pad);
    const drop = new Float32Array(pad);
    const tilt = new Float32Array(pad);
    const out = { y, sq, drop, tilt };
    if (!level.some((v) => v > SPEAKING)) return out;
    const e = Array.from({ length: n }, (_, i) => level[i + HOP.lead] || 0);
    const follow = new Float32Array(n);
    let lv = 0;
    let kick = 0;
    for (let i = 0; i < n; i++) {
      const rise = Math.max(0, e[i] - (i >= 2 ? e[i - 2] : 0));
      lv = Math.max(e[i], lv * HOP.release);
      kick = Math.max(rise * 1.5, kick * HOP.kickRelease);
      follow[i] = 0.55 * lv + 0.6 * kick;
    }
    const smooth = follow.map((v, i) => 0.72 * v + 0.28 * (i ? follow[i - 1] : 0));
    const sorted = [...smooth].sort((a, b) => a - b);
    const p97 = sorted[Math.min(n - 1, Math.floor(0.97 * (n - 1)))] || 1;
    const h = smooth.map((v) => clamp01(v / p97));
    const peaks = [];
    for (let i = 1; i < n - 1; i++) if (h[i] >= h[i - 1] && h[i] > h[i + 1] && h[i] >= 0.2) peaks.push(i);
    const add = (arr, i, v) => {
      if (i >= 0 && i < pad) arr[i] += v;
    };
    let land = -99;
    let side = seed % 2 ? 1 : -1;
    peaks.forEach((p, k) => {
      const amp = h[p];
      const size = 0.35 + 0.65 * amp;
      const height = HOP.max * size;
      const T = Math.max(3, Math.round(HOP.flight * Math.sqrt(size)));
      const take = p - Math.floor(T / 2);
      const next = k + 1 < peaks.length ? peaks[k + 1] : 1e9;
      if (amp >= HOP.leaveAt && take > land && next - p >= HOP.minGap - 1) {
        HOP.crouch.forEach((c, j) => {
          add(sq, take - 2 + j, 0.5 * HOP.squash * size * c);
          add(drop, take - 2 + j, 0.6 * HOP.knee * size * c);
        });
        add(sq, take, -HOP.stretch * size);
        add(drop, take, -0.25 * size);
        for (let j = 1; j < T; j++) {
          const u = j / T;
          add(y, take + j, 4 * height * u * (1 - u));
          add(sq, take + j, -HOP.stretch * size * Math.abs(1 - 2 * u) * 0.9);
          add(tilt, take + j, side * size * 4 * u * (1 - u));
        }
        land = take + T;
        HOP.landing.forEach((c, j) => {
          add(sq, land + j, HOP.squash * size * c);
          add(drop, land + j, HOP.knee * size * c);
        });
        side = -side;
      } else {
        [0.5, -0.5, 0.4, 0.5, 0.1].forEach((c, j) => {
          add(sq, p - 1 + j, 0.4 * HOP.squash * size * c);
          add(drop, p - 1 + j, 0.5 * HOP.knee * size * c);
        });
      }
    });
    for (let i = 0; i < pad; i++) drop[i] = Math.max(-0.3, Math.min(0.75, drop[i]));
    return out;
  }

  // ---------- power, blinks, gaze ----------
  const FLICKER = [1, 0.55, 0.2, 0.9, 0.85, 0.45, 0.1]; // bright, a flicker, gone
  function powerAt(f, { from = 1, to = from, at = 0, frames = 9 } = {}) {
    if (from === to || f < at) return from;
    if (f >= at + frames) return to;
    const u = (f - at) / frames;
    if (to < from) return to + (from - to) * FLICKER[Math.min(FLICKER.length - 1, Math.floor(u * FLICKER.length))];
    return from + (to - from) * u * u * (3 - 2 * u);
  }
  // A 4-frame blink, every 2.2 to 4.5 seconds from a seed: the same frames whatever order the frames are drawn in.
  function blinkAt(f, seed = 1, fps = 30) {
    const r = vox.seeded(seed * 104729 + 3);
    let at = Math.round((0.6 + r()) * fps);
    while (at <= f) {
      if (f < at + 4) return true;
      at += Math.round((2.2 + r() * 2.3) * fps);
    }
    return false;
  }
  // The yaw that faces a world point from pos, turned toward the lens by at most cheat radians.
  function faceYaw(pos, target, lens = null, cheat = 0) {
    const yaw = Math.atan2(target[0] - pos[0], target[2] - pos[2]);
    if (!lens || !cheat) return yaw;
    let d = Math.atan2(lens[0] - pos[0], lens[2] - pos[2]) - yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    return yaw + Math.max(-cheat, Math.min(cheat, d));
  }

  // ---------- shared actor parts ----------
  // A box of points on the actor's bounds: the check counts how many the camera sees.
  function samplesOf(root) {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return [];
    const out = [];
    for (const x of [0.15, 0.5, 0.85]) for (const y of [0.15, 0.5, 0.85]) for (const z of [0.15, 0.5, 0.85]) {
      out.push([box.min.x + (box.max.x - box.min.x) * x, box.min.y + (box.max.y - box.min.y) * y, box.min.z + (box.max.z - box.min.z) * z]);
    }
    return out;
  }
  // A character that stands on a surface and turns as one block: Clawd and Codey share this, and so can a new block character.
  function blockActor(scene, c, { eye, shadow = [0.3, 0.2], set }) {
    scene.add(c.root);
    let base = [0, 0, 0];
    let rest = 0;
    let lift = 0;
    let shadowM = null;
    let shadowAlpha = 0;
    const a = {
      root: c.root,
      height: c.height,
      width: c.width,
      maker: c,
      parts: () => (c.parts ? c.parts() : []),
      state: { level: 0, power: undefined, expr: undefined },
      stand(pos, yaw = 0) {
        base = pos;
        rest = yaw;
        c.root.position.set(...pos);
        c.root.rotation.y = yaw;
        if (shadow) {
          shadowM = voxRoom.contact(scene, pos, shadow[0], shadow[1]);
          shadowAlpha = shadowM.material.opacity;
        }
        // an inner box only, so a surface inside its own occluder never goes black
        const r = Math.min(c.width, 0.24) * 0.32;
        vox.occlude(pos[0] - r, pos[1] + c.height * 0.2, pos[2] - r, pos[0] + r, pos[1] + c.height * 0.8, pos[2] + r);
      },
      frame(f, s) {
        const y = s.hop ? s.hop.y[f] || 0 : 0;
        const vy = s.hop ? (s.hop.y[f] || 0) - (s.hop.y[f - 1] || 0) : 0;
        lift = y * c.height;
        c.root.position.set(base[0], base[1] + lift, base[2]);
        c.root.rotation.y = s.target ? faceYaw(base, s.target, s.lens, s.cheat) : rest;
        if (shadowM) {
          const k = Math.min(1, lift / 0.05);
          shadowM.material.opacity = shadowAlpha * (1 - 0.65 * k);
        }
        const sq = s.hop ? s.hop.sq[f] || 0 : 0;
        set(c, f, s, { sy: 1 - sq, drop: s.hop ? s.hop.drop[f] || 0 : 0, tilt: (s.hop ? s.hop.tilt[f] || 0 : 0) * 0.03, lag: -vy * c.height * 0.5, arm: 0.24 - vy * 3.2 });
        a.state = { level: s.level, power: s.power, expr: undefined };
      },
      lookPoint() {
        return [c.root.position.x, base[1] + c.height * eye, c.root.position.z];
      },
      report() {
        c.root.updateMatrixWorld(true);
        const fw = c.root.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
        return {
          pos: [c.root.position.x, c.root.position.y - lift, c.root.position.z],
          forward: fw.toArray(),
          eye: a.lookPoint(),
          power: a.state.power,
          lit: a.lit ? a.lit() : false,
          level: a.state.level,
          speaking: a.state.level > SPEAKING,
          expr: a.state.expr,
          visible: c.root.visible,
          samples: samplesOf(c.root),
        };
      },
    };
    return a;
  }

  // ---------- the three members ----------
  const cast = {
    SPEAKING,
    member(name, spec) {
      if (!spec || typeof spec.make !== 'function' || !['head', 'body'].includes(spec.turn)) throw new Error(`cast member ${name}: needs make() and turn 'head' or 'body'`);
      members[name] = spec;
    },
    members: () => Object.keys(members),
    reset() {
      live = [];
      anchors = {};
    },
    setAnchors(list) {
      anchors = { ...list };
    },
    anchor: (name) => anchors[name] || null,
    anchorNames: () => Object.keys(anchors),
    spawn(name, scene, opts = {}) {
      const spec = members[name];
      if (!spec) throw new Error(`cast: no member "${name}" (members: ${Object.keys(members).join(', ')})`);
      const a = spec.make(scene, opts);
      a.kind = name;
      a.turn = spec.turn;
      return a;
    },
    enlist(id, actor) {
      if (live.some((x) => x.id === id)) throw new Error(`cast: two actors are called "${id}" in one cut`);
      actor.id = id;
      live.push(actor);
      return actor;
    },
    live: () => live.slice(),
    find: (id) => live.find((a) => a.id === id) || null,
    // A gaze target by name: the camera, an actor in this cut, or a stage anchor. Unknown names throw, so a typo never looks at nothing.
    point(name, camera) {
      if (name === 'camera') return camera.position.toArray();
      const a = cast.find(name);
      if (a) return a.lookPoint();
      if (anchors[name]) return anchors[name].pos;
      throw new Error(`cast: nothing called "${name}" to look at (actors: ${live.map((x) => x.id).join(', ') || 'none'}; anchors: ${Object.keys(anchors).join(', ') || 'none'})`);
    },
    levels,
    hops,
    powerAt,
    blinkAt,
    faceYaw,
    samplesOf,
    blockActor,
  };

  cast.member('clawd', {
    turn: 'body',
    make(scene) {
      return blockActor(scene, vox.makeClawd(), {
        eye: 0.75,
        set: (c, f, s, m) => c.set({ blink: s.blink, sy: m.sy, drop: m.drop, tilt: m.tilt, arm: m.arm }),
      });
    },
  });

  cast.member('codey', {
    turn: 'body',
    make(scene) {
      const a = blockActor(scene, vox.makeCodey(), {
        eye: 0.6,
        // Off is dark whatever he does: no glyph light, no cursor, no mouth; he can still hop with the voice.
        set: (c, f, s, m) => {
          const power = s.power === undefined ? 1 : s.power;
          const on = power >= 0.5;
          c.set({ face: '>_', power, talk: on ? s.level : 0, cursorOn: on && Math.floor(f / 16) % 2 === 0, sy: m.sy, drop: m.drop, tilt: m.tilt, lag: m.lag, arm: m.arm });
          a.cursorOn = on && Math.floor(f / 16) % 2 === 0;
        },
      });
      a.lit = () => (a.maker.material.emissiveIntensity || 0) > 0.01 || a.cursorOn === true;
      return a;
    },
  });

  // Aiden sits: the body plays a seated clip from the Quaternius library and the head aims at the target, eased toward the lens.
  const AIDEN = { idle: 'Sitting_Idle_Loop', talk: 'Sitting_Talking_Loop', lean: 0.16, cheat: 0.2 };
  const wob = (t, a, b, ph) => Math.sin(t * a + ph) * 0.6 + Math.sin(t * b + ph * 1.7) * 0.4;
  cast.member('aiden', {
    turn: 'head',
    make(scene) {
      const b = voxBody.make();
      scene.add(b.root);
      const eyeOf = () => b.head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 9 * b.H, 0));
      const a = {
        root: b.root,
        body: b,
        parts: () => b.parts(),
        joints: () => b.joints(),
        state: { level: 0, power: undefined, expr: 'smile' },
        stand(pos, yaw = 0) {
          b.root.position.set(pos[0], pos[1], pos[2]);
          b.root.rotation.y = yaw;
        },
        frame(f, s) {
          const t = s.t;
          const v = s.level;
          const breath = Math.sin((t * 2 * Math.PI) / 3.4);
          b.pose({ clip: s.speaks ? AIDEN.talk : AIDEN.idle, t, lean: AIDEN.lean + 0.012 * breath + 0.02 * v, twist: 0, side: 0.018 * wob(t - 0.27, 0.9, 1.7, 1.3), hands: true });
          b.root.updateMatrixWorld(true);
          let aim = { yaw: 0, pitch: -0.1 };
          if (s.target) {
            const direct = b.aim(s.target);
            aim = direct;
            if (s.lens) {
              const toLens = b.aim(s.lens);
              const dy = toLens.yaw - direct.yaw;
              const dp = toLens.pitch - direct.pitch;
              const k = Math.min(1, AIDEN.cheat / (Math.hypot(dy, dp) || 1));
              aim = { yaw: direct.yaw + dy * k, pitch: direct.pitch + dp * k };
            }
          }
          b.set({ mouth: 0.85 * v, blink: s.blink, headYaw: aim.yaw + 0.05 * wob(t - 0.2, 0.7, 1.9, 4.1), headPitch: aim.pitch + 0.006 * breath + 0.05 * v, headRoll: -0.012 * wob(t - 0.53, 0.9, 1.7, 1.3), fingers: 0.6, expression: s.expr || 'smile' });
          const hl = anchors.hand_l;
          const hr = anchors.hand_r;
          if (s.hands === 'desk' && hl && hr) {
            b.reach('L', hl.pos);
            b.reach('R', hr.pos);
            b.planted.L = hl.pos;
            b.planted.R = hr.pos;
          } else {
            b.planted.L = b.planted.R = null;
          }
          a.state = { level: v, power: undefined, expr: s.expr || 'smile' };
        },
        lookPoint: () => eyeOf().toArray(),
        report() {
          b.root.updateMatrixWorld(true);
          return {
            pos: b.root.position.toArray(),
            forward: b.head.getWorldDirection(new THREE.Vector3()).toArray(),
            eye: eyeOf().toArray(),
            power: undefined,
            lit: false,
            level: a.state.level,
            speaking: a.state.level > SPEAKING,
            expr: a.state.expr,
            visible: b.root.visible,
            samples: [eyeOf()].flatMap((h) => [h, h.clone().add(new THREE.Vector3(0.12, 0, 0)), h.clone().add(new THREE.Vector3(-0.12, 0, 0)), h.clone().add(new THREE.Vector3(0, 0.15, 0)), h.clone().add(new THREE.Vector3(0, -0.15, 0))]).map((p) => p.toArray()),
          };
        },
      };
      return a;
    },
  });

  T3.cast = cast;
})(window.Toon3D);
