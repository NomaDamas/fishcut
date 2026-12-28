// The painted look: light, fog, the ink pass and the lens all come from makePaintedStage. A preset holds what a place needs.
const PRESETS = {
  // open air by day
  day: { light: 'day', shadowSize: 15, target: [0, 0, -2], fog: { near: 14, far: 120 } },
  // low warm sun outdoors
  golden: { light: 'golden', shadowSize: 15, target: [0, 0, -2], fog: { near: 14, far: 120 } },
  // moonlight outdoors
  night: { light: 'night', shadowSize: 15, target: [0, 0, -2] },
  // interiors: the light values live in src/look.js (LOOK_LIGHTS), the stage keeps the shadow range and its centre
  'warm-interior': { light: 'warm-interior', shadowSize: 8, target: [0, 0, 0] },
  'dim-interior': { light: 'dim-interior', shadowSize: 10, target: [0, 0, 0] },
  'bright-interior': { light: 'bright-interior', shadowSize: 12, target: [0, 0, 0] },
};

function make(kit, p) {
  const base = { ...PRESETS[p.preset] };
  if (p.sun_x || p.sun_y || p.sun_z) base.sunDir = [p.sun_x, p.sun_y, p.sun_z];
  if (p.shadow_size) base.shadowSize = p.shadow_size;
  if (p.fog_near || p.fog_far) base.fog = { near: p.fog_near, far: p.fog_far };
  if (p.sky === false) base.sky = false;
  return { scene: kit.makePaintedStage(base), lens: { cInf: p.lens_blur, sharp: p.lens_sharp } };
}
