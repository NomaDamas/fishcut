// Sample for the runner: the same comparison as a real export check, but the "export" is the broken control.
// The runner has to print FAIL for it and exit non-zero.
import { compare, render } from "../lib.ts";

const preview = await render("lossless", "preview");
const exported = await render("shift-px", "export");
const r = await compare(preview, exported);
if (!r.within) {
	console.log(`frames differ from the preview: ${r.reasons.join("; ")}`);
	process.exit(1);
}
console.log("frames match the preview");
