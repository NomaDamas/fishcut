// A set piece that stays where it is put: at one of the stage's named places (with that place's yaw, when it has one) or at a point.
function build(kit, p) {
  const cast = kit.T3.cast;
  const o = kit.spawn();
  const at = p.place ? cast.anchor(p.place) : null;
  if (p.place && !at) throw new Error(`actor ${kit.id}: the stage has no place "${p.place}" (places: ${cast.anchorNames().join(', ') || 'none'})`);
  o.position.set(...(at ? at.pos : [p.at_x, kit.floor + p.at_y, p.at_z]));
  o.rotation.set(0, at && at.yaw !== undefined ? at.yaw : (p.yaw * Math.PI) / 180, 0);
  return () => {};
}
