// The two cut clip producers of `reference remake` (goal reference-remake row 7, #1454), registered when this module
// is imported (remake.ts imports it). `harness` draws a free card per cut that follows the reference cut's colours and
// composition (packages/core/remake/harness.ts holds the rules and the filter; this file measures the reference
// frames and runs the pinned ffmpeg). `previz` asks the daemon's `reference.previz` job (one run for every previz cut of
// the reference) and hands back the cut's moving clip, never a held frame. Neither makes a paid call, and neither draws the captions (the remake places them as text 조각).
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	HARNESS_RULES,
	type HarnessMeasure,
	harnessBlockBox,
	harnessCardSpec,
	harnessFieldBytes,
	harnessFilter,
	harnessSampleUs,
	type Rgb,
} from "@fishcut/core/remake";
import {
	CUT_CLIP_PRODUCERS,
	type CutClip,
	type CutClipProducer,
	type CutClipRequest,
} from "./remake-clips.ts";

/** Raw rgb24 of the reference frame at `at_s`, scaled to `w`x`h` by area averaging (null: ffmpeg could not). */
function frameBytes(
	file: string,
	at_s: number,
	w: number,
	h: number,
	crop?: string,
): Uint8Array | null {
	const vf = `${crop ? `${crop},` : ""}scale=${w}:${h}:flags=area`;
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-ss",
		at_s.toFixed(3),
		"-i",
		file,
		"-frames:v",
		"1",
		"-vf",
		vf,
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-",
	]);
	const bytes = r.stdout;
	return r.exitCode === 0 && bytes.length === w * h * 3
		? new Uint8Array(bytes)
		: null;
}

/** The colours of the reference frame inside the cut: the field of cells and the area the subject block covers. */
export function measureReferenceCut(
	req: CutClipRequest,
	block: { x: number; y: number; w: number; h: number } | null,
): HarnessMeasure | null {
	const { cols, rows } = HARNESS_RULES.field;
	const at_s = harnessSampleUs(req.cut.start_us, req.cut.end_us) / 1e6;
	const raw = frameBytes(req.reference.file, at_s, cols, rows);
	if (!raw) return null;
	const field: Rgb[][] = [];
	for (let r = 0; r < rows; r++) {
		const row: Rgb[] = [];
		for (let c = 0; c < cols; c++) {
			const i = (r * cols + c) * 3;
			row.push([raw[i] ?? 0, raw[i + 1] ?? 0, raw[i + 2] ?? 0]);
		}
		field.push(row);
	}
	let subject: Rgb | null = null;
	if (block) {
		// the block is in canvas pixels; the reference has the same shape, so the same shares apply
		const f = (v: number, of: number) => (v / of).toFixed(4);
		const crop = `crop=iw*${f(block.w, req.canvas.width)}:ih*${f(block.h, req.canvas.height)}:iw*${f(block.x, req.canvas.width)}:ih*${f(block.y, req.canvas.height)}`;
		const px = frameBytes(req.reference.file, at_s, 1, 1, crop);
		if (px) subject = [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0];
	}
	return { field, subject };
}

export const harnessProducer: CutClipProducer = async (req) => {
	const block = harnessBlockBox(req.shot, req.canvas);
	const measure = measureReferenceCut(req, block);
	if (!measure) return null;
	const spec = harnessCardSpec({
		shot: req.shot,
		measure,
		start_us: req.cut.start_us,
		end_us: req.cut.end_us,
		canvas: {
			width: req.canvas.width,
			height: req.canvas.height,
			fps: req.canvas.fps ? req.canvas.fps.num / req.canvas.fps.den : 30,
		},
	});
	mkdirSync(req.workDir, { recursive: true });
	const out = join(req.workDir, "harness.mp4");
	const r = Bun.spawnSync(
		[
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-s",
			`${HARNESS_RULES.field.cols}x${HARNESS_RULES.field.rows}`,
			"-i",
			"-",
			"-vf",
			harnessFilter(spec),
			"-frames:v",
			String(spec.frames),
			"-r",
			String(spec.fps),
			"-c:v",
			"libx264",
			"-crf",
			String(HARNESS_RULES.crf),
			"-pix_fmt",
			"yuv420p",
			"-movflags",
			"+faststart",
			out,
		],
		{ stdin: harnessFieldBytes(spec) },
	);
	if (r.exitCode !== 0 || !existsSync(out)) return null;
	return { file: out, kind: "video", producer: "fishcut-harness" };
};

/** The fps the previz clips are drawn at: the remake canvas's, so a clip's frames are the cut's frames. */
function previzFps(req: CutClipRequest): number {
	return req.canvas.fps
		? req.canvas.fps.num / req.canvas.fps.den
		: (req.reference.fps ?? 30);
}

/**
 * One `reference.previz` job per reference and set of shots: the first previz cut asks for every previz cut of the
 * remake (`req.siblings`), so the studio starts once and the frames are read once; the others take their clip from
 * the same run.
 */
const previzRuns = new Map<
	string,
	ReturnType<NonNullable<CutClipRequest["runJob"]>>
>();

export const previzProducer: CutClipProducer = async (req) => {
	if (!req.runJob || !req.referenceId || !req.sourceProjectDir) return null;
	const shots = [...new Set([req.shot.id, ...(req.siblings ?? [])])].sort();
	const fps = previzFps(req);
	const key = JSON.stringify([
		req.runToken ?? req.workDir,
		req.sourceProjectDir,
		req.referenceId,
		fps,
		shots,
	]);
	let run = previzRuns.get(key);
	if (!run) {
		run = req.runJob("reference.previz", {
			reference_id: req.referenceId,
			shots,
			fps,
		});
		previzRuns.set(key, run);
	}
	const done = await run;
	if (!done.ok) {
		previzRuns.delete(key);
		req.log?.(`previz ${req.shot.id}: ${done.why}`);
		return null;
	}
	const cuts = done.result.cuts as
		| {
				shot_id: string;
				file: string;
				frames: number;
				plan?: { motion?: unknown };
				wrist_travel?: unknown;
		  }[]
		| undefined;
	const hit = cuts?.find((c) => c.shot_id === req.shot.id);
	if (!hit) return null;
	const file = resolve(req.sourceProjectDir, hit.file);
	if (!existsSync(file)) return null;
	// a clip shorter than its cut is an error, not a held last frame
	const need = Math.round(((req.cut.end_us - req.cut.start_us) * fps) / 1e6);
	if (hit.frames < need) {
		req.log?.(
			`previz ${req.shot.id}: the clip has ${hit.frames} frames, the cut ${need}`,
		);
		return null;
	}
	return {
		file,
		kind: "video",
		producer: "cozyclay-previz",
		facts: {
			track_motion: hit.plan?.motion ?? null,
			wrist_travel: hit.wrist_travel ?? null,
		},
	} satisfies CutClip;
};

CUT_CLIP_PRODUCERS.harness = harnessProducer;
CUT_CLIP_PRODUCERS.previz = previzProducer;
