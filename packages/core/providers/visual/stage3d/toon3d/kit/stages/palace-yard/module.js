// An open palace yard: stone ground, a raised walk, a tiled hall at the far end, walls, stone markers, pines, hills and clouds.
// The walk's top is the floor, so people stand on it. Toon3D.paintedYard (src/painted_set.js) builds it; this stage maps the cut's params onto it.
function build(kit, p) {
  const T3 = kit.T3;
  T3.paintedYard(kit.scene, { walkway: p.walkway, markers: p.markers, pines: p.pines, hills: T3.kit.lib.hex(p.hills), clouds: p.clouds });
  return { floor: p.walkway ? T3.YARD_WALK : 0 };
}
