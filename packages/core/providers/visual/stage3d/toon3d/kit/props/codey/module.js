// A member of the voxel cast. Toon3D.cast builds it; the perform motion places and drives it.
function build(kit) {
  return kit.T3.cast.spawn('codey', kit.scene);
}
