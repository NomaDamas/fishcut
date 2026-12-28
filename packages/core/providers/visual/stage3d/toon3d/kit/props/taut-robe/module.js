// A robe pulled tight between two sleeves, with a frayed hem. k is the stretch, 0 slack to 1 tight. Hands take hold of its cuffs.
// Toon3D.tautRobe (src/painted_set.js) draws it; this prop maps the cut's params onto it.
function build(kit, p) {
  const { hex } = kit.T3.kit.lib;
  const colours = { cloth: hex(p.cloth), shade: hex(p.shade), seam: hex(p.seam), rope: hex(p.rope), rope_dark: hex(p.rope_dark), rope_end: hex(p.rope_end) };
  return kit.T3.tautRobe(kit.scene, { res: p.res, colours });
}
