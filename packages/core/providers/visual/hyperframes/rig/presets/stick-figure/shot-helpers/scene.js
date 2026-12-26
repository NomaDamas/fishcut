const C = (base, extra) => Object.assign({}, base, extra);
const FEET = 1238;
function w(id, i) { return NARR.words[id][i][1]; }
function we(id, i) { return NARR.words[id][i][2]; }
function pop(t, t0, d = .3) { return clamp((t - t0) / d); }
const walkLegs = (t, speed = 9, amp = .42) => { const a = .04 - amp * Math.sin(t * speed); return { L: [a, -.14], R: [a, -.14] }; };

function scene(id, tr, draw) {
  const [start, end] = NARR.scenes[id];
  SHOTS.push({ start, end, tr, draw(ctx, lt, t) { draw(ctx, lt, t); } });
}

function camAt(t, lt, z = 1, x = 540, y = 960) {
  const hh = shake(t * .35, 3, 1, 2);
  return { x: x + hh[0], y: y + hh[1], z: z + lt * .012, r: 0 };
}
