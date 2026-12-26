// Sample for the runner: the same input rendered twice stays within the measured tolerance.
import { compare, render } from "../lib.ts";

const first = await render("h264", "first");
const second = await render("h264", "second");
const r = await compare(first, second);
if (!r.within) {
	console.log(`same input twice differs: ${r.reasons.join("; ")}`);
	process.exit(1);
}
console.log(
	`same input twice: min PSNR ${r.summary.minPsnr} dB, min SSIM ${r.summary.minSsim}, mean abs ${r.summary.maxMeanAbs}, inside the measured tolerance`,
);
