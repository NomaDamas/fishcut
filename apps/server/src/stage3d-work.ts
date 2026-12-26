// 3D stage worker jobs (worker process side of stage3d-jobs.ts). A 3D stage and a cut list in, clips and plain JSON
// out; the worker never sees the document. Providers are built the same way the daemon built them.
// Clip cache (#837): params.keys gives each cut its cache key (stage3dCutKey). A cut whose key has a clip in
// <data>/cache/3d/clips is copied from there instead of rendered (unless params.reuse is false); every rendered cut
// with a versioned renderer is kept there.
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sha256FileSync } from "@fishcut/core/file-hash";
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	checkStage3dOverlap,
	framesToUs,
	isKitModel,
	loadStage3dKit,
	probeClip,
	type Stage3dCut,
	stage3dCutKey,
	stage3dOutline,
	type VisualStage3d,
} from "@fishcut/core/providers";
import {
	inProviderWorkDir,
	providerFailure,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import { captureRuntime, SKILL_RENDERER } from "./skill-renderer/scene.ts";
import type { WorkerJob } from "./worker.ts";

/** Check the files, including cache hits, before exposing any result in the project. */
function verifyClip(
	cut: Stage3dCut,
	dir: string,
	outline: ReturnType<typeof stage3dOutline>,
) {
	const spec = outline.cuts.find((c) => c.id === cut.id);
	const file = join(dir, `${cut.id}.webm`);
	if (
		!spec ||
		cut.file !== file ||
		!lstatSync(dir).isDirectory() ||
		!lstatSync(file).isFile() ||
		cut.w !== outline.w ||
		cut.h !== outline.h ||
		cut.frames !== spec.frames ||
		cut.fps !== outline.fps ||
		cut.duration_us !== framesToUs(spec.frames, outline.fps) ||
		cut.alpha !== true ||
		typeof cut.recipe !== "string" ||
		!cut.recipe ||
		lstatSync(file).size !== cut.bytes ||
		sha256FileSync(file) !== cut.sha256
	)
		throw new Error(`invalid 3D clip manifest for ${cut.id}`);
	const p = probeClip(file, { stage3d: true });
	if (
		p.w !== cut.w ||
		p.h !== cut.h ||
		p.frames !== cut.frames ||
		p.fps !== cut.fps
	)
		throw new Error(`3D clip ${cut.id} does not match its stage`);
}

function fromCache(
	dir: string,
	key: string,
	id: string,
	out: string,
	outline: ReturnType<typeof stage3dOutline>,
): Stage3dCut | undefined {
	const clip = join(dir, `${key}.webm`);
	const meta = join(dir, `${key}.json`);
	if (!existsSync(clip) || !existsSync(meta)) return undefined;
	try {
		const saved = JSON.parse(readFileSync(meta, "utf8"));
		if (saved.key !== key || saved.id !== id) return undefined;
		mkdirSync(out, { recursive: true });
		const file = join(out, `${id}.webm`);
		copyFileSync(clip, file, constants.COPYFILE_EXCL);
		const cut: Stage3dCut = { ...saved, file };
		verifyClip(cut, out, outline);
		return cut;
	} catch {
		return undefined;
	}
}

/** Keeps a rendered clip under its key (written to a temporary name, then renamed, so a reader never sees half). */
function intoCache(dir: string, key: string, cut: Stage3dCut): void {
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.${key}.${process.pid}`);
	copyFileSync(cut.file, `${tmp}.webm`);
	writeFileSync(`${tmp}.json`, JSON.stringify({ ...cut, key }));
	renameSync(`${tmp}.webm`, join(dir, `${key}.webm`));
	renameSync(`${tmp}.json`, join(dir, `${key}.json`));
}

function stage3dWork(type: string): WorkerJob {
	return {
		type,
		async run(params, ctx) {
			const { provider, model } = workerProvider<VisualStage3d>(
				params,
				CAPABILITIES.visualStage3d,
			);
			const stage3d = params.stage3d as { [key: string]: Json };
			const skillRenderer =
				model.id === SKILL_RENDERER
					? captureRuntime(ctx.dataDir, stage3d)
					: undefined;
			const root = realpathSync(String(params.project_dir));
			const out = join(root, String(params.rel));
			const asked = (params.only as string[]).length
				? (params.only as string[])
				: (stage3d.cuts as { id: string }[]).map((c) => c.id);
			const outline = stage3dOutline(stage3d);
			const { cuts: specs, ...frame } = stage3d;
			const keys = params.keys as Record<string, string>;
			const kit = isKitModel(model) ? loadStage3dKit() : undefined;
			// The daemon and the worker load the module separately. Refuse a different renderer snapshot.
			for (const cut of specs as Record<string, Json>[]) {
				if (
					model.served_by !== provider.id ||
					keys[String(cut.id)] !== stage3dCutKey({ model, frame, cut, kit })
				)
					throw new Error("3D renderer or kit changed after job preparation");
			}
			const version = model.params.renderer_version;
			const cacheable =
				provider.id === "blender-unity" ||
				(typeof version === "string" && version.trim() !== "");
			const clips = join(ctx.dataDir, "cache", "3d", "clips");
			return inProviderWorkDir(ctx, "stage3d-", async (workDir) => {
				const fresh = join(workDir, "render");
				const hits = join(workDir, "hits");
				const cached = new Map<string, Stage3dCut>();
				const reuse = cacheable && params.reuse !== false;
				for (const id of asked) {
					const key = keys[id];
					const hit =
						key && reuse ? fromCache(clips, key, id, hits, outline) : undefined;
					if (hit) cached.set(id, hit);
				}
				const render = asked.filter((id) => !cached.has(id));
				if (cached.size > 0)
					ctx.progress(
						render.length === 0 ? 1 : 0.05,
						`${cached.size} cut(s) from the clip cache, nothing rendered for them`,
					);
				const rendered =
					render.length === 0
						? { cuts: [] }
						: await provider.renderStage3d(
								{
									model,
									...(skillRenderer ? { skillRenderer } : {}),
									stage3d,
									only: [...render],
									out: fresh,
									cacheDir: join(ctx.dataDir, "cache", "3d", provider.id),
								},
								providerRun(ctx, workDir),
							);
				const pending = new Set(render);
				for (const cut of rendered.cuts) {
					if (!pending.delete(cut.id))
						throw new Error(`unexpected or duplicate 3D cut ${cut.id}`);
					verifyClip(cut, fresh, outline);
				}
				if (pending.size)
					throw new Error(`missing 3D cuts: ${[...pending].join(", ")}`);
				for (const cut of rendered.cuts) {
					const key = keys[cut.id];
					if (cacheable && key) intoCache(clips, key, cut);
					cached.set(cut.id, cut);
				}
				mkdirSync(out, { recursive: true });
				if (realpathSync(out) !== out)
					throw new Error("unexpected 3D output folder");
				const cuts = asked.map((id) => {
					const cut = cached.get(id);
					if (!cut) throw new Error(`missing 3D cut ${id}`);
					const file = join(out, `${id}.webm`);
					copyFileSync(cut.file, file, constants.COPYFILE_EXCL);
					return {
						...cut,
						file: join(
							String(params.project_dir),
							String(params.rel),
							`${id}.webm`,
						),
					};
				});
				return { cuts } as unknown as Json;
			});
		},
	};
}

/** visual3d.overlap: the overlap check on the cuts file where it is (no provider, no render). */
export const overlapWork: WorkerJob = {
	type: "visual3d.overlap",
	async run(params, ctx) {
		ctx.progress(0.1, "overlap check");
		try {
			const report = await checkStage3dOverlap(
				{
					file: String(params.file),
					only: (params.only as string[] | undefined) ?? [],
					...(typeof params.step === "number" ? { step: params.step } : {}),
				},
				{ signal: ctx.signal },
			);
			return report as unknown as Json;
		} catch (error) {
			providerFailure(error);
		}
	},
};

export const STAGE3D_WORKER_JOBS: readonly WorkerJob[] = [
	stage3dWork("visual3d.render"),
	stage3dWork("visual3d.regenerate_cut"),
	overlapWork,
];
