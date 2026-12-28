// A member of the voxel cast. Toon3D.cast builds it; the perform motion places and drives it. Seated by default; the params below
// let him use the trackpad, shut the laptop, push the chair back, swivel, get up, walk a path and open the stage's door
// (Toon3D.voxWalk). With none of them set he is the kit's seated Aiden, untouched.
function build(kit, p) {
  const a = kit.T3.cast.spawn('aiden', kit.scene);
  return kit.T3.voxWalk.active(p) ? kit.T3.voxWalk.walker(kit, a, p) : a;
}
