// Writes the two plain-colour PNGs of the AC-14 sample (no screen content): reference.png and fishcut.png.
//   bun scripts/proof/capcut-flow/sample/make-sample.ts
import { join } from "node:path";
import { writeSolidPng } from "../png.ts";

writeSolidPng(
	join(import.meta.dir, "reference.png"),
	800,
	500,
	[214, 211, 209],
);
writeSolidPng(join(import.meta.dir, "fishcut.png"), 800, 500, [168, 162, 158]);
