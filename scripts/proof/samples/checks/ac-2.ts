// Sample for the runner: a deliberately broken control (content shifted 2 px) is rejected at the same tolerance.
import { compare, render } from "../lib.ts";

const reference = await render("lossless", "reference");
const broken = await render("shift-px", "broken");
const r = await compare(reference, broken);
if (r.within) {
	console.log(
		`broken control accepted: min PSNR ${r.summary.minPsnr} dB is inside the tolerance`,
	);
	process.exit(1);
}
console.log(`broken control (shift-px) rejected: ${r.reasons.join("; ")}`);
