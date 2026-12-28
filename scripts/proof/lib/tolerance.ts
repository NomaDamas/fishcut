// Tolerance measurement: how far apart are two renders of "the same" frame, and does a deliberately broken
// render fall outside that distance? Run before a frame tolerance is set, never after.
//
// A generator is a shell command with {variant} and {out} placeholders that writes one video to {out}.
//   - base: the reference variant. It runs twice; the two runs are "the same input twice".
//   - equivalent: variants that must count as equal to the base (a second render path, such as a lossy
//     encode). Each runs twice, and every run is compared with the base.
//   - controls: variants that are broken on purpose (shifted, recolored). Each runs once and must be rejected.
// The noise is the worst difference over every pair that must match. The tolerance is that noise plus a margin.
// The tool exits 1 when a control stays inside the tolerance, because then the tolerance cannot tell a broken
// render from a good one.
//
// CLI: bun tolerance.ts --cmd 'bash gen.sh {variant} {out}' --ext mkv --at 0.1,0.5,0.9 --base lossless
//   [--equivalent h264] [--controls shift-time,shift-px] [--out report.json]
//   [--margin-psnr 2] [--margin-ssim 0.003] [--margin-mean-abs 1.25]
//   [--tolerance-psnr N --tolerance-ssim N --tolerance-mean-abs N]   (fixed values instead of measured ones)
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ffmpegVersion, ToolError } from "./exec.ts";
import { type DiffSummary, frameDiff, parseTimes } from "./frame-diff.ts";

export interface Tolerance {
	minPsnr: number;
	minSsim: number;
	maxMeanAbs: number;
}

/** The worst case over the pairs that must match. */
export type Noise = Pick<
	DiffSummary,
	"minPsnr" | "minSsim" | "maxMeanAbs" | "maxAbs"
>;

export type PairRole = "same-input-twice" | "equivalent" | "control";

export interface PairReport {
	name: string;
	role: PairRole;
	summary: DiffSummary;
	/** Whether the pair stays inside the tolerance. */
	withinTolerance: boolean;
}

export interface ToleranceReport {
	tool: "tolerance/1";
	ffmpeg: string;
	timestampsSec: number[];
	base: string;
	noise: Noise;
	tolerance: Tolerance;
	toleranceSource: "measured" | "given";
	pairs: PairReport[];
	/** Controls that stayed inside the tolerance; any entry makes the report not ok. */
	acceptedControls: string[];
	/** Pairs that must match but fall outside the tolerance (only with a given tolerance). */
	rejectedGood: string[];
	ok: boolean;
}

export interface Margins {
	psnrDb: number;
	ssim: number;
	meanAbsFactor: number;
}

export const DEFAULT_MARGINS: Margins = {
	psnrDb: 2,
	ssim: 0.003,
	meanAbsFactor: 1.25,
};

export function within(s: DiffSummary, t: Tolerance): boolean {
	return (
		s.minPsnr >= t.minPsnr &&
		s.minSsim >= t.minSsim &&
		s.maxMeanAbs <= t.maxMeanAbs
	);
}

/** The worst case over several summaries. */
export function worst(list: DiffSummary[]): Noise {
	if (list.length === 0) throw new ToolError("no pairs to measure");
	return {
		minPsnr: Math.min(...list.map((s) => s.minPsnr)),
		minSsim: Math.min(...list.map((s) => s.minSsim)),
		maxMeanAbs: Math.max(...list.map((s) => s.maxMeanAbs)),
		maxAbs: Math.max(...list.map((s) => s.maxAbs)),
	};
}

export function deriveTolerance(noise: Noise, m: Margins): Tolerance {
	return {
		minPsnr: Math.floor(noise.minPsnr - m.psnrDb),
		minSsim: Math.max(0, Math.floor((noise.minSsim - m.ssim) * 1000) / 1000),
		maxMeanAbs:
			Math.ceil((noise.maxMeanAbs * m.meanAbsFactor + 0.05) * 100) / 100,
	};
}

export type Generate = (
	variant: string,
	run: number,
	ext: string,
) => Promise<string>;

export interface MeasureOptions {
	generate: Generate;
	ext: string;
	timestampsSec: number[];
	base: string;
	equivalent: string[];
	controls: string[];
	margins?: Margins;
	givenTolerance?: Partial<Tolerance>;
}

export async function measureTolerance(
	o: MeasureOptions,
): Promise<ToleranceReport> {
	const margins = o.margins ?? DEFAULT_MARGINS;
	const diff = async (a: string, b: string) =>
		(await frameDiff(a, b, o.timestampsSec)).summary;
	const mustMatch: { name: string; role: PairRole; summary: DiffSummary }[] =
		[];

	const base1 = await o.generate(o.base, 1, o.ext);
	const base2 = await o.generate(o.base, 2, o.ext);
	mustMatch.push({
		name: `${o.base}#1 vs ${o.base}#2`,
		role: "same-input-twice",
		summary: await diff(base1, base2),
	});

	for (const v of o.equivalent) {
		const reference = await o.generate(v, 1, o.ext);
		const current = await o.generate(v, 2, o.ext);
		mustMatch.push({
			name: `${v}#1 vs ${v}#2`,
			role: "same-input-twice",
			summary: await diff(reference, current),
		});
		mustMatch.push({
			name: `${o.base}#1 vs ${v}#1`,
			role: "equivalent",
			summary: await diff(base1, reference),
		});
		mustMatch.push({
			name: `${o.base}#2 vs ${v}#2`,
			role: "equivalent",
			summary: await diff(base2, current),
		});
	}

	const noise = worst(mustMatch.map((p) => p.summary));
	const measured = deriveTolerance(noise, margins);
	const tolerance: Tolerance = { ...measured, ...o.givenTolerance };
	const given =
		o.givenTolerance !== undefined && Object.keys(o.givenTolerance).length > 0;

	const pairs: PairReport[] = mustMatch.map((p) => ({
		...p,
		withinTolerance: within(p.summary, tolerance),
	}));
	for (const c of o.controls) {
		const control = await o.generate(c, 1, o.ext);
		const summary = await diff(base1, control);
		pairs.push({
			name: `${o.base}#1 vs ${c}#1`,
			role: "control",
			summary,
			withinTolerance: within(summary, tolerance),
		});
	}

	const acceptedControls = pairs
		.filter((p) => p.role === "control" && p.withinTolerance)
		.map((p) => p.name);
	const rejectedGood = pairs
		.filter((p) => p.role !== "control" && !p.withinTolerance)
		.map((p) => p.name);
	return {
		tool: "tolerance/1",
		ffmpeg: await ffmpegVersion(),
		timestampsSec: o.timestampsSec,
		base: o.base,
		noise,
		tolerance,
		toleranceSource: given ? "given" : "measured",
		pairs,
		acceptedControls,
		rejectedGood,
		ok: acceptedControls.length === 0 && rejectedGood.length === 0,
	};
}

function shellQuote(s: string): string {
	return `'${s.replaceAll("'", `'\\''`)}'`;
}

/** A generator that runs a shell command pattern (`{variant}`, `{out}` filled in); outputs go under `dir`. */
export function shellGenerator(pattern: string, dir: string): Generate {
	return async (variant, run, ext) => {
		if (!/^[\w-]+$/.test(variant))
			throw new ToolError(`bad variant name: ${variant}`);
		const out = join(dir, `${variant}-${run}.${ext}`);
		const command = pattern
			.replaceAll("{variant}", variant)
			.replaceAll("{out}", shellQuote(out));
		const proc = Bun.spawn(["sh", "-c", command], {
			stdout: "ignore",
			stderr: "pipe",
			stdin: "ignore",
		});
		const [stderr, code] = await Promise.all([
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code !== 0)
			throw new ToolError(
				`generator failed for ${variant} (exit ${code}): ${stderr.trim().split("\n").slice(-3).join(" | ")}`,
			);
		return out;
	};
}

function describe(r: ToleranceReport): string[] {
	const t = r.tolerance;
	const lines = [
		`noise (${r.timestampsSec.length} timestamps): min PSNR ${r.noise.minPsnr} dB, min SSIM ${r.noise.minSsim}, max mean abs ${r.noise.maxMeanAbs}`,
		`tolerance (${r.toleranceSource}): PSNR >= ${t.minPsnr} dB, SSIM >= ${t.minSsim}, mean abs <= ${t.maxMeanAbs}`,
	];
	for (const p of r.pairs) {
		const s = p.summary;
		lines.push(
			`  ${p.role.padEnd(16)} ${p.name.padEnd(28)} PSNR ${String(s.minPsnr).padStart(6)}  SSIM ${s.minSsim}  mean abs ${s.maxMeanAbs}  -> ${p.withinTolerance ? "within" : "outside"}`,
		);
	}
	for (const name of r.acceptedControls)
		lines.push(`FAIL control not rejected: ${name} stays inside the tolerance`);
	for (const name of r.rejectedGood)
		lines.push(`FAIL pair that must match is outside the tolerance: ${name}`);
	return lines;
}

function list(text: string | undefined): string[] {
	return text
		? text
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		: [];
}

if (import.meta.main) {
	let dir: string | undefined;
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: {
				cmd: { type: "string" },
				ext: { type: "string", default: "mkv" },
				at: { type: "string" },
				base: { type: "string" },
				equivalent: { type: "string" },
				controls: { type: "string" },
				out: { type: "string" },
				"margin-psnr": { type: "string" },
				"margin-ssim": { type: "string" },
				"margin-mean-abs": { type: "string" },
				"tolerance-psnr": { type: "string" },
				"tolerance-ssim": { type: "string" },
				"tolerance-mean-abs": { type: "string" },
			},
		});
		if (!values.cmd || !values.at || !values.base) {
			throw new ToolError(
				"usage: tolerance.ts --cmd '<gen {variant} {out}>' --at 0.1,0.5 --base <variant> [--equivalent a,b] [--controls c,d] [--out report.json]",
			);
		}
		dir = await mkdtemp(join(tmpdir(), "current-tolerance."));
		const num = (v: string | undefined) =>
			v === undefined ? undefined : Number(v);
		const given: Partial<Tolerance> = {};
		if (values["tolerance-psnr"] !== undefined)
			given.minPsnr = Number(values["tolerance-psnr"]);
		if (values["tolerance-ssim"] !== undefined)
			given.minSsim = Number(values["tolerance-ssim"]);
		if (values["tolerance-mean-abs"] !== undefined)
			given.maxMeanAbs = Number(values["tolerance-mean-abs"]);
		const report = await measureTolerance({
			generate: shellGenerator(values.cmd, dir),
			ext: values.ext ?? "mkv",
			timestampsSec: parseTimes(values.at),
			base: values.base,
			equivalent: list(values.equivalent),
			controls: list(values.controls),
			margins: {
				psnrDb: num(values["margin-psnr"]) ?? DEFAULT_MARGINS.psnrDb,
				ssim: num(values["margin-ssim"]) ?? DEFAULT_MARGINS.ssim,
				meanAbsFactor:
					num(values["margin-mean-abs"]) ?? DEFAULT_MARGINS.meanAbsFactor,
			},
			givenTolerance: given,
		});
		const json = `${JSON.stringify(report, null, "\t")}\n`;
		if (values.out) await Bun.write(values.out, json);
		else process.stdout.write(json);
		for (const line of describe(report)) console.error(line);
		process.exitCode = report.ok ? 0 : 1;
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exitCode = 2;
	} finally {
		if (dir?.includes("current-tolerance."))
			await rm(dir, { recursive: true, force: true });
	}
}
