// Jobs that turn a video segment's asset range into a new video asset and point the segment at it, as one system
// history entry (asset.replace + segment.set_source), so undo brings the old asset back (docs/glossary.md, #1169):
//   video.process            영상 처리: an ffmpeg filter (손떨림 보정, 노이즈 감소, 깜박임 제거, 광학 흐름), no provider
//   video.remove_background  자동 배경 제거: a `background_removal` model (shipped: apple-vision, macOS Vision)
//   video.ai_edit            AI 영상 편집: a `video_ai_edit` model that serves the edit; none ships, so `no_provider`
// The lists are packages/core/protocol/video-edits.ts. The worker side is video-edit-work.ts; it gets a file path and
// a range, never the document.
import {
	type Asset,
	findAsset,
	findSegment,
	originParams,
	type Segment,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { averageSpeed, hasSpeedCurve } from "@fishcut/core/planner";
import {
	AI_EDITS,
	aiEdit,
	VIDEO_EDIT_LABELS,
	VIDEO_PROCESSES,
	videoProcess,
} from "@fishcut/core/protocol/video-edits";
import {
	ApiProvider,
	CAPABILITIES,
	type ModelEntry,
	modelEdits,
	type ProviderSet,
} from "@fishcut/core/providers";
import { apiError, badParams, notFound } from "./errors.ts";
import { jsonHash } from "./generated-asset.ts";
import type { ImportedMedia } from "./import-file.ts";
import { assetFile, only, requireJobProvider } from "./job-params.ts";
import type { JobType, ProjectJobFinish } from "./jobs.ts";
import type { Project } from "./project.ts";

/** What the worker answers (video-edit-work.ts), plain data. */
export type EditedVideo = ImportedMedia;

interface VideoTarget {
	readonly segment: Segment & {
		readonly source: { in_us: number; out_us: number };
	};
	readonly asset: Asset;
	readonly file: string;
}

/** The video segment a job edits and the file of its asset, in the project folder. */
function videoTarget(
	project: Project,
	segmentId: Json | undefined,
): VideoTarget {
	if (typeof segmentId !== "string" || segmentId === "")
		throw badParams("params.segment_id is required");
	const segment = findSegment(project.doc, segmentId)?.segment;
	if (!segment) throw notFound(`segment "${segmentId}" does not exist`);
	const asset = findAsset(project.doc, segment.asset_id);
	if (asset?.kind !== "video" || !segment.source)
		throw apiError(
			422,
			"not_video",
			`segment "${segmentId}" does not play a video file`,
		);
	const { file } = assetFile(project, asset);
	return { segment: segment as VideoTarget["segment"], asset, file };
}

/**
 * The common finish: the new file becomes the segment's asset (kept edits, new provenance) and the segment plays
 * `0..source_us` of it, in one system history entry labelled `label`.
 */
function finishWith(
	t: VideoTarget,
	label: string,
	name: string,
	provenance: {
		provider: string;
		recipe_hash: string;
		params: { [k: string]: Json };
	},
	sourceUs: number,
	keepLength = false,
): ProjectJobFinish {
	return (target, raw, job) => {
		const got = raw as unknown as EditedVideo;
		const m = got.metadata;
		const applied = target.apply({
			commands: [
				{
					type: "asset.replace",
					params: {
						segment_id: t.segment.id,
						asset: {
							kind: "video",
							name,
							source: {
								root: "project",
								path: got.path,
								sha256: got.sha256,
								bytes: got.bytes,
							},
							provenance: {
								...provenance,
								params: { ...provenance.params, ...originParams(t.asset) },
								job_id: job.id,
							},
							props: {
								duration_us: m.duration_us ?? sourceUs,
								width: m.width ?? 1,
								height: m.height ?? 1,
								...(m.has_alpha ? { has_alpha: true } : {}),
								...(m.has_audio === false ? { has_audio: false } : {}),
							},
						},
					},
				},
				// the result holds only the range: time 0 of the new file is the old in-point
				{
					type: "segment.set_source",
					params: {
						segment_id: t.segment.id,
						in_us: 0,
						out_us: Math.min(sourceUs, m.duration_us ?? sourceUs),
						// a slowed segment's made file already plays at its pace: the length stays, at 1x
						...(keepLength ? { duration_us: t.segment.duration_us } : {}),
					},
				},
			],
			actor: "system",
			label,
		});
		if (!applied.ok)
			throw new Error(
				`${label} rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
			);
		return {
			segment_id: t.segment.id,
			path: got.path,
			entry: (applied.entry ?? null) as unknown as Json,
		};
	};
}

export function videoProcessJob(): JobType {
	return {
		type: "video.process",
		description: `영상 처리: run an ffmpeg filter on a video segment's asset range and point the segment at the result, one history entry (params: segment_id, process: ${VIDEO_PROCESSES.map((p) => p.id).join(" | ")})`,
		prepare(project, params) {
			only(params, ["segment_id", "process"]);
			const t = videoTarget(project, params.segment_id);
			const process = videoProcess(String(params.process ?? ""));
			if (!process)
				throw badParams(
					`params.process must be one of ${VIDEO_PROCESSES.map((p) => p.id).join(", ")}`,
				);
			const span = t.segment.source.out_us - t.segment.source.in_us;
			const speed = averageSpeed(t.segment);
			if (process.slowed && speed >= 1)
				throw apiError(
					422,
					"not_slowed",
					`${process.label} makes the in-between frames of a slowed segment; this one plays at ${speed.toFixed(2)}x`,
				);
			if (process.slowed && hasSpeedCurve(t.segment))
				throw apiError(
					422,
					"speed_curve",
					`${process.label} needs one constant speed; this segment has a speed curve`,
				);
			const fps = project.doc.canvas.fps;
			// 광학 흐름's result plays at 1x for the segment's length; the others keep the range's length
			const sourceUs = process.slowed ? t.segment.duration_us : span;
			const name = `${t.asset.name ?? t.asset.id} (${process.label})`;
			const source = t.asset.source as NonNullable<Asset["source"]>;
			return {
				worker: {
					media: t.file,
					in_us: t.segment.source.in_us,
					out_us: t.segment.source.out_us,
					process: process.id,
					// The worker stretches these rounded file endpoints to the exact output duration.
					speed: span / t.segment.duration_us,
					fps: `${fps.num}/${fps.den}`,
					name,
					project_dir: project.dir,
				},
				finish: finishWith(
					t,
					`${VIDEO_EDIT_LABELS.process}: ${process.label}`,
					name,
					{
						provider: "ffmpeg",
						recipe_hash: jsonHash({
							process: process.id,
							filter: process.filter,
							from: source.sha256,
							in_us: t.segment.source.in_us,
							out_us: t.segment.source.out_us,
							...(process.slowed ? { duration_us: t.segment.duration_us } : {}),
						}),
						params: { process: process.id, from_asset: t.asset.id },
					},
					sourceUs,
					process.slowed,
				),
			};
		},
	};
}

/** A model of `capability` (the one named, else the first that `fits`) whose provider is registered and ready. */
function pickModel(
	set: ProviderSet,
	capability: string,
	modelId: Json | undefined,
	fits: (m: ModelEntry) => boolean,
	what: string,
): { model: ModelEntry; paid: boolean } {
	if (modelId !== undefined && typeof modelId !== "string")
		throw badParams("params.model must be a model id");
	const models = set.catalog.forCapability(capability).filter(fits);
	if (models.length === 0)
		throw apiError(
			400,
			"no_provider",
			`no ${capability} model for ${what} is registered; a provider module adds one`,
		);
	const model =
		modelId !== undefined ? models.find((m) => m.id === modelId) : models[0];
	if (!model)
		throw apiError(
			400,
			"unknown_model",
			`"${String(modelId)}" is not a ${capability} model for ${what}`,
		);
	requireJobProvider(set, model.served_by, capability);
	const provider = set.registry.get(model.served_by);
	if (provider instanceof ApiProvider && !provider.keyPresent())
		throw apiError(
			400,
			"key_missing",
			`model "${model.id}" needs ${provider.keyName}`,
		);
	return { model, paid: provider instanceof ApiProvider };
}

export function removeBackgroundJob(set: ProviderSet): JobType {
	return {
		type: "video.remove_background",
		description:
			"자동 배경 제거: keep the foreground of a video segment's asset range on a transparent background (a background_removal model, shipped: macOS Vision) and point the segment at the result, one history entry (params: segment_id, model?)",
		prepare(project, params) {
			only(params, ["segment_id", "model"]);
			const t = videoTarget(project, params.segment_id);
			const { model, paid } = pickModel(
				set,
				CAPABILITIES.backgroundRemoval,
				params.model,
				() => true,
				VIDEO_EDIT_LABELS.background,
			);
			const span = t.segment.source.out_us - t.segment.source.in_us;
			const name = `${t.asset.name ?? t.asset.id} (${VIDEO_EDIT_LABELS.background})`;
			const source = t.asset.source as NonNullable<Asset["source"]>;
			return {
				worker: {
					capability: CAPABILITIES.backgroundRemoval,
					provider: model.served_by,
					model: model.id,
					media: t.file,
					in_us: t.segment.source.in_us,
					out_us: t.segment.source.out_us,
					name,
					allow_paid: paid,
					project_dir: project.dir,
				},
				finish: finishWith(
					t,
					VIDEO_EDIT_LABELS.background,
					name,
					{
						provider: model.served_by,
						recipe_hash: jsonHash({
							model: model.id,
							from: source.sha256,
							in_us: t.segment.source.in_us,
							out_us: t.segment.source.out_us,
						}),
						params: { model: model.id, from_asset: t.asset.id },
					},
					span,
				),
			};
		},
	};
}

export function aiEditJob(set: ProviderSet): JobType {
	return {
		type: "video.ai_edit",
		description: `AI 영상 편집: edit a video segment's asset range with a video_ai_edit model that serves the edit and point the segment at the result, one history entry (params: segment_id, edit: ${AI_EDITS.map((e) => e.id).join(" | ")}, options?, model?). No provider ships yet`,
		prepare(project, params) {
			only(params, ["segment_id", "edit", "options", "model"]);
			const edit = aiEdit(String(params.edit ?? ""));
			if (!edit)
				throw badParams(
					`params.edit must be one of ${AI_EDITS.map((e) => e.id).join(", ")}`,
				);
			const options = params.options ?? {};
			if (
				typeof options !== "object" ||
				options === null ||
				Array.isArray(options) ||
				Object.values(options).some(
					(v) => !["string", "number", "boolean"].includes(typeof v),
				)
			)
				throw badParams(
					"params.options must be an object of strings, numbers and booleans",
				);
			const t = videoTarget(project, params.segment_id);
			const { model, paid } = pickModel(
				set,
				CAPABILITIES.videoAiEdit,
				params.model,
				(m) => modelEdits(m).includes(edit.id),
				edit.label,
			);
			const span = t.segment.source.out_us - t.segment.source.in_us;
			const name = `${t.asset.name ?? t.asset.id} (${edit.label})`;
			const source = t.asset.source as NonNullable<Asset["source"]>;
			return {
				worker: {
					capability: CAPABILITIES.videoAiEdit,
					provider: model.served_by,
					model: model.id,
					edit: edit.id,
					options,
					media: t.file,
					in_us: t.segment.source.in_us,
					out_us: t.segment.source.out_us,
					name,
					allow_paid: paid,
					project_dir: project.dir,
				},
				finish: finishWith(
					t,
					`${VIDEO_EDIT_LABELS.ai}: ${edit.label}`,
					name,
					{
						provider: model.served_by,
						recipe_hash: jsonHash({
							model: model.id,
							edit: edit.id,
							options,
							from: source.sha256,
							in_us: t.segment.source.in_us,
							out_us: t.segment.source.out_us,
						}),
						params: { model: model.id, edit: edit.id, from_asset: t.asset.id },
					},
					span,
				),
			};
		},
	};
}

export function videoEditJobTypes(set: ProviderSet): JobType[] {
	return [videoProcessJob(), removeBackgroundJob(set), aiEditJob(set)];
}
