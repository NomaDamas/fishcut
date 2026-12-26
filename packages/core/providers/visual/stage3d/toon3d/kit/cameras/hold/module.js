// A camera that does not move.
function path(kit, p) {
  const camera = kit.T3.cam(p.fov);
  return {
    camera,
    focus: [p.focus_x, p.focus_y, p.focus_z],
    update() {
      kit.T3.place(camera, [p.x, p.y, p.z], [p.look_x, p.look_y, p.look_z], p.roll);
    },
  };
}
