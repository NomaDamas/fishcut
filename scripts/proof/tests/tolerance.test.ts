import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { frameDiff } from "../lib/frame-diff.ts";
import {
	DEFAULT_MARGINS,
	deriveTolerance,
	measureTolerance,
	shellGenerator,
	within,
	worst,
} from "../lib/tolerance.ts";
import {
	cleanTemps,
	MAKE_SAMPLE,
	PROOF_DIR,
	SAMPLE,
	sh,
	tempDir,
} from "./helpers.ts";

setDefaultTimeout(120_000);
afterAll(cleanTemps);

const GEN = `bash ${MAKE_SAMPLE} {variant} {out}`;
const AT = [0.1, 0.5, 0.9];
const CONTROLS = ["shift-time", "shift-px", "brightness"];
const committed = JSON.parse(
	readFileSync(join(PROOF_DIR, "fixtures/measurements.json"), "utf8"),
);

describe("tolerance arithmetic", () => {
	const summary = {
		minPsnr: 40.15,
		meanPsnr: 40.8,
		minSsim: 0.9967,
		meanSsim: 0.997,
		maxMeanAbs: 0.704,
		maxAbs: 63,
	};

	test("the tolerance is the noise plus a margin, rounded outward", () => {
		expect(deriveTolerance(summary, DEFAULT_MARGINS)).toEqual({
			minPsnr: 38,
			minSsim: 0.993,
			maxMeanAbs: 0.93,
		});
	});

	test("worst takes the lowest PSNR/SSIM and the highest differences", () => {
		const other = {
			minPsnr: 100,
			meanPsnr: 100,
			minSsim: 1,
			meanSsim: 1,
			maxMeanAbs: 0,
			maxAbs: 0,
		};
		expect(worst([summary, other])).toEqual({
			minPsnr: 40.15,
			minSsim: 0.9967,
			maxMeanAbs: 0.704,
			maxAbs: 63,
		});
	});

	test("within needs all three bounds", () => {
		const t = { minPsnr: 38, minSsim: 0.993, maxMeanAbs: 0.93 };
		expect(within(summary, t)).toBe(true);
		expect(within({ ...summary, minPsnr: 37 }, t)).toBe(false);
		expect(within({ ...summary, minSsim: 0.99 }, t)).toBe(false);
		expect(within({ ...summary, maxMeanAbs: 1.8 }, t)).toBe(false);
	});
});

describe("tolerance measurement on the ffmpeg sample", () => {
	test("same input twice is within the measured tolerance and every broken control is rejected", async () => {
		const dir = tempDir();
		const report = await measureTolerance({
			generate: shellGenerator(GEN, dir),
			ext: "mkv",
			timestampsSec: AT,
			base: "lossless",
			equivalent: ["h264"],
			controls: CONTROLS,
		});
		expect(report.ok).toBe(true);
		const twice = report.pairs.filter((p) => p.role === "same-input-twice");
		expect(twice.length).toBe(2);
		for (const p of twice) {
			expect(p.summary.minPsnr).toBe(100);
			expect(p.withinTolerance).toBe(true);
		}
		const controls = report.pairs.filter((p) => p.role === "control");
		expect(controls.map((p) => p.name.split(" vs ")[1])).toEqual(
			CONTROLS.map((c) => `${c}#1`),
		);
		for (const c of controls) expect(c.withinTolerance).toBe(false);
		expect(report.acceptedControls).toEqual([]);

		// The numbers in fixtures/measurements.json are this measurement; compare them while the ffmpeg build is the same.
		if (report.ffmpeg === committed.ffmpeg) {
			expect(report.noise).toEqual(committed.noise);
			expect(report.tolerance).toEqual(committed.tolerance);
		}
	});

	test("a tolerance that is too loose is reported: the broken control stays inside it", async () => {
		const dir = tempDir();
		const report = await measureTolerance({
			generate: shellGenerator(GEN, dir),
			ext: "mkv",
			timestampsSec: AT,
			base: "lossless",
			equivalent: ["h264"],
			controls: ["brightness"],
			givenTolerance: { minPsnr: 30, minSsim: 0.9, maxMeanAbs: 5 },
		});
		expect(report.toleranceSource).toBe("given");
		expect(report.acceptedControls).toEqual(["lossless#1 vs brightness#1"]);
		expect(report.ok).toBe(false);
	});

	test("the CLI exits 0 with a measured tolerance, 1 with a loose one, 2 without a generator", async () => {
		const script = join(PROOF_DIR, "lib/tolerance.ts");
		const common = [
			"--cmd",
			GEN,
			"--at",
			"0.1,0.5,0.9",
			"--base",
			"lossless",
			"--equivalent",
			"h264",
			"--controls",
			"shift-px",
		];
		const ok = await sh(["bun", script, ...common]);
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.stdout).ok).toBe(true);
		const loose = await sh([
			"bun",
			script,
			...common,
			"--tolerance-psnr",
			"5",
			"--tolerance-ssim",
			"0.1",
			"--tolerance-mean-abs",
			"100",
		]);
		expect(loose.code).toBe(1);
		expect(loose.stderr).toContain("FAIL control not rejected");
		const none = await sh(["bun", script]);
		expect(none.code).toBe(2);
	});
});

describe("committed fixtures", () => {
	test("measurements.json records a passing measurement with every control rejected", () => {
		expect(committed.tool).toBe("tolerance/1");
		expect(committed.ok).toBe(true);
		expect(committed.acceptedControls).toEqual([]);
		const controls = committed.pairs.filter(
			(p: { role: string }) => p.role === "control",
		);
		expect(controls).toHaveLength(CONTROLS.length);
	});

	test("sample.mkv regenerates from make-sample.sh within the committed tolerance", async () => {
		const out = join(tempDir(), "again.mkv");
		expect((await sh(["bash", MAKE_SAMPLE, "h264", out])).code).toBe(0);
		const r = await frameDiff(SAMPLE, out, AT);
		expect(r.summary.minPsnr).toBeGreaterThanOrEqual(
			committed.tolerance.minPsnr,
		);
		expect(r.summary.minSsim).toBeGreaterThanOrEqual(
			committed.tolerance.minSsim,
		);
		expect(r.summary.maxMeanAbs).toBeLessThanOrEqual(
			committed.tolerance.maxMeanAbs,
		);
	});
});
