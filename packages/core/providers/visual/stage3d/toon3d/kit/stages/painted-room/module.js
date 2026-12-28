// A plain room with a planked floor, for a wall map, a sign or a logo. The alcove frames the middle of the back wall with
// two red posts and a rail; the wainscot runs a dark board along the foot of that wall.
function build(kit, p) {
  const { THREE, T3, scene } = kit;
  const { toonMat, tiled, paintTex } = T3;
  const { box, room, hex } = T3.kit.lib;
  room(scene, { w: p.width, depth: p.depth, back: p.back, shelves: p.shelves, windows: p.windows, floor: hex(p.floor), wall: hex(p.wall), ceil: hex(p.ceiling), beams: p.beams });
  if (p.alcove) {
    const redMat = toonMat({ color: new THREE.Color(hex(p.post)) });
    const darkMat = toonMat({ map: tiled(paintTex.wood({ base: hex(p.ceiling) }), 2, 1) });
    for (const sx of [-1.42, 1.42]) {
      scene.add(box(0.3, 4.6, 0.3, redMat, sx, 0, -0.5, { shadow: false }));
      scene.add(box(0.44, 0.25, 0.44, darkMat, sx, 0, -0.5, { shadow: false }));
      scene.add(box(0.44, 0.2, 0.44, darkMat, sx, 4.1, -0.5, { shadow: false }));
    }
    scene.add(box(3.0, 0.12, 0.3, darkMat, 0, 4.0, -0.6, { shadow: false }));
    if (p.wainscot) scene.add(box(8, 0.9, 0.12, darkMat, 0, 0.0, p.back + 0.08));
  }
  return { floor: 0 };
}
