// Hangs a worn piece (the badge) on an earlier cast member, on the front of the body at a fraction of its height, as a child of
// its root, so it moves and turns with him. Worn or not, the cast member's report gains a field named after this actor ('on' or
// 'off'), which the continuity ledger checks like any reported field.
function build(kit, p) {
  const { T3, THREE } = kit;
  const piece = kit.spawn();
  const actor = T3.cast.find(p.on);
  if (!actor) throw new Error(`wear ${kit.id}: no cast member "${p.on}" earlier in this cut`);
  if (p.worn) {
    actor.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(actor.root);
    const size = box.getSize(new THREE.Vector3());
    const base = actor.root.worldToLocal(box.min.clone()).y;
    piece.position.set(0, base + size.y * p.height, size.z / 2 + 0.006);
    piece.scale.setScalar(p.scale);
    actor.root.add(piece);
  }
  const report = actor.report.bind(actor);
  actor.report = () => ({ ...report(), [kit.id]: p.worn ? 'on' : 'off' });
  return () => {};
}
