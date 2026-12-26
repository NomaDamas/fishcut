// AC-3 media checks on one project through the running daemon:
//   bun scripts/proof/lib/export-check.ts --project <dir> --work <dir> [--label <name>] [--count N]
// 1. Exports the project twice with the CLI (`export --wait`, the daemon's export.render job).
// 2. ffprobe: 1080x1920 (the document canvas), an audio stream, container/video/audio durations within one frame of
//    the document duration (planner: end of the last segment).
// 3. True peak (ffmpeg ebur128) of both exports <= -1 dBTP.
// 4. Frames vs the preview: the preview path (same Planner + drawPlan, on-screen canvas in the same Chromium,
//    captured losslessly) twice; tolerance measured the H1 way (tolerance.ts): preview twice, export twice and
//    preview vs export are the noise, and broken exports (one frame late, 2 px shift, alpha dropped when the
//    document has an alpha source) must fall outside. The measured tolerance must also be at least as strict as
//    the preview=export tolerance AC-2 measured (MIN_PSNR_FLOOR_DB), so a bad export cannot loosen its own bar.
// Prints one summary line last; exit 0 when every check holds, 1 when one fails, 2 on a tool error.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exportVideo } from "../../../apps/server/src/export/export.ts";
import { fontDirs } from "../../../apps/server/src/export/fonts.ts";
import { renderFrames } from "../../../apps/server/src/export/render.ts";
import {
	exportSources,
	projectFile,
} from "../../../apps/server/src/export/sources.ts";
import type { VideoDocument } from "../../../packages/core/document/index.ts";
import {
	DEFAULT_CEILING_DBTP,
	Planner,
} from "../../../packages/core/planner/index.ts";
import { DEFAULT_EXPORT_SETTINGS } from "../../../packages/core/protocol/export-settings.ts";
import { cli } from "./cli.ts";
import { round, ToolError } from "./exec.ts";
import { checkExpectations, probeMedia, SHORTS_SIZE } from "./probe.ts";
import { measureTolerance } from "./tolerance.ts";
import { truePeakDbtp } from "./true-peak.ts";

/** AC-2's preview=export tolerance (bench/compositor/RESULTS.md: PSNR >= 30 dB, Chromium vs ffmpeg YUV ~31 dB). */
export const MIN_PSNR_FLOOR_DB = 30;

/** Frame centres spread over the document, as seconds. */
export function sampleTimes(
	frames: number,
	fps: number,
	count: number,
): number[] {
	const out = new Set<number>();
	for (let i = 0; i < count; i++) {
		const k = Math.min(frames - 1, Math.floor(((i + 0.5) * frames) / count));
		out.add(round((k + 0.5) / fps, 4));
	}
	return [...out];
}

/**
 * Around the frames where a visual segment comes in (a cut, a subtitle change): the last frame before it and its
 * first frame, for up to `count` such changes spread over the list. A short that holds still between cuts cannot
 * show an export that is one frame off (early or late) at evenly spread frames; these can.
 */
export function changeFrames(
	doc: VideoDocument,
	frames: number,
	fps: number,
	count: number,
): number[] {
	const starts = new Set<number>();
	for (const t of doc.tracks) {
		if (t.type !== "visual" || t.hidden) continue;
		for (const s of t.segments) {
			const k = Math.ceil((s.at_us * fps) / 1e6 - 1e-9);
			if (k > 0 && k < frames) starts.add(k);
		}
	}
	const list = [...starts].sort((a, b) => a - b);
	const n = Math.min(count, list.length);
	if (n <= 0) return [];
	const picked = new Set<number>();
	for (let i = 0; i < n; i++) {
		const k = list[Math.floor(((i + 0.5) * list.length) / n)] as number;
		picked.add(k - 1);
		picked.add(k);
	}
	return [...picked].sort((a, b) => a - b);
}

/** `changeFrames` as seek times: ffmpeg -ss gives the first frame at or after the seek point, so (j - 0.5) / fps reads frame j. */
export function changeTimes(
	doc: VideoDocument,
	frames: number,
	fps: number,
	count: number,
): number[] {
	return changeFrames(doc, frames, fps, count).map((k) =>
		round((k - 0.5) / fps, 4),
	);
}

export interface Ac3Options {
	project: string;
	work: string;
	label: string;
	count: number;
	log?: (line: string) => void;
}

export interface Ac3Report {
	ok: boolean;
	problems: string[];
	summary: string;
}

export async function checkProject(o: Ac3Options): Promise<Ac3Report> {
	const log = o.log ?? ((l: string) => console.error(l));
	const problems: string[] = [];
	mkdirSync(o.work, { recursive: true });
	// The document as the daemon (its only owner) holds it.
	const shown = await cli(["--project", o.project, "show", "--doc"]);
	const doc = (shown.json as { doc?: VideoDocument } | undefined)?.doc;
	if (!shown.ok || !doc)
		throw new ToolError(`show --doc failed: ${shown.text.slice(-300)}`);
	const planner = new Planner(doc);
	const fps = doc.canvas.fps.num / doc.canvas.fps.den;
	const docSec = planner.duration / 1e6;

	// 1. Two exports through the daemon (CLI only).
	const exports: string[] = [];
	for (const name of ["ac3-export-1", "ac3-export-2"]) {
		const r = await cli([
			"--project",
			o.project,
			"export",
			"--skip-stage-check",
			"--out",
			`exports/${name}.mp4`,
			"--wait",
		]);
		const job = (
			r.json as { job?: { status?: string; result?: { file?: string } } }
		)?.job;
		if (!r.ok || job?.status !== "done" || !job.result?.file)
			throw new ToolError(`export via the CLI failed: ${r.text.slice(-400)}`);
		log(`export ${name}: ${JSON.stringify(job.result)}`);
		exports.push(job.result.file);
	}
	const first = exports[0] as string;

	// 2. ffprobe.
	const media = await probeMedia(first);
	const size = `${doc.canvas.width}x${doc.canvas.height}`;
	problems.push(
		...checkExpectations(media, {
			size: SHORTS_SIZE,
			audio: true,
			durationSec: docSec,
			withinFrames: 1,
		}),
		...checkExpectations(media, {
			durationSec: docSec,
			withinFrames: 1,
			durationOf: "video",
		}),
	);
	if (size !== SHORTS_SIZE)
		problems.push(`the document canvas is ${size}, not ${SHORTS_SIZE}`);
	if (media.audioDurationSec === null) problems.push("no audio duration");
	else if (Math.abs(media.audioDurationSec - docSec) > 1 / fps + 1e-9)
		problems.push(
			`audio duration ${media.audioDurationSec}s is more than one frame from ${docSec}s`,
		);
	const worstDelta = Math.max(
		...[media.durationSec, media.videoDurationSec, media.audioDurationSec]
			.filter((x): x is number => x !== null)
			.map((x) => Math.abs(x - docSec)),
	);

	// 3. True peak.
	const peaks = await Promise.all(exports.map((f) => truePeakDbtp(f)));
	const peak = Math.max(...peaks);
	if (peak > DEFAULT_CEILING_DBTP)
		problems.push(
			`true peak ${peak} dBTP is above ${DEFAULT_CEILING_DBTP} dBTP`,
		);

	// 4. Frames vs the preview.
	const sources = exportSources(doc, (m) => projectFile(o.project, m));
	const fonts = fontDirs(o.project);
	const previews: string[] = [];
	for (const n of [1, 2]) {
		const out = join(o.work, `preview-${n}.mkv`);
		await renderFrames({
			doc,
			sources: sources.visual,
			fontDirs: fonts,
			mode: "preview",
			kind: "lossless",
			out,
			workDir: join(o.work, `render-preview-${n}`),
		});
		previews.push(out);
	}
	const controls: Record<string, string> = {};
	const faults = {
		late: { late_frames: 1 },
		shift: { shift_x: 2 },
		...(Object.values(sources.visual).some((s) => s.alpha)
			? { "no-alpha": { ignore_alpha: true } }
			: {}),
	};
	for (const [name, f] of Object.entries(faults)) {
		const out = join(o.work, `control-${name}.mp4`);
		await exportVideo({
			doc,
			settings: DEFAULT_EXPORT_SETTINGS,
			sources,
			fontDirs: fonts,
			out,
			workDir: join(o.work, `render-control-${name}`),
			faults: f,
		});
		controls[name] = out;
	}
	const files: Record<string, string> = {
		"preview-1": previews[0] as string,
		"preview-2": previews[1] as string,
		"export-1": exports[0] as string,
		"export-2": exports[1] as string,
		...Object.fromEntries(
			Object.entries(controls).map(([k, v]) => [`${k}-1`, v]),
		),
	};
	const times = [
		...new Set([
			...sampleTimes(planner.frames, fps, o.count),
			...changeTimes(doc, planner.frames, fps, o.count),
		]),
	].sort((a, b) => a - b);
	const report = await measureTolerance({
		generate: async (variant, run) => {
			const f = files[`${variant}-${run}`];
			if (!f) throw new ToolError(`no file for ${variant}#${run}`);
			return f;
		},
		ext: "mp4",
		timestampsSec: times,
		base: "preview",
		equivalent: ["export"],
		controls: Object.keys(controls),
	});
	for (const p of report.pairs)
		log(
			`  ${p.role.padEnd(16)} ${p.name.padEnd(30)} PSNR ${p.summary.minPsnr} SSIM ${p.summary.minSsim} mean abs ${p.summary.maxMeanAbs} -> ${p.withinTolerance ? "within" : "outside"}`,
		);
	const t = report.tolerance;
	const exportVsPreview = Math.min(
		...report.pairs
			.filter((p) => p.role === "equivalent")
			.map((p) => p.summary.minPsnr),
	);
	if (report.rejectedGood.length > 0)
		problems.push(
			`good pairs outside the tolerance: ${report.rejectedGood.join(", ")}`,
		);
	if (report.acceptedControls.length > 0)
		problems.push(
			`broken controls inside the tolerance: ${report.acceptedControls.join(", ")}`,
		);
	if (t.minPsnr < MIN_PSNR_FLOOR_DB)
		problems.push(
			`export vs preview noise is too high: measured tolerance PSNR >= ${t.minPsnr} dB is looser than ${MIN_PSNR_FLOOR_DB} dB (AC-2)`,
		);
	const ctl = report.pairs.filter((p) => p.role === "control");
	const summary = [
		`project ${o.label}:`,
		`${media.width}x${media.height} ${media.audioCodec ?? "no audio"},`,
		`duration ${media.durationSec}s vs document ${docSec}s (worst ${round(worstDelta * fps, 3)} frames),`,
		`true peak ${peak} dBTP <= ${DEFAULT_CEILING_DBTP},`,
		`frames vs preview min PSNR ${exportVsPreview} dB within tolerance PSNR >= ${t.minPsnr} / SSIM >= ${t.minSsim} / mean abs <= ${t.maxMeanAbs} (floor ${MIN_PSNR_FLOOR_DB} dB),`,
		`controls ${ctl.filter((p) => !p.withinTolerance).length}/${ctl.length} rejected`,
	].join(" ");
	return { ok: problems.length === 0, problems, summary };
}

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: {
				project: { type: "string" },
				work: { type: "string" },
				label: { type: "string" },
				count: { type: "string" },
			},
		});
		if (!values.project || !values.work)
			throw new ToolError(
				"usage: export-check.ts --project <dir> --work <dir> [--label L] [--count N]",
			);
		const r = await checkProject({
			project: resolve(values.project),
			work: resolve(values.work),
			label: values.label ?? values.project,
			count: Number(values.count ?? 6),
		});
		for (const p of r.problems) console.error(`problem: ${p}`);
		console.log(r.ok ? r.summary : `${r.problems[0]} (${r.summary})`);
		process.exit(r.ok ? 0 : 1);
	} catch (e) {
		console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
		console.log(
			`AC-3 check could not run: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
}
