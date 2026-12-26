// The voxel look: a bare painted stage with its sky and lights removed, so the stage owns every light, and a post stack without ink.
function make(kit, p) {
  const scene = kit.T3.voxRoom.bareStage(kit.makePaintedStage);
  return {
    scene,
    lens: { cInf: p.blur, sharp: 1, maxCoC: 22 },
    post: { ink: false, exposure: 1, bloom: p.bloom, grade: { sat: [0.96, 0.88, 0.96], vig: [p.vignette, 0.45] } },
  };
}
