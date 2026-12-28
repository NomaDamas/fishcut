// AI 화풍 job (daemon side, #1160). `video.restyle` redraws the asset range of one video segment in another look
// with a `video_restyle` model and points the segment at the result, as one system history entry
// (asset.replace + segment.set_source). No provider of the capability ships: until a provider module registers one
// (FISHCUT_PROVIDER_MODULES), the job is refused before anything starts with `no_provider`. The worker side is
// restyle-work.ts; the provider gets a file path, a range and the prompt, never the document.
import { findAsset, findSegment, originParams } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	ApiProvider,
	CAPABILITIES,
	type ProviderSet,
} from "@fishcut/core/providers";
import { apiError, badParams, notFound } from "./errors.ts";
import { jsonHash } from "./generated-asset.ts";
import type { ImportedMedia } from "./import-file.ts";
import { assetFile, only, requireJobProvider } from "./job-params.ts";
import type { JobType } from "./jobs.ts";

export const RESTYLE_LABEL = "AI 화풍";
const MAX_PROMPT = 2000;

/** What the worker answers (restyle-work.ts), plain data. */
export type RestyledVideo = ImportedMedia;

export function videoRestyleJob(set: ProviderSet): JobType {
	return {
		type: "video.restyle",
		description:
			"AI 화풍: redraw a video segment's asset range in another look with a video_restyle model and point the segment at the result, one history entry (params: segment_id, prompt, model?). No provider ships yet",
		prepare(project, params) {
			only(params, ["segment_id", "prompt", "model"]);
			const segmentId = params.segment_id;
			if (typeof segmentId !== "string" || segmentId === "")
				throw badParams("params.segment_id is required");
			const prompt = params.prompt;
			if (
				typeof prompt !== "string" ||
				prompt.trim() === "" ||
				prompt.length > MAX_PROMPT
			)
				throw badParams(`params.prompt must be 1..${MAX_PROMPT} characters`);
			const modelId = params.model;
			if (modelId !== undefined && typeof modelId !== "string")
				throw badParams("params.model must be a model id");
			const segment = findSegment(project.doc, segmentId)?.segment;
			if (!segment) throw notFound(`segment "${segmentId}" does not exist`);
			const asset = findAsset(project.doc, segment.asset_id);
			if (asset?.kind !== "video" || !segment.source)
				throw apiError(
					422,
					"not_video",
					`segment "${segmentId}" does not play a video file`,
				);
			const { file, sha256 } = assetFile(project, asset);
			const models = set.catalog.forCapability(CAPABILITIES.videoRestyle);
			if (models.length === 0)
				throw apiError(
					400,
					"no_provider",
					`no ${CAPABILITIES.videoRestyle} (AI 화풍) model is registered; a provider module adds one`,
				);
			const model =
				modelId !== undefined
					? set.catalog.pick(CAPABILITIES.videoRestyle, "", modelId)
					: models[0];
			if (!model)
				throw apiError(
					400,
					"unknown_model",
					`"${modelId}" is not a ${CAPABILITIES.videoRestyle} model in the catalog`,
				);
			requireJobProvider(set, model.served_by, CAPABILITIES.videoRestyle);
			const provider = set.registry.get(model.served_by);
			if (provider instanceof ApiProvider && !provider.keyPresent())
				throw apiError(
					400,
					"key_missing",
					`model "${model.id}" needs ${provider.keyName}`,
				);
			const range = segment.source;
			const name = `${asset.name ?? asset.id} (${RESTYLE_LABEL})`;
			const recipeHash = jsonHash({
				provider: model.served_by,
				model: model.id,
				prompt,
				from: sha256,
				in_us: range.in_us,
				out_us: range.out_us,
			});
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					media: file,
					in_us: range.in_us,
					out_us: range.out_us,
					prompt,
					name,
					allow_paid: provider instanceof ApiProvider,
					project_dir: project.dir,
				},
				finish(target, raw, job) {
					const got = raw as unknown as RestyledVideo;
					const m = got.metadata;
					const span = range.out_us - range.in_us;
					const applied = target.apply({
						commands: [
							{
								type: "asset.replace",
								params: {
									segment_id: segmentId,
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
											provider: model.served_by,
											recipe_hash: recipeHash,
											params: {
												model: model.id,
												prompt,
												from_asset: asset.id,
												...originParams(asset),
											},
											job_id: job.id,
										},
										props: {
											duration_us: m.duration_us ?? span,
											width: m.width ?? 1,
											height: m.height ?? 1,
											...(m.has_audio === false ? { has_audio: false } : {}),
										},
									},
								},
							},
							// the result holds only the range: time 0 of the new file is the old in-point
							{
								type: "segment.set_source",
								params: { segment_id: segmentId, in_us: 0, out_us: span },
							},
						],
						actor: "system",
						label: RESTYLE_LABEL,
					});
					if (!applied.ok)
						throw new Error(
							`restyle rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
						);
					return {
						segment_id: segmentId,
						path: got.path,
						model: model.id,
						provider: model.served_by,
						entry: (applied.entry ?? null) as unknown as Json,
					};
				},
			};
		},
	};
}

export function restyleJobTypes(set: ProviderSet): JobType[] {
	return [videoRestyleJob(set)];
}
