#!/usr/bin/env node
// The scene side of the continuity check: runs a kit cut's real modules and three.js in Node, with no pixels, and compares what
// each cast actor reports (Toon3D.cast's actor.report()) with the ledger. It never names a character: every rule reads the
// ledger and the report, so a fourth member is checked by the same code.
//   cast      the actors built in the cut are the ledger cut's cast, no more and no less
//   state     every cast field the actor reports (power, and any other) holds the ledger's value outside the frames of an event
//             that changes it; a member that reports lit while its power is 0 fails
//   place     the actor stands on the stage anchor its ledger place names, outside the frames of an event that moves it
//   speakers  every frame: only listed speakers speak, and every listed speaker present speaks at least once
//   gaze      first, middle and last frames: forward within the ledger's tolerance of the target, by the member's turn (head or body)
//   visible   first, middle and last frames: listed actors and anchors are inside the frustum (frustum only, not occlusion)
//   expression  the actor's expression is the ledger's
// The sandbox and the cut's build are scene_runner.js's, shared with the overlap check.
// Input is one JSON file that ./fishcut 3d continuity writes: { three, src, scene, fps, w, h, cuts, ledger, fold }.
// fold is packages/core/providers/visual/stage3d/continuity.py's reading of the ledger, so this file and the logic check never disagree on it.
// Prints one JSON object { fails, report } to stdout and exits 0; the caller decides.
const fs = require('node:fs');
const { page, buildCut } = require('./scene_runner.js');

const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const { ledger, fold, fps, w, h } = input;
const tol = { place_m: 0.01, visible_share: 0.2, gaze_deg: { head: 15, body: 35 }, ...(ledger.tolerance || {}) };
const read = (f) => fs.readFileSync(f, 'utf8');
const libs = [read(input.three), ...input.src.map(read)];
const kitScene = read(input.scene);
const fails = [];
const report = [];
const fail = (cut, kind, msg) => fails.push({ cut, kind, msg });
const DEG = 180 / Math.PI;

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function angle(a, b) {
  const la = Math.hypot(...a);
  const lb = Math.hypot(...b);
  if (!la || !lb) return 180;
  return Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb)))) * DEG;
}

for (const cut of input.cuts) {
  const L = ledger.cuts.find((c) => c.id === cut.id);
  if (!L) {
    fail(cut.id, 'ledger', 'the ledger has no cut with this id: write the cut in the ledger before making it');
    continue;
  }
  const F = fold[cut.id];
  const { built, camera, T3, THREE } = buildCut(page(libs), kitScene, cut, { fps, w, h });
  const actors = T3.cast.live();
  const ids = actors.map((a) => a.id);
  const cast = L.cast || [];
  for (const id of ids) if (!cast.includes(id)) fail(cut.id, 'cast', `${id} is in the scene and not in the ledger cut's cast [${cast.join(', ')}]`);
  for (const id of cast) if (!ids.includes(id)) fail(cut.id, 'cast', `${id} is in the ledger cut's cast and not in the scene`);
  const anchors = Object.fromEntries(T3.cast.anchorNames().map((n) => [n, T3.cast.anchor(n).pos]));
  const inEvent = (field, f) => F.events.some((e) => e.field === field && f >= e.frame && f <= (e.until ?? e.frame));
  // The ledger value of a field at a frame of this cut: start before its first event, end after its last.
  const valueAt = (field, f) => {
    const evs = F.events.filter((e) => e.field === field);
    if (!evs.length || f < evs[0].frame) return F.start[field];
    let v = F.start[field];
    for (const e of evs) if (f > (e.until ?? e.frame)) v = e.to;
    return v;
  };
  const spoke = {};
  const worst = {};
  const marks = { first: 0, middle: Math.floor(cut.frames / 2), last: cut.frames - 1 };
  const frustum = () => {
    camera.updateMatrixWorld(true);
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    return (pts) => {
      if (!pts.length) return 0;
      let inside = 0;
      for (const p of pts) {
        const q = new THREE.Vector3(...p).applyMatrix4(m);
        if (Math.abs(q.x) <= 1 && Math.abs(q.y) <= 1 && q.z > -1 && q.z < 1) inside += 1;
      }
      return inside / pts.length;
    };
  };
  for (let f = 0; f < cut.frames; f++) {
    built.update(f / fps);
    const seen = {};
    for (const a of actors) {
      const r = a.report();
      seen[a.id] = r;
      // state: every field of this member that the ledger tracks and the actor reports
      for (const field of Object.keys(F.start)) {
        const [who, name] = field.split('.');
        if (who !== a.id || name === 'place' || !(name in r) || r[name] === undefined) continue;
        if (inEvent(field, f)) continue;
        const want = valueAt(field, f);
        const ok = typeof want === 'number' ? Math.abs(r[name] - want) <= 1e-6 : r[name] === want;
        if (!ok) fail(cut.id, 'state', `${field} is ${r[name]} at frame ${f}; the ledger says ${JSON.stringify(want)}`);
        if (name === 'power' && want === 0 && r.lit) fail(cut.id, 'state', `${a.id} is off by the ledger and still lit at frame ${f}`);
      }
      if (r.speaking) {
        spoke[a.id] = (spoke[a.id] || 0) + 1;
        if (!(L.speakers || []).includes(a.id)) fail(cut.id, 'speakers', `${a.id} speaks at frame ${f} and is not a listed speaker [${(L.speakers || []).join(', ')}]`);
      }
      if (L.expression && L.expression[a.id] && r.expr !== undefined && r.expr !== L.expression[a.id].v) {
        fail(cut.id, 'expression', `${a.id} shows ${r.expr} at frame ${f}; the ledger says ${L.expression[a.id].v}`);
      }
    }
    const mark = Object.keys(marks).find((k) => marks[k] === f);
    if (!mark) continue;
    const share = frustum();
    for (const [who, g] of Object.entries(L.gaze || {})) {
      const a = actors.find((x) => x.id === who);
      if (!a) continue;
      const name = mark === 'first' && g.first ? g.first : g.target;
      let point = null;
      if (name === 'camera') point = camera.position.toArray();
      else if (seen[name]) point = seen[name].eye;
      else if (anchors[name]) point = anchors[name];
      else {
        const place = valueAt(`${name}.place`, f);
        point = anchors[place] || null;
        if (!point) {
          fail(cut.id, 'gaze', `${who} looks at ${name}, which is neither in the scene nor on a stage place (${place})`);
          continue;
        }
      }
      const r = seen[who];
      let deg;
      if (a.turn === 'head') deg = angle(r.forward, sub(point, r.eye));
      else {
        const to = sub(point, r.pos);
        deg = angle([r.forward[0], 0, r.forward[2]], [to[0], 0, to[2]]);
      }
      const limit = tol.gaze_deg[a.turn];
      const key = `${who}->${name}`;
      worst[key] = Math.max(worst[key] || 0, Math.round(deg));
      if (deg > limit) fail(cut.id, 'gaze', `${who} is ${deg.toFixed(0)} degrees off ${name} at the ${mark} frame (tolerance ${limit} for a ${a.turn} turn)`);
    }
    for (const a of actors) {
      const field = `${a.id}.place`;
      if (!(field in F.start) || inEvent(field, f)) continue;
      const place = valueAt(field, f);
      const pos = anchors[place];
      if (!pos) {
        fail(cut.id, 'place', `${a.id} is in the scene, and its ledger place ${place} is not a place on this stage (${Object.keys(anchors).join(', ')})`);
        continue;
      }
      const d = Math.hypot(...sub(seen[a.id].pos, pos));
      if (d > tol.place_m) fail(cut.id, 'place', `${a.id} stands ${d.toFixed(3)} m from ${place} at the ${mark} frame`);
    }
    for (const name of L.visible || []) {
      const pts = seen[name] ? seen[name].samples : anchors[name] ? [anchors[name]] : null;
      if (!pts) {
        fail(cut.id, 'visible', `${name} must be seen and is neither in the scene nor a stage place`);
        continue;
      }
      const s = share(pts);
      if (s < tol.visible_share) fail(cut.id, 'visible', `${name} is ${(s * 100).toFixed(0)}% inside the frame at the ${mark} frame`);
    }
  }
  for (const who of L.speakers || []) {
    if (!ids.includes(who)) continue; // an offscreen voice: the logic check holds it to the ledger's offscreen list
    if (!spoke[who]) fail(cut.id, 'speakers', `${who} is a listed speaker and never speaks in the scene`);
  }
  report.push({ cut: cut.id, cast: ids, spoke, gaze: worst });
}
process.stdout.write(`${JSON.stringify({ fails, report })}\n`);
