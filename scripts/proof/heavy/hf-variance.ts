// Repeat-render variance of the current HyperFrames provider per GPU mode (#883). Each sample composition is rendered
// `--runs` times with the software GPU (`--no-browser-gpu`) and with the hardware GPU (`--browser-gpu`), the two
// modes interleaved, through the shipped provider and model (so the flags are the ones a job uses). Per mode it
// reports the distinct outputs (decoded frames, by ffmpeg framemd5), the runs that differ from the first, the most
// frames one run differs in, the lowest per-frame PSNR against the first run, and the render time; across modes the
// PSNR of the first software run against the first hardware run.
//   bash scripts/proof/heavy/hf-variance.sh [--runs N] [--out DIR] <composition folder> ...
// Writes <out>/variance-<sample>.json (every run) and prints a Markdown table. Clips other than each mode's first are deleted.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import {
	CAPABILITIES,
	createDefaultProviders,
	type HyperFramesProvider,
	type ModelEntry,
} from "../../../packages/core/providers/index.ts";

const MODES = ["software", "hardware"] as const;
type Mode = (typeof MODES)[number];

const { values, positionals } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		runs: { type: "string", default: "10" },
		out: { type: "string" },
	},
	allowPositionals: true,
});
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 2) throw new Error("--runs must be >= 2");
if (positionals.length === 0)
	throw new Error(
		"usage: hf-variance.ts [--runs N] [--out DIR] <composition folder> ...",
	);
const outRoot = resolve(
	values.out ?? mkdtempSync(join(tmpdir(), "fc-hf-variance.")),
);
mkdirSync(outRoot, { recursive: true });

const { registry, catalog } = createDefaultProviders();
const shipped = catalog.defaultFor(CAPABILITIES.visualComposition, "ko");
if (!shipped) throw new Error("no default visual_composition model");
const provider = registry.require<HyperFramesProvider>(
	shipped.served_by,
	CAPABILITIES.visualComposition,
);
const ready = await provider.available();
if (!ready.ok) throw new Error(ready.reason);

function framemd5(file: string): string[] {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-i",
		file,
		"-map",
		"0:v",
		"-f",
		"framemd5",
		"-",
	]);
	if (r.exitCode !== 0)
		throw new Error(`framemd5 ${file}: ${r.stderr.toString()}`);
	return r.stdout
		.toString()
		.split("\n")
		.filter((l) => l && !l.startsWith("#"))
		.map((l) => l.split(",").at(-1)?.trim() ?? "");
}

/** Lowest and mean per-frame PSNR (dB) of b against a; Infinity when every frame matches. */
async function psnrOf(
	a: string,
	b: string,
	dir: string,
): Promise<{ min: number; mean: number }> {
	const stats = join(dir, `psnr-${basename(a)}-${basename(b)}.log`);
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-i",
		a,
		"-i",
		b,
		"-lavfi",
		`[0:v][1:v]psnr=stats_file=${stats}`,
		"-f",
		"null",
		"-",
	]);
	if (r.exitCode !== 0)
		throw new Error(`psnr ${a} ${b}: ${r.stderr.toString()}`);
	const list = (await Bun.file(stats).text())
		.split("\n")
		.map((l) => /psnr_avg:(\S+)/.exec(l)?.[1])
		.filter((v): v is string => v !== undefined)
		.map((v) => (v === "inf" ? Number.POSITIVE_INFINITY : Number(v)));
	rmSync(stats, { force: true });
	const finite = list.filter(Number.isFinite);
	return {
		min: list.length ? Math.min(...list) : Number.NaN,
		mean: finite.length
			? finite.reduce((sum, v) => sum + v, 0) / finite.length
			: Number.POSITIVE_INFINITY,
	};
}

interface Run {
	sample: string;
	mode: Mode;
	run: number;
	ms: number;
	frames: number;
	key: string;
	diff_frames: number;
	min_psnr: number;
}

const all: Run[] = [];
const rows: string[] = [];
const cross: string[] = [];
for (const folder of positionals) {
	const dir = resolve(folder);
	// a project's composition folder is named hf/: name the sample after the project
	const sample =
		basename(dir) === "hf" ? basename(resolve(dir, "..")) : basename(dir);
	const sampleOut = join(outRoot, sample);
	mkdirSync(sampleOut, { recursive: true });
	const first: Partial<Record<Mode, { file: string; md5: string[] }>> = {};
	for (let r = 1; r <= runs; r++) {
		for (const mode of r % 2 ? MODES : [...MODES].reverse()) {
			const model: ModelEntry = {
				...shipped,
				params: { ...shipped.params, browser_gpu: mode },
			};
			const out = join(sampleOut, `${mode}-${r}.mp4`);
			const work = mkdtempSync(join(sampleOut, "work-"));
			const started = performance.now();
			const clip = await provider.renderComposition(
				{ model, dir, alpha: false, out },
				{ workDir: work },
			);
			const ms = Math.round(performance.now() - started);
			rmSync(work, { recursive: true, force: true });
			const md5 = framemd5(out);
			const key = new Bun.CryptoHasher("sha256")
				.update(md5.join("\n"))
				.digest("hex")
				.slice(0, 12);
			let diff = 0;
			let minPsnr = Number.POSITIVE_INFINITY;
			const base = first[mode];
			if (!base) first[mode] = { file: out, md5 };
			else {
				diff =
					md5.filter((m, i) => m !== base.md5[i]).length +
					Math.abs(md5.length - base.md5.length);
				if (diff > 0) minPsnr = (await psnrOf(base.file, out, sampleOut)).min;
				rmSync(out, { force: true });
			}
			const row: Run = {
				sample,
				mode,
				run: r,
				ms,
				frames: clip.frames,
				key,
				diff_frames: diff,
				min_psnr: minPsnr,
			};
			all.push(row);
			console.log(JSON.stringify(row));
		}
	}
	for (const mode of MODES) {
		const list = all.filter((x) => x.sample === sample && x.mode === mode);
		const variants = new Set(list.map((x) => x.key)).size;
		const differ = list.filter((x) => x.diff_frames > 0).length;
		const maxDiff = Math.max(...list.map((x) => x.diff_frames));
		const minPsnr = Math.min(...list.map((x) => x.min_psnr));
		const times = list.map((x) => x.ms / 1000).sort((a, b) => a - b);
		const median = times[Math.floor(times.length / 2)] ?? 0;
		rows.push(
			`| ${sample} | ${mode} | ${list.length} | ${variants} | ${differ} | ${maxDiff} / ${list[0]?.frames ?? 0} | ${Number.isFinite(minPsnr) ? minPsnr.toFixed(2) : "inf"} | ${median.toFixed(1)} |`,
		);
	}
	const sw = first.software;
	const hw = first.hardware;
	if (sw && hw) {
		const p = await psnrOf(sw.file, hw.file, sampleOut);
		cross.push(
			`| ${sample} | ${Number.isFinite(p.min) ? p.min.toFixed(2) : "inf"} | ${Number.isFinite(p.mean) ? p.mean.toFixed(2) : "inf"} |`,
		);
	}
}

writeFileSync(
	join(outRoot, `variance-${all[0]?.sample ?? "none"}.json`),
	`${JSON.stringify(all, null, 1)}\n`,
);
console.log(`
| 시료 | GPU | 횟수 | 다른 출력 수 | 첫 회와 다른 회 | 가장 많이 다른 프레임 | 최소 PSNR(dB, 첫 회 대비) | 중앙 시간(초) |
|---|---|---|---|---|---|---|---|
${rows.join("\n")}

| 시료 | 소프트웨어 1회 대 하드웨어 1회 최소 PSNR(dB) | 평균 PSNR(dB) |
|---|---|---|
${cross.join("\n")}

raw: ${join(outRoot, `variance-${all[0]?.sample ?? "none"}.json`)}`);
