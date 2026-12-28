// Shared by the sample checks: render the ffmpeg sample variants and compare them with the committed tolerance.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { frameDiff } from "../lib/frame-diff.ts";

const proofDir = resolve(import.meta.dir, "..");
export const measured = JSON.parse(
	readFileSync(join(proofDir, "fixtures/measurements.json"), "utf8"),
) as {
	timestampsSec: number[];
	tolerance: { minPsnr: number; minSsim: number; maxMeanAbs: number };
};

export async function render(variant: string, name: string): Promise<string> {
	const out = join(process.env.FISHCUT_PROOF_WORK ?? ".", `${name}.mkv`);
	const proc = Bun.spawn(
		["bash", join(proofDir, "fixtures/make-sample.sh"), variant, out],
		{
			stdout: "ignore",
			stderr: "inherit",
		},
	);
	if ((await proc.exited) !== 0)
		throw new Error(`make-sample.sh ${variant} failed`);
	return out;
}

/** Compares two renders at the measured timestamps against the measured tolerance. */
export async function compare(a: string, b: string) {
	const { summary } = await frameDiff(a, b, measured.timestampsSec);
	const t = measured.tolerance;
	const reasons: string[] = [];
	if (summary.minPsnr < t.minPsnr)
		reasons.push(`min PSNR ${summary.minPsnr} dB < ${t.minPsnr} dB`);
	if (summary.minSsim < t.minSsim)
		reasons.push(`min SSIM ${summary.minSsim} < ${t.minSsim}`);
	if (summary.maxMeanAbs > t.maxMeanAbs)
		reasons.push(`mean abs ${summary.maxMeanAbs} > ${t.maxMeanAbs}`);
	return { summary, within: reasons.length === 0, reasons };
}
