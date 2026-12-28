// Cut suggestion job (daemon side, #672). `cuts.suggest` hears the words of one recorded segment's asset (a video or
// an audio file in the project: a screen recording, a voice take) with the local alignment provider and turns them
// into 잘라 낼 구간 제안 (glossary): silence, 군말 and 다시 말한 구간, on the asset's own clock (packages/core/cuts). The
// document is not changed and no history entry is made: the suggestions are the job's result, and only the ones a
// person picks go back as one command batch (`cutCommands` in core, sent as one apply). The worker side is
// cuts-work.ts; the provider gets a file path and a language, never the document.
import {
	type CutSuggestions,
	suggestCuts,
	type TimedWord,
} from "@fishcut/core/cuts";
import { findAsset, findSegment } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { CAPABILITIES, type ProviderSet } from "@fishcut/core/providers";
import { apiError, badParams, notFound } from "./errors.ts";
import {
	assetFile,
	catalogModel,
	modelIdParam,
	only,
	recognitionLanguage,
	requireJobProvider,
} from "./job-params.ts";
import type { JobType } from "./jobs.ts";

const KINDS = ["video", "audio"];

export function cutsSuggestJob(set: ProviderSet): JobType {
	return {
		type: "cuts.suggest",
		description:
			"Hear a recorded segment's asset and list silence, 군말 and retakes as cut suggestions on the asset's own time; the document does not change (params: segment_id, model?, language? default the document's, else ko)",
		prepare(project, params) {
			only(params, ["segment_id", "model", "language"]);
			const segmentId = params.segment_id;
			if (typeof segmentId !== "string" || segmentId === "")
				throw badParams("params.segment_id is required");
			const segment = findSegment(project.doc, segmentId)?.segment;
			if (!segment) throw notFound(`segment "${segmentId}" does not exist`);
			const asset = findAsset(project.doc, segment.asset_id);
			if (!asset || !KINDS.includes(asset.kind) || !segment.source)
				throw apiError(
					422,
					"not_recorded",
					`segment "${segmentId}" does not play a recorded video or audio file`,
				);
			const { file, sha256 } = assetFile(project, asset);
			const language = recognitionLanguage(params, project.doc.language);
			const modelId = modelIdParam(params);
			const model = catalogModel(
				set,
				CAPABILITIES.alignment,
				language,
				modelId,
			);
			requireJobProvider(set, model.served_by, CAPABILITIES.alignment);
			const range = segment.source;
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					media: file,
					language,
				},
				requiresOpenProject: false,
				finish(_target, raw) {
					const words = (raw as unknown as { words: TimedWord[] }).words;
					const heard = words.filter(
						(w) => w.end_us > range.in_us && w.start_us < range.out_us,
					);
					const result: CutSuggestions = {
						segment_id: segmentId,
						asset_id: asset.id,
						asset_sha256: sha256,
						range: { in_us: range.in_us, out_us: range.out_us },
						language,
						model: model.id,
						heard_words: heard.length,
						suggestions: suggestCuts(words, range),
					};
					return result as unknown as Json;
				},
			};
		},
	};
}

export function cutsJobTypes(set: ProviderSet): JobType[] {
	return [cutsSuggestJob(set)];
}
