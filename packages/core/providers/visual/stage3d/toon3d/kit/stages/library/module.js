// A long reading room lined with painted book spines, lit from windows on the right.
function build(kit, p) {
  kit.T3.kit.lib.room(kit.scene, { w: 9, depth: p.depth, back: p.back, shelves: p.shelves, windows: p.windows });
  return { floor: 0 };
}
