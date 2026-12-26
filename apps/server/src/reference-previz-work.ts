// 프리비즈 worker (worker process side of reference-previz-jobs.ts, #1438, #1588). Reads every frame of the chosen
// shots of the reference video (reference/previz-track-job.ts: MediaPipe pose, hands and face, object boxes; cached),
// builds one moving CozyClay scene per shot from its track (reference/previz-motion.ts), lets the cozyclay provider draw
// them into `<project>/<out>/clips/<shot id>.mp4`, reads every clip back with ffprobe (size and counted frames) and
// refuses a clip that does not hold the shot's frame count, then writes `previz.json` (scene plan, the rig's fallback
// rung and how far the drawn wrists land from the measured ones, per shot). A shot whose frames cannot be read fails
// the job: no shot is drawn as a still scene. The worker never sees the document.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	loadProviders,
	previzFps,
	previzFrames,
	previzMotionStage,
	probeClip,
	readAnalysisRecord,
	selectPrevizShots,
	trackPrevizCuts,
	type VisualStage3d,
} from "@fishcut/core/providers";
import { openBundleInWorker } from "./analysis-bundle.ts";
import { inProviderWorkDir, providerRun } from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

/** What the program side reports per cut beyond the clip (stage3d/cozyclay/previz_job.py `render_cut`). */
interface PrevizCheck {
	readonly bone: string;
	readonly frame: number;
	readonly want: readonly [number, number];
	readonly got: readonly [number, number] | null;
	readonly err: number | null;
}
interface PrevizCutFacts {
	readonly rung?: { readonly [character: string]: number };
	readonly checks?: readonly PrevizCheck[];
}

/** How far the measured wrists travel over the checked frames and how far the drawn ones do (picture widths). */
export function wristTravel(checks: readonly PrevizCheck[]): {
	readonly track: number;
	readonly drawn: number;
} {
	const byBone = new Map<string, PrevizCheck[]>();
	for (const c of checks)
		byBone.set(c.bone, [...(byBone.get(c.bone) ?? []), c]);
	let track = 0;
	let drawn = 0;
	for (const list of byBone.values()) {
		const s = [...list].sort((a, b) => a.frame - b.frame);
		for (let i = 1; i < s.length; i++) {
			const a = s[i - 1] as PrevizCheck;
			const b = s[i] as PrevizCheck;
			track += Math.hypot(b.want[0] - a.want[0], b.want[1] - a.want[1]);
			if (a.got && b.got)
				drawn += Math.hypot(b.got[0] - a.got[0], b.got[1] - a.got[1]);
		}
	}
	const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
	return { track: r4(track), drawn: r4(drawn) };
}

const median = (xs: readonly number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length ? (s[Math.floor((s.length - 1) / 2)] ?? null) : null;
};

export const referencePrevizWorker: WorkerJob = {
	type: "reference.previz",
	async run(params, ctx) {
		const set = loadProviders();
		const bundle = openBundleInWorker(String(params.bundle_dir));
		const record = readAnalysisRecord(bundle);
		if (!record) throw new Error(`no rea-video 분석 묶음 in ${bundle}`);
		const shots = selectPrevizShots(
			record.shots,
			params.shots as (string | number)[],
		);
		const fps = previzFps(
			typeof params.fps === "number" ? params.fps : undefined,
			record.source.fps,
		);
		const model = set.catalog.pick(
			CAPABILITIES.visualStage3d,
			"ko",
			String(params.model),
		);
		if (!model) throw new Error(`unknown model ${String(params.model)}`);
		const provider = set.registry.require<VisualStage3d>(
			model.served_by,
			CAPABILITIES.visualStage3d,
		);
		ctx.progress(0.01, "프리비즈: 컷 프레임 읽기");
		const tracks = await trackPrevizCuts(
			String(params.video),
			shots.map((s) => ({
				id: s.id,
				start_us: s.start_us,
				frames: previzFrames(s.start_us, s.end_us, fps),
			})),
			{
				fps,
				cacheDir: join(ctx.dataDir, "cache", "previz"),
				signal: ctx.signal,
				progress: (f, m) => ctx.progress(0.01 + f * 0.34, `프리비즈 읽기 ${m}`),
			},
		);
		const stage = previzMotionStage(shots, tracks, {
			fps,
			beats_us: record.music?.beats_us ?? [],
		});
		const runDir = join(String(params.project_dir), String(params.out));
		const clipsDir = join(runDir, "clips");
		mkdirSync(clipsDir, { recursive: true });
		return inProviderWorkDir(ctx, "previz-", async (workDir) => {
			const result = (await provider.renderStage3d(
				{
					model,
					stage3d: stage as unknown as { [key: string]: Json },
					only: stage.cuts.map((c) => c.id),
					out: clipsDir,
					cacheDir: join(ctx.dataDir, "cache", "3d"),
				},
				{
					...providerRun(ctx, workDir, { allowPaid: false }),
					progress: (f, m) => ctx.progress(0.35 + f * 0.63, m),
				},
			)) as Awaited<ReturnType<VisualStage3d["renderStage3d"]>> & {
				readonly failed?: readonly { id: string; error: string }[];
			};
			const planned = new Map(stage.cuts.map((c) => [c.id, c]));
			const cuts = result.cuts.map((clip) => {
				const cut = planned.get(clip.id);
				if (!cut)
					throw new Error(
						`the provider returned a clip for unplanned shot ${clip.id}`,
					);
				const probed = probeClip(clip.file);
				if (
					probed.w !== stage.w ||
					probed.h !== stage.h ||
					probed.frames !== cut.frames
				)
					throw new Error(
						`${clip.id}: expected ${stage.w}x${stage.h} with ${cut.frames} frames, got ${probed.w}x${probed.h} with ${probed.frames}`,
					);
				const facts = clip as typeof clip & PrevizCutFacts;
				const errs = (facts.checks ?? [])
					.map((c) => c.err)
					.filter((e): e is number => typeof e === "number");
				return {
					shot_id: clip.id,
					method: "previz" as const,
					file: `${String(params.out)}/clips/${clip.id}.mp4`,
					frames: clip.frames,
					fps: clip.fps,
					w: clip.w,
					h: clip.h,
					duration_us: clip.duration_us,
					sha256: clip.sha256,
					bytes: clip.bytes,
					plan: cut.plan,
					rung: facts.rung ?? {},
					// picture widths between the drawn and the measured wrists, over the checked frames
					wrist_error: {
						checked: errs.length,
						median: median(errs),
						max: errs.length ? Math.max(...errs) : null,
					},
					wrist_travel: wristTravel(facts.checks ?? []),
				};
			});
			const missing = [...planned.keys()].filter(
				(id) => !cuts.some((c) => c.shot_id === id),
			);
			if (missing.length > 0) {
				const why = new Map((result.failed ?? []).map((f) => [f.id, f.error]));
				throw new Error(
					`no clip for ${missing.map((id) => (why.has(id) ? `${id} (${why.get(id)})` : id)).join(", ")}`,
				);
			}
			const report = {
				schema: "fishcut.previz-run",
				model: model.id,
				fps: stage.fps,
				cuts,
			};
			const file = join(runDir, "previz.json");
			writeFileSync(`${file}.tmp`, `${JSON.stringify(report, null, 1)}\n`);
			renameSync(`${file}.tmp`, file);
			ctx.progress(1, "프리비즈");
			return {
				...report,
				file: `${String(params.out)}/previz.json`,
			} as unknown as Json;
		});
	},
};

export const REFERENCE_PREVIZ_WORKER_JOBS: readonly WorkerJob[] = [
	referencePrevizWorker,
];
