// The voxel cast's chair on its own. A seated cast member's chair is part of his body (the seat of Toon3D.voxBody); this is a copy of
// it with no body, for a chair someone has left. The overlap check names it 'chair'.
function build(kit) {
  const { T3, scene } = kit;
  const chair = T3.voxBody.make().seatMesh.clone();
  chair.userData.collider = 'chair';
  scene.add(chair);
  return chair;
}
