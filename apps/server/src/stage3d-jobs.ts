// 3D stage job types (daemon side). The daemon reads a 3D stage file from the project folder (a kit cuts file,
// packages/core/providers/visual/stage3d/README.md), never hands the document to a provider, and turns each rendered cut into one
// asset and one segment:
//   visual3d.render          one system entry places a placeholder asset + segment per cut (back to back on
//                            a visual track), the worker renders every cut through the VisualStage3d provider into
//                            <project>/media/3d/<run>/<cut>.webm, and each finished cut goes in through
//                            history.writeBack (video, has_alpha, sha256 locator, provenance with the cut)
//   visual3d.regenerate_cut  다시 만들기: the segment points at a new placeholder (asset.replace keeps what a person
//                            edited: trims, position, volume), the worker renders that one cut again, and
//                            writeBack puts the new clip into the same segment. The cut is the asset's cut, then
//                            params.cut, then the person's kit choices on the segment (stage3d_cut, #837), which stay
//                            on the segment; a kit cut is checked by the kit before the placeholder goes in
// Every rendered cut has a cache key (stage3dCutKey: model, 3D stage, cut, the kit files it uses): the worker keeps
// each clip under its key and uses it again instead of rendering the same input twice (#837). A regenerate of the
// very cut its clip already is renders fresh (reuse: false): that is a request to draw it again.
//   visual3d.overlap         the overlap check of a toon3d 3D stage file (no render, no document change):
//                            bodies, props and set passing into each other, arms past their joint limits
// The worker side is stage3d-work.ts. Providers and models come from @fishcut/core/providers.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Command } from "@fishcut/core/commands";
import { effectiveStage3dCut } from "@fishcut/core/commands";
import {
	createAsset,
	findAsset,
	findSegment,
	newId,
	type Provenance,
} from "@fishcut/core/document";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	framesToUs,
	isCutId,
	isKitModel,
	kitCutsProblem,
	loadStage3dKit,
	type ModelEntry,
	type ProviderSet,
	type Stage3dCut,
	type Stage3dKit,
	type Stage3dResult,
	stage3dCutKey,
	stage3dOutline,
} from "@fishcut/core/providers";
import { readText } from "@fishcut/core/skill-file";
import { frameMainTrackId } from "@fishcut/core/templates";
import { apiError, badParams, notFound } from "./errors.ts";
import {
	atUs,
	inside,
	only,
	outputInside,
	pickModel,
	placeholderRefused,
	realInside,
	str,
} from "./job-params.ts";
import type { JobType, PreparedJob } from "./jobs.ts";
import type { Project } from "./project.ts";
import {
	bindScene,
	readScene,
	recordedSkill,
	SKILL_RENDERER,
	selectSkill,
} from "./skill-renderer/scene.ts";

type Obj = { readonly [key: string]: Json };

/** Previz uses the same capability, but opaque MP4s and a different scene schema. */
function clipModel(set: ProviderSet, id: string | undefined): ModelEntry {
	const model = pickModel(set, CAPABILITIES.visualStage3d, id);
	if (
		model.params.alpha === false ||
		(model.params.stage3d_file !== undefined &&
			!isKitModel(model) &&
			model.id !== SKILL_RENDERER)
	)
		throw badParams("params.model must render kit cuts as alpha WebM");
	return model;
}

function runFolder(project: Project): string {
	const rel = `media/3d/${newId("run")}`;
	outputInside(project, join(project.dir, rel));
	return rel;
}

/** The 3D stage file named by params.cuts, read and checked (a portable path inside the project). */
function readStage3d(project: Project, path: string, bounded = false): Obj {
	const file = inside(project, path, "cuts");
	if (!existsSync(file) || !statSync(file).isFile())
		throw notFound(`${path} does not exist in the project`);
	realInside(project, file, "params.cuts");
	let stage3d: unknown;
	try {
		stage3d = JSON.parse(bounded ? readText(file) : readFileSync(file, "utf8"));
	} catch (error) {
		throw badParams(`${path} is not JSON: ${(error as Error).message}`);
	}
	checkOutline(stage3d, path);
	return stage3d as Obj;
}

function checkOutline(stage3d: unknown, where: string) {
	try {
		return stage3dOutline(stage3d);
	} catch (error) {
		throw badParams(`${where}: ${(error as Error).message}`);
	}
}

/** Everything of the 3D stage but its cut list: what a single cut needs to render again. */
function stage3dBase(stage3d: Obj): Obj {
	const { cuts: _cuts, ...rest } = stage3d;
	return rest;
}

/** Daemon jobs never load project code, including for an approved skill. */
function checkKit(stage3d: Obj, model: ModelEntry): void {
	if ("modules" in stage3d)
		throw apiError(
			400,
			"bad_cut",
			"3D jobs cannot load project module folders",
		);
	if (!isKitModel(model)) return;
	const problem = kitCutsProblem(stage3d);
	if (problem)
		throw apiError(400, "bad_cut", `the 3D kit refuses the cut: ${problem}`);
}

interface CutSlot {
	readonly placeholderId: string;
	readonly segmentId: string;
	readonly provenance: Provenance;
}

/** finish(): one writeBack per rendered cut, into the slot its placeholder holds. */
function finishCuts(
	slots: ReadonlyMap<string, CutSlot>,
	rel: string,
	project: Project,
	raw: Json,
	jobId: string,
): Json {
	const result = raw as unknown as Stage3dResult;
	const done: Json[] = [];
	for (const cut of result.cuts as Stage3dCut[]) {
		const slot = slots.get(cut.id);
		if (!slot)
			throw new Error(
				`the provider returned cut "${cut.id}" that was not asked for`,
			);
		// slots only hold ids that passed stage3dOutline, but the path is checked on its own too: a portable path
		// that resolves inside this run's output folder, and the provider's file is exactly that file
		if (!isCutId(cut.id))
			throw new Error(`cut id ${JSON.stringify(cut.id)} is not a valid cut id`);
		const path = `${rel}/${cut.id}.webm`;
		const outDir = resolve(project.dir, rel);
		const target = resolve(project.dir, path);
		if (!isPortablePath(path) || relative(outDir, target) !== `${cut.id}.webm`)
			throw new Error(`cut ${cut.id} would leave ${rel}`);
		if (
			typeof cut.file !== "string" ||
			resolve(cut.file) !== target ||
			!existsSync(target)
		)
			throw new Error(`cut ${cut.id} was written to ${cut.file}, not ${path}`);
		realInside(project, target, path);
		const asset = createAsset(project.runner.kinds, {
			kind: "video",
			name: cut.id,
			source: { root: "project", path, sha256: cut.sha256, bytes: cut.bytes },
			provenance: {
				...slot.provenance,
				params: { ...slot.provenance.params, render_recipe: cut.recipe },
				job_id: jobId,
			},
			props: {
				duration_us: cut.duration_us,
				width: cut.w,
				height: cut.h,
				has_alpha: cut.alpha,
				has_audio: false,
			},
		});
		const written = project.writeBack(slot.placeholderId, asset, {
			duration_us: cut.duration_us,
			source: { in_us: 0, out_us: cut.duration_us },
		});
		done.push({
			cut_id: cut.id,
			segment_id: slot.segmentId,
			asset_id: asset.id,
			path,
			alpha: cut.alpha,
			duration_us: cut.duration_us,
			write_back: written,
		});
	}
	const missing = [...slots.keys()].filter(
		(id) => !result.cuts.some((c) => c.id === id),
	);
	if (missing.length > 0)
		throw new Error(`the provider returned no clip for ${missing.join(", ")}`);
	return { cuts: done, folder: rel };
}

function cutProvenance(
	key: string,
	model: ModelEntry,
	stage3dPath: string,
	frame: Obj,
	cut: Obj,
): Provenance {
	return {
		provider: model.served_by,
		recipe_hash: key,
		params: { model: model.id, stage3d_path: stage3dPath, stage3d: frame, cut },
	};
}

export function visual3dRenderJob(set: ProviderSet, dataDir?: string): JobType {
	return {
		type: "visual3d.render",
		description:
			"Render a 3D stage into one alpha video asset and segment per cut (params: cuts or installed scene, model?, skill? (the installed skill that draws, default: the document's frame), track_id?, at_us?)",
		prepare(project, params, request): PreparedJob {
			only(params, ["cuts", "scene", "skill", "model", "track_id", "at_us"]);
			const path = str(params, "cuts");
			const scene = str(params, "scene");
			const skill = str(params, "skill");
			if (!!path === !!scene)
				throw badParams(
					"Supply either params.cuts (a stage3d file in the project) or params.scene (an installed skill scene).",
				);
			const model = clipModel(set, str(params, "model"));
			if (skill && model.id !== SKILL_RENDERER)
				throw badParams("params.skill requires the skill-renderer model.");
			const selection =
				model.id === SKILL_RENDERER
					? selectSkill(dataDir, request.local, skill, project.doc.frame)
					: undefined;
			const installed =
				scene && selection ? readScene(selection, scene) : undefined;
			const stage3dPath = installed?.path ?? path;
			if (!stage3dPath)
				throw badParams("params.scene requires the skill-renderer model.");
			const input = installed
				? installed.stage
				: readStage3d(project, stage3dPath, !!selection);
			const outline = checkOutline(input, stage3dPath);
			const stage3d = selection ? bindScene(selection, input) : input;
			checkKit(stage3d, model);
			const kit = isKitModel(model) ? loadStage3dKit() : undefined;
			const frame = stage3dBase(stage3d);
			const at = atUs(params);
			const commands: Command[] = [];
			// a skill's own video takes the cuts on its screen track; in another video they go on a track above, like any 3D cut
			let trackId =
				str(params, "track_id") ??
				(selection?.name === project.doc.frame && project.doc.template_snapshot
					? frameMainTrackId(project.doc.template_snapshot.frame)
					: undefined);
			if (trackId) {
				const track = project.doc.tracks.find((t) => t.id === trackId);
				if (track?.type !== "visual")
					throw notFound(`no visual track "${trackId}"`);
			} else {
				trackId = newId("trk");
				commands.push({
					type: "track.add",
					params: { id: trackId, type: "visual", name: "3D" },
				});
			}
			const rel = runFolder(project);
			const keys: Record<string, string> = Object.create(null);
			const slots = new Map<string, CutSlot>();
			let t = at;
			for (const c of outline.cuts) {
				const cut = (stage3d.cuts as Obj[]).find((x) => x.id === c.id) as Obj;
				const key = stage3dCutKey({ model, frame, cut, kit });
				keys[c.id] = key;
				const provenance = cutProvenance(key, model, stage3dPath, frame, cut);
				const placeholderId = newId("asset");
				const segmentId = newId("seg");
				const duration = framesToUs(c.frames, outline.fps);
				commands.push({
					type: "segment.add",
					params: {
						track_id: trackId,
						id: segmentId,
						asset: {
							id: placeholderId,
							kind: "placeholder",
							name: c.id,
							provenance: provenance as unknown as Json,
							props: {
								for_kind: "video",
								label: c.id,
								expected_duration_us: duration,
							},
						},
						at_us: t,
						duration_us: duration,
					},
				});
				slots.set(c.id, { placeholderId, segmentId, provenance });
				t += duration;
			}
			const applied = project.apply({
				commands,
				actor: "system",
				label: "3D 무대 시작",
			});
			if (!applied.ok)
				throw placeholderRefused("3D cut placeholders", applied.errors);
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					stage3d,
					only: [],
					project_dir: project.dir,
					rel,
					keys,
				},
				finish: (target, raw, job) => ({
					track_id: trackId,
					...(finishCuts(slots, rel, target, raw, job.id) as Obj),
				}),
			};
		},
	};
}

export function visual3dRegenerateJob(
	set: ProviderSet,
	dataDir?: string,
): JobType {
	return {
		type: "visual3d.regenerate_cut",
		description:
			"다시 만들기: render one 3D cut again into the same segment, keeping the person's trims, position and volume and their kit choices (segment.stage3d_cut, set with stage3d.set_cut); the current input renders fresh (params: segment_id, model? compatible renderer, cut? fields to change, e.g. {seed: 2})",
		prepare(project, params, request): PreparedJob {
			only(params, ["segment_id", "cut", "model"]);
			const segmentId = str(params, "segment_id");
			if (!segmentId) throw badParams("params.segment_id is required");
			const segment = findSegment(project.doc, segmentId)?.segment;
			if (!segment) throw notFound(`segment "${segmentId}" does not exist`);
			const asset = findAsset(project.doc, segment.asset_id);
			const made = asset?.provenance;
			if (asset?.kind === "placeholder")
				throw apiError(
					409,
					"busy",
					`segment "${segmentId}" is still rendering`,
					{ retryable: true },
				);
			const cutBefore = made?.params?.cut;
			const frame = made?.params?.stage3d;
			if (
				!made ||
				typeof cutBefore !== "object" ||
				cutBefore === null ||
				Array.isArray(cutBefore) ||
				typeof frame !== "object" ||
				frame === null ||
				Array.isArray(frame)
			)
				throw apiError(
					422,
					"not_a_stage3d_cut",
					`segment "${segmentId}" was not made by a 3D stage job`,
				);
			const modelId = made.params?.model;
			const recorded =
				typeof modelId === "string"
					? modelId
					: made.provider === "blender-unity" ||
							made.provider === "3d.blender-unity"
						? "blocks-kit"
						: undefined;
			const model = clipModel(set, str(params, "model") ?? recorded);
			if ((recorded === SKILL_RENDERER) !== (model.id === SKILL_RENDERER))
				throw apiError(
					400,
					"bad_cut",
					"Skill cuts cannot switch to or from a different renderer.",
				);
			const change = params.cut ?? {};
			if (
				typeof change !== "object" ||
				change === null ||
				Array.isArray(change)
			)
				throw badParams("params.cut must be an object of cut fields");
			if ("id" in change)
				throw badParams("params.cut cannot change the cut id");
			// the person's kit choices (stage3d.set_cut) go over what made the clip and over params.cut
			const kit: Stage3dKit | undefined = isKitModel(model)
				? loadStage3dKit()
				: undefined;
			const cut = effectiveStage3dCut(
				{ ...(cutBefore as Obj), ...(change as Obj) },
				model.id === SKILL_RENDERER ? undefined : segment.stage3d_cut,
				kit,
			);
			const stage3d = { ...(frame as Obj), cuts: [cut] };
			checkOutline(stage3d, "the regenerated cut");
			if (model.id === SKILL_RENDERER)
				bindScene(
					selectSkill(
						dataDir,
						request.local,
						recordedSkill(stage3d),
						project.doc.frame,
					),
					stage3d,
					true,
				);
			// the kit's own check (module ids, values, combinations) before a placeholder replaces the clip
			checkKit(stage3d, model);
			const key = stage3dCutKey({ model, frame: frame as Obj, cut, kit });
			const rel = runFolder(project);
			const stage3dPath =
				typeof made.params?.stage3d_path === "string"
					? made.params.stage3d_path
					: "";
			const provenance = cutProvenance(
				key,
				model,
				stage3dPath,
				frame as Obj,
				cut,
			);
			const placeholderId = newId("asset");
			const applied = project.apply({
				commands: [
					// regenerating in place: the segment keeps its trims, so the placeholder claims no length
					{
						type: "asset.add",
						params: {
							id: placeholderId,
							kind: "placeholder",
							name: String(cut.id),
							provenance: provenance as unknown as Json,
							props: { for_kind: "video", label: String(cut.id) },
						},
					},
					{
						type: "asset.replace",
						params: { segment_id: segmentId, asset_id: placeholderId },
					},
				],
				actor: "system",
				label: "3D 컷 다시 만들기",
			});
			if (!applied.ok)
				throw placeholderRefused("regenerate placeholder", applied.errors);
			const slots = new Map([
				[String(cut.id), { placeholderId, segmentId, provenance }],
			]);
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					stage3d: stage3d as unknown as Json,
					only: [String(cut.id)],
					project_dir: project.dir,
					rel,
					keys: { [String(cut.id)]: key },
					// a clip kept under the key is used again only when the input changed: asked to make the very cut the
					// clip already is, the person (or agent) wants it drawn again (the inspector sends nothing then: its
					// 다시 만들기 is off while nothing changed)
					reuse: key !== made.recipe_hash,
				},
				finish: (target, raw, job) =>
					finishCuts(slots, rel, target, raw, job.id),
			};
		},
	};
}

/**
 * visual3d.overlap (#411): the overlap check of a toon3d 3D stage file in the project, with no render and no
 * document change. The worker runs the existing check on the file where it is (an overlap.json beside it adds rules) and
 * the job's result is the report: {ok, fails, cuts}.
 */
export const visual3dOverlapJob: JobType = {
	type: "visual3d.overlap",
	description:
		"Check a toon3d 3D stage file for bodies, props and set passing into each other and arms past their joint limits, with no render (params: cuts, only? cut ids, step?); the result is {ok, fails, cuts} and the document does not change",
	prepare(project, params): PreparedJob {
		only(params, ["cuts", "only", "step"]);
		const stage3dPath = str(params, "cuts");
		if (!stage3dPath)
			throw badParams(
				"params.cuts is required (a stage3d file in the project)",
			);
		const stage3d = readStage3d(project, stage3dPath);
		const ids = new Set(
			checkOutline(stage3d, stage3dPath).cuts.map((c) => c.id),
		);
		const pick = params.only ?? [];
		if (!Array.isArray(pick) || !pick.every((x) => typeof x === "string"))
			throw badParams("params.only must be a list of cut ids");
		const unknown = (pick as string[]).filter((id) => !ids.has(id));
		if (unknown.length > 0)
			throw badParams(`${stage3dPath} has no cut ${unknown.join(", ")}`);
		const step = params.step;
		if (
			step !== undefined &&
			(typeof step !== "number" || !Number.isSafeInteger(step) || step < 1)
		)
			throw badParams("params.step must be a positive integer");
		return {
			worker: {
				file: resolve(project.dir, stage3dPath),
				only: pick,
				...(step !== undefined ? { step } : {}),
			},
			requiresOpenProject: false,
			finish: (_target, raw) => ({ cuts_file: stage3dPath, ...(raw as Obj) }),
		};
	},
};

export function stage3dJobTypes(set: ProviderSet, dataDir?: string): JobType[] {
	return [
		visual3dRenderJob(set, dataDir),
		visual3dRegenerateJob(set, dataDir),
		visual3dOverlapJob,
	];
}
